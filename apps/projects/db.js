/**
 * Isolated SQLite Database for Entry.Projects (`apps/projects/db.js`).
 *
 * Implements Layer 4 / Wave 4 OLTP subledger from
 * `devdocs/plans/2026-12-13-entry-projects-architecture-spec.md`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function ensureProjectsSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id                           INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id                      TEXT NOT NULL DEFAULT 'default',
      project_code                 TEXT NOT NULL,
      name                         TEXT NOT NULL,
      profile_type                 TEXT NOT NULL DEFAULT 'BUSINESS' CHECK (profile_type IN ('BUSINESS', 'PERSONAL')),
      accounting_track             TEXT NOT NULL DEFAULT 'INTERNAL_OPEX'
                                     CHECK (accounting_track IN ('INTERNAL_CAPEX', 'INTERNAL_OPEX', 'CLIENT_BILLABLE_WIP')),
      revenue_method               TEXT NOT NULL DEFAULT 'NONE'
                                     CHECK (revenue_method IN ('NONE', 'TIME_AND_MATERIALS', 'MILESTONE_COMPLETED', 'PERCENTAGE_OF_COMPLETION', 'COST_PLUS')),
      contract_value_cents         INTEGER NOT NULL DEFAULT 0,
      budget_total_cents           INTEGER NOT NULL DEFAULT 0,
      status                       TEXT NOT NULL DEFAULT 'ACTIVE'
                                     CHECK (status IN ('INITIATED', 'PLANNING', 'BASELINED', 'ACTIVE', 'SUBSTANTIALLY_COMPLETE', 'CAPITALIZED', 'CLOSED', 'ON_HOLD', 'CANCELLED')),
      linked_asset_id              INTEGER,
      created_at                   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (book_id, project_code)
    );

    CREATE TABLE IF NOT EXISTS wbs_elements (
      id                         INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id                 INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      parent_id                  INTEGER REFERENCES wbs_elements(id) ON DELETE CASCADE,
      wbs_code                   TEXT NOT NULL,
      name                       TEXT NOT NULL,
      element_kind               TEXT NOT NULL DEFAULT 'CONTROL_ACCOUNT' CHECK (element_kind IN ('SUMMARY', 'CONTROL_ACCOUNT', 'WORK_PACKAGE')),
      cost_treatment             TEXT NOT NULL DEFAULT 'EXPENSE_IMMEDIATE'
                                   CHECK (cost_treatment IN ('CAPITALIZE_TO_CIP', 'EXPENSE_IMMEDIATE', 'ACCUMULATE_CLIENT_WIP')),
      capitalization_gate_status TEXT NOT NULL DEFAULT 'NOT_APPLICABLE'
                                   CHECK (capitalization_gate_status IN ('NOT_APPLICABLE', 'RESEARCH_EXPENSE', 'GATE_APPROVED_CAPEX', 'COMMISSIONED')),
      gate_attestation_by        TEXT,
      gate_attestation_notes     TEXT,
      baseline_budget_cents      INTEGER NOT NULL DEFAULT 0,
      percent_complete_bps       INTEGER NOT NULL DEFAULT 0,
      created_at                 TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (project_id, wbs_code)
    );

    CREATE TABLE IF NOT EXISTS project_cost_entries (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id            INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      wbs_element_id        INTEGER NOT NULL REFERENCES wbs_elements(id) ON DELETE RESTRICT,
      cost_type             TEXT NOT NULL DEFAULT 'M' CHECK (cost_type IN ('M', 'L', 'S', 'E', 'O')),
      effective_date        TEXT NOT NULL,
      amount_cents          INTEGER NOT NULL CHECK (amount_cents > 0),
      is_abnormal_rework    INTEGER NOT NULL DEFAULT 0 CHECK (is_abnormal_rework IN (0, 1)),
      effective_treatment   TEXT NOT NULL CHECK (effective_treatment IN ('CAPITALIZE_TO_CIP', 'EXPENSE_IMMEDIATE', 'ACCUMULATE_CLIENT_WIP')),
      description           TEXT NOT NULL DEFAULT '',
      created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS project_events_outbox (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key  TEXT NOT NULL UNIQUE,
      request_id       TEXT NOT NULL DEFAULT '',
      event_type       TEXT NOT NULL,
      project_id       INTEGER NOT NULL,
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

export function openProjectsDatabase(dbPath = ':memory:') {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  ensureProjectsSchema(db);
  return db;
}
