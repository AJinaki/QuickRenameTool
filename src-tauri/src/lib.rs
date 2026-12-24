use tauri::Manager;

mod commands;
mod config;
mod fields;
mod llm;
mod ocr;
mod platform;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // 单实例：必须是第一个注册的插件（插件文档的硬要求）。
    // 第二个进程启动时把启动参数交给这里的回调，然后自己退出 —— 不会出现两个悬浮球。
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            commands::window::on_second_instance(app);
        }));
    }

    builder
        .invoke_handler(tauri::generate_handler![
            commands::window::show_ball,
            commands::window::set_ball_open,
            commands::window::move_ball_to,
            commands::window::save_ball_position,
            commands::window::set_passthrough_mode,
            commands::window::open_rename_window,
            commands::window::close_rename_window,
            commands::window::open_settings_window,
            commands::window::close_settings_window,
            commands::window::app_exit,
            commands::rename_request::take_rename_request,
            commands::config::config_get,
            commands::config::config_save,
            commands::config::ocr_credential_status,
            commands::config::llm_credential_status,
            commands::config::open_env_settings,
            commands::config::open_external_url,
            commands::config::autostart_get,
            commands::config::autostart_set,
            commands::config::presets_import,
            commands::config::presets_export,
            commands::ocr::ocr_recognize_batch,
            commands::ocr::ocr_refresh_file,
            commands::ocr::ocr_cancel_refresh,
            commands::ocr::ocr_cache_hits,
            commands::ocr::ocr_test_connection,
            commands::ocr::llm_test_connection,
            commands::ocr::ocr_cache_count,
            commands::ocr::ocr_cache_clear,
            commands::rename::rename_file,
        ])
        .setup(|app| {
            // 悬浮球交给重命名页的请求（生产者是 open_rename_window）
            app.manage(commands::rename_request::RenameRequestState::default());
            // 重命名页单文件强制刷新任务（取消令牌表）
            app.manage(commands::ocr::RefreshTasks::default());
            platform::init(app)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
