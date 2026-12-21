import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPLOYEE_VEHICLE_EVENT_CONTRACTS,
  EMPLOYEE_VEHICLE_EVENT_SCHEMA_VERSION,
  validateEmployeeVehicleEvent,
} from '../../../../apps/leasing/employee-vehicle-event-contracts.js';

const base = {
  eventType: 'PAYROLL_DEDUCTION_ACKNOWLEDGED',
  schemaVersion: EMPLOYEE_VEHICLE_EVENT_SCHEMA_VERSION,
  producerModule: 'entry.pay',
  eventId: 'payroll-event-001',
  idempotencyKey: 'payroll-event-001',
  payload: {
    payrollRunId: 'RUN-001',
    payrollLineId: 'LINE-001',
    payrollJournalEntryId: 41,
    agreementId: 'EMP-VEH-001',
    profileId: 7,
    deedId: 11,
    employeeRef: 'EMP-001',
    componentType: 'NOVATED_PRE_TAX',
    amountCents: 55000,
    currency: 'AUD',
    effectiveDate: '2026-12-01',
    payDate: '2026-12-15',
    sourceReference: 'PAYROLL-RUN-001-LINE-001',
    evidence: { payslip: 'PAYSLIP-001', authority: 'SALARY-SACRIFICE-001' },
  },
};

test('employee-vehicle event contracts distinguish operational facts from Books journal ownership', () => {
  assert.equal(EMPLOYEE_VEHICLE_EVENT_CONTRACTS.PAYROLL_DEDUCTION_ACKNOWLEDGED.postingOwner, 'entry.pay');
  assert.equal(EMPLOYEE_VEHICLE_EVENT_CONTRACTS.PROVIDER_REMITTANCE_ACKNOWLEDGED.postingOwner, 'entry.treasury');
  assert.equal(EMPLOYEE_VEHICLE_EVENT_CONTRACTS.PACKAGING_POOL_MOVEMENT_RECORDED.postingOwner, 'not_implied_by_operational_pool');
  assert.equal(EMPLOYEE_VEHICLE_EVENT_CONTRACTS.EXTERNAL_SETTLEMENT_FACT_RECORDED.postingOwner, 'none_for_conduit');
  assert.ok(Object.values(EMPLOYEE_VEHICLE_EVENT_CONTRACTS).every((contract) => contract.createsBooksJournal === false));
});

test('payroll deduction acknowledgement validates its producer, posted journal identity and source evidence', () => {
  const event = validateEmployeeVehicleEvent(base);
  assert.equal(event.consumerModule, 'entry.lease');
  assert.equal(event.payload.amountCents, 55000);
  assert.equal(event.payload.componentType, 'NOVATED_PRE_TAX');
  assert.equal(event.createsBooksJournal, false);
});

test('employee-vehicle event contract rejects an untrusted producer and unsupported schema version', () => {
  assert.throws(() => validateEmployeeVehicleEvent({ ...base, producerModule: 'entry.lease' }), /producer does not own/);
  assert.throws(() => validateEmployeeVehicleEvent({ ...base, schemaVersion: 2 }), /Unsupported employee-vehicle event schema version/);
});

test('employee-vehicle event contract rejects non-positive, fractional and unsupported deduction amounts/types', () => {
  const { deedId: _deedId, ...payloadWithoutDeed } = base.payload;
  assert.throws(() => validateEmployeeVehicleEvent({ ...base, payload: payloadWithoutDeed }), /deedId is required/);
  assert.throws(() => validateEmployeeVehicleEvent({ ...base, payload: { ...base.payload, amountCents: 0 } }), /positive integer/);
  assert.throws(() => validateEmployeeVehicleEvent({ ...base, payload: { ...base.payload, amountCents: 1.5 } }), /positive integer/);
  assert.throws(() => validateEmployeeVehicleEvent({ ...base, payload: { ...base.payload, componentType: 'GENERIC_DEDUCTION' } }), /componentType/);
  assert.throws(() => validateEmployeeVehicleEvent({ ...base, payload: { ...base.payload, evidence: {} } }), /non-empty structured object/);
});

test('conduit settlement contract accepts external facts but never authorizes a Books journal', () => {
  const event = validateEmployeeVehicleEvent({
    eventType: 'EXTERNAL_SETTLEMENT_FACT_RECORDED',
    schemaVersion: 1,
    producerModule: 'entry.lease',
    eventId: 'settlement-fact-001',
    idempotencyKey: 'settlement-fact-001',
    payload: {
      agreementId: 'EMP-VEH-001', profileId: 7, settlementComponent: 'INSURER_PROCEEDS',
      amountCents: 120000, currency: 'AUD', effectiveDate: '2026-12-01',
      sourceReference: 'INSURER-SETTLEMENT-001', evidence: { settlementStatement: 'DOC-001' },
    },
  });
  assert.equal(event.postingOwner, 'none_for_conduit');
  assert.equal(event.createsBooksJournal, false);
});

