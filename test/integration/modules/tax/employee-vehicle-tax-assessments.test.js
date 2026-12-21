import test from 'node:test';
import assert from 'node:assert/strict';
import { openTaxDatabase } from '../../../../apps/tax/db.js';
import { createTaxService, TaxError } from '../../../../apps/tax/service.js';

test('GST component assessment requires recipient, taxable-supply, invoice and creditable-purpose evidence with independent approval', () => {
  const db = openTaxDatabase(':memory:');
  const service = createTaxService(db);
  try {
    service.createTaxPeriod({
      taxPeriodId: 'BAS-2026-Q2', bookId: 'book-vehicle', periodType: 'QUARTERLY',
      startDate: '2026-10-01', endDate: '2026-12-31',
    });
    const input = {
      bookId: 'book-vehicle', taxPeriodId: 'BAS-2026-Q2', idempotencyKey: 'gst-component-001',
      agreementId: 'EV-AG-001', profileId: 7, deedId: 11,
      invoiceId: 'INV-001', invoiceComponentId: 'INV-001-LINE-01',
      arrangementType: 'FULL_NOVATION', componentType: 'LEASE_RENTAL',
      supplierGstRegistered: true, recipientPartyType: 'EMPLOYER', recipientGstRegistered: true,
      supplyTaxStatus: 'TAXABLE', taxInvoiceStatus: 'HELD',
      taxInvoiceRecipient: 'Example Employer Pty Ltd', taxInvoiceReference: 'TAX-INVOICE-001',
      taxableSupplyToEmployer: true, reimbursementOnBehalfOfEmployee: false,
      creditablePurposeBps: 10000, inputTaxedActivityBps: 0,
      invoiceGrossCents: 110000, invoiceGstCents: 10000,
      carLimitApplies: false, assessmentOutcome: 'ELIGIBLE', assessedItcCents: 10000,
      effectiveDate: '2026-11-15', ruleVersion: 'AU_GST_NOVATED_2026_1',
      evidence: { taxInvoice: 'DOC-001', novationDeed: 'DOC-002', businessPurpose: 'DOC-003', sourceReferences: ['ATO_GST_NOVATED_LEASES_2026'] },
      rationale: 'Employer recipient and taxable supply supported by invoice and novation evidence.',
      assessorUserId: 'tax.assessor',
    };
    const created = service.createEmployeeVehicleGstComponentAssessment(input);
    assert.equal(created.replayed, false);
    assert.equal(created.assessment.assessed_itc_cents, 10000);
    const replay = service.createEmployeeVehicleGstComponentAssessment(Object.fromEntries(Object.entries(input).reverse()));
    assert.equal(replay.replayed, true);
    assert.equal(replay.assessment.assessment_id, created.assessment.assessment_id);
    assert.throws(
      () => service.createEmployeeVehicleGstComponentAssessment({ ...input, assessedItcCents: 9000 }),
      (error) => error instanceof TaxError && error.code === 'IDEMPOTENCY_CONFLICT'
    );
    assert.throws(
      () => service.decideEmployeeVehicleGstComponentAssessment(created.assessment.assessment_id, {
        approverUserId: 'tax.assessor', decision: 'APPROVED', rationale: 'Self approval attempt.',
      }),
      (error) => error instanceof TaxError && error.code === 'SELF_APPROVAL_FORBIDDEN'
    );
    const approved = service.decideEmployeeVehicleGstComponentAssessment(created.assessment.assessment_id, {
      approverUserId: 'independent.reviewer', decision: 'APPROVED',
      rationale: 'Independent review of invoice recipient and supporting evidence.',
    });
    assert.equal(approved.decision, 'APPROVED');
    const gstWorkpaper = service.getPeriodWorkpaper('BAS-2026-Q2');
    assert.equal(gstWorkpaper.employeeVehicleGstAssessments.length, 1);
    assert.match(gstWorkpaper.employeeVehicleGstAssessments[0].evidence_json, /taxInvoice/);
    assert.equal(gstWorkpaper.employeeVehicleGstAssessments[0].rule_version, 'AU_GST_NOVATED_2026_1');

    assert.throws(
      () => service.createEmployeeVehicleGstComponentAssessment({
        ...input, idempotencyKey: 'gst-partial-no-supply', arrangementType: 'PARTIAL_NOVATION',
        taxableSupplyToEmployer: false, recipientPartyType: 'EMPLOYEE',
        assessedItcCents: 1000, assessmentOutcome: 'PARTIAL',
      }),
      (error) => error instanceof TaxError && error.code === 'GST_CREDIT_EVIDENCE_INSUFFICIENT'
    );
  } finally {
    db.close();
  }
});

