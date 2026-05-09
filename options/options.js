/**
 * Secure My Web Tab - Options Page Script
 * Handles all settings, protected sites management, backup/restore, and security config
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

function showEl(id) {
  const el = $(id);
  if (el) el.style.display = "";
}

function hideEl(id) {
  const el = $(id);
  if (el) el.style.display = "none";
}

function setError(id, msg) {
  const el = $(id);
  if (!el) return;
  el.textContent = msg;
  el.style.display = msg ? "block" : "none";
}

function setSaveStatus(id, msg, isError = false) {
  const el = $(id);
  if (!el) return;
  el.textContent = msg;
  el.style.color = isError ? "var(--danger)" : "var(--success)";
  if (msg) {
    setTimeout(() => {
      el.textContent = "";
    }, 3000);
  }
}

function toast(msg, type = "success") {
  const container = $("toast-container");
  if (!container) return;
  const t = document.createElement("div");
  t.className = "toast" + (type === "error" ? " error" : "");
  t.textContent = msg;
  container.appendChild(t);
  setTimeout(() => t.remove(), 2200);
}

// ─── Tab navigation ───────────────────────────────────────────────────────────

function initTabs() {
  const navItems = document.querySelectorAll(".nav-item");
  const sections = document.querySelectorAll(".tab-section");

  navItems.forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;

      navItems.forEach((b) => b.classList.remove("active"));
      sections.forEach((s) => s.classList.remove("active"));

      btn.classList.add("active");
      const section = document.getElementById("tab-" + target);
      if (section) section.classList.add("active");
    });
  });
}

// ─── General settings ─────────────────────────────────────────────────────────

async function loadGeneralSettings() {
  const r = await sendMsg("GET_SETTINGS");
  if (!r?.success) return;

  const s = r.data;

  const autoLock = $("auto-lock-timeout");
  if (autoLock) autoLock.value = String(s.autoLockTimeout ?? 5);

  const lockSwitch = $("lock-on-tab-switch");
  if (lockSwitch) lockSwitch.checked = s.lockOnTabSwitch !== false;

  const lockRestart = $("lock-on-restart");
  if (lockRestart) lockRestart.checked = s.lockOnBrowserStart !== false;

  const showSite = $("show-site-name");
  if (showSite) showSite.checked = s.showSiteNameOnLock !== false;

  const theme = $("overlay-theme");
  if (theme) theme.value = s.overlayTheme || "dark";
}

async function saveGeneralSettings() {
  const payload = {
    autoLockTimeout: parseInt($("auto-lock-timeout")?.value ?? "5", 10),
    lockOnTabSwitch: $("lock-on-tab-switch")?.checked ?? true,
    lockOnBrowserStart: $("lock-on-restart")?.checked ?? true,
    showSiteNameOnLock: $("show-site-name")?.checked ?? true,
    overlayTheme: $("overlay-theme")?.value || "dark",
  };

  const r = await sendMsg("SET_SETTINGS", payload);
  if (r?.success) {
    setSaveStatus("general-save-status", "✓ Saved");
  } else {
    setSaveStatus("general-save-status", "✗ Failed to save", true);
  }
}

function initGeneralTab() {
  $("save-general")?.addEventListener("click", saveGeneralSettings);
}

// ─── Protected sites ──────────────────────────────────────────────────────────

let currentSites = [];

async function loadSites() {
  const r = await sendMsg("GET_SITES");
  if (r?.success) {
    currentSites = r.data || [];
    renderSites();
  }
}

function renderSites() {
  const list = $("options-sites-list");
  if (!list) return;

  if (currentSites.length === 0) {
    list.innerHTML = `
      <div class="empty-state">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2">
          <circle cx="12" cy="12" r="10"/>
          <line x1="2" y1="12" x2="22" y2="12"/>
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
        </svg>
        <p>No protected sites</p>
      </div>`;
    return;
  }

  list.innerHTML = currentSites.map((domain) => {
    const isWildcard = domain.startsWith("*.");
    const letter = domain.replace("*.", "").charAt(0).toUpperCase();
    const typeLabel = isWildcard ? "wildcard" : "exact";
    const typeClass = isWildcard ? "wildcard" : "exact";
    return `
      <div class="options-site-row" data-domain="${escapeHtml(domain)}">
        <div class="site-name">
          <span class="favicon-letter">${letter}</span>
          ${escapeHtml(domain)}
        </div>
        <span class="site-type ${typeClass}">${typeLabel}</span>
        <button class="btn-row-remove" data-domain="${escapeHtml(domain)}" title="Remove">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="3 6 5 6 21 6"/>
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
            <path d="M10 11v6M14 11v6"/>
            <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
          </svg>
        </button>
      </div>`;
  }).join("");

  list.querySelectorAll(".btn-row-remove").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const domain = btn.dataset.domain;
      const r = await sendMsg("REMOVE_SITE", { domain });
      if (r?.success) {
        currentSites = r.data;
        renderSites();
        toast("Site removed");
      } else {
        toast("Failed to remove site", "error");
      }
    });
  });
}

async function addSite() {
  setError("options-add-error", "");
  const input = $("options-add-domain");
  const val = input?.value?.trim() || "";

  if (!val) {
    setError("options-add-error", "Please enter a domain name");
    return;
  }

  const r = await sendMsg("ADD_SITE", { domain: val });
  if (r?.success) {
    currentSites = r.data;
    renderSites();
    if (input) input.value = "";
    toast("Site added successfully");
  } else {
    setError("options-add-error", r?.error || "Invalid domain pattern");
  }
}

function initSitesTab() {
  $("options-add-btn")?.addEventListener("click", addSite);
  $("options-add-domain")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") addSite();
  });
}

// ─── Security settings ────────────────────────────────────────────────────────

async function loadSecuritySettings() {
  const r = await sendMsg("GET_SETTINGS");
  if (!r?.success) return;

  const s = r.data;

  const failedLimit = $("failed-attempt-limit");
  if (failedLimit) failedLimit.value = String(s.failedAttemptLimit ?? 5);

  const cooldown = $("cooldown-minutes");
  if (cooldown) cooldown.value = String(s.cooldownMinutes ?? 2);
}

async function saveSecuritySettings() {
  const payload = {
    failedAttemptLimit: parseInt($("failed-attempt-limit")?.value ?? "5", 10),
    cooldownMinutes: parseInt($("cooldown-minutes")?.value ?? "2", 10),
  };

  const r = await sendMsg("SET_SETTINGS", payload);
  if (r?.success) {
    setSaveStatus("security-save-status", "✓ Saved");
  } else {
    setSaveStatus("security-save-status", "✗ Failed to save", true);
  }
}

async function changePassword() {
  setError("sec-pwd-error", "");

  const current = $("sec-current-pwd")?.value || "";
  const newPwd = $("sec-new-pwd")?.value || "";
  const confirm = $("sec-confirm-pwd")?.value || "";

  if (!current) return setError("sec-pwd-error", "Enter your current password");
  if (newPwd.length < 6) return setError("sec-pwd-error", "New password must be at least 6 characters");
  if (newPwd !== confirm) return setError("sec-pwd-error", "New passwords do not match");

  const btn = $("sec-change-pwd-btn");
  if (btn) { btn.disabled = true; btn.textContent = "Updating..."; }

  const r = await sendMsg("CHANGE_PASSWORD", { currentPassword: current, newPassword: newPwd });

  if (btn) { btn.disabled = false; btn.textContent = "Change Password"; }

  if (r?.success) {
    ["sec-current-pwd", "sec-new-pwd", "sec-confirm-pwd"].forEach((id) => {
      const el = $(id);
      if (el) el.value = "";
    });
    toast("Password changed successfully");
  } else {
    setError("sec-pwd-error", r?.error || "Failed to change password");
  }
}

function initSecurityTab() {
  $("save-security")?.addEventListener("click", saveSecuritySettings);
  $("sec-change-pwd-btn")?.addEventListener("click", changePassword);

  // Reset extension button → open modal
  $("btn-reset-extension")?.addEventListener("click", () => {
    $("modal-reset").style.display = "flex";
    $("reset-confirm-pwd")?.focus();
  });
}

// ─── Reset modal ──────────────────────────────────────────────────────────────

function initResetModal() {
  $("close-reset-modal")?.addEventListener("click", closeResetModal);
  $("cancel-reset")?.addEventListener("click", closeResetModal);

  $("confirm-reset")?.addEventListener("click", async () => {
    setError("reset-error", "");
    const pwd = $("reset-confirm-pwd")?.value || "";
    if (!pwd) return setError("reset-error", "Enter your current password to confirm");

    const btn = $("confirm-reset");
    if (btn) { btn.disabled = true; btn.textContent = "Resetting..."; }

    const r = await sendMsg("RESET_EXTENSION", { password: pwd });

    if (btn) { btn.disabled = false; btn.textContent = "Reset Everything"; }

    if (r?.success) {
      closeResetModal();
      toast("Extension reset. Please reload to set a new password.");
      setTimeout(() => {
        window.location.reload();
      }, 2500);
    } else {
      setError("reset-error", r?.error || "Incorrect password");
    }
  });

  // Close on backdrop click
  $("modal-reset")?.addEventListener("click", (e) => {
    if (e.target === $("modal-reset")) closeResetModal();
  });

  // Escape key
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("modal-reset")?.style.display !== "none") {
      closeResetModal();
    }
  });
}

function closeResetModal() {
  const modal = $("modal-reset");
  if (modal) modal.style.display = "none";
  const pwd = $("reset-confirm-pwd");
  if (pwd) pwd.value = "";
  setError("reset-error", "");
}

// ─── Backup & Restore ─────────────────────────────────────────────────────────

function initBackupTab() {
  // Export
  $("btn-export")?.addEventListener("click", async () => {
    const r = await sendMsg("EXPORT_SETTINGS");
    if (!r?.success) {
      toast("Export failed", "error");
      return;
    }

    const json = JSON.stringify(r.data, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `smwt-backup-${formatDate()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast("Settings exported successfully");
  });

  // Import
  const fileInput = $("import-file");
  fileInput?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setError("import-error", "");

    try {
      const text = await file.text();
      const data = JSON.parse(text);

      const r = await sendMsg("IMPORT_SETTINGS", { data });
      if (r?.success) {
        toast("Settings imported successfully");
        // Reload to reflect new state
        await Promise.all([loadGeneralSettings(), loadSecuritySettings(), loadSites()]);
      } else {
        setError("import-error", r?.error || "Import failed. Check file format.");
      }
    } catch (err) {
      setError("import-error", "Invalid JSON file. Please select a valid backup file.");
    }

    // Reset file input so same file can be re-imported if needed
    fileInput.value = "";
  });
}

function formatDate() {
  const d = new Date();
  return d.toISOString().slice(0, 10);
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ─── Init ─────────────────────────────────────────────────────────────────────

async function init() {
  initTabs();
  initGeneralTab();
  initSitesTab();
  initSecurityTab();
  initResetModal();
  initBackupTab();

  // Load data for all relevant tabs
  await Promise.all([
    loadGeneralSettings(),
    loadSecuritySettings(),
    loadSites(),
  ]);
}

document.addEventListener("DOMContentLoaded", init);
