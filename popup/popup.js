/**
 * Secure My Web Tab - Popup Script
 * Handles all popup UI interactions
 */

"use strict";

// ─── Messaging helper ─────────────────────────────────────────────────────────

function sendMsg(type, payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type, payload }, (response) => {
      if (chrome.runtime.lastError) {
        reject(chrome.runtime.lastError);
      } else {
        resolve(response);
      }
    });
  });
}

// ─── DOM helpers ──────────────────────────────────────────────────────────────

function $(id) {
  return document.getElementById(id);
}

function showScreen(id) {
  document.querySelectorAll(".screen, .loading-screen").forEach((el) => {
    el.style.display = "none";
  });
  const el = $(id);
  if (el) el.style.display = "block";
}

function showError(id, msg) {
  const el = $(id);
  if (el) {
    el.textContent = msg;
    el.style.display = "block";
  }
}

function clearError(id) {
  const el = $(id);
  if (el) {
    el.textContent = "";
    el.style.display = "none";
  }
}

function toast(msg, type = "success") {
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = msg;
  if (type === "error") t.style.background = "#ef4444";
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2000);
}

// ─── Password strength meter ───────────────────────────────────────────────────

function calcStrength(pw) {
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score++;
  if (/[0-9]/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  return Math.min(score, 4);
}

function updateStrength(pw) {
  const s = calcStrength(pw);
  const bars = ["bar1", "bar2", "bar3", "bar4"];
  const labels = ["—", "Weak", "Fair", "Good", "Strong"];
  const classes = ["", "weak", "fair", "good", "strong"];

  bars.forEach((id, i) => {
    const el = $(id);
    if (!el) return;
    el.className = "bar";
    if (i < s) el.classList.add(classes[s]);
  });

  const label = $("strength-label");
  if (label) label.textContent = pw.length ? labels[s] : "—";
}

// ─── Toggle visibility ────────────────────────────────────────────────────────

document.addEventListener("click", (e) => {
  if (
    e.target.classList.contains("toggle-vis") ||
    e.target.closest?.(".toggle-vis")
  ) {
    const btn = e.target.classList.contains("toggle-vis")
      ? e.target
      : e.target.closest(".toggle-vis");
    const targetId = btn.dataset.target;
    const input = $(targetId);
    if (input) {
      input.type = input.type === "password" ? "text" : "password";
      btn.textContent = input.type === "password" ? "👁" : "🙈";
    }
  }
});

// ─── Setup screen ─────────────────────────────────────────────────────────────

function initSetupScreen() {
  const pwInput = $("setup-password");
  const confirmInput = $("setup-confirm");

  if (pwInput) {
    pwInput.addEventListener("input", () => updateStrength(pwInput.value));
  }

  const submitBtn = $("setup-submit");
  if (submitBtn) {
    submitBtn.addEventListener("click", async () => {
      clearError("setup-error");
      const pw = pwInput?.value || "";
      const confirm = confirmInput?.value || "";

      if (pw.length < 6)
        return showError(
          "setup-error",
          "Password must be at least 6 characters",
        );
      if (pw !== confirm)
        return showError("setup-error", "Passwords do not match");

      submitBtn.disabled = true;
      submitBtn.querySelector("span").textContent = "Setting up...";

      try {
        const r = await sendMsg("SET_PASSWORD", { password: pw });
        if (r.success) {
          toast("Password set! Protection active.");
          setTimeout(() => initMainScreen(), 400);
        } else {
          showError("setup-error", r.error || "Setup failed");
          submitBtn.disabled = false;
          submitBtn.querySelector("span").textContent = "Set Password & Start";
        }
      } catch {
        showError("setup-error", "Error communicating with extension");
        submitBtn.disabled = false;
        submitBtn.querySelector("span").textContent = "Set Password & Start";
      }
    });
  }
}

// ─── Main screen ──────────────────────────────────────────────────────────────

let currentSites = [];

async function initMainScreen() {
  showScreen("screen-main");

  // Load initial data
  await Promise.all([loadSites(), loadProtectionState(), checkCurrentTab()]);

  // Protection toggle
  $("toggle-protection")?.addEventListener("change", async (e) => {
    const r = await sendMsg("TOGGLE_PROTECTION");
    if (r.success) {
      updateProtectionUI(r.data.active);
      toast(r.data.active ? "Protection enabled" : "Protection paused");
    }
  });

  // Add site
  $("btn-add-site")?.addEventListener("click", addSite);
  $("add-site-input")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") addSite();
  });

  // Lock current tab
  $("btn-lock-tab")?.addEventListener("click", async () => {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (tab) {
      await sendMsg("LOCK_TAB", { tabId: tab.id });
      toast("Tab locked");
      checkCurrentTab();
    }
  });

  // Options
  $("btn-options")?.addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
  });

  $("btn-open-options")?.addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
  });

  // Change password
  $("btn-change-password")?.addEventListener("click", () => {
    $("modal-change-pwd").style.display = "flex";
    $("current-pwd").focus();
  });
}

async function loadProtectionState() {
  const r = await sendMsg("GET_SETTINGS");
  if (r?.success) {
    updateProtectionUI(r.data.protectionActive);
  }
}

