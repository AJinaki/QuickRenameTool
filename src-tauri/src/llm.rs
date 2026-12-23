//! 大模型 OCR（OpenAI 兼容 chat/completions，vision）+ PDF 首页渲染。
//!
//! 配置来自 `config.json` 的 `Llm`（Enabled / BaseUrl / ModelName），密钥优先从
//! 用户环境变量 `LLM_API_KEY` 读取（注册表实时读，进程环境变量兜底）。请求规格见
//! docs/大模型OCR兼容性.md：content 数组 = text 提示词 + image_url（base64 data URL）；
//! 不传 temperature/max_tokens，以最大化各家兼容。PDF 先用 pdfium（`src-tauri/pdfium.dll`）
//! 把第 1 页渲染成 JPEG（长边约 2000px），腾讯云与大模型共用这一张图；pdfium 不可用时
//! 降级为直发原始 PDF（仅 Gemini 兼容层等少数端点支持）。

use std::path::PathBuf;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde::Deserialize;
use tauri::Manager; // app.path() 需要（resource_dir）

use crate::ocr::{file_label, timing_log, OcrField};

/// 请求级超时：大模型响应比腾讯云慢得多（带思考的模型要几十秒），不能依赖全局无超时
const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
/// PDF 首页渲染的目标长边（像素）。A4 竖版按此约 170dpi，OCR 足够清晰，体积也可控
const PDF_RENDER_MAX_SIDE: f32 = 2000.0;
/// 渲染放大倍数上限：小尺寸页面不无限放大（糊了也没信息量）
const PDF_RENDER_MAX_SCALE: f32 = 3.0;
/// 渲染结果 JPEG 质量：85 在 OCR 清晰度和请求体积之间比较均衡
const PDF_JPEG_QUALITY: u8 = 85;

/// 连接池复用：LLM 与腾讯云是不同主机，独立的 Client 各自维护连接池即可
static HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(reqwest::Client::new);

/// 测试连接用的 1x1 PNG（与 ocr.rs 同一张，认证有效即可，不追求识别内容）
const TINY_PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

// ===== 纯函数 =====

/// 拼接 chat/completions 地址：去首尾空白与结尾斜杠；已含端点路径则原样使用。
/// BaseUrl 常见写法（都以 /v1 或 /v4 之类结尾）：
/// `https://api.deepseek.com/v1`、`https://dashscope.aliyuncs.com/compatible-mode/v1`、
/// `https://open.bigmodel.cn/api/paas/v4`、`https://generativelanguage.googleapis.com/v1beta/openai`
fn completions_url(base_url: &str) -> String {
    let base = base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return String::new();
    }
    if base.to_ascii_lowercase().ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{base}/chat/completions")
    }
}

/// 按扩展名给出 data URL 的 MIME。PDF 不在这张表里：它要先本地渲染成 JPEG。
fn mime_for_ext(ext: &str) -> Option<&'static str> {
    match ext.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        _ => None,
    }
}

/// 从模型回复里取第一个平衡的 `{...}` JSON 片段（容忍 ``` 围栏和前后的说明文字）。
/// 扫描时跳过字符串字面量与转义，避免字段值里的花括号打断配对。
fn extract_json(content: &str) -> Option<&str> {
    let mut start: Option<usize> = None;
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for (i, ch) in content.char_indices() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' => {
                if depth == 0 {
                    start = Some(i);
                }
                depth += 1;
            }
            '}' => {
                if depth > 0 {
                    depth -= 1;
                    if depth == 0 {
                        let s = start.unwrap_or(i);
                        return Some(&content[s..i + 1]);
                    }
                }
            }
            _ => {}
        }
    }
    None
}

/// 模型按约定返回的 JSON 结构。字段全部可选：缺了就按对应兜底走。
#[derive(Deserialize)]
struct LlmExtract {
    fields: Option<Vec<LlmFieldIn>>,
    raw_text: Option<String>,
}

