/**
 * Per-ERP Identity Governance, Granular Module Grants, Global ERP Settings,
 * and ERP Audit Trail database (`data/erps/<erp_guid>/erp.db`).
 *
 * Each ERP System owns its own isolated `erp.db`, completely separate from
 * `catalog.db` (platform/Catalog Admins) and separate from each module's
 * domain database (`books.db`, `leases.db`, `loans.db`, `stock.db`, `payroll.db`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { utcNowIso } from '../ledger/db.js';
import { LedgerError } from '../ledger/ledger.js';
import { runMigrations } from '../shared/migrations.js';
import { APP_VERSION } from '../shared/compatibility.js';

export const ERP_MODULE_TYPES = [
  'books',
  'leases',
  'loans',
  'stock',
  'payroll',
  'treasury',
  'payables',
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
      module_type TEXT NOT NULL CHECK (module_type IN ('books', 'leases', 'loans', 'stock', 'payroll', 'treasury', 'payables', 'tax', 'assets', 'projects', 'investments')),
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
  `);

  // Lossless upgrade for existing erp.db files whose user_module_grants CHECK constraint predates Layer 2-4 modules
  const grantsTableSql =
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'user_module_grants'").get()?.sql || '';
  if (grantsTableSql && !grantsTableSql.includes("'investments'")) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE user_module_grants_new (
        user_id INTEGER NOT NULL,
        module_type TEXT NOT NULL CHECK (module_type IN ('books', 'leases', 'loans', 'stock', 'payroll', 'treasury', 'payables', 'tax', 'assets', 'projects', 'investments')),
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

  runMigrations(db, {
    dbName: 'erp',
    dbPath: erpDbPath,
    appVersion: APP_VERSION,
    minSupported: 1,
    migrations: [{ version: 1, name: 'baseline_erp_schema', up: () => {} }],
  });

  return db;
}

function inferDefaultOperationalRole(userRow) {
  const role = String(userRow?.role || '').toLowerCase();
  if (role === 'viewer' || role === 'auditor') return 'viewer';
  if (role === 'approver') return 'approver';
  if (role === 'owner' || role === 'admin') return 'owner';
  if (!role || role === 'none') return 'none';
  return 'operator';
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

    const defaultOpRole = inferDefaultOperationalRole(userRow);
    const insertMod = erpDb.prepare(
      `INSERT OR IGNORE INTO user_module_grants (user_id, module_type, module_guid, operational_role, is_module_admin, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const modType of ERP_MODULE_TYPES) {
      const allowed = allApps || (allowedSet ? allowedSet.has(modType) : modType === 'books');
      const opRole = allowed ? defaultOpRole : 'none';
      const modAdmin = isErpAdmin && allowed ? 1 : 0;
      insertMod.run(uid, modType, moduleGuidByType.get(modType) || '', opRole, modAdmin, ts);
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

  function getUserGrants(userId) {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) {
      return { userId: uid, isErpAdmin: false, modules: {} };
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
                operational_role AS operationalRole, is_module_admin AS isModuleAdmin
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
        isModuleAdmin: Boolean(found?.isModuleAdmin),
      };
    }

    return {
      userId: uid,
      isErpAdmin: Boolean(grantRow?.isErpAdmin),
      modules: modulesMap,
    };
  }

  function setUserGrants(userId, { isErpAdmin, modules: modUpdates } = {}, actor = 'system') {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) {
      throw new LedgerError('Valid userId is required.', 400);
    }
    const cur = getUserGrants(uid);
    const nextErpAdmin = isErpAdmin !== undefined ? Boolean(isErpAdmin) : cur.isErpAdmin;
    const ts = utcNowIso();

    erpDb
      .prepare(
        `INSERT INTO user_erp_grants (user_id, is_erp_admin, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET is_erp_admin = excluded.is_erp_admin, updated_at = excluded.updated_at`
      )
      .run(uid, nextErpAdmin ? 1 : 0, ts);

    if (modUpdates && typeof modUpdates === 'object') {
      const upsert = erpDb.prepare(
        `INSERT INTO user_module_grants (user_id, module_type, module_guid, operational_role, is_module_admin, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, module_type) DO UPDATE
           SET operational_role = excluded.operational_role,
               is_module_admin = excluded.is_module_admin,
               module_guid = CASE WHEN excluded.module_guid != '' THEN excluded.module_guid ELSE user_module_grants.module_guid END,
               updated_at = excluded.updated_at`
      );
      for (const [rawKey, spec] of Object.entries(modUpdates)) {
        const modType = normalizeAppKeyToModuleType(rawKey);
        if (!modType || !spec || typeof spec !== 'object') continue;
        const prevMod = cur.modules[modType] || { operationalRole: 'none', isModuleAdmin: false };
        const opRole =
          spec.operationalRole !== undefined
            ? String(spec.operationalRole).trim().toLowerCase()
            : prevMod.operationalRole;
        if (!MODULE_OPERATIONAL_ROLES.includes(opRole)) {
          throw new LedgerError(`Invalid operational role "${opRole}" for module "${modType}".`, 400);
        }
        const isModAdmin =
          spec.isModuleAdmin !== undefined ? Boolean(spec.isModuleAdmin) : prevMod.isModuleAdmin;
        upsert.run(uid, modType, moduleGuidByType.get(modType) || '', opRole, isModAdmin ? 1 : 0, ts);
      }
    }

    const updated = getUserGrants(uid);
    recordErpAudit(actor, 'erp.user_grants.update', 'user', uid, {
      isErpAdmin: updated.isErpAdmin,
      modules: updated.modules,
    });
    return updated;
  }

  function syncUserGrantsFromAppAccess(userId, { allAppsAccess, allowedAppKeys, role, hasAdminDuty } = {}) {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) return;
    const cur = getUserGrants(uid);
    const allowedSet = new Set((allowedAppKeys || []).map(normalizeAppKeyToModuleType).filter(Boolean));
    const defaultOpRole = inferDefaultOperationalRole({ role: role || 'operator' });
    const modUpdates = {};
    for (const modType of ERP_MODULE_TYPES) {
      const allowed = Boolean(allAppsAccess) || allowedSet.has(modType);
      const prev = cur.modules[modType];
      modUpdates[modType] = {
        operationalRole: allowed ? (prev?.operationalRole && prev.operationalRole !== 'none' ? prev.operationalRole : defaultOpRole) : 'none',
        isModuleAdmin: allowed ? Boolean(prev?.isModuleAdmin || (hasAdminDuty && prev?.isModuleAdmin !== false)) : false,
      };
    }
    setUserGrants(
      uid,
      {
        isErpAdmin: hasAdminDuty !== undefined ? Boolean(hasAdminDuty) : cur.isErpAdmin,
        modules: modUpdates,
      },
      'system'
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
    getUserGrants,
    setUserGrants,
    syncUserGrantsFromAppAccess,
    canAccessModule,
    migrateFromBooksDb,
    recordErpAudit,
    listErpAuditLogs,
    close,
  };
}
