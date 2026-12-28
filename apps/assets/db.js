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
      source_project_id            INTEGER,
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
  `);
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
