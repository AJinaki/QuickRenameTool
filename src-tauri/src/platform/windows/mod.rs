//! Windows 平台实现。macOS / Linux 的对应实现只留接口位，MVP 不要求可运行。

pub mod autostart;
pub mod ball_window;
pub mod env;
pub mod file_drop;
pub mod shell;
pub mod topmost;

use tauri::{AppHandle, LogicalPosition, Manager, WebviewWindow};
use windows::Win32::Foundation::HWND;

use crate::config;

/// 裸 isize → Win32 HWND。跨 crate 边界只传 isize（见 Cargo.toml 里 windows 的说明）。
pub(crate) fn hwnd(raw: isize) -> HWND {
    HWND(raw as *mut core::ffi::c_void)
}

pub fn init(app: &mut tauri::App) -> tauri::Result<()> {
    let win = app
        .get_webview_window("ball")
        .expect("配置里缺少 label=ball 的窗口");

    let raw = win.hwnd()?.0 as isize;
    let scale = win.scale_factor()?;

    ball_window::install(raw, scale);

    // HTML5 拖放的路径旁路（见 file_drop.rs）：给每个 webview 挂
    // WebMessageReceived handler，把 postMessageWithAdditionalObjects
    // 附带的 File 对象还原成磁盘绝对路径。
    file_drop::install(app.handle());

    let (cx, cy) = initial_center(app.handle());
    place_center(&win, cx, cy)?;

    ball_window::set_open(false);
    topmost::start(raw);

    // DPI 变化（跨屏拖动）时重算命中半径与区域
    win.on_window_event(move |event| {
        if let tauri::WindowEvent::ScaleFactorChanged { scale_factor, .. } = event {
            ball_window::set_scale(*scale_factor);
            ball_window::set_open(ball_window::is_open());
        }
    });

    Ok(())
}

/// 把球心放到指定逻辑坐标
pub fn place_center(win: &WebviewWindow, cx: f64, cy: f64) -> tauri::Result<()> {
    let half = ball_window::WINDOW_LOGICAL / 2.0;
    win.set_position(LogicalPosition::new(cx - half, cy - half))
}

/// 有存档就用存档；否则落主屏右下方（避开任务栏）。
fn initial_center(app: &AppHandle) -> (f64, f64) {
    if let Some(state) = config::load(app)
        && state.center_x > 0.0
        && state.center_y > 0.0
    {
        return (state.center_x, state.center_y);
    }

    if let Ok(Some(monitor)) = app.primary_monitor() {
        let size = monitor.size();
        let sf = monitor.scale_factor();
        let w = size.width as f64 / sf;
        let h = size.height as f64 / sf;
        return (w * 0.9, h * 0.78);
    }

    (1000.0, 700.0)
}
