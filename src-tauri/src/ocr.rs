//! OCR 编排：腾讯云（ExtractDocMulti）与大模型（llm.rs）两条独立识别通道，都开时腾讯云优先。
//! PDF 先在 `llm::prepare_media` 里渲染第 1 页为 JPEG，腾讯云与大模型共用这张图和 Base64。
//!
//! 腾讯云密钥从环境变量 `SECRET_ID` / `SECRET_KEY` 读取；调用签名走 TC3-HMAC-SHA256。

use std::collections::VecDeque;
use std::io::Write as _;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::Manager; // app.path() 需要（cache_dir）
use tokio::sync::{Semaphore, SemaphorePermit, watch};

// ===== 耗时诊断（临时定位 OCR 瓶颈用）=====

/// 文件名（日志里跨文件对齐用；取不到就用完整路径）
pub(crate) fn file_label(file_path: &str) -> String {
    std::path::Path::new(file_path)
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| file_path.to_string())
}

/// 写一行 OCR 分阶段耗时：同时进 stderr 与临时目录日志文件
/// （release 版没有控制台时，仍可从 `%TEMP%\quickrename-ocr-timing.log` 读取）。
pub(crate) fn timing_log(line: &str) {
    let stamp = chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
    let line = format!("[ocr_timing] {stamp} {line}");
    eprintln!("{line}");
    let path = std::env::temp_dir().join("quickrename-ocr-timing.log");
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let _ = writeln!(file, "{line}");
    }
}

/// 单文件识别的总耗时守卫：任何提前返回都会在 Drop 时落一条 total 日志
struct TotalTimer {
    label: String,
    start: Instant,
}

impl TotalTimer {
    fn new(label: String) -> Self {
        Self {
            label,
            start: Instant::now(),
        }
    }
}

impl Drop for TotalTimer {
    fn drop(&mut self) {
        timing_log(&format!(
            "file={} stage=total duration={}ms",
            self.label,
            self.start.elapsed().as_millis()
        ));
    }
}

// ===== 刷新任务取消 =====

/// 单文件强制刷新的取消令牌。取消与缓存提交共用同一把锁：
/// 取消先拿到锁 → 后续不再写缓存；写缓存先拿到锁 → 这次结果已经完成。
#[derive(Clone)]
pub struct OcrCancelToken(Arc<OcrCancelInner>);

struct OcrCancelInner {
    state: Mutex<bool>,
    tx: watch::Sender<bool>,
}

