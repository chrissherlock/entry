/**
 * Per-System Local Configuration & Standardized Health Helper
 * (`packages/shared-config/index.js`).
 *
 * Each satellite module owns and validates its own local configuration inside
 * its isolated SQLite database (`app_config` table) and exposes standardized
 * `/health` and `/api/v1/config` endpoints for the Entry.ERP sidebar hub and
 * central diagnostics view.
 */

import { withTransaction, utcNowIso } from '../../src/models/ledger/db.js';
import { actorHasPermission } from '../../src/models/auth/permissions.js';
export {
  UntrustedServiceUrlError,
  assertTrustedServiceUrl,
  resolveTrustedErpBooksBaseUrl,
  resolveTrustedErpTreasuryBaseUrl,
  resolveTrustedErpPayablesBaseUrl,
  signModuleDispatchHeader,
  verifyModuleDispatchHeader,
} from './trusted-url.js';

export function ensureLocalConfigTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_config (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
  `);
}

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
    const isAllowed =
      u.activeDuty === 'admin' ||
      u.role === 'admin' ||
      u.role === 'owner' ||
      actorHasPermission(u, 'settings.system');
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
