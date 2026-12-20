import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLoanRedrawDeductibility } from '../../../../apps/tax/service.js';

test('Layer 3 Slice 4: Loan redraw tainting ($400k investment + $50k private redraw) and reversed bank error isolation', () => {
  // $400,000 investment + $50,000 private redraw = $450,000 total -> 8889 bps (88.89%) deductible
  // Plus a $25,000 erroneous bank transfer that was reversed -> must NOT taint purpose lots!
  const calc = computeLoanRedrawDeductibility({
    totalAccruedInterestCents: 900000, // $9,000 interest
    purposeLots: [
      { amountCents: 40000000, purposeTag: 'DEDUCTIBLE_INCOME', isRedraw: false },
      { amountCents: 5000000, purposeTag: 'NON_DEDUCTIBLE_PRIVATE', isRedraw: true },
      { amountCents: 2500000, purposeTag: 'NON_DEDUCTIBLE_PRIVATE', isRedraw: true, isReversedBankError: true },
    ],
  });

  assert.equal(calc.activeDeductibleRatioBps, 8889);
  assert.equal(calc.deductibleInterestCents, 800000); // exact 8/9 of $9,000 = $8,000
  assert.equal(calc.nonDeductibleInterestCents, 100000); // exact 1/9 = $1,000
  assert.equal(calc.unclassifiedInterestCents, 0);
  assert.equal(calc.redrawEventsCount, 1);
});
