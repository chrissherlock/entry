import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDailyBalanceTimeline,
  computeExpectedDailyInterest,
  generateLoanSchedule,
  reconcileStatementPeriod,
} from '../../../../src/models/finance/loan-audit-engine.js';

test('Loan Audit Engine: 100% and partial (50%) offset_ratio reduce net principal accurately', () => {
  const entries = [
    {
      id: 1,
      entryDate: '2026-07-01',
      entryType: 'opening',
      lines: [
        { accountId: 10, debitCents: 0, creditCents: 40000000 }, // $400,000 loan
        { accountId: 20, debitCents: 10000000, creditCents: 0 }, // $100,000 offset
      ],
    },
  ];
  const rates = [{ id: 1, effectiveDate: '2026-07-01', annualRatePct: 6.0, rateType: 'variable' }];

  const full = generateLoanSchedule({
    facilityConfig: { loanAccountId: 10, dayCountBasis: '365', offsetCapMode: 'cap_at_loan' },
    ratePeriods: rates,
    offsetLinks: [{ offsetAccountId: 20, offsetRatio: 1.0 }],
    entries,
    startDate: '2026-07-01',
    endDate: '2026-07-10',
  });

  assert.equal(full.rows.length, 10);
  assert.equal(full.rows[0].closingLoanBalance, 400000);
  assert.equal(full.rows[0].qualifyingOffsetBalance, 100000);
  assert.equal(full.rows[0].netPrincipal, 300000);
  const expectedOneDayFull = 300000 * (0.06 / 365);
  assert.ok(Math.abs(full.rows[0].expectedInterest - expectedOneDayFull) < 1e-9);

  const partial = generateLoanSchedule({
    facilityConfig: { loanAccountId: 10, dayCountBasis: '365', offsetCapMode: 'cap_at_loan' },
    ratePeriods: rates,
    offsetLinks: [{ offsetAccountId: 20, offsetRatio: 0.5 }],
    entries,
    startDate: '2026-07-01',
    endDate: '2026-07-10',
  });

  assert.equal(partial.rows[0].qualifyingOffsetBalance, 50000);
  assert.equal(partial.rows[0].netPrincipal, 350000);
  const expectedOneDayPartial = 350000 * (0.06 / 365);
  assert.ok(Math.abs(partial.rows[0].expectedInterest - expectedOneDayPartial) < 1e-9);
});

test('Loan Audit Engine: offset exceeding loan balance respects cap_at_loan vs allow_negative_net', () => {
  const timelineRow = {
    scheduleDate: '2026-07-01',
    openingLoanBalance: 50000,
    loanMovements: 0,
    closingLoanBalance: 50000,
    openingOffsetBalance: 80000,
    offsetMovements: 0,
    closingOffsetBalance: 80000,
    closingOffsetByAccount: { 20: 80000 },
    sourceEntryIds: [],
  };
  const ratePeriod = { id: 1, effectiveDate: '2026-07-01', annualRatePct: 6.0 };
  const offsetLinks = [{ offsetAccountId: 20, offsetRatio: 1.0 }];

  const capped = computeExpectedDailyInterest({
    timelineRow,
    ratePeriod,
    offsetLinks,
    dayCountBasis: '365',
    offsetCapMode: 'cap_at_loan',
  });
  assert.equal(capped.netPrincipal, 0);
  assert.equal(capped.expectedInterest, 0);

  const uncapped = computeExpectedDailyInterest({
    timelineRow,
    ratePeriod,
    offsetLinks,
    dayCountBasis: '365',
    offsetCapMode: 'allow_negative_net',
  });
  assert.equal(uncapped.netPrincipal, -30000);
  assert.ok(uncapped.expectedInterest < 0);
});

test('Loan Audit Engine: mid-period interest rate changes apply on exact effective date', () => {
  const entries = [
    {
      id: 1,
      entryDate: '2026-07-01',
      entryType: 'opening',
      lines: [{ accountId: 10, debitCents: 0, creditCents: 36500000 }], // $365,000
    },
  ];
  const rates = [
    { id: 1, effectiveDate: '2026-07-01', annualRatePct: 6.0 },
    { id: 2, effectiveDate: '2026-07-06', annualRatePct: 6.5 },
  ];

  const sched = generateLoanSchedule({
    facilityConfig: { loanAccountId: 10, dayCountBasis: '365' },
    ratePeriods: rates,
    offsetLinks: [],
    entries,
    startDate: '2026-07-01',
    endDate: '2026-07-10',
  });

  // Days 1..5 at 6.0% on $365,000 => $60/day * 5 = $300
  // Days 6..10 at 6.5% on $365,000 => $65/day * 5 = $325
  assert.equal(sched.rows[4].annualRatePct, 6.0);
  assert.equal(sched.rows[4].rateChanged, false);
  assert.equal(sched.rows[5].scheduleDate, '2026-07-06');
  assert.equal(sched.rows[5].annualRatePct, 6.5);
  assert.equal(sched.rows[5].rateChanged, true);
  assert.equal(sched.rows[5].isChangeDay, true);
  assert.equal(sched.summary.expectedInterestUnroundedHalfUpCent, 625.0);
});

