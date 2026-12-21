//! 拖入文件的真实磁盘路径：读出来后广播给悬浮球。
//!
//! 数据流（见 `platform/windows/file_drop.rs`）：
//! 1. HTML5 `drop` 时前端把 `dataTransfer.files` 通过
//!    `postMessageWithAdditionalObjects` 旁路给 Rust；
//! 2. Rust 从 `ICoreWebView2File::Path()` 读出绝对路径，调 [`emit_paths`]
//!    广播 `qrt:dropped-file-paths` 事件；
//! 3. 悬浮球监听这个事件：drop 那一刻它手里只有文件名，等路径回来才发起 OCR
//!    （见 FloatingBall 的 `startRecognize`）。
//!
//! 这里不暂存：路径是「这一下拖入」的回执，只对此刻正在等它的那次拖入有意义，
//! 没有需要事后补拉的消费者。一次 drop 广播一组，列表内部已去重。

use std::path::PathBuf;

use tauri::{AppHandle, Emitter};

/// 广播事件名 —— 必须与前端 `ipc.ts` 的 `DROPPED_FILE_PATHS_EVENT` 一致。
pub const DROPPED_FILE_PATHS_EVENT: &str = "qrt:dropped-file-paths";

/// COM handler 侧的统一出口：把读出的真实路径广播给所有窗口。
///
/// 空列表也照常广播 —— 前端拿到空列表就知道"这次 drop 没有可用的磁盘路径"
/// （例如页面内生成的虚拟 File），而不是静默无响应。
pub fn emit_paths(app: &AppHandle, paths: Vec<PathBuf>) {
    let paths: Vec<String> = paths
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let _ = app.emit(DROPPED_FILE_PATHS_EVENT, serde_json::json!({ "paths": paths }));
}
