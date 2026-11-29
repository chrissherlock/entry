import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DB_PATH = path.resolve(__dirname, '..', 'data', 'ledger.db');

export const OPENING_EQUITY_CODE = '3900';

const DEFAULT_ACCOUNTS = [
  { code: '1000', name: 'Cash', type: 'asset', isSystem: 0 },
  { code: '1100', name: 'Checking Account', type: 'asset', isSystem: 0 },
  { code: '1200', name: 'Savings Account', type: 'asset', isSystem: 0 },
  { code: '2000', name: 'Credit Card', type: 'liability', isSystem: 0 },
  { code: '2100', name: 'Accounts Payable', type: 'liability', isSystem: 0 },
  { code: '3000', name: "Owner's Equity", type: 'equity', isSystem: 0 },
  { code: OPENING_EQUITY_CODE, name: 'Opening Balance Equity', type: 'equity', isSystem: 1 },
  { code: '4000', name: 'Sales / Income', type: 'income', isSystem: 0 },
  { code: '5000', name: 'General Expenses', type: 'expense', isSystem: 0 },
];

export function createDatabase(dbPath = DEFAULT_DB_PATH) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
      is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS journal_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_date TEXT NOT NULL,
      description TEXT NOT NULL,
      entry_type TEXT NOT NULL DEFAULT 'standard' CHECK (entry_type IN ('opening', 'standard')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS journal_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      debit_cents INTEGER NOT NULL DEFAULT 0 CHECK (debit_cents >= 0),
      credit_cents INTEGER NOT NULL DEFAULT 0 CHECK (credit_cents >= 0),
      memo TEXT NOT NULL DEFAULT '',
      CHECK (
        (debit_cents > 0 AND credit_cents = 0) OR
        (credit_cents > 0 AND debit_cents = 0)
      )
    );

    CREATE INDEX IF NOT EXISTS idx_journal_entries_date ON journal_entries(entry_date);
    CREATE INDEX IF NOT EXISTS idx_journal_lines_entry ON journal_lines(entry_id);
    CREATE INDEX IF NOT EXISTS idx_journal_lines_account ON journal_lines(account_id);
  `);

  const countRow = db.prepare('SELECT COUNT(*) AS count FROM accounts').get();
  if (countRow.count === 0) {
    const insertAccount = db.prepare(
      'INSERT INTO accounts (code, name, type, is_system) VALUES (?, ?, ?, ?)'
    );
    db.exec('BEGIN IMMEDIATE;');
    try {
      for (const account of DEFAULT_ACCOUNTS) {
        insertAccount.run(account.code, account.name, account.type, account.isSystem);
      }
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }

  return db;
}
