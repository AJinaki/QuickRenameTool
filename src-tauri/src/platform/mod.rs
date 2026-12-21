pub mod windows;

/// 平台层初始化。业务代码只调用这里，不直接 `use windows::Win32::...`。
pub fn init(app: &mut tauri::App) -> tauri::Result<()> {
    #[cfg(windows)]
    {
        windows::init(app)?;
    }
    #[cfg(not(windows))]
    {
        let _ = app;
    }
    Ok(())
}
