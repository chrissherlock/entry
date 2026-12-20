/**
 * Standalone SQLite DDL for the Home Loan & Offset Daily Interest Audit module.
 * Kept dependency-free to avoid module cycles with `db.js` and `ledger.js`.
 */

function runSchemaTransaction(db, fn) {
  // Keep schema DDL atomic while isolating nested initialisation to a savepoint.
  const nested = Boolean(db.isTransaction);
  const savepoint = 'sp_ensure_loan_audit_schema';
  db.exec(nested ? `SAVEPOINT ${savepoint};` : 'BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec(nested ? `RELEASE SAVEPOINT ${savepoint};` : 'COMMIT;');
    return result;
  } catch (error) {
    try {
      db.exec(nested
        ? `ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint};`
        : 'ROLLBACK;');
    } catch { /* preserve the schema error */ }
    throw error;
  }
}

export function ensureLoanAuditSchema(db) {
  return runSchemaTransaction(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS loan_facilities (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        loan_account_id INTEGER NOT NULL REFERENCES accounts(id),
        interest_expense_account_id INTEGER NOT NULL REFERENCES accounts(id),
        accrual_liability_account_id INTEGER REFERENCES accounts(id),
        interest_method TEXT NOT NULL DEFAULT 'daily_reducing'
          CHECK (interest_method IN ('daily_reducing', 'interest_only_daily')),
        capitalization_mode TEXT NOT NULL DEFAULT 'monthly_statement'
          CHECK (capitalization_mode IN ('monthly_statement', 'daily_accrual')),
        day_count_basis TEXT NOT NULL DEFAULT '365'
          CHECK (day_count_basis IN ('365', '366', 'actual_365_366')),
        offset_cap_mode TEXT NOT NULL DEFAULT 'cap_at_loan'
          CHECK (offset_cap_mode IN ('cap_at_loan', 'allow_negative_net')),
        cutoff_mode TEXT NOT NULL DEFAULT 'same_day'
          CHECK (cutoff_mode IN ('same_day', 'next_business_day')),
        rounding_mode TEXT NOT NULL DEFAULT 'half_up_cent'
          CHECK (rounding_mode IN ('half_up_cent', 'unrounded_sum')),
        variance_tolerance_cents INTEGER NOT NULL DEFAULT 2
          CHECK (variance_tolerance_cents >= 0),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      CREATE TABLE IF NOT EXISTS loan_rate_periods (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        facility_id INTEGER NOT NULL REFERENCES loan_facilities(id) ON DELETE CASCADE,
        effective_date TEXT NOT NULL,
        annual_rate_pct REAL NOT NULL CHECK (annual_rate_pct >= 0 AND annual_rate_pct <= 100),
        rate_type TEXT NOT NULL DEFAULT 'variable'
          CHECK (rate_type IN ('variable', 'fixed', 'split')),
        notes TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS loan_offset_links (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        facility_id INTEGER NOT NULL REFERENCES loan_facilities(id) ON DELETE CASCADE,
        offset_account_id INTEGER NOT NULL REFERENCES accounts(id),
        offset_ratio REAL NOT NULL DEFAULT 1.0 CHECK (offset_ratio >= 0 AND offset_ratio <= 1),
        active_from TEXT,
        active_to TEXT,
        is_primary INTEGER NOT NULL DEFAULT 1 CHECK (is_primary IN (0, 1)),
        notes TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS loan_statements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        facility_id INTEGER NOT NULL REFERENCES loan_facilities(id) ON DELETE CASCADE,
        period_start TEXT NOT NULL,
        period_end TEXT NOT NULL,
        statement_date TEXT NOT NULL,
        actual_interest_charged REAL NOT NULL,
        actual_fees_charged REAL NOT NULL DEFAULT 0,
        actual_repayments_total REAL NOT NULL DEFAULT 0,
        closing_loan_balance REAL,
        closing_offset_balance REAL,
        expected_interest_total REAL,
        variance_amount REAL,
        status TEXT NOT NULL DEFAULT 'unreconciled'
          CHECK (status IN ('unreconciled', 'matched', 'variance_flagged')),
        notes TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS loan_daily_schedules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        facility_id INTEGER NOT NULL REFERENCES loan_facilities(id) ON DELETE CASCADE,
        schedule_date TEXT NOT NULL,
        rate_period_id INTEGER REFERENCES loan_rate_periods(id) ON DELETE SET NULL,
        annual_rate_pct REAL NOT NULL,
        opening_loan_balance REAL NOT NULL,
        loan_movements REAL NOT NULL,
        closing_loan_balance REAL NOT NULL,
        opening_offset_balance REAL NOT NULL,
        offset_movements REAL NOT NULL,
        closing_offset_balance REAL NOT NULL,
        qualifying_offset_balance REAL NOT NULL,
        net_principal REAL NOT NULL,
        day_divisor INTEGER NOT NULL,
        daily_factor REAL NOT NULL,
        expected_interest REAL NOT NULL,
        cumulative_period_interest REAL NOT NULL,
        source_entry_ids_json TEXT NOT NULL DEFAULT '[]',
        computed_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_loan_facilities_ledger
        ON loan_facilities (ledger_id, id);
      CREATE INDEX IF NOT EXISTS idx_loan_rate_periods_lookup
        ON loan_rate_periods (facility_id, effective_date DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_loan_offset_links_facility
        ON loan_offset_links (facility_id, is_primary DESC, id ASC);
      CREATE INDEX IF NOT EXISTS idx_loan_statements_facility
        ON loan_statements (facility_id, period_end DESC, id DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_loan_daily_schedules_unique_day
        ON loan_daily_schedules (facility_id, schedule_date);
    `);
  });
}