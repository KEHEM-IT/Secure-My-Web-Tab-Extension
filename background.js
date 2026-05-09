/**
 * Secure My Web Tab - Background Service Worker
 * Handles navigation events, tab management, session control, and messaging
 */

"use strict";

import { StorageUtils } from "./utils/storage.js";
import { DomainMatcher } from "./utils/matcher.js";

// ─── Constants ────────────────────────────────────────────────────────────────

const MSG = {
  CHECK_PROTECTED: "CHECK_PROTECTED",
  VERIFY_PASSWORD: "VERIFY_PASSWORD",
  LOCK_TAB: "LOCK_TAB",
  UNLOCK_TAB: "UNLOCK_TAB",
  GET_STATUS: "GET_STATUS",
  SET_PASSWORD: "SET_PASSWORD",
  CHANGE_PASSWORD: "CHANGE_PASSWORD",
  ADD_SITE: "ADD_SITE",
  REMOVE_SITE: "REMOVE_SITE",
  GET_SITES: "GET_SITES",
  GET_SETTINGS: "GET_SETTINGS",
  SET_SETTINGS: "SET_SETTINGS",
  TOGGLE_PROTECTION: "TOGGLE_PROTECTION",
  EXPORT_SETTINGS: "EXPORT_SETTINGS",
  IMPORT_SETTINGS: "IMPORT_SETTINGS",
  RESET_EXTENSION: "RESET_EXTENSION",
  IS_SETUP_COMPLETE: "IS_SETUP_COMPLETE",
  TAB_NEEDS_LOCK: "TAB_NEEDS_LOCK",
  INJECT_OVERLAY: "INJECT_OVERLAY",
};

// In-memory: tabId -> { locked: bool, domain: string }
const tabStates = new Map();

// Debounce map to avoid double-injection
const injectionDebounce = new Map();
const DEBOUNCE_MS = 300;

// Failed attempt tracking per tab
const failedAttempts = new Map(); // tabId -> { count, lockedUntil }

// ─── Startup ──────────────────────────────────────────────────────────────────

async function onStartup() {
  // Lock on browser restart
  const settings = await StorageUtils.getSettings();
  if (settings.lockOnBrowserStart) {
    await StorageUtils.clearAllSessions();
  }
  await StorageUtils.cleanExpiredSessions();
}

chrome.runtime.onStartup.addListener(onStartup);
chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === "install") {
    // First install: ensure defaults
    await StorageUtils.setProtectionActive(true);
    await StorageUtils.setSetupComplete(false);
    console.log("[SMWT] Extension installed. Awaiting setup.");
  }
});

// ─── Alarm for session cleanup ─────────────────────────────────────────────

chrome.alarms.create("smwt_cleanup", { periodInMinutes: 5 });
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "smwt_cleanup") {
    await StorageUtils.cleanExpiredSessions();
  }
});

// ─── Navigation detection ────────────────────────────────────────────────────

async function handleNavigation(tabId, url, frameId) {
  // Only main frame
  if (frameId !== 0) return;

  // Skip chrome:// and extension pages
  if (
    !url ||
    url.startsWith("chrome://") ||
    url.startsWith("chrome-extension://") ||
    url.startsWith("about:")
  )
    return;

  await maybeInjectOverlay(tabId, url);
}

chrome.webNavigation.onCommitted.addListener(async (details) => {
  await handleNavigation(details.tabId, details.url, details.frameId);
});

chrome.webNavigation.onHistoryStateUpdated.addListener(async (details) => {
  await handleNavigation(details.tabId, details.url, details.frameId);
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status === "loading" && tab.url) {
    await handleNavigation(tabId, tab.url, 0);
  }
});

