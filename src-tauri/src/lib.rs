pub mod auth;
pub mod categories;
#[cfg(test)]
mod category_tests;
pub mod commands;
pub mod crypto;
pub mod models;
pub mod storage;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod tray;

use auth::AuthManager;
use crypto::CryptoEngine;
use storage::StorageManager;
use std::sync::Arc;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init());

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        tray::show_and_focus_main_window(app);
    }));

    #[cfg(target_os = "android")]
    let builder = builder.setup(|app| {
        use tauri::Manager;
        let data_dir = app
            .path()
            .app_data_dir()
            .map_err(|e| Box::new(std::io::Error::new(std::io::ErrorKind::Other, e.to_string())) as Box<dyn std::error::Error>)?;
        let storage = StorageManager::with_custom_dir(data_dir)
            .map_err(|e| Box::new(std::io::Error::new(std::io::ErrorKind::Other, e.to_string())) as Box<dyn std::error::Error>)?;
        let crypto = CryptoEngine::default();
        let auth_manager = Arc::new(AuthManager::new(storage, crypto));
        app.manage(auth_manager);
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
        }
        Ok(())
    });

    #[cfg(not(target_os = "android"))]
    let builder = builder.setup(|app| {
        use tauri::Manager;
        let identity = storage::StorageIdentity::compile_time_default();
        let marker = std::hint::black_box(storage::COMPILED_STORAGE_IDENTITY_MARKER);
        storage::verify_tauri_identifier_alignment(&app.config().identifier, identity).map_err(
            |e| {
                Box::new(std::io::Error::other(format!("{} [{}]", e, marker)))
                    as Box<dyn std::error::Error>
            },
        )?;
        let storage = StorageManager::new().map_err(|e| {
            Box::new(std::io::Error::other(format!(
                "Failed to initialize vault storage directory ({}): {}",
                marker, e
            ))) as Box<dyn std::error::Error>
        })?;
        let initial_settings = storage.read_config().unwrap_or_default();
        let crypto = CryptoEngine::default();
        let auth_manager = Arc::new(AuthManager::new(storage, crypto));
        app.manage(auth_manager);

        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        {
            let tray_ctrl = Arc::new(tray::TrayController::new());
            app.manage(tray_ctrl);
            let tray_cfg = tray::TrayConfig::from_auth_settings(&initial_settings);
            let _ = tray::apply_tray_settings(app.handle(), tray_cfg);
            tray::apply_startup_window_action(app.handle());
        }

        Ok(())
    });

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.on_window_event(|window, event| {
        use tauri::Manager;
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            tray::handle_window_close_requested(window.app_handle(), api);
        }
    });

    builder
        .invoke_handler(tauri::generate_handler![
            commands::check_vault_exists,
            commands::setup_vault,
            commands::unlock_vault,
            commands::unlock_with_windows_hello,
            commands::lock_vault,
            commands::get_auth_settings,
            commands::update_auth_settings,
            commands::change_pin,
            commands::change_password,
            commands::get_entries,
            commands::get_entry,
            commands::search_entries,
            commands::add_entry,
            commands::update_entry,
            commands::delete_entry,
            commands::set_entry_hide_from_recent,
            commands::toggle_code_used,
            commands::get_entry_type_overview,
            commands::get_entries_by_view,
            commands::create_custom_category,
            commands::rename_custom_category,
            commands::update_custom_category_icon,
            commands::reorder_custom_categories,
            commands::delete_custom_category,
            commands::move_entries_to_category,
            commands::export_vault_encrypted,
            commands::export_vault_save_dialog,
            commands::export_vault_data,
            commands::import_vault_data,
            commands::wipe_vault,
            commands::copy_to_clipboard,
            commands::get_tray_status,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Vult application");
}
