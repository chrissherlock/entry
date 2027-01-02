import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SUPPORTED_LEDGER_EVENT_TYPES } from '../../../src/models/accounting/ledger-events.js';
import { validateAgainstSchema } from '../../../src/models/shared/contract-schema-validator.js';
import { PAYABLES_AND_RECEIVABLES_LEDGER_EVENT_SCHEMA_REGISTRATIONS as REGISTRATIONS } from '../../../src/models/shared/books-ledger-event-schemas/payables-and-receivables.js';

function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function digest(schema) { return createHash('sha256').update(canonicalize(schema)).digest('hex'); }

const taxLine = { sourceLineId: 11, lineNumber: 1, amountCents: 10000, taxCode: 'GST', taxCodeId: 4, taxCodeVersionId: 9, taxRateBps: 1000, taxAppliesTo: 'sales', taxIsRecoverable: false, taxReportCategory: 'standard' };
const validPayloads = {
  PAYABLES_INVOICE_POSTED: { invoiceId: 12, supplierId: 7, subtotalCents: 10000, taxCents: 1000, taxTreatment: 'TAX_EXCLUSIVE', amountCents: 11000 },
  PAYABLES_PAYMENT_DISPATCHED: { debitAccountId: 101, creditAccountId: 102, amountCents: 500 },
  AR_INVOICE_POSTED: { amountCents: 11000, subtotalCents: 10000, taxCents: 1000, taxTreatment: 'TAX_EXCLUSIVE', lines: [taxLine], invoiceId: 21, invoiceType: 'INVOICE', invoiceNumber: 'AR-21', customerId: 31, currency: 'AUD' },
  AR_CREDIT_MEMO_POSTED: { amountCents: 1100, subtotalCents: 1000, taxCents: 100, taxTreatment: 'TAX_EXCLUSIVE', lines: [{ sourceLineId: 11, lineNumber: 1, amountCents: 1000, taxCode: 'GST', taxCodeId: 4, taxCodeVersionId: 9, taxRateBps: 1000, taxAppliesTo: 'sales', taxIsRecoverable: false, taxReportCategory: 'standard' }], invoiceId: 22, originalInvoiceId: 21, invoiceType: 'CREDIT_MEMO', invoiceNumber: 'CM-22', customerId: 31 },
  AR_DEBIT_MEMO_POSTED: { amountCents: 2200, subtotalCents: 2000, taxCents: 200, taxTreatment: 'TAX_EXCLUSIVE', lines: [{ ...taxLine, quantityMilli: 2000, unitPriceCents: 1000 }], invoiceId: 23, relatedInvoiceId: 21, invoiceType: 'DEBIT_MEMO', invoiceNumber: 'DM-23', customerId: 31 },
  AR_LATE_FEE_POSTED: { amountCents: 550, subtotalCents: 500, taxCents: 50, taxTreatment: 'TAX_EXCLUSIVE', lines: [{ sourceLineId: 12, lineNumber: 1, quantityMilli: 1000, unitPriceCents: 500, amountCents: 500, taxCode: 'GST', taxCodeId: 4, taxCodeVersionId: 9, taxRateBps: 1000, taxAppliesTo: 'sales', taxIsRecoverable: false, taxReportCategory: 'standard' }], invoiceId: 24, relatedInvoiceId: 21, invoiceType: 'LATE_FEE', invoiceNumber: 'LF-24', customerId: 31 },
  AR_CASH_RECEIVED: { amountCents: 5000, receiptId: 41, customerId: null, receiptReference: 'BANK-REF', method: 'EFT' },
  AR_CASH_APPLIED: { amountCents: 2500, receiptId: 41, invoiceId: 21, applicationId: 51, customerId: 31 },
  AR_CASH_APPLICATION_REVERSED: { amountCents: 2500, receiptId: 41, invoiceId: 21, applicationId: 51, reversalId: 81, customerId: 31 },
  AR_CASH_RECEIPT_REVERSED: { amountCents: 5000, receiptId: 41, reversalId: 82, customerId: null },
  AR_BAD_DEBT_PROVISION: { amountCents: 700, provisionId: 61, period: '2026-12', riskClass: 'HIGH', customerId: null },
  AR_WRITE_OFF: { amountCents: 700, invoiceId: 21, writeOffId: 71 },
};

