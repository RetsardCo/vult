import { invokeCommand, copySecret } from "../utils/tauri-bridge.js";
import { CATEGORIES, getCategoryMeta } from "../utils/helpers.js";
import { getEntrySubtitle, getEntryPrimarySecret } from "../utils/category-utils.js";
import {
  maskEntryTitle,
  maskEntrySubtitle,
  maskSearchHeading,
  maskCopyToast,
  filterRecentEntries,
  applyPrivacyToggleButtonState
} from "../utils/privacy-shield.js";
import { showToast } from "../components/toast.js";

export function initDashboardScreen({
  onNavigateCategory,
  onNavigateDetail,
  onNavigateNew,
  onNavigateGenerator,
  onNavigateSettings,
  onLockVault,
  privacyShield = null
}) {
  const container = document.getElementById("screen-dashboard");
  let allEntries = [];
  let loadVersion = 0;

  container.innerHTML = `
    <header class="app-header">
      <div class="header-left">
        <div class="header-title">
          <img src="assets/logo.png" alt="Vult" class="brand-logo-small">
          <span>Vult</span>
        </div>
      </div>
      <div class="header-right">
        <button id="dash-privacy-btn" class="btn-icon" type="button" aria-label="Enable Privacy Shield" aria-pressed="false" data-tooltip="Enable Privacy Shield"></button>
        <button id="dash-gen-btn" class="btn-icon" data-tooltip="Password Generator">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path>
            <polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline>
            <line x1="12" y1="22.08" x2="12" y2="12"></line>
          </svg>
        </button>
        <button id="dash-settings-btn" class="btn-icon" data-tooltip="Settings & Preferences">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="3"></circle>
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
          </svg>
        </button>
        <button id="dash-lock-btn" class="btn-icon" data-tooltip="Lock Vault Immediately">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
            <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
          </svg>
        </button>
      </div>
    </header>

    <div class="dashboard-content">
      <div class="search-wrapper">
        <div class="search-icon">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="8"></circle>
            <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
          </svg>
        </div>
        <input type="text" id="dash-search" class="search-input" placeholder="Search secrets, services, tags...">
        <button id="dash-search-clear" class="search-clear-btn" data-tooltip="Clear search">✕</button>
      </div>

      <div id="dash-categories-section">
        <div class="section-header">
          <span class="section-title">Vault Types</span>
        </div>
        <div class="category-grid" id="category-grid"></div>
      </div>

      <div id="dash-entries-section">
        <div class="section-header">
          <span class="section-title" id="entries-section-title">Recent Entries</span>
        </div>
        <div class="entry-list" id="entries-list"></div>
      </div>
    </div>

    <button id="dash-fab-btn" class="fab-btn" data-tooltip="Add New Secret">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <line x1="12" y1="5" x2="12" y2="19"></line>
        <line x1="5" y1="12" x2="19" y2="12"></line>
      </svg>
    </button>
  `;

  const searchInput = container.querySelector("#dash-search");
  const searchClear = container.querySelector("#dash-search-clear");
  const catGridEl = container.querySelector("#category-grid");
  const entriesListEl = container.querySelector("#entries-list");
  const sectionTitle = container.querySelector("#entries-section-title");
  const categoriesSection = container.querySelector("#dash-categories-section");
  const privacyBtn = container.querySelector("#dash-privacy-btn");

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
      if (container.classList.contains("active") || allEntries.length > 0) {
        renderDashboard(searchInput.value.trim().toLowerCase());
      }
    });
  }

  container.querySelector("#dash-gen-btn").onclick = onNavigateGenerator;
  container.querySelector("#dash-settings-btn").onclick = onNavigateSettings;
  container.querySelector("#dash-lock-btn").onclick = onLockVault;
  container.querySelector("#dash-fab-btn").onclick = () => onNavigateNew();

  searchClear.onclick = () => {
    searchInput.value = "";
    searchClear.classList.remove("visible");
    renderDashboard();
  };

  searchInput.oninput = () => {
    const q = searchInput.value.trim().toLowerCase();
    searchClear.classList.toggle("visible", q.length > 0);
    renderDashboard(q);
  };

  async function loadData() {
    const token = ++loadVersion;
    try {
      const entries = await invokeCommand("get_entries");
      if (token !== loadVersion) return;
      allEntries = Array.isArray(entries) ? entries : [];
      renderDashboard(searchInput.value.trim().toLowerCase());
    } catch (e) {
      if (token !== loadVersion) return;
      console.error("Failed to load entries:", e);
      showToast("Error loading vault entries", "error");
    }
  }

  function clearData() {
    loadVersion++;
    allEntries = [];
    searchInput.value = "";
    searchClear.classList.remove("visible");
    catGridEl.innerHTML = "";
    entriesListEl.innerHTML = "";
    sectionTitle.textContent = "Recent Entries";
    categoriesSection.style.display = "block";
  }

  function renderDashboard(query = "") {
    // 1. Render Vault Types Grid with dynamic counts
    const catCounts = {};
    for (const key of Object.keys(CATEGORIES)) {
      catCounts[key] = 0;
    }
    allEntries.forEach(e => {
      const cat = (e.category || "").toLowerCase();
      if (catCounts[cat] !== undefined) catCounts[cat]++;
    });

    catGridEl.innerHTML = "";
    for (const [catKey, meta] of Object.entries(CATEGORIES)) {
      const count = catCounts[catKey] || 0;
      const tile = document.createElement("div");
      tile.className = "category-tile";
      tile.dataset.entryType = catKey;

      const left = document.createElement("div");
      left.className = "category-tile-left";

      const iconSpan = document.createElement("span");
      iconSpan.className = "category-tile-icon";
      iconSpan.textContent = meta.icon;

      const nameSpan = document.createElement("span");
      nameSpan.className = "category-tile-name";
      nameSpan.textContent = meta.label;

      left.appendChild(iconSpan);
      left.appendChild(nameSpan);

      const badge = document.createElement("span");
      badge.className = `badge ${count > 0 ? "badge-accent" : ""}`;
      badge.textContent = String(count);

      tile.appendChild(left);
      tile.appendChild(badge);
      tile.onclick = () => onNavigateCategory(catKey);
      catGridEl.appendChild(tile);
    }

    // 2. Render Entries
    const shieldOn = isShieldEnabled();
    applyPrivacyToggleButtonState(privacyBtn, shieldOn);

    let filtered = allEntries;
    if (query) {
      categoriesSection.style.display = "none";
      sectionTitle.textContent = maskSearchHeading(query, shieldOn);
      filtered = allEntries.filter(e => {
        const titleMatch = (e.title || "").toLowerCase().includes(query);
        const tagsMatch = (e.tags || []).some(t => t.toLowerCase().includes(query));
        const notesMatch = (e.notes || "").toLowerCase().includes(query);
        const fieldsStr = JSON.stringify(e.fields || {}).toLowerCase();
        return titleMatch || tagsMatch || notesMatch || fieldsStr.includes(query);
      });
    } else {
      categoriesSection.style.display = "block";
      sectionTitle.textContent = "Recent Entries";
      filtered = filterRecentEntries(allEntries);
    }

    entriesListEl.innerHTML = "";
    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state";

      const emptyIcon = document.createElement("div");
      emptyIcon.className = "empty-state-icon";
      emptyIcon.textContent = "📂";

      const emptyText = document.createElement("div");
      emptyText.className = "empty-state-text";
      if (query) {
        emptyText.textContent = "No matching secrets found";
      } else if (allEntries.length > 0) {
        emptyText.textContent = "All entries are hidden from Recent Entries";
      } else {
        emptyText.textContent = "No secrets stored yet. Tap + to add one!";
      }

      empty.appendChild(emptyIcon);
      empty.appendChild(emptyText);
      entriesListEl.appendChild(empty);
      return;
    }

    // Limit to latest 15 if on home without search
    const displayList = query ? filtered : filtered.slice(0, 15);

    displayList.forEach(item => {
      const meta = getCategoryMeta(item.category);
      const row = document.createElement("div");
      row.className = "entry-item";

      const subtitle = getEntrySubtitle(item);
      const primarySecretToCopy = getEntryPrimarySecret(item);
      const visibleTitle = maskEntryTitle(item.title, shieldOn);
      const visibleSubtitle = maskEntrySubtitle(subtitle, meta.label, shieldOn);

      const left = document.createElement("div");
      left.className = "entry-item-left";

      const iconDiv = document.createElement("div");
      iconDiv.className = "entry-item-icon";
      iconDiv.textContent = meta.icon;

      const infoDiv = document.createElement("div");
      infoDiv.className = "entry-item-info";

      const titleDiv = document.createElement("div");
      titleDiv.className = "entry-item-title";
      titleDiv.textContent = visibleTitle;

      const subDiv = document.createElement("div");
      subDiv.className = "entry-item-sub";
      subDiv.textContent = visibleSubtitle;

      infoDiv.appendChild(titleDiv);
      infoDiv.appendChild(subDiv);
      left.appendChild(iconDiv);
      left.appendChild(infoDiv);

      const actionsDiv = document.createElement("div");
      actionsDiv.className = "entry-item-actions";

      if (primarySecretToCopy) {
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "btn-icon copy-quick-btn";
        copyBtn.dataset.tooltip = "Copy to Clipboard";
        copyBtn.setAttribute("aria-label", shieldOn ? "Copy secret to clipboard" : `Copy secret for ${item.title}`);
        copyBtn.innerHTML = `
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
          </svg>
        `;
        copyBtn.onclick = async (ev) => {
          ev.stopPropagation();
          await copySecret(primarySecretToCopy, visibleTitle);
          showToast(maskCopyToast(item.title, shieldOn));
        };
        actionsDiv.appendChild(copyBtn);
      }

      row.appendChild(left);
      row.appendChild(actionsDiv);
      left.onclick = () => onNavigateDetail(item.id);
      entriesListEl.appendChild(row);
    });
  }

  return {
    loadData,
    clearData
  };
}
