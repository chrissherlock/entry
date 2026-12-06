/**
 * Isolated SQLite database for Entry.Pay (`<dataDir>/apps/payroll/<slug>.db`).
 *
 * Strictly separate from Entry's ledger SQLite database: ledger, GL account,
 * user, and journal entry IDs are stored as plain integer references (never
 * SQLite foreign keys into Entry's tables).
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function ensurePayrollAppSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS payroll_migrations (
      key TEXT PRIMARY KEY,
      migrated_rows INTEGER NOT NULL DEFAULT 0,
      completed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS payroll_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL,
      pay_period_start TEXT NOT NULL,
      pay_period_end TEXT NOT NULL,
      pay_date TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      total_gross_cents INTEGER NOT NULL CHECK (total_gross_cents > 0),
      total_employer_tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_employer_tax_cents >= 0),
      total_tax_withheld_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_tax_withheld_cents >= 0),
      total_super_benefit_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_super_benefit_cents >= 0),
      total_net_pay_cents INTEGER NOT NULL CHECK (total_net_pay_cents >= 0),
      cash_account_id INTEGER NOT NULL,
      wages_expense_account_id INTEGER NOT NULL,
      payroll_tax_expense_account_id INTEGER,
      tax_payable_account_id INTEGER,
      super_payable_account_id INTEGER,
      journal_entry_id INTEGER,
      created_by_user_id INTEGER,
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payroll_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
      employee_name TEXT NOT NULL,
      gross_cents INTEGER NOT NULL CHECK (gross_cents > 0),
      employer_tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (employer_tax_cents >= 0),
      tax_withheld_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_withheld_cents >= 0),
      super_benefit_cents INTEGER NOT NULL DEFAULT 0 CHECK (super_benefit_cents >= 0),
      net_pay_cents INTEGER NOT NULL CHECK (net_pay_cents >= 0)
    );

    CREATE INDEX IF NOT EXISTS idx_payroll_runs_ledger
      ON payroll_runs(ledger_id, pay_date, id);
  `);
}

export function openPayrollDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  ensurePayrollAppSchema(db);
  return db;
}
