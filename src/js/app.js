import { initLockScreen } from "./screens/lock.js";
import { initDashboardScreen } from "./screens/dashboard.js";
import { initCategoryScreen } from "./screens/category.js";
import { initEntryDetailScreen } from "./screens/entry-detail.js";
import { initEntryFormScreen } from "./screens/entry-form.js";
import { initGeneratorScreen } from "./screens/generator.js";
import { initSettingsScreen } from "./screens/settings.js";
import { initTooltipSystem } from "./components/tooltip.js";
import { closeAllModals } from "./components/modal.js";
import { clearAllToasts } from "./components/toast.js";
import { invokeCommand, listenEvent } from "./utils/tauri-bridge.js";
import { createPrivacyShieldController } from "./utils/privacy-shield.js";

class VultApp {
  constructor() {
    this.currentScreen = null;
    this.previousScreen = null;
    this.detailReturnScreen = "dashboard";
    this.formReturnScreen = "dashboard";
    this.screens = {};
    this.autoLockTimer = null;
    this.autoLockMinutes = 5;
    this.lastActivity = Date.now();
    this.privacyShield = null;
  }

  init() {
    this.privacyShield = createPrivacyShieldController();

    // Collect screen elements
    this.screens = {
      lock: document.getElementById("screen-lock"),
      dashboard: document.getElementById("screen-dashboard"),
      category: document.getElementById("screen-category"),
      detail: document.getElementById("screen-entry-detail"),
      form: document.getElementById("screen-entry-form"),
      generator: document.getElementById("screen-generator"),
      settings: document.getElementById("screen-settings")
    };

    // Initialize individual screen controllers
    this.lockCtrl = initLockScreen({
      onUnlocked: () => this.handleUnlock()
    });

    this.dashCtrl = initDashboardScreen({
      onNavigateCategory: (entryType) => {
        this.catCtrl.loadCategory(entryType);
        this.showScreen("category");
      },
      onNavigateDetail: (id) => {
        this.detailReturnScreen = "dashboard";
        this.detailCtrl.loadEntry(id);
        this.showScreen("detail");
      },
      onNavigateNew: (entryType = null) => {
        this.formReturnScreen = "dashboard";
        this.formCtrl.setupNew(entryType, null);
        this.showScreen("form");
      },
      onNavigateGenerator: () => {
        this.genCtrl.open();
        this.showScreen("generator");
      },
      onNavigateSettings: () => {
        this.settingsCtrl.loadSettings();
        this.showScreen("settings");
      },
      onLockVault: () => this.lockVault(),
      privacyShield: this.privacyShield
    });

    this.catCtrl = initCategoryScreen({
      onBack: () => {
        this.dashCtrl.loadData();
        this.showScreen("dashboard");
      },
      onNavigateDetail: (id) => {
        this.detailReturnScreen = "category";
        this.detailCtrl.loadEntry(id);
        this.showScreen("detail");
      },
      onNavigateNew: (entryType, preselectedCategoryId = null) => {
        this.formReturnScreen = "category";
        this.formCtrl.setupNew(entryType, preselectedCategoryId);
        this.showScreen("form");
      },
      onVaultMutated: () => {
        this.dashCtrl.loadData();
      },
      privacyShield: this.privacyShield
    });

    this.detailCtrl = initEntryDetailScreen({
      onBack: () => {
        if (this.detailReturnScreen === "category") {
          this.catCtrl.refreshCurrentView();
          this.showScreen("category");
        } else {
          this.dashCtrl.loadData();
          this.showScreen("dashboard");
        }
      },
      onNavigateEdit: (entry) => {
        this.formReturnScreen = "detail";
        this.formCtrl.setupEdit(entry);
        this.showScreen("form");
      },
      onDeleted: () => {
        this.dashCtrl.loadData();
        if (this.detailReturnScreen === "category") {
          this.catCtrl.refreshCurrentView();
          this.showScreen("category");
        } else {
          this.showScreen("dashboard");
        }
      },
      onEntryMoved: () => {
        this.dashCtrl.loadData();
        if (this.detailReturnScreen === "category") {
          this.catCtrl.refreshCurrentView();
        }
      },
      onEntryUpdated: () => {
        this.dashCtrl.loadData();
      },
      privacyShield: this.privacyShield
    });

    this.formCtrl = initEntryFormScreen({
      onBack: () => {
        if (this.formReturnScreen === "category") {
          this.catCtrl.refreshCurrentView();
          this.showScreen("category");
        } else if (this.formReturnScreen === "detail") {
          this.showScreen("detail");
        } else {
          this.showScreen("dashboard");
        }
      },
      onSaved: (entryId) => {
        this.dashCtrl.loadData();
        if (this.formReturnScreen === "category") {
          this.catCtrl.refreshCurrentView();
          this.detailReturnScreen = "category";
        }
        if (entryId) {
          this.detailCtrl.loadEntry(entryId);
          this.showScreen("detail");
        } else if (this.formReturnScreen === "category") {
          this.showScreen("category");
        } else {
          this.showScreen("dashboard");
        }
      },
      onOpenGenerator: (cb) => {
        this.genCtrl.open(cb);
        this.showScreen("generator");
      },
      onCategoryCreated: () => {
        if (this.catCtrl.getCurrentState().entryType) {
          this.catCtrl.refreshCurrentView();
        }
      },
      privacyShield: this.privacyShield
    });

    this.genCtrl = initGeneratorScreen({
      onBack: () => this.showScreen(this.previousScreen || "dashboard")
    });

    this.settingsCtrl = initSettingsScreen({
      onBack: () => {
        this.dashCtrl.loadData();
        this.showScreen("dashboard");
      },
      onVaultWiped: () => {
        closeAllModals();
        clearAllToasts();
        this.clearVolatileScreens();
        this.showScreen("lock");
        this.lockCtrl.reset();
      },
      onLockVault: () => this.lockVault(),
      onSettingsUpdated: (newSettings) => {
        if (newSettings && newSettings.auto_lock_minutes !== undefined) {
          this.autoLockMinutes = newSettings.auto_lock_minutes;
        }
        if (newSettings && this.privacyShield) {
          this.privacyShield.syncSettings(newSettings);
        }
      },
      onVaultImported: () => {
        // Refresh both dashboard and category controllers after import (Section 8.6)
        if (this.detailCtrl) this.detailCtrl.clearData();
        if (this.formCtrl) this.formCtrl.clearData();
        this.dashCtrl.loadData();
        if (this.catCtrl.getCurrentState().entryType) {
          this.catCtrl.refreshCurrentView();
        } else {
          this.catCtrl.clearData();
        }
      }
    });

    // Initialize floating long-hover tooltip system
    this.tooltipSystem = initTooltipSystem();
    if (this.privacyShield) {
      this.privacyShield.subscribe((enabled) => {
        if (enabled && this.tooltipSystem) {
          this.tooltipSystem.hide();
        }
      });
    }

    // Listen for desktop system tray lock requests
    listenEvent("vult://lock-vault", () => {
      if (this.currentScreen !== "lock") {
        this.lockVault();
      }
    });

    // Start on lock screen
    this.showScreen("lock");
    this.lockCtrl.checkStatus();

    // Setup activity tracking for auto-lock
    this.setupActivityListeners();

    // Expose hook for automated test harness inspection when needed
    if (typeof window !== "undefined") {
      window.__VULT_APP__ = this;
    }
  }

