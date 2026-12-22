/**
 * Per-ERP Identity Governance, Granular Module Grants, Global ERP Settings,
 * and ERP Audit Trail database (`data/erps/<erp_guid>/erp.db`).
 *
 * Each ERP System owns its own isolated `erp.db`, completely separate from
 * `catalog.db` (platform/Catalog Admins) and separate from each module's
 * domain database (`books.db`, `leases.db`, `loans.db`, `stock.db`, `payroll.db`).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { utcNowIso } from '../ledger/db.js';
import { LedgerError } from '../ledger/ledger.js';
import { resolveCanonicalModuleId } from '../shared/module-registry.js';
import {
  CURRENT_UI_RELEASE,
  UI_RELEASES,
  resolveUiRelease,
} from '../shared/compatibility.js';
import {
  ENTITY_TYPES,
  BOOK_PURPOSES,
  GOVERNANCE_MODES,
  UI_PROFILES,
} from '../shared/book-context-policy.js';
import {
  evaluateSodConflicts,
  mapLegacyGlobalRoleToModuleGrants,
  validateModuleGrant,
  validateWaiverSubmission,
} from './sod-conflict-matrix.js';

export const BUSINESS_STARTER_ACCOUNTS = Object.freeze([
  { code: '1200', name: 'Accounts Receivable', type: 'asset', subtype: 'current_asset' },
  { code: '2000', name: 'Accounts Payable', type: 'liability', subtype: 'current_liability' },
  { code: '2100', name: 'GST Collected', type: 'liability', subtype: 'current_liability' },
  { code: '2110', name: 'GST Paid (Input Tax Credits)', type: 'liability', subtype: 'current_liability' },
]);

export const ERP_MODULE_TYPES = [
  'books',
  'leases',
  'loans',
  'stock',
  'payroll',
  'treasury',
  'payables',
  'receivables',
  'tax',
  'assets',
  'projects',
  'investments',
];
export const ERP_MODULE_LABELS = {
  books: 'Entry.Books',
  leases: 'Entry.Lease',
  loans: 'Entry.Loan',
  stock: 'Entry.Stock',
  payroll: 'Entry.Pay',
  treasury: 'Entry.Treasury',
  payables: 'Entry.Payables',
  receivables: 'Entry.Receivables',
  tax: 'Entry.Tax',
  assets: 'Entry.Assets',
  projects: 'Entry.Projects',
  investments: 'Entry.Investments',
};

export const MODULE_OPERATIONAL_ROLES = ['none', 'viewer', 'operator', 'approver', 'owner'];

export function normalizeAppKeyToModuleType(appKey) {
  const clean = String(appKey || '').trim().toLowerCase();
  if (clean === 'entry' || clean === 'books') return 'books';
  if (clean === 'leasing' || clean === 'leases') return 'leases';
  if (clean === 'entry.books.ar' || clean === 'entry.receivables' || clean === 'ar') return 'receivables';
  if (ERP_MODULE_TYPES.includes(clean)) return clean;
  return null;
}

export function openErpDatabase(erpDbPath) {
  if (erpDbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(erpDbPath), { recursive: true });
  }
  const db = new DatabaseSync(erpDbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (erpDbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS erp_metadata (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      erp_guid TEXT NOT NULL,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS erp_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      entity_name TEXT NOT NULL DEFAULT '',
      country TEXT NOT NULL DEFAULT 'AU',
      timezone TEXT NOT NULL DEFAULT 'Australia/Sydney',
      locale TEXT NOT NULL DEFAULT 'en-AU',
      date_format TEXT NOT NULL DEFAULT 'DMY',
      time_format TEXT NOT NULL DEFAULT '24h',
      default_currency TEXT NOT NULL DEFAULT 'AUD',
      fiscal_year_start TEXT NOT NULL DEFAULT '',
      fiscal_year_end TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS user_erp_grants (
      user_id INTEGER PRIMARY KEY,
      is_erp_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_erp_admin IN (0, 1)),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS user_module_grants (
      user_id INTEGER NOT NULL,
      module_type TEXT NOT NULL CHECK (module_type IN ('books', 'leases', 'loans', 'stock', 'payroll', 'treasury', 'payables', 'receivables', 'tax', 'assets', 'projects', 'investments')),
      module_guid TEXT NOT NULL DEFAULT '',
      operational_role TEXT NOT NULL DEFAULT 'none' CHECK (operational_role IN ('none', 'viewer', 'operator', 'approver', 'owner')),
      is_module_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_module_admin IN (0, 1)),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      PRIMARY KEY (user_id, module_type)
    );

    CREATE TABLE IF NOT EXISTS erp_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_user_id INTEGER,
      actor_username TEXT NOT NULL DEFAULT 'system',
      action TEXT NOT NULL,
      target_type TEXT NOT NULL DEFAULT '',
      target_id TEXT NOT NULL DEFAULT '',
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS erp_audit_delivery_receipts (
      source_event_id TEXT PRIMARY KEY,
      payload_hash TEXT NOT NULL CHECK (length(payload_hash) = 64),
      erp_audit_log_id INTEGER NOT NULL REFERENCES erp_audit_logs(id) ON DELETE RESTRICT,
      received_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS erp_audit_delivery_quarantine (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_event_id TEXT NOT NULL,
      accepted_payload_hash TEXT NOT NULL,
      conflicting_payload_hash TEXT NOT NULL,
      conflicting_payload_json TEXT NOT NULL,
      reason TEXT NOT NULL,
      received_at TEXT NOT NULL,
      UNIQUE (source_event_id, conflicting_payload_hash)
    );
    CREATE INDEX IF NOT EXISTS idx_erp_audit_delivery_quarantine_event
      ON erp_audit_delivery_quarantine(source_event_id, received_at);
  `);

  // Lossless upgrade for existing erp.db files whose user_module_grants CHECK constraint predates Layer 2-4 modules
  const grantsTableSql =
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'user_module_grants'").get()?.sql || '';
  if (grantsTableSql && !grantsTableSql.includes("'receivables'")) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE user_module_grants_new (
        user_id INTEGER NOT NULL,
        module_type TEXT NOT NULL CHECK (module_type IN ('books', 'leases', 'loans', 'stock', 'payroll', 'treasury', 'payables', 'receivables', 'tax', 'assets', 'projects', 'investments')),
        module_guid TEXT NOT NULL DEFAULT '',
        operational_role TEXT NOT NULL DEFAULT 'none' CHECK (operational_role IN ('none', 'viewer', 'operator', 'approver', 'owner')),
        is_module_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_module_admin IN (0, 1)),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        PRIMARY KEY (user_id, module_type)
      );
      INSERT INTO user_module_grants_new (user_id, module_type, module_guid, operational_role, is_module_admin, updated_at)
      SELECT user_id, module_type, module_guid, operational_role, is_module_admin, updated_at FROM user_module_grants;
      DROP TABLE user_module_grants;
      ALTER TABLE user_module_grants_new RENAME TO user_module_grants;
      COMMIT;
    `);
  }

  // Per-user UI preference overrides (Spec: system-ui-and-entity-conversion.md, ADR-0009)
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_ui_preferences (
      user_id INTEGER PRIMARY KEY,
      ui_profile TEXT NOT NULL CHECK (ui_profile IN ('SIMPLIFIED_PERSONAL', 'FULL_ACCOUNTING')),
      show_accounting_details INTEGER NOT NULL DEFAULT 0 CHECK (show_accounting_details IN (0, 1)),
      ui_version TEXT NOT NULL DEFAULT '2.0',
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS sod_conflict_waivers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      rule_code TEXT NOT NULL,
      mitigating_control TEXT NOT NULL,
      approved_by_user_id INTEGER,
      approved_by_username TEXT NOT NULL DEFAULT 'admin',
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
  `);

  // Backward-compatible domain_role column on user_module_grants (ADR-0012)
  const grantCols = new Set(db.prepare('PRAGMA table_info(user_module_grants)').all().map((c) => c.name));
  if (!grantCols.has('domain_role')) {
    db.exec("ALTER TABLE user_module_grants ADD COLUMN domain_role TEXT NOT NULL DEFAULT '';");
  }

  // Backward-compatible per-user ui_version column on user_ui_preferences
  const uiPrefCols = new Set(db.prepare('PRAGMA table_info(user_ui_preferences)').all().map((c) => c.name));
  if (!uiPrefCols.has('ui_version')) {
    db.exec(`ALTER TABLE user_ui_preferences ADD COLUMN ui_version TEXT NOT NULL DEFAULT '${CURRENT_UI_RELEASE.version}';`);
  }

  // Backward-compatible ALTER TABLE additions to erp_settings for existing erp.db files
  const settingsCols = new Set(db.prepare('PRAGMA table_info(erp_settings)').all().map((c) => c.name));
  const settingsAdditions = [
    ["default_ui_profile", "TEXT NOT NULL DEFAULT 'FULL_ACCOUNTING'"],
    ["default_show_accounting_details", "INTEGER NOT NULL DEFAULT 1"],
    ["entity_type", "TEXT NOT NULL DEFAULT 'COMPANY_PTY_LTD'"],
    ["book_purpose", "TEXT NOT NULL DEFAULT 'BUSINESS_OPERATING'"],
    ["gst_registered", "INTEGER NOT NULL DEFAULT 1"],
    ["payg_withholding_registered", "INTEGER NOT NULL DEFAULT 1"],
    ["fbt_registered", "INTEGER NOT NULL DEFAULT 0"],
    ["governance_mode", "TEXT NOT NULL DEFAULT 'DUAL_DUTY_MAKER_CHECKER'"],
  ];
  for (const [col, def] of settingsAdditions) {
    if (!settingsCols.has(col)) {
      db.exec(`ALTER TABLE erp_settings ADD COLUMN ${col} ${def};`);
    }
  }

  return db;
}

export function createErpStore(erpDb, { erpGuid = '', systemSlug = '', systemName = '', booksDb = null, modules = [] } = {}) {
  const moduleGuidByType = new Map();
  for (const mod of modules || []) {
    if (mod?.moduleType && mod?.moduleGuid) {
      moduleGuidByType.set(mod.moduleType, mod.moduleGuid);
    }
  }

  const now = utcNowIso();
  erpDb
    .prepare(
      `INSERT INTO erp_metadata (id, erp_guid, slug, name, created_at, updated_at)
       VALUES (1, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET erp_guid = excluded.erp_guid, slug = excluded.slug, name = excluded.name, updated_at = excluded.updated_at`
    )
    .run(erpGuid || '', systemSlug || '', systemName || '', now, now);

  erpDb
    .prepare(
      `INSERT OR IGNORE INTO erp_settings (id, entity_name, updated_at) VALUES (1, ?, ?)`
    )
    .run(systemName || '', now);

  function receiveBooksGovernanceAuditIntent(envelope) {
    const fail = (message, code = 'INVALID_GOVERNANCE_AUDIT_INTENT', status = 400) => {
      const error = new Error(message);
      error.code = code;
      error.status = status;
      return error;
    };
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      throw fail('A governance audit intent object is required.');
    }
    const {
      schemaVersion, eventType, sourceEventId, ledgerId, entityId, target,
      roleId, ownerModuleId, ownerModuleGuid,
      actor, activeDuty, reason, occurredAt, requestId, correlationId, payloadHash,
    } = envelope;
    if (schemaVersion !== 1) throw fail('Unsupported governance audit intent schema version.', 'UNSUPPORTED_AUDIT_INTENT_VERSION', 422);
    if (eventType !== 'books.control_account.configured') throw fail('Unsupported governance audit event type.');
    if (typeof sourceEventId !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(sourceEventId)) {
      throw fail('A stable sourceEventId is required.');
    }
    if (!Number.isSafeInteger(Number(ledgerId)) || Number(ledgerId) <= 0) throw fail('A positive ledgerId is required.');
    if (typeof entityId !== 'string' || !entityId.trim() || entityId.length > 128) throw fail('A valid entityId is required.');
    if (!target || typeof target !== 'object' || target.type !== 'account'
      || !/^[1-9][0-9]*$/.test(String(target.id || ''))) throw fail('A valid account target is required.');
    // Role existence is Books-registry-owned; this receiver enforces the version-1 canonical identifier form.
    if (typeof roleId !== 'string' || !/^entry\.[a-z][a-z0-9.]*\.[a-z][a-z0-9_.-]{1,95}$/.test(roleId)) {
      throw fail('A canonical, namespaced control-account role ID is required.');
    }
    let canonicalOwnerModuleId = null;
    try {
      canonicalOwnerModuleId = resolveCanonicalModuleId(ownerModuleId, { allowExternal: false, strict: true });
    } catch {
      throw fail('A registered canonical owner module ID is required.');
    }
    if (canonicalOwnerModuleId !== ownerModuleId) throw fail('Owner module ID must use its canonical registry identity.');
    if (typeof ownerModuleGuid !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ownerModuleGuid)) {
      throw fail('A valid owner module-instance UUID is required.');
    }
    if (!envelope.after || envelope.after.roleId !== roleId
      || envelope.after.ownerModuleKey !== ownerModuleId
      || envelope.after.ownerModuleGuid !== ownerModuleGuid) {
      throw fail('The after-state role and owner identity must match the explicit envelope identity.');
    }
    if (!actor || typeof actor !== 'object' || !String(actor.username || '').trim()) throw fail('Actor identity is required.');
    if (actor.id !== null && actor.id !== undefined && (!Number.isSafeInteger(Number(actor.id)) || Number(actor.id) <= 0)) {
      throw fail('Actor user ID must be a positive safe integer or null.');
    }
    if (typeof activeDuty !== 'string' || !activeDuty.trim() || activeDuty.length > 128) throw fail('Active governance duty is required.');
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 1000) throw fail('A non-empty governance reason is required.');
    if (typeof occurredAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(occurredAt)
      || !Number.isFinite(Date.parse(occurredAt)) || new Date(occurredAt).toISOString() !== occurredAt) {
      throw fail('Occurrence timestamp must be a canonical UTC ISO-8601 timestamp.');
    }
    if (typeof requestId !== 'string' || !requestId.trim() || requestId.length > 256) throw fail('A requestId is required.');
    if (typeof correlationId !== 'string' || !correlationId.trim() || correlationId.length > 256) throw fail('A correlationId is required.');
    if (!envelope.before || typeof envelope.before !== 'object' || Array.isArray(envelope.before)
      || !envelope.after || typeof envelope.after !== 'object' || Array.isArray(envelope.after)) {
      throw fail('Complete before and after state objects are required.');
    }
    if (typeof payloadHash !== 'string' || !/^[a-f0-9]{64}$/.test(payloadHash)) throw fail('A SHA-256 payloadHash is required.');

    const hashable = { ...envelope };
    delete hashable.payloadHash;
    const canonicalize = (value) => {
      if (Array.isArray(value)) return value.map(canonicalize);
      if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
      }
      return value;
    };
    const canonicalPayload = JSON.stringify(canonicalize(hashable));
    const actualHash = crypto.createHash('sha256').update(canonicalPayload).digest('hex');
    if (actualHash !== payloadHash) throw fail('Governance audit payload hash does not match its canonical content.', 'AUDIT_PAYLOAD_HASH_MISMATCH', 422);

    const receivedAt = utcNowIso();
    const actorUserId = actor.id === null || actor.id === undefined ? null : Number(actor.id);
    const actorUsername = String(actor.username).trim();
    const targetId = String(target.id);
    const details = {
      ...hashable,
      payloadHash,
      ledgerId: Number(ledgerId),
      entityId: entityId.trim(),
      target: { type: 'account', id: targetId },
      actor: { id: actorUserId, username: actorUsername },
    };
    const detailsJson = JSON.stringify(details);
    let mismatch = false;
    let result = null;

    erpDb.exec('BEGIN IMMEDIATE;');
    try {
      const existing = erpDb.prepare(
        'SELECT payload_hash AS payloadHash, erp_audit_log_id AS auditId FROM erp_audit_delivery_receipts WHERE source_event_id = ?'
      ).get(sourceEventId);
      if (existing) {
        if (existing.payloadHash === payloadHash) {
          erpDb.exec('COMMIT;');
          return { sourceEventId, payloadHash, auditId: Number(existing.auditId), idempotentReplay: true };
        }
        erpDb.prepare(
          `INSERT OR IGNORE INTO erp_audit_delivery_quarantine
            (source_event_id, accepted_payload_hash, conflicting_payload_hash, conflicting_payload_json, reason, received_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).run(sourceEventId, existing.payloadHash, payloadHash, JSON.stringify(envelope), 'SOURCE_EVENT_ID_PAYLOAD_COLLISION', receivedAt);
        erpDb.exec('COMMIT;');
        mismatch = true;
      } else {
        const auditInfo = erpDb.prepare(
          `INSERT INTO erp_audit_logs
            (actor_user_id, actor_username, action, target_type, target_id, details_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(actorUserId, actorUsername, eventType, 'account', targetId, detailsJson, occurredAt);
        const auditId = Number(auditInfo.lastInsertRowid);
        erpDb.prepare(
          `INSERT INTO erp_audit_delivery_receipts
            (source_event_id, payload_hash, erp_audit_log_id, received_at)
           VALUES (?, ?, ?, ?)`
        ).run(sourceEventId, payloadHash, auditId, receivedAt);
        erpDb.exec('COMMIT;');
        result = { sourceEventId, payloadHash, auditId, idempotentReplay: false };
      }
    } catch (error) {
      if (erpDb.isTransaction) {
        try { erpDb.exec('ROLLBACK;'); } catch { /* preserve original failure */ }
      }
      throw error;
    }
    if (mismatch) {
      throw fail('The source event ID was previously accepted with a different payload. The conflicting delivery was quarantined.', 'ERP_AUDIT_EVENT_ID_COLLISION', 409);
    }
    return result;
  }

  function recordErpAudit(actor, action, targetType = '', targetId = '', details = {}) {
    const actorUserId = actor && typeof actor === 'object' ? Number(actor.id || 0) || null : null;
    const actorUsername =
      actor && typeof actor === 'object'
        ? String(actor.username || 'system')
        : String(actor || 'system');
    erpDb
      .prepare(
        `INSERT INTO erp_audit_logs (actor_user_id, actor_username, action, target_type, target_id, details_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        actorUserId,
        actorUsername,
        String(action),
        String(targetType || ''),
        String(targetId ?? ''),
        JSON.stringify(details || {}),
        utcNowIso()
      );
  }

  function ensureUserSeededFromBooks(userRow) {
    if (!userRow || !userRow.id) return;
    const uid = Number(userRow.id);
    const existing = erpDb.prepare('SELECT user_id FROM user_erp_grants WHERE user_id = ?').get(uid);
    if (existing) return;

    const isErpAdmin =
      Boolean(userRow.has_admin_duty) ||
      Boolean(userRow.admin_role) ||
      Boolean(userRow.admin_password_hash) ||
      String(userRow.role || '').toLowerCase() === 'admin'
        ? 1
        : 0;

    const ts = utcNowIso();
    erpDb
      .prepare('INSERT OR IGNORE INTO user_erp_grants (user_id, is_erp_admin, updated_at) VALUES (?, ?, ?)')
      .run(uid, isErpAdmin, ts);

    const allApps = userRow.all_apps_access === undefined ? true : Boolean(userRow.all_apps_access);
    let allowedSet = null;
    if (!allApps && booksDb) {
      try {
        const rows = booksDb
          .prepare('SELECT app_key AS appKey FROM user_app_access WHERE user_id = ?')
          .all(uid);
        allowedSet = new Set(rows.map((r) => normalizeAppKeyToModuleType(r.appKey)).filter(Boolean));
      } catch {
        allowedSet = new Set(['books']);
      }
    }

    const mappedPreset = mapLegacyGlobalRoleToModuleGrants(userRow.role);
    const isSodEnforced = String(getEntityContext().governanceMode || 'DUAL_DUTY_MAKER_CHECKER').toUpperCase() !== 'SINGLE_OWNER';
    const insertMod = erpDb.prepare(
      `INSERT OR IGNORE INTO user_module_grants (user_id, module_type, module_guid, operational_role, domain_role, is_module_admin, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const modType of ERP_MODULE_TYPES) {
      const allowed = allApps || (allowedSet ? allowedSet.has(modType) : modType === 'books');
      const presetSpec = mappedPreset?.[modType];
      // Missing role/module mappings are no access, never an inferred operational tier.
      const opRole = allowed && presetSpec ? presetSpec.operationalRole : 'none';
      const domRole = allowed && presetSpec ? presetSpec.domainRole || '' : '';
      // ERP/IAM administration does not itself confer module administration.
      const hasOperationalGrant = ['operator', 'approver', 'owner'].includes(opRole);
      const modAdmin = isErpAdmin && allowed && Boolean(presetSpec) && hasOperationalGrant && !(isSodEnforced && ['owner', 'approver'].includes(opRole)) ? 1 : 0;
      insertMod.run(uid, modType, moduleGuidByType.get(modType) || '', opRole, domRole, modAdmin, ts);
    }
  }

  function migrateFromBooksDb(sourceBooksDb = booksDb) {
    if (!sourceBooksDb) return;
    try {
      const sysSet = sourceBooksDb
        .prepare(
          `SELECT country, timezone, locale, date_format AS dateFormat, time_format AS timeFormat, default_currency AS defaultCurrency
           FROM system_settings WHERE id = 1`
        )
        .get();
      const ledgerRow = sourceBooksDb
        .prepare(
          `SELECT name, currency, fiscal_year_start AS fiscalYearStart, fiscal_year_end AS fiscalYearEnd
           FROM ledgers WHERE id = 1`
        )
        .get();
      if (sysSet || ledgerRow) {
        erpDb
          .prepare(
            `UPDATE erp_settings
             SET entity_name = CASE WHEN entity_name = '' THEN ? ELSE entity_name END,
                 country = ?,
                 timezone = ?,
                 locale = ?,
                 date_format = ?,
                 time_format = ?,
                 default_currency = ?,
                 fiscal_year_start = ?,
                 fiscal_year_end = ?,
                 updated_at = ?
             WHERE id = 1`
          )
          .run(
            ledgerRow?.name || systemName || '',
            sysSet?.country || 'AU',
            sysSet?.timezone || 'Australia/Sydney',
            sysSet?.locale || 'en-AU',
            sysSet?.dateFormat || 'DMY',
            sysSet?.timeFormat || '24h',
            sysSet?.defaultCurrency || ledgerRow?.currency || 'AUD',
            ledgerRow?.fiscalYearStart || '',
            ledgerRow?.fiscalYearEnd || '',
            utcNowIso()
          );
      }
    } catch {
      // ignore if tables are not yet initialized
    }

    try {
      const users = sourceBooksDb
        .prepare(
          `SELECT id, role, admin_role, admin_password_hash, all_apps_access FROM users`
        )
        .all();
      for (const u of users) {
        ensureUserSeededFromBooks(u);
      }
    } catch {
      // ignore if users table is absent
    }
  }

  function getErpMetadata() {
    const row = erpDb
      .prepare('SELECT erp_guid AS erpGuid, slug, name, created_at AS createdAt, updated_at AS updatedAt FROM erp_metadata WHERE id = 1')
      .get();
    return row || { erpGuid, slug: systemSlug, name: systemName };
  }

  function getGlobalSettings() {
    const row = erpDb
      .prepare(
        `SELECT entity_name AS entityName, country, timezone, locale,
                date_format AS dateFormat, time_format AS timeFormat,
                default_currency AS defaultCurrency,
                fiscal_year_start AS fiscalYearStart, fiscal_year_end AS fiscalYearEnd,
                updated_at AS updatedAt
         FROM erp_settings WHERE id = 1`
      )
      .get();
    return row || {
      entityName: systemName || '',
      country: 'AU',
      timezone: 'Australia/Sydney',
      locale: 'en-AU',
      dateFormat: 'DMY',
      timeFormat: '24h',
      defaultCurrency: 'AUD',
      fiscalYearStart: '',
      fiscalYearEnd: '',
      updatedAt: utcNowIso(),
    };
  }

  function updateGlobalSettings(updates = {}, actor = 'system') {
    const cur = getGlobalSettings();
    const next = {
      entityName: updates.entityName !== undefined ? String(updates.entityName || '').trim().slice(0, 120) : cur.entityName,
      country: updates.country !== undefined ? String(updates.country || cur.country).trim().toUpperCase() : cur.country,
      timezone: updates.timezone !== undefined ? String(updates.timezone || cur.timezone).trim() : cur.timezone,
      locale: updates.locale !== undefined ? String(updates.locale || cur.locale).trim() : cur.locale,
      dateFormat: updates.dateFormat !== undefined ? String(updates.dateFormat || cur.dateFormat).trim() : cur.dateFormat,
      timeFormat: updates.timeFormat !== undefined ? String(updates.timeFormat || cur.timeFormat).trim() : cur.timeFormat,
      defaultCurrency: updates.defaultCurrency !== undefined ? String(updates.defaultCurrency || cur.defaultCurrency).trim().toUpperCase() : cur.defaultCurrency,
      fiscalYearStart: updates.fiscalYearStart !== undefined ? String(updates.fiscalYearStart || '').trim() : cur.fiscalYearStart,
      fiscalYearEnd: updates.fiscalYearEnd !== undefined ? String(updates.fiscalYearEnd || '').trim() : cur.fiscalYearEnd,
    };
    const ts = utcNowIso();
    erpDb
      .prepare(
        `UPDATE erp_settings
         SET entity_name = ?, country = ?, timezone = ?, locale = ?,
             date_format = ?, time_format = ?, default_currency = ?,
             fiscal_year_start = ?, fiscal_year_end = ?, updated_at = ?
         WHERE id = 1`
      )
      .run(
        next.entityName,
        next.country,
        next.timezone,
        next.locale,
        next.dateFormat,
        next.timeFormat,
        next.defaultCurrency,
        next.fiscalYearStart,
        next.fiscalYearEnd,
        ts
      );

    // Keep booksDb system_settings synchronized so Entry.Books formatting stays consistent
    if (booksDb) {
      try {
        booksDb
          .prepare(
            `UPDATE system_settings
             SET country = ?, timezone = ?, locale = ?, date_format = ?, time_format = ?, default_currency = ?, updated_at = ?
             WHERE id = 1`
          )
          .run(next.country, next.timezone, next.locale, next.dateFormat, next.timeFormat, next.defaultCurrency, ts);
      } catch {
        // ignore if unavailable
      }
    }

    recordErpAudit(actor, 'erp.settings.update', 'erp', erpGuid, next);
    return getGlobalSettings();
  }

  function listUserSodWaivers(userId) {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) return [];
    return erpDb
      .prepare(
        `SELECT id, user_id AS userId, rule_code AS ruleCode,
                mitigating_control AS mitigatingControl,
                approved_by_user_id AS approvedByUserId,
                approved_by_username AS approvedByUsername,
                expires_at AS expiresAt,
                revoked_at AS revokedAt,
                created_at AS createdAt
         FROM sod_conflict_waivers
         WHERE user_id = ?
         ORDER BY id DESC`
      )
      .all(uid);
  }

  function revokeUserSodWaiver(userId, waiverId, actor = 'system') {
    const uid = Number(userId);
    const wid = Number(waiverId);
    if (!Number.isInteger(uid) || uid <= 0 || !Number.isInteger(wid) || wid <= 0) {
      throw new LedgerError('Valid userId and waiverId are required.', 400);
    }
    const existing = erpDb
      .prepare('SELECT id, rule_code AS ruleCode, revoked_at AS revokedAt FROM sod_conflict_waivers WHERE id = ? AND user_id = ?')
      .get(wid, uid);
    if (!existing) {
      throw new LedgerError('SoD waiver not found.', 404);
    }
    const ts = utcNowIso();
    erpDb.prepare('UPDATE sod_conflict_waivers SET revoked_at = ? WHERE id = ?').run(ts, wid);
    recordErpAudit(actor, 'erp.sod_waiver.revoked', 'user', uid, {
      waiverId: wid,
      ruleCode: existing.ruleCode,
      revokedAt: ts,
    });
    return { revoked: true, waiverId: wid, ruleCode: existing.ruleCode, revokedAt: ts };
  }

  function getUserGrants(userId) {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) {
      return { userId: uid, isErpAdmin: false, modules: {}, activeWaivers: [] };
    }
    let grantRow = erpDb.prepare('SELECT is_erp_admin AS isErpAdmin FROM user_erp_grants WHERE user_id = ?').get(uid);
    if (!grantRow && booksDb) {
      try {
        const userRow = booksDb
          .prepare('SELECT id, role, admin_role, admin_password_hash, all_apps_access FROM users WHERE id = ?')
          .get(uid);
        if (userRow) {
          ensureUserSeededFromBooks(userRow);
          grantRow = erpDb.prepare('SELECT is_erp_admin AS isErpAdmin FROM user_erp_grants WHERE user_id = ?').get(uid);
        }
      } catch {
        // ignore
      }
    }

    const modRows = erpDb
      .prepare(
        `SELECT module_type AS moduleType, module_guid AS moduleGuid,
                operational_role AS operationalRole, domain_role AS domainRole,
                is_module_admin AS isModuleAdmin
         FROM user_module_grants WHERE user_id = ?`
      )
      .all(uid);

    const modulesMap = {};
    for (const modType of ERP_MODULE_TYPES) {
      const found = modRows.find((r) => r.moduleType === modType);
      modulesMap[modType] = {
        moduleType: modType,
        moduleGuid: found?.moduleGuid || moduleGuidByType.get(modType) || '',
        operationalRole: found?.operationalRole || 'none',
        domainRole: found?.domainRole || '',
        isModuleAdmin: Boolean(found?.isModuleAdmin),
      };
    }

    const nowMs = Date.now();
    const activeWaivers = listUserSodWaivers(uid).filter(
      (w) => !w.revokedAt && Number.isFinite(Date.parse(w.expiresAt)) && Date.parse(w.expiresAt) > nowMs
    );

    return {
      userId: uid,
      isErpAdmin: Boolean(grantRow?.isErpAdmin),
      modules: modulesMap,
      activeWaivers,
    };
  }

  function buildProposedGrants(cur, { isErpAdmin, modules: modUpdates } = {}) {
    const nextErpAdmin = isErpAdmin !== undefined ? Boolean(isErpAdmin) : cur.isErpAdmin;
    const nextModules = {};
    for (const modType of ERP_MODULE_TYPES) {
      nextModules[modType] = { ...(cur.modules[modType] || { moduleType: modType, operationalRole: 'none', domainRole: '', isModuleAdmin: false }) };
    }
    if (modUpdates && typeof modUpdates === 'object') {
      for (const [rawKey, spec] of Object.entries(modUpdates)) {
        const modType = normalizeAppKeyToModuleType(rawKey);
        if (!modType || !spec || typeof spec !== 'object') continue;
        const prevMod = nextModules[modType];
        const opRole =
          spec.operationalRole !== undefined
            ? String(spec.operationalRole).trim().toLowerCase()
            : prevMod.operationalRole;
        if (!MODULE_OPERATIONAL_ROLES.includes(opRole)) {
          throw new LedgerError(`Invalid operational role "${opRole}" for module "${modType}".`, 400);
        }
        const hasExplicitDomainRole = spec.domainRole !== undefined;
        const requestedDomainRole = hasExplicitDomainRole ? spec.domainRole : prevMod.domainRole || '';
        // Downgrading a module to none/viewer implicitly removes its prior
        // specialist role for backwards-compatible grant updates. Explicitly
        // submitting a non-empty specialist role on an inactive tier is rejected.
        const domainRole =
          !hasExplicitDomainRole && (opRole === 'none' || opRole === 'viewer')
            ? ''
            : validateModuleGrant(modType, opRole, requestedDomainRole);
        const isModAdmin =
          spec.isModuleAdmin !== undefined ? Boolean(spec.isModuleAdmin) : prevMod.isModuleAdmin;
        nextModules[modType] = {
          ...prevMod,
          operationalRole: opRole,
          domainRole,
          isModuleAdmin: isModAdmin,
        };
      }
    }
    return { isErpAdmin: nextErpAdmin, modules: nextModules };
  }

  function previewUserGrantsSod(userId, { isErpAdmin, modules: modUpdates, waivers = [] } = {}, actor = null) {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) {
      throw new LedgerError('Valid userId is required.', 400);
    }
    const cur = getUserGrants(uid);
    const proposed = buildProposedGrants(cur, { isErpAdmin, modules: modUpdates });
    const nowIso = utcNowIso();
    const validatedSubmitted = (Array.isArray(waivers) ? waivers : []).map((w) => validateWaiverSubmission(w, nowIso));
    const combinedWaivers = [...(cur.activeWaivers || []), ...validatedSubmitted];
    const actorUserId = actor && typeof actor === 'object' ? Number(actor.id || 0) || null : null;
    const governanceMode = getEntityContext().governanceMode;

    return evaluateSodConflicts({
      targetUserId: uid,
      actorUserId,
      grants: proposed,
      previousGrants: cur,
      governanceMode,
      activeWaivers: combinedWaivers,
      nowIso,
    });
  }

  function setUserGrants(userId, { isErpAdmin, modules: modUpdates, waivers = [], enforceSod = true } = {}, actor = 'system') {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) {
      throw new LedgerError('Valid userId is required.', 400);
    }
    const cur = getUserGrants(uid);
    const proposed = buildProposedGrants(cur, { isErpAdmin, modules: modUpdates });
    const ts = utcNowIso();
    const validatedSubmitted = (Array.isArray(waivers) ? waivers : []).map((w) => validateWaiverSubmission(w, ts));

    const actorUserId = actor && typeof actor === 'object' ? Number(actor.id || 0) || null : null;
    const actorUsername =
      actor && typeof actor === 'object' ? String(actor.username || 'system') : String(actor || 'system');

    const sodEvaluation = evaluateSodConflicts({
      targetUserId: uid,
      actorUserId,
      grants: proposed,
      previousGrants: cur,
      governanceMode: getEntityContext().governanceMode,
      activeWaivers: [...(cur.activeWaivers || []), ...validatedSubmitted],
      nowIso: ts,
    });

    if (enforceSod && !sodEvaluation.canSave) {
      const err = new LedgerError(sodEvaluation.blockingReason, 409, sodEvaluation.blockingCode);
      err.details = sodEvaluation;
      throw err;
    }

    erpDb
      .prepare(
        `INSERT INTO user_erp_grants (user_id, is_erp_admin, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET is_erp_admin = excluded.is_erp_admin, updated_at = excluded.updated_at`
      )
      .run(uid, proposed.isErpAdmin ? 1 : 0, ts);

    const upsert = erpDb.prepare(
      `INSERT INTO user_module_grants (user_id, module_type, module_guid, operational_role, domain_role, is_module_admin, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, module_type) DO UPDATE
         SET operational_role = excluded.operational_role,
             domain_role = excluded.domain_role,
             is_module_admin = excluded.is_module_admin,
             module_guid = CASE WHEN excluded.module_guid != '' THEN excluded.module_guid ELSE user_module_grants.module_guid END,
             updated_at = excluded.updated_at`
    );
    for (const modType of ERP_MODULE_TYPES) {
      const m = proposed.modules[modType];
      upsert.run(
        uid,
        modType,
        moduleGuidByType.get(modType) || '',
        m.operationalRole,
        m.domainRole || '',
        m.isModuleAdmin ? 1 : 0,
        ts
      );
    }

    if (validatedSubmitted.length > 0) {
      const insertWaiver = erpDb.prepare(
        `INSERT INTO sod_conflict_waivers (user_id, rule_code, mitigating_control, approved_by_user_id, approved_by_username, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      for (const w of validatedSubmitted) {
        insertWaiver.run(uid, w.ruleCode, w.mitigatingControl, actorUserId, actorUsername, w.expiresAt, ts);
        recordErpAudit(actor, 'erp.sod_waiver.granted', 'user', uid, {
          ruleCode: w.ruleCode,
          mitigatingControl: w.mitigatingControl,
          expiresAt: w.expiresAt,
        });
      }
    }

    const updated = getUserGrants(uid);
    recordErpAudit(actor, 'erp.user_grants.update', 'user', uid, {
      isErpAdmin: updated.isErpAdmin,
      modules: updated.modules,
      sodSummary: sodEvaluation.summary,
    });
    return { ...updated, sodEvaluation };
  }

  function syncUserGrantsFromAppAccess(
    userId,
    { allAppsAccess, allowedAppKeys, role, hasAdminDuty } = {},
    actor = 'system',
    { enforceSod = true } = {}
  ) {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) return;
    const cur = getUserGrants(uid);
    const allowedSet = new Set((allowedAppKeys || []).map(normalizeAppKeyToModuleType).filter(Boolean));
    const rolePreset = mapLegacyGlobalRoleToModuleGrants(role || 'viewer');
    const modUpdates = {};
    for (const modType of ERP_MODULE_TYPES) {
      const allowed = Boolean(allAppsAccess) || allowedSet.has(modType);
      const prev = cur.modules[modType];
      const presetForMod = rolePreset[modType];
      const defaultRole = presetForMod?.operationalRole || 'none';
      const nextOpRole = allowed
        ? role
          ? defaultRole
          : prev?.operationalRole && prev.operationalRole !== 'none'
            ? prev.operationalRole
            : defaultRole
        : 'none';
      modUpdates[modType] = {
        operationalRole: nextOpRole,
        domainRole: allowed
          ? role
            ? presetForMod?.domainRole || ''
            : prev?.domainRole || presetForMod?.domainRole || ''
          : '',
        isModuleAdmin:
          allowed &&
          Boolean(presetForMod) &&
          ['operator', 'approver', 'owner'].includes(nextOpRole) &&
          Boolean(prev?.isModuleAdmin),
      };
    }
    // Always enforce CRITICAL SoD rules (SOD-CRIT-01 self-escalation & SOD-CRIT-02) on legacy sync (#74).
    const actorUserId = actor && typeof actor === 'object' ? Number(actor.id || 0) || null : null;
    const isSelfUpdate = Boolean(actorUserId && actorUserId === uid);
    if (enforceSod) {
      const previewEval = evaluateSodConflicts({
        targetUserId: uid,
        actorUserId,
        grants: buildProposedGrants(cur, {
          isErpAdmin: hasAdminDuty !== undefined ? Boolean(hasAdminDuty) : cur.isErpAdmin,
          modules: modUpdates,
        }),
        previousGrants: cur,
        governanceMode: getEntityContext().governanceMode,
        activeWaivers: cur.activeWaivers || [],
        nowIso: utcNowIso(),
      });
      if (previewEval.summary.critical > 0 || (isSelfUpdate && !previewEval.canSave)) {
        const err = new LedgerError(previewEval.blockingReason, 409, previewEval.blockingCode);
        err.details = previewEval;
        throw err;
      }
    }
    setUserGrants(
      uid,
      {
        isErpAdmin: hasAdminDuty !== undefined ? Boolean(hasAdminDuty) : cur.isErpAdmin,
        modules: modUpdates,
        enforceSod: false,
      },
      actor || 'system'
    );
  }

  function listErpAuditLogs(limit = 50) {
    const lim = Math.max(1, Math.min(200, Number(limit) || 50));
    return erpDb
      .prepare(
        `SELECT id, actor_user_id AS actorUserId, actor_username AS actorUsername,
                action, target_type AS targetType, target_id AS targetId,
                details_json AS detailsJson, created_at AS createdAt
         FROM erp_audit_logs
         ORDER BY id DESC LIMIT ?`
      )
      .all(lim)
      .map((r) => ({
        id: Number(r.id),
        actorUserId: r.actorUserId ? Number(r.actorUserId) : null,
        actorUsername: r.actorUsername,
        action: r.action,
        targetType: r.targetType,
        targetId: r.targetId,
        details: (() => {
          try {
            return JSON.parse(r.detailsJson || '{}');
          } catch {
            return {};
          }
        })(),
        createdAt: r.createdAt,
      }));
  }

  function canAccessModule(userId, appKey, duty = 'operator') {
    const modType = normalizeAppKeyToModuleType(appKey);
    if (!modType) return false;
    const grants = getUserGrants(userId);
    const modGrant = grants.modules[modType];
    if (!modGrant) return false;
    if (duty === 'admin') {
      return Boolean(modGrant.isModuleAdmin);
    }
    return modGrant.operationalRole !== 'none';
  }

  function ensureSettingsRow() {
    const row = erpDb.prepare('SELECT id FROM erp_settings WHERE id = 1').get();
    if (!row) {
      erpDb.prepare('INSERT INTO erp_settings (id) VALUES (1)').run();
    }
  }

  function getSystemDefaultUiPreferences() {
    ensureSettingsRow();
    const r = erpDb
      .prepare('SELECT default_ui_profile AS uiProfile, default_show_accounting_details AS showDetails FROM erp_settings WHERE id = 1')
      .get();
    return {
      uiProfile: UI_PROFILES.includes(r?.uiProfile) ? r.uiProfile : 'FULL_ACCOUNTING',
      showAccountingDetails: Boolean(r?.showDetails),
    };
  }

  function setSystemDefaultUiPreferences({ uiProfile, showAccountingDetails } = {}, actor = 'admin') {
    ensureSettingsRow();
    const before = getSystemDefaultUiPreferences();
    const nextProfile = uiProfile !== undefined ? String(uiProfile).trim().toUpperCase() : before.uiProfile;
    if (!UI_PROFILES.includes(nextProfile)) {
      const err = new Error(`Invalid uiProfile "${uiProfile}". Expected: ${UI_PROFILES.join(', ')}.`);
      err.status = 400;
      err.code = 'INVALID_UI_PROFILE';
      throw err;
    }
    const nextShow =
      showAccountingDetails !== undefined
        ? Boolean(showAccountingDetails)
        : nextProfile === 'FULL_ACCOUNTING';
    erpDb
      .prepare(
        `UPDATE erp_settings
         SET default_ui_profile = ?, default_show_accounting_details = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
         WHERE id = 1`
      )
      .run(nextProfile, nextShow ? 1 : 0);
    const after = getSystemDefaultUiPreferences();
    recordErpAudit(actor, 'erp.ui_default.updated', 'erp_settings', '1', { before, after });
    return after;
  }

  function getEffectiveUiPreferences(userId) {
    const systemDefault = getSystemDefaultUiPreferences();
    const uid = Number(userId);
    if (Number.isInteger(uid) && uid > 0) {
      const override = erpDb
        .prepare(
          'SELECT ui_profile AS uiProfile, show_accounting_details AS showDetails, ui_version AS uiVersion FROM user_ui_preferences WHERE user_id = ?'
        )
        .get(uid);
      if (override) {
        const uiRel = resolveUiRelease(override.uiVersion) || CURRENT_UI_RELEASE;
        return {
          uiProfile: override.uiProfile,
          showAccountingDetails: Boolean(override.showDetails),
          uiVersion: uiRel.version,
          uiCodename: uiRel.codename,
          source: 'user_override',
          systemDefault,
        };
      }
    }
    return {
      ...systemDefault,
      uiVersion: CURRENT_UI_RELEASE.version,
      uiCodename: CURRENT_UI_RELEASE.codename,
      source: 'system_default',
      systemDefault,
    };
  }

  function setUserUiPreferences(
    userId,
    { uiProfile, showAccountingDetails, uiVersion, resetToSystemDefault = false } = {}
  ) {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) {
      const err = new Error('Valid userId is required.');
      err.status = 400;
      err.code = 'INVALID_USER_ID';
      throw err;
    }
    if (resetToSystemDefault) {
      erpDb.prepare('DELETE FROM user_ui_preferences WHERE user_id = ?').run(uid);
      return getEffectiveUiPreferences(uid);
    }
    const cur = getEffectiveUiPreferences(uid);
    const nextProfile = uiProfile !== undefined ? String(uiProfile).trim().toUpperCase() : cur.uiProfile;
    if (!UI_PROFILES.includes(nextProfile)) {
      const err = new Error(`Invalid uiProfile "${uiProfile}". Expected: ${UI_PROFILES.join(', ')}.`);
      err.status = 400;
      err.code = 'INVALID_UI_PROFILE';
      throw err;
    }
    let nextUiVersion = cur.uiVersion || CURRENT_UI_RELEASE.version;
    if (uiVersion !== undefined) {
      const trimmedVer = String(uiVersion).trim();
      if (!UI_RELEASES[trimmedVer]) {
        const err = new Error(
          `Invalid uiVersion "${uiVersion}". Supported UI releases: ${Object.keys(UI_RELEASES).join(', ')}.`
        );
        err.status = 400;
        err.code = 'INVALID_UI_VERSION';
        throw err;
      }
      nextUiVersion = UI_RELEASES[trimmedVer].version;
    }
    const nextShow =
      showAccountingDetails !== undefined
        ? Boolean(showAccountingDetails)
        : uiProfile !== undefined
          ? nextProfile === 'FULL_ACCOUNTING'
          : cur.showAccountingDetails;
    erpDb
      .prepare(
        `INSERT INTO user_ui_preferences (user_id, ui_profile, show_accounting_details, ui_version, updated_at)
         VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
         ON CONFLICT(user_id) DO UPDATE SET
           ui_profile = excluded.ui_profile,
           show_accounting_details = excluded.show_accounting_details,
           ui_version = excluded.ui_version,
           updated_at = excluded.updated_at`
      )
      .run(uid, nextProfile, nextShow ? 1 : 0, nextUiVersion);
    return getEffectiveUiPreferences(uid);
  }

  function getEntityContext() {
    ensureSettingsRow();
    const r = erpDb
      .prepare(
        `SELECT entity_type AS entityType, book_purpose AS bookPurpose,
                gst_registered AS gstRegistered,
                payg_withholding_registered AS paygWithholdingRegistered,
                fbt_registered AS fbtRegistered,
                governance_mode AS governanceMode
         FROM erp_settings WHERE id = 1`
      )
      .get();
    return {
      entityType: ENTITY_TYPES.includes(r?.entityType) ? r.entityType : 'COMPANY_PTY_LTD',
      bookPurpose: BOOK_PURPOSES.includes(r?.bookPurpose) ? r.bookPurpose : 'BUSINESS_OPERATING',
      taxRegistrations: {
        gstRegistered: Boolean(r?.gstRegistered),
        paygWithholdingRegistered: Boolean(r?.paygWithholdingRegistered),
        fbtRegistered: Boolean(r?.fbtRegistered),
      },
      governanceMode: GOVERNANCE_MODES.includes(r?.governanceMode) ? r.governanceMode : 'DUAL_DUTY_MAKER_CHECKER',
    };
  }

  function normalizeTargetEntityContext(input = {}, current = getEntityContext()) {
    const entityType = input.entityType ? String(input.entityType).trim().toUpperCase() : current.entityType;
    const bookPurpose = input.bookPurpose ? String(input.bookPurpose).trim().toUpperCase() : current.bookPurpose;
    const governanceMode = input.governanceMode ? String(input.governanceMode).trim().toUpperCase() : current.governanceMode;
    if (!ENTITY_TYPES.includes(entityType)) {
      const err = new Error(`Invalid entityType "${entityType}".`);
      err.status = 400;
      err.code = 'INVALID_ENTITY_TYPE';
      throw err;
    }
    if (!BOOK_PURPOSES.includes(bookPurpose)) {
      const err = new Error(`Invalid bookPurpose "${bookPurpose}".`);
      err.status = 400;
      err.code = 'INVALID_BOOK_PURPOSE';
      throw err;
    }
    if (!GOVERNANCE_MODES.includes(governanceMode)) {
      const err = new Error(`Invalid governanceMode "${governanceMode}".`);
      err.status = 400;
      err.code = 'INVALID_GOVERNANCE_MODE';
      throw err;
    }
    const tr = input.taxRegistrations || {};
    return {
      entityType,
      bookPurpose,
      taxRegistrations: {
        gstRegistered: tr.gstRegistered !== undefined ? Boolean(tr.gstRegistered) : current.taxRegistrations.gstRegistered,
        paygWithholdingRegistered:
          tr.paygWithholdingRegistered !== undefined
            ? Boolean(tr.paygWithholdingRegistered)
            : current.taxRegistrations.paygWithholdingRegistered,
        fbtRegistered: tr.fbtRegistered !== undefined ? Boolean(tr.fbtRegistered) : current.taxRegistrations.fbtRegistered,
      },
      governanceMode,
    };
  }

  function previewEntityConversion({ targetContext = {}, booksDb: targetBooksDb = booksDb, activeUserCount = 1 } = {}) {
    const currentContext = getEntityContext();
    const resolvedTarget = normalizeTargetEntityContext(targetContext, currentContext);
    const warnings = [];

    // 1. Check for existing business-only data when moving toward HOUSEHOLD
    if (resolvedTarget.bookPurpose === 'HOUSEHOLD' && targetBooksDb) {
      const checks = [
        { table: 'bills', label: 'Accounts Payable bills' },
        { table: 'invoices', label: 'Accounts Receivable invoices' },
        { table: 'payroll_runs', label: 'Payroll runs' },
      ];
      const found = [];
      for (const c of checks) {
        try {
          const cnt = Number(targetBooksDb.prepare(`SELECT COUNT(*) AS c FROM ${c.table}`).get()?.c || 0);
          if (cnt > 0) found.push(`${cnt} ${c.label}`);
        } catch {
          // table may not exist in older DBs
        }
      }
      if (found.length > 0) {
        warnings.push({
          code: 'EXISTING_BUSINESS_DATA_DETECTED',
          severity: 'warning',
          message: `Existing business records detected (${found.join(', ')}). They will NOT be deleted and remain accessible via "Show Accounting Details".`,
          details: found,
        });
      }
    }

    // 2. Warn if downgrading governance to SINGLE_OWNER while multiple active users exist
    if (resolvedTarget.governanceMode === 'SINGLE_OWNER' && Number(activeUserCount || 1) > 1) {
      warnings.push({
        code: 'MULTI_USER_GOVERNANCE_WARNING',
        severity: 'warning',
        message: `This system currently has ${activeUserCount} active users. Switching to SINGLE_OWNER reduces Segregation of Duties guardrails.`,
        activeUserCount: Number(activeUserCount),
      });
    }

    // 3. Non-destructive missing starter CoA preview when upgrading to BUSINESS_OPERATING
    const missingStarterAccounts = [];
    const suggestedModules = [];
    if (resolvedTarget.bookPurpose === 'BUSINESS_OPERATING') {
      suggestedModules.push('payables', 'tax', 'assets', 'treasury');
      if (targetBooksDb) {
        try {
          const existingCodes = new Set(
            targetBooksDb.prepare('SELECT code FROM accounts').all().map((r) => String(r.code))
          );
          for (const starter of BUSINESS_STARTER_ACCOUNTS) {
            if (!existingCodes.has(starter.code)) {
              missingStarterAccounts.push(starter);
            }
          }
        } catch {
          // ignore if booksDb not provided
        }
      }
    }

    return {
      currentContext,
      targetContext: resolvedTarget,
      warnings,
      missingStarterAccounts,
      suggestedModules,
    };
  }

  function applyEntityConversion({
    targetContext = {},
    confirmConversion = false,
    addStarterAccountCodes = [],
    defaultUiProfile = null,
    actor = 'admin',
    booksDb: targetBooksDb = booksDb,
    booksLedger = null,
    ledgerId = 1,
    activeUserCount = 1,
  } = {}) {
    if (confirmConversion !== true) {
      const err = new Error('Explicit confirmation (confirmConversion: true) is required to convert Entity/Tax/Governance context.');
      err.status = 409;
      err.code = 'CONVERSION_CONFIRMATION_REQUIRED';
      throw err;
    }

    const preview = previewEntityConversion({ targetContext, booksDb: targetBooksDb, activeUserCount });
    const next = preview.targetContext;

    ensureSettingsRow();
    erpDb
      .prepare(
        `UPDATE erp_settings
         SET entity_type = ?, book_purpose = ?,
             gst_registered = ?, payg_withholding_registered = ?, fbt_registered = ?,
             governance_mode = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
         WHERE id = 1`
      )
      .run(
        next.entityType,
        next.bookPurpose,
        next.taxRegistrations.gstRegistered ? 1 : 0,
        next.taxRegistrations.paygWithholdingRegistered ? 1 : 0,
        next.taxRegistrations.fbtRegistered ? 1 : 0,
        next.governanceMode
      );

    if (defaultUiProfile && UI_PROFILES.includes(String(defaultUiProfile).toUpperCase())) {
      setSystemDefaultUiPreferences({ uiProfile: defaultUiProfile }, actor);
    }

    // Opt-in non-destructive starter CoA additions (never mutates/deletes existing accounts)
    const addedAccounts = [];
    if (Array.isArray(addStarterAccountCodes) && addStarterAccountCodes.length > 0 && booksLedger && typeof booksLedger.createAccount === 'function') {
      const wanted = new Set(addStarterAccountCodes.map((c) => String(c).trim()));
      for (const starter of preview.missingStarterAccounts) {
        if (!wanted.has(starter.code)) continue;
        try {
          const created = booksLedger.createAccount(
            { code: starter.code, name: starter.name, type: starter.type, subtype: starter.subtype },
            ledgerId,
            { actor: typeof actor === 'object' ? actor : null }
          );
          addedAccounts.push({ id: created.id, code: created.code, name: created.name });
        } catch {
          // skip if already exists or constrained
        }
      }
    }

    recordErpAudit(actor, 'erp.entity_context.converted', 'erp_settings', '1', {
      before: preview.currentContext,
      after: next,
      warnings: preview.warnings,
      addedAccounts,
    });

    return {
      entityContext: getEntityContext(),
      systemDefaultUiPreferences: getSystemDefaultUiPreferences(),
      warnings: preview.warnings,
      addedAccounts,
    };
  }

  function close() {
    try {
      erpDb.close();
    } catch {
      // ignore
    }
  }

  if (booksDb) {
    migrateFromBooksDb(booksDb);
  }

  return {
    db: erpDb,
    erpGuid,
    getErpMetadata,
    getGlobalSettings,
    updateGlobalSettings,
    getSystemDefaultUiPreferences,
    setSystemDefaultUiPreferences,
    getEffectiveUiPreferences,
    setUserUiPreferences,
    getEntityContext,
    previewEntityConversion,
    applyEntityConversion,
    getUserGrants,
    setUserGrants,
    previewUserGrantsSod,
    listUserSodWaivers,
    revokeUserSodWaiver,
    syncUserGrantsFromAppAccess,
    canAccessModule,
    migrateFromBooksDb,
    recordErpAudit,
    receiveBooksGovernanceAuditIntent,
    listErpAuditLogs,
    close,
  };
}
