/**
 * Shared Identity & Unified Context Envelope (`packages/shared-identity/index.js`).
 *
 * Provides a dedicated shared SQLite user/session store (`<dataDir>/identity.db`)
 * plus HMAC-SHA256 signed `erp2` context tokens carrying the canonical typed
 * identity envelope `{ tenantErpGuid, principalType, principalId }` alongside
 * descriptive session/context claims so `erp.books` and standalone Express
 * satellite services (such as `erp.leasing`) share one consistent
 * authentication and entity/ledger scoping boundary.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword, verifyPassword, withTransaction, utcNowIso } from '../shared-runtime/index.js';

export const SHARED_SESSION_COOKIE = 'erp_shared_session';
export const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function base64UrlEncode(bufOrStr) {
  return Buffer.from(bufOrStr)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(str) {
  const padded = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
}

/**
 * Ensure the shared `shared_users` and `shared_sessions` tables and indexes exist.
 *
 * @param {import('node:sqlite').DatabaseSync} db - Shared identity SQLite database handle.
 * @returns {void}
 */
export function ensureIdentitySchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS shared_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      email TEXT NOT NULL DEFAULT '',
      display_name TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      roles_json TEXT NOT NULL DEFAULT '["owner"]',
      all_apps_access INTEGER NOT NULL DEFAULT 1 CHECK (all_apps_access IN (0, 1)),
      allowed_apps_json TEXT NOT NULL DEFAULT '[]',
      default_entity_id TEXT NOT NULL DEFAULT 'default',
      default_ledger_id INTEGER NOT NULL DEFAULT 1,
      is_disabled INTEGER NOT NULL DEFAULT 0 CHECK (is_disabled IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS shared_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES shared_users(id) ON DELETE CASCADE,
      active_entity_id TEXT NOT NULL DEFAULT 'default',
      active_ledger_id INTEGER NOT NULL DEFAULT 1,
      active_system_slug TEXT NOT NULL DEFAULT 'default',
      duty TEXT NOT NULL DEFAULT 'operator' CHECK (duty IN ('operator', 'admin')),
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS idx_shared_sessions_user ON shared_sessions(user_id);
  `);
}

/**
 * Open (or create) the shared identity SQLite database and apply its schema and pragmas.
 *
 * @param {string} dbPath - Filesystem path to the SQLite database, or `':memory:'`.
 * @returns {import('node:sqlite').DatabaseSync} Configured SQLite database handle.
 */
export function openIdentityDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  ensureIdentitySchema(db);
  return db;
}

const trustedRequestIdentityContexts = new WeakSet();

export function createTrustedIdentityContext(identityContext) {
  if (!identityContext || typeof identityContext !== 'object' || Array.isArray(identityContext)) {
    throw new TypeError('A trusted request identity context must be an object.');
  }
  const tenantErpGuid = String(identityContext.tenantErpGuid ?? '').trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(tenantErpGuid)) {
    throw new TypeError('A canonical tenant UUIDv4 is required for a trusted request identity context.');
  }
  const normalized = { tenantErpGuid };
  const principalType = identityContext.principalType == null
    ? ''
    : String(identityContext.principalType).trim();
  const principalId = identityContext.principalId == null
    ? ''
    : String(identityContext.principalId).trim();
  if (principalType || principalId) {
    if (!['human', 'integration'].includes(principalType)) {
      throw new TypeError('Only human and integration principals may enter a trusted request identity context.');
    }
    if (!/^[1-9][0-9]*$/.test(principalId) || !Number.isSafeInteger(Number(principalId))) {
      throw new TypeError('A canonical positive tenant-local principal ID is required.');
    }
    normalized.principalType = principalType;
    normalized.principalId = principalId;
  }
  const context = Object.freeze(normalized);
  trustedRequestIdentityContexts.add(context);
  return context;
}

export function isTrustedIdentityContext(identityContext) {
  return Boolean(
    identityContext &&
    typeof identityContext === 'object' &&
    trustedRequestIdentityContexts.has(identityContext)
  );
}

function normalizeTypedIdentityEnvelope(identityContext) {
  if (!identityContext || typeof identityContext !== 'object' || Array.isArray(identityContext)) {
    throw new TypeError('A trusted tenant-bound principal identity context is required to issue an erp2 token.');
  }
  const tenantErpGuid = String(identityContext.tenantErpGuid ?? '').trim().toLowerCase();
  const principalType = String(identityContext.principalType ?? '').trim();
  const principalId = String(identityContext.principalId ?? '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(tenantErpGuid)) {
    throw new TypeError('A canonical tenant UUIDv4 is required to issue an erp2 token.');
  }
  if (!['human', 'integration'].includes(principalType)) {
    throw new TypeError('Only human and integration principals may receive an erp2 token.');
  }
  if (!/^[1-9][0-9]*$/.test(principalId) || !Number.isSafeInteger(Number(principalId))) {
    throw new TypeError('A canonical positive tenant-local principal ID is required to issue an erp2 token.');
  }
  return Object.freeze({ tenantErpGuid, principalType, principalId });
}

function isNodeTestRunner() {
  return Boolean(
    process.env.NODE_TEST_CONTEXT ||
      (Array.isArray(process.execArgv) && process.execArgv.includes('--test'))
  );
}

export function resolveIdentitySigningSecret({
  signingSecret = '',
  nodeEnv = process.env.NODE_ENV,
  allowTestFallback = false,
} = {}) {
  const configured = String(signingSecret || process.env.ENTRY_IDENTITY_SECRET || '').trim();
  const isProd = String(nodeEnv || '').trim().toLowerCase() === 'production';
  const deterministicFallback = crypto.createHash('sha256').update('entry-erp-local-identity-secret').digest('hex');
  if (configured) {
    if (isProd && (
      configured.length < 32 ||
      configured === deterministicFallback ||
      configured === 'entry-erp-local-identity-secret'
    )) {
      throw new Error(
        'ENTRY_IDENTITY_SECRET must use high-entropy provisioned material in production; weak or source-known fallback is forbidden (ADR-0028).'
      );
    }
    return configured;
  }
  if (isProd && !allowTestFallback) {
    throw new Error(
      'ENTRY_IDENTITY_SECRET is required in production; deterministic fallback is forbidden (ADR-0028).'
    );
  }
  return deterministicFallback;
}

/**
 * Create the shared identity service for user management, sessions, and signed `erp2` context tokens.
 *
 * @param {import('node:sqlite').DatabaseSync} db - Shared identity SQLite database handle.
 * @param {{ signingSecret?: string, nodeEnv?: string, allowTestFallback?: boolean }} [options={}] - Optional HMAC signing secret override.
 * @returns {Record<string, Function>} Shared identity operations API.
 */
export function createSharedIdentity(
  db,
  { signingSecret = '', nodeEnv = process.env.NODE_ENV, allowTestFallback = isNodeTestRunner() } = {}
) {
  const secret = resolveIdentitySigningSecret({ signingSecret, nodeEnv, allowTestFallback });
  const revokedJtis = new Set();

  function revokeContextToken(jti) {
    const clean = String(jti || '').trim();
    if (!clean) return false;
    revokedJtis.add(clean);
    return true;
  }

  function isContextTokenRevoked(jti) {
    const clean = String(jti || '').trim();
    return Boolean(clean && revokedJtis.has(clean));
  }

  const ROLE_TOKEN_RE = /^[a-z0-9._:-]{1,64}$/i;

  function validateRolesArray(roles, source = 'roles') {
    if (!Array.isArray(roles) || roles.length === 0) {
      throw new TypeError(`Invalid ${source}: expected a non-empty array of role identifiers.`);
    }
    const normalized = [];
    for (const role of roles) {
      if (typeof role !== 'string' || !ROLE_TOKEN_RE.test(role.trim())) {
        throw new TypeError(`Invalid ${source}: every role entry must be a valid role identifier.`);
      }
      normalized.push(role.trim());
    }
    return normalized;
  }

  function parseRolesJson(rawJson) {
    if (typeof rawJson !== 'string' || !rawJson.trim()) {
      throw new TypeError('Invalid persisted roles_json: expected a non-empty JSON array of roles.');
    }
    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      throw new TypeError('Invalid persisted roles_json: malformed JSON.');
    }
    return validateRolesArray(parsed, 'persisted roles_json');
  }

  function mapUser(row) {
    if (!row) return null;
    const roles = parseRolesJson(row.rolesJson);
    let allowedAppKeys = [];
    try {
      const parsedApps = JSON.parse(row.allowedAppsJson || '[]');
      allowedAppKeys = Array.isArray(parsedApps) ? parsedApps : [];
    } catch {
      throw new TypeError('Invalid persisted allowed_apps_json: malformed JSON.');
    }
    return {
      userId: Number(row.id),
      username: row.username,
      email: row.email || '',
      displayName: row.displayName || row.username,
      roles,
      allAppsAccess: Boolean(row.allAppsAccess),
      allowedAppKeys,
      defaultEntityId: row.defaultEntityId || 'default',
      defaultLedgerId: Number(row.defaultLedgerId || 1),
      isDisabled: Boolean(row.isDisabled),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  function normalizeAccountingScope(scope) {
    if (scope === undefined || scope === null) return null;
    if (typeof scope !== 'object' || Array.isArray(scope)) {
      throw new TypeError('accountingScope must be an object when supplied.');
    }
    const version = Number(scope.version ?? 1);
    const entityRef = String(scope.entityRef ?? '').trim();
    const ledgerRef = String(scope.ledgerRef ?? '').trim();
    const ownershipAssignmentRef = String(scope.ownershipAssignmentRef ?? '').trim();
    const ownershipVersion = Number(scope.ownershipVersion);
    if (version !== 1) {
      throw new TypeError('Unsupported accountingScope version.');
    }
    if (!/^ae_[0-9a-f]{32}$/.test(entityRef)) {
      throw new TypeError('accountingScope.entityRef must be a canonical accounting-entity reference (ae_<32 hex>).');
    }
    if (!ledgerRef || ledgerRef.length > 160) {
      throw new TypeError('accountingScope.ledgerRef must be a non-empty ledger reference.');
    }
    if (!ownershipAssignmentRef || ownershipAssignmentRef.length > 160) {
      throw new TypeError('accountingScope.ownershipAssignmentRef must be a non-empty ownership assignment reference.');
    }
    if (!Number.isSafeInteger(ownershipVersion) || ownershipVersion <= 0) {
      throw new TypeError('accountingScope.ownershipVersion must be a positive integer.');
    }
    return {
      version: 1,
      entityRef,
      ledgerRef,
      ownershipAssignmentRef,
      ownershipVersion,
    };
  }

  function issueContextToken(claims, identityContext, ttlSeconds = 3600, options = {}) {
    const identity = normalizeTypedIdentityEnvelope(identityContext);
    if (!claims || typeof claims !== 'object' || Array.isArray(claims)) {
      throw new TypeError('Descriptive context claims are required to issue an erp2 token.');
    }
    const audienceRaw = options.audience ?? claims.audience ?? null;
    let audience = null;
    if (audienceRaw !== null && audienceRaw !== undefined && String(audienceRaw).trim() !== '') {
      audience = String(audienceRaw).trim();
      if (audience === '*' || audience.length > 120) {
        throw new TypeError('Token audience must be a specific non-wildcard module identifier.');
      }
    }
    const accountingScope = normalizeAccountingScope(options.accountingScope ?? claims.accountingScope ?? null);
    const validatedRoles = validateRolesArray(claims.roles, 'claims.roles');
    const nowSec = Math.floor(Date.now() / 1000);
    const payload = {
      tokenVersion: 2,
      jti: crypto.randomUUID(),
      ...identity,
      ...(audience ? { audience } : {}),
      ...(accountingScope ? { accountingScope } : {}),
      userId: claims.userId,
      username: claims.username,
      displayName: claims.displayName || claims.username,
      activeEntityId: String(claims.activeEntityId || 'default'),
      activeLedgerId: Number(claims.activeLedgerId || 1),
      activeSystemSlug: String(claims.activeSystemSlug || 'default'),
      duty: claims.duty === 'admin' ? 'admin' : 'operator',
      roles: validatedRoles,
      allAppsAccess: claims.allAppsAccess !== false,
      allowedAppKeys: Array.isArray(claims.allowedAppKeys) ? claims.allowedAppKeys : [],
      iat: nowSec,
      exp: nowSec + Math.max(60, Number(ttlSeconds || 3600)),
    };
    const encoded = base64UrlEncode(JSON.stringify(payload));
    const sig = base64UrlEncode(crypto.createHmac('sha256', secret).update(encoded).digest());
    return `erp2.${encoded}.${sig}`;
  }

  function verifyContextToken(token, options = {}) {
    if (typeof token !== 'string' || token.length > 16_384) return null;
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== 'erp2') return null;
    const [, encoded, sig] = parts;
    if (!/^[A-Za-z0-9_-]+$/.test(encoded) || !/^[A-Za-z0-9_-]+$/.test(sig)) return null;
    const expected = base64UrlEncode(crypto.createHmac('sha256', secret).update(encoded).digest());
    const suppliedSignature = Buffer.from(sig);
    const expectedSignature = Buffer.from(expected);
    if (
      suppliedSignature.length !== expectedSignature.length ||
      !crypto.timingSafeEqual(suppliedSignature, expectedSignature)
    ) return null;
    try {
      const decoded = base64UrlDecode(encoded);
      if (base64UrlEncode(decoded) !== encoded) return null;
      const payload = JSON.parse(decoded);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.tokenVersion !== 2) {
        return null;
      }
      const identity = normalizeTypedIdentityEnvelope(payload);
      if (
        payload.tenantErpGuid !== identity.tenantErpGuid ||
        payload.principalType !== identity.principalType ||
        payload.principalId !== identity.principalId
      ) return null;
      validateRolesArray(payload.roles, 'token roles');
      const nowSec = Math.floor(Date.now() / 1000);
      if (
        !Number.isSafeInteger(payload.iat) ||
        payload.iat <= 0 ||
        !Number.isSafeInteger(payload.exp) ||
        payload.iat > nowSec + 60 ||
        payload.exp <= nowSec ||
        payload.exp <= payload.iat
      ) return null;
      const expectedAudience = options?.expectedAudience ? String(options.expectedAudience).trim() : '';
      const requireAudience = Boolean(options?.requireAudience || expectedAudience);
      if (requireAudience) {
        const tokenAudience = typeof payload.audience === 'string' ? payload.audience.trim() : '';
        if (!tokenAudience || tokenAudience === '*') return null;
        if (expectedAudience && tokenAudience !== expectedAudience) return null;
      }
      const jti = typeof payload.jti === 'string' ? payload.jti.trim() : '';
      if (jti && (revokedJtis.has(jti) || (typeof options?.isRevoked === 'function' && options.isRevoked(jti)))) {
        return null;
      }
      return payload;
    } catch {
      return null;
    }
  }

  function upsertUser({
    username,
    email = '',
    displayName = '',
    password,
    roles = ['owner'],
    allAppsAccess = true,
    allowedAppKeys = [],
    defaultEntityId = 'default',
    defaultLedgerId = 1,
    isDisabled = false,
  } = {}) {
    const cleanUsername = String(username || '').trim();
    if (!cleanUsername) throw new Error('Username is required.');
    const now = utcNowIso();
    return withTransaction(db, () => {
      const existing = db
        .prepare('SELECT id, password_hash AS passwordHash FROM shared_users WHERE username = ?')
        .get(cleanUsername);
      const pwHash = password
        ? hashPassword(password)
        : existing?.passwordHash || hashPassword(crypto.randomBytes(16).toString('hex'));

      if (existing) {
        db.prepare(`
          UPDATE shared_users
          SET email = ?, display_name = ?, password_hash = ?, roles_json = ?,
              all_apps_access = ?, allowed_apps_json = ?, default_entity_id = ?,
              default_ledger_id = ?, is_disabled = ?, updated_at = ?
          WHERE id = ?
        `).run(
          String(email || '').trim(),
          String(displayName || cleanUsername).trim(),
          pwHash,
          JSON.stringify(Array.isArray(roles) ? roles : ['owner']),
          allAppsAccess ? 1 : 0,
          JSON.stringify(Array.isArray(allowedAppKeys) ? allowedAppKeys : []),
          String(defaultEntityId || 'default'),
          Number(defaultLedgerId || 1),
          isDisabled ? 1 : 0,
          now,
          existing.id
        );
        return getUserById(existing.id);
      }

      const info = db.prepare(`
        INSERT INTO shared_users (
          username, email, display_name, password_hash, roles_json,
          all_apps_access, allowed_apps_json, default_entity_id, default_ledger_id,
          is_disabled, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        cleanUsername,
        String(email || '').trim(),
        String(displayName || cleanUsername).trim(),
        pwHash,
        JSON.stringify(Array.isArray(roles) ? roles : ['owner']),
        allAppsAccess ? 1 : 0,
        JSON.stringify(Array.isArray(allowedAppKeys) ? allowedAppKeys : []),
        String(defaultEntityId || 'default'),
        Number(defaultLedgerId || 1),
        isDisabled ? 1 : 0,
        now,
        now
      );
      return getUserById(Number(info.lastInsertRowid));
    });
  }

  function getUserById(id) {
    const row = db
      .prepare(`
        SELECT id, username, email, display_name AS displayName, roles_json AS rolesJson,
               all_apps_access AS allAppsAccess, allowed_apps_json AS allowedAppsJson,
               default_entity_id AS defaultEntityId, default_ledger_id AS defaultLedgerId,
               is_disabled AS isDisabled, created_at AS createdAt, updated_at AS updatedAt
        FROM shared_users WHERE id = ?
      `)
      .get(Number(id));
    return mapUser(row);
  }

  function listUsers() {
    return db
      .prepare(`
        SELECT id, username, email, display_name AS displayName, roles_json AS rolesJson,
               all_apps_access AS allAppsAccess, allowed_apps_json AS allowedAppsJson,
               default_entity_id AS defaultEntityId, default_ledger_id AS defaultLedgerId,
               is_disabled AS isDisabled, created_at AS createdAt, updated_at AS updatedAt
        FROM shared_users ORDER BY username ASC
      `)
      .all()
      .map(mapUser);
  }

  function authenticate({ username, password, entityId, ledgerId, systemSlug = 'default', duty = 'operator', identityContext } = {}) {
    const row = db
      .prepare('SELECT id, password_hash AS passwordHash, is_disabled AS isDisabled FROM shared_users WHERE username = ?')
      .get(String(username || '').trim());
    if (!row || row.isDisabled) return null;
    if (!verifyPassword(String(password || ''), row.passwordHash)) return null;

    const user = getUserById(row.id);
    const trustedIdentity = normalizeTypedIdentityEnvelope(identityContext);
    const activeEntityId = String(entityId || user.defaultEntityId || 'default');
    const activeLedgerId = Number(ledgerId || user.defaultLedgerId || 1);
    const activeSystemSlug = String(systemSlug || 'default');
    const cleanDuty = duty === 'admin' ? 'admin' : 'operator';

    const rawToken = `shs_${crypto.randomBytes(24).toString('hex')}`;
    const expiresAt = new Date(Date.now() + DEFAULT_SESSION_TTL_MS).toISOString();

    withTransaction(db, () => {
      db.prepare(`
        INSERT INTO shared_sessions (
          token_hash, user_id, active_entity_id, active_ledger_id, active_system_slug, duty, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(sha256Hex(rawToken), user.userId, activeEntityId, activeLedgerId, activeSystemSlug, cleanDuty, expiresAt, utcNowIso());
    });

    const context = {
      userId: user.userId,
      username: user.username,
      displayName: user.displayName,
      activeEntityId,
      activeLedgerId,
      activeSystemSlug,
      duty: cleanDuty,
      roles: user.roles,
      allAppsAccess: user.allAppsAccess,
      allowedAppKeys: user.allowedAppKeys,
    };

    return {
      sessionToken: rawToken,
      contextToken: issueContextToken(context, trustedIdentity),
      context,
      expiresAt,
    };
  }

  function resolveSession(rawToken) {
    if (!rawToken) return null;
    const row = db
      .prepare(`
        SELECT s.user_id AS userId, s.active_entity_id AS activeEntityId,
               s.active_ledger_id AS activeLedgerId, s.active_system_slug AS activeSystemSlug,
               s.duty, s.expires_at AS expiresAt
        FROM shared_sessions s
        WHERE s.token_hash = ?
      `)
      .get(sha256Hex(rawToken));
    if (!row) return null;
    if (Date.parse(row.expiresAt) < Date.now()) {
      db.prepare('DELETE FROM shared_sessions WHERE token_hash = ?').run(sha256Hex(rawToken));
      return null;
    }
    const user = getUserById(row.userId);
    if (!user || user.isDisabled) return null;
    return {
      userId: user.userId,
      username: user.username,
      displayName: user.displayName,
      activeEntityId: row.activeEntityId,
      activeLedgerId: Number(row.activeLedgerId),
      activeSystemSlug: row.activeSystemSlug,
      duty: row.duty,
      roles: user.roles,
      allAppsAccess: user.allAppsAccess,
      allowedAppKeys: user.allowedAppKeys,
    };
  }

  function switchContext(rawToken, { activeEntityId, activeLedgerId, activeSystemSlug, identityContext } = {}) {
    const current = resolveSession(rawToken);
    if (!current) return null;
    const trustedIdentity = normalizeTypedIdentityEnvelope(identityContext);
    const nextEntity = activeEntityId !== undefined ? String(activeEntityId) : current.activeEntityId;
    const nextLedger = activeLedgerId !== undefined ? Number(activeLedgerId) : current.activeLedgerId;
    const nextSlug = activeSystemSlug !== undefined ? String(activeSystemSlug) : current.activeSystemSlug;
    withTransaction(db, () => {
      db.prepare(`
        UPDATE shared_sessions
        SET active_entity_id = ?, active_ledger_id = ?, active_system_slug = ?
        WHERE token_hash = ?
      `).run(nextEntity, nextLedger, nextSlug, sha256Hex(rawToken));
    });
    const updated = { ...current, activeEntityId: nextEntity, activeLedgerId: nextLedger, activeSystemSlug: nextSlug };
    return {
      context: updated,
      contextToken: issueContextToken(updated, trustedIdentity),
    };
  }

  function verifyAccountingScopeToken(token, {
    expectedTenantErpGuid,
    expectedAudience = null,
    expectedLedgerRef = null,
    resolveAuthoritativeLedgerOwner = null,
    now = null,
  } = {}) {
    const deny = (code, message, status = 403) => {
      const error = new Error(message);
      error.code = code;
      error.status = status;
      throw error;
    };
    const payload = verifyContextToken(token);
    if (!payload) {
      deny('ACCOUNTING_SCOPE_TOKEN_INVALID', 'The signed context token is invalid or expired.', 401);
    }
    if (!payload.jti || typeof payload.jti !== 'string') {
      deny('ACCOUNTING_SCOPE_JTI_MISSING', 'The signed context token is missing a unique token identifier (jti).', 401);
    }
    const expectedTenant = String(expectedTenantErpGuid ?? '').trim().toLowerCase();
    if (!expectedTenant || payload.tenantErpGuid !== expectedTenant) {
      deny('ACCOUNTING_SCOPE_TENANT_MISMATCH', 'The signed context token does not match the receiving ERP tenant.', 403);
    }
    if (expectedAudience !== null && expectedAudience !== undefined) {
      const expAud = String(expectedAudience).trim();
      if (!expAud || expAud === '*' || payload.audience !== expAud) {
        deny('ACCOUNTING_SCOPE_AUDIENCE_MISMATCH', 'The signed context token audience does not match this receiver.', 403);
      }
    }
    let scope;
    try {
      scope = normalizeAccountingScope(payload.accountingScope);
    } catch {
      deny('ACCOUNTING_SCOPE_INVALID', 'The signed context token carries an invalid canonical accounting scope.', 403);
    }
    if (!scope) {
      deny('ACCOUNTING_SCOPE_MISSING', 'The signed context token lacks a server-verified canonical accountingScope; descriptive claims cannot authorize accounting operations.', 403);
    }
    if (expectedLedgerRef !== null && expectedLedgerRef !== undefined &&
        String(scope.ledgerRef) !== String(expectedLedgerRef).trim()) {
      deny('ACCOUNTING_SCOPE_LEDGER_MISMATCH', 'The signed accounting scope ledgerRef does not match the target ledger.', 403);
    }
    if (typeof resolveAuthoritativeLedgerOwner !== 'function') {
      deny('ACCOUNTING_SCOPE_RESOLVER_UNAVAILABLE', 'The authoritative #620 ledger-owner resolver is unavailable; receiver validation fails closed.', 503);
    }
    const live = resolveAuthoritativeLedgerOwner({
      ledgerId: scope.ledgerRef,
      bookkeepingSystemRef: payload.tenantErpGuid,
      expectedOwnerVersion: scope.ownershipVersion,
      now,
    });
    if (!live ||
        live.accountingEntityRef !== scope.entityRef ||
        live.ownerEventRef !== scope.ownershipAssignmentRef ||
        Number(live.ownerVersion) !== Number(scope.ownershipVersion)) {
      deny('ACCOUNTING_SCOPE_OWNERSHIP_STALE', 'The signed accounting scope no longer matches the current authoritative ledger owner.', 409);
    }
    return {
      ...payload,
      accountingScope: scope,
      verifiedOwnership: live,
    };
  }

  return {
    upsertUser,
    getUserById,
    listUsers,
    authenticate,
    resolveSession,
    switchContext,
    issueContextToken,
    verifyContextToken,
    revokeContextToken,
    isContextTokenRevoked,
    verifyAccountingScopeToken,
  };
}
