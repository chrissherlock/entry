import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';
import { getSchemaVersion } from '../../../src/models/shared/migrations.js';

test('v6-to-current upgrade leaves existing Books currency UNBOUND without inferring or relabelling', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-books-v6-v7-'));
  const dbPath = path.join(tmpDir, 'books.db');
  try {
    const v6 = createDatabase(dbPath);
    try {
      // Make the current setting disagree with the persisted ledger currency.
      // The v7 upgrade must not choose either value or infer authority.
      v6.prepare("UPDATE system_settings SET default_currency = 'USD' WHERE id = 1").run();
      v6.exec(`
        DROP TRIGGER IF EXISTS trg_books_ledger_currency_anchor_insert;
        DROP TRIGGER IF EXISTS trg_books_ledger_currency_anchor_update;
        DROP TRIGGER IF EXISTS trg_books_currency_anchor_immutable;
        DROP TRIGGER IF EXISTS trg_books_currency_anchor_identity_immutable;
        DROP TRIGGER IF EXISTS trg_books_currency_anchor_first_ledger_monotonic;
        DROP TABLE IF EXISTS books_system_currency_anchor;
        DELETE FROM schema_migrations WHERE version >= 7;
        PRAGMA user_version = 6;
      `);
    } finally {
      v6.close();
    }

    const upgraded = createDatabase(dbPath);
    try {
      assert.equal(getSchemaVersion(upgraded), 10);
      const anchor = upgraded.prepare(`
        SELECT functional_currency AS currency, provisioning_state AS state,
               first_ledger_created AS firstLedgerCreated
        FROM books_system_currency_anchor WHERE id = 1
      `).get();
      assert.equal(anchor.currency, null);
      assert.equal(anchor.state, 'UNBOUND');
      assert.equal(anchor.firstLedgerCreated, 0);
      assert.equal(upgraded.prepare('SELECT currency FROM ledgers WHERE id = 1').get().currency, 'AUD');
      assert.equal(upgraded.prepare('SELECT default_currency FROM system_settings WHERE id = 1').get().default_currency, 'USD');
      assert.throws(
        () => upgraded.prepare("UPDATE ledgers SET currency = 'USD' WHERE id = 1").run(),
        /Persisted ledger functional currency is immutable/
      );

      const ledger = createLedger(upgraded);
      assert.throws(
        () => ledger.createLedgerSystem({ name: 'Must not infer currency' }),
        (error) => error instanceof LedgerError && error.code === 'BOOKS_SYSTEM_CURRENCY_UNAVAILABLE'
      );
      assert.throws(
        () => upgraded.prepare("INSERT INTO ledgers (name, currency) VALUES ('Unbound ledger', 'AUD')").run(),
        /Ledger currency must match the Bookkeeping System functional currency anchor/
      );
      assert.ok(fs.existsSync(`${dbPath}.pre-v7.bak`));
      const backup = new DatabaseSync(`${dbPath}.pre-v7.bak`);
      try {
        assert.equal(
          backup.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'books_system_currency_anchor'").get(),
          undefined
        );
        assert.equal(backup.prepare('SELECT currency FROM ledgers WHERE id = 1').get().currency, 'AUD');
      } finally {
        backup.close();
      }
    } finally {
      upgraded.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
