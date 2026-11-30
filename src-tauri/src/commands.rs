use crate::auth::AuthManager;
use crate::categories::EntryTypeOverview;
use crate::models::{AuthSettings, CustomCategory, VaultEntry};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, State};
use tauri_plugin_clipboard_manager::ClipboardExt;

#[tauri::command]
pub async fn check_vault_exists(auth: State<'_, Arc<AuthManager>>) -> Result<bool, String> {
    Ok(auth.vault_exists())
}

#[tauri::command]
pub async fn setup_vault(
    auth: State<'_, Arc<AuthManager>>,
    pin: Option<String>,
    password: String,
    auth_mode: String,
) -> Result<bool, String> {
    auth.setup_vault(pin, password, auth_mode)
}

#[tauri::command]
pub async fn unlock_vault(
    auth: State<'_, Arc<AuthManager>>,
    pin: Option<String>,
    password: String,
) -> Result<bool, String> {
    auth.unlock(pin, password)
}

#[tauri::command]
pub async fn unlock_with_windows_hello(
    auth: State<'_, Arc<AuthManager>>,
) -> Result<bool, String> {
    auth.unlock_with_windows_hello().await
}

#[tauri::command]
pub async fn lock_vault(auth: State<'_, Arc<AuthManager>>) -> Result<(), String> {
    auth.lock();
    Ok(())
}

#[tauri::command]
pub async fn get_auth_settings(auth: State<'_, Arc<AuthManager>>) -> Result<AuthSettings, String> {
    Ok(auth.get_auth_settings())
}

#[tauri::command]
pub async fn update_auth_settings(
    app: AppHandle,
    auth: State<'_, Arc<AuthManager>>,
    settings: AuthSettings,
) -> Result<(), String> {
    auth.update_auth_settings(settings.clone())?;

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let cfg = crate::tray::TrayConfig::from_auth_settings(&settings);
        let app_for_main = app.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            let res = crate::tray::apply_tray_settings(&app_for_main, cfg);
            let _ = tx.send(res);
        })
        .map_err(|e| format!("Failed to schedule tray update on main thread: {}", e))?;
        rx.recv()
            .map_err(|e| format!("Failed to receive tray update result: {}", e))??;
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    let _ = &app;

    Ok(())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub async fn get_tray_status(
    ctrl: State<'_, Arc<crate::tray::TrayController>>,
) -> Result<crate::tray::TrayStatus, String> {
    Ok(ctrl.status())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub async fn get_tray_status() -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({
        "enabled": false,
        "close_to_tray": false,
        "start_minimized": false,
        "tray_active": false,
        "tooltip": "Vult",
        "menu_labels": []
    }))
}

#[tauri::command]
pub async fn change_pin(
    auth: State<'_, Arc<AuthManager>>,
    new_pin: String,
) -> Result<(), String> {
    auth.change_pin(new_pin)
}

#[tauri::command]
pub async fn change_password(
    auth: State<'_, Arc<AuthManager>>,
    new_password: String,
) -> Result<(), String> {
    auth.change_password(new_password)
}

#[tauri::command]
pub async fn get_entries(
    auth: State<'_, Arc<AuthManager>>,
    category: Option<String>,
) -> Result<Vec<VaultEntry>, String> {
    auth.get_entries(category)
}

#[tauri::command]
pub async fn get_entry(
    auth: State<'_, Arc<AuthManager>>,
    id: String,
) -> Result<VaultEntry, String> {
    auth.get_entry(&id)
}

#[tauri::command]
pub async fn search_entries(
    auth: State<'_, Arc<AuthManager>>,
    query: String,
) -> Result<Vec<VaultEntry>, String> {
    auth.search_entries(&query)
}

#[tauri::command]
pub async fn add_entry(
    auth: State<'_, Arc<AuthManager>>,
    entry: VaultEntry,
) -> Result<String, String> {
    auth.add_entry(entry)
}

#[tauri::command]
pub async fn update_entry(
    auth: State<'_, Arc<AuthManager>>,
    entry: VaultEntry,
) -> Result<(), String> {
    auth.update_entry(entry)
}

#[tauri::command]
pub async fn delete_entry(
    auth: State<'_, Arc<AuthManager>>,
    id: String,
) -> Result<(), String> {
    auth.delete_entry(&id)
}

#[tauri::command]
pub async fn set_entry_hide_from_recent(
    auth: State<'_, Arc<AuthManager>>,
    id: String,
    hide_from_recent: bool,
) -> Result<(), String> {
    auth.set_entry_hide_from_recent(&id, hide_from_recent)
}

#[tauri::command]
pub async fn toggle_code_used(
    auth: State<'_, Arc<AuthManager>>,
    entry_id: String,
    code_index: usize,
    used: bool,
) -> Result<(), String> {
    auth.toggle_code_used(&entry_id, code_index, used)
}

#[tauri::command]
pub async fn get_entry_type_overview(
    auth: State<'_, Arc<AuthManager>>,
    entry_type: String,
) -> Result<EntryTypeOverview, String> {
    auth.get_entry_type_overview(&entry_type)
}

#[tauri::command]
pub async fn get_entries_by_view(
    auth: State<'_, Arc<AuthManager>>,
    entry_type: String,
    view: String,
    category_id: Option<String>,
) -> Result<Vec<VaultEntry>, String> {
    auth.get_entries_by_view(&entry_type, &view, category_id.as_deref())
}

