import test from 'node:test';
import assert from 'node:assert/strict';
import { openStockDatabase } from '../../../../apps/stock/db.js';
import { createInventory } from '../../../../apps/stock/inventory-service.js';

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
    const first = inventory.recordInventoryPurchase(item.id, {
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

    const baseline = inventory.replayInventoryMovementCosts(item.id, 1);
    assert.equal(baseline.reconcilesCurrentProjection, true);
    assert.equal(baseline.totalValueCents, inventory.getInventoryItem(item.id, 1).totalValueCents);

    const before = db.prepare('SELECT replay_facts_json AS facts, total_cost_cents AS cost FROM inventory_movements WHERE id = ?').get(
      db.prepare('SELECT id FROM inventory_movements WHERE item_id = ? ORDER BY id LIMIT 1').get(item.id).id
    );
    const preview = inventory.previewInventoryMovementCostCorrection(item.id, first.item.id ? 1 : 1, {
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
  } finally {
    db.close();
  }
});
