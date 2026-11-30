import { calculatePasswordStrength, escapeHtml } from "../utils/helpers.js";
import {
  CATEGORY_ICONS,
  DEFAULT_CATEGORY_ICON,
  resolveCategoryIconId,
  createCategoryIconElement
} from "../utils/category-icons.js";
import { formatErrorMessage, MAX_CATEGORY_NAME_LENGTH } from "../utils/category-utils.js";

const activeModalDismissers = new Set();

// Modal confirmation and dialog utility
export function showConfirmModal({
  title,
  description,
  confirmText = "Confirm",
  confirmDestructive = false,
  cancelText = "Cancel",
  onConfirm = () => {},
  onCancel = () => {}
}) {
  const modal = document.getElementById("confirm-modal");
  if (!modal) return;

  const titleEl = modal.querySelector(".modal-title");
  const descEl = modal.querySelector(".modal-description");
  const confirmBtn = modal.querySelector("#modal-confirm-btn");
  const cancelBtn = modal.querySelector("#modal-cancel-btn");

  if (titleEl) titleEl.textContent = title;
  if (descEl) descEl.textContent = description;
  if (confirmBtn) {
    confirmBtn.textContent = confirmText;
    confirmBtn.className = confirmDestructive ? "btn btn-destructive btn-sm" : "btn btn-primary btn-sm";
  }
  if (cancelBtn) cancelBtn.textContent = cancelText;

  modal.classList.add("active");

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    modal.classList.remove("active");
    if (confirmBtn) confirmBtn.onclick = null;
    if (cancelBtn) cancelBtn.onclick = null;
    activeModalDismissers.delete(forceDismiss);
  };

  const forceDismiss = () => {
    cleanup();
    onCancel();
  };
  activeModalDismissers.add(forceDismiss);

  confirmBtn.onclick = () => {
    cleanup();
    onConfirm();
  };

  cancelBtn.onclick = () => {
    cleanup();
    onCancel();
  };
}

export function closeModal() {
  const modal = document.getElementById("confirm-modal");
  if (modal) {
    modal.classList.remove("active");
    const confirmBtn = modal.querySelector("#modal-confirm-btn");
    const cancelBtn = modal.querySelector("#modal-cancel-btn");
    if (confirmBtn) confirmBtn.onclick = null;
    if (cancelBtn) cancelBtn.onclick = null;
  }
}

/**
 * Immediately close and destroy ALL open modals and overlays (used on vault lock).
 * Guarantees no modal, secret input, or category overlay remains visible behind the lock screen.
 */
export function closeAllModals() {
  const dismissers = Array.from(activeModalDismissers);
  activeModalDismissers.clear();
  for (const dismiss of dismissers) {
    try {
      dismiss();
    } catch (_) {}
  }

  closeModal();

  // Safety sweep for any remaining dynamic modal overlays
  document.querySelectorAll(".modal-overlay").forEach(el => {
    if (el.id === "confirm-modal") {
      el.classList.remove("active");
      const titleEl = el.querySelector(".modal-title");
      const descEl = el.querySelector(".modal-description");
      if (titleEl) titleEl.textContent = "Confirm Action";
      if (descEl) descEl.textContent = "Are you sure?";
    } else if (el.parentNode) {
      el.parentNode.removeChild(el);
    }
  });
}

function mountModal(overlayEl, onDismiss, defaultDismissResult = null) {
  const app = document.getElementById("app") || document.body;
  app.appendChild(overlayEl);

  void overlayEl.offsetHeight;
  overlayEl.classList.add("active");

  const onKeydown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      cleanup(defaultDismissResult);
    }
  };
  window.addEventListener("keydown", onKeydown);

  overlayEl.onclick = (e) => {
    if (e.target === overlayEl) {
      cleanup(defaultDismissResult);
    }
  };

  let cleaned = false;
  function cleanup(result, immediate = false) {
    if (cleaned) return;
    cleaned = true;
    activeModalDismissers.delete(forceDismiss);
    window.removeEventListener("keydown", onKeydown);
    overlayEl.classList.remove("active");
    if (immediate) {
      if (overlayEl.parentNode) {
        overlayEl.parentNode.removeChild(overlayEl);
      }
    } else {
      setTimeout(() => {
        if (overlayEl.parentNode) {
          overlayEl.parentNode.removeChild(overlayEl);
        }
      }, 200);
    }
    onDismiss(result);
  }

  function forceDismiss() {
    // Clear any input values before detaching from DOM
    overlayEl.querySelectorAll("input, textarea").forEach(inp => {
      inp.value = "";
    });
    cleanup(defaultDismissResult, true);
  }

  activeModalDismissers.add(forceDismiss);

  return cleanup;
}

