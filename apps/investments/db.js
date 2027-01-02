/**
 * Isolated SQLite Database for Entry.Investments (`apps/investments/db.js`).
 *
 * Implements Stage 1 MVP (Core Equities, ETFs & Cash Settlement) per
 * `docs/specs/investment-management-staged-delivery.md` (#70).
 * Operational quantities use 8dp scaled BigInt TEXT; accounting amounts use exact integer cents.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function ensureInvestmentsSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS investment_securities (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id       TEXT NOT NULL DEFAULT 'default',
      ticker        TEXT NOT NULL,
      name          TEXT NOT NULL,
      asset_class   TEXT NOT NULL DEFAULT 'EQUITY' CHECK (asset_class IN ('EQUITY', 'ETF', 'MANAGED_FUND', 'CASH_TRUST')),
      exchange_code TEXT NOT NULL DEFAULT 'ASX',
      currency      TEXT NOT NULL DEFAULT 'AUD',
      instrument_type TEXT NOT NULL DEFAULT 'EQUITY',
      lifecycle_status TEXT NOT NULL DEFAULT 'ACTIVE',
      effective_from TEXT,
      effective_to TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (book_id, ticker, exchange_code)
    );

    CREATE TABLE IF NOT EXISTS investment_trades (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id              TEXT NOT NULL DEFAULT 'default',
      ledger_id            INTEGER NOT NULL DEFAULT 1,
      security_id          INTEGER NOT NULL REFERENCES investment_securities(id) ON DELETE RESTRICT,
      side                 TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
      trade_date           TEXT NOT NULL,
      settlement_date      TEXT NOT NULL,
      units_scaled         TEXT NOT NULL,
      unit_price_scaled    TEXT NOT NULL,
      fx_rate_scaled       TEXT NOT NULL DEFAULT '1000000',
      gross_cents          INTEGER NOT NULL,
      fee_cents            INTEGER NOT NULL DEFAULT 0,
      net_settlement_cents INTEGER NOT NULL,
      realized_gain_cents  INTEGER NOT NULL DEFAULT 0,
      created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS investment_tax_lots (
      id                       INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id                  TEXT NOT NULL DEFAULT 'default',
      security_id              INTEGER NOT NULL REFERENCES investment_securities(id) ON DELETE RESTRICT,
      buy_trade_id             INTEGER NOT NULL REFERENCES investment_trades(id) ON DELETE CASCADE,
      acquired_date            TEXT NOT NULL,
      original_units_scaled    TEXT NOT NULL,
      remaining_units_scaled   TEXT NOT NULL,
      original_cost_cents      INTEGER NOT NULL,
      remaining_cost_cents     INTEGER NOT NULL,
      status                   TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
      created_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS investment_disposals (
      id                     INTEGER PRIMARY KEY AUTOINCREMENT,
      sell_trade_id          INTEGER NOT NULL REFERENCES investment_trades(id) ON DELETE CASCADE,
      tax_lot_id             INTEGER NOT NULL REFERENCES investment_tax_lots(id) ON DELETE RESTRICT,
      disposed_units_scaled  TEXT NOT NULL,
      allocated_cost_cents   INTEGER NOT NULL,
      allocated_proceeds_cents INTEGER NOT NULL,
      realized_gain_cents    INTEGER NOT NULL,
      created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS investment_events_outbox (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key  TEXT NOT NULL UNIQUE,
      request_id       TEXT NOT NULL DEFAULT '',
      event_type       TEXT NOT NULL,
      trade_id         INTEGER NOT NULL,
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

  const securityColumns = new Set(db.prepare('PRAGMA table_info(investment_securities)').all().map((column) => column.name));
  if (!securityColumns.has('instrument_type')) db.exec("ALTER TABLE investment_securities ADD COLUMN instrument_type TEXT NOT NULL DEFAULT 'EQUITY'");
  if (!securityColumns.has('lifecycle_status')) db.exec("ALTER TABLE investment_securities ADD COLUMN lifecycle_status TEXT NOT NULL DEFAULT 'ACTIVE'");
  if (!securityColumns.has('effective_from')) db.exec('ALTER TABLE investment_securities ADD COLUMN effective_from TEXT');
  if (!securityColumns.has('effective_to')) db.exec('ALTER TABLE investment_securities ADD COLUMN effective_to TEXT');
  if (!securityColumns.has('version')) db.exec('ALTER TABLE investment_securities ADD COLUMN version INTEGER NOT NULL DEFAULT 1');
  if (!securityColumns.has('updated_at')) db.exec("ALTER TABLE investment_securities ADD COLUMN updated_at TEXT NOT NULL DEFAULT '2027-01-01T00:00:00Z'");

  const tradeColumns = db.prepare('PRAGMA table_info(investment_trades)').all();
  if (!tradeColumns.some((column) => column.name === 'ledger_id')) {
    db.exec('ALTER TABLE investment_trades ADD COLUMN ledger_id INTEGER NOT NULL DEFAULT 1');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_investment_trades_scope ON investment_trades(book_id, ledger_id, trade_date)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_investment_outbox_scope ON investment_events_outbox(entity_id, ledger_id, effective_date, status)');
}

export function openInvestmentsDatabase(dbPath = ':memory:') {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  ensureInvestmentsSchema(db);
  return db;
}
