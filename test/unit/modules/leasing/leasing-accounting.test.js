import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyAndMeasureLease,
  computeCurrentNonCurrentSplit,
  computeInitialRouValuation,
} from '../../../../apps/leasing/accounting-engine.js';

import {
  LeaseProfileError,
  assertSupportedLeaseProfile,
  resolveLowValueExemptionThreshold,
  estimateAtoMinimumResidual,
  buildResidualMeasurementRecord,
} from '../../../../apps/leasing/accounting-profiles.js';

test('#62: Supported profiles pass while deferred and unknown lease structures are explicitly rejected', () => {
  const comm = assertSupportedLeaseProfile('AU_COMMERCIAL_LESSEE_AASB16');
  assert.equal(comm.status, 'SUPPORTED');
  assert.equal(comm.jurisdiction, 'AU');

  const nov = assertSupportedLeaseProfile('AU_NOVATED_PACKAGING');
  assert.equal(nov.status, 'SUPPORTED');

  for (const deferred of [
    'LESSOR_FINANCE_OPERATING',
    'LEVERAGED_LEASE',
    'SYNTHETIC_LEASE',
    'SECURITISATION_DISCOUNTING',
    'CROSS_BORDER_MULTI_CURRENCY',
  ]) {
    assert.throws(
      () => assertSupportedLeaseProfile(deferred),
      (err) => err instanceof LeaseProfileError && err.code === 'DEFERRED_LEASE_PROFILE'
    );
  }

  assert.throws(
    () => assertSupportedLeaseProfile('AMBIGUOUS_HYBRID_LEASE'),
    (err) => err instanceof LeaseProfileError && err.code === 'UNSUPPORTED_LEASE_PROFILE'
  );
});

test('#62: ATO residual estimates are strictly marked isEstimate: true and never overwrite contractual residual', () => {
  const ato = estimateAtoMinimumResidual({ vehicleCostCents: 5000000, termYears: 3 });
  assert.equal(ato.isEstimate, true);
  assert.equal(ato.ratePct, 46.88);
  assert.equal(ato.amountCents, 2344000);

  // Contractual residual is null when unset — ATO estimate must NOT populate or overwrite it
  const recUnset = buildResidualMeasurementRecord({
    contractualResidualCents: null,
    atoEstimate: ato,
  });
  assert.equal(recUnset.contractualResidualCents, null);
  assert.equal(recUnset.atoEstimatedResidual.isEstimate, true);
  assert.equal(recUnset.atoEstimatedResidual.amountCents, 2344000);

  // When contractual residual is set, all four measurement fields stay distinct
  const recSet = buildResidualMeasurementRecord({
    contractualResidualCents: 2500000,
    atoEstimate: ato,
    earlyPayoutQuoteCents: 3120000,
    accountingResidualAssumptionCents: 2500000,
  });
  assert.equal(recSet.contractualResidualCents, 2500000);
  assert.equal(recSet.earlyPayoutQuoteCents, 3120000);
  assert.equal(recSet.atoEstimatedResidual.amountCents, 2344000);
});

test('#62: Low-value exemption thresholds resolve by standard, jurisdiction, and effective date (never hardcoded USD)', () => {
  const auPolicy = resolveLowValueExemptionThreshold({
    standard: 'AASB16_IFRS16',
    jurisdiction: 'AU',
    effectiveDate: '2026-07-01',
  });
  assert.equal(auPolicy.currency, 'AUD');
  assert.equal(auPolicy.thresholdCents, 750000);

  const ascPolicy = resolveLowValueExemptionThreshold({
    standard: 'ASC842',
    jurisdiction: 'US',
    effectiveDate: '2026-07-01',
  });
  assert.equal(ascPolicy.thresholdCents, 0);

  // Custom effective-dated policy override wins over older default
  const custom = resolveLowValueExemptionThreshold({
    standard: 'AASB16_IFRS16',
    jurisdiction: 'AU',
    effectiveDate: '2027-01-01',
    customPolicies: [
      {
        standard: 'AASB16_IFRS16',
        jurisdiction: 'AU',
        effectiveFrom: '2026-07-01',
        currency: 'AUD',
        thresholdCents: 1000000,
        shortTermMaxMonths: 12,
        source: 'Board policy FY27',
      },
    ],
  });
  assert.equal(custom.thresholdCents, 1000000);
});

