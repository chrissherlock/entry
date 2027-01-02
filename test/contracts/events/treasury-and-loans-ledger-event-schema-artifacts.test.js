import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SUPPORTED_LEDGER_EVENT_TYPES } from '../../../src/models/accounting/ledger-events.js';
import { validateAgainstSchema } from '../../../src/models/shared/contract-schema-validator.js';
import {
  TREASURY_AND_LOAN_LEDGER_EVENT_SCHEMA_REGISTRATIONS as REGISTRATIONS,
} from '../../../src/models/shared/books-ledger-event-schemas/treasury-and-loans.js';

function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
function digest(schema) {
  return createHash('sha256').update(canonicalize(schema)).digest('hex');
}

const validPayloads = {
  TREASURY_OPENING_RECORDED: { accountId: 2, transactionId: 10, amountCents: 5000 },
  TREASURY_TRANSFER_SETTLED: { accountId: 2, transactionId: 11, amountCents: 1200, debitAccountId: 100, creditAccountId: 101 },
  TREASURY_AR_RECEIPT_SETTLED: {
    transactionId: 12, treasuryTransactionId: 12, treasuryAccountId: 2, bankGlAccountId: 100,
    statementLineId: 22, statementImportId: 5, statementFileSha256: 'a'.repeat(64),
    sourceArReceiptEventId: 91, amountCents: 1200, currency: 'AUD',
  },
  TREASURY_AP_PAYMENT_SETTLED: {
    contractVersion: 1, bankGlAccountId: 100,
    payables: { paymentBatchId: 1, paymentItemId: 2, invoiceId: 3, supplierId: 4, paymentItemIdempotencyKey: 'pay-item-2', handoffEventId: 'handoff-1', handoffPayloadSha256: 'b'.repeat(64) },
    booksInvoice: { ledgerEventId: 31, journalEntryId: 41, amountCents: 9500, currency: 'AUD' },
    treasuryPayment: { paymentId: 51, treasuryAccountId: 2, executionReference: 'BANK-REF-1', executionRecordedAt: '2026-12-31T12:00:00.000Z' },
    treasuryTransaction: { transactionId: 52, amountCents: 9500, currency: 'AUD', externalReference: 'BANK-REF-1', valueDate: '2026-12-31' },
    statementEvidence: { statementImportId: 5, statementFileSha256: 'c'.repeat(64), sourceFormat: 'CSV', parserVersion: '1', statementLineId: 22, lineNumber: 4, parsedRecordSha256: 'd'.repeat(64), signedAmountCents: -9500, currency: 'AUD', externalReference: 'BANK-REF-1', valueDate: '2026-12-31' },
  },
  TREASURY_AP_PAYMENT_RETURNED: {
    contractVersion: 1,
    originalSettlement: { treasuryEventId: 'ap-settlement-1', booksSettlementRegisterId: 61, booksLedgerEventId: 62, booksJournalEntryId: 63, payablesPaymentBatchId: 1, payablesPaymentItemId: 2, invoiceId: 3, supplierId: 4, treasuryPaymentId: 51, outgoingTreasuryTransactionId: 52, outgoingStatementImportId: 5, outgoingStatementLineId: 22 },
    returnEvidence: { treasuryReturnTransactionId: 70, statementImportId: 6, statementFileSha256: 'e'.repeat(64), sourceFormat: 'CSV', parserVersion: '1', statementLineId: 30, lineNumber: 8, parsedRecordSha256: 'f'.repeat(64), signedAmountCents: 9500, currency: 'AUD', externalReference: 'RETURN-1', valueDate: '2027-01-01', matchDecisionId: 'decision-1', matchApprovedBy: 'approver-1' },
  },
  TREASURY_PROVIDER_PAYMENT_POSTED: {
    contractVersion: 1, paymentId: 51, sourceAccountId: 2, bankGlAccountId: 100,
    transactionId: 52, statementImportId: 5, statementFileSha256: 'a'.repeat(64),
    sourceFormat: 'CSV', parserVersion: '1', statementLineId: 22, lineNumber: 4,
    parsedRecordSha256: 'b'.repeat(64), externalReference: 'BANK-PAY-51',
    signedAmountCents: -12500, amountCents: 12500, currency: 'AUD',
    valueDate: '2027-01-02', postedDate: '2027-01-02',
    counterpartyName: 'Vehicle Financier', description: 'Provider payment',
  },
  TREASURY_BANK_FEE_POSTED: { accountId: 2, transactionId: 13, amountCents: 250 },
  TREASURY_INTEREST_EARNED: { accountId: 2, transactionId: 14, amountCents: 85 },
  TREASURY_DEPOSIT_PLACED: {},
  TREASURY_DEPOSIT_MATURED: {},
  LOAN_OPENING_RECORDED: { facilityId: 3, trancheId: 4, trancheCode: 'TR-01', amountCents: 100000, establishmentFeeCents: 2500, originalEirAnnual: 0.071 },
  LOAN_INTEREST_ACCRUED: { facilityId: 3, amountCents: 125, days: 30, undrawnLimitCents: 50000 },
  LOAN_REPAYMENT_POSTED: { facilityId: 3, trancheId: 4, amountCents: 10125, principalCents: 10000, interestCents: 125 },
  LOAN_INTEREST_ADJUSTED: {},
  LOAN_LIABILITY_RECLASSIFIED: {
    asOfDate: '2026-12-31', autoReverseDate: '2027-01-01', amountCents: 5000,
    totalCarryingCents: 20000, totalCurrentCents: 5000, totalNonCurrentCents: 15000,
    covenantBreachReclassifiedCount: 0,
    journalLinesSpec: [
      { role: 'BORROWINGS_NON_CURRENT', side: 'DEBIT', amountCents: 5000 },
      { role: 'BORROWINGS_CURRENT', side: 'CREDIT', amountCents: 5000 },
    ],
  },
  LOAN_MODIFIED_OR_EXTINGUISHED: {
    trancheId: 4, modificationType: 'REFINANCING_MODIFICATION', isSubstantialModification: false,
    pvDeltaPct: 0.035, amountCents: 1250, pnlGainLossCents: -1250, breakCostCents: 500, feeWriteoffCents: 750,
  },
};

