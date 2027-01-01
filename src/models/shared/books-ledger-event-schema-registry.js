/**
 * Canonical immutable Books ledger-event schema registry (#1269 AC-02).
 *
 * This module composes the five reviewed domain-owned v1 artifact sets into one
 * Books-wide registry. The canonical validator uses its ACTIVE exact-pair
 * registrations as the production payload-schema selection boundary (#1269 AC-03).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { SUPPORTED_LEDGER_EVENT_TYPES } from './books-ledger-event-types.js';
import { LEASE_LEDGER_EVENT_SCHEMA_REGISTRATIONS } from './books-ledger-event-schemas/leasing.js';
import { TREASURY_AND_LOAN_LEDGER_EVENT_SCHEMA_REGISTRATIONS } from './books-ledger-event-schemas/treasury-and-loans.js';
import { PAYABLES_AND_RECEIVABLES_LEDGER_EVENT_SCHEMA_REGISTRATIONS } from './books-ledger-event-schemas/payables-and-receivables.js';
import { STOCK_LEDGER_EVENT_SCHEMA_REGISTRATIONS } from './books-ledger-event-schemas/stock.js';
import { PAYROLL_PROJECTS_INVESTMENTS_ASSETS_OPERATIONAL_SCHEMA_REGISTRATIONS } from './books-ledger-event-schemas/payroll-projects-investments-assets-operational.js';

export const BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY_VERSION = '1.0.0';
export const BOOKS_LEDGER_EVENT_SCHEMA_REGISTRATION_COUNT = 73;

export function booksLedgerEventSchemaPairKey(eventType, eventVersion) {
  return `${eventType}\u0000${eventVersion}`;
}

export function findBooksLedgerEventSchemaRegistration(
  eventType,
  eventVersion,
  registry = BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY
) {
  if (typeof eventType !== 'string'
    || !Number.isSafeInteger(eventVersion)
    || eventVersion <= 0) return null;
  const registration = registry?.[booksLedgerEventSchemaPairKey(eventType, eventVersion)];
  if (!registration
    || registration.eventType !== eventType
    || registration.eventVersion !== eventVersion
    || registration.lifecycleStatus !== 'ACTIVE') return null;
  return registration;
}

function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function digestBooksLedgerEventSchema(schema) {
  return createHash('sha256').update(canonicalize(schema)).digest('hex');
}

const domainRegistrations = [
  ...Object.values(LEASE_LEDGER_EVENT_SCHEMA_REGISTRATIONS),
  ...Object.values(TREASURY_AND_LOAN_LEDGER_EVENT_SCHEMA_REGISTRATIONS),
  ...Object.values(PAYABLES_AND_RECEIVABLES_LEDGER_EVENT_SCHEMA_REGISTRATIONS),
  ...Object.values(STOCK_LEDGER_EVENT_SCHEMA_REGISTRATIONS),
  ...Object.values(PAYROLL_PROJECTS_INVESTMENTS_ASSETS_OPERATIONAL_SCHEMA_REGISTRATIONS),
];

const registryEntries = domainRegistrations.map((registration) => [
  booksLedgerEventSchemaPairKey(registration.eventType, registration.eventVersion),
  registration,
]);

/**
 * Exact pair-keyed, source-controlled registry. Records and schema artifacts
 * are deeply frozen by their owning domain artifact modules.
 */
export const BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY = Object.freeze(
  Object.fromEntries(registryEntries),
);

function isDeepFrozen(value, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return true;
  seen.add(value);
  return Object.isFrozen(value) && Object.values(value).every((child) => isDeepFrozen(child, seen));
}

/**
 * Validate the integrated Books-wide registry without changing runtime
 * acceptance. This is the AC-02 publication/integrity gate; AC-03 owns use by
 * the live receiver.
 */
