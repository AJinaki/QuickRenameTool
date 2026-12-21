//! 置顶守卫（最小版）。
//!
//! `alwaysOnTop` 只是 `HWND_TOPMOST`，两个 topmost 窗口之间谁最后被激活谁在上，
//! 所以被 WPS / 资源管理器盖住是系统语义，只能主动重抬 Z 序。
//!
//! 这里只做 1 秒轮询 + 遮挡判断。完整版（`SetWinEventHook(EVENT_SYSTEM_FOREGROUND)`
//! 即时响应）留到 MVP 的 P5，避免 spike 阶段引入消息循环相关的风险。

use std::time::Duration;

use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetWindowRect, SetWindowPos, WindowFromPoint, HWND_TOPMOST, SWP_NOACTIVATE,
    SWP_NOMOVE, SWP_NOSIZE,
};

use super::hwnd;

/// 这些类名不算「遮挡」：桌面、任务栏、系统菜单、输入法候选框等
const IGNORED_CLASSES: &[&str] = &[
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "#32768",
    "tooltips_class32",
    "Windows.UI.Core.CoreWindow",
    "MultitaskingViewFrame",
    "ForegroundStaging",
];

pub fn start(hwnd_raw: isize) {
    if hwnd_raw == 0 {
        return;
    }
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(1000));
        ensure_topmost(hwnd_raw);
    });
}

fn ensure_topmost(hwnd_raw: isize) {
    let h = hwnd(hwnd_raw);

    unsafe {
        let mut rect = RECT::default();
        if GetWindowRect(h, &mut rect).is_err() {
            return;
        }

        let center = POINT {
            x: (rect.left + rect.right) / 2,
            y: (rect.top + rect.bottom) / 2,
        };

        let under = WindowFromPoint(center);
        if under.0.is_null() || under.0 == h.0 {
            return;
        }
        if is_ignored(under) {
            return;
        }

        let _ = SetWindowPos(
            h,
            Some(HWND_TOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
    }
}

unsafe fn is_ignored(h: HWND) -> bool {
    let mut buf = [0u16; 256];
    let len = unsafe { GetClassNameW(h, &mut buf) };
    if len <= 0 {
        return true;
    }
    let class = String::from_utf16_lossy(&buf[..len as usize]);
    IGNORED_CLASSES.iter().any(|c| *c == class)
}
