/**
 * Isolated SQLite database for Entry.Pay (`<dataDir>/apps/payroll/<slug>.db`).
 *
 * Strictly separate from Entry's ledger SQLite database: ledger, GL account,
 * user, and journal entry IDs are stored as plain integer references (never
 * SQLite foreign keys into Entry's tables).
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function ensurePayrollAppSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS payroll_migrations (
      key TEXT PRIMARY KEY,
      migrated_rows INTEGER NOT NULL DEFAULT 0,
      completed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS payroll_posting_operations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL,
      idempotency_key TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING_BOOKS' CHECK (status IN ('PENDING_BOOKS', 'COMPLETED')),
      journal_entry_id INTEGER,
      payroll_run_id INTEGER,
      calculation_batch_id INTEGER,
      response_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (ledger_id, idempotency_key)
    );

    CREATE TABLE IF NOT EXISTS payroll_account_role_mappings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      account_id INTEGER NOT NULL,
      effective_from TEXT NOT NULL,
      created_by_user_id INTEGER,
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE (ledger_id, role, effective_from)
    );

    CREATE INDEX IF NOT EXISTS idx_payroll_account_role_mappings_effective
      ON payroll_account_role_mappings(ledger_id, role, effective_from DESC);

    CREATE TRIGGER IF NOT EXISTS trg_payroll_account_role_mappings_immutable_update
      BEFORE UPDATE ON payroll_account_role_mappings
      BEGIN SELECT RAISE(ABORT, 'Payroll account-role mapping history is immutable.'); END;

    CREATE TRIGGER IF NOT EXISTS trg_payroll_account_role_mappings_immutable_delete
      BEFORE DELETE ON payroll_account_role_mappings
      BEGIN SELECT RAISE(ABORT, 'Payroll account-role mapping history cannot be deleted.'); END;

    CREATE TABLE IF NOT EXISTS payroll_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL,
      pay_period_start TEXT NOT NULL,
      pay_period_end TEXT NOT NULL,
      pay_date TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      total_gross_cents INTEGER NOT NULL CHECK (total_gross_cents > 0),
      total_employer_tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_employer_tax_cents >= 0),
      total_tax_withheld_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_tax_withheld_cents >= 0),
      total_super_benefit_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_super_benefit_cents >= 0),
      total_net_pay_cents INTEGER NOT NULL CHECK (total_net_pay_cents >= 0),
      cash_account_id INTEGER NOT NULL,
      wages_expense_account_id INTEGER NOT NULL,
      payroll_tax_expense_account_id INTEGER,
      tax_payable_account_id INTEGER,
      super_payable_account_id INTEGER,
      journal_entry_id INTEGER,
      created_by_user_id INTEGER,
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      currency TEXT CHECK (currency IS NULL OR (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]')),
      currency_verified INTEGER NOT NULL DEFAULT 0 CHECK (currency_verified IN (0, 1))
    );

    CREATE TABLE IF NOT EXISTS payroll_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
      employee_name TEXT NOT NULL,
      gross_cents INTEGER NOT NULL CHECK (gross_cents > 0),
      employer_tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (employer_tax_cents >= 0),
      tax_withheld_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_withheld_cents >= 0),
      super_benefit_cents INTEGER NOT NULL DEFAULT 0 CHECK (super_benefit_cents >= 0),
      net_pay_cents INTEGER NOT NULL CHECK (net_pay_cents >= 0)
    );

    CREATE TABLE IF NOT EXISTS payroll_calculation_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL,
      pay_period_start TEXT NOT NULL,
      pay_period_end TEXT NOT NULL,
      pay_date TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      calculation_version TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'AUD',
      currency_verified INTEGER NOT NULL DEFAULT 0 CHECK (currency_verified IN (0, 1)),
      idempotency_key TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'CALCULATED' CHECK (status = 'CALCULATED'),
      total_gross_cents INTEGER NOT NULL CHECK (total_gross_cents >= 0),
      total_ote_cents INTEGER NOT NULL CHECK (total_ote_cents >= 0),
      total_pre_tax_deductions_cents INTEGER NOT NULL CHECK (total_pre_tax_deductions_cents >= 0),
      total_taxable_gross_cents INTEGER NOT NULL CHECK (total_taxable_gross_cents >= 0),
      total_payg_withheld_cents INTEGER NOT NULL CHECK (total_payg_withheld_cents >= 0),
      total_help_withholding_cents INTEGER NOT NULL CHECK (total_help_withholding_cents >= 0),
      total_post_tax_deductions_cents INTEGER NOT NULL CHECK (total_post_tax_deductions_cents >= 0),
      total_net_pay_cents INTEGER NOT NULL CHECK (total_net_pay_cents >= 0),
      total_employer_super_cents INTEGER NOT NULL CHECK (total_employer_super_cents >= 0),
      total_employer_payroll_tax_cents INTEGER NOT NULL CHECK (total_employer_payroll_tax_cents >= 0),
      total_leave_liability_delta_cents INTEGER NOT NULL CHECK (total_leave_liability_delta_cents >= 0),
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payroll_calculation_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL REFERENCES payroll_calculation_batches(id) ON DELETE RESTRICT,
      worker_id TEXT NOT NULL,
      employee_ref TEXT NOT NULL DEFAULT '',
      worker_name TEXT NOT NULL DEFAULT '',
      gross_earnings_cents INTEGER NOT NULL CHECK (gross_earnings_cents >= 0),
      ote_cents INTEGER NOT NULL CHECK (ote_cents >= 0),
      pre_tax_deductions_cents INTEGER NOT NULL CHECK (pre_tax_deductions_cents >= 0),
      taxable_gross_cents INTEGER NOT NULL CHECK (taxable_gross_cents >= 0),
      payg_withheld_cents INTEGER NOT NULL CHECK (payg_withheld_cents >= 0),
      help_withholding_cents INTEGER NOT NULL CHECK (help_withholding_cents >= 0),
      post_tax_deductions_cents INTEGER NOT NULL CHECK (post_tax_deductions_cents >= 0),
      net_pay_cents INTEGER NOT NULL CHECK (net_pay_cents >= 0),
      employer_super_cents INTEGER NOT NULL CHECK (employer_super_cents >= 0),
      employer_payroll_tax_cents INTEGER NOT NULL CHECK (employer_payroll_tax_cents >= 0),
      leave_liability_delta_cents INTEGER NOT NULL CHECK (leave_liability_delta_cents >= 0),
      journal_synthesis_json TEXT NOT NULL,
      calculation_json TEXT NOT NULL,
      UNIQUE (batch_id, worker_id)
    );

    CREATE TABLE IF NOT EXISTS payroll_calculation_deductions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payroll_line_id INTEGER NOT NULL REFERENCES payroll_calculation_lines(id) ON DELETE RESTRICT,
      component_code TEXT NOT NULL,
      component_type TEXT NOT NULL CHECK (component_type IN (
        'NOVATED_PRE_TAX', 'NOVATED_ECM', 'SALARY_SACRIFICED_SUPER',
        'OTHER_PRE_TAX', 'OTHER_POST_TAX'
      )),
      requested_cents INTEGER NOT NULL CHECK (requested_cents >= 0),
      applied_cents INTEGER NOT NULL CHECK (applied_cents >= 0),
      shortfall_cents INTEGER NOT NULL CHECK (shortfall_cents >= 0),
      agreement_id TEXT,
      profile_id INTEGER,
      deed_id INTEGER,
      effective_date TEXT NOT NULL,
      source_reference TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      CHECK (
        (component_type IN ('NOVATED_PRE_TAX', 'NOVATED_ECM') AND length(trim(COALESCE(agreement_id, ''))) > 0)
        OR component_type NOT IN ('NOVATED_PRE_TAX', 'NOVATED_ECM')
      )
    );

    CREATE TABLE IF NOT EXISTS payroll_acknowledgement_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      idempotency_key TEXT NOT NULL UNIQUE,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL,
      event_type TEXT NOT NULL CHECK (event_type = 'PAYROLL_DEDUCTION_ACKNOWLEDGED'),
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'failed', 'posted', 'dead_letter')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      next_retry_at TEXT,
      lease_token TEXT,
      lease_expires_at TEXT,
      last_error TEXT,
      request_id TEXT,
      response_json TEXT,
      created_at TEXT NOT NULL,
      posted_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_payroll_ack_outbox_delivery
      ON payroll_acknowledgement_outbox(status, next_retry_at, id);

    CREATE TRIGGER IF NOT EXISTS trg_payroll_ack_outbox_payload_immutable
      BEFORE UPDATE OF event_id, idempotency_key, entity_id, ledger_id, event_type, payload_json, created_at ON payroll_acknowledgement_outbox
      BEGIN SELECT RAISE(ABORT, 'Payroll acknowledgement outbox payload is immutable.'); END;

    CREATE TRIGGER IF NOT EXISTS trg_payroll_ack_outbox_no_delete
      BEFORE DELETE ON payroll_acknowledgement_outbox
      BEGIN SELECT RAISE(ABORT, 'Payroll acknowledgement outbox history cannot be deleted.'); END;

    CREATE TABLE IF NOT EXISTS payroll_run_calculation_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payroll_run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE RESTRICT,
      calculation_batch_id INTEGER NOT NULL REFERENCES payroll_calculation_batches(id) ON DELETE RESTRICT,
      linked_at TEXT NOT NULL,
      UNIQUE (payroll_run_id),
      UNIQUE (calculation_batch_id)
    );

    CREATE TABLE IF NOT EXISTS payroll_run_calculation_line_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_calculation_link_id INTEGER NOT NULL REFERENCES payroll_run_calculation_links(id) ON DELETE RESTRICT,
      payroll_line_id INTEGER NOT NULL REFERENCES payroll_lines(id) ON DELETE RESTRICT,
      calculation_line_id INTEGER NOT NULL REFERENCES payroll_calculation_lines(id) ON DELETE RESTRICT,
      UNIQUE (payroll_line_id),
      UNIQUE (calculation_line_id)
    );

    CREATE TRIGGER IF NOT EXISTS trg_payroll_run_calculation_links_immutable_update
      BEFORE UPDATE ON payroll_run_calculation_links
      BEGIN SELECT RAISE(ABORT, 'Payroll run/calculation links are immutable.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_payroll_run_calculation_links_immutable_delete
      BEFORE DELETE ON payroll_run_calculation_links
      BEGIN SELECT RAISE(ABORT, 'Payroll run/calculation links cannot be deleted.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_payroll_run_calculation_line_links_immutable_update
      BEFORE UPDATE ON payroll_run_calculation_line_links
      BEGIN SELECT RAISE(ABORT, 'Payroll run/calculation line links are immutable.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_payroll_run_calculation_line_links_immutable_delete
      BEFORE DELETE ON payroll_run_calculation_line_links
      BEGIN SELECT RAISE(ABORT, 'Payroll run/calculation line links cannot be deleted.'); END;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_payroll_calculation_batches_idempotency
      ON payroll_calculation_batches(ledger_id, idempotency_key);
    CREATE INDEX IF NOT EXISTS idx_payroll_calculation_batches_ledger
      ON payroll_calculation_batches(ledger_id, pay_date, id);
    CREATE INDEX IF NOT EXISTS idx_payroll_calculation_lines_batch
      ON payroll_calculation_lines(batch_id, id);
    CREATE TRIGGER IF NOT EXISTS trg_payroll_calculation_batches_immutable_update
      BEFORE UPDATE ON payroll_calculation_batches
      BEGIN SELECT RAISE(ABORT, 'Payroll calculation batches are immutable; create a new calculation version.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_payroll_calculation_batches_immutable_delete
      BEFORE DELETE ON payroll_calculation_batches
      BEGIN SELECT RAISE(ABORT, 'Payroll calculation batches cannot be deleted.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_payroll_calculation_lines_immutable_update
      BEFORE UPDATE ON payroll_calculation_lines
      BEGIN SELECT RAISE(ABORT, 'Payroll calculation lines are immutable.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_payroll_calculation_lines_immutable_delete
      BEFORE DELETE ON payroll_calculation_lines
      BEGIN SELECT RAISE(ABORT, 'Payroll calculation lines cannot be deleted.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_payroll_calculation_deductions_immutable_update
      BEFORE UPDATE ON payroll_calculation_deductions
      BEGIN SELECT RAISE(ABORT, 'Payroll deduction components are immutable.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_payroll_calculation_deductions_immutable_delete
      BEFORE DELETE ON payroll_calculation_deductions
      BEGIN SELECT RAISE(ABORT, 'Payroll deduction components cannot be deleted.'); END;

    CREATE INDEX IF NOT EXISTS idx_payroll_calculation_deductions_agreement
      ON payroll_calculation_deductions(agreement_id, effective_date, id);

    CREATE INDEX IF NOT EXISTS idx_payroll_runs_ledger
      ON payroll_runs(ledger_id, pay_date, id);
    CREATE INDEX IF NOT EXISTS idx_payroll_posting_operations_pending
      ON payroll_posting_operations(status, updated_at);
  `);
  const batchCols = new Set(db.prepare('PRAGMA table_info(payroll_calculation_batches)').all().map((c) => c.name));
  if (!batchCols.has('currency')) db.exec("ALTER TABLE payroll_calculation_batches ADD COLUMN currency TEXT NOT NULL DEFAULT 'AUD';");
  if (!batchCols.has('currency_verified')) db.exec('ALTER TABLE payroll_calculation_batches ADD COLUMN currency_verified INTEGER NOT NULL DEFAULT 0 CHECK (currency_verified IN (0, 1));');
  const calculationLineCols = new Set(db.prepare('PRAGMA table_info(payroll_calculation_lines)').all().map((c) => c.name));
  if (!calculationLineCols.has('employee_ref')) db.exec("ALTER TABLE payroll_calculation_lines ADD COLUMN employee_ref TEXT NOT NULL DEFAULT '';");
  const deductionCols = new Set(db.prepare('PRAGMA table_info(payroll_calculation_deductions)').all().map((c) => c.name));
  if (!deductionCols.has('profile_id')) db.exec('ALTER TABLE payroll_calculation_deductions ADD COLUMN profile_id INTEGER;');
  if (!deductionCols.has('deed_id')) db.exec('ALTER TABLE payroll_calculation_deductions ADD COLUMN deed_id INTEGER;');
    const operationCols = new Set(db.prepare('PRAGMA table_info(payroll_posting_operations)').all().map((c) => c.name));
  if (!operationCols.has('calculation_batch_id')) {
    db.exec('ALTER TABLE payroll_posting_operations ADD COLUMN calculation_batch_id INTEGER;');
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_payroll_posting_operations_calculation_batch ON payroll_posting_operations(calculation_batch_id) WHERE calculation_batch_id IS NOT NULL;');
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_payroll_posting_operation_intent_immutable
    BEFORE UPDATE OF ledger_id, idempotency_key, payload_hash, payload_json, calculation_batch_id ON payroll_posting_operations
    BEGIN SELECT RAISE(ABORT, 'Payroll posting operation intent is immutable.'); END;`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_payroll_posting_operation_no_delete
    BEFORE DELETE ON payroll_posting_operations
    BEGIN SELECT RAISE(ABORT, 'Payroll posting operation history cannot be deleted.'); END;`);
  const runCols = new Set(db.prepare('PRAGMA table_info(payroll_runs)').all().map((c) => c.name));
  if (!runCols.has('currency')) db.exec("ALTER TABLE payroll_runs ADD COLUMN currency TEXT CHECK (currency IS NULL OR (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'));");
  if (!runCols.has('currency_verified')) db.exec('ALTER TABLE payroll_runs ADD COLUMN currency_verified INTEGER NOT NULL DEFAULT 0 CHECK (currency_verified IN (0, 1));');
  if (!runCols.has('posting_operation_id')) {
    db.exec('ALTER TABLE payroll_runs ADD COLUMN posting_operation_id INTEGER;');
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_payroll_runs_posting_operation ON payroll_runs(posting_operation_id) WHERE posting_operation_id IS NOT NULL;');
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_payroll_runs_currency_immutable_update
    BEFORE UPDATE OF currency, currency_verified ON payroll_runs
    BEGIN SELECT RAISE(ABORT, 'Payroll run currency is immutable; historical currency cannot be promoted or relabelled.'); END;`);

  db.exec(`
    CREATE TABLE IF NOT EXISTS payroll_obligations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      obligation_ref TEXT NOT NULL UNIQUE,
      ledger_id INTEGER NOT NULL,
      entity_ref TEXT NOT NULL,
      ownership_assignment_ref TEXT,
      ownership_version INTEGER,
      currency TEXT NOT NULL CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
      currency_verified INTEGER NOT NULL CHECK (currency_verified = 1),
      payroll_run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE RESTRICT,
      calculation_batch_id INTEGER NOT NULL REFERENCES payroll_calculation_batches(id) ON DELETE RESTRICT,
      posting_operation_id INTEGER NOT NULL REFERENCES payroll_posting_operations(id) ON DELETE RESTRICT,
      payroll_posting_line_ref TEXT NOT NULL,
      mapping_snapshot_ref TEXT NOT NULL,
      mapping_version INTEGER NOT NULL DEFAULT 1,
      obligation_role_ref TEXT,
      eligibility_state TEXT NOT NULL CHECK (eligibility_state IN ('ELIGIBLE_LIABILITY', 'PROVENANCE_ONLY', 'UNCLASSIFIED_INELIGIBLE')),
      books_journal_entry_id INTEGER NOT NULL,
      books_journal_line_id INTEGER NOT NULL,
      account_id INTEGER NOT NULL,
      posting_side TEXT NOT NULL CHECK (posting_side IN ('DEBIT', 'CREDIT')),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      effective_date TEXT NOT NULL,
      committed_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (payroll_posting_line_ref, books_journal_line_id),
      UNIQUE (posting_operation_id, payroll_posting_line_ref, books_journal_line_id)
    );

    CREATE INDEX IF NOT EXISTS idx_payroll_obligations_scope
      ON payroll_obligations(ledger_id, eligibility_state, effective_date, id);
    CREATE INDEX IF NOT EXISTS idx_payroll_obligations_books_line
      ON payroll_obligations(books_journal_entry_id, books_journal_line_id);

    CREATE TRIGGER IF NOT EXISTS trg_payroll_obligations_immutable_update
      BEFORE UPDATE ON payroll_obligations
      BEGIN SELECT RAISE(ABORT, 'Payroll obligations are immutable; append a linked adjustment or reversal.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_payroll_obligations_immutable_delete
      BEFORE DELETE ON payroll_obligations
      BEGIN SELECT RAISE(ABORT, 'Payroll obligations cannot be deleted.'); END;

    CREATE TABLE IF NOT EXISTS payroll_settlement_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      settlement_event_ref TEXT NOT NULL UNIQUE,
      idempotency_key TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      ledger_id INTEGER NOT NULL,
      entity_ref TEXT NOT NULL,
      currency TEXT NOT NULL CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
      currency_verified INTEGER NOT NULL CHECK (currency_verified = 1),
      event_kind TEXT NOT NULL CHECK (event_kind IN ('SETTLEMENT', 'RETURN', 'REVERSAL', 'ADJUSTMENT', 'CANCELLATION', 'DISPUTE')),
      status TEXT NOT NULL CHECK (status IN ('PENDING_EVIDENCE', 'VERIFIED', 'POSTED', 'DISPUTED', 'RETURNED', 'REVERSED', 'CANCELLED')),
      source_authority_type TEXT NOT NULL,
      source_transaction_ref TEXT NOT NULL,
      acquisition_method TEXT NOT NULL,
      verifier_ref TEXT NOT NULL,
      value_date TEXT NOT NULL,
      evidence_doc_ref TEXT,
      predecessor_event_ref TEXT REFERENCES payroll_settlement_events(settlement_event_ref) ON DELETE RESTRICT,
      books_settlement_entry_id INTEGER,
      books_settlement_line_id INTEGER,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (ledger_id, idempotency_key)
    );

    CREATE INDEX IF NOT EXISTS idx_payroll_settlement_events_source
      ON payroll_settlement_events(ledger_id, source_authority_type, source_transaction_ref);

    CREATE TRIGGER IF NOT EXISTS trg_payroll_settlement_events_core_immutable
      BEFORE UPDATE OF settlement_event_ref, idempotency_key, payload_hash, ledger_id, entity_ref, currency, currency_verified, event_kind, source_authority_type, source_transaction_ref, acquisition_method, verifier_ref, value_date, predecessor_event_ref, amount_cents, fee_cents ON payroll_settlement_events
      BEGIN SELECT RAISE(ABORT, 'Payroll settlement event core fields are immutable.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_payroll_settlement_events_no_delete
      BEFORE DELETE ON payroll_settlement_events
      BEGIN SELECT RAISE(ABORT, 'Payroll settlement events cannot be deleted.'); END;

    CREATE TABLE IF NOT EXISTS payroll_settlement_allocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      settlement_allocation_ref TEXT NOT NULL UNIQUE,
      settlement_event_id INTEGER NOT NULL REFERENCES payroll_settlement_events(id) ON DELETE RESTRICT,
      obligation_id INTEGER NOT NULL REFERENCES payroll_obligations(id) ON DELETE RESTRICT,
      obligation_ref TEXT NOT NULL,
      books_liability_line_id INTEGER NOT NULL,
      books_settlement_line_id INTEGER,
      allocation_direction TEXT NOT NULL CHECK (allocation_direction IN ('REDUCE', 'RESTORE')),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency TEXT NOT NULL CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
      created_at TEXT NOT NULL,
      UNIQUE (settlement_event_id, obligation_id)
    );

    CREATE INDEX IF NOT EXISTS idx_payroll_settlement_allocations_obligation
      ON payroll_settlement_allocations(obligation_id, id);

    CREATE TRIGGER IF NOT EXISTS trg_payroll_settlement_allocations_core_immutable
      BEFORE UPDATE OF settlement_allocation_ref, settlement_event_id, obligation_id, obligation_ref, books_liability_line_id, allocation_direction, amount_cents, currency ON payroll_settlement_allocations
      BEGIN SELECT RAISE(ABORT, 'Payroll settlement allocation core fields are immutable.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_payroll_settlement_allocations_no_delete
      BEFORE DELETE ON payroll_settlement_allocations
      BEGIN SELECT RAISE(ABORT, 'Payroll settlement allocations cannot be deleted.'); END;
  `);
}

export function openPayrollDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  ensurePayrollAppSchema(db);
  return db;
}
