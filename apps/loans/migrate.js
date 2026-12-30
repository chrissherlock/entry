/**
 * Automatic, idempotent lossless migration of legacy loan-audit rows
 * (`loan_facilities`, `loan_rate_periods`, `loan_offset_links`,
 * `loan_statements`, `loan_daily_schedules`) from an existing Entry SQLite
 * database into Entry.Loan's isolated database.
 */

import { runInTransaction, utcNowIso } from '../../packages/shared-runtime/index.js';

const MIGRATION_KEY = 'legacy_entry_loan_audit_v1';

const TABLES_IN_ORDER = [
  {
    name: 'loan_facilities',
    cols: [
      'id', 'ledger_id', 'name', 'loan_account_id', 'interest_expense_account_id',
      'accrual_liability_account_id', 'interest_method', 'capitalization_mode',
      'day_count_basis', 'offset_cap_mode', 'cutoff_mode', 'rounding_mode',
      'variance_tolerance_cents', 'created_at', 'updated_at',
    ],
  },
  {
    name: 'loan_rate_periods',
    cols: ['id', 'facility_id', 'effective_date', 'annual_rate_pct', 'rate_type', 'notes'],
  },
  {
    name: 'loan_offset_links',
    cols: ['id', 'facility_id', 'offset_account_id', 'offset_ratio', 'active_from', 'active_to', 'is_primary', 'notes'],
  },
  {
    name: 'loan_statements',
    cols: [
      'id', 'facility_id', 'period_start', 'period_end', 'statement_date',
      'actual_interest_charged', 'actual_fees_charged', 'actual_repayments_total',
      'closing_loan_balance', 'closing_offset_balance', 'expected_interest_total',
      'variance_amount', 'status', 'notes',
    ],
  },
  {
    name: 'loan_daily_schedules',
    cols: [
      'id', 'facility_id', 'schedule_date', 'rate_period_id', 'annual_rate_pct',
      'opening_loan_balance', 'loan_movements', 'closing_loan_balance',
      'opening_offset_balance', 'offset_movements', 'closing_offset_balance',
      'qualifying_offset_balance', 'net_principal', 'day_divisor', 'daily_factor',
      'expected_interest', 'cumulative_period_interest', 'source_entry_ids_json', 'computed_at',
    ],
  },
];

export function migrateLoansFromEntryDb(sourceEntryDb, targetLoanDb) {
  if (!sourceEntryDb || !targetLoanDb) {
    return { skipped: true, reason: 'missing_db', migratedRows: 0 };
  }

  const alreadyDone = targetLoanDb
    .prepare('SELECT key, migrated_rows AS migratedRows FROM loan_migrations WHERE key = ?')
    .get(MIGRATION_KEY);
  if (alreadyDone) {
    return { skipped: true, reason: 'already_migrated', migratedRows: Number(alreadyDone.migratedRows || 0) };
  }

  const hasSourceTable = sourceEntryDb
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'loan_facilities'")
    .get();
  if (!hasSourceTable) {
    targetLoanDb
      .prepare('INSERT OR IGNORE INTO loan_migrations (key, migrated_rows, completed_at) VALUES (?, 0, ?)')
      .run(MIGRATION_KEY, utcNowIso());
    return { skipped: false, migratedRows: 0 };
  }

  let totalMigrated = 0;
  runInTransaction(targetLoanDb, () => {
    const existingTargetCount = Number(
      targetLoanDb.prepare('SELECT COUNT(*) AS count FROM loan_facilities').get().count
    );
    if (existingTargetCount === 0) {
      for (const tbl of TABLES_IN_ORDER) {
        const exists = sourceEntryDb
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(tbl.name);
        if (!exists) continue;
        const rows = sourceEntryDb.prepare(`SELECT ${tbl.cols.join(', ')} FROM ${tbl.name}`).all();
        if (rows.length === 0) continue;
        const placeholders = tbl.cols.map(() => '?').join(', ');
        const insert = targetLoanDb.prepare(
          `INSERT OR IGNORE INTO ${tbl.name} (${tbl.cols.join(', ')}) VALUES (${placeholders})`
        );
        for (const row of rows) {
          insert.run(...tbl.cols.map((c) => row[c]));
          totalMigrated += 1;
        }
      }
    }
    targetLoanDb
      .prepare('INSERT OR IGNORE INTO loan_migrations (key, migrated_rows, completed_at) VALUES (?, ?, ?)')
      .run(MIGRATION_KEY, totalMigrated, utcNowIso());
  });

  return { skipped: false, migratedRows: totalMigrated };
}
