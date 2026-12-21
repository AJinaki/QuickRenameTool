//! HTML5 拖放的"路径旁路"桥（WebView2 专属）。
//!
//! ## 背景
//!
//! 球窗口 `dragDropEnabled: false`，拖放交互完全走 HTML5 事件
//! （`useFileDrop.ts`）。代价：`dataTransfer.files` 只有文件名和内容，
//! **没有磁盘绝对路径**，重命名窗口因此拿不到目标文件。
//!
//! wry 0.58 没有暴露 `AdditionalObjects`，所以这里经 Tauri 的
//! `with_webview` 拿到 `ICoreWebView2`，**自行**再注册一个
//! `WebMessageReceived` handler（wry 的 handler 依旧在，两者互不干扰）。
//!
//! ## 链路
//!
//! 1. 前端在 `drop` 处理器里同步调用
//!    `window.chrome.webview.postMessageWithAdditionalObjects(JSON.stringify({type}), files)`
//!    —— payload **必须是 JSON 字符串**：wry 的 IPC handler 用
//!    `TryGetWebMessageAsString` 读消息，传对象会被它 `?` 掉；
//! 2. 本模块的 handler 收到消息后，从
//!    `ICoreWebView2WebMessageReceivedEventArgs2::AdditionalObjects()` 取出对象集合；
//! 3. 逐项 `cast::<ICoreWebView2File>()`，`Path()` 读绝对路径
//!    （非 File 对象、路径为空的对象都跳过）；
//! 4. 去重后交 `commands::file_paths::emit_paths` 广播事件（悬浮球等它回来才发起 OCR）。
//!
//! 这条消息是字符串，所以 wry 自己的 IPC handler 也会收到它，最终在 Tauri 的
//! IPC 解析处失败（没有 `cmd` 等字段）—— Tauri 只往页面打一条
//! `console.error("JSON error: missing field ...")`，无其它副作用
//! （tauri `ipc/protocol.rs` 的 `Err(e) => webview.eval(console.error(...))` 分支）。
//! 即每条旁路消息都会在控制台留下这一行噪音，属预期。
//!
//! 反方向不冲突：Tauri 的 `invoke` 优先走 `ipc://` 自定义协议（Windows 上是发往
//! `http://ipc.localhost/…` 的 fetch），**不经过** `WebMessageReceived`；只有该协议
//! 失败时才回退到 `window.ipc.postMessage`，而那条消息里没有本桥的 `type`，
//! 会被下面的过滤放行。
//!
//! ## 兼容性
//!
//! `ICoreWebView2File` / `AdditionalObjects` 自 WebView2 运行时
//! **1.0.1774.30** 起可用。接口查询失败时只记日志、返回空列表，
//! 绝不 panic —— 旧运行时下本桥静默失效，HTML5 交互不受影响。
//!
//! 实测补充（运行时 158.0.4370.45）：
//! - 消息不带附加对象时，`AdditionalObjects()` 返回 **S_OK 但出参为 null**，
//!   windows-rs 把它包成 code == S_OK 的 `Err`，下面单独识别；
//! - 页面内 `new File()` 出来的 File 不在磁盘上，`postMessageWithAdditionalObjects`
//!   会在 JS 侧直接抛 TypeError，根本到不了 Rust —— 所以"空路径"分支是防御性的，
//!   给行为不同的运行时版本兜底（Blob 则能送达，走下面的"非 File 对象"分支）。

use std::{collections::HashSet, path::PathBuf};

use tauri::{AppHandle, Manager, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Controller, ICoreWebView2Environment, ICoreWebView2Environment2,
    ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs,
    ICoreWebView2WebMessageReceivedEventArgs2,
};
// handler 类型在 webview2_com 根命名空间，不在 Win32 下
use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
use windows::core::{Interface, PWSTR};

