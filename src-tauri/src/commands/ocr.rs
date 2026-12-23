//! OCR 相关 command：批量识别、缓存命中探测、测试连接、缓存管理。

use std::time::Instant;

use serde::Serialize;
use tauri::AppHandle;

use crate::ocr;

#[tauri::command]
pub async fn ocr_recognize_batch(
    app: AppHandle,
    paths: Vec<String>,
    item_names: Vec<String>,
    preset_name: String,
) -> Result<ocr::OcrBatchResult, String> {
    let batch_start = Instant::now();
    // 并发识别（并发数 / QPS 由 ocr.rs 的限流闸门统一控制），
    // handle 按拖入顺序收集，结果顺序与请求一致
    let mut handles = Vec::with_capacity(paths.len());
    for p in &paths {
        let app = app.clone();
        let path = p.clone();
        let item_names = item_names.clone();
        let preset_name = preset_name.clone();
        handles.push(tauri::async_runtime::spawn(async move {
            ocr::recognize_one(&app, &path, &item_names, &preset_name, true).await
        }));
    }

    let mut files = Vec::with_capacity(handles.len());
    let mut warnings = Vec::new();
    let mut cache_hits = 0u32;
    for (i, handle) in handles.into_iter().enumerate() {
        let res = handle.await.map_err(|e| format!("识别任务失败：{e}"))?;
        if res.from_cache {
            cache_hits += 1;
        }
        if let Some(err) = &res.error {
            let name = std::path::Path::new(&paths[i])
                .file_name()
                .unwrap_or_default()
                .to_string_lossy();
            warnings.push(format!("{}：{}", name, err));
        }
        files.push(res);
    }

    // 有文件走了大模型通道时，给一条汇总提示（逐文件的引擎标记在 engine 字段里）
    let llm_used = files
        .iter()
        .filter(|f| f.engine.as_deref() == Some("llm"))
        .count();
    if llm_used > 0 {
        warnings.push(format!("{llm_used} 个文件由大模型识别"));
    }

    ocr::timing_log(&format!(
        "batch stage=done files={} cache_hits={cache_hits} llm_used={llm_used} warnings={} total={}ms",
        files.len(),
        warnings.len(),
        batch_start.elapsed().as_millis()
    ));

    Ok(ocr::OcrBatchResult {
        files,
        warnings,
        cache_hits,
    })
}

/// 缓存命中探测结果（悬浮球 drop-hint 显示「已命中缓存 x/N」用）
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrCacheProbe {
    pub hits: u32,
    pub total: u32,
    /// 这批文件在其他预设下已有的缓存预设名（解释「为什么 0 命中」用）
    pub other_presets: Vec<String>,
}

/// 批量探测缓存命中数。只读不改缓存，不发起网络请求。
///
/// 要逐文件读盘 + 算 MD5（判断缓存键），所以放到阻塞线程池，不占界面线程。
#[tauri::command]
pub async fn ocr_cache_hits(
    app: AppHandle,
    paths: Vec<String>,
    preset_name: String,
    item_names: Vec<String>,
) -> OcrCacheProbe {
    let total = paths.len() as u32;
    let probe_start = Instant::now();
    let probe = tauri::async_runtime::spawn_blocking(move || {
        ocr::cache_hits_for(&app, &paths, &preset_name, &item_names)
    })
    .await;
    // 探测只是提示用，任务失败按「没命中」处理
    let (hits, other_presets) = probe
        .map(|r| (r.hits, r.other_presets))
        .unwrap_or((0, Vec::new()));
    ocr::timing_log(&format!(
        "batch stage=cache_probe files={total} hits={hits} other_presets={} duration={}ms",
        other_presets.len(),
        probe_start.elapsed().as_millis()
    ));
    OcrCacheProbe {
        hits,
        total,
        other_presets,
    }
}

#[tauri::command]
pub async fn ocr_test_connection() -> String {
    ocr::test_connection().await
}

/// 测试大模型连接（读 config.json 的 Llm 配置 + LLM_API_KEY 环境变量）
#[tauri::command]
pub async fn llm_test_connection(app: AppHandle) -> String {
    crate::llm::test_connection(&app).await
}

#[tauri::command]
pub fn ocr_cache_count(app: AppHandle) -> u32 {
    ocr::cache_count(&app)
}

#[tauri::command]
pub fn ocr_cache_clear(app: AppHandle) -> u32 {
    ocr::cache_clear(&app)
}
