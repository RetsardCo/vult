import { copySecret } from "../utils/tauri-bridge.js";
import { MASKED_VALUE } from "../utils/privacy-shield.js";
import { showToast } from "./toast.js";

export function renderCodeList({
  codes = [],
  entryId,
  maskedByDefault = false,
  onToggleCode = null
}) {
  const container = document.createElement("div");
  container.className = "backup-codes-container";

  let isRevealed = !maskedByDefault;
  const total = codes.length;

  container.innerHTML = `
    <div class="backup-codes-stats">
      <span class="badge badge-accent"></span>
      <div style="display:flex; gap:6px; align-items:center;">
        ${maskedByDefault ? `<button type="button" class="btn btn-secondary btn-sm toggle-codes-reveal-btn">Reveal Codes</button>` : ""}
        <button class="btn btn-secondary btn-sm copy-all-btn">Copy Remaining</button>
      </div>
    </div>
    <div class="backup-codes-list"></div>
  `;

  const statsBadge = container.querySelector(".backup-codes-stats .badge");
  const listEl = container.querySelector(".backup-codes-list");
  const copyAllBtn = container.querySelector(".copy-all-btn");
  const revealBtn = container.querySelector(".toggle-codes-reveal-btn");
  const codeSpans = [];

  const updateRemainingBadge = () => {
    const curRemaining = codes.filter(c => !c.used).length;
    statsBadge.textContent = `${curRemaining} / ${total} remaining`;
  };
  updateRemainingBadge();

  if (revealBtn) {
    revealBtn.onclick = () => {
      isRevealed = !isRevealed;
      revealBtn.textContent = isRevealed ? "Hide Codes" : "Reveal Codes";
      codeSpans.forEach((span, idx) => {
        span.textContent = isRevealed ? (codes[idx]?.code ?? "") : MASKED_VALUE;
      });
    };
  }

  copyAllBtn.onclick = async () => {
    const unused = codes.filter(c => !c.used);
    const activeCodes = unused.map(c => c.code).join("\n");
    if (!activeCodes) {
      showToast("No unused codes remaining", "error");
      return;
    }
    await copySecret(activeCodes, "Backup Codes");
    showToast(`Copied ${unused.length} backup codes`);
  };

  codes.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = `backup-code-item ${item.used ? "used" : ""}`;

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "code-checkbox";
    checkbox.checked = !!item.used;
    checkbox.title = "Mark as used";

    const codeSpan = document.createElement("span");
    codeSpan.className = "code-text";
    codeSpan.textContent = isRevealed ? (item.code ?? "") : MASKED_VALUE;
    codeSpans.push(codeSpan);

    const copySingleBtn = document.createElement("button");
    copySingleBtn.className = "btn-icon copy-single-btn";
    copySingleBtn.title = "Copy code";
    copySingleBtn.innerHTML = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
      </svg>
    `;

    row.appendChild(checkbox);
    row.appendChild(codeSpan);
    row.appendChild(copySingleBtn);

    checkbox.onchange = async (e) => {
      const isUsed = e.target.checked;
      item.used = isUsed;
      row.classList.toggle("used", isUsed);
      updateRemainingBadge();
      if (onToggleCode) {
        try {
          await onToggleCode(entryId, index, isUsed);
        } catch (_) {
          // Revert UI if persistence failed or rolled back
          item.used = !isUsed;
          checkbox.checked = !isUsed;
          row.classList.toggle("used", !isUsed);
          updateRemainingBadge();
        }
      }
    };

    copySingleBtn.onclick = async () => {
      await copySecret(item.code, "Backup Code");
      showToast("Backup code copied");
    };

    listEl.appendChild(row);
  });

  return container;
}
