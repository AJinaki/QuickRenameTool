//! 悬浮球 → 重命名页的请求：这次重命名用哪个预设、哪些文件、识别结果是什么。
//!
//! 注意与 `rename.rs` 无关：那边是对磁盘文件的真实重命名操作，
//! 这里只是传参的暂存状态（名字相近，职责完全不同）。
//!
//! 数据流：
//! 1. 悬浮球把文件拖到某个预设节点上，等 OCR 识别完，调
//!    `open_rename_window(presetName, paths, ocr)`；
//! 2. `commands::window` 把 [`RenameRequest`] 存进 [`RenameRequestState`] 并广播
//!    `qrt:rename-request`；
//! 3. 重命名页监听这个事件；挂载时另用 `take_rename_request` 补拉一次，
//!    兜住监听器注册完成之前发生的请求（取后即清）。
//!
//! 与 `file_paths.rs` 的分工：那边只负责把拖入文件的真实路径广播给悬浮球
//! （悬浮球等它回来才发起识别）；这里管的是识别完之后交给重命名页的整套请求。

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::ocr::OcrBatchResult;

/// 广播事件名 —— 必须与前端 `ipc.ts` 的 `RENAME_REQUEST_EVENT` 一致。
pub const RENAME_REQUEST_EVENT: &str = "qrt:rename-request";

/// 悬浮球交给重命名页的一次请求（每次整体替换）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameRequest {
    /// 这次用的预设名；`None` 表示用默认预设
    pub preset_name: Option<String>,
    /// 这次拖入的真实路径（已按支持的类型过滤）；为空 = 没拿到可用的磁盘路径
    pub paths: Vec<String>,
    /// OCR 识别结果；`None` = 整批识别失败，重命名页按「无识别内容」处理
    pub ocr: Option<OcrBatchResult>,
}

/// 最近一次请求（每次请求整体替换）。
#[derive(Default)]
pub struct RenameRequestState(Mutex<Option<RenameRequest>>);

impl RenameRequestState {
    fn set(&self, request: Option<RenameRequest>) {
        *self.lock() = request;
    }

    /// 取走当前请求（取后即清）。
    fn take(&self) -> Option<RenameRequest> {
        std::mem::take(&mut *self.lock())
    }

    /// 锁里只是一次赋值，就算被污染也照样可用，没必要跟着 panic。
    fn lock(&self) -> std::sync::MutexGuard<'_, Option<RenameRequest>> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// 重命名页挂载时调用：取走最近一次请求。
#[tauri::command]
pub fn take_rename_request(state: State<'_, RenameRequestState>) -> Option<RenameRequest> {
    state.take()
}

/// `open_rename_window` 侧的统一出口：存状态 + 广播给所有窗口。
pub fn set_and_emit(app: &AppHandle, request: RenameRequest) {
    if let Some(state) = app.try_state::<RenameRequestState>() {
        state.set(Some(request.clone()));
    }
    let _ = app.emit(RENAME_REQUEST_EVENT, request);
}