export function validateBooksLedgerEventSchemaRegistry({ repoRoot = process.cwd() } = {}) {
  const errors = [];
  const registrations = Object.values(BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY);
  const contractIds = new Set();
  const schemaIds = new Set();
  const eventTypes = new Set();

  if (registrations.length !== BOOKS_LEDGER_EVENT_SCHEMA_REGISTRATION_COUNT) {
    errors.push(`Expected ${BOOKS_LEDGER_EVENT_SCHEMA_REGISTRATION_COUNT} registrations; found ${registrations.length}.`);
  }
  if (registryEntries.length !== registrations.length) {
    errors.push('Duplicate exact (eventType, eventVersion) registration pair detected.');
  }

  for (const registration of registrations) {
    const {
      contractId, eventType, eventVersion, schemaId, schemaArtifact,
      schemaSha256, businessOwner, producers, receiver, lifecycleStatus,
      implementationStatus, evidence, schema,
    } = registration;

    if (typeof eventType !== 'string' || !eventType || !Number.isSafeInteger(eventVersion) || eventVersion <= 0) {
      errors.push(`Invalid event identity on ${contractId || '<unknown>'}.`);
      continue;
    }
    eventTypes.add(eventType);
    if (!SUPPORTED_LEDGER_EVENT_TYPES.includes(eventType)) {
      errors.push(`Unrecognised Books event type: ${eventType}.`);
    }
    if (contractIds.has(contractId)) errors.push(`Duplicate contractId: ${contractId}.`);
    contractIds.add(contractId);
    if (schemaIds.has(schemaId)) errors.push(`Duplicate schemaId: ${schemaId}.`);
    schemaIds.add(schemaId);

    if (!contractId || !schemaId || !businessOwner || !Array.isArray(producers)
      || !receiver?.module || !receiver?.boundary || !receiver?.source
      || !['PROPOSED', 'APPROVED', 'ACTIVE', 'DEPRECATED', 'RETIRED', 'DEFERRED', 'UNSUPPORTED'].includes(lifecycleStatus)
      || !['IMPLEMENTED', 'PARTIAL', 'DECLARED_ONLY'].includes(implementationStatus)
      || !Array.isArray(evidence) || evidence.length === 0) {
      errors.push(`Incomplete canonical registration metadata: ${eventType}/${eventVersion}.`);
    }
    if (lifecycleStatus !== 'ACTIVE') {
      errors.push(`Currently supported v1 pair is not ACTIVE: ${eventType}/${eventVersion} (${lifecycleStatus}).`);
    }
    if (implementationStatus === 'DECLARED_ONLY' && Array.isArray(producers) && producers.length !== 0) {
      errors.push(`DECLARED_ONLY registration must have no verified producers: ${eventType}.`);
    }
    if (implementationStatus !== 'DECLARED_ONLY' && Array.isArray(producers) && producers.length === 0) {
      errors.push(`Producer-backed implementation status has no producer evidence: ${eventType}.`);
    }
    if (eventType.toLowerCase().startsWith('custom.')) {
      const ownerPrefix = `custom.${businessOwner}.`;
      const suffix = eventType.startsWith(ownerPrefix) ? eventType.slice(ownerPrefix.length) : '';
      if (!suffix || !/^[a-z][a-z0-9._:-]{0,99}$/.test(suffix)) {
        errors.push(`Custom event name must use custom.<businessOwner>.<lower-case-name>: ${eventType}.`);
      }
      if (Array.isArray(producers) && producers.some((producer) => producer?.module !== businessOwner)) {
        errors.push(`Custom event producer module must match businessOwner: ${eventType}.`);
      }
    }
    if (schema?.$id !== schemaId) {
      errors.push(`Schema $id does not match schemaId: ${eventType}/${eventVersion}.`);
    }
    if (!schema || typeof schema !== 'object' || !/^[a-f0-9]{64}$/.test(schemaSha256 || '') || digestBooksLedgerEventSchema(schema) !== schemaSha256) {
      errors.push(`Schema SHA-256 mismatch: ${eventType}/${eventVersion}.`);
    }
    if (!schemaArtifact?.path || !schemaArtifact?.exportName) {
      errors.push(`Missing schema artifact locator: ${eventType}/${eventVersion}.`);
    } else if (!fs.existsSync(path.join(repoRoot, schemaArtifact.path))) {
      errors.push(`Schema artifact file does not exist: ${schemaArtifact.path}.`);
    }
    if (!isDeepFrozen(registration)) {
      errors.push(`Registration or nested schema is mutable: ${eventType}/${eventVersion}.`);
    }
  }

  const supported = new Set(SUPPORTED_LEDGER_EVENT_TYPES);
  for (const eventType of supported) {
    if (!BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY[booksLedgerEventSchemaPairKey(eventType, 1)]) {
      errors.push(`Missing exact v1 registration for supported event type: ${eventType}.`);
    }
  }
  for (const eventType of eventTypes) {
    if (!supported.has(eventType)) errors.push(`Registry contains unsupported event type: ${eventType}.`);
  }

  return {
    valid: errors.length === 0,
    errors,
    counts: {
      registrations: registrations.length,
      supportedEventTypes: SUPPORTED_LEDGER_EVENT_TYPES.length,
      uniqueEventTypes: eventTypes.size,
      uniqueContractIds: contractIds.size,
      uniqueSchemaIds: schemaIds.size,
      producerBacked: registrations.filter((entry) => Array.isArray(entry.producers) && entry.producers.length > 0).length,
      declaredOnly: registrations.filter((entry) => entry.implementationStatus === 'DECLARED_ONLY').length,
    },
  };
}
