import { employeeVehicleEventSignatureKey as createSignatureKey } from '../../packages/shared-config/employee-vehicle-event-signature.js';

/**
 * Versioned cross-module contracts for employee-vehicle operational facts.
 *
 * These contracts describe facts exchanged between modules. They do not
 * authorize a Books journal. Journal ownership remains with the module that
 * owns the underlying financial transaction (for example Entry.Pay or
 * Entry.Treasury), and Books remains the journal authority.
 */

export const EMPLOYEE_VEHICLE_EVENT_SCHEMA_VERSION = 1;

export const EMPLOYEE_VEHICLE_EVENT_CONTRACTS = Object.freeze({
  PAYROLL_DEDUCTION_ACKNOWLEDGED: Object.freeze({
    producerModule: 'entry.pay',
    consumerModule: 'entry.lease',
    postingOwner: 'entry.pay',
    createsBooksJournal: false,
    required: Object.freeze([
      'payrollRunId', 'payrollLineId', 'payrollJournalEntryId', 'agreementId',
      'profileId', 'deedId', 'employeeRef', 'componentType', 'amountCents', 'currency',
      'effectiveDate', 'payDate', 'sourceReference', 'evidence',
    ]),
  }),
  PROVIDER_REMITTANCE_ACKNOWLEDGED: Object.freeze({
    producerModule: 'entry.treasury',
    consumerModule: 'entry.lease',
    postingOwner: 'entry.treasury',
    createsBooksJournal: false,
    required: Object.freeze([
      'paymentId', 'allocationId', 'booksLedgerEventId', 'journalEntryId',
      'agreementId', 'profileId', 'deedId', 'componentType', 'amountCents',
      'currency', 'effectiveDate', 'providerName', 'providerReference',
      'invoiceReference', 'sourceReference', 'bankStatementImportId',
      'bankStatementLineId', 'treasuryTransactionId', 'bankEvidenceDigest', 'evidence',
    ]),
  }),
  PROVIDER_REMITTANCE_REVERSED: Object.freeze({
    producerModule: 'entry.treasury',
    consumerModule: 'entry.lease',
    postingOwner: 'entry.treasury',
    createsBooksJournal: false,
    required: Object.freeze([
      'reversalId', 'originalEventId', 'originalAllocationId', 'paymentId',
      'booksLedgerEventId', 'journalEntryId', 'agreementId', 'profileId', 'deedId',
      'componentType', 'amountCents', 'currency', 'effectiveDate', 'providerName',
      'providerReference', 'invoiceReference', 'sourceReference',
      'bankStatementImportId', 'bankStatementLineId', 'treasuryTransactionId',
      'bankEvidenceDigest', 'reason', 'evidence',
    ]),
  }),
  PACKAGING_POOL_MOVEMENT_RECORDED: Object.freeze({
    producerModule: 'entry.lease',
    consumerModule: 'entry.lease',
    postingOwner: 'not_implied_by_operational_pool',
    createsBooksJournal: false,
    required: Object.freeze([
      'profileId', 'movementType', 'direction', 'amountCents', 'currency',
      'effectiveDate', 'sourceReference', 'evidence',
    ]),
  }),
  EXTERNAL_SETTLEMENT_FACT_RECORDED: Object.freeze({
    producerModule: 'entry.lease',
    consumerModule: 'entry.lease',
    postingOwner: 'none_for_conduit',
    createsBooksJournal: false,
    required: Object.freeze([
      'agreementId', 'profileId', 'settlementComponent', 'amountCents',
      'currency', 'effectiveDate', 'sourceReference', 'evidence',
    ]),
  }),
});

function requireText(value, field) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 200) throw new TypeError(field + ' must be a non-empty string of at most 200 characters.');
  return text;
}

function requireDate(value, field) {
  const date = requireText(value, field);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date + 'T00:00:00Z')) ||
      new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date) {
    throw new TypeError(field + ' must be a valid YYYY-MM-DD date.');
  }
  return date;
}

function requirePositiveInteger(value, field) {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new TypeError(field + ' must be a positive integer in minor currency units.');
  }
  return amount;
}

function requireEvidence(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length === 0) {
    throw new TypeError('evidence must be a non-empty structured object.');
  }
  return value;
}

