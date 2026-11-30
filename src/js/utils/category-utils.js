/**
 * Shared Category & Entry Organization Utilities for Vult V1.
 *
 * Validation authority belongs strictly to the Rust backend.
 * Frontend utilities handle presentation, navigation state, local filtering,
 * and safe entry field merging without duplicating divergent validation rules.
 */

export const VIEW_MODES = Object.freeze({
  OVERVIEW: "overview",
  CATEGORY: "category",
  ALL: "all",
  UNCATEGORIZED: "uncategorized",
  MANAGE: "manage"
});

export const ENTRY_TYPE_ORDER = Object.freeze([
  "login",
  "api_key",
  "seed_phrase",
  "recovery_code",
  "product_key",
  "secure_note",
  "ssh_key",
  "wifi_password",
  "payment_card",
  "custom"
]);

export const MAX_CATEGORY_NAME_LENGTH = 50;

/**
 * Create an initial navigation state model for the entry-type / category screen.
 */
export function createCategoryNavState(entryType = "") {
  return {
    entryType,
    viewMode: VIEW_MODES.OVERVIEW,
    categoryId: null,
    categoryName: "",
    categoryIcon: "folder",
    searchQuery: "",
    allFilterCategoryId: "all", // "all" | "uncategorized" | <category_id>
    history: []
  };
}

/**
 * Push current view onto history before transitioning to a new sub-view.
 */
export function pushNavTransition(state, nextPartial) {
  const snapshot = {
    viewMode: state.viewMode,
    categoryId: state.categoryId,
    categoryName: state.categoryName,
    categoryIcon: state.categoryIcon,
    allFilterCategoryId: state.allFilterCategoryId
  };

  const nextHistory = [...state.history, snapshot];
  return {
    ...state,
    ...nextPartial,
    searchQuery: "",
    history: nextHistory
  };
}

/**
 * Navigate back one step within the category screen.
 * Returns { exitToDashboard: boolean, state: NavState }.
 */
export function popNavState(state) {
  if (state.viewMode === VIEW_MODES.OVERVIEW || state.history.length === 0) {
    if (state.viewMode !== VIEW_MODES.OVERVIEW) {
      return {
        exitToDashboard: false,
        state: {
          ...state,
          viewMode: VIEW_MODES.OVERVIEW,
          categoryId: null,
          categoryName: "",
          categoryIcon: "folder",
          searchQuery: "",
          history: []
        }
      };
    }
    return { exitToDashboard: true, state };
  }

  const nextHistory = state.history.slice(0, -1);
  const prev = state.history[state.history.length - 1];
  return {
    exitToDashboard: false,
    state: {
      ...state,
      ...prev,
      searchQuery: "",
      history: nextHistory
    }
  };
}

/**
 * Update navigation state safely if a category is deleted (including while viewing it).
 */
export function reconcileNavAfterCategoryDelete(state, deletedCategoryId) {
  const filteredHistory = state.history.filter(
    h => !(h.viewMode === VIEW_MODES.CATEGORY && h.categoryId === deletedCategoryId)
  );
  const nextAllFilter = state.allFilterCategoryId === deletedCategoryId
    ? "all"
    : state.allFilterCategoryId;

  if (state.viewMode === VIEW_MODES.CATEGORY && state.categoryId === deletedCategoryId) {
    return {
      ...state,
      viewMode: VIEW_MODES.OVERVIEW,
      categoryId: null,
      categoryName: "",
      categoryIcon: "folder",
      searchQuery: "",
      allFilterCategoryId: nextAllFilter,
      history: []
    };
  }

  return {
    ...state,
    allFilterCategoryId: nextAllFilter,
    history: filteredHistory
  };
}

/**
 * Update navigation state safely if a category is renamed or has its icon updated while viewing it.
 */
export function reconcileNavAfterCategoryUpdate(state, updatedCategory) {
  if (!updatedCategory || !updatedCategory.id) return state;

  const updatedHistory = state.history.map(h => {
    if (h.viewMode === VIEW_MODES.CATEGORY && h.categoryId === updatedCategory.id) {
      return {
        ...h,
        categoryName: updatedCategory.name,
        categoryIcon: updatedCategory.icon || "folder"
      };
    }
    return h;
  });

  if (state.viewMode === VIEW_MODES.CATEGORY && state.categoryId === updatedCategory.id) {
    return {
      ...state,
      categoryName: updatedCategory.name,
      categoryIcon: updatedCategory.icon || "folder",
      history: updatedHistory
    };
  }

  return {
    ...state,
    history: updatedHistory
  };
}

/**
 * Find a category summary/object by ID.
 */
export function findCategoryById(categories, categoryId) {
  if (!Array.isArray(categories) || !categoryId) return null;
  return categories.find(c => c && c.id === categoryId) || null;
}

/**
 * Filter categories in the entry-type overview by search query.
 */
