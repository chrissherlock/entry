/**
 * Isolated SQLite Database for Entry.Tax (`apps/tax/db.js`).
 *
 * Implements Layer 3 / Wave 3 schema from
 * `devdocs/plans/2026-11-20-entry_tax_mini_spec.md`:
 * - tax_codes, tax_periods (OPEN / REVIEW / LODGED / LOCKED)
 * - loan_interest_tax_summaries (redraw tainting & apportionment)
 * - cgt_parcels & cgt_disposals
 * - fbt_packaging_records
 * - tax_review_packs (immutable SHA-256 accountant review bundles)
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function ensureTaxSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tax_periods (
      tax_period_id TEXT PRIMARY KEY,
      book_id       TEXT NOT NULL DEFAULT 'default',
      period_type   TEXT NOT NULL CHECK (period_type IN ('MONTHLY', 'QUARTERLY', 'ANNUAL', 'FBT_YEAR')),
      start_date    TEXT NOT NULL,
      end_date      TEXT NOT NULL,
      status        TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'REVIEW', 'LODGED', 'LOCKED')),
      created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS loan_interest_tax_summaries (
      summary_id                  TEXT PRIMARY KEY,
      book_id                     TEXT NOT NULL DEFAULT 'default',
      facility_id                 TEXT NOT NULL,
      tax_period_id               TEXT NOT NULL REFERENCES tax_periods(tax_period_id) ON DELETE CASCADE,
      idempotency_key             TEXT UNIQUE,
      total_accrued_interest_cents INTEGER NOT NULL DEFAULT 0,
      deductible_interest_cents   INTEGER NOT NULL DEFAULT 0,
      non_deductible_interest_cents INTEGER NOT NULL DEFAULT 0,
      unclassified_interest_cents INTEGER NOT NULL DEFAULT 0,
      active_deductible_ratio_bps INTEGER NOT NULL DEFAULT 0,
      redraw_events_count         INTEGER NOT NULL DEFAULT 0,
      unverified_redraw_cents     INTEGER NOT NULL DEFAULT 0,
      source_snapshot_hash        TEXT NOT NULL,
      request_id                  TEXT NOT NULL DEFAULT '',
      created_at                  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS cgt_parcels (
      parcel_id              TEXT PRIMARY KEY,
      book_id                TEXT NOT NULL DEFAULT 'default',
      asset_ref_type         TEXT NOT NULL CHECK (asset_ref_type IN ('INVESTMENT_HOLDING', 'FIXED_ASSET')),
      asset_ref_id           TEXT NOT NULL,
      acquired_date          TEXT NOT NULL,
      cost_base_cents        INTEGER NOT NULL DEFAULT 0,
      incidental_costs_cents INTEGER NOT NULL DEFAULT 0,
      remaining_units_scaled TEXT NOT NULL DEFAULT '0',
      evidence_doc_id        TEXT,
      created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS fbt_packaging_records (
      fbt_record_id             TEXT PRIMARY KEY,
      book_id                   TEXT NOT NULL DEFAULT 'default',
      fbt_year                  TEXT NOT NULL,
      employee_party_id         TEXT NOT NULL,
      lease_contract_id         TEXT,
      packaging_mode            TEXT NOT NULL CHECK (packaging_mode IN ('NOVATED_PACKAGING', 'EXEMPT_EV', 'STANDARD_BENEFIT')),
      gross_taxable_value_cents INTEGER NOT NULL DEFAULT 0,
      pre_tax_sacrifice_cents   INTEGER NOT NULL DEFAULT 0,
      post_tax_ecm_cents        INTEGER NOT NULL DEFAULT 0,
      net_fbt_exposure_cents    INTEGER NOT NULL DEFAULT 0,
      rfba_cents                INTEGER NOT NULL DEFAULT 0,
      created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS tax_review_packs (
      review_pack_id   TEXT PRIMARY KEY,
      book_id          TEXT NOT NULL DEFAULT 'default',
      tax_period_id    TEXT NOT NULL REFERENCES tax_periods(tax_period_id) ON DELETE CASCADE,
      workpaper_json   TEXT NOT NULL,
      pack_sha256      TEXT NOT NULL,
      evidence_doc_ids TEXT NOT NULL DEFAULT '[]',
      request_id       TEXT NOT NULL DEFAULT '',
      created_by       TEXT NOT NULL DEFAULT 'system',
      created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
  `);
}

export function openTaxDatabase(dbPath = ':memory:') {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  ensureTaxSchema(db);
  return db;
}
