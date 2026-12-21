//! 重命名文件 command。
//!
//! 注意与 [`rename_request`] 无关：那边是「悬浮球 → 重命名页」传预设名的暂存状态，
//! 这里才是对磁盘文件的真实重命名操作。
//!
//! 返回结构化结果（对齐 WPF 结果汇总 Toast 的三类信息）：
//! 新文件名 / 失败原因 / 清理时被移除的非法字符。
//! 失败不 reject —— 逐文件结果由调用方（重命名窗结果页）自行汇总展示。

use serde::Serialize;

/// 单个文件的重命名结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameOutcome {
    pub old_path: String,
    /// 成功时的新文件名（不含目录）；失败时为 None
    pub new_name: Option<String>,
    pub ok: bool,
    pub error: Option<String>,
    /// 失败的严重程度：`"error"` = 硬失败（文件被占用等，结果页红色）；
    /// `"warning"` = 保持原名的软失败（未定义新文件名，结果页橘色描边）；成功为 None
    pub severity: Option<String>,
    /// 清理时被移除的非法字符（去重，按首次出现顺序）
    pub removed_chars: Vec<String>,
}

impl RenameOutcome {
    fn failure(old_path: &str, error: impl Into<String>, severity: &str) -> Self {
        Self {
            old_path: old_path.to_string(),
            new_name: None,
            ok: false,
            error: Some(error.into()),
            severity: Some(severity.to_string()),
            removed_chars: Vec::new(),
        }
    }
}

#[tauri::command]
pub fn rename_file(old_path: String, new_name: String) -> RenameOutcome {
    use std::path::Path;

    let old = Path::new(&old_path);
    let Some(dir) = old.parent() else {
        return RenameOutcome::failure(&old_path, "无法解析目录", "error");
    };
    let ext = old
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{}", e))
        .unwrap_or_default();

    // 清理非法字符（对齐 WPF RenameService.Sanitize），并记录被移除的字符
    let mut removed = Vec::new();
    let mut sb = String::new();
    for c in new_name.chars() {
        if c.is_control() || is_invalid(c) {
            if !removed.contains(&c) {
                removed.push(c);
            }
            continue;
        }
        sb.push(c);
    }
    let mut safe = sb.trim().to_string();
    // 合并空白
    let mut collapsed = String::new();
    let mut prev_space = false;
    for c in safe.chars() {
        if c.is_whitespace() {
            if !prev_space {
                collapsed.push(' ');
            }
            prev_space = true;
        } else {
            collapsed.push(c);
            prev_space = false;
        }
    }
    safe = collapsed.trim().to_string();
    safe = safe.trim_end_matches(['.', ' ']).to_string();

    if safe.trim().is_empty() {
        // 软失败：没有可用的名字，文件保持原名——不是红色那种硬错误
        return RenameOutcome::failure(&old_path, "未定义新文件名，保持原名", "warning");
    }

    let mut target = dir.join(format!("{}{}", safe, ext));
    if target.exists() && target != *old {
        let mut i = 1;
        loop {
            let candidate = dir.join(format!("{} ({}){}", safe, i, ext));
            if !candidate.exists() || candidate == *old {
                target = candidate;
                break;
            }
            i += 1;
        }
    }

    match std::fs::rename(&old_path, &target) {
        Ok(()) => RenameOutcome {
            old_path,
            new_name: Some(target.file_name().unwrap_or_default().to_string_lossy().to_string()),
            ok: true,
            error: None,
            severity: None,
            removed_chars: removed.into_iter().map(String::from).collect(),
        },
        Err(e) => RenameOutcome::failure(&old_path, format!("重命名失败：{e}"), "error"),
    }
}

fn is_invalid(c: char) -> bool {
    matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
}
