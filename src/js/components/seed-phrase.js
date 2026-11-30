import { copySecret } from "../utils/tauri-bridge.js";
import { MASKED_FIELD_VALUE } from "../utils/privacy-shield.js";
import { showToast } from "./toast.js";

export function renderSeedPhrase({
  words = [],
  passphrase = null,
  derivationPath = null,
  shieldActive = false
}) {
  const container = document.createElement("div");
  container.className = "seed-phrase-container";

  let isRevealed = false;

  container.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center;">
      <span class="field-label"></span>
      <div style="display:flex; gap:6px;">
        <button class="btn btn-secondary btn-sm toggle-reveal-btn">Reveal Words</button>
        <button class="btn btn-secondary btn-sm copy-seed-btn">Copy All</button>
      </div>
    </div>
    <div class="seed-grid"></div>
  `;

  container.querySelector(".field-label").textContent = `Recovery Words (${words.length})`;

  let passValEl = null;
  if (passphrase) {
    const passCard = document.createElement("div");
    passCard.className = "field-card";
    passCard.style.marginTop = "6px";

    const passLabel = document.createElement("span");
    passLabel.className = "field-label";
    passLabel.textContent = "Optional Passphrase (13th / 25th word)";

    passValEl = document.createElement("div");
    passValEl.className = "field-value mono";
    passValEl.textContent = MASKED_FIELD_VALUE;

    passCard.appendChild(passLabel);
    passCard.appendChild(passValEl);
    container.appendChild(passCard);
  }

  let pathValEl = null;
  if (derivationPath) {
    const pathCard = document.createElement("div");
    pathCard.className = "field-card";
    pathCard.style.marginTop = "6px";

    const pathLabel = document.createElement("span");
    pathLabel.className = "field-label";
    pathLabel.textContent = "Derivation Path";

    pathValEl = document.createElement("div");
    pathValEl.className = "field-value mono";
    pathValEl.textContent = shieldActive ? MASKED_FIELD_VALUE : derivationPath;

    pathCard.appendChild(pathLabel);
    pathCard.appendChild(pathValEl);
    container.appendChild(pathCard);
  }

  const gridEl = container.querySelector(".seed-grid");
  const toggleBtn = container.querySelector(".toggle-reveal-btn");
  const copyBtn = container.querySelector(".copy-seed-btn");

  function renderGrid() {
    gridEl.innerHTML = "";
    words.forEach((w, idx) => {
      const pill = document.createElement("div");
      pill.className = "seed-word-pill";

      const numSpan = document.createElement("span");
      numSpan.className = "seed-word-num";
      numSpan.textContent = `${idx + 1}.`;

      const wordSpan = document.createElement("span");
      wordSpan.className = "seed-word-text";
      wordSpan.textContent = isRevealed ? String(w ?? "") : "••••••";

      pill.appendChild(numSpan);
      pill.appendChild(wordSpan);
      gridEl.appendChild(pill);
    });
    if (passValEl) {
      passValEl.textContent = isRevealed ? passphrase : MASKED_FIELD_VALUE;
    }
    if (pathValEl) {
      pathValEl.textContent = (isRevealed || !shieldActive) ? derivationPath : MASKED_FIELD_VALUE;
    }
  }

  renderGrid();

  toggleBtn.onclick = () => {
    isRevealed = !isRevealed;
    toggleBtn.textContent = isRevealed ? "Hide Words" : "Reveal Words";
    renderGrid();
  };

  copyBtn.onclick = async () => {
    await copySecret(words.join(" "), "Seed Phrase");
    showToast("Seed phrase copied to clipboard");
  };

  return container;
}