// Lock when switching away (track active tab)
let lastActiveTabId = null;
chrome.tabs.onActivated.addListener(async (activeInfo) => {
  const settings = await StorageUtils.getSettings();

  if (
    settings.lockOnTabSwitch &&
    lastActiveTabId !== null &&
    lastActiveTabId !== activeInfo.tabId
  ) {
    // Re-lock previous tab if it was a protected tab
    const prevState = tabStates.get(lastActiveTabId);
    if (prevState && !prevState.locked) {
      // Check if has active session
      const session = await StorageUtils.getSession(lastActiveTabId);
      if (session) {
        // Invalidate session when switching away
        await StorageUtils.removeSession(lastActiveTabId);
        tabStates.set(lastActiveTabId, { ...prevState, locked: true });
      }
    }
  }

  lastActiveTabId = activeInfo.tabId;

  // Check if newly activated tab needs overlay
  const tab = await chrome.tabs.get(activeInfo.tabId).catch(() => null);
  if (tab && tab.url) {
    await maybeInjectOverlay(activeInfo.tabId, tab.url);
  }
});

// Remove state when tab closes
chrome.tabs.onRemoved.addListener(async (tabId) => {
  tabStates.delete(tabId);
  failedAttempts.delete(tabId);
  await StorageUtils.removeSession(tabId);
});

// ─── Core: decide whether to inject overlay ────────────────────────────────

async function maybeInjectOverlay(tabId, url) {
  // Debounce
  if (injectionDebounce.has(tabId)) {
    clearTimeout(injectionDebounce.get(tabId));
  }
  injectionDebounce.set(
    tabId,
    setTimeout(async () => {
      injectionDebounce.delete(tabId);
      await _doMaybeInject(tabId, url);
    }, DEBOUNCE_MS),
  );
}

async function _doMaybeInject(tabId, url) {
  try {
    const isActive = await StorageUtils.isProtectionActive();
    if (!isActive) return;

    const setupDone = await StorageUtils.isSetupComplete();
    if (!setupDone) return;

    const sites = await StorageUtils.getProtectedSites();
    if (!DomainMatcher.isProtected(url, sites)) return;

    // Check for valid session
    const session = await StorageUtils.getSession(tabId);
    if (session) {
      // Refresh session timeout
      const settings = await StorageUtils.getSettings();
      if (settings.autoLockTimeout > 0) {
        const expiresAt = Date.now() + settings.autoLockTimeout * 60 * 1000;
        await StorageUtils.setSession(tabId, session.token, expiresAt);
      }
      return; // Already unlocked
    }

    // Mark tab as locked
    const hostname = DomainMatcher.extractHostname(url);
    tabStates.set(tabId, { locked: true, domain: hostname, url });

    // Inject overlay
    await injectOverlay(tabId, hostname);
  } catch (err) {
    console.error("[SMWT] Inject error:", err);
  }
}

async function injectOverlay(tabId, domain) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: false },
      func: (siteName) => {
        // Signal the content script to show the overlay
        window.dispatchEvent(
          new CustomEvent("smwt:lock", { detail: { site: siteName } }),
        );
      },
      args: [domain],
    });
  } catch (err) {
    // Tab may not be ready; content script will catch on DOMContentLoaded
    console.warn("[SMWT] Could not dispatch lock event:", err.message);
  }
}

// ─── Message handler ──────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then(sendResponse)
    .catch((err) => {
      console.error("[SMWT] Message error:", err);
      sendResponse({ success: false, error: err.message });
    });
  return true; // Keep channel open for async
});