#[tauri::command]
pub async fn create_custom_category(
    auth: State<'_, Arc<AuthManager>>,
    entry_type: String,
    name: String,
    icon: Option<String>,
) -> Result<CustomCategory, String> {
    auth.create_custom_category(&entry_type, &name, icon.as_deref())
}

#[tauri::command]
pub async fn rename_custom_category(
    auth: State<'_, Arc<AuthManager>>,
    category_id: String,
    new_name: String,
) -> Result<CustomCategory, String> {
    auth.rename_custom_category(&category_id, &new_name)
}

#[tauri::command]
pub async fn update_custom_category_icon(
    auth: State<'_, Arc<AuthManager>>,
    category_id: String,
    icon: Option<String>,
) -> Result<CustomCategory, String> {
    auth.update_custom_category_icon(&category_id, icon.as_deref())
}

#[tauri::command]
pub async fn reorder_custom_categories(
    auth: State<'_, Arc<AuthManager>>,
    entry_type: String,
    ordered_category_ids: Vec<String>,
) -> Result<Vec<CustomCategory>, String> {
    auth.reorder_custom_categories(&entry_type, ordered_category_ids)
}

#[tauri::command]
pub async fn delete_custom_category(
    auth: State<'_, Arc<AuthManager>>,
    category_id: String,
) -> Result<usize, String> {
    auth.delete_custom_category(&category_id)
}

#[tauri::command]
pub async fn move_entries_to_category(
    auth: State<'_, Arc<AuthManager>>,
    entry_type: String,
    entry_ids: Vec<String>,
    target_category_id: Option<String>,
) -> Result<usize, String> {
    auth.move_entries_to_category(&entry_type, entry_ids, target_category_id)
}

#[tauri::command]
pub async fn export_vault_encrypted(
    auth: State<'_, Arc<AuthManager>>,
) -> Result<String, String> {
    auth.export_vault_encrypted()
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub async fn export_vault_save_dialog(
    auth: State<'_, Arc<AuthManager>>,
) -> Result<Option<String>, String> {
    let export_b64 = auth.export_vault_encrypted()?;
    let bytes = crate::auth::base64_decode(&export_b64)?;

    let default_name = format!("vult-backup-{}.vult", chrono::Utc::now().format("%Y-%m-%d"));

    let file = rfd::FileDialog::new()
        .set_title("Save Encrypted Vault Backup")
        .set_file_name(&default_name)
        .add_filter("Vult Encrypted Backup (*.vult)", &["vult"])
        .save_file();

    if let Some(mut path) = file {
        if path.extension().is_none() {
            path.set_extension("vult");
        }
        std::fs::write(&path, &bytes).map_err(|e| format!("Failed to save backup: {}", e))?;
        Ok(Some(path.to_string_lossy().to_string()))
    } else {
        Ok(None) // User canceled the dialog
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub async fn export_vault_save_dialog(
    app: AppHandle,
    auth: State<'_, Arc<AuthManager>>,
) -> Result<Option<String>, String> {
    use tauri::Manager;
    let export_b64 = auth.export_vault_encrypted()?;
    let bytes = crate::auth::base64_decode(&export_b64)?;

    let default_name = format!("vult-backup-{}.vult", chrono::Utc::now().format("%Y-%m-%d"));

    let target_dir = app
        .path()
        .document_dir()
        .or_else(|_| app.path().download_dir())
        .or_else(|_| app.path().app_data_dir())
        .map_err(|e| format!("Failed to resolve export directory: {}", e))?;

    std::fs::create_dir_all(&target_dir)
        .map_err(|e| format!("Failed to create export directory: {}", e))?;
    let path = target_dir.join(&default_name);
    std::fs::write(&path, &bytes).map_err(|e| format!("Failed to save backup: {}", e))?;
    Ok(Some(path.to_string_lossy().to_string()))
}

#[tauri::command]
pub async fn export_vault_data(
    auth: State<'_, Arc<AuthManager>>,
) -> Result<String, String> {
    auth.export_vault_data()
}

#[tauri::command]
pub async fn import_vault_data(
    auth: State<'_, Arc<AuthManager>>,
    data: String,
    password: Option<String>,
    backup_pin: Option<String>,
) -> Result<(), String> {
    auth.import_vault_data_with_pin(&data, password, backup_pin)
}

#[tauri::command]
pub async fn wipe_vault(auth: State<'_, Arc<AuthManager>>) -> Result<(), String> {
    auth.wipe_vault()
}

#[tauri::command]
pub async fn copy_to_clipboard(
    app: AppHandle,
    auth: State<'_, Arc<AuthManager>>,
    text: String,
    auto_clear_seconds: Option<u32>,
) -> Result<(), String> {
    let clipboard = app.clipboard();
    clipboard
        .write_text(&text)
        .map_err(|e| format!("Clipboard write failed: {}", e))?;

    let timeout_secs = auto_clear_seconds.unwrap_or_else(|| {
        auth.get_auth_settings().clipboard_clear_seconds
    });

    if timeout_secs > 0 {
        let app_clone = app.clone();
        let expected_text = text.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(timeout_secs as u64));
            let app_inner = app_clone.clone();
            let _ = app_clone.run_on_main_thread(move || {
                if let Ok(current_text) = app_inner.clipboard().read_text() {
                    if current_text == expected_text {
                        let _ = app_inner.clipboard().write_text("");
                    }
                }
            });
        });
    }

    Ok(())
}
