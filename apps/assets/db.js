/**
 * Isolated SQLite Database for Entry.Assets (`apps/assets/db.js`).
 *
 * Dedicated Fixed Asset Register subledger from the Horizontal Module Expansion
 * Plan V2 (`devdocs/plans/2026-12-10-entry_erp_horizontal_module_expansion_plan_v2.md`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function ensureAssetsSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS fixed_assets (
      id                           INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id                      TEXT NOT NULL DEFAULT 'default',
      asset_code                   TEXT NOT NULL,
      name                         TEXT NOT NULL,
      asset_class                  TEXT NOT NULL DEFAULT 'EQUIPMENT',
      acquisition_date             TEXT NOT NULL,
      cost_cents                   INTEGER NOT NULL CHECK (cost_cents > 0),
      residual_value_cents         INTEGER NOT NULL DEFAULT 0,
      useful_life_months           INTEGER NOT NULL CHECK (useful_life_months > 0),
      depreciation_method          TEXT NOT NULL DEFAULT 'STRAIGHT_LINE'
                                     CHECK (depreciation_method IN ('STRAIGHT_LINE', 'DIMINISHING_VALUE')),
      accumulated_depreciation_cents INTEGER NOT NULL DEFAULT 0,
      accumulated_impairment_cents  INTEGER NOT NULL DEFAULT 0,
      ledger_id                    INTEGER NOT NULL DEFAULT 1,
      source_project_id            INTEGER,
      source_system                TEXT,
      source_record_id             TEXT,
      source_version               INTEGER,
      source_event_id              TEXT,
      depreciation_basis_cents     INTEGER,
      status                       TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISPOSED', 'WRITTEN_OFF')),
      disposed_date                TEXT,
      disposal_proceeds_cents      INTEGER,
      disposal_gain_loss_cents     INTEGER,
      created_at                   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (book_id, asset_code)
    );

    CREATE TABLE IF NOT EXISTS asset_depreciation_runs (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id           INTEGER NOT NULL REFERENCES fixed_assets(id) ON DELETE CASCADE,
      period_date        TEXT NOT NULL,
      depreciation_cents INTEGER NOT NULL,
      closing_nbv_cents  INTEGER NOT NULL,
      created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_asset_depreciation_runs_asset_period
      ON asset_depreciation_runs(asset_id, period_date);

    CREATE TABLE IF NOT EXISTS asset_events_outbox (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key  TEXT NOT NULL UNIQUE,
      request_id       TEXT NOT NULL DEFAULT '',
      event_type       TEXT NOT NULL,
      asset_id         INTEGER NOT NULL,
      entity_id        TEXT NOT NULL DEFAULT 'default',
      ledger_id        INTEGER NOT NULL DEFAULT 1,
      effective_date   TEXT NOT NULL,
      external_ref     TEXT NOT NULL DEFAULT '',
      description      TEXT NOT NULL DEFAULT '',
      payload_json     TEXT NOT NULL,
      status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'posted', 'failed', 'dead_letter')),
      attempts         INTEGER NOT NULL DEFAULT 0,
      last_error       TEXT NOT NULL DEFAULT '',
      journal_entry_id INTEGER,
      posted_at        TEXT,
      created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS asset_acquisition_requests (
      id                         INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key            TEXT NOT NULL UNIQUE,
      source_system              TEXT NOT NULL DEFAULT 'entry.books.ap',
      source_invoice_id          INTEGER NOT NULL,
      source_invoice_line_id     TEXT NOT NULL,
      supplier_id                INTEGER NOT NULL,
      supplier_name              TEXT NOT NULL DEFAULT '',
      invoice_number             TEXT NOT NULL DEFAULT '',
      entity_id                  TEXT NOT NULL DEFAULT 'default',
      ledger_id                  INTEGER NOT NULL DEFAULT 1,
      effective_date             TEXT NOT NULL,
      currency                   TEXT NOT NULL DEFAULT 'AUD',
      net_amount_cents           INTEGER NOT NULL CHECK (net_amount_cents > 0),
      tax_cents                  INTEGER NOT NULL DEFAULT 0,
      tax_treatment              TEXT NOT NULL DEFAULT 'NONE',
      asset_class                TEXT NOT NULL DEFAULT 'EQUIPMENT',
      allocation_mode            TEXT NOT NULL DEFAULT 'SINGLE_ASSET'
                                   CHECK (allocation_mode IN ('SINGLE_ASSET', 'SPLIT_ASSETS', 'APPEND_TO_ASSET')),
      payload_json               TEXT NOT NULL,
      initiating_provenance_json TEXT NOT NULL DEFAULT '{}',
      status                     TEXT NOT NULL DEFAULT 'PENDING_REVIEW'
                                   CHECK (status IN ('PENDING_REVIEW', 'CAPITALIZED', 'REJECTED', 'REVERSED')),
      rejection_reason           TEXT NOT NULL DEFAULT '',
      asset_ids_json             TEXT NOT NULL DEFAULT '[]',
      books_outbox_ids_json      TEXT NOT NULL DEFAULT '[]',
      created_at                 TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at                 TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_asset_acq_req_source
      ON asset_acquisition_requests(source_system, source_invoice_id, source_invoice_line_id);

    CREATE TABLE IF NOT EXISTS asset_source_links (
      id                     INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id               INTEGER NOT NULL REFERENCES fixed_assets(id) ON DELETE RESTRICT,
      acquisition_request_id INTEGER NOT NULL REFERENCES asset_acquisition_requests(id) ON DELETE RESTRICT,
      source_system          TEXT NOT NULL DEFAULT 'entry.books.ap',
      source_invoice_id      INTEGER NOT NULL,
      source_invoice_line_id TEXT NOT NULL,
      allocated_cents        INTEGER NOT NULL CHECK (allocated_cents > 0),
      status                 TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVERSED')),
      created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_asset_source_links_asset
      ON asset_source_links(asset_id);
  `);
  const cols = new Set(db.prepare('PRAGMA table_info(fixed_assets)').all().map((r) => r.name));
  if (!cols.has('accumulated_impairment_cents')) db.exec('ALTER TABLE fixed_assets ADD COLUMN accumulated_impairment_cents INTEGER NOT NULL DEFAULT 0');
  if (!cols.has('ledger_id')) db.exec('ALTER TABLE fixed_assets ADD COLUMN ledger_id INTEGER NOT NULL DEFAULT 1');
  if (!cols.has('source_system')) db.exec('ALTER TABLE fixed_assets ADD COLUMN source_system TEXT');
  if (!cols.has('source_record_id')) db.exec('ALTER TABLE fixed_assets ADD COLUMN source_record_id TEXT');
  if (!cols.has('source_version')) db.exec('ALTER TABLE fixed_assets ADD COLUMN source_version INTEGER');
  if (!cols.has('source_event_id')) db.exec('ALTER TABLE fixed_assets ADD COLUMN source_event_id TEXT');
  if (!cols.has('depreciation_basis_cents')) db.exec('ALTER TABLE fixed_assets ADD COLUMN depreciation_basis_cents INTEGER');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_fixed_assets_source_identity ON fixed_assets(source_system, source_record_id) WHERE source_system IS NOT NULL AND source_record_id IS NOT NULL');
  const outboxCols = new Set(db.prepare('PRAGMA table_info(asset_events_outbox)').all().map((r) => r.name));
  if (!outboxCols.has('reversal_of_outbox_id')) db.exec('ALTER TABLE asset_events_outbox ADD COLUMN reversal_of_outbox_id INTEGER');
  if (!outboxCols.has('event_version')) db.exec('ALTER TABLE asset_events_outbox ADD COLUMN event_version INTEGER NOT NULL DEFAULT 1');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_asset_events_reversal ON asset_events_outbox(reversal_of_outbox_id) WHERE reversal_of_outbox_id IS NOT NULL');
}

export function openAssetsDatabase(dbPath = ':memory:') {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  ensureAssetsSchema(db);
  return db;
}
