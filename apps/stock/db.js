/**
 * Isolated SQLite database for Entry.Stock (`<dataDir>/apps/stock/<slug>.db`).
 *
 * Strictly separate from Entry's ledger SQLite database: ledger, GL account,
 * and journal entry IDs are stored as plain integer references (never SQLite
 * foreign keys into Entry's tables).
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function ensureStockAppSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS stock_migrations (
      key TEXT PRIMARY KEY,
      migrated_rows INTEGER NOT NULL DEFAULT 0,
      completed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS inventory_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL,
      sku TEXT NOT NULL COLLATE NOCASE,
      name TEXT NOT NULL,
      costing_method TEXT NOT NULL DEFAULT 'weighted_average' CHECK (costing_method IN ('weighted_average', 'fifo')),
      inventory_account_id INTEGER NOT NULL,
      cogs_account_id INTEGER NOT NULL,
      shrinkage_account_id INTEGER,
      quantity_on_hand REAL NOT NULL DEFAULT 0,
      total_value_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_value_cents >= 0),
      unit_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (unit_cost_cents >= 0),
      fifo_layers_json TEXT NOT NULL DEFAULT '[]',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL,
      UNIQUE (ledger_id, sku)
    );

    CREATE TABLE IF NOT EXISTS inventory_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
      ledger_id INTEGER NOT NULL,
      movement_type TEXT NOT NULL CHECK (movement_type IN ('purchase', 'sale', 'count_adjustment')),
      movement_date TEXT NOT NULL,
      quantity_delta REAL NOT NULL,
      unit_cost_cents INTEGER NOT NULL DEFAULT 0,
      total_cost_cents INTEGER NOT NULL DEFAULT 0,
      journal_entry_id INTEGER,
      notes TEXT NOT NULL DEFAULT '',
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_inventory_items_ledger
      ON inventory_items(ledger_id, is_active, sku);
    CREATE INDEX IF NOT EXISTS idx_inventory_movements_item
      ON inventory_movements(item_id, movement_date, id);
  `);
}

export function openStockDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  ensureStockAppSchema(db);
  return db;
}