test('Loan Audit Engine: leap year day_count_basis (365 vs 366 vs actual_365_366)', () => {
  const entries = [
    {
      id: 1,
      entryDate: '2024-02-01',
      entryType: 'opening',
      lines: [{ accountId: 10, debitCents: 0, creditCents: 36600000 }], // $366,000
    },
  ];
  const rates = [{ id: 1, effectiveDate: '2024-01-01', annualRatePct: 3.66 }];

  const basis365 = generateLoanSchedule({
    facilityConfig: { loanAccountId: 10, dayCountBasis: '365' },
    ratePeriods: rates,
    offsetLinks: [],
    entries,
    startDate: '2024-02-28',
    endDate: '2024-02-29',
  });
  const basis366 = generateLoanSchedule({
    facilityConfig: { loanAccountId: 10, dayCountBasis: '366' },
    ratePeriods: rates,
    offsetLinks: [],
    entries,
    startDate: '2024-02-28',
    endDate: '2024-02-29',
  });
  const basisActual = generateLoanSchedule({
    facilityConfig: { loanAccountId: 10, dayCountBasis: 'actual_365_366' },
    ratePeriods: rates,
    offsetLinks: [],
    entries,
    startDate: '2024-02-28',
    endDate: '2024-02-29',
  });

  assert.equal(basis365.rows[0].dayDivisor, 365);
  assert.equal(basis366.rows[0].dayDivisor, 366);
  assert.equal(basisActual.rows[0].dayDivisor, 366); // 2024 is leap year
  assert.ok(Math.abs(basis366.rows[0].expectedInterest - 36.6) < 1e-9);
  assert.ok(basis365.rows[0].expectedInterest > basis366.rows[0].expectedInterest);
});

test('Loan Audit Engine: cutoffMode next_business_day shifts Friday deposit to Monday', () => {
  // 2026-07-03 is a Friday; next business day is Monday 2026-07-06
  const entries = [
    {
      id: 1,
      entryDate: '2026-07-01',
      entryType: 'opening',
      lines: [
        { accountId: 10, debitCents: 0, creditCents: 30000000 },
        { accountId: 20, debitCents: 1000000, creditCents: 0 },
      ],
    },
    {
      id: 2,
      entryDate: '2026-07-03',
      entryType: 'standard',
      lines: [{ accountId: 20, debitCents: 500000, creditCents: 0 }], // +$5,000 offset deposit on Friday
    },
  ];

  const sameDay = buildDailyBalanceTimeline({
    entries,
    startDate: '2026-07-01',
    endDate: '2026-07-07',
    cutoffMode: 'same_day',
    loanAccountId: 10,
    offsetLinks: [{ offsetAccountId: 20, offsetRatio: 1.0 }],
  });
  const nextBiz = buildDailyBalanceTimeline({
    entries,
    startDate: '2026-07-01',
    endDate: '2026-07-07',
    cutoffMode: 'next_business_day',
    loanAccountId: 10,
    offsetLinks: [{ offsetAccountId: 20, offsetRatio: 1.0 }],
  });

  // Same-day applies on Fri 2026-07-03 (index 2)
  assert.equal(sameDay[2].closingOffsetBalance, 15000);
  // Next-business-day still $10,000 on Fri/Sat/Sun, becomes $15,000 on Mon 2026-07-06 (index 5)
  assert.equal(nextBiz[2].closingOffsetBalance, 10000);
  assert.equal(nextBiz[4].closingOffsetBalance, 10000);
  assert.equal(nextBiz[5].scheduleDate, '2026-07-06');
  assert.equal(nextBiz[5].closingOffsetBalance, 15000);
});

test('Loan Audit Engine: statement variance detection and tolerance classification', () => {
  const scheduleRows = Array.from({ length: 30 }, (_, idx) => ({
    scheduleDate: `2026-07-${String(idx + 1).padStart(2, '0')}`,
    expectedInterest: 50.004, // unrounded sum = 1500.12, daily cent-rounded = 30 * 50.00 = 1500.00
    expectedInterestCentRounded: 50.0,
  }));

  const matched = reconcileStatementPeriod({
    scheduleRows,
    actualInterestCharged: 1500.13, // +$0.01 diff (within $0.02 tolerance)
    toleranceCents: 2,
  });
  assert.equal(matched.status, 'matched');
  assert.equal(matched.expectedInterestUnroundedHalfUpCent, 1500.12);
  assert.equal(matched.expectedInterestDailyCentRoundedSum, 1500.0);
  assert.equal(matched.roundingDifference, -0.12);
  assert.equal(matched.varianceAmount, 0.01);

  const flagged = reconcileStatementPeriod({
    scheduleRows,
    actualInterestCharged: 1512.5,
    toleranceCents: 2,
  });
  assert.equal(flagged.status, 'variance_flagged');
  assert.equal(flagged.varianceAmount, 12.38);
});
