import test from 'node:test';
import assert from 'node:assert/strict';
import { openStockDatabase } from '../../../../apps/stock/db.js';
import { createInventory } from '../../../../apps/stock/inventory-service.js';

function snapshotStockState(db) {
  const tables = [
    'inventory_items',
    'inventory_movements',
    'stock_inventory_fifo_layers',
    'stock_inventory_fifo_allocations',
    'stock_inventory_outbox',
    'stock_inventory_commands',
    'stock_inventory_movement_corrections',
  ];
  return Object.fromEntries(tables.map((table) => [
    table,
    db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
  ]));
}


test('Stock service replays and previews weighted-average correction without mutating posted movement facts', () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db);
    const item = inventory.createInventoryItem({
      sku: 'REPLAY-WA-01',
      name: 'Replay weighted average fixture',
      costingMethod: 'weighted_average',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 1);
    inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30', quantity: 2, unitCostCents: 1000, offsetAccountId: 1100,
    }, 1, null, 'replay-wa-purchase-1');
    inventory.recordInventorySale(item.id, {
      movementDate: '2026-12-30', quantity: 1,
    }, 1, null, 'replay-wa-sale-1');
    inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-31', quantity: 2, unitCostCents: 3000, offsetAccountId: 1100,
    }, 1, null, 'replay-wa-purchase-2');
    inventory.recordInventorySale(item.id, {
      movementDate: '2026-12-31', quantity: 1,
    }, 1, null, 'replay-wa-sale-2');

    const beforeReplayState = snapshotStockState(db);
    const baseline = inventory.replayInventoryMovementCosts(item.id, 1);
    assert.equal(baseline.reconcilesCurrentProjection, true);
    assert.equal(baseline.totalValueCents, inventory.getInventoryItem(item.id, 1).totalValueCents);
    assert.deepEqual(snapshotStockState(db), beforeReplayState, 'baseline replay must not mutate Stock persistence');

    const beforeState = snapshotStockState(db);
    const before = db.prepare('SELECT replay_facts_json AS facts, total_cost_cents AS cost FROM inventory_movements WHERE id = ?').get(
      db.prepare('SELECT id FROM inventory_movements WHERE item_id = ? ORDER BY id LIMIT 1').get(item.id).id
    );
    const preview = inventory.previewInventoryMovementCostCorrection(item.id, 1, {
      unitCostCents: 2000,
      totalCostCents: 4000,
    }, 1);
    assert.equal(preview.readOnly, true);
    assert.equal(preview.issueCosts[0].replayedCostCents, 2000);
    assert.equal(preview.issueCosts[1].replayedCostCents, 2667);
    assert.equal(preview.issueCosts[1].costDeltaCents, 334);
    const after = db.prepare('SELECT replay_facts_json AS facts, total_cost_cents AS cost FROM inventory_movements WHERE id = ?').get(
      db.prepare('SELECT id FROM inventory_movements WHERE item_id = ? ORDER BY id LIMIT 1').get(item.id).id
    );
    assert.deepEqual(after, before, 'preview must not mutate immutable movement evidence');
    assert.deepEqual(snapshotStockState(db), beforeState, 'replay and preview must not mutate any Stock persistence or outbox state');
    assert.equal(inventory.getInventoryItem(item.id, 1).totalValueCents, baseline.totalValueCents);
  } finally {
    db.close();
  }
});

test('Stock service previews FIFO correction with reallocated layer consumption and no persisted changes', () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db);
    const item = inventory.createInventoryItem({
      sku: 'REPLAY-FIFO-01',
      name: 'Replay FIFO fixture',
      costingMethod: 'fifo',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 1);
    const first = inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30', quantity: 2, unitCostCents: 1000, offsetAccountId: 1100,
    }, 1, null, 'replay-fifo-purchase-1');
    inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30', quantity: 2, unitCostCents: 2000, offsetAccountId: 1100,
    }, 1, null, 'replay-fifo-purchase-2');
    inventory.recordInventorySale(item.id, {
      movementDate: '2026-12-31', quantity: 3,
    }, 1, null, 'replay-fifo-sale-1');

    const beforeReplayState = snapshotStockState(db);
    const baseline = inventory.replayInventoryMovementCosts(item.id, 1);
    assert.equal(baseline.reconcilesCurrentProjection, true);
    assert.deepEqual(snapshotStockState(db), beforeReplayState, 'FIFO baseline replay must not mutate Stock persistence');

    const beforeState = snapshotStockState(db);
    const preview = inventory.previewInventoryMovementCostCorrection(item.id, 1, {
      unitCostCents: 1500,
      totalCostCents: 3000,
    }, 1);
    assert.equal(preview.issueCosts[0].recordedCostCents, 4000);
    assert.equal(preview.issueCosts[0].replayedCostCents, 5000);
    assert.equal(preview.issueCosts[0].costDeltaCents, 1000);
    assert.equal(preview.totalValueCents, 2000);
    assert.equal(inventory.getInventoryItem(item.id, 1).totalValueCents, 2000);
    assert.ok(first.item.id > 0);
    assert.deepEqual(snapshotStockState(db), beforeState, 'FIFO preview must not mutate movements, layers, allocations, outbox, commands or corrections');
  } finally {
    db.close();
  }
});


