/**
 * Secure My Web Tab - Storage Utilities
 * Centralized access layer for chrome.storage.local
 * Never logs or exposes sensitive data
 */

"use strict";

const STORAGE_KEYS = {
  PASSWORD_HASH: "smwt_password_hash",
  PROTECTED_SITES: "smwt_protected_sites",
  SETTINGS: "smwt_settings",
  SESSIONS: "smwt_sessions",
  PROTECTION_ACTIVE: "smwt_protection_active",
  SETUP_COMPLETE: "smwt_setup_complete",
  THEME: "smwt_theme",
  LOCALE: "smwt_locale",
};

const DEFAULT_SETTINGS = {
  autoLockTimeout: 5, // minutes; 0 = never
  lockOnTabSwitch: true,
  lockOnBrowserStart: true,
  failedAttemptLimit: 5,
  cooldownMinutes: 2,
  showSiteNameOnLock: true,
  overlayTheme: "dark", // 'dark' | 'light'
  locale: "en",
};

const StorageUtils = {
  // ─── Core get/set ─────────────────────────────────────────────────────────

  async get(keys) {
    return new Promise((resolve, reject) => {
      chrome.storage.local.get(keys, (result) => {
        if (chrome.runtime.lastError) {
          reject(chrome.runtime.lastError);
        } else {
          resolve(result);
        }
      });
    });
  },

  async set(data) {
    return new Promise((resolve, reject) => {
      chrome.storage.local.set(data, () => {
        if (chrome.runtime.lastError) {
          reject(chrome.runtime.lastError);
        } else {
          resolve();
        }
      });
    });
  },

  async remove(keys) {
    return new Promise((resolve, reject) => {
      chrome.storage.local.remove(keys, () => {
        if (chrome.runtime.lastError) {
          reject(chrome.runtime.lastError);
        } else {
          resolve();
        }
      });
    });
  },

  async clear() {
    return new Promise((resolve, reject) => {
      chrome.storage.local.clear(() => {
        if (chrome.runtime.lastError) {
          reject(chrome.runtime.lastError);
        } else {
          resolve();
        }
      });
    });
  },

  // ─── Password ─────────────────────────────────────────────────────────────

  async getPasswordHash() {
    const result = await StorageUtils.get(STORAGE_KEYS.PASSWORD_HASH);
    return result[STORAGE_KEYS.PASSWORD_HASH] || null;
  },

  async setPasswordHash(hash) {
    await StorageUtils.set({ [STORAGE_KEYS.PASSWORD_HASH]: hash });
  },

  async clearPasswordHash() {
    await StorageUtils.remove(STORAGE_KEYS.PASSWORD_HASH);
  },

  // ─── Protected sites ──────────────────────────────────────────────────────

  async getProtectedSites() {
    const result = await StorageUtils.get(STORAGE_KEYS.PROTECTED_SITES);
    return result[STORAGE_KEYS.PROTECTED_SITES] || [];
  },

  async setProtectedSites(sites) {
    // Sanitize: remove duplicates, trim whitespace, lowercase
    const cleaned = [
      ...new Set(
        sites.map((s) => s.trim().toLowerCase()).filter((s) => s.length > 0),
      ),
    ];
    await StorageUtils.set({ [STORAGE_KEYS.PROTECTED_SITES]: cleaned });
    return cleaned;
  },

  async addProtectedSite(domain) {
    const sites = await StorageUtils.getProtectedSites();
    const clean = domain.trim().toLowerCase();
    if (!sites.includes(clean) && clean.length > 0) {
      sites.push(clean);
      await StorageUtils.setProtectedSites(sites);
    }
    return sites;
  },

  async removeProtectedSite(domain) {
    const sites = await StorageUtils.getProtectedSites();
    const clean = domain.trim().toLowerCase();
    const updated = sites.filter((s) => s !== clean);
    await StorageUtils.setProtectedSites(updated);
    return updated;
  },

  // ─── Settings ─────────────────────────────────────────────────────────────

  async getSettings() {
    const result = await StorageUtils.get(STORAGE_KEYS.SETTINGS);
    return Object.assign(
      {},
      DEFAULT_SETTINGS,
      result[STORAGE_KEYS.SETTINGS] || {},
    );
  },

  async setSettings(settings) {
    const current = await StorageUtils.getSettings();
    const merged = Object.assign({}, current, settings);
    await StorageUtils.set({ [STORAGE_KEYS.SETTINGS]: merged });
    return merged;
  },

  // ─── Sessions ─────────────────────────────────────────────────────────────

  async getSessions() {
    const result = await StorageUtils.get(STORAGE_KEYS.SESSIONS);
    return result[STORAGE_KEYS.SESSIONS] || {};
  },

  async setSession(tabId, token, expiresAt) {
    const sessions = await StorageUtils.getSessions();
    sessions[tabId] = { token, expiresAt, createdAt: Date.now() };
    await StorageUtils.set({ [STORAGE_KEYS.SESSIONS]: sessions });
  },

  async getSession(tabId) {
    const sessions = await StorageUtils.getSessions();
    const session = sessions[tabId];
    if (!session) return null;

    // Check expiry
    if (session.expiresAt && Date.now() > session.expiresAt) {
      await StorageUtils.removeSession(tabId);
      return null;
    }
    return session;
  },

  async removeSession(tabId) {
    const sessions = await StorageUtils.getSessions();
    delete sessions[tabId];
    await StorageUtils.set({ [STORAGE_KEYS.SESSIONS]: sessions });
  },

  async clearAllSessions() {
    await StorageUtils.set({ [STORAGE_KEYS.SESSIONS]: {} });
  },

  async cleanExpiredSessions() {
    const sessions = await StorageUtils.getSessions();
    const now = Date.now();
    let changed = false;
    for (const [tabId, session] of Object.entries(sessions)) {
      if (session.expiresAt && now > session.expiresAt) {
        delete sessions[tabId];
        changed = true;
      }
    }
    if (changed) {
      await StorageUtils.set({ [STORAGE_KEYS.SESSIONS]: sessions });
    }
  },

  // ─── Protection toggle ────────────────────────────────────────────────────

  async isProtectionActive() {
    const result = await StorageUtils.get(STORAGE_KEYS.PROTECTION_ACTIVE);
    // Default ON if not set
    return result[STORAGE_KEYS.PROTECTION_ACTIVE] !== false;
  },

  async setProtectionActive(active) {
    await StorageUtils.set({ [STORAGE_KEYS.PROTECTION_ACTIVE]: active });
  },

  // ─── Setup state ──────────────────────────────────────────────────────────

  async isSetupComplete() {
    const result = await StorageUtils.get(STORAGE_KEYS.SETUP_COMPLETE);
    return result[STORAGE_KEYS.SETUP_COMPLETE] === true;
  },

  async setSetupComplete(complete) {
    await StorageUtils.set({ [STORAGE_KEYS.SETUP_COMPLETE]: complete });
  },

  // ─── Export / Import ──────────────────────────────────────────────────────

  async exportSettings() {
    const [sites, settings, active] = await Promise.all([
      StorageUtils.getProtectedSites(),
      StorageUtils.getSettings(),
      StorageUtils.isProtectionActive(),
    ]);
    return {
      version: "1.0.0",
      exportedAt: new Date().toISOString(),
      protectedSites: sites,
      settings,
      protectionActive: active,
    };
  },

  async importSettings(data) {
    if (!data || data.version !== "1.0.0") {
      throw new Error("Invalid or incompatible settings file");
    }
    if (Array.isArray(data.protectedSites)) {
      await StorageUtils.setProtectedSites(data.protectedSites);
    }
    if (data.settings && typeof data.settings === "object") {
      await StorageUtils.setSettings(data.settings);
    }
    if (typeof data.protectionActive === "boolean") {
      await StorageUtils.setProtectionActive(data.protectionActive);
    }
  },
};

// Export for background.js (module context)
export { StorageUtils, STORAGE_KEYS, DEFAULT_SETTINGS };
