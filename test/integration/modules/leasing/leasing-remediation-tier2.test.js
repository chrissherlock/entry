import test from 'node:test';
import assert from 'node:assert/strict';
import { openLeasingDatabase } from '../../../../apps/leasing/db.js';
import { createLeasingService } from '../../../../apps/leasing/service.js';
import { createLeasingEnterpriseService } from '../../../../apps/leasing/enterprise-service.js';
import { openAssetsDatabase } from '../../../../apps/assets/db.js';
import { createAssetsService } from '../../../../apps/assets/service.js';

test('ERP.Leasing Remediation Tier 2 §4.1: Automated Assets Router ROU_ASSET capitalization and retirement sync', () => {
  const leaseDb = openLeasingDatabase(':memory:');
  const assetsDb = openAssetsDatabase(':memory:');
  const core = createLeasingService(leaseDb);
  const ent = createLeasingEnterpriseService(leaseDb);
  const assetsSvc = createAssetsService(assetsDb);
  try {
    const c = core.createContract({
      contractNumber: 'LSE-SYNC-01',
      title: 'CNC Milling Machine',
      role: 'LESSEE',
      counterpartyName: 'Equipment Finance Co',
      startDate: '2026-07-01',
      endDate: '2029-06-30',
      monthlyPaymentCents: 50_000,
    });
    leaseDb.prepare("UPDATE lease_contracts SET status = 'active' WHERE id = ?").run(c.id);
    const classified = ent.classifyContract(c.id, {
      termMonths: 36,
      monthlyPaymentCents: 50_000,
      discountRateAnnual: 0.06,
      startDate: '2026-07-01',
    });

    // Sync pending lease.activated event into Entry.Assets
    const sync1 = ent.syncPendingRouAssetsToAssetsService(assetsSvc);
    assert.equal(sync1.syncedCount, 1);
    assert.equal(sync1.synced[0].eventType, 'lease.activated');
    const rouAsset = assetsSvc.getAsset(sync1.synced[0].syncedAssetId);
    assert.equal(rouAsset.assetClass, 'ROU_ASSET');
    assert.equal(rouAsset.costCents, classified.initialRouAssetCents);
    assert.equal(rouAsset.status, 'ACTIVE');

    // Early terminate lease -> lease.terminated event retires the ROU_ASSET in Entry.Assets
    ent.applyLeaseModification(c.id, {
      modificationType: 'EARLY_TERMINATION',
      effectiveDate: '2027-07-01',
      reason: 'Machine returned early',
    });
    const sync2 = ent.syncPendingRouAssetsToAssetsService(assetsSvc);
    assert.equal(sync2.syncedCount, 1);
    assert.equal(sync2.synced[0].eventType, 'lease.terminated');
    const retiredAsset = assetsSvc.getAsset(rouAsset.id);
    assert.equal(retiredAsset.status, 'DISPOSED');
  } finally {
    leaseDb.close();
    assetsDb.close();
  }
});

test('ERP.Leasing Remediation Tier 2 §4.2: AASB 16.B58 Finance and Operating Sublease accounting', () => {
  const db = openLeasingDatabase(':memory:');
  const core = createLeasingService(db);
  const ent = createLeasingEnterpriseService(db);
  try {
    const head = core.createContract({
      contractNumber: 'HEAD-SYD-01',
      title: 'Sydney HQ Head Lease',
      role: 'LESSEE',
      counterpartyName: 'Dexus',
      startDate: '2026-07-01',
      endDate: '2029-06-30',
      monthlyPaymentCents: 100_000,
    });
    db.prepare("UPDATE lease_contracts SET status = 'active' WHERE id = ?").run(head.id);
    ent.classifyContract(head.id, { termMonths: 36, monthlyPaymentCents: 100_000, discountRateAnnual: 0.06, startDate: '2026-07-01' });

    // Finance Sublease: 24m sublease of 24m remaining head-lease RoU term (ratio 1.0 >= 0.75) for 50% of floor
    const subFin = core.createContract({
      contractNumber: 'SUB-FIN-01',
      title: 'Sublease to KIP',
      role: 'LESSOR',
      counterpartyName: 'KIP Pty Ltd',
      startDate: '2027-07-01',
      endDate: '2029-06-30',
      monthlyPaymentCents: 55_000,
    });
    const finLink = ent.registerSublease({
      headLeaseId: head.id,
      subleaseContractId: subFin.id,
      effectiveDate: '2027-07-01',
      proportionPct: 0.50,
      monthlySubleasePaymentCents: 55_000,
      subleaseTermMonths: 24,
    });
    assert.equal(finLink.subleaseClassification, 'FINANCE');
    assert.ok(finLink.derecognizedRouCents > 0);
    assert.ok(finLink.netInvestmentCents > 0);
    // Independent PV of 24 × $550 at 6% is $12,409.58; derecognize 50% of
    // the head-lease ROU asset ($10,957.03), giving a $1,452.55 gain.
    assert.equal(finLink.derecognizedRouCents, 1_095_703);
    assert.equal(finLink.netInvestmentCents, 1_240_958);
    assert.equal(finLink.pnlGainLossCents, 145_255);
    assert.equal(finLink.netInvestmentSchedule.length, 24);
    assert.equal(finLink.netInvestmentSchedule[0].interestIncomeCents, 6_205);
    assert.equal(finLink.netInvestmentSchedule[0].closingNetInvestmentCents, 1_192_163);

    // Operating Sublease: short 6m sublease of 24m remaining head-lease RoU term (ratio 0.25 < 0.75)
    const subOp = core.createContract({
      contractNumber: 'SUB-OP-01',
      title: 'Short Desk Sublease',
      role: 'LESSOR',
      counterpartyName: 'Startup Co',
      startDate: '2027-07-01',
      endDate: '2027-12-31',
      monthlyPaymentCents: 15_000,
    });
    const opLink = ent.registerSublease({
      headLeaseId: head.id,
      subleaseContractId: subOp.id,
      effectiveDate: '2027-07-01',
      proportionPct: 0.10,
      monthlySubleasePaymentCents: 15_000,
      subleaseTermMonths: 6,
    });
    assert.equal(opLink.subleaseClassification, 'OPERATING');
    assert.equal(opLink.derecognizedRouCents, 0);
    assert.equal(opLink.straightLineMonthlyIncomeCents, 15_000);
  } finally {
    db.close();
  }
});