function setupEyeToggle(container) {
  const toggleButtons = container.querySelectorAll(".password-toggle-btn");
  toggleButtons.forEach(btn => {
    btn.onclick = (e) => {
      e.preventDefault();
      const group = btn.closest(".password-input-group");
      if (!group) return;
      const input = group.querySelector("input");
      if (!input) return;
      if (input.type === "password") {
        input.type = "text";
        btn.style.color = "var(--accent)";
      } else {
        input.type = "password";
        btn.style.color = "";
      }
    };
  });
}

/**
 * Custom macOS-styled Change / Set PIN modal
 * @returns {Promise<string|null>} PIN or null if cancelled
 */
export function showPinModal({
  title = "Change PIN",
  subtitle = "Enter a 4 to 8 digit numeric PIN.",
  confirmText = "Update PIN"
} = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.innerHTML = `
      <div class="modal-dialog">
        <div class="modal-title">${escapeHtml(title)}</div>
        ${subtitle ? `<div class="modal-description">${escapeHtml(subtitle)}</div>` : ""}
        
        <div class="modal-form-group">
          <label for="modal-new-pin">New PIN (4–8 digits)</label>
          <div class="password-input-group">
            <input type="password" id="modal-new-pin" class="input-text input-mono" maxlength="8" inputmode="numeric" placeholder="Enter PIN">
            <button type="button" class="password-toggle-btn" tabindex="-1" title="Show/Hide PIN">👁</button>
          </div>
        </div>

        <div class="modal-form-group">
          <label for="modal-confirm-pin">Confirm PIN</label>
          <div class="password-input-group">
            <input type="password" id="modal-confirm-pin" class="input-text input-mono" maxlength="8" inputmode="numeric" placeholder="Confirm PIN">
            <button type="button" class="password-toggle-btn" tabindex="-1" title="Show/Hide PIN">👁</button>
          </div>
        </div>

        <div class="modal-error" id="modal-pin-error" style="display: none;"></div>

        <div class="modal-actions">
          <button id="modal-pin-cancel-btn" class="btn btn-secondary btn-sm" type="button">Cancel</button>
          <button id="modal-pin-submit-btn" class="btn btn-primary btn-sm" type="button">${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;

    const cleanup = mountModal(overlay, resolve, null);
    setupEyeToggle(overlay);

    const newPinInput = overlay.querySelector("#modal-new-pin");
    const confirmPinInput = overlay.querySelector("#modal-confirm-pin");
    const errorEl = overlay.querySelector("#modal-pin-error");
    const submitBtn = overlay.querySelector("#modal-pin-submit-btn");
    const cancelBtn = overlay.querySelector("#modal-pin-cancel-btn");

    function showError(msg) {
      errorEl.textContent = msg;
      errorEl.style.display = "block";
    }

    cancelBtn.onclick = () => cleanup(null);

    submitBtn.onclick = () => {
      const pin = newPinInput.value.trim();
      const confirm = confirmPinInput.value.trim();

      if (!pin) {
        showError("Please enter a PIN.");
        newPinInput.focus();
        return;
      }
      if (!/^\d{4,8}$/.test(pin)) {
        showError("PIN must be 4 to 8 numeric digits.");
        newPinInput.focus();
        return;
      }
      if (pin !== confirm) {
        showError("PINs do not match.");
        confirmPinInput.focus();
        return;
      }

      cleanup(pin);
    };

    [newPinInput, confirmPinInput].forEach(inp => {
      inp.addEventListener("input", () => {
        inp.value = inp.value.replace(/\D/g, "");
        errorEl.style.display = "none";
      });
    });

    newPinInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (!confirmPinInput.value) {
          confirmPinInput.focus();
        } else {
          submitBtn.click();
        }
      }
    });

    confirmPinInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submitBtn.click();
      }
    });

    setTimeout(() => newPinInput.focus(), 50);
  });
}

/**
 * Custom macOS-styled Change Master Password modal with real-time strength meter
 * @returns {Promise<string|null>} Password or null if cancelled
 */
export function showPasswordModal({
  title = "Change Master Password",
  subtitle = "Enter a new Master Password (minimum 6 characters).",
  confirmText = "Update Password"
} = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.innerHTML = `
      <div class="modal-dialog">
        <div class="modal-title">${escapeHtml(title)}</div>
        ${subtitle ? `<div class="modal-description">${escapeHtml(subtitle)}</div>` : ""}

        <div class="modal-form-group">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:var(--space-2xs);">
            <label for="modal-new-pwd" style="margin-bottom:0;">New Master Password</label>
            <span id="modal-pwd-strength-label" style="font-size:11px; color:var(--text-tertiary);">Empty</span>
          </div>
          <div class="password-input-group">
            <input type="password" id="modal-new-pwd" class="input-text input-mono" placeholder="New Password">
            <button type="button" class="password-toggle-btn" tabindex="-1" title="Show/Hide Password">👁</button>
          </div>
          <div class="modal-entropy-bar">
            <div id="modal-pwd-entropy-fill" class="modal-entropy-fill weak" style="width: 0%;"></div>
          </div>
        </div>

        <div class="modal-form-group">
          <label for="modal-confirm-pwd">Confirm Master Password</label>
          <div class="password-input-group">
            <input type="password" id="modal-confirm-pwd" class="input-text input-mono" placeholder="Confirm Password">
            <button type="button" class="password-toggle-btn" tabindex="-1" title="Show/Hide Password">👁</button>
          </div>
        </div>

        <div class="modal-error" id="modal-pwd-error" style="display: none;"></div>

        <div class="modal-actions">
          <button id="modal-pwd-cancel-btn" class="btn btn-secondary btn-sm" type="button">Cancel</button>
          <button id="modal-pwd-submit-btn" class="btn btn-primary btn-sm" type="button">${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;

    const cleanup = mountModal(overlay, resolve, null);
    setupEyeToggle(overlay);

    const newPwdInput = overlay.querySelector("#modal-new-pwd");
    const confirmPwdInput = overlay.querySelector("#modal-confirm-pwd");
    const strengthLabel = overlay.querySelector("#modal-pwd-strength-label");
    const entropyFill = overlay.querySelector("#modal-pwd-entropy-fill");
    const errorEl = overlay.querySelector("#modal-pwd-error");
    const submitBtn = overlay.querySelector("#modal-pwd-submit-btn");
    const cancelBtn = overlay.querySelector("#modal-pwd-cancel-btn");

    function showError(msg) {
      errorEl.textContent = msg;
      errorEl.style.display = "block";
    }

    newPwdInput.addEventListener("input", () => {
      errorEl.style.display = "none";
      const val = newPwdInput.value;
      const strength = calculatePasswordStrength(val);
      entropyFill.className = `modal-entropy-fill ${strength.class}`;
      entropyFill.style.width = `${strength.percent}%`;
      strengthLabel.textContent = `${strength.label}${val.length ? ` (${val.length} chars)` : ""}`;
    });

    confirmPwdInput.addEventListener("input", () => {
      errorEl.style.display = "none";
    });

    cancelBtn.onclick = () => cleanup(null);

    submitBtn.onclick = () => {
      const pwd = newPwdInput.value;
      const confirm = confirmPwdInput.value;

      if (!pwd) {
        showError("Please enter a password.");
        newPwdInput.focus();
        return;
      }
      if (pwd.length < 6) {
        showError("Password must be at least 6 characters.");
        newPwdInput.focus();
        return;
      }
      if (pwd !== confirm) {
        showError("Passwords do not match.");
        confirmPwdInput.focus();
        return;
      }

      cleanup(pwd);
    };

    newPwdInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (!confirmPwdInput.value) {
          confirmPwdInput.focus();
        } else {
          submitBtn.click();
        }
      }
    });

    confirmPwdInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submitBtn.click();
      }
    });

    setTimeout(() => newPwdInput.focus(), 50);
  });
}