export function filterCategoriesByQuery(categories, query) {
  if (!Array.isArray(categories)) return [];
  const q = (query || "").trim().toLowerCase();
  if (!q) return categories;
  return categories.filter(c => (c.name || "").toLowerCase().includes(q));
}

/**
 * Filter entries locally matching existing V1 search behavior (title, tags, notes, fields).
 */
export function filterEntriesByQuery(entries, query) {
  if (!Array.isArray(entries)) return [];
  const q = (query || "").trim().toLowerCase();
  if (!q) return entries;
  return entries.filter(e => {
    const titleMatch = (e.title || "").toLowerCase().includes(q);
    const tagsMatch = (e.tags || []).some(t => String(t).toLowerCase().includes(q));
    const notesMatch = (e.notes || "").toLowerCase().includes(q);
    const fieldsStr = JSON.stringify(e.fields || {}).toLowerCase();
    return titleMatch || tagsMatch || notesMatch || fieldsStr.includes(q);
  });
}

/**
 * Filter entries in the All Entries view by selected category pill ("all", "uncategorized", or category ID).
 */
export function filterAllViewEntries(entries, filterCategoryId, validCategoryIds) {
  if (!Array.isArray(entries)) return [];
  if (!filterCategoryId || filterCategoryId === "all") return entries;
  if (filterCategoryId === "uncategorized") {
    const validSet = validCategoryIds instanceof Set ? validCategoryIds : new Set(validCategoryIds || []);
    return entries.filter(e => !e.custom_category_id || !validSet.has(e.custom_category_id));
  }
  return entries.filter(e => e.custom_category_id === filterCategoryId);
}

/**
 * Extract safe display subtitle for any of the 10 V1 entry types.
 */
export function getEntrySubtitle(item) {
  if (!item) return "";
  const f = item.fields || {};
  switch (item.category) {
    case "login":
      return f.username || f.email || f.url || "";
    case "api_key":
      return f.service || f.key_name || "";
    case "seed_phrase": {
      const count = Array.isArray(f.words) ? f.words.length : 0;
      return `${count} words mnemonic`;
    }
    case "recovery_code": {
      const codes = Array.isArray(f.codes) ? f.codes : [];
      const remaining = codes.filter(c => !c.used).length;
      return `${remaining}/${codes.length} remaining`;
    }
    case "product_key":
      return f.software || "";
    case "wifi_password":
      return f.ssid || "";
    case "payment_card":
      return f.cardholder || "";
    case "ssh_key":
      return f.key_type || f.key_name || "";
    default:
      return item.notes || "";
  }
}

/**
 * Extract the primary quick-copy secret for an entry, if any.
 */
export function getEntryPrimarySecret(item) {
  if (!item || !item.fields) return null;
  const f = item.fields;
  switch (item.category) {
    case "login":
      return f.password || null;
    case "api_key":
      return f.key_value || null;
    case "seed_phrase":
      return Array.isArray(f.words) && f.words.length > 0 ? f.words.join(" ") : null;
    case "recovery_code": {
      const codes = Array.isArray(f.codes) ? f.codes : [];
      const remaining = codes.filter(c => !c.used).map(c => c.code).join("\n");
      return remaining || null;
    }
    case "product_key":
      return f.key_value || null;
    case "wifi_password":
      return f.password || null;
    case "payment_card":
      return f.card_number || null;
    case "ssh_key":
      return f.private_key || null;
    default:
      return null;
  }
}

/**
 * Merge updated entry fields into existing entry fields without discarding
 * unknown JSON subfields that are not represented by the current UI.
 */
export function mergePreservedEntryFields(existingFields, updatedKnownFields) {
  const base =
    existingFields && typeof existingFields === "object" && !Array.isArray(existingFields)
      ? JSON.parse(JSON.stringify(existingFields))
      : {};
  return {
    ...base,
    ...updatedKnownFields
  };
}

/**
 * Extract any unknown top-level properties from an existing VaultEntry
 * so editing preserves unknown entry metadata.
 */
const KNOWN_ENTRY_KEYS = new Set([
  "id",
  "category",
  "title",
  "fields",
  "notes",
  "tags",
  "favorite",
  "hide_from_recent",
  "custom_category_id",
  "created_at",
  "modified_at",
  "accessed_at"
]);

export function extractUnknownTopLevelEntryFields(entry) {
  const extra = {};
  if (!entry || typeof entry !== "object") return extra;
  for (const [k, v] of Object.entries(entry)) {
    if (!KNOWN_ENTRY_KEYS.has(k)) {
      extra[k] = JSON.parse(JSON.stringify(v));
    }
  }
  return extra;
}

/**
 * Extract readable error message from Tauri IPC or JS errors safely.
 */
export function formatErrorMessage(err, fallback = "Operation failed") {
  if (!err) return fallback;
  if (typeof err === "string") return err;
  if (typeof err.message === "string" && err.message.trim()) return err.message;
  return fallback;
}