test('#1276 AC-01: Payables and Receivables publish exactly twelve immutable v1 event/schema registrations', () => {
  const entries = Object.values(REGISTRATIONS);
  assert.equal(entries.length, 12);
  assert.deepEqual(entries.map((entry) => entry.eventType).sort(), Object.keys(validPayloads).sort());
  const pairs = new Set(), contractIds = new Set(), schemaIds = new Set();
  for (const entry of entries) {
    assert.equal(entry.eventVersion, 1);
    assert.ok(SUPPORTED_LEDGER_EVENT_TYPES.includes(entry.eventType));
    assert.equal(entry.receiver.module, 'entry.books');
    assert.equal(entry.receiver.boundary, 'POST /api/v1/ledger-events');
    assert.equal(entry.lifecycleStatus, 'ACTIVE');
    assert.ok(['IMPLEMENTED', 'DECLARED_ONLY'].includes(entry.implementationStatus));
    assert.equal(entry.schema.$id, entry.schemaId);
    assert.equal(entry.schemaArtifact.path, 'src/models/shared/books-ledger-event-schemas/payables-and-receivables.js');
    assert.equal(entry.schemaArtifact.exportName, `PAYABLES_AND_RECEIVABLES_LEDGER_EVENT_SCHEMA_REGISTRATIONS.${entry.eventType}.schema`);
    assert.equal(entry.schemaSha256, digest(entry.schema), `${entry.eventType} digest mismatch`);
    assert.ok(Object.isFrozen(entry)); assert.ok(Object.isFrozen(entry.schema));
    const pair = `${entry.eventType}\\u0000${entry.eventVersion}`;
    assert.equal(pairs.has(pair), false, `duplicate pair ${pair}`);
    assert.equal(contractIds.has(entry.contractId), false, `duplicate contractId ${entry.contractId}`);
    assert.equal(schemaIds.has(entry.schemaId), false, `duplicate schemaId ${entry.schemaId}`);
    pairs.add(pair); contractIds.add(entry.contractId); schemaIds.add(entry.schemaId);
  }
});

test('#1276 AC-01: producer-backed payload fixtures validate and every required field is enforced', () => {
  for (const [eventType, payload] of Object.entries(validPayloads)) {
    const schema = REGISTRATIONS[eventType].schema;
    const result = validateAgainstSchema(schema, payload);
    assert.equal(result.valid, true, `${eventType}: ${result.errors.join('; ')}`);
    for (const field of schema.required) {
      const missing = structuredClone(payload); delete missing[field];
      assert.equal(validateAgainstSchema(schema, missing).valid, false, `${eventType} must require ${field}`);
    }
    assert.equal(validateAgainstSchema(schema, { ...payload, journalLines: [] }).valid, false, `${eventType} must reject raw journal instructions`);
  }
});

test('#1276 AC-01: Receivables line/tax variants preserve source identities', () => {
  const invoice = structuredClone(validPayloads.AR_INVOICE_POSTED);
  for (const field of ['taxCodeId','taxCodeVersionId','taxRateBps','taxAppliesTo','taxIsRecoverable','taxReportCategory']) delete invoice.lines[0][field];
  assert.equal(validateAgainstSchema(REGISTRATIONS.AR_INVOICE_POSTED.schema, invoice).valid, true);
  const invoiceWithAdjustmentFields = structuredClone(validPayloads.AR_INVOICE_POSTED);
  invoiceWithAdjustmentFields.lines[0].quantityMilli = 1000;
  invoiceWithAdjustmentFields.lines[0].unitPriceCents = 10000;
  assert.equal(validateAgainstSchema(REGISTRATIONS.AR_INVOICE_POSTED.schema, invoiceWithAdjustmentFields).valid, false,
    'invoice producer does not emit adjustment quantity/unit-price fields');
  const credit = structuredClone(validPayloads.AR_CREDIT_MEMO_POSTED);
  delete credit.originalInvoiceId; credit.relatedInvoiceId = 21;
  assert.equal(validateAgainstSchema(REGISTRATIONS.AR_CREDIT_MEMO_POSTED.schema, credit).valid, false, 'credit memo uses originalInvoiceId');
  const adjustment = structuredClone(validPayloads.AR_DEBIT_MEMO_POSTED);
  delete adjustment.relatedInvoiceId; adjustment.originalInvoiceId = 21;
  assert.equal(validateAgainstSchema(REGISTRATIONS.AR_DEBIT_MEMO_POSTED.schema, adjustment).valid, false, 'adjustment uses relatedInvoiceId');
  assert.equal(validateAgainstSchema(REGISTRATIONS.AR_LATE_FEE_POSTED.schema, validPayloads.AR_LATE_FEE_POSTED).valid, true);
  const bothApplicable = structuredClone(validPayloads.AR_INVOICE_POSTED);
  bothApplicable.lines[0].taxAppliesTo = 'both';
  assert.equal(validateAgainstSchema(REGISTRATIONS.AR_INVOICE_POSTED.schema, bothApplicable).valid, true);
  const adjustmentWithoutQuantity = structuredClone(validPayloads.AR_DEBIT_MEMO_POSTED);
  delete adjustmentWithoutQuantity.lines[0].quantityMilli;
  assert.equal(validateAgainstSchema(REGISTRATIONS.AR_DEBIT_MEMO_POSTED.schema, adjustmentWithoutQuantity).valid, false);
  const adjustmentWithoutTaxVersion = structuredClone(validPayloads.AR_DEBIT_MEMO_POSTED);
  delete adjustmentWithoutTaxVersion.lines[0].taxCodeVersionId;
  assert.equal(validateAgainstSchema(REGISTRATIONS.AR_DEBIT_MEMO_POSTED.schema, adjustmentWithoutTaxVersion).valid, false);
  const zeroAdjustmentTotal = { ...validPayloads.AR_DEBIT_MEMO_POSTED, amountCents: 0 };
  assert.equal(validateAgainstSchema(REGISTRATIONS.AR_DEBIT_MEMO_POSTED.schema, zeroAdjustmentTotal).valid, false);
  const adjustmentWithZeroUnitPrice = structuredClone(validPayloads.AR_DEBIT_MEMO_POSTED);
  adjustmentWithZeroUnitPrice.lines[0].unitPriceCents = 0;
  assert.equal(validateAgainstSchema(REGISTRATIONS.AR_DEBIT_MEMO_POSTED.schema, adjustmentWithZeroUnitPrice).valid, false);
});

