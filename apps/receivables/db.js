/**
 * Tenant-isolated SQLite store for Entry.Receivables.
 *
 * Receivables owns operational customer, invoice, receipt and collection records.
 * Entry.Books remains authoritative for journals and control-account balances.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function isSqliteBusyError(error) {
  const codes = [error?.errcode, error?.sqliteCode, error?.code].map((value) => String(value || '').toUpperCase());
  return codes.some((code) => code === '5' || code === '6' || code.includes('SQLITE_BUSY') || code.includes('SQLITE_LOCKED'))
    || /database (?:table )?is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(String(error?.message || ''));
}

function withSqliteBusyRetry(operation, { attempts = 50, delayMs = 25 } = {}) {
  const waitCell = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return operation();
    } catch (error) {
      if (!isSqliteBusyError(error) || attempt === attempts - 1) throw error;
      // SQLITE_LOCKED does not always invoke SQLite's busy handler. A short,
      // bounded retry lets another connection finish its schema transaction.
      Atomics.wait(waitCell, 0, 0, delayMs);
    }
  }
  throw new Error('SQLite busy retry exhausted without a result.');
}

function runSchemaTransaction(db, fn) {
  const nested = Boolean(db.isTransaction);
  const savepoint = 'sp_ensure_receivables_schema';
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

export function ensureReceivablesSchema(db) {
  // foreign_keys must be enabled before BEGIN; SQLite ignores changes inside a transaction.
  db.exec('PRAGMA foreign_keys = ON;');
  return runSchemaTransaction(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ar_customers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL DEFAULT 1,
        customer_code TEXT NOT NULL,
        legal_name TEXT NOT NULL,
        normalized_name TEXT NOT NULL,
        external_party_id TEXT NOT NULL DEFAULT '',
        parent_customer_id INTEGER REFERENCES ar_customers(id) ON DELETE RESTRICT,
        tax_id_ref TEXT NOT NULL DEFAULT '',
        billing_address_json TEXT NOT NULL DEFAULT '{}',
        shipping_address_json TEXT NOT NULL DEFAULT '{}',
        payment_terms_days INTEGER NOT NULL DEFAULT 30 CHECK (payment_terms_days BETWEEN 0 AND 3650),
        discount_bps INTEGER NOT NULL DEFAULT 0 CHECK (discount_bps BETWEEN 0 AND 10000),
        discount_days INTEGER NOT NULL DEFAULT 0 CHECK (discount_days BETWEEN 0 AND 3650),
        credit_limit_cents INTEGER NOT NULL DEFAULT 0 CHECK (credit_limit_cents >= 0),
        credit_score INTEGER CHECK (credit_score IS NULL OR credit_score BETWEEN 0 AND 1000),
        risk_class TEXT NOT NULL DEFAULT 'STANDARD' CHECK (risk_class IN ('LOW', 'STANDARD', 'ELEVATED', 'HIGH', 'UNRATED')),
        credit_review_due_date TEXT,
        credit_hold_flag INTEGER NOT NULL DEFAULT 0 CHECK (credit_hold_flag IN (0, 1)),
        hold_reason TEXT NOT NULL DEFAULT '',
        segment TEXT NOT NULL DEFAULT 'B' CHECK (segment IN ('A', 'B', 'C', 'D')),
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ON_HOLD', 'INACTIVE', 'BLOCKED')),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        UNIQUE (ledger_id, customer_code)
      );
      CREATE INDEX IF NOT EXISTS idx_ar_customers_parent ON ar_customers(ledger_id, parent_customer_id);

      CREATE TABLE IF NOT EXISTS ar_invoices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL DEFAULT 1,
        customer_id INTEGER NOT NULL REFERENCES ar_customers(id) ON DELETE RESTRICT,
        related_invoice_id INTEGER REFERENCES ar_invoices(id) ON DELETE RESTRICT,
        invoice_number TEXT NOT NULL,
        invoice_type TEXT NOT NULL DEFAULT 'INVOICE' CHECK (invoice_type IN ('INVOICE', 'CREDIT_MEMO', 'DEBIT_MEMO', 'LATE_FEE')),
        issue_date TEXT NOT NULL,
        due_date TEXT NOT NULL,
        discount_due_date TEXT,
        subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
        tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
        total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
        balance_cents INTEGER NOT NULL CHECK (balance_cents >= 0),
        currency TEXT NOT NULL DEFAULT 'AUD',
        status TEXT NOT NULL DEFAULT 'PENDING_POSTING' CHECK (status IN ('DRAFT', 'PENDING_POSTING', 'OPEN', 'PARTIAL', 'PAID', 'VOID', 'REJECTED')),
        posting_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (posting_status IN ('PENDING', 'POSTED', 'FAILED')),
        po_number TEXT NOT NULL DEFAULT '',
        is_disputed INTEGER NOT NULL DEFAULT 0 CHECK (is_disputed IN (0, 1)),
        description TEXT NOT NULL DEFAULT '',
        gl_event_id INTEGER,
        journal_entry_id INTEGER,
        created_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        UNIQUE (ledger_id, invoice_number)
      );
      CREATE INDEX IF NOT EXISTS idx_ar_invoices_due ON ar_invoices(ledger_id, due_date, status);
      CREATE INDEX IF NOT EXISTS idx_ar_invoices_customer ON ar_invoices(ledger_id, customer_id, issue_date);

      CREATE TABLE IF NOT EXISTS ar_late_fee_policies (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL,
        policy_code TEXT NOT NULL,
        version INTEGER NOT NULL CHECK (version > 0),
        recurrence TEXT NOT NULL CHECK (recurrence IN ('ONCE', 'MONTHLY')),
        overdue_days INTEGER NOT NULL CHECK (overdue_days >= 0),
        calculation_type TEXT NOT NULL CHECK (calculation_type IN ('FIXED', 'RATE')),
        fixed_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (fixed_fee_cents >= 0),
        rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (rate_bps BETWEEN 0 AND 10000),
        max_fee_cents INTEGER CHECK (max_fee_cents IS NULL OR max_fee_cents > 0),
        tax_code TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        created_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        UNIQUE (ledger_id, policy_code, version)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_ar_late_fee_policy_active
        ON ar_late_fee_policies(ledger_id, policy_code) WHERE is_active = 1;

          CREATE TABLE IF NOT EXISTS ar_invoice_lines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id INTEGER NOT NULL REFERENCES ar_invoices(id) ON DELETE RESTRICT,
        line_number INTEGER NOT NULL,
        sku TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL,
        quantity_milli INTEGER NOT NULL DEFAULT 1000 CHECK (quantity_milli > 0),
        unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
        line_total_cents INTEGER NOT NULL CHECK (line_total_cents >= 0),
        tax_code TEXT NOT NULL DEFAULT '',
        revenue_account_code TEXT NOT NULL DEFAULT '',
        tax_code_id INTEGER,
        tax_code_version_id INTEGER,
        tax_rate_bps INTEGER,
        tax_applies_to TEXT,
        tax_is_recoverable INTEGER,
        tax_report_category TEXT,
        tax_amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_amount_cents >= 0),
        legacy_account_id INTEGER,
        legacy_department_id INTEGER,
        UNIQUE (invoice_id, line_number)
      );

      CREATE TABLE IF NOT EXISTS ar_receipts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL DEFAULT 1,
        customer_id INTEGER REFERENCES ar_customers(id) ON DELETE RESTRICT,
        receipt_date TEXT NOT NULL,
        method TEXT NOT NULL CHECK (method IN ('ACH', 'EFT', 'CHECK', 'CARD', 'WIRE', 'CASH', 'OTHER')),
        reference TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        legacy_source_id INTEGER,
        legacy_deposit_account_id INTEGER,
        total_cents INTEGER NOT NULL CHECK (total_cents > 0),
        unapplied_cents INTEGER NOT NULL CHECK (unapplied_cents >= 0),
        status TEXT NOT NULL DEFAULT 'UNAPPLIED' CHECK (status IN ('UNAPPLIED', 'PARTIAL', 'APPLIED', 'REVERSED')),
        posting_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (posting_status IN ('PENDING', 'POSTED', 'FAILED')),
        gl_event_id INTEGER,
        journal_entry_id INTEGER,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      CREATE TABLE IF NOT EXISTS ar_receipt_applications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        receipt_id INTEGER NOT NULL REFERENCES ar_receipts(id) ON DELETE RESTRICT,
        invoice_id INTEGER NOT NULL REFERENCES ar_invoices(id) ON DELETE RESTRICT,
        applied_cents INTEGER NOT NULL CHECK (applied_cents > 0),
        discount_taken_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_taken_cents >= 0),
        write_off_cents INTEGER NOT NULL DEFAULT 0 CHECK (write_off_cents >= 0),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        reversed_at TEXT,
        posting_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (posting_status IN ('PENDING', 'POSTED', 'FAILED')),
        gl_event_id INTEGER,
        journal_entry_id INTEGER,
        ledger_event_id INTEGER,
        posted_at TEXT,
        legacy_source_id INTEGER
      );

      CREATE TABLE IF NOT EXISTS ar_disputes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL DEFAULT 1,
        customer_id INTEGER NOT NULL REFERENCES ar_customers(id) ON DELETE RESTRICT,
        invoice_id INTEGER REFERENCES ar_invoices(id) ON DELETE RESTRICT,
        receipt_id INTEGER REFERENCES ar_receipts(id) ON DELETE RESTRICT,
        dispute_type TEXT NOT NULL CHECK (dispute_type IN ('DISPUTE', 'DEDUCTION')),
        reason_code TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
        assigned_dept TEXT NOT NULL DEFAULT '',
        assigned_to TEXT NOT NULL DEFAULT '',
        sla_due_date TEXT,
        status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_REVIEW', 'RESOLVED', 'CLOSED')),
        resolution_type TEXT NOT NULL DEFAULT '',
        resolved_at TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      CREATE TABLE IF NOT EXISTS ar_collection_activities (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL DEFAULT 1,
        customer_id INTEGER NOT NULL REFERENCES ar_customers(id) ON DELETE RESTRICT,
        invoice_id INTEGER REFERENCES ar_invoices(id) ON DELETE RESTRICT,
        activity_type TEXT NOT NULL CHECK (activity_type IN ('CALL', 'EMAIL', 'DUNNING', 'VISIT', 'PROMISE', 'NOTE')),
        notes TEXT NOT NULL DEFAULT '',
        promise_amount_cents INTEGER,
        promise_date TEXT,
        next_action_date TEXT,
        actor_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      CREATE TABLE IF NOT EXISTS ar_payment_plans (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL DEFAULT 1,
        customer_id INTEGER NOT NULL REFERENCES ar_customers(id) ON DELETE RESTRICT,
        status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (status IN ('PENDING_APPROVAL', 'ACTIVE', 'COMPLETED', 'DEFAULTED', 'CANCELLED')),
        total_cents INTEGER NOT NULL CHECK (total_cents > 0),
        prepared_by TEXT NOT NULL DEFAULT '',
        approved_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      CREATE TABLE IF NOT EXISTS ar_payment_plan_installments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        payment_plan_id INTEGER NOT NULL REFERENCES ar_payment_plans(id) ON DELETE RESTRICT,
        due_date TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        status TEXT NOT NULL DEFAULT 'DUE' CHECK (status IN ('DUE', 'PAID', 'MISSED')),
        paid_at TEXT,
        receipt_id INTEGER REFERENCES ar_receipts(id) ON DELETE RESTRICT,
        paid_cents INTEGER,
        adjustment_reason TEXT NOT NULL DEFAULT '',
        adjusted_at TEXT
      );

      CREATE TABLE IF NOT EXISTS ar_payment_plan_adjustments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL DEFAULT 1,
        payment_plan_id INTEGER NOT NULL REFERENCES ar_payment_plans(id) ON DELETE RESTRICT,
        reason TEXT NOT NULL,
        prepared_by TEXT NOT NULL,
        approved_by TEXT NOT NULL,
        prior_installments_json TEXT NOT NULL,
        new_installments_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      CREATE TABLE IF NOT EXISTS ar_receipt_application_reversals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL DEFAULT 1,
        application_id INTEGER NOT NULL UNIQUE REFERENCES ar_receipt_applications(id) ON DELETE RESTRICT,
        receipt_id INTEGER NOT NULL REFERENCES ar_receipts(id) ON DELETE RESTRICT,
        invoice_id INTEGER NOT NULL REFERENCES ar_invoices(id) ON DELETE RESTRICT,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'POSTED', 'REJECTED')),
        outbox_id INTEGER,
        created_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        posted_at TEXT
      );

      CREATE TABLE IF NOT EXISTS ar_receipt_reversals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL DEFAULT 1,
        receipt_id INTEGER NOT NULL UNIQUE REFERENCES ar_receipts(id) ON DELETE RESTRICT,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'POSTED', 'REJECTED')),
        outbox_id INTEGER,
        created_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        posted_at TEXT
      );

      CREATE TABLE IF NOT EXISTS ar_project_billing_receipts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL DEFAULT 1,
        source_system TEXT NOT NULL DEFAULT 'entry.projects',
        source_request_id INTEGER NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        request_kind TEXT NOT NULL CHECK (request_kind IN ('INVOICE', 'CREDIT_NOTE')),
        payload_hash TEXT NOT NULL,
        receivables_document_id INTEGER NOT NULL,
        receivables_document_number TEXT NOT NULL,
        original_invoice_id INTEGER,
        status TEXT NOT NULL DEFAULT 'ACKNOWLEDGED' CHECK (status IN ('ACKNOWLEDGED', 'REJECTED')),
        response_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        UNIQUE (source_system, source_request_id, request_kind)
      );
      CREATE INDEX IF NOT EXISTS idx_ar_project_billing_receipts_invoice
        ON ar_project_billing_receipts(ledger_id, original_invoice_id);

      CREATE TABLE IF NOT EXISTS ar_customer_statements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL DEFAULT 1,
        customer_id INTEGER NOT NULL REFERENCES ar_customers(id) ON DELETE RESTRICT,
        statement_number TEXT NOT NULL,
        period_start TEXT NOT NULL,
        period_end TEXT NOT NULL,
        opening_balance_cents INTEGER NOT NULL DEFAULT 0,
        invoiced_cents INTEGER NOT NULL DEFAULT 0,
        adjustments_cents INTEGER NOT NULL DEFAULT 0,
        receipts_cents INTEGER NOT NULL DEFAULT 0,
        closing_balance_cents INTEGER NOT NULL DEFAULT 0,
        aging_json TEXT NOT NULL DEFAULT '{}',
        line_items_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'GENERATED' CHECK (status IN ('GENERATED', 'DELIVERED', 'FAILED')),
        delivery_method TEXT NOT NULL DEFAULT '',
        delivery_reference TEXT NOT NULL DEFAULT '',
        delivered_at TEXT,
        delivery_error TEXT NOT NULL DEFAULT '',
        generated_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        UNIQUE (ledger_id, statement_number)
      );
      CREATE INDEX IF NOT EXISTS idx_ar_customer_statements_customer
        ON ar_customer_statements(ledger_id, customer_id, period_end DESC);

      CREATE TABLE IF NOT EXISTS ar_dunning_schedules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL DEFAULT 1,
        schedule_code TEXT NOT NULL,
        escalation_level INTEGER NOT NULL CHECK (escalation_level BETWEEN 1 AND 10),
        days_overdue INTEGER NOT NULL CHECK (days_overdue >= 0),
        channel TEXT NOT NULL CHECK (channel IN ('EMAIL', 'LETTER', 'PHONE', 'OTHER')),
        template_ref TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        UNIQUE (ledger_id, schedule_code)
      );

      CREATE TABLE IF NOT EXISTS ar_customer_communications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL DEFAULT 1,
        customer_id INTEGER NOT NULL REFERENCES ar_customers(id) ON DELETE RESTRICT,
        invoice_id INTEGER REFERENCES ar_invoices(id) ON DELETE RESTRICT,
        dispute_id INTEGER REFERENCES ar_disputes(id) ON DELETE RESTRICT,
        statement_id INTEGER REFERENCES ar_customer_statements(id) ON DELETE RESTRICT,
        payment_plan_id INTEGER REFERENCES ar_payment_plans(id) ON DELETE RESTRICT,
        dunning_schedule_id INTEGER REFERENCES ar_dunning_schedules(id) ON DELETE RESTRICT,
        communication_type TEXT NOT NULL CHECK (communication_type IN ('STATEMENT', 'DUNNING', 'REMINDER', 'DISPUTE', 'PAYMENT_PLAN')),
        channel TEXT NOT NULL CHECK (channel IN ('EMAIL', 'LETTER', 'PHONE', 'OTHER')),
        escalation_level INTEGER NOT NULL DEFAULT 0,
        period_key TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL DEFAULT '',
        body_summary TEXT NOT NULL DEFAULT '',
        idempotency_key TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'SENT', 'DELIVERED', 'FAILED')),
        provider_reference TEXT NOT NULL DEFAULT '',
        failure_reason TEXT NOT NULL DEFAULT '',
        attempted_at TEXT,
        delivered_at TEXT,
        actor_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
      CREATE INDEX IF NOT EXISTS idx_ar_communications_customer
        ON ar_customer_communications(ledger_id, customer_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS ar_bad_debt_provisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL DEFAULT 1,
        period TEXT NOT NULL,
        risk_class TEXT NOT NULL DEFAULT '',
        specific_customer_id INTEGER REFERENCES ar_customers(id) ON DELETE RESTRICT,
        reserve_cents INTEGER NOT NULL CHECK (reserve_cents >= 0),
        gl_event_id INTEGER,
        journal_entry_id INTEGER,
        posted_at TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        UNIQUE (ledger_id, period, risk_class, specific_customer_id)
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_ar_bad_debt_portfolio_unique
        ON ar_bad_debt_provisions(ledger_id, period, risk_class)
        WHERE specific_customer_id IS NULL;

      CREATE TABLE IF NOT EXISTS ar_write_offs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL DEFAULT 1,
        invoice_id INTEGER NOT NULL REFERENCES ar_invoices(id) ON DELETE RESTRICT,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING_POSTING' CHECK (status IN ('PENDING_POSTING', 'POSTED', 'REJECTED')),
        gl_event_id INTEGER,
        journal_entry_id INTEGER,
        created_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        posted_at TEXT
      );

      CREATE TABLE IF NOT EXISTS ar_migration_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        migration_key TEXT NOT NULL UNIQUE,
        source_ledger_id INTEGER NOT NULL,
        migrated_customers INTEGER NOT NULL DEFAULT 0,
        migrated_invoices INTEGER NOT NULL DEFAULT 0,
        migrated_receipts INTEGER NOT NULL DEFAULT 0,
        migrated_credit_memos INTEGER NOT NULL DEFAULT 0,
        source_ar_balance_cents INTEGER NOT NULL DEFAULT 0,
        target_ar_balance_cents INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED', 'FAILED')),
        migrated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      CREATE TABLE IF NOT EXISTS ar_events_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        idempotency_key TEXT NOT NULL UNIQUE,
        request_id TEXT NOT NULL DEFAULT '',
        event_type TEXT NOT NULL,
        aggregate_id INTEGER NOT NULL,
        entity_id TEXT NOT NULL DEFAULT 'default',
        ledger_id INTEGER NOT NULL DEFAULT 1,
        effective_date TEXT NOT NULL,
        external_ref TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'posted', 'failed', 'dead_letter')),
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT NOT NULL DEFAULT '',
        next_retry_at TEXT,
        journal_entry_id INTEGER,
        posted_at TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
      CREATE INDEX IF NOT EXISTS idx_ar_outbox_dispatch ON ar_events_outbox(status, next_retry_at, id);

      -- Credit-limit policy is versioned per ledger. An absent policy means
      -- HARD_STOP; versions are immutable except for closing their effective interval.
      CREATE TABLE IF NOT EXISTS ar_credit_limit_policies (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL CHECK (ledger_id > 0),
        version INTEGER NOT NULL CHECK (version > 0),
        mode TEXT NOT NULL CHECK (mode IN ('HARD_STOP', 'WARN_AND_ACKNOWLEDGE', 'APPROVAL_REQUIRED')),
        effective_from TEXT NOT NULL,
        effective_to TEXT,
        changed_by TEXT NOT NULL,
        change_reason TEXT NOT NULL,
        closed_by TEXT NOT NULL DEFAULT '',
        close_reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        CHECK (length(trim(changed_by)) > 0),
        CHECK (length(trim(change_reason)) > 0),
        CHECK (length(effective_from) = 10 AND date(effective_from) = effective_from),
        CHECK (effective_to IS NULL OR (length(effective_to) = 10 AND date(effective_to) = effective_to AND effective_to > effective_from)),
        CHECK ((effective_to IS NULL AND closed_by = '' AND close_reason = '')
          OR (effective_to IS NOT NULL AND length(trim(closed_by)) > 0 AND length(trim(close_reason)) > 0)),
        UNIQUE (ledger_id, version)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_ar_credit_limit_policy_current
        ON ar_credit_limit_policies(ledger_id) WHERE effective_to IS NULL;
      CREATE INDEX IF NOT EXISTS idx_ar_credit_limit_policy_effective
        ON ar_credit_limit_policies(ledger_id, effective_from DESC, version DESC);

      CREATE TRIGGER IF NOT EXISTS ar_credit_limit_policy_insert_guard
      BEFORE INSERT ON ar_credit_limit_policies
      BEGIN
        SELECT CASE WHEN NEW.version <> COALESCE((
          SELECT MAX(version) + 1 FROM ar_credit_limit_policies WHERE ledger_id = NEW.ledger_id
        ), 1) THEN RAISE(ABORT, 'Credit limit policy version must increase monotonically') END;
        SELECT CASE WHEN EXISTS (
          SELECT 1 FROM ar_credit_limit_policies
          WHERE ledger_id = NEW.ledger_id
            AND (effective_to IS NULL OR effective_to > NEW.effective_from)
        ) THEN RAISE(ABORT, 'Credit limit policy effective periods cannot overlap') END;
        SELECT CASE WHEN EXISTS (
          SELECT 1 FROM ar_credit_limit_policies
          WHERE ledger_id = NEW.ledger_id AND effective_from >= NEW.effective_from
        ) THEN RAISE(ABORT, 'Credit limit policy effective dates must increase') END;
      END;
      CREATE TRIGGER IF NOT EXISTS ar_credit_limit_policy_update_guard
      BEFORE UPDATE ON ar_credit_limit_policies
      WHEN OLD.effective_to IS NOT NULL
        OR NEW.effective_to IS NULL
        OR NEW.id IS NOT OLD.id
        OR NEW.ledger_id IS NOT OLD.ledger_id
        OR NEW.version IS NOT OLD.version
        OR NEW.mode IS NOT OLD.mode
        OR NEW.effective_from IS NOT OLD.effective_from
        OR NEW.changed_by IS NOT OLD.changed_by
        OR NEW.change_reason IS NOT OLD.change_reason
        OR NEW.created_at IS NOT OLD.created_at
        OR length(trim(NEW.closed_by)) = 0
        OR length(trim(NEW.close_reason)) = 0
        OR length(NEW.effective_to) <> 10
        OR date(NEW.effective_to) IS NOT NEW.effective_to
        OR NEW.effective_to <= OLD.effective_from
        OR EXISTS (
          SELECT 1 FROM ar_credit_limit_policies p
          WHERE p.ledger_id = OLD.ledger_id
            AND p.version > OLD.version
            AND p.effective_from < NEW.effective_to
        )
        OR EXISTS (
          SELECT 1 FROM ar_credit_exception_requests r
          WHERE r.policy_id = OLD.id
            AND substr(r.prepared_at, 1, 10) >= NEW.effective_to
        )
      BEGIN
        SELECT RAISE(ABORT, 'Credit limit policy versions are immutable; only an open version may be closed');
      END;
      CREATE TRIGGER IF NOT EXISTS ar_credit_limit_policy_no_delete
      BEFORE DELETE ON ar_credit_limit_policies
      BEGIN SELECT RAISE(ABORT, 'Credit limit policy versions cannot be deleted'); END;

      -- A pending exception is a request, not an invoice. No invoice or Books
      -- event exists until an independent checker approves the exact request.
      CREATE TABLE IF NOT EXISTS ar_credit_exception_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL CHECK (ledger_id > 0),
        entity_id TEXT NOT NULL DEFAULT 'default' CHECK (length(trim(entity_id)) > 0),
        customer_id INTEGER NOT NULL REFERENCES ar_customers(id) ON DELETE RESTRICT,
        invoice_number TEXT NOT NULL CHECK (length(trim(invoice_number)) > 0),
        policy_id INTEGER NOT NULL REFERENCES ar_credit_limit_policies(id) ON DELETE RESTRICT,
        policy_version INTEGER NOT NULL CHECK (policy_version > 0),
        policy_effective_from TEXT NOT NULL DEFAULT '',
        policy_effective_to TEXT,
        invoice_snapshot_json TEXT NOT NULL
          CHECK (json_valid(invoice_snapshot_json) AND json_type(invoice_snapshot_json) = 'object'),
        breach_snapshot_json TEXT NOT NULL
          CHECK (json_valid(breach_snapshot_json) AND json_type(breach_snapshot_json) = 'array'
            AND json_array_length(breach_snapshot_json) > 0),
        request_reason TEXT NOT NULL CHECK (length(trim(request_reason)) > 0),
        status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL'
          CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'STALE')),
        prepared_by TEXT NOT NULL CHECK (length(trim(prepared_by)) > 0),
        prepared_at TEXT NOT NULL
          CHECK (length(prepared_at) >= 10 AND date(substr(prepared_at, 1, 10)) = substr(prepared_at, 1, 10)),
        decided_by TEXT NOT NULL DEFAULT '',
        decided_at TEXT,
        decision_reason TEXT NOT NULL DEFAULT '',
        invoice_id INTEGER REFERENCES ar_invoices(id) ON DELETE RESTRICT,
        request_id TEXT NOT NULL DEFAULT '',
        trace_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        CHECK (status <> 'PENDING_APPROVAL' OR
          (decided_by = '' AND decided_at IS NULL AND decision_reason = '' AND invoice_id IS NULL)),
        CHECK (status <> 'APPROVED' OR
          (decided_by <> '' AND decided_by <> prepared_by AND decided_at IS NOT NULL
            AND length(trim(decision_reason)) > 0 AND invoice_id IS NOT NULL)),
        CHECK (status NOT IN ('REJECTED', 'STALE') OR
          (decided_by <> '' AND decided_by <> prepared_by AND decided_at IS NOT NULL
            AND length(trim(decision_reason)) > 0 AND invoice_id IS NULL)),
        UNIQUE (ledger_id, invoice_number)
      );
      CREATE TABLE IF NOT EXISTS ar_credit_exception_decisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL CHECK (ledger_id > 0),
        request_id INTEGER NOT NULL REFERENCES ar_credit_exception_requests(id) ON DELETE RESTRICT,
        decision TEXT NOT NULL CHECK (decision IN ('APPROVE', 'REJECT')),
        actor_type TEXT NOT NULL CHECK (actor_type = 'human'),
        actor_id TEXT NOT NULL CHECK (length(trim(actor_id)) > 0),
        actor_label TEXT NOT NULL DEFAULT '',
        actor_role TEXT NOT NULL DEFAULT '',
        actor_duty TEXT NOT NULL DEFAULT '',
        reason TEXT NOT NULL CHECK (length(trim(reason)) >= 10),
        decided_at TEXT NOT NULL
          CHECK (length(decided_at) >= 10 AND date(substr(decided_at, 1, 10)) = substr(decided_at, 1, 10)),
        operation_request_id TEXT NOT NULL DEFAULT '',
        trace_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        UNIQUE (request_id)
      );
      CREATE INDEX IF NOT EXISTS idx_ar_credit_exception_decisions_queue
        ON ar_credit_exception_decisions(ledger_id, decision, decided_at DESC, id DESC);

      CREATE INDEX IF NOT EXISTS idx_ar_credit_exception_pending
        ON ar_credit_exception_requests(ledger_id, status, prepared_at, id);
      CREATE INDEX IF NOT EXISTS idx_ar_credit_exception_customer
        ON ar_credit_exception_requests(ledger_id, customer_id, created_at DESC, id DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_ar_credit_exception_invoice
        ON ar_credit_exception_requests(invoice_id) WHERE invoice_id IS NOT NULL;

      CREATE TRIGGER IF NOT EXISTS ar_credit_exception_insert_guard
      BEFORE INSERT ON ar_credit_exception_requests
      BEGIN
        SELECT CASE WHEN NEW.status <> 'PENDING_APPROVAL'
          OR NEW.decided_by <> '' OR NEW.decided_at IS NOT NULL
          OR NEW.decision_reason <> '' OR NEW.invoice_id IS NOT NULL
          THEN RAISE(ABORT, 'Credit exception requests must begin pending and undecided') END;
        SELECT CASE WHEN NOT EXISTS (
          SELECT 1 FROM ar_customers c
          WHERE c.id = NEW.customer_id AND c.ledger_id = NEW.ledger_id
        ) THEN RAISE(ABORT, 'Credit exception customer must belong to the request ledger') END;
        SELECT CASE WHEN NOT EXISTS (
          SELECT 1 FROM ar_credit_limit_policies p
          WHERE p.id = NEW.policy_id AND p.ledger_id = NEW.ledger_id
            AND p.version = NEW.policy_version AND p.mode = 'APPROVAL_REQUIRED'
            AND p.effective_from <= substr(NEW.prepared_at, 1, 10)
            AND (p.effective_to IS NULL OR p.effective_to > substr(NEW.prepared_at, 1, 10))
        ) THEN RAISE(ABORT, 'Credit exception policy must be active, approval-required, and match the request ledger and version') END;
        SELECT CASE WHEN EXISTS (
          SELECT 1 FROM ar_invoices i
          WHERE i.ledger_id = NEW.ledger_id AND i.invoice_number = NEW.invoice_number
        ) THEN RAISE(ABORT, 'Credit exception invoice number is already in use') END;
      END;

      CREATE TRIGGER IF NOT EXISTS ar_credit_exception_snapshot_immutable
      BEFORE UPDATE OF ledger_id, entity_id, customer_id, invoice_number, policy_id,
        policy_version, invoice_snapshot_json, breach_snapshot_json, request_reason,
        prepared_by, prepared_at, request_id, trace_id, created_at
      ON ar_credit_exception_requests
      BEGIN SELECT RAISE(ABORT, 'Credit exception request evidence is immutable'); END;

      CREATE TRIGGER IF NOT EXISTS ar_credit_exception_decision_guard
      BEFORE UPDATE OF status, decided_by, decided_at, decision_reason, invoice_id
      ON ar_credit_exception_requests
      WHEN OLD.status <> 'PENDING_APPROVAL'
        OR NEW.status NOT IN ('APPROVED', 'REJECTED', 'STALE')
        OR length(trim(NEW.decided_by)) = 0
        OR NEW.decided_by = OLD.prepared_by
        OR NEW.decided_at IS NULL
        OR length(trim(NEW.decision_reason)) = 0
        OR (NEW.status = 'APPROVED' AND (
          NEW.invoice_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM ar_invoices i
            WHERE i.id = NEW.invoice_id
              AND i.ledger_id = OLD.ledger_id
              AND i.customer_id = OLD.customer_id
              AND i.invoice_number = OLD.invoice_number
              AND i.invoice_type = 'INVOICE'
              AND i.status = 'PENDING_POSTING'
              AND i.posting_status = 'PENDING'
          )
        ))
        OR (NEW.status IN ('REJECTED', 'STALE') AND NEW.invoice_id IS NOT NULL)
      BEGIN
        SELECT RAISE(ABORT, 'Credit exception decision must be a valid one-way independent decision');
      END;

      CREATE TRIGGER IF NOT EXISTS ar_credit_exception_decision_insert_guard
      BEFORE INSERT ON ar_credit_exception_decisions
      BEGIN
        SELECT CASE WHEN NOT EXISTS (
          SELECT 1 FROM ar_credit_exception_requests r
          WHERE r.id = NEW.request_id AND r.ledger_id = NEW.ledger_id
            AND r.status = 'PENDING_APPROVAL'
            AND r.prepared_by <> NEW.actor_id
        ) THEN RAISE(ABORT, 'Credit exception decision requires an independent checker and a pending same-ledger request') END;
      END;
      CREATE TRIGGER IF NOT EXISTS ar_credit_exception_decision_no_update
      BEFORE UPDATE ON ar_credit_exception_decisions
      BEGIN SELECT RAISE(ABORT, 'Credit exception decisions are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS ar_credit_exception_decision_no_delete
      BEFORE DELETE ON ar_credit_exception_decisions
      BEGIN SELECT RAISE(ABORT, 'Credit exception decisions cannot be deleted'); END;

      CREATE TRIGGER IF NOT EXISTS ar_credit_exception_terminal_requires_decision
      BEFORE UPDATE OF status ON ar_credit_exception_requests
      WHEN NEW.status IN ('APPROVED', 'REJECTED', 'STALE')
        AND NOT EXISTS (
          SELECT 1 FROM ar_credit_exception_decisions d
          WHERE d.request_id = OLD.id AND d.ledger_id = OLD.ledger_id
            AND ((NEW.status = 'REJECTED' AND d.decision = 'REJECT')
              OR (NEW.status IN ('APPROVED', 'STALE') AND d.decision = 'APPROVE'))
            AND d.actor_id = NEW.decided_by
            AND d.decided_at = NEW.decided_at
            AND (CASE WHEN NEW.status = 'STALE'
              THEN substr(NEW.decision_reason, 1, length(d.reason)) = d.reason
              ELSE NEW.decision_reason = d.reason END)
        )
      BEGIN
        SELECT RAISE(ABORT, 'Credit exception decision must be a valid one-way independent decision and require an immutable checker decision');
      END;

      CREATE TRIGGER IF NOT EXISTS ar_credit_exception_no_delete
      BEFORE DELETE ON ar_credit_exception_requests
      BEGIN SELECT RAISE(ABORT, 'Credit exception requests cannot be deleted'); END;

      CREATE TRIGGER IF NOT EXISTS ar_customer_credit_exception_ledger_immutable
      BEFORE UPDATE OF ledger_id ON ar_customers
      WHEN NEW.ledger_id IS NOT OLD.ledger_id
        AND EXISTS (SELECT 1 FROM ar_credit_exception_requests r WHERE r.customer_id = OLD.id)
      BEGIN SELECT RAISE(ABORT, 'Customer ledger cannot change while credit exception evidence exists'); END;

      CREATE TRIGGER IF NOT EXISTS ar_invoice_credit_exception_identity_immutable
      BEFORE UPDATE OF ledger_id, customer_id, invoice_number ON ar_invoices
      WHEN EXISTS (
        SELECT 1 FROM ar_credit_exception_requests r
        WHERE r.invoice_id = OLD.id
          AND (NEW.ledger_id IS NOT OLD.ledger_id
            OR NEW.customer_id IS NOT OLD.customer_id
            OR NEW.invoice_number IS NOT OLD.invoice_number)
      )
      BEGIN SELECT RAISE(ABORT, 'Invoice identity is immutable after credit exception approval'); END;

      -- Durable request/response deduplication lives in the same tenant-isolated
      -- database and transaction boundary as Receivables operational records.
      CREATE TABLE IF NOT EXISTS idempotency_keys (
        idempotency_key TEXT NOT NULL,
        scope_actor TEXT NOT NULL,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        response_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        PRIMARY KEY (scope_actor, method, path, idempotency_key)
      );
      CREATE INDEX IF NOT EXISTS idx_ar_idempotency_keys_expires
        ON idempotency_keys(expires_at);
    `);
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS ar_adjustment_source_invoice_insert
      BEFORE INSERT ON ar_invoices
      WHEN NEW.invoice_type IN ('DEBIT_MEMO', 'LATE_FEE') AND (
        NEW.related_invoice_id IS NULL OR NEW.balance_cents <> 0 OR NOT EXISTS (
          SELECT 1 FROM ar_invoices source
          WHERE source.id = NEW.related_invoice_id AND source.ledger_id = NEW.ledger_id
            AND source.customer_id = NEW.customer_id AND source.invoice_type = 'INVOICE'
            AND source.posting_status = 'POSTED' AND source.status IN ('OPEN', 'PARTIAL')
        )
      )
      BEGIN SELECT RAISE(ABORT, 'Receivables adjustments require a posted open source invoice and zero independent balance'); END;

      CREATE TRIGGER IF NOT EXISTS ar_adjustment_source_invoice_update
      BEFORE UPDATE OF invoice_type, related_invoice_id, ledger_id, customer_id, balance_cents ON ar_invoices
      WHEN NEW.invoice_type IN ('DEBIT_MEMO', 'LATE_FEE') AND (
        NEW.related_invoice_id IS NULL OR NEW.balance_cents <> 0 OR NOT EXISTS (
          SELECT 1 FROM ar_invoices source
          WHERE source.id = NEW.related_invoice_id AND source.ledger_id = NEW.ledger_id
            AND source.customer_id = NEW.customer_id AND source.invoice_type = 'INVOICE'
        )
      )
      BEGIN SELECT RAISE(ABORT, 'Receivables adjustments must remain linked to one source invoice with zero independent balance'); END;
    `);
    const invalidAdjustments = db.prepare(`
      SELECT COUNT(*) AS count FROM ar_invoices adjustment
      WHERE adjustment.invoice_type IN ('DEBIT_MEMO', 'LATE_FEE')
        AND (adjustment.related_invoice_id IS NULL OR adjustment.balance_cents <> 0 OR NOT EXISTS (
          SELECT 1 FROM ar_invoices source
          WHERE source.id = adjustment.related_invoice_id AND source.ledger_id = adjustment.ledger_id
            AND source.customer_id = adjustment.customer_id AND source.invoice_type = 'INVOICE'
        ))
    `).get();
    if (Number(invalidAdjustments.count) > 0) {
      throw new Error(`Receivables database contains ${invalidAdjustments.count} invalid debit memo/late fee records. Resolve the orphan or independent-balance records before starting the module.`);
    }

      db.exec(`
      CREATE TABLE IF NOT EXISTS ar_operational_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL,
        entity_id TEXT NOT NULL DEFAULT 'default',
        actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'service_token', 'integration', 'system')),
        actor_id TEXT NOT NULL,
        actor_label TEXT NOT NULL DEFAULT '',
        actor_role TEXT NOT NULL DEFAULT '',
        actor_duty TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL,
        subject_type TEXT NOT NULL,
        subject_id INTEGER NOT NULL,
        outbox_id INTEGER,
        customer_id INTEGER,
        request_id TEXT NOT NULL DEFAULT '',
        trace_id TEXT NOT NULL DEFAULT '',
        reason TEXT NOT NULL DEFAULT '',
        before_json TEXT,
        after_json TEXT NOT NULL,
        occurred_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ar_operational_audit_ledger_time
        ON ar_operational_audit(ledger_id, occurred_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_ar_operational_audit_customer
        ON ar_operational_audit(ledger_id, customer_id, occurred_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_ar_operational_audit_subject
        ON ar_operational_audit(ledger_id, subject_type, subject_id, occurred_at DESC, id DESC);
      CREATE TRIGGER IF NOT EXISTS ar_operational_audit_no_update
        BEFORE UPDATE ON ar_operational_audit
        BEGIN SELECT RAISE(ABORT, 'Receivables audit records are append-only'); END;
      CREATE TRIGGER IF NOT EXISTS ar_operational_audit_no_delete
        BEFORE DELETE ON ar_operational_audit
        BEGIN SELECT RAISE(ABORT, 'Receivables audit records are append-only'); END;
    `);

    const auditColumns = new Set(db.prepare('PRAGMA table_info(ar_operational_audit)').all().map((column) => column.name));
    if (!auditColumns.has('outbox_id')) db.exec('ALTER TABLE ar_operational_audit ADD COLUMN outbox_id INTEGER;');
    const invoiceLegacyColumns = new Set(db.prepare('PRAGMA table_info(ar_invoices)').all().map((column) => column.name));
    for (const [column, declaration] of [['legacy_source_id', 'INTEGER'], ['legacy_ar_account_id', 'INTEGER'], ['legacy_returns_account_id', 'INTEGER']]) {
      if (!invoiceLegacyColumns.has(column)) db.exec(`ALTER TABLE ar_invoices ADD COLUMN ${column} ${declaration};`);
    }
    const lineLegacyColumns = new Set(db.prepare('PRAGMA table_info(ar_invoice_lines)').all().map((column) => column.name));
    for (const [column, declaration] of [['legacy_account_id', 'INTEGER'], ['legacy_department_id', 'INTEGER'], ['source_line_id', 'INTEGER'], ['tax_code_id', 'INTEGER'], ['tax_code_version_id', 'INTEGER'], ['tax_rate_bps', 'INTEGER'], ['tax_applies_to', 'TEXT'], ['tax_is_recoverable', 'INTEGER'], ['tax_report_category', 'TEXT'], ['tax_amount_cents', 'INTEGER NOT NULL DEFAULT 0']]) {
      if (!lineLegacyColumns.has(column)) db.exec(`ALTER TABLE ar_invoice_lines ADD COLUMN ${column} ${declaration};`);
    }
    const receiptLegacyColumns = new Set(db.prepare('PRAGMA table_info(ar_receipts)').all().map((column) => column.name));
    for (const [column, declaration] of [['notes', "TEXT NOT NULL DEFAULT ''"], ['legacy_source_id', 'INTEGER'], ['legacy_deposit_account_id', 'INTEGER']]) {
      if (!receiptLegacyColumns.has(column)) db.exec(`ALTER TABLE ar_receipts ADD COLUMN ${column} ${declaration};`);
    }
    const allocationLegacyColumns = new Set(db.prepare('PRAGMA table_info(ar_receipt_applications)').all().map((column) => column.name));
    if (!allocationLegacyColumns.has('legacy_source_id')) db.exec('ALTER TABLE ar_receipt_applications ADD COLUMN legacy_source_id INTEGER;');
    const receiptColumns = new Set(db.prepare('PRAGMA table_info(ar_receipts)').all().map((column) => column.name));
    if (!receiptColumns.has('posting_status')) db.exec("ALTER TABLE ar_receipts ADD COLUMN posting_status TEXT NOT NULL DEFAULT 'PENDING';");
    const appColumns = new Set(db.prepare('PRAGMA table_info(ar_receipt_applications)').all().map((column) => column.name));
    if (!appColumns.has('posting_status')) db.exec("ALTER TABLE ar_receipt_applications ADD COLUMN posting_status TEXT NOT NULL DEFAULT 'PENDING';");
    const invoiceColumns = new Set(db.prepare('PRAGMA table_info(ar_invoices)').all().map((column) => column.name));
    if (!invoiceColumns.has('related_invoice_id')) {
      db.exec('ALTER TABLE ar_invoices ADD COLUMN related_invoice_id INTEGER REFERENCES ar_invoices(id) ON DELETE RESTRICT;');
    }
    const adjustmentColumns = new Set(db.prepare('PRAGMA table_info(ar_invoices)').all().map((column) => column.name));
    for (const [column, declaration] of [
      ['adjustment_policy_id', 'INTEGER REFERENCES ar_late_fee_policies(id)'],
      ['adjustment_policy_code', 'TEXT'],
      ['adjustment_policy_version', 'INTEGER'],
      ['assessment_period', 'TEXT'],
      ['assessment_balance_cents', 'INTEGER'],
      ['assessment_overdue_days', 'INTEGER'],
    ]) {
      if (!adjustmentColumns.has(column)) db.exec(`ALTER TABLE ar_invoices ADD COLUMN ${column} ${declaration};`);
    }
    db.exec(`
      DROP INDEX IF EXISTS idx_ar_adjustment_assessment_unique;
      CREATE UNIQUE INDEX idx_ar_adjustment_assessment_unique
        ON ar_invoices(ledger_id, related_invoice_id, adjustment_policy_code, assessment_period)
        WHERE invoice_type = 'LATE_FEE';
    `);
      const approvalInvoiceColumns = new Set(db.prepare('PRAGMA table_info(ar_invoices)').all().map((column) => column.name));
    for (const [column, declaration] of [
      ['approval_status', "TEXT NOT NULL DEFAULT 'NOT_REQUIRED'"],
      ['prepared_by', "TEXT NOT NULL DEFAULT ''"],
      ['approved_by', "TEXT NOT NULL DEFAULT ''"],
      ['approved_at', 'TEXT'],
      ['rejected_at', 'TEXT'],
      ['rejected_by', "TEXT NOT NULL DEFAULT ''"],
      ['rejection_reason', "TEXT NOT NULL DEFAULT ''"],
      ['approval_entity_id', "TEXT NOT NULL DEFAULT 'default'"],
      ['approval_request_id', "TEXT NOT NULL DEFAULT ''"],
    ]) {
      if (!approvalInvoiceColumns.has(column)) db.exec(`ALTER TABLE ar_invoices ADD COLUMN ${column} ${declaration};`);
    }
    const approvalWriteOffColumns = new Set(db.prepare('PRAGMA table_info(ar_write_offs)').all().map((column) => column.name));
    for (const [column, declaration] of [
      ['approval_status', "TEXT NOT NULL DEFAULT 'NOT_REQUIRED'"],
      ['prepared_by', "TEXT NOT NULL DEFAULT ''"],
      ['approved_by', "TEXT NOT NULL DEFAULT ''"],
      ['approved_at', 'TEXT'],
      ['rejected_at', 'TEXT'],
      ['rejected_by', "TEXT NOT NULL DEFAULT ''"],
      ['rejection_reason', "TEXT NOT NULL DEFAULT ''"],
      ['entity_id', "TEXT NOT NULL DEFAULT 'default'"],
      ['request_id', "TEXT NOT NULL DEFAULT ''"],
    ]) {
      if (!approvalWriteOffColumns.has(column)) db.exec(`ALTER TABLE ar_write_offs ADD COLUMN ${column} ${declaration};`);
    }
    const paymentPlanColumns = new Set(db.prepare('PRAGMA table_info(ar_payment_plans)').all().map((column) => column.name));
    if (!paymentPlanColumns.has('prepared_by')) db.exec("ALTER TABLE ar_payment_plans ADD COLUMN prepared_by TEXT NOT NULL DEFAULT '';");
    for (const [column, declaration] of [['defaulted_at', 'TEXT'], ['updated_at', 'TEXT']]) {
      if (!paymentPlanColumns.has(column)) db.exec(`ALTER TABLE ar_payment_plans ADD COLUMN ${column} ${declaration};`);
    }
    const installmentColumns = new Set(db.prepare('PRAGMA table_info(ar_payment_plan_installments)').all().map((column) => column.name));
    for (const [column, declaration] of [
      ['paid_at', 'TEXT'],
      ['receipt_id', 'INTEGER'],
      ['paid_cents', 'INTEGER'],
      ['adjustment_reason', "TEXT NOT NULL DEFAULT ''"],
      ['adjusted_at', 'TEXT'],
    ]) {
      if (!installmentColumns.has(column)) db.exec(`ALTER TABLE ar_payment_plan_installments ADD COLUMN ${column} ${declaration};`);
    }
    const provisionColumns = new Set(db.prepare('PRAGMA table_info(ar_bad_debt_provisions)').all().map((column) => column.name));
    for (const [column, declaration] of [['journal_entry_id', 'INTEGER'], ['posted_at', 'TEXT']]) {
      if (!provisionColumns.has(column)) db.exec(`ALTER TABLE ar_bad_debt_provisions ADD COLUMN ${column} ${declaration};`);
    }
    const outboxColumns = new Set(db.prepare('PRAGMA table_info(ar_events_outbox)').all().map((column) => column.name));
    if (!outboxColumns.has('ledger_event_id')) db.exec('ALTER TABLE ar_events_outbox ADD COLUMN ledger_event_id INTEGER;');
        const applicationColumns = new Set(db.prepare('PRAGMA table_info(ar_receipt_applications)').all().map((column) => column.name));
    for (const [column, declaration] of [['gl_event_id', 'INTEGER'], ['journal_entry_id', 'INTEGER'], ['posted_at', 'TEXT']]) {
      if (!applicationColumns.has(column)) db.exec(`ALTER TABLE ar_receipt_applications ADD COLUMN ${column} ${declaration};`);
    }
    const creditExceptionRequestColumns = new Set(
      db.prepare('PRAGMA table_info(ar_credit_exception_requests)').all().map((column) => column.name)
    );
    if (!creditExceptionRequestColumns.has('policy_effective_from')) {
      db.exec("ALTER TABLE ar_credit_exception_requests ADD COLUMN policy_effective_from TEXT NOT NULL DEFAULT '';");
    }
    if (!creditExceptionRequestColumns.has('policy_effective_to')) {
      db.exec('ALTER TABLE ar_credit_exception_requests ADD COLUMN policy_effective_to TEXT;');
    }
    // Policy effective_to can be closed when a later version is scheduled.
    // The request must retain the exact effectivity reviewed by its maker.
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS ar_credit_exception_policy_effectivity_insert_guard
      BEFORE INSERT ON ar_credit_exception_requests
      WHEN EXISTS (
        SELECT 1 FROM ar_credit_limit_policies p
        WHERE p.id = NEW.policy_id AND p.ledger_id = NEW.ledger_id
          AND p.version = NEW.policy_version AND p.mode = 'APPROVAL_REQUIRED'
          AND p.effective_from <= substr(NEW.prepared_at, 1, 10)
          AND (p.effective_to IS NULL OR p.effective_to > substr(NEW.prepared_at, 1, 10))
      ) AND NOT EXISTS (
        SELECT 1 FROM ar_credit_limit_policies p
        WHERE p.id = NEW.policy_id AND p.ledger_id = NEW.ledger_id
          AND p.version = NEW.policy_version
          AND p.effective_from = NEW.policy_effective_from
          AND p.effective_to IS NEW.policy_effective_to
      )
      BEGIN
        SELECT RAISE(ABORT, 'Credit exception policy effectivity snapshot must match the active approval-required policy');
      END;
      CREATE TRIGGER IF NOT EXISTS ar_credit_exception_policy_effectivity_immutable
      BEFORE UPDATE OF policy_effective_from, policy_effective_to
      ON ar_credit_exception_requests
      BEGIN
        SELECT RAISE(ABORT, 'Credit exception policy effectivity snapshot is immutable');
      END;
    `);
  });
}

export function openReceivablesDatabase(dbPath = ':memory:') {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    // Multiple workers may open the same already-initialized Receivables DB
    // at once. Reissuing journal_mode=WAL is a schema-level write and can
    // return SQLITE_BUSY even when the database is already in WAL mode.
    withSqliteBusyRetry(() => {
      const journalMode = String(db.prepare('PRAGMA journal_mode').get()?.journal_mode || '').toLowerCase();
      if (journalMode !== 'wal') {
        try {
          db.exec('PRAGMA journal_mode = WAL;');
        } catch (error) {
          const retryMode = String(db.prepare('PRAGMA journal_mode').get()?.journal_mode || '').toLowerCase();
          if (retryMode !== 'wal') throw error;
        }
      }
    });
  }
  // Existing databases still pass through idempotent schema checks. Two
  // workers can collide on SQLite schema locks here even after WAL mode is
  // stable, so retry only transient BUSY/LOCKED failures around the complete
  // rolled-back schema transaction.
  withSqliteBusyRetry(() => ensureReceivablesSchema(db));
  return db;
}