test('Stock service previews historical receipt quantity corrections without persisting them', () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db);
    const item = inventory.createInventoryItem({
      sku: 'REPLAY-WA-QTY-01',
      name: 'Replay weighted-average quantity fixture',
      costingMethod: 'weighted_average',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 1);
    inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30', quantity: 2, unitCostCents: 1000, offsetAccountId: 1100,
    }, 1, null, 'replay-wa-qty-purchase-1');
    inventory.recordInventorySale(item.id, {
      movementDate: '2026-12-30', quantity: 1,
    }, 1, null, 'replay-wa-qty-sale-1');
    inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-31', quantity: 2, unitCostCents: 3000, offsetAccountId: 1100,
    }, 1, null, 'replay-wa-qty-purchase-2');
    inventory.recordInventorySale(item.id, {
      movementDate: '2026-12-31', quantity: 1,
    }, 1, null, 'replay-wa-qty-sale-2');

    const beforeState = snapshotStockState(db);
    const preview = inventory.previewInventoryMovementCostCorrection(item.id, 1, { quantityDelta: 3 }, 1);
    assert.deepEqual(preview.issueCosts.map((issue) => issue.replayedCostCents), [1000, 2000]);
    assert.equal(preview.quantityOnHand, 3);
    assert.equal(preview.totalValueCents, 6000);
    assert.deepEqual(snapshotStockState(db), beforeState);
  } finally {
    db.close();
  }
});

test('Stock service refuses a replay when the current valuation projection is inconsistent', () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db);
    const item = inventory.createInventoryItem({
      sku: 'REPLAY-PROJECTION-01',
      name: 'Replay projection mismatch fixture',
      costingMethod: 'weighted_average',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 1);
    inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30', quantity: 2, unitCostCents: 1000, offsetAccountId: 1100,
    }, 1, null, 'replay-projection-purchase-1');
    db.prepare('UPDATE inventory_items SET total_value_cents = total_value_cents + 1 WHERE id = ? AND ledger_id = ?')
      .run(item.id, 1);
    assert.throws(
      () => inventory.replayInventoryMovementCosts(item.id, 1),
      (error) => error.code === 'STOCK_REPLAY_CURRENT_PROJECTION_MISMATCH'
    );
  } finally {
    db.close();
  }
});


test('replay rejects quantity, value and unit-cost projection mismatches independently', () => {
  for (const [column, expression, expectedFlag] of [
    ['quantity_on_hand', 'quantity_on_hand + 1', 'quantityMatches'],
    ['total_value_cents', 'total_value_cents + 1', 'valueMatches'],
    ['unit_cost_cents', 'unit_cost_cents + 1', 'unitCostMatches'],
  ]) {
    const db = openStockDatabase(':memory:');
    try {
      const inventory = createInventory(db);
      const item = inventory.createInventoryItem({
        sku: `REPLAY-PROJECTION-${column}`,
        name: 'Replay projection mismatch fixture',
        costingMethod: 'weighted_average',
        inventoryAccountId: 1300,
        cogsAccountId: 5100,
      }, 1);
      inventory.recordInventoryPurchase(item.id, {
        movementDate: '2026-12-30', quantity: 2, unitCostCents: 1000, offsetAccountId: 1100,
      }, 1, null, `replay-projection-${column}`);
      db.prepare(`UPDATE inventory_items SET ${column} = ${expression} WHERE id = ? AND ledger_id = ?`)
        .run(item.id, 1);
      assert.throws(
        () => inventory.replayInventoryMovementCosts(item.id, 1),
        (error) => error.code === 'STOCK_REPLAY_CURRENT_PROJECTION_MISMATCH' &&
          error.details[expectedFlag] === false
      );
    } finally {
      db.close();
    }
  }
});

test('FIFO replay rejects a persisted allocation that conflicts with immutable movement facts', () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db);
    const item = inventory.createInventoryItem({
      sku: 'REPLAY-FIFO-EVIDENCE-01',
      name: 'Replay FIFO allocation evidence fixture',
      costingMethod: 'fifo',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 1);
    inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30', quantity: 2, unitCostCents: 1000, offsetAccountId: 1100,
    }, 1, null, 'replay-fifo-evidence-purchase');
    inventory.recordInventorySale(item.id, {
      movementDate: '2026-12-31', quantity: 1,
    }, 1, null, 'replay-fifo-evidence-sale');
    db.exec('DROP TRIGGER IF EXISTS trg_stock_inventory_fifo_allocations_no_update');
    db.prepare('UPDATE stock_inventory_fifo_allocations SET quantity = quantity + 0.5 WHERE ledger_id = ? AND item_id = ?')
      .run(1, item.id);
    assert.throws(
      () => inventory.replayInventoryMovementCosts(item.id, 1),
      (error) => error.code === 'STOCK_FIFO_ALLOCATION_EVIDENCE_UNAVAILABLE'
    );
  } finally {
    db.close();
  }
});
