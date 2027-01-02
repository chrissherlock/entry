/**
 * Isolated SQLite database for Entry.Loan (`<dataDir>/apps/loans/<slug>.db`).
 *
 * Strictly separate from Entry's ledger SQLite database: ledger and GL account
 * IDs are stored as plain integer references (never SQLite foreign keys into
 * Entry's tables) so Entry.Loan can run either mounted inside Entry.ERP or as
 * a standalone Express service.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function applyLoanAppSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS loan_migrations (
      key TEXT PRIMARY KEY,
      migrated_rows INTEGER NOT NULL DEFAULT 0,
      completed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS loan_facilities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL,
      entity_id TEXT NOT NULL DEFAULT 'default',
      name TEXT NOT NULL,
      loan_account_id INTEGER NOT NULL,
      interest_expense_account_id INTEGER NOT NULL,
      accrual_liability_account_id INTEGER,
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
      offset_account_id INTEGER NOT NULL,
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

    -- Layer 2: Transactional Outbox & Exact Micro-Cent Statement Audits
    CREATE TABLE IF NOT EXISTS loan_events_outbox (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key  TEXT NOT NULL UNIQUE,
      request_id       TEXT NOT NULL DEFAULT '',
      event_type       TEXT NOT NULL,
      event_version    INTEGER NOT NULL DEFAULT 1,
      payload_sha256   TEXT NOT NULL DEFAULT '',
      facility_id      INTEGER NOT NULL DEFAULT 0,
      entity_id        TEXT NOT NULL DEFAULT 'default',
      ledger_id        INTEGER NOT NULL DEFAULT 1,
      effective_date   TEXT NOT NULL,
      external_ref     TEXT NOT NULL DEFAULT '',
      description      TEXT NOT NULL DEFAULT '',
      payload_json     TEXT NOT NULL,
      status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'posted', 'failed', 'dead_letter')),
      attempts         INTEGER NOT NULL DEFAULT 0,
      next_retry_at    TEXT,
      last_error       TEXT NOT NULL DEFAULT '',
      journal_entry_id INTEGER,
      posted_at        TEXT,
      created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS loan_statement_corrections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      statement_id INTEGER NOT NULL REFERENCES loan_statements(id) ON DELETE CASCADE,
      facility_id INTEGER NOT NULL REFERENCES loan_facilities(id) ON DELETE CASCADE,
      previous_json TEXT NOT NULL,
      updated_json TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      corrected_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS loan_statement_audits (
      id                        INTEGER PRIMARY KEY AUTOINCREMENT,
      facility_id               INTEGER NOT NULL DEFAULT 0,
      period_start              TEXT NOT NULL,
      period_end                TEXT NOT NULL,
      calculated_interest_cents INTEGER NOT NULL,
      bank_charged_cents        INTEGER NOT NULL,
      variance_cents            INTEGER NOT NULL,
      audit_status              TEXT NOT NULL CHECK (audit_status IN ('EXACT_MATCH', 'ROUNDING_TOLERANCE', 'UNEXPLAINED_OVERCHARGE', 'UNEXPLAINED_UNDERCHARGE')),
      treasury_account_id       INTEGER,
      created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS idx_loan_outbox_status
      ON loan_events_outbox (status, next_retry_at);
    CREATE INDEX IF NOT EXISTS idx_loan_statement_corrections_statement
      ON loan_statement_corrections (statement_id, id DESC);

    -- Entry.Loan Tier 1 Corporate Debt & AASB 9/101/7 Remediation Schema
    CREATE TABLE IF NOT EXISTS loan_master_facilities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id TEXT NOT NULL DEFAULT 'default',
      ledger_id INTEGER NOT NULL DEFAULT 1,
      facility_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      facility_type TEXT NOT NULL DEFAULT 'TERM'
        CHECK (facility_type IN ('TERM', 'REVOLVING', 'WORKING_CAPITAL', 'CHATTEL_MORTGAGE')),
      currency TEXT NOT NULL DEFAULT 'AUD',
      total_commitment_cents INTEGER NOT NULL CHECK (total_commitment_cents >= 0),
      expiry_date TEXT NOT NULL,
      undrawn_commitment_fee_bps INTEGER NOT NULL DEFAULT 0 CHECK (undrawn_commitment_fee_bps >= 0),
      day_count_basis TEXT NOT NULL DEFAULT 'ACT_365' CHECK (day_count_basis IN ('ACT_365', 'ACT_360', '30_360')),
      covenant_breach_active INTEGER NOT NULL DEFAULT 0 CHECK (covenant_breach_active IN (0, 1)),
      covenant_waiver_date TEXT DEFAULT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'EXPIRED', 'CLOSED')),
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS loan_syndicate_lenders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      facility_id INTEGER NOT NULL REFERENCES loan_master_facilities(id) ON DELETE CASCADE,
      lender_name TEXT NOT NULL,
      share_bps INTEGER NOT NULL CHECK (share_bps > 0 AND share_bps <= 10000),
      is_agent INTEGER NOT NULL DEFAULT 0 CHECK (is_agent IN (0, 1)),
      settlement_account_ref TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_loan_syndicate_facility ON loan_syndicate_lenders(facility_id);

    CREATE TABLE IF NOT EXISTS loan_tranches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      facility_id INTEGER NOT NULL REFERENCES loan_master_facilities(id) ON DELETE CASCADE,
      tranche_code TEXT NOT NULL UNIQUE,
      drawdown_date TEXT NOT NULL,
      maturity_date TEXT NOT NULL,
      original_principal_cents INTEGER NOT NULL CHECK (original_principal_cents > 0),
      outstanding_principal_cents INTEGER NOT NULL CHECK (outstanding_principal_cents >= 0),
      establishment_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (establishment_fee_cents >= 0),
      unamortized_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (unamortized_fee_cents >= 0),
      annual_rate_bps INTEGER NOT NULL DEFAULT 600 CHECK (annual_rate_bps >= 0),
      original_eir_annual REAL NOT NULL DEFAULT 0.06,
      term_months INTEGER NOT NULL DEFAULT 36 CHECK (term_months >= 1),
      repayment_type TEXT NOT NULL DEFAULT 'AMORTIZING' CHECK (repayment_type IN ('AMORTIZING', 'BULLET', 'INTEREST_ONLY')),
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REPAID', 'EXTINGUISHED')),
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_loan_tranches_facility ON loan_tranches(facility_id, status);

    CREATE TABLE IF NOT EXISTS loan_tranche_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tranche_id INTEGER NOT NULL REFERENCES loan_tranches(id) ON DELETE CASCADE,
      schedule_version INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      effective_from TEXT NOT NULL,
      recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      period_no INTEGER NOT NULL,
      period_date TEXT NOT NULL,
      opening_principal_cents INTEGER NOT NULL DEFAULT 0,
      interest_cents INTEGER NOT NULL DEFAULT 0,
      principal_repayment_cents INTEGER NOT NULL DEFAULT 0,
      closing_principal_cents INTEGER NOT NULL DEFAULT 0,
      fee_amortization_cents INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_loan_tranche_sched_active ON loan_tranche_schedules(tranche_id, is_active, period_date);

    CREATE TABLE IF NOT EXISTS loan_reclassifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      as_of_date TEXT NOT NULL,
      entity_id TEXT NOT NULL DEFAULT 'default',
      ledger_id INTEGER NOT NULL DEFAULT 1,
      total_carrying_cents INTEGER NOT NULL DEFAULT 0,
      total_current_cents INTEGER NOT NULL DEFAULT 0,
      total_non_current_cents INTEGER NOT NULL DEFAULT 0,
      covenant_breach_reclassified_count INTEGER NOT NULL DEFAULT 0,
      auto_reverse_date TEXT NOT NULL,
      breakdown_json TEXT NOT NULL DEFAULT '[]',
      operation_key TEXT NOT NULL DEFAULT '',
      outbox_event_id INTEGER REFERENCES loan_events_outbox(id) ON DELETE SET NULL,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS loan_modifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tranche_id INTEGER NOT NULL REFERENCES loan_tranches(id) ON DELETE CASCADE,
      modification_type TEXT NOT NULL CHECK (modification_type IN (
        'EARLY_REPAYMENT_PARTIAL', 'EARLY_REPAYMENT_FULL', 'REFINANCING_MODIFICATION'
      )),
      effective_date TEXT NOT NULL,
      recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      schedule_version INTEGER NOT NULL DEFAULT 2,
      old_carrying_value_cents INTEGER NOT NULL DEFAULT 0,
      new_pv_at_orig_eir_cents INTEGER NOT NULL DEFAULT 0,
      pv_delta_pct REAL NOT NULL DEFAULT 0,
      is_substantial_modification INTEGER NOT NULL DEFAULT 0 CHECK (is_substantial_modification IN (0, 1)),
      break_cost_cents INTEGER NOT NULL DEFAULT 0,
      fee_writeoff_cents INTEGER NOT NULL DEFAULT 0,
      pnl_gain_loss_cents INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL DEFAULT '',
      approved_by TEXT NOT NULL DEFAULT 'system',
      operation_key TEXT NOT NULL DEFAULT '',
      outbox_event_id INTEGER REFERENCES loan_events_outbox(id) ON DELETE SET NULL
    );
  `);

  const facilityColumns = new Set(db.prepare('PRAGMA table_info(loan_facilities)').all().map((column) => column.name));
  if (!facilityColumns.has('entity_id')) {
    db.exec("ALTER TABLE loan_facilities ADD COLUMN entity_id TEXT NOT NULL DEFAULT 'default'");
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_loan_facilities_scope ON loan_facilities (ledger_id, entity_id, id)');

  const outboxColumns = new Set(db.prepare('PRAGMA table_info(loan_events_outbox)').all().map((column) => column.name));
  if (!outboxColumns.has('aggregate_id')) {
    db.exec('ALTER TABLE loan_events_outbox ADD COLUMN aggregate_id INTEGER');
  }
  // Existing facility-scoped events are one ordered aggregate per facility.
  db.exec('UPDATE loan_events_outbox SET aggregate_id = facility_id WHERE aggregate_id IS NULL');
  db.exec('CREATE INDEX IF NOT EXISTS idx_loan_outbox_aggregate_order ON loan_events_outbox (aggregate_id, id, status)');
  if (!outboxColumns.has('ledger_event_id')) {
    db.exec('ALTER TABLE loan_events_outbox ADD COLUMN ledger_event_id INTEGER');
  }
  if (!outboxColumns.has('event_version')) {
    db.exec('ALTER TABLE loan_events_outbox ADD COLUMN event_version INTEGER NOT NULL DEFAULT 1');
  }
  if (!outboxColumns.has('payload_sha256')) {
    db.exec("ALTER TABLE loan_events_outbox ADD COLUMN payload_sha256 TEXT NOT NULL DEFAULT ''");
  }
  const reclassColumns = new Set(db.prepare('PRAGMA table_info(loan_reclassifications)').all().map((c) => c.name));
  if (!reclassColumns.has('operation_key')) {
    db.exec("ALTER TABLE loan_reclassifications ADD COLUMN operation_key TEXT NOT NULL DEFAULT ''");
  }
  const modColumns = new Set(db.prepare('PRAGMA table_info(loan_modifications)').all().map((c) => c.name));
  if (!modColumns.has('operation_key')) {
    db.exec("ALTER TABLE loan_modifications ADD COLUMN operation_key TEXT NOT NULL DEFAULT ''");
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_loan_reclass_operation_key ON loan_reclassifications(operation_key) WHERE operation_key <> ''");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_loan_mod_operation_key ON loan_modifications(operation_key) WHERE operation_key <> ''");
}

export function ensureLoanAppSchema(db) {
  const nested = Boolean(db.isTransaction);
  const savepoint = 'sp_ensure_loan_app_schema';
  db.exec(nested ? `SAVEPOINT ${savepoint};` : 'BEGIN IMMEDIATE;');
  try {
    applyLoanAppSchema(db);
    db.exec(nested ? `RELEASE SAVEPOINT ${savepoint};` : 'COMMIT;');
  } catch (err) {
    try {
      db.exec(nested ? `ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint};` : 'ROLLBACK;');
    } catch {
      // Preserve the original schema error if rollback cleanup also fails.
    }
    throw err;
  }
}

export function openLoanDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  ensureLoanAppSchema(db);
  return db;
}