impl OcrCancelToken {
    pub fn new() -> Self {
        let (tx, _) = watch::channel(false);
        Self(Arc::new(OcrCancelInner {
            state: Mutex::new(false),
            tx,
        }))
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, bool> {
        self.0
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn cancel(&self) {
        let mut state = self.lock();
        if *state {
            return;
        }
        *state = true;
        let _ = self.0.tx.send(true);
    }

    pub fn is_cancelled(&self) -> bool {
        *self.lock()
    }

    /// 等取消信号；已经取消时立即返回。
    pub async fn cancelled(&self) {
        let mut rx = self.0.tx.subscribe();
        loop {
            if *rx.borrow_and_update() {
                return;
            }
            if rx.changed().await.is_err() {
                return;
            }
        }
    }

    /// 只有任务尚未取消时才执行提交（写缓存）。提交期间持锁，取消要等它写完。
    fn commit_cache(&self, write: impl FnOnce()) -> bool {
        let state = self.lock();
        if *state {
            return false;
        }
        write();
        true
    }
}

/// 普通批量识别不传取消令牌；刷新识别传令牌，取消后不再落缓存。
fn write_cache(cancel: Option<&OcrCancelToken>, write: impl FnOnce()) -> bool {
    match cancel {
        Some(token) => token.commit_cache(write),
        None => {
            write();
            true
        }
    }
}

// ===== 数据结构 =====

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OcrField {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrFileResult {
    pub path: String,
    pub fields: Vec<OcrField>,
    pub raw_text: String,
    pub from_cache: bool,
    pub error: Option<String>,
    /// 识别引擎："tencent" / "llm"。缓存命中的旧条目（无 Engine 字段）可能为 None
    #[serde(default)]
    pub engine: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrBatchResult {
    pub files: Vec<OcrFileResult>,
    pub warnings: Vec<String>,
    pub cache_hits: u32,
}

// ===== 缓存条目 =====

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheEntry {
    #[serde(rename = "SchemaVersion")]
    schema_version: i32,
    #[serde(rename = "SavedUtc")]
    saved_utc: String,
    #[serde(rename = "PresetName")]
    preset_name: String,
    #[serde(rename = "ItemNames")]
    item_names: Vec<String>,
    #[serde(rename = "Fields")]
    fields: Vec<OcrField>,
    /// 引擎返回的原始字段（匹配预设字段之前）。缓存命中时用当前匹配规则重新归类，
    /// 以后调整别名/包含规则不必重新调用 OCR。
    #[serde(rename = "RawFields", default, skip_serializing_if = "Vec::is_empty")]
    raw_fields: Vec<OcrField>,
    #[serde(rename = "RawText")]
    raw_text: String,
    /// 产生这条缓存结果的引擎；旧缓存没有该字段，读出来是 None
    #[serde(rename = "Engine", default)]
    engine: Option<String>,
}

const CACHE_SCHEMA: i32 = 2;
const MAX_BASE64_BYTES: usize = 10 * 1024 * 1024;

// ===== 腾讯云响应结构 =====

#[derive(Deserialize, Default)]
struct TcResponse {
    #[serde(rename = "Response")]
    response: TcInner,
}

#[derive(Deserialize, Default)]
struct TcInner {
    #[serde(rename = "StructuralList")]
    structural_list: Option<Vec<GroupInfo>>,
    #[serde(rename = "WordList")]
    word_list: Option<Vec<WordItem>>,
    #[serde(rename = "Error")]
    error: Option<TcError>,
    #[serde(rename = "RequestId")]
    _request_id: Option<String>,
}

#[derive(Deserialize, Default)]
struct GroupInfo {
    #[serde(rename = "Groups")]
    groups: Option<Vec<LineGroup>>,
}

#[derive(Deserialize, Default)]
struct LineGroup {
    #[serde(rename = "Lines")]
    lines: Option<Vec<LineItem>>,
}

#[derive(Deserialize, Default)]
struct LineItem {
    #[serde(rename = "Key")]
    key: Option<KeyInfo>,
    #[serde(rename = "Value")]
    value: Option<ValueInfo>,
}

#[derive(Deserialize, Default)]
struct KeyInfo {
    #[serde(rename = "AutoName")]
    auto_name: Option<String>,
    #[serde(rename = "ConfigName")]
    config_name: Option<String>,
}

#[derive(Deserialize, Default)]
struct ValueInfo {
    #[serde(rename = "AutoContent")]
    auto_content: Option<String>,
}

#[derive(Deserialize, Default)]
struct WordItem {
    #[serde(rename = "DetectedText")]
    detected_text: Option<String>,
}

#[derive(Deserialize, Default)]
struct TcError {
    #[serde(rename = "Code")]
    code: Option<String>,
    #[serde(rename = "Message")]
    message: Option<String>,
}

// ===== 缓存工具 =====

fn cache_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("ocrcache"))
}

fn file_hash(bytes: &[u8]) -> String {
    let digest = md5::compute(bytes);
    hex::encode(digest.0).to_lowercase()
}
fn preset_key(preset_name: &str) -> String {
    let name = preset_name.trim();
    if name.is_empty() {
        return "none".to_string();
    }
    let digest = md5::compute(name.to_lowercase().as_bytes());
    let hexs = hex::encode(digest.0).to_lowercase();
    hexs[..8].to_string()
}

fn cache_key(file_hash: &str, preset_name: &str) -> String {
    format!("{}-{}", file_hash, preset_key(preset_name))
}

fn cache_path(app: &tauri::AppHandle, key: &str) -> Option<PathBuf> {
    cache_dir(app).map(|d| d.join(format!("{}.json", key)))
}

fn same_item_names(a: &[String], b: &[String]) -> bool {
    let mut na: Vec<String> = a
        .iter()
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.trim().to_string())
        .collect();
    let mut nb: Vec<String> = b
        .iter()
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.trim().to_string())
        .collect();
    na.sort_by_key(|s| s.to_lowercase());
    nb.sort_by_key(|s| s.to_lowercase());
    na.dedup_by(|x, y| x.eq_ignore_ascii_case(y));
    nb.dedup_by(|x, y| x.eq_ignore_ascii_case(y));
    na.len() == nb.len() && na.iter().zip(nb.iter()).all(|(x, y)| x.eq_ignore_ascii_case(y))
}

/// 引擎只返回结构占位字段时的统一提示（不展示异常字段、不写缓存）。
const DEGENERATE_FIELDS_ERROR: &str = "识别结果字段异常（仅包含结构占位字段），请重试";

/// 判断缓存条目是否仍可复用：结构占位退化结果视为无效缓存，触发重新识别。
fn cache_entry_is_usable(entry: &CacheEntry) -> bool {
    if !entry.raw_fields.is_empty() {
        !crate::fields::is_degenerate_field_result(&entry.raw_fields)
    } else {
        !crate::fields::is_degenerate_field_result(&entry.fields)
    }
}

