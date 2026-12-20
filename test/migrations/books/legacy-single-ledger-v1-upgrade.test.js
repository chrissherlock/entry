import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';

test('createDatabase cleanly migrates an existing v1 single-ledger database without data loss', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-migrate-'));
  const dbFile = path.join(tmpDir, 'legacy.db');

  // Create a legacy v1 database (without ledgers table or ledger_id columns)
  const legacyDb = new DatabaseSync(dbFile);
  legacyDb.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
      is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE journal_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_date TEXT NOT NULL,
      description TEXT NOT NULL,
      entry_type TEXT NOT NULL DEFAULT 'standard' CHECK (entry_type IN ('opening', 'standard')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE journal_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      debit_cents INTEGER NOT NULL DEFAULT 0,
      credit_cents INTEGER NOT NULL DEFAULT 0,
      memo TEXT NOT NULL DEFAULT ''
    );
    INSERT INTO accounts (id, code, name, type, is_system) VALUES
      (1, '1100', 'Checking Account', 'asset', 0),
      (2, '3900', 'Opening Balance Equity', 'equity', 1);
    INSERT INTO journal_entries (id, entry_date, description, entry_type) VALUES
      (1, '2026-01-01', 'Opening Balances', 'opening');
    INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents, memo) VALUES
      (1, 1, 123456, 0, 'Opening balance'),
      (1, 2, 0, 123456, 'Auto-offset');
  `);
  legacyDb.close();

  // Open via createDatabase -> triggers migration
  const migratedDb = createDatabase(dbFile);
  try {
    const fkIssues = migratedDb.prepare('PRAGMA foreign_key_check').all();
    assert.equal(fkIssues.length, 0);

    const ledger = createLedger(migratedDb);
    const systems = ledger.listLedgers();
    assert.equal(systems.length, 1);
    assert.equal(ledger.getSummary(systems[0].id).totals.assetsCents, 123456);

    // Can immediately create a brand-new system with the same account codes (1100, 3900)
    const second = ledger.createLedgerSystem({ name: 'Personal' });
    assert.equal(ledger.getSummary(second.id).totals.assetsCents, 0);
    assert.equal(ledger.listAccounts(second.id).length, 10);
  } finally {
    migratedDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
