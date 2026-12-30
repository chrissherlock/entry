/**
 * Shared Business Dimensions & External-Reference Master-Data Registry (#22).
 *
 * Provides canonical Projects, Locations (branches/warehouses/stores/tanks),
 * External-Reference ID mapping, and Dimensional P&L reporting across modules
 * while keeping historical posted transactions interpretable after archival.
 */

import { runInTransaction, utcNowIso } from '../../../packages/shared-runtime/index.js';
import { LedgerError } from '../ledger/ledger.js';

const PROJECT_STATUSES = new Set(['active', 'completed', 'archived']);
const LOCATION_TYPES = new Set(['warehouse', 'store', 'branch', 'office', 'tank', 'other']);
const EXTERNAL_ENTITY_TYPES = new Set([
  'contact',
  'product',
  'department',
  'project',
  'location',
  'tax_code',
  'document',
]);

function ensureDimensionsSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      code TEXT NOT NULL COLLATE NOCASE,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'archived')),
      customer_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
      department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
      start_date TEXT NOT NULL DEFAULT '',
      end_date TEXT NOT NULL DEFAULT '',
      budget_cents INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (ledger_id, code)
    );

    CREATE TABLE IF NOT EXISTS locations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      code TEXT NOT NULL COLLATE NOCASE,
      name TEXT NOT NULL,
      location_type TEXT NOT NULL DEFAULT 'branch'
        CHECK (location_type IN ('warehouse', 'store', 'branch', 'office', 'tank', 'other')),
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (ledger_id, code)
    );

    CREATE TABLE IF NOT EXISTS external_references (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
      entity_type TEXT NOT NULL
        CHECK (entity_type IN ('contact', 'product', 'department', 'project', 'location', 'tax_code', 'document')),
      entry_entity_id INTEGER NOT NULL,
      source_system TEXT NOT NULL COLLATE NOCASE,
      external_id TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (ledger_id, entity_type, source_system, external_id)
    );
  `);

  const jlCols = new Set(db.prepare('PRAGMA table_info(journal_lines)').all().map((c) => c.name));
  if (!jlCols.has('project_id')) {
    db.exec('ALTER TABLE journal_lines ADD COLUMN project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL;');
  }
  if (!jlCols.has('location_id')) {
    db.exec('ALTER TABLE journal_lines ADD COLUMN location_id INTEGER REFERENCES locations(id) ON DELETE SET NULL;');
  }
}

function mapProject(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    ledgerId: Number(row.ledger_id),
    code: row.code,
    name: row.name,
    status: row.status,
    customerId: row.customer_id !== null ? Number(row.customer_id) : null,
    departmentId: row.department_id !== null ? Number(row.department_id) : null,
    startDate: row.start_date || '',
    endDate: row.end_date || '',
    budgetCents: Number(row.budget_cents || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapLocation(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    ledgerId: Number(row.ledger_id),
    code: row.code,
    name: row.name,
    locationType: row.location_type,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapExtRef(row) {
  if (!row) return null;
  let metadata = {};
  try {
    metadata = JSON.parse(row.metadata_json || '{}');
  } catch {
    metadata = {};
  }
  return {
    id: Number(row.id),
    ledgerId: Number(row.ledger_id),
    entityType: row.entity_type,
    entryEntityId: Number(row.entry_entity_id),
    sourceSystem: row.source_system,
    externalId: row.external_id,
    metadata,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createDimensions(db, { ledger } = {}) {
  ensureDimensionsSchema(db);

  function listProjects(ledgerId = null, { includeArchived = true } = {}) {
    const active = ledger.resolveLedger(ledgerId);
    const sql = includeArchived
      ? 'SELECT * FROM projects WHERE ledger_id = ? ORDER BY code ASC'
      : "SELECT * FROM projects WHERE ledger_id = ? AND status != 'archived' ORDER BY code ASC";
    return db.prepare(sql).all(active.id).map(mapProject);
  }

  function createProject(
    { code, name, status = 'active', customerId = null, departmentId = null, startDate = '', endDate = '', budgetCents = 0 } = {},
    ledgerId = null
  ) {
    const active = ledger.resolveLedger(ledgerId);
    const cleanCode = String(code || '').trim().toUpperCase();
    const cleanName = String(name || '').trim();
    if (!cleanCode || !cleanName) throw new LedgerError('Project code and name are required.', 400);
    const cleanStatus = String(status || 'active').toLowerCase();
    if (!PROJECT_STATUSES.has(cleanStatus)) throw new LedgerError('Invalid project status.', 400);
    const nowIso = utcNowIso();
    try {
      const info = db
        .prepare(
          `INSERT INTO projects (
            ledger_id, code, name, status, customer_id, department_id,
            start_date, end_date, budget_cents, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          active.id,
          cleanCode,
          cleanName,
          cleanStatus,
          customerId ? Number(customerId) : null,
          departmentId ? Number(departmentId) : null,
          String(startDate || ''),
          String(endDate || ''),
          Math.round(Number(budgetCents || 0)),
          nowIso,
          nowIso
        );
      return mapProject(db.prepare('SELECT * FROM projects WHERE id = ?').get(info.lastInsertRowid));
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError(`Project code "${cleanCode}" already exists.`, 409);
      }
      throw err;
    }
  }

  function updateProject(projectId, updates = {}, ledgerId = null) {
    const active = ledger.resolveLedger(ledgerId);
    const existing = db
      .prepare('SELECT * FROM projects WHERE id = ? AND ledger_id = ?')
      .get(Number(projectId), active.id);
    if (!existing) throw new LedgerError('Project not found.', 404);
    const nextStatus = updates.status !== undefined ? String(updates.status).toLowerCase() : existing.status;
    if (!PROJECT_STATUSES.has(nextStatus)) throw new LedgerError('Invalid project status.', 400);
    db.prepare(
      `UPDATE projects
       SET name = ?, status = ?, end_date = ?, budget_cents = ?, updated_at = ?
       WHERE id = ? AND ledger_id = ?`
    ).run(
      updates.name !== undefined ? String(updates.name).trim() || existing.name : existing.name,
      nextStatus,
      updates.endDate !== undefined ? String(updates.endDate || '') : existing.end_date,
      updates.budgetCents !== undefined ? Math.round(Number(updates.budgetCents)) : existing.budget_cents,
      utcNowIso(),
      existing.id,
      active.id
    );
    return mapProject(db.prepare('SELECT * FROM projects WHERE id = ?').get(existing.id));
  }

  function listLocations(ledgerId = null, { includeInactive = true } = {}) {
    const active = ledger.resolveLedger(ledgerId);
    const sql = includeInactive
      ? 'SELECT * FROM locations WHERE ledger_id = ? ORDER BY code ASC'
      : 'SELECT * FROM locations WHERE ledger_id = ? AND is_active = 1 ORDER BY code ASC';
    return db.prepare(sql).all(active.id).map(mapLocation);
  }

  function createLocation({ code, name, locationType = 'branch' } = {}, ledgerId = null) {
    const active = ledger.resolveLedger(ledgerId);
    const cleanCode = String(code || '').trim().toUpperCase();
    const cleanName = String(name || '').trim();
    if (!cleanCode || !cleanName) throw new LedgerError('Location code and name are required.', 400);
    const cleanType = String(locationType || 'branch').toLowerCase();
    if (!LOCATION_TYPES.has(cleanType)) throw new LedgerError('Invalid locationType.', 400);
    const nowIso = utcNowIso();
    try {
      const info = db
        .prepare(
          `INSERT INTO locations (ledger_id, code, name, location_type, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?)`
        )
        .run(active.id, cleanCode, cleanName, cleanType, nowIso, nowIso);
      return mapLocation(db.prepare('SELECT * FROM locations WHERE id = ?').get(info.lastInsertRowid));
    } catch (err) {
      if (String(err?.message).includes('UNIQUE constraint failed')) {
        throw new LedgerError(`Location code "${cleanCode}" already exists.`, 409);
      }
      throw err;
    }
  }

  function updateLocation(locationId, updates = {}, ledgerId = null) {
    const active = ledger.resolveLedger(ledgerId);
    const existing = db
      .prepare('SELECT * FROM locations WHERE id = ? AND ledger_id = ?')
      .get(Number(locationId), active.id);
    if (!existing) throw new LedgerError('Location not found.', 404);
    const nextType =
      updates.locationType !== undefined ? String(updates.locationType).toLowerCase() : existing.location_type;
    if (!LOCATION_TYPES.has(nextType)) throw new LedgerError('Invalid locationType.', 400);
    const nextActive = updates.isActive !== undefined ? (updates.isActive ? 1 : 0) : existing.is_active;
    db.prepare(
      'UPDATE locations SET name = ?, location_type = ?, is_active = ?, updated_at = ? WHERE id = ? AND ledger_id = ?'
    ).run(
      updates.name !== undefined ? String(updates.name).trim() || existing.name : existing.name,
      nextType,
      nextActive,
      utcNowIso(),
      existing.id,
      active.id
    );
    return mapLocation(db.prepare('SELECT * FROM locations WHERE id = ?').get(existing.id));
  }

  function upsertExternalReference(
    { entityType, entryEntityId, sourceSystem, externalId, metadata = {} } = {},
    ledgerId = null
  ) {
    const active = ledger.resolveLedger(ledgerId);
    const cleanType = String(entityType || '').trim().toLowerCase();
    if (!EXTERNAL_ENTITY_TYPES.has(cleanType)) {
      throw new LedgerError('Invalid external reference entityType.', 400);
    }
    const numId = Number(entryEntityId);
    if (!Number.isInteger(numId) || numId <= 0) {
      throw new LedgerError('Valid positive entryEntityId is required.', 400);
    }
    const cleanSource = String(sourceSystem || '').trim();
    const cleanExtId = String(externalId || '').trim();
    if (!cleanSource || !cleanExtId) {
      throw new LedgerError('sourceSystem and externalId are required.', 400);
    }
    const nowIso = utcNowIso();
    return runInTransaction(db, () => {
      db.prepare(
        `INSERT INTO external_references (
          ledger_id, entity_type, entry_entity_id, source_system, external_id, metadata_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (ledger_id, entity_type, source_system, external_id) DO UPDATE SET
          entry_entity_id = excluded.entry_entity_id,
          metadata_json = excluded.metadata_json,
          updated_at = excluded.updated_at`
      ).run(
        active.id,
        cleanType,
        numId,
        cleanSource,
        cleanExtId,
        JSON.stringify(metadata && typeof metadata === 'object' ? metadata : {}),
        nowIso,
        nowIso
      );
      return mapExtRef(
        db
          .prepare(
            `SELECT * FROM external_references
             WHERE ledger_id = ? AND entity_type = ? AND source_system = ? AND external_id = ?`
          )
          .get(active.id, cleanType, cleanSource, cleanExtId)
      );
    });
  }

  function resolveExternalReferences(
    ledgerId = null,
    { entityType = '', sourceSystem = '', externalId = '', entryEntityId = null } = {}
  ) {
    const active = ledger.resolveLedger(ledgerId);
    const clauses = ['ledger_id = ?'];
    const params = [active.id];
    if (entityType) {
      clauses.push('entity_type = ?');
      params.push(String(entityType).trim().toLowerCase());
    }
    if (sourceSystem) {
      clauses.push('source_system = ?');
      params.push(String(sourceSystem).trim());
    }
    if (externalId) {
      clauses.push('external_id = ?');
      params.push(String(externalId).trim());
    }
    if (entryEntityId) {
      clauses.push('entry_entity_id = ?');
      params.push(Number(entryEntityId));
    }
    return db
      .prepare(`SELECT * FROM external_references WHERE ${clauses.join(' AND ')} ORDER BY id DESC LIMIT 200`)
      .all(...params)
      .map(mapExtRef);
  }

  function getDimensionalSummary(ledgerId = null, { dimension = 'project', startDate = '', endDate = '' } = {}) {
    const active = ledger.resolveLedger(ledgerId);
    const dim = String(dimension || 'project').toLowerCase();
    const spec =
      dim === 'location'
        ? { col: 'jl.location_id', table: 'locations', labelCol: 'd.name', codeCol: 'd.code', statusCol: "CASE WHEN d.is_active = 1 THEN 'active' ELSE 'inactive' END" }
        : dim === 'department'
          ? { col: 'jl.department_id', table: 'departments', labelCol: 'd.name', codeCol: 'd.code', statusCol: "CASE WHEN d.is_active = 1 THEN 'active' ELSE 'inactive' END" }
          : { col: 'jl.project_id', table: 'projects', labelCol: 'd.name', codeCol: 'd.code', statusCol: 'd.status' };

    const clauses = ['je.ledger_id = ?', "je.entry_type != 'closing'", `${spec.col} IS NOT NULL`];
    const params = [active.id];
    if (startDate) {
      clauses.push('je.entry_date >= ?');
      params.push(String(startDate));
    }
    if (endDate) {
      clauses.push('je.entry_date <= ?');
      params.push(String(endDate).length === 10 ? `${endDate}T23:59:59.999Z` : String(endDate));
    }

    const rows = db
      .prepare(
        `SELECT ${spec.col} AS dimensionId,
                ${spec.codeCol} AS code,
                ${spec.labelCol} AS name,
                ${spec.statusCol} AS status,
                SUM(CASE WHEN a.type = 'income' THEN (jl.credit_cents - jl.debit_cents) ELSE 0 END) AS revenueCents,
                SUM(CASE WHEN a.type = 'expense' THEN (jl.debit_cents - jl.credit_cents) ELSE 0 END) AS expenseCents
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.entry_id
         JOIN accounts a ON a.id = jl.account_id
         JOIN ${spec.table} d ON d.id = ${spec.col}
         WHERE ${clauses.join(' AND ')}
         GROUP BY ${spec.col}
         ORDER BY code ASC`
      )
      .all(...params)
      .map((r) => {
        const revenueCents = Number(r.revenueCents || 0);
        const expenseCents = Number(r.expenseCents || 0);
        return {
          dimensionId: Number(r.dimensionId),
          code: r.code,
          name: r.name,
          status: r.status,
          revenueCents,
          expenseCents,
          netProfitCents: revenueCents - expenseCents,
        };
      });

    return {
      ledgerId: active.id,
      dimension: dim,
      rows,
    };
  }

  return {
    listProjects,
    createProject,
    updateProject,
    listLocations,
    createLocation,
    updateLocation,
    upsertExternalReference,
    resolveExternalReferences,
    getDimensionalSummary,
  };
}
