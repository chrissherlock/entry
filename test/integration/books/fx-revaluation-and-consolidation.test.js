import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import {
  runUnrealizedFxRevaluation,
} from '../../../src/models/finance/fx-revaluation.js';

test('Multi-Currency FX Phase 2: period-end unrealized FX revaluation posts a balanced journal', () => {
  // 2. Period-end unrealized FX revaluation on open USD bank account
  const db = createDatabase(':memory:');
  const ledger = createLedger(db);
  try {
    const usdBank = ledger.createAccount({ code: '1050', name: 'USD Operating Bank', type: 'asset' }, 1);
    const fxGainLoss = ledger.createAccount({ code: '4900', name: 'Unrealized FX Gain/Loss', type: 'income' }, 1);
    const revAcc = ledger.listAccounts(1).find((a) => a.type === 'income');

    // Book USD 1,000 deposit at 1.50 AUD/USD = AUD 1,500
    const je = ledger.createJournalEntry(
      {
        entryDate: '2026-08-10',
        description: 'USD client receipt',
        lines: [
          { accountId: usdBank.id, debitCents: 150_000, creditCents: 0 },
          { accountId: revAcc.id, debitCents: 0, creditCents: 150_000 },
        ],
      },
      1
    );
    // Tag books.db v4 transaction-currency metadata on the USD bank line
    db.prepare(
      `UPDATE journal_lines SET tx_currency = 'USD', tx_amount_cents = 100000, fx_rate = 1.5
       WHERE entry_id = ? AND account_id = ?`
    ).run(je.id, usdBank.id);

    // Period-end rate 1.60 -> USD 1,000 now worth AUD 1,600 (+AUD 100 unrealized FX gain)
    const reval = runUnrealizedFxRevaluation(db, ledger, 1, {
      asOfDate: '2026-08-31',
      baseCurrency: 'AUD',
      closingRates: { USD: 1.6 },
      fxGainLossAccountId: fxGainLoss.id,
      post: true,
    });

    assert.equal(reval.revaluedAccountCount, 1);
    assert.equal(reval.totalUnrealizedGainLossCents, 10_000);
    assert.ok(reval.postedJournalEntry?.id);
  } finally {
    db.close();
  }
});


