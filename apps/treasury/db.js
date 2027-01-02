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
                             CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'RELEASED', 'SETTLED', 'RETURNED', 'REJECTED', 'CANCELLED')),
      initiated_by         TEXT NOT NULL,
      approved_by          TEXT,
      self_attested        INTEGER NOT NULL DEFAULT 0 CHECK (self_attested IN (0, 1)),
      created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS treasury_payables_handoffs (
      id                                 INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id                          TEXT NOT NULL DEFAULT 'default',
      ledger_id                          INTEGER NOT NULL DEFAULT 1,
      payables_module_guid               TEXT NOT NULL,
      handoff_event_id                   TEXT NOT NULL UNIQUE,
      handoff_payload_sha256             TEXT NOT NULL,
      payables_payment_batch_id          INTEGER NOT NULL CHECK (payables_payment_batch_id > 0),
      payables_payment_item_id           INTEGER NOT NULL CHECK (payables_payment_item_id > 0),
      payment_item_idempotency_key       TEXT NOT NULL,
      invoice_id                         INTEGER NOT NULL CHECK (invoice_id > 0),
      supplier_id                        INTEGER NOT NULL CHECK (supplier_id > 0),
      supplier_name                      TEXT NOT NULL,
      books_invoice_event_id             INTEGER NOT NULL CHECK (books_invoice_event_id > 0),
      books_invoice_journal_entry_id     INTEGER NOT NULL CHECK (books_invoice_journal_entry_id > 0),
      amount_cents                       INTEGER NOT NULL CHECK (amount_cents > 0),
      currency                           TEXT NOT NULL,
      treasury_payment_id                INTEGER NOT NULL UNIQUE REFERENCES treasury_payments(id) ON DELETE RESTRICT,
      treasury_account_id                INTEGER NOT NULL REFERENCES treasury_accounts(id) ON DELETE RESTRICT,
      execution_reference                TEXT,
      execution_recorded_at              TEXT,
      executed_by                        TEXT,
      outgoing_transaction_id            INTEGER UNIQUE REFERENCES treasury_transactions(id) ON DELETE RESTRICT,
      outgoing_statement_import_id       INTEGER REFERENCES treasury_statement_imports(id) ON DELETE RESTRICT,
      outgoing_statement_line_id         INTEGER REFERENCES treasury_statement_lines(id) ON DELETE RESTRICT,
      match_decision_id                  TEXT,
      match_prepared_by                  TEXT,
      match_approved_by                  TEXT,
      books_settlement_event_id          INTEGER,
      books_settlement_journal_entry_id  INTEGER,
      books_settlement_register_id       INTEGER,
      settlement_treasury_event_id       TEXT,
      return_transaction_id              INTEGER UNIQUE REFERENCES treasury_transactions(id) ON DELETE RESTRICT,
      return_statement_import_id         INTEGER REFERENCES treasury_statement_imports(id) ON DELETE RESTRICT,
      return_statement_line_id           INTEGER REFERENCES treasury_statement_lines(id) ON DELETE RESTRICT,
      return_match_decision_id           TEXT,
      return_match_prepared_by           TEXT,
      return_match_approved_by           TEXT,
      books_return_event_id              INTEGER,
      books_return_journal_entry_id      INTEGER,
      books_return_register_id           INTEGER,
      return_posting_date                TEXT,
      return_bank_value_date             TEXT,
      status                             TEXT NOT NULL DEFAULT 'ACCEPTED'
                                           CHECK (status IN ('ACCEPTED', 'EXECUTED', 'SETTLED', 'RETURNED')),
      created_at                         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at                         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (entity_id, ledger_id, payables_payment_item_id),
      UNIQUE (outgoing_statement_import_id, outgoing_statement_line_id),
      UNIQUE (return_statement_import_id, return_statement_line_id)
    );

    CREATE TABLE IF NOT EXISTS treasury_payment_allocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      allocation_id TEXT NOT NULL UNIQUE,
      payment_id INTEGER NOT NULL REFERENCES treasury_payments(id) ON DELETE RESTRICT,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL CHECK (ledger_id > 0),
      agreement_id TEXT NOT NULL,
      profile_id INTEGER NOT NULL CHECK (profile_id > 0),
      deed_id INTEGER NOT NULL CHECK (deed_id > 0),
      component_type TEXT NOT NULL CHECK (component_type IN ('LEASE_PAYMENT', 'RUNNING_COST', 'ADMIN_FEE', 'RESIDUAL_PAYOUT', 'INSURANCE', 'OTHER')),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency TEXT NOT NULL CHECK (length(currency) = 3),
      provider_name TEXT NOT NULL,
      provider_reference TEXT NOT NULL,
      invoice_reference TEXT NOT NULL,
      effective_date TEXT NOT NULL,
      source_reference TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ALLOCATED' CHECK (status IN ('ALLOCATED', 'SETTLED', 'ACKNOWLEDGED', 'REVERSED')),
      outbox_event_id INTEGER UNIQUE,
      leasing_event_id TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      acknowledged_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_treasury_payment_allocations_payment
      ON treasury_payment_allocations(payment_id, id);
    CREATE INDEX IF NOT EXISTS idx_treasury_payment_allocations_agreement
      ON treasury_payment_allocations(agreement_id, effective_date, id);

    CREATE TABLE IF NOT EXISTS treasury_payment_settlements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_id INTEGER NOT NULL UNIQUE REFERENCES treasury_payments(id) ON DELETE RESTRICT,
      statement_line_id INTEGER NOT NULL UNIQUE REFERENCES treasury_statement_lines(id) ON DELETE RESTRICT,
      transaction_id INTEGER NOT NULL UNIQUE REFERENCES treasury_transactions(id) ON DELETE RESTRICT,
      books_ledger_event_id INTEGER NOT NULL CHECK (books_ledger_event_id > 0),
      journal_entry_id INTEGER NOT NULL CHECK (journal_entry_id > 0),
      bank_evidence_digest TEXT NOT NULL CHECK (length(bank_evidence_digest) = 64),
      settled_by TEXT NOT NULL,
      settled_at TEXT NOT NULL,
      evidence_json TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payment_settlement_immutable_update
      BEFORE UPDATE ON treasury_payment_settlements
      BEGIN SELECT RAISE(ABORT, 'Payment settlement evidence is immutable.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payment_settlement_immutable_delete
      BEFORE DELETE ON treasury_payment_settlements
      BEGIN SELECT RAISE(ABORT, 'Payment settlement evidence cannot be deleted.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payment_allocation_locked_update
      BEFORE UPDATE ON treasury_payment_allocations
      WHEN (SELECT status FROM treasury_payments WHERE id = OLD.payment_id) IN ('RELEASED', 'SETTLED')
       AND (
         NEW.allocation_id IS NOT OLD.allocation_id OR NEW.payment_id IS NOT OLD.payment_id OR
         NEW.entity_id IS NOT OLD.entity_id OR NEW.ledger_id IS NOT OLD.ledger_id OR
         NEW.agreement_id IS NOT OLD.agreement_id OR NEW.profile_id IS NOT OLD.profile_id OR
         NEW.deed_id IS NOT OLD.deed_id OR NEW.component_type IS NOT OLD.component_type OR
         NEW.amount_cents IS NOT OLD.amount_cents OR NEW.currency IS NOT OLD.currency OR
         NEW.provider_name IS NOT OLD.provider_name OR NEW.provider_reference IS NOT OLD.provider_reference OR
         NEW.invoice_reference IS NOT OLD.invoice_reference OR NEW.effective_date IS NOT OLD.effective_date OR
         NEW.source_reference IS NOT OLD.source_reference OR NEW.evidence_json IS NOT OLD.evidence_json OR
         NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at
       )
      BEGIN SELECT RAISE(ABORT, 'Payment allocation identity and evidence are immutable after release.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payment_allocation_locked_delete
      BEFORE DELETE ON treasury_payment_allocations
      WHEN (SELECT status FROM treasury_payments WHERE id = OLD.payment_id) IN ('RELEASED', 'SETTLED')
      BEGIN SELECT RAISE(ABORT, 'Payment allocations cannot be deleted after release.'); END;

    CREATE TABLE IF NOT EXISTS treasury_remittance_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL UNIQUE,
      source_event_id TEXT NOT NULL UNIQUE,
      event_type TEXT NOT NULL CHECK (event_type IN ('PROVIDER_REMITTANCE_ACKNOWLEDGED', 'PROVIDER_REMITTANCE_REVERSED')),
      aggregate_id INTEGER NOT NULL,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL CHECK (ledger_id > 0),
      effective_date TEXT NOT NULL,
      external_ref TEXT NOT NULL,
      description TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'posted', 'failed', 'dead_letter')),
      attempts INTEGER NOT NULL DEFAULT 0,
      replay_count INTEGER NOT NULL DEFAULT 0,
      next_retry_at TEXT,
      last_error TEXT NOT NULL DEFAULT '',
      request_id TEXT NOT NULL DEFAULT '',
      response_json TEXT,
      leasing_event_id TEXT,
      posted_at TEXT,
      lease_token TEXT,
      lease_expires_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_treasury_remittance_outbox_status
      ON treasury_remittance_outbox(status, next_retry_at, lease_expires_at, id);

    CREATE TABLE IF NOT EXISTS treasury_remittance_outbox_replays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      outbox_event_id INTEGER NOT NULL REFERENCES treasury_remittance_outbox(id) ON DELETE RESTRICT,
      source_event_id TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      previous_attempts INTEGER NOT NULL,
      replayed_by TEXT NOT NULL,
      reason TEXT NOT NULL,
      replayed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_treasury_remittance_replays_event
      ON treasury_remittance_outbox_replays(outbox_event_id, id);
    CREATE TRIGGER IF NOT EXISTS trg_treasury_remittance_replay_immutable_update
      BEFORE UPDATE ON treasury_remittance_outbox_replays
      BEGIN SELECT RAISE(ABORT, 'Remittance replay audit records are immutable.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_remittance_replay_immutable_delete
      BEFORE DELETE ON treasury_remittance_outbox_replays
      BEGIN SELECT RAISE(ABORT, 'Remittance replay audit records cannot be deleted.'); END;

    CREATE TABLE IF NOT EXISTS treasury_payment_reversals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reversal_id TEXT NOT NULL UNIQUE,
      allocation_id INTEGER NOT NULL REFERENCES treasury_payment_allocations(id) ON DELETE RESTRICT,
      payment_id INTEGER NOT NULL REFERENCES treasury_payments(id) ON DELETE RESTRICT,
      statement_line_id INTEGER NOT NULL UNIQUE REFERENCES treasury_statement_lines(id) ON DELETE RESTRICT,
      transaction_id INTEGER NOT NULL UNIQUE REFERENCES treasury_transactions(id) ON DELETE RESTRICT,
      books_ledger_event_id INTEGER NOT NULL CHECK (books_ledger_event_id > 0),
      journal_entry_id INTEGER NOT NULL CHECK (journal_entry_id > 0),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      reason TEXT NOT NULL,
      reversed_by TEXT NOT NULL,
      bank_evidence_digest TEXT NOT NULL CHECK (length(bank_evidence_digest) = 64),
      evidence_json TEXT NOT NULL,
      outbox_event_id INTEGER NOT NULL UNIQUE REFERENCES treasury_remittance_outbox(id) ON DELETE RESTRICT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_treasury_payment_reversals_allocation
      ON treasury_payment_reversals(allocation_id, id);
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payment_reversal_immutable_update
      BEFORE UPDATE ON treasury_payment_reversals
      BEGIN SELECT RAISE(ABORT, 'Payment reversal evidence is immutable.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payment_reversal_immutable_delete
      BEFORE DELETE ON treasury_payment_reversals
      BEGIN SELECT RAISE(ABORT, 'Payment reversal evidence cannot be deleted.'); END;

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

  const remittanceOutboxColumns = new Set(db.prepare('PRAGMA table_info(treasury_remittance_outbox)').all().map((column) => column.name));
  if (!remittanceOutboxColumns.has('source_event_id')) db.exec('ALTER TABLE treasury_remittance_outbox ADD COLUMN source_event_id TEXT;');
  if (!remittanceOutboxColumns.has('leasing_event_id')) db.exec('ALTER TABLE treasury_remittance_outbox ADD COLUMN leasing_event_id TEXT;');
  if (!remittanceOutboxColumns.has('replay_count')) db.exec('ALTER TABLE treasury_remittance_outbox ADD COLUMN replay_count INTEGER NOT NULL DEFAULT 0;');
  if (!remittanceOutboxColumns.has('trace_context_json')) db.exec('ALTER TABLE treasury_remittance_outbox ADD COLUMN trace_context_json TEXT;');
  for (const row of db.prepare('SELECT id, payload_json FROM treasury_remittance_outbox WHERE source_event_id IS NULL').all()) {
    try {
      const sourceEventId = String(JSON.parse(row.payload_json || '{}').eventId || '');
      if (sourceEventId) db.prepare('UPDATE treasury_remittance_outbox SET source_event_id = ? WHERE id = ? AND source_event_id IS NULL').run(sourceEventId, Number(row.id));
    } catch {
      // Malformed legacy operational envelopes remain visible for manual repair.
    }
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_treasury_remittance_source_event_id ON treasury_remittance_outbox(source_event_id) WHERE source_event_id IS NOT NULL;');

  const paymentColumns = new Set(db.prepare('PRAGMA table_info(treasury_payments)').all().map((column) => column.name));
  for (const [column, definition] of [
    ['entity_id', "TEXT NOT NULL DEFAULT 'default'"],
    ['ledger_id', 'INTEGER NOT NULL DEFAULT 1'],
    ['release_reference', "TEXT NOT NULL DEFAULT ''"],
    ['released_by', 'TEXT'],
    ['released_at', 'TEXT'],
    ['settled_at', 'TEXT'],
  ]) {
    if (!paymentColumns.has(column)) db.exec('ALTER TABLE treasury_payments ADD COLUMN ' + column + ' ' + definition + ';');
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_treasury_payment_release_reference ON treasury_payments(entity_id, ledger_id, release_reference) WHERE release_reference <> '';");
  const settlementColumns = new Set(db.prepare('PRAGMA table_info(treasury_payment_settlements)').all().map((column) => column.name));
  if (!settlementColumns.has('books_ledger_event_id')) db.exec('ALTER TABLE treasury_payment_settlements ADD COLUMN books_ledger_event_id INTEGER NOT NULL DEFAULT 0;');
  if (!settlementColumns.has('journal_entry_id')) db.exec('ALTER TABLE treasury_payment_settlements ADD COLUMN journal_entry_id INTEGER NOT NULL DEFAULT 0;');
  const reversalColumns = new Set(db.prepare('PRAGMA table_info(treasury_payment_reversals)').all().map((column) => column.name));
  if (!reversalColumns.has('books_ledger_event_id')) db.exec('ALTER TABLE treasury_payment_reversals ADD COLUMN books_ledger_event_id INTEGER NOT NULL DEFAULT 0;');
  if (!reversalColumns.has('journal_entry_id')) db.exec('ALTER TABLE treasury_payment_reversals ADD COLUMN journal_entry_id INTEGER NOT NULL DEFAULT 0;');
  const transactionColumns = new Set(db.prepare('PRAGMA table_info(treasury_transactions)').all().map((column) => column.name));
  if (!transactionColumns.has('books_ledger_event_id')) {
    db.exec('ALTER TABLE treasury_transactions ADD COLUMN books_ledger_event_id INTEGER;');
  }

  const treasuryOutboxColumns = new Set(db.prepare('PRAGMA table_info(treasury_events_outbox)').all().map((column) => column.name));
  if (!treasuryOutboxColumns.has('claim_token')) db.exec('ALTER TABLE treasury_events_outbox ADD COLUMN claim_token TEXT;');
  if (!treasuryOutboxColumns.has('claim_expires_at')) db.exec('ALTER TABLE treasury_events_outbox ADD COLUMN claim_expires_at TEXT;');
  db.exec('CREATE INDEX IF NOT EXISTS idx_treasury_outbox_claim ON treasury_events_outbox(status, next_retry_at, claim_expires_at);');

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
