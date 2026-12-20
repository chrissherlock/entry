import test from 'node:test';
import assert from 'node:assert/strict';
import { openLeasingDatabase } from '../apps/leasing/db.js';
import { createLeasingService } from '../apps/leasing/service.js';
import { createLeasingEnterpriseService } from '../apps/leasing/enterprise-service.js';
import { computeInitialRouValuation, computeCurrentNonCurrentSplit } from '../apps/leasing/accounting-engine.js';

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

test('ERP.Leasing Remediation §3.3: persisted initial condition lines feed classifyContract and preserve bi-temporal schedule versions', () => {
  const db = openLeasingDatabase(':memory:');
  const core = createLeasingService(db);
  const ent = createLeasingEnterpriseService(db);
  try {
    const contract = core.createContract({
      contractNumber: 'LSE-AASB16-001',
      title: 'Sydney Office Floor 4',
      role: 'LESSEE',
      counterpartyName: 'Charter Hall',
      startDate: '2026-07-01',
      endDate: '2029-06-30',
      monthlyPaymentCents: 100_000,
    });

    ent.addInitialCondition(contract.id, {
      conditionType: 'INITIAL_DIRECT_COST',
      description: 'Legal & broker fees',
      amountCents: 120_000,
      sourceModule: 'PAYABLES',
      sourceRef: 'AP-INV-88',
    });
    ent.addInitialCondition(contract.id, {
      conditionType: 'LEASE_INCENTIVE',
      description: 'Fitout contribution',
      amountCents: 50_000,
      sourceModule: 'TREASURY',
      sourceRef: 'TR-REC-12',
    });

    const conds = ent.listInitialConditions(contract.id);
    assert.equal(conds.length, 2);

    const c1 = ent.classifyContract(contract.id, {
      termMonths: 36,
      monthlyPaymentCents: 100_000,
      discountRateAnnual: 0.06,
      startDate: '2026-07-01',
    });
    assert.equal(c1.scheduleVersion, 1);
    assert.equal(c1.initialRouAssetCents, c1.initialLiabilityCents + 120_000 - 50_000);
    assert.equal(c1.rouValuation.initialJournal.balanced, true);

    // Re-classifying preserves version 1 rows (is_active = 0) and writes version 2 (is_active = 1)
    const c2 = ent.classifyContract(contract.id, {
      termMonths: 36,
      monthlyPaymentCents: 105_000,
      discountRateAnnual: 0.06,
      startDate: '2026-07-01',
    });
    assert.equal(c2.scheduleVersion, 2);
    const v1Count = db
      .prepare('SELECT COUNT(*) AS cnt FROM lease_accounting_schedules WHERE contract_id = ? AND schedule_version = 1 AND is_active = 0')
      .get(contract.id).cnt;
    const v2Count = db
      .prepare('SELECT COUNT(*) AS cnt FROM lease_accounting_schedules WHERE contract_id = ? AND schedule_version = 2 AND is_active = 1')
      .get(contract.id).cnt;
    assert.equal(Number(v1Count), 36);
    assert.equal(Number(v2Count), 36);
  } finally {
    db.close();
  }
});

test('ERP.Leasing Remediation §3.1: Current vs. Non-Current reclassification sums next-12-month principal with zero net impact', () => {
  const db = openLeasingDatabase(':memory:');
  const core = createLeasingService(db);
  const ent = createLeasingEnterpriseService(db);
  try {
    const contract = core.createContract({
      contractNumber: 'LSE-RECLASS-001',
      title: 'Warehouse Lease',
      role: 'LESSEE',
      counterpartyName: 'Goodman',
      startDate: '2026-07-01',
      endDate: '2029-06-30',
      monthlyPaymentCents: 100_000,
    });
    db.prepare("UPDATE lease_contracts SET status = 'active' WHERE id = ?").run(contract.id);
    const c1 = ent.classifyContract(contract.id, {
      termMonths: 36,
      monthlyPaymentCents: 100_000,
      discountRateAnnual: 0.06,
      startDate: '2026-07-01',
    });

    // At 2027-06-30 (after 12 periods, 24 remaining): Current = sum of principal in months 13..24, Non-Current = months 25..36
    const reclass = ent.reclassifyLeaseLiabilities({ asOfDate: '2027-06-30' });
    assert.equal(reclass.contractCount, 1);
    // Independently amortized 36 × $1,000 at 0.5% monthly: after 12 payments,
    // carrying liability is $22,562.89; principal due in the next 12 months is $10,943.95.
    assert.equal(reclass.totalCarryingCents, 2_256_289);
    assert.equal(reclass.totalCurrentCents, 1_094_395);
    assert.equal(reclass.totalNonCurrentCents, 1_161_894);
    assert.equal(reclass.netLiabilityImpactCents, 0);
    assert.equal(reclass.totalCurrentCents + reclass.totalNonCurrentCents, reclass.totalCarryingCents);
    assert.ok(reclass.totalCurrentCents > 0);
    assert.ok(reclass.totalNonCurrentCents > 0);
    assert.equal(reclass.autoReverseDate, '2027-07-01');
    assert.ok(reclass.outboxEvent?.id);

    // Pure function check: at 2028-06-30 (only 12 months remaining), 100% is Current and $0 is Non-Current
    const finalYearSplit = computeCurrentNonCurrentSplit(c1.schedule, '2028-06-30');
    assert.equal(finalYearSplit.currentLiabilityCents, finalYearSplit.carryingLiabilityCents);
    assert.equal(finalYearSplit.nonCurrentLiabilityCents, 0);
  } finally {
    db.close();
  }
});

