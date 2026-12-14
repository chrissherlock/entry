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

  const expectedRestorationPv = Math.round(250_000 / Math.pow(1 + 0.06 / 12, 36));
  assert.equal(val.restorationProvisionPvCents, expectedRestorationPv);
  assert.equal(
    val.initialRouAssetCents,
    3_000_000 + 150_000 + 100_000 - 200_000 + expectedRestorationPv
  );
  assert.equal(val.initialJournal.balanced, true, 'Day-1 capitalization journal must balance across all 5 components');
  assert.equal(val.initialJournal.totalDebitsCents, val.initialJournal.totalCreditsCents);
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