function updateProtectionUI(active) {
  const toggle = $("toggle-protection");
  const icon = $("protection-icon");
  const label = $("protection-label");
  const sub = $("protection-sub");
  const card = $("protection-card");

  if (toggle) toggle.checked = active;
  if (label)
    label.textContent = active ? "Protection Active" : "Protection Paused";
  if (sub)
    sub.textContent = active
      ? "All sites being monitored"
      : "Sites are not being locked";
  if (icon) icon.className = "toggle-icon" + (active ? "" : " off");
  if (card) card.className = "toggle-card" + (active ? "" : " inactive");
}

async function loadSites() {
  const r = await sendMsg("GET_SITES");
  if (r?.success) {
    currentSites = r.data || [];
    renderSites();
  }
}

function renderSites() {
  const list = $("sites-list");
  const countEl = $("site-count");
  if (countEl) countEl.textContent = currentSites.length;

  if (!list) return;

  if (currentSites.length === 0) {
    list.innerHTML = `
      <div class="empty-state" id="empty-state">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M12 8v4M12 16h.01"/></svg>
        <p>No protected sites yet</p>
        <small>Add domains above to protect them</small>
      </div>`;
    return;
  }

  list.innerHTML = currentSites
    .map((domain) => {
      const isWildcard = domain.startsWith("*.");
      const letter = domain.replace("*.", "").charAt(0).toUpperCase();
      return `
      <div class="site-item" data-domain="${escapeHtml(domain)}">
        <div class="site-item-left">
          <div class="site-favicon">${letter}</div>
          <span class="site-domain ${isWildcard ? "wildcard" : ""}">${escapeHtml(domain)}</span>
        </div>
        <button class="btn-remove-site" data-domain="${escapeHtml(domain)}" title="Remove">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>`;
    })
    .join("");

  // Wire remove buttons
  list.querySelectorAll(".btn-remove-site").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const domain = btn.dataset.domain;
      const r = await sendMsg("REMOVE_SITE", { domain });
      if (r?.success) {
        currentSites = r.data;
        renderSites();
        toast("Site removed");
      }
    });
  });
}

async function addSite() {
  clearError("add-error");
  const input = $("add-site-input");
  const val = input?.value?.trim() || "";

  if (!val) return showError("add-error", "Please enter a domain");

  const r = await sendMsg("ADD_SITE", { domain: val });
  if (r?.success) {
    currentSites = r.data;
    renderSites();
    if (input) input.value = "";
    toast("Site added");
  } else {
    showError("add-error", r?.error || "Invalid domain");
  }
}

async function checkCurrentTab() {
  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (!tab?.url) return;

    const card = $("current-tab-card");
    const dot = $("tab-dot");
    const statusText = $("tab-status-text");

    const r = await sendMsg("GET_STATUS");
    if (!r?.success || !card) return;

    const { isProtected, isLocked } = r.data;

    if (!isProtected) {
      card.style.display = "none";
      return;
    }

    card.style.display = "flex";

    if (isLocked) {
      dot.className = "tab-dot locked";
      statusText.textContent = "Tab is locked";
    } else {
      dot.className = "tab-dot";
      statusText.textContent = "Tab unlocked (session active)";
    }
  } catch {}
}

// ─── Change password modal ─────────────────────────────────────────────────────

$("close-change-pwd")?.addEventListener("click", () => {
  $("modal-change-pwd").style.display = "none";
  clearError("change-pwd-error");
  ["current-pwd", "new-pwd", "confirm-new-pwd"].forEach((id) => {
    const el = $(id);
    if (el) el.value = "";
  });
});

$("submit-change-pwd")?.addEventListener("click", async () => {
  clearError("change-pwd-error");
  const current = $("current-pwd")?.value || "";
  const newPwd = $("new-pwd")?.value || "";
  const confirm = $("confirm-new-pwd")?.value || "";

  if (!current)
    return showError("change-pwd-error", "Enter your current password");
  if (newPwd.length < 6)
    return showError(
      "change-pwd-error",
      "New password must be at least 6 characters",
    );
  if (newPwd !== confirm)
    return showError("change-pwd-error", "New passwords do not match");

  const btn = $("submit-change-pwd");
  btn.disabled = true;
  btn.textContent = "Updating...";

  const r = await sendMsg("CHANGE_PASSWORD", {
    currentPassword: current,
    newPassword: newPwd,
  });

  btn.disabled = false;
  btn.textContent = "Update Password";

  if (r?.success) {
    $("modal-change-pwd").style.display = "none";
    toast("Password changed successfully");
    ["current-pwd", "new-pwd", "confirm-new-pwd"].forEach((id) => {
      const el = $(id);
      if (el) el.value = "";
    });
  } else {
    showError("change-pwd-error", r?.error || "Failed to change password");
  }
});

// ─── Escape to close modal ────────────────────────────────────────────────────

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    $("modal-change-pwd").style.display = "none";
  }
});

// ─── Utility ──────────────────────────────────────────────────────────────────

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ─── Init ─────────────────────────────────────────────────────────────────────

async function init() {
  showScreen("screen-loading");

  try {
    const r = await sendMsg("IS_SETUP_COMPLETE");
    if (r?.data === true) {
      initSetupScreen(); // Wire events even if not shown
      await initMainScreen();
    } else {
      showScreen("screen-setup");
      initSetupScreen();
    }
  } catch (err) {
    // Extension may not be ready yet
    showScreen("screen-setup");
    initSetupScreen();
  }
}

document.addEventListener("DOMContentLoaded", init);
