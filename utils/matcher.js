/**
 * Secure My Web Tab - Domain Matcher
 * Supports exact domains and wildcard patterns like *.facebook.com
 */

"use strict";

const DomainMatcher = {
  /**
   * Check if a URL matches any of the protected site patterns
   * @param {string} url - Full URL to check
   * @param {string[]} patterns - Array of domain patterns
   * @returns {boolean}
   */
  isProtected(url, patterns) {
    if (!url || !patterns || patterns.length === 0) return false;

    let hostname;
    try {
      hostname = new URL(url).hostname.toLowerCase();
    } catch {
      return false;
    }

    // Strip 'www.' for comparison
    const bareHostname = hostname.replace(/^www\./, "");

    return patterns.some((pattern) =>
      DomainMatcher.matchesDomain(hostname, bareHostname, pattern),
    );
  },

  /**
   * Match a single hostname against a pattern
   * @param {string} hostname - e.g. "m.facebook.com"
   * @param {string} bareHostname - e.g. "m.facebook.com" (no www)
   * @param {string} pattern - e.g. "*.facebook.com" or "facebook.com"
   * @returns {boolean}
   */
  matchesDomain(hostname, bareHostname, pattern) {
    if (!pattern) return false;
    const p = pattern
      .trim()
      .toLowerCase()
      .replace(/^www\./, "");

    // Wildcard pattern: *.example.com
    if (p.startsWith("*.")) {
      const base = p.slice(2); // "example.com"
      // matches "sub.example.com" AND "example.com" itself
      return bareHostname === base || bareHostname.endsWith("." + base);
    }

    // Exact match (ignoring www)
    return bareHostname === p || hostname === p;
  },

  /**
   * Validate a domain pattern entered by the user
   * @param {string} pattern
   * @returns {{ valid: boolean, error?: string }}
   */
  validatePattern(pattern) {
    if (!pattern || pattern.trim().length === 0) {
      return { valid: false, error: "Pattern cannot be empty" };
    }

    const p = pattern.trim().toLowerCase();

    // Basic sanity checks
    if (p.includes(" ")) {
      return { valid: false, error: "Pattern cannot contain spaces" };
    }

    if (p.startsWith("*.")) {
      const base = p.slice(2);
      if (!DomainMatcher._isValidDomain(base)) {
        return { valid: false, error: "Invalid wildcard domain pattern" };
      }
      return { valid: true };
    }

    // Allow with or without protocol (strip protocol for check)
    const stripped = p.replace(/^https?:\/\//, "").split("/")[0];
    if (!DomainMatcher._isValidDomain(stripped)) {
      return { valid: false, error: "Invalid domain name" };
    }

    return { valid: true };
  },

  /**
   * Normalize a user-entered domain to a clean pattern
   * @param {string} input
   * @returns {string}
   */
  normalizeInput(input) {
    let p = input.trim().toLowerCase();
    // Strip protocol
    p = p.replace(/^https?:\/\//, "");
    // Strip path
    p = p.split("/")[0];
    // Strip trailing dot
    p = p.replace(/\.$/, "");
    return p;
  },

  /**
   * Validate that a string looks like a domain
   * @param {string} domain
   * @returns {boolean}
   */
  _isValidDomain(domain) {
    if (!domain) return false;
    // Must have at least one dot, and valid characters
    const re = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
    return re.test(domain);
  },

  /**
   * Extract hostname from URL safely
   * @param {string} url
   * @returns {string|null}
   */
  extractHostname(url) {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch {
      return null;
    }
  },
};

export { DomainMatcher };
