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

test('FIFO correction replay restores recalculated allocations for a later reversed issue and excludes it from active issue costs', () => {
  const originalIssue = movement(2, 'sale', -1, 1000, 1000, {
    allocations: [{ layerId: 'layer-a', quantity: 1, carryingAmountCents: 1000 }],
  }, { costingMethod: 'fifo' });
  const reversal = movement(3, 'sale', 1, 1000, 1000, {}, {
    costingMethod: 'fifo',
    facts: {
      reversalOfMovementId: 2,
      operationFacts: { originalMovementId: 2, originalReplayFacts: originalIssue.facts },
    },
  });
  const result = replayInventoryCosting({
    costingMethod: 'fifo',
    movements: [
      movement(1, 'purchase', 2, 1000, 2000, { receiptLayerId: 'layer-a' }, { costingMethod: 'fifo' }),
      originalIssue,
      reversal,
      movement(4, 'purchase', 2, 3000, 6000, { receiptLayerId: 'layer-b' }, { costingMethod: 'fifo' }),
      movement(5, 'sale', -1, 1000, 1000, {
        allocations: [{ layerId: 'layer-a', quantity: 1, carryingAmountCents: 1000 }],
      }, { costingMethod: 'fifo' }),
    ],
    correction: { movementId: 1, unitCostCents: 2000, totalCostCents: 4000 },
  });

  assert.equal(result.movementResults.find((row) => row.movementId === 2).replayedCostCents, 2000);
  assert.equal(result.movementResults.find((row) => row.movementId === 3).replayedCostCents, 2000);
  assert.deepEqual(result.movementResults.find((row) => row.movementId === 3).fifoAllocations, [
    { layerId: 'layer-a', quantity: 1, carryingAmountCents: 2000 },
  ]);
  assert.deepEqual(result.issueCosts.map((issue) => issue.movementId), [5]);
  assert.equal(result.issueCosts[0].recordedCostCents, 1000);
  assert.equal(result.issueCosts[0].replayedCostCents, 2000);
  assert.equal(result.issueCosts[0].costDeltaCents, 1000);
  assert.equal(result.quantityOnHand, 3);
  assert.equal(result.totalValueCents, 8000);
  assert.deepEqual(result.remainingLayers, [
    { layerId: 'layer-a', quantity: 1, unitCostCents: 2000 },
    { layerId: 'layer-b', quantity: 2, unitCostCents: 3000 },
  ]);
});