#[derive(Deserialize)]
struct LlmFieldIn {
    name: Option<String>,
    value: Option<String>,
}

/// 解析模型回复：优先按约定的 JSON 取 fields + raw_text；
/// 解析失败（模型没守约定）就把回复整体当 raw_text —— 字段区为空但全文还在，
/// 与腾讯云「无名取值记为文本」的消费方式兼容。
fn parse_llm_content(content: &str) -> (Vec<OcrField>, String) {
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return (Vec::new(), String::new());
    }
    if let Some(json) = extract_json(trimmed)
        && let Ok(parsed) = serde_json::from_str::<LlmExtract>(json)
    {
        let fields: Vec<OcrField> = parsed
            .fields
            .unwrap_or_default()
            .into_iter()
            .filter_map(|f| {
                let value = f.value?.trim().to_string();
                if value.is_empty() {
                    return None;
                }
                let name = f
                    .name
                    .map(|n| n.trim().to_string())
                    .filter(|n| !n.is_empty())
                    .unwrap_or_else(|| "文本".to_string());
                Some(OcrField { name, value })
            })
            .collect();
        let raw = parsed.raw_text.unwrap_or_default();
        if !fields.is_empty() || !raw.trim().is_empty() {
            return (fields, raw);
        }
    }
    (Vec::new(), trimmed.to_string())
}

/// 构造识别提示词。不只要求模型提取预设字段：让它先输出文档里所有明确字段，
/// 同时用别名说明引导它把文档叫法不同的字段也抽出来，后续再在本地匹配回预设。
fn build_prompt(item_names: &[String]) -> String {
    let names = crate::fields::prompt_field_hints(item_names);
    format!(
        "你是文件识别助手。请识别这份文件中的文字，并提取文档中所有有明确字段名的字段信息。\n\
         本次重点关注的预设字段：{names}\n\
         只输出一个 JSON 对象，不要输出任何解释文字或代码围栏，格式严格为：\n\
         {{\"fields\":[{{\"name\":\"字段名\",\"value\":\"字段值\"}}],\"raw_text\":\"按阅读顺序拼接的全文\"}}\n\
         要求：\n\
         - fields 要包含文档中所有能明确识别的字段，不要只限于预设字段；预设字段在文档里有同义叫法时（如 产品名称/商品名称）也要提取，name 使用文档中的字段名或对应预设字段名均可；\n\
         - 找不到的字段不要编造，值为空或明显不存在的字段不要输出；\n\
         - 同一字段在文档中有多个不同值时，每个值单独输出一条；\n\
         - value 保持原文，不要翻译或改写；\n\
         - raw_text 为识别出的全部文字。"
    )
}

// ===== PDF 渲染 =====

/// 找 pdfium.dll：exe 同目录（开发时由 build.rs 复制、安装后资源同目录）→ 资源目录 → 缺省 None。
fn locate_pdfium(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        let p = dir.join("pdfium.dll");
        if p.exists() {
            return Some(p);
        }
    }
    if let Ok(dir) = app.path().resource_dir() {
        let p = dir.join("pdfium.dll");
        if p.exists() {
            return Some(p);
        }
    }
    None
}

/// 计算渲染倍率：长边按目标像素等比缩放；不设最小倍率，大幅面页面也必须真正缩小。
fn pdf_render_scale(page_w: f32, page_h: f32) -> f32 {
    let long_side = page_w.max(page_h).max(1.0);
    (PDF_RENDER_MAX_SIDE / long_side).min(PDF_RENDER_MAX_SCALE)
}

