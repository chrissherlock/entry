/**
 * Isolated SQLite Database for Standalone `erp.leasing` Service
 * (`apps/leasing/db.js`).
 *
 * Completely independent of `erp.books` SQLite tables — stores generic
 * LESSOR / LESSEE master & single lease contracts, assets, flexible payment
 * schedules, casualty/stipulated loss schedules, local configuration, and a
 * local transactional `outbox_events` table.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureLocalConfigTable } from '../../packages/shared-config/index.js';

export function ensureLeasingSchema(db) {
  ensureLocalConfigTable(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS lease_contracts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id TEXT NOT NULL DEFAULT 'default',
      ledger_id INTEGER NOT NULL DEFAULT 1,
      role TEXT NOT NULL DEFAULT 'LESSEE' CHECK (role IN ('LESSOR', 'LESSEE')),
      lease_type TEXT NOT NULL DEFAULT 'finance'
        CHECK (lease_type IN ('finance', 'operating', 'service', 'novated')),
      is_master_lease INTEGER NOT NULL DEFAULT 0 CHECK (is_master_lease IN (0, 1)),
      parent_master_id INTEGER REFERENCES lease_contracts(id) ON DELETE SET NULL,
      contract_number TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      counterparty_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'accepted', 'active', 'modified', 'terminated_early', 'casualty_settled', 'expired')),
      currency TEXT NOT NULL DEFAULT 'AUD',
      interim_start_date TEXT,
      primary_start_date TEXT,
      maturity_date TEXT,
      commitment_fee_cents INTEGER NOT NULL DEFAULT 0,
      nonutilization_fee_cents INTEGER NOT NULL DEFAULT 0,
      purchase_option_type TEXT NOT NULL DEFAULT 'none'
        CHECK (purchase_option_type IN ('none', 'fmv', 'fixed_price')),
      purchase_option_cents INTEGER NOT NULL DEFAULT 0,
      renewal_option_notes TEXT NOT NULL DEFAULT '',
      rofr_enabled INTEGER NOT NULL DEFAULT 0 CHECK (rofr_enabled IN (0, 1)),
      upgrade_rights_notes TEXT NOT NULL DEFAULT '',
      sublease_allowed INTEGER NOT NULL DEFAULT 0 CHECK (sublease_allowed IN (0, 1)),
      lessor_put_notes TEXT NOT NULL DEFAULT '',
      default_remedies_notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS lease_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      asset_tag TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL,
      serial_number TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      unit_cost_cents INTEGER NOT NULL DEFAULT 0,
      quantity REAL NOT NULL DEFAULT 1,
      soft_costs_cents INTEGER NOT NULL DEFAULT 0,
      delivery_date TEXT,
      acceptance_date TEXT,
      ownership_marking TEXT NOT NULL DEFAULT '',
      waiver_ref TEXT NOT NULL DEFAULT '',
      lien_filing_ref TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ordered'
        CHECK (status IN ('ordered', 'delivered', 'accepted', 'active', 'casualty', 'disposed')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS lease_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      asset_id INTEGER REFERENCES lease_assets(id) ON DELETE SET NULL,
      effective_from TEXT NOT NULL,
      effective_to TEXT,
      frequency TEXT NOT NULL DEFAULT 'monthly'
        CHECK (frequency IN ('fortnightly', 'monthly', 'quarterly', 'semiannual', 'annual')),
      timing TEXT NOT NULL DEFAULT 'advance' CHECK (timing IN ('advance', 'arrears')),
      payment_structure TEXT NOT NULL DEFAULT 'level' CHECK (payment_structure IN ('level', 'stepped')),
      amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
      rate_adjustment_clause TEXT NOT NULL DEFAULT '',
      tax_adjustment_clause TEXT NOT NULL DEFAULT '',
      grace_period_days INTEGER NOT NULL DEFAULT 5,
      late_fee_pct REAL NOT NULL DEFAULT 0,
      novated_pre_tax_cents INTEGER NOT NULL DEFAULT 0,
      novated_post_tax_cents INTEGER NOT NULL DEFAULT 0,
      fbt_treatment TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS lease_loss_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      period_number INTEGER NOT NULL,
      effective_date TEXT NOT NULL,
      stipulated_loss_value_cents INTEGER NOT NULL DEFAULT 0,
      termination_value_cents INTEGER NOT NULL DEFAULT 0,
      insurance_offset_cents INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS outbox_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL UNIQUE,
      contract_id INTEGER REFERENCES lease_contracts(id) ON DELETE SET NULL,
      event_type TEXT NOT NULL,
      entity_id TEXT NOT NULL DEFAULT 'default',
      ledger_id INTEGER NOT NULL DEFAULT 1,
      effective_date TEXT NOT NULL,
      external_ref TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'posted', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_retry_at TEXT,
      last_error TEXT NOT NULL DEFAULT '',
      journal_entry_id INTEGER,
      request_id TEXT NOT NULL DEFAULT '',
      posted_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS idx_leasing_contracts_scope
      ON lease_contracts(entity_id, ledger_id, status);
    CREATE INDEX IF NOT EXISTS idx_leasing_outbox_status
      ON outbox_events(status, next_retry_at, id);
  `);
}

export function openLeasingDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  ensureLeasingSchema(db);
  return db;
}