fn try_get_cache(app: &tauri::AppHandle, key: &str) -> Option<CacheEntry> {
    let path = cache_path(app, key)?;
    let bytes = std::fs::read(path).ok()?;
    let entry: CacheEntry = serde_json::from_slice(&bytes).ok()?;
    if entry.schema_version != CACHE_SCHEMA || !cache_entry_is_usable(&entry) {
        return None;
    }
    Some(entry)
}

static CACHE_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

fn save_cache(app: &tauri::AppHandle, key: &str, entry: &CacheEntry) {
    if let Some(dir) = cache_dir(app) {
        if let Err(e) = std::fs::create_dir_all(&dir) {
            eprintln!("[ocr_cache] 建缓存目录失败 {}: {e}", dir.display());
        }
    }
    let (Some(path), Ok(json)) = (cache_path(app, key), serde_json::to_string_pretty(entry)) else {
        eprintln!("[ocr_cache] 写缓存跳过（路径解析或序列化失败）key={key}");
        return;
    };
    // 先写同目录临时文件再替换，避免并发读取看到写了一半的缓存。
    // 也保证刷新覆盖旧缓存时，失败不会留下截断的 JSON。
    let tmp = path.with_file_name(format!(
        "{}.{}.{}.tmp",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("cache"),
        std::process::id(),
        CACHE_TMP_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    if let Err(e) = std::fs::write(&tmp, json) {
        eprintln!("[ocr_cache] 写缓存临时文件失败 {}: {e}", tmp.display());
        return;
    }
    if let Err(e) = std::fs::rename(&tmp, &path) {
        let _ = std::fs::remove_file(&tmp);
        eprintln!("[ocr_cache] 替换缓存失败 {}: {e}", path.display());
    }
}

/// 缓存探测结果：命中数 + 这批文件在其他预设下已有的缓存预设名（解释「为什么 0」用）
pub struct CacheProbeResult {
    pub hits: u32,
    /// 去重后的预设名，不含当前预设；目录读失败等一律为空
    pub other_presets: Vec<String>,
}

/// 批量探测缓存命中数（悬浮球 drop-hint 显示「已命中缓存 x/N」用）。
/// 只读不改缓存；读失败按未命中。命中条件与 `recognize_one` 一致：键存在且字段快照吻合。
pub fn cache_hits_for(
    app: &tauri::AppHandle,
    paths: &[String],
    preset_name: &str,
    item_names: &[String],
) -> CacheProbeResult {
    let mut hits = 0u32;
    let mut hashes = Vec::with_capacity(paths.len());
    for p in paths {
        if let Ok(bytes) = std::fs::read(p) {
            let fhash = file_hash(&bytes);
            let key = cache_key(&fhash, preset_name);
            if try_get_cache(app, &key)
                .is_some_and(|entry| same_item_names(&entry.item_names, item_names))
            {
                hits += 1;
            }
            hashes.push(fhash);
        }
    }
    let other_presets = other_presets_for(app, &hashes, preset_name);
    CacheProbeResult {
        hits,
        other_presets,
    }
}

/// 扫一遍缓存目录，收集这些文件哈希在其他预设下的缓存预设名（去重，不含当前预设）。
/// 只是给 drop-hint 补充「文件其实在哪个预设下识别过」，任何失败都静默返回空。
fn other_presets_for(
    app: &tauri::AppHandle,
    file_hashes: &[String],
    preset_name: &str,
) -> Vec<String> {
    let Some(dir) = cache_dir(app) else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut others: Vec<String> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Some(stem) = name.strip_suffix(".json") else {
            continue;
        };
        let Some(hash) = stem.split_once('-').map(|(h, _)| h) else {
            continue;
        };
        if !file_hashes.iter().any(|h| h == hash) {
            continue;
        }
        let Ok(bytes) = std::fs::read(entry.path()) else {
            continue;
        };
        let Ok(found) = serde_json::from_slice::<CacheEntry>(&bytes) else {
            continue;
        };
        if found.schema_version != CACHE_SCHEMA || !cache_entry_is_usable(&found) {
            continue;
        }
        let found_name = found.preset_name.trim();
        if found_name.is_empty() || found_name.eq_ignore_ascii_case(preset_name.trim()) {
            continue;
        }
        if !others.iter().any(|s| s == found_name) {
            others.push(found_name.to_string());
        }
    }
    others
}

// ===== 限流（对齐 WPF OcrThrottle：5 并发槽 + 每秒 5 个的滑动窗口）=====

const QPS_LIMIT: usize = 5;
const QPS_WINDOW_DURATION: Duration = Duration::from_millis(1000);

/// 并发槽：同时最多 5 个真实 API 调用
static API_SLOTS: LazyLock<Semaphore> = LazyLock::new(|| Semaphore::new(5));
/// 滑动窗口：最近 1 秒内已放行的调用开始时刻
static QPS_WINDOW: LazyLock<Mutex<VecDeque<Instant>>> = LazyLock::new(|| Mutex::new(VecDeque::new()));
/// HTTP 连接池复用：每次请求新建 Client 会重新握手 TCP/TLS，白白多一拍延迟
static HTTP_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(reqwest::Client::new);

/// 真实 API 调用前的限流闸门：先抢并发槽，再等 QPS 滑动窗口放行。
/// 返回的 permit 在调用结束后释放（释放即空出并发槽）。
/// 只包真实 API 调用 —— 缓存命中不进这里，不占配额（对齐 WPF 的做法）。
/// 大模型回退调用（llm.rs）也复用这道闸门。
pub(crate) async fn acquire_api_slot() -> SemaphorePermit<'static> {
    // 静态信号量借出的 permit 生命周期是 'static，可以一直持有到这次调用结束
    let permit = API_SLOTS.acquire().await.expect("限流信号量不会关闭");
    loop {
        let wait = {
            let mut window = QPS_WINDOW.lock().expect("QPS 窗口锁不会中毒");
            let now = Instant::now();
            while let Some(front) = window.front() {
                if now.duration_since(*front) >= QPS_WINDOW_DURATION {
                    window.pop_front();
                } else {
                    break;
                }
            }
            if window.len() < QPS_LIMIT {
                window.push_back(now);
                None
            } else {
                let front = *window.front().expect("窗口已满");
                QPS_WINDOW_DURATION.checked_sub(now.duration_since(front))
            }
        };
        match wait {
            None => return permit,
            Some(d) => tokio::time::sleep(d).await,
        }
    }
}

