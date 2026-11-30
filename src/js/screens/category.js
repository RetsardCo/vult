import { invokeCommand, copySecret } from "../utils/tauri-bridge.js";
import { getCategoryMeta } from "../utils/helpers.js";
import {
  DEFAULT_CATEGORY_ICON,
  createCategoryIconElement
} from "../utils/category-icons.js";
import {
  VIEW_MODES,
  createCategoryNavState,
  pushNavTransition,
  popNavState,
  reconcileNavAfterCategoryDelete,
  reconcileNavAfterCategoryUpdate,
  findCategoryById,
  filterCategoriesByQuery,
  filterEntriesByQuery,
  filterAllViewEntries,
  getEntrySubtitle,
  getEntryPrimarySecret,
  formatErrorMessage
} from "../utils/category-utils.js";
import {
  maskEntryTitle,
  maskEntrySubtitle,
  maskCategoryName,
  maskCopyToast,
  applyPrivacyToggleButtonState
} from "../utils/privacy-shield.js";
import { showToast } from "../components/toast.js";
import {
  showConfirmModal,
  showCategoryEditorModal,
  showCategoryIconPickerModal,
  showMoveToCategoryModal
} from "../components/modal.js";

export function initCategoryScreen({
  onBack,
  onNavigateDetail,
  onNavigateNew,
  onVaultMutated = null,
  privacyShield = null
}) {
  const container = document.getElementById("screen-category");

  let navState = createCategoryNavState("");
  let overview = null; // { entry_type, total_count, uncategorized_count, categories: [...] }
  let viewEntries = [];
  let overviewSearchEntries = null; // lazily loaded in-memory only when searching on overview
  let overviewSearchPromise = null;
  let bulkMode = false;
  let selectedEntryIds = new Set();
  let loadVersion = 0;
  let draggedCategoryId = null;
  let isReordering = false;

  container.innerHTML = `
    <header class="app-header">
      <div class="header-left header-left-flex">
        <button id="cat-back-btn" class="btn-icon" data-tooltip="Back">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="15 18 9 12 15 6"></polyline>
          </svg>
        </button>
        <div class="header-title header-title-truncate" id="cat-header-title">
          <span id="cat-header-icon" class="header-icon-slot"></span>
          <span id="cat-header-text" class="header-text-ellipsis">Vault Type</span>
        </div>
      </div>
      <div class="header-right" id="cat-header-actions">
        <button id="cat-privacy-btn" class="btn-icon" type="button" aria-label="Enable Privacy Shield" aria-pressed="false" data-tooltip="Enable Privacy Shield"></button>
        <button id="cat-manage-btn" class="btn-icon" data-tooltip="Manage Categories" style="display:none;">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="4" y1="21" x2="4" y2="14"></line>
            <line x1="4" y1="10" x2="4" y2="3"></line>
            <line x1="12" y1="21" x2="12" y2="12"></line>
            <line x1="12" y1="8" x2="12" y2="3"></line>
            <line x1="20" y1="21" x2="20" y2="16"></line>
            <line x1="20" y1="12" x2="20" y2="3"></line>
            <line x1="1" y1="14" x2="7" y2="14"></line>
            <line x1="9" y1="8" x2="15" y2="8"></line>
            <line x1="17" y1="16" x2="23" y2="16"></line>
          </svg>
        </button>
        <button id="cat-select-btn" class="btn-icon" data-tooltip="Select Multiple to Move" style="display:none;">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="9 11 12 14 22 4"></polyline>
            <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path>
          </svg>
        </button>
        <button id="cat-add-btn" class="btn-icon" data-tooltip="Add New Secret">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <line x1="12" y1="5" x2="12" y2="19"></line>
            <line x1="5" y1="12" x2="19" y2="12"></line>
          </svg>
        </button>
      </div>
    </header>

    <div class="dashboard-content category-screen-body" id="cat-screen-body">
      <div class="search-wrapper" id="cat-search-wrapper">
        <div class="search-icon">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="8"></circle>
            <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
          </svg>
        </div>
        <input type="text" id="cat-search" class="search-input" placeholder="Search categories and entries...">
        <button id="cat-search-clear" class="search-clear-btn" type="button" data-tooltip="Clear search">✕</button>
      </div>

      <div id="cat-bulk-bar" class="bulk-action-bar" style="display:none;">
        <span id="cat-bulk-count" class="bulk-count-text">0 selected</span>
        <div class="bulk-action-btns">
          <button id="cat-bulk-move-btn" class="btn btn-primary btn-sm" type="button">Move</button>
          <button id="cat-bulk-cancel-btn" class="btn btn-secondary btn-sm" type="button">Done</button>
        </div>
      </div>

      <div id="cat-view-content" class="category-view-content"></div>
    </div>
  `;

  const backBtn = container.querySelector("#cat-back-btn");
  const headerIcon = container.querySelector("#cat-header-icon");
  const headerText = container.querySelector("#cat-header-text");
  const privacyBtn = container.querySelector("#cat-privacy-btn");
  const manageBtn = container.querySelector("#cat-manage-btn");
  const selectBtn = container.querySelector("#cat-select-btn");
  const addBtn = container.querySelector("#cat-add-btn");
  const searchWrapper = container.querySelector("#cat-search-wrapper");
  const searchInput = container.querySelector("#cat-search");
  const searchClear = container.querySelector("#cat-search-clear");
  const bulkBar = container.querySelector("#cat-bulk-bar");
  const bulkCountEl = container.querySelector("#cat-bulk-count");
  const bulkMoveBtn = container.querySelector("#cat-bulk-move-btn");
  const bulkCancelBtn = container.querySelector("#cat-bulk-cancel-btn");
  const viewContent = container.querySelector("#cat-view-content");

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
      if (overview && navState.entryType) {
        renderCurrentView();
      }
    });
  }

  function clearSearchInput() {
    searchInput.value = "";
    searchClear.classList.remove("visible");
  }

  function getVisibleEntriesForBulk() {
    if (navState.viewMode === VIEW_MODES.ALL) {
      const validIds = new Set((overview?.categories || []).map(c => c.id));
      const byCat = filterAllViewEntries(viewEntries, navState.allFilterCategoryId, validIds);
      return filterEntriesByQuery(byCat, navState.searchQuery);
    }
    if (navState.viewMode === VIEW_MODES.CATEGORY || navState.viewMode === VIEW_MODES.UNCATEGORIZED) {
      return filterEntriesByQuery(viewEntries, navState.searchQuery);
    }
    return [];
  }

  function pruneBulkSelectionToVisible() {
    if (!bulkMode || selectedEntryIds.size === 0) return;
    const visibleIds = new Set(getVisibleEntriesForBulk().map(e => e.id));
    for (const id of Array.from(selectedEntryIds)) {
      if (!visibleIds.has(id)) selectedEntryIds.delete(id);
    }
  }

  async function ensureOverviewSearchEntries(token) {
    if (overviewSearchEntries !== null) return;
    if (!overviewSearchPromise) {
      const entryType = navState.entryType;
      overviewSearchPromise = invokeCommand("get_entries_by_view", {
        entryType,
        view: "all",
        categoryId: null
      })
        .then(fetched => {
          if (token === loadVersion) {
            overviewSearchEntries = Array.isArray(fetched) ? fetched : [];
          }
        })
        .catch(() => {
          // Do not cache empty results on transient failure; allow retry on next input
        })
        .finally(() => {
          overviewSearchPromise = null;
        });
    }
    await overviewSearchPromise;
  }

  backBtn.onclick = async () => {
    resetBulkSelection();
    const res = popNavState(navState);
    if (res.exitToDashboard) {
      onBack();
      return;
    }
    navState = res.state;
    clearSearchInput();
    await reloadActiveView();
  };

  manageBtn.onclick = async () => {
    resetBulkSelection();
    navState = pushNavTransition(navState, {
      viewMode: VIEW_MODES.MANAGE
    });
    clearSearchInput();
    await reloadActiveView();
  };

  selectBtn.onclick = () => {
    bulkMode = !bulkMode;
    selectedEntryIds.clear();
    selectBtn.classList.toggle("active-toggle", bulkMode);
    renderCurrentView();
  };

  bulkCancelBtn.onclick = () => {
    resetBulkSelection();
    renderCurrentView();
  };

  bulkMoveBtn.onclick = async () => {
    pruneBulkSelectionToVisible();
    if (selectedEntryIds.size === 0) {
      updateBulkBar();
      showToast("Select at least one entry to move", "error");
      return;
    }
    const chosen = getVisibleEntriesForBulk().filter(e => selectedEntryIds.has(e.id));
    if (chosen.length === 0) return;
    await openMoveModal(chosen);
  };

  addBtn.onclick = () => {
    if (navState.viewMode === VIEW_MODES.MANAGE) {
      openCreateCategoryModal();
      return;
    }
    const preselectedCatId =
      navState.viewMode === VIEW_MODES.CATEGORY ? navState.categoryId : null;
    onNavigateNew(navState.entryType, preselectedCatId);
  };

  searchClear.onclick = () => {
    clearSearchInput();
    navState.searchQuery = "";
    pruneBulkSelectionToVisible();
    renderCurrentView();
  };

  searchInput.oninput = async () => {
    const q = searchInput.value.trim();
    navState.searchQuery = q;
    searchClear.classList.toggle("visible", q.length > 0);

    // Lazily fetch entries in memory when searching from Overview
    if (navState.viewMode === VIEW_MODES.OVERVIEW && q.length > 0 && overviewSearchEntries === null) {
      const token = loadVersion;
      await ensureOverviewSearchEntries(token);
      if (token !== loadVersion) return;
    }

    pruneBulkSelectionToVisible();
    renderCurrentView();
  };

  function resetBulkSelection() {
    bulkMode = false;
    selectedEntryIds.clear();
    selectBtn.classList.remove("active-toggle");
    bulkBar.style.display = "none";
  }

  function clearData() {
    loadVersion++;
    navState = createCategoryNavState("");
    overview = null;
    viewEntries = [];
    overviewSearchEntries = null;
    overviewSearchPromise = null;
    isReordering = false;
    draggedCategoryId = null;
    resetBulkSelection();
    clearSearchInput();
    viewContent.innerHTML = "";
    headerIcon.innerHTML = "";
    headerText.textContent = "Vault Type";
  }

  async function loadCategory(entryType) {
    loadVersion++;
    resetBulkSelection();
    navState = createCategoryNavState(entryType);
    overview = null;
    viewEntries = [];
    overviewSearchEntries = null;
    overviewSearchPromise = null;
    isReordering = false;
    clearSearchInput();
    await reloadActiveView();
  }

  async function refreshCurrentView() {
    if (!navState.entryType) return;
    overviewSearchEntries = null;
    overviewSearchPromise = null;
    await reloadActiveView();
  }

  async function reloadActiveView() {
    const token = ++loadVersion;
    const entryType = navState.entryType;
    if (!entryType) return;

    try {
      const ov = await invokeCommand("get_entry_type_overview", { entryType });
      if (token !== loadVersion) return;
      overview = ov;

      // Reconcile if currently viewed category was deleted or renamed externally (e.g. after import)
      if (navState.viewMode === VIEW_MODES.CATEGORY) {
        const match = findCategoryById(overview.categories, navState.categoryId);
        if (!match) {
          navState = reconcileNavAfterCategoryDelete(navState, navState.categoryId);
        } else {
          navState = reconcileNavAfterCategoryUpdate(navState, match);
        }
      }

      if (navState.viewMode === VIEW_MODES.CATEGORY) {
        const entries = await invokeCommand("get_entries_by_view", {
          entryType,
          view: "category",
          categoryId: navState.categoryId
        });
        if (token !== loadVersion) return;
        viewEntries = Array.isArray(entries) ? entries : [];
      } else if (navState.viewMode === VIEW_MODES.ALL) {
        const entries = await invokeCommand("get_entries_by_view", {
          entryType,
          view: "all",
          categoryId: null
        });
        if (token !== loadVersion) return;
        viewEntries = Array.isArray(entries) ? entries : [];
      } else if (navState.viewMode === VIEW_MODES.UNCATEGORIZED) {
        const entries = await invokeCommand("get_entries_by_view", {
          entryType,
          view: "uncategorized",
          categoryId: null
        });
        if (token !== loadVersion) return;
        viewEntries = Array.isArray(entries) ? entries : [];
      } else if (navState.viewMode === VIEW_MODES.OVERVIEW && navState.searchQuery.trim().length > 0) {
        // Refresh Overview search entries when search is active (e.g., after Quick Move / Edit)
        viewEntries = [];
        const fetched = await invokeCommand("get_entries_by_view", {
          entryType,
          view: "all",
          categoryId: null
        });
        if (token !== loadVersion) return;
        overviewSearchEntries = Array.isArray(fetched) ? fetched : [];
      } else {
        viewEntries = [];
      }

      // Drop any selected IDs that are no longer visible in the active list
      pruneBulkSelectionToVisible();

      renderCurrentView();
    } catch (e) {
      if (token !== loadVersion) return;
      console.error("Failed to load category view:", e);
      showToast(formatErrorMessage(e, "Error loading vault view"), "error");
    }
  }

  function updateHeader() {
    const meta = getCategoryMeta(navState.entryType);
    headerIcon.innerHTML = "";

    const isEntryListView =
      navState.viewMode === VIEW_MODES.CATEGORY ||
      navState.viewMode === VIEW_MODES.ALL ||
      navState.viewMode === VIEW_MODES.UNCATEGORIZED;

    manageBtn.style.display =
      navState.viewMode === VIEW_MODES.OVERVIEW || navState.viewMode === VIEW_MODES.CATEGORY
        ? "inline-flex"
        : "none";
    selectBtn.style.display = isEntryListView ? "inline-flex" : "none";
    searchWrapper.style.display = navState.viewMode === VIEW_MODES.MANAGE ? "none" : "block";

    if (navState.viewMode === VIEW_MODES.OVERVIEW) {
      headerIcon.textContent = meta.icon;
      headerText.textContent = meta.label;
      backBtn.dataset.tooltip = "Back to Dashboard";
      addBtn.dataset.tooltip = `Add New ${meta.label}`;
      searchInput.placeholder = `Search categories and ${meta.label.toLowerCase()}...`;
    } else if (navState.viewMode === VIEW_MODES.CATEGORY) {
      const visibleCatName = maskCategoryName(navState.categoryName, isShieldEnabled());
      headerIcon.appendChild(createCategoryIconElement(navState.categoryIcon, { size: 16 }));
      headerText.textContent = `${meta.label} / ${visibleCatName}`;
      backBtn.dataset.tooltip = `Back to ${meta.label}`;
      addBtn.dataset.tooltip = isShieldEnabled() ? "Add Secret" : `Add Secret to ${navState.categoryName}`;
      searchInput.placeholder = isShieldEnabled() ? "Search in category..." : `Search in ${navState.categoryName}...`;
    } else if (navState.viewMode === VIEW_MODES.ALL) {
      headerIcon.textContent = meta.icon;
      headerText.textContent = `${meta.label} / All`;
      backBtn.dataset.tooltip = `Back to ${meta.label}`;
      addBtn.dataset.tooltip = `Add New ${meta.label}`;
      searchInput.placeholder = `Search all ${meta.label.toLowerCase()}...`;
    } else if (navState.viewMode === VIEW_MODES.UNCATEGORIZED) {
      headerIcon.appendChild(createCategoryIconElement("archive", { size: 16 }));
      headerText.textContent = `${meta.label} / Uncategorized`;
      backBtn.dataset.tooltip = `Back to ${meta.label}`;
      addBtn.dataset.tooltip = `Add New ${meta.label}`;
      searchInput.placeholder = `Search uncategorized ${meta.label.toLowerCase()}...`;
    } else if (navState.viewMode === VIEW_MODES.MANAGE) {
      headerIcon.textContent = meta.icon;
      headerText.textContent = `Manage ${meta.label}`;
      backBtn.dataset.tooltip = `Back to ${meta.label}`;
      addBtn.dataset.tooltip = "Create Category";
    }
  }

  function updateBulkBar() {
    const isEntryListView =
      navState.viewMode === VIEW_MODES.CATEGORY ||
      navState.viewMode === VIEW_MODES.ALL ||
      navState.viewMode === VIEW_MODES.UNCATEGORIZED;

    if (bulkMode && isEntryListView) {
      bulkBar.style.display = "flex";
      const n = selectedEntryIds.size;
      bulkCountEl.textContent = `${n} selected`;
      bulkMoveBtn.disabled = n === 0;
    } else {
      bulkBar.style.display = "none";
    }
  }

  function renderCurrentView() {
    updateHeader();
    updateBulkBar();
    viewContent.innerHTML = "";

    if (!overview) return;

    if (navState.viewMode === VIEW_MODES.OVERVIEW) {
      renderOverview();
    } else if (navState.viewMode === VIEW_MODES.CATEGORY) {
      renderCategoryContents();
    } else if (navState.viewMode === VIEW_MODES.ALL) {
      renderAllEntriesView();
    } else if (navState.viewMode === VIEW_MODES.UNCATEGORIZED) {
      renderUncategorizedView();
    } else if (navState.viewMode === VIEW_MODES.MANAGE) {
      renderManageView();
    }
  }

  // ---------------------------------------------------------------------------
  // VIEW 1: ENTRY TYPE OVERVIEW
  // ---------------------------------------------------------------------------
  function renderOverview() {
    const meta = getCategoryMeta(navState.entryType);
    const categories = overview?.categories || [];
    const query = navState.searchQuery.trim();

    if (query) {
      renderOverviewSearchResults(categories, query);
      return;
    }

    // Section: MY CATEGORIES
    const catSection = document.createElement("div");
    catSection.className = "cat-section-block";

    const sectionHeader = document.createElement("div");
    sectionHeader.className = "section-header";

    const sectionTitle = document.createElement("span");
    sectionTitle.className = "section-title";
    sectionTitle.textContent = "MY CATEGORIES";

    const sectionActions = document.createElement("div");
    sectionActions.className = "section-inline-actions";

    const newBtn = document.createElement("button");
    newBtn.type = "button";
    newBtn.id = "overview-new-cat-btn";
    newBtn.className = "btn-ghost btn-xs";
    newBtn.textContent = "+ New";
    newBtn.onclick = () => openCreateCategoryModal();

    const manageTextBtn = document.createElement("button");
    manageTextBtn.type = "button";
    manageTextBtn.id = "overview-manage-cat-btn";
    manageTextBtn.className = "btn-ghost btn-xs";
    manageTextBtn.textContent = "Manage";
    manageTextBtn.onclick = async () => {
      navState = pushNavTransition(navState, { viewMode: VIEW_MODES.MANAGE });
      clearSearchInput();
      await reloadActiveView();
    };

    sectionActions.appendChild(newBtn);
    sectionActions.appendChild(manageTextBtn);
    sectionHeader.appendChild(sectionTitle);
    sectionHeader.appendChild(sectionActions);
    catSection.appendChild(sectionHeader);

    if (categories.length === 0) {
      const emptyBox = document.createElement("div");
      emptyBox.className = "cat-empty-box";

      const emptyMsg = document.createElement("div");
      emptyMsg.className = "cat-empty-msg";
      emptyMsg.textContent = `No custom categories for ${meta.label} yet.`;

      const ctaBtn = document.createElement("button");
      ctaBtn.type = "button";
      ctaBtn.id = "overview-create-first-cat-btn";
      ctaBtn.className = "btn btn-secondary btn-sm";
      ctaBtn.textContent = "+ Create Category";
      ctaBtn.onclick = () => openCreateCategoryModal();

      emptyBox.appendChild(emptyMsg);
      emptyBox.appendChild(ctaBtn);
      catSection.appendChild(emptyBox);
    } else {
      const grid = document.createElement("div");
      grid.className = "custom-category-grid";
      grid.id = "custom-category-grid";

      categories.forEach(cat => {
        const tile = createCategoryTileElement(cat);
        grid.appendChild(tile);
      });

      catSection.appendChild(grid);
    }

    viewContent.appendChild(catSection);

    // Section: SYSTEM VIEWS (All Entries & Uncategorized — ALWAYS accessible)
    const sysSection = document.createElement("div");
    sysSection.className = "cat-section-block";

    const sysHeader = document.createElement("div");
    sysHeader.className = "section-header";
    const sysTitle = document.createElement("span");
    sysTitle.className = "section-title";
    sysTitle.textContent = "SYSTEM VIEWS";
    sysHeader.appendChild(sysTitle);
    sysSection.appendChild(sysHeader);

    const sysList = document.createElement("div");
    sysList.className = "system-views-list";

    // ALL <ENTRY TYPE>
    const allRow = createSystemViewRow({
      id: "sys-view-all-btn",
      iconId: "folder",
      label: `All ${meta.label}`,
      count: overview.total_count ?? 0,
      accent: (overview.total_count ?? 0) > 0,
      onClick: async () => {
        navState = pushNavTransition(navState, {
          viewMode: VIEW_MODES.ALL,
          allFilterCategoryId: "all"
        });
        clearSearchInput();
        await reloadActiveView();
      }
    });
    sysList.appendChild(allRow);

    // UNCATEGORIZED (always available even when count === 0)
    const uncatRow = createSystemViewRow({
      id: "sys-view-uncategorized-btn",
      iconId: "archive",
      label: "Uncategorized",
      count: overview.uncategorized_count ?? 0,
      accent: false,
      onClick: async () => {
        navState = pushNavTransition(navState, {
          viewMode: VIEW_MODES.UNCATEGORIZED
        });
        clearSearchInput();
        await reloadActiveView();
      }
    });
    sysList.appendChild(uncatRow);

    sysSection.appendChild(sysList);
    viewContent.appendChild(sysSection);
  }

  function createCategoryTileElement(cat) {
    const tile = document.createElement("button");
    tile.type = "button";
    tile.className = "custom-category-tile";
    tile.dataset.categoryId = cat.id;

    const left = document.createElement("div");
    left.className = "custom-category-tile-left";

    const iconWrap = document.createElement("span");
    iconWrap.className = "custom-category-icon";
    iconWrap.appendChild(createCategoryIconElement(cat.icon || DEFAULT_CATEGORY_ICON, { size: 15 }));

    const shieldOn = isShieldEnabled();
    const nameSpan = document.createElement("span");
    nameSpan.className = "custom-category-name";
    nameSpan.textContent = maskCategoryName(cat.name, shieldOn);

    left.appendChild(iconWrap);
    left.appendChild(nameSpan);

    const badge = document.createElement("span");
    badge.className = `badge ${cat.entry_count > 0 ? "badge-accent" : ""}`;
    badge.textContent = String(cat.entry_count ?? 0);

    tile.appendChild(left);
    tile.appendChild(badge);

    tile.onclick = async () => {
      navState = pushNavTransition(navState, {
        viewMode: VIEW_MODES.CATEGORY,
        categoryId: cat.id,
        categoryName: cat.name,
        categoryIcon: cat.icon || DEFAULT_CATEGORY_ICON
      });
      clearSearchInput();
      await reloadActiveView();
    };

    return tile;
  }

  function createSystemViewRow({ id, iconId, label, count, accent, onClick }) {
    const row = document.createElement("button");
    row.type = "button";
    row.id = id;
    row.className = "system-view-row";

    const left = document.createElement("div");
    left.className = "system-view-left";

    const iconWrap = document.createElement("span");
    iconWrap.className = "custom-category-icon";
    iconWrap.appendChild(createCategoryIconElement(iconId, { size: 15 }));

    const labelSpan = document.createElement("span");
    labelSpan.className = "system-view-label";
    labelSpan.textContent = label;

    left.appendChild(iconWrap);
    left.appendChild(labelSpan);

    const right = document.createElement("div");
    right.className = "system-view-right";

    const badge = document.createElement("span");
    badge.className = `badge ${accent ? "badge-accent" : ""}`;
    badge.textContent = String(count);

    const chevron = document.createElement("span");
    chevron.className = "row-chevron";
    chevron.innerHTML = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="9 18 15 12 9 6"></polyline>
      </svg>
    `;

    right.appendChild(badge);
    right.appendChild(chevron);

    row.appendChild(left);
    row.appendChild(right);
    row.onclick = onClick;
    return row;
  }

  function renderOverviewSearchResults(categories, query) {
    const matchingCats = filterCategoriesByQuery(categories, query);
    const matchingEntries = filterEntriesByQuery(overviewSearchEntries || [], query);

    if (matchingCats.length === 0 && matchingEntries.length === 0) {
      viewContent.appendChild(createEmptyState("🔍", "No matching categories or entries"));
      return;
    }

    if (matchingCats.length > 0) {
      const catBlock = document.createElement("div");
      catBlock.className = "cat-section-block";

      const hdr = document.createElement("div");
      hdr.className = "section-header";
      const title = document.createElement("span");
      title.className = "section-title";
      title.textContent = `MATCHING CATEGORIES (${matchingCats.length})`;
      hdr.appendChild(title);
      catBlock.appendChild(hdr);

      const grid = document.createElement("div");
      grid.className = "custom-category-grid";
      matchingCats.forEach(cat => grid.appendChild(createCategoryTileElement(cat)));
      catBlock.appendChild(grid);
      viewContent.appendChild(catBlock);
    }

    if (matchingEntries.length > 0) {
      const entBlock = document.createElement("div");
      entBlock.className = "cat-section-block";

      const hdr = document.createElement("div");
      hdr.className = "section-header";
      const title = document.createElement("span");
      title.className = "section-title";
      title.textContent = `MATCHING ENTRIES (${matchingEntries.length})`;
      hdr.appendChild(title);
      entBlock.appendChild(hdr);

      const list = document.createElement("div");
      list.className = "entry-list";
      matchingEntries.forEach(entry => {
        list.appendChild(createEntryCard(entry, { showCategoryLabel: true, allowBulk: false }));
      });
      entBlock.appendChild(list);
      viewContent.appendChild(entBlock);
    }
  }

  // ---------------------------------------------------------------------------
  // VIEW 2: CATEGORY CONTENTS
  // ---------------------------------------------------------------------------
  function renderCategoryContents() {
    const filtered = filterEntriesByQuery(viewEntries, navState.searchQuery);
    const visibleCatName = maskCategoryName(navState.categoryName, isShieldEnabled());

    if (filtered.length === 0) {
      const empty = createEmptyState(
        "📭",
        navState.searchQuery
          ? `No matching entries in ${visibleCatName}`
          : `No entries in ${visibleCatName} yet`
      );
      if (!navState.searchQuery) {
        const addHereBtn = document.createElement("button");
        addHereBtn.type = "button";
        addHereBtn.className = "btn btn-secondary btn-sm";
        addHereBtn.style.marginTop = "10px";
        addHereBtn.textContent = "+ Add Secret Here";
        addHereBtn.onclick = () => onNavigateNew(navState.entryType, navState.categoryId);
        empty.appendChild(addHereBtn);
      }
      viewContent.appendChild(empty);
      return;
    }

    const list = document.createElement("div");
    list.className = "entry-list";
    list.id = "cat-entries-list";
    filtered.forEach(item => {
      list.appendChild(createEntryCard(item, { showCategoryLabel: false, allowBulk: true }));
    });
    viewContent.appendChild(list);
  }

  // ---------------------------------------------------------------------------
  // VIEW 3: ALL ENTRIES (WITH CATEGORY FILTER PILLS & LABELS)
  // ---------------------------------------------------------------------------
  function renderAllEntriesView() {
    const categories = overview?.categories || [];
    const validIds = new Set(categories.map(c => c.id));

    // Category filter pill strip
    const filterStrip = document.createElement("div");
    filterStrip.className = "category-filter-pills";
    filterStrip.id = "all-entries-filter-pills";

    const addPill = ({ id, label, iconId, count }) => {
      const pill = document.createElement("button");
      pill.type = "button";
      const isActive = navState.allFilterCategoryId === id;
      pill.className = `filter-pill${isActive ? " active" : ""}`;
      pill.dataset.filterId = id;

      if (iconId) {
        pill.appendChild(createCategoryIconElement(iconId, { size: 12 }));
      }
      const textSpan = document.createElement("span");
      textSpan.textContent = `${label} (${count})`;
      pill.appendChild(textSpan);

      pill.onclick = () => {
        navState.allFilterCategoryId = id;
        pruneBulkSelectionToVisible();
        renderCurrentView();
      };
      filterStrip.appendChild(pill);
    };

    addPill({ id: "all", label: "All", iconId: null, count: overview.total_count ?? 0 });
    addPill({
      id: "uncategorized",
      label: "Uncategorized",
      iconId: null,
      count: overview.uncategorized_count ?? 0
    });
    categories.forEach(cat => {
      addPill({
        id: cat.id,
        label: maskCategoryName(cat.name, isShieldEnabled()),
        iconId: cat.icon || DEFAULT_CATEGORY_ICON,
        count: cat.entry_count ?? 0
      });
    });

    viewContent.appendChild(filterStrip);

    const byCat = filterAllViewEntries(viewEntries, navState.allFilterCategoryId, validIds);
    const filtered = filterEntriesByQuery(byCat, navState.searchQuery);

    if (filtered.length === 0) {
      viewContent.appendChild(
        createEmptyState(
          "📭",
          navState.searchQuery ? "No matching entries found" : "No entries in this view"
        )
      );
      return;
    }

    const list = document.createElement("div");
    list.className = "entry-list";
    list.id = "cat-entries-list";
    filtered.forEach(item => {
      list.appendChild(createEntryCard(item, { showCategoryLabel: true, allowBulk: true }));
    });
    viewContent.appendChild(list);
  }

  // ---------------------------------------------------------------------------
  // VIEW 4: UNCATEGORIZED
  // ---------------------------------------------------------------------------
  function renderUncategorizedView() {
    const meta = getCategoryMeta(navState.entryType);
    const filtered = filterEntriesByQuery(viewEntries, navState.searchQuery);

    if (filtered.length === 0) {
      viewContent.appendChild(
        createEmptyState(
          "✨",
          navState.searchQuery
            ? "No matching uncategorized entries"
            : `No uncategorized ${meta.label.toLowerCase()}.`
        )
      );
      return;
    }

    const list = document.createElement("div");
    list.className = "entry-list";
    list.id = "cat-entries-list";
    filtered.forEach(item => {
      list.appendChild(createEntryCard(item, { showCategoryLabel: false, allowBulk: true }));
    });
    viewContent.appendChild(list);
  }

  // ---------------------------------------------------------------------------
  // VIEW 5: MANAGE CATEGORIES (CREATE, RENAME, ICON, REORDER, DELETE)
  // ---------------------------------------------------------------------------
  function renderManageView() {
    const meta = getCategoryMeta(navState.entryType);
    const categories = overview?.categories || [];

    const topBar = document.createElement("div");
    topBar.className = "manage-top-bar";

    const hint = document.createElement("span");
    hint.className = "manage-hint-text";
    hint.textContent = "Drag or use arrows to reorder";

    const createBtn = document.createElement("button");
    createBtn.type = "button";
    createBtn.id = "manage-create-cat-btn";
    createBtn.className = "btn btn-primary btn-sm";
    createBtn.textContent = "+ New Category";
    createBtn.onclick = () => openCreateCategoryModal();

    topBar.appendChild(hint);
    topBar.appendChild(createBtn);
    viewContent.appendChild(topBar);

    if (categories.length === 0) {
      viewContent.appendChild(
        createEmptyState("📁", `No custom categories in ${meta.label} yet.`)
      );
      return;
    }

    const list = document.createElement("div");
    list.className = "manage-category-list";
    list.id = "manage-category-list";

    categories.forEach((cat, idx) => {
      const row = document.createElement("div");
      row.className = "manage-cat-row";
      row.dataset.categoryId = cat.id;
      row.draggable = true;

      // Drag-and-drop reordering
      row.ondragstart = (e) => {
        if (isReordering) {
          e.preventDefault();
          return;
        }
        draggedCategoryId = cat.id;
        row.classList.add("dragging");
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", cat.id);
        }
      };

      row.ondragend = () => {
        draggedCategoryId = null;
        row.classList.remove("dragging");
        list.querySelectorAll(".manage-cat-row.drag-over").forEach(el => {
          el.classList.remove("drag-over");
        });
      };

      row.ondragover = (e) => {
        if (isReordering) return;
        const sourceId = draggedCategoryId || e.dataTransfer?.getData("text/plain");
        if (sourceId === cat.id) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        row.classList.add("drag-over");
      };

      row.ondragleave = (e) => {
        if (!e.relatedTarget || !row.contains(e.relatedTarget)) {
          row.classList.remove("drag-over");
        }
      };

      row.ondrop = async (e) => {
        e.preventDefault();
        row.classList.remove("drag-over");
        if (isReordering) return;
        const sourceId = draggedCategoryId || e.dataTransfer?.getData("text/plain");
        if (!sourceId || sourceId === cat.id) return;

        const ids = categories.map(c => c.id);
        const fromIdx = ids.indexOf(sourceId);
        const toIdx = ids.indexOf(cat.id);
        if (fromIdx === -1 || toIdx === -1) return;

        ids.splice(fromIdx, 1);
        ids.splice(toIdx, 0, sourceId);
        await submitReorder(ids);
      };

      // Icon button (tap to change icon)
      const shieldOn = isShieldEnabled();
      const visibleCatName = maskCategoryName(cat.name, shieldOn);

      const iconBtn = document.createElement("button");
      iconBtn.type = "button";
      iconBtn.className = "btn-icon manage-icon-btn";
      iconBtn.dataset.tooltip = "Change Icon";
      iconBtn.setAttribute("aria-label", shieldOn ? "Change category icon" : `Change icon for ${cat.name}`);
      iconBtn.appendChild(createCategoryIconElement(cat.icon || DEFAULT_CATEGORY_ICON, { size: 15 }));
      iconBtn.onclick = () => openIconPickerModal(cat);

      // Name + count info
      const infoDiv = document.createElement("div");
      infoDiv.className = "manage-cat-info";

      const nameDiv = document.createElement("div");
      nameDiv.className = "manage-cat-name";
      nameDiv.textContent = visibleCatName;

      const countDiv = document.createElement("div");
      countDiv.className = "manage-cat-count";
      countDiv.textContent = `${cat.entry_count ?? 0} ${(cat.entry_count ?? 0) === 1 ? "entry" : "entries"}`;

      infoDiv.appendChild(nameDiv);
      infoDiv.appendChild(countDiv);

      // Action buttons: Up, Down, Rename, Delete
      const actions = document.createElement("div");
      actions.className = "manage-cat-actions";

      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = "btn-icon btn-icon-compact manage-up-btn";
      upBtn.disabled = idx === 0;
      upBtn.dataset.tooltip = "Move Up";
      upBtn.setAttribute("aria-label", shieldOn ? "Move category up" : `Move ${cat.name} up`);
      upBtn.innerHTML = `
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="18 15 12 9 6 15"></polyline>
        </svg>
      `;
      upBtn.onclick = async () => {
        if (idx <= 0 || isReordering) return;
        const ids = categories.map(c => c.id);
        [ids[idx - 1], ids[idx]] = [ids[idx], ids[idx - 1]];
        await submitReorder(ids);
      };

      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = "btn-icon btn-icon-compact manage-down-btn";
      downBtn.disabled = idx === categories.length - 1;
      downBtn.dataset.tooltip = "Move Down";
      downBtn.setAttribute("aria-label", shieldOn ? "Move category down" : `Move ${cat.name} down`);
      downBtn.innerHTML = `
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="6 9 12 15 18 9"></polyline>
        </svg>
      `;
      downBtn.onclick = async () => {
        if (idx >= categories.length - 1 || isReordering) return;
        const ids = categories.map(c => c.id);
        [ids[idx], ids[idx + 1]] = [ids[idx + 1], ids[idx]];
        await submitReorder(ids);
      };

      const renameBtn = document.createElement("button");
      renameBtn.type = "button";
      renameBtn.className = "btn-icon btn-icon-compact manage-rename-btn";
      renameBtn.dataset.tooltip = "Rename";
      renameBtn.setAttribute("aria-label", shieldOn ? "Rename category" : `Rename ${cat.name}`);
      renameBtn.innerHTML = `
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 20h9"></path>
          <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
        </svg>
      `;
      renameBtn.onclick = () => openRenameCategoryModal(cat);

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "btn-icon btn-icon-compact destructive manage-delete-btn";
      deleteBtn.dataset.tooltip = "Delete Category";
      deleteBtn.setAttribute("aria-label", shieldOn ? "Delete category" : `Delete ${cat.name}`);
      deleteBtn.innerHTML = `
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="3 6 5 6 21 6"></polyline>
          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
        </svg>
      `;
      deleteBtn.onclick = () => confirmDeleteCategory(cat);

      actions.appendChild(upBtn);
      actions.appendChild(downBtn);
      actions.appendChild(renameBtn);
      actions.appendChild(deleteBtn);

      row.appendChild(iconBtn);
      row.appendChild(infoDiv);
      row.appendChild(actions);
      list.appendChild(row);
    });

    viewContent.appendChild(list);
  }

  // ---------------------------------------------------------------------------
  // ENTRY CARD BUILDER (SAFE DOM, QUICK COPY + QUICK MOVE + BULK SELECT)
  // ---------------------------------------------------------------------------
  function createEntryCard(item, { showCategoryLabel = false, allowBulk = false } = {}) {
    const meta = getCategoryMeta(item.category);
    const shieldOn = isShieldEnabled();
    const visibleTitle = maskEntryTitle(item.title, shieldOn);
    const visibleSubtitle = maskEntrySubtitle(getEntrySubtitle(item), meta.label, shieldOn);

    const row = document.createElement("div");
    row.className = "entry-item";
    row.dataset.entryId = item.id;

    const isSelected = bulkMode && allowBulk && selectedEntryIds.has(item.id);
    if (isSelected) row.classList.add("entry-item-selected");

    const left = document.createElement("div");
    left.className = "entry-item-left";

    if (bulkMode && allowBulk) {
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "entry-bulk-checkbox";
      cb.checked = isSelected;
      cb.onclick = (e) => {
        e.stopPropagation();
        toggleSelectEntry(item.id);
      };
      left.appendChild(cb);
    }

    const iconDiv = document.createElement("div");
    iconDiv.className = "entry-item-icon";
    iconDiv.textContent = meta.icon;

    const infoDiv = document.createElement("div");
    infoDiv.className = "entry-item-info";

    const titleDiv = document.createElement("div");
    titleDiv.className = "entry-item-title";
    titleDiv.textContent = visibleTitle;

    const subRow = document.createElement("div");
    subRow.className = "entry-item-sub-row";

    const subText = document.createElement("span");
    subText.className = "entry-item-sub";
    subText.textContent = visibleSubtitle;
    subRow.appendChild(subText);

    if (showCategoryLabel) {
      const assigned = findCategoryById(overview?.categories || [], item.custom_category_id);
      const chip = document.createElement("span");
      chip.className = `entry-cat-chip${assigned ? "" : " uncategorized"}`;
      chip.textContent = assigned ? maskCategoryName(assigned.name, shieldOn) : "Uncategorized";
      subRow.appendChild(chip);
    }

    infoDiv.appendChild(titleDiv);
    infoDiv.appendChild(subRow);
    left.appendChild(iconDiv);
    left.appendChild(infoDiv);

    const actionsDiv = document.createElement("div");
    actionsDiv.className = "entry-item-actions";

    if (!bulkMode || !allowBulk) {
      const moveBtn = document.createElement("button");
      moveBtn.type = "button";
      moveBtn.className = "btn-icon entry-move-btn";
      moveBtn.dataset.tooltip = "Move to Category";
      moveBtn.setAttribute("aria-label", shieldOn ? "Move entry to category" : `Move ${item.title} to category`);
      moveBtn.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
          <polyline points="12 11 15 14 12 17"></polyline>
          <line x1="9" y1="14" x2="15" y2="14"></line>
        </svg>
      `;
      moveBtn.onclick = async (ev) => {
        ev.stopPropagation();
        await openMoveModal([item]);
      };
      actionsDiv.appendChild(moveBtn);

      const primarySecret = getEntryPrimarySecret(item);
      if (primarySecret) {
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "btn-icon copy-quick-btn";
        copyBtn.dataset.tooltip = "Copy to Clipboard";
        copyBtn.setAttribute("aria-label", shieldOn ? "Copy secret to clipboard" : `Copy secret for ${item.title}`);
        copyBtn.innerHTML = `
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
          </svg>
        `;
        copyBtn.onclick = async (ev) => {
          ev.stopPropagation();
          await copySecret(primarySecret, visibleTitle);
          showToast(maskCopyToast(item.title, shieldOn));
        };
        actionsDiv.appendChild(copyBtn);
      }
    }

    row.appendChild(left);
    row.appendChild(actionsDiv);

    row.onclick = () => {
      if (bulkMode && allowBulk) {
        toggleSelectEntry(item.id);
      } else {
        onNavigateDetail(item.id);
      }
    };

    return row;
  }

  function toggleSelectEntry(entryId) {
    if (selectedEntryIds.has(entryId)) {
      selectedEntryIds.delete(entryId);
    } else {
      selectedEntryIds.add(entryId);
    }
    renderCurrentView();
  }

  function createEmptyState(icon, text) {
    const empty = document.createElement("div");
    empty.className = "empty-state";

    const iconDiv = document.createElement("div");
    iconDiv.className = "empty-state-icon";
    iconDiv.textContent = icon;

    const textDiv = document.createElement("div");
    textDiv.className = "empty-state-text";
    textDiv.textContent = text;

    empty.appendChild(iconDiv);
    empty.appendChild(textDiv);
    return empty;
  }

  // ---------------------------------------------------------------------------
  // CATEGORY MUTATION WORKFLOWS (AUTHORITATIVE RUST COMMANDS)
  // ---------------------------------------------------------------------------
  async function openCreateCategoryModal() {
    const token = loadVersion;
    const entryType = navState.entryType;
    const meta = getCategoryMeta(entryType);
    const created = await showCategoryEditorModal({
      mode: "create",
      entryTypeLabel: meta.label,
      initialName: "",
      initialIcon: DEFAULT_CATEGORY_ICON,
      onSubmit: async ({ name, icon }) => {
        return await invokeCommand("create_custom_category", {
          entryType,
          name,
          icon
        });
      }
    });

    if (created && token === loadVersion) {
      showToast(`Created "${created.name}"`);
      overviewSearchEntries = null;
      overviewSearchPromise = null;
      await reloadActiveView();
      if (onVaultMutated) onVaultMutated();
    }
  }

  async function openRenameCategoryModal(cat) {
    if (isShieldEnabled()) {
      showToast("Disable Privacy Shield to rename categories", "error");
      return;
    }
    const token = loadVersion;
    const meta = getCategoryMeta(navState.entryType);
    const updated = await showCategoryEditorModal({
      mode: "rename",
      entryTypeLabel: meta.label,
      initialName: cat.name,
      initialIcon: cat.icon || DEFAULT_CATEGORY_ICON,
      onSubmit: async ({ name }) => {
        return await invokeCommand("rename_custom_category", {
          categoryId: cat.id,
          newName: name
        });
      }
    });

    if (updated && token === loadVersion) {
      navState = reconcileNavAfterCategoryUpdate(navState, updated);
      showToast(`Renamed to "${updated.name}"`);
      await reloadActiveView();
      if (onVaultMutated) onVaultMutated();
    }
  }

  async function openIconPickerModal(cat) {
    const token = loadVersion;
    const updated = await showCategoryIconPickerModal({
      categoryName: cat.name,
      currentIcon: cat.icon || DEFAULT_CATEGORY_ICON,
      privacyShieldEnabled: isShieldEnabled(),
      onSubmit: async (icon) => {
        return await invokeCommand("update_custom_category_icon", {
          categoryId: cat.id,
          icon
        });
      }
    });

    if (updated && token === loadVersion) {
      navState = reconcileNavAfterCategoryUpdate(navState, updated);
      showToast("Category icon updated");
      await reloadActiveView();
      if (onVaultMutated) onVaultMutated();
    }
  }

  async function submitReorder(orderedCategoryIds) {
    if (isReordering) return;
    const token = loadVersion;
    const entryType = navState.entryType;
    isReordering = true;
    try {
      await invokeCommand("reorder_custom_categories", {
        entryType,
        orderedCategoryIds
      });
      if (token !== loadVersion) return;
      await reloadActiveView();
      if (onVaultMutated) onVaultMutated();
    } catch (err) {
      if (token === loadVersion) {
        showToast(formatErrorMessage(err, "Failed to reorder categories"), "error");
      }
    } finally {
      isReordering = false;
    }
  }

  function confirmDeleteCategory(cat) {
    const token = loadVersion;
    const count = cat.entry_count ?? 0;
    const shieldOn = isShieldEnabled();
    const visibleCatRef = shieldOn ? "this category" : `"${cat.name}"`;
    const detailText =
      count > 0
        ? `Delete category ${visibleCatRef}? Its ${count} assigned ${count === 1 ? "entry" : "entries"} will be moved to Uncategorized. No entries or secrets will be deleted.`
        : `Delete empty category ${visibleCatRef}? No entries or secrets will be deleted.`;

    showConfirmModal({
      title: "Delete Category?",
      description: detailText,
      confirmText: "Delete Category",
      confirmDestructive: true,
      onConfirm: async () => {
        try {
          const movedCount = await invokeCommand("delete_custom_category", {
            categoryId: cat.id
          });
          if (token !== loadVersion) return;
          navState = reconcileNavAfterCategoryDelete(navState, cat.id);
          overviewSearchEntries = null;
          overviewSearchPromise = null;
          const deletedLabel = isShieldEnabled() ? "category" : `"${cat.name}"`;
          showToast(
            movedCount > 0
              ? `Deleted ${deletedLabel} (${movedCount} moved to Uncategorized)`
              : `Deleted ${deletedLabel}`
          );
          await reloadActiveView();
          if (onVaultMutated) onVaultMutated();
        } catch (err) {
          if (token === loadVersion) {
            showToast(formatErrorMessage(err, "Failed to delete category"), "error");
          }
        }
      }
    });
  }

  async function openMoveModal(entries) {
    if (!Array.isArray(entries) || entries.length === 0) return;
    const token = loadVersion;
    const entryType = navState.entryType;
    const meta = getCategoryMeta(entryType);
    const categories = overview?.categories || [];
    const currentCatId =
      entries.length === 1 ? (entries[0].custom_category_id || null) : undefined;

    const res = await showMoveToCategoryModal({
      entryTypeLabel: meta.label,
      categories,
      selectedEntries: entries,
      currentCategoryId: currentCatId,
      privacyShieldEnabled: isShieldEnabled(),
      onSubmit: async (targetCategoryId, destLabel) => {
        const movedCount = await invokeCommand("move_entries_to_category", {
          entryType,
          entryIds: entries.map(e => e.id),
          targetCategoryId
        });
        return { movedCount, destLabel };
      }
    });

    if (res && token === loadVersion) {
      resetBulkSelection();
      overviewSearchEntries = null;
      overviewSearchPromise = null;
      if (res.movedCount === 0) {
        showToast(`Already in ${res.destLabel}`);
      } else if (entries.length > 1) {
        showToast(
          res.movedCount < entries.length
            ? `Moved ${res.movedCount} of ${entries.length} entries to ${res.destLabel}`
            : `Moved ${res.movedCount} entries to ${res.destLabel}`
        );
      } else {
        showToast(`Moved to ${res.destLabel}`);
      }
      await reloadActiveView();
      if (onVaultMutated) onVaultMutated();
    }
  }

  return {
    loadCategory,
    refreshCurrentView,
    clearData,
    getCurrentState: () => ({ ...navState })
  };
}