/// 把 PDF 第 1 页渲染成 JPEG 字节（长边约 `PDF_RENDER_MAX_SIDE` 像素）。
fn render_first_page_jpeg(
    bytes: &[u8],
    pdfium_dll: &PathBuf,
    label: &str,
) -> Result<Vec<u8>, String> {
    use pdfium_render::prelude::*;

    let t_bind = Instant::now();
    let bindings =
        Pdfium::bind_to_library(pdfium_dll).map_err(|e| format!("加载 pdfium.dll 失败：{e}"))?;
    let pdfium = Pdfium::new(bindings);
    let bind_ms = t_bind.elapsed().as_millis();

    let t_load = Instant::now();
    let document = pdfium
        .load_pdf_from_byte_slice(bytes, None)
        .map_err(|e| format!("打开 PDF 失败：{e}"))?;
    let load_ms = t_load.elapsed().as_millis();

    let t_page = Instant::now();
    let page = document
        .pages()
        .get(0)
        .map_err(|e| format!("读取 PDF 第 1 页失败：{e}"))?;
    let page_ms = t_page.elapsed().as_millis();

    // 按「长边 → PDF_RENDER_MAX_SIDE」等比缩放；页面尺寸单位是点（1/72 英寸）。
    // 不设缩放下限：A1/A0 等大幅面页面会真正缩到目标长边，避免渲染出超大位图和十几 MB 的图片。
    let w = page.width().value.max(1.0);
    let h = page.height().value.max(1.0);
    let scale = pdf_render_scale(w, h);
    let config = PdfRenderConfig::new().scale_page_by_factor(scale);

    let t_render = Instant::now();
    let bitmap = page
        .render_with_config(&config)
        .map_err(|e| format!("渲染 PDF 第 1 页失败：{e}"))?;
    let render_ms = t_render.elapsed().as_millis();
    let pixel_w = bitmap.width();
    let pixel_h = bitmap.height();

    let t_encode = Instant::now();
    let image = bitmap.as_image();
    let mut jpeg = Vec::new();
    let mut encoder =
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, PDF_JPEG_QUALITY);
    encoder
        .encode_image(&image)
        .map_err(|e| format!("编码 JPEG 失败：{e}"))?;
    timing_log(&format!(
        "file={label} stage=pdf_render bind={bind_ms}ms load={load_ms}ms page={page_ms}ms page_pt={w:.1}x{h:.1} render={render_ms}ms encode={}ms scale={scale:.3} pixels={pixel_w}x{pixel_h} jpeg={}B quality={PDF_JPEG_QUALITY}",
        t_encode.elapsed().as_millis(),
        jpeg.len()
    ));
    Ok(jpeg)
}

/// 腾讯云与大模型共用的发送素材。
///
/// PDF 在本地只渲染一次第 1 页为 JPEG，两个引擎复用同一份 Base64：
/// - 腾讯云按 JPEG 图片发送（不再走其服务端 PDF 解析，也不传 `PdfPageNumber`）；
/// - 腾讯云失败回退大模型时直接复用，不重复渲染/编码。
pub(crate) struct PreparedMedia {
    /// 送给模型的 MIME；无法判断（暂不支持的扩展名）时为 None
    pub(crate) mime: Option<&'static str>,
    /// 实际发送字节的 Base64
    pub(crate) b64: String,
    /// PDF 已被本地渲染成 JPEG（腾讯云应按图片发送，不传 `PdfPageNumber`）
    pub(crate) rendered_pdf: bool,
    /// 找到 pdfium 但渲染失败时的错误；大模型路径直接报此错（腾讯云仍可尝试原始 PDF）
    pub(crate) pdf_render_error: Option<String>,
}

