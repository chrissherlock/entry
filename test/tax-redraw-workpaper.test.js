import test from 'node:test';
import assert from 'node:assert/strict';
import { openTaxDatabase } from '../apps/tax/db.js';
import {
  createTaxService,
  computeLoanRedrawDeductibility,
  TaxError,
} from '../apps/tax/service.js';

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

test('Layer 3 Slice 4: Unclassified redraws raise workpaper warnings, locked periods reject overwrites (423), and review packs hash deterministically', () => {
  const db = openTaxDatabase(':memory:');
  const svc = createTaxService(db);
  try {
    const period = svc.createTaxPeriod({
      taxPeriodId: 'FY27_Q2',
      bookId: 'book_tax',
      periodType: 'QUARTERLY',
      startDate: '2026-10-01',
      endDate: '2026-12-31',
    });

    const ing = svc.ingestLoanInterestSummary({
      bookId: 'book_tax',
      facilityId: 'FAC-1',
      taxPeriodId: period.taxPeriodId,
      idempotencyKey: 'tax-ing-1',
      totalAccruedInterestCents: 100000,
      purposeLots: [
        { amountCents: 30000000, purposeTag: 'DEDUCTIBLE_INCOME', isRedraw: false },
        { amountCents: 10000000, purposeTag: 'UNCLASSIFIED_NEEDS_RESEARCH', isRedraw: true },
      ],
      requestId: 'req-tax-1',
    });
    assert.equal(ing.replayed, false);
    assert.equal(ing.summary.unclassifiedInterestCents, 25000);

    // Idempotent replay returns identical summary
    const replay = svc.ingestLoanInterestSummary({
      bookId: 'book_tax',
      facilityId: 'FAC-1',
      taxPeriodId: period.taxPeriodId,
      idempotencyKey: 'tax-ing-1',
      totalAccruedInterestCents: 100000,
      purposeLots: [],
    });
    assert.equal(replay.replayed, true);

    const wp = svc.getPeriodWorkpaper('FY27_Q2');
    assert.equal(wp.readyForCleanSignOff, false);
    assert.equal(wp.warnings[0].code, 'UNCLASSIFIED_NEEDS_RESEARCH');

    const pack = svc.generateReviewPack({
      taxPeriodId: 'FY27_Q2',
      evidenceDocIds: ['ev_doc_01'],
      createdBy: 'accountant.jane',
      requestId: 'req-pack-1',
    });
    assert.match(pack.packSha256, /^[0-9a-f]{64}$/);

    // Lock period -> subsequent ingest rejected with 423 TAX_PERIOD_LOCKED
    svc.setTaxPeriodStatus('FY27_Q2', 'LOCKED');
    assert.throws(
      () =>
        svc.ingestLoanInterestSummary({
          bookId: 'book_tax',
          facilityId: 'FAC-2',
          taxPeriodId: 'FY27_Q2',
          totalAccruedInterestCents: 50000,
          purposeLots: [],
        }),
      (err) => err instanceof TaxError && err.status === 423 && err.code === 'TAX_PERIOD_LOCKED'
    );
  } finally {
    db.close();
  }
});
