import test from 'node:test';
import assert from 'node:assert/strict';
import { computeRealizedFxGainLoss } from '../../../src/models/finance/fx-revaluation.js';
import { consolidateEntityReports } from '../../../src/models/ledger/consolidation.js';

test('Realized FX settlement calculation returns gains for receivables and losses for payables', () => {
  const recvGain = computeRealizedFxGainLoss({
    txAmountCents: 100_000,
    bookingFxRate: 1.5,
    settlementFxRate: 1.55,
    direction: 'RECEIVABLE',
  });
  assert.equal(recvGain.realizedFxGainLossCents, 5_000);

  const payLoss = computeRealizedFxGainLoss({
    txAmountCents: 100_000,
    bookingFxRate: 1.5,
    settlementFxRate: 1.55,
    direction: 'PAYABLE',
  });
  assert.equal(payLoss.realizedFxGainLossCents, -5_000);
});

test('Multi-entity consolidation rolls up reports, applies balanced eliminations, and rejects unbalanced ones', () => {
  const res = consolidateEntityReports({
    asOfDate: '2026-06-30',
    entities: [
      {
        entityId: 'trading-pty',
        name: 'Trading Pty Ltd',
        assetsCents: 5_000_000,
        liabilitiesCents: 2_000_000,
        equityCents: 3_000_000,
        revenueCents: 10_000_000,
        expenseCents: 8_000_000,
      },
      {
        entityId: 'family-trust',
        name: 'Family Trust',
        assetsCents: 4_000_000,
        liabilitiesCents: 1_500_000,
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
