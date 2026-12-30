/**
 * Automatic, idempotent lossless migration of legacy payroll rows
 * (`payroll_runs`, `payroll_lines`) from an existing Entry SQLite database
 * into Entry.Pay's isolated database.
 */

import { runInTransaction, utcNowIso } from '../../packages/shared-runtime/index.js';

const MIGRATION_KEY = 'legacy_entry_payroll_v1';

const TABLES_IN_ORDER = [
  {
    name: 'payroll_runs',
    cols: [
      'id', 'ledger_id', 'pay_period_start', 'pay_period_end', 'pay_date',
      'description', 'total_gross_cents', 'total_employer_tax_cents',
      'total_tax_withheld_cents', 'total_super_benefit_cents', 'total_net_pay_cents',
      'cash_account_id', 'wages_expense_account_id', 'payroll_tax_expense_account_id',
      'tax_payable_account_id', 'super_payable_account_id', 'journal_entry_id',
      'created_by_user_id', 'created_by_username', 'created_at', 'currency', 'currency_verified',
    ],
  },
  {
    name: 'payroll_lines',
    cols: [
      'id', 'run_id', 'employee_name', 'gross_cents', 'employer_tax_cents',
      'tax_withheld_cents', 'super_benefit_cents', 'net_pay_cents',
    ],
  },
];

export function migratePayrollFromEntryDb(sourceEntryDb, targetPayrollDb) {
  if (!sourceEntryDb || !targetPayrollDb) {
    return { skipped: true, reason: 'missing_db', migratedRows: 0 };
  }

  const alreadyDone = targetPayrollDb
    .prepare('SELECT key, migrated_rows AS migratedRows FROM payroll_migrations WHERE key = ?')
    .get(MIGRATION_KEY);
  if (alreadyDone) {
    return { skipped: true, reason: 'already_migrated', migratedRows: Number(alreadyDone.migratedRows || 0) };
  }

  const hasSourceTable = sourceEntryDb
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'payroll_runs'")
    .get();
  if (!hasSourceTable) {
    targetPayrollDb
      .prepare('INSERT OR IGNORE INTO payroll_migrations (key, migrated_rows, completed_at) VALUES (?, 0, ?)')
      .run(MIGRATION_KEY, utcNowIso());
    return { skipped: false, migratedRows: 0 };
  }

  let totalMigrated = 0;
  runInTransaction(targetPayrollDb, () => {
    const existingTargetCount = Number(
      targetPayrollDb.prepare('SELECT COUNT(*) AS count FROM payroll_runs').get().count
    );
    if (existingTargetCount === 0) {
      for (const tbl of TABLES_IN_ORDER) {
        const exists = sourceEntryDb
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(tbl.name);
        if (!exists) continue;
        const sourceColumns = new Set(sourceEntryDb.prepare(`PRAGMA table_info(${tbl.name})`).all().map((column) => column.name));
        const availableColumns = tbl.cols.filter((column) => sourceColumns.has(column));
        if (availableColumns.length === 0) continue;
        const rows = sourceEntryDb.prepare(`SELECT ${availableColumns.join(', ')} FROM ${tbl.name}`).all();
        if (rows.length === 0) continue;
        const placeholders = availableColumns.map(() => '?').join(', ');
        const insert = targetPayrollDb.prepare(
          `INSERT OR IGNORE INTO ${tbl.name} (${availableColumns.join(', ')}) VALUES (${placeholders})`
        );
        for (const row of rows) {
          insert.run(...availableColumns.map((column) => row[column]));
          totalMigrated += 1;
        }
      }
    }
    targetPayrollDb
      .prepare('INSERT OR IGNORE INTO payroll_migrations (key, migrated_rows, completed_at) VALUES (?, ?, ?)')
      .run(MIGRATION_KEY, totalMigrated, utcNowIso());
  });

  return { skipped: false, migratedRows: totalMigrated };
}