// ===== 签名 =====

fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hex::encode(hasher.finalize())
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("hmac key");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

/// 腾讯云调用失败：保留原始错误码供回退判断（网络层错误 code 为空），
/// 展示文案按需经 translate_error 翻译。
struct TencentError {
    code: String,
    message: String,
}

impl TencentError {
    fn display(&self) -> String {
        translate_error(&self.code, Some(&self.message))
    }
}

async fn call_tencent(
    secret_id: &str,
    secret_key: &str,
    payload: &str,
) -> Result<TcInner, TencentError> {
    let host = "ocr.tencentcloudapi.com";
    let service = "ocr";
    let action = "ExtractDocMulti";
    let version = "2018-11-19";
    // 一次取齐：分两次调 Utc::now() 理论上可能跨午夜，导致签名日期与时间戳不一致
    let now = chrono::Utc::now();
    let timestamp = now.timestamp();
    let date = now.format("%Y-%m-%d").to_string();

    let canonical_uri = "/";
    let canonical_query_string = "";
    let content_type = "application/json; charset=utf-8";
    let canonical_headers = format!("content-type:{}\nhost:{}\n", content_type, host);
    let signed_headers = "content-type;host";
    let hashed_payload = sha256_hex(payload.as_bytes());

    let canonical_request = format!(
        "POST\n{}\n{}\n{}\n{}\n{}",
        canonical_uri, canonical_query_string, canonical_headers, signed_headers, hashed_payload
    );
    let hashed_canonical = sha256_hex(canonical_request.as_bytes());

    let credential_scope = format!("{}/{}/tc3_request", date, service);
    let string_to_sign = format!(
        "TC3-HMAC-SHA256\n{}\n{}\n{}",
        timestamp, credential_scope, hashed_canonical
    );

    let secret_date = hmac_sha256(format!("TC3{}", secret_key).as_bytes(), date.as_bytes());
    let secret_service = hmac_sha256(&secret_date, service.as_bytes());
    let secret_signing = hmac_sha256(&secret_service, b"tc3_request");
    let signature = hex::encode(hmac_sha256(&secret_signing, string_to_sign.as_bytes()));

    let authorization = format!(
        "TC3-HMAC-SHA256 Credential={}/{}, SignedHeaders={}, Signature={}",
        secret_id, credential_scope, signed_headers, signature
    );

    let url = format!("https://{}", host);
    let resp = HTTP_CLIENT
        .post(&url)
        .header("Authorization", authorization)
        .header("Content-Type", content_type)
        .header("Host", host)
        .header("X-TC-Action", action)
        .header("X-TC-Timestamp", timestamp.to_string())
        .header("X-TC-Version", version)
        .body(payload.to_string())
        .send()
        .await
        .map_err(|e| TencentError {
            code: String::new(),
            message: format!("请求失败：{e}"),
        })?;

    let status = resp.status();
    let text = resp.text().await.map_err(|e| TencentError {
        code: String::new(),
        message: format!("读取响应失败：{e}"),
    })?;
    if !status.is_success() {
        return Err(TencentError {
            code: String::new(),
            message: format!("HTTP {status}：{text}"),
        });
    }

    let parsed: TcResponse = serde_json::from_str(&text).map_err(|e| TencentError {
        code: String::new(),
        message: format!("解析响应失败：{e}"),
    })?;
    if let Some(err) = parsed.response.error {
        return Err(TencentError {
            code: err.code.unwrap_or_default(),
            message: err.message.unwrap_or_default(),
        });
    }
    Ok(parsed.response)
}