test('#1276 AC-01: nullable customer scope and receiver-only payment vocabulary are explicit', () => {
  assert.equal(validateAgainstSchema(REGISTRATIONS.AR_CASH_RECEIVED.schema, validPayloads.AR_CASH_RECEIVED).valid, true);
  const receiptWithoutCustomer = { ...validPayloads.AR_CASH_RECEIVED };
  delete receiptWithoutCustomer.customerId;
  assert.equal(validateAgainstSchema(REGISTRATIONS.AR_CASH_RECEIVED.schema, receiptWithoutCustomer).valid, true);
  assert.equal(validateAgainstSchema(REGISTRATIONS.AR_BAD_DEBT_PROVISION.schema, validPayloads.AR_BAD_DEBT_PROVISION).valid, true);
  const unscopedProvision = { ...validPayloads.AR_BAD_DEBT_PROVISION, riskClass: '' };
  delete unscopedProvision.customerId;
  assert.equal(validateAgainstSchema(REGISTRATIONS.AR_BAD_DEBT_PROVISION.schema, unscopedProvision).valid, true);
  const payment = REGISTRATIONS.PAYABLES_PAYMENT_DISPATCHED;
  assert.equal(payment.implementationStatus, 'DECLARED_ONLY');
  assert.deepEqual(payment.producers, []);
  assert.deepEqual(payment.schema.required, ['debitAccountId', 'creditAccountId', 'amountCents']);
  assert.equal(validateAgainstSchema(payment.schema, validPayloads.PAYABLES_PAYMENT_DISPATCHED).valid, true);
});

test('#1276 AC-01: invalid IDs, amount types, enums, periods, nested fields and undeclared properties are rejected', () => {
  const cases = [
    ['PAYABLES_INVOICE_POSTED', { ...validPayloads.PAYABLES_INVOICE_POSTED, taxTreatment: 'UNKNOWN' }],
    ['PAYABLES_INVOICE_POSTED', { ...validPayloads.PAYABLES_INVOICE_POSTED, invoiceId: 0 }],
    ['AR_INVOICE_POSTED', { ...validPayloads.AR_INVOICE_POSTED, amountCents: '11000' }],
    ['AR_INVOICE_POSTED', { ...validPayloads.AR_INVOICE_POSTED, lines: [{ ...taxLine, taxRateBps: -1 }] }],
    ['AR_CASH_RECEIVED', { ...validPayloads.AR_CASH_RECEIVED, method: 'CHEQUE' }],
    ['AR_BAD_DEBT_PROVISION', { ...validPayloads.AR_BAD_DEBT_PROVISION, period: '2026-13' }],
    ['AR_BAD_DEBT_PROVISION', { ...validPayloads.AR_BAD_DEBT_PROVISION, riskClass: 'MODERATE' }],
    ['AR_WRITE_OFF', { ...validPayloads.AR_WRITE_OFF, writeOffId: -1 }],
    ['AR_CASH_APPLIED', { ...validPayloads.AR_CASH_APPLIED, unexpected: true }],
  ];
  for (const [eventType, payload] of cases) assert.equal(validateAgainstSchema(REGISTRATIONS[eventType].schema, payload).valid, false, eventType);
  assert.equal(validateAgainstSchema(REGISTRATIONS.AR_INVOICE_POSTED.schema, { ...validPayloads.AR_INVOICE_POSTED, lines: [{ ...taxLine, postingLines: [] }] }).valid, false);
});