/// 准备发送素材：PDF 渲染首页为 JPEG，其余类型原样；并只做一次 Base64 编码。
/// 没找到 pdfium.dll 或渲染失败时降级为原始 PDF（腾讯云仍可尝试；大模型按兼容性决定）。
pub(crate) fn prepare_media(
    app: &tauri::AppHandle,
    file_path: &str,
    bytes: &[u8],
    label: &str,
) -> PreparedMedia {
    let ext = std::path::Path::new(file_path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();

    let t_prepare = Instant::now();
    let mut rendered_pdf = false;
    let mut pdf_render_error = None;

    let (mime, payload): (Option<&'static str>, Vec<u8>) = if ext == "pdf" {
        match locate_pdfium(app) {
            Some(dll) => match render_first_page_jpeg(bytes, &dll, label) {
                Ok(jpeg) => {
                    rendered_pdf = true;
                    (Some("image/jpeg"), jpeg)
                }
                Err(e) => {
                    timing_log(&format!(
                        "file={label} stage=pdf_render result=err fallback=application/pdf err={e}"
                    ));
                    pdf_render_error = Some(e);
                    (Some("application/pdf"), bytes.to_vec())
                }
            },
            None => {
                timing_log(&format!(
                    "file={label} stage=pdf_render result=skip fallback=application/pdf reason=no_pdfium"
                ));
                (Some("application/pdf"), bytes.to_vec())
            }
        }
    } else {
        (mime_for_ext(&ext), bytes.to_vec())
    };
    let prepare_ms = t_prepare.elapsed().as_millis();

    let t_b64 = Instant::now();
    let b64 = base64::engine::general_purpose::STANDARD.encode(&payload);
    let b64_ms = t_b64.elapsed().as_millis();
    timing_log(&format!(
        "file={label} stage=media_prepare mime={} rendered_pdf={rendered_pdf} source={}B payload={}B b64={}B prepare={prepare_ms}ms b64_encode={b64_ms}ms",
        mime.unwrap_or("none"),
        bytes.len(),
        payload.len(),
        b64.len()
    ));

    PreparedMedia {
        mime,
        b64,
        rendered_pdf,
        pdf_render_error,
    }
}

// ===== 请求 =====

/// 发一次多模态 chat/completions，返回模型文本回复。
/// `mime`/`b64` 由调用方决定（图片原样，或 PDF 渲染出的 JPEG）。
async fn send_chat(
    base_url: &str,
    model_name: &str,
    api_key: &str,
    prompt: &str,
    mime: &str,
    b64: &str,
    label: &str,
) -> Result<String, String> {
    let url = completions_url(base_url);
    if url.is_empty() {
        return Err("接口地址为空".to_string());
    }

    let t_encode = Instant::now();
    let body = serde_json::json!({
        "model": model_name,
        "stream": false,
        "messages": [{
            "role": "user",
            "content": [
                {"type": "text", "text": prompt},
                {"type": "image_url", "image_url": {"url": format!("data:{mime};base64,{b64}")}},
            ],
        }],
    });
    let payload = serde_json::to_string(&body).unwrap_or_default();
    let encode_ms = t_encode.elapsed().as_millis();

    // 复用 ocr.rs 的限流闸门：回退路径也要控制并发，避免大批量拖入时打爆供应商
    let t_slot = Instant::now();
    let _permit = crate::ocr::acquire_api_slot().await;
    let slot_ms = t_slot.elapsed().as_millis();

    let t_req = Instant::now();
    let resp = HTTP_CLIENT
        .post(&url)
        .timeout(REQUEST_TIMEOUT)
        .header("Authorization", format!("Bearer {api_key}"))
        .header("Content-Type", "application/json")
        .body(payload)
        .send()
        .await
        .map_err(|e| {
            let msg = format!("请求失败：{e}");
            timing_log(&format!(
                "file={label} stage=llm_http result=err encode={encode_ms}ms slot_wait={slot_ms}ms request={}ms b64={}B err={msg}",
                t_req.elapsed().as_millis(),
                b64.len()
            ));
            msg
        })?;

    let status = resp.status();
    let text = resp.text().await.map_err(|e| {
        let msg = format!("读取响应失败：{e}");
        timing_log(&format!(
            "file={label} stage=llm_http result=err encode={encode_ms}ms slot_wait={slot_ms}ms request={}ms status={} b64={}B err={msg}",
            t_req.elapsed().as_millis(),
            status.as_u16(),
            b64.len()
        ));
        msg
    })?;
    timing_log(&format!(
        "file={label} stage=llm_http result=done encode={encode_ms}ms slot_wait={slot_ms}ms request={}ms status={} model={model_name} b64={}B resp={}B",
        t_req.elapsed().as_millis(),
        status.as_u16(),
        b64.len(),
        text.len()
    ));
    if !status.is_success() {
        return Err(format!(
            "HTTP {status}：{}",
            error_message_of(&text).unwrap_or_else(|| short_body(&text))
        ));
    }

    let parsed: ChatCompletionResponse =
        serde_json::from_str(&text).map_err(|e| format!("解析响应失败：{e}"))?;
    if let Some(err) = parsed.error {
        return Err(format!(
            "接口返回错误：{}",
            err.message.unwrap_or_else(|| "（无错误信息）".to_string())
        ));
    }
    let content = parsed
        .choices
        .and_then(|c| c.into_iter().next())
        .and_then(|c| c.message)
        .and_then(|m| m.content)
        .map(|v| content_to_text(&v))
        .unwrap_or_default();
    if content.trim().is_empty() {
        return Err("模型未返回内容".to_string());
    }
    Ok(content)
}

#[derive(Deserialize)]
struct ChatCompletionResponse {
    choices: Option<Vec<ChatChoice>>,
    #[serde(default)]
    error: Option<OpenAiError>,
}

#[derive(Deserialize)]
struct ChatChoice {
    message: Option<ChatMessage>,
}

#[derive(Deserialize)]
struct ChatMessage {
    content: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct OpenAiError {
    message: Option<String>,
}

/// 顺带兼容「content 是分段数组」的非标准实现：只拼其中的 text 部件
fn content_to_text(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Array(parts) => parts
            .iter()
            .filter_map(|p| {
                p.get("text")
                    .and_then(|t| t.as_str())
                    .map(|s| s.to_string())
            })
            .collect::<Vec<_>>()
            .join(""),
        _ => String::new(),
    }
}

/// 从错误响应体里取 error.message
fn error_message_of(text: &str) -> Option<String> {
    serde_json::from_str::<ChatCompletionResponse>(text)
        .ok()
        .and_then(|r| r.error)
        .and_then(|e| e.message)
        .filter(|m| !m.trim().is_empty())
}

/// 错误体不是 JSON 时截前 300 字符，避免整页 HTML 刷屏
fn short_body(text: &str) -> String {
    let t = text.trim();
    if t.chars().count() <= 300 {
        t.to_string()
    } else {
        t.chars().take(300).collect()
    }
}

// ===== 对外入口 =====

fn read_api_key() -> Result<String, String> {
    // 用户环境变量优先（注册表实时读，setx 后无需重启），进程环境变量兜底
    match crate::platform::windows::env::get_with_fallback("LLM_API_KEY") {
        Some(key) => Ok(key),
        None => Err("未设置用户环境变量 LLM_API_KEY".to_string()),
    }
}

/// 从配置文件读 Llm 三项并做基本校验；任何一项不满足都返回带原因的 Err
fn read_llm_settings(app: &tauri::AppHandle) -> Result<(String, String, String), String> {
    let config = crate::config::load_or_init(app)?;
    let llm = &config.llm;
    if !llm.enabled {
        return Err("大模型识别已在设置中关闭".to_string());
    }
    if llm.base_url.trim().is_empty() {
        return Err("接口地址为空（设置 → 大模型）".to_string());
    }
    if llm.model_name.trim().is_empty() {
        return Err("模型名称为空（设置 → 大模型）".to_string());
    }
    let api_key = read_api_key()?;
    Ok((
        llm.base_url.trim().to_string(),
        llm.model_name.trim().to_string(),
        api_key,
    ))
}

/// 大模型识别一个已准备好的文件（PDF 首页渲染与 Base64 由 `prepare_media` 完成）。
/// 返回 (字段, 全文)；Err 为可直接展示的中文错误。
pub async fn recognize(
    app: &tauri::AppHandle,
    file_path: &str,
    media: &PreparedMedia,
    item_names: &[String],
) -> Result<(Vec<OcrField>, String), String> {
    let label = file_label(file_path);
    let (base_url, model_name, api_key) = read_llm_settings(app)?;

    let ext = std::path::Path::new(file_path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();

    // 找到 pdfium 但渲染失败：沿用原行为直接报渲染错误，不把坏 PDF 直发给模型；
    // 找不到 dll 时没有这个错误，保持「降级直发原始 PDF」的兼容路径。
    if ext == "pdf"
        && let Some(err) = &media.pdf_render_error
    {
        return Err(err.clone());
    }

    let mime = media
        .mime
        .ok_or_else(|| format!("大模型识别暂不支持该文件类型（.{ext}）"))?;
    let prompt = build_prompt(item_names);
    let content = send_chat(
        &base_url,
        &model_name,
        &api_key,
        &prompt,
        mime,
        &media.b64,
        &label,
    )
    .await?;
    Ok(parse_llm_content(&content))
}

/// 测试大模型连接：发一张 1×1 PNG 请模型回 OK，能拿到非空回复即算通。
/// 返回人类可读结果（与腾讯云 test_connection 的风格一致，不抛错误）。
pub async fn test_connection(app: &tauri::AppHandle) -> String {
    let (base_url, model_name, api_key) = match read_llm_settings(app) {
        Ok(tuple) => tuple,
        Err(e) => return format!("未配置：{e}"),
    };
    let prompt = "请直接回复：OK";
    let b64 = TINY_PNG.to_string();
    match send_chat(&base_url, &model_name, &api_key, prompt, "image/png", &b64, "llm_test").await {
        Ok(_) => format!("连接正常，模型 {model_name} 可用"),
        Err(e) => {
            if e.contains("HTTP 401") || e.contains("HTTP 403") {
                format!("API Key 无效或无权限（{e}）")
            } else if e.contains("HTTP 404") {
                format!("接口地址或模型名称可能有误（{e}）")
            } else if e.contains("HTTP 429") {
                format!("请求过于频繁，稍后再试（{e}）")
            } else {
                format!("连接失败：{e}")
            }
        }
    }
}

// ===== 测试 =====

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn completions_url_appends_endpoint() {
        assert_eq!(
            completions_url("https://api.deepseek.com/v1"),
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            completions_url("  https://open.bigmodel.cn/api/paas/v4/ "),
            "https://open.bigmodel.cn/api/paas/v4/chat/completions"
        );
    }

    #[test]
    fn completions_url_keeps_existing_endpoint() {
        assert_eq!(
            completions_url("https://example.com/v1/chat/completions"),
            "https://example.com/v1/chat/completions"
        );
        assert_eq!(
            completions_url("https://example.com/v1/Chat/Completions"),
            "https://example.com/v1/Chat/Completions"
        );
    }

    #[test]
    fn completions_url_empty_is_empty() {
        assert_eq!(completions_url("   "), "");
        assert_eq!(completions_url(""), "");
    }

    #[test]
    fn pdf_render_scale_downscales_large_pages() {
        // A0（3370×2384pt）：旧实现 clamp 下限 1.0 会不缩小，现在应按长边缩到 2000px
        assert!((pdf_render_scale(3370.0, 2384.0) - 2000.0 / 3370.0).abs() < 1e-6);
        // A4（595×842pt）：放大到长边 2000px
        assert!((pdf_render_scale(595.0, 842.0) - 2000.0 / 842.0).abs() < 1e-6);
        // 小页面最多放大 3 倍，不无限放大
        assert_eq!(pdf_render_scale(100.0, 100.0), PDF_RENDER_MAX_SCALE);
    }

    #[test]
    fn mime_for_known_image_types() {
        assert_eq!(mime_for_ext("png"), Some("image/png"));
        assert_eq!(mime_for_ext("JPG"), Some("image/jpeg"));
        assert_eq!(mime_for_ext("jpeg"), Some("image/jpeg"));
        assert_eq!(mime_for_ext("gif"), None);
        assert_eq!(mime_for_ext("pdf"), None, "PDF 走渲染，不在 MIME 表里");
    }

    #[test]
    fn extract_json_handles_fences_and_prose() {
        assert_eq!(extract_json("```json\n{\"a\":1}\n```"), Some("{\"a\":1}"));
        assert_eq!(
            extract_json("结果如下：{\"a\":1} 请查收"),
            Some("{\"a\":1}")
        );
        // 字符串里的花括号与转义引号不能打断配对
        assert_eq!(
            extract_json("{\"a\":\"}{x\",\"b\":2}"),
            Some("{\"a\":\"}{x\",\"b\":2}")
        );
        // 嵌套对象取最外层
        assert_eq!(extract_json("{\"a\":{\"b\":1}}"), Some("{\"a\":{\"b\":1}}"));
        assert_eq!(extract_json("没有 JSON"), None);
        assert_eq!(extract_json("{\"只开不关"), None);
    }

    #[test]
    fn parse_llm_content_reads_contract_json() {
        let (fields, raw) = parse_llm_content(
            "```json\n{\"fields\":[{\"name\":\"合同编号\",\"value\":\"HT-2026-001\"},{\"name\":\"\",\"value\":\"落款文字\"}],\"raw_text\":\"全文...\"}\n```",
        );
        assert_eq!(fields.len(), 2);
        assert_eq!(fields[0].name, "合同编号");
        assert_eq!(fields[0].value, "HT-2026-001");
        // 空字段名按「文本」处理（与腾讯云 collect 一致）
        assert_eq!(fields[1].name, "文本");
        assert_eq!(raw, "全文...");
    }

    #[test]
    fn parse_llm_content_skips_empty_values_and_null_fields() {
        let input = "{\"fields\":[{\"name\":\"金额\",\"value\":\"  \"},{\"value\":null}],\"raw_text\":\"\"}";
        let (fields, raw) = parse_llm_content(input);
        assert!(fields.is_empty(), "空值字段应被丢弃");
        // 有效字段与全文都为空 = 模型没给可用内容，按「回复整体当全文」兜底
        assert_eq!(raw, input);
    }

    #[test]
    fn parse_llm_content_falls_back_to_raw_text() {
        let (fields, raw) = parse_llm_content("模型没有按约定输出，这段话就是全文");
        assert!(fields.is_empty());
        assert_eq!(raw, "模型没有按约定输出，这段话就是全文");
    }

    #[test]
    fn parse_llm_content_empty_input() {
        let (fields, raw) = parse_llm_content("   \n  ");
        assert!(fields.is_empty());
        assert_eq!(raw, "");
    }

    #[test]
    fn build_prompt_lists_item_names() {
        let prompt = build_prompt(&["合同编号".to_string(), "金额".to_string()]);
        assert!(prompt.contains("合同编号"));
        assert!(prompt.contains("金额"));
        assert!(prompt.contains("协议编号"), "应带出别名提示");
        assert!(prompt.contains("raw_text"));
        assert!(prompt.contains("所有能明确识别的字段"));
        let prompt_empty = build_prompt(&[]);
        assert!(prompt_empty.contains("没有指定预设字段"));
    }

    #[test]
    fn content_to_text_reads_string_and_parts() {
        assert_eq!(content_to_text(&serde_json::json!("直接文本")), "直接文本");
        assert_eq!(
            content_to_text(&serde_json::json!([
                {"type": "text", "text": "A"},
                {"type": "image_url"},
                {"type": "text", "text": "B"},
            ])),
            "AB"
        );
        assert_eq!(content_to_text(&serde_json::json!(null)), "");
    }
}
