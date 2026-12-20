import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { applyControlAccountMigrationV2 } from '../../../src/models/ledger/control-accounts.js';

test('Phase 6.1: control-account schema helper backfills legacy lease accounts and enforces database integrity', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL,
        code TEXT NOT NULL,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE journal_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ledger_id INTEGER NOT NULL,
        entry_date TEXT NOT NULL,
        description TEXT NOT NULL,
        entry_type TEXT NOT NULL DEFAULT 'standard'
      );
      INSERT INTO accounts (ledger_id, code, name, type, is_active)
      VALUES (1, '2450', 'Lease Liability', 'liability', 1),
             (1, '1000', 'Cash', 'asset', 1);
    `);

    applyControlAccountMigrationV2(db);

    const leaseAcc = db.prepare(
      'SELECT is_control_account, owner_module_key FROM accounts WHERE code = ?'
    ).get('2450');
    assert.equal(Number(leaseAcc.is_control_account), 1);
    assert.equal(leaseAcc.owner_module_key, 'entry.lease');

    const columns = new Set(db.prepare('PRAGMA table_info(accounts)').all().map((row) => row.name));
    for (const name of ['is_control_account', 'owner_module_key', 'owner_module_guid', 'allow_manual_override']) {
      assert.ok(columns.has(name), `accounts is missing ${name}`);
    }

    assert.throws(() => {
      db.prepare(`
        INSERT INTO accounts (
          ledger_id, code, name, type, is_active, is_control_account, owner_module_key
        ) VALUES (1, '2499', 'Orphan Control', 'liability', 1, 1, NULL)
      `).run();
    }, /owner_module_key/i);
  } finally {
    db.close();
  }
});
