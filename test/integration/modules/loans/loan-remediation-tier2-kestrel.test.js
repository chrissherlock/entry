import test from 'node:test';
import assert from 'node:assert/strict';
import { openLoanDatabase } from '../../../../apps/loans/db.js';
import { createCorporateLoanService } from '../../../../apps/loans/corporate-debt-service.js';
import {
  addCovenantRule,
  evaluateFacilityCovenants,
  linkTrancheToHedge,
  getFixedVsFloatingExposure,
  registerCollateralLink,
  listCollateralLinks,
  remeasureForeignCurrencyTranche,
  computeBorrowingCostTaxWorkpaper,
  computeIntercompanyLoanElimination,
  simulateLoanRefinance,
  upsertBenchmarkRate,
  runFloatingRateResetBatch,
  runLoanPeriodEndBatch,
  getLoanCriticalDateAlerts,
  attachLoanDocument,
  listLoanDocuments,
} from '../../../../apps/loans/treasury-remediation-tools.js';

test('Entry.Loan Remediation §8 Kestrel Scenarios: Covenants, IRS Hedge Sensitivity, PPSR Collateral, FX & Intercompany Elimination', () => {
  const db = openLoanDatabase(':memory:');
  const corp = createCorporateLoanService(db);
  try {
    // KHL $20M Syndicated Facility (60% ANZ / 40% Westpac)
    const fac = corp.createMasterFacility({
      facilityCode: 'KHL-SYND-20M',
      name: 'KHL $20M Syndicated Senior Facility',
      facilityType: 'REVOLVING',
      currency: 'AUD',
      totalCommitmentCents: 2_000_000_000,
      undrawnCommitmentFeeBps: 85,
      expiryDate: '2029-06-30',
      syndicateLenders: [
        { lenderName: 'ANZ', shareBps: 6000, isAgent: true },
        { lenderName: 'Westpac', shareBps: 4000 },
      ],
    });

    // $15M Term Tranche (Floating BBSW + 215 bps = 650 bps, $180k establishment fee)
    const termTranche = corp.drawTranche(fac.id, {
      trancheCode: 'KHL-TR-A',
      drawdownDate: '2025-07-01',
      principalCents: 1_500_000_000,
      annualRateBps: 650,
      establishmentFeeCents: 18_000_000,
      termMonths: 48,
    });

    // $2M Drawn Revolving Tranche (Floating unhedged)
    corp.drawTranche(fac.id, {
      trancheCode: 'KHL-TR-B',
      drawdownDate: '2025-07-01',
      principalCents: 200_000_000,
      annualRateBps: 650,
      termMonths: 36,
    });

    // 1. Loan-to-Hedge Linkage: hedge $15M Term Tranche with AONIA IRS @ 6.25% all-in hedged rate
    linkTrancheToHedge(db, termTranche.tranche.id, {
      hedgeInstrumentRef: 'IRS-AONIA-2029-01',
      investmentsInstrumentId: 1,
      instrumentSnapshot: {
        id: 1, bookId: 'default', ticker: 'IRS-AONIA-2029-01',
        instrumentType: 'INTEREST_RATE_SWAP', lifecycleStatus: 'ACTIVE', version: 1,
        effectiveFrom: '2025-01-01', effectiveTo: '2030-12-31',
      },
      notionalCents: 1_500_000_000,
      fixedSwapRateBps: 625,
    });
    const exp = getFixedVsFloatingExposure(db);
    assert.equal(exp.totalDebtCents, 1_700_000_000);
    assert.equal(exp.floatingHedgedCents, 1_500_000_000);
    assert.equal(exp.floatingUnhedgedCents, 200_000_000);
    // All-in hedged rate = 410 bps swap + 215 bps margin = 625 bps
    assert.equal(exp.tranches[0].allInHedgedRateBps, 625);
    // +100 bps shock on $2M unhedged floating = $20,000/yr (2,000,000 cents)
    assert.equal(exp.sensitivity.plus100BpsAnnualInterestCents, 2_000_000);

    // 2. Automated Covenant Compliance Certificate (Leverage <= 3.0x, ICR >= 4.0x)
    addCovenantRule(db, fac.id, { covenantCode: 'LEV-MAX', metricType: 'MAX_LEVERAGE', thresholdValue: 3.0 });
    addCovenantRule(db, fac.id, { covenantCode: 'ICR-MIN', metricType: 'MIN_INTEREST_COVERAGE', thresholdValue: 4.0 });
    const cert = evaluateFacilityCovenants(db, fac.id, {
      asOfDate: '2026-06-30',
      metrics: {
        netDebtCents: 1_500_000_000, // $15M
        ebitdaCents: 600_000_000,   // $6M -> Leverage 2.5x (compliant, headroom 0.5x)
        interestExpenseCents: 100_000_000, // $1M -> ICR 6.0x (compliant, headroom 2.0x)
      },
      actor: 'cfo',
    });
    assert.equal(cert.overallStatus, 'COMPLIANT');
    assert.equal(cert.covenants[0].actualValue, 2.5);
    assert.equal(cert.covenants[0].headroom, 0.5);
    assert.equal(cert.covenants[1].actualValue, 6.0);

    // 3. PPSR Collateral Register (Entry.Assets linkage)
    registerCollateralLink(db, fac.id, {
      assetRef: 'ASSET-CNC-001',
      assetDescription: 'Green Equipment Chattel Mortgage',
      ppsrRegistrationNumber: '202507010012345',
      ppsrExpiryDate: '2026-12-01',
      valuationCents: 250_000_000,
    });
    assert.equal(listCollateralLinks(db, fac.id).length, 1);

    // 4. AASB 121 Foreign-Currency Debt Remeasurement
    const fx = remeasureForeignCurrencyTranche(db, termTranche.tranche.id, {
      asOfDate: '2026-06-30',
      initialFxRate: 1.50,
      closingFxRate: 1.55,
      functionalCurrency: 'AUD',
    });
    assert.equal(fx.foreignPrincipalCents, 1_500_000_000);
    assert.equal(fx.carryingFunctionalCents, 2_250_000_000);
    assert.equal(fx.remeasuredFunctionalCents, 2_325_000_000);
    assert.equal(fx.unrealizedFxGainLossCents, -75_000_000, 'Strengthening foreign currency creates the exact $750,000 FX loss');

    // 5. Book-to-Tax Borrowing-Cost Workpaper (ITAA 1997 s 25-25) & Intercompany Elimination
    const taxWp = computeBorrowingCostTaxWorkpaper(db, { periodMonths: 12, taxRate: 0.30 });
    assert.equal(taxWp.tranches.length, 1);
    assert.equal(taxWp.totalAccountingFeeAmortCents, 4_500_000); // $180k / 4yr = $45k/yr

    const ic = computeIntercompanyLoanElimination({
      lenderPrincipalCents: 350_000_000,
      borrowerPrincipalCents: 350_000_000,
      lenderInterestIncomeCents: 21_000_000,
      borrowerInterestExpenseCents: 21_000_000,
    });
    assert.equal(ic.zeroVarianceEliminated, true);
    assert.equal(ic.principalEliminatedCents, 350_000_000);
  } finally {
    db.close();
  }
});

