import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';

test('Layer 0: assertDateNotLocked returns deterministic 423 PERIOD_LOCKED with nonRetryable=true and closeFiscalYear tags SYSTEM_CLOSE', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-period-lock-'));
  let db = null;
  try {
    db = createDatabase(path.join(tmpDir, 'books.db'));
    const ledger = createLedger(db);
    const cash = ledger.createAccount({ ledgerId: 1, code: '1001', name: 'Bank', type: 'asset', subtype: 'cash_bank' });
    const rev = ledger.createAccount({ ledgerId: 1, code: '4001', name: 'Sales', type: 'income', subtype: 'operating_revenue' });

    // Post revenue in FY and close fiscal year -> closing entry must have source_channel = 'SYSTEM_CLOSE'
    ledger.createJournalEntry({
      ledgerId: 1,
      entryDate: '2026-07-15',
      description: 'FY sales',
      lines: [
        { accountId: cash.id, debit: '100.00', credit: '0' },
        { accountId: rev.id, debit: '0', credit: '100.00' },
      ],
    });
    const closed = ledger.closeFiscalYear(1, { periodEnd: '2027-06-30' });
    const closeRow = db.prepare('SELECT source_channel FROM journal_entries WHERE id = ?').get(closed.closingEntry.id);
    assert.equal(closeRow.source_channel, 'SYSTEM_CLOSE');

    // Posting into locked period throws 423 with code='PERIOD_LOCKED' and details.nonRetryable=true
    assert.throws(
      () =>
        ledger.createJournalEntry({
          ledgerId: 1,
          entryDate: '2026-08-01',
          description: 'Backdated into locked year',
          lines: [
            { accountId: cash.id, debit: '50.00', credit: '0' },
            { accountId: rev.id, debit: '0', credit: '50.00' },
          ],
        }),
      (err) => err.status === 423 && err.code === 'PERIOD_LOCKED' && err.details?.nonRetryable === true
    );
  } finally {
    try {
      db?.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});