/**
 * Custom macOS-styled Import Backup Password modal
 * @returns {Promise<{cancelled: boolean, password: string|null, backupPin: string|null}>}
 */
export function showBackupPasswordModal({
  title = "Backup Credentials",
  subtitle = "Enter the password (and PIN, if the backup used PIN + Password) that encrypted this backup file. Your current local PIN and password remain active after import.",
  confirmText = "Import"
} = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.innerHTML = `
      <div class="modal-dialog">
        <div class="modal-title">${escapeHtml(title)}</div>
        ${subtitle ? `<div class="modal-description">${escapeHtml(subtitle)}</div>` : ""}

        <div class="modal-form-group">
          <label for="modal-backup-pwd">Backup Password (or PIN if PIN Only)</label>
          <div class="password-input-group">
            <input type="password" id="modal-backup-pwd" class="input-text input-mono" placeholder="Leave blank for current vault key">
            <button type="button" class="password-toggle-btn" tabindex="-1" title="Show/Hide Password">👁</button>
          </div>
        </div>

        <div class="modal-form-group">
          <label for="modal-backup-pin">Backup PIN (Optional, for PIN + Password backups)</label>
          <div class="password-input-group">
            <input type="password" id="modal-backup-pin" class="input-text input-mono" maxlength="8" inputmode="numeric" placeholder="Leave blank if not applicable">
            <button type="button" class="password-toggle-btn" tabindex="-1" title="Show/Hide Backup PIN">👁</button>
          </div>
        </div>

        <div class="modal-actions">
          <button id="modal-backup-cancel-btn" class="btn btn-secondary btn-sm" type="button">Cancel</button>
          <button id="modal-backup-submit-btn" class="btn btn-primary btn-sm" type="button">${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;

    const cleanup = mountModal(overlay, resolve, {
      cancelled: true,
      password: null,
      backupPin: null
    });
    setupEyeToggle(overlay);

    const pwdInput = overlay.querySelector("#modal-backup-pwd");
    const pinInput = overlay.querySelector("#modal-backup-pin");
    const submitBtn = overlay.querySelector("#modal-backup-submit-btn");
    const cancelBtn = overlay.querySelector("#modal-backup-cancel-btn");

    if (pinInput) {
      pinInput.addEventListener("input", () => {
        pinInput.value = pinInput.value.replace(/\D/g, "");
      });
    }

    cancelBtn.onclick = () => cleanup({ cancelled: true, password: null, backupPin: null });

    submitBtn.onclick = () => {
      const val = pwdInput.value;
      const password = val && val.trim().length > 0 ? val : null;
      const pinVal = pinInput ? pinInput.value.trim() : "";
      const backupPin = pinVal.length > 0 ? pinVal : null;
      cleanup({ cancelled: false, password, backupPin });
    };

    [pwdInput, pinInput].forEach(inp => {
      if (!inp) return;
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          submitBtn.click();
        }
      });
    });

    setTimeout(() => pwdInput.focus(), 50);
  });
}

/**
 * Helper to populate a controlled 5-column Feather SVG icon picker grid.
 */
function buildIconPickerGrid(gridEl, selectedIconId, onSelect) {
  gridEl.innerHTML = "";
  let current = resolveCategoryIconId(selectedIconId);

  const buttons = [];
  for (const icon of CATEGORY_ICONS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `icon-picker-cell${icon.id === current ? " selected" : ""}`;
    btn.dataset.iconId = icon.id;
    btn.setAttribute("aria-label", icon.label);
    btn.setAttribute("aria-pressed", String(icon.id === current));
    btn.dataset.tooltip = icon.label;
    btn.appendChild(createCategoryIconElement(icon.id, { size: 17 }));

    btn.onclick = () => {
      current = icon.id;
      buttons.forEach(b => {
        const isSel = b.dataset.iconId === current;
        b.classList.toggle("selected", isSel);
        b.setAttribute("aria-pressed", String(isSel));
      });
      onSelect(current);
    };

    buttons.push(btn);
    gridEl.appendChild(btn);
  }
}

/**
 * Create or Rename a Custom Category modal.
 * Delegates validation authoritatively to Rust via `onSubmit({ name, icon })`.
 */
export function showCategoryEditorModal({
  mode = "create",
  entryTypeLabel = "",
  initialName = "",
  initialIcon = DEFAULT_CATEGORY_ICON,
  onSubmit
} = {}) {
  return new Promise((resolve) => {
    const isCreate = mode === "create";
    let selectedIcon = resolveCategoryIconId(initialIcon);
    let isSubmitting = false;

    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.innerHTML = `
      <div class="modal-dialog modal-category-dialog">
        <div class="modal-title" id="modal-cat-title"></div>
        <div class="modal-description" id="modal-cat-desc"></div>

        <div class="modal-form-group">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
            <label for="modal-cat-name-input" style="margin-bottom:0;">Category Name</label>
            <span id="modal-cat-char-count" style="font-size:11px; color:var(--text-tertiary);"></span>
          </div>
          <input type="text" id="modal-cat-name-input" class="input-text" maxlength="${MAX_CATEGORY_NAME_LENGTH}" placeholder="e.g. Work, School, Personal">
        </div>

        ${isCreate ? `
          <div class="modal-form-group">
            <label>Icon</label>
            <div id="modal-cat-icon-grid" class="icon-picker-grid"></div>
          </div>
        ` : ""}

        <div class="modal-error" id="modal-cat-error" style="display:none;"></div>

        <div class="modal-actions">
          <button id="modal-cat-cancel-btn" class="btn btn-secondary btn-sm" type="button">Cancel</button>
          <button id="modal-cat-submit-btn" class="btn btn-primary btn-sm" type="button"></button>
        </div>
      </div>
    `;

    const cleanup = mountModal(overlay, resolve, null);

    const titleEl = overlay.querySelector("#modal-cat-title");
    const descEl = overlay.querySelector("#modal-cat-desc");
    const nameInput = overlay.querySelector("#modal-cat-name-input");
    const charCount = overlay.querySelector("#modal-cat-char-count");
    const errorEl = overlay.querySelector("#modal-cat-error");
    const cancelBtn = overlay.querySelector("#modal-cat-cancel-btn");
    const submitBtn = overlay.querySelector("#modal-cat-submit-btn");

    titleEl.textContent = isCreate ? "New Category" : "Rename Category";
    descEl.textContent = isCreate
      ? `Create a custom category inside ${entryTypeLabel || "this vault type"}.`
      : `Rename this category. Assigned entries and timestamps will stay intact.`;
    submitBtn.textContent = isCreate ? "Create" : "Rename";

    // Assign via .value (safe against quotes / HTML characters)
    nameInput.value = initialName || "";
    const updateCounter = () => {
      const len = Array.from(nameInput.value).length;
      charCount.textContent = `${len}/${MAX_CATEGORY_NAME_LENGTH}`;
    };
    updateCounter();

    if (isCreate) {
      const iconGrid = overlay.querySelector("#modal-cat-icon-grid");
      buildIconPickerGrid(iconGrid, selectedIcon, (nextIcon) => {
        selectedIcon = nextIcon;
        errorEl.style.display = "none";
      });
    }

    function showError(msg) {
      errorEl.textContent = msg;
      errorEl.style.display = "block";
    }

    nameInput.addEventListener("input", () => {
      errorEl.style.display = "none";
      updateCounter();
    });

    cancelBtn.onclick = () => cleanup(null);

    async function handleSubmit() {
      if (isSubmitting) return;
      const rawName = nameInput.value;

      if (!onSubmit) {
        cleanup({ name: rawName, icon: selectedIcon });
        return;
      }

      isSubmitting = true;
      submitBtn.disabled = true;
      submitBtn.textContent = isCreate ? "Creating..." : "Saving...";
      errorEl.style.display = "none";

      try {
        const result = await onSubmit({ name: rawName, icon: selectedIcon });
        cleanup(result);
      } catch (err) {
        showError(formatErrorMessage(err, "Failed to save category"));
        isSubmitting = false;
        submitBtn.disabled = false;
        submitBtn.textContent = isCreate ? "Create" : "Rename";
        nameInput.focus();
      }
    }

    submitBtn.onclick = handleSubmit;

    nameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        handleSubmit();
      }
    });

    setTimeout(() => {
      nameInput.focus();
      if (!isCreate) nameInput.select();
    }, 50);
  });
}

/**
 * Controlled Feather SVG icon picker modal for changing an existing category's icon.
 */
export function showCategoryIconPickerModal({
  categoryName = "",
  currentIcon = DEFAULT_CATEGORY_ICON,
  privacyShieldEnabled = false,
  onSubmit
} = {}) {
  return new Promise((resolve) => {
    let selectedIcon = resolveCategoryIconId(currentIcon);
    let isSubmitting = false;

    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.innerHTML = `
      <div class="modal-dialog modal-category-dialog">
        <div class="modal-title">Choose Category Icon</div>
        <div class="modal-description" id="modal-icon-desc"></div>

        <div class="modal-form-group">
          <div id="modal-icon-only-grid" class="icon-picker-grid"></div>
        </div>

        <div class="modal-error" id="modal-icon-error" style="display:none;"></div>

        <div class="modal-actions">
          <button id="modal-icon-cancel-btn" class="btn btn-secondary btn-sm" type="button">Cancel</button>
          <button id="modal-icon-submit-btn" class="btn btn-primary btn-sm" type="button">Save Icon</button>
        </div>
      </div>
    `;

    const cleanup = mountModal(overlay, resolve, null);

    const descEl = overlay.querySelector("#modal-icon-desc");
    const gridEl = overlay.querySelector("#modal-icon-only-grid");
    const errorEl = overlay.querySelector("#modal-icon-error");
    const cancelBtn = overlay.querySelector("#modal-icon-cancel-btn");
    const submitBtn = overlay.querySelector("#modal-icon-submit-btn");

    const visibleCatName = privacyShieldEnabled ? "Private Category" : categoryName;
    descEl.textContent = visibleCatName
      ? `Select an icon for "${visibleCatName}".`
      : "Select a category icon.";

    buildIconPickerGrid(gridEl, selectedIcon, (nextIcon) => {
      selectedIcon = nextIcon;
      errorEl.style.display = "none";
    });

    cancelBtn.onclick = () => cleanup(null);

    submitBtn.onclick = async () => {
      if (isSubmitting) return;
      if (!onSubmit) {
        cleanup(selectedIcon);
        return;
      }

      isSubmitting = true;
      submitBtn.disabled = true;
      submitBtn.textContent = "Saving...";
      errorEl.style.display = "none";

      try {
        const result = await onSubmit(selectedIcon);
        cleanup(result);
      } catch (err) {
        errorEl.textContent = formatErrorMessage(err, "Failed to update icon");
        errorEl.style.display = "block";
        isSubmitting = false;
        submitBtn.disabled = false;
        submitBtn.textContent = "Save Icon";
      }
    };
  });
}

/**
 * Move one or multiple entries to a custom category or Uncategorized.
 * For bulk moves (> 1 entry), explicitly displays destination confirmation before executing.
 */
export function showMoveToCategoryModal({
  entryTypeLabel = "",
  categories = [],
  selectedEntries = [],
  currentCategoryId = undefined,
  privacyShieldEnabled = false,
  onSubmit
} = {}) {
  return new Promise((resolve) => {
    const isBulk = selectedEntries.length > 1;
    let selectedDestId = currentCategoryId === undefined ? null : (currentCategoryId || null);
    let selectedDestLabel = "Uncategorized";
    if (selectedDestId) {
      const found = categories.find(c => c.id === selectedDestId);
      if (found) selectedDestLabel = privacyShieldEnabled ? "Private Category" : found.name;
      else selectedDestId = null;
    }
    let isSubmitting = false;

    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.innerHTML = `
      <div class="modal-dialog modal-category-dialog">
        <div class="modal-title" id="modal-move-title"></div>
        <div class="modal-description" id="modal-move-desc"></div>

        <div class="move-dest-list" id="modal-move-list"></div>

        <div class="move-confirm-banner" id="modal-move-confirm-banner" style="display:none;"></div>
        <div class="modal-error" id="modal-move-error" style="display:none;"></div>

        <div class="modal-actions">
          <button id="modal-move-cancel-btn" class="btn btn-secondary btn-sm" type="button">Cancel</button>
          <button id="modal-move-submit-btn" class="btn btn-primary btn-sm" type="button"></button>
        </div>
      </div>
    `;

    const cleanup = mountModal(overlay, resolve, null);

    const titleEl = overlay.querySelector("#modal-move-title");
    const descEl = overlay.querySelector("#modal-move-desc");
    const listEl = overlay.querySelector("#modal-move-list");
    const confirmBanner = overlay.querySelector("#modal-move-confirm-banner");
    const errorEl = overlay.querySelector("#modal-move-error");
    const cancelBtn = overlay.querySelector("#modal-move-cancel-btn");
    const submitBtn = overlay.querySelector("#modal-move-submit-btn");

    if (isBulk) {
      titleEl.textContent = `Move ${selectedEntries.length} Entries`;
      descEl.textContent = `Choose a destination inside ${entryTypeLabel || "this vault type"} and confirm the move.`;
    } else {
      const entryTitle = privacyShieldEnabled ? "Private Entry" : (selectedEntries[0]?.title || "Entry");
      titleEl.textContent = "Move to Category";
      descEl.textContent = `Select a destination for "${entryTitle}".`;
    }

    function updateConfirmUi() {
      if (isBulk) {
        confirmBanner.style.display = "block";
        confirmBanner.textContent = `Destination: ${selectedDestLabel} (${selectedEntries.length} entries will be moved)`;
        submitBtn.textContent = `Confirm Move (${selectedEntries.length})`;
      } else {
        confirmBanner.style.display = "none";
        submitBtn.textContent = "Move";
      }
    }

    const rowButtons = [];

    function addOptionRow({ id, label, iconId, count, isSystem }) {
      const btn = document.createElement("button");
      btn.type = "button";
      const isSelected = (id === null && selectedDestId === null) || (id !== null && id === selectedDestId);
      btn.className = `move-dest-option${isSelected ? " selected" : ""}`;
      btn.dataset.destId = id === null ? "" : id;

      const left = document.createElement("span");
      left.className = "move-dest-left";

      const iconWrap = document.createElement("span");
      iconWrap.className = "move-dest-icon";
      iconWrap.appendChild(createCategoryIconElement(iconId || DEFAULT_CATEGORY_ICON, { size: 15 }));

      const nameSpan = document.createElement("span");
      nameSpan.className = "move-dest-name";
      nameSpan.textContent = label;

      left.appendChild(iconWrap);
      left.appendChild(nameSpan);

      const right = document.createElement("span");
      right.className = "move-dest-right";
      if (isSystem) {
        const sysTag = document.createElement("span");
        sysTag.className = "badge";
        sysTag.textContent = "System";
        right.appendChild(sysTag);
      } else if (typeof count === "number") {
        const countBadge = document.createElement("span");
        countBadge.className = "badge";
        countBadge.textContent = String(count);
        right.appendChild(countBadge);
      }

      btn.appendChild(left);
      btn.appendChild(right);

      btn.onclick = () => {
        selectedDestId = id;
        selectedDestLabel = label;
        errorEl.style.display = "none";
        rowButtons.forEach(b => {
          const match = (id === null && b.dataset.destId === "") || (id !== null && b.dataset.destId === id);
          b.classList.toggle("selected", match);
        });
        updateConfirmUi();
      };

      rowButtons.push(btn);
      listEl.appendChild(btn);
    }

    // System Uncategorized option always available
    addOptionRow({
      id: null,
      label: "Uncategorized",
      iconId: "archive",
      isSystem: true
    });

    for (const cat of categories) {
      addOptionRow({
        id: cat.id,
        label: privacyShieldEnabled ? "Private Category" : cat.name,
        iconId: cat.icon || DEFAULT_CATEGORY_ICON,
        count: cat.entry_count,
        isSystem: false
      });
    }

    updateConfirmUi();

    cancelBtn.onclick = () => cleanup(null);

    submitBtn.onclick = async () => {
      if (isSubmitting) return;
      if (!onSubmit) {
        cleanup({ targetCategoryId: selectedDestId, label: selectedDestLabel });
        return;
      }

      isSubmitting = true;
      submitBtn.disabled = true;
      submitBtn.textContent = "Moving...";
      errorEl.style.display = "none";

      try {
        const result = await onSubmit(selectedDestId, selectedDestLabel);
        cleanup(result);
      } catch (err) {
        errorEl.textContent = formatErrorMessage(err, "Failed to move entries");
        errorEl.style.display = "block";
        isSubmitting = false;
        submitBtn.disabled = false;
        updateConfirmUi();
      }
    };
  });
}
