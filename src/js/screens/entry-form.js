import { invokeCommand } from "../utils/tauri-bridge.js";
import { CATEGORIES, getCategoryMeta } from "../utils/helpers.js";
import {
  mergePreservedEntryFields,
  extractUnknownTopLevelEntryFields,
  formatErrorMessage
} from "../utils/category-utils.js";
import { maskCategoryName, applyPrivacyToggleButtonState, PRIVACY_EYE_OFF_SVG } from "../utils/privacy-shield.js";
import { showToast } from "../components/toast.js";
import { showCategoryEditorModal } from "../components/modal.js";
import {
  cleanCodeLine,
  detectCodeType,
  extractCodes,
  CODE_FORMAT_PRESETS
} from "../utils/code-detector.js";

export function initEntryFormScreen({
  onBack,
  onSaved,
  onOpenGenerator,
  onCategoryCreated = null,
  privacyShield = null
}) {
  const container = document.getElementById("screen-entry-form");
  let editEntryId = null;
  let selectedCategory = null;
  let selectedCustomCategoryId = null;
  let categoriesLoaded = false;
  let availableCategories = [];
  let customFieldsList = [];
  let existingCodesMap = new Map();
  let existingEntryFields = {};
  let existingEntryFavorite = false;
  let existingUnknownTopLevel = {};
  let isSaving = false;
  let formRenderToken = 0;

  container.innerHTML = `
    <header class="app-header">
      <div class="header-left header-left-flex">
        <button id="form-back-btn" class="btn-icon" data-tooltip="Cancel and Go Back">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="15 18 9 12 15 6"></polyline>
          </svg>
        </button>
        <div class="header-title header-title-truncate">
          <span id="form-header-title" class="header-text-ellipsis">Add Secret</span>
        </div>
      </div>
      <div class="header-right">
        <button id="form-privacy-btn" class="btn-icon" type="button" aria-label="Enable Privacy Shield" aria-pressed="false" data-tooltip="Enable Privacy Shield"></button>
        <button id="form-save-btn" class="btn btn-primary btn-sm" data-tooltip="Save Secret to Vault">Save</button>
      </div>
    </header>

    <div id="form-privacy-curtain" class="privacy-curtain" style="display:none;">
      <div class="privacy-curtain-card">
        <div class="privacy-curtain-icon">${PRIVACY_EYE_OFF_SVG}</div>
        <div class="privacy-curtain-title">Privacy Shield Active</div>
        <div class="privacy-curtain-desc">Entry editing fields are concealed while Privacy Shield is enabled. Your unsaved edits remain safely in memory.</div>
        <button id="form-unshield-btn" type="button" class="btn btn-secondary btn-sm">Disable Privacy Shield</button>
      </div>
    </div>
    <div id="form-type-picker" class="type-picker-grid" style="display:none;"></div>
    <div id="form-fields-container" class="entry-scroll-content" style="display:none;"></div>
  `;

  const typePicker = container.querySelector("#form-type-picker");
  const fieldsContainer = container.querySelector("#form-fields-container");
  const headerTitle = container.querySelector("#form-header-title");
  const saveBtn = container.querySelector("#form-save-btn");
  const privacyBtn = container.querySelector("#form-privacy-btn");
  const privacyCurtain = container.querySelector("#form-privacy-curtain");
  const unshieldBtn = container.querySelector("#form-unshield-btn");

  const isShieldEnabled = () => Boolean(privacyShield && privacyShield.isEnabled());

  function updateFormPrivacyCurtain() {
    const shieldOn = isShieldEnabled();
    applyPrivacyToggleButtonState(privacyBtn, shieldOn);
    if (!privacyCurtain) return;
    const isEditingForm = fieldsContainer.style.display !== "none";
    if (shieldOn && isEditingForm) {
      privacyCurtain.style.display = "flex";
      fieldsContainer.style.display = "none";
      fieldsContainer.setAttribute("aria-hidden", "true");
      saveBtn.style.visibility = "hidden";
      headerTitle.textContent = "Private Entry";
    } else if (!shieldOn && privacyCurtain.style.display !== "none") {
      privacyCurtain.style.display = "none";
      fieldsContainer.style.display = "flex";
      fieldsContainer.removeAttribute("aria-hidden");
      saveBtn.style.visibility = "";
      if (selectedCategory) {
        const meta = getCategoryMeta(selectedCategory);
        headerTitle.textContent = editEntryId ? `Edit ${meta.label}` : `New ${meta.label}`;
      }
    } else if (!shieldOn) {
      privacyCurtain.style.display = "none";
      fieldsContainer.removeAttribute("aria-hidden");
      saveBtn.style.visibility = "";
    }
    const catSel = fieldsContainer.querySelector("#f-custom-category");
    if (catSel && availableCategories.length > 0) {
      populateCategorySelect(catSel, availableCategories, selectedCustomCategoryId);
    }
  }

  if (privacyBtn) {
    privacyBtn.onclick = () => {
      if (privacyShield) privacyShield.toggle();
    };
  }
  if (unshieldBtn) {
    unshieldBtn.onclick = () => {
      if (privacyShield) privacyShield.setEnabled(false);
    };
  }
  if (privacyShield) {
    privacyShield.subscribe(() => {
      updateFormPrivacyCurtain();
    });
  }

  container.querySelector("#form-back-btn").onclick = onBack;

  function renderTypePicker() {
    formRenderToken++;
    isSaving = false;
    saveBtn.disabled = false;
    saveBtn.textContent = "Save";
    typePicker.innerHTML = "";

    const heading = document.createElement("div");
    heading.style.cssText =
      "font-size:var(--font-size-xs); font-weight:700; text-transform:uppercase; color:var(--text-secondary); margin-bottom:4px;";
    heading.textContent = "Choose Vault Type";
    typePicker.appendChild(heading);

    typePicker.style.display = "flex";
    fieldsContainer.style.display = "none";
    headerTitle.textContent = "Select Vault Type";
    saveBtn.style.display = "none";
    updateFormPrivacyCurtain();

    for (const [key, meta] of Object.entries(CATEGORIES)) {
      const card = document.createElement("div");
      card.className = "type-picker-card";
      card.dataset.entryType = key;

      const iconDiv = document.createElement("div");
      iconDiv.className = "type-picker-icon";
      iconDiv.textContent = meta.icon;

      const infoDiv = document.createElement("div");
      infoDiv.className = "type-picker-info";

      const titleDiv = document.createElement("div");
      titleDiv.className = "type-picker-title";
      titleDiv.textContent = meta.label;

      infoDiv.appendChild(titleDiv);
      card.appendChild(iconDiv);
      card.appendChild(infoDiv);
      card.onclick = () => {
        setupFormForCategory(key, null, null);
      };
      typePicker.appendChild(card);
    }
  }

  function setupNew(preselectedEntryType = null, preselectedCustomCategoryId = null) {
    editEntryId = null;
    selectedCustomCategoryId = preselectedCustomCategoryId || null;
    availableCategories = [];
    isSaving = false;
    saveBtn.disabled = false;
    saveBtn.textContent = "Save";
    existingCodesMap.clear();
    existingEntryFields = {};
    existingEntryFavorite = false;
    existingUnknownTopLevel = {};
    customFieldsList = [{ label: "Key", value: "", is_secret: false }];

    if (preselectedEntryType && CATEGORIES[preselectedEntryType]) {
      setupFormForCategory(preselectedEntryType, null, selectedCustomCategoryId);
    } else {
      renderTypePicker();
    }
  }

  function setupEdit(entry) {
    editEntryId = entry.id;
    selectedCategory = entry.category;
    selectedCustomCategoryId = entry.custom_category_id || null;
    availableCategories = [];
    isSaving = false;
    saveBtn.disabled = false;
    saveBtn.textContent = "Save";
    existingCodesMap.clear();
    existingEntryFields = entry.fields ? JSON.parse(JSON.stringify(entry.fields)) : {};
    existingEntryFavorite = !!entry.favorite;
    existingUnknownTopLevel = extractUnknownTopLevelEntryFields(entry);

    if (entry.category === "recovery_code" && Array.isArray(entry.fields?.codes)) {
      entry.fields.codes.forEach(c => {
        if (c && c.code) {
          const raw = String(c.code).trim();
          existingCodesMap.set(raw, !!c.used);
          const cleaned = cleanCodeLine(raw);
          if (cleaned) existingCodesMap.set(cleaned, !!c.used);
        }
      });
    }

    customFieldsList =
      entry.category === "custom" && Array.isArray(entry.fields?.fields)
        ? JSON.parse(JSON.stringify(entry.fields.fields))
        : [{ label: "Key", value: "", is_secret: false }];

    setupFormForCategory(entry.category, entry, selectedCustomCategoryId);
  }

  function clearData() {
    formRenderToken++;
    editEntryId = null;
    selectedCategory = null;
    selectedCustomCategoryId = null;
    categoriesLoaded = false;
    availableCategories = [];
    customFieldsList = [];
    existingCodesMap.clear();
    existingEntryFields = {};
    existingEntryFavorite = false;
    existingUnknownTopLevel = {};
    isSaving = false;
    fieldsContainer.innerHTML = "";
    fieldsContainer.style.display = "none";
    fieldsContainer.removeAttribute("aria-hidden");
    typePicker.innerHTML = "";
    typePicker.style.display = "none";
    if (privacyCurtain) privacyCurtain.style.display = "none";
  }

  function populateCategorySelect(selectEl, categories, currentCatId) {
    if (!selectEl) return;
    selectEl.innerHTML = "";

    const uncatOpt = document.createElement("option");
    uncatOpt.value = "";
    uncatOpt.textContent = "Uncategorized";
    selectEl.appendChild(uncatOpt);

    let hasSelected = false;
    const shieldOn = isShieldEnabled();
    for (const cat of categories) {
      const opt = document.createElement("option");
      opt.value = cat.id;
      opt.textContent = maskCategoryName(cat.name, shieldOn);
      if (currentCatId && cat.id === currentCatId) {
        hasSelected = true;
      }
      selectEl.appendChild(opt);
    }

    selectEl.value = hasSelected ? currentCatId : "";
    selectedCustomCategoryId = selectEl.value || null;
  }

  async function loadCategoriesForType(catKey, selectEl, token) {
    categoriesLoaded = false;
    try {
      const overview = await invokeCommand("get_entry_type_overview", {
        entryType: catKey
      });
      if (token !== formRenderToken) return;
      availableCategories = Array.isArray(overview?.categories) ? overview.categories : [];
      populateCategorySelect(selectEl, availableCategories, selectedCustomCategoryId);
      categoriesLoaded = true;
    } catch (err) {
      if (token !== formRenderToken) return;
      // Preserve existing selectedCustomCategoryId on transient overview fetch failure
      // so saving an edited entry never silently strips its category assignment.
      availableCategories = [];
      if (selectEl) {
        selectEl.innerHTML = "";
        const uncatOpt = document.createElement("option");
        uncatOpt.value = "";
        uncatOpt.textContent = "Uncategorized";
        selectEl.appendChild(uncatOpt);

        if (selectedCustomCategoryId) {
          const preservedOpt = document.createElement("option");
          preservedOpt.value = selectedCustomCategoryId;
          preservedOpt.textContent = "Current Category (preserved)";
          selectEl.appendChild(preservedOpt);
          selectEl.value = selectedCustomCategoryId;
        } else {
          selectEl.value = "";
        }
      }
      categoriesLoaded = false;
    }
  }

  function setupFormForCategory(catKey, existingEntry = null, initialCustomCatId = null) {
    const token = ++formRenderToken;
    selectedCategory = catKey;
    selectedCustomCategoryId = initialCustomCatId || existingEntry?.custom_category_id || null;
    isSaving = false;
    saveBtn.disabled = false;
    saveBtn.textContent = "Save";

    const meta = getCategoryMeta(catKey);
    typePicker.style.display = "none";
    fieldsContainer.style.display = "flex";
    saveBtn.style.display = "inline-flex";
    headerTitle.textContent = existingEntry ? `Edit ${meta.label}` : `New ${meta.label}`;

    const ef = existingEntry?.fields || {};

    // Static HTML templates ONLY — zero dynamic secret/user value interpolation!
    let specificHtml = "";

    if (catKey === "login") {
      specificHtml = `
        <div class="form-group">
          <label class="form-label" for="f-username">Username</label>
          <input type="text" id="f-username" class="input-text" placeholder="e.g. john_doe">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-email">Email</label>
          <input type="email" id="f-email" class="input-text" placeholder="name@example.com">
        </div>
        <div class="form-group">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <label class="form-label" for="f-password">Password</label>
            <button type="button" class="btn-ghost btn-sm" id="gen-pwd-quick-btn" style="color:var(--accent); font-size:11px; padding:2px 6px;">
              ⚡ Generate
            </button>
          </div>
          <div class="password-input-group">
            <input type="password" id="f-password" class="input-text input-mono" placeholder="Password">
            <button type="button" class="password-toggle-btn" id="toggle-pwd-btn">👁</button>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="f-url">Website URL</label>
          <input type="text" id="f-url" class="input-text" placeholder="https://example.com">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-totp">TOTP Secret / Setup Key (Optional)</label>
          <input type="text" id="f-totp" class="input-text input-mono" placeholder="Base32 Key (e.g. JBSWY3DPEHPK3PXP)">
        </div>
      `;
    } else if (catKey === "api_key") {
      specificHtml = `
        <div class="form-group">
          <label class="form-label" for="f-service">Service / Provider</label>
          <input type="text" id="f-service" class="input-text" placeholder="e.g. OpenAI, Stripe, AWS">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-key-name">Key Name / Identifier</label>
          <input type="text" id="f-key-name" class="input-text" placeholder="e.g. Production Key, Server-1">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-key-value">API Key / Token Value</label>
          <input type="text" id="f-key-value" class="input-text input-mono" placeholder="sk-...">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-secret">API Secret (Optional)</label>
          <input type="password" id="f-secret" class="input-text input-mono" placeholder="Secret / Private Key">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-endpoint">Endpoint URL (Optional)</label>
          <input type="text" id="f-endpoint" class="input-text" placeholder="https://api.example.com/v1">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-expiry">Expiry Date (Optional)</label>
          <input type="text" id="f-expiry" class="input-text" placeholder="YYYY-MM-DD">
        </div>
      `;
    } else if (catKey === "seed_phrase") {
      specificHtml = `
        <div class="form-group">
          <label class="form-label" for="f-wallet">Wallet / Blockchain</label>
          <input type="text" id="f-wallet" class="input-text" placeholder="e.g. MetaMask, Ledger, Solana">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-words">Recovery Words (12 or 24 words separated by space)</label>
          <textarea id="f-words" class="input-textarea input-mono" placeholder="word1 word2 word3 ... word12"></textarea>
        </div>
        <div class="form-group">
          <label class="form-label" for="f-passphrase">Passphrase / 13th Word (Optional)</label>
          <input type="password" id="f-passphrase" class="input-text input-mono" placeholder="Optional extra passphrase">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-derivation">Derivation Path (Optional)</label>
          <input type="text" id="f-derivation" class="input-text input-mono" placeholder="m/44'/60'/0'/0/0">
        </div>
      `;
    } else if (catKey === "recovery_code") {
      specificHtml = `
        <div class="form-group">
          <label class="form-label" for="f-service">Service / Platform</label>
          <input type="text" id="f-service" class="input-text" placeholder="e.g. Google, Discord, GitHub">
        </div>
        <div class="form-group">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:var(--space-xs);">
            <label class="form-label" for="f-code-type-select" style="margin-bottom:0;">Code Format / Type</label>
            <span id="code-detection-badge" class="detection-badge" style="display:none;"></span>
          </div>
          <select id="f-code-type-select" class="input-select"></select>
          <input type="text" id="f-custom-code-type" class="input-text" placeholder="Enter custom code name (e.g. University Portal, Work VPN, Router Pin)" style="display:none; margin-top:6px;">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-codes">Codes (Paste one per line or full list)</label>
          <textarea id="f-codes" class="input-textarea input-mono" style="min-height:130px;" placeholder="Paste codes here (e.g. 1. 1481 9401 or 2dj4-xbtz)..."></textarea>
          <div style="font-size:11px; color:var(--text-tertiary); margin-top:4px;">Auto-cleans numbered lists (1.), bullets, spaces, and multi-columns. Format is auto-detected.</div>
        </div>
      `;
    } else if (catKey === "product_key") {
      specificHtml = `
        <div class="form-group">
          <label class="form-label" for="f-software">Software / Product Name</label>
          <input type="text" id="f-software" class="input-text" placeholder="e.g. Windows 11 Pro, JetBrains, Ableton">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-key-value">License / Serial Key</label>
          <input type="text" id="f-key-value" class="input-text input-mono" placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-activation">Activation Portal / URL</label>
          <input type="text" id="f-activation" class="input-text" placeholder="https://...">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-purchase">Purchase Date</label>
          <input type="text" id="f-purchase" class="input-text" placeholder="YYYY-MM-DD">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-expiry">Expiry / Renewal</label>
          <input type="text" id="f-expiry" class="input-text" placeholder="Lifetime or YYYY-MM-DD">
        </div>
      `;
    } else if (catKey === "secure_note") {
      specificHtml = `
        <div class="form-group">
          <label class="form-label" for="f-content">Encrypted Note Body</label>
          <textarea id="f-content" class="input-textarea" style="min-height:160px;" placeholder="Write sensitive notes, codes, instructions..."></textarea>
        </div>
      `;
    } else if (catKey === "ssh_key") {
      specificHtml = `
        <div class="form-group">
          <label class="form-label" for="f-key-name">Key Name / Identifier</label>
          <input type="text" id="f-key-name" class="input-text" placeholder="e.g. id_ed25519_prod">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-key-type">Key Type</label>
          <input type="text" id="f-key-type" class="input-text" placeholder="e.g. Ed25519, RSA 4096">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-private-key">Private Key</label>
          <textarea id="f-private-key" class="input-textarea input-mono" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----..."></textarea>
        </div>
        <div class="form-group">
          <label class="form-label" for="f-public-key">Public Key (Optional)</label>
          <textarea id="f-public-key" class="input-textarea input-mono" placeholder="ssh-ed25519 AAAAC3NzaC1..."></textarea>
        </div>
        <div class="form-group">
          <label class="form-label" for="f-passphrase">Passphrase (Optional)</label>
          <input type="password" id="f-passphrase" class="input-text input-mono" placeholder="Key Passphrase">
        </div>
      `;
    } else if (catKey === "wifi_password") {
      specificHtml = `
        <div class="form-group">
          <label class="form-label" for="f-ssid">Network Name (SSID)</label>
          <input type="text" id="f-ssid" class="input-text" placeholder="Home-WiFi-5G">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-security">Security Type</label>
          <select id="f-security" class="input-select">
            <option value="WPA3-Personal">WPA3-Personal</option>
            <option value="WPA2-Personal">WPA2-Personal</option>
            <option value="WPA/WPA2 Enterprise">WPA/WPA2 Enterprise</option>
            <option value="WEP">WEP</option>
            <option value="Open">Open (No password)</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label" for="f-password">Wi-Fi Password</label>
          <input type="password" id="f-password" class="input-text input-mono" placeholder="Network password">
        </div>
      `;
    } else if (catKey === "payment_card") {
      specificHtml = `
        <div class="form-group">
          <label class="form-label" for="f-cardholder">Cardholder Name</label>
          <input type="text" id="f-cardholder" class="input-text" placeholder="JOHN DOE">
        </div>
        <div class="form-group">
          <label class="form-label" for="f-card-number">Card Number</label>
          <input type="text" id="f-card-number" class="input-text input-mono" placeholder="4111 2222 3333 4444">
        </div>
        <div style="display:grid; grid-template-columns: 1fr 1fr; gap:8px;">
          <div class="form-group">
            <label class="form-label" for="f-expiry">Expiry (MM/YY)</label>
            <input type="text" id="f-expiry" class="input-text input-mono" placeholder="12/28">
          </div>
          <div class="form-group">
            <label class="form-label" for="f-cvv">CVV / CVC</label>
            <input type="password" id="f-cvv" class="input-text input-mono" placeholder="123" maxlength="4">
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="f-billing">Billing Address (Optional)</label>
          <input type="text" id="f-billing" class="input-text" placeholder="123 Main St...">
        </div>
      `;
    } else if (catKey === "custom") {
      specificHtml = `
        <div class="form-group">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
            <label class="form-label" style="margin-bottom:0;">Custom Fields</label>
            <button type="button" class="btn-ghost btn-sm" id="add-custom-field-btn" style="color:var(--accent);">+ Add Field</button>
          </div>
          <div id="custom-fields-rows"></div>
        </div>
      `;
    }

    fieldsContainer.innerHTML = `
      <div class="form-group">
        <label class="form-label" for="f-title">Title / Name *</label>
        <input type="text" id="f-title" class="input-text" placeholder="e.g. My Secret Item">
      </div>

      <div class="form-group">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:var(--space-xs);">
          <label class="form-label" for="f-custom-category" style="margin-bottom:0;">Category (Optional)</label>
          <button type="button" class="btn-ghost btn-sm" id="f-inline-create-cat-btn" style="color:var(--accent); font-size:11px; padding:2px 6px;">
            + New Category
          </button>
        </div>
        <select id="f-custom-category" class="input-select">
          <option value="">Uncategorized</option>
        </select>
      </div>

      ${specificHtml}

      <div class="form-group">
        <label class="form-label" for="f-tags">Tags (comma-separated)</label>
        <input type="text" id="f-tags" class="input-text" placeholder="work, personal, crypto">
      </div>

      <div class="form-group">
        <label class="form-label" for="f-notes">Notes (Optional)</label>
        <textarea id="f-notes" class="input-textarea" placeholder="Additional details..."></textarea>
      </div>

      <div class="form-group form-privacy-toggle-row">
        <label class="form-privacy-label" for="f-hide-from-recent">
          <span>Hide from Recent Entries</span>
          <span class="form-privacy-hint">Exclude from Dashboard Recent Entries without hiding from Search or Categories.</span>
        </label>
        <label class="toggle-switch">
          <input type="checkbox" id="f-hide-from-recent">
          <span class="slider-round"></span>
        </label>
      </div>
    `;

    // Helper for safe programmatic value assignment (prevents quote truncation & XSS)
    const setVal = (selector, val) => {
      const el = fieldsContainer.querySelector(selector);
      if (el) el.value = val === null || val === undefined ? "" : String(val);
    };

    // Populate common fields safely via .value
    setVal("#f-title", existingEntry?.title ?? "");
    setVal("#f-tags", Array.isArray(existingEntry?.tags) ? existingEntry.tags.join(", ") : "");
    setVal("#f-notes", existingEntry?.notes ?? "");
    const hideRecentCb = fieldsContainer.querySelector("#f-hide-from-recent");
    if (hideRecentCb) {
      hideRecentCb.checked = !!existingEntry?.hide_from_recent;
    }
    updateFormPrivacyCurtain();

    // Populate category dropdown & wire inline creation
    const categorySelect = fieldsContainer.querySelector("#f-custom-category");
    const inlineCreateCatBtn = fieldsContainer.querySelector("#f-inline-create-cat-btn");

    categorySelect.onchange = () => {
      selectedCustomCategoryId = categorySelect.value || null;
      categoriesLoaded = true;
    };

    inlineCreateCatBtn.onclick = async () => {
      const created = await showCategoryEditorModal({
        mode: "create",
        entryTypeLabel: meta.label,
        initialName: "",
        initialIcon: "folder",
        onSubmit: async ({ name, icon }) => {
          return await invokeCommand("create_custom_category", {
            entryType: catKey,
            name,
            icon
          });
        }
      });

      if (token !== formRenderToken) return;
      if (created && created.id) {
        selectedCustomCategoryId = created.id;
        await loadCategoriesForType(catKey, categorySelect, token);
        if (token !== formRenderToken) return;
        showToast(`Category "${created.name}" created`);
        if (onCategoryCreated) onCategoryCreated(created);
      }
    };

    loadCategoriesForType(catKey, categorySelect, token);

    // Populate type-specific fields safely via .value
    if (catKey === "login") {
      setVal("#f-username", ef.username ?? "");
      setVal("#f-email", ef.email ?? "");
      setVal("#f-password", ef.password ?? "");
      setVal("#f-url", ef.url ?? "");
      setVal("#f-totp", ef.totp_secret ?? "");
    } else if (catKey === "api_key") {
      setVal("#f-service", ef.service ?? "");
      setVal("#f-key-name", ef.key_name ?? "");
      setVal("#f-key-value", ef.key_value ?? "");
      setVal("#f-secret", ef.secret ?? "");
      setVal("#f-endpoint", ef.endpoint ?? "");
      setVal("#f-expiry", ef.expiry ?? "");
    } else if (catKey === "seed_phrase") {
      const wordsText = Array.isArray(ef.words) ? ef.words.join(" ") : "";
      setVal("#f-wallet", ef.wallet_name ?? "");
      setVal("#f-words", wordsText);
      setVal("#f-passphrase", ef.passphrase ?? "");
      setVal("#f-derivation", ef.derivation_path ?? "");
    } else if (catKey === "recovery_code") {
      const codeTypeSelect = fieldsContainer.querySelector("#f-code-type-select");
      CODE_FORMAT_PRESETS.forEach(p => {
        const opt = document.createElement("option");
        opt.value = p.id;
        opt.textContent = p.label;
        codeTypeSelect.appendChild(opt);
      });
      setVal("#f-service", ef.service ?? "");
      const codesText = Array.isArray(ef.codes) ? ef.codes.map(c => c.code).join("\n") : "";
      setVal("#f-codes", codesText);
    } else if (catKey === "product_key") {
      setVal("#f-software", ef.software ?? "");
      setVal("#f-key-value", ef.key_value ?? "");
      setVal("#f-activation", ef.activation_url ?? "");
      setVal("#f-purchase", ef.purchase_date ?? "");
      setVal("#f-expiry", ef.expiry ?? "");
    } else if (catKey === "secure_note") {
      setVal("#f-content", ef.content ?? "");
    } else if (catKey === "ssh_key") {
      setVal("#f-key-name", ef.key_name ?? "");
      setVal("#f-key-type", ef.key_type ?? "Ed25519");
      setVal("#f-private-key", ef.private_key ?? "");
      setVal("#f-public-key", ef.public_key ?? "");
      setVal("#f-passphrase", ef.passphrase ?? "");
    } else if (catKey === "wifi_password") {
      setVal("#f-ssid", ef.ssid ?? "");
      setVal("#f-security", ef.security_type || "WPA2-Personal");
      setVal("#f-password", ef.password ?? "");
    } else if (catKey === "payment_card") {
      setVal("#f-cardholder", ef.cardholder ?? "");
      setVal("#f-card-number", ef.card_number ?? "");
      setVal("#f-expiry", ef.expiry ?? "");
      setVal("#f-cvv", ef.cvv ?? "");
      setVal("#f-billing", ef.billing_address ?? "");
    }

    // Hook up password generator quick button
    const quickGen = fieldsContainer.querySelector("#gen-pwd-quick-btn");
    if (quickGen) {
      quickGen.onclick = () => {
        onOpenGenerator((generatedPassword) => {
          const pwdField = fieldsContainer.querySelector("#f-password");
          if (pwdField) pwdField.value = generatedPassword;
        });
      };
    }

    // Hook up eye toggle
    const toggleEye = fieldsContainer.querySelector("#toggle-pwd-btn");
    if (toggleEye) {
      toggleEye.onclick = () => {
        const pwdField = fieldsContainer.querySelector("#f-password");
        if (pwdField) {
          pwdField.type = pwdField.type === "password" ? "text" : "password";
        }
      };
    }

    // Hook up recovery code auto-detection and custom selector
    if (catKey === "recovery_code") {
      const codesArea = fieldsContainer.querySelector("#f-codes");
      const codeTypeSelect = fieldsContainer.querySelector("#f-code-type-select");
      const customCodeInput = fieldsContainer.querySelector("#f-custom-code-type");
      const detectionBadge = fieldsContainer.querySelector("#code-detection-badge");
      const serviceInput = fieldsContainer.querySelector("#f-service");
      const titleInput = fieldsContainer.querySelector("#f-title");

      let userManuallySelected = false;

      if (existingEntry && ef.code_type) {
        const ct = String(ef.code_type).trim().toLowerCase();
        const matched = CODE_FORMAT_PRESETS.find(
          p =>
            p.id.toLowerCase() === ct ||
            p.label.toLowerCase() === ct ||
            p.label.toLowerCase().startsWith(ct) ||
            ct.startsWith(p.label.toLowerCase()) ||
            (ct.includes("generic") && p.id === "generic") ||
            (ct.includes("2fa") && p.id === "generic" && !ct.includes("google"))
        );
        if (matched && matched.id !== "other") {
          codeTypeSelect.value = matched.id;
          customCodeInput.style.display = "none";
        } else {
          codeTypeSelect.value = "other";
          customCodeInput.value = ef.code_type;
          customCodeInput.style.display = "block";
        }
        userManuallySelected = true;
      }

      function updateDetection(isInitial = false) {
        const text = codesArea.value;
        const currentService = serviceInput?.value || "";
        const det = detectCodeType(text, currentService);

        if (text.trim() === "") {
          userManuallySelected = false;
        }

        if (det.hasCodes) {
          detectionBadge.textContent = det.badgeText;
          detectionBadge.style.display = "inline-flex";

          if (!userManuallySelected) {
            codeTypeSelect.value = det.typeId;
            customCodeInput.style.display = det.typeId === "other" ? "block" : "none";
          }

          if (!isInitial) {
            if (det.suggestedService && serviceInput && !serviceInput.value.trim()) {
              serviceInput.value = det.suggestedService;
            }
            if (det.suggestedService && titleInput && !titleInput.value.trim()) {
              titleInput.value = `${det.suggestedService} Backup Codes`;
            }
          }
        } else {
          detectionBadge.style.display = "none";
          if (!userManuallySelected) {
            codeTypeSelect.value = "generic";
            customCodeInput.style.display = "none";
          }
        }
      }

      codeTypeSelect.onchange = (e) => {
        userManuallySelected = true;
        if (e.target.value === "other") {
          customCodeInput.style.display = "block";
          customCodeInput.focus();
        } else {
          customCodeInput.style.display = "none";
        }
      };

      codesArea.oninput = () => updateDetection(false);

      if (codesArea.value.trim()) {
        updateDetection(true);
      }
    }

    // Hook up custom fields list using safe DOM APIs (no HTML value interpolation)
    if (catKey === "custom") {
      const rowsContainer = fieldsContainer.querySelector("#custom-fields-rows");
      const addFieldBtn = fieldsContainer.querySelector("#add-custom-field-btn");

      function renderCustomRows() {
        rowsContainer.innerHTML = "";
        customFieldsList.forEach((cField, idx) => {
          const row = document.createElement("div");
          row.className = "custom-field-row";

          const labelInput = document.createElement("input");
          labelInput.type = "text";
          labelInput.className = "input-text c-label";
          labelInput.placeholder = "Label";
          labelInput.style.width = "30%";
          labelInput.value = cField.label ?? "";

          const valueInput = document.createElement("input");
          valueInput.type = cField.is_secret ? "password" : "text";
          valueInput.className = "input-text c-value";
          valueInput.placeholder = "Value";
          valueInput.style.width = "45%";
          valueInput.value = cField.value ?? "";

          const secretLabel = document.createElement("label");
          secretLabel.style.cssText =
            "display:flex; align-items:center; gap:2px; font-size:11px; color:var(--text-secondary); cursor:pointer;";

          const secretCheckbox = document.createElement("input");
          secretCheckbox.type = "checkbox";
          secretCheckbox.className = "c-secret";
          secretCheckbox.checked = !!cField.is_secret;

          secretLabel.appendChild(secretCheckbox);
          secretLabel.appendChild(document.createTextNode(" Secret"));

          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "btn-icon c-del";
          delBtn.title = "Remove";
          delBtn.style.cssText = "width:24px; height:24px;";
          delBtn.textContent = "✕";

          labelInput.oninput = (e) => { cField.label = e.target.value; };
          valueInput.oninput = (e) => { cField.value = e.target.value; };
          secretCheckbox.onchange = (e) => {
            cField.is_secret = e.target.checked;
            valueInput.type = cField.is_secret ? "password" : "text";
          };
          delBtn.onclick = () => {
            customFieldsList.splice(idx, 1);
            renderCustomRows();
          };

          row.appendChild(labelInput);
          row.appendChild(valueInput);
          row.appendChild(secretLabel);
          row.appendChild(delBtn);
          rowsContainer.appendChild(row);
        });
      }

      renderCustomRows();

      addFieldBtn.onclick = () => {
        customFieldsList.push({ label: "", value: "", is_secret: false });
        renderCustomRows();
      };
    }
  }

  saveBtn.onclick = async () => {
    if (isSaving) return;

    const title = fieldsContainer.querySelector("#f-title")?.value.trim();
    if (!title) {
      showToast("Please enter a title", "error");
      return;
    }

    const tagsVal = fieldsContainer.querySelector("#f-tags")?.value.trim();
    const tags = tagsVal ? tagsVal.split(",").map(t => t.trim()).filter(Boolean) : [];
    const rawNotes = fieldsContainer.querySelector("#f-notes")?.value ?? "";
    const notes = rawNotes.length > 0 ? rawNotes : null;
    const catSelectVal = fieldsContainer.querySelector("#f-custom-category")?.value || "";
    const customCategoryId = categoriesLoaded
      ? (catSelectVal || null)
      : (selectedCustomCategoryId || null);

    let updatedKnownFields = {};

    if (selectedCategory === "login") {
      const usernameVal = fieldsContainer.querySelector("#f-username")?.value ?? "";
      const emailVal = fieldsContainer.querySelector("#f-email")?.value ?? "";
      const urlVal = fieldsContainer.querySelector("#f-url")?.value ?? "";
      const totpVal = fieldsContainer.querySelector("#f-totp")?.value ?? "";
      updatedKnownFields = {
        username: usernameVal || null,
        email: emailVal || null,
        password: fieldsContainer.querySelector("#f-password")?.value ?? "",
        url: urlVal || null,
        totp_secret: totpVal || null
      };
    } else if (selectedCategory === "api_key") {
      const secretVal = fieldsContainer.querySelector("#f-secret")?.value ?? "";
      const endpointVal = fieldsContainer.querySelector("#f-endpoint")?.value ?? "";
      const expiryVal = fieldsContainer.querySelector("#f-expiry")?.value ?? "";
      updatedKnownFields = {
        service: fieldsContainer.querySelector("#f-service")?.value ?? "",
        key_name: fieldsContainer.querySelector("#f-key-name")?.value ?? "",
        key_value: fieldsContainer.querySelector("#f-key-value")?.value ?? "",
        secret: secretVal || null,
        endpoint: endpointVal || null,
        expiry: expiryVal || null
      };
    } else if (selectedCategory === "seed_phrase") {
      const wordsStr = fieldsContainer.querySelector("#f-words")?.value.trim() || "";
      const words = wordsStr.split(/\s+/).filter(Boolean);
      const passphraseVal = fieldsContainer.querySelector("#f-passphrase")?.value ?? "";
      const derivVal = fieldsContainer.querySelector("#f-derivation")?.value ?? "";
      updatedKnownFields = {
        wallet_name: fieldsContainer.querySelector("#f-wallet")?.value ?? "",
        words,
        passphrase: passphraseVal || null,
        derivation_path: derivVal || null
      };
    } else if (selectedCategory === "recovery_code") {
      const rawCodes = fieldsContainer.querySelector("#f-codes")?.value || "";
      const extracted = extractCodes(rawCodes);

      if (extracted.length === 0) {
        showToast("Please enter at least one recovery code", "error");
        return;
      }

      const codeList = extracted.map(code => ({
        code,
        used: existingCodesMap.has(code) ? existingCodesMap.get(code) : false
      }));

      const selectVal = fieldsContainer.querySelector("#f-code-type-select")?.value;
      let codeType = "2FA Backup Codes";
      if (selectVal === "other") {
        const customVal = fieldsContainer.querySelector("#f-custom-code-type")?.value.trim();
        codeType = customVal || "Other";
      } else {
        const preset = CODE_FORMAT_PRESETS.find(p => p.id === selectVal);
        codeType = preset ? preset.label : "2FA Backup Codes";
      }

      updatedKnownFields = {
        service: fieldsContainer.querySelector("#f-service")?.value ?? "",
        code_type: codeType,
        codes: codeList
      };
    } else if (selectedCategory === "product_key") {
      const activationVal = fieldsContainer.querySelector("#f-activation")?.value ?? "";
      const purchaseVal = fieldsContainer.querySelector("#f-purchase")?.value ?? "";
      const expiryVal = fieldsContainer.querySelector("#f-expiry")?.value ?? "";
      updatedKnownFields = {
        software: fieldsContainer.querySelector("#f-software")?.value ?? "",
        key_value: fieldsContainer.querySelector("#f-key-value")?.value ?? "",
        activation_url: activationVal || null,
        purchase_date: purchaseVal || null,
        expiry: expiryVal || null
      };
    } else if (selectedCategory === "secure_note") {
      updatedKnownFields = {
        title,
        content: fieldsContainer.querySelector("#f-content")?.value ?? ""
      };
    } else if (selectedCategory === "ssh_key") {
      const pubVal = fieldsContainer.querySelector("#f-public-key")?.value ?? "";
      const passVal = fieldsContainer.querySelector("#f-passphrase")?.value ?? "";
      updatedKnownFields = {
        key_name: fieldsContainer.querySelector("#f-key-name")?.value ?? "",
        key_type: fieldsContainer.querySelector("#f-key-type")?.value || "Ed25519",
        private_key: fieldsContainer.querySelector("#f-private-key")?.value ?? "",
        public_key: pubVal || null,
        passphrase: passVal || null,
        fingerprint: existingEntryFields?.fingerprint ?? null
      };
    } else if (selectedCategory === "wifi_password") {
      updatedKnownFields = {
        ssid: fieldsContainer.querySelector("#f-ssid")?.value ?? "",
        security_type: fieldsContainer.querySelector("#f-security")?.value || "WPA2-Personal",
        password: fieldsContainer.querySelector("#f-password")?.value ?? ""
      };
    } else if (selectedCategory === "payment_card") {
      const billingVal = fieldsContainer.querySelector("#f-billing")?.value ?? "";
      updatedKnownFields = {
        cardholder: fieldsContainer.querySelector("#f-cardholder")?.value ?? "",
        card_number: fieldsContainer.querySelector("#f-card-number")?.value ?? "",
        expiry: fieldsContainer.querySelector("#f-expiry")?.value ?? "",
        cvv: fieldsContainer.querySelector("#f-cvv")?.value ?? "",
        billing_address: billingVal || null
      };
    } else if (selectedCategory === "custom") {
      updatedKnownFields = {
        title,
        fields: customFieldsList.filter(f => f.label || f.value)
      };
    }

    // Preserve unknown JSON subfields inside `fields` and unknown top-level entry properties
    const fields = editEntryId
      ? mergePreservedEntryFields(existingEntryFields, updatedKnownFields)
      : updatedKnownFields;

    const payload = {
      ...existingUnknownTopLevel,
      id: editEntryId || "",
      category: selectedCategory,
      title,
      fields,
      notes,
      tags,
      favorite: editEntryId ? existingEntryFavorite : false,
      hide_from_recent: Boolean(fieldsContainer.querySelector("#f-hide-from-recent")?.checked),
      custom_category_id: customCategoryId
    };

    const saveToken = formRenderToken;
    const savedEditId = editEntryId;
    isSaving = true;
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving...";

    let savedId = savedEditId;
    let saveSucceeded = false;

    try {
      if (savedEditId) {
        await invokeCommand("update_entry", { entry: payload });
        if (saveToken !== formRenderToken) return;
        showToast("Secret updated");
      } else {
        savedId = await invokeCommand("add_entry", { entry: payload });
        if (saveToken !== formRenderToken) return;
        showToast("Secret saved to vault");
      }
      saveSucceeded = true;
    } catch (err) {
      console.error("Save error:", err);
      if (saveToken === formRenderToken) {
        showToast(formatErrorMessage(err, "Failed to save secret"), "error");
      }
    } finally {
      isSaving = false;
      saveBtn.disabled = false;
      saveBtn.textContent = "Save";
    }

    if (saveSucceeded && saveToken === formRenderToken) {
      try {
        onSaved(savedId || savedEditId);
      } catch (navErr) {
        console.error("Navigation error after save:", navErr);
      }
    }
  };

  return {
    setupNew,
    setupEdit,
    clearData
  };
}