/// 旁路消息的 type 字段 —— 必须与前端 `useFileDrop.ts` 的
/// `BYPASS_MESSAGE_TYPE` 一致。带 `qrt:` 命名空间，避免和其它消息混淆。
const MESSAGE_TYPE: &str = "qrt:file-drop-path";

/// 给 app 里**所有** webview 挂旁路 handler。
///
/// 球窗口是当前唯一会拖文件的窗口；rename 窗口将来若也接 HTML5 拖放，
/// 无需再改这里。handler 只认 `MESSAGE_TYPE`，对其它窗口是纯休眠代码。
pub fn install(app: &AppHandle) {
    for (label, win) in app.webview_windows() {
        install_on(app, &label, win);
    }
}

fn install_on(app: &AppHandle, label: &str, win: WebviewWindow) {
    let app = app.clone();
    let label_in_closure = label.to_string();

    let result = win.with_webview(move |wv| {
        let controller: ICoreWebView2Controller = wv.controller();
        attach_handler(&app, &label_in_closure, controller, wv.environment());
    });

    if let Err(e) = result {
        eprintln!("[file_drop] {label}: with_webview 调度失败，旁路未挂载: {e}");
    }
}

fn attach_handler(
    app: &AppHandle,
    label: &str,
    controller: ICoreWebView2Controller,
    environment: ICoreWebView2Environment,
) {
    // 报一下运行时版本：旁路要求 ≥ 1.0.1774.30，不足时下面的接口查询会失败，
    // 到时候这行就是判断依据。
    eprintln!(
        "[file_drop] {label}: WebView2 运行时 {}（旁路需要 ≥ 1.0.1774.30）",
        runtime_version(&environment)
    );

    let core = match unsafe { controller.CoreWebView2() } {
        Ok(core) => core,
        Err(e) => {
            eprintln!("[file_drop] {label}: 拿不到 CoreWebView2，旁路未挂载: {e}");
            return;
        }
    };

    let app = app.clone();
    let label_in_closure = label.to_string();
    let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
        handle_message(&app, &label_in_closure, args);
        Ok(())
    }));

    let mut token = 0i64;
    if let Err(e) = unsafe { core.add_WebMessageReceived(&handler, &mut token) } {
        eprintln!("[file_drop] {label}: add_WebMessageReceived 失败: {e}");
    }
}

/// 单条消息的处理主体。不是我们的消息一律静默放行；失败只记日志，
/// 不让 Err 从 handler 冒出去（wry 自己的 handler 也挂在这个事件上）。
fn handle_message(
    app: &AppHandle,
    label: &str,
    args: Option<ICoreWebView2WebMessageReceivedEventArgs>,
) {
    let Some(args) = args else {
        return;
    };

    // 只认字符串消息（前端发的是 JSON.stringify 的结果）
    let mut raw = PWSTR::null();
    if unsafe { args.TryGetWebMessageAsString(&mut raw) }.is_err() {
        return;
    }
    if !is_bypass_message(&take_pwstr(raw)) {
        return;
    }

    let paths = collect_paths(&args, label);
    if paths.is_empty() {
        eprintln!("[file_drop] {label}: 没有读出任何路径");
    } else {
        eprintln!("[file_drop] {label}: 读出 {} 条路径:", paths.len());
        for path in &paths {
            eprintln!("[file_drop] {label}:   {}", path.display());
        }
    }

    crate::commands::file_paths::emit_paths(app, paths);
}

/// WebView2 运行时版本号；连 `Environment2` 都查询不到（运行时极旧）时返回"未知"。
fn runtime_version(environment: &ICoreWebView2Environment) -> String {
    let mut version = PWSTR::null();
    let read = environment
        .cast::<ICoreWebView2Environment2>()
        .ok()
        .and_then(|env2| unsafe { env2.BrowserVersionString(&mut version) }.ok())
        .is_some();
    let version = if read { take_pwstr(version) } else { String::new() };
    if version.is_empty() {
        "未知".to_string()
    } else {
        version
    }
}

