import test from 'node:test';
import assert from 'node:assert/strict';
import { openLoanDatabase } from '../../../../apps/loans/db.js';
import { createCorporateLoanService } from '../../../../apps/loans/corporate-debt-service.js';

test('Entry.Loan Remediation §3.2: Master Facility revolving headroom, syndicate splits, and undrawn commitment fees', () => {
  const db = openLoanDatabase(':memory:');
  const svc = createCorporateLoanService(db);
  try {
    const fac = svc.createMasterFacility({
      facilityCode: 'RCF-SYND-01',
      name: 'Syndicated Working Capital Facility',
      facilityType: 'REVOLVING',
      totalCommitmentCents: 10_000_000_00, // $10M
      expiryDate: '2030-06-30',
      undrawnCommitmentFeeBps: 75, // 0.75% p.a.
      dayCountBasis: 'ACT_365',
      syndicateLenders: [
        { lenderName: 'CBA (Agent)', shareBps: 5000, isAgent: true },
        { lenderName: 'NAB', shareBps: 3000 },
        { lenderName: 'ANZ', shareBps: 2000 },
      ],
    });
    assert.equal(fac.availableLimitCents, 10_000_000_00);

    // Draw Tranche 1 ($4M)
    const t1 = svc.drawTranche(fac.id, {
      trancheCode: 'RCF-T1',
      drawdownDate: '2026-07-01',
      principalCents: 4_000_000_00,
      establishmentFeeCents: 40_000_00, // $40k fee -> EIR > 6.00%
      annualRateBps: 600,
      termMonths: 36,
      repaymentType: 'AMORTIZING',
    });
    assert.equal(t1.facility.availableLimitCents, 6_000_000_00);
    assert.ok(t1.originalEirAnnual > 0.06, 'EIR must reflect upfront establishment fee');
    assert.equal(t1.syndicateAdvices.reduce((s, a) => s + a.amountCents, 0), 4_000_000_00);

    // Exceeding available limit ($7M > $6M available) must fail with 409 FACILITY_LIMIT_EXCEEDED
    assert.throws(
      () =>
        svc.drawTranche(fac.id, {
          trancheCode: 'RCF-OVER',
          drawdownDate: '2026-07-02',
          principalCents: 7_000_000_00,
          annualRateBps: 600,
          termMonths: 12,
        }),
      (err) => err.status === 409 && err.code === 'FACILITY_LIMIT_EXCEEDED'
    );

    // Undrawn commitment fee over 30 days on $6M at 75 bps (ACT/365)
    const fee = svc.accrueUndrawnCommitmentFee(fac.id, {
      fromDate: '2026-07-01',
      toDate: '2026-07-30',
      emitOutbox: true,
    });
    // Independent ACT/365 result: $6,000,000 × 0.75% × 30 / 365 = $3,698.63.
    const expectedFee = 369_863;
    assert.equal(fee.days, 30);
    assert.equal(fee.commitmentFeeCents, expectedFee);
    assert.equal(fee.syndicateAdvices.reduce((s, a) => s + a.amountCents, 0), expectedFee);

    // Repay $1M -> headroom restores from $6M to $7M
    const rep = svc.repayTranchePrincipal(t1.tranche.id, {
      repaymentDate: '2026-08-01',
      principalCents: 1_000_000_00,
      interestCents: 20_000_00,
    });
    assert.equal(rep.facility.availableLimitCents, 7_000_000_00);
    assert.equal(rep.syndicateAdvices.reduce((s, a) => s + a.amountCents, 0), 1_020_000_00);
  } finally {
    db.close();
  }
});

