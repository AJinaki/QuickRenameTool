//! OCR 相关 command：批量识别、缓存命中探测、测试连接、缓存管理。

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::ocr::{self, OcrCancelToken, OcrFileResult};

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
            ocr::recognize_one(&app, &path, &item_names, &preset_name).await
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

/// 正在执行的单文件强制刷新任务（taskId → 取消令牌）。
/// `pending` 兜住「取消请求比开始命令先到」的 IPC 竞态：开始命令注册时立刻消费并取消。
#[derive(Default)]
pub struct RefreshTasks(Mutex<RefreshTaskRegistry>);

#[derive(Default)]
struct RefreshTaskRegistry {
    active: HashMap<String, OcrCancelToken>,
    pending: HashMap<String, Instant>,
}

impl RefreshTasks {
    fn lock(&self) -> std::sync::MutexGuard<'_, RefreshTaskRegistry> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn insert(&self, task_id: String, token: OcrCancelToken) {
        let mut registry = self.lock();
        let pre_cancelled = registry.pending.remove(&task_id).is_some();
        registry.active.insert(task_id, token.clone());
        drop(registry);
        if pre_cancelled {
            token.cancel();
        }
    }

    fn remove(&self, task_id: &str) {
        let mut registry = self.lock();
        registry.active.remove(task_id);
        registry.pending.remove(task_id);
    }

    fn cancel(&self, task_id: &str) -> bool {
        let mut registry = self.lock();
        if let Some(token) = registry.active.get(task_id) {
            let token = token.clone();
            drop(registry);
            token.cancel();
            return true;
        }
        // 任务尚未注册（或刚结束）：记住这次取消，开始命令注册时会立刻消费。
        // 只保留最近 30 秒，避免对已完成任务的迟到取消无限堆积。
        registry
            .pending
            .retain(|_, at| at.elapsed() < std::time::Duration::from_secs(30));
        registry.pending.insert(task_id.to_string(), Instant::now());
        true
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrRefreshOutcome {
    pub cancelled: bool,
    pub result: Option<OcrFileResult>,
}

/// 强制刷新单个文件的 OCR：跳过缓存读取，成功后覆盖缓存。
/// 取消通过 `ocr_cancel_refresh` 并发调用触发；被取消的调用返回 `cancelled: true`。
#[tauri::command]
pub async fn ocr_refresh_file(
    app: AppHandle,
    tasks: State<'_, RefreshTasks>,
    task_id: String,
    path: String,
    item_names: Vec<String>,
    preset_name: String,
) -> Result<OcrRefreshOutcome, String> {
    let token = OcrCancelToken::new();
    tasks.insert(task_id.clone(), token.clone());

    let work = ocr::recognize_one_refresh(&app, &path, &item_names, &preset_name, &token);
    tokio::pin!(work);

    let (cancelled, result) = tokio::select! {
        biased;
        _ = token.cancelled() => (true, None),
        res = &mut work => (token.is_cancelled(), Some(res)),
    };

    tasks.remove(&task_id);
    if cancelled {
        Ok(OcrRefreshOutcome {
            cancelled: true,
            result: None,
        })
    } else {
        Ok(OcrRefreshOutcome {
            cancelled: false,
            result,
        })
    }
}

/// 取消正在执行的单文件刷新任务（幂等；任务尚未注册时会先记下，注册时立即生效）
#[tauri::command]
pub fn ocr_cancel_refresh(tasks: State<'_, RefreshTasks>, task_id: String) -> bool {
    tasks.cancel(&task_id)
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
