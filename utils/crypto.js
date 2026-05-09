/**
 * Secure My Web Tab - Crypto Utilities
 * All password operations use Web Crypto API (crypto.subtle)
 * Passwords are NEVER stored in plain text
 */

"use strict";

const CryptoUtils = {
  /**
   * Hash a password using PBKDF2 with SHA-256
   * Returns a hex string of: salt(32 hex) + ":" + hash(64 hex)
   * @param {string} password - Plain text password
   * @param {string|null} saltHex - Existing salt hex (for verification), or null to generate new
   * @returns {Promise<string>} - "saltHex:hashHex"
   */
  async hashPassword(password, saltHex = null) {
    const encoder = new TextEncoder();

    // Generate or reuse salt
    let saltBytes;
    if (saltHex) {
      saltBytes = CryptoUtils._hexToBytes(saltHex);
    } else {
      saltBytes = crypto.getRandomValues(new Uint8Array(16));
    }

    // Import password as a key
    const keyMaterial = await crypto.subtle.importKey(
      "raw",
      encoder.encode(password),
      { name: "PBKDF2" },
      false,
      ["deriveBits"],
    );

    // Derive bits using PBKDF2
    const derivedBits = await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt: saltBytes,
        iterations: 310000, // OWASP recommended minimum for PBKDF2-SHA256
        hash: "SHA-256",
      },
      keyMaterial,
      256, // 32 bytes = 256 bits
    );

    const hashHex = CryptoUtils._bytesToHex(new Uint8Array(derivedBits));
    const saltHexFinal = CryptoUtils._bytesToHex(saltBytes);

    return `${saltHexFinal}:${hashHex}`;
  },

  /**
   * Verify a plain text password against a stored hash
   * @param {string} password - Plain text password to verify
   * @param {string} storedHash - Stored hash in "saltHex:hashHex" format
   * @returns {Promise<boolean>}
   */
  async verifyPassword(password, storedHash) {
    try {
      const [saltHex] = storedHash.split(":");
      if (!saltHex) return false;

      const newHash = await CryptoUtils.hashPassword(password, saltHex);

      // Constant-time comparison to prevent timing attacks
      return CryptoUtils._constantTimeEqual(newHash, storedHash);
    } catch {
      return false;
    }
  },

  /**
   * Generate a cryptographically secure random session token
   * @returns {string} - Random hex token
   */
  generateSessionToken() {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return CryptoUtils._bytesToHex(bytes);
  },

  /**
   * Constant-time string comparison (prevents timing attacks)
   * @param {string} a
   * @param {string} b
   * @returns {boolean}
   */
  _constantTimeEqual(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
      diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
  },

  /**
   * Convert Uint8Array to hex string
   * @param {Uint8Array} bytes
   * @returns {string}
   */
  _bytesToHex(bytes) {
    return Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  },

  /**
   * Convert hex string to Uint8Array
   * @param {string} hex
   * @returns {Uint8Array}
   */
  _hexToBytes(hex) {
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < hex.length; i += 2) {
      bytes[i / 2] = parseInt(hex.substr(i, 2), 16);
    }
    return bytes;
  },
};

// Export for module usage
if (typeof module !== "undefined" && module.exports) {
  module.exports = CryptoUtils;
}