test('ERP.Leasing Remediation §3.3: AASB 16.24 complete initial RoU formula and balanced Day-1 journal', () => {
  const val = computeInitialRouValuation({
    pvLeasePaymentsCents: 3_000_000, // $30,000 PV lease liability
    discountRateAnnual: 0.06,
    termMonths: 36,
    conditions: [
      { conditionType: 'INITIAL_DIRECT_COST', amountCents: 150_000, sourceModule: 'PAYABLES', sourceRef: 'BILL-101' },
      { conditionType: 'PREPAID_RENT', amountCents: 100_000, sourceModule: 'TREASURY', sourceRef: 'TX-202' },
      { conditionType: 'LEASE_INCENTIVE', amountCents: 200_000, sourceModule: 'TREASURY', sourceRef: 'TX-203' },
      // Future make-good cost of $250,000 discounted at 6% over 36 months -> PV = round(250000 / (1.005^36)) = 208911
      { conditionType: 'RESTORATION_PROVISION', amountCents: 250_000, isFutureValue: true, sourceModule: 'MANUAL' },
    ],
  });

  // Independent discounted restoration value: $2,500.00 / 1.005^36 = $2,089.11.
  assert.equal(val.restorationProvisionPvCents, 208_911);
  assert.equal(val.initialRouAssetCents, 3_258_911);
  assert.deepEqual(val.initialJournal.lines, [
    { role: 'ROU_ASSET', side: 'DEBIT', amountCents: 3_258_911 },
    { role: 'LEASE_INCENTIVE_RECEIVABLE_OR_CASH', side: 'DEBIT', amountCents: 200_000 },
    { role: 'LEASE_LIABILITY', side: 'CREDIT', amountCents: 3_000_000 },
    { role: 'INITIAL_DIRECT_COSTS_PAYABLE_OR_CASH', side: 'CREDIT', amountCents: 150_000 },
    { role: 'PREPAID_RENT_OR_CASH', side: 'CREDIT', amountCents: 100_000 },
    { role: 'RESTORATION_PROVISION_LIABILITY', side: 'CREDIT', amountCents: 208_911 },
  ]);
  assert.equal(val.initialJournal.balanced, true, 'Day-1 capitalization journal must balance across all 5 components');
  assert.equal(val.initialJournal.totalDebitsCents, 3_458_911);
  assert.equal(val.initialJournal.totalCreditsCents, 3_458_911);
});

test('#59 [AASB16-LESSEE-SCHEDULE-003]: AASB 16 / IFRS 16 lease schedule conserves PV liability, effective interest, and straight-line ROU amortization to $0.00', () => {
  const fixture = {
    id: 'AASB16-LESSEE-SCHEDULE-003',
    standard: 'AASB 16 / IFRS 16 Leases',
    jurisdiction: 'AU',
    policyVersion: '2026.1',
    reviewer: 'Entry Accounting Review Board (AU)',
  };
  assert.ok(fixture.id && fixture.standard && fixture.jurisdiction && fixture.policyVersion && fixture.reviewer);
  // Worked example: 12 monthly payments of $1,000.00 in arrears at 6% annual IBR, $600 initial direct costs
  const paymentCents = 100000;
  const periods = 12;
  const annualRate = 0.06;
  const initialDirectCostsCents = 60000;

  // Independent annuity-in-arrears calculation: 100,000 × (1 − 1.005^-12) / 0.005
  // = 1,161,893.20668... cents, rounded once to 1,161,893 cents ($11,618.93).
  // Deliberately do not calculate the expected value with the production PV helper.
  const expectedInitialLiabilityCents = 1_161_893;

  const measured = classifyAndMeasureLease({
    accountingStandard: 'AASB16_IFRS16',
    role: 'LESSEE',
    termMonths: periods,
    monthlyPaymentCents: paymentCents,
    discountRateAnnual: annualRate,
    paymentTiming: 'ARREARS',
    startDate: '2026-07-01',
    initialDirectCostsCents,
  });
  const schedule = measured.schedule;

  assert.equal(measured.initialLiabilityCents, expectedInitialLiabilityCents);
  assert.equal(measured.initialRouAssetCents, expectedInitialLiabilityCents + initialDirectCostsCents);
  assert.equal(schedule.length, 12);
  // First month: $11,618.93 × 0.5% = $58.09465 -> $58.09 interest;
  // $941.91 reduces the liability to $10,677.02.
  assert.equal(schedule[0].interestExpenseCents, 5_809);
  assert.equal(schedule[0].principalReductionCents, 94_191);
  assert.equal(schedule[0].closingLiabilityCents, 1_067_702);
  let totalPayment = 0;
  let totalInterest = 0;
  let totalPrincipal = 0;
  let totalAmort = 0;
  for (const row of schedule) {
    assert.equal(
      row.interestExpenseCents + row.principalReductionCents,
      row.leasePaymentCents,
      `Period ${row.periodNo}: interest + principal must exactly equal payment`
    );
    totalPayment += row.leasePaymentCents;
    totalInterest += row.interestExpenseCents;
    totalPrincipal += row.principalReductionCents;
    totalAmort += row.rouAmortizationCents;
  }

  assert.equal(totalPayment, paymentCents * periods);
  assert.equal(totalPrincipal, expectedInitialLiabilityCents, 'Cumulative principal reductions must equal the independently calculated initial liability exactly');
  assert.equal(schedule[schedule.length - 1].closingLiabilityCents, 0, 'Closing lease liability at maturity must be $0.00');
  assert.equal(totalAmort, expectedInitialLiabilityCents + initialDirectCostsCents, 'Cumulative ROU amortization must equal initial ROU asset');
  assert.equal(schedule[schedule.length - 1].closingRouAssetCents, 0, 'Closing ROU asset at maturity must be $0.00');
});

