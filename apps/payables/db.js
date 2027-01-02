/**
 * Isolated SQLite Database for Entry.Payables (`apps/payables/db.js`).
 *
 * Implements Layer 3 / Wave 3 P2P schema from
 * `devdocs/plans/2026-12-10-entry_payables_module_specification.md`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function ensurePayablesSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS payables_suppliers (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id            TEXT NOT NULL DEFAULT 'default',
      supplier_code      TEXT NOT NULL,
      legal_name         TEXT NOT NULL,
      normalized_name    TEXT NOT NULL,
      tax_id_ref         TEXT NOT NULL DEFAULT '',
      tax_form_status    TEXT NOT NULL DEFAULT 'VERIFIED' CHECK (tax_form_status IN ('PENDING', 'VERIFIED', 'EXEMPT')),
      default_currency   TEXT NOT NULL DEFAULT 'AUD',
      discount_bps       INTEGER NOT NULL DEFAULT 0,
      discount_days      INTEGER NOT NULL DEFAULT 0,
      net_days           INTEGER NOT NULL DEFAULT 30,
      status             TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ON_HOLD', 'INACTIVE', 'BLOCKED')),
      created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (book_id, supplier_code)
    );

    CREATE TABLE IF NOT EXISTS payables_purchase_orders (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id            TEXT NOT NULL DEFAULT 'default',
      supplier_id        INTEGER NOT NULL REFERENCES payables_suppliers(id) ON DELETE RESTRICT,
      po_number          TEXT NOT NULL,
      order_type         TEXT NOT NULL DEFAULT 'STANDARD' CHECK (order_type IN ('STANDARD', 'BLANKET', 'SERVICE_SOW')),
      order_date         TEXT NOT NULL,
      currency           TEXT NOT NULL DEFAULT 'AUD',
      subtotal_cents     INTEGER NOT NULL DEFAULT 0,
      tax_cents          INTEGER NOT NULL DEFAULT 0,
      total_cents        INTEGER NOT NULL DEFAULT 0,
      status             TEXT NOT NULL DEFAULT 'ISSUED' CHECK (status IN ('DRAFT', 'APPROVED', 'ISSUED', 'PARTIALLY_RECEIVED', 'CLOSED', 'CANCELLED')),
      created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (book_id, po_number)
    );

    CREATE TABLE IF NOT EXISTS payables_receipts (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id            TEXT NOT NULL DEFAULT 'default',
      purchase_order_id  INTEGER NOT NULL REFERENCES payables_purchase_orders(id) ON DELETE CASCADE,
      supplier_id        INTEGER NOT NULL REFERENCES payables_suppliers(id) ON DELETE RESTRICT,
      receipt_number     TEXT NOT NULL,
      receipt_type       TEXT NOT NULL DEFAULT 'GOODS_RECEIPT' CHECK (receipt_type IN ('GOODS_RECEIPT', 'SERVICE_SIGN_OFF')),
      received_cents     INTEGER NOT NULL DEFAULT 0,
      received_by        TEXT NOT NULL DEFAULT 'receiver',
      inspection_status  TEXT NOT NULL DEFAULT 'PASSED' CHECK (inspection_status IN ('PASSED', 'PARTIAL_REJECT', 'HOLD')),
      received_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS payables_invoices (
      id                        INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id                   TEXT NOT NULL DEFAULT 'default',
      supplier_id               INTEGER NOT NULL REFERENCES payables_suppliers(id) ON DELETE RESTRICT,
      purchase_order_id         INTEGER REFERENCES payables_purchase_orders(id) ON DELETE SET NULL,
      invoice_number_raw        TEXT NOT NULL,
      invoice_number_normalized TEXT NOT NULL,
      invoice_date              TEXT NOT NULL,
      due_date                  TEXT NOT NULL,
      currency                  TEXT NOT NULL DEFAULT 'AUD',
      ledger_id                 INTEGER NOT NULL DEFAULT 1,
      subtotal_cents            INTEGER NOT NULL DEFAULT 0,
      tax_cents                 INTEGER NOT NULL DEFAULT 0,
      tax_treatment             TEXT NOT NULL DEFAULT 'NONE' CHECK (tax_treatment IN ('NONE', 'GST_FREE', 'TAX_EXCLUSIVE')),
      total_cents               INTEGER NOT NULL DEFAULT 0,
      match_status              TEXT NOT NULL DEFAULT 'UNMATCHED' CHECK (match_status IN ('UNMATCHED', 'MATCHED', 'EXCEPTION_HOLD', 'WAIVED')),
      approval_status           TEXT NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (approval_status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED')),
      posting_status            TEXT NOT NULL DEFAULT 'UNPOSTED' CHECK (posting_status IN ('UNPOSTED', 'POSTED', 'REVERSED')),
      journal_entry_id          INTEGER,
      books_event_id             INTEGER,
      created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (book_id, supplier_id, invoice_number_normalized)
    );

    CREATE TABLE IF NOT EXISTS payables_payment_batches (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id            TEXT NOT NULL DEFAULT 'default',
      batch_number       TEXT NOT NULL,
      payment_date       TEXT NOT NULL,
      payment_rail       TEXT NOT NULL DEFAULT 'ACH_EFT',
      is_off_cycle_rush  INTEGER NOT NULL DEFAULT 0 CHECK (is_off_cycle_rush IN (0, 1)),
      rush_reason        TEXT NOT NULL DEFAULT '',
      total_cents        INTEGER NOT NULL DEFAULT 0,
      ledger_id          INTEGER NOT NULL DEFAULT 1,
      currency           TEXT,
      status             TEXT NOT NULL DEFAULT 'DRAFT'
                           CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'HANDED_TO_TREASURY', 'SETTLED', 'RETURNED', 'VOIDED')),
      prepared_by        TEXT NOT NULL,
      approved_by        TEXT,
      created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS payables_payment_items (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id           INTEGER NOT NULL REFERENCES payables_payment_batches(id) ON DELETE RESTRICT,
      invoice_id         INTEGER NOT NULL REFERENCES payables_invoices(id) ON DELETE RESTRICT,
      supplier_id        INTEGER NOT NULL REFERENCES payables_suppliers(id) ON DELETE RESTRICT,
      ledger_id           INTEGER NOT NULL,
      currency            TEXT NOT NULL,
      amount_cents        INTEGER NOT NULL CHECK (amount_cents > 0),
      idempotency_key     TEXT NOT NULL UNIQUE,
      status              TEXT NOT NULL DEFAULT 'RESERVED' CHECK (status IN ('RESERVED', 'VOIDED', 'HANDED_TO_TREASURY', 'SETTLED', 'RETURNED')),
      created_by          TEXT NOT NULL,
      created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (batch_id, invoice_id)
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uq_payables_payment_items_active_invoice
      ON payables_payment_items(invoice_id) WHERE status NOT IN ('VOIDED', 'RETURNED');

    CREATE TABLE IF NOT EXISTS payables_payment_batch_events (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id           INTEGER NOT NULL REFERENCES payables_payment_batches(id) ON DELETE RESTRICT,
      event_type         TEXT NOT NULL CHECK (event_type IN ('BATCH_PREPARED', 'ITEM_ADDED', 'ITEM_VOIDED', 'SUBMITTED_FOR_APPROVAL', 'APPROVED', 'HANDED_TO_TREASURY', 'SETTLED', 'RETURNED', 'ALLOCATION_RELEASED', 'VOIDED')),
      actor_id           TEXT NOT NULL,
      reason             TEXT NOT NULL DEFAULT '',
      payload_json       TEXT NOT NULL DEFAULT '{}',
      created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS payables_treasury_handoffs (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key      TEXT NOT NULL UNIQUE,
      handoff_event_id     TEXT NOT NULL UNIQUE,
      batch_id             INTEGER NOT NULL REFERENCES payables_payment_batches(id) ON DELETE RESTRICT,
      payment_item_id      INTEGER NOT NULL UNIQUE REFERENCES payables_payment_items(id) ON DELETE RESTRICT,
      invoice_id           INTEGER NOT NULL REFERENCES payables_invoices(id) ON DELETE RESTRICT,
      supplier_id          INTEGER NOT NULL REFERENCES payables_suppliers(id) ON DELETE RESTRICT,
      entity_id            TEXT NOT NULL DEFAULT 'default',
      ledger_id            INTEGER NOT NULL DEFAULT 1,
      amount_cents         INTEGER NOT NULL CHECK (amount_cents > 0),
      currency             TEXT NOT NULL,
      payload_json         TEXT NOT NULL,
      payload_sha256       TEXT NOT NULL,
      trace_context_json   TEXT,
      status               TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'handed_off', 'failed', 'dead_letter')),
      attempts             INTEGER NOT NULL DEFAULT 0,
      next_retry_at        TEXT,
      last_error           TEXT NOT NULL DEFAULT '',
      treasury_payment_id  INTEGER,
      released_by          TEXT NOT NULL,
      handed_off_at        TEXT,
      created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS payables_payment_returns (
      id                             INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key                TEXT NOT NULL UNIQUE,
      payment_batch_id               INTEGER NOT NULL REFERENCES payables_payment_batches(id) ON DELETE RESTRICT,
      payment_item_id                INTEGER NOT NULL UNIQUE REFERENCES payables_payment_items(id) ON DELETE RESTRICT,
      invoice_id                     INTEGER NOT NULL REFERENCES payables_invoices(id) ON DELETE RESTRICT,
      supplier_id                    INTEGER NOT NULL REFERENCES payables_suppliers(id) ON DELETE RESTRICT,
      entity_id                      TEXT NOT NULL DEFAULT 'default',
      ledger_id                      INTEGER NOT NULL DEFAULT 1,
      amount_cents                   INTEGER NOT NULL CHECK (amount_cents > 0),
      currency                       TEXT NOT NULL,
      treasury_payment_id            INTEGER NOT NULL CHECK (treasury_payment_id > 0),
      treasury_return_transaction_id INTEGER NOT NULL CHECK (treasury_return_transaction_id > 0),
      books_return_event_id          INTEGER NOT NULL CHECK (books_return_event_id > 0),
      books_return_journal_entry_id  INTEGER NOT NULL CHECK (books_return_journal_entry_id > 0),
      books_return_register_id       INTEGER NOT NULL CHECK (books_return_register_id > 0),
      bank_value_date                TEXT NOT NULL,
      posting_date                   TEXT NOT NULL,
      return_evidence_sha256         TEXT NOT NULL,
      recorded_by                    TEXT NOT NULL,
      created_at                     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS payables_invoice_receipt_allocations (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id        INTEGER NOT NULL REFERENCES payables_invoices(id) ON DELETE RESTRICT,
      receipt_id        INTEGER NOT NULL REFERENCES payables_receipts(id) ON DELETE RESTRICT,
      purchase_order_id INTEGER NOT NULL REFERENCES payables_purchase_orders(id) ON DELETE RESTRICT,
      allocated_cents   INTEGER NOT NULL CHECK (allocated_cents > 0),
      status            TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'RELEASED')),
      created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (invoice_id, receipt_id)
    );

    CREATE TRIGGER IF NOT EXISTS trg_payables_receipts_po_ownership
    BEFORE INSERT ON payables_receipts
    WHEN NOT EXISTS (
      SELECT 1 FROM payables_purchase_orders po
      WHERE po.id = NEW.purchase_order_id
        AND po.supplier_id = NEW.supplier_id
        AND po.book_id = NEW.book_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'PAYABLES_RECEIPT_PO_OWNERSHIP_MISMATCH');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_payables_invoices_po_ownership
    BEFORE INSERT ON payables_invoices
    WHEN NEW.purchase_order_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM payables_purchase_orders po
      WHERE po.id = NEW.purchase_order_id
        AND po.supplier_id = NEW.supplier_id
        AND po.book_id = NEW.book_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'PAYABLES_INVOICE_PO_OWNERSHIP_MISMATCH');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_payables_receipt_alloc_no_overconsume
    BEFORE INSERT ON payables_invoice_receipt_allocations
    WHEN NEW.status = 'ACTIVE' AND (
      COALESCE((
        SELECT SUM(allocated_cents) FROM payables_invoice_receipt_allocations
        WHERE receipt_id = NEW.receipt_id AND status = 'ACTIVE'
      ), 0) + NEW.allocated_cents
      > COALESCE((SELECT received_cents FROM payables_receipts WHERE id = NEW.receipt_id), 0)
    )
    BEGIN
      SELECT RAISE(ABORT, 'PAYABLES_RECEIPT_OVER_ALLOCATED');
    END;

    CREATE TABLE IF NOT EXISTS payables_events_outbox (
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
      ledger_event_id  INTEGER,
      posted_at        TEXT,
      created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
  `);

  // Additive invoice-tax classification upgrade. Existing rows retain NONE;
  // historical tax treatment is never inferred from amounts or reconstructed.
  const invoiceTaxColumns = new Set(db.prepare('PRAGMA table_info(payables_invoices)').all().map((column) => column.name));
  if (!invoiceTaxColumns.has('ledger_id')) {
    db.exec('ALTER TABLE payables_invoices ADD COLUMN ledger_id INTEGER NOT NULL DEFAULT 1');
  }

  if (!invoiceTaxColumns.has('tax_treatment')) {
    db.exec("ALTER TABLE payables_invoices ADD COLUMN tax_treatment TEXT NOT NULL DEFAULT 'NONE' CHECK (tax_treatment IN ('NONE', 'GST_FREE', 'TAX_EXCLUSIVE'));");
  }

  // Additive provenance upgrades for databases created before Books event IDs
  // were retained on Payables invoices and outbox acknowledgements.
  const invoiceColumns = new Set(db.prepare('PRAGMA table_info(payables_invoices)').all().map((column) => column.name));
  if (!invoiceColumns.has('books_event_id')) {
    db.exec('ALTER TABLE payables_invoices ADD COLUMN books_event_id INTEGER');
  }

  const batchColumns = new Set(db.prepare('PRAGMA table_info(payables_payment_batches)').all().map((column) => column.name));
  if (!batchColumns.has('ledger_id')) {
    db.exec('ALTER TABLE payables_payment_batches ADD COLUMN ledger_id INTEGER NOT NULL DEFAULT 1');
  }
  if (!batchColumns.has('currency')) {
    db.exec('ALTER TABLE payables_payment_batches ADD COLUMN currency TEXT');
  }

  const outboxColumns = new Set(db.prepare('PRAGMA table_info(payables_events_outbox)').all().map((column) => column.name));
  if (!outboxColumns.has('ledger_event_id')) {
    db.exec('ALTER TABLE payables_events_outbox ADD COLUMN ledger_event_id INTEGER');
  }

  // Install payment-item triggers only after additive column upgrades. This is
  // required for older databases whose batch table predates ledger_id/currency.
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_payables_payment_items_total_insert
    AFTER INSERT ON payables_payment_items
    BEGIN
      UPDATE payables_payment_batches
      SET total_cents = (
        SELECT COALESCE(SUM(amount_cents), 0) FROM payables_payment_items
        WHERE batch_id = NEW.batch_id AND status != 'VOIDED'
      )
      WHERE id = NEW.batch_id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_payables_payment_items_total_update
    AFTER UPDATE OF amount_cents, status ON payables_payment_items
    BEGIN
      UPDATE payables_payment_batches
      SET total_cents = (
        SELECT COALESCE(SUM(amount_cents), 0) FROM payables_payment_items
        WHERE batch_id = NEW.batch_id AND status != 'VOIDED'
      )
      WHERE id = NEW.batch_id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_payables_payment_items_total_delete
    AFTER DELETE ON payables_payment_items
    BEGIN
      UPDATE payables_payment_batches
      SET total_cents = (
        SELECT COALESCE(SUM(amount_cents), 0) FROM payables_payment_items
        WHERE batch_id = OLD.batch_id AND status != 'VOIDED'
      )
      WHERE id = OLD.batch_id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_payables_payment_items_identity_immutable
    BEFORE UPDATE OF batch_id, invoice_id, supplier_id, ledger_id, currency, amount_cents, idempotency_key, created_by
    ON payables_payment_items
    BEGIN
      SELECT RAISE(ABORT, 'PAYABLES_PAYMENT_ITEM_IMMUTABLE');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_payables_payment_items_no_delete
    BEFORE DELETE ON payables_payment_items
    BEGIN
      SELECT RAISE(ABORT, 'PAYABLES_PAYMENT_ITEM_APPEND_ONLY');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_payables_payment_items_status_transition
    BEFORE UPDATE OF status ON payables_payment_items
    WHEN NOT (
      (OLD.status = 'RESERVED' AND NEW.status IN ('VOIDED', 'HANDED_TO_TREASURY')) OR
      (OLD.status = 'HANDED_TO_TREASURY' AND NEW.status = 'SETTLED') OR
      (OLD.status = 'SETTLED' AND NEW.status = 'RETURNED')
    )
    BEGIN
      SELECT RAISE(ABORT, 'PAYABLES_PAYMENT_ITEM_INVALID_STATE_TRANSITION');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_payables_payment_batch_events_append_only_update
    BEFORE UPDATE ON payables_payment_batch_events
    BEGIN
      SELECT RAISE(ABORT, 'PAYABLES_PAYMENT_BATCH_EVENT_APPEND_ONLY');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_payables_payment_batch_events_append_only_delete
    BEFORE DELETE ON payables_payment_batch_events
    BEGIN
      SELECT RAISE(ABORT, 'PAYABLES_PAYMENT_BATCH_EVENT_APPEND_ONLY');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_payables_payment_batches_initial_total_zero
    BEFORE INSERT ON payables_payment_batches
    WHEN NEW.total_cents != 0
    BEGIN
      SELECT RAISE(ABORT, 'PAYABLES_PAYMENT_BATCH_TOTAL_DERIVED');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_payables_payment_batches_currency_set_once
    BEFORE UPDATE OF currency ON payables_payment_batches
    WHEN NOT (
      OLD.currency IS NULL AND NEW.currency IS NOT NULL AND OLD.status = 'DRAFT' AND
      (SELECT COUNT(*) FROM payables_payment_items
       WHERE batch_id = OLD.id AND status != 'VOIDED') = 1
    )
    BEGIN
      SELECT RAISE(ABORT, 'PAYABLES_PAYMENT_BATCH_CURRENCY_IMMUTABLE');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_payables_payment_batches_total_derived
    BEFORE UPDATE OF total_cents ON payables_payment_batches
    WHEN NEW.total_cents != (
      SELECT COALESCE(SUM(amount_cents), 0) FROM payables_payment_items
      WHERE batch_id = OLD.id AND status != 'VOIDED'
    )
    BEGIN
      SELECT RAISE(ABORT, 'PAYABLES_PAYMENT_BATCH_TOTAL_DERIVED');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_payables_payment_batches_identity_immutable
    BEFORE UPDATE OF book_id, batch_number, payment_date, payment_rail, is_off_cycle_rush,
                     rush_reason, ledger_id, prepared_by
    ON payables_payment_batches
    BEGIN
      SELECT RAISE(ABORT, 'PAYABLES_PAYMENT_BATCH_IDENTITY_IMMUTABLE');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_payables_payment_batches_status_transition
    BEFORE UPDATE OF status ON payables_payment_batches
    WHEN NOT (
      (OLD.status = 'DRAFT' AND NEW.status IN ('PENDING_APPROVAL', 'VOIDED')) OR
      (OLD.status = 'PENDING_APPROVAL' AND NEW.status IN ('APPROVED', 'VOIDED')) OR
      (OLD.status = 'APPROVED' AND NEW.status IN ('HANDED_TO_TREASURY', 'VOIDED')) OR
      (OLD.status = 'HANDED_TO_TREASURY' AND NEW.status = 'SETTLED') OR
      (OLD.status = 'SETTLED' AND NEW.status = 'RETURNED')
    )
    BEGIN
      SELECT RAISE(ABORT, 'PAYABLES_PAYMENT_BATCH_INVALID_STATE_TRANSITION');
    END;

    CREATE TABLE IF NOT EXISTS payables_capital_purchase_outbox (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key       TEXT NOT NULL UNIQUE,
      event_type            TEXT NOT NULL CHECK (event_type IN ('PAYABLES_CAPITAL_PURCHASE_REQUESTED', 'PAYABLES_CAPITAL_PURCHASE_REVERSED')),
      invoice_id            INTEGER NOT NULL REFERENCES payables_invoices(id) ON DELETE RESTRICT,
      invoice_line_ref      TEXT NOT NULL,
      supplier_id           INTEGER NOT NULL REFERENCES payables_suppliers(id) ON DELETE RESTRICT,
      entity_id             TEXT NOT NULL DEFAULT 'default',
      ledger_id             INTEGER NOT NULL DEFAULT 1,
      effective_date        TEXT NOT NULL,
      currency              TEXT NOT NULL DEFAULT 'AUD',
      net_amount_cents      INTEGER NOT NULL DEFAULT 0,
      tax_cents             INTEGER NOT NULL DEFAULT 0,
      tax_treatment         TEXT NOT NULL DEFAULT 'NONE',
      asset_class           TEXT NOT NULL DEFAULT 'EQUIPMENT',
      allocation_mode       TEXT NOT NULL DEFAULT 'SINGLE_ASSET',
      payload_json          TEXT NOT NULL,
      trace_context_json    TEXT,
      status                TEXT NOT NULL DEFAULT 'pending'
                              CHECK (status IN ('pending', 'acknowledged', 'rejected', 'failed', 'reversed')),
      attempts              INTEGER NOT NULL DEFAULT 0,
      last_error            TEXT NOT NULL DEFAULT '',
      assets_request_id     INTEGER,
      assets_asset_ids_json TEXT NOT NULL DEFAULT '[]',
      acknowledged_at       TEXT,
      created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_payables_capex_outbox_invoice
      ON payables_capital_purchase_outbox(invoice_id, invoice_line_ref);

    CREATE TABLE IF NOT EXISTS payables_stock_receipt_links (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key       TEXT NOT NULL UNIQUE,
      event_type            TEXT NOT NULL CHECK (event_type IN ('STOCK_GOODS_RECEIPT_CONFIRMED', 'STOCK_GOODS_RECEIPT_RETURNED')),
      receipt_id            INTEGER REFERENCES payables_receipts(id) ON DELETE RESTRICT,
      purchase_order_id     INTEGER NOT NULL REFERENCES payables_purchase_orders(id) ON DELETE RESTRICT,
      supplier_id           INTEGER NOT NULL REFERENCES payables_suppliers(id) ON DELETE RESTRICT,
      book_id               TEXT NOT NULL DEFAULT 'default',
      entity_id             TEXT NOT NULL DEFAULT 'default',
      ledger_id             INTEGER NOT NULL DEFAULT 1,
      stock_movement_id     INTEGER NOT NULL,
      sku                   TEXT NOT NULL,
      accepted_quantity     REAL NOT NULL DEFAULT 0,
      rejected_quantity     REAL NOT NULL DEFAULT 0,
      uom                   TEXT NOT NULL DEFAULT 'EA',
      warehouse_code        TEXT NOT NULL DEFAULT 'MAIN',
      unit_cost_cents       INTEGER NOT NULL DEFAULT 0,
      landed_cost_cents     INTEGER NOT NULL DEFAULT 0,
      confirmed_value_cents INTEGER NOT NULL DEFAULT 0,
      inspection_status     TEXT NOT NULL DEFAULT 'PASSED',
      effective_date        TEXT NOT NULL,
      payload_sha256        TEXT NOT NULL,
      created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (stock_movement_id, event_type)
    );
    CREATE INDEX IF NOT EXISTS idx_payables_stock_receipt_links_po
      ON payables_stock_receipt_links(purchase_order_id, supplier_id, book_id);
    CREATE TRIGGER IF NOT EXISTS trg_payables_stock_receipt_links_no_delete
    BEFORE DELETE ON payables_stock_receipt_links
    BEGIN
      SELECT RAISE(ABORT, 'Payables-Stock receipt links are append-only.');
    END;
    CREATE TABLE IF NOT EXISTS payables_supplier_bank_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_id INTEGER NOT NULL REFERENCES payables_suppliers(id) ON DELETE RESTRICT,
      action TEXT NOT NULL CHECK (action IN ('CREATED', 'UPDATED', 'VERIFIED', 'REJECTED')),
      bank_bsb TEXT NOT NULL DEFAULT '',
      bank_account_last4 TEXT NOT NULL DEFAULT '',
      bank_account_hash TEXT NOT NULL DEFAULT '',
      bank_detail_status TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE TABLE IF NOT EXISTS payables_purchase_order_amendments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_order_id INTEGER NOT NULL REFERENCES payables_purchase_orders(id) ON DELETE RESTRICT,
      event_type TEXT NOT NULL CHECK (event_type IN ('AMENDED', 'CANCELLED', 'CLOSED')),
      old_total_cents INTEGER NOT NULL,
      new_total_cents INTEGER NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      changed_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE TABLE IF NOT EXISTS payables_invoice_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL REFERENCES payables_invoices(id) ON DELETE RESTRICT,
      event_type TEXT NOT NULL CHECK (event_type IN ('CAPTURED', 'EXCEPTION_WAIVED')),
      actor_id TEXT NOT NULL DEFAULT 'system',
      reason TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE TABLE IF NOT EXISTS payables_invoice_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL REFERENCES payables_invoices(id) ON DELETE RESTRICT,
      line_no INTEGER NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
      is_abnormal_rework INTEGER NOT NULL DEFAULT 0 CHECK (is_abnormal_rework IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (invoice_id, line_no)
    );
    CREATE TABLE IF NOT EXISTS payables_project_cost_allocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL UNIQUE,
      allocation_kind TEXT NOT NULL DEFAULT 'COST' CHECK (allocation_kind IN ('COST', 'REVERSAL')),
      reverses_allocation_id INTEGER REFERENCES payables_project_cost_allocations(id) ON DELETE RESTRICT,
      invoice_id INTEGER NOT NULL REFERENCES payables_invoices(id) ON DELETE RESTRICT,
      invoice_line_id INTEGER NOT NULL REFERENCES payables_invoice_lines(id) ON DELETE RESTRICT,
      project_id INTEGER NOT NULL,
      wbs_element_id INTEGER NOT NULL,
      entity_id TEXT NOT NULL DEFAULT 'default',
      ledger_id INTEGER NOT NULL DEFAULT 1,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency TEXT NOT NULL DEFAULT 'AUD',
      tax_treatment TEXT NOT NULL DEFAULT 'NONE',
      effective_date TEXT NOT NULL,
      is_abnormal_rework INTEGER NOT NULL DEFAULT 0 CHECK (is_abnormal_rework IN (0, 1)),
      description TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
      project_cost_entry_id INTEGER,
      project_cost_outbox_event_id INTEGER,
      reversal_project_cost_entry_id INTEGER,
      reversal_project_outbox_event_id INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      delivered_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_payables_project_cost_alloc_unique
      ON payables_project_cost_allocations(invoice_line_id, project_id, wbs_element_id)
      WHERE allocation_kind = 'COST';
  `);
  const supplierCols = new Set(db.prepare('PRAGMA table_info(payables_suppliers)').all().map((column) => column.name));
  const supplierMigrations = [
    ['bank_bsb', "TEXT NOT NULL DEFAULT ''"],
    ['bank_account_number', "TEXT NOT NULL DEFAULT ''"],
    ['bank_account_name', "TEXT NOT NULL DEFAULT ''"],
    ['bank_detail_status', "TEXT NOT NULL DEFAULT 'UNVERIFIED'"],
    ['bank_details_updated_by', "TEXT NOT NULL DEFAULT ''"],
    ['bank_verified_by', 'TEXT'],
    ['bank_verified_at', 'TEXT'],
  ];
  for (const [column, definition] of supplierMigrations) {
    if (!supplierCols.has(column)) db.exec(`ALTER TABLE payables_suppliers ADD COLUMN ${column} ${definition}`);
  }
  const invoiceCols = new Set(db.prepare('PRAGMA table_info(payables_invoices)').all().map((column) => column.name));
  const invoiceMigrations = [
    ['captured_by', "TEXT NOT NULL DEFAULT ''"],
    ['waived_by', 'TEXT'],
    ['waived_at', 'TEXT'],
    ['waiver_reason', "TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [column, definition] of invoiceMigrations) {
    if (!invoiceCols.has(column)) db.exec(`ALTER TABLE payables_invoices ADD COLUMN ${column} ${definition}`);
  }
  for (const tableName of ['payables_treasury_handoffs', 'payables_capital_purchase_outbox']) {
    const cols = new Set(db.prepare(`PRAGMA table_info(${tableName})`).all().map((column) => column.name));
    if (!cols.has('trace_context_json')) db.exec(`ALTER TABLE ${tableName} ADD COLUMN trace_context_json TEXT`);
  }
}

export function openPayablesDatabase(dbPath = ':memory:') {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  ensurePayablesSchema(db);
  return db;
}
