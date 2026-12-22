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
      claim_token      TEXT,
      claim_expires_at TEXT,
      created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS treasury_statement_imports (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id     INTEGER NOT NULL REFERENCES treasury_accounts(id) ON DELETE RESTRICT,
      file_name      TEXT NOT NULL,
      file_sha256    TEXT NOT NULL,
      file_content   TEXT NOT NULL,
      source_format  TEXT NOT NULL DEFAULT 'CSV',
      parser_version TEXT NOT NULL DEFAULT '1',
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
      raw_record_json     TEXT NOT NULL DEFAULT '{}',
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

    CREATE TABLE IF NOT EXISTS treasury_statement_matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      statement_line_id INTEGER NOT NULL REFERENCES treasury_statement_lines(id) ON DELETE RESTRICT,
      decision TEXT NOT NULL CHECK (decision IN ('MATCH', 'UNMATCH', 'EXCLUDE')),
      transaction_id INTEGER REFERENCES treasury_transactions(id) ON DELETE RESTRICT,
      match_method TEXT NOT NULL CHECK (match_method IN ('AUTO_REFERENCE', 'MANUAL', 'CREATE_FROM_LINE', 'OPERATOR_EXCLUSION')),
      reason TEXT NOT NULL DEFAULT '',
      actor TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      CHECK ((decision = 'MATCH' AND transaction_id IS NOT NULL) OR (decision != 'MATCH' AND transaction_id IS NULL))
    );
    CREATE INDEX IF NOT EXISTS idx_treasury_statement_matches_line
      ON treasury_statement_matches(statement_line_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_treasury_statement_matches_transaction
      ON treasury_statement_matches(transaction_id, id DESC);

    CREATE TABLE IF NOT EXISTS treasury_reconciliations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL REFERENCES treasury_accounts(id) ON DELETE RESTRICT,
      import_id INTEGER NOT NULL UNIQUE REFERENCES treasury_statement_imports(id) ON DELETE RESTRICT,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'COMPLETED')),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      completed_by TEXT,
      completed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS treasury_reconciliation_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reconciliation_id INTEGER NOT NULL REFERENCES treasury_reconciliations(id) ON DELETE RESTRICT,
      statement_line_id INTEGER NOT NULL UNIQUE REFERENCES treasury_statement_lines(id) ON DELETE RESTRICT,
      transaction_id INTEGER REFERENCES treasury_transactions(id) ON DELETE RESTRICT,
      latest_match_id INTEGER REFERENCES treasury_statement_matches(id) ON DELETE RESTRICT,
      status TEXT NOT NULL DEFAULT 'UNMATCHED' CHECK (status IN ('UNMATCHED', 'MATCHED', 'EXCLUDED')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_treasury_reconciliations_account
      ON treasury_reconciliations(account_id, period_end DESC);
    CREATE INDEX IF NOT EXISTS idx_treasury_reconciliation_items_status
      ON treasury_reconciliation_items(reconciliation_id, status);


    CREATE INDEX IF NOT EXISTS idx_treasury_tx_acct_val ON treasury_transactions(account_id, value_date);
    CREATE INDEX IF NOT EXISTS idx_treasury_daily_acct ON treasury_daily_balances(account_id, balance_date);
    CREATE INDEX IF NOT EXISTS idx_treasury_outbox_status ON treasury_events_outbox(status, next_retry_at);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS treasury_payables_handoffs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL UNIQUE,
      payload_sha256 TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL CHECK (ledger_id > 0),
      payment_item_id INTEGER NOT NULL,
      payment_batch_id INTEGER NOT NULL,
      invoice_id INTEGER NOT NULL,
      source_invoice_event_id INTEGER NOT NULL,
      source_invoice_journal_entry_id INTEGER NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency TEXT NOT NULL CHECK (length(currency) = 3),
      prepared_by TEXT NOT NULL,
      approved_by TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED', 'ACCEPTED', 'CANCELLED')),
      received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (entity_id, ledger_id, payment_item_id),
      UNIQUE (entity_id, ledger_id, source_invoice_event_id)
    );
    CREATE TABLE IF NOT EXISTS treasury_payables_handoff_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      handoff_id INTEGER NOT NULL REFERENCES treasury_payables_handoffs(id) ON DELETE RESTRICT,
      event_type TEXT NOT NULL CHECK (event_type IN ('HANDOFF_RECEIVED')),
      actor TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payables_handoffs_identity_immutable
      BEFORE UPDATE OF idempotency_key, payload_sha256, entity_id, ledger_id, payment_item_id,
        payment_batch_id, invoice_id, source_invoice_event_id, source_invoice_journal_entry_id,
        amount_cents, currency, prepared_by, approved_by, received_at
      ON treasury_payables_handoffs
      BEGIN SELECT RAISE(ABORT, 'TREASURY_PAYABLES_HANDOFF_IDENTITY_IMMUTABLE'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payables_handoffs_no_delete
      BEFORE DELETE ON treasury_payables_handoffs
      BEGIN SELECT RAISE(ABORT, 'TREASURY_PAYABLES_HANDOFF_APPEND_ONLY'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payables_handoff_events_no_update
      BEFORE UPDATE ON treasury_payables_handoff_events
      BEGIN SELECT RAISE(ABORT, 'TREASURY_PAYABLES_HANDOFF_EVENT_APPEND_ONLY'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payables_handoff_events_no_delete
      BEFORE DELETE ON treasury_payables_handoff_events
      BEGIN SELECT RAISE(ABORT, 'TREASURY_PAYABLES_HANDOFF_EVENT_APPEND_ONLY'); END;
  `);

  const handoffColumns = new Set(db.prepare('PRAGMA table_info(treasury_payables_handoffs)').all().map((column) => column.name));
  if (!handoffColumns.has('treasury_payment_id')) {
    db.exec('ALTER TABLE treasury_payables_handoffs ADD COLUMN treasury_payment_id INTEGER;');
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_treasury_payables_handoff_payment
      ON treasury_payables_handoffs(treasury_payment_id) WHERE treasury_payment_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS treasury_payables_payment_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      handoff_id INTEGER NOT NULL REFERENCES treasury_payables_handoffs(id) ON DELETE RESTRICT,
      treasury_payment_id INTEGER REFERENCES treasury_payments(id) ON DELETE RESTRICT,
      event_type TEXT NOT NULL CHECK (event_type IN ('PAYMENT_PREPARED', 'PAYMENT_APPROVED', 'MANUAL_EXECUTION_RECORDED')),
      actor TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE TABLE IF NOT EXISTS treasury_payables_executions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      handoff_id INTEGER NOT NULL UNIQUE REFERENCES treasury_payables_handoffs(id) ON DELETE RESTRICT,
      treasury_payment_id INTEGER NOT NULL UNIQUE REFERENCES treasury_payments(id) ON DELETE RESTRICT,
      account_id INTEGER NOT NULL REFERENCES treasury_accounts(id) ON DELETE RESTRICT,
      external_reference TEXT NOT NULL,
      execution_date TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency TEXT NOT NULL CHECK (length(currency) = 3),
      recorded_by TEXT NOT NULL,
      evidence_type TEXT NOT NULL DEFAULT 'OPERATOR_DECLARATION' CHECK (evidence_type = 'OPERATOR_DECLARATION'),
      status TEXT NOT NULL DEFAULT 'RECORDED' CHECK (status = 'RECORDED'),
      recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (account_id, external_reference)
    );
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payables_payment_events_no_update
      BEFORE UPDATE ON treasury_payables_payment_events
      BEGIN SELECT RAISE(ABORT, 'TREASURY_PAYABLES_PAYMENT_EVENT_APPEND_ONLY'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payables_payment_events_no_delete
      BEFORE DELETE ON treasury_payables_payment_events
      BEGIN SELECT RAISE(ABORT, 'TREASURY_PAYABLES_PAYMENT_EVENT_APPEND_ONLY'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payables_executions_no_update
      BEFORE UPDATE ON treasury_payables_executions
      BEGIN SELECT RAISE(ABORT, 'TREASURY_PAYABLES_EXECUTION_APPEND_ONLY'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payables_executions_no_delete
      BEFORE DELETE ON treasury_payables_executions
      BEGIN SELECT RAISE(ABORT, 'TREASURY_PAYABLES_EXECUTION_APPEND_ONLY'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payables_handoff_status_transition
      BEFORE UPDATE OF status ON treasury_payables_handoffs
      WHEN NOT (
        (OLD.status = 'RECEIVED' AND NEW.status IN ('ACCEPTED', 'CANCELLED')) OR
        OLD.status = NEW.status
      )
      BEGIN SELECT RAISE(ABORT, 'TREASURY_PAYABLES_HANDOFF_INVALID_STATE_TRANSITION'); END;
  `);

  const treasuryOutboxColumns = new Set(db.prepare('PRAGMA table_info(treasury_events_outbox)').all().map((column) => column.name));
  if (!treasuryOutboxColumns.has('claim_token')) db.exec('ALTER TABLE treasury_events_outbox ADD COLUMN claim_token TEXT;');
  if (!treasuryOutboxColumns.has('claim_expires_at')) db.exec('ALTER TABLE treasury_events_outbox ADD COLUMN claim_expires_at TEXT;');
  db.exec('CREATE INDEX IF NOT EXISTS idx_treasury_outbox_claim ON treasury_events_outbox(status, next_retry_at, claim_expires_at);');

  const apSettlementLineColumns = new Set(db.prepare('PRAGMA table_info(treasury_statement_lines)').all().map((column) => column.name));
  if (!apSettlementLineColumns.has('source_payables_payment_item_id')) {
    db.exec('ALTER TABLE treasury_statement_lines ADD COLUMN source_payables_payment_item_id INTEGER;');
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_treasury_statement_lines_payables_item
      ON treasury_statement_lines(source_payables_payment_item_id)
      WHERE source_payables_payment_item_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS treasury_payables_statement_matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      handoff_id INTEGER NOT NULL UNIQUE REFERENCES treasury_payables_handoffs(id) ON DELETE RESTRICT,
      treasury_payment_id INTEGER NOT NULL UNIQUE REFERENCES treasury_payments(id) ON DELETE RESTRICT,
      execution_id INTEGER NOT NULL UNIQUE REFERENCES treasury_payables_executions(id) ON DELETE RESTRICT,
      statement_line_id INTEGER NOT NULL UNIQUE REFERENCES treasury_statement_lines(id) ON DELETE RESTRICT,
      transaction_id INTEGER NOT NULL UNIQUE REFERENCES treasury_transactions(id) ON DELETE RESTRICT,
      payment_item_id INTEGER NOT NULL UNIQUE,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL CHECK (ledger_id > 0),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency TEXT NOT NULL CHECK (length(currency) = 3),
      matched_by TEXT NOT NULL,
      approved_by TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'REJECTED')),
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      approved_at TEXT
    );
    CREATE TABLE IF NOT EXISTS treasury_payables_statement_match_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id INTEGER NOT NULL REFERENCES treasury_payables_statement_matches(id) ON DELETE RESTRICT,
      event_type TEXT NOT NULL CHECK (event_type IN ('MATCH_PROPOSED', 'MATCH_APPROVED', 'MATCH_REJECTED')),
      actor TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payables_statement_match_identity_immutable
      BEFORE UPDATE OF handoff_id, treasury_payment_id, execution_id, statement_line_id,
        transaction_id, payment_item_id, entity_id, ledger_id, amount_cents, currency,
        matched_by, idempotency_key, created_at
      ON treasury_payables_statement_matches
      BEGIN SELECT RAISE(ABORT, 'TREASURY_PAYABLES_STATEMENT_MATCH_IDENTITY_IMMUTABLE'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payables_statement_match_status_transition
      BEFORE UPDATE OF status ON treasury_payables_statement_matches
      WHEN NOT (
        (OLD.status = 'PENDING_APPROVAL' AND NEW.status IN ('APPROVED', 'REJECTED')) OR
        OLD.status = NEW.status
      )
      BEGIN SELECT RAISE(ABORT, 'TREASURY_PAYABLES_STATEMENT_MATCH_INVALID_STATE_TRANSITION'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payables_statement_match_events_no_update
      BEFORE UPDATE ON treasury_payables_statement_match_events
      BEGIN SELECT RAISE(ABORT, 'TREASURY_PAYABLES_STATEMENT_MATCH_EVENT_APPEND_ONLY'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payables_statement_match_events_no_delete
      BEFORE DELETE ON treasury_payables_statement_match_events
      BEGIN SELECT RAISE(ABORT, 'TREASURY_PAYABLES_STATEMENT_MATCH_EVENT_APPEND_ONLY'); END;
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
  if (!statementImportColumns.has('source_format')) db.exec("ALTER TABLE treasury_statement_imports ADD COLUMN source_format TEXT NOT NULL DEFAULT 'CSV';");
  if (!statementImportColumns.has('parser_version')) db.exec("ALTER TABLE treasury_statement_imports ADD COLUMN parser_version TEXT NOT NULL DEFAULT 'legacy';");
  const migratedLineColumns = new Set(db.prepare('PRAGMA table_info(treasury_statement_lines)').all().map((column) => column.name));
  if (!migratedLineColumns.has('raw_record_json')) db.exec("ALTER TABLE treasury_statement_lines ADD COLUMN raw_record_json TEXT NOT NULL DEFAULT '{}';");

  db.exec(
    "INSERT OR IGNORE INTO treasury_reconciliations (account_id, import_id, period_start, period_end, status, created_by, created_at) " +
    "SELECT i.account_id, i.id, COALESCE((SELECT MIN(l.value_date) FROM treasury_statement_lines l WHERE l.import_id=i.id), substr(i.imported_at,1,10)), " +
    "COALESCE((SELECT MAX(l.value_date) FROM treasury_statement_lines l WHERE l.import_id=i.id), substr(i.imported_at,1,10)), 'OPEN', i.imported_by, i.imported_at FROM treasury_statement_imports i;" +
    "INSERT OR IGNORE INTO treasury_reconciliation_items (reconciliation_id, statement_line_id, transaction_id, status) " +
    "SELECT r.id, l.id, l.transaction_id, CASE WHEN l.status IN ('MATCHED','SETTLEMENT_PENDING','SETTLED') THEN 'MATCHED' ELSE 'UNMATCHED' END " +
    "FROM treasury_statement_lines l JOIN treasury_reconciliations r ON r.import_id=l.import_id;" +
    "INSERT INTO treasury_statement_matches (statement_line_id, decision, transaction_id, match_method, actor, created_at) " +
    "SELECT l.id, 'MATCH', l.transaction_id, 'AUTO_REFERENCE', COALESCE(NULLIF(l.matched_by,''),i.imported_by), COALESCE(l.matched_at,i.imported_at) " +
    "FROM treasury_statement_lines l JOIN treasury_statement_imports i ON i.id=l.import_id WHERE l.transaction_id IS NOT NULL " +
    "AND NOT EXISTS (SELECT 1 FROM treasury_statement_matches m WHERE m.statement_line_id=l.id);"
  );

  // Install evidence guards only after additive migrations have ensured every
  // guarded column exists on both fresh and previously-created tenant databases.
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_treasury_statement_imports_no_update
      BEFORE UPDATE ON treasury_statement_imports
      BEGIN SELECT RAISE(ABORT, 'statement import evidence is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_statement_imports_no_delete
      BEFORE DELETE ON treasury_statement_imports
      BEGIN SELECT RAISE(ABORT, 'statement import evidence is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_statement_lines_evidence_immutable
      BEFORE UPDATE OF import_id, account_id, line_number, external_ref, txn_type, amount_cents,
        posted_date, value_date, currency, counterparty_name, description, parsed_record_sha256,
        raw_record_json, created_at ON treasury_statement_lines
      BEGIN SELECT RAISE(ABORT, 'statement line evidence is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_statement_lines_no_delete
      BEFORE DELETE ON treasury_statement_lines
      BEGIN SELECT RAISE(ABORT, 'statement line evidence is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_statement_matches_no_update
      BEFORE UPDATE ON treasury_statement_matches
      BEGIN SELECT RAISE(ABORT, 'statement match decisions are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_statement_matches_no_delete
      BEFORE DELETE ON treasury_statement_matches
      BEGIN SELECT RAISE(ABORT, 'statement match decisions are append-only'); END;
  `);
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
