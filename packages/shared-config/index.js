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

const SENSITIVE_CONFIG_KEY_SEGMENTS = [
  'password', 'passwd', 'pwd', 'secret', 'token', 'credentials', 'credential',
  'authorization', 'cookie', 'bearer', 'private-key', 'privatekey', 'api-key',
  'apikey', 'access-key', 'accesskey', 'client-secret', 'signing-key', 'signingkey',
  'hmac-secret', 'hmacsecret', 'refresh-token', 'session-key', 'master-key',
];
const SENSITIVE_CONFIG_VALUE_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /\b(?:sk|pk)_(?:live|test)_[A-Za-z0-9]{12,}\b/,
  /\bent_[A-Za-z0-9._-]{20,}\b/,
];

export class LocalConfigSecretError extends Error {
  constructor(message = 'Secret material must not be stored in ordinary module app_config settings.') {
    super(message);
    this.name = 'LocalConfigSecretError';
    this.status = 400;
    this.code = 'CONFIG_SECRET_FORBIDDEN';
  }
}

function normalizeConfigKey(key) {
  return String(key || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .toLowerCase();
}

export function isSensitiveConfigKey(key) {
  const tokens = normalizeConfigKey(key).split('-').filter(Boolean);
  if (tokens.length === 0) return false;
  const normalized = tokens.join('-');
  if (SENSITIVE_CONFIG_KEY_SEGMENTS.some((segment) => normalized === segment || normalized.endsWith(`-${segment}`))) {
    return true;
  }
  return tokens.some((token) => ['password', 'passwd', 'secret', 'token', 'credential', 'credentials', 'authorization', 'cookie', 'pwd'].includes(token));
}

export function containsSensitiveConfigValue(value) {
  if (typeof value === 'string') {
    return SENSITIVE_CONFIG_VALUE_PATTERNS.some((pattern) => pattern.test(value.trim()));
  }
  if (Array.isArray(value)) return value.some((item) => containsSensitiveConfigValue(item));
  if (value && typeof value === 'object') {
    return Object.entries(value).some(([key, nested]) =>
      isSensitiveConfigKey(key) || containsSensitiveConfigValue(nested)
    );
  }
  return false;
}

export function assertLocalConfigHasNoSecrets(patch = {}) {
  for (const [key, value] of Object.entries(patch || {})) {
    if (value === undefined) continue;
    if (isSensitiveConfigKey(key)) {
      throw new LocalConfigSecretError(`Configuration key "${key}" is secret-like and is forbidden in ordinary module app_config settings.`);
    }
    if (containsSensitiveConfigValue(value)) {
      throw new LocalConfigSecretError(`Configuration key "${key}" contains credential, token or private-key material forbidden in ordinary module app_config settings.`);
    }
  }
}

function redactConfigValue(value, key = null) {
  if (key && isSensitiveConfigKey(key)) return '[REDACTED]';
  if (typeof value === 'string' && containsSensitiveConfigValue(value)) return '[REDACTED]';
  if (Array.isArray(value)) return value.map((item) => redactConfigValue(item, null));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([nestedKey, nestedValue]) => [
      nestedKey,
      redactConfigValue(nestedValue, nestedKey),
    ]));
  }
  return value;
}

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
  assertProductionSecretProvisioning,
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
    let parsed;
    try {
      parsed = JSON.parse(row.valueJson);
    } catch {
      parsed = row.valueJson;
    }
    merged[row.key] = redactConfigValue(parsed, row.key);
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
  assertLocalConfigHasNoSecrets(patch);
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
    try {
      const ctx = getContext(req);
      const db = getDb(ctx);
      const config = saveLocalConfig(db, req.body ?? {}, { defaults, allowedKeys });
      res.json({
        app: appKey,
        name: appName,
        systemSlug: ctx.slug,
        config,
      });
    } catch (error) {
      if (error instanceof LocalConfigSecretError) {
        return res.status(400).json({ error: error.message, code: error.code });
      }
      throw error;
    }
  });
}
