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
import { utcNowIso } from '../../../packages/shared-runtime/index.js';
import { HttpError } from '../../../packages/shared-runtime/index.js';
import {
  ensureGovernanceAuditReceiptSchema,
  receiveGovernanceAuditEnvelope,
  listGovernanceAuditReceipts,
  listGovernanceAuditQuarantine,
} from './governance-audit-receiver.js';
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
import { resolveGovernanceAndSodState } from '../shared/cross-module-audit-contract.js';
import { ensureLegalEntityRegistrySchemaV1 } from './legal-entity-schema.js';
import { ensureLegalEntityAdminSchemaV1 } from './legal-entity-admin-schema.js';
import { createLegalEntityAdministrationService } from './legal-entity-admin.js';
import { createIdentityVerificationService } from './identity-verification.js';
import {
  ACCOUNT_ACCESS_TIERS,
  CAPABILITY_REGISTRY,
  VALID_FIELD_SCOPES,
  evaluateCapabilitySod,
  getDirectPrerequisites,
} from '../auth/permission-graph.js';
import {
  compileSubrolesToCapabilities,
  evaluateSubroleSod,
  resolveSubrolesFromCapabilities,
} from '../auth/subrole-registry.js';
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

const ERP_GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const erpCreationCapabilities = new WeakMap();

export function isErpIdentityOpenError(error) {
  const code = String(error?.code || '');
  return code.startsWith('ERP_IDENTITY_')
    || code === 'ERP_DATABASE_UNSAFE'
    || code === 'ERP_DATABASE_CHANGED_DURING_OPEN';
}

function erpIdentityError(code, message) {
  return new HttpError(message, 409, code);
}

function normalizeExpectedErpGuid(value) {
  const guid = String(value ?? '').trim().toLowerCase();
  if (!ERP_GUID_PATTERN.test(guid)) {
    throw erpIdentityError(
      'ERP_IDENTITY_EXPECTED_INVALID',
      'The selected Catalog system does not provide a valid canonical ERP identity.'
    );
  }
  return guid;
}

function assertErpDatabaseIdentity(db, expectedGuid) {
  const metadataTable = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'erp_metadata'"
  ).get();
  if (!metadataTable) {
    throw erpIdentityError(
      'ERP_IDENTITY_MISSING',
      'The existing ERP database has no tenant identity metadata; normal open is blocked.'
    );
  }

  let columns;
  try {
    columns = new Set(db.prepare('PRAGMA table_info(erp_metadata)').all().map((column) => column.name));
  } catch {
    throw erpIdentityError(
      'ERP_IDENTITY_MALFORMED',
      'The existing ERP database tenant identity metadata cannot be inspected safely.'
    );
  }
  for (const column of ['id', 'erp_guid', 'slug', 'name', 'created_at', 'updated_at']) {
    if (!columns.has(column)) {
      throw erpIdentityError(
        'ERP_IDENTITY_MALFORMED',
        'The existing ERP database tenant identity metadata is incomplete or malformed.'
      );
    }
  }

  let rows;
  try {
    rows = db.prepare('SELECT id, erp_guid FROM erp_metadata').all();
  } catch {
    throw erpIdentityError(
      'ERP_IDENTITY_MALFORMED',
      'The existing ERP database tenant identity metadata cannot be read safely.'
    );
  }
  if (rows.length === 0) {
    throw erpIdentityError(
      'ERP_IDENTITY_MISSING',
      'The existing ERP database has no tenant identity row; normal open is blocked.'
    );
  }
  if (rows.length !== 1 || Number(rows[0].id) !== 1) {
    throw erpIdentityError(
      'ERP_IDENTITY_MALFORMED',
      'The existing ERP database has an ambiguous tenant identity record.'
    );
  }

  const storedGuid = String(rows[0].erp_guid ?? '').trim().toLowerCase();
  if (!ERP_GUID_PATTERN.test(storedGuid)) {
    throw erpIdentityError(
      'ERP_IDENTITY_MALFORMED',
      'The existing ERP database tenant identity is empty or malformed.'
    );
  }
  if (storedGuid !== expectedGuid) {
    throw erpIdentityError(
      'ERP_IDENTITY_MISMATCH',
      'The ERP database belongs to a different Catalog identity; normal open is blocked.'
    );
  }
}

function sameFileIdentity(left, right) {
  return Boolean(left && right && left.dev === right.dev && left.ino === right.ino);
}

function statRegularErpFile(erpDbPath, expectedStat = null) {
  let stat;
  try {
    stat = fs.lstatSync(erpDbPath);
  } catch {
    throw erpIdentityError(
      'ERP_IDENTITY_MISSING',
      'The ERP database file is missing; normal open cannot create or adopt a replacement.'
    );
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw erpIdentityError(
      'ERP_DATABASE_UNSAFE',
      'The ERP database path is not a regular file; normal open is blocked.'
    );
  }
  if (expectedStat && !sameFileIdentity(stat, expectedStat)) {
    throw erpIdentityError(
      'ERP_DATABASE_CHANGED_DURING_OPEN',
      'The ERP database file changed during identity verification; normal open is blocked.'
    );
  }
  return stat;
}

