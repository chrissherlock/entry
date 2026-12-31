import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SUPPORTED_LEDGER_EVENT_TYPES } from '../../../src/models/accounting/ledger-events.js';
import {
  buildLedgerEventPayloadSchema,
  validateAgainstSchema,
} from '../../../src/models/shared/contract-schema-validator.js';
import {
  STOCK_LEDGER_EVENT_SCHEMA_REGISTRATIONS,
} from '../../../src/models/shared/books-ledger-event-schemas/stock.js';

function canonicalize(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function digest(schema) {
  return createHash('sha256').update(canonicalize(schema)).digest('hex');
}

const validPayloads = {
  STOCK_CONSUMABLE_PURCHASED: {
    itemId: 4, batchId: 9, units: 24, amountCents: 1850,
  },
  STOCK_CONSUMABLE_CONSUMED: {
    itemId: 4, units: 3, amountCents: 240, movementType: 'CONSUME_OUT',
  },
  STOCK_CONSUMABLE_ADJUSTED: {
    itemId: 4, units: 2, amountCents: 160, movementType: 'WASTE_OR_SPOILAGE',
  },
  STOCK_INVENTORY_PURCHASED: {
    movementId: 31, itemId: 4, sku: 'SKU-004', quantity: 3,
    unitCostCents: 125, amountCents: 375, inventoryAccountId: 1300, offsetAccountId: 2000,
  },
  STOCK_INVENTORY_SOLD: {
    movementId: 32, itemId: 4, sku: 'SKU-004', quantity: 1.5,
    amountCents: 188, costingMethod: 'weighted_average', cogsAccountId: 5000, inventoryAccountId: 1300,
  },
  STOCK_INVENTORY_COUNT_ADJUSTED: {
    movementId: 33, itemId: 4, sku: 'SKU-004', quantityDelta: -2,
    adjustmentDirection: 'decrease', amountCents: 250, shrinkageAccountId: 5100, inventoryAccountId: 1300,
  },
  STOCK_INVENTORY_MOVEMENT_REVERSED: {
    originalMovementId: 31, originalBooksEventId: 401, originalJournalEntryId: 801,
    compensatingMovementId: 34, originalEventType: 'STOCK_INVENTORY_PURCHASED',
    reason: 'Correct duplicate purchase', reversalDate: '2026-12-31',
  },
  STOCK_INVENTORY_COST_REVALUED: {
    correctionId: 7, replayId: '2f1c4a10-1f6d-4a10-8a11-123456789abc',
    itemId: 4, correctedMovementId: 31, affectedIssueMovementId: 32,
    correctedMovementBooksEventId: 401, correctedMovementJournalEntryId: 801,
    affectedIssueBooksEventId: 402, affectedIssueJournalEntryId: 802,
    correctedMovementEventType: 'STOCK_INVENTORY_PURCHASED',
    affectedIssueEventType: 'STOCK_INVENTORY_SOLD', costingMethod: 'fifo',
    recordedCostCents: 12500, recalculatedCostCents: 13250, costDeltaCents: 750,
  },
};

test('#1277 AC-01: Stock publishes one immutable schema registration for each of its eight Books v1 event types', () => {
  const registrations = Object.values(STOCK_LEDGER_EVENT_SCHEMA_REGISTRATIONS);
  assert.equal(registrations.length, 8);
  assert.deepEqual(
    registrations.map((entry) => entry.eventType).sort(),
    [
      'STOCK_CONSUMABLE_ADJUSTED',
      'STOCK_CONSUMABLE_CONSUMED',
      'STOCK_CONSUMABLE_PURCHASED',
      'STOCK_INVENTORY_COST_REVALUED',
      'STOCK_INVENTORY_COUNT_ADJUSTED',
      'STOCK_INVENTORY_MOVEMENT_REVERSED',
      'STOCK_INVENTORY_PURCHASED',
      'STOCK_INVENTORY_SOLD',
    ].sort(),
  );

  const contractIds = new Set();
  const schemaIds = new Set();
  const pairs = new Set();
  for (const entry of registrations) {
    assert.equal(entry.eventVersion, 1);
    assert.ok(SUPPORTED_LEDGER_EVENT_TYPES.includes(entry.eventType), `${entry.eventType} must remain in the supported v1 vocabulary`);
    assert.equal(entry.businessOwner, 'entry.stock');
    assert.equal(entry.receiver.module, 'entry.books');
    assert.equal(entry.receiver.boundary, 'POST /api/v1/ledger-events');
    assert.equal(entry.lifecycleStatus, 'ACTIVE');
    assert.ok(['IMPLEMENTED', 'PARTIAL', 'DECLARED_ONLY'].includes(entry.implementationStatus));
    assert.ok(entry.schemaArtifact.path.endsWith('/stock.js'));
    assert.equal(entry.schemaArtifact.exportName, `STOCK_LEDGER_EVENT_SCHEMA_REGISTRATIONS.${entry.eventType}.schema`);
    assert.equal(entry.schema.$id, entry.schemaId);
    assert.equal(entry.schemaSha256, digest(entry.schema), `${entry.eventType} schema digest mismatch`);
    assert.ok(Object.isFrozen(entry));
    assert.ok(Object.isFrozen(entry.schema));
    assert.ok(Object.isFrozen(entry.schema.properties));

    const pair = `${entry.eventType}\u0000${entry.eventVersion}`;
    assert.equal(pairs.has(pair), false, `duplicate event/version pair ${entry.eventType}/${entry.eventVersion}`);
    assert.equal(contractIds.has(entry.contractId), false, `duplicate contractId ${entry.contractId}`);
    assert.equal(schemaIds.has(entry.schemaId), false, `duplicate schemaId ${entry.schemaId}`);
    pairs.add(pair);
    contractIds.add(entry.contractId);
    schemaIds.add(entry.schemaId);
  }
});

test('#1277 AC-01: Stock v1 schemas validate source-backed payloads and reject missing/forbidden fields', () => {
  for (const [eventType, payload] of Object.entries(validPayloads)) {
    const entry = STOCK_LEDGER_EVENT_SCHEMA_REGISTRATIONS[eventType];
    const result = validateAgainstSchema(entry.schema, payload);
    assert.equal(result.valid, true, `${eventType}: ${result.errors.join('; ')}`);

    for (const requiredField of entry.schema.required) {
      const missing = { ...payload };
      delete missing[requiredField];
      const rejected = validateAgainstSchema(entry.schema, missing);
      assert.equal(rejected.valid, false, `${eventType} must reject missing ${requiredField}`);
    }

    const forbidden = validateAgainstSchema(entry.schema, { ...payload, journalLines: [] });
    assert.equal(forbidden.valid, false, `${eventType} must reject caller-supplied journal lines`);
  }
});

test('#1277 AC-01: Stock event schemas constrain producer enums and reject unknown fields where the v1 contract is closed', () => {
  const enumFailures = [
    ['STOCK_CONSUMABLE_CONSUMED', { movementType: 'WASTE_OR_SPOILAGE' }],
    ['STOCK_CONSUMABLE_ADJUSTED', { movementType: 'CONSUME_OUT' }],
    ['STOCK_INVENTORY_SOLD', { costingMethod: 'last_in_first_out' }],
    ['STOCK_INVENTORY_COUNT_ADJUSTED', { adjustmentDirection: 'sideways' }],
    ['STOCK_INVENTORY_COST_REVALUED', { affectedIssueEventType: 'STOCK_INVENTORY_PURCHASED' }],
  ];
  for (const [eventType, override] of enumFailures) {
    const result = validateAgainstSchema(
      STOCK_LEDGER_EVENT_SCHEMA_REGISTRATIONS[eventType].schema,
      { ...validPayloads[eventType], ...override },
    );
    assert.equal(result.valid, false, `${eventType} must reject ${JSON.stringify(override)}`);
  }

  for (const entry of Object.values(STOCK_LEDGER_EVENT_SCHEMA_REGISTRATIONS)) {
    if (entry.schema.additionalProperties === false) {
      const result = validateAgainstSchema(entry.schema, {
        ...validPayloads[entry.eventType],
        unregisteredField: 'must not be accepted',
      });
      assert.equal(result.valid, false, `${entry.eventType} must reject unregistered fields`);
    }
  }
});

test('#1277 AC-01: Existing dedicated Stock v1 schema branches are preserved byte-for-byte at the schema-object level', () => {
  for (const eventType of ['STOCK_INVENTORY_MOVEMENT_REVERSED', 'STOCK_INVENTORY_COST_REVALUED']) {
    assert.deepEqual(
      STOCK_LEDGER_EVENT_SCHEMA_REGISTRATIONS[eventType].schema,
      buildLedgerEventPayloadSchema(eventType, 1),
      `${eventType} must retain its existing dedicated v1 schema`,
    );
  }
});
