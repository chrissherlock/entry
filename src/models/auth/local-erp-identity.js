import { randomUUID } from 'node:crypto';

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDENTITY_TABLE = 'erp_metadata';
const AUDIT_TABLE = 'erp_identity_bootstrap_audit';
const BOOTSTRAP_EVENT = 'LOCAL_ERP_IDENTITY_BOOTSTRAPPED';

function identityError(code, message, status = 409) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

function tableExists(db, name) {
  return Boolean(db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).get(name));
}

function assertTableShape(db, tableName, requiredColumns) {
  if (!tableExists(db, tableName)) {
    throw identityError(
      'ERP_IDENTITY_MISSING',
      'The local ERP identity metadata schema is missing; trusted context is unavailable.'
    );
  }
  let columns;
  let definition;
  try {
    columns = db.prepare(`PRAGMA table_info("${tableName}")`).all();
    definition = db.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?"
    ).get(tableName)?.sql || '';
  } catch {
    throw identityError(
      'ERP_IDENTITY_MALFORMED',
      'The local ERP identity metadata schema cannot be inspected safely.'
    );
  }
  const byName = new Map(columns.map((column) => [column.name, column]));
  for (const [name, expected] of Object.entries(requiredColumns)) {
    const column = byName.get(name);
    if (!column || (expected.type && String(column.type).toUpperCase() !== expected.type)
      || (expected.notNull && Number(column.notnull) !== 1)
      || (expected.primaryKey && Number(column.pk) !== 1)) {
      throw identityError(
        'ERP_IDENTITY_MALFORMED',
        'The local ERP identity metadata schema is incomplete or malformed.'
      );
    }
  }
  if (!/CHECK\s*\(\s*id\s*=\s*1\s*\)/i.test(definition)) {
    throw identityError(
      'ERP_IDENTITY_MALFORMED',
      'The local ERP identity metadata schema does not enforce its singleton row.'
    );
  }
}

function assertEligibleLocalBooksDatabase(db) {
  const tables = new Set(db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table'"
  ).all().map((row) => row.name));
  if (['systems', 'erp_modules', 'catalog_erp_identities'].some((name) => tables.has(name))) {
    throw identityError(
      'ERP_IDENTITY_NOT_LOCAL_BOOKS_DATABASE',
      'The selected database is Catalog-managed and cannot receive a single-database local identity.'
    );
  }
  for (const required of ['accounts', 'journal_entries', 'users']) {
    if (!tables.has(required)) {
      throw identityError(
        'ERP_IDENTITY_NOT_LOCAL_BOOKS_DATABASE',
        'A recognised single-database Books schema is required for local ERP identity.'
      );
    }
  }
}

function assertLocalErpIdentitySchema(db) {
  assertTableShape(db, IDENTITY_TABLE, {
    id: { type: 'INTEGER', primaryKey: true },
    erp_guid: { type: 'TEXT', notNull: true },
    created_at: { type: 'TEXT', notNull: true },
    updated_at: { type: 'TEXT', notNull: true },
  });
  assertTableShape(db, AUDIT_TABLE, {
    id: { type: 'INTEGER', primaryKey: true },
    event_type: { type: 'TEXT', notNull: true },
    erp_guid: { type: 'TEXT', notNull: true },
    actor: { type: 'TEXT', notNull: true },
    reason: { type: 'TEXT', notNull: true },
    created_at: { type: 'TEXT', notNull: true },
  });
  const triggerRows = db.prepare(
    "SELECT name, sql FROM sqlite_master WHERE type = 'trigger'"
  ).all();
  const triggers = new Map(triggerRows.map((row) => [row.name, String(row.sql || '').replace(/\s+/g, ' ').toUpperCase()]));
  const requiredTriggers = [
    ['trg_local_erp_metadata_no_update', 'BEFORE UPDATE ON ERP_METADATA', 'LOCAL ERP IDENTITY IS IMMUTABLE'],
    ['trg_local_erp_metadata_no_delete', 'BEFORE DELETE ON ERP_METADATA', 'LOCAL ERP IDENTITY CANNOT BE DELETED'],
    ['trg_local_erp_identity_bootstrap_audit_no_update', 'BEFORE UPDATE ON ERP_IDENTITY_BOOTSTRAP_AUDIT', 'LOCAL ERP IDENTITY BOOTSTRAP AUDIT IS IMMUTABLE'],
    ['trg_local_erp_identity_bootstrap_audit_no_delete', 'BEFORE DELETE ON ERP_IDENTITY_BOOTSTRAP_AUDIT', 'LOCAL ERP IDENTITY BOOTSTRAP AUDIT CANNOT BE DELETED'],
  ];
  for (const [name, event, message] of requiredTriggers) {
    const sql = triggers.get(name) || '';
    if (!sql.includes(event) || !sql.includes('RAISE(ABORT') || !sql.includes(message)) {
      throw identityError(
        'ERP_IDENTITY_MALFORMED',
        'The local ERP identity immutability guards are missing or have been altered; trusted context is unavailable.'
      );
    }
  }
}