/**
 * Exclusively reserves a genuinely new ERP database file and returns a
 * one-use in-process capability proving that this call created the file.
 * The capability is bound to the resolved path and filesystem object.
 */
export function reserveNewErpDatabase(erpDbPath, createdFiles = []) {
  if (typeof erpDbPath !== 'string' || !erpDbPath.trim() || erpDbPath === ':memory:') {
    throw new TypeError('A disk ERP database path is required for exclusive reservation.');
  }
  const resolvedPath = path.resolve(erpDbPath);
  const fd = fs.openSync(resolvedPath, 'wx', 0o600);
  let stat;
  try {
    stat = fs.fstatSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (!stat.isFile() || stat.size !== 0) {
    fs.rmSync(resolvedPath, { force: true });
    throw erpIdentityError(
      'ERP_NEW_STORE_PROVENANCE_INVALID',
      'The exclusively reserved ERP database is not a new empty regular file.'
    );
  }
  createdFiles.push(resolvedPath);
  const capability = Object.freeze({});
  erpCreationCapabilities.set(capability, {
    path: resolvedPath,
    dev: stat.dev,
    ino: stat.ino,
  });
  return capability;
}

export function openErpDatabase(
  erpDbPath,
  {
    erpGuid = '',
    systemSlug = '',
    systemName = '',
    creationCapability = null,
  } = {}
) {
  const expectedGuid = normalizeExpectedErpGuid(erpGuid);
  const isMemoryDatabase = erpDbPath === ':memory:';
  let isNewStore = isMemoryDatabase;
  let expectedFileStat = null;

  if (!isMemoryDatabase) {
    if (creationCapability) {
      const proof = erpCreationCapabilities.get(creationCapability);
      const resolvedPath = path.resolve(erpDbPath);
      if (!proof || proof.path !== resolvedPath) {
        throw erpIdentityError(
          'ERP_NEW_STORE_PROVENANCE_INVALID',
          'The ERP database creation capability is invalid or belongs to another path.'
        );
      }
      expectedFileStat = statRegularErpFile(resolvedPath);
      if (expectedFileStat.dev !== proof.dev || expectedFileStat.ino !== proof.ino || expectedFileStat.size !== 0) {
        throw erpIdentityError(
          'ERP_NEW_STORE_PROVENANCE_INVALID',
          'The exclusively reserved ERP database changed before initialisation.'
        );
      }
      erpCreationCapabilities.delete(creationCapability);
      isNewStore = true;
    } else {
      expectedFileStat = statRegularErpFile(erpDbPath);
      let inspectionDb = null;
      try {
        inspectionDb = new DatabaseSync(erpDbPath, { readOnly: true });
        assertErpDatabaseIdentity(inspectionDb, expectedGuid);
      } catch (error) {
        if (error?.code?.startsWith('ERP_IDENTITY_') || error?.code === 'ERP_DATABASE_UNSAFE'
          || error?.code === 'ERP_DATABASE_CHANGED_DURING_OPEN') {
          throw error;
        }
        throw erpIdentityError(
          'ERP_IDENTITY_INSPECTION_FAILED',
          'The existing ERP database identity could not be inspected safely.'
        );
      } finally {
        try {
          inspectionDb?.close();
        } catch {
          // Preserve the original identity-inspection failure.
        }
      }
      statRegularErpFile(erpDbPath, expectedFileStat);
    }
  }

  let db = null;
  try {
    db = new DatabaseSync(erpDbPath);
    if (!isNewStore) {
      statRegularErpFile(erpDbPath, expectedFileStat);
      // Revalidate on the writable connection before WAL activation or any DDL.
      assertErpDatabaseIdentity(db, expectedGuid);
    } else if (!isMemoryDatabase) {
      const currentStat = statRegularErpFile(erpDbPath, expectedFileStat);
      if (currentStat.size !== 0) {
        throw erpIdentityError(
          'ERP_NEW_STORE_PROVENANCE_INVALID',
          'The reserved ERP database is no longer empty at initialisation.'
        );
      }
      const existingObjects = db.prepare(
        "SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'view', 'trigger') AND name NOT LIKE 'sqlite_%'"
      ).all();
      if (existingObjects.length > 0) {
        throw erpIdentityError(
          'ERP_NEW_STORE_PROVENANCE_INVALID',
          'The reserved ERP database already contains schema objects; initialisation is blocked.'
        );
      }
    }

    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
    if (!isMemoryDatabase) {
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
        governance_mode TEXT NOT NULL DEFAULT 'UNKNOWN',
        sod_mode TEXT NOT NULL DEFAULT 'UNKNOWN',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
    `);
    ensureGovernanceAuditReceiptSchema(db);

    const erpAuditCols = new Set(
      db.prepare('PRAGMA table_info(erp_audit_logs)').all().map((c) => c.name)
    );
    if (!erpAuditCols.has('governance_mode')) {
      db.exec("ALTER TABLE erp_audit_logs ADD COLUMN governance_mode TEXT NOT NULL DEFAULT 'UNKNOWN'");
    }
    if (!erpAuditCols.has('sod_mode')) {
      db.exec("ALTER TABLE erp_audit_logs ADD COLUMN sod_mode TEXT NOT NULL DEFAULT 'UNKNOWN'");
    }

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

      CREATE TABLE IF NOT EXISTS erp_custom_roles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        capabilities_json TEXT NOT NULL DEFAULT '[]',
        subroles_json TEXT NOT NULL DEFAULT '[]',
        access_tiers_json TEXT NOT NULL DEFAULT '["general"]',
        field_scopes_json TEXT NOT NULL DEFAULT '[]',
        created_by TEXT NOT NULL DEFAULT 'admin',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      CREATE TABLE IF NOT EXISTS user_custom_roles (
        user_id INTEGER NOT NULL,
        role_id INTEGER NOT NULL REFERENCES erp_custom_roles(id) ON DELETE CASCADE,
        assigned_by TEXT NOT NULL DEFAULT 'admin',
        assigned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        PRIMARY KEY (user_id, role_id)
      );
    `);

    // Backward-compatible subroles_json, access_tiers_json & field_scopes_json columns on erp_custom_roles (ADR-0034, ADR-0035)
    const customRoleCols = new Set(db.prepare('PRAGMA table_info(erp_custom_roles)').all().map((c) => c.name));
    if (!customRoleCols.has('subroles_json')) {
      db.exec("ALTER TABLE erp_custom_roles ADD COLUMN subroles_json TEXT NOT NULL DEFAULT '[]';");
    }
    if (!customRoleCols.has('access_tiers_json')) {
      db.exec('ALTER TABLE erp_custom_roles ADD COLUMN access_tiers_json TEXT NOT NULL DEFAULT \'["general"]\';');
    }
    if (!customRoleCols.has('field_scopes_json')) {
      db.exec("ALTER TABLE erp_custom_roles ADD COLUMN field_scopes_json TEXT NOT NULL DEFAULT '[]';");
    }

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

    if (isNewStore) {
      const now = utcNowIso();
      db.prepare(
        'INSERT INTO erp_metadata (id, erp_guid, slug, name, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)'
      ).run(expectedGuid, String(systemSlug || ''), String(systemName || ''), now, now);
    }
    ensureLegalEntityRegistrySchemaV1(db);
    ensureLegalEntityAdminSchemaV1(db);
    return db;
  } catch (error) {
    try {
      db?.close();
    } catch {
      // Preserve the original ERP database open/initialisation failure.
    }
    throw error;
  }
}

export function createErpStore(erpDb, { erpGuid = '', systemSlug = '', systemName = '', booksDb = null, modules = [] } = {}) {
  const moduleGuidByType = new Map();
  for (const mod of modules || []) {
    if (mod?.moduleType && mod?.moduleGuid) {
      moduleGuidByType.set(mod.moduleType, mod.moduleGuid);
    }
  }

  const canonicalErpGuid = normalizeExpectedErpGuid(erpGuid);
  assertErpDatabaseIdentity(erpDb, canonicalErpGuid);
  const now = utcNowIso();
  const metadataUpdate = erpDb.prepare(
    'UPDATE erp_metadata SET slug = ?, name = ?, updated_at = ? WHERE id = 1 AND lower(erp_guid) = ?'
  ).run(systemSlug || '', systemName || '', now, canonicalErpGuid);
  if (Number(metadataUpdate.changes) !== 1) {
    throw erpIdentityError(
      'ERP_IDENTITY_MISMATCH',
      'The ERP database identity changed before descriptive metadata could be updated.'
    );
  }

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
    let rawGovernanceMode = null;
    try {
      const settingsRow = erpDb.prepare('SELECT governance_mode AS governanceMode FROM erp_settings WHERE id = 1').get();
      rawGovernanceMode = settingsRow?.governanceMode || null;
    } catch {
      rawGovernanceMode = null;
    }
    const { governanceMode, sodMode } = resolveGovernanceAndSodState(rawGovernanceMode);
    erpDb
      .prepare(
        `INSERT INTO erp_audit_logs (actor_user_id, actor_username, action, target_type, target_id, details_json, governance_mode, sod_mode, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        actorUserId,
        actorUsername,
        String(action),
        String(targetType || ''),
        String(targetId ?? ''),
        JSON.stringify(details || {}),
        governanceMode,
        sodMode,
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
      throw new HttpError('Valid userId and waiverId are required.', 400);
    }
    const existing = erpDb
      .prepare('SELECT id, rule_code AS ruleCode, revoked_at AS revokedAt FROM sod_conflict_waivers WHERE id = ? AND user_id = ?')
      .get(wid, uid);
    if (!existing) {
      throw new HttpError('SoD waiver not found.', 404);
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
          throw new HttpError(`Invalid operational role "${opRole}" for module "${modType}".`, 400);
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
      throw new HttpError('Valid userId is required.', 400);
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

  function persistUserGrants(uid, proposed, ts, validatedSubmitted, actor, sodEvaluation) {
    const actorUserId = actor && typeof actor === 'object' ? Number(actor.id || 0) || null : null;
    const actorUsername =
      actor && typeof actor === 'object' ? String(actor.username || 'system') : String(actor || 'system');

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

  function setUserGrants(userId, { isErpAdmin, modules: modUpdates, waivers = [], enforceSod = true } = {}, actor = 'system') {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) {
      throw new HttpError('Valid userId is required.', 400);
    }
    const cur = getUserGrants(uid);
    const proposed = buildProposedGrants(cur, { isErpAdmin, modules: modUpdates });
    const ts = utcNowIso();
    const validatedSubmitted = (Array.isArray(waivers) ? waivers : []).map((w) => validateWaiverSubmission(w, ts));
    const actorUserId = actor && typeof actor === 'object' ? Number(actor.id || 0) || null : null;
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
      const err = new HttpError(sodEvaluation.blockingReason, 409, sodEvaluation.blockingCode);
      err.details = sodEvaluation;
      throw err;
    }

    return persistUserGrants(uid, proposed, ts, validatedSubmitted, actor, sodEvaluation);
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

    const proposed = buildProposedGrants(cur, {
      isErpAdmin: hasAdminDuty !== undefined ? Boolean(hasAdminDuty) : cur.isErpAdmin,
      modules: modUpdates,
    });
    const ts = utcNowIso();
    const actorUserId = actor && typeof actor === 'object' ? Number(actor.id || 0) || null : null;
    const sodEvaluation = evaluateSodConflicts({
      targetUserId: uid,
      actorUserId,
      grants: proposed,
      previousGrants: cur,
      governanceMode: getEntityContext().governanceMode,
      activeWaivers: cur.activeWaivers || [],
      nowIso: ts,
    });

    // Legacy sync always blocks CRITICAL conflicts. Self-service sync also blocks
    // every conflict that would make the actor's own proposed grant set unsaveable.
    const isSelfUpdate = Boolean(actorUserId && actorUserId === uid);
    if (enforceSod && (sodEvaluation.summary.critical > 0 || (isSelfUpdate && !sodEvaluation.canSave))) {
      const err = new HttpError(sodEvaluation.blockingReason, 409, sodEvaluation.blockingCode);
      err.details = sodEvaluation;
      throw err;
    }

    // Reuse the exact proposal and SoD evaluation used above. The prior path
    // called setUserGrants(), repeating the grant read, proposal build and
    // SoD evaluation for an identical synchronisation operation.
    persistUserGrants(uid, proposed, ts, [], actor || 'system', sodEvaluation);
  }

  function listErpAuditLogs(limit = 50) {
    const lim = Math.max(1, Math.min(200, Number(limit) || 50));
    return erpDb
      .prepare(
        `SELECT id, actor_user_id AS actorUserId, actor_username AS actorUsername,
                action, target_type AS targetType, target_id AS targetId,
                details_json AS detailsJson,
                governance_mode AS governanceMode, sod_mode AS sodMode,
                created_at AS createdAt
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
        governanceMode: r.governanceMode || 'UNKNOWN',
        sodMode: r.sodMode || 'UNKNOWN',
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

    if (next.governanceMode === 'SOD_DISABLED' && preview.current.governanceMode !== 'SOD_DISABLED') {
      recordErpAudit(actor, 'erp.governance.sod_disabled', 'erp_settings', '1', {
        deliberateOverride: true,
        previousGovernanceMode: preview.current.governanceMode,
        newGovernanceMode: 'SOD_DISABLED',
        activeUserCount,
        notice:
          'Administrator deliberately disabled Separation of Duties enforcement (distinct from genuine SINGLE_OWNER operation). Admin Duty isolation (ADR-0005) remains enforced.',
      });
    }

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

  const hasPostedHistory = () => {
    if (!booksDb || typeof booksDb.prepare !== 'function') return null;
    try {
      return Boolean(booksDb.prepare('SELECT 1 FROM journal_entries LIMIT 1').get());
    } catch {
      return null;
    }
  };

  const legalEntityAdministration = createLegalEntityAdministrationService(erpDb, { recordAudit: recordErpAudit, bookkeepingSystemRef: erpGuid });

  // Resolve exact #630 decisions on demand. This never installs the optional
  // identity schema: an absent schema or owning #627/#629 resolver remains fail-closed.
  function resolveIdentityVerification(input = {}) {
    let identityService;
    try {
      identityService = createIdentityVerificationService(erpDb, {
        systemRef: canonicalErpGuid,
        recordAudit: recordErpAudit,
      });
    } catch (error) {
      if (error?.code === 'IDENTITY_SCHEMA_NOT_INSTALLED') {
        const unavailable = new Error('The explicit #630 identity-verification schema is not installed for this ERP system.');
        unavailable.status = 503;
        unavailable.code = 'VERIFICATION_RUNTIME_UNAVAILABLE';
        throw unavailable;
      }
      throw error;
    }
    return identityService.resolveForAccountingEntity(input);
  }

  function normalizeCustomRoleCapabilities(rawCapabilities) {
    if (!Array.isArray(rawCapabilities)) {
      throw new HttpError('capabilities must be an array of capability keys.', 400, 'INVALID_CAPABILITIES');
    }
    const clean = [];
    const seen = new Set();
    for (const key of rawCapabilities) {
      const k = String(key || '').trim();
      if (!k) continue;
      if (!CAPABILITY_REGISTRY[k]) {
        throw new HttpError(`Unknown capability key "${k}".`, 400, 'INVALID_CAPABILITY');
      }
      if (CAPABILITY_REGISTRY[k].module === 'settings') {
        throw new HttpError(`Admin capability "${k}" cannot be assigned to operational custom roles.`, 400, 'INVALID_CAPABILITY');
      }
      if (!seen.has(k)) {
        seen.add(k);
        clean.push(k);
      }
    }
    if (clean.length === 0) {
      throw new HttpError('A custom role must grant at least one capability.', 400, 'EMPTY_ROLE_CAPABILITIES');
    }
    // Enforce DAG prerequisite closure server-side (ADR-0033): callers must
    // explicitly include every required prerequisite capability rather than
    // relying on silent privilege auto-expansion.
    const missing = [];
    for (const key of clean) {
      const prereqs = getDirectPrerequisites(key);
      const missingForKey = prereqs.filter((p) => !seen.has(p));
      if (missingForKey.length > 0) {
        missing.push({ capability: key, missingPrerequisites: missingForKey });
      }
    }
    if (missing.length > 0) {
      const summary = missing
        .map((m) => `${m.capability} requires [${m.missingPrerequisites.join(', ')}]`)
        .join('; ');
      throw new HttpError(
        `Custom role is missing required prerequisite capabilities: ${summary}.`,
        400,
        'MISSING_CAPABILITY_PREREQUISITES',
        { missing }
      );
    }
    return clean.sort();
  }

  function slugifyRoleName(name) {
    return String(name || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64);
  }

  function normalizeCustomRoleAccessTiers(tiers = ['general']) {
    if (tiers === undefined || tiers === null) return ['general'];
    if (!Array.isArray(tiers)) {
      throw new HttpError('accessTiers must be an array of account access tier keys.', 400, 'INVALID_ACCESS_TIER');
    }
    const clean = new Set(['general']);
    for (const raw of tiers) {
      const key = String(raw || '').trim().toLowerCase();
      if (!ACCOUNT_ACCESS_TIERS.includes(key)) {
        throw new HttpError(
          `Unknown account access tier "${raw}". Valid tiers: ${ACCOUNT_ACCESS_TIERS.join(', ')}.`,
          400,
          'INVALID_ACCESS_TIER'
        );
      }
      clean.add(key);
    }
    return ACCOUNT_ACCESS_TIERS.filter((t) => clean.has(t));
  }

  function normalizeCustomRoleFieldScopes(scopes = []) {
    if (scopes === undefined || scopes === null) return [];
    if (!Array.isArray(scopes)) {
      throw new HttpError('fieldScopes must be an array of sensitive field group keys.', 400, 'INVALID_FIELD_SCOPE');
    }
    const clean = new Set();
    for (const raw of scopes) {
      const key = String(raw || '').trim().toLowerCase();
      if (!VALID_FIELD_SCOPES.includes(key)) {
        throw new HttpError(
          `Unknown sensitive field group "${raw}". Valid field groups: ${VALID_FIELD_SCOPES.join(', ')}.`,
          400,
          'INVALID_FIELD_SCOPE'
        );
      }
      clean.add(key);
    }
    return VALID_FIELD_SCOPES.filter((s) => clean.has(s));
  }

  function hydrateCustomRoleRow(row, governanceMode = 'DUAL_DUTY_MAKER_CHECKER') {
    let explicitCaps = [];
    try {
      const parsed = JSON.parse(row.capabilities_json || '[]');
      if (Array.isArray(parsed)) explicitCaps = parsed.filter((k) => Boolean(CAPABILITY_REGISTRY[k]));
    } catch {
      explicitCaps = [];
    }
    let accessTiers = ['general'];
    try {
      const parsed = JSON.parse(row.access_tiers_json || '["general"]');
      if (Array.isArray(parsed)) {
        const valid = new Set(['general', ...parsed.filter((t) => ACCOUNT_ACCESS_TIERS.includes(t))]);
        accessTiers = ACCOUNT_ACCESS_TIERS.filter((t) => valid.has(t));
      }
    } catch {
      accessTiers = ['general'];
    }
    let fieldScopes = [];
    try {
      const parsed = JSON.parse(row.field_scopes_json || '[]');
      if (Array.isArray(parsed)) {
        const valid = new Set(parsed.filter((s) => VALID_FIELD_SCOPES.includes(s)));
        fieldScopes = VALID_FIELD_SCOPES.filter((s) => valid.has(s));
      }
    } catch {
      fieldScopes = [];
    }
    const sod = evaluateSubroleSod(explicitCaps, { governanceMode });
    let storedSubroles = [];
    try {
      const parsed = JSON.parse(row.subroles_json || '[]');
      if (Array.isArray(parsed) && parsed.length > 0) storedSubroles = parsed;
    } catch {
      storedSubroles = [];
    }
    const subroles = storedSubroles.length > 0 ? storedSubroles : sod.subroles;
    const modules = [...new Set(sod.closure.map((k) => CAPABILITY_REGISTRY[k]?.module).filter(Boolean))].sort();
    return {
      id: Number(row.id),
      slug: row.slug,
      name: row.name,
      description: row.description || '',
      subroles,
      capabilities: explicitCaps,
      effectiveCapabilities: sod.closure,
      accessTiers,
      fieldScopes,
      modules,
      sodConflicts: sod.conflicts,
      subroleSodConflicts: sod.subroleConflicts,
      isSodValid: sod.isValid,
      assignedUserCount: Number(row.assigned_user_count || 0),
      createdBy: row.created_by || 'admin',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function listCustomRoles() {
    const governanceMode = getEntityContext().governanceMode || 'DUAL_DUTY_MAKER_CHECKER';
    const rows = erpDb.prepare(`
      SELECT r.id, r.slug, r.name, r.description, r.capabilities_json,
             r.subroles_json, r.access_tiers_json, r.field_scopes_json,
             r.created_by, r.created_at, r.updated_at,
             COUNT(u.user_id) AS assigned_user_count
      FROM erp_custom_roles r
      LEFT JOIN user_custom_roles u ON u.role_id = r.id
      GROUP BY r.id
      ORDER BY r.name ASC
    `).all();
    return rows.map((row) => hydrateCustomRoleRow(row, governanceMode));
  }

  function createCustomRole({ name, description = '', subroles, capabilities = [], accessTiers = ['general'], fieldScopes = [] } = {}, actor = null) {
    const cleanName = String(name || '').trim();
    if (!cleanName || cleanName.length > 80) {
      throw new HttpError('Role name is required (1–80 characters).', 400, 'INVALID_ROLE_NAME');
    }
    const slug = slugifyRoleName(cleanName);
    if (!slug) {
      throw new HttpError('Role name must contain alphanumeric characters.', 400, 'INVALID_ROLE_NAME');
    }
    const cleanDesc = String(description || '').trim().slice(0, 300);
    let cleanCaps;
    let cleanSubroles;
    if (subroles !== undefined) {
      const compiled = compileSubrolesToCapabilities(subroles);
      if (compiled.capabilities.length === 0) {
        throw new HttpError('A custom role must grant at least one subrole.', 400, 'EMPTY_ROLE_CAPABILITIES');
      }
      cleanCaps = compiled.capabilities;
      cleanSubroles = compiled.subroles;
    } else {
      cleanCaps = normalizeCustomRoleCapabilities(capabilities);
      cleanSubroles = resolveSubrolesFromCapabilities(cleanCaps);
    }
    const cleanTiers = normalizeCustomRoleAccessTiers(accessTiers);
    const cleanScopes = normalizeCustomRoleFieldScopes(fieldScopes);
    const existing = erpDb
      .prepare('SELECT id FROM erp_custom_roles WHERE lower(name) = lower(?) OR slug = ?')
      .get(cleanName, slug);
    if (existing) {
      throw new HttpError(`A custom role named "${cleanName}" already exists.`, 409, 'DUPLICATE_ROLE');
    }
    const now = utcNowIso();
    const actorUsername = actor?.username || 'admin';
    const info = erpDb.prepare(`
      INSERT INTO erp_custom_roles (slug, name, description, capabilities_json, subroles_json, access_tiers_json, field_scopes_json, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      slug,
      cleanName,
      cleanDesc,
      JSON.stringify(cleanCaps),
      JSON.stringify(cleanSubroles),
      JSON.stringify(cleanTiers),
      JSON.stringify(cleanScopes),
      actorUsername,
      now,
      now
    );
    const roleId = Number(info.lastInsertRowid);
    recordErpAudit(actor, 'erp.custom_role.create', 'custom_role', String(roleId), {
      slug,
      name: cleanName,
      subroles: cleanSubroles,
      capabilities: cleanCaps,
      accessTiers: cleanTiers,
      fieldScopes: cleanScopes,
    });
    const row = erpDb.prepare('SELECT *, 0 AS assigned_user_count FROM erp_custom_roles WHERE id = ?').get(roleId);
    return hydrateCustomRoleRow(row, getEntityContext().governanceMode || 'DUAL_DUTY_MAKER_CHECKER');
  }

  function updateCustomRole(roleId, { name, description, subroles, capabilities, accessTiers, fieldScopes } = {}, actor = null) {
    const id = Number(roleId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new HttpError('Valid custom role ID is required.', 400, 'INVALID_ROLE_ID');
    }
    const existing = erpDb.prepare('SELECT * FROM erp_custom_roles WHERE id = ?').get(id);
    if (!existing) {
      throw new HttpError(`Custom role #${id} not found.`, 404, 'ROLE_NOT_FOUND');
    }
    const nextName = name !== undefined ? String(name || '').trim() : existing.name;
    if (!nextName || nextName.length > 80) {
      throw new HttpError('Role name is required (1–80 characters).', 400, 'INVALID_ROLE_NAME');
    }
    const nextSlug = slugifyRoleName(nextName);
    if (!nextSlug) {
      throw new HttpError('Role name must contain alphanumeric characters.', 400, 'INVALID_ROLE_NAME');
    }
    const clash = erpDb
      .prepare('SELECT id FROM erp_custom_roles WHERE (lower(name) = lower(?) OR slug = ?) AND id != ?')
      .get(nextName, nextSlug, id);
    if (clash) {
      throw new HttpError(`Another custom role named "${nextName}" already exists.`, 409, 'DUPLICATE_ROLE');
    }
    const nextDesc = description !== undefined ? String(description || '').trim().slice(0, 300) : existing.description;
    let nextCaps;
    let nextSubroles;
    if (subroles !== undefined) {
      const compiled = compileSubrolesToCapabilities(subroles);
      if (compiled.capabilities.length === 0) {
        throw new HttpError('A custom role must grant at least one subrole.', 400, 'EMPTY_ROLE_CAPABILITIES');
      }
      nextCaps = compiled.capabilities;
      nextSubroles = compiled.subroles;
    } else if (capabilities !== undefined) {
      nextCaps = normalizeCustomRoleCapabilities(capabilities);
      nextSubroles = resolveSubrolesFromCapabilities(nextCaps);
    } else {
      nextCaps = JSON.parse(existing.capabilities_json || '[]');
      nextSubroles = resolveSubrolesFromCapabilities(nextCaps);
    }
    const nextTiers = accessTiers !== undefined
      ? normalizeCustomRoleAccessTiers(accessTiers)
      : normalizeCustomRoleAccessTiers(JSON.parse(existing.access_tiers_json || '["general"]'));
    const nextScopes = fieldScopes !== undefined
      ? normalizeCustomRoleFieldScopes(fieldScopes)
      : normalizeCustomRoleFieldScopes(JSON.parse(existing.field_scopes_json || '[]'));
    const now = utcNowIso();
    erpDb.prepare(`
      UPDATE erp_custom_roles
      SET slug = ?, name = ?, description = ?, capabilities_json = ?, subroles_json = ?, access_tiers_json = ?, field_scopes_json = ?, updated_at = ?
      WHERE id = ?
    `).run(nextSlug, nextName, nextDesc, JSON.stringify(nextCaps), JSON.stringify(nextSubroles), JSON.stringify(nextTiers), JSON.stringify(nextScopes), now, id);
    recordErpAudit(actor, 'erp.custom_role.update', 'custom_role', String(id), {
      slug: nextSlug,
      name: nextName,
      subroles: nextSubroles,
      capabilities: nextCaps,
      accessTiers: nextTiers,
      fieldScopes: nextScopes,
    });
    const row = erpDb.prepare(`
      SELECT r.*, (SELECT COUNT(*) FROM user_custom_roles u WHERE u.role_id = r.id) AS assigned_user_count
      FROM erp_custom_roles r WHERE r.id = ?
    `).get(id);
    return hydrateCustomRoleRow(row, getEntityContext().governanceMode || 'DUAL_DUTY_MAKER_CHECKER');
  }

  function deleteCustomRole(roleId, actor = null) {
    const id = Number(roleId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new HttpError('Valid custom role ID is required.', 400, 'INVALID_ROLE_ID');
    }
    const existing = erpDb.prepare('SELECT id, slug, name FROM erp_custom_roles WHERE id = ?').get(id);
    if (!existing) {
      throw new HttpError(`Custom role #${id} not found.`, 404, 'ROLE_NOT_FOUND');
    }
    erpDb.prepare('DELETE FROM user_custom_roles WHERE role_id = ?').run(id);
    erpDb.prepare('DELETE FROM erp_custom_roles WHERE id = ?').run(id);
    recordErpAudit(actor, 'erp.custom_role.delete', 'custom_role', String(id), {
      slug: existing.slug,
      name: existing.name,
    });
    return { deleted: true, id, slug: existing.slug, name: existing.name };
  }

  function getUserCustomRoles(userId) {
    const uid = Number(userId);
    if (!Number.isSafeInteger(uid) || uid <= 0) {
      return { roleIds: [], roles: [], capabilities: [] };
    }
    const governanceMode = getEntityContext().governanceMode || 'DUAL_DUTY_MAKER_CHECKER';
    const rows = erpDb.prepare(`
      SELECT r.*, 1 AS assigned_user_count
      FROM erp_custom_roles r
      JOIN user_custom_roles u ON u.role_id = r.id
      WHERE u.user_id = ?
      ORDER BY r.name ASC
    `).all(uid);
    const roles = rows.map((row) => hydrateCustomRoleRow(row, governanceMode));
    const capSet = new Set();
    const tierSet = new Set(['general']);
    const scopeSet = new Set();
    for (const r of roles) {
      for (const c of r.capabilities) capSet.add(c);
      for (const t of r.accessTiers || []) tierSet.add(t);
      for (const s of r.fieldScopes || []) scopeSet.add(s);
    }
    return {
      roleIds: roles.map((r) => r.id),
      roles,
      subroles: resolveSubrolesFromCapabilities([...capSet]),
      capabilities: [...capSet].sort(),
      accessTiers: ACCOUNT_ACCESS_TIERS.filter((t) => tierSet.has(t)),
      fieldScopes: VALID_FIELD_SCOPES.filter((s) => scopeSet.has(s)),
    };
  }

  function setUserCustomRoles(userId, roleIds = [], actor = null) {
    const uid = Number(userId);
    if (!Number.isSafeInteger(uid) || uid <= 0) {
      throw new HttpError('Valid user ID is required.', 400, 'INVALID_USER_ID');
    }
    if (!Array.isArray(roleIds)) {
      throw new HttpError('roleIds must be an array of custom role IDs.', 400, 'INVALID_ROLE_IDS');
    }
    const cleanIds = [...new Set(roleIds.map((r) => Number(r)).filter((r) => Number.isSafeInteger(r) && r > 0))];
    for (const rid of cleanIds) {
      const exists = erpDb.prepare('SELECT id FROM erp_custom_roles WHERE id = ?').get(rid);
      if (!exists) {
        throw new HttpError(`Custom role #${rid} does not exist.`, 404, 'ROLE_NOT_FOUND');
      }
    }
    const now = utcNowIso();
    const actorUsername = actor?.username || 'admin';
    erpDb.exec('BEGIN IMMEDIATE');
    try {
      erpDb.prepare('DELETE FROM user_custom_roles WHERE user_id = ?').run(uid);
      const ins = erpDb.prepare(
        'INSERT INTO user_custom_roles (user_id, role_id, assigned_by, assigned_at) VALUES (?, ?, ?, ?)'
      );
      for (const rid of cleanIds) {
        ins.run(uid, rid, actorUsername, now);
      }
      erpDb.exec('COMMIT');
    } catch (err) {
      erpDb.exec('ROLLBACK');
      throw err;
    }
    recordErpAudit(actor, 'erp.user_custom_roles.update', 'user', String(uid), {
      roleIds: cleanIds,
    });
    return getUserCustomRoles(uid);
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
    listCustomRoles,
    createCustomRole,
    updateCustomRole,
    deleteCustomRole,
    getUserCustomRoles,
    setUserCustomRoles,
    syncUserGrantsFromAppAccess,
    canAccessModule,
    migrateFromBooksDb,
    recordErpAudit,
    receiveBooksGovernanceAuditIntent: (envelope) => receiveGovernanceAuditEnvelope(erpDb, envelope),
    receiveGovernanceAuditEnvelope: (envelope) => receiveGovernanceAuditEnvelope(erpDb, envelope),
    listGovernanceAuditReceipts: (limit = 100) => listGovernanceAuditReceipts(erpDb, limit),
    listGovernanceAuditQuarantine: (limit = 100) => listGovernanceAuditQuarantine(erpDb, limit),
    legalEntityAdministration,
    resolveIdentityVerification,
    resolveAuthoritativeLedgerOwner: (input) => legalEntityAdministration.resolveAuthoritativeLedgerOwner(input),
    hasPostedHistory,
    listErpAuditLogs,
    close,
  };
}