fn translate_error(code: &str, msg: Option<&str>) -> String {
    if code.contains("AuthFailure") || code.contains("UnauthorizedOperation") || code.contains("InvalidParameterValue") {
        return format!("密钥无效或已失效（{}）", code);
    }
    if code.contains("FailedOperation.UnOpenError") {
        return "OCR 服务未开通，请到腾讯云控制台开通".to_string();
    }
    if code.contains("FailedOperation.ImageNoText") {
        return "未识别到文字".to_string();
    }
    if code.contains("FailedOperation.ImageDecodeFailed") {
        return "图片解码失败".to_string();
    }
    if code.contains("FailedOperation.EmptyImageError") {
        return "图片内容为空".to_string();
    }
    if code.contains("ResourceNotFound") {
        return format!("资源不存在，请检查服务是否已开通（{}）", code);
    }
    if let Some(m) = msg
        && !m.trim().is_empty()
    {
        return m.to_string();
    }
    if !code.is_empty() {
        return code.to_string();
    }
    "未知错误".to_string()
}

// ===== 识别单个文件 =====

/// 构造一个整体失败的结果：字段为空、非缓存、带错误信息
fn err_result(path: &str, error: impl Into<String>) -> OcrFileResult {
    OcrFileResult {
        path: path.to_string(),
        fields: vec![],
        raw_text: String::new(),
        from_cache: false,
        error: Some(error.into()),
        engine: None,
    }
}

/// 从用户环境变量优先读 OCR 密钥（注册表实时读，setx 后无需重启）；进程环境变量兜底。
/// 任一为空即视为未配置
fn read_secrets() -> Result<(String, String), String> {
    let secret_id = crate::platform::windows::env::get_with_fallback("SECRET_ID");
    let secret_key = crate::platform::windows::env::get_with_fallback("SECRET_KEY");
    match (secret_id, secret_key) {
        (Some(id), Some(key)) => Ok((id, key)),
        _ => Err("未设置用户环境变量 SECRET_ID / SECRET_KEY".to_string()),
    }
}

/// 腾讯云成功解析出的结果打包（识别 + 存缓存 + 标记引擎）
fn tencent_ok(
    path: String,
    fields: Vec<OcrField>,
    raw: String,
    from_cache: bool,
    engine: Option<String>,
) -> OcrFileResult {
    OcrFileResult {
        path,
        fields,
        raw_text: raw,
        from_cache,
        error: None,
        engine,
    }
}

/// 大模型回退失败时，把两边的原因合并成一条可读错误
fn combine_errors(tencent: Option<&str>, llm: &str) -> String {
    match tencent {
        Some(t) => format!("腾讯云：{t}；大模型：{llm}"),
        None => format!("大模型：{llm}"),
    }
}

/// 大模型通道：调用 llm::recognize，成功则落缓存并返回；失败则把两边错误合并展示。
/// PDF 的首页渲染与 Base64 已由 `llm::prepare_media` 统一完成，这里直接复用。
async fn recognize_with_llm(
    app: &tauri::AppHandle,
    file_path: &str,
    media: &crate::llm::PreparedMedia,
    item_names: &[String],
    preset_name: &str,
    write_cache_enabled: bool,
    ckey: &str,
    tencent_error: Option<&str>,
    cancel: Option<&OcrCancelToken>,
) -> OcrFileResult {
    match crate::llm::recognize(app, file_path, media, item_names).await {
        Ok((raw_fields, raw)) => {
            let fields = crate::fields::match_fields(item_names, &raw_fields);
            let degenerate = crate::fields::is_degenerate_field_result(&raw_fields);
            timing_log(&format!(
                "file={} stage=fields engine=llm raw={} matched={}{}",
                file_label(file_path),
                raw_fields.len(),
                fields.len(),
                if degenerate { " degenerate=true" } else { "" }
            ));
            if degenerate {
                return err_result(
                    file_path,
                    combine_errors(tencent_error, DEGENERATE_FIELDS_ERROR),
                );
            }
            if write_cache_enabled {
                let entry = CacheEntry {
                    schema_version: CACHE_SCHEMA,
                    saved_utc: chrono::Utc::now().to_rfc3339(),
                    preset_name: preset_name.to_string(),
                    item_names: item_names.to_vec(),
                    fields: fields.clone(),
                    raw_fields: crate::fields::strip_structural_placeholder_fields(
                        &raw_fields,
                    ),
                    raw_text: raw.clone(),
                    engine: Some("llm".to_string()),
                };
                write_cache(cancel, || save_cache(app, ckey, &entry));
            }
            tencent_ok(
                file_path.to_string(),
                fields,
                raw,
                false,
                Some("llm".to_string()),
            )
        }
        Err(llm_err) => err_result(file_path, combine_errors(tencent_error, &llm_err)),
    }
}