test('ERP.Leasing Remediation §3.2: 4-type versioned modification engine preserves historical periods and enforces AASB 16 rules', () => {
  const db = openLeasingDatabase(':memory:');
  const core = createLeasingService(db);
  const ent = createLeasingEnterpriseService(db);
  try {
    // 1. Partial Scope Reduction (30% floor space reduction at month 13 with revised IBR 7.5%)
    const cScope = core.createContract({
      contractNumber: 'LSE-SCOPE-01',
      title: 'Office Lease Scope',
      role: 'LESSEE',
      counterpartyName: 'Dexus',
      startDate: '2026-07-01',
      endDate: '2029-06-30',
      monthlyPaymentCents: 100_000,
    });
    db.prepare("UPDATE lease_contracts SET status = 'active' WHERE id = ?").run(cScope.id);
    ent.classifyContract(cScope.id, { termMonths: 36, monthlyPaymentCents: 100_000, discountRateAnnual: 0.06, startDate: '2026-07-01' });

    const scopeMod = ent.applyLeaseModification(cScope.id, {
      modificationType: 'PARTIAL_SCOPE_REDUCTION',
      effectiveDate: '2027-07-01',
      scopeReductionPct: 0.30,
      revisedIbrAnnual: 0.075,
      reason: 'Reduced floor space by 30%',
    });
    assert.equal(scopeMod.scheduleVersion, 2);
    assert.equal(scopeMod.historicalRowCount, 12, 'First 12 historical periods remain untouched');
    assert.equal(scopeMod.prospectiveSchedule.length, 24);
    assert.equal(scopeMod.revisedMonthlyPaymentCents, 70_000);
    // Independent PV and derecognition vector: liability $22,562.89, ROU $21,914.06;
    // revised PV of 24 × $700 at 7.5% is $15,555.70.
    assert.equal(scopeMod.priorLiabilityCents, 2_256_289);
    assert.equal(scopeMod.priorRouAssetCents, 2_191_406);
    assert.equal(scopeMod.newLiabilityCents, 1_555_570);
    assert.equal(scopeMod.newRouAssetCents, 1_510_152);
    assert.equal(scopeMod.pnlGainLossCents, 19_465);
    assert.equal(scopeMod.prospectiveSchedule[0].interestExpenseCents, 9_722);
    assert.equal(scopeMod.prospectiveSchedule[0].closingLiabilityCents, 1_495_292);
    // Verify historical rows (periods 1..12) still active in version 1, future rows (13..36) active in version 2
    const activeHist = db
      .prepare("SELECT COUNT(*) AS cnt FROM lease_accounting_schedules WHERE contract_id = ? AND schedule_version = 1 AND is_active = 1 AND period_date < '2027-07-01'")
      .get(cScope.id).cnt;
    assert.equal(Number(activeHist), 12);

    // 2. Term Extension / Reassessment (extend remaining 24m -> 36m at revised IBR 7%)
    const extMod = ent.applyLeaseModification(cScope.id, {
      modificationType: 'TERM_EXTENSION_REASSESSMENT',
      effectiveDate: '2028-07-01',
      revisedRemainingMonths: 36,
      revisedMonthlyPaymentCents: 75_000,
      revisedIbrAnnual: 0.07,
      reason: 'Exercised 2-year renewal option',
    });
    assert.equal(extMod.scheduleVersion, 3);
    assert.equal(extMod.prospectiveSchedule.length, 36);
    // Independent PV: 36 × $750 at 7% = $24,289.85; prior liability $8,068.47.
    assert.equal(extMod.priorLiabilityCents, 806_847);
    assert.equal(extMod.priorRouAssetCents, 755_076);
    assert.equal(extMod.newLiabilityCents, 2_428_985);
    assert.equal(extMod.newRouAssetCents, 2_377_214);
    assert.equal(extMod.prospectiveSchedule[0].interestExpenseCents, 14_169);
    assert.equal(extMod.prospectiveSchedule[0].closingLiabilityCents, 2_368_154);

    // 3. Batch CPI Escalation (AASB 16.42(b): MUST preserve original discount rate 6% even if revisedIbrAnnual passed)
    const cCpi = core.createContract({
      contractNumber: 'LSE-CPI-01',
      title: 'CPI Warehouse',
      role: 'LESSEE',
      counterpartyName: 'Goodman',
      startDate: '2026-07-01',
      endDate: '2029-06-30',
      monthlyPaymentCents: 200_000,
    });
    db.prepare("UPDATE lease_contracts SET status = 'active' WHERE id = ?").run(cCpi.id);
    ent.classifyContract(cCpi.id, { termMonths: 36, monthlyPaymentCents: 200_000, discountRateAnnual: 0.055, startDate: '2026-07-01' });
    const batchRes = ent.applyBatchCpiEscalation({
      contractIds: [cCpi.id],
      effectiveDate: '2027-07-01',
      cpiPct: 0.04,
      reason: 'Annual 4% CPI review',
    });
    assert.equal(batchRes.processedCount, 1);
    assert.equal(batchRes.results[0].appliedDiscountRateAnnual, 0.055, 'CPI escalation must retain original 5.5% discount rate');
    assert.equal(batchRes.results[0].revisedMonthlyPaymentCents, 208_000);
    // CPI retains 5.5% IBR: prior liability $45,355.94, revised PV $47,170.18.
    assert.equal(batchRes.results[0].priorLiabilityCents, 4_535_594);
    assert.equal(batchRes.results[0].priorRouAssetCents, 4_415_607);
    assert.equal(batchRes.results[0].newLiabilityCents, 4_717_018);
    assert.equal(batchRes.results[0].newRouAssetCents, 4_597_031);

    // 4. Early Termination (derecognizes remaining RoU and Liability, posts net gain/loss, sets contract terminated)
    const termMod = ent.applyLeaseModification(cCpi.id, {
      modificationType: 'EARLY_TERMINATION',
      effectiveDate: '2028-01-01',
      terminationPenaltyCents: 50_000,
      reason: 'Early exit negotiated',
    });
    assert.equal(termMod.contractStatus, 'terminated_early');
    assert.equal(termMod.newLiabilityCents, 0);
    assert.equal(termMod.newRouAssetCents, 0);
    assert.equal(termMod.priorLiabilityCents, 3_585_843);
    assert.equal(termMod.priorRouAssetCents, 3_447_773);
    assert.equal(termMod.pnlGainLossCents, 88_070);
    assert.equal(
      termMod.pnlGainLossCents,
      termMod.priorLiabilityCents - termMod.priorRouAssetCents - 50_000
    );
  } finally {
    db.close();
  }
});