/**
 * Creates only the local identity schema and immutable guards. It deliberately
 * does not insert, infer, replace or repair the singleton identity row.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function ensureLocalErpIdentitySchema(db) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new TypeError('A local Books SQLite database connection is required.');
  }
  assertEligibleLocalBooksDatabase(db);
  const hasIdentity = tableExists(db, IDENTITY_TABLE);
  const hasAudit = tableExists(db, AUDIT_TABLE);
  if (hasIdentity !== hasAudit) {
    throw identityError(
      'ERP_IDENTITY_MALFORMED',
      'The local ERP identity schema is incomplete; automatic repair is prohibited.'
    );
  }
  if (!hasIdentity) {
    let transactionOpen = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      transactionOpen = true;
      const identityExistsAfterLock = tableExists(db, IDENTITY_TABLE);
      const auditExistsAfterLock = tableExists(db, AUDIT_TABLE);
      if (identityExistsAfterLock !== auditExistsAfterLock) {
        throw identityError(
          'ERP_IDENTITY_MALFORMED',
          'The local ERP identity schema is incomplete; automatic repair is prohibited.'
        );
      }
      if (!identityExistsAfterLock) {
        db.exec(`
          CREATE TABLE erp_metadata (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            erp_guid TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE TABLE erp_identity_bootstrap_audit (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            event_type TEXT NOT NULL CHECK (event_type = '${BOOTSTRAP_EVENT}'),
            erp_guid TEXT NOT NULL,
            actor TEXT NOT NULL CHECK (length(trim(actor)) > 0),
            reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
            created_at TEXT NOT NULL
          );
          CREATE TRIGGER trg_local_erp_metadata_no_update
          BEFORE UPDATE ON erp_metadata
          BEGIN
            SELECT RAISE(ABORT, 'Local ERP identity is immutable');
          END;
          CREATE TRIGGER trg_local_erp_metadata_no_delete
          BEFORE DELETE ON erp_metadata
          BEGIN
            SELECT RAISE(ABORT, 'Local ERP identity cannot be deleted');
          END;
          CREATE TRIGGER trg_local_erp_identity_bootstrap_audit_no_update
          BEFORE UPDATE ON erp_identity_bootstrap_audit
          BEGIN
            SELECT RAISE(ABORT, 'Local ERP identity bootstrap audit is immutable');
          END;
          CREATE TRIGGER trg_local_erp_identity_bootstrap_audit_no_delete
          BEFORE DELETE ON erp_identity_bootstrap_audit
          BEGIN
            SELECT RAISE(ABORT, 'Local ERP identity bootstrap audit cannot be deleted');
          END;
        `);
      }
      db.exec('COMMIT');
      transactionOpen = false;
    } catch (error) {
      if (transactionOpen) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Preserve the original schema-creation failure.
        }
      }
      throw error;
    }
  }
  assertLocalErpIdentitySchema(db);
}

/**
 * Resolves the immutable local-installation identity from the same SQLite
 * database used by single-database mode. The bootstrap audit row is an
 * independent consistency check against an unexpected metadata GUID change.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {{ erpGuid: string }}
 */