/// 识别单个文件。`read_cache` / `write_cache` 分开控制：
/// 普通识别命中缓存也写缓存；刷新识别跳过读取但成功后覆盖缓存。
async fn recognize_one_with(
    app: &tauri::AppHandle,
    file_path: &str,
    item_names: &[String],
    preset_name: &str,
    read_cache: bool,
    write_cache_enabled: bool,
    cancel: Option<&OcrCancelToken>,
) -> OcrFileResult {
    let label = file_label(file_path);
    let _total = TotalTimer::new(label.clone());

    let path = file_path.to_string();
    let t_read = Instant::now();
    let bytes = match std::fs::read(file_path) {
        Ok(b) => b,
        Err(e) => {
            timing_log(&format!(
                "file={label} stage=read result=err duration={}ms err={e}",
                t_read.elapsed().as_millis()
            ));
            return err_result(file_path, format!("读取文件失败：{e}"));
        }
    };
    timing_log(&format!(
        "file={label} stage=read size={}B duration={}ms",
        bytes.len(),
        t_read.elapsed().as_millis()
    ));

    let t_hash = Instant::now();
    let fhash = file_hash(&bytes);
    let ckey = cache_key(&fhash, preset_name);
    timing_log(&format!(
        "file={label} stage=hash duration={}ms",
        t_hash.elapsed().as_millis()
    ));

    // 缓存命中（不区分引擎：同一文件 + 同一预设的结果，腾讯或大模型产出的都可用）
    let t_cache = Instant::now();
    if read_cache
        && let Some(hit) = try_get_cache(app, &ckey)
        && same_item_names(&hit.item_names, item_names)
    {
        timing_log(&format!(
            "file={label} stage=cache hit=true duration={}ms",
            t_cache.elapsed().as_millis()
        ));
        // 有原始字段就按当前匹配规则重新归类（预设只调顺序也能立刻生效）；
        // 兼容没有 RawFields 的新版旧条目时，按当前预设顺序整理已存字段。
        let fields = if hit.raw_fields.is_empty() {
            crate::fields::sort_fields_for_display(item_names, &hit.fields)
        } else {
            crate::fields::match_fields(item_names, &hit.raw_fields)
        };
        return OcrFileResult {
            path,
            fields,
            raw_text: hit.raw_text,
            from_cache: true,
            error: None,
            engine: hit.engine,
        };
    }
    timing_log(&format!(
        "file={label} stage=cache hit=false duration={}ms",
        t_cache.elapsed().as_millis()
    ));

    // 大小检查（两家共用：腾讯云 base64 上限 10MB，也远低于各家大模型的图片限制）
    if bytes.len() > (MAX_BASE64_BYTES * 3 / 4 - 512) {
        return err_result(
            file_path,
            format!(
                "文件过大（{:.1} MB），Base64 上限为 10MB，无法识别",
                bytes.len() as f64 / 1024.0 / 1024.0
            ),
        );
    }

    // ===== 两个识别通道的开关（配置读不出来按都开算，与出厂默认一致）=====
    let (use_tencent, use_llm) = match crate::config::load_or_init(app) {
        Ok(cfg) => (cfg.ocr.enabled, cfg.llm.enabled),
        Err(_) => (true, true),
    };
    if !use_tencent && !use_llm {
        return err_result(file_path, "腾讯云与大模型识别均已关闭，请在设置里开启其一");
    }

    // ===== 发送素材准备（只做一次：PDF 首页渲染为 JPEG + Base64）=====
    // 两个引擎共用同一份素材：腾讯云直接按图片识别，失败回退大模型时也不重复渲染/编码。
    let media = crate::llm::prepare_media(app, file_path, &bytes, &label);

    // ===== 腾讯云（开关开着才参与）=====
    let mut tencent_error: Option<String> = None;
    if use_tencent {
        match read_secrets() {
            Err(e) => tencent_error = Some(e),
            Ok((secret_id, secret_key)) => {
                let is_pdf = std::path::Path::new(file_path)
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("pdf"))
                    .unwrap_or(false);
                let input_kind = if media.rendered_pdf {
                    "rendered_jpeg"
                } else if is_pdf {
                    "raw_pdf"
                } else {
                    "original"
                };

                let t_json = Instant::now();
                // 构造请求 JSON（Base64 直接复用 PreparedMedia，不重复编码）
                let mut req = serde_json::json!({
                    "ImageBase64": media.b64.as_str(),
                    "ConfigId": "General",
                    // false：输出默认字段 + 自定义字段（不再只返回强匹配的预设字段）
                    "ItemNamesShowMode": false,
                    "ReturnFullText": true,
                    "EnableCoord": false,
                });
                // 只有降级发原始 PDF 时才指定第 1 页；渲染后的 JPEG 本身就是图片
                if is_pdf && !media.rendered_pdf {
                    req["PdfPageNumber"] = serde_json::json!(1);
                }
                if !item_names.is_empty() {
                    // 预设字段名 + 内置别名一起发给引擎，尽量把文档里的同义字段也抽出来
                    req["ItemNames"] =
                        serde_json::json!(crate::fields::tencent_item_names(item_names));
                }
                let payload = serde_json::to_string(&req).unwrap_or_default();
                let json_ms = t_json.elapsed().as_millis();

                // 真实调用前过限流闸门（缓存命中走不到这里，不占配额）
                let t_slot = Instant::now();
                let _permit = acquire_api_slot().await;
                let slot_ms = t_slot.elapsed().as_millis();
                let t_call = Instant::now();

                match call_tencent(&secret_id, &secret_key, &payload).await {
                    Ok(inner) => {
                        timing_log(&format!(
                            "file={label} stage=tencent result=ok input={input_kind} json={json_ms}ms slot_wait={slot_ms}ms request={}ms payload={}B",
                            t_call.elapsed().as_millis(),
                            payload.len()
                        ));
                        let mut raw_fields = Vec::new();
                        if let Some(groups) = &inner.structural_list {
                            for g in groups {
                                collect(g, &mut raw_fields);
                            }
                        }
                        let degenerate =
                            crate::fields::is_degenerate_field_result(&raw_fields);
                        let fields = crate::fields::match_fields(item_names, &raw_fields);
                        timing_log(&format!(
                            "file={label} stage=fields engine=tencent raw={} matched={}{}",
                            raw_fields.len(),
                            fields.len(),
                            if degenerate { " degenerate=true" } else { "" }
                        ));
                        let raw = inner
                            .word_list
                            .as_ref()
                            .map(|wl| {
                                wl.iter()
                                    .filter_map(|w| w.detected_text.as_deref())
                                    .collect::<String>()
                            })
                            .unwrap_or_default();

                        if degenerate {
                            // 腾讯云偶发只返回结构化占位字段（如 key / value）：
                            // 不展示、不写缓存，当作本次腾讯云失败，继续走现有大模型降级。
                            timing_log(&format!(
                                "file={label} stage=tencent result=invalid input={input_kind} raw={}",
                                raw_fields.len()
                            ));
                            tencent_error = Some(DEGENERATE_FIELDS_ERROR.to_string());
                        } else {
                            if write_cache_enabled {
                                let entry = CacheEntry {
                                    schema_version: CACHE_SCHEMA,
                                    saved_utc: chrono::Utc::now().to_rfc3339(),
                                    preset_name: preset_name.to_string(),
                                    item_names: item_names.to_vec(),
                                    fields: fields.clone(),
                                    raw_fields:
                                        crate::fields::strip_structural_placeholder_fields(
                                            &raw_fields,
                                        ),
                                    raw_text: raw.clone(),
                                    engine: Some("tencent".to_string()),
                                };
                                write_cache(cancel, || save_cache(app, &ckey, &entry));
                            }

                            return tencent_ok(
                                path,
                                fields,
                                raw,
                                false,
                                Some("tencent".to_string()),
                            );
                        }
                    }
                    Err(te) => {
                        let shown = te.display();
                        timing_log(&format!(
                            "file={label} stage=tencent result=err input={input_kind} json={json_ms}ms slot_wait={slot_ms}ms request={}ms payload={}B code={} err={}",
                            t_call.elapsed().as_millis(),
                            payload.len(),
                            te.code,
                            shown.chars().take(200).collect::<String>()
                        ));
                        if te.code.contains("ImageNoText") {
                            // 腾讯云连接正常、只是没识别到文字：不回退（避免同一文件双重计费）
                            return err_result(file_path, shown);
                        }
                        tencent_error = Some(shown);
                    }
                }
            }
        }
    }

    // ===== 大模型（开关开着才参与；都开时腾讯云失败后走到这）=====
    if use_llm {
        return recognize_with_llm(
            app,
            file_path,
            &media,
            item_names,
            preset_name,
            write_cache_enabled,
            &ckey,
            tencent_error.as_deref(),
            cancel,
        )
        .await;
    }

    // 走到这 = 腾讯云开着但失败、大模型关闭
    err_result(file_path, tencent_error.unwrap_or_default())
}

