/**
 * Isolated tenant database for Entry.Receivables.
 *
 * Operational receivables facts live here; Entry.Books remains the only
 * authoritative general ledger. Monetary values are integer minor units.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function ensureReceivablesSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ar_customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id TEXT NOT NULL DEFAULT 'default',
      external_party_id TEXT NOT NULL DEFAULT '',
      parent_customer_id INTEGER REFERENCES ar_customers(id) ON DELETE RESTRICT,
      customer_code TEXT NOT NULL,
      legal_name TEXT NOT NULL,
      normalized_name TEXT NOT NULL,
      tax_id_ref TEXT NOT NULL DEFAULT '',
      billing_address_json TEXT NOT NULL DEFAULT '{}',
      shipping_address_json TEXT NOT NULL DEFAULT '{}',
      payment_terms_days INTEGER NOT NULL DEFAULT 30 CHECK (payment_terms_days BETWEEN 0 AND 3650),
      requires_po_number INTEGER NOT NULL DEFAULT 0 CHECK (requires_po_number IN (0, 1)),
      discount_bps INTEGER NOT NULL DEFAULT 0 CHECK (discount_bps BETWEEN 0 AND 9999),
      discount_days INTEGER NOT NULL DEFAULT 0 CHECK (discount_days BETWEEN 0 AND 3650),
      credit_limit_cents INTEGER NOT NULL DEFAULT 0 CHECK (credit_limit_cents >= 0),
      credit_review_due_date TEXT,
      risk_class TEXT NOT NULL DEFAULT 'STANDARD' CHECK (risk_class IN ('LOW', 'STANDARD', 'ELEVATED', 'HIGH', 'RESTRICTED')),
      credit_score INTEGER,
      credit_hold_flag INTEGER NOT NULL DEFAULT 0 CHECK (credit_hold_flag IN (0, 1)),
      hold_reason TEXT NOT NULL DEFAULT '',
      segment TEXT NOT NULL DEFAULT 'B' CHECK (segment IN ('A', 'B', 'C', 'D')),
      currency TEXT NOT NULL DEFAULT 'AUD',
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ON_HOLD', 'INACTIVE', 'BLOCKED')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (book_id, customer_code)
    );

    CREATE INDEX IF NOT EXISTS idx_ar_customers_parent ON ar_customers(book_id, parent_customer_id);
    CREATE INDEX IF NOT EXISTS idx_ar_customers_tax_id ON ar_customers(book_id, tax_id_ref);

    CREATE TABLE IF NOT EXISTS ar_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id TEXT NOT NULL DEFAULT 'default',
      customer_id INTEGER NOT NULL REFERENCES ar_customers(id) ON DELETE RESTRICT,
      invoice_number TEXT NOT NULL,
      invoice_number_normalized TEXT NOT NULL,
      invoice_type TEXT NOT NULL DEFAULT 'INVOICE' CHECK (invoice_type IN ('INVOICE', 'CREDIT_MEMO', 'DEBIT_MEMO')),
      receivable_type TEXT NOT NULL DEFAULT 'TRADE' CHECK (receivable_type IN ('TRADE', 'OTHER')),
      related_invoice_id INTEGER REFERENCES ar_invoices(id) ON DELETE RESTRICT,
      issue_date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      discount_due_date TEXT,
      currency TEXT NOT NULL DEFAULT 'AUD',
      subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
      tax_cents INTEGER NOT NULL CHECK (tax_cents >= 0),
      total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
      balance_cents INTEGER NOT NULL CHECK (balance_cents >= 0),
      status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PENDING_POSTING', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID', 'REVERSED')),
      po_number TEXT NOT NULL DEFAULT '',
      reason_code TEXT NOT NULL DEFAULT '',
      is_error_credit_memo INTEGER NOT NULL DEFAULT 0 CHECK (is_error_credit_memo IN (0, 1)),
      is_disputed INTEGER NOT NULL DEFAULT 0 CHECK (is_disputed IN (0, 1)),
      gl_event_id INTEGER,
      created_by TEXT NOT NULL DEFAULT '',
      issued_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (book_id, invoice_number_normalized)
    );

    CREATE INDEX IF NOT EXISTS idx_ar_invoices_customer_status ON ar_invoices(book_id, customer_id, status);
    CREATE INDEX IF NOT EXISTS idx_ar_invoices_due_date ON ar_invoices(book_id, due_date, status);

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
      tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
      revenue_account_id INTEGER,
      UNIQUE (invoice_id, line_number)
    );

    CREATE TABLE IF NOT EXISTS ar_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id TEXT NOT NULL DEFAULT 'default',
      customer_id INTEGER NOT NULL REFERENCES ar_customers(id) ON DELETE RESTRICT,
      receipt_number TEXT NOT NULL,
      receipt_date TEXT NOT NULL,
      method TEXT NOT NULL CHECK (method IN ('ACH', 'EFT', 'CHECK', 'CARD', 'WIRE', 'CASH', 'DIRECT_DEBIT')),
      reference TEXT NOT NULL DEFAULT '',
      total_cents INTEGER NOT NULL CHECK (total_cents > 0),
      unapplied_cents INTEGER NOT NULL CHECK (unapplied_cents >= 0),
      status TEXT NOT NULL DEFAULT 'UNAPPLIED' CHECK (status IN ('PENDING_POSTING', 'UNAPPLIED', 'PARTIALLY_APPLIED', 'APPLIED', 'REVERSED')),
      gl_event_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (book_id, receipt_number)
    );

    CREATE TABLE IF NOT EXISTS ar_receipt_applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_id INTEGER NOT NULL REFERENCES ar_receipts(id) ON DELETE RESTRICT,
      invoice_id INTEGER NOT NULL REFERENCES ar_invoices(id) ON DELETE RESTRICT,
      applied_cents INTEGER NOT NULL CHECK (applied_cents > 0),
      discount_taken_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_taken_cents >= 0),
      write_off_cents INTEGER NOT NULL DEFAULT 0 CHECK (write_off_cents >= 0),
      payment_plan_installment_id INTEGER REFERENCES ar_payment_plan_installments(id) ON DELETE RESTRICT,
      posting_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (posting_status IN ('PENDING', 'POSTED', 'REVERSED', 'FAILED')),
      idempotency_key TEXT NOT NULL UNIQUE,
      applied_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      reversed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS ar_disputes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id TEXT NOT NULL DEFAULT 'default',
      customer_id INTEGER NOT NULL REFERENCES ar_customers(id) ON DELETE RESTRICT,
      invoice_id INTEGER REFERENCES ar_invoices(id) ON DELETE RESTRICT,
      receipt_id INTEGER REFERENCES ar_receipts(id) ON DELETE RESTRICT,
      dispute_type TEXT NOT NULL CHECK (dispute_type IN ('DISPUTE', 'DEDUCTION')),
      reason_code TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      assigned_dept TEXT NOT NULL DEFAULT 'AR',
      sla_due_date TEXT,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_REVIEW', 'RESOLVED', 'CLOSED')),
      resolution_type TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS ar_legacy_migration_map (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_type TEXT NOT NULL,
      source_id INTEGER NOT NULL,
      target_id INTEGER NOT NULL,
      migrated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE(source_type, source_id)
    );

    CREATE TABLE IF NOT EXISTS ar_customer_credit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES ar_customers(id) ON DELETE RESTRICT,
      event_type TEXT NOT NULL,
      previous_value_json TEXT NOT NULL DEFAULT '{}',
      new_value_json TEXT NOT NULL DEFAULT '{}',
      reason TEXT NOT NULL,
      actor_id TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS ar_security_instruments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES ar_customers(id) ON DELETE RESTRICT,
      instrument_type TEXT NOT NULL CHECK (instrument_type IN ('DEPOSIT', 'GUARANTEE', 'LETTER_OF_CREDIT', 'SECURITY_INTEREST', 'CREDIT_INSURANCE')),
      reference TEXT NOT NULL DEFAULT '',
      provider TEXT NOT NULL DEFAULT '',
      amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (amount_cents >= 0),
      effective_date TEXT,
      expiry_date TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'EXPIRED', 'RELEASED')),
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS ar_collection_activities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES ar_customers(id) ON DELETE RESTRICT,
      invoice_id INTEGER REFERENCES ar_invoices(id) ON DELETE RESTRICT,
      activity_type TEXT NOT NULL CHECK (activity_type IN ('CALL', 'EMAIL', 'DUNNING', 'VISIT', 'PROMISE', 'NOTE', 'BANKRUPTCY')),
      notes TEXT NOT NULL DEFAULT '',
      promise_amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (promise_amount_cents >= 0),
      promise_date TEXT,
      next_action_date TEXT,
      actor_id TEXT NOT NULL DEFAULT '',
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_ar_collection_queue ON ar_collection_activities(next_action_date, completed_at);

    CREATE TABLE IF NOT EXISTS ar_payment_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES ar_customers(id) ON DELETE RESTRICT,
      total_cents INTEGER NOT NULL CHECK (total_cents > 0),
      status TEXT NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED', 'APPROVED', 'ACTIVE', 'COMPLETED', 'DEFAULTED', 'CANCELLED')),
      proposed_by TEXT NOT NULL DEFAULT '',
      approved_by TEXT NOT NULL DEFAULT '',
      approval_reason TEXT NOT NULL DEFAULT '',
      start_date TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE TABLE IF NOT EXISTS ar_payment_plan_installments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_id INTEGER NOT NULL REFERENCES ar_payment_plans(id) ON DELETE RESTRICT,
      due_date TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      paid_cents INTEGER NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
      status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED', 'PARTIAL', 'PAID', 'MISSED'))
    );

    CREATE TABLE IF NOT EXISTS ar_dunning_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      segment TEXT NOT NULL CHECK (segment IN ('A', 'B', 'C', 'D')),
      days_past_due INTEGER NOT NULL CHECK (days_past_due >= 0),
      channel TEXT NOT NULL CHECK (channel IN ('EMAIL', 'LETTER', 'CALL', 'TASK')),
      template_key TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
      UNIQUE(segment, days_past_due, channel)
    );
    CREATE TABLE IF NOT EXISTS ar_dunning_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES ar_customers(id) ON DELETE RESTRICT,
      invoice_id INTEGER NOT NULL REFERENCES ar_invoices(id) ON DELETE RESTRICT,
      rule_id INTEGER REFERENCES ar_dunning_rules(id) ON DELETE RESTRICT,
      channel TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'SENT', 'FAILED', 'CANCELLED')),
      sent_at TEXT,
      error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_ar_dunning_invoice_rule ON ar_dunning_events(invoice_id, rule_id);
    INSERT OR IGNORE INTO ar_dunning_rules (segment, days_past_due, channel, template_key, enabled) VALUES
      ('A', 5, 'CALL', 'A_PRE_DUE_FOLLOWUP', 1),
      ('A', 15, 'CALL', 'A_PAST_DUE_15', 1),
      ('B', 7, 'EMAIL', 'B_PAST_DUE_7', 1),
      ('B', 30, 'CALL', 'B_PAST_DUE_30', 1),
      ('C', 5, 'EMAIL', 'C_PAST_DUE_5', 1),
      ('C', 15, 'LETTER', 'C_PAST_DUE_15', 1),
      ('C', 30, 'EMAIL', 'C_PAST_DUE_30', 1);

    CREATE TABLE IF NOT EXISTS ar_bad_debt_provisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id TEXT NOT NULL DEFAULT 'default',
      period TEXT NOT NULL,
      risk_class TEXT NOT NULL,
      customer_id INTEGER REFERENCES ar_customers(id) ON DELETE RESTRICT,
      reserve_cents INTEGER NOT NULL CHECK (reserve_cents >= 0),
      basis_cents INTEGER NOT NULL CHECK (basis_cents >= 0),
      loss_rate_bps INTEGER NOT NULL CHECK (loss_rate_bps BETWEEN 0 AND 10000),
      status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PENDING_POSTING', 'POSTED', 'REVERSED')),
      gl_event_id INTEGER,
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE(book_id, period, risk_class, customer_id)
    );

    CREATE TABLE IF NOT EXISTS ar_invoice_delivery (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL REFERENCES ar_invoices(id) ON DELETE RESTRICT,
      channel TEXT NOT NULL CHECK (channel IN ('EMAIL', 'EINVOICE', 'PORTAL', 'PDF')),
      recipient TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'SENT', 'DELIVERED', 'FAILED')),
      provider_reference TEXT NOT NULL DEFAULT '',
      sent_at TEXT,
      delivered_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS ar_dispute_attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dispute_id INTEGER NOT NULL REFERENCES ar_disputes(id) ON DELETE RESTRICT,
      document_ref TEXT NOT NULL,
      file_name TEXT NOT NULL DEFAULT '',
      content_type TEXT NOT NULL DEFAULT '',
      uploaded_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS ar_writeoff_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id TEXT NOT NULL DEFAULT 'default',
      invoice_id INTEGER NOT NULL REFERENCES ar_invoices(id) ON DELETE RESTRICT,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED', 'APPROVED', 'PENDING_POSTING', 'POSTED', 'REJECTED')),
      requested_by TEXT NOT NULL DEFAULT '',
      approved_by TEXT NOT NULL DEFAULT '',
      approval_reason TEXT NOT NULL DEFAULT '',
      gl_event_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS ar_subledger_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id TEXT NOT NULL DEFAULT 'default',
      event_idempotency_key TEXT NOT NULL UNIQUE,
      movement_type TEXT NOT NULL,
      event_date TEXT NOT NULL,
      customer_id INTEGER NOT NULL REFERENCES ar_customers(id) ON DELETE RESTRICT,
      invoice_id INTEGER REFERENCES ar_invoices(id) ON DELETE RESTRICT,
      amount_cents INTEGER NOT NULL,
      is_credit_sale INTEGER NOT NULL DEFAULT 0 CHECK (is_credit_sale IN (0, 1)),
      is_error_credit_memo INTEGER NOT NULL DEFAULT 0 CHECK (is_error_credit_memo IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_ar_movements_date ON ar_subledger_movements(book_id, event_date, movement_type);

    CREATE TABLE IF NOT EXISTS ar_unbilled_receivables (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES ar_customers(id) ON DELETE RESTRICT,
      source_reference TEXT NOT NULL,
      description TEXT NOT NULL,
      delivered_date TEXT NOT NULL,
      expected_invoice_date TEXT,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      status TEXT NOT NULL DEFAULT 'UNBILLED' CHECK (status IN ('UNBILLED', 'INVOICED', 'CANCELLED')),
      invoice_id INTEGER REFERENCES ar_invoices(id) ON DELETE RESTRICT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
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
      next_retry_at TEXT,
      last_error TEXT NOT NULL DEFAULT '',
      journal_entry_id INTEGER,
      posted_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_ar_outbox_status ON ar_events_outbox(status, next_retry_at, id);
  `);
}

export function openReceivablesDatabase(dbPath = ':memory:') {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  ensureReceivablesSchema(db);
  return db;
}