async function handleMessage(message, sender) {
  const { type, payload } = message;

  switch (type) {
    // ── Setup / Auth ─────────────────────────────────────────────────────────

    case MSG.IS_SETUP_COMPLETE: {
      const done = await StorageUtils.isSetupComplete();
      return { success: true, data: done };
    }

    case MSG.SET_PASSWORD: {
      // Initial password setup
      const { password } = payload;
      if (!password || password.length < 6) {
        return {
          success: false,
          error: "Password must be at least 6 characters",
        };
      }
      const { CryptoUtils } = await importCrypto();
      const hash = await CryptoUtils.hashPassword(password);
      await StorageUtils.setPasswordHash(hash);
      await StorageUtils.setSetupComplete(true);
      return { success: true };
    }

    case MSG.CHANGE_PASSWORD: {
      const { currentPassword, newPassword } = payload;
      if (!newPassword || newPassword.length < 6) {
        return {
          success: false,
          error: "New password must be at least 6 characters",
        };
      }
      const { CryptoUtils } = await importCrypto();
      const storedHash = await StorageUtils.getPasswordHash();
      const valid = await CryptoUtils.verifyPassword(
        currentPassword,
        storedHash,
      );
      if (!valid)
        return { success: false, error: "Current password is incorrect" };
      const newHash = await CryptoUtils.hashPassword(newPassword);
      await StorageUtils.setPasswordHash(newHash);
      await StorageUtils.clearAllSessions();
      return { success: true };
    }

    // ── Password Verification (from overlay) ─────────────────────────────────

    case MSG.VERIFY_PASSWORD: {
      const tabId = sender.tab?.id;
      if (!tabId) return { success: false, error: "No tab context" };

      // Check cooldown
      const attempts = failedAttempts.get(tabId) || {
        count: 0,
        lockedUntil: 0,
      };
      if (attempts.lockedUntil > Date.now()) {
        const secs = Math.ceil((attempts.lockedUntil - Date.now()) / 1000);
        return {
          success: false,
          error: `Too many attempts. Wait ${secs}s`,
          cooldown: true,
        };
      }

      const { CryptoUtils } = await importCrypto();
      const storedHash = await StorageUtils.getPasswordHash();
      if (!storedHash) return { success: false, error: "No password set" };

      const valid = await CryptoUtils.verifyPassword(
        payload.password,
        storedHash,
      );

      if (valid) {
        // Clear failed attempts
        failedAttempts.delete(tabId);

        // Create session
        const settings = await StorageUtils.getSettings();
        const token = CryptoUtils.generateSessionToken();
        const expiresAt =
          settings.autoLockTimeout > 0
            ? Date.now() + settings.autoLockTimeout * 60 * 1000
            : null;
        await StorageUtils.setSession(tabId, token, expiresAt);
        tabStates.set(tabId, {
          ...(tabStates.get(tabId) || {}),
          locked: false,
        });

        return { success: true };
      } else {
        // Track failed attempt
        const settings = await StorageUtils.getSettings();
        attempts.count = (attempts.count || 0) + 1;
        if (attempts.count >= settings.failedAttemptLimit) {
          attempts.lockedUntil =
            Date.now() + settings.cooldownMinutes * 60 * 1000;
          attempts.count = 0;
        }
        failedAttempts.set(tabId, attempts);
        return {
          success: false,
          error: "Incorrect password",
          attemptsLeft: settings.failedAttemptLimit - attempts.count,
        };
      }
    }

    // ── Lock / Unlock ────────────────────────────────────────────────────────

    case MSG.LOCK_TAB: {
      const lockTabId = payload?.tabId || sender.tab?.id;
      if (lockTabId) {
        await StorageUtils.removeSession(lockTabId);
        const state = tabStates.get(lockTabId) || {};
        tabStates.set(lockTabId, { ...state, locked: true });

        // Get the tab URL to re-inject
        const tab = await chrome.tabs.get(lockTabId).catch(() => null);
        if (tab) {
          await injectOverlay(
            lockTabId,
            DomainMatcher.extractHostname(tab.url),
          );
        }
      }
      return { success: true };
    }

    case MSG.UNLOCK_TAB: {
      const unlockTabId = payload?.tabId;
      if (unlockTabId) {
        await StorageUtils.removeSession(unlockTabId);
      }
      return { success: true };
    }

    // ── Site Management ──────────────────────────────────────────────────────

    case MSG.GET_SITES: {
      const sites = await StorageUtils.getProtectedSites();
      return { success: true, data: sites };
    }

    case MSG.ADD_SITE: {
      const { domain } = payload;
      const normalized = DomainMatcher.normalizeInput(domain);
      const validation = DomainMatcher.validatePattern(normalized);
      if (!validation.valid) return { success: false, error: validation.error };
      const updated = await StorageUtils.addProtectedSite(normalized);
      return { success: true, data: updated };
    }

    case MSG.REMOVE_SITE: {
      const updated = await StorageUtils.removeProtectedSite(payload.domain);
      return { success: true, data: updated };
    }

    // ── Settings ─────────────────────────────────────────────────────────────

    case MSG.GET_SETTINGS: {
      const settings = await StorageUtils.getSettings();
      const active = await StorageUtils.isProtectionActive();
      return { success: true, data: { ...settings, protectionActive: active } };
    }

    case MSG.SET_SETTINGS: {
      const updated = await StorageUtils.setSettings(payload);
      return { success: true, data: updated };
    }

    case MSG.TOGGLE_PROTECTION: {
      const current = await StorageUtils.isProtectionActive();
      await StorageUtils.setProtectionActive(!current);
      return { success: true, data: { active: !current } };
    }

    // ── Status check from content script ────────────────────────────────────

    case MSG.GET_STATUS: {
      const tabId = sender.tab?.id;
      const setupDone = await StorageUtils.isSetupComplete();
      const isActive = await StorageUtils.isProtectionActive();
      const sites = await StorageUtils.getProtectedSites();
      const url = sender.tab?.url || "";
      const isProtected = DomainMatcher.isProtected(url, sites);
      const session = tabId ? await StorageUtils.getSession(tabId) : null;
      return {
        success: true,
        data: {
          setupComplete: setupDone,
          protectionActive: isActive,
          isProtected,
          isLocked: isProtected && !session,
          domain: DomainMatcher.extractHostname(url),
        },
      };
    }

    // ── Export / Import ──────────────────────────────────────────────────────

    case MSG.EXPORT_SETTINGS: {
      const exported = await StorageUtils.exportSettings();
      return { success: true, data: exported };
    }

    case MSG.IMPORT_SETTINGS: {
      await StorageUtils.importSettings(payload.data);
      return { success: true };
    }

    // ── Reset ────────────────────────────────────────────────────────────────

    case MSG.RESET_EXTENSION: {
      // Requires password verification first
      const { CryptoUtils } = await importCrypto();
      const storedHash = await StorageUtils.getPasswordHash();
      const valid = await CryptoUtils.verifyPassword(
        payload.password,
        storedHash,
      );
      if (!valid) return { success: false, error: "Incorrect password" };
      await StorageUtils.clear();
      tabStates.clear();
      failedAttempts.clear();
      return { success: true };
    }

    default:
      return { success: false, error: `Unknown message type: ${type}` };
  }
}