test('FBT assessment keeps taxable value, FBT payable and RFBA contribution separate and requires independent approval', () => {
  const db = openTaxDatabase(':memory:');
  const service = createTaxService(db);
  try {
    service.createTaxPeriod({
      taxPeriodId: 'FBT-2026-27', bookId: 'book-vehicle', periodType: 'FBT_YEAR',
      startDate: '2026-04-01', endDate: '2027-03-31',
    });
    const input = {
      bookId: 'book-vehicle', taxPeriodId: 'FBT-2026-27', idempotencyKey: 'fbt-ev-001',
      agreementId: 'EV-AG-001', profileId: 7, deedId: 11, employeePartyId: 'EMP-001',
      fbtYear: '2026-27', benefitCategory: 'EXEMPT_EV', taxTreatment: 'EXEMPT',
      valuationMethod: 'EXEMPT', heldFrom: '2026-04-01', heldTo: '2027-03-31',
      grossTaxableValueCents: 50000, taxableValueCents: 50000,
      employeeContributionCents: 0, preTaxSacrificeCents: 240000,
      postTaxRecipientContributionCents: 0, fbtPayableCents: 0,
      rfbaTaxableValueCents: 50000, calculationVersion: 'ENTRY_FBT_EVIDENCE_V1',
      ruleVersion: 'ATO_FBT_2026_27', calculationInputs: { exemptionAssessment: 'EV-ELIGIBILITY-001' },
      calculationOutputs: { notionalTaxableValueCents: 50000, fbtPayableCents: 0 },
      evidence: { vehicleEligibility: 'DOC-EV-001', availability: 'DOC-AVAIL-001', sourceReferences: ['ATO_FBT_CAR_BENEFITS_2026', 'ATO_EV_EXEMPTION_2026'] },
      rationale: 'Exemption is assessed separately from notional taxable value for RFBA reporting.',
      assessorUserId: 'tax.assessor',
    };
    const created = service.createEmployeeVehicleFbtAssessment(input);
    assert.equal(created.assessment.tax_treatment, 'EXEMPT');
    assert.equal(created.assessment.fbt_payable_cents, 0);
    assert.equal(created.assessment.rfba_taxable_value_cents, 50000);
    const replay = service.createEmployeeVehicleFbtAssessment(Object.fromEntries(Object.entries(input).reverse()));
    assert.equal(replay.replayed, true);
    assert.equal(replay.assessment.assessment_id, created.assessment.assessment_id);
    assert.throws(
      () => service.decideEmployeeVehicleFbtAssessment(created.assessment.assessment_id, {
        approverUserId: 'tax.assessor', decision: 'APPROVED', rationale: 'Self approval attempt.',
      }),
      (error) => error instanceof TaxError && error.code === 'SELF_APPROVAL_FORBIDDEN'
    );
    const approved = service.decideEmployeeVehicleFbtAssessment(created.assessment.assessment_id, {
      approverUserId: 'independent.reviewer', decision: 'APPROVED',
      rationale: 'Independent review of the exemption and RFBA source evidence.',
    });
    assert.equal(approved.decision, 'APPROVED');
    const workpaper = service.getPeriodWorkpaper('FBT-2026-27');
    assert.equal(workpaper.employeeVehicleFbtAssessments.length, 1);
    assert.equal(workpaper.employeeVehicleFbtAssessments[0].rfba_taxable_value_cents, 50000);
    assert.match(workpaper.employeeVehicleFbtAssessments[0].calculation_inputs_json, /exemptionAssessment/);
    assert.equal(workpaper.employeeVehicleFbtAssessments[0].rule_version, 'ATO_FBT_2026_27');
  } finally {
    db.close();
  }
});