/// 普通单文件识别：优先读缓存，真实识别成功后写缓存。
pub async fn recognize_one(
    app: &tauri::AppHandle,
    file_path: &str,
    item_names: &[String],
    preset_name: &str,
) -> OcrFileResult {
    recognize_one_with(app, file_path, item_names, preset_name, true, true, None).await
}

/// 强制刷新单文件：跳过缓存读取；成功后覆盖同键缓存。取消后不再提交缓存。
pub async fn recognize_one_refresh(
    app: &tauri::AppHandle,
    file_path: &str,
    item_names: &[String],
    preset_name: &str,
    cancel: &OcrCancelToken,
) -> OcrFileResult {
    recognize_one_with(
        app,
        file_path,
        item_names,
        preset_name,
        false,
        true,
        Some(cancel),
    )
    .await
}

fn collect(group: &GroupInfo, fields: &mut Vec<OcrField>) {
    let Some(groups) = &group.groups else { return };
    for line_group in groups {
        let Some(lines) = &line_group.lines else { continue };
        for item in lines {
            let name = item
                .key
                .as_ref()
                .and_then(|k| k.auto_name.clone().or_else(|| k.config_name.clone()));
            let value = item.value.as_ref().and_then(|v| v.auto_content.clone());
            let Some(value) = value else { continue };
            if value.trim().is_empty() {
                continue;
            }
            fields.push(OcrField {
                name: match name {
                    Some(n) if !n.trim().is_empty() => n.trim().to_string(),
                    _ => "文本".to_string(),
                },
                value: value.trim().to_string(),
            });
        }
    }
}