export function resolveLocalErpIdentity(db) {
  assertEligibleLocalBooksDatabase(db);
  assertLocalErpIdentitySchema(db);
  let rows;
  let auditRows;
  try {
    rows = db.prepare('SELECT id, erp_guid, created_at, updated_at FROM erp_metadata').all();
    auditRows = db.prepare(
      'SELECT id, event_type, erp_guid, actor, reason, created_at FROM erp_identity_bootstrap_audit'
    ).all();
  } catch {
    throw identityError(
      'ERP_IDENTITY_MALFORMED',
      'The local ERP identity metadata cannot be read safely.'
    );
  }
  if (rows.length === 0) {
    throw identityError(
      'ERP_IDENTITY_MISSING',
      'The local installation has not received its explicitly bootstrapped ERP identity.'
    );
  }
  if (rows.length !== 1 || Number(rows[0].id) !== 1) {
    throw identityError(
      'ERP_IDENTITY_AMBIGUOUS',
      'The local installation has an ambiguous ERP identity record.'
    );
  }
  const rawGuid = String(rows[0].erp_guid ?? '');
  const erpGuid = rawGuid.trim().toLowerCase();
  if (
    rawGuid !== erpGuid ||
    !UUID_V4_PATTERN.test(erpGuid) ||
    !String(rows[0].created_at ?? '').trim() ||
    !String(rows[0].updated_at ?? '').trim()
  ) {
    throw identityError(
      'ERP_IDENTITY_MALFORMED',
      'The local installation ERP identity is empty or malformed.'
    );
  }
  if (
    auditRows.length !== 1
    || Number(auditRows[0].id) !== 1
    || auditRows[0].event_type !== BOOTSTRAP_EVENT
    || String(auditRows[0].erp_guid ?? '') !== erpGuid
    || !String(auditRows[0].actor ?? '').trim()
    || !String(auditRows[0].reason ?? '').trim()
    || !String(auditRows[0].created_at ?? '').trim()
    || String(auditRows[0].created_at) !== String(rows[0].created_at)
    || String(rows[0].updated_at) !== String(rows[0].created_at)
  ) {
    throw identityError(
      'ERP_IDENTITY_CONFLICT',
      'The local ERP identity does not match its immutable bootstrap audit evidence.'
    );
  }
  return Object.freeze({ erpGuid });
}

/**
 * Explicit one-time local installation bootstrap. The GUID is generated here,
 * never accepted from the caller, and committed atomically with operator
 * attribution and reason. Repeated or inconsistent invocation fails closed.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ actor: string, reason: string }} input
 * @returns {{ erpGuid: string }}
 */
export function bootstrapLocalErpIdentity(db, { actor, reason } = {}) {
  const cleanActor = String(actor ?? '').trim();
  const cleanReason = String(reason ?? '').trim();
  if (!cleanActor || cleanActor.length > 120 || !cleanReason || cleanReason.length > 1000) {
    throw new TypeError('A non-empty operator actor (max 120 chars) and reason (max 1000 chars) are required.');
  }
  ensureLocalErpIdentitySchema(db);
  let transactionOpen = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    transactionOpen = true;
    const identityCount = Number(db.prepare('SELECT COUNT(*) AS count FROM erp_metadata').get()?.count || 0);
    const auditCount = Number(db.prepare('SELECT COUNT(*) AS count FROM erp_identity_bootstrap_audit').get()?.count || 0);
    if (identityCount !== 0 || auditCount !== 0) {
      if (identityCount === 1 && auditCount === 1) {
        resolveLocalErpIdentity(db);
        throw identityError(
          'ERP_IDENTITY_ALREADY_INITIALIZED',
          'The local ERP identity is already initialised; it was not replaced.'
        );
      }
      throw identityError(
        'ERP_IDENTITY_CONFLICT',
        'The local ERP identity contains partial or conflicting bootstrap evidence; no changes were made.'
      );
    }
    const erpGuid = randomUUID().toLowerCase();
    const createdAt = new Date().toISOString();
    db.prepare(
      'INSERT INTO erp_metadata (id, erp_guid, created_at, updated_at) VALUES (1, ?, ?, ?)'
    ).run(erpGuid, createdAt, createdAt);
    db.prepare(
      'INSERT INTO erp_identity_bootstrap_audit (id, event_type, erp_guid, actor, reason, created_at) VALUES (1, ?, ?, ?, ?, ?)'
    ).run(BOOTSTRAP_EVENT, erpGuid, cleanActor, cleanReason, createdAt);
    const identity = resolveLocalErpIdentity(db);
    db.exec('COMMIT');
    transactionOpen = false;
    return identity;
  } catch (error) {
    if (transactionOpen) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Preserve the original bootstrap failure.
      }
    }
    throw error;
  }
}

export const LOCAL_ERP_IDENTITY_BOOTSTRAP_EVENT = BOOTSTRAP_EVENT;
