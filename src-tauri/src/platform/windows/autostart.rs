//! 开机自启：写当前用户的 Run 注册表项。
//!
//! ```text
//! HKCU\Software\Microsoft\Windows\CurrentVersion\Run
//!   值名：QuickRenameTool-Rust
//!   数据："exe 完整路径"（带引号，路径里有空格时才会被当成一个整体）
//! ```
//!
//! 值名带 `-Rust` 后缀是为了和旧版（WPF，值名 `QuickRenameTool`）区分：
//! 两版并存时不会互相覆盖。写的是 HKCU，不需要管理员权限。
//!
//! 这一层只碰注册表。「自启动开没开」作为配置的一部分存在 `config.json` 的 `AutoStart`，
//! 但真正算数的是这里的注册表值 —— 设置页以注册表为准显示开关状态。

use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, WIN32_ERROR};
use windows::Win32::System::Registry::{
    RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW, HKEY,
    HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE, REG_SAM_FLAGS, REG_SZ,
};
use windows::core::{w, PCWSTR};

const RUN_KEY: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
const VALUE_NAME: PCWSTR = w!("QuickRenameTool-Rust");

/// Run 项里有没有我们的值
pub fn is_enabled() -> Result<bool, String> {
    unsafe {
        let key = match open_run_key(KEY_READ)? {
            Some(key) => key,
            // Run 项本身不存在：等于没开
            None => return Ok(false),
        };
        let code = RegQueryValueExW(key, VALUE_NAME, None, None, None, None);
        let _ = RegCloseKey(key);

        if code.0 == ERROR_SUCCESS.0 {
            Ok(true)
        } else if code.0 == ERROR_FILE_NOT_FOUND.0 {
            Ok(false)
        } else {
            Err(fail("查询开机自启", code))
        }
    }
}

/// 开：写入（或覆盖为）当前 exe 的路径；关：删除值。
pub fn set_enabled(enabled: bool) -> Result<(), String> {
    unsafe {
        let key = match open_run_key(KEY_SET_VALUE)? {
            Some(key) => key,
            None => {
                // Run 项不存在时没东西可删；要开的话只能报错，不替系统去创建这个项
                return if enabled {
                    Err("找不到开机自启的注册表项（Run）".to_string())
                } else {
                    Ok(())
                };
            }
        };

        let code = if enabled {
            let exe = std::env::current_exe().map_err(|e| format!("取程序路径失败：{e}"))?;
            let data = format!("\"{}\"", exe.display());
            RegSetValueExW(key, VALUE_NAME, None, REG_SZ, Some(&to_reg_sz(&data)))
        } else {
            RegDeleteValueW(key, VALUE_NAME)
        };
        let _ = RegCloseKey(key);

        // 关闭时值本来就不在：已经是想要的状态
        if code.0 == ERROR_SUCCESS.0 || (!enabled && code.0 == ERROR_FILE_NOT_FOUND.0) {
            Ok(())
        } else {
            Err(fail(if enabled { "写入开机自启" } else { "取消开机自启" }, code))
        }
    }
}

/// 打开 Run 项。项不存在返回 `Ok(None)`。
///
/// 只用 `RegOpenKeyExW`、不用 `RegCreateKeyExW`：Run 项是系统自带的，不需要我们创建，
/// 这样也不必为 `SECURITY_ATTRIBUTES` 多开一个 `Win32_Security` feature。
fn open_run_key(access: REG_SAM_FLAGS) -> Result<Option<HKEY>, String> {
    let mut key = HKEY(std::ptr::null_mut());
    // SAFETY: 入参都是有效的常量 / 指向本地变量的可写指针；不持有任何指针指向的数据
    let code = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, RUN_KEY, None, access, &mut key) };
    if code.0 == ERROR_SUCCESS.0 {
        Ok(Some(key))
    } else if code.0 == ERROR_FILE_NOT_FOUND.0 {
        Ok(None)
    } else {
        Err(fail("打开注册表 Run 项", code))
    }
}

/// `REG_SZ` 要的是 UTF-16LE + 结尾的 0
fn to_reg_sz(text: &str) -> Vec<u8> {
    let mut units: Vec<u16> = text.encode_utf16().collect();
    units.push(0);
    units.into_iter().flat_map(u16::to_le_bytes).collect()
}

fn fail(action: &str, code: WIN32_ERROR) -> String {
    format!("{action}失败（Win32 错误码 {}）", code.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reg_sz_is_utf16_with_a_terminator() {
        // "A中" → 0041 4E2D，再加结尾的 0
        assert_eq!(to_reg_sz("A中"), vec![0x41, 0x00, 0x2D, 0x4E, 0x00, 0x00]);
    }

    // 不写自动化用例去碰真实的 Run 项：注册表写入留给手动验收。
}