  clearVolatileScreens() {
    if (this.dashCtrl) this.dashCtrl.clearData();
    if (this.catCtrl) this.catCtrl.clearData();
    if (this.detailCtrl) this.detailCtrl.clearData();
    if (this.formCtrl) this.formCtrl.clearData();
    if (this.genCtrl) this.genCtrl.clearData();
    if (this.settingsCtrl) this.settingsCtrl.clearData();
    this.detailReturnScreen = "dashboard";
    this.formReturnScreen = "dashboard";
  }

  showScreen(name) {
    if (this.tooltipSystem) {
      this.tooltipSystem.hide();
    }
    if (this.currentScreen && this.currentScreen !== name) {
      this.previousScreen = this.currentScreen;
    }
    for (const [key, el] of Object.entries(this.screens)) {
      if (el) {
        if (key === name) {
          el.classList.add("active");
        } else {
          el.classList.remove("active");
        }
      }
    }
    this.currentScreen = name;
  }

  async handleUnlock() {
    let settings = null;
    try {
      settings = await invokeCommand("get_auth_settings");
      this.autoLockMinutes = settings.auto_lock_minutes ?? 5;
    } catch (_) {}
    if (this.privacyShield) {
      this.privacyShield.onUnlocked(settings);
    }
    this.resetAutoLockTimer();
    this.dashCtrl.loadData();
    this.showScreen("dashboard");
  }

  async lockVault() {
    // Immediately close all open modals/overlays, toasts, and clear volatile UI memory (Section 8.4)
    closeAllModals();
    clearAllToasts();
    if (this.privacyShield) {
      this.privacyShield.onLocked();
    }
    if (this.tooltipSystem) {
      this.tooltipSystem.hide();
    }
    this.clearVolatileScreens();

    try {
      await invokeCommand("lock_vault");
    } catch (_) {}
    if (this.autoLockTimer) {
      clearInterval(this.autoLockTimer);
      this.autoLockTimer = null;
    }
    this.showScreen("lock");
    this.lockCtrl.reset();
  }

  setupActivityListeners() {
    const recordActivity = () => {
      this.lastActivity = Date.now();
    };

    window.addEventListener("mousemove", recordActivity, { passive: true });
    window.addEventListener("mousedown", recordActivity, { passive: true });
    window.addEventListener("keydown", recordActivity, { passive: true });
    window.addEventListener("touchstart", recordActivity, { passive: true });

    // Periodic check every 10 seconds
    setInterval(() => {
      if (this.currentScreen === "lock") return;
      if (!this.autoLockMinutes || this.autoLockMinutes <= 0) return;

      const elapsedMs = Date.now() - this.lastActivity;
      if (elapsedMs >= this.autoLockMinutes * 60 * 1000) {
        console.log("[Auto-Lock] Inactivity detected, locking vault...");
        this.lockVault();
      }
    }, 10000);
  }

  resetAutoLockTimer() {
    this.lastActivity = Date.now();
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const app = new VultApp();
  app.init();
});