test('#1275 AC-01: Treasury and Loans publish sixteen immutable v1 registrations plus the v2 Loan modification contract', () => {
  const entries = Object.values(REGISTRATIONS);
  assert.equal(entries.length, 18);
  assert.deepEqual([...new Set(entries.map((entry) => entry.eventType))].sort(), Object.keys(validPayloads).sort());
  const pairs = new Set();
  const contractIds = new Set();
  const schemaIds = new Set();
  for (const entry of entries) {
    assert.ok([1, 2, 3].includes(entry.eventVersion));
    assert.ok(SUPPORTED_LEDGER_EVENT_TYPES.includes(entry.eventType));
    assert.equal(entry.receiver.module, 'entry.books');
    assert.equal(entry.receiver.boundary, 'POST /api/v1/ledger-events');
    assert.equal(entry.lifecycleStatus, 'ACTIVE');
    assert.ok(['IMPLEMENTED', 'PARTIAL', 'DECLARED_ONLY'].includes(entry.implementationStatus));
    assert.equal(entry.schema.$id, entry.schemaId);
    assert.equal(entry.schemaArtifact.path, 'src/models/shared/books-ledger-event-schemas/treasury-and-loans.js');
    const expectedExportKey = entry.eventVersion > 1 ? `${entry.eventType}_V${entry.eventVersion}` : entry.eventType;
    assert.equal(entry.schemaArtifact.exportName, `TREASURY_AND_LOAN_LEDGER_EVENT_SCHEMA_REGISTRATIONS.${expectedExportKey}.schema`);
    assert.equal(entry.schemaSha256, digest(entry.schema), `${entry.eventType} digest mismatch`);
    assert.ok(Object.isFrozen(entry));
    assert.ok(Object.isFrozen(entry.schema));
    const pair = `${entry.eventType}\u0000${entry.eventVersion}`;
    assert.equal(pairs.has(pair), false, `duplicate pair ${pair}`);
    assert.equal(contractIds.has(entry.contractId), false, `duplicate contractId ${entry.contractId}`);
    assert.equal(schemaIds.has(entry.schemaId), false, `duplicate schemaId ${entry.schemaId}`);
    pairs.add(pair); contractIds.add(entry.contractId); schemaIds.add(entry.schemaId);
  }
});