test('Entry.Loan Remediation §3.1: Current vs. Non-Current reclassification and AASB 101.74 covenant breach rule', () => {
  const db = openLoanDatabase(':memory:');
  const svc = createCorporateLoanService(db);
  try {
    const fac = svc.createMasterFacility({
      facilityCode: 'TERM-RECLASS-01',
      name: 'Equipment Term Loan',
      facilityType: 'TERM',
      totalCommitmentCents: 5_000_000_00,
      expiryDate: '2030-06-30',
    });
    svc.drawTranche(fac.id, {
      trancheCode: 'TERM-T1',
      drawdownDate: '2026-07-01',
      principalCents: 3_600_000_00,
      annualRateBps: 600,
      termMonths: 36,
      repaymentType: 'AMORTIZING',
    });

    // Normal split as of 2027-06-30: both Current and Non-Current > 0, zero net impact
    const normal = svc.reclassifyLoanLiabilities({ asOfDate: '2027-06-30' });
    // Independent monthly amortization vector: $3.6m at 6% nominal, 36 months;
    // rounded monthly payment is $109,518.97. At the reporting date, the
    // carrying balance is $2,567,742.30 and next-12-month principal is $1,192,605.37.
    assert.equal(normal.totalCarryingCents, 256_774_230);
    assert.equal(normal.totalCurrentCents, 119_260_537);
    assert.equal(normal.totalNonCurrentCents, 137_513_693);
    assert.equal(normal.netImpactCents, 0);
    assert.equal(normal.covenantBreachReclassifiedCount, 0);
    assert.equal(normal.autoReverseDate, '2027-07-01');

    // Unresolved covenant breach without pre-balance-date waiver -> 100% Current per AASB 101.74
    svc.setFacilityCovenantStatus(fac.id, { breachActive: true, waiverDate: null });
    const breached = svc.reclassifyLoanLiabilities({ asOfDate: '2027-06-30', emitOutbox: false });
    assert.equal(breached.covenantBreachReclassifiedCount, 1);
    assert.equal(breached.totalCurrentCents, breached.totalCarryingCents);
    assert.equal(breached.totalNonCurrentCents, 0);

    // Pre-balance-date waiver (2027-06-28 <= 2027-06-30) restores Non-Current presentation
    svc.setFacilityCovenantStatus(fac.id, { breachActive: true, waiverDate: '2027-06-28' });
    const waived = svc.reclassifyLoanLiabilities({ asOfDate: '2027-06-30', emitOutbox: false });
    assert.equal(waived.covenantBreachReclassifiedCount, 0);
    assert.ok(waived.totalNonCurrentCents > 0);
  } finally {
    db.close();
  }
});

test('Entry.Loan Remediation §3.3: AASB 9.3.3.2 10% modification test (extinguishment vs non-substantial) and early payoff', () => {
  const db = openLoanDatabase(':memory:');
  const svc = createCorporateLoanService(db);
  try {
    const fac = svc.createMasterFacility({
      facilityCode: 'MOD-FAC-01',
      name: 'Corporate Refi Facility',
      facilityType: 'TERM',
      totalCommitmentCents: 20_000_000_00,
      expiryDate: '2035-06-30',
    });

    // Tranche A: small rate tweak (6.0% -> 6.25%) -> < 10% PV delta -> NON_SUBSTANTIAL_MODIFICATION
    const tA = svc.drawTranche(fac.id, {
      trancheCode: 'MOD-TA',
      drawdownDate: '2026-07-01',
      principalCents: 1_000_000_00,
      annualRateBps: 600,
      termMonths: 36,
      repaymentType: 'BULLET',
    });
    const origEirA = tA.originalEirAnnual;
    const nonSub = svc.applyLoanModification(tA.tranche.id, {
      modificationType: 'REFINANCING_MODIFICATION',
      effectiveDate: '2027-07-01',
      revisedAnnualRateBps: 625,
      revisedTermMonths: 24,
      reason: 'Minor margin reset',
    }, { userId: 'loan-maker', approvedBy: 'loan-checker' });
    assert.equal(nonSub.isSubstantialModification, false);
    assert.equal(nonSub.accountingTreatment, 'NON_SUBSTANTIAL_MODIFICATION');
    // Independent PV at original 6% EIR: $1,004,700.52 vs $1,000,000 carrying value.
    assert.equal(nonSub.newPvAtOrigEirCents, 100_470_052);
    assert.equal(nonSub.pvDeltaPct, 0.004701);
    assert.equal(nonSub.pnlGainLossCents, -470_052);
    const afterA = db.prepare('SELECT original_eir_annual FROM loan_tranches WHERE id = ?').get(tA.tranche.id);
    assert.equal(afterA.original_eir_annual, origEirA, 'Non-substantial modification must retain original EIR');

    // Tranche B: major refinancing (6.0% -> 14.0% over 60m bullet) -> >= 10% PV delta -> EXTINGUISHMENT
    const tB = svc.drawTranche(fac.id, {
      trancheCode: 'MOD-TB',
      drawdownDate: '2026-07-01',
      principalCents: 1_000_000_00,
      establishmentFeeCents: 20_000_00,
      annualRateBps: 600,
      termMonths: 60,
      repaymentType: 'BULLET',
    });
    const sub = svc.applyLoanModification(tB.tranche.id, {
      modificationType: 'REFINANCING_MODIFICATION',
      effectiveDate: '2027-07-01',
      revisedAnnualRateBps: 1400,
      revisedTermMonths: 60,
      modificationFeeCents: 10_000_00,
      reason: 'Substantial debt restructure',
    }, { userId: 'loan-maker', approvedBy: 'loan-checker' });
    assert.equal(sub.isSubstantialModification, true);
    assert.equal(sub.accountingTreatment, 'EXTINGUISHMENT');
    // Independent original-EIR PV for the 14% bullet refinancing is $1,330,977.82.
    assert.equal(sub.newPvAtOrigEirCents, 133_097_782);
    assert.equal(sub.pvDeltaPct, 0.353078);
    assert.equal(sub.feeWriteoffCents, 1_633_337);
    assert.equal(sub.pnlGainLossCents, -2_633_337);

    // Tranche C: Early full payoff with break cost & remaining unamortized fee write-off
    const tC = svc.drawTranche(fac.id, {
      trancheCode: 'MOD-TC',
      drawdownDate: '2026-07-01',
      principalCents: 500_000_00,
      establishmentFeeCents: 12_000_00,
      annualRateBps: 600,
      termMonths: 24,
      repaymentType: 'AMORTIZING',
    });
    const fullPayoff = svc.applyLoanModification(tC.tranche.id, {
      modificationType: 'EARLY_REPAYMENT_FULL',
      effectiveDate: '2027-07-02',
      breakCostCents: 5_000_00,
      reason: 'Early retirement from cash surplus',
    }, { userId: 'loan-maker', approvedBy: 'loan-checker' });
    assert.throws(() => svc.applyLoanModification(tC.tranche.id, {
      modificationType: 'EARLY_REPAYMENT_FULL', effectiveDate: '2027-07-02', operationKey: 'no-approval-test',
    }, { userId: 'loan-maker' }), (err) => err.status === 403 && err.code === 'LOAN_MODIFICATION_APPROVAL_REQUIRED');
    assert.throws(() => svc.applyLoanModification(tC.tranche.id, {
      modificationType: 'EARLY_REPAYMENT_FULL', effectiveDate: '2027-07-02', operationKey: 'self-approval-test',
    }, { userId: 'loan-maker', approvedBy: 'loan-maker' }), (err) => err.status === 403 && err.code === 'LOAN_SELF_APPROVAL_FORBIDDEN');
    assert.equal(fullPayoff.feeWriteoffCents, 6_000_00); // 12 of 24 months unamortized
    assert.equal(fullPayoff.pnlGainLossCents, -(5_000_00 + 6_000_00));
    const afterC = db.prepare('SELECT status, outstanding_principal_cents FROM loan_tranches WHERE id = ?').get(tC.tranche.id);
    assert.equal(afterC.status, 'REPAID');
    assert.equal(afterC.outstanding_principal_cents, 0);
  } finally {
    db.close();
  }
});