test('provider remittance acknowledgement retains Treasury Books event and journal identities', () => {
  const event = validateEmployeeVehicleEvent({
    eventType: 'PROVIDER_REMITTANCE_ACKNOWLEDGED',
    schemaVersion: 1,
    producerModule: 'entry.treasury',
    entityId: 'entity-a', ledgerId: 7,
    eventId: 'treasury-remittance-001',
    idempotencyKey: 'treasury-remittance-001',
    payload: {
      paymentId: 1, allocationId: 'ALLOCATION-001',
      booksLedgerEventId: 82, journalEntryId: 93,
      agreementId: 'EMP-VEH-001', profileId: 7, deedId: 11,
      componentType: 'LEASE_PAYMENT', amountCents: 420000,
      currency: 'AUD', effectiveDate: '2026-12-16',
      providerName: 'Vehicle Financier', providerReference: 'FIN-001',
      invoiceReference: 'INV-001', sourceReference: 'BANK-TRANSFER-001',
      bankStatementImportId: 2, bankStatementLineId: 3, treasuryTransactionId: 4,
      bankEvidenceDigest: 'a'.repeat(64),
      evidence: { bankStatementLine: 'BANK-LINE-001' },
    },
  });
  assert.equal(event.postingOwner, 'entry.treasury');
  assert.equal(event.payload.booksLedgerEventId, 82);
  assert.equal(event.payload.journalEntryId, 93);
  assert.equal(event.payload.allocationId, 'ALLOCATION-001');
  assert.equal(event.payload.bankEvidenceDigest, 'a'.repeat(64));
  assert.equal(event.createsBooksJournal, false);
  assert.throws(() => validateEmployeeVehicleEvent({
    eventType: 'PROVIDER_REMITTANCE_ACKNOWLEDGED', schemaVersion: 1, producerModule: 'entry.treasury',
    entityId: 'entity-a', ledgerId: 7,
    eventId: 'treasury-remittance-bad', idempotencyKey: 'treasury-remittance-bad',
    payload: { ...event.payload, bankEvidenceDigest: 'not-a-digest' },
  }), /SHA-256 hex digest/);
});

test('operational pool movement contract requires an explicit direction and does not imply GL ownership', () => {
  const event = validateEmployeeVehicleEvent({
    eventType: 'PACKAGING_POOL_MOVEMENT_RECORDED',
    schemaVersion: 1,
    producerModule: 'entry.lease',
    eventId: 'pool-movement-001',
    idempotencyKey: 'pool-movement-001',
    payload: {
      profileId: 7, deedId: 11, movementType: 'FINANCE_PAYMENT', direction: 'OUTFLOW',
      amountCents: 85000, currency: 'AUD', effectiveDate: '2026-12-16',
      sourceReference: 'FINANCIER-INVOICE-001', evidence: { invoice: 'INVOICE-001', payment: 'PAYMENT-001' },
    },
  });
  assert.equal(event.postingOwner, 'not_implied_by_operational_pool');
  assert.equal(event.payload.direction, 'OUTFLOW');
  assert.equal(event.createsBooksJournal, false);
  assert.throws(() => validateEmployeeVehicleEvent({
    eventType: 'PACKAGING_POOL_MOVEMENT_RECORDED',
    schemaVersion: 1, producerModule: 'entry.lease', eventId: 'bad-pool',
    idempotencyKey: 'bad-pool',
    payload: { ...event.payload, direction: 'MAYBE' },
  }), /direction must be INFLOW or OUTFLOW/);
});

test('provider remittance reversal requires its original allocation and independent bank evidence', () => {
  const event = validateEmployeeVehicleEvent({
    eventType: 'PROVIDER_REMITTANCE_REVERSED',
    schemaVersion: 1,
    producerModule: 'entry.treasury',
    entityId: 'entity-a', ledgerId: 7,
    eventId: 'treasury-remittance-reversal-001',
    idempotencyKey: 'treasury-remittance-reversal-001',
    payload: {
      reversalId: 'reversal-001',
      originalEventId: 'treasury-remittance-001',
      originalAllocationId: 'ALLOCATION-001',
      paymentId: 1,
      booksLedgerEventId: 82,
      journalEntryId: 93,
      agreementId: 'EMP-VEH-001',
      profileId: 7,
      deedId: 11,
      componentType: 'LEASE_PAYMENT',
      amountCents: 12000,
      currency: 'AUD',
      effectiveDate: '2026-12-20',
      providerName: 'Vehicle Financier',
      providerReference: 'FIN-001',
      invoiceReference: 'INV-001',
      sourceReference: 'BANK-RETURN-001',
      bankStatementImportId: 12,
      bankStatementLineId: 13,
      treasuryTransactionId: 14,
      bankEvidenceDigest: 'c'.repeat(64),
      reason: 'Financier returned funds.',
      evidence: { bankStatementLine: 'BANK-RETURN-001' },
    },
  });
  assert.equal(event.postingOwner, 'entry.treasury');
  assert.equal(event.payload.originalAllocationId, 'ALLOCATION-001');
  assert.equal(event.payload.amountCents, 12000);
  assert.equal(event.createsBooksJournal, false);
  assert.throws(() => validateEmployeeVehicleEvent({
    eventType: 'PROVIDER_REMITTANCE_REVERSED',
    schemaVersion: 1, producerModule: 'entry.treasury', entityId: 'entity-a', ledgerId: 7,
    eventId: 'treasury-remittance-reversal-bad',
    idempotencyKey: 'treasury-remittance-reversal-bad',
    payload: { ...event.payload, reason: 'no', bankEvidenceDigest: 'invalid' },
  }), /five characters|SHA-256 hex digest/);
});
