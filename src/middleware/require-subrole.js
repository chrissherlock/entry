/**
 * Subrole-First Express Authorization Middleware (`src/middleware/require-subrole.js`, ADR-0035)
 *
 * Guards Express routes directly against canonical Resource Subrole keys from
 * `SUBROLE_REGISTRY` (fail-fast at route registration on unknown subrole keys,
 * fail-closed HTTP 403 `MISSING_SUBROLE` at request time, preserving ADR-0005
 * Admin Duty isolation).
 */

import { SUBROLE_REGISTRY } from '../models/auth/subrole-registry.js';

export function actorSatisfiesSubrole(actorCapabilities, requiredSubroleKey) {
  const sr = SUBROLE_REGISTRY[requiredSubroleKey];
  if (!sr || sr.capabilities.length === 0) return false;
  const capSet = actorCapabilities instanceof Set
    ? actorCapabilities
    : new Set(Array.isArray(actorCapabilities) ? actorCapabilities : []);
  return sr.capabilities.every((cap) => capSet.has(cap));
}

export function createRequireSubroleMiddleware(resolveRequestCapabilities) {
  if (typeof resolveRequestCapabilities !== 'function') {
    throw new Error('createRequireSubroleMiddleware requires a resolveRequestCapabilities(req) function.');
  }

  /**
   * Returns an Express middleware requiring the authenticated caller to satisfy
   * at least one of the specified canonical Subrole key(s).
   *
   * @param {string|string[]} requiredSubroles - Canonical subrole key or array of acceptable subrole keys
   * @param {{ allowAdminDuty?: boolean }} [options]
   */
  return function requireSubrole(requiredSubroles, { allowAdminDuty = false } = {}) {
    const keys = (Array.isArray(requiredSubroles) ? requiredSubroles : [requiredSubroles])
      .map((k) => String(k || '').trim())
      .filter(Boolean);

    if (keys.length === 0) {
      throw new Error('requireSubrole() requires at least one canonical subrole key.');
    }
    for (const k of keys) {
      if (!SUBROLE_REGISTRY[k] || SUBROLE_REGISTRY[k].capabilities.length === 0) {
        throw new Error(`requireSubrole(): unknown or empty canonical subrole key "${k}".`);
      }
    }

    return function subroleGuard(req, res, next) {
      if (!req.user) {
        return res.status(401).json({ error: 'Authentication required.', code: 'UNAUTHENTICATED' });
      }
      const resolved = resolveRequestCapabilities(req) || {};
      const activeDuty = String(resolved.activeDuty || req.user.activeDuty || 'operational').toLowerCase();
      const isAdminDuty = activeDuty === 'admin';

      if (allowAdminDuty && isAdminDuty && (req.user.hasAdminDuty || req.user.role === 'admin' || req.user.isAdmin)) {
        return next();
      }

      const capSet = new Set(Array.isArray(resolved.capabilities) ? resolved.capabilities : []);
      const matched = keys.some((k) => actorSatisfiesSubrole(capSet, k));
      if (!matched) {
        const labels = keys.map((k) => SUBROLE_REGISTRY[k]?.label || k);
        return res.status(403).json({
          error: `Insufficient authority. Requires subrole: ${labels.join(' or ')}.`,
          code: 'MISSING_SUBROLE',
          requiredSubroles: keys,
        });
      }
      return next();
    };
  };
}
