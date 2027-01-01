/**
 * Per-System Local Configuration & Standardized Health Helper
 * (`packages/shared-config/index.js`).
 *
 * Satellite modules that require local settings may own and validate them in
 * an isolated SQLite `app_config` table and opt into standardized `/health` and
 * `/api/v1/config` endpoints. Adoption is optional; modules without a local
 * configuration surface may expose their own health route without this helper.
 */

import { withTransaction, utcNowIso } from '../shared-runtime/index.js';

function defaultHasPermission(actor, permission) {
  if (!actor || typeof actor !== 'object') return false;
  if (actor.role === 'owner' || actor.role === 'admin') return true;
  return Array.isArray(actor.permissions) && actor.permissions.includes(permission);
}
export {
  UntrustedServiceUrlError,
  assertTrustedServiceUrl,
  resolveTrustedErpBooksBaseUrl,
  resolveTrustedTreasuryBaseUrl,
  assertCrossModuleKeyDomainSeparation,
  CROSS_MODULE_ENVELOPE_HEADER,
  signCrossModuleEnvelope,
  verifyCrossModuleEnvelope,
  signModuleDispatchHeader,
  verifyModuleDispatchHeader,
  SUPPORTED_PROVENANCE_ACTOR_TYPES,
  normalizeProvenanceEnvelope,
  buildProvenanceEnvelopeFromActor,
  serializeProvenanceEnvelope,
  computeProvenanceDigest,
  signModuleProvenanceHeader,
  verifyModuleProvenanceHeader,
} from './trusted-url.js';

/**
 * Ensure the local `app_config` key-value table exists in a module SQLite database.
 *
 * @param {import('node:sqlite').DatabaseSync} db - Module SQLite database handle.
 * @returns {void}
 */
export function ensureLocalConfigTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_config (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
  `);
}

/**
 * Read all stored local module configuration keys merged over caller-supplied defaults.
 *
 * @param {import('node:sqlite').DatabaseSync} db - Module SQLite database handle.
 * @param {Record<string, unknown>} [defaults={}] - Fallback values for unset keys.
 * @returns {Record<string, unknown>} Merged configuration object.
 */
export function getLocalConfig(db, defaults = {}) {
  ensureLocalConfigTable(db);
  const rows = db.prepare('SELECT key, value_json AS valueJson FROM app_config').all();
  const merged = { ...defaults };
  for (const row of rows) {
    try {
      merged[row.key] = JSON.parse(row.valueJson);
    } catch {
      merged[row.key] = row.valueJson;
    }
  }
  return merged;
}

/**
 * Persist a partial local configuration update inside a single transaction.
 *
 * @param {import('node:sqlite').DatabaseSync} db - Module SQLite database handle.
 * @param {Record<string, unknown>} [patch={}] - Key-value updates to persist; `undefined` values are skipped.
 * @param {{ defaults?: Record<string, unknown>, allowedKeys?: Iterable<string>|null }} [options={}] - Optional default values and allow-list of writable keys.
 * @returns {Record<string, unknown>} Updated configuration merged with `defaults`.
 */
export function saveLocalConfig(db, patch = {}, { defaults = {}, allowedKeys = null } = {}) {
  ensureLocalConfigTable(db);
  const allowed = allowedKeys ? new Set(allowedKeys) : null;
  const now = utcNowIso();
  withTransaction(db, () => {
    const stmt = db.prepare(`
      INSERT INTO app_config (key, value_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `);
    for (const [key, val] of Object.entries(patch || {})) {
      if (allowed && !allowed.has(key)) continue;
      if (val === undefined) continue;
      stmt.run(key, JSON.stringify(val), now);
    }
  });
  return getLocalConfig(db, defaults);
}

/**
 * Mount standardized `/health` and `/api/v1/config` (`GET`/`PUT`) endpoints on a module router.
 *
 * @param {import('express').Router} router - Express router receiving the module endpoints.
 * @param {{
 *   appKey: string,
 *   appName: string,
 *   getContext: (req: import('express').Request) => { slug?: string },
 *   getDb: (ctx: { slug?: string }) => import('node:sqlite').DatabaseSync,
 *   defaults?: Record<string, unknown>,
 *   allowedKeys?: Iterable<string>|null,
 *   requireAuth: import('express').RequestHandler,
 *   requireAppAccess?: import('express').RequestHandler|null,
 *   requirePermission?: import('express').RequestHandler,
 *   hasPermission?: ((actor: Record<string, unknown>, permission: string) => boolean)|null,
 * }} options - Module endpoint configuration and injected authorization adapters.
 * @returns {void}
 */
export function mountStandardModuleEndpoints(
  router,
  {
    appKey,
    appName,
    getContext,
    getDb,
    defaults = {},
    allowedKeys = null,
    requireAuth,
    requireAppAccess = null,
    requirePermission,
    hasPermission = null,
  }
) {
  router.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      app: appKey,
      name: appName,
      timestamp: utcNowIso(),
    });
  });

  const appAccessMw = requireAppAccess ? [requireAppAccess] : [];

  router.get('/api/v1/config', requireAuth, ...appAccessMw, (req, res) => {
    const ctx = getContext(req);
    const db = getDb(ctx);
    res.json({
      app: appKey,
      name: appName,
      systemSlug: ctx.slug,
      config: getLocalConfig(db, defaults),
    });
  });

  // Require Admin Duty, Owner, or settings.system to mutate module configuration (#86)
  const requireConfigWrite = (req, res, next) => {
    const u = req.user;
    if (!u) return res.status(401).json({ error: 'Authentication required.' });
    const checkPerm = typeof hasPermission === 'function' ? hasPermission : defaultHasPermission;
    const isAllowed =
      u.activeDuty === 'admin' ||
      u.role === 'admin' ||
      u.role === 'owner' ||
      checkPerm(u, 'settings.system');
    if (!isAllowed) {
      return res.status(403).json({
        error: 'Administrator or Owner privileges are required to modify module configuration.',
        code: 'CONFIG_WRITE_FORBIDDEN',
      });
    }
    return next();
  };

  router.put('/api/v1/config', requireAuth, ...appAccessMw, requireConfigWrite, (req, res) => {
    const ctx = getContext(req);
    const db = getDb(ctx);
    const config = saveLocalConfig(db, req.body ?? {}, { defaults, allowedKeys });
    res.json({
      app: appKey,
      name: appName,
      systemSlug: ctx.slug,
      config,
    });
  });
}