/// 判断一条消息文本是不是我们的旁路消息：只认 JSON 对象的 `type` 字段。
fn is_bypass_message(raw: &str) -> bool {
    match serde_json::from_str::<serde_json::Value>(raw) {
        Ok(serde_json::Value::Object(map)) => {
            map.get("type").and_then(|t| t.as_str()) == Some(MESSAGE_TYPE)
        }
        _ => false,
    }
}

/// 从 AdditionalObjects 收集真实路径，返回已去重的绝对路径。
///
/// 三种"读不到"的情况分开处理、各记一条日志，任何一种都不 panic：
/// - **查询失败**：运行时低于 1.0.1774.30 时没有 `EventArgs2`，cast 失败；
/// - **AdditionalObjects 为空**：消息没带对象（实测运行时 158 是 S_OK + null 出参）；
/// - **Path() 返回空串**：没有磁盘路径的 File（运行时 158 在 JS 侧就拒掉这类对象，
///   此分支是给其它版本兜底的）。
///
/// 另外集合里可能混进非 File 对象（Blob），`cast` 失败就跳过。
fn collect_paths(args: &ICoreWebView2WebMessageReceivedEventArgs, label: &str) -> Vec<PathBuf> {
    let Some(args2) = or_none_log(
        args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>(),
        label,
        "EventArgs2 出参为 null",
        "查询 EventArgs2 失败（运行时低于 1.0.1774.30？）",
    ) else {
        return Vec::new();
    };

    let Some(objects) = or_none_log(
        // 实测（运行时 158）：消息不带附加对象时返回 S_OK 但出参为 null
        unsafe { args2.AdditionalObjects() },
        label,
        "AdditionalObjects 为空（出参为 null）",
        "读 AdditionalObjects 失败",
    ) else {
        return Vec::new();
    };

    let mut count = 0u32;
    if let Err(e) = unsafe { objects.Count(&mut count) } {
        eprintln!("[file_drop] {label}: 读 AdditionalObjects 数量失败: {e}");
        return Vec::new();
    }
    if count == 0 {
        eprintln!("[file_drop] {label}: AdditionalObjects 为空");
        return Vec::new();
    }

    let mut raw = Vec::with_capacity(count as usize);
    let mut empty_paths = 0u32;
    for i in 0..count {
        // 集合里也可能混有非 File 对象（Blob 等）：取值或 QueryInterface 失败就跳过
        let Ok(file) = (unsafe { objects.GetValueAtIndex(i) })
            .and_then(|obj| obj.cast::<ICoreWebView2File>())
        else {
            eprintln!("[file_drop] {label}: 第 {i} 项不是 ICoreWebView2File，跳过");
            continue;
        };

        let mut path = PWSTR::null();
        match unsafe { file.Path(&mut path) } {
            // `take_pwstr` 对空指针返回空串，所以 null 与空串走同一分支
            Ok(()) => {
                let path = take_pwstr(path);
                if path.is_empty() {
                    empty_paths += 1;
                } else {
                    raw.push(PathBuf::from(path));
                }
            }
            Err(e) => eprintln!("[file_drop] {label}: 第 {i} 项读 Path 失败: {e}"),
        }
    }

    if empty_paths > 0 {
        eprintln!(
            "[file_drop] {label}: {empty_paths}/{count} 项的 Path() 为空（页面内生成的 File 没有磁盘路径），已跳过"
        );
    }
    dedupe_absolute(raw)
}

/// COM 调用成功（S_OK）却给出参写了 null 时，windows-rs 的 `from_abi` 会返回一个
/// code 为 S_OK 的 `Err`（`Error::empty()`）。这种"Err"不是失败，只是没有东西可取。
fn is_null_out_param(e: &windows::core::Error) -> bool {
    e.code().is_ok()
}

