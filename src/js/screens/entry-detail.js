import { invokeCommand, copySecret } from "../utils/tauri-bridge.js";
import { getCategoryMeta, formatRelativeTime } from "../utils/helpers.js";
import { createCategoryIconElement } from "../utils/category-icons.js";
import { findCategoryById, formatErrorMessage } from "../utils/category-utils.js";
import {
  MASKED_ENTRY_TITLE,
  MASKED_CATEGORY_NAME,
  MASKED_FIELD_VALUE,
  applyPrivacyToggleButtonState
} from "../utils/privacy-shield.js";
import { renderSecretField } from "../components/secret-field.js";
import { renderCodeList } from "../components/code-list.js";
import { renderSeedPhrase } from "../components/seed-phrase.js";
import { showToast } from "../components/toast.js";
import { showConfirmModal, showMoveToCategoryModal } from "../components/modal.js";

export function initEntryDetailScreen({
  onBack,
  onNavigateEdit,
  onDeleted,
  onEntryMoved = null,
  onEntryUpdated = null,
  privacyShield = null
}) {
  const container = document.getElementById("screen-entry-detail");
  let currentEntry = null;
  let currentOverview = null;
  let loadVersion = 0;

  container.innerHTML = `
    <header class="app-header">
      <div class="header-left header-left-flex">
        <button id="detail-back-btn" class="btn-icon" data-tooltip="Go Back">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="15 18 9 12 15 6"></polyline>
          </svg>
        </button>
        <div class="header-title header-title-truncate">
          <span id="detail-header-title" class="header-text-ellipsis">Detail</span>
        </div>
      </div>
      <div class="header-right">
        <button id="detail-privacy-btn" class="btn-icon" type="button" aria-label="Enable Privacy Shield" aria-pressed="false" data-tooltip="Enable Privacy Shield"></button>
        <button id="detail-move-btn" class="btn-icon" data-tooltip="Move to Category">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
            <polyline points="12 11 15 14 12 17"></polyline>
            <line x1="9" y1="14" x2="15" y2="14"></line>
          </svg>
        </button>
        <button id="detail-edit-btn" class="btn-icon" data-tooltip="Edit Secret">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 20h9"></path>
            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
          </svg>
        </button>
        <button id="detail-delete-btn" class="btn-icon destructive" data-tooltip="Delete Secret Permanently">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"></polyline>
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
          </svg>
        </button>
      </div>
    </header>

    <div class="entry-scroll-content" id="detail-body"></div>
  `;

  const privacyBtn = container.querySelector("#detail-privacy-btn");
  const isShieldEnabled = () => Boolean(privacyShield && privacyShield.isEnabled());
  applyPrivacyToggleButtonState(privacyBtn, isShieldEnabled());

  if (privacyBtn) {
    privacyBtn.onclick = () => {
      if (privacyShield) privacyShield.toggle();
    };
  }
  if (privacyShield) {
    privacyShield.subscribe((enabled) => {
      applyPrivacyToggleButtonState(privacyBtn, enabled);
      if (currentEntry) {
        renderEntry();
      }
    });
  }

  container.querySelector("#detail-back-btn").onclick = onBack;
  container.querySelector("#detail-edit-btn").onclick = () => {
    if (currentEntry) onNavigateEdit(currentEntry);
  };

  container.querySelector("#detail-move-btn").onclick = async () => {
    if (!currentEntry) return;
    await openMoveModalForCurrent();
  };

  container.querySelector("#detail-delete-btn").onclick = () => {
    if (!currentEntry) return;
    const entryToDelete = currentEntry;
    const token = loadVersion;
    const shieldOn = isShieldEnabled();
    showConfirmModal({
      title: "Delete Secret?",
      description: shieldOn
        ? "Are you sure you want to permanently delete this entry? This cannot be undone."
        : `Are you sure you want to permanently delete "${entryToDelete.title}"? This cannot be undone.`,
      confirmText: "Delete",
      confirmDestructive: true,
      onConfirm: async () => {
        try {
          await invokeCommand("delete_entry", { id: entryToDelete.id });
          if (token !== loadVersion) return;
          showToast("Secret deleted");
          onDeleted();
        } catch (e) {
          if (token !== loadVersion) return;
          showToast(formatErrorMessage(e, "Failed to delete secret"), "error");
        }
      }
    });
  };

  async function openMoveModalForCurrent() {
    if (!currentEntry) return;
    const token = loadVersion;
    const entrySnapshot = currentEntry;
    const meta = getCategoryMeta(entrySnapshot.category);
    try {
      const ov = await invokeCommand("get_entry_type_overview", {
        entryType: entrySnapshot.category
      });
      if (token !== loadVersion) return;
      currentOverview = ov;
    } catch (_) {
      if (token !== loadVersion) return;
      currentOverview = { categories: [] };
    }

    const res = await showMoveToCategoryModal({
      entryTypeLabel: meta.label,
      categories: currentOverview?.categories || [],
      selectedEntries: [entrySnapshot],
      currentCategoryId: entrySnapshot.custom_category_id || null,
      privacyShieldEnabled: isShieldEnabled(),
      onSubmit: async (targetCategoryId, destLabel) => {
        const movedCount = await invokeCommand("move_entries_to_category", {
          entryType: entrySnapshot.category,
          entryIds: [entrySnapshot.id],
          targetCategoryId
        });
        return { movedCount, targetCategoryId, destLabel };
      }
    });

    if (res && token === loadVersion) {
      showToast(res.movedCount === 0 ? `Already in ${res.destLabel}` : `Moved to ${res.destLabel}`);
      await loadEntry(entrySnapshot.id);
      if (onEntryMoved && currentEntry) onEntryMoved(currentEntry);
    }
  }

  async function loadEntry(id) {
    const token = ++loadVersion;
    try {
      const entry = await invokeCommand("get_entry", { id });
      if (token !== loadVersion) return;
      currentEntry = entry;
      try {
        const ov = await invokeCommand("get_entry_type_overview", {
          entryType: entry.category
        });
        if (token !== loadVersion) return;
        currentOverview = ov;
      } catch (_) {
        if (token !== loadVersion) return;
        currentOverview = null;
      }
      renderEntry();
    } catch (e) {
      if (token !== loadVersion) return;
      console.error("Failed to load entry:", e);
      showToast(formatErrorMessage(e, "Secret not found"), "error");
      onBack();
    }
  }

  function clearData() {
    loadVersion++;
    currentEntry = null;
    currentOverview = null;
    const body = container.querySelector("#detail-body");
    if (body) body.innerHTML = "";
    const titleEl = container.querySelector("#detail-header-title");
    if (titleEl) titleEl.textContent = "Detail";
  }

  function renderEntry() {
    const body = container.querySelector("#detail-body");
    body.innerHTML = "";
    if (!currentEntry) return;

    const shieldOn = isShieldEnabled();
    applyPrivacyToggleButtonState(privacyBtn, shieldOn);

    const meta = getCategoryMeta(currentEntry.category);
    const visibleTitle = shieldOn ? MASKED_ENTRY_TITLE : (currentEntry.title || "Detail");
    container.querySelector("#detail-header-title").textContent = visibleTitle;

    const assignedCat = findCategoryById(
      currentOverview?.categories || [],
      currentEntry.custom_category_id
    );

    // Header info card built with safe DOM APIs
    const headerCard = document.createElement("div");
    const metaHeader = document.createElement("div");
    metaHeader.className = "entry-meta-header";

    const iconSpan = document.createElement("span");
    iconSpan.className = "entry-item-icon";
    iconSpan.style.background = "var(--bg-card)";
    iconSpan.textContent = meta.icon;

    const infoWrap = document.createElement("div");
    infoWrap.style.minWidth = "0";
    infoWrap.style.flex = "1";

    const badgesRow = document.createElement("div");
    badgesRow.className = "entry-meta-badges";

    const typeBadge = document.createElement("span");
    typeBadge.className = "badge badge-accent";
    typeBadge.textContent = meta.label;
    badgesRow.appendChild(typeBadge);

    const catBadge = document.createElement("button");
    catBadge.type = "button";
    catBadge.className = "badge badge-category-pill";
    catBadge.dataset.tooltip = "Change Category";
    catBadge.appendChild(
      createCategoryIconElement(assignedCat ? assignedCat.icon : "archive", { size: 11 })
    );
    const catLabelSpan = document.createElement("span");
    catLabelSpan.textContent = assignedCat
      ? (shieldOn ? MASKED_CATEGORY_NAME : assignedCat.name)
      : "Uncategorized";
    catBadge.appendChild(catLabelSpan);
    catBadge.onclick = () => openMoveModalForCurrent();
    badgesRow.appendChild(catBadge);

    const titleDisplay = document.createElement("div");
    titleDisplay.className = "entry-title-display";
    titleDisplay.textContent = shieldOn ? MASKED_ENTRY_TITLE : (currentEntry.title || "");

    infoWrap.appendChild(badgesRow);
    infoWrap.appendChild(titleDisplay);
    metaHeader.appendChild(iconSpan);
    metaHeader.appendChild(infoWrap);
    headerCard.appendChild(metaHeader);
    body.appendChild(headerCard);

    const f = currentEntry.fields || {};

    // Render by Entry Type (when Privacy Shield is active, ALL identifying fields default masked with explicit reveal)
    if (currentEntry.category === "login") {
      if (f.username) body.appendChild(renderSecretField({ label: "Username", value: f.username, isMono: false, maskedByDefault: shieldOn }));
      if (f.email) body.appendChild(renderSecretField({ label: "Email", value: f.email, isMono: false, maskedByDefault: shieldOn }));
      if (f.password) body.appendChild(renderSecretField({ label: "Password", value: f.password, isMono: true, maskedByDefault: true }));
      if (f.url) body.appendChild(renderSecretField({ label: "Website / URL", value: f.url, isMono: false, maskedByDefault: shieldOn }));
      if (f.totp_secret) body.appendChild(renderSecretField({ label: "TOTP Secret Key", value: f.totp_secret, isMono: true, maskedByDefault: true }));
    } else if (currentEntry.category === "api_key") {
      if (f.service) body.appendChild(renderSecretField({ label: "Service", value: f.service, isMono: false, maskedByDefault: shieldOn }));
      if (f.key_name) body.appendChild(renderSecretField({ label: "Key Identifier / Name", value: f.key_name, isMono: false, maskedByDefault: shieldOn }));
      if (f.key_value) body.appendChild(renderSecretField({ label: "API Key", value: f.key_value, isMono: true, maskedByDefault: true }));
      if (f.secret) body.appendChild(renderSecretField({ label: "API Secret / Token", value: f.secret, isMono: true, maskedByDefault: true }));
      if (f.endpoint) body.appendChild(renderSecretField({ label: "API Endpoint URL", value: f.endpoint, isMono: false, maskedByDefault: shieldOn }));
      if (f.expiry) body.appendChild(renderSecretField({ label: "Expiration Date", value: f.expiry, isMono: false, maskedByDefault: shieldOn }));
    } else if (currentEntry.category === "seed_phrase") {
      if (f.wallet_name) body.appendChild(renderSecretField({ label: "Wallet Name / Network", value: f.wallet_name, isMono: false, maskedByDefault: shieldOn }));
      if (f.words && f.words.length > 0) {
        body.appendChild(renderSeedPhrase({
          words: f.words,
          passphrase: f.passphrase,
          derivationPath: f.derivation_path,
          shieldActive: shieldOn
        }));
      }
    } else if (currentEntry.category === "recovery_code") {
      if (f.service) body.appendChild(renderSecretField({ label: "Service / Platform", value: f.service, isMono: false, maskedByDefault: shieldOn }));
      if (f.code_type) body.appendChild(renderSecretField({ label: "Format / Code Type", value: f.code_type, isMono: false, maskedByDefault: shieldOn }));
      if (f.codes) {
        body.appendChild(renderCodeList({
          codes: f.codes,
          entryId: currentEntry.id,
          maskedByDefault: shieldOn,
          onToggleCode: async (entryId, index, used) => {
            const token = loadVersion;
            try {
              await invokeCommand("toggle_code_used", {
                entryId,
                codeIndex: index,
                used
              });
            } catch (err) {
              console.error("Failed to toggle code:", err);
              if (token === loadVersion) {
                showToast(formatErrorMessage(err, "Failed to update backup code"), "error");
              }
              throw err;
            }
          }
        }));
      }
    } else if (currentEntry.category === "product_key") {
      if (f.software) body.appendChild(renderSecretField({ label: "Software / Game", value: f.software, isMono: false, maskedByDefault: shieldOn }));
      if (f.key_value) body.appendChild(renderSecretField({ label: "License / Serial Key", value: f.key_value, isMono: true, maskedByDefault: true }));
      if (f.activation_url) body.appendChild(renderSecretField({ label: "Activation Portal", value: f.activation_url, isMono: false, maskedByDefault: shieldOn }));
      if (f.purchase_date) body.appendChild(renderSecretField({ label: "Purchase Date", value: f.purchase_date, isMono: false, maskedByDefault: shieldOn }));
      if (f.expiry) body.appendChild(renderSecretField({ label: "Expiration / Maintenance", value: f.expiry, isMono: false, maskedByDefault: shieldOn }));
    } else if (currentEntry.category === "secure_note") {
      body.appendChild(renderSecretField({
        label: "Encrypted Note Content",
        value: f.content || "",
        isMono: false,
        maskedByDefault: shieldOn
      }));
    } else if (currentEntry.category === "ssh_key") {
      if (f.key_name) body.appendChild(renderSecretField({ label: "Key Identifier", value: f.key_name, isMono: false, maskedByDefault: shieldOn }));
      if (f.key_type) body.appendChild(renderSecretField({ label: "Algorithm / Type", value: f.key_type, isMono: false, maskedByDefault: shieldOn }));
      if (f.private_key) body.appendChild(renderSecretField({ label: "Private Key", value: f.private_key, isMono: true, maskedByDefault: true }));
      if (f.public_key) body.appendChild(renderSecretField({ label: "Public Key", value: f.public_key, isMono: true, maskedByDefault: shieldOn }));
      if (f.passphrase) body.appendChild(renderSecretField({ label: "Key Passphrase", value: f.passphrase, isMono: true, maskedByDefault: true }));
      if (f.fingerprint) body.appendChild(renderSecretField({ label: "Fingerprint", value: f.fingerprint, isMono: true, maskedByDefault: shieldOn }));
    } else if (currentEntry.category === "wifi_password") {
      if (f.ssid) body.appendChild(renderSecretField({ label: "Network Name (SSID)", value: f.ssid, isMono: false, maskedByDefault: shieldOn }));
      if (f.security_type) body.appendChild(renderSecretField({ label: "Security Protocol", value: f.security_type, isMono: false, maskedByDefault: shieldOn }));
      if (f.password) body.appendChild(renderSecretField({ label: "Wi-Fi Password", value: f.password, isMono: true, maskedByDefault: true }));
    } else if (currentEntry.category === "payment_card") {
      if (f.cardholder) body.appendChild(renderSecretField({ label: "Cardholder Name", value: f.cardholder, isMono: false, maskedByDefault: shieldOn }));
      if (f.card_number) body.appendChild(renderSecretField({ label: "Card Number", value: f.card_number, isMono: true, maskedByDefault: true }));
      if (f.expiry) body.appendChild(renderSecretField({ label: "Expiration (MM/YY)", value: f.expiry, isMono: true, maskedByDefault: shieldOn }));
      if (f.cvv) body.appendChild(renderSecretField({ label: "CVV / CVC Code", value: f.cvv, isMono: true, maskedByDefault: true }));
      if (f.billing_address) body.appendChild(renderSecretField({ label: "Billing Address", value: f.billing_address, isMono: false, maskedByDefault: shieldOn }));
    } else if (currentEntry.category === "custom") {
      if (f.fields && Array.isArray(f.fields)) {
        f.fields.forEach(cField => {
          body.appendChild(renderSecretField({
            label: cField.label || "Custom Field",
            value: cField.value,
            isMono: !!cField.is_secret,
            maskedByDefault: shieldOn || !!cField.is_secret
          }));
        });
      }
    }

    // Additional Notes Card (masked with explicit reveal when Privacy Shield is active)
    if (currentEntry.notes) {
      if (shieldOn) {
        body.appendChild(renderSecretField({
          label: "Additional Notes",
          value: currentEntry.notes,
          isMono: false,
          maskedByDefault: true
        }));
      } else {
        const notesCard = document.createElement("div");
        notesCard.className = "field-card";

        const notesLabel = document.createElement("span");
        notesLabel.className = "field-label";
        notesLabel.textContent = "Additional Notes";

        const notesVal = document.createElement("div");
        notesVal.className = "field-value";
        notesVal.style.cssText = "white-space: pre-wrap; margin-top:4px;";
        notesVal.textContent = currentEntry.notes;

        notesCard.appendChild(notesLabel);
        notesCard.appendChild(notesVal);
        body.appendChild(notesCard);
      }
    }

    // Individual Entry Privacy Toggle Card (hide_from_recent)
    const privacyCard = document.createElement("div");
    privacyCard.className = "field-card detail-privacy-card";

    const privacyRow = document.createElement("div");
    privacyRow.className = "detail-privacy-row";

    const privacyTextWrap = document.createElement("div");
    const privacyTitle = document.createElement("div");
    privacyTitle.className = "field-label";
    privacyTitle.textContent = "Hide from Recent Entries";
    const privacySub = document.createElement("div");
    privacySub.className = "detail-privacy-sub";
    privacySub.textContent = "Exclude from Dashboard Recent Entries without deleting or hiding from search.";
    privacyTextWrap.appendChild(privacyTitle);
    privacyTextWrap.appendChild(privacySub);

    const toggleLabel = document.createElement("label");
    toggleLabel.className = "toggle-switch";
    const toggleInput = document.createElement("input");
    toggleInput.type = "checkbox";
    toggleInput.id = "detail-hide-recent-toggle";
    toggleInput.checked = !!currentEntry.hide_from_recent;
    toggleInput.setAttribute("aria-label", "Hide from Recent Entries");
    const sliderSpan = document.createElement("span");
    sliderSpan.className = "slider-round";
    toggleLabel.appendChild(toggleInput);
    toggleLabel.appendChild(sliderSpan);

    toggleInput.onchange = async () => {
      const nextVal = toggleInput.checked;
      const entryId = currentEntry.id;
      const token = loadVersion;
      toggleInput.disabled = true;
      try {
        await invokeCommand("set_entry_hide_from_recent", {
          id: entryId,
          hideFromRecent: nextVal
        });
        if (token !== loadVersion || !currentEntry) return;
        currentEntry.hide_from_recent = nextVal;
        showToast(nextVal ? "Hidden from Recent Entries" : "Shown in Recent Entries");
        if (onEntryUpdated) onEntryUpdated(currentEntry);
      } catch (err) {
        if (token !== loadVersion) return;
        toggleInput.checked = !nextVal;
        showToast(formatErrorMessage(err, "Failed to update entry privacy"), "error");
      } finally {
        if (token === loadVersion) {
          toggleInput.disabled = false;
        }
      }
    };

    privacyRow.appendChild(privacyTextWrap);
    privacyRow.appendChild(toggleLabel);
    privacyCard.appendChild(privacyRow);
    body.appendChild(privacyCard);

    // Metadata Footer (safe textContent)
    const footer = document.createElement("div");
    footer.style.cssText = "font-size:var(--font-size-xs); color:var(--text-tertiary); text-align:center; padding:12px 0;";
    footer.textContent = `Updated ${formatRelativeTime(currentEntry.modified_at)} • Created ${formatRelativeTime(currentEntry.created_at)}`;
    body.appendChild(footer);
  }

  return {
    loadEntry,
    clearData
  };
}