/**
 * Validate and normalize an employee-vehicle event envelope.
 * The caller must separately authenticate producer identity and enforce
 * tenant/ledger ownership; a payload field is never proof of module identity.
 */
export function validateEmployeeVehicleEvent(envelope) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new TypeError('Employee-vehicle event envelope must be an object.');
  }
  const eventType = requireText(envelope.eventType, 'eventType');
  const contract = EMPLOYEE_VEHICLE_EVENT_CONTRACTS[eventType];
  if (!contract) throw new TypeError('Unsupported employee-vehicle event type: ' + eventType + '.');
  if (Number(envelope.schemaVersion) !== EMPLOYEE_VEHICLE_EVENT_SCHEMA_VERSION) {
    throw new TypeError('Unsupported employee-vehicle event schema version.');
  }
  if (requireText(envelope.producerModule, 'producerModule') !== contract.producerModule) {
    throw new TypeError('Employee-vehicle event producer does not own this event type.');
  }
  const eventId = requireText(envelope.eventId, 'eventId');
  const idempotencyKey = requireText(envelope.idempotencyKey, 'idempotencyKey');
  const hasTreasuryScope = eventType === 'PROVIDER_REMITTANCE_ACKNOWLEDGED' || eventType === 'PROVIDER_REMITTANCE_REVERSED';
  const entityId = hasTreasuryScope ? requireText(envelope.entityId, 'entityId') : null;
  const ledgerId = hasTreasuryScope ? requirePositiveInteger(envelope.ledgerId, 'ledgerId') : null;
  if (!envelope.payload || typeof envelope.payload !== 'object' || Array.isArray(envelope.payload)) {
    throw new TypeError('Employee-vehicle event payload must be an object.');
  }
  const payload = { ...envelope.payload };
  for (const field of contract.required) {
    if (payload[field] === undefined || payload[field] === null || payload[field] === '') {
      throw new TypeError(field + ' is required for ' + eventType + '.');
    }
  }
  payload.profileId = requirePositiveInteger(payload.profileId, 'profileId');
  if (payload.deedId !== undefined && payload.deedId !== null) {
    payload.deedId = requirePositiveInteger(payload.deedId, 'deedId');
  }
  payload.amountCents = requirePositiveInteger(payload.amountCents, 'amountCents');
  payload.currency = requireText(payload.currency, 'currency').toUpperCase();
  if (!/^[A-Z]{3}$/.test(payload.currency)) throw new TypeError('currency must be a three-letter ISO currency code.');
  payload.effectiveDate = requireDate(payload.effectiveDate, 'effectiveDate');
  payload.sourceReference = requireText(payload.sourceReference, 'sourceReference');
  payload.evidence = requireEvidence(payload.evidence);

  if (eventType === 'PAYROLL_DEDUCTION_ACKNOWLEDGED') {
    if (!['NOVATED_PRE_TAX', 'NOVATED_ECM'].includes(String(payload.componentType))) {
      throw new TypeError('componentType must be NOVATED_PRE_TAX or NOVATED_ECM.');
    }
    payload.payDate = requireDate(payload.payDate, 'payDate');
    payload.payrollJournalEntryId = requirePositiveInteger(payload.payrollJournalEntryId, 'payrollJournalEntryId');
  }
  if (eventType === 'PROVIDER_REMITTANCE_ACKNOWLEDGED') {
    payload.paymentId = requirePositiveInteger(payload.paymentId, 'paymentId');
    payload.deedId = requirePositiveInteger(payload.deedId, 'deedId');
    payload.booksLedgerEventId = requirePositiveInteger(payload.booksLedgerEventId, 'booksLedgerEventId');
    payload.journalEntryId = requirePositiveInteger(payload.journalEntryId, 'journalEntryId');
    payload.bankStatementImportId = requirePositiveInteger(payload.bankStatementImportId, 'bankStatementImportId');
    payload.bankStatementLineId = requirePositiveInteger(payload.bankStatementLineId, 'bankStatementLineId');
    payload.treasuryTransactionId = requirePositiveInteger(payload.treasuryTransactionId, 'treasuryTransactionId');
    payload.allocationId = requireText(payload.allocationId, 'allocationId');
    payload.providerName = requireText(payload.providerName, 'providerName');
    payload.providerReference = requireText(payload.providerReference, 'providerReference');
    payload.invoiceReference = requireText(payload.invoiceReference, 'invoiceReference');
    payload.componentType = requireText(payload.componentType, 'componentType').toUpperCase();
    if (!['LEASE_PAYMENT', 'RUNNING_COST', 'ADMIN_FEE', 'RESIDUAL_PAYOUT', 'INSURANCE', 'OTHER'].includes(payload.componentType)) {
      throw new TypeError('Unsupported provider remittance componentType.');
    }
    payload.bankEvidenceDigest = requireText(payload.bankEvidenceDigest, 'bankEvidenceDigest').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(payload.bankEvidenceDigest)) {
      throw new TypeError('bankEvidenceDigest must be a SHA-256 hex digest.');
    }
  }
  if (eventType === 'PROVIDER_REMITTANCE_REVERSED') {
    for (const field of ['reversalId', 'originalEventId', 'originalAllocationId', 'providerName',
      'providerReference', 'invoiceReference', 'reason']) {
      payload[field] = requireText(payload[field], field);
    }
    for (const field of ['paymentId', 'deedId', 'booksLedgerEventId', 'journalEntryId',
      'bankStatementImportId', 'bankStatementLineId', 'treasuryTransactionId']) {
      payload[field] = requirePositiveInteger(payload[field], field);
    }
    payload.componentType = requireText(payload.componentType, 'componentType').toUpperCase();
    if (!['LEASE_PAYMENT', 'RUNNING_COST', 'ADMIN_FEE', 'RESIDUAL_PAYOUT', 'INSURANCE', 'OTHER'].includes(payload.componentType)) {
      throw new TypeError('Unsupported provider remittance reversal componentType.');
    }
    if (payload.reason.trim().length < 5) throw new TypeError('reason must contain at least five characters.');
    payload.bankEvidenceDigest = requireText(payload.bankEvidenceDigest, 'bankEvidenceDigest').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(payload.bankEvidenceDigest)) {
      throw new TypeError('bankEvidenceDigest must be a SHA-256 hex digest.');
    }
  }
  if (eventType === 'PACKAGING_POOL_MOVEMENT_RECORDED') {
    if (!['INFLOW', 'OUTFLOW'].includes(String(payload.direction))) {
      throw new TypeError('direction must be INFLOW or OUTFLOW.');
    }
    if (!['PAYROLL_DEDUCTION', 'PROVIDER_REFUND', 'FINANCE_PAYMENT', 'RUNNING_COST', 'ADMIN_FEE', 'CORRECTION'].includes(String(payload.movementType))) {
      throw new TypeError('Unsupported packaging-pool movementType.');
    }
  }
  if (eventType === 'EXTERNAL_SETTLEMENT_FACT_RECORDED') {
    if (!['INSURER_PROCEEDS', 'FINANCIER_PAYOUT', 'REPORTED_POOL_REFUND'].includes(String(payload.settlementComponent))) {
      throw new TypeError('Unsupported external settlement component.');
    }
  }

  return Object.freeze({
    eventType,
    schemaVersion: EMPLOYEE_VEHICLE_EVENT_SCHEMA_VERSION,
    producerModule: contract.producerModule,
    consumerModule: contract.consumerModule,
    ...(hasTreasuryScope ? { entityId, ledgerId } : {}),
    eventId,
    idempotencyKey,
    postingOwner: contract.postingOwner,
    createsBooksJournal: false,
    payload: Object.freeze(payload),
  });
}

/**
 * Bind the shared first-party module signature to the complete event envelope.
 * The shared HMAC helper signs an idempotency key; appending the canonical
 * envelope hash makes that signature tamper-evident for this event contract.
 */
export function employeeVehicleEventSignatureKey(envelope, scope = {}) {
  const idempotencyKey = requireText(envelope?.idempotencyKey, 'idempotencyKey');
  const entityId = requireText(scope.entityId, 'entityId');
  const ledgerId = requirePositiveInteger(scope.ledgerId, 'ledgerId');
  return createSignatureKey(envelope, { entityId, ledgerId });
}