test('Entry.Loan Remediation §6.2 Operational Tools: Refinance Simulator, BBSW Reset Batch, Period-End Runner, Alerts & Vault', () => {
  const db = openLoanDatabase(':memory:');
  const corp = createCorporateLoanService(db);
  try {
    const fac = corp.createMasterFacility({
      facilityCode: 'FAC-OPS-01',
      name: 'Working Capital Facility',
      facilityType: 'REVOLVING',
      currency: 'AUD',
      totalCommitmentCents: 500_000_000,
      expiryDate: '2027-03-31',
    });
    corp.drawTranche(fac.id, {
      trancheCode: 'TR-OPS-1',
      drawdownDate: '2026-01-01',
      principalCents: 200_000_000,
      annualRateBps: 600,
      termMonths: 15,
    });

    // 1. Refinancing & Prepayment Simulator
    const sim = simulateLoanRefinance({
      carryingPrincipalCents: 200_000_000,
      originalEirAnnual: 0.065,
      newRateAnnual: 0.052,
      remainingMonths: 24,
      breakCostCents: 500_000,
    });
    assert.ok(sim.netInterestSavingsCents > 0);
    assert.ok(sim.tenPercentTest);

    // 2. Benchmark Rate Curve & Floating-Rate Reset Batch
    upsertBenchmarkRate(db, { benchmarkCode: 'BBSW', currency: 'AUD', tenorMonths: 3, effectiveDate: '2026-07-01', rateBps: 445 });
    const reset = runFloatingRateResetBatch(db, { benchmarkCode: 'BBSW', resetDate: '2026-07-01', dryRun: false });
    assert.equal(reset.trancheCount, 1);
    assert.equal(reset.tranches[0].newAllInRateBps, 625); // 445 + 180

    // 3. Period-End Batch Runner
    const batch = runLoanPeriodEndBatch(db, corp, { asOfDate: '2026-07-31', dryRun: false });
    assert.equal(batch.activeTrancheCount, 1);
    assert.ok(batch.totalMonthlyInterestCents > 0);
    assert.ok(batch.reclassification);

    // 4. Critical-Date Alerts
    const alerts = getLoanCriticalDateAlerts(db, { asOfDate: '2026-07-01', horizonMonths: 12 });
    assert.equal(alerts.expiringFacilities.length, 1);

    // 5. Facility Document Vault (SHA-256)
    const doc = attachLoanDocument(db, fac.id, {
      docType: 'FACILITY_DEED',
      filename: 'syndicated-deed-2026.pdf',
      contentBase64: 'JVBERi0xLjQK',
      uploadedBy: 'chris',
    });
    assert.equal(doc.sha256Hash.length, 64);
    assert.equal(listLoanDocuments(db, fac.id).length, 1);
  } finally {
    db.close();
  }
});
