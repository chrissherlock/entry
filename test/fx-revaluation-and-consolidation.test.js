import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../src/models/ledger/db.js';
import { createLedger } from '../src/models/ledger/ledger.js';
import {
  computeRealizedFxGainLoss,
  runUnrealizedFxRevaluation,
} from '../src/models/finance/fx-revaluation.js';
import { consolidateEntityReports } from '../src/models/ledger/consolidation.js';

test('Multi-Currency FX Phase 2: realized settlement FX gain/loss and period-end unrealized FX revaluation journal', () => {
  // 1. Realized FX gain/loss on USD 1,000 receivable booked at 1.50 AUD/USD and settled at 1.55 AUD/USD -> +$50 AUD gain
  const recvGain = computeRealizedFxGainLoss({
    txAmountCents: 100_000,
    bookingFxRate: 1.5,
    settlementFxRate: 1.55,
    direction: 'RECEIVABLE',
  });
  assert.equal(recvGain.realizedFxGainLossCents, 5_000);

  // Payable: higher rate costs more AUD -> -$50 AUD loss
  const payLoss = computeRealizedFxGainLoss({
    txAmountCents: 100_000,
    bookingFxRate: 1.5,
    settlementFxRate: 1.55,
    direction: 'PAYABLE',
  });
  assert.equal(payLoss.realizedFxGainLossCents, -5_000);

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

test('Multi-Entity Consolidation rolls up entities, applies balanced intercompany eliminations, and rejects unbalanced ones', () => {
  const res = consolidateEntityReports({
    asOfDate: '2026-06-30',
    entities: [
      {
        entityId: 'trading-pty',
        name: 'Trading Pty Ltd',
        assetsCents: 5_000_000, // includes $500k intercompany receivable
        liabilitiesCents: 2_000_000,
        equityCents: 3_000_000,
        revenueCents: 10_000_000,
        expenseCents: 8_000_000,
      },
      {
        entityId: 'family-trust',
        name: 'Family Trust',
        assetsCents: 4_000_000,
        liabilitiesCents: 1_500_000, // includes $500k intercompany payable
        equityCents: 2_500_000,
        revenueCents: 3_000_000,
        expenseCents: 2_000_000,
      },
    ],
    eliminations: [
      {
        description: 'Eliminate intercompany due-to/due-from loan ($5,000)',
        assetsDeltaCents: -500_000,
        liabilitiesDeltaCents: -500_000,
      },
      {
        description: 'Eliminate intercompany management fee ($2,000)',
        revenueDeltaCents: -200_000,
        expenseDeltaCents: -200_000,
      },
    ],
  });

  assert.equal(res.consolidated.assetsCents, 8_500_000);
  assert.equal(res.consolidated.liabilitiesCents, 3_000_000);
  assert.equal(res.consolidated.equityCents, 5_500_000);
  assert.equal(res.consolidated.revenueCents, 12_800_000);
  assert.equal(res.consolidated.expenseCents, 9_800_000);
  assert.equal(res.consolidated.netIncomeCents, 3_000_000);
  assert.equal(res.consolidated.balanceSheetBalanced, true);

  assert.throws(
    () =>
      consolidateEntityReports({
        entities: [{ entityId: 'a', assetsCents: 100, liabilitiesCents: 50, equityCents: 50 }],
        eliminations: [{ description: 'Bad', assetsDeltaCents: -100, liabilitiesDeltaCents: 0 }],
      }),
    /Unbalanced intercompany elimination/i
  );
});
