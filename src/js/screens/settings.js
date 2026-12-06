import { invokeCommand } from "../utils/tauri-bridge.js";
import { showToast } from "../components/toast.js";
import { showConfirmModal, showPinModal, showPasswordModal, showBackupPasswordModal } from "../components/modal.js";

export function initSettingsScreen({
  onBack,
  onVaultWiped,
  onLockVault,
  onSettingsUpdated = null,
  onVaultImported = null
}) {
  const container = document.getElementById("screen-settings");
  let currentSettings = {};

  container.innerHTML = `
    <header class="app-header">
      <div class="header-left">
        <button id="set-back-btn" class="btn-icon" data-tooltip="Back to Dashboard">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="15 18 9 12 15 6"></polyline>
          </svg>
        </button>
        <div class="header-title">Settings</div>
      </div>
    </header>

    <div class="settings-content">
      <div class="settings-group">
        <div class="section-title">Security & Unlock</div>
        <div class="settings-card">
          <div class="settings-row" data-tooltip="Configure how you authenticate to unlock your vault">
            <div class="settings-row-label">
              <span class="settings-row-icon">🔐</span>
              <span>Auth Mode</span>
            </div>
            <div class="settings-row-control">
              <select id="set-auth-mode" class="settings-select">
                <option value="pin_and_password">PIN + Password</option>
                <option value="password_only">Password Only</option>
                <option value="pin_only">PIN Only</option>
              </select>
            </div>
          </div>

          <div class="settings-row clickable" id="set-change-pin-row" data-tooltip="Change your 4-8 digit numeric PIN">
            <div class="settings-row-label">
              <span class="settings-row-icon">🔢</span>
              <span>Change PIN</span>
            </div>
            <div class="settings-row-control">→</div>
          </div>

          <div class="settings-row clickable" id="set-change-pwd-row" data-tooltip="Change your Master Encryption Password">
            <div class="settings-row-label">
              <span class="settings-row-icon">🔑</span>
              <span>Change Master Password</span>
            </div>
            <div class="settings-row-control">→</div>
          </div>

          <div class="settings-row" id="set-win-hello-row" data-tooltip="Enable Windows Hello biometric fingerprint, face, or OS PIN unlock">
            <div class="settings-row-label">
              <span class="settings-row-icon">🪟</span>
              <span>Windows Hello Unlock</span>
            </div>
            <div class="settings-row-control">
              <label class="toggle-switch">
                <input type="checkbox" id="set-win-hello-toggle">
                <span class="slider-round"></span>
              </label>
            </div>
          </div>

          <div class="settings-row" data-tooltip="Automatically lock the vault after a period of user inactivity">
            <div class="settings-row-label">
              <span class="settings-row-icon">⏱️</span>
              <span>Auto-Lock After</span>
            </div>
            <div class="settings-row-control">
              <select id="set-autolock-select" class="settings-select">
                <option value="1">1 minute</option>
                <option value="5">5 minutes</option>
                <option value="15">15 minutes</option>
                <option value="30">30 minutes</option>
                <option value="0">Never</option>
              </select>
            </div>
          </div>

          <div class="settings-row" data-tooltip="Clear copied passwords and sensitive secrets from clipboard after a delay">
            <div class="settings-row-label">
              <span class="settings-row-icon">📋</span>
              <span>Clipboard Auto-Clear</span>
            </div>
            <div class="settings-row-control">
              <select id="set-clipboard-select" class="settings-select">
                <option value="10">10 seconds</option>
                <option value="30">30 seconds</option>
                <option value="60">60 seconds</option>
                <option value="0">Never</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      <div class="settings-group">
        <div class="section-title">Privacy Shield</div>
        <div class="settings-card">
          <div class="settings-row" data-tooltip="Automatically enable Privacy Shield masking whenever Vult loses focus">
            <div class="settings-row-label">
              <span class="settings-row-icon">🛡️</span>
              <span>Auto-enable on focus loss</span>
            </div>
            <div class="settings-row-control">
              <label class="toggle-switch">
                <input type="checkbox" id="set-privacy-auto-blur-toggle">
                <span class="slider-round"></span>
              </label>
            </div>
          </div>

          <div class="settings-row" data-tooltip="Start with Privacy Shield enabled automatically after unlocking">
            <div class="settings-row-label">
              <span class="settings-row-icon">👁️</span>
              <span>Start with Privacy Shield enabled</span>
            </div>
            <div class="settings-row-control">
              <label class="toggle-switch">
                <input type="checkbox" id="set-privacy-start-enabled-toggle">
                <span class="slider-round"></span>
              </label>
            </div>
          </div>
        </div>
      </div>

      <div class="settings-group" id="set-tray-group">
        <div class="section-title">System Tray (Desktop)</div>
        <div class="settings-card">
          <div class="settings-row" data-tooltip="Show Vult icon in the Windows notification area">
            <div class="settings-row-label">
              <span class="settings-row-icon">🖥️</span>
              <span>Enable System Tray Icon</span>
            </div>
            <div class="settings-row-control">
              <label class="toggle-switch">
                <input type="checkbox" id="set-tray-enabled-toggle">
                <span class="slider-round"></span>
              </label>
            </div>
          </div>

          <div class="settings-row" data-tooltip="Lock and hide to the system tray instead of exiting when clicking Close">
            <div class="settings-row-label">
              <span class="settings-row-icon">📥</span>
              <span>Close to Tray</span>
            </div>
            <div class="settings-row-control">
              <label class="toggle-switch">
                <input type="checkbox" id="set-tray-close-toggle">
                <span class="slider-round"></span>
              </label>
            </div>
          </div>

          <div class="settings-row" data-tooltip="Launch in background without opening the window (hides to tray when System Tray Icon is enabled)">
            <div class="settings-row-label">
              <span class="settings-row-icon">➖</span>
              <span>Start Minimized (Background)</span>
            </div>
            <div class="settings-row-control">
              <label class="toggle-switch">
                <input type="checkbox" id="set-tray-minimized-toggle">
                <span class="slider-round"></span>
              </label>
            </div>
          </div>
        </div>
      </div>

      <div class="settings-group">
        <div class="section-title">Vault Backup & Data</div>
        <div class="settings-card">
          <div class="settings-row clickable" id="set-export-row" data-tooltip="Export authenticated encrypted vault backup file (.vult)">
            <div class="settings-row-label">
              <span class="settings-row-icon">💾</span>
              <span>Export Encrypted Backup</span>
            </div>
            <div class="settings-row-control">→</div>
          </div>

          <div class="settings-row clickable" id="set-import-row" data-tooltip="Import an existing vault backup (.vult or JSON)">
            <div class="settings-row-label">
              <span class="settings-row-icon">📥</span>
              <span>Import Vault Backup</span>
            </div>
            <div class="settings-row-control">→</div>
          </div>

          <div class="settings-compat-note" id="set-compat-note">
            Backups preserve custom categories. Opening and saving a categorized vault in an older V1 build may discard category metadata while keeping your entries intact.
          </div>
        </div>
      </div>

      <div class="settings-group">
        <div class="section-title">Danger Zone</div>
        <div class="settings-card">
          <div class="settings-row clickable" id="set-wipe-row" data-tooltip="Permanently delete entire vault and all stored secrets">
            <div class="settings-row-label" style="color:var(--destructive);">
              <span class="settings-row-icon" style="color:var(--destructive);">⚠️</span>
              <span>Wipe All Data</span>
            </div>
            <div class="settings-row-control" style="color:var(--destructive);">Wipe</div>
          </div>
        </div>
      </div>

      <div class="about-box">
        <div class="about-logo">
          <img src="assets/logo.png" alt="Vult Logo" class="about-logo-img">
        </div>
        <div class="about-title">Vult</div>
        <div class="about-version">Version 1.1.0a • Local-First Vault</div>
        <div class="about-author">Developed by Kurados</div>
        <div class="about-desc">
          Protected by AES-256-GCM authenticated encryption and Argon2id key derivation. No analytics, no cloud telemetry.
        </div>
      </div>
    </div>
  `;

  const backBtn = container.querySelector("#set-back-btn");
  const authModeSelect = container.querySelector("#set-auth-mode");
  const winHelloToggle = container.querySelector("#set-win-hello-toggle");
  const autoLockSelect = container.querySelector("#set-autolock-select");
  const clipSelect = container.querySelector("#set-clipboard-select");
  const privacyAutoBlurToggle = container.querySelector("#set-privacy-auto-blur-toggle");
  const privacyStartEnabledToggle = container.querySelector("#set-privacy-start-enabled-toggle");
  const trayGroup = container.querySelector("#set-tray-group");
  const trayEnabledToggle = container.querySelector("#set-tray-enabled-toggle");
  const trayCloseToggle = container.querySelector("#set-tray-close-toggle");
  const trayMinimizedToggle = container.querySelector("#set-tray-minimized-toggle");

  backBtn.onclick = onBack;

  async function loadSettings() {
    try {
      currentSettings = await invokeCommand("get_auth_settings");
      authModeSelect.value = currentSettings.auth_mode || "pin_and_password";
      winHelloToggle.checked = !!currentSettings.windows_hello_enabled;
      autoLockSelect.value = String(currentSettings.auto_lock_minutes ?? 5);
      clipSelect.value = String(currentSettings.clipboard_clear_seconds ?? 30);
      if (privacyAutoBlurToggle) {
        privacyAutoBlurToggle.checked = !!currentSettings.privacy_auto_enable_on_blur;
      }
      if (privacyStartEnabledToggle) {
        privacyStartEnabledToggle.checked = !!currentSettings.privacy_start_enabled;
      }
      if (trayEnabledToggle) {
        trayEnabledToggle.checked = !!currentSettings.tray_enabled;
      }
      if (trayCloseToggle) {
        trayCloseToggle.checked = !!currentSettings.tray_close_to_tray;
      }
      if (trayMinimizedToggle) {
        trayMinimizedToggle.checked = !!currentSettings.tray_start_minimized;
      }

      // Hide desktop-only settings rows on Android
      if (/android/i.test(navigator.userAgent)) {
        const helloRow = container.querySelector("#set-win-hello-row");
        if (helloRow) helloRow.style.display = "none";
        if (trayGroup) trayGroup.style.display = "none";
      }
    } catch (e) {
      console.error("Failed to load settings:", e);
    }
  }

  async function saveUpdatedSettings() {
    const newMode = authModeSelect.value;
    if (newMode !== "password_only" && currentSettings.auth_mode === "password_only" && !currentSettings.pin_length) {
      const pin = await showPinModal({
        title: "Set PIN",
        subtitle: "Enter a 4 to 8 digit numeric PIN for the new authentication mode.",
        confirmText: "Set PIN"
      });
      if (!pin) {
        authModeSelect.value = currentSettings.auth_mode || "password_only";
        return;
      }
      try {
        await invokeCommand("change_pin", { newPin: pin });
        currentSettings.pin_length = pin.length;
      } catch (err) {
        showToast(typeof err === "string" ? err : "Failed to set PIN", "error");
        authModeSelect.value = currentSettings.auth_mode || "password_only";
        return;
      }
    }

    const updated = {
      ...currentSettings,
      auth_mode: newMode,
      windows_hello_enabled: /android/i.test(navigator.userAgent)
        ? (currentSettings.windows_hello_enabled ?? false)
        : winHelloToggle.checked,
      auto_lock_minutes: parseInt(autoLockSelect.value, 10),
      clipboard_clear_seconds: parseInt(clipSelect.value, 10),
      privacy_auto_enable_on_blur: Boolean(privacyAutoBlurToggle?.checked),
      privacy_start_enabled: Boolean(privacyStartEnabledToggle?.checked),
      tray_enabled: /android/i.test(navigator.userAgent)
        ? false
        : Boolean(trayEnabledToggle?.checked),
      tray_close_to_tray: /android/i.test(navigator.userAgent)
        ? false
        : Boolean(trayCloseToggle?.checked),
      tray_start_minimized: /android/i.test(navigator.userAgent)
        ? false
        : Boolean(trayMinimizedToggle?.checked)
    };
    try {
      await invokeCommand("update_auth_settings", { settings: updated });
      currentSettings = updated;
      showToast("Settings updated");
      if (onSettingsUpdated) onSettingsUpdated(updated);
    } catch (err) {
      showToast(typeof err === "string" ? err : "Failed to update settings", "error");
    }
  }

  authModeSelect.onchange = saveUpdatedSettings;
  winHelloToggle.onchange = saveUpdatedSettings;
  autoLockSelect.onchange = saveUpdatedSettings;
  clipSelect.onchange = saveUpdatedSettings;
  if (privacyAutoBlurToggle) privacyAutoBlurToggle.onchange = saveUpdatedSettings;
  if (privacyStartEnabledToggle) privacyStartEnabledToggle.onchange = saveUpdatedSettings;
  if (trayEnabledToggle) trayEnabledToggle.onchange = saveUpdatedSettings;
  if (trayCloseToggle) trayCloseToggle.onchange = saveUpdatedSettings;
  if (trayMinimizedToggle) trayMinimizedToggle.onchange = saveUpdatedSettings;

  // Change PIN modal
  container.querySelector("#set-change-pin-row").onclick = async () => {
    const newPin = await showPinModal({
      title: "Change PIN",
      subtitle: "Enter a 4 to 8 digit numeric PIN.",
      confirmText: "Update PIN"
    });
    if (!newPin) return;

    try {
      await invokeCommand("change_pin", { newPin });
      showToast("PIN successfully updated");
      currentSettings.pin_length = newPin.length;
    } catch (err) {
      showToast(typeof err === "string" ? err : "Failed to update PIN", "error");
    }
  };

  // Change Password modal
  container.querySelector("#set-change-pwd-row").onclick = async () => {
    const newPassword = await showPasswordModal({
      title: "Change Master Password",
      subtitle: "Enter your new Master Password (minimum 6 characters).",
      confirmText: "Update Password"
    });
    if (!newPassword) return;

    try {
      await invokeCommand("change_password", { newPassword });
      showToast("Master Password updated");
    } catch (err) {
      showToast(typeof err === "string" ? err : "Failed to update password", "error");
    }
  };

  // Export with native Windows Save As dialog
  container.querySelector("#set-export-row").onclick = async () => {
    try {
      const savedPath = await invokeCommand("export_vault_save_dialog");
      if (savedPath) {
        showToast(`Backup saved to ${savedPath}`);
      }
    } catch (e) {
      showToast(typeof e === "string" ? e : "Export failed", "error");
    }
  };

  // Import
  container.querySelector("#set-import-row").onclick = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".vult,.json";
    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      const isJson = file.name.toLowerCase().endsWith(".json");
      const reader = new FileReader();

      if (isJson) {
        reader.onload = async (event) => {
          try {
            const rawData = event.target.result;
            await invokeCommand("import_vault_data", { data: rawData, password: null });
            showToast("JSON Vault imported successfully");
            loadSettings();
            if (onVaultImported) onVaultImported();
          } catch (err) {
            showToast(err?.message || (typeof err === "string" ? err : "Import failed"), "error");
          }
        };
        reader.readAsText(file);
      } else {
        reader.onload = async (event) => {
          try {
            const arrayBuffer = event.target.result;
            const bytes = new Uint8Array(arrayBuffer);
            let binary = "";
            for (let i = 0; i < bytes.byteLength; i++) {
              binary += String.fromCharCode(bytes[i]);
            }
            const b64Data = btoa(binary);

            const result = await showBackupPasswordModal();
            if (!result || result.cancelled) return;

            await invokeCommand("import_vault_data", {
              data: b64Data,
              password: result.password,
              backupPin: result.backupPin ?? null
            });
            showToast("Encrypted backup imported. Local unlock credentials remain active.");
            loadSettings();
            if (onVaultImported) onVaultImported();
          } catch (err) {
            showToast(err?.message || (typeof err === "string" ? err : "Import failed"), "error");
          }
        };
        reader.readAsArrayBuffer(file);
      }
    };
    input.click();
  };

  // Wipe All Data
  container.querySelector("#set-wipe-row").onclick = () => {
    showConfirmModal({
      title: "Wipe All Data?",
      description: "WARNING: This will permanently delete your entire vault and all stored secrets. There is NO recovery.",
      confirmText: "Wipe Everything",
      confirmDestructive: true,
      onConfirm: async () => {
        try {
          await invokeCommand("wipe_vault");
          showToast("Vault completely wiped");
          onVaultWiped();
        } catch (err) {
          showToast(typeof err === "string" ? err : "Failed to wipe vault", "error");
        }
      }
    });
  };

  function clearData() {
    currentSettings = {};
  }

  return {
    loadSettings,
    clearData
  };
}
