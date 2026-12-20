import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';

test('Issue #122: SQLite immutability triggers block out-of-band updates to posted journal core fields', () => {
  let db = null;
  try {
    db = createDatabase(':memory:');
    const ledger = createLedger(db);
    const accounts = ledger.listAccounts(1);
    const cash = accounts.find((a) => a.type === 'asset');
    const rev = accounts.find((a) => a.type === 'income');
    const entry = ledger.createJournalEntry(
      {
        entryDate: '2026-12-10',
        description: 'Immutable Entry',
        lines: [
          { accountId: cash.id, debit: '50.00', credit: '0' },
          { accountId: rev.id, debit: '0', credit: '50.00' },
        ],
      },
      1
    );

    assert.throws(
      () => db.prepare("UPDATE journal_entries SET description = 'Tampered' WHERE id = ?").run(entry.id),
      /immutable/i
    );
    assert.throws(
      () => db.prepare('UPDATE journal_lines SET debit_cents = 9999 WHERE entry_id = ?').run(entry.id),
      /immutable/i
    );
  } finally {
    db?.close();
  }
});
