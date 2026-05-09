/**
 * Secure My Web Tab - Content Script
 * Injects and manages the lock overlay on protected pages.
 * Runs at document_start to block content immediately.
 */

(function () {
  "use strict";

  // ─── State ─────────────────────────────────────────────────────────────────
  let overlayRoot = null;
  let shadowRoot = null;
  let isOverlayShown = false;
  let mutationObserver = null;
  let statusChecked = false;

  // ─── Bootstrap ─────────────────────────────────────────────────────────────

  function init() {
    // Ask background if this tab needs locking
    checkStatus();

    // Listen for lock events dispatched by background.js
    window.addEventListener("smwt:lock", (e) => {
      const domain = e.detail?.site || window.location.hostname;
      showOverlay(domain);
    });

    // Also check when DOM is ready (handles cases where content script fires early)
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => {
        if (!isOverlayShown && !statusChecked) checkStatus();
      });
    }
  }

  function checkStatus() {
    statusChecked = true;
    sendMessage({ type: "GET_STATUS" })
      .then((response) => {
        if (response?.data?.isLocked) {
          showOverlay(response.data.domain || window.location.hostname);
        }
      })
      .catch(() => {});
  }

  // ─── Overlay ───────────────────────────────────────────────────────────────

  function showOverlay(domain) {
    if (isOverlayShown && overlayRoot) return;
    isOverlayShown = true;

    // Freeze page scroll
    document.documentElement.style.overflow = "hidden";

    // Create isolated shadow DOM to avoid page CSS interference
    overlayRoot = document.createElement("div");
    overlayRoot.id = "smwt-overlay-host";
    overlayRoot.style.cssText = `
      position: fixed !important;
      inset: 0 !important;
      z-index: 2147483647 !important;
      display: block !important;
    `;

    // Use closed shadow root for security
    shadowRoot = overlayRoot.attachShadow({ mode: "closed" });

    // Inject styles into shadow
    const style = document.createElement("style");
    style.textContent = getOverlayCSS();
    shadowRoot.appendChild(style);

    // Inject HTML
    const wrapper = document.createElement("div");
    wrapper.innerHTML = getOverlayHTML(domain);
    shadowRoot.appendChild(wrapper);

    document.documentElement.appendChild(overlayRoot);

    // Wire events inside shadow DOM
    wireEvents(shadowRoot, domain);

    // Mutation observer: re-inject if overlay is removed
    startMutationObserver();

    // Intercept keydown to prevent interaction with page
    document.addEventListener("keydown", blockKeyboard, true);

    // Focus password input
    setTimeout(() => {
      const input = shadowRoot.querySelector("#smwt-password");
      if (input) input.focus();
    }, 150);
  }

  function hideOverlay() {
    isOverlayShown = false;
    document.documentElement.style.overflow = "";
    if (overlayRoot) {
      overlayRoot.remove();
      overlayRoot = null;
      shadowRoot = null;
    }
    if (mutationObserver) {
      mutationObserver.disconnect();
      mutationObserver = null;
    }
    document.removeEventListener("keydown", blockKeyboard, true);
  }

  function blockKeyboard(e) {
    if (!isOverlayShown) return;
    // Stop propagation so page shortcuts don't fire while overlay is shown
    e.stopPropagation();
  }

  // ─── Mutation Observer ────────────────────────────────────────────────────

  function startMutationObserver() {
    if (mutationObserver) mutationObserver.disconnect();

    mutationObserver = new MutationObserver((mutations) => {
      if (!isOverlayShown) return;
      let removed = false;
      for (const mutation of mutations) {
        for (const node of mutation.removedNodes) {
          if (node === overlayRoot) {
            removed = true;
            break;
          }
        }
      }
      if (removed) {
        overlayRoot = null;
        shadowRoot = null;
        isOverlayShown = false;
        // Re-show after a brief moment to avoid infinite loop
        setTimeout(() => checkStatus(), 100);
      }
    });

    mutationObserver.observe(document.documentElement, {
      childList: true,
      subtree: false,
    });
  }

  // ─── Event wiring ─────────────────────────────────────────────────────────

  function wireEvents(root, domain) {
    const passwordInput = root.querySelector("#smwt-password");
    const unlockBtn = root.querySelector("#smwt-unlock-btn");
    const attemptsEl = root.querySelector("#smwt-attempts");
    const toggleVisibility = root.querySelector("#smwt-toggle-visibility");

    // Toggle password visibility
    if (toggleVisibility) {
      toggleVisibility.addEventListener("click", () => {
        const type = passwordInput.type === "password" ? "text" : "password";
        passwordInput.type = type;
        toggleVisibility.innerHTML =
          type === "password" ? eyeIcon() : eyeOffIcon();
      });
    }

    async function attemptUnlock() {
      const password = passwordInput?.value || "";
      if (!password) {
        showError(root, "Please enter your password");
        shakeInput(root);
        return;
      }

      setLoading(root, true);
      clearError(root);

      try {
        const response = await sendMessage({
          type: "VERIFY_PASSWORD",
          payload: { password },
        });

        if (response?.success) {
          showSuccess(root);
          setTimeout(() => hideOverlay(), 400);
        } else {
          setLoading(root, false);
          const msg = response?.error || "Incorrect password";
          showError(root, msg);
          shakeInput(root);
          passwordInput.value = "";
          passwordInput.focus();

          if (response?.attemptsLeft !== undefined) {
            if (attemptsEl) {
              attemptsEl.textContent = `${response.attemptsLeft} attempt${response.attemptsLeft !== 1 ? "s" : ""} remaining`;
              attemptsEl.style.display = "block";
            }
          }
        }
      } catch {
        setLoading(root, false);
        showError(root, "Connection error. Please try again.");
      }
    }

    if (unlockBtn) {
      unlockBtn.addEventListener("click", attemptUnlock);
    }

    if (passwordInput) {
      passwordInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") attemptUnlock();
      });
    }
  }

  function setLoading(root, loading) {
    const btn = root.querySelector("#smwt-unlock-btn");
    const spinner = root.querySelector("#smwt-spinner");
    const btnText = root.querySelector("#smwt-btn-text");
    if (btn) btn.disabled = loading;
    if (spinner) spinner.style.display = loading ? "block" : "none";
    if (btnText) btnText.textContent = loading ? "Verifying..." : "Unlock";
  }

  function showError(root, msg) {
    const el = root.querySelector("#smwt-error");
    const textEl = root.querySelector("#smwt-error-text");
    if (el) el.style.display = "flex";
    // Support both inline text and child #smwt-error-text span
    if (textEl) {
      textEl.textContent = msg;
    } else if (el) {
      // Fallback: set text content on the error container's last text node / span
      const span = el.querySelector("span") || el;
      span.textContent = msg;
    }
  }

  function clearError(root) {
    const el = root.querySelector("#smwt-error");
    const textEl = root.querySelector("#smwt-error-text");
    if (el) el.style.display = "none";
    if (textEl) textEl.textContent = "";
    const attEl = root.querySelector("#smwt-attempts");
    if (attEl) attEl.style.display = "none";
  }

  function shakeInput(root) {
    const card = root.querySelector("#smwt-card");
    if (!card) return;
    card.classList.remove("smwt-shake");
    void card.offsetWidth; // reflow
    card.classList.add("smwt-shake");
  }

  function showSuccess(root) {
    const card = root.querySelector("#smwt-card");
    if (card) card.classList.add("smwt-success");
    setLoading(root, false);
    const btn = root.querySelector("#smwt-unlock-btn");
    if (btn) {
      btn.textContent = "✓ Unlocked";
      btn.style.background = "linear-gradient(135deg, #10b981, #059669)";
    }
  }

  // ─── Messaging ─────────────────────────────────────────────────────────────

  function sendMessage(msg) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(msg, (response) => {
          if (chrome.runtime.lastError) {
            reject(chrome.runtime.lastError);
          } else {
            resolve(response);
          }
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  // ─── HTML template ─────────────────────────────────────────────────────────

  function getOverlayHTML(domain) {
    const displayDomain = domain || window.location.hostname;
    const letter = displayDomain.charAt(0).toUpperCase();

    return `
      <div class="smwt-backdrop" id="smwt-backdrop">
        <div class="smwt-card" id="smwt-card">
          <div class="smwt-glow-ring"></div>

          <div class="smwt-logo-wrap">
            <div class="smwt-shield">
              <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M12 2L3 7V12C3 16.55 7.16 20.74 12 22C16.84 20.74 21 16.55 21 12V7L12 2Z" fill="currentColor" opacity="0.15"/>
                <path d="M12 2L3 7V12C3 16.55 7.16 20.74 12 22C16.84 20.74 21 16.55 21 12V7L12 2Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
                <path d="M9 12l2 2 4-4" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </div>
          </div>

          <div class="smwt-header">
            <h1 class="smwt-title">Protected Site</h1>
            <div class="smwt-domain">
              <span class="smwt-domain-icon">${letter}</span>
              <span class="smwt-domain-name">${escapeHtml(displayDomain)}</span>
            </div>
            <p class="smwt-subtitle">Enter your master password to access this page</p>
          </div>

          <div class="smwt-form">
            <div class="smwt-input-group">
              <label class="smwt-label" for="smwt-password">Master Password</label>
              <div class="smwt-input-wrap">
                <span class="smwt-input-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                    <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
                    <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
                  </svg>
                </span>
                <input
                  type="password"
                  id="smwt-password"
                  class="smwt-input"
                  placeholder="Enter password..."
                  autocomplete="current-password"
                  spellcheck="false"
                  autofocus
                />
                <button class="smwt-visibility-btn" id="smwt-toggle-visibility" type="button" title="Toggle visibility">
                  ${eyeIcon()}
                </button>
              </div>
            </div>

            <div class="smwt-error" id="smwt-error" style="display:none">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                <circle cx="12" cy="12" r="10"/>
                <line x1="15" y1="9" x2="9" y2="15"/>
                <line x1="9" y1="9" x2="15" y2="15"/>
              </svg>
              <span id="smwt-error-text"></span>
            </div>

            <div class="smwt-attempts" id="smwt-attempts" style="display:none"></div>

            <button class="smwt-unlock-btn" id="smwt-unlock-btn" type="button">
              <div class="smwt-spinner" id="smwt-spinner" style="display:none"></div>
              <span id="smwt-btn-text">Unlock</span>
              <svg class="smwt-btn-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M5 12h14M12 5l7 7-7 7"/>
              </svg>
            </button>
          </div>

          <div class="smwt-footer">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
            </svg>
            <span>Secured by Secure My Web Tab</span>
          </div>
        </div>
      </div>
    `;
  }

  function eyeIcon() {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
  }

  function eyeOffIcon() {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;
  }

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  // ─── CSS ───────────────────────────────────────────────────────────────────

  function getOverlayCSS() {
    return `
      *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

      :host { all: initial; }

      .smwt-backdrop {
        position: fixed;
        inset: 0;
        z-index: 2147483647;
        display: flex;
        align-items: center;
        justify-content: center;
        background: rgba(4, 4, 18, 0.92);
        backdrop-filter: blur(24px) saturate(0.4);
        -webkit-backdrop-filter: blur(24px) saturate(0.4);
        animation: smwt-fadein 0.25s ease;
        padding: 16px;
        font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
      }

      @keyframes smwt-fadein {
        from { opacity: 0; }
        to { opacity: 1; }
      }

      .smwt-card {
        position: relative;
        width: 100%;
        max-width: 420px;
        background: linear-gradient(145deg, rgba(15,15,40,0.98) 0%, rgba(10,10,30,0.99) 100%);
        border: 1px solid rgba(99, 102, 241, 0.25);
        border-radius: 24px;
        padding: 40px 36px 32px;
        animation: smwt-slidein 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
        box-shadow:
          0 0 0 1px rgba(99,102,241,0.1),
          0 25px 60px rgba(0,0,0,0.7),
          0 0 80px rgba(99,102,241,0.05) inset;
        overflow: hidden;
      }

      @keyframes smwt-slidein {
        from { transform: translateY(24px) scale(0.95); opacity: 0; }
        to { transform: translateY(0) scale(1); opacity: 1; }
      }

      .smwt-glow-ring {
        position: absolute;
        top: -60px; left: 50%; transform: translateX(-50%);
        width: 200px; height: 200px;
        background: radial-gradient(circle, rgba(99,102,241,0.3) 0%, transparent 70%);
        pointer-events: none;
      }

      /* Shield logo */
      .smwt-logo-wrap {
        display: flex;
        justify-content: center;
        margin-bottom: 24px;
      }

      .smwt-shield {
        width: 64px; height: 64px;
        background: linear-gradient(135deg, rgba(99,102,241,0.2), rgba(139,92,246,0.2));
        border: 1px solid rgba(99,102,241,0.4);
        border-radius: 18px;
        display: flex; align-items: center; justify-content: center;
        color: #818cf8;
        box-shadow: 0 8px 24px rgba(99,102,241,0.2);
      }

      .smwt-shield svg { width: 34px; height: 34px; }

      /* Header */
      .smwt-header { text-align: center; margin-bottom: 28px; }

      .smwt-title {
        font-size: 22px;
        font-weight: 700;
        color: #f1f5f9;
        letter-spacing: -0.3px;
        margin-bottom: 12px;
      }

      .smwt-domain {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        background: rgba(99,102,241,0.1);
        border: 1px solid rgba(99,102,241,0.2);
        border-radius: 100px;
        padding: 6px 14px 6px 8px;
        margin-bottom: 10px;
      }

      .smwt-domain-icon {
        width: 22px; height: 22px;
        background: linear-gradient(135deg, #6366f1, #8b5cf6);
        border-radius: 50%;
        display: flex; align-items: center; justify-content: center;
        font-size: 11px;
        font-weight: 700;
        color: white;
        flex-shrink: 0;
      }

      .smwt-domain-name {
        font-size: 13px;
        font-weight: 500;
        color: #a5b4fc;
        max-width: 260px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .smwt-subtitle {
        font-size: 13px;
        color: #64748b;
        line-height: 1.5;
      }

      /* Form */
      .smwt-form { display: flex; flex-direction: column; gap: 16px; }

      .smwt-input-group { display: flex; flex-direction: column; gap: 8px; }

      .smwt-label {
        font-size: 12px;
        font-weight: 600;
        color: #94a3b8;
        text-transform: uppercase;
        letter-spacing: 0.6px;
      }

      .smwt-input-wrap {
        position: relative;
        display: flex;
        align-items: center;
      }

      .smwt-input-icon {
        position: absolute;
        left: 14px;
        color: #4b5563;
        display: flex;
      }
      .smwt-input-icon svg { width: 16px; height: 16px; }

      .smwt-input {
        width: 100%;
        background: rgba(255,255,255,0.04);
        border: 1px solid rgba(99,102,241,0.2);
        border-radius: 12px;
        padding: 14px 44px 14px 42px;
        font-size: 15px;
        color: #f1f5f9;
        outline: none;
        transition: border-color 0.2s, box-shadow 0.2s, background 0.2s;
        letter-spacing: 1px;
      }

      .smwt-input[type="text"] {
        letter-spacing: normal;
      }

      .smwt-input::placeholder { color: #374151; letter-spacing: normal; }

      .smwt-input:focus {
        border-color: rgba(99,102,241,0.6);
        background: rgba(99,102,241,0.06);
        box-shadow: 0 0 0 3px rgba(99,102,241,0.12);
      }

      .smwt-visibility-btn {
        position: absolute;
        right: 12px;
        background: none;
        border: none;
        cursor: pointer;
        color: #4b5563;
        display: flex;
        padding: 4px;
        border-radius: 6px;
        transition: color 0.2s;
      }
      .smwt-visibility-btn:hover { color: #94a3b8; }
      .smwt-visibility-btn svg { width: 16px; height: 16px; }

      /* Error */
      .smwt-error {
        display: flex;
        align-items: center;
        gap: 8px;
        background: rgba(239, 68, 68, 0.1);
        border: 1px solid rgba(239, 68, 68, 0.25);
        border-radius: 10px;
        padding: 10px 14px;
        font-size: 13px;
        color: #fca5a5;
        animation: smwt-fadein 0.2s;
      }
      .smwt-error svg { width: 15px; height: 15px; flex-shrink: 0; }

      .smwt-attempts {
        font-size: 12px;
        color: #f59e0b;
        text-align: center;
        padding: 4px 0;
      }

      /* Unlock button */
      .smwt-unlock-btn {
        position: relative;
        width: 100%;
        padding: 15px 24px;
        background: linear-gradient(135deg, #6366f1, #8b5cf6);
        border: none;
        border-radius: 12px;
        font-size: 15px;
        font-weight: 600;
        color: white;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 10px;
        transition: transform 0.15s, box-shadow 0.15s, opacity 0.15s;
        box-shadow: 0 4px 20px rgba(99,102,241,0.4);
        letter-spacing: 0.2px;
        margin-top: 4px;
        overflow: hidden;
      }

      .smwt-unlock-btn::before {
        content: '';
        position: absolute;
        inset: 0;
        background: linear-gradient(135deg, rgba(255,255,255,0.1), transparent);
        border-radius: inherit;
      }

      .smwt-unlock-btn:hover:not(:disabled) {
        transform: translateY(-1px);
        box-shadow: 0 8px 28px rgba(99,102,241,0.5);
      }

      .smwt-unlock-btn:active:not(:disabled) {
        transform: translateY(0);
        box-shadow: 0 4px 14px rgba(99,102,241,0.4);
      }

      .smwt-unlock-btn:disabled {
        opacity: 0.7;
        cursor: not-allowed;
      }

      .smwt-btn-arrow { width: 16px; height: 16px; }

      /* Spinner */
      .smwt-spinner {
        width: 16px; height: 16px;
        border: 2px solid rgba(255,255,255,0.3);
        border-top-color: white;
        border-radius: 50%;
        animation: smwt-spin 0.7s linear infinite;
        flex-shrink: 0;
      }
      @keyframes smwt-spin { to { transform: rotate(360deg); } }

      /* Footer */
      .smwt-footer {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        margin-top: 24px;
        font-size: 11.5px;
        color: #374151;
      }
      .smwt-footer svg { width: 12px; height: 12px; }

      /* Shake animation */
      @keyframes smwt-shake {
        0%, 100% { transform: translateX(0); }
        20% { transform: translateX(-6px); }
        40% { transform: translateX(6px); }
        60% { transform: translateX(-4px); }
        80% { transform: translateX(4px); }
      }
      .smwt-shake { animation: smwt-shake 0.4s cubic-bezier(.36,.07,.19,.97) both; }

      /* Success */
      .smwt-success { border-color: rgba(16,185,129,0.4) !important; }
    `;
  }

  // ─── Start ─────────────────────────────────────────────────────────────────
  init();
})();
