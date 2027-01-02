import test from 'node:test';
import assert from 'node:assert/strict';
import { openLeasingDatabase } from '../../../../apps/leasing/db.js';
import { createLeasingService } from '../../../../apps/leasing/service.js';
import { createLeasingEnterpriseService } from '../../../../apps/leasing/enterprise-service.js';
import {
  computeGlAndTaxWorkpaper,
  runLeasePeriodEndBatch,
  evaluateLeaseExemptionWizard,
  verifyLessorInvoice,
  bulkImportLeaseContracts,
  attachLeaseDocument,
  listLeaseDocuments,
} from '../../../../apps/leasing/operational-tools.js';

test('ERP.Leasing Remediation §8 Kestrel Scenario 1 & 2: Newcastle Warehouse (IDC + Incentive, 20% Scope Reduction, Book-to-Tax DTA/DTL & Batch Period-End)', () => {
  const db = openLeasingDatabase(':memory:');
  const leasingService = createLeasingService(db);
  const ent = createLeasingEnterpriseService(db);
  try {
    // KGM Newcastle Warehouse: 7-year (84m) $38,000/mo lease + $25k IDC - $40k fit-out incentive
    const wh = leasingService.createContract({
      contractNumber: 'KGM-NEWC-WH-01',
      title: 'Newcastle Warehouse Lease (KGM)',
      role: 'LESSEE',
      counterpartyName: 'Goodman Industrial',
      startDate: '2025-07-01',
      endDate: '2032-06-30',
      monthlyPaymentCents: 3_800_000,
    });
    db.prepare("UPDATE lease_contracts SET status = 'active' WHERE id = ?").run(wh.id);

    ent.addInitialCondition(wh.id, {
      conditionType: 'INITIAL_DIRECT_COST',
      description: 'Legal fees',
      amountCents: 2_500_000,
      sourceModule: 'PAYABLES',
    });
    ent.addInitialCondition(wh.id, {
      conditionType: 'LEASE_INCENTIVE',
      description: 'Fit-out lease incentive',
      amountCents: 4_000_000,
      sourceModule: 'TREASURY',
    });

    const classified = ent.classifyContract(wh.id, {
      termMonths: 84,
      monthlyPaymentCents: 3_800_000,
      discountRateAnnual: 0.06,
      startDate: '2025-07-01',
    });
    assert.equal(classified.initialRouAssetCents, classified.initialLiabilityCents + 2_500_000 - 4_000_000);

    // Book-to-Tax (DTA/DTL) workpaper for FY2026
    const taxWp = computeGlAndTaxWorkpaper(db, ent, {
      fromDate: '2025-07-01',
      toDate: '2026-06-30',
      taxRate: 0.30,
    });
    assert.equal(taxWp.bookToTaxWorkpaper.contractCount, 1);
    assert.equal(taxWp.bookToTaxWorkpaper.totalTaxDeductibleRentCents, 12 * 3_800_000);
    // Front-loaded AASB 16 expense > cash rent in Year 1 -> DTA > 0
    assert.ok(taxWp.bookToTaxWorkpaper.netDtaCents > 0);

    // Batch Period-End Runner: dry-run then commit with Current/Non-Current reclassification
    const dryBatch = runLeasePeriodEndBatch(db, ent, { periodDate: '2026-06-30', dryRun: true });
    assert.equal(dryBatch.dryRun, true);
    assert.equal(dryBatch.contractCount, 1);
    assert.equal(dryBatch.reclassification, null);

    const liveBatch = runLeasePeriodEndBatch(db, ent, { periodDate: '2026-06-30', dryRun: false });
    assert.equal(liveBatch.dryRun, false);
    assert.equal(liveBatch.reclassification.netLiabilityImpactCents, 0);

    // Mid-Term 20% Scope Reduction in FY2026 Q3 with revised IBR (+50 bps -> 6.50%)
    ent.upsertIbrCurveRate({ entityId: 'KGM', currency: 'AUD', tenorMonths: 72, effectiveFrom: '2026-01-01', ibrAnnual: 0.065 });
    const curveRate = ent.lookupIbrRate({ entityId: 'KGM', currency: 'AUD', tenorMonths: 72, asOfDate: '2026-02-01' });
    const mod = ent.applyLeaseModification(wh.id, {
      modificationType: 'PARTIAL_SCOPE_REDUCTION',
      effectiveDate: '2026-02-01',
      scopeReductionPct: 0.20,
      revisedIbrAnnual: curveRate.ibr_annual,
      reason: 'KGM annex 20% floor space reduction',
    });
    assert.equal(mod.scheduleVersion, 2);
    assert.equal(mod.revisedMonthlyPaymentCents, 3_040_000);
  } finally {
    db.close();
  }
});

