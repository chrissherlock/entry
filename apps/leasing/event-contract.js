import { LEASE_LEDGER_EVENT_SCHEMA_REGISTRATIONS } from '../../src/models/shared/books-ledger-event-schemas/leasing.js';
import { validateAgainstSchema } from '../../src/models/shared/contract-schema-validator.js';
import { HttpError } from '../../packages/shared-runtime/index.js';

const REGISTRATIONS = LEASE_LEDGER_EVENT_SCHEMA_REGISTRATIONS;

export const ALLOWED_LEASING_PRODUCER_EVENT_TYPES = Object.freeze(
  Object.entries(REGISTRATIONS)
    .filter(([, registration]) => registration.implementationStatus !== 'DECLARED_ONLY')
    .map(([eventType]) => eventType)
);

const ALLOWED_SET = new Set(ALLOWED_LEASING_PRODUCER_EVENT_TYPES);
const STRICT_LIFECYCLE_EVENT_TYPES = new Set([
  ...ALLOWED_LEASING_PRODUCER_EVENT_TYPES.filter((eventType) => eventType.startsWith('lease.')),
  'LEASE_ACCEPTED',
  'LEASE_COMMENCED',
  'LEASE_SCHEDULE_POSTED',
  'LEASE_MODIFIED',
  'LEASE_RATE_ADJUSTED',
  'LEASE_CASUALTY_SETTLED',
  'LEASE_TERMINATED_EARLY',
  'LEASE_EXPIRED',
  'LEASE_ASSET_DISPOSED',
]);

const PROTECTED_INJECTED_FIELDS = Object.freeze([
  'entityId',
  'ledgerId',
  'sourceSystem',
  'sourceModule',
  'moduleGuid',
  'actor',
  'actorId',
  'createdBy',
  'journalEntryId',
  'ledgerEventId',
  'trustedProducer',
  'verifiedSignature',
  'bypassAuth',
  'journalLines',
  'postingLines',
  'glLines',
  'debits',
  'credits',
]);

const LEGACY_CALLER_PROTECTED_FIELDS = Object.freeze([
  'role',
  'leaseType',
  'contractId',
  'contractNumber',
  'entityId',
  'ledgerId',
  'sourceSystem',
  'moduleGuid',
  'actor',
  'journalLines',
  'postingLines',
  'glLines',
  'debits',
  'credits',
]);

function isValidCalendarDate(value) {
  const text = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const [y, m, d] = text.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export function assertNoLegacyCallerProtectedFields(extraPayload = {}, contract = null) {
  if (!extraPayload || typeof extraPayload !== 'object') return;
  const derived = contract && {
    role: contract.role,
    leaseType: contract.leaseType,
    contractId: contract.id,
    contractNumber: contract.contractNumber || `LEASE-${contract.id}`,
  };
  for (const key of LEGACY_CALLER_PROTECTED_FIELDS) {
    if (!Object.hasOwn(extraPayload, key)) continue;
    // Server-derived contract identity may be repeated only with the exact
    // server value; any attempt to override it is rejected fail-closed.
    if (derived && Object.hasOwn(derived, key) && String(extraPayload[key]) === String(derived[key])) {
      continue;
    }
    throw new HttpError(
      `Caller-supplied payload field "${key}" is forbidden for Leasing financial events.`,
      400,
      'LEASING_EVENT_PROTECTED_FIELD_FORBIDDEN',
      { field: key }
    );
  }
}

export function assertValidLeasingProducerEvent({ eventType, payload = {}, effectiveDate = null } = {}) {
  const type = String(eventType || '').trim();
  const registration = REGISTRATIONS[type];
  if (!type || !ALLOWED_SET.has(type) || !registration) {
    throw new HttpError(
      `Unsupported Leasing producer event type "${type || '(empty)'}". Allowed events: ${ALLOWED_LEASING_PRODUCER_EVENT_TYPES.join(', ')}.`,
      400,
      'LEASING_EVENT_TYPE_UNKNOWN',
      { eventType: type }
    );
  }
  if (effectiveDate !== null && effectiveDate !== undefined && !isValidCalendarDate(effectiveDate)) {
    throw new HttpError('effectiveDate must be a valid calendar date in YYYY-MM-DD format.', 400, 'LEASING_EVENT_DATE_INVALID');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new HttpError('Leasing event payload must be an object.', 400, 'LEASING_EVENT_SCHEMA_INVALID');
  }
  for (const key of PROTECTED_INJECTED_FIELDS) {
    if (Object.hasOwn(payload, key)) {
      throw new HttpError(
        `Leasing event payload must not supply protected field "${key}".`,
        400,
        'LEASING_EVENT_PROTECTED_FIELD_FORBIDDEN',
        { eventType: type, field: key }
      );
    }
  }
  if (STRICT_LIFECYCLE_EVENT_TYPES.has(type)) {
    const allowedKeys = new Set([
      ...Object.keys(registration.schema.properties || {}),
      ...(type === 'LEASE_COMMENCED' ? Object.keys(REGISTRATIONS['lease.commenced']?.schema?.properties || {}) : []),
    ]);
    for (const key of Object.keys(payload)) {
      if (!allowedKeys.has(key)) {
        throw new HttpError(
          `Leasing lifecycle event "${type}" does not accept field "${key}".`,
          400,
          'LEASING_EVENT_SCHEMA_INVALID',
          { eventType: type, field: key }
        );
      }
    }
  }
  const result = validateAgainstSchema(registration.schema, payload, { path: `ledgerEvent(${type}).payload` });
  if (!result.valid) {
    throw new HttpError(
      `Leasing event "${type}" failed canonical schema validation: ${result.errors.join('; ')}`,
      400,
      'LEASING_EVENT_SCHEMA_INVALID',
      { eventType: type, validationErrors: result.errors }
    );
  }
  return registration;
}
