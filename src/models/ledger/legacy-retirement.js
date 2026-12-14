/**
 * Stage 3 Archive & Stage 4 Table-Drop Engine for Legacy Operational Retirement
 * (`src/models/ledger/legacy-retirement.js`, Issue #64).
 *
 * Provides:
 * - `exportLegacyOperationalArchive(db)`: Deterministic SHA-256 signed JSON archive of
 *   all remaining rows in the 11 legacy operational tables before Stage 4 drop.
 * - `executeStage4LegacyTableDrop(db, opts)`: Guarded, transactional drop of all 11
 *   legacy operational tables in child-before-parent order after Stage 2 write-freeze
 *   and Stage 3 parity gates pass.
 */

import crypto from 'node:crypto';
import { LedgerError } from './ledger.js';
import { inspectLegacyOperationalTables } from './legacy-parity.js';

/** Child-before-parent drop order to respect foreign-key constraints. */
export const LEGACY_TABLES_DROP_ORDER = Object.freeze([
  'inventory_movements',
  'inventory_items',
  'payroll_lines',
  'payroll_runs',
  'loan_audit_rate_changes',
  'loan_audit_transactions',
  'loan_audit_accounts',
  'novated_packaging_transactions',
  'novated_deduction_schedules',
  'novated_lease_vehicles',
  'novated_packaging_accounts',
]);

export function exportLegacyOperationalArchive(db, { archivedAt = new Date().toISOString() } = {}) {
  const existingTables = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => String(r.name))
  );

  const tables = {};
  let totalRows = 0;

  for (const tbl of LEGACY_TABLES_DROP_ORDER) {
    if (!existingTables.has(tbl)) {
      tables[tbl] = null;
      continue;
    }
    const rows = db.prepare(`SELECT * FROM "${tbl}"`).all();
    tables[tbl] = rows;
    totalRows += rows.length;
  }

  const payload = { archivedAt, totalRows, tables };
  const archiveHash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');

  return {
    ...payload,
    archiveHash,
  };
}

export function executeStage4LegacyTableDrop(
  db,
  {
    writeFreezeEnabled = process.env.ENTRY_BLOCK_LEGACY_OPERATIONAL_WRITES === '1',
    requireWriteFreeze = true,
    requireEmpty = true,
    confirmDrop = false,
    dryRun = false,
  } = {}
) {
  const preCheck = inspectLegacyOperationalTables(db, { writeFreezeEnabled });

  if (!dryRun && !confirmDrop) {
    throw new LedgerError(
      'Stage 4 legacy table drop requires explicit confirmDrop: true (or run with dryRun: true to preview).',
      400
    );
  }
  if (requireWriteFreeze && !writeFreezeEnabled) {
    throw new LedgerError(
      'Stage 4 legacy table drop blocked: Stage 2 write freeze (ENTRY_BLOCK_LEGACY_OPERATIONAL_WRITES=1) is not enabled.',
      409
    );
  }
  if (requireEmpty && preCheck.totalLegacyRows > 0) {
    throw new LedgerError(
      `Stage 4 legacy table drop blocked: ${preCheck.totalLegacyRows} unmigrated row(s) remain in legacy operational tables. Complete Stage 3 migration/archive first.`,
      409
    );
  }

  const existingTables = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => String(r.name))
  );
  const targetTables = LEGACY_TABLES_DROP_ORDER.filter((t) => existingTables.has(t));

  if (dryRun) {
    return {
      dryRun: true,
      wouldDropTables: targetTables,
      preCheck,
    };
  }

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const tbl of targetTables) {
        db.exec(`DROP TABLE IF EXISTS "${tbl}"`);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }

  const postDropReadiness = inspectLegacyOperationalTables(db, { writeFreezeEnabled });
  return {
    dryRun: false,
    droppedTables: targetTables,
    postDropReadiness,
  };
}
