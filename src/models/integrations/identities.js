/**
 * Managed Integration Identities & Resource-Scoped API Permissions (#20).
 *
 * Extends Entry's existing `api_tokens` table with first-class integration
 * principals distinct from human users, supporting capability tiers,
 * ledger/entity scoping, credential rotation, immediate revocation without
 * record deletion, and strict self-escalation prevention.
 */

import { runInTransaction, utcNowIso } from '../../../packages/shared-runtime/index.js';
import { LedgerError } from '../ledger/ledger.js';

const CAPABILITY_TIERS = new Set(['read', 'command', 'approval', 'admin']);
function requireOperationReason(reason) {
  const clean = String(reason || '').trim();
  if (clean.length < 10 || clean.length > 500) {
    throw new LedgerError('A reason of 10–500 characters is required for integration credential changes.', 400, 'AUDIT_REASON_REQUIRED');
  }
  return clean;
}

const FORBIDDEN_INTEGRATION_SELF_ESCALATION_PERMS = new Set([
  'tokens.manage',
  'users.manage',
  'roles.manage',
]);

function ensureIntegrationsSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS integrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      application_name TEXT NOT NULL DEFAULT '',
      owner_entity TEXT NOT NULL DEFAULT '',
      capability_tier TEXT NOT NULL DEFAULT 'command'
        CHECK (capability_tier IN ('read', 'command', 'approval', 'admin')),
      permissions_json TEXT NOT NULL DEFAULT '[]',
      allowed_ledger_ids_json TEXT,
      is_disabled INTEGER NOT NULL DEFAULT 0 CHECK (is_disabled IN (0, 1)),
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by_username TEXT NOT NULL DEFAULT '',
      last_used_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
  `);
  const tokenCols = new Set(db.prepare('PRAGMA table_info(api_tokens)').all().map((c) => c.name));
  if (!tokenCols.has('integration_id')) {
    db.exec('ALTER TABLE api_tokens ADD COLUMN integration_id INTEGER REFERENCES integrations(id) ON DELETE SET NULL;');
  }
}

function slugifyIntegration(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function mapIntegrationRow(db, row) {
  if (!row) return null;
  let permissions = [];
  let allowedLedgerIds = null;
  try {
    permissions = JSON.parse(row.permissions_json || '[]');
  } catch {
    permissions = [];
  }
  if (row.allowed_ledger_ids_json !== null && row.allowed_ledger_ids_json !== undefined) {
    try {
      allowedLedgerIds = JSON.parse(row.allowed_ledger_ids_json);
    } catch {
      allowedLedgerIds = [];
    }
  }
  const tokenStats = db
    .prepare(
      `SELECT COUNT(*) AS totalTokens,
              SUM(CASE WHEN revoked_at IS NULL THEN 1 ELSE 0 END) AS activeTokens,
              MAX(last_used_at) AS lastTokenUsedAt
       FROM api_tokens WHERE integration_id = ?`
    )
    .get(row.id);

  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    applicationName: row.application_name || row.name,
    ownerEntity: row.owner_entity || '',
    capabilityTier: row.capability_tier,
    permissions,
    allowedLedgerIds,
    allLedgersAccess: allowedLedgerIds === null,
    isDisabled: Boolean(row.is_disabled),
    createdByUsername: row.created_by_username || '',
    activeCredentials: Number(tokenStats?.activeTokens || 0),
    totalCredentials: Number(tokenStats?.totalTokens || 0),
    lastUsedAt: tokenStats?.lastTokenUsedAt || row.last_used_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createIntegrationIdentities(db, { auth }) {
  ensureIntegrationsSchema(db);

  function assertHumanIssuer(actor) {
    if (!actor || actor.isServiceToken || actor.isIntegration) {
      throw new LedgerError(
        'Integration principals cannot manage or escalate integration credentials.',
        403
      );
    }
  }

  function listIntegrations() {
    return db
      .prepare('SELECT * FROM integrations ORDER BY id DESC')
      .all()
      .map((r) => mapIntegrationRow(db, r));
  }

  function getIntegration(id) {
    const num = Number(id);
    if (!Number.isInteger(num) || num <= 0) {
      throw new LedgerError('Invalid integration ID.', 400);
    }
    const row = db.prepare('SELECT * FROM integrations WHERE id = ?').get(num);
    if (!row) throw new LedgerError('Integration not found.', 404);
    return mapIntegrationRow(db, row);
  }

  function createIntegration(
    {
      name,
      slug = '',
      applicationName = '',
      ownerEntity = '',
      capabilityTier = 'command',
      permissions = [],
      allowedLedgerIds = null,
      expiresInDays = 90,
      reason = '',
    } = {},
    actor,
    systemSlug = 'local'
  ) {
    assertHumanIssuer(actor);
    requireOperationReason(reason);
    const cleanName = String(name || '').trim();
    if (!cleanName) {
      throw new LedgerError('Integration name is required.', 400);
    }
    const cleanSlug = slugifyIntegration(slug || cleanName);
    if (!cleanSlug) {
      throw new LedgerError('Integration slug must contain alphanumeric characters.', 400);
    }
    const tier = String(capabilityTier || 'command').trim().toLowerCase();
    if (!CAPABILITY_TIERS.has(tier)) {
      throw new LedgerError('capabilityTier must be one of: read, command, approval, admin.', 400);
    }
    const cleanPerms = Array.isArray(permissions) ? permissions.map((p) => String(p).trim()).filter(Boolean) : [];
    if (cleanPerms.length === 0) {
      throw new LedgerError('At least one scoped permission must be granted to the integration.', 400);
    }
    if (tier !== 'admin') {
      for (const perm of cleanPerms) {
        if (FORBIDDEN_INTEGRATION_SELF_ESCALATION_PERMS.has(perm)) {
          throw new LedgerError(
            `Permission "${perm}" requires capabilityTier "admin" and cannot be granted to a "${tier}" integration.`,
            403
          );
        }
      }
    }

    return runInTransaction(db, () => {
      const nowIso = utcNowIso();
      let integrationId;
      try {
        const info = db
          .prepare(
            `INSERT INTO integrations (
              slug, name, application_name, owner_entity, capability_tier,
              permissions_json, allowed_ledger_ids_json, is_disabled,
              created_by_user_id, created_by_username, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
          )
          .run(
            cleanSlug,
            cleanName,
            String(applicationName || cleanName).trim(),
            String(ownerEntity || systemSlug).trim(),
            tier,
            JSON.stringify(cleanPerms),
            allowedLedgerIds === null ? null : JSON.stringify(allowedLedgerIds),
            actor.id ?? null,
            actor.username || 'system',
            nowIso,
            nowIso
          );
        integrationId = Number(info.lastInsertRowid);
      } catch (err) {
        if (String(err?.message).includes('UNIQUE constraint failed')) {
          throw new LedgerError(`An integration with slug "${cleanSlug}" already exists.`, 409);
        }
        throw err;
      }

      const issued = auth.createServiceToken(
        {
          name: `${cleanName} (initial)`,
          permissions: cleanPerms,
          allowedLedgerIds,
          expiresInDays,
        },
        actor,
        systemSlug
      );
      db.prepare('UPDATE api_tokens SET integration_id = ? WHERE id = ?').run(
        integrationId,
        issued.record.id
      );

      return {
        integration: getIntegration(integrationId),
        token: issued.token,
        credential: issued.record,
      };
    });
  }

  function rotateIntegrationCredential(
    integrationId,
    { expiresInDays = 90, revokePrevious = true, reason = '' } = {},
    actor,
    systemSlug = 'local'
  ) {
    assertHumanIssuer(actor);
    requireOperationReason(reason);
    const integration = getIntegration(integrationId);
    if (integration.isDisabled) {
      throw new LedgerError('Cannot rotate credentials for a disabled/revoked integration.', 409);
    }

    return runInTransaction(db, () => {
      const nowIso = utcNowIso();
      if (revokePrevious) {
        db.prepare(
          'UPDATE api_tokens SET revoked_at = ? WHERE integration_id = ? AND revoked_at IS NULL'
        ).run(nowIso, integration.id);
      }
      const issued = auth.createServiceToken(
        {
          name: `${integration.name} (rotated ${nowIso.slice(0, 10)})`,
          permissions: integration.permissions,
          allowedLedgerIds: integration.allowedLedgerIds,
          expiresInDays,
        },
        actor,
        systemSlug
      );
      db.prepare('UPDATE api_tokens SET integration_id = ? WHERE id = ?').run(
        integration.id,
        issued.record.id
      );
      db.prepare('UPDATE integrations SET updated_at = ? WHERE id = ?').run(nowIso, integration.id);

      return {
        integration: getIntegration(integration.id),
        token: issued.token,
        credential: issued.record,
      };
    });
  }

  function revokeIntegration(integrationId, actor, { reason = '' } = {}) {
    assertHumanIssuer(actor);
    requireOperationReason(reason);
    const integration = getIntegration(integrationId);
    return runInTransaction(db, () => {
      const nowIso = utcNowIso();
      db.prepare('UPDATE integrations SET is_disabled = 1, updated_at = ? WHERE id = ?').run(
        nowIso,
        integration.id
      );
      db.prepare(
        'UPDATE api_tokens SET revoked_at = ? WHERE integration_id = ? AND revoked_at IS NULL'
      ).run(nowIso, integration.id);
      return getIntegration(integration.id);
    });
  }

  function reactivateIntegration(
    integrationId,
    { confirmExternalReactivation = false, expiresInDays = 90, reason = '' } = {},
    actor,
    systemSlug = 'local'
  ) {
    assertHumanIssuer(actor);
    requireOperationReason(reason);
    if (confirmExternalReactivation !== true) {
      throw new LedgerError(
        'Explicit operator confirmation is required before reactivating an external integration.',
        409,
        'INTEGRATION_REACTIVATION_CONFIRMATION_REQUIRED'
      );
    }
    const integration = getIntegration(integrationId);
    if (!integration.isDisabled) {
      throw new LedgerError('The integration is already active.', 409, 'INTEGRATION_ALREADY_ACTIVE');
    }
    return runInTransaction(db, () => {
      const nowIso = utcNowIso();
      const issued = auth.createServiceToken(
        {
          name: `${integration.name} (reactivated ${nowIso.slice(0, 10)})`,
          permissions: integration.permissions,
          allowedLedgerIds: integration.allowedLedgerIds,
          expiresInDays,
        },
        actor,
        systemSlug
      );
      db.prepare('UPDATE api_tokens SET integration_id = ? WHERE id = ?').run(
        integration.id,
        issued.record.id
      );
      db.prepare('UPDATE integrations SET is_disabled = 0, updated_at = ? WHERE id = ?').run(
        nowIso,
        integration.id
      );
      return {
        integration: getIntegration(integration.id),
        token: issued.token,
        credential: issued.record,
      };
    });
  }

  return {
    listIntegrations,
    getIntegration,
    createIntegration,
    rotateIntegrationCredential,
    revokeIntegration,
    reactivateIntegration,
  };
}
