// Toast notification component (safe DOM text rendering — no HTML injection)
export function showToast(message, type = "success", durationMs = 2400) {
  let container = document.getElementById("toast-container");
  if (!container) {
    container = document.createElement("div");
    container.id = "toast-container";
    document.body.appendChild(container);
  }

  const toast = document.createElement("div");
  const safeType = type === "error" ? "error" : "success";
  toast.className = `toast toast-${safeType}`;

  const iconWrap = document.createElement("span");
  iconWrap.style.cssText = "display:inline-flex; align-items:center; flex-shrink:0;";
  iconWrap.innerHTML = safeType === "success"
    ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`
    : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>`;

  const msgSpan = document.createElement("span");
  msgSpan.textContent = String(message ?? "");

  toast.appendChild(iconWrap);
  toast.appendChild(msgSpan);
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.animation = "toastOut 0.2s cubic-bezier(0.16, 1, 0.3, 1) forwards";
    setTimeout(() => {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 200);
  }, durationMs);
}

/**
 * Immediately remove all visible toast notifications (used on vault lock/wipe
 * so titles or category names are never left visible over the lock screen).
 */
export function clearAllToasts() {
  const container = document.getElementById("toast-container");
  if (container) {
    container.innerHTML = "";
  }
}
