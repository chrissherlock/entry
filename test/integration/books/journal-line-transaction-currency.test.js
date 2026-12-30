import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';

function withFreshBooks(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tx-ccy-'));
  const dbPath = path.join(tmpDir, 'books.db');
  const db = createDatabase(dbPath);
  const ledger = createLedger(db);
  try {
    return fn({ db, ledger });
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('#61: books.db v7 persists and returns transaction-currency and FX provenance alongside functional-currency balances', () => {
  withFreshBooks(({ db, ledger }) => {
    const uv = Number(db.prepare('PRAGMA user_version').get().user_version);
    assert.equal(uv, 10, 'books.db schema version should be 10');

    const cash = ledger.createAccount({ ledgerId: 1, code: '1001', name: 'AUD Bank', type: 'asset', subtype: 'cash_bank' });
    const inv = ledger.createAccount({ ledgerId: 1, code: '1201', name: 'Imported Stock', type: 'asset', subtype: 'current_asset' });

    // USD $1,000.00 purchase converted at 1.5250 AUD/USD on 2026-09-08 (RBA) = AUD $1,525.00
    const je = ledger.createJournalEntry({
      ledgerId: 1,
      entryDate: '2026-09-08',
      description: 'USD streetwear supplier purchase',
      lines: [
        {
          accountId: inv.id,
          debit: '1525.00',
          credit: '0',
          txCurrency: 'usd',
          txAmountCents: 100000,
          fxRate: 1.525,
          fxRateDate: '2026-09-08',
          fxRateSource: 'RBA',
          fxRoundingCents: 0,
        },
        {
          accountId: cash.id,
          debit: '0',
          credit: '1525.00',
          txCurrency: 'USD',
          txAmountCents: 100000,
          fxRate: 1.525,
          fxRateDate: '2026-09-08',
          fxRateSource: 'RBA',
          fxRoundingCents: 0,
        },
      ],
    });

    assert.equal(je.lines.length, 2);
    const drLine = je.lines.find((l) => l.debitCents > 0);
    assert.equal(drLine.debitCents, 152500);
    assert.equal(drLine.txCurrency, 'USD');
    assert.equal(drLine.txAmountCents, 100000);
    assert.equal(drLine.fxRate, 1.525);
    assert.equal(drLine.fxRateDate, '2026-09-08');
    assert.equal(drLine.fxRateSource, 'RBA');
    assert.equal(drLine.fxRoundingCents, 0);

    // Functional-currency-only lines remain 100% backward compatible with null FX fields
    const dom = ledger.createJournalEntry({
      ledgerId: 1,
      entryDate: '2026-09-09',
      description: 'Domestic AUD transfer',
      lines: [
        { accountId: inv.id, debit: '100.00', credit: '0' },
        { accountId: cash.id, debit: '0', credit: '100.00' },
      ],
    });
    assert.equal(dom.lines[0].txCurrency, null);
    assert.equal(dom.lines[0].fxRate, null);

    // Invalid ISO-4217 currency or non-positive fxRate is rejected
    assert.throws(
      () =>
        ledger.createJournalEntry({
          ledgerId: 1,
          entryDate: '2026-09-10',
          description: 'Bad FX currency',
          lines: [
            { accountId: inv.id, debit: '10.00', credit: '0', txCurrency: 'INVALID' },
            { accountId: cash.id, debit: '0', credit: '10.00' },
          ],
        }),
      /ISO-4217/i
    );
    assert.throws(
      () =>
        ledger.createJournalEntry({
          ledgerId: 1,
          entryDate: '2026-09-10',
          description: 'Zero FX rate',
          lines: [
            { accountId: inv.id, debit: '10.00', credit: '0', txCurrency: 'USD', fxRate: 0 },
            { accountId: cash.id, debit: '0', credit: '10.00' },
          ],
        }),
      /fxRate/i
    );
  });
});
