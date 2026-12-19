/**
 * Isolated SQLite Database for Entry.Treasury (`apps/treasury/db.js`).
 *
 * Implements the Wave 2 / Layer 2 relational blueprint from
 * `devdocs/plans/2026-12-10-treasury_unified_implementation_architecture_plan.md`.
 * All monetary amounts are stored as exact integer cents (`*_cents`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function ensureTreasurySchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS treasury_institutions (
      id                       INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id                  TEXT NOT NULL DEFAULT 'default',
      name                     TEXT NOT NULL,
      bic_swift                TEXT NOT NULL DEFAULT '',
      bsb_routing              TEXT NOT NULL DEFAULT '',
      country_code             TEXT NOT NULL DEFAULT 'AU',
      credit_rating            TEXT NOT NULL DEFAULT '',
      counterparty_limit_cents INTEGER NOT NULL DEFAULT 0,
      max_tenor_days           INTEGER NOT NULL DEFAULT 365,
      status                   TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
      created_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS treasury_accounts (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id               TEXT NOT NULL DEFAULT 'default',
      institution_id        INTEGER REFERENCES treasury_institutions(id) ON DELETE SET NULL,
      account_number_masked TEXT NOT NULL DEFAULT '',
      name                  TEXT NOT NULL,
      profile_type          TEXT NOT NULL DEFAULT 'BUSINESS' CHECK (profile_type IN ('BUSINESS', 'PERSONAL')),
      account_type          TEXT NOT NULL DEFAULT 'OPERATING_TRANSACTION'
                              CHECK (account_type IN (
                                'OPERATING_TRANSACTION', 'OFFSET_MORTGAGE', 'SAVINGS_CALL',
                                'TERM_DEPOSIT', 'MONEY_MARKET', 'PAYROLL_DEDICATED',
                                'ESCROW_TRUST', 'CONCENTRATION_HEADER', 'PETTY_CASH'
                              )),
      currency              TEXT NOT NULL DEFAULT 'AUD',
      gl_account_id         INTEGER,
      ledger_balance_cents  INTEGER NOT NULL DEFAULT 0,
      cleared_balance_cents INTEGER NOT NULL DEFAULT 0,
      float_cents           INTEGER NOT NULL DEFAULT 0,
      overdraft_limit_cents INTEGER NOT NULL DEFAULT 0,
      status                TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CLOSED')),
      created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS treasury_transactions (
      id                        INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id                INTEGER NOT NULL REFERENCES treasury_accounts(id) ON DELETE CASCADE,
      external_ref              TEXT NOT NULL DEFAULT '',
      txn_type                  TEXT NOT NULL CHECK (txn_type IN (
                                  'OPENING', 'RECEIPT', 'PAYMENT', 'TRANSFER_IN', 'TRANSFER_OUT',
                                  'SWEEP', 'FEE', 'INTEREST_CREDIT', 'INTEREST_DEBIT', 'FX_SETTLEMENT'
                                )),
      amount_cents              INTEGER NOT NULL,
      posted_date               TEXT NOT NULL,
      value_date                TEXT NOT NULL,
      clearing_status           TEXT NOT NULL DEFAULT 'CLEARED' CHECK (clearing_status IN ('PENDING', 'CLEARED', 'RETURNED')),
      counterparty_name         TEXT NOT NULL DEFAULT '',
      description               TEXT NOT NULL DEFAULT '',
      reconciliation_status     TEXT NOT NULL DEFAULT 'UNMATCHED' CHECK (reconciliation_status IN ('UNMATCHED', 'MATCHED', 'POSTED', 'REVERSED')),
      journal_entry_id          INTEGER,
      reversal_journal_entry_id INTEGER,
      created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS treasury_daily_balances (
      id                       INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id               INTEGER NOT NULL REFERENCES treasury_accounts(id) ON DELETE CASCADE,
      balance_date             TEXT NOT NULL,
      opening_cleared_cents    INTEGER NOT NULL DEFAULT 0,
      closing_ledger_cents     INTEGER NOT NULL DEFAULT 0,
      closing_cleared_cents    INTEGER NOT NULL DEFAULT 0,
      closing_float_cents      INTEGER NOT NULL DEFAULT 0,
      interest_earned_microcents INTEGER NOT NULL DEFAULT 0,
      UNIQUE (account_id, balance_date)
    );

    CREATE TABLE IF NOT EXISTS treasury_virtual_buckets (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id      INTEGER NOT NULL REFERENCES treasury_accounts(id) ON DELETE CASCADE,
      name            TEXT NOT NULL,
      target_cents    INTEGER NOT NULL DEFAULT 0,
      allocated_cents INTEGER NOT NULL DEFAULT 0,
      target_date     TEXT,
      status          TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
      created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS treasury_payments (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id              TEXT NOT NULL DEFAULT 'default',
      source_account_id    INTEGER NOT NULL REFERENCES treasury_accounts(id) ON DELETE RESTRICT,
      beneficiary_name     TEXT NOT NULL,
      beneficiary_ref      TEXT NOT NULL DEFAULT '',
      rail                 TEXT NOT NULL DEFAULT 'NPP' CHECK (rail IN ('NPP', 'RTGS', 'ACH_BACS', 'SWIFT', 'DIRECT_DEBIT', 'CHEQUE')),
      amount_cents         INTEGER NOT NULL CHECK (amount_cents > 0),
      currency             TEXT NOT NULL DEFAULT 'AUD',
      requested_value_date TEXT NOT NULL,
      status               TEXT NOT NULL DEFAULT 'PENDING_APPROVAL'
                             CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'RELEASED', 'SETTLED', 'REJECTED', 'CANCELLED')),
      initiated_by         TEXT NOT NULL,
      approved_by          TEXT,
      self_attested        INTEGER NOT NULL DEFAULT 0 CHECK (self_attested IN (0, 1)),
      created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS treasury_events_outbox (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key  TEXT NOT NULL UNIQUE,
      request_id       TEXT NOT NULL DEFAULT '',
      event_type       TEXT NOT NULL,
      aggregate_id     INTEGER NOT NULL,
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

    CREATE TABLE IF NOT EXISTS treasury_statement_imports (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id     INTEGER NOT NULL REFERENCES treasury_accounts(id) ON DELETE RESTRICT,
      file_name      TEXT NOT NULL,
      file_sha256    TEXT NOT NULL,
      file_content   TEXT NOT NULL,
      imported_by    TEXT NOT NULL,
      row_count      INTEGER NOT NULL,
      imported_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (account_id, file_sha256)
    );

    CREATE TABLE IF NOT EXISTS treasury_statement_lines (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      import_id           INTEGER NOT NULL REFERENCES treasury_statement_imports(id) ON DELETE RESTRICT,
      account_id          INTEGER NOT NULL REFERENCES treasury_accounts(id) ON DELETE RESTRICT,
      line_number         INTEGER NOT NULL,
      external_ref        TEXT NOT NULL,
      txn_type            TEXT NOT NULL,
      amount_cents        INTEGER NOT NULL,
      posted_date         TEXT NOT NULL,
      value_date          TEXT NOT NULL,
      currency            TEXT NOT NULL,
      counterparty_name   TEXT NOT NULL DEFAULT '',
      description         TEXT NOT NULL DEFAULT '',
      parsed_record_sha256     TEXT NOT NULL,
      transaction_id      INTEGER REFERENCES treasury_transactions(id) ON DELETE RESTRICT,
      status              TEXT NOT NULL DEFAULT 'MATCHED' CHECK (status IN ('UNMATCHED', 'MATCHED', 'SETTLEMENT_PENDING', 'SETTLED', 'REVERSED')),
      source_ar_receipt_event_id INTEGER UNIQUE,
      settlement_outbox_id INTEGER UNIQUE,
      journal_entry_id    INTEGER,
      settlement_requested_by TEXT,
      settlement_requested_at TEXT,
      matched_by          TEXT,
      matched_at          TEXT,
      created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (account_id, external_ref),
      UNIQUE (transaction_id)
    );

    CREATE INDEX IF NOT EXISTS idx_treasury_statement_import_account
      ON treasury_statement_imports(account_id, imported_at DESC);
    CREATE INDEX IF NOT EXISTS idx_treasury_statement_line_import
      ON treasury_statement_lines(import_id, line_number);
    CREATE INDEX IF NOT EXISTS idx_treasury_statement_line_status
      ON treasury_statement_lines(account_id, status, value_date);

    CREATE INDEX IF NOT EXISTS idx_treasury_tx_acct_val ON treasury_transactions(account_id, value_date);
    CREATE INDEX IF NOT EXISTS idx_treasury_daily_acct ON treasury_daily_balances(account_id, balance_date);
    CREATE INDEX IF NOT EXISTS idx_treasury_outbox_status ON treasury_events_outbox(status, next_retry_at);
  `);

  const statementLineColumns = new Set(db.prepare('PRAGMA table_info(treasury_statement_lines)').all().map((column) => column.name));
  if (statementLineColumns.has('raw_line_sha256') && !statementLineColumns.has('parsed_record_sha256')) {
    db.exec('ALTER TABLE treasury_statement_lines RENAME COLUMN raw_line_sha256 TO parsed_record_sha256;');
  }
  if (!statementLineColumns.has('settlement_requested_by')) db.exec('ALTER TABLE treasury_statement_lines ADD COLUMN settlement_requested_by TEXT;');
  if (!statementLineColumns.has('settlement_requested_at')) db.exec('ALTER TABLE treasury_statement_lines ADD COLUMN settlement_requested_at TEXT;');
  if (!statementLineColumns.has('matched_by')) db.exec('ALTER TABLE treasury_statement_lines ADD COLUMN matched_by TEXT;');
  if (!statementLineColumns.has('matched_at')) db.exec('ALTER TABLE treasury_statement_lines ADD COLUMN matched_at TEXT;');

  const statementImportColumns = new Set(db.prepare('PRAGMA table_info(treasury_statement_imports)').all().map((column) => column.name));
  if (!statementImportColumns.has('file_content')) {
    db.exec("ALTER TABLE treasury_statement_imports ADD COLUMN file_content TEXT NOT NULL DEFAULT '';");
  }
}

export function openTreasuryDatabase(dbPath = ':memory:') {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  ensureTreasurySchema(db);
  return db;
}