test('ERP.Leasing Remediation Tier 2 §4.3 & §6.2: AASB 121 FX remeasurement, IBR curve, What-If Simulator, and Critical-Date Alerts', () => {
  const db = openLeasingDatabase(':memory:');
  const core = createLeasingService(db);
  const ent = createLeasingEnterpriseService(db);
  try {
    // IBR Curve lookup
    ent.upsertIbrCurveRate({ entityId: 'KPL', currency: 'USD', tenorMonths: 36, effectiveFrom: '2026-07-01', ibrAnnual: 0.058 });
    const lookedUp = ent.lookupIbrRate({ entityId: 'KPL', currency: 'USD', tenorMonths: 36, asOfDate: '2026-08-01' });
    assert.equal(lookedUp.ibr_annual, 0.058);

    // Foreign-currency USD lease in SGD functional currency (initial spot 1.35 -> closing spot 1.40)
    const fxContract = core.createContract({
      contractNumber: 'LSE-USD-SG-01',
      title: 'USD Test Rig (KPL Singapore)',
      role: 'LESSEE',
      counterpartyName: 'US Test Equipment Inc',
      startDate: '2026-07-01',
      endDate: '2029-06-30',
      monthlyPaymentCents: 100_000, // USD 1,000/mo
    });
    db.prepare("UPDATE lease_contracts SET status = 'active' WHERE id = ?").run(fxContract.id);
    ent.setContractCurrencyProfile(fxContract.id, { currency: 'USD', functionalCurrency: 'SGD', initialFxRate: 1.35 });
    ent.classifyContract(fxContract.id, { termMonths: 36, monthlyPaymentCents: 100_000, discountRateAnnual: 0.058, startDate: '2026-07-01' });

    const fxRes = ent.remeasureForeignCurrencyLease(fxContract.id, { asOfDate: '2026-07-31', closingFxRate: 1.40 });
    assert.equal(fxRes.leaseCurrency, 'USD');
    assert.equal(fxRes.functionalCurrency, 'SGD');
    // USD strengthened (1.35 -> 1.40): SGD liability increased -> negative unrealized FX gain (i.e. FX loss)
    // One payment-period roll-forward leaves USD 32,128.48 liability; 1.35/1.40
    // translation gives the exact functional liability and historical-cost ROU values.
    assert.equal(fxRes.foreignLiabilityCents, 3_212_848);
    assert.equal(fxRes.carryingFunctionalLiabilityCents, 4_337_345);
    assert.equal(fxRes.remeasuredFunctionalLiabilityCents, 4_497_987);
    assert.equal(fxRes.unrealizedFxGainLossCents, -160_642);
    assert.equal(fxRes.rouHistoricalFunctionalCents, 4_327_198);
    // RoU Asset remains translated at historical spot rate 1.35
    assert.ok(fxRes.rouHistoricalFunctionalCents > 0);

    // What-If Simulator
    const sim = ent.simulateLeaseWhatIf({
      termMonths: 60,
      monthlyPaymentCents: 100_000,
      discountRateAnnual: 0.06,
      startDate: '2026-07-01',
    });
    assert.equal(sim.year1Impact.ebitdaUpliftCents, 1_200_000);
    assert.equal(sim.day1CurrentLiabilityCents + sim.day1NonCurrentLiabilityCents, sim.day1LeaseLiabilityCents);

    // Critical-Date Alerts
    const alerts = ent.getCriticalDateAlerts({ asOfDate: '2028-10-01', horizonMonths: 12 });
    assert.equal(alerts.expiringContracts.length, 1);
    assert.equal(alerts.expiringContracts[0].contractNumber, 'LSE-USD-SG-01');
  } finally {
    db.close();
  }
});
