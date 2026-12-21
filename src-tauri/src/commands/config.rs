//! 配置相关 command：读写配置、凭据状态、环境变量窗口、开机自启。
//!
//! 命令层只做参数校验与转发：文件读写在 `config.rs`，注册表在
//! `platform::windows::autostart`。

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::config::{self, AppConfig, Preset};

/// 配置保存后广播的事件名 —— 必须与前端 `ipc.ts` 的 `CONFIG_CHANGED_EVENT` 一致。
/// 悬浮球、重命名页听到后重新读配置。
pub const CONFIG_CHANGED_EVENT: &str = "qrt:config-changed";

#[tauri::command]
pub fn config_get(app: AppHandle) -> Result<AppConfig, String> {
    config::load_or_init(&app)
}

/// 保存，返回整理过的配置（去空白、修正默认预设名），然后广播 [`CONFIG_CHANGED_EVENT`]。
#[tauri::command]
pub fn config_save(app: AppHandle, config: AppConfig) -> Result<AppConfig, String> {
    let saved = config::save_config(&app, config)?;
    let _ = app.emit(CONFIG_CHANGED_EVENT, ());
    Ok(saved)
}

// ===== 凭据状态 =====

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvKeyStatus {
    pub name: String,
    pub configured: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialStatus {
    /// 这一组变量是否全部已设置
    pub configured: bool,
    pub keys: Vec<EnvKeyStatus>,
}

/// 只回答「设了没有」—— 变量的值不离开这个进程，
/// 不进配置文件、不进日志、不回传给前端。取值方式由调用方给（进程环境 / 用户环境）。
fn credential_status(names: &[&str], lookup: impl Fn(&str) -> Option<String>) -> CredentialStatus {
    let keys: Vec<EnvKeyStatus> = names
        .iter()
        .map(|&name| {
            // 设了但全是空白，按没设算
            let configured = lookup(name).is_some_and(|value| !value.trim().is_empty());
            EnvKeyStatus {
                name: name.to_string(),
                configured,
            }
        })
        .collect();
    let configured = keys.iter().all(|key| key.configured);
    CredentialStatus { configured, keys }
}

/// 从用户环境变量取值（注册表实时读，setx 后立即生效；进程环境变量兜底）
fn user_env(name: &str) -> Option<String> {
    crate::platform::windows::env::get_with_fallback(name)
}

/// 腾讯云 OCR 的凭据：`SECRET_ID` / `SECRET_KEY`（用户环境变量优先，立即生效）
#[tauri::command]
pub fn ocr_credential_status() -> CredentialStatus {
    credential_status(&["SECRET_ID", "SECRET_KEY"], user_env)
}

/// 大模型的凭据：`LLM_API_KEY`（用户环境变量优先，立即生效）
#[tauri::command]
pub fn llm_credential_status() -> CredentialStatus {
    credential_status(&["LLM_API_KEY"], user_env)
}

/// 打开系统的「环境变量」编辑窗口（与旧版同一个入口）。
///
/// 改完必须重启本程序才生效：环境变量是进程启动时拿到的快照，运行中不会跟着变。
#[tauri::command]
pub fn open_env_settings() -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("rundll32.exe")
            .args(["sysdm.cpl,EditEnvironmentVariables"])
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("打开环境变量设置失败：{e}"))
    }
    #[cfg(not(windows))]
    {
        Err("仅支持 Windows".to_string())
    }
}

// ===== 外部链接 =====

/// 外部链接的白名单：只放行 GitHub 的 https 地址。
///
/// ShellExecuteW 能启动任意已注册的协议处理器（`ms-settings:`、本地文件路径都行），
/// 所以不能把「打开任意 URL」的能力交给前端。前缀连带斜杠一起比对，
/// `https://github.com.example.org` 这类域名不会匹配。
fn is_allowed_external_url(url: &str) -> bool {
    url.starts_with("https://github.com/")
        && !url.chars().any(|c| c.is_control() || c.is_whitespace())
}

/// 用系统默认浏览器打开外部链接（「关于」区的 GitHub 仓库 / 问题反馈 / 更新日志）。
#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    if !is_allowed_external_url(&url) {
        return Err("只支持打开 GitHub 链接".to_string());
    }
    #[cfg(windows)]
    {
        crate::platform::windows::shell::open_url(&url)
    }
    #[cfg(not(windows))]
    {
        Err("仅支持 Windows".to_string())
    }
}

// ===== 开机自启 =====

