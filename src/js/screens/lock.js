import { invokeCommand } from "../utils/tauri-bridge.js";
import { showToast } from "../components/toast.js";

// Reusable inline SVG icons for crisp cross-platform rendering
const SVG_ICONS = {
  eye: `<svg class="eye-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>`,
  eyeOff: `<svg class="eye-off-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>`,
  clear: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`,
  backspace: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z"></path><line x1="18" y1="9" x2="12" y2="15"></line><line x1="12" y1="9" x2="18" y2="15"></line></svg>`,
  edit: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>`
};

function wirePasswordToggle(toggleBtn, pwdInput) {
  if (!toggleBtn || !pwdInput) return;
  toggleBtn.innerHTML = `${SVG_ICONS.eye}${SVG_ICONS.eyeOff}`;
  const eyeIcon = toggleBtn.querySelector(".eye-icon");
  const eyeOffIcon = toggleBtn.querySelector(".eye-off-icon");
  if (eyeOffIcon) eyeOffIcon.style.display = "none";

  toggleBtn.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const isPassword = pwdInput.type === "password";
    pwdInput.type = isPassword ? "text" : "password";
    if (eyeIcon && eyeOffIcon) {
      eyeIcon.style.display = isPassword ? "none" : "block";
      eyeOffIcon.style.display = isPassword ? "block" : "none";
    }
    toggleBtn.setAttribute("aria-label", isPassword ? "Hide password" : "Show password");
  };
}

export function initLockScreen({ onUnlocked }) {
  const container = document.getElementById("screen-lock");
  let vaultExists = false;
  let activeSettings = null;
  let enteredPin = "";
  let currentStage = 1;
  let lockoutTimer = null;
  let lockoutSecondsRemaining = 0;
  let pinInactivityTimer = null;
  const PIN_INACTIVITY_MS = 60 * 1000; // 60 seconds strict discard policy

  function resetPinInactivityTimer() {
    if (pinInactivityTimer) {
      clearTimeout(pinInactivityTimer);
      pinInactivityTimer = null;
    }
    if (enteredPin.length > 0) {
      pinInactivityTimer = setTimeout(() => {
        handlePinInactivityExpired();
      }, PIN_INACTIVITY_MS);
    }
  }

  function clearPinInactivityTimer() {
    if (pinInactivityTimer) {
      clearTimeout(pinInactivityTimer);
      pinInactivityTimer = null;
    }
  }

  function clearTransientPinState() {
    enteredPin = "";
    clearPinInactivityTimer();
  }

  async function checkStatus() {
    try {
      vaultExists = await invokeCommand("check_vault_exists");
      if (vaultExists) {
        activeSettings = await invokeCommand("get_auth_settings");
        renderUnlockView(activeSettings);
      } else {
        renderSetupView();
      }
    } catch (e) {
      console.error("Failed to check vault status:", e);
      renderSetupView();
    }
  }

  function renderSetupView() {
    window.onkeydown = null;
    clearTransientPinState();

    const isAndroid = /android/i.test(navigator.userAgent);
    const isMobile = isAndroid || window.innerWidth < 600;
    container.classList.toggle("is-mobile", isMobile);
    container.classList.toggle("is-desktop", !isMobile);

    container.innerHTML = `
      <div class="auth-container">
        <div class="auth-header">
          <div class="auth-logo">
            <img src="assets/logo.png" alt="Vult Logo" class="auth-logo-img">
          </div>
          <div class="auth-title">Vult</div>
          <div class="auth-subtitle">Create Your Secure Vault</div>
        </div>

        <div class="setup-wizard">
          <div class="form-group">
            <label class="form-label">Authentication Mode</label>
            <div class="auth-mode-selector">
              <div class="auth-mode-option selected" data-mode="pin_and_password">PIN + Password</div>
              <div class="auth-mode-option" data-mode="password_only">Password Only</div>
              <div class="auth-mode-option" data-mode="pin_only">PIN Only</div>
            </div>
          </div>

          <div class="form-group" id="setup-pin-group">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <label class="form-label" for="setup-pin" style="margin-bottom:0;">Create PIN (4-8 digits)</label>
              <span id="setup-pin-count" class="setup-pin-count">0 digits</span>
            </div>
            <div class="password-input-group" style="margin-top:4px;">
              <input type="password" id="setup-pin" class="input-text input-mono" placeholder="e.g. 1234" maxlength="8" pattern="[0-9]*" inputmode="numeric" autocomplete="off">
              <button class="password-toggle-btn" id="setup-pin-toggle" type="button" aria-label="Show PIN" data-tooltip="Show / Hide PIN"></button>
            </div>
          </div>

          <div class="form-group" id="setup-pin-confirm-group">
            <label class="form-label" for="setup-pin-confirm">Confirm PIN</label>
            <div class="password-input-group">
              <input type="password" id="setup-pin-confirm" class="input-text input-mono" placeholder="Re-enter PIN" maxlength="8" pattern="[0-9]*" inputmode="numeric" autocomplete="off">
              <button class="password-toggle-btn" id="setup-pin-confirm-toggle" type="button" aria-label="Show Confirm PIN" data-tooltip="Show / Hide PIN"></button>
            </div>
          </div>

          <div class="form-group" id="setup-password-group">
            <label class="form-label" for="setup-password">Master Password</label>
            <div class="password-input-group">
              <input type="password" id="setup-password" class="input-text" placeholder="Enter strong password">
              <button class="password-toggle-btn" id="setup-password-toggle" type="button" aria-label="Toggle password visibility" data-tooltip="Show / Hide Password"></button>
            </div>
          </div>

          <div class="form-group" id="setup-confirm-group">
            <label class="form-label" for="setup-password-confirm">Confirm Master Password</label>
            <input type="password" id="setup-password-confirm" class="input-text" placeholder="Confirm password">
          </div>

          <div class="auth-error" id="setup-error" role="alert"></div>

          <button id="setup-submit-btn" class="btn btn-primary btn-unlock-cta" type="button" style="margin-top:12px;">
            Create Vault & Unlock
          </button>
        </div>
      </div>
    `;

    let selectedMode = "pin_and_password";
    const modeOptions = container.querySelectorAll(".auth-mode-option");
    const pinGroup = container.querySelector("#setup-pin-group");
    const pinConfirmGroup = container.querySelector("#setup-pin-confirm-group");
    const pwdGroup = container.querySelector("#setup-password-group");
    const confGroup = container.querySelector("#setup-confirm-group");
    const errorEl = container.querySelector("#setup-error");
    const submitBtn = container.querySelector("#setup-submit-btn");
    const pinInput = container.querySelector("#setup-pin");
    const pinConfirmInput = container.querySelector("#setup-pin-confirm");
    const pinCountEl = container.querySelector("#setup-pin-count");

    modeOptions.forEach(opt => {
      opt.onclick = () => {
        modeOptions.forEach(o => o.classList.remove("selected"));
        opt.classList.add("selected");
        selectedMode = opt.dataset.mode;
        if (selectedMode === "pin_only") {
          pinGroup.style.display = "block";
          pinConfirmGroup.style.display = "block";
          pwdGroup.style.display = "none";
          confGroup.style.display = "none";
        } else if (selectedMode === "password_only") {
          pinGroup.style.display = "none";
          pinConfirmGroup.style.display = "none";
          pwdGroup.style.display = "block";
          confGroup.style.display = "block";
        } else {
          pinGroup.style.display = "block";
          pinConfirmGroup.style.display = "block";
          pwdGroup.style.display = "block";
          confGroup.style.display = "block";
        }
      };
    });

    wirePasswordToggle(container.querySelector("#setup-pin-toggle"), pinInput);
    wirePasswordToggle(container.querySelector("#setup-pin-confirm-toggle"), pinConfirmInput);
    wirePasswordToggle(container.querySelector("#setup-password-toggle"), container.querySelector("#setup-password"));

    if (pinInput) {
      pinInput.addEventListener("input", () => {
        pinInput.value = pinInput.value.replace(/\D/g, "");
        if (pinCountEl) {
          const n = pinInput.value.length;
          pinCountEl.textContent = `${n} ${n === 1 ? "digit" : "digits"}`;
        }
        errorEl.textContent = "";
      });
    }
    if (pinConfirmInput) {
      pinConfirmInput.addEventListener("input", () => {
        pinConfirmInput.value = pinConfirmInput.value.replace(/\D/g, "");
        errorEl.textContent = "";
      });
    }

    submitBtn.onclick = async () => {
      errorEl.textContent = "";
      const pinVal = pinInput?.value.trim() || "";
      const pinConfirmVal = pinConfirmInput?.value.trim() || "";
      const pwdVal = container.querySelector("#setup-password")?.value || "";
      const confVal = container.querySelector("#setup-password-confirm")?.value || "";

      if (selectedMode !== "password_only") {
        if (!pinVal || pinVal.length < 4 || pinVal.length > 8 || !/^\d+$/.test(pinVal)) {
          errorEl.textContent = "PIN must be between 4 and 8 numeric digits.";
          return;
        }
        if (pinVal !== pinConfirmVal) {
          errorEl.textContent = "PINs do not match.";
          return;
        }
      }

      if (selectedMode !== "pin_only") {
        if (!pwdVal || pwdVal.length < 6) {
          errorEl.textContent = "Master password must be at least 6 characters.";
          return;
        }
        if (pwdVal !== confVal) {
          errorEl.textContent = "Passwords do not match.";
          return;
        }
      }

      try {
        submitBtn.disabled = true;
        submitBtn.textContent = "Initializing Encryption...";
        await invokeCommand("setup_vault", {
          pin: selectedMode === "password_only" ? null : pinVal,
          password: selectedMode === "pin_only" ? pinVal : pwdVal,
          authMode: selectedMode
        });
        showToast("Vault successfully created!");
        onUnlocked();
      } catch (err) {
        errorEl.textContent = typeof err === "string" ? err : err.message || "Failed to create vault";
        submitBtn.disabled = false;
        submitBtn.textContent = "Create Vault & Unlock";
      }
    };
  }

  function renderUnlockView(settings) {
    const isAndroid = /android/i.test(navigator.userAgent);
    const isMobile = isAndroid || window.innerWidth < 600;

    container.classList.toggle("is-mobile", isMobile);
    container.classList.toggle("is-desktop", !isMobile);

    const hasPin = settings.auth_mode !== "password_only";
    const hasPassword = settings.auth_mode !== "pin_only";
    const isTwoStage = isMobile && hasPin && hasPassword;
    const hasWinHello = settings.windows_hello_enabled && !isAndroid;
    const pinLength = settings.pin_length && settings.pin_length >= 4 && settings.pin_length <= 8
      ? settings.pin_length
      : 4;

    clearTransientPinState();
    currentStage = 1;

    // Build Unlock Screen DOM
    container.innerHTML = `
      <div class="auth-container">
        <div class="auth-header">
          <div class="auth-logo">
            <img src="assets/logo.png" alt="Vult Logo" class="auth-logo-img">
          </div>
          <div class="auth-title">Vult</div>
          <div class="auth-subtitle" id="auth-subtitle">
            ${isTwoStage ? "Dual-Factor Vault Protection" : "Enter credentials to unlock"}
          </div>
        </div>

        <div id="unlock-card" class="unlock-card">
          ${isTwoStage ? `
            <!-- STAGE 1: DEDICATED COMPACT PIN KEYPAD -->
            <div id="unlock-stage-1" class="unlock-stage">
              <div class="pin-wrapper">
                <div class="pin-label">PIN Code</div>
                <div class="pin-dots">
                  ${Array.from({ length: pinLength }, (_, i) => `
                    <div class="pin-dot" id="dot-${i}"></div>
                  `).join("")}
                </div>

                <div class="pin-keypad">
                  ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `
                    <button type="button" class="pin-key" data-key="${n}" aria-label="${n}">${n}</button>
                  `).join("")}
                  <button type="button" class="pin-key ghost" data-key="clear" aria-label="Clear PIN" data-tooltip="Clear PIN">
                    ${SVG_ICONS.clear}
                  </button>
                  <button type="button" class="pin-key" data-key="0" aria-label="0">0</button>
                  <button type="button" class="pin-key ghost" data-key="backspace" aria-label="Delete last digit" data-tooltip="Delete last digit">
                    ${SVG_ICONS.backspace}
                  </button>
                </div>
              </div>

              <div class="auth-stage-footer">
                <div class="auth-error" id="stage1-error" role="alert"></div>

                <div class="stage-advance-wrapper" id="stage1-advance-wrapper">
                  <button type="button" class="btn btn-primary btn-unlock-cta is-disabled" id="stage1-advance-btn" aria-label="Continue to password" aria-disabled="true">
                    <span>Continue to Password</span>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin-left: 6px;"><polyline points="9 18 15 12 9 6"></polyline></svg>
                  </button>
                </div>
              </div>
            </div>

            <!-- STAGE 2: MASTER PASSWORD VERIFICATION -->
            <div id="unlock-stage-2" class="unlock-stage" style="display:none;">
              <div class="stage2-card">
                <div class="pin-summary-badge" id="pin-summary-badge" role="button" tabindex="0" title="Tap to edit PIN" aria-label="Entered PIN. Tap to edit.">
                  <div class="pin-summary-left">
                    <span class="pin-summary-label">PIN</span>
                    <div class="pin-summary-dots" id="pin-summary-dots">
                      ${Array.from({ length: pinLength }, () => `<span class="pin-summary-dot"></span>`).join("")}
                    </div>
                  </div>
                  <button type="button" class="btn-pin-edit" id="btn-pin-edit" aria-label="Edit PIN">
                    ${SVG_ICONS.edit}
                    <span>Edit</span>
                  </button>
                </div>

                <div class="form-group stage2-form-group">
                  <label class="form-label" for="unlock-password">Master Password</label>
                  <div class="password-input-group">
                    <input type="password" id="unlock-password" class="input-text" placeholder="Enter master password" autocomplete="current-password">
                    <button class="password-toggle-btn" type="button" aria-label="Toggle password visibility" data-tooltip="Show / Hide Password"></button>
                  </div>
                </div>

                <div class="auth-error" id="unlock-error" role="alert"></div>

                <div class="auth-actions stage2-actions">
                  <button id="unlock-submit-btn" class="btn btn-primary btn-unlock-cta" type="button">
                    Unlock Vault
                  </button>
                </div>
              </div>
            </div>
          ` : `
            <!-- UNIFIED VIEW (DESKTOP OR SINGLE-CREDENTIAL MODE) -->
            <div class="auth-stage-main">
              ${hasPin ? `
                <div class="pin-wrapper">
                  <div class="pin-label">PIN Code</div>
                  <div class="pin-dots">
                    ${Array.from({ length: pinLength }, (_, i) => `
                      <div class="pin-dot" id="dot-${i}"></div>
                    `).join("")}
                  </div>

                  <div class="pin-keypad">
                    ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `
                      <button type="button" class="pin-key" data-key="${n}" aria-label="${n}">${n}</button>
                    `).join("")}
                    <button type="button" class="pin-key ghost" data-key="clear" aria-label="Clear PIN" data-tooltip="Clear PIN">
                      ${SVG_ICONS.clear}
                    </button>
                    <button type="button" class="pin-key" data-key="0" aria-label="0">0</button>
                    <button type="button" class="pin-key ghost" data-key="backspace" aria-label="Delete last digit" data-tooltip="Delete last digit">
                      ${SVG_ICONS.backspace}
                    </button>
                  </div>
                </div>
              ` : ""}

              ${hasPassword ? `
                <div class="form-group stage2-form-group">
                  <label class="form-label" for="unlock-password">Master Password</label>
                  <div class="password-input-group">
                    <input type="password" id="unlock-password" class="input-text" placeholder="Enter master password" autocomplete="current-password">
                    <button class="password-toggle-btn" type="button" aria-label="Toggle password visibility" data-tooltip="Show / Hide Password"></button>
                  </div>
                </div>
              ` : ""}
            </div>

            <div class="auth-stage-footer">
              <div class="auth-error" id="unlock-error" role="alert"></div>

              <div class="auth-actions">
                <button id="unlock-submit-btn" class="btn btn-primary btn-unlock-cta" type="button">
                  Unlock Vault
                </button>

                ${hasWinHello ? `
                  <div class="auth-divider">or</div>
                  <button id="win-hello-btn" type="button" class="btn btn-win-hello" data-tooltip="Unlock using Windows biometric or OS credentials">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M0 0h11v11H0zM13 0h11v11H13zM0 13h11v11H0zM13 13h11v11H13z"/>
                    </svg>
                    Unlock with Windows Hello
                  </button>
                ` : ""}
              </div>
            </div>
          `}
        </div>
      </div>
    `;

    const unlockCard = container.querySelector("#unlock-card");
    const stage1El = container.querySelector("#unlock-stage-1");
    const stage2El = container.querySelector("#unlock-stage-2");
    const submitBtn = container.querySelector("#unlock-submit-btn");
    const pwdInput = container.querySelector("#unlock-password");
    const toggleBtn = container.querySelector(".password-toggle-btn");
    const winHelloBtn = container.querySelector("#win-hello-btn");
    const pinSummaryBadge = container.querySelector("#pin-summary-badge");
    const btnPinEdit = container.querySelector("#btn-pin-edit");

    const advanceWrapper = container.querySelector("#stage1-advance-wrapper");
    const advanceBtn = container.querySelector("#stage1-advance-btn");

    if (toggleBtn && pwdInput) {
      wirePasswordToggle(toggleBtn, pwdInput);
    }

    function clearErrors() {
      container.querySelectorAll(".auth-error").forEach(el => {
        el.textContent = "";
      });
    }

    function getActiveErrorElement() {
      if (isTwoStage) {
        if (currentStage === 2) {
          return container.querySelector("#unlock-error") || container.querySelector(".auth-error");
        } else {
          return container.querySelector("#stage1-error") || container.querySelector(".auth-error");
        }
      }
      return container.querySelector("#unlock-error") || container.querySelector(".auth-error");
    }

    function updateDots() {
      for (let i = 0; i < pinLength; i++) {
        const dot = container.querySelector(`#dot-${i}`);
        if (dot) {
          if (i < enteredPin.length) {
            dot.classList.add("filled");
          } else {
            dot.classList.remove("filled");
          }
        }
      }
    }

    function updateAdvanceButton() {
      if (advanceBtn) {
        const isComplete = enteredPin.length === pinLength;
        advanceBtn.classList.toggle("is-disabled", !isComplete);
        advanceBtn.setAttribute("aria-disabled", String(!isComplete));
      }
    }

    function updateSummaryDots() {
      const summaryDotsContainer = container.querySelector("#pin-summary-dots");
      if (summaryDotsContainer) {
        summaryDotsContainer.innerHTML = Array.from(
          { length: enteredPin.length || pinLength },
          () => `<span class="pin-summary-dot"></span>`
        ).join("");
      }
    }

    function goToStage(stageNum) {
      currentStage = stageNum;
      clearErrors();
      if (stageNum === 2) {
        if (stage1El) stage1El.style.display = "none";
        if (stage2El) {
          stage2El.style.display = "flex";
          updateSummaryDots();
        }
        setTimeout(() => {
          if (pwdInput && !pwdInput.disabled) {
            pwdInput.focus();
          }
          if (unlockCard) {
            unlockCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
          }
        }, 80);
      } else {
        if (stage2El) stage2El.style.display = "none";
        if (stage1El) {
          stage1El.style.display = "flex";
          updateDots();
          updateAdvanceButton();
        }
        if (pwdInput) {
          pwdInput.blur();
        }
        container.classList.remove("keyboard-open");
      }
      resetPinInactivityTimer();
    }

    // Keyboard-aware listeners for Stage 2 password input
    if (pwdInput) {
      pwdInput.addEventListener("focus", () => {
        if (currentStage === 2) {
          container.classList.add("keyboard-open");
        }
      });
      pwdInput.addEventListener("blur", () => {
        container.classList.remove("keyboard-open");
      });
    }

    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", () => {
        if (currentStage === 2) {
          const isKeyboard = window.visualViewport.height < window.innerHeight * 0.75;
          container.classList.toggle("keyboard-open", isKeyboard);
        }
      });
    }

    // Edit PIN handlers
    if (pinSummaryBadge) {
      pinSummaryBadge.onclick = () => goToStage(1);
    }
    if (btnPinEdit) {
      btnPinEdit.onclick = (e) => {
        e.stopPropagation();
        goToStage(1);
      };
    }
    if (advanceBtn) {
      advanceBtn.onclick = () => {
        if (lockoutSecondsRemaining > 0) return;
        if (enteredPin.length === pinLength) {
          clearErrors();
          goToStage(2);
        } else {
          handleAuthFailure("Please enter your complete PIN.");
        }
      };
    }

    // Keypad button listeners
    container.querySelectorAll(".pin-key").forEach(btn => {
      btn.onclick = () => {
        if (lockoutSecondsRemaining > 0) return;
        const key = btn.dataset.key;

        // Subtle tactile touch feedback on mobile
        if (window.navigator?.vibrate) {
          try { window.navigator.vibrate(12); } catch (_) {}
        }

        clearErrors();

        if (key === "clear") {
          enteredPin = "";
          updateDots();
          updateAdvanceButton();
          resetPinInactivityTimer();
        } else if (key === "backspace") {
          enteredPin = enteredPin.slice(0, -1);
          updateDots();
          updateAdvanceButton();
          resetPinInactivityTimer();
        } else if (enteredPin.length < pinLength) {
          enteredPin += key;
          updateDots();
          updateAdvanceButton();
          resetPinInactivityTimer();

          // Single-stage auto-unlock when no password is required
          if (!hasPassword && enteredPin.length === pinLength) {
            triggerUnlock();
          } else if (!isTwoStage && hasPassword && enteredPin.length === pinLength) {
            setTimeout(() => {
              if (pwdInput && !pwdInput.disabled) pwdInput.focus();
            }, 80);
          }
        } else if (enteredPin.length === pinLength) {
          // If already full, replace the last digit
          enteredPin = enteredPin.slice(0, -1) + key;
          updateDots();
          updateAdvanceButton();
          resetPinInactivityTimer();
          if (!hasPassword) {
            triggerUnlock();
          } else if (!isTwoStage) {
            setTimeout(() => {
              if (pwdInput && !pwdInput.disabled) pwdInput.focus();
            }, 80);
          }
        }

      };
    });

    // Keyboard support for desktop / hardware keyboards
    window.onkeydown = (e) => {
      if (!container.classList.contains("active")) return;
      if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) {
        if (e.target.id === "unlock-password" && e.key === "Enter") {
          triggerUnlock();
        }
        return;
      }
      if (lockoutSecondsRemaining > 0) return;

      if (hasPin && /^[0-9]$/.test(e.key)) {
        clearErrors();
        if (enteredPin.length < pinLength) {
          enteredPin += e.key;
          updateDots();
          updateAdvanceButton();
          resetPinInactivityTimer();
          if (!hasPassword && enteredPin.length === pinLength) {
            triggerUnlock();
          } else if (!isTwoStage && hasPassword && enteredPin.length === pinLength) {
            setTimeout(() => {
              if (pwdInput && !pwdInput.disabled) pwdInput.focus();
            }, 80);
          }
        } else if (enteredPin.length === pinLength) {
          enteredPin = enteredPin.slice(0, -1) + e.key;
          updateDots();
          updateAdvanceButton();
          resetPinInactivityTimer();
          if (!hasPassword) {
            triggerUnlock();
          } else if (!isTwoStage) {
            setTimeout(() => {
              if (pwdInput && !pwdInput.disabled) pwdInput.focus();
            }, 80);
          }
        }
      } else if (hasPin && e.key === "Backspace") {
        clearErrors();
        enteredPin = enteredPin.slice(0, -1);
        updateDots();
        updateAdvanceButton();
        resetPinInactivityTimer();
      } else if (e.key === "Enter") {
        if (isTwoStage && currentStage === 1) {
          if (enteredPin.length === pinLength) {
            clearErrors();
            goToStage(2);
          } else {
            handleAuthFailure("Please enter your complete PIN.");
          }
        } else {
          triggerUnlock();
        }
      }
    };

    // Auto-focus password on startup if password-only mode
    if (!hasPin && hasPassword) {
      setTimeout(() => {
        if (pwdInput && !pwdInput.disabled) pwdInput.focus();
      }, 100);
    }

    // User activity listeners on lock container to refresh 60s PIN timer
    const onActivity = () => {
      if (enteredPin.length > 0) {
        resetPinInactivityTimer();
      }
    };
    container.addEventListener("touchstart", onActivity, { passive: true });
    container.addEventListener("mousedown", onActivity, { passive: true });
    container.addEventListener("input", onActivity, { passive: true });

    // Lockout countdown timer
    function startLockoutCountdown(seconds) {
      lockoutSecondsRemaining = seconds;

      // Multi-sensory feedback on lockout engagement
      const card = container.querySelector("#unlock-card");
      if (card) {
        card.classList.remove("shake");
        void card.offsetWidth; // re-flow
        card.classList.add("shake");
      }
      if (window.navigator?.vibrate) {
        try { window.navigator.vibrate([40, 60, 40]); } catch (_) {}
      }

      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = `Locked (${seconds}s)`;
      }
      if (pwdInput) {
        pwdInput.value = "";
        pwdInput.disabled = true;
      }
      container.querySelectorAll(".pin-key").forEach(k => k.classList.add("locked"));

      const err = getActiveErrorElement();
      if (err) {
        err.textContent = `Too many failed attempts. Please wait ${seconds}s.`;
      }

      if (lockoutTimer) clearInterval(lockoutTimer);
      lockoutTimer = setInterval(() => {
        lockoutSecondsRemaining--;
        if (lockoutSecondsRemaining <= 0) {
          clearInterval(lockoutTimer);
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = "Unlock Vault";
          }
          if (pwdInput) {
            pwdInput.disabled = false;
            if (currentStage === 2 || !isTwoStage) {
              pwdInput.focus();
            }
          }
          container.querySelectorAll(".pin-key").forEach(k => k.classList.remove("locked"));
          const activeErr = getActiveErrorElement();
          if (activeErr) activeErr.textContent = "Lockout ended. You may try again.";
        } else {
          const activeErr = getActiveErrorElement();
          if (activeErr) activeErr.textContent = `Too many failed attempts. Please wait ${lockoutSecondsRemaining}s.`;
          if (submitBtn) submitBtn.textContent = `Locked (${lockoutSecondsRemaining}s)`;
        }
      }, 1000);
    }

    function handleAuthFailure(errMsg) {
      // Retain PIN in transient RAM per approved policy
      const card = container.querySelector("#unlock-card");
      if (card) {
        card.classList.remove("shake");
        void card.offsetWidth; // re-flow
        card.classList.add("shake");
      }

      // Haptic error vibration
      if (window.navigator?.vibrate) {
        try { window.navigator.vibrate([40, 60, 40]); } catch (_) {}
      }

      // Display validation error on the active stage
      const err = getActiveErrorElement();
      if (err) {
        err.textContent = errMsg;
      }

      // If in Stage 2, clear password field and refocus for re-entry
      if (pwdInput && !pwdInput.disabled) {
        pwdInput.value = "";
        pwdInput.focus();
      }

      if (submitBtn && lockoutSecondsRemaining <= 0) {
        submitBtn.disabled = false;
        submitBtn.textContent = "Unlock Vault";
      }

      // Reset inactivity timer for the retained PIN
      resetPinInactivityTimer();
    }

    function sanitizeAuthError(err) {
      const raw = typeof err === "string" ? err : err?.message || "";
      if (raw.includes("Too many failed attempts") || raw.includes("Wait")) {
        return raw;
      }
      if (raw.includes("PIN is required") || raw.includes("complete PIN")) {
        return "Please enter your complete PIN.";
      }
      if (raw.includes("Master Password")) {
        return "Please enter your Master Password.";
      }
      if (raw.includes("Cryptographic error") || raw.includes("TamperedOrInvalidKey") || raw.includes("Decryption failed") || raw.includes("invalid key") || raw.includes("Invalid credentials")) {
        return "Invalid credentials. Please check your PIN and Master Password.";
      }
      return raw || "Invalid credentials. Please try again.";
    }

    async function triggerUnlock() {
      if (lockoutSecondsRemaining > 0) return;
      const err = container.querySelector("#unlock-error") || container.querySelector("#stage1-error");
      if (err) err.textContent = "";

      const pin = hasPin ? enteredPin : null;
      const pwd = hasPassword ? (pwdInput?.value || "") : "";

      if (hasPin && (!pin || pin.length < pinLength)) {
        if (isTwoStage && currentStage === 2) {
          goToStage(1);
        }
        handleAuthFailure("Please enter your complete PIN.");
        return;
      }
      if (hasPassword && !pwd) {
        handleAuthFailure("Please enter your Master Password.");
        return;
      }

      try {
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = "Decrypting...";
        }

        const ok = await invokeCommand("unlock_vault", {
          pin,
          password: hasPassword ? pwd : pin
        });

        if (ok) {
          // Zeroize transient PIN on successful unlock
          clearTransientPinState();
          showToast("Vault unlocked");
          onUnlocked();
        } else {
          handleAuthFailure("Invalid credentials. Please check your PIN and Master Password.");
        }
      } catch (e) {
        const rawMsg = typeof e === "string" ? e : e.message || "Decryption failed";
        if (rawMsg.includes("Too many failed attempts") || rawMsg.includes("Wait")) {
          const match = rawMsg.match(/(\d+)\s*s/);
          startLockoutCountdown(match ? parseInt(match[1]) : 10);
        } else {
          handleAuthFailure(sanitizeAuthError(rawMsg));
        }
      }
    }

    if (submitBtn) {
      submitBtn.onclick = triggerUnlock;
    }

    if (winHelloBtn) {
      winHelloBtn.onclick = async () => {
        try {
          const err = container.querySelector("#unlock-error");
          if (err) err.textContent = "";
          const ok = await invokeCommand("unlock_with_windows_hello");
          if (ok) {
            clearTransientPinState();
            showToast("Windows Hello verified");
            onUnlocked();
          } else {
            handleAuthFailure("Windows Hello verification cancelled or failed");
          }
        } catch (err) {
          handleAuthFailure(typeof err === "string" ? err : err.message || "Windows Hello error");
        }
      };
    }
  }

  // Strict Lifecycle Invalidation: 60s Inactivity Expired
  function handlePinInactivityExpired() {
    if (enteredPin.length === 0) return;
    enteredPin = "";
    clearPinInactivityTimer();

    // Reset visual dots
    const dots = container.querySelectorAll(".pin-dot");
    dots.forEach(d => d.classList.remove("filled"));

    // Reset stage advance button to disabled state
    const advanceBtn = container.querySelector("#stage1-advance-btn");
    if (advanceBtn) {
      advanceBtn.classList.add("is-disabled");
      advanceBtn.setAttribute("aria-disabled", "true");
    }

    // If on stage 2, transition back to stage 1
    const stage1El = container.querySelector("#unlock-stage-1");
    const stage2El = container.querySelector("#unlock-stage-2");
    if (stage1El && stage2El && stage2El.style.display !== "none") {
      stage2El.style.display = "none";
      stage1El.style.display = "flex";
      currentStage = 1;
    }

    const pwdInput = container.querySelector("#unlock-password");
    if (pwdInput) pwdInput.value = "";

    container.classList.remove("keyboard-open");

    // Clear any stale error messages and notify unobtrusively via toast
    clearErrors();
    showToast("PIN session timed out");
  }

  // Strict Lifecycle Invalidation: Application Background Transition
  function handleAppBackground() {
    clearErrors();

    if (enteredPin.length > 0) {
      enteredPin = "";
      clearPinInactivityTimer();

      const dots = container.querySelectorAll(".pin-dot");
      dots.forEach(d => d.classList.remove("filled"));

      const advanceBtn = container.querySelector("#stage1-advance-btn");
      if (advanceBtn) {
        advanceBtn.classList.add("is-disabled");
        advanceBtn.setAttribute("aria-disabled", "true");
      }

      const stage1El = container.querySelector("#unlock-stage-1");
      const stage2El = container.querySelector("#unlock-stage-2");
      if (stage1El && stage2El && stage2El.style.display !== "none") {
        stage2El.style.display = "none";
        stage1El.style.display = "flex";
        currentStage = 1;
      }

      const pwdInput = container.querySelector("#unlock-password");
      if (pwdInput) pwdInput.value = "";

      container.classList.remove("keyboard-open");
    }
  }

  // Global listeners for lifecycle discarding (backgrounding only)
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || document.visibilityState === "hidden") {
      handleAppBackground();
    }
  });
  window.addEventListener("pagehide", handleAppBackground);

  let resizeTimer = null;
  window.addEventListener("resize", () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (vaultExists && activeSettings && container.classList.contains("active")) {
        const isAndroid = /android/i.test(navigator.userAgent);
        const shouldBeTwoStage = (isAndroid || window.innerWidth < 600) &&
          activeSettings.auth_mode !== "password_only" &&
          activeSettings.auth_mode !== "pin_only";
        const isCurrentlyTwoStage = !!container.querySelector("#unlock-stage-1");
        if (shouldBeTwoStage !== isCurrentlyTwoStage) {
          const preservedPin = enteredPin;
          renderUnlockView(activeSettings);
          enteredPin = preservedPin;
          const dots = container.querySelectorAll(".pin-dot");
          dots.forEach((dot, i) => {
            if (i < enteredPin.length) dot.classList.add("filled");
          });
        }
      }
    }, 200);
  });

  return {
    checkStatus,
    reset: () => {
      clearTransientPinState();
      container.querySelectorAll(".auth-error").forEach(el => {
        el.textContent = "";
      });
      checkStatus();
    }
  };
}
