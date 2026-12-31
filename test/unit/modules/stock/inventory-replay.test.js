import test from 'node:test';
import assert from 'node:assert/strict';
import { replayInventoryCosting } from '../../../../apps/stock/inventory-replay.js';

function movement(movementId, movementType, quantityDelta, unitCostCents, totalCostCents, fifo = {}, extra = {}) {
  return {
    movementId,
    movementDate: '2026-12-30',
    facts: {
      schemaVersion: 1,
      costingMethod: extra.costingMethod || 'weighted_average',
      movementType,
      movementDate: '2026-12-30',
      quantityDelta,
      unitCostCents,
      totalCostCents,
      sourceActionRef: `stock.inventory.${movementType}`,
      sourceEventType: movementType === 'purchase' ? 'STOCK_INVENTORY_PURCHASED' : movementType === 'sale' ? 'STOCK_INVENTORY_SOLD' : 'STOCK_INVENTORY_COUNT_ADJUSTED',
      operationFacts: {},
      fifo,
      ...extra.facts,
    },
  };
}

test('moving weighted average is recalculated after every receipt and issue in recorded sequence', () => {
  const movements = [
    movement(1, 'purchase', 2, 1000, 2000),
    movement(2, 'sale', -1, 1000, 1000),
    movement(3, 'purchase', 2, 3000, 6000),
    movement(4, 'sale', -1, 2333, 2333),
  ];
  const result = replayInventoryCosting({ costingMethod: 'weighted_average', movements });
  assert.equal(result.quantityOnHand, 2);
  assert.equal(result.totalValueCents, 4667);
  assert.equal(result.unitCostCents, 2334);
  assert.deepEqual(result.issueCosts.map((issue) => issue.replayedCostCents), [1000, 2333]);
  assert.equal(result.issueCosts.reduce((sum, issue) => sum + issue.replayedCostCents, 0), 3333);
});

test('FIFO replay consumes oldest source layers and returns exact remaining layer evidence', () => {
  const movements = [
    movement(1, 'purchase', 2, 1000, 2000, { receiptLayerId: 'layer-a' }, { costingMethod: 'fifo' }),
    movement(2, 'purchase', 2, 2000, 4000, { receiptLayerId: 'layer-b' }, { costingMethod: 'fifo' }),
    movement(3, 'sale', -3, 1333, 4000, {
      allocations: [
        { layerId: 'layer-a', quantity: 2, carryingAmountCents: 2000 },
        { layerId: 'layer-b', quantity: 1, carryingAmountCents: 2000 },
      ],
    }, { costingMethod: 'fifo' }),
  ];
  const result = replayInventoryCosting({ costingMethod: 'fifo', movements });
  assert.equal(result.quantityOnHand, 1);
  assert.equal(result.totalValueCents, 2000);
  assert.deepEqual(result.remainingLayers, [{ layerId: 'layer-b', quantity: 1, unitCostCents: 2000 }]);
  assert.deepEqual(result.issueCosts[0].fifoAllocations, [
    { layerId: 'layer-a', quantity: 2, carryingAmountCents: 2000 },
    { layerId: 'layer-b', quantity: 1, carryingAmountCents: 2000 },
  ]);
});

test('FIFO reversal restores the exact original issue layer quantities and carrying value', () => {
  const original = movement(2, 'sale', -1, 1000, 1000, {
    allocations: [{ layerId: 'layer-a', quantity: 1, carryingAmountCents: 1000 }],
  }, { costingMethod: 'fifo' });
  const reversal = movement(3, 'sale', 1, 1000, 1000, {}, {
    costingMethod: 'fifo',
    facts: {
      reversalOfMovementId: 2,
      operationFacts: { originalMovementId: 2, originalReplayFacts: original.facts },
    },
  });
  const result = replayInventoryCosting({
    costingMethod: 'fifo',
    movements: [
      movement(1, 'purchase', 2, 1000, 2000, { receiptLayerId: 'layer-a' }, { costingMethod: 'fifo' }),
      original,
      reversal,
    ],
  });
  assert.equal(result.quantityOnHand, 2);
  assert.equal(result.totalValueCents, 2000);
  assert.deepEqual(result.remainingLayers, [{ layerId: 'layer-a', quantity: 2, unitCostCents: 1000 }]);
});

test('replay rejects a downstream weighted-average issue that becomes unfulfillable', () => {
  assert.throws(
    () => replayInventoryCosting({
      costingMethod: 'weighted_average',
      movements: [
        movement(1, 'purchase', 1, 1000, 1000),
        movement(2, 'sale', -2, 1000, 2000),
      ],
    }),
    (error) => error.code === 'STOCK_REPLAY_INSUFFICIENT_STOCK' && error.status === 409
  );
});

test('replay rejects FIFO issues without enough source-linked receipt quantity', () => {
  assert.throws(
    () => replayInventoryCosting({
      costingMethod: 'fifo',
      movements: [
        movement(1, 'purchase', 1, 1000, 1000, { receiptLayerId: 'layer-a' }, { costingMethod: 'fifo' }),
        movement(2, 'sale', -2, 1000, 2000, {}, { costingMethod: 'fifo' }),
      ],
    }),
    (error) => error.code === 'STOCK_REPLAY_INSUFFICIENT_FIFO_STOCK' && error.status === 409
  );
});

test('replay requires strictly increasing immutable movement IDs', () => {
  assert.throws(
    () => replayInventoryCosting({
      costingMethod: 'weighted_average',
      movements: [
        movement(2, 'purchase', 1, 1000, 1000),
        movement(1, 'sale', -1, 1000, 1000),
      ],
    }),
    (error) => error.code === 'STOCK_REPLAY_EVIDENCE_INVALID'
  );
});
