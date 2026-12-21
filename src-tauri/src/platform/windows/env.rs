//! 用户环境变量：直接读注册表 `HKCU\Environment`。
//!
//! 为什么不走 `std::env::var`：进程环境块是启动时刻的快照，用户 `setx` 之后
//! 必须重启程序才能读到新值；注册表是实时的，设置完立刻生效。
//! 注册表里读不到时回退到进程环境变量 —— 兼容设在系统级、或由启动方式注入的情况。

use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Registry::{
    HKEY_CURRENT_USER, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ, RegGetValueW,
};
use windows::core::{PCWSTR, w};

const ENV_KEY: PCWSTR = w!("Environment");

/// 读一个用户环境变量（REG_SZ；REG_EXPAND_SZ 按 RegGetValue 默认行为自动展开）。
/// 读不到、值为空都返回 None。
fn get(name: &str) -> Option<String> {
    let name_w: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();

    // 用户环境变量的值一般几十个字符，8KB 的 UTF-16 缓冲给足余量
    let mut buf = vec![0u16; 4096];
    let mut size = (buf.len() * 2) as u32;
    // SAFETY: 值名 / 子键以 NUL 结尾；缓冲与长度指针指向本地变量，调用期间有效
    let code = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            ENV_KEY,
            PCWSTR(name_w.as_ptr()),
            RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ,
            None,
            Some(buf.as_mut_ptr().cast()),
            Some(&mut size),
        )
    };
    if code.0 != ERROR_SUCCESS.0 {
        // 变量没设（ERROR_FILE_NOT_FOUND）或其它读失败：按没配置处理
        return None;
    }

    let units = &buf[..(size as usize) / 2];
    let value = String::from_utf16_lossy(units);
    let value = value.trim_end_matches('\0').trim();
    if value.is_empty() {
        None
    } else {
        Some(value.to_string())
    }
}

/// 用户环境变量优先，读不到再退回进程环境变量。
/// 返回的值已去首尾空白；两处都读不到或全空白时为 None。
pub fn get_with_fallback(name: &str) -> Option<String> {
    get(name).or_else(|| {
        std::env::var(name)
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_user_env_var_is_none() {
        // 没设置过的变量名：注册表和进程环境都读不到
        assert_eq!(get_with_fallback("QRT_DEFINITELY_NOT_SET_9271"), None);
    }

    #[test]
    fn fallback_reads_process_env() {
        unsafe {
            std::env::set_var("QRT_TEST_PROCESS_ENV_9271", "  hello  ");
        }
        let value = get_with_fallback("QRT_TEST_PROCESS_ENV_9271");
        unsafe {
            std::env::remove_var("QRT_TEST_PROCESS_ENV_9271");
        }
        assert_eq!(
            value.as_deref(),
            Some("hello"),
            "回退路径要读进程环境变量并去空白"
        );
    }
}