/// 一次 COM 调用的三种结局归一化成 `Option`，并把两种"没有"分开记日志：
/// 成功 → `Some`；S_OK + null 出参 → `None`（记 `on_null`）；真失败 → `None`（记 `on_err`）。
fn or_none_log<T>(
    result: windows::core::Result<T>,
    label: &str,
    on_null: &str,
    on_err: &str,
) -> Option<T> {
    match result {
        Ok(value) => Some(value),
        Err(e) if is_null_out_param(&e) => {
            eprintln!("[file_drop] {label}: {on_null}");
            None
        }
        Err(e) => {
            eprintln!("[file_drop] {label}: {on_err}: {e}");
            None
        }
    }
}

/// 去重并只保留绝对路径，保持首次出现的顺序。
///
/// `Path()` 承诺返回绝对路径；相对路径对重命名没有意义，宁可丢弃也不往上送。
fn dedupe_absolute(paths: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    paths
        .into_iter()
        .filter(|p| p.is_absolute() && seen.insert(p.clone()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bypass_message_is_recognized_by_type() {
        assert!(is_bypass_message(r#"{"type":"qrt:file-drop-path"}"#));
    }

    #[test]
    fn other_messages_are_ignored() {
        // Tauri 经 window.ipc.postMessage 发的 IPC 消息长得是这样
        let tauri_ipc = r#"{"cmd":"show_ball","callback":1,"error":2,"payload":{}}"#;
        assert!(!is_bypass_message(tauri_ipc));
        assert!(!is_bypass_message(r#"{"type":"something-else"}"#));
        assert!(!is_bypass_message(r#""qrt:file-drop-path""#));
        assert!(!is_bypass_message("not json"));
        assert!(!is_bypass_message(""));
    }

    #[test]
    fn duplicates_are_removed_in_first_seen_order() {
        let raw = vec![
            PathBuf::from(r"C:\a.png"),
            PathBuf::from(r"C:\b.png"),
            PathBuf::from(r"C:\a.png"),
            PathBuf::from(r"C:\b.png"),
        ];
        let deduped = dedupe_absolute(raw);
        assert_eq!(
            deduped,
            vec![PathBuf::from(r"C:\a.png"), PathBuf::from(r"C:\b.png")]
        );
    }

    #[test]
    fn relative_paths_are_dropped() {
        let raw = vec![
            PathBuf::from(r"C:\abs.png"),
            PathBuf::from(r"rel.png"),
            PathBuf::from(r"\rooted-but-no-drive.png"),
        ];
        assert_eq!(dedupe_absolute(raw), vec![PathBuf::from(r"C:\abs.png")]);
    }

    #[test]
    fn empty_input_gives_empty_output() {
        assert!(dedupe_absolute(Vec::new()).is_empty());
    }

    #[test]
    fn only_success_code_counts_as_null_out_param() {
        // S_OK + null 出参：不是失败
        assert!(is_null_out_param(&windows::core::Error::empty()));
        // 真正的失败码不能被当成"没有对象"
        let real = windows::core::Error::from_hresult(windows::core::HRESULT::from_win32(2));
        assert!(!is_null_out_param(&real));
    }

    #[test]
    fn com_outcomes_are_normalized_without_panicking() {
        // 成功
        assert_eq!(or_none_log::<u32>(Ok(7), "t", "null", "err"), Some(7));
        // S_OK + null 出参：安全地当成"没有"
        let null = windows::core::Error::empty();
        assert_eq!(or_none_log::<u32>(Err(null), "t", "null", "err"), None);
        // 真失败（例如旧运行时上 QI 返回 E_NOINTERFACE = 0x80004002）：同样安全返回，不 panic
        let no_interface = windows::core::HRESULT(-2147467262);
        let err = windows::core::Error::from_hresult(no_interface);
        assert!(err.code().is_err());
        assert_eq!(or_none_log::<u32>(Err(err), "t", "null", "err"), None);
    }
}