test('ERP.Leasing Remediation §3.4: AASB 16 statutory disclosure pack reconciles maturity, roll-forward, and portfolio metrics', () => {
  const db = openLeasingDatabase(':memory:');
  const core = createLeasingService(db);
  const ent = createLeasingEnterpriseService(db);
  try {
    const c1 = core.createContract({
      contractNumber: 'LSE-DISC-01',
      title: 'HQ Office 5yr',
      role: 'LESSEE',
      counterpartyName: 'Mirvac',
      startDate: '2026-07-01',
      endDate: '2031-06-30',
      monthlyPaymentCents: 100_000,
    });
    db.prepare("UPDATE lease_contracts SET status = 'active' WHERE id = ?").run(c1.id);
    ent.classifyContract(c1.id, { termMonths: 60, monthlyPaymentCents: 100_000, discountRateAnnual: 0.06, startDate: '2026-07-01' });

    const c2 = core.createContract({
      contractNumber: 'LSE-SHORT-01',
      title: 'Pop-up Kiosk 6m',
      role: 'LESSEE',
      counterpartyName: 'Westfield',
      startDate: '2026-07-01',
      endDate: '2026-12-31',
      monthlyPaymentCents: 20_000,
    });
    db.prepare("UPDATE lease_contracts SET status = 'active' WHERE id = ?").run(c2.id);
    ent.classifyContract(c2.id, {
      termMonths: 6,
      monthlyPaymentCents: 20_000,
      startDate: '2026-07-01',
      electShortTermExemption: true,
    });

    const pack = ent.getAasb16DisclosurePack({ fromDate: '2026-07-01', toDate: '2027-06-30' });
    assert.equal(pack.maturityAnalysis.reconcilesToCarryingLiability, true);
    assert.equal(pack.maturityAnalysis.lessThan1YearCents, 1_200_000);
    assert.equal(pack.maturityAnalysis.oneToTwoYearsCents, 1_200_000);
    assert.equal(pack.maturityAnalysis.twoToFiveYearsCents, 2_400_000);
    assert.equal(pack.maturityAnalysis.overFiveYearsCents, 0);
    assert.equal(pack.portfolioMetrics.activeContractCount, 1);
    assert.equal(pack.portfolioMetrics.weightedAverageRemainingTermMonths, 48);
    assert.equal(pack.portfolioMetrics.weightedAverageIbrAnnual, 0.06);
    assert.equal(pack.expenseAndCashSummary.shortTermLeaseExpenseCents, 120_000);
    // Roll-forward closing = additions + interest - payments
    const rfLiab = pack.rollForward.leaseLiability;
    assert.equal(
      rfLiab.openingCents + rfLiab.additionsCents + rfLiab.interestAccretionCents + rfLiab.leasePaymentsCents,
      rfLiab.closingCents
    );
    assert.equal(rfLiab.currentCents + rfLiab.nonCurrentCents, rfLiab.closingCents);
  } finally {
    db.close();
  }
});