/// 注册表里有没有我们的 Run 值。设置页以此为准显示开关状态。
#[tauri::command]
pub fn autostart_get() -> Result<bool, String> {
    #[cfg(windows)]
    {
        crate::platform::windows::autostart::is_enabled()
    }
    #[cfg(not(windows))]
    {
        Err("仅支持 Windows".to_string())
    }
}

/// 写 / 删 Run 值
#[tauri::command]
pub fn autostart_set(enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        crate::platform::windows::autostart::set_enabled(enabled)
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Err("仅支持 Windows".to_string())
    }
}

// ===== 预设文件导入 / 导出（解析与写盘见 config.rs） =====

/// 弹出打开对话框，读入预设文件。用户取消返回 `None`；解析 / 校验错误直接给用户看。
/// 文件里超过 `MAX_PRESETS` 个预设时原样返回全部，由前端取前 `MAX_PRESETS` 个并提示。
/// 用异步对话框：原生文件对话框不能阻塞事件循环所在的主线程。
///
/// 对话框挂在调用命令的那个窗口上（这里就是设置窗口）：
/// 不挂的话它是独立的顶层窗口，点一下设置窗口就把它压到底下去了。
#[tauri::command]
pub async fn presets_import(window: tauri::WebviewWindow) -> Result<Option<Vec<Preset>>, String> {
    let picked = rfd::AsyncFileDialog::new()
        .add_filter("JSON 文件", &["json"])
        .set_parent(&window)
        .pick_file()
        .await;
    let Some(handle) = picked else {
        return Ok(None);
    };
    let bytes = handle.read().await;
    config::parse_preset_file(&bytes).map(Some)
}

/// 弹出保存对话框，把预设写成预设文件（与旧版导出文件同格式）。
/// 返回写入的路径；用户取消返回 `None`。
/// 默认文件名由前端按导出时刻生成（QuickRenameTool预设_YYYYMMDD_HHMM.json）。
#[tauri::command]
pub async fn presets_export(
    window: tauri::WebviewWindow,
    presets: Vec<Preset>,
    suggested_name: String,
) -> Result<Option<String>, String> {
    let picked = rfd::AsyncFileDialog::new()
        .add_filter("JSON 文件", &["json"])
        .set_file_name(suggested_name)
        .set_parent(&window)
        .save_file()
        .await;
    let Some(handle) = picked else {
        return Ok(None);
    };
    let path = handle.path().to_path_buf();
    config::write_preset_file(&path, &presets)?;
    Ok(Some(path.display().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credential_status_reports_each_key() {
        let lookup = |name: &str| std::env::var(name).ok();
        unsafe {
            std::env::set_var("QRT_TEST_KEY_SET", "value");
            std::env::set_var("QRT_TEST_KEY_BLANK", "   ");
            std::env::remove_var("QRT_TEST_KEY_MISSING");
        }

        let status = credential_status(
            &["QRT_TEST_KEY_SET", "QRT_TEST_KEY_BLANK", "QRT_TEST_KEY_MISSING"],
            lookup,
        );
        assert!(!status.configured);
        assert_eq!(status.keys[0].name, "QRT_TEST_KEY_SET");
        assert!(status.keys[0].configured);
        assert!(!status.keys[1].configured, "全是空白按没设算");
        assert!(!status.keys[2].configured);

        assert!(credential_status(&["QRT_TEST_KEY_SET"], lookup).configured);
    }

    #[test]
    fn external_url_allows_only_github_https() {
        assert!(is_allowed_external_url(
            "https://github.com/AJinaki/QuickRenameTool"
        ));
        assert!(is_allowed_external_url(
            "https://github.com/AJinaki/QuickRenameTool/issues"
        ));

        // 其它协议 / 主机：ShellExecuteW 会照单全收，必须在这里拦住
        assert!(!is_allowed_external_url("http://github.com/foo"));
        assert!(!is_allowed_external_url("https://github.com.example.org/foo"));
        assert!(!is_allowed_external_url("https://github.com@evil.example/foo"));
        assert!(!is_allowed_external_url("https://gitlab.com/foo"));
        assert!(!is_allowed_external_url("file:///C:/Windows/notepad.exe"));
        assert!(!is_allowed_external_url("ms-settings:"));

        // 合法前缀后面夹带控制字符 / 空白的也不放行
        assert!(!is_allowed_external_url("https://github.com/\ncalculator.exe"));
        assert!(!is_allowed_external_url("https://github.com/ ok"));
    }
}
