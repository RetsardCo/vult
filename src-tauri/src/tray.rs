use crate::auth::AuthManager;
use crate::models::AuthSettings;
use crate::storage::StorageIdentity;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, CloseRequestApi, Emitter, Manager};

pub const TRAY_ID: &str = "vult-system-tray";
pub const MENU_OPEN: &str = "tray_open";
pub const MENU_LOCK: &str = "tray_lock";
pub const MENU_TOGGLE: &str = "tray_toggle";
pub const MENU_EXIT: &str = "tray_exit";
pub const EVENT_LOCK_VAULT: &str = "vult://lock-vault";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
pub struct TrayConfig {
    pub enabled: bool,
    pub close_to_tray: bool,
    pub start_minimized: bool,
}

impl TrayConfig {
    pub fn from_auth_settings(settings: &AuthSettings) -> Self {
        Self {
            enabled: settings.tray_enabled,
            close_to_tray: settings.tray_close_to_tray,
            start_minimized: settings.tray_start_minimized,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TrayStatus {
    pub enabled: bool,
    pub close_to_tray: bool,
    pub start_minimized: bool,
    pub tray_active: bool,
    pub tooltip: String,
    pub menu_labels: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupWindowAction {
    Show,
    MinimizeToTaskbar,
    HideToTray,
}

pub fn tray_tooltip_for_identity(identity: StorageIdentity) -> &'static str {
    identity.display_name()
}

pub fn tray_menu_labels_for_identity(identity: StorageIdentity) -> [String; 4] {
    let app_name = identity.display_name();
    [
        format!("Open {}", app_name),
        "Lock Vault".to_string(),
        format!("Show/Hide {}", app_name),
        format!("Exit {}", app_name),
    ]
}

/// Only close to tray when BOTH tray support and close-to-tray are explicitly enabled
/// AND the tray icon itself was initialized cleanly (`tray_active`).
pub fn should_close_to_tray(config: TrayConfig, tray_active: bool) -> bool {
    config.enabled && config.close_to_tray && tray_active
}

/// Choose startup window visibility without ever stranding an invisible process with no tray icon.
pub fn startup_window_action(config: TrayConfig, tray_active: bool) -> StartupWindowAction {
    if !config.start_minimized {
        return StartupWindowAction::Show;
    }
    if config.enabled && tray_active {
        StartupWindowAction::HideToTray
    } else {
        StartupWindowAction::MinimizeToTaskbar
    }
}

pub struct TrayController {
    config: Mutex<TrayConfig>,
    tray_active: AtomicBool,
    is_exiting: AtomicBool,
}

impl Default for TrayController {
    fn default() -> Self {
        Self::new()
    }
}

impl TrayController {
    pub fn new() -> Self {
        Self {
            config: Mutex::new(TrayConfig::default()),
            tray_active: AtomicBool::new(false),
            is_exiting: AtomicBool::new(false),
        }
    }

    pub fn config(&self) -> TrayConfig {
        *self.config.lock().unwrap()
    }

    pub fn set_config(&self, config: TrayConfig) {
        *self.config.lock().unwrap() = config;
    }

    pub fn is_tray_active(&self) -> bool {
        self.tray_active.load(Ordering::SeqCst)
    }

    pub fn set_tray_active(&self, active: bool) {
        self.tray_active.store(active, Ordering::SeqCst);
    }

    pub fn is_exiting(&self) -> bool {
        self.is_exiting.load(Ordering::SeqCst)
    }

    pub fn mark_exiting(&self) {
        self.is_exiting.store(true, Ordering::SeqCst);
    }

    pub fn status(&self) -> TrayStatus {
        let cfg = self.config();
        let active = self.is_tray_active();
        let identity = StorageIdentity::compile_time_default();
        TrayStatus {
            enabled: cfg.enabled,
            close_to_tray: cfg.close_to_tray,
            start_minimized: cfg.start_minimized,
            tray_active: active,
            tooltip: tray_tooltip_for_identity(identity).to_string(),
            menu_labels: if active {
                tray_menu_labels_for_identity(identity).to_vec()
            } else {
                Vec::new()
            },
        }
    }
}

/// Restore and focus the main window without ever auto-unlocking the vault.
pub fn show_and_focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Lock the vault in Rust (zeroizing decrypted secrets in RAM) and tell the UI to switch to Lock.
pub fn lock_and_notify_frontend(app: &AppHandle) {
    if let Some(auth) = app.try_state::<Arc<AuthManager>>() {
        auth.lock();
    }
    let _ = app.emit(EVENT_LOCK_VAULT, ());
}

/// Safely hide the main window to the system tray after immediately locking the vault.
pub fn hide_to_tray_safely(app: &AppHandle) {
    lock_and_notify_frontend(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
}

pub fn apply_tray_settings(app: &AppHandle, config: TrayConfig) -> Result<TrayStatus, String> {
    let controller = app.state::<Arc<TrayController>>();
    controller.set_config(config);

    if !config.enabled {
        let _ = app.remove_tray_by_id(TRAY_ID);
        controller.set_tray_active(false);
        // Never leave a hidden/invisible process running if user disables tray while hidden
        if let Some(window) = app
            .get_webview_window("main")
            .filter(|w| !w.is_visible().unwrap_or(true))
        {
            let _ = window.show();
            let _ = window.set_focus();
        }
        return Ok(controller.status());
    }

    // If tray is already active, keep it intact cleanly
    if controller.is_tray_active() && app.tray_by_id(TRAY_ID).is_some() {
        return Ok(controller.status());
    }

    let identity = StorageIdentity::compile_time_default();
    let [open_label, lock_label, toggle_label, exit_label] =
        tray_menu_labels_for_identity(identity);

    let open_item = MenuItem::with_id(app, MENU_OPEN, &open_label, true, None::<&str>)
        .map_err(|e| format!("Failed to create tray Open item: {}", e))?;
    let lock_item = MenuItem::with_id(app, MENU_LOCK, &lock_label, true, None::<&str>)
        .map_err(|e| format!("Failed to create tray Lock item: {}", e))?;
    let toggle_item = MenuItem::with_id(app, MENU_TOGGLE, &toggle_label, true, None::<&str>)
        .map_err(|e| format!("Failed to create tray Toggle item: {}", e))?;
    let exit_item = MenuItem::with_id(app, MENU_EXIT, &exit_label, true, None::<&str>)
        .map_err(|e| format!("Failed to create tray Exit item: {}", e))?;

    let menu = Menu::with_items(app, &[&open_item, &lock_item, &toggle_item, &exit_item])
        .map_err(|e| format!("Failed to build tray menu: {}", e))?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip(tray_tooltip_for_identity(identity))
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            MENU_OPEN => {
                show_and_focus_main_window(app);
            }
            MENU_LOCK => {
                lock_and_notify_frontend(app);
            }
            MENU_TOGGLE => {
                if let Some(window) = app.get_webview_window("main") {
                    let is_visible = window.is_visible().unwrap_or(false);
                    let is_minimized = window.is_minimized().unwrap_or(false);
                    if is_visible && !is_minimized {
                        hide_to_tray_safely(app);
                    } else {
                        show_and_focus_main_window(app);
                    }
                }
            }
            MENU_EXIT => {
                if let Some(ctrl) = app.try_state::<Arc<TrayController>>() {
                    ctrl.mark_exiting();
                    ctrl.set_tray_active(false);
                }
                lock_and_notify_frontend(app);
                let _ = app.remove_tray_by_id(TRAY_ID);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
            | TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => {
                show_and_focus_main_window(tray.app_handle());
            }
            _ => {}
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    match builder.build(app) {
        Ok(_tray) => {
            controller.set_tray_active(true);
            Ok(controller.status())
        }
        Err(e) => {
            controller.set_tray_active(false);
            show_and_focus_main_window(app);
            Err(format!("Failed to initialize system tray icon: {}", e))
        }
    }
}

pub fn apply_startup_window_action(app: &AppHandle) {
    let Some(ctrl) = app.try_state::<Arc<TrayController>>() else {
        show_and_focus_main_window(app);
        return;
    };
    let action = startup_window_action(ctrl.config(), ctrl.is_tray_active());
    match action {
        StartupWindowAction::Show => {
            show_and_focus_main_window(app);
        }
        StartupWindowAction::MinimizeToTaskbar => {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.minimize();
            }
        }
        StartupWindowAction::HideToTray => {
            lock_and_notify_frontend(app);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
            }
        }
    }
}

pub fn handle_window_close_requested(app: &AppHandle, api: &CloseRequestApi) {
    let Some(ctrl) = app.try_state::<Arc<TrayController>>() else {
        return;
    };
    if ctrl.is_exiting() {
        return;
    }
    if should_close_to_tray(ctrl.config(), ctrl.is_tray_active()) {
        api.prevent_close();
        hide_to_tray_safely(app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_tray_defaults_disabled() {
        let settings = AuthSettings::default();
        assert!(!settings.tray_enabled);
        assert!(!settings.tray_close_to_tray);
        assert!(!settings.tray_start_minimized);

        let cfg = TrayConfig::from_auth_settings(&settings);
        assert_eq!(cfg, TrayConfig::default());
        assert!(!should_close_to_tray(cfg, false));
        assert!(!should_close_to_tray(cfg, true));
        assert_eq!(startup_window_action(cfg, false), StartupWindowAction::Show);
    }

    #[test]
    fn test_close_to_tray_only_when_enabled_and_active() {
        let close_only = TrayConfig {
            enabled: false,
            close_to_tray: true,
            start_minimized: false,
        };
        assert!(!should_close_to_tray(close_only, false));
        assert!(!should_close_to_tray(close_only, true));

        let enabled_no_close = TrayConfig {
            enabled: true,
            close_to_tray: false,
            start_minimized: false,
        };
        assert!(!should_close_to_tray(enabled_no_close, true));

        let enabled_init_failed = TrayConfig {
            enabled: true,
            close_to_tray: true,
            start_minimized: false,
        };
        assert!(!should_close_to_tray(enabled_init_failed, false));
        assert!(should_close_to_tray(enabled_init_failed, true));
    }

    #[test]
    fn test_startup_minimized_never_strands_invisible_window_without_tray() {
        let min_without_tray = TrayConfig {
            enabled: false,
            close_to_tray: false,
            start_minimized: true,
        };
        assert_eq!(
            startup_window_action(min_without_tray, false),
            StartupWindowAction::MinimizeToTaskbar
        );

        let min_init_failed = TrayConfig {
            enabled: true,
            close_to_tray: true,
            start_minimized: true,
        };
        assert_eq!(
            startup_window_action(min_init_failed, false),
            StartupWindowAction::MinimizeToTaskbar
        );
        assert_eq!(
            startup_window_action(min_init_failed, true),
            StartupWindowAction::HideToTray
        );
    }

    #[test]
    fn test_tray_labels_and_tooltips_never_expose_vault_data() {
        let prod_tip = tray_tooltip_for_identity(StorageIdentity::Production);
        let prod_labels = tray_menu_labels_for_identity(StorageIdentity::Production);
        assert_eq!(prod_tip, "Vult");
        assert_eq!(
            prod_labels,
            [
                "Open Vult".to_string(),
                "Lock Vault".to_string(),
                "Show/Hide Vult".to_string(),
                "Exit Vult".to_string(),
            ]
        );

        let test_tip = tray_tooltip_for_identity(StorageIdentity::Test);
        let test_labels = tray_menu_labels_for_identity(StorageIdentity::Test);
        assert_eq!(test_tip, "Vult");
        assert_eq!(
            test_labels,
            [
                "Open Vult".to_string(),
                "Lock Vault".to_string(),
                "Show/Hide Vult".to_string(),
                "Exit Vult".to_string(),
            ]
        );
        assert_eq!(StorageIdentity::Test.app_name(), "Vult Test");
    }

    #[test]
    fn test_tray_controller_status_reflects_independent_options() {
        let ctrl = TrayController::new();
        let initial = ctrl.status();
        assert!(!initial.enabled);
        assert!(!initial.close_to_tray);
        assert!(!initial.start_minimized);
        assert!(!initial.tray_active);
        assert!(initial.menu_labels.is_empty());

        ctrl.set_config(TrayConfig {
            enabled: true,
            close_to_tray: false,
            start_minimized: true,
        });
        ctrl.set_tray_active(true);

        let active = ctrl.status();
        assert!(active.enabled);
        assert!(!active.close_to_tray);
        assert!(active.start_minimized);
        assert!(active.tray_active);
        assert_eq!(active.menu_labels.len(), 4);
    }
}
