//! 用系统默认的关联程序打开外部链接（ShellExecuteW）。
//!
//! 这一层只管「打开一个 URL」。哪些地址允许打开由命令层把关
//! （见 `commands/config.rs` 的 `open_external_url`）：ShellExecuteW 能启动任意
//! 已注册的协议处理器，不能把这个能力原样交给前端。

use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
use windows::core::{PCWSTR, w};

/// 用默认浏览器打开 `url`。
pub fn open_url(url: &str) -> Result<(), String> {
    let target: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();

    // SAFETY: 各字符串参数都是以 0 结尾的 UTF-16 指针，调用期间有效；
    // 不持有任何指针指向的数据
    let handle = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            PCWSTR(target.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };

    // ShellExecuteW 的约定：返回值 > 32 表示成功，否则就是错误码
    let code = handle.0 as isize;
    if code > 32 {
        Ok(())
    } else {
        Err(format!("打开链接失败（ShellExecute 错误码 {code}）"))
    }
}
