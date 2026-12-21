//! 窗口相关 command。命令层只做参数校验与转发，Win32 细节全在 `platform`。

use tauri::{AppHandle, Manager, PhysicalPosition, WebviewWindow};

use crate::commands::rename_request::RenameRequest;
use crate::config::{self, BallState};
use crate::ocr;
use crate::platform;

fn ball_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window("ball")
        .ok_or_else(|| "找不到 ball 窗口".to_string())
}

/// ball 窗口的 Win32 句柄（isize）；窗口不存在或句柄拿不到时为 None。
#[cfg(windows)]
fn ball_hwnd(app: &AppHandle) -> Option<isize> {
    let ball = app.get_webview_window("ball")?;
    Some(ball.hwnd().ok()?.0 as isize)
}

/// 前端首帧画完后调用：无激活显示，压掉冷启动白闪。
#[tauri::command]
pub fn show_ball(app: AppHandle) -> Result<(), String> {
    let win = ball_window(&app)?;
    #[cfg(windows)]
    {
        let raw = win.hwnd().map_err(|e| e.to_string())?.0 as isize;
        platform::windows::ball_window::show_no_activate(raw);
    }
    #[cfg(not(windows))]
    {
        win.show().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 上报展开态：收起时只有球附近参与命中，展开时整窗参与。
#[tauri::command]
pub fn set_ball_open(open: bool) {
    #[cfg(windows)]
    platform::windows::ball_window::set_open(open);
    #[cfg(not(windows))]
    let _ = open;
}

/// 物理像素定位（拖动时高频调用）
#[tauri::command]
pub fn move_ball_to(app: AppHandle, x: i32, y: i32) -> Result<(), String> {
    let win = ball_window(&app)?;
    win.set_position(PhysicalPosition::new(x, y))
        .map_err(|e| e.to_string())
}

/// 落盘球心逻辑坐标
#[tauri::command]
pub fn save_ball_position(app: AppHandle, center_x: f64, center_y: f64) -> Result<(), String> {
    config::save(
        &app,
        &BallState {
            center_x,
            center_y,
        },
    )
}

/// L3 对比用：切换穿透实现（hittest / region）
#[tauri::command]
pub fn set_passthrough_mode(mode: String) {
    #[cfg(windows)]
    platform::windows::ball_window::set_region_mode(mode == "region");
    #[cfg(not(windows))]
    let _ = mode;
}

/// 藏起悬浮球。
///
/// 不能用 Tauri 的 `ball.hide()`：球是用原生 `ShowWindow` 显示的（见 [`show_ball`]），
/// 窗口库的可见性标志一直停在「隐藏」，`hide()` 发现标志没变化就直接返回，球其实还在屏幕上。
/// 所以隐藏也必须走原生路径。
fn hide_ball(app: &AppHandle) {
    #[cfg(windows)]
    {
        if let Some(raw) = ball_hwnd(app) {
            platform::windows::ball_window::hide(raw);
            return;
        }
    }
    // Windows 上拿不到句柄才走到这里（其它平台永远走这里）：退回 Tauri 的 hide()
    let _ = app.get_webview_window("ball").map(|ball| ball.hide());
}

/// 让悬浮球回来：无激活显示，避免关闭面板后抢走前台焦点。
fn show_ball_no_activate(app: &AppHandle) {
    #[cfg(windows)]
    {
        if let Some(raw) = ball_hwnd(app) {
            platform::windows::ball_window::show_no_activate(raw);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = app.get_webview_window("ball").map(|ball| ball.show());
    }
}

/// 打开面板窗口（重命名 / 设置）：显示 + 聚焦，并把悬浮球藏起来。
///
/// 必须藏球：球窗口是 `alwaysOnTop`，不藏会一直压在面板上面。
fn open_panel(app: &AppHandle, label: &str) -> Result<(), String> {
    hide_ball(app);
    let win = app
        .get_webview_window(label)
        .ok_or_else(|| format!("找不到 {label} 窗口"))?;
    win.show().map_err(|e| e.to_string())?;
    win.set_focus().map_err(|e| e.to_string())
}

/// 关闭面板窗口（hide 而非 close，下次复用），并让悬浮球回来。
fn close_panel(app: &AppHandle, label: &str) -> Result<(), String> {
    let win = app
        .get_webview_window(label)
        .ok_or_else(|| format!("找不到 {label} 窗口"))?;
    win.hide().map_err(|e| e.to_string())?;

    show_ball_no_activate(app);
    Ok(())
}

/// 打开重命名窗口，并把这次重命名的请求一起交过去：预设名（`None` = 默认预设）、
/// 文件路径、悬浮球已经做完的 OCR 结果。
///
/// 请求先于 `show()` 送达：重命名页收到事件时窗口还是隐藏的，
/// 等窗口露出来，页面里已经是这次请求的内容。
/// 识别由悬浮球做完（见前端 FloatingBall），重命名页不再自己发起识别。
#[tauri::command]
pub fn open_rename_window(
    app: AppHandle,
    preset_name: Option<String>,
    paths: Vec<String>,
    ocr: Option<ocr::OcrBatchResult>,
) -> Result<(), String> {
    super::rename_request::set_and_emit(
        &app,
        RenameRequest {
            preset_name,
            paths,
            ocr,
        },
    );
    open_panel(&app, "rename")
}

/// 关闭重命名窗口。
#[tauri::command]
pub fn close_rename_window(app: AppHandle) -> Result<(), String> {
    close_panel(&app, "rename")
}

/// 打开设置窗口。
#[tauri::command]
pub fn open_settings_window(app: AppHandle) -> Result<(), String> {
    open_panel(&app, "settings")
}

/// 关闭设置窗口（保存和放弃都走这里，落盘与否由前端决定）。
#[tauri::command]
pub fn close_settings_window(app: AppHandle) -> Result<(), String> {
    close_panel(&app, "settings")
}

/// 「第二个实例启动了」的事件名 —— 前端 `ALREADY_RUNNING_EVENT` 必须与此一致。
const ALREADY_RUNNING_EVENT: &str = "qrt:already-running";

/// 第二个实例启动时调用（tauri-plugin-single-instance 的回调，注册见 lib.rs）。
///
/// 事件发给所有窗口，带一个「球在不在桌面上」：
/// - 在（没有面板开着）→ 球脉冲两下 + 提示「已在运行」；
/// - 不在（球被面板盖住时藏起来了）→ 由开着的那个面板提示。
///   这时不能把球叫出来：球是 alwaysOnTop，会压在面板上（见 [`open_panel`]）。
pub fn on_second_instance(app: &AppHandle) {
    use tauri::Emitter;

    let _ = app.emit(ALREADY_RUNNING_EVENT, ball_is_shown(app));
}

/// 球此刻在不在屏幕上。
///
/// 必须问系统（[`platform::windows::ball_window::is_shown`]）：
/// Tauri 的 `is_visible()` 对球永远是 false，原因见那边的注释。
fn ball_is_shown(app: &AppHandle) -> bool {
    #[cfg(windows)]
    {
        if let Some(raw) = ball_hwnd(app) {
            return platform::windows::ball_window::is_shown(raw);
        }
        return false;
    }
    // 其它平台没有原生显示那条路，tao 的标志是准的
    #[cfg(not(windows))]
    {
        app.get_webview_window("ball")
            .is_some_and(|ball| ball.is_visible().unwrap_or(false))
    }
}

/// 退出整个软件。
///
/// 先 destroy 所有窗口再退出事件循环，而不是直接 `app.exit(0)`：
/// `destroy()` 不走 `CloseRequested`，所以**以后新增的重命名页 / 设置页即使加了
/// 关闭拦截（比如"未保存，确定退出？"）也挡不住整体退出**，不会留下孤儿窗口或
/// 让进程赖着不退。
///
/// 约束（新增窗口时务必遵守）：重命名页、设置页必须留在**同一个 Tauri app、
/// 同一个进程**里。另起进程或做托盘驻留，这里就管不到它们了。
#[tauri::command]
pub fn app_exit(app: AppHandle) {
    for (_label, win) in app.webview_windows() {
        let _ = win.destroy();
    }
    app.exit(0);
}
