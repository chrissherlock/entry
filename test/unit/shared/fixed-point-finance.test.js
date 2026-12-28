import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  FIXED_POINT_SCALE,
  roundHalfUpBigInt,
  roundSymmetricCents,
  annualRateToMonthlyFixed,
  rateBpsToMonthlyFixed,
  discountAmountFixed,
  presentValueAnnuityFixed,
  presentValueCashFlowsFixed,
  amortizingPaymentFixed,
  solvePeriodicRateBisectionFixed,
  fixedPointToNumber,
  parseQuantityScaled,
  multiplyCentsByScaledQuantity,
  divideCentsByScaledQuantity,
} from '../../../packages/shared-runtime/index.js';
import {
  buildTrancheSchedule,
  computeEffectiveInterestRateAnnual,
} from '../../../apps/loans/corporate-debt-service.js';
import {
  presentValueOfAnnuity,
  computeInitialRouValuation,
} from '../../../apps/leasing/accounting-engine.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

test('#155 AC-01.1: symmetric half-away-from-zero rounding treats positive and negative halves identically', () => {
  assert.equal(roundHalfUpBigInt(5n, 2n), 3n);
  assert.equal(roundHalfUpBigInt(-5n, 2n), -3n);
  assert.equal(roundHalfUpBigInt(3n, 2n), 2n);
  assert.equal(roundHalfUpBigInt(-3n, 2n), -2n);
  assert.equal(roundSymmetricCents(2.5), 3);
  assert.equal(roundSymmetricCents(-2.5), -3);
  assert.equal(roundSymmetricCents(-0.5), -1);
});

test('#155 AC-03.1: golden reference fixtures for annuity (arrears & due), terminal value, restoration PV, amortising payment, EIR, and itemised quantity', () => {
  const r6Monthly = annualRateToMonthlyFixed(0.06); // 0.005 exact

  // Annuity in arrears: $1,000.00/mo for 36 months at 6% annual -> 3287101.624... cents
  assert.equal(presentValueAnnuityFixed(100000, r6Monthly, 36, false), 3287102);
  assert.equal(presentValueOfAnnuity(100000, 0.005, 36, false), 3287102);

  // Annuity due (in advance): $1,000.00/mo for 36 months at 6% annual -> 3303537.132... cents
  assert.equal(presentValueAnnuityFixed(100000, r6Monthly, 36, true), 3303537);
  assert.equal(presentValueOfAnnuity(100000, 0.005, 36, true), 3303537);

  // Terminal / residual value: $10,000.00 discounted 36 months at 6% annual -> 835644.918... cents
  assert.equal(discountAmountFixed(1000000, r6Monthly, 36), 835645);

  // Restoration provision: $50,000.00 discounted 60 months at 6% annual -> 3706860.961... cents
  assert.equal(discountAmountFixed(5000000, r6Monthly, 60), 3706861);
  const rou = computeInitialRouValuation({
    pvLeasePaymentsCents: 3287102,
    conditions: [
      { conditionType: 'RESTORATION_PROVISION', amountCents: 5000000, isFutureValue: true, discountRateAnnual: 0.06 },
    ],
    discountRateAnnual: 0.06,
    termMonths: 60,
  });
  assert.equal(rou.restorationProvisionPvCents, 3706861);
  assert.equal(rou.conditions[0].pvCents, 3706861);
  assert.equal(rou.initialRouAssetCents, 3287102 + 3706861);

  // Amortising payment: $100,000.00 over 36 months at 6% annual -> 304219.374... cents
  assert.equal(amortizingPaymentFixed(10000000, rateBpsToMonthlyFixed(600), 36), 304219);

  // EIR solve: $100,000 principal, $1,000 fee (net carrying $99,000), 6% nominal over 36 months
  const sched = buildTrancheSchedule({
    startDate: '2026-07-01',
    principalCents: 10000000,
    establishmentFeeCents: 100000,
    annualRateBps: 600,
    termMonths: 36,
    repaymentType: 'AMORTIZING',
  });
  const eirAnnual = computeEffectiveInterestRateAnnual(9900000, sched);
  assert.ok(eirAnnual > 0.066 && eirAnnual < 0.068, `Expected EIR ~6.69%, got ${eirAnnual}`);
  const flows = sched.map((r) => r.interestCents + r.principalRepaymentCents);
  const solvedMonthlyFixed = solvePeriodicRateBisectionFixed(9900000, flows);
  const pvCheck = presentValueCashFlowsFixed(flows, solvedMonthlyFixed);
  assert.ok(Math.abs(pvCheck - 9900000) <= 1, `PV at solved EIR must match target carrying value: ${pvCheck}`);
  assert.equal(fixedPointToNumber(solvedMonthlyFixed * 12n, 6), eirAnnual);

  // Itemised ledger quantity math (exact 4dp BigInt)
  const qty = parseQuantityScaled('2.5');
  assert.equal(multiplyCentsByScaledQuantity(1999, qty), 4998); // 4997.5 -> 4998 symmetric half-up
  assert.equal(divideCentsByScaledQuantity(4998, qty), 1999);
});

test('#155 AC-03.1: property test — loan amortisation schedules conserve principal exactly to zero closing balance', () => {
  const cases = [
    { principalCents: 1000000, annualRateBps: 0, termMonths: 12 },
    { principalCents: 25000000, annualRateBps: 525, termMonths: 24 },
    { principalCents: 100000000, annualRateBps: 675, termMonths: 60 },
    { principalCents: 3333333, annualRateBps: 815, termMonths: 36 },
    { principalCents: 7777777, annualRateBps: 1200, termMonths: 48 },
  ];

  for (const c of cases) {
    const rows = buildTrancheSchedule({
      startDate: '2026-07-01',
      ...c,
      repaymentType: 'AMORTIZING',
    });
    const totalPrincipal = rows.reduce((acc, r) => acc + r.principalRepaymentCents, 0);
    assert.equal(totalPrincipal, c.principalCents, `Principal conservation failed for ${JSON.stringify(c)}`);
    assert.equal(rows[rows.length - 1].closingPrincipalCents, 0, 'Final closing balance must be zero');
  }
});

test('#155 AC-03.1: static guard rejects Math.pow and parseFloat in migrated money-path files', () => {
  // Non-money exceptions (explicitly excluded): apps/loans/outbox-dispatcher.js and apps/leasing/outbox-dispatcher.js (retry backoff only).
  const guardedMoneyFiles = [
    'packages/shared-runtime/money.js',
    'packages/shared-runtime/fixed-point-finance.js',
    'apps/leasing/accounting-engine.js',
    'apps/leasing/enterprise-service.js',
    'apps/loans/corporate-debt-service.js',
    'apps/loans/valuation-and-tax-tools.js',
  ];

  for (const relPath of guardedMoneyFiles) {
    const src = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
    assert.doesNotMatch(src, /\bMath\.pow\s*\(/, `${relPath} must not use float Math.pow() on money paths (#155)`);
    assert.doesNotMatch(src, /\bparseFloat\s*\(/, `${relPath} must not use float parseFloat() on money paths (#155)`);
  }
});
