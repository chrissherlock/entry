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
      status             TEXT NOT NULL DEFAULT 'PENDING_APPROVAL'
                           CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'HANDED_TO_TREASURY', 'SETTLED', 'VOIDED')),
      prepared_by        TEXT NOT NULL,
      approved_by        TEXT,
      created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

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
  if (!invoiceTaxColumns.has('tax_treatment')) {
    db.exec("ALTER TABLE payables_invoices ADD COLUMN tax_treatment TEXT NOT NULL DEFAULT 'NONE' CHECK (tax_treatment IN ('NONE', 'GST_FREE', 'TAX_EXCLUSIVE'));");
  }

  // Additive provenance upgrades for databases created before Books event IDs
  // were retained on Payables invoices and outbox acknowledgements.
  const invoiceColumns = new Set(db.prepare('PRAGMA table_info(payables_invoices)').all().map((column) => column.name));
  if (!invoiceColumns.has('books_event_id')) {
    db.exec('ALTER TABLE payables_invoices ADD COLUMN books_event_id INTEGER');
  }

  const outboxColumns = new Set(db.prepare('PRAGMA table_info(payables_events_outbox)').all().map((column) => column.name));
  if (!outboxColumns.has('ledger_event_id')) {
    db.exec('ALTER TABLE payables_events_outbox ADD COLUMN ledger_event_id INTEGER');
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
