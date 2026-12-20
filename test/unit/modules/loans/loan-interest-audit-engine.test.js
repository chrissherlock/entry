import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDailyLoanAccruals,
  auditLoanInterestCycle,
  computeTransferCorrectionImpact,
  simulateDebtPayoffStrategies,
} from '../../../../apps/loans/interest-engine.js';

test('Layer 2 Slice 3: Micro-cent daily accrual with 100% Treasury offset balance and redraw buffer', () => {
  // $500,000 mortgage @ 6.00% (600 bps) ACT_365_FIXED for 30 days (Nov 1-30)
  // $100,000 in 100% offset -> net interest base = $400,000
  // Expected interest = 400,000 * 0.06 * 30 / 365 = $1,972.602739... -> 197,260 cents
  const res = computeDailyLoanAccruals({
    openingPrincipalCents: 50000000,
    contractualScheduledBalanceCents: 51500000,
    periodStart: '2026-11-01',
    periodEnd: '2026-11-30',
    annualRateBps: 600,
    dayCountConvention: 'ACT_365_FIXED',
    roundingMode: 'ROUND_AT_STATEMENT',
    offsetWeightBps: 10000,
    treasuryDailyBalances: [{ balanceDate: '2026-11-01', closingClearedCents: 10000000 }],
  });

  assert.equal(res.daysCount, 30);
  assert.equal(res.totalCalculatedInterestCents, 197260);
  assert.equal(res.availableRedrawBufferCents, 1500000); // $15,000 redraw buffer
});

test('Layer 2 Slice 3: Bank Interest Statement Audit classifies EXACT_MATCH, ROUNDING_TOLERANCE, and UNEXPLAINED_OVERCHARGE', () => {
  const base = {
    openingPrincipalCents: 50000000,
    periodStart: '2026-11-01',
    periodEnd: '2026-11-30',
    annualRateBps: 600,
    treasuryDailyBalances: [{ balanceDate: '2026-11-01', closingClearedCents: 10000000 }],
  };

  const exact = auditLoanInterestCycle({ ...base, bankChargedCents: 197260 });
  assert.equal(exact.auditStatus, 'EXACT_MATCH');
  assert.equal(exact.varianceCents, 0);

  const tol = auditLoanInterestCycle({ ...base, bankChargedCents: 197261, toleranceCents: 2 });
  assert.equal(tol.auditStatus, 'ROUNDING_TOLERANCE');
  assert.equal(tol.varianceCents, 1);

  const over = auditLoanInterestCycle({ ...base, bankChargedCents: 200500, toleranceCents: 2 });
  assert.equal(over.auditStatus, 'UNEXPLAINED_OVERCHARGE');
  assert.equal(over.varianceCents, 3240);
});

test('Layer 2 Slice 3: Counterfactual without-error transfer impact across [T1, T2) and Avalanche vs Snowball simulator', () => {
  // Erroneous $50,000 debit from 100% offset account on 2027-02-05, reversed 2027-02-14 (9 days @ 6.00% ACT/365)
  // Excess interest = 50,000 * 0.06 * 9 / 365 = $73.9726... -> 7,397 cents
  const impact = computeTransferCorrectionImpact({
    accountScope: 'OFFSET_ACCOUNT',
    erroneousAmountCents: 5000000,
    occurredDate: '2027-02-05',
    correctedDate: '2027-02-14',
    annualRateBps: 600,
    dayCountConvention: 'ACT_365_FIXED',
  });
  assert.equal(impact.affectedDays, 9);
  assert.equal(impact.excessInterestCents, 7397);

  // Avalanche vs Snowball: high-APR credit card vs smaller lower-APR personal loan
  const sim = simulateDebtPayoffStrategies({
    monthlyBudgetCents: 150000, // $1,500/mo
    debts: [
      { name: 'Small Personal Loan', balanceCents: 300000, annualRateBps: 700, minPaymentCents: 15000 },
      { name: 'High-APR Credit Card', balanceCents: 600000, annualRateBps: 2199, minPaymentCents: 20000 },
    ],
  });
  assert.equal(sim.avalanche.paidOff, true);
  assert.equal(sim.snowball.paidOff, true);
  assert.ok(sim.interestSavedByAvalancheCents > 0, 'Avalanche should save interest vs Snowball');
});

test('Issue #109: loan interest carries forward pre-period offset balance and handles 30_360 day 31 as 0 weight', () => {
  // Pre-period offset carry-forward
  const res = computeDailyLoanAccruals({
    openingPrincipalCents: 100_000_00,
    periodStart: '2026-03-01',
    periodEnd: '2026-03-31',
    annualRateBps: 600,
    dayCountConvention: '30_360',
    treasuryDailyBalances: [
      { balanceDate: '2026-02-20', closingClearedCents: 40_000_00 },
    ],
  });
  // Pre-period $40,000 offset must carry into March 1 -> net principal $60,000
  assert.equal(res.dailyRows[0].offsetBalanceCents, 40_000_00);
  assert.equal(res.dailyRows[0].netInterestBaseCents, 60_000_00);
  // Day 31 under 30_360 must accrue 0 microcents, so 31-day March accrues exactly 30/360 of 6% on $60,000 = $300.00
  assert.equal(res.dailyRows[30].dailyInterestMicrocents, 0);
  assert.equal(res.totalCalculatedInterestCents, 300_00);
});