test('Entry.Loan Remediation §3.4: AASB 7 maturity buckets, AASB 107.44A roll-forward, and Net Debt Summary', () => {
  const db = openLoanDatabase(':memory:');
  const svc = createCorporateLoanService(db);
  try {
    const fac = svc.createMasterFacility({
      facilityCode: 'DISC-FAC-01',
      name: 'Senior Term Debt',
      facilityType: 'TERM',
      totalCommitmentCents: 10_000_000_00,
      expiryDate: '2032-06-30',
    });
    svc.drawTranche(fac.id, {
      trancheCode: 'DISC-T1',
      drawdownDate: '2026-07-01',
      principalCents: 6_000_000_00,
      establishmentFeeCents: 60_000_00,
      annualRateBps: 600,
      termMonths: 60,
      repaymentType: 'AMORTIZING',
    });

    const pack = svc.getStatutoryDisclosurePack({
      fromDate: '2026-07-01',
      toDate: '2027-06-30',
      leaseLiabilitiesCents: 1_500_000_00,
      unrestrictedCashCents: 2_000_000_00,
    });

    assert.ok(pack.maturityAnalysisAasb7.lessThan1YearCents > 0);
    assert.ok(pack.maturityAnalysisAasb7.oneToTwoYearsCents > 0);
    assert.ok(pack.maturityAnalysisAasb7.twoToFiveYearsCents > 0);
    assert.equal(
      pack.maturityAnalysisAasb7.totalUndiscountedCashFlowsCents -
        pack.maturityAnalysisAasb7.impliedFutureInterestAndFeesCents,
      pack.maturityAnalysisAasb7.totalCarryingValueCents
    );

    const rf = pack.financingRollForwardAasb107;
    assert.equal(
      rf.openingBorrowingsCents + rf.cashChanges.netCashFinancingCents + rf.nonCashChanges.totalNonCashCents,
      rf.closingBorrowingsCents,
      'AASB 107.44A financing roll-forward must tie opening + cash + non-cash = closing'
    );

    assert.equal(pack.facilityUtilizationSchedule.length, 1);
    assert.equal(
      pack.netDebtSummary.netDebtCents,
      pack.netDebtSummary.borrowingsCarryingValueCents + 1_500_000_00 - 2_000_000_00
    );
  } finally {
    db.close();
  }
});
