/**
 * Immutable Books ledger-event payload schemas owned by Entry.Stock.
 *
 * This artifact is intentionally not wired into the live validator yet;
 * exact registry lookup is AC-03.1. Keep each (eventType, eventVersion)
 * registration explicit and source-controlled.
 */

const ARTIFACT_PATH = 'src/models/shared/books-ledger-event-schemas/stock.js';
const FORBIDDEN_PAYLOAD_PROPERTIES = Object.freeze([
  'journalLines',
  'postingLines',
  'glLines',
  'debits',
  'credits',
  'trustedProducer',
  'verifiedSignature',
  'bypassAuth',
]);

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function registration({
  contractId,
  eventType,
  schemaId,
  schemaSha256,
  implementationStatus,
  producers,
  schema,
  evidence,
}) {
  return deepFreeze({
    contractId,
    eventType,
    eventVersion: 1,
    schemaId,
    schemaArtifact: {
      path: ARTIFACT_PATH,
      exportName: `STOCK_LEDGER_EVENT_SCHEMA_REGISTRATIONS.${eventType}.schema`,
    },
    schemaSha256,
    businessOwner: 'entry.stock',
    producers,
    receiver: {
      module: 'entry.books',
      boundary: 'POST /api/v1/ledger-events',
      source: 'src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()',
    },
    lifecycleStatus: 'ACTIVE',
    implementationStatus,
    evidence,
    replacement: null,
    schema,
  });
}

const commonForbiddenProperties = [...FORBIDDEN_PAYLOAD_PROPERTIES];