test('moving weighted-average correction replay restores recalculated cost for a later reversed issue and excludes it from active issue costs', () => {
  const originalIssue = movement(2, 'sale', -1, 1000, 1000);
  const reversal = movement(3, 'sale', 1, 1000, 1000, {}, {
    facts: {
      reversalOfMovementId: 2,
      operationFacts: { originalMovementId: 2, originalReplayFacts: originalIssue.facts },
    },
  });
  const result = replayInventoryCosting({
    costingMethod: 'weighted_average',
    movements: [
      movement(1, 'purchase', 2, 1000, 2000),
      originalIssue,
      reversal,
      movement(4, 'purchase', 2, 3000, 6000),
      movement(5, 'sale', -1, 2000, 2000),
    ],
    correction: { movementId: 1, unitCostCents: 2000, totalCostCents: 4000 },
  });

  assert.equal(result.movementResults.find((row) => row.movementId === 2).replayedCostCents, 2000);
  assert.equal(result.movementResults.find((row) => row.movementId === 3).replayedCostCents, 2000);
  assert.deepEqual(result.issueCosts.map((issue) => issue.movementId), [5]);
  assert.equal(result.issueCosts[0].recordedCostCents, 2000);
  assert.equal(result.issueCosts[0].replayedCostCents, 2500);
  assert.equal(result.issueCosts[0].costDeltaCents, 500);
  assert.equal(result.quantityOnHand, 3);
  assert.equal(result.totalValueCents, 7500);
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

test('weighted-average correction recomputes every later issue and exact cent delta', () => {
  const movements = [
    movement(1, 'purchase', 2, 1000, 2000),
    movement(2, 'sale', -1, 1000, 1000),
    movement(3, 'purchase', 2, 3000, 6000),
    movement(4, 'sale', -1, 2333, 2333),
  ];
  const result = replayInventoryCosting({
    costingMethod: 'weighted_average',
    movements,
    correction: { movementId: 1, unitCostCents: 2000, totalCostCents: 4000 },
  });
  assert.equal(result.issueCosts[0].replayedCostCents, 2000);
  assert.equal(result.issueCosts[0].costDeltaCents, 1000);
  assert.equal(result.issueCosts[1].replayedCostCents, 2667);
  assert.equal(result.issueCosts[1].costDeltaCents, 334);
  assert.equal(result.totalValueCents, 5333);
  assert.equal(result.quantityOnHand, 2);
});

test('FIFO correction reallocates downstream issues and reports exact layer/cost changes', () => {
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
  const result = replayInventoryCosting({
    costingMethod: 'fifo',
    movements,
    correction: { movementId: 1, unitCostCents: 1500, totalCostCents: 3000 },
  });
  assert.equal(result.issueCosts[0].recordedCostCents, 4000);
  assert.equal(result.issueCosts[0].replayedCostCents, 5000);
  assert.equal(result.issueCosts[0].costDeltaCents, 1000);
  assert.equal(result.totalValueCents, 2000);
  assert.deepEqual(result.remainingLayers, [{ layerId: 'layer-b', quantity: 1, unitCostCents: 2000 }]);
});

test('historical correction rejects a changed movement direction and missing targets', () => {
  const movements = [movement(1, 'purchase', 1, 1000, 1000)];
  assert.throws(
    () => replayInventoryCosting({
      costingMethod: 'weighted_average',
      movements,
      correction: { movementId: 1, quantityDelta: -1 },
    }),
    (error) => error.code === 'STOCK_REPLAY_CORRECTION_INVALID'
  );
  assert.throws(
    () => replayInventoryCosting({
      costingMethod: 'weighted_average',
      movements,
      correction: { movementId: 99, unitCostCents: 2000 },
    }),
    (error) => error.code === 'STOCK_REPLAY_CORRECTION_TARGET_NOT_FOUND'
  );
});

test('backdated effective dates do not reorder immutable recorded application sequence', () => {
  const receipt = movement(10, 'purchase', 2, 1000, 2000);
  receipt.movementDate = '2026-12-31';
  receipt.facts.movementDate = '2026-12-31';
  const issue = movement(11, 'sale', -1, 1000, 1000);
  issue.movementDate = '2026-12-01';
  issue.facts.movementDate = '2026-12-01';
  const first = replayInventoryCosting({ costingMethod: 'weighted_average', movements: [receipt, issue] });
  const second = replayInventoryCosting({ costingMethod: 'weighted_average', movements: [receipt, issue] });
  assert.equal(first.quantityOnHand, 1);
  assert.equal(first.totalValueCents, 1000);
  assert.deepEqual(first, second, 'identical immutable evidence must replay identically');
});


test('historical receipt quantity correction replays downstream FIFO and moving-average costs', () => {
  const weightedAverage = replayInventoryCosting({
    costingMethod: 'weighted_average',
    movements: [
      movement(1, 'purchase', 2, 1000, 2000),
      movement(2, 'sale', -1, 1000, 1000),
      movement(3, 'purchase', 2, 3000, 6000),
      movement(4, 'sale', -1, 2333, 2333),
    ],
    correction: { movementId: 1, quantityDelta: 3 },
  });
  assert.deepEqual(weightedAverage.issueCosts.map((issue) => issue.replayedCostCents), [1000, 2000]);
  assert.equal(weightedAverage.quantityOnHand, 3);
  assert.equal(weightedAverage.totalValueCents, 6000);

  const fifo = replayInventoryCosting({
    costingMethod: 'fifo',
    movements: [
      movement(1, 'purchase', 2, 1000, 2000, { receiptLayerId: 'layer-a' }, { costingMethod: 'fifo' }),
      movement(2, 'purchase', 2, 2000, 4000, { receiptLayerId: 'layer-b' }, { costingMethod: 'fifo' }),
      movement(3, 'sale', -3, 1333, 4000, {
        allocations: [
          { layerId: 'layer-a', quantity: 2, carryingAmountCents: 2000 },
          { layerId: 'layer-b', quantity: 1, carryingAmountCents: 2000 },
        ],
      }, { costingMethod: 'fifo' }),
    ],
    correction: { movementId: 1, quantityDelta: 3 },
  });
  assert.equal(fifo.issueCosts[0].replayedCostCents, 3000);
  assert.equal(fifo.issueCosts[0].costDeltaCents, -1000);
  assert.deepEqual(fifo.remainingLayers, [{ layerId: 'layer-b', quantity: 2, unitCostCents: 2000 }]);
  assert.equal(fifo.totalValueCents, 4000);
});

test('FIFO partial issues retain the rounding residual until full depletion and replay deterministically', () => {
  const movements = [
    movement(1, 'purchase', 3, 33, 100, { receiptLayerId: 'layer-rounding' }, { costingMethod: 'fifo' }),
    movement(2, 'sale', -1, 33, 33, {
      allocations: [{ layerId: 'layer-rounding', quantity: 1, carryingAmountCents: 33 }],
    }, { costingMethod: 'fifo' }),
    movement(3, 'sale', -2, 34, 67, {
      allocations: [{ layerId: 'layer-rounding', quantity: 2, carryingAmountCents: 67 }],
    }, { costingMethod: 'fifo' }),
  ];
  const first = replayInventoryCosting({ costingMethod: 'fifo', movements });
  const second = replayInventoryCosting({ costingMethod: 'fifo', movements });
  assert.deepEqual(first, second);
  assert.deepEqual(first.issueCosts.map((issue) => issue.replayedCostCents), [33, 67]);
  assert.equal(first.issueCosts.reduce((sum, issue) => sum + issue.replayedCostCents, 0), 100);
  assert.equal(first.quantityOnHand, 0);
  assert.equal(first.totalValueCents, 0);
});

test('replay rejects absent and unsupported-version immutable movement facts', () => {
  assert.throws(
    () => replayInventoryCosting({ costingMethod: 'weighted_average', movements: [{ movementId: 1, facts: null }] }),
    (error) => error.code === 'STOCK_REPLAY_EVIDENCE_INVALID'
  );
  assert.throws(
    () => replayInventoryCosting({
      costingMethod: 'weighted_average',
      movements: [{ movementId: 1, facts: { ...movement(1, 'purchase', 1, 1000, 1000).facts, schemaVersion: 2 } }],
    }),
    (error) => error.code === 'STOCK_REPLAY_EVIDENCE_INVALID'
  );
});


test('moving weighted-average partial issues assign the final cent residual on depletion', () => {
  const movements = [
    movement(1, 'purchase', 3, 33, 100),
    movement(2, 'sale', -1, 33, 33),
    movement(3, 'sale', -2, 34, 67),
  ];
  const first = replayInventoryCosting({ costingMethod: 'weighted_average', movements });
  const second = replayInventoryCosting({ costingMethod: 'weighted_average', movements });
  assert.deepEqual(first, second);
  assert.deepEqual(first.issueCosts.map((issue) => issue.replayedCostCents), [33, 67]);
  assert.equal(first.issueCosts.reduce((sum, issue) => sum + issue.replayedCostCents, 0), 100);
  assert.equal(first.quantityOnHand, 0);
  assert.equal(first.totalValueCents, 0);
});

test('replay rejects a costing-method mismatch and duplicate FIFO source-layer identity', () => {
  assert.throws(
    () => replayInventoryCosting({
      costingMethod: 'weighted_average',
      movements: [movement(1, 'purchase', 1, 1000, 1000, {}, { costingMethod: 'fifo' })],
    }),
    (error) => error.code === 'STOCK_REPLAY_COSTING_METHOD_MISMATCH'
  );
  assert.throws(
    () => replayInventoryCosting({
      costingMethod: 'fifo',
      movements: [
        movement(1, 'purchase', 1, 1000, 1000, { receiptLayerId: 'duplicate-layer' }, { costingMethod: 'fifo' }),
        movement(2, 'purchase', 1, 1000, 1000, { receiptLayerId: 'duplicate-layer' }, { costingMethod: 'fifo' }),
      ],
    }),
    (error) => error.code === 'STOCK_FIFO_LAYER_EVIDENCE_INVALID'
  );
});

test('replay rejects a compensating movement without valid original replay lineage', () => {
  const original = movement(1, 'purchase', 1, 1000, 1000);
  const reversal = movement(2, 'purchase', -1, 1000, 1000, {}, {
    facts: { reversalOfMovementId: 1, operationFacts: { originalMovementId: 1 } },
  });
  assert.throws(
    () => replayInventoryCosting({ costingMethod: 'weighted_average', movements: [original, reversal] }),
    (error) => error.code === 'STOCK_REPLAY_REVERSAL_LINEAGE_INVALID'
  );
});


test('FIFO reversal restores its original layer after the issue fully depletes inventory', () => {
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
      movement(1, 'purchase', 1, 1000, 1000, { receiptLayerId: 'layer-a' }, { costingMethod: 'fifo' }),
      original,
      reversal,
    ],
  });
  assert.equal(result.quantityOnHand, 1);
  assert.equal(result.totalValueCents, 1000);
  assert.deepEqual(result.remainingLayers, [{ layerId: 'layer-a', quantity: 1, unitCostCents: 1000 }]);
});