// ─── Dynamic import of crypto (not a module in all contexts) ─────────────────

async function importCrypto() {
  // Use inline implementation so we don't need a module import here
  return {
    CryptoUtils: {
      async hashPassword(password, saltHex = null) {
        const encoder = new TextEncoder();
        let saltBytes;
        if (saltHex) {
          saltBytes = _hexToBytes(saltHex);
        } else {
          saltBytes = crypto.getRandomValues(new Uint8Array(16));
        }
        const keyMaterial = await crypto.subtle.importKey(
          "raw",
          encoder.encode(password),
          { name: "PBKDF2" },
          false,
          ["deriveBits"],
        );
        const derivedBits = await crypto.subtle.deriveBits(
          {
            name: "PBKDF2",
            salt: saltBytes,
            iterations: 310000,
            hash: "SHA-256",
          },
          keyMaterial,
          256,
        );
        return `${_bytesToHex(saltBytes)}:${_bytesToHex(new Uint8Array(derivedBits))}`;
      },
      async verifyPassword(password, storedHash) {
        try {
          const [saltHex] = storedHash.split(":");
          if (!saltHex) return false;
          const encoder = new TextEncoder();
          const saltBytes = _hexToBytes(saltHex);
          const keyMaterial = await crypto.subtle.importKey(
            "raw",
            encoder.encode(password),
            { name: "PBKDF2" },
            false,
            ["deriveBits"],
          );
          const derivedBits = await crypto.subtle.deriveBits(
            {
              name: "PBKDF2",
              salt: saltBytes,
              iterations: 310000,
              hash: "SHA-256",
            },
            keyMaterial,
            256,
          );
          const newHash = `${_bytesToHex(saltBytes)}:${_bytesToHex(new Uint8Array(derivedBits))}`;
          // Constant-time compare
          if (newHash.length !== storedHash.length) return false;
          let diff = 0;
          for (let i = 0; i < newHash.length; i++)
            diff |= newHash.charCodeAt(i) ^ storedHash.charCodeAt(i);
          return diff === 0;
        } catch {
          return false;
        }
      },
      generateSessionToken() {
        return _bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
      },
    },
  };
}

function _bytesToHex(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
function _hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2)
    bytes[i / 2] = parseInt(hex.substr(i, 2), 16);
  return bytes;
}