test('#1275 AC-01: all producer-backed payload fixtures validate and all required fields are enforced', () => {
  for (const [eventType, payload] of Object.entries(validPayloads)) {
    const schema = REGISTRATIONS[eventType].schema;
    const result = validateAgainstSchema(schema, payload);
    assert.equal(result.valid, true, `${eventType}: ${result.errors.join('; ')}`);
    for (const field of schema.required) {
      const missing = { ...payload };
      delete missing[field];
      assert.equal(validateAgainstSchema(schema, missing).valid, false, `${eventType} must require ${field}`);
    }
    assert.equal(validateAgainstSchema(schema, { ...payload, journalLines: [] }).valid, false, `${eventType} must reject raw journal instructions`);
  }
});

test('#1275 AC-01: nested bank-evidence contracts reject missing nested facts and unknown nested fields', () => {
  const settled = validPayloads.TREASURY_AP_PAYMENT_SETTLED;
  for (const [objectName, field] of [['payables', 'handoffPayloadSha256'], ['booksInvoice', 'journalEntryId'], ['treasuryPayment', 'executionReference'], ['treasuryTransaction', 'valueDate'], ['statementEvidence', 'parsedRecordSha256']]) {
    const payload = structuredClone(settled);
    delete payload[objectName][field];
    assert.equal(validateAgainstSchema(REGISTRATIONS.TREASURY_AP_PAYMENT_SETTLED.schema, payload).valid, false, `settlement must require ${objectName}.${field}`);
  }
  const returned = structuredClone(validPayloads.TREASURY_AP_PAYMENT_RETURNED);
  delete returned.returnEvidence.matchApprovedBy;
  assert.equal(validateAgainstSchema(REGISTRATIONS.TREASURY_AP_PAYMENT_RETURNED.schema, returned).valid, false);
  const spoofed = structuredClone(settled);
  spoofed.statementEvidence.journalLines = [];
  assert.equal(validateAgainstSchema(REGISTRATIONS.TREASURY_AP_PAYMENT_SETTLED.schema, spoofed).valid, false);
});

test('#1275 AC-01: constrained event variants reject invalid enums, invalid dates and unregistered fields', () => {
  const cases = [
    ['TREASURY_AP_PAYMENT_SETTLED', { ...validPayloads.TREASURY_AP_PAYMENT_SETTLED, contractVersion: 2 }],
    ['LOAN_MODIFIED_OR_EXTINGUISHED', { ...validPayloads.LOAN_MODIFIED_OR_EXTINGUISHED, modificationType: 'UNSUPPORTED' }],
    ['LOAN_LIABILITY_RECLASSIFIED', { ...validPayloads.LOAN_LIABILITY_RECLASSIFIED, asOfDate: '31-12-2026' }],
    ['LOAN_LIABILITY_RECLASSIFIED', { ...validPayloads.LOAN_LIABILITY_RECLASSIFIED, journalLinesSpec: [{ role: 'CASH', side: 'DEBIT', amountCents: 1 }, { role: 'BORROWINGS_CURRENT', side: 'CREDIT', amountCents: 1 }] }],
  ];
  for (const [eventType, payload] of cases) assert.equal(validateAgainstSchema(REGISTRATIONS[eventType].schema, payload).valid, false, eventType);
  for (const entry of Object.values(REGISTRATIONS)) {
    if (entry.schema.additionalProperties === false) {
      assert.equal(validateAgainstSchema(entry.schema, { ...validPayloads[entry.eventType], unexpected: true }).valid, false, entry.eventType);
    }
  }
});

test('#1275 AC-01: producerless Treasury deposit and Loan interest-adjustment names remain declarations, not invented producers', () => {
  for (const eventType of ['TREASURY_DEPOSIT_PLACED', 'TREASURY_DEPOSIT_MATURED', 'LOAN_INTEREST_ADJUSTED']) {
    const entry = REGISTRATIONS[eventType];
    assert.equal(entry.implementationStatus, 'DECLARED_ONLY');
    assert.deepEqual(entry.producers, []);
    assert.deepEqual(entry.schema.required, []);
    assert.equal(validateAgainstSchema(entry.schema, {}).valid, true);
  }
});
