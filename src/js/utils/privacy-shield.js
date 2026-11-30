export const MASKED_ENTRY_TITLE = "Private Entry";
export const MASKED_CATEGORY_NAME = "Private Category";
export const MASKED_VALUE = "••••••••";
export const MASKED_FIELD_VALUE = "••••••••••••••••";

export const PRIVACY_EYE_SVG = `
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
    <circle cx="12" cy="12" r="3"></circle>
  </svg>
`.trim();

export const PRIVACY_EYE_OFF_SVG = `
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path>
    <line x1="1" y1="1" x2="23" y2="23"></line>
  </svg>
`.trim();

export function maskEntryTitle(title, shieldEnabled) {
  if (shieldEnabled) return MASKED_ENTRY_TITLE;
  return title || "";
}

export function maskEntrySubtitle(subtitle, fallbackLabel, shieldEnabled) {
  if (shieldEnabled) return fallbackLabel || "Protected";
  return subtitle || fallbackLabel || "";
}

export function maskCategoryName(name, shieldEnabled) {
  if (shieldEnabled) return MASKED_CATEGORY_NAME;
  return name || "";
}

export function maskSearchHeading(query, shieldEnabled) {
  if (shieldEnabled) return "Search Results";
  return `Search Results (${query})`;
}

export function maskCopyToast(title, shieldEnabled) {
  if (shieldEnabled) return "Secret copied to clipboard";
  return `Copied secret for ${title}`;
}

export function filterRecentEntries(entries) {
  if (!Array.isArray(entries)) return [];
  return entries.filter((entry) => !(entry && entry.hide_from_recent));
}

export function applyPrivacyToggleButtonState(btn, shieldEnabled) {
  if (!btn) return;
  const label = shieldEnabled
    ? "Privacy Shield active (click to reveal)"
    : "Enable Privacy Shield";
  btn.innerHTML = shieldEnabled ? PRIVACY_EYE_OFF_SVG : PRIVACY_EYE_SVG;
  btn.classList.toggle("active-toggle", !!shieldEnabled);
  btn.classList.toggle("privacy-shield-active", !!shieldEnabled);
  btn.setAttribute("aria-pressed", String(!!shieldEnabled));
  btn.setAttribute("aria-label", label);
  btn.dataset.tooltip = label;
}

/**
 * Coordinates global Privacy Shield state, focus-loss auto-enable,
 * lock/unlock transitions, and immediate UI subscriber notifications.
 */
export function createPrivacyShieldController({
  windowObj = typeof window !== "undefined" ? window : null,
  documentObj = typeof document !== "undefined" ? document : null,
  nowFn = () => Date.now(),
  blurDebounceMs = 100
} = {}) {
  let enabled = false;
  let autoEnableOnBlur = false;
  let startEnabled = false;
  let isUnlocked = false;
  let lastFocusLossAt = 0;
  const listeners = new Set();

  function notify() {
    for (const listener of Array.from(listeners)) {
      try {
        listener(enabled);
      } catch (err) {
        console.error("[PrivacyShield] Listener error:", err);
      }
    }
  }

  function setEnabled(nextVal) {
    const normalized = Boolean(nextVal);
    if (enabled === normalized) return false;
    enabled = normalized;
    notify();
    return true;
  }

  function toggle() {
    setEnabled(!enabled);
    return enabled;
  }

  function syncSettings(settings) {
    if (!settings || typeof settings !== "object") return;
    autoEnableOnBlur = Boolean(settings.privacy_auto_enable_on_blur);
    startEnabled = Boolean(settings.privacy_start_enabled);
  }

  function onUnlocked(settings) {
    isUnlocked = true;
    syncSettings(settings);
    const shouldStartShielded = Boolean(startEnabled);
    if (enabled !== shouldStartShielded) {
      enabled = shouldStartShielded;
    }
    notify();
  }

  function onLocked() {
    isUnlocked = false;
    // Always re-arm shield to default/start state while locked
    enabled = false;
    notify();
  }

  function handleFocusLoss() {
    if (!isUnlocked || !autoEnableOnBlur) return;
    const now = nowFn();
    if (now - lastFocusLossAt < blurDebounceMs) return;
    lastFocusLossAt = now;
    // Only enable on focus loss; NEVER auto-disable on focus regain.
    if (!enabled) {
      setEnabled(true);
    }
  }

  const onBlur = () => handleFocusLoss();
  const onVisibilityChange = () => {
    if (documentObj && documentObj.hidden) {
      handleFocusLoss();
    }
  };

  if (windowObj && typeof windowObj.addEventListener === "function") {
    windowObj.addEventListener("blur", onBlur);
  }
  if (documentObj && typeof documentObj.addEventListener === "function") {
    documentObj.addEventListener("visibilitychange", onVisibilityChange);
  }

  function destroy() {
    if (windowObj && typeof windowObj.removeEventListener === "function") {
      windowObj.removeEventListener("blur", onBlur);
    }
    if (documentObj && typeof documentObj.removeEventListener === "function") {
      documentObj.removeEventListener("visibilitychange", onVisibilityChange);
    }
    listeners.clear();
  }

  return {
    isEnabled: () => enabled,
    getSettings: () => ({
      autoEnableOnBlur,
      startEnabled,
      isUnlocked
    }),
    setEnabled,
    toggle,
    syncSettings,
    onUnlocked,
    onLocked,
    subscribe(fn) {
      if (typeof fn !== "function") return () => {};
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    destroy
  };
}