test('ERP.Leasing §6.2 bulk import uses the Leasing-owned service dependency', () => {
  const db = openLeasingDatabase(':memory:');
  const leasingService = createLeasingService(db);
  const originalCreateContract = leasingService.createContract.bind(leasingService);
  const createdInputs = [];
  leasingService.createContract = (input) => {
    createdInputs.push(input);
    return originalCreateContract(input);
  };
  try {
    const imp = bulkImportLeaseContracts(leasingService, [
      {
        contractNumber: 'BOUNDARY-01',
        title: 'Leasing Boundary Fleet',
        counterpartyName: 'Leasing Service Supplier',
        startDate: '2026-07-01',
        endDate: '2029-06-30',
        monthlyPaymentCents: 125_000,
      },
    ]);
    assert.equal(imp.importedCount, 1);
    assert.equal(imp.errorCount, 0);
    assert.equal(createdInputs.length, 1);
    assert.equal(createdInputs[0].contractNumber, 'BOUNDARY-01');
    assert.equal(createdInputs[0].periodicPaymentCents, 125_000);
    const stored = db.prepare('SELECT contract_number FROM lease_contracts WHERE id = ?').get(imp.imported[0].id);
    assert.equal(stored.contract_number, 'BOUNDARY-01');
  } finally {
    db.close();
  }
});

test('ERP.Leasing Remediation §6.2 Operational Tools: Exemption Wizard, Invoice Verification, Bulk Import & Document Vault', () => {
  const db = openLeasingDatabase(':memory:');
  const leasingService = createLeasingService(db);
  try {
    // 1. Exemption Wizard blocks vehicles from low-value exemption, allows $3,000 laptop
    const carCheck = evaluateLeaseExemptionWizard({
      termMonths: 36,
      underlyingAssetNewValueCents: 400_000,
      assetCategory: 'VEHICLE',
    });
    assert.equal(carCheck.exemptFromBalanceSheet, false);
    assert.equal(carCheck.recommendedTreatment, 'ON_BALANCE_SHEET_ROU');

    const laptopCheck = evaluateLeaseExemptionWizard({
      termMonths: 36,
      underlyingAssetNewValueCents: 300_000,
      assetCategory: 'OFFICE_EQUIPMENT',
    });
    assert.equal(laptopCheck.lowValueEligible, true);
    assert.equal(laptopCheck.recommendedTreatment, 'LOW_VALUE_EXPENSE');

    // 2. Bulk Contract Import
    const imp = bulkImportLeaseContracts(leasingService, [
      { contractNumber: 'BULK-01', title: 'Forklift Fleet A', counterpartyName: 'Toyota Material', startDate: '2026-07-01', endDate: '2029-06-30', monthlyPaymentCents: 150_000 },
      { contractNumber: 'BULK-02', title: 'Printer Fleet B', counterpartyName: 'Fuji', startDate: '2026-07-01', endDate: '2028-06-30', monthlyPaymentCents: 40_000 },
    ]);
    assert.equal(imp.importedCount, 2);
    assert.equal(imp.errorCount, 0);

    // 3. Invoice vs. Contract Verification
    const cid = imp.imported[0].id;
    const okInv = verifyLessorInvoice(db, { contractId: cid, invoiceDate: '2026-08-01', invoicedAmountCents: 150_000 });
    assert.equal(okInv.status, 'MATCHED');
    const overInv = verifyLessorInvoice(db, { contractId: cid, invoiceDate: '2026-08-01', invoicedAmountCents: 175_000 });
    assert.equal(overInv.status, 'OVERBILLED_OR_NON_LEASE_CHARGE');
    assert.equal(overInv.varianceCents, 25_000);

    // 4. Contract Document Vault (SHA-256)
    const doc = attachLeaseDocument(db, cid, {
      docType: 'SIGNED_LEASE',
      filename: 'forklift-lease-2026.pdf',
      contentBase64: 'JVBERi0xLjQK',
      uploadedBy: 'chris',
      notes: 'Executed master schedule',
    });
    assert.equal(doc.sha256Hash.length, 64);
    const docs = listLeaseDocuments(db, cid);
    assert.equal(docs.length, 1);
    assert.equal(docs[0].filename, 'forklift-lease-2026.pdf');
  } finally {
    db.close();
  }
});
