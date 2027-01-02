import test from 'node:test';
import assert from 'node:assert/strict';
import { SUPPORTED_LEDGER_EVENT_TYPES } from '../../../src/models/accounting/ledger-events.js';
import {
  BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY,
  BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY_VERSION,
  BOOKS_LEDGER_EVENT_SCHEMA_REGISTRATION_COUNT,
  booksLedgerEventSchemaPairKey,
  validateBooksLedgerEventSchemaRegistry,
} from '../../../src/models/shared/books-ledger-event-schema-registry.js';

test('#1269 AC-02.2: the canonical Books registry composes exactly 74 immutable event/schema registrations', () => {
  const result = validateBooksLedgerEventSchemaRegistry();
  assert.equal(result.valid, true, result.errors.join('\n'));
  assert.equal(BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY_VERSION, '1.0.0');
  assert.equal(BOOKS_LEDGER_EVENT_SCHEMA_REGISTRATION_COUNT, 74);
  assert.equal(result.counts.registrations, 74);
  assert.equal(result.counts.supportedEventTypes, 72);
  assert.equal(result.counts.uniqueEventTypes, 72);
  assert.equal(result.counts.uniqueContractIds, 74);
  assert.equal(result.counts.uniqueSchemaIds, 74);
  assert.equal(Object.keys(BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY).length, 74);

  const registeredTypes = [...new Set(Object.values(BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY)
    .map((entry) => entry.eventType))].sort();
  assert.deepEqual(registeredTypes, [...SUPPORTED_LEDGER_EVENT_TYPES].sort());
});

test('#1269 AC-02.2: exact pair keys are canonical, unique and do not alias versions or event-name variants', () => {
  const keys = Object.keys(BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY);
  assert.equal(new Set(keys).size, 74);
  for (const eventType of SUPPORTED_LEDGER_EVENT_TYPES) {
    const registration = BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY[booksLedgerEventSchemaPairKey(eventType, 1)];
    assert.ok(registration, `missing ${eventType}/1`);
    assert.equal(registration.eventType, eventType);
    assert.equal(registration.eventVersion, 1);
    assert.equal(registration.schema.$id, registration.schemaId);
  }
  const v2 = BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY[booksLedgerEventSchemaPairKey('PROJECT_COST_ALLOCATED', 2)];
  assert.ok(v2, 'missing PROJECT_COST_ALLOCATED/2');
  assert.equal(v2.eventVersion, 2);
  assert.equal(v2.schemaId, 'entry://schemas/books/ledger-event/project.cost.allocated/v2');
  assert.equal(BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY[booksLedgerEventSchemaPairKey('LOAN_MODIFIED_OR_EXTINGUISHED', 2)]?.eventVersion, 2);
  assert.equal(BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY[booksLedgerEventSchemaPairKey('AR_INVOICE_POSTED', 2)], undefined);
  assert.equal(BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY[booksLedgerEventSchemaPairKey('ar_invoice_posted', 1)], undefined);
  assert.equal(BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY[booksLedgerEventSchemaPairKey(' AR_INVOICE_POSTED', 1)], undefined);
});

test('#1269 AC-02.2: registry metadata preserves producer evidence and explicit producerless declarations', () => {
  const registrations = Object.values(BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY);
  for (const entry of registrations) {
    assert.ok(entry.contractId);
    assert.ok(entry.schemaId);
    assert.ok(entry.schemaArtifact.path);
    assert.ok(entry.schemaArtifact.exportName);
    assert.ok(entry.businessOwner);
    assert.ok(entry.receiver.module);
    assert.ok(entry.receiver.boundary);
    assert.equal(entry.lifecycleStatus, 'ACTIVE');
    assert.ok(entry.evidence.length > 0);
    assert.ok(Object.isFrozen(entry));
    assert.ok(Object.isFrozen(entry.schema));
    if (entry.implementationStatus === 'DECLARED_ONLY') {
      assert.deepEqual(entry.producers, [], `${entry.eventType} must not claim a producer`);
    } else {
      assert.ok(entry.producers.length > 0, `${entry.eventType} must retain verified producer evidence`);
    }
  }
});