// ===== Test connection =====

pub async fn test_connection() -> String {
    let (secret_id, secret_key) = match read_secrets() {
        Ok(pair) => pair,
        Err(msg) => return msg,
    };
    let tiny_png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    let req = serde_json::json!({
        "ImageBase64": tiny_png,
        "ConfigId": "General",
        "ItemNamesShowMode": true,
    });
    let payload = serde_json::to_string(&req).unwrap_or_default();
    match call_tencent(&secret_id, &secret_key, &payload).await {
        Ok(_) => "连接正常".to_string(),
        Err(te) => {
            if te.code.contains("UnOpenError") {
                format!(
                    "服务未开通：请先在腾讯云控制台开通「文字识别」后再试（{}）",
                    te.display()
                )
            } else if te.code.starts_with("FailedOperation") {
                format!("连接正常（认证有效，服务返回：{}）", te.display())
            } else {
                format!("连接失败：{}", te.display())
            }
        }
    }
}

// ===== 缓存管理 =====

pub fn cache_count(app: &tauri::AppHandle) -> u32 {
    match cache_dir(app) {
        Some(dir) => {
            if !dir.exists() {
                return 0;
            }
            std::fs::read_dir(dir)
                .map(|it| {
                    it.filter_map(|e| e.ok())
                        .filter(|e| e.path().extension().and_then(|x| x.to_str()) == Some("json"))
                        .count() as u32
                })
                .unwrap_or(0)
        }
        None => 0,
    }
}

pub fn cache_clear(app: &tauri::AppHandle) -> u32 {
    let mut removed = 0u32;
    if let Some(dir) = cache_dir(app)
        && let Ok(entries) = std::fs::read_dir(&dir)
    {
        for e in entries.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) == Some("json")
                && std::fs::remove_file(&p).is_ok()
            {
                removed += 1;
            }
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    fn field(name: &str, value: &str) -> OcrField {
        OcrField {
            name: name.to_string(),
            value: value.to_string(),
        }
    }

    fn cache_entry(fields: Vec<OcrField>, raw_fields: Vec<OcrField>) -> CacheEntry {
        CacheEntry {
            schema_version: CACHE_SCHEMA,
            saved_utc: String::new(),
            preset_name: "医疗器械".to_string(),
            item_names: vec!["标题".to_string(), "生产日期".to_string()],
            fields,
            raw_fields,
            raw_text: String::new(),
            engine: Some("tencent".to_string()),
        }
    }

    #[test]
    fn degenerate_cache_entries_are_rejected() {
        let anomaly = cache_entry(
            vec![field("key", "制造日期")],
            vec![field("key", "制造日期"), field("value", "不存在")],
        );
        assert!(!cache_entry_is_usable(&anomaly));

        // RawFields 为空的旧缓存也要按 Fields 兜底校验
        let legacy_anomaly = cache_entry(vec![field("key", "制造日期")], vec![]);
        assert!(!cache_entry_is_usable(&legacy_anomaly));

        let normal = cache_entry(
            vec![field("标题", "成品检验报告"), field("单据号", "XS1")],
            vec![
                field("key", "制造日期"),
                field("标题", "成品检验报告"),
                field("单据号", "XS1"),
            ],
        );
        assert!(cache_entry_is_usable(&normal));

        let empty = cache_entry(vec![], vec![]);
        assert!(cache_entry_is_usable(&empty));
    }
}