export const STOCK_LEDGER_EVENT_SCHEMA_REGISTRATIONS = deepFreeze({
  STOCK_CONSUMABLE_PURCHASED: registration({
    contractId: 'books.event.stock.consumable.purchased.v1',
    eventType: 'STOCK_CONSUMABLE_PURCHASED',
    schemaId: 'entry://schemas/books/ledger-event/stock.consumable.purchased/v1',
    schemaSha256: '98c6555e1d2fd0335dbbcca7811375fbe3740dbed75a2210c9b0f42a7fb23d7d',
    implementationStatus: 'IMPLEMENTED',
    producers: [{
      module: 'entry.stock',
      sourcePath: 'apps/stock/consumables.js',
      sourceActionRef: 'stock.consumable.purchase',
      outboxTable: 'stock_outbox',
    }],
    evidence: [
      'apps/stock/consumables.js::recordPurchase()',
      'src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()',
      'test/integration/modules/stock/stock-consumables-engine.test.js',
    ],
    schema: {
      $id: 'entry://schemas/books/ledger-event/stock.consumable.purchased/v1',
      type: 'object',
      additionalProperties: false,
      required: ['itemId', 'batchId', 'units', 'amountCents'],
      forbiddenProperties: commonForbiddenProperties,
      properties: {
        itemId: { type: 'integer', minimum: 1 },
        batchId: { type: 'integer', minimum: 1 },
        units: { type: 'integer', minimum: 1 },
        amountCents: { type: 'integer', minimum: 0 },
      },
    },
  }),
  STOCK_CONSUMABLE_CONSUMED: registration({
    contractId: 'books.event.stock.consumable.consumed.v1',
    eventType: 'STOCK_CONSUMABLE_CONSUMED',
    schemaId: 'entry://schemas/books/ledger-event/stock.consumable.consumed/v1',
    schemaSha256: 'dae10c9d3b9287573b6ddd4d9ca96b6dd98b8d039775468443f9138b15524cc9',
    implementationStatus: 'IMPLEMENTED',
    producers: [{
      module: 'entry.stock',
      sourcePath: 'apps/stock/consumables.js',
      sourceActionRef: 'stock.consumable.consume',
      outboxTable: 'stock_outbox',
    }],
    evidence: [
      'apps/stock/consumables.js::recordConsumption()',
      'src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()',
      'test/integration/modules/stock/stock-consumables-engine.test.js',
    ],
    schema: {
      $id: 'entry://schemas/books/ledger-event/stock.consumable.consumed/v1',
      type: 'object',
      additionalProperties: false,
      required: ['itemId', 'units', 'amountCents', 'movementType'],
      forbiddenProperties: commonForbiddenProperties,
      properties: {
        itemId: { type: 'integer', minimum: 1 },
        units: { type: 'integer', minimum: 1 },
        amountCents: { type: 'integer', minimum: 0 },
        movementType: { type: 'string', enum: ['CONSUME_OUT'] },
      },
    },
  }),
  STOCK_CONSUMABLE_ADJUSTED: registration({
    contractId: 'books.event.stock.consumable.adjusted.v1',
    eventType: 'STOCK_CONSUMABLE_ADJUSTED',
    schemaId: 'entry://schemas/books/ledger-event/stock.consumable.adjusted/v1',
    schemaSha256: 'c2a65d8f56e554fa68b9d48acf23261d2f98d6c317b092a451ab4b3510c6ba29',
    implementationStatus: 'IMPLEMENTED',
    producers: [{
      module: 'entry.stock',
      sourcePath: 'apps/stock/consumables.js',
      sourceActionRef: 'stock.consumable.adjust',
      outboxTable: 'stock_outbox',
    }],
    evidence: [
      'apps/stock/consumables.js::recordConsumption()',
      'src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()',
      'test/integration/modules/stock/stock-consumables-engine.test.js',
    ],
    schema: {
      $id: 'entry://schemas/books/ledger-event/stock.consumable.adjusted/v1',
      type: 'object',
      additionalProperties: false,
      required: ['itemId', 'units', 'amountCents', 'movementType'],
      forbiddenProperties: commonForbiddenProperties,
      properties: {
        itemId: { type: 'integer', minimum: 1 },
        units: { type: 'integer', minimum: 1 },
        amountCents: { type: 'integer', minimum: 0 },
        movementType: { type: 'string', enum: ['WASTE_OR_SPOILAGE'] },
      },
    },
  }),
  STOCK_INVENTORY_PURCHASED: registration({
    contractId: 'books.event.stock.inventory.purchased.v1',
    eventType: 'STOCK_INVENTORY_PURCHASED',
    schemaId: 'entry://schemas/books/ledger-event/stock.inventory.purchased/v1',
    schemaSha256: '13c4db2582c2217044de2baec50c3843ee50cb390302e7e9842d16df5b65de39',
    implementationStatus: 'PARTIAL',
    producers: [{
      module: 'entry.stock',
      sourcePath: 'apps/stock/inventory-service.js',
      sourceActionRef: 'stock.inventory.purchase',
      outboxTable: 'stock_inventory_outbox',
    }],
    evidence: [
      'apps/stock/inventory-service.js::recordInventoryPurchase()',
      'src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()',
      'test/integration/shared/shared-outbox-and-stock-dispatch.test.js',
      'test/unit/modules/stock/inventory-replay.test.js',
    ],
    schema: {
      $id: 'entry://schemas/books/ledger-event/stock.inventory.purchased/v1',
      type: 'object',
      additionalProperties: false,
      required: ['movementId', 'itemId', 'sku', 'quantity', 'unitCostCents', 'amountCents', 'inventoryAccountId', 'offsetAccountId'],
      forbiddenProperties: commonForbiddenProperties,
      properties: {
        movementId: { type: 'integer', minimum: 1 },
        itemId: { type: 'integer', minimum: 1 },
        sku: { type: 'string', minLength: 1 },
        quantity: { type: 'number', exclusiveMinimum: 0 },
        unitCostCents: { type: 'integer', minimum: 1 },
        amountCents: { type: 'integer', minimum: 1 },
        inventoryAccountId: { type: 'integer', minimum: 1 },
        offsetAccountId: { type: 'integer', minimum: 1 },
      },
    },
  }),
  STOCK_INVENTORY_SOLD: registration({
    contractId: 'books.event.stock.inventory.sold.v1',
    eventType: 'STOCK_INVENTORY_SOLD',
    schemaId: 'entry://schemas/books/ledger-event/stock.inventory.sold/v1',
    schemaSha256: '66716b3893ab5ae7165106c2f8754b4aa11ef12e166f9334d5d584fdb254d83c',
    implementationStatus: 'PARTIAL',
    producers: [{
      module: 'entry.stock',
      sourcePath: 'apps/stock/inventory-service.js',
      sourceActionRef: 'stock.inventory.sale',
      outboxTable: 'stock_inventory_outbox',
    }],
    evidence: [
      'apps/stock/inventory-service.js::recordInventorySale()',
      'src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()',
      'test/integration/shared/shared-outbox-and-stock-dispatch.test.js',
      'test/unit/modules/stock/inventory-replay.test.js',
    ],
    schema: {
      $id: 'entry://schemas/books/ledger-event/stock.inventory.sold/v1',
      type: 'object',
      additionalProperties: false,
      required: ['movementId', 'itemId', 'sku', 'quantity', 'amountCents', 'costingMethod', 'cogsAccountId', 'inventoryAccountId'],
      forbiddenProperties: commonForbiddenProperties,
      properties: {
        movementId: { type: 'integer', minimum: 1 },
        itemId: { type: 'integer', minimum: 1 },
        sku: { type: 'string', minLength: 1 },
        quantity: { type: 'number', exclusiveMinimum: 0 },
        amountCents: { type: 'integer', minimum: 1 },
        costingMethod: { type: 'string', enum: ['fifo', 'weighted_average'] },
        cogsAccountId: { type: 'integer', minimum: 1 },
        inventoryAccountId: { type: 'integer', minimum: 1 },
      },
    },
  }),
  STOCK_INVENTORY_COUNT_ADJUSTED: registration({
    contractId: 'books.event.stock.inventory.count.adjusted.v1',
    eventType: 'STOCK_INVENTORY_COUNT_ADJUSTED',
    schemaId: 'entry://schemas/books/ledger-event/stock.inventory.count.adjusted/v1',
    schemaSha256: '65b9817553d7952b5eee8ca987d1d4c71ae4be1d3a55f9c5d5e8538d13987b64',
    implementationStatus: 'PARTIAL',
    producers: [{
      module: 'entry.stock',
      sourcePath: 'apps/stock/inventory-service.js',
      sourceActionRef: 'stock.inventory.count_adjustment',
      outboxTable: 'stock_inventory_outbox',
    }],
    evidence: [
      'apps/stock/inventory-service.js::recordPhysicalCount()',
      'src/models/accounting/ledger-events.js::createLedgerEventsService().processLedgerEvent()',
      'test/integration/shared/shared-outbox-and-stock-dispatch.test.js',
      'test/unit/modules/stock/inventory-replay.test.js',
    ],
    schema: {
      $id: 'entry://schemas/books/ledger-event/stock.inventory.count.adjusted/v1',
      type: 'object',
      additionalProperties: false,
      required: ['movementId', 'itemId', 'sku', 'quantityDelta', 'adjustmentDirection', 'amountCents', 'shrinkageAccountId', 'inventoryAccountId'],
      forbiddenProperties: commonForbiddenProperties,
      properties: {
        movementId: { type: 'integer', minimum: 1 },
        itemId: { type: 'integer', minimum: 1 },
        sku: { type: 'string', minLength: 1 },
        quantityDelta: { type: 'number' },
        adjustmentDirection: { type: 'string', enum: ['decrease', 'increase'] },
        amountCents: { type: 'integer', minimum: 1 },
        shrinkageAccountId: { type: 'integer', minimum: 1 },
        inventoryAccountId: { type: 'integer', minimum: 1 },
      },
    },
  }),
  STOCK_INVENTORY_MOVEMENT_REVERSED: registration({
    contractId: 'books.event.stock.inventory.movement.reversed.v1',
    eventType: 'STOCK_INVENTORY_MOVEMENT_REVERSED',
    schemaId: 'entry://schemas/books/ledger-event/stock.inventory.movement.reversed/v1',
    schemaSha256: '3d67239e0a271bb5eb832b16502dd7b81e4425330fa898e68c49ef36e24931ee',
    implementationStatus: 'PARTIAL',
    producers: [{
      module: 'entry.stock',
      sourcePath: 'apps/stock/inventory-service.js',
      sourceActionRef: 'stock.inventory.movement_reverse',
      outboxTable: 'stock_inventory_outbox',
    }],
    evidence: [
      'apps/stock/inventory-service.js::reverseInventoryMovement()',
      'src/models/accounting/ledger-events.js::buildStockMovementReversal()',
      'test/integration/modules/stock/perpetual-inventory-reversal-http.test.js',
      'test/integration/modules/stock/perpetual-inventory-outbox.test.js',
    ],
    schema: {
      $id: 'entry://schemas/books/ledger-event/stock.inventory.movement.reversed/v1',
      type: 'object',
      required: ['originalMovementId', 'originalBooksEventId', 'originalJournalEntryId', 'compensatingMovementId', 'originalEventType', 'reason', 'reversalDate'],
      forbiddenProperties: commonForbiddenProperties,
      properties: {
        originalMovementId: { type: 'integer', minimum: 1 },
        originalBooksEventId: { type: 'integer', minimum: 1 },
        originalJournalEntryId: { type: 'integer', minimum: 1 },
        compensatingMovementId: { type: 'integer', minimum: 1 },
        originalEventType: { type: 'string', enum: ['STOCK_INVENTORY_PURCHASED', 'STOCK_INVENTORY_SOLD', 'STOCK_INVENTORY_COUNT_ADJUSTED'] },
        reason: { type: 'string', minLength: 10, maxLength: 200 },
        reversalDate: { type: 'string', format: 'date' },
      },
    },
  }),
  STOCK_INVENTORY_COST_REVALUED: registration({
    contractId: 'books.event.stock.inventory.cost.revalued.v1',
    eventType: 'STOCK_INVENTORY_COST_REVALUED',
    schemaId: 'entry://schemas/books/ledger-event/stock.inventory.cost.revalued/v1',
    schemaSha256: 'e3d7b76bc0a638ec76fc998f7be8290915ac67cbcffb1df177fa8d6df499d250',
    implementationStatus: 'DECLARED_ONLY',
    producers: [],
    evidence: [
      'apps/stock/inventory-revaluation-facts.js::deriveInventoryCostRevaluationFacts()',
      'apps/stock/inventory-revaluation-persistence.js',
      'src/models/accounting/ledger-events.js::buildStockCostRevaluationPosting()',
      'test/integration/books/stock-cost-revaluation-compensation.test.js',
      'test/unit/modules/stock/inventory-revaluation-facts.test.js',
    ],
    schema: {
      $id: 'entry://schemas/books/ledger-event/stock.inventory.cost.revalued/v1',
      type: 'object',
      additionalProperties: false,
      required: [
        'correctionId', 'replayId', 'itemId', 'correctedMovementId',
        'affectedIssueMovementId', 'correctedMovementBooksEventId', 'correctedMovementJournalEntryId',
        'affectedIssueBooksEventId', 'affectedIssueJournalEntryId',
        'correctedMovementEventType', 'affectedIssueEventType', 'costingMethod',
        'recordedCostCents', 'recalculatedCostCents', 'costDeltaCents',
      ],
      forbiddenProperties: commonForbiddenProperties,
      properties: {
        correctionId: { type: 'integer', minimum: 1 },
        replayId: { type: 'string', format: 'uuid' },
        itemId: { type: 'integer', minimum: 1 },
        correctedMovementId: { type: 'integer', minimum: 1 },
        affectedIssueMovementId: { type: 'integer', minimum: 1 },
        correctedMovementBooksEventId: { type: 'integer', minimum: 1 },
        correctedMovementJournalEntryId: { type: 'integer', minimum: 1 },
        affectedIssueBooksEventId: { type: 'integer', minimum: 1 },
        affectedIssueJournalEntryId: { type: 'integer', minimum: 1 },
        correctedMovementEventType: { type: 'string', enum: ['STOCK_INVENTORY_PURCHASED', 'STOCK_INVENTORY_SOLD', 'STOCK_INVENTORY_COUNT_ADJUSTED'] },
        affectedIssueEventType: { type: 'string', enum: ['STOCK_INVENTORY_SOLD', 'STOCK_INVENTORY_COUNT_ADJUSTED'] },
        costingMethod: { type: 'string', enum: ['fifo', 'weighted_average'] },
        recordedCostCents: { type: 'integer', minimum: 0 },
        recalculatedCostCents: { type: 'integer', minimum: 0 },
        costDeltaCents: { type: 'integer' },
      },
    },
  }),
});