test('AASB 16 current/non-current split classifies all principal due in the next twelve months as current', () => {
  const schedule = [
    { periodNo: 24, periodDate: '2028-06-30', openingLiabilityCents: 1_000_000, closingLiabilityCents: 1_000_000 },
    { periodNo: 25, periodDate: '2028-07-31', openingLiabilityCents: 1_000_000, closingLiabilityCents: 916_667 },
    { periodNo: 26, periodDate: '2028-08-31', openingLiabilityCents: 916_667, closingLiabilityCents: 833_334 },
    { periodNo: 27, periodDate: '2028-09-30', openingLiabilityCents: 833_334, closingLiabilityCents: 750_001 },
    { periodNo: 28, periodDate: '2028-10-31', openingLiabilityCents: 750_001, closingLiabilityCents: 666_668 },
    { periodNo: 29, periodDate: '2028-11-30', openingLiabilityCents: 666_668, closingLiabilityCents: 583_335 },
    { periodNo: 30, periodDate: '2028-12-31', openingLiabilityCents: 583_335, closingLiabilityCents: 500_002 },
    { periodNo: 31, periodDate: '2029-01-31', openingLiabilityCents: 500_002, closingLiabilityCents: 416_669 },
    { periodNo: 32, periodDate: '2029-02-28', openingLiabilityCents: 416_669, closingLiabilityCents: 333_336 },
    { periodNo: 33, periodDate: '2029-03-31', openingLiabilityCents: 333_336, closingLiabilityCents: 250_003 },
    { periodNo: 34, periodDate: '2029-04-30', openingLiabilityCents: 250_003, closingLiabilityCents: 166_670 },
    { periodNo: 35, periodDate: '2029-05-31', openingLiabilityCents: 166_670, closingLiabilityCents: 83_337 },
    { periodNo: 36, periodDate: '2029-06-30', openingLiabilityCents: 83_337, closingLiabilityCents: 0 },
  ];

  const split = computeCurrentNonCurrentSplit(schedule, '2028-06-30');
  assert.equal(split.horizonDate, '2029-06-30');
  assert.equal(split.carryingLiabilityCents, 1_000_000);
  assert.equal(split.currentLiabilityCents, split.carryingLiabilityCents);
  assert.equal(split.nonCurrentLiabilityCents, 0);
  assert.equal(split.autoReverseDate, '2028-07-01');

  const empty = computeCurrentNonCurrentSplit([], '2028-06-30');
  assert.equal(empty.carryingLiabilityCents, 0);
  assert.equal(empty.currentLiabilityCents, 0);
  assert.equal(empty.nonCurrentLiabilityCents, 0);
});

