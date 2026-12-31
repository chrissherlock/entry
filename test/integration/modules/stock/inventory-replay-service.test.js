import test from 'node:test';
import assert from 'node:assert/strict';
import { openStockDatabase } from '../../../../apps/stock/db.js';
import { createInventory } from '../../../../apps/stock/inventory-service.js';

function markMovementPosted(db, movementId, ledgerEventId, journalEntryId) {
  const movement = db.prepare(
    "UPDATE inventory_movements SET journal_entry_id = ?, posting_status = 'posted' WHERE id = ? AND ledger_id = ?"
  ).run(journalEntryId, movementId, 1);
  assert.equal(movement.changes, 1, `movement #${movementId} must be marked posted`);
  const outbox = db.prepare(
    "UPDATE stock_inventory_outbox SET status = 'posted', ledger_event_id = ?, journal_entry_id = ?, posted_at = '2026-12-31T00:00:00.000Z' WHERE aggregate_id = ? AND ledger_id = ?"
  ).run(ledgerEventId, journalEntryId, movementId, 1);
  assert.equal(outbox.changes, 1, `movement #${movementId} must have one acknowledged outbox row`);
  db.prepare(
    "UPDATE stock_inventory_movement_corrections SET status = 'posted' WHERE compensating_movement_id = ? AND ledger_id = ?"
  ).run(movementId, 1);
}

function latestMovementId(db, itemId) {
  return Number(db.prepare(
    'SELECT id FROM inventory_movements WHERE item_id = ? AND ledger_id = ? ORDER BY id DESC LIMIT 1'
  ).get(itemId, 1).id);
}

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


test('Stock service previews FIFO correction with a reversed downstream issue netted out and excluded from revaluation candidates', () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db);
    const item = inventory.createInventoryItem({
      sku: 'REPLAY-FIFO-REVERSAL-01',
      name: 'Replay FIFO reversed issue fixture',
      costingMethod: 'fifo',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 1);
    inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30', quantity: 2, unitCostCents: 1000, offsetAccountId: 1100,
    }, 1, null, 'replay-fifo-reversal-purchase-1');
    const sourceMovementId = latestMovementId(db, item.id);
    markMovementPosted(db, sourceMovementId, 4101, 5101);

    inventory.recordInventorySale(item.id, {
      movementDate: '2026-12-30', quantity: 1,
    }, 1, null, 'replay-fifo-reversal-sale-1');
    const reversedIssueId = latestMovementId(db, item.id);
    markMovementPosted(db, reversedIssueId, 4102, 5102);

    const reversal = inventory.reverseInventoryMovement(reversedIssueId, {
      reversalDate: '2026-12-30',
      reason: 'Reverse issue for replay fixture',
    }, 1, null, 'replay-fifo-reversal-command');
    markMovementPosted(db, reversal.compensatingMovementId, 4103, 5103);

    inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-31', quantity: 2, unitCostCents: 3000, offsetAccountId: 1100,
    }, 1, null, 'replay-fifo-reversal-purchase-2');
    markMovementPosted(db, latestMovementId(db, item.id), 4104, 5104);
    inventory.recordInventorySale(item.id, {
      movementDate: '2026-12-31', quantity: 1,
    }, 1, null, 'replay-fifo-reversal-sale-2');
    const activeIssueId = latestMovementId(db, item.id);
    markMovementPosted(db, activeIssueId, 4105, 5105);

    const beforeState = snapshotStockState(db);
    const baseline = inventory.replayInventoryMovementCosts(item.id, 1);
    assert.equal(baseline.reconcilesCurrentProjection, true);
    assert.deepEqual(baseline.issueCosts.map((issue) => issue.movementId), [activeIssueId]);
    assert.equal(baseline.totalValueCents, 7000);

    const preview = inventory.previewInventoryMovementCostCorrection(item.id, sourceMovementId, {
      unitCostCents: 2000,
      totalCostCents: 4000,
    }, 1);
    assert.deepEqual(preview.issueCosts.map((issue) => issue.movementId), [activeIssueId]);
    assert.equal(preview.issueCosts[0].recordedCostCents, 1000);
    assert.equal(preview.issueCosts[0].replayedCostCents, 2000);
    assert.equal(preview.issueCosts[0].costDeltaCents, 1000);
    assert.equal(preview.movementResults.find((row) => row.movementId === reversedIssueId).replayedCostCents, 2000);
    assert.equal(preview.movementResults.find((row) => row.movementId === reversal.compensatingMovementId).replayedCostCents, 2000);
    assert.equal(preview.quantityOnHand, 3);
    assert.equal(preview.totalValueCents, 8000);
    assert.deepEqual(snapshotStockState(db), beforeState, 'FIFO correction preview must not mutate the posted issue/reversal chain');
  } finally {
    db.close();
  }
});

test('Stock service previews moving weighted-average correction with a reversed downstream issue netted out and excluded from revaluation candidates', () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db);
    const item = inventory.createInventoryItem({
      sku: 'REPLAY-WA-REVERSAL-01',
      name: 'Replay weighted-average reversed issue fixture',
      costingMethod: 'weighted_average',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 1);
    inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30', quantity: 2, unitCostCents: 1000, offsetAccountId: 1100,
    }, 1, null, 'replay-wa-reversal-purchase-1');
    const sourceMovementId = latestMovementId(db, item.id);
    markMovementPosted(db, sourceMovementId, 4201, 5201);

    inventory.recordInventorySale(item.id, {
      movementDate: '2026-12-30', quantity: 1,
    }, 1, null, 'replay-wa-reversal-sale-1');
    const reversedIssueId = latestMovementId(db, item.id);
    markMovementPosted(db, reversedIssueId, 4202, 5202);

    const reversal = inventory.reverseInventoryMovement(reversedIssueId, {
      reversalDate: '2026-12-30',
      reason: 'Reverse issue for replay fixture',
    }, 1, null, 'replay-wa-reversal-command');
    markMovementPosted(db, reversal.compensatingMovementId, 4203, 5203);

    inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-31', quantity: 2, unitCostCents: 3000, offsetAccountId: 1100,
    }, 1, null, 'replay-wa-reversal-purchase-2');
    markMovementPosted(db, latestMovementId(db, item.id), 4204, 5204);
    inventory.recordInventorySale(item.id, {
      movementDate: '2026-12-31', quantity: 1,
    }, 1, null, 'replay-wa-reversal-sale-2');
    const activeIssueId = latestMovementId(db, item.id);
    markMovementPosted(db, activeIssueId, 4205, 5205);

    const beforeState = snapshotStockState(db);
    const baseline = inventory.replayInventoryMovementCosts(item.id, 1);
    assert.equal(baseline.reconcilesCurrentProjection, true);
    assert.deepEqual(baseline.issueCosts.map((issue) => issue.movementId), [activeIssueId]);
    assert.equal(baseline.totalValueCents, 6000);

    const preview = inventory.previewInventoryMovementCostCorrection(item.id, sourceMovementId, {
      unitCostCents: 2000,
      totalCostCents: 4000,
    }, 1);
    assert.deepEqual(preview.issueCosts.map((issue) => issue.movementId), [activeIssueId]);
    assert.equal(preview.issueCosts[0].recordedCostCents, 2000);
    assert.equal(preview.issueCosts[0].replayedCostCents, 2500);
    assert.equal(preview.issueCosts[0].costDeltaCents, 500);
    assert.equal(preview.movementResults.find((row) => row.movementId === reversedIssueId).replayedCostCents, 2000);
    assert.equal(preview.movementResults.find((row) => row.movementId === reversal.compensatingMovementId).replayedCostCents, 2000);
    assert.equal(preview.quantityOnHand, 3);
    assert.equal(preview.totalValueCents, 7500);
    assert.deepEqual(snapshotStockState(db), beforeState, 'weighted-average correction preview must not mutate the posted issue/reversal chain');
  } finally {
    db.close();
  }
});




test('Stock replay fails closed until a reversal has a complete Books acknowledgement', () => {
  const scenarios = [
    { name: 'pending reversal', configure: () => {} },
    {
      name: 'dead-lettered reversal',
      configure: (db, reversalId) => {
        db.prepare("UPDATE inventory_movements SET posting_status = 'dead_letter' WHERE id = ?").run(reversalId);
        db.prepare("UPDATE stock_inventory_outbox SET status = 'dead_letter' WHERE aggregate_id = ? AND ledger_id = 1").run(reversalId);
        db.prepare("UPDATE stock_inventory_movement_corrections SET status = 'dead_letter' WHERE compensating_movement_id = ? AND ledger_id = 1").run(reversalId);
      },
    },
    {
      name: 'correction relationship is not posted',
      configure: (db, reversalId) => {
        db.prepare("UPDATE inventory_movements SET posting_status = 'posted', journal_entry_id = 6301 WHERE id = ?").run(reversalId);
        db.prepare("UPDATE stock_inventory_outbox SET status = 'posted', ledger_event_id = 7301, journal_entry_id = 6301 WHERE aggregate_id = ? AND ledger_id = 1").run(reversalId);
      },
    },
    {
      name: 'outbox delivery failed',
      configure: (db, reversalId) => {
        db.prepare("UPDATE inventory_movements SET posting_status = 'posted', journal_entry_id = 6301 WHERE id = ?").run(reversalId);
        db.prepare("UPDATE stock_inventory_outbox SET status = 'failed', ledger_event_id = 7301, journal_entry_id = 6301 WHERE aggregate_id = ? AND ledger_id = 1").run(reversalId);
        db.prepare("UPDATE stock_inventory_movement_corrections SET status = 'posted' WHERE compensating_movement_id = ? AND ledger_id = 1").run(reversalId);
      },
    },
    {
      name: 'mismatched reversal outbox event type',
      configure: (db, reversalId) => {
        db.exec('DROP TRIGGER IF EXISTS trg_stock_inventory_outbox_facts_immutable');
        db.prepare("UPDATE inventory_movements SET posting_status = 'posted', journal_entry_id = 6301 WHERE id = ?").run(reversalId);
        db.prepare("UPDATE stock_inventory_outbox SET status = 'posted', event_type = 'STOCK_INVENTORY_SOLD', ledger_event_id = 7301, journal_entry_id = 6301 WHERE aggregate_id = ? AND ledger_id = 1").run(reversalId);
        db.prepare("UPDATE stock_inventory_movement_corrections SET status = 'posted' WHERE compensating_movement_id = ? AND ledger_id = 1").run(reversalId);
      },
    },
    {
      name: 'missing source outbox row',
      configure: (db, sourceId) => {
        db.exec('DROP TRIGGER IF EXISTS trg_stock_inventory_outbox_no_delete');
        db.prepare("DELETE FROM stock_inventory_outbox WHERE aggregate_id = ? AND ledger_id = 1").run(sourceId);
      },
    },
    {
      name: 'missing Books event ID',
      configure: (db, reversalId) => {
        db.prepare("UPDATE inventory_movements SET posting_status = 'posted', journal_entry_id = 6301 WHERE id = ?").run(reversalId);
        db.prepare("UPDATE stock_inventory_outbox SET status = 'posted', ledger_event_id = NULL, journal_entry_id = 6301 WHERE aggregate_id = ? AND ledger_id = 1").run(reversalId);
        db.prepare("UPDATE stock_inventory_movement_corrections SET status = 'posted' WHERE compensating_movement_id = ? AND ledger_id = 1").run(reversalId);
      },
    },
    {
      name: 'missing Books journal ID',
      configure: (db, reversalId) => {
        db.prepare("UPDATE inventory_movements SET posting_status = 'posted', journal_entry_id = 6301 WHERE id = ?").run(reversalId);
        db.prepare("UPDATE stock_inventory_outbox SET status = 'posted', ledger_event_id = 7301, journal_entry_id = 0 WHERE aggregate_id = ? AND ledger_id = 1").run(reversalId);
        db.prepare("UPDATE stock_inventory_movement_corrections SET status = 'posted' WHERE compensating_movement_id = ? AND ledger_id = 1").run(reversalId);
      },
    },
    {
      name: 'mismatched Books journal ID',
      configure: (db, reversalId) => {
        db.prepare("UPDATE inventory_movements SET posting_status = 'posted', journal_entry_id = 6301 WHERE id = ?").run(reversalId);
        db.prepare("UPDATE stock_inventory_outbox SET status = 'posted', ledger_event_id = 7301, journal_entry_id = 6302 WHERE aggregate_id = ? AND ledger_id = 1").run(reversalId);
        db.prepare("UPDATE stock_inventory_movement_corrections SET status = 'posted' WHERE compensating_movement_id = ? AND ledger_id = 1").run(reversalId);
      },
    },
  ];

  for (const scenario of scenarios) {
    const db = openStockDatabase(':memory:');
    try {
      const inventory = createInventory(db);
      const item = inventory.createInventoryItem({
        sku: `REPLAY-REVERSAL-ACK-${scenario.name.replace(/[^a-z0-9]+/gi, '-').toUpperCase()}`,
        name: 'Replay reversal acknowledgement fixture',
        costingMethod: 'weighted_average',
        inventoryAccountId: 1300,
        cogsAccountId: 5100,
      }, 1);
      inventory.recordInventoryPurchase(item.id, {
        movementDate: '2026-12-30', quantity: 2, unitCostCents: 1000, offsetAccountId: 1100,
      }, 1, null, `replay-reversal-ack-purchase-${scenario.name.replace(/[^a-z0-9]+/gi, '-')}`);
      markMovementPosted(db, latestMovementId(db, item.id), 6101, 6201);
      inventory.recordInventorySale(item.id, {
        movementDate: '2026-12-30', quantity: 1,
      }, 1, null, `replay-reversal-ack-sale-${scenario.name.replace(/[^a-z0-9]+/gi, '-')}`);
      const originalIssueId = latestMovementId(db, item.id);
      markMovementPosted(db, originalIssueId, 6102, 6202);
      const reversal = inventory.reverseInventoryMovement(originalIssueId, {
        reversalDate: '2026-12-30',
        reason: 'Reverse issue for acknowledgement test',
      }, 1, null, `replay-reversal-ack-command-${scenario.name.replace(/[^a-z0-9]+/gi, '-')}`);
      scenario.configure(db, reversal.compensatingMovementId);

      assert.throws(
        () => inventory.replayInventoryMovementCosts(item.id, 1),
        (error) => error.code === 'STOCK_REPLAY_REVERSAL_NOT_POSTED' && error.status === 409,
        scenario.name
      );
    } finally {
      db.close();
    }
  }

  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db);
    const item = inventory.createInventoryItem({
      sku: 'REPLAY-REVERSAL-ACK-POSTED',
      name: 'Replay acknowledged reversal fixture',
      costingMethod: 'weighted_average',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 1);
    inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30', quantity: 2, unitCostCents: 1000, offsetAccountId: 1100,
    }, 1, null, 'replay-reversal-ack-posted-purchase');
    markMovementPosted(db, latestMovementId(db, item.id), 7101, 7201);
    inventory.recordInventorySale(item.id, {
      movementDate: '2026-12-30', quantity: 1,
    }, 1, null, 'replay-reversal-ack-posted-sale');
    const originalIssueId = latestMovementId(db, item.id);
    markMovementPosted(db, originalIssueId, 7102, 7202);
    const reversal = inventory.reverseInventoryMovement(originalIssueId, {
      reversalDate: '2026-12-30',
      reason: 'Reverse issue for acknowledged test',
    }, 1, null, 'replay-reversal-ack-posted-command');
    markMovementPosted(db, reversal.compensatingMovementId, 7103, 7203);

    const replay = inventory.replayInventoryMovementCosts(item.id, 1);
    assert.equal(replay.reconcilesCurrentProjection, true);
    assert.deepEqual(replay.issueCosts, [], 'the fully reversed issue is not an active revaluation candidate');
  } finally {
    db.close();
  }
});


test('Stock resolves separate acknowledged Books posting pairs for the corrected source and affected issue', () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db);
    const item = inventory.createInventoryItem({
      sku: 'REVALUATION-LINEAGE-POSITIVE-01',
      name: 'Revaluation lineage positive fixture',
      costingMethod: 'fifo',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 1);
    inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30', quantity: 2, unitCostCents: 1000, offsetAccountId: 1100,
    }, 1, null, 'revaluation-lineage-source-purchase');
    const sourceMovementId = latestMovementId(db, item.id);
    markMovementPosted(db, sourceMovementId, 8101, 8201);

    inventory.recordInventorySale(item.id, {
      movementDate: '2026-12-31', quantity: 1,
    }, 1, null, 'revaluation-lineage-affected-sale');
    const issueMovementId = latestMovementId(db, item.id);
    markMovementPosted(db, issueMovementId, 8102, 8202);

    const beforeState = snapshotStockState(db);
    const lineage = inventory.resolveInventoryCostRevaluationPostingLineage(
      item.id,
      sourceMovementId,
      [issueMovementId],
      1
    );

    assert.equal(lineage.itemId, item.id);
    assert.equal(lineage.ledgerId, 1);
    assert.deepEqual(lineage.correctedMovement, {
      movementId: sourceMovementId,
      booksEventId: 8101,
      journalEntryId: 8201,
      eventType: 'STOCK_INVENTORY_PURCHASED',
    });
    assert.deepEqual(lineage.affectedIssues, [{
      movementId: issueMovementId,
      booksEventId: 8102,
      journalEntryId: 8202,
      eventType: 'STOCK_INVENTORY_SOLD',
    }]);
    assert.deepEqual(snapshotStockState(db), beforeState, 'lineage resolution must be read-only');
  } finally {
    db.close();
  }
});

test('Stock fails closed for missing, ambiguous or inconsistent original Books posting lineage', () => {
  const scenarios = [
    {
      name: 'pending source movement',
      configure: (db, sourceId) => {
        db.prepare("UPDATE inventory_movements SET posting_status = 'pending' WHERE id = ?").run(sourceId);
      },
    },
    {
      name: 'dead-lettered affected issue',
      configure: (db, sourceId, issueId) => {
        db.prepare("UPDATE inventory_movements SET posting_status = 'dead_letter' WHERE id = ?").run(issueId);
        db.prepare("UPDATE stock_inventory_outbox SET status = 'dead_letter' WHERE aggregate_id = ? AND ledger_id = 1").run(issueId);
      },
    },
    {
      name: 'missing Books event ID',
      configure: (db, sourceId) => {
        db.prepare("UPDATE stock_inventory_outbox SET ledger_event_id = NULL WHERE aggregate_id = ? AND ledger_id = 1").run(sourceId);
      },
    },
    {
      name: 'missing Books journal ID',
      configure: (db, sourceId, issueId) => {
        db.prepare("UPDATE inventory_movements SET journal_entry_id = NULL WHERE id = ?").run(issueId);
        db.prepare("UPDATE stock_inventory_outbox SET journal_entry_id = NULL WHERE aggregate_id = ? AND ledger_id = 1").run(issueId);
      },
    },
    {
      name: 'mismatched Books journal ID',
      configure: (db, sourceId, issueId) => {
        db.prepare("UPDATE stock_inventory_outbox SET journal_entry_id = 9999 WHERE aggregate_id = ? AND ledger_id = 1").run(issueId);
      },
    },
    {
      name: 'mismatched Books event type',
      configure: (db, sourceId, issueId) => {
        db.exec('DROP TRIGGER IF EXISTS trg_stock_inventory_outbox_facts_immutable');
        db.prepare("UPDATE stock_inventory_outbox SET event_type = 'STOCK_INVENTORY_PURCHASED' WHERE aggregate_id = ? AND ledger_id = 1").run(issueId);
      },
    },
    {
      name: 'mismatched entity scope',
      configure: (db, sourceId) => {
        db.exec('DROP TRIGGER IF EXISTS trg_stock_inventory_outbox_facts_immutable');
        db.prepare("UPDATE stock_inventory_outbox SET entity_id = 'other-entity' WHERE aggregate_id = ? AND ledger_id = 1").run(sourceId);
      },
    },
    {
      name: 'ambiguous source outbox evidence',
      configure: (db, sourceId) => {
        const original = db.prepare("SELECT * FROM stock_inventory_outbox WHERE aggregate_id = ? AND ledger_id = 1").get(sourceId);
        db.prepare(`
          INSERT INTO stock_inventory_outbox (
            idempotency_key, request_key, request_payload_hash, event_type, entity_id,
            ledger_id, aggregate_id, effective_date, external_ref, description, payload_json,
            status, journal_entry_id, ledger_event_id, posted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?, '2026-12-31T00:00:00.000Z')
        `).run(
          `${original.idempotency_key}:duplicate`,
          `${original.request_key}:duplicate`,
          original.request_payload_hash,
          original.event_type,
          original.entity_id,
          original.ledger_id,
          original.aggregate_id,
          original.effective_date,
          original.external_ref,
          original.description,
          original.payload_json,
          original.journal_entry_id,
          original.ledger_event_id
        );
      },
    },
  ];

  for (const scenario of scenarios) {
    const db = openStockDatabase(':memory:');
    try {
      const inventory = createInventory(db);
      const item = inventory.createInventoryItem({
        sku: `REVALUATION-LINEAGE-${scenario.name.replace(/[^a-z0-9]+/gi, '-').toUpperCase()}`,
        name: 'Revaluation lineage negative fixture',
        costingMethod: 'fifo',
        inventoryAccountId: 1300,
        cogsAccountId: 5100,
      }, 1);
      inventory.recordInventoryPurchase(item.id, {
        movementDate: '2026-12-30', quantity: 2, unitCostCents: 1000, offsetAccountId: 1100,
      }, 1, null, `revaluation-lineage-source-${scenario.name.replace(/[^a-z0-9]+/gi, '-')}`);
      const sourceMovementId = latestMovementId(db, item.id);
      markMovementPosted(db, sourceMovementId, 9101, 9201);
      inventory.recordInventorySale(item.id, {
        movementDate: '2026-12-31', quantity: 1,
      }, 1, null, `revaluation-lineage-issue-${scenario.name.replace(/[^a-z0-9]+/gi, '-')}`);
      const issueMovementId = latestMovementId(db, item.id);
      markMovementPosted(db, issueMovementId, 9102, 9202);

      scenario.configure(db, sourceMovementId, issueMovementId);
      assert.throws(
        () => inventory.resolveInventoryCostRevaluationPostingLineage(item.id, sourceMovementId, [issueMovementId], 1),
        (error) => error.code === 'STOCK_REVALUATION_POSTING_LINEAGE_UNAVAILABLE' && error.status === 409,
        scenario.name
      );
    } finally {
      db.close();
    }
  }
});

test('Stock rejects corrected-source self references, reversed issues and non-downstream issue candidates', () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db);
    const item = inventory.createInventoryItem({
      sku: 'REVALUATION-LINEAGE-ELIGIBILITY-01',
      name: 'Revaluation lineage eligibility fixture',
      costingMethod: 'weighted_average',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 1);
    inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30', quantity: 2, unitCostCents: 1000, offsetAccountId: 1100,
    }, 1, null, 'revaluation-lineage-eligibility-source');
    const sourceMovementId = latestMovementId(db, item.id);
    markMovementPosted(db, sourceMovementId, 10101, 10201);
    inventory.recordInventorySale(item.id, {
      movementDate: '2026-12-30', quantity: 1,
    }, 1, null, 'revaluation-lineage-eligibility-sale');
    const issueMovementId = latestMovementId(db, item.id);
    markMovementPosted(db, issueMovementId, 10102, 10202);

    assert.throws(
      () => inventory.resolveInventoryCostRevaluationPostingLineage(item.id, sourceMovementId, [sourceMovementId], 1),
      (error) => error.code === 'STOCK_REVALUATION_ISSUE_IDS_INVALID'
    );
    assert.throws(
      () => inventory.resolveInventoryCostRevaluationPostingLineage(item.id, issueMovementId, [sourceMovementId], 1),
      (error) => error.code === 'STOCK_REVALUATION_ISSUE_NOT_ELIGIBLE'
    );

    const reversal = inventory.reverseInventoryMovement(issueMovementId, {
      reversalDate: '2026-12-30',
      reason: 'Reverse issue for lineage test',
    }, 1, null, 'revaluation-lineage-eligibility-reversal');
    markMovementPosted(db, reversal.compensatingMovementId, 10103, 10203);
    assert.throws(
      () => inventory.resolveInventoryCostRevaluationPostingLineage(item.id, sourceMovementId, [issueMovementId], 1),
      (error) => error.code === 'STOCK_REVALUATION_ISSUE_NOT_ELIGIBLE'
    );
  } finally {
    db.close();
  }
});

function createCostRevaluationFixture(costingMethod, sku) {
  const db = openStockDatabase(':memory:');
  const inventory = createInventory(db);
  const item = inventory.createInventoryItem({
    sku,
    name: 'Cost revaluation fact derivation fixture',
    costingMethod,
    inventoryAccountId: 1300,
    cogsAccountId: 5100,
  }, 1);
  inventory.recordInventoryPurchase(item.id, {
    movementDate: '2026-12-30', quantity: 2, unitCostCents: 1000, offsetAccountId: 1100,
  }, 1, null, `${sku}-purchase-1`);
  const correctedMovementId = latestMovementId(db, item.id);
  markMovementPosted(db, correctedMovementId, 8101, 8201);
  inventory.recordInventorySale(item.id, {
    movementDate: '2026-12-30', quantity: 1,
  }, 1, null, `${sku}-sale-1`);
  const firstIssueId = latestMovementId(db, item.id);
  markMovementPosted(db, firstIssueId, 8102, 8202);
  inventory.recordInventoryPurchase(item.id, {
    movementDate: '2026-12-31', quantity: 2, unitCostCents: 3000, offsetAccountId: 1100,
  }, 1, null, `${sku}-purchase-2`);
  markMovementPosted(db, latestMovementId(db, item.id), 8103, 8203);
  inventory.recordInventorySale(item.id, {
    movementDate: '2026-12-31', quantity: 1,
  }, 1, null, `${sku}-sale-2`);
  const secondIssueId = latestMovementId(db, item.id);
  markMovementPosted(db, secondIssueId, 8104, 8204);
  return { db, inventory, itemId: item.id, correctedMovementId, issueIds: [firstIssueId, secondIssueId] };
}

function createNegativeSourceIssueCorrectionFixture(costingMethod, sku) {
  const db = openStockDatabase(':memory:');
  const inventory = createInventory(db);
  const item = inventory.createInventoryItem({
    sku,
    name: 'Negative source issue correction fixture',
    costingMethod,
    inventoryAccountId: 1300,
    cogsAccountId: 5100,
  }, 1);
  inventory.recordInventoryPurchase(item.id, {
    movementDate: '2026-12-30', quantity: 3, unitCostCents: 1000, offsetAccountId: 1100,
  }, 1, null, `${sku}-purchase-1`);
  markMovementPosted(db, latestMovementId(db, item.id), 8301, 8401);
  inventory.recordInventorySale(item.id, {
    movementDate: '2026-12-30', quantity: 1,
  }, 1, null, `${sku}-source-sale`);
  const correctedMovementId = latestMovementId(db, item.id);
  markMovementPosted(db, correctedMovementId, 8302, 8402);
  inventory.recordInventoryPurchase(item.id, {
    movementDate: '2026-12-31', quantity: 2, unitCostCents: 3000, offsetAccountId: 1100,
  }, 1, null, `${sku}-purchase-2`);
  markMovementPosted(db, latestMovementId(db, item.id), 8303, 8403);
  inventory.recordInventorySale(item.id, {
    movementDate: '2026-12-31', quantity: 1,
  }, 1, null, `${sku}-downstream-sale`);
  const downstreamIssueId = latestMovementId(db, item.id);
  markMovementPosted(db, downstreamIssueId, 8304, 8404);
  return { db, inventory, itemId: item.id, correctedMovementId, downstreamIssueId };
}

for (const costingMethod of ['fifo', 'weighted_average']) {
  test(`Stock service conserves a negative ${costingMethod} source issue quantity correction`, () => {
    const fixture = createNegativeSourceIssueCorrectionFixture(costingMethod, `REVALUE-NEGATIVE-SOURCE-${costingMethod.toUpperCase()}`);
    try {
      const result = fixture.inventory.deriveInventoryCostRevaluationFacts(
        fixture.itemId,
        fixture.correctedMovementId,
        {
          correctionId: 94,
          replayId: '3b241101-e2bb-4255-8caf-4136c566a962',
          quantityDelta: -0.5,
        },
        1
      );
      assert.equal(result.conservation.sourceContributionDeltaCents, 500);
      assert.ok(result.conservation.reconciles);
      if (costingMethod === 'fifo') {
        assert.deepEqual(result.facts, []);
        assert.equal(result.conservation.endingInventoryValueDeltaCents, 500);
      } else {
        assert.equal(result.facts.length, 1);
        assert.equal(result.facts[0].payload.correctedMovementEventType, 'STOCK_INVENTORY_SOLD');
        assert.equal(result.facts[0].payload.affectedIssueMovementId, fixture.downstreamIssueId);
        assert.equal(result.facts[0].payload.costDeltaCents, -111);
        assert.equal(result.conservation.endingInventoryValueDeltaCents, 611);
      }
    } finally {
      fixture.db.close();
    }
  });
}

for (const costingMethod of ['fifo', 'weighted_average']) {
  test(`Stock service derives read-only ${costingMethod} revaluation facts with both original Books posting pairs`, () => {
    const fixture = createCostRevaluationFixture(costingMethod, `REVALUE-${costingMethod.toUpperCase()}`);
    try {
      const before = snapshotStockState(fixture.db);
      const request = {
        correctionId: 91,
        replayId: '3b241101-e2bb-4255-8caf-4136c566a962',
        unitCostCents: 2000,
        totalCostCents: 4000,
      };
      const first = fixture.inventory.deriveInventoryCostRevaluationFacts(
        fixture.itemId, fixture.correctedMovementId, request, 1
      );
      const second = fixture.inventory.deriveInventoryCostRevaluationFacts(
        fixture.itemId, fixture.correctedMovementId, request, 1
      );
      assert.deepEqual(first, second, 'identical correction/replay inputs must derive identical facts');
      assert.deepEqual(first.facts.map((fact) => fact.payload.affectedIssueMovementId), fixture.issueIds);
      assert.ok(first.facts.every((fact) => fact.eventType === 'STOCK_INVENTORY_COST_REVALUED'));
      assert.ok(first.facts.every((fact) => fact.payload.correctedMovementBooksEventId === 8101));
      assert.ok(first.facts.every((fact) => fact.payload.correctedMovementJournalEntryId === 8201));
      assert.deepEqual(first.facts.map((fact) => fact.payload.affectedIssueBooksEventId), [8102, 8104]);
      assert.deepEqual(first.facts.map((fact) => fact.payload.affectedIssueJournalEntryId), [8202, 8204]);
      assert.ok(first.conservation.reconciles);
      assert.deepEqual(snapshotStockState(fixture.db), before, 'derivation must not mutate any Stock movement, valuation, allocation, outbox or command row');
    } finally {
      fixture.db.close();
    }
  });
}

test('Stock service refuses revaluation fact derivation when a changed posted issue lacks Books acknowledgement', () => {
  const fixture = createCostRevaluationFixture('fifo', 'REVALUE-MISSING-ACK');
  try {
    fixture.db.prepare(
      "UPDATE stock_inventory_outbox SET status = 'pending' WHERE aggregate_id = ? AND ledger_id = 1"
    ).run(fixture.issueIds[0]);
    assert.throws(
      () => fixture.inventory.deriveInventoryCostRevaluationFacts(
        fixture.itemId,
        fixture.correctedMovementId,
        {
          correctionId: 92,
          replayId: '3b241101-e2bb-4255-8caf-4136c566a962',
          unitCostCents: 2000,
          totalCostCents: 4000,
        },
        1
      ),
      (error) => error.code === 'STOCK_REVALUATION_POSTING_LINEAGE_UNAVAILABLE'
    );
  } finally {
    fixture.db.close();
  }
});

test('Stock service rejects pending movement state when its Books outbox is already posted', () => {
  const fixture = createCostRevaluationFixture('fifo', 'REVALUE-POSTING-STATE-MISMATCH');
  try {
    fixture.db.prepare(
      "UPDATE inventory_movements SET posting_status = 'pending', journal_entry_id = NULL WHERE id = ? AND ledger_id = 1"
    ).run(fixture.issueIds[0]);
    assert.throws(
      () => fixture.inventory.deriveInventoryCostRevaluationFacts(
        fixture.itemId,
        fixture.correctedMovementId,
        {
          correctionId: 93,
          replayId: '3b241101-e2bb-4255-8caf-4136c566a962',
          unitCostCents: 2000,
          totalCostCents: 4000,
        },
        1
      ),
      (error) => error.code === 'STOCK_COST_REVALUATION_LINEAGE_INVALID'
    );
  } finally {
    fixture.db.close();
  }
});



test('Stock revaluation derivation requires positive safe-integer item, movement and ledger IDs', () => {
  const fixture = createCostRevaluationFixture('fifo', 'REVALUE-STRICT-SCOPE-IDS');
  try {
    const before = snapshotStockState(fixture.db);
    const request = {
      correctionId: 101,
      replayId: '3b241101-e2bb-4255-8caf-4136c566a962',
      unitCostCents: 2000,
      totalCostCents: 4000,
    };
    const invalidCalls = [
      () => fixture.inventory.deriveInventoryCostRevaluationFacts(String(fixture.itemId), fixture.correctedMovementId, request, 1),
      () => fixture.inventory.deriveInventoryCostRevaluationFacts(fixture.itemId, String(fixture.correctedMovementId), request, 1),
      () => fixture.inventory.deriveInventoryCostRevaluationFacts(fixture.itemId, fixture.correctedMovementId, request, String(1)),
      () => fixture.inventory.deriveInventoryCostRevaluationFacts(0, fixture.correctedMovementId, request, 1),
      () => fixture.inventory.deriveInventoryCostRevaluationFacts(fixture.itemId, -1, request, 1),
      () => fixture.inventory.deriveInventoryCostRevaluationFacts(fixture.itemId, fixture.correctedMovementId, request, Number.MAX_SAFE_INTEGER + 1),
    ];
    for (const call of invalidCalls) {
      assert.throws(call, (error) => error.code === 'STOCK_COST_REVALUATION_SCOPE_INVALID');
      assert.deepEqual(snapshotStockState(fixture.db), before, 'invalid scope identifiers must not mutate Stock persistence');
    }
  } finally {
    fixture.db.close();
  }
});

test('Stock revaluation derivation rejects corrected movements from another item or ledger', () => {
  const fixture = createCostRevaluationFixture('fifo', 'REVALUE-CROSS-SCOPE');
  try {
    const otherItem = fixture.inventory.createInventoryItem({
      sku: 'REVALUE-CROSS-SCOPE-OTHER-ITEM',
      name: 'Other item scope fixture',
      costingMethod: 'fifo',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 1);
    fixture.inventory.recordInventoryPurchase(otherItem.id, {
      movementDate: '2026-12-30', quantity: 2, unitCostCents: 1000, offsetAccountId: 1100,
    }, 1, null, 'revalue-cross-scope-other-item-purchase');
    const otherItemMovementId = latestMovementId(fixture.db, otherItem.id);

    const otherLedgerItem = fixture.inventory.createInventoryItem({
      sku: 'REVALUE-CROSS-SCOPE-OTHER-LEDGER',
      name: 'Other ledger scope fixture',
      costingMethod: 'fifo',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 2);
    fixture.inventory.recordInventoryPurchase(otherLedgerItem.id, {
      movementDate: '2026-12-30', quantity: 2, unitCostCents: 1000, offsetAccountId: 1100,
    }, 2, null, 'revalue-cross-scope-other-ledger-purchase');
    const otherLedgerMovementId = Number(fixture.db.prepare(
      'SELECT id FROM inventory_movements WHERE item_id = ? AND ledger_id = ? ORDER BY id DESC LIMIT 1'
    ).get(otherLedgerItem.id, 2).id);

    const before = snapshotStockState(fixture.db);
    const request = {
      correctionId: 102,
      replayId: '3b241101-e2bb-4255-8caf-4136c566a962',
      unitCostCents: 2000,
      totalCostCents: 4000,
    };
    assert.throws(
      () => fixture.inventory.deriveInventoryCostRevaluationFacts(fixture.itemId, otherItemMovementId, request, 1),
      (error) => error.code === 'STOCK_COST_REVALUATION_SCOPE_INVALID'
    );
    assert.throws(
      () => fixture.inventory.deriveInventoryCostRevaluationFacts(fixture.itemId, otherLedgerMovementId, request, 1),
      (error) => error.code === 'STOCK_COST_REVALUATION_SCOPE_INVALID'
    );
    assert.throws(
      () => fixture.inventory.deriveInventoryCostRevaluationFacts(otherLedgerItem.id, otherLedgerMovementId, request, 1),
      (error) => error.status === 404
    );
    assert.deepEqual(snapshotStockState(fixture.db), before, 'cross-item and cross-ledger movement IDs must not mutate Stock persistence');
  } finally {
    fixture.db.close();
  }
});

test('Stock revaluation derivation requires the corrected posting to match the configured Stock entity', () => {
  const fixture = createCostRevaluationFixture('fifo', 'REVALUE-ENTITY-SCOPE');
  try {
    const before = snapshotStockState(fixture.db);
    const otherEntityInventory = createInventory(fixture.db, { entityId: 'another-stock-entity' });
    assert.throws(
      () => otherEntityInventory.deriveInventoryCostRevaluationFacts(
        fixture.itemId,
        fixture.correctedMovementId,
        {
          correctionId: 103,
          replayId: '3b241101-e2bb-4255-8caf-4136c566a962',
          unitCostCents: 2000,
          totalCostCents: 4000,
        },
        1
      ),
      (error) => error.code === 'STOCK_REVALUATION_POSTING_LINEAGE_UNAVAILABLE' &&
        error.details.outboxEntityId === 'default'
    );
    assert.deepEqual(snapshotStockState(fixture.db), before, 'entity-scope rejection must not mutate Stock persistence');
  } finally {
    fixture.db.close();
  }
});


test('Stock inventory costing method is immutable and revaluation accepts only the item method', () => {
  for (const costingMethod of ['fifo', 'weighted_average']) {
    const fixture = createCostRevaluationFixture(costingMethod, `REVALUE-IMMUTABLE-METHOD-${costingMethod.toUpperCase()}`);
    try {
      const before = fixture.db.prepare(
        'SELECT costing_method AS costingMethod FROM inventory_items WHERE id = ? AND ledger_id = ?'
      ).get(fixture.itemId, 1);
      const replacementMethod = costingMethod === 'fifo' ? 'weighted_average' : 'fifo';
      assert.throws(
        () => fixture.db.prepare(
          'UPDATE inventory_items SET costing_method = ? WHERE id = ? AND ledger_id = ?'
        ).run(replacementMethod, fixture.itemId, 1),
        /costing method is immutable/i
      );
      assert.deepEqual(
        fixture.db.prepare(
          'SELECT costing_method AS costingMethod FROM inventory_items WHERE id = ? AND ledger_id = ?'
        ).get(fixture.itemId, 1),
        before
      );
      const result = fixture.inventory.deriveInventoryCostRevaluationFacts(
        fixture.itemId,
        fixture.correctedMovementId,
        {
          correctionId: 105,
          replayId: '3b241101-e2bb-4255-8caf-4136c566a962',
          unitCostCents: 2000,
          totalCostCents: 4000,
        },
        1
      );
      assert.equal(result.costingMethod, costingMethod);
      assert.equal(result.facts.length, 2);
    } finally {
      fixture.db.close();
    }
  }
});


test('Stock revaluation service returns a stable canonical request fingerprint without mutating Stock state', () => {
  const fixture = createCostRevaluationFixture('weighted_average', 'REVALUE-REQUEST-FINGERPRINT');
  try {
    const before = snapshotStockState(fixture.db);
    const first = fixture.inventory.deriveInventoryCostRevaluationFacts(
      fixture.itemId,
      fixture.correctedMovementId,
      {
        correctionId: 110,
        replayId: '3b241101-e2bb-4255-8caf-4136c566a962',
        unitCostCents: 2000,
        totalCostCents: 4000,
      },
      1
    );
    const reordered = fixture.inventory.deriveInventoryCostRevaluationFacts(
      fixture.itemId,
      fixture.correctedMovementId,
      {
        correctionId: 110,
        replayId: '3b241101-e2bb-4255-8caf-4136c566a962',
        totalCostCents: 4000,
        unitCostCents: 2000,
      },
      1
    );
    const changed = fixture.inventory.deriveInventoryCostRevaluationFacts(
      fixture.itemId,
      fixture.correctedMovementId,
      {
        correctionId: 110,
        replayId: '3b241101-e2bb-4255-8caf-4136c566a962',
        unitCostCents: 2100,
        totalCostCents: 4200,
      },
      1
    );
    assert.equal(first.requestFingerprintVersion, 1);
    assert.equal(first.requestFingerprintAlgorithm, 'sha256');
    assert.equal(first.derivedFactsFingerprintVersion, 1);
    assert.equal(first.derivedFactsFingerprintAlgorithm, 'sha256');
    assert.match(first.derivedFactsFingerprint, /^[0-9a-f]{64}$/);
    assert.equal(first.eligibleAffectedIssueEventCount, first.facts.length);
    assert.match(first.requestFingerprint, /^[0-9a-f]{64}$/);
    assert.equal(reordered.requestFingerprint, first.requestFingerprint);
    assert.notEqual(changed.requestFingerprint, first.requestFingerprint);
    assert.deepEqual(snapshotStockState(fixture.db), before, 'request fingerprint derivation must not mutate Stock persistence');
  } finally {
    fixture.db.close();
  }
});


test('Stock revaluation service returns exact eligible event counts for zero, one and multiple FIFO and weighted-average facts', () => {
  for (const costingMethod of ['fifo', 'weighted_average']) {
    for (const expectedCount of [0, 1, 2]) {
      const db = openStockDatabase(':memory:');
      try {
        const inventory = createInventory(db);
        const item = inventory.createInventoryItem({
          sku: `REVALUE-COUNT-${costingMethod.toUpperCase()}-${expectedCount}`,
          name: 'Revaluation event-count fixture',
          costingMethod,
          inventoryAccountId: 1300,
          cogsAccountId: 5100,
        }, 1);
        inventory.recordInventoryPurchase(item.id, {
          movementDate: '2026-12-30',
          quantity: 4,
          unitCostCents: 1000,
          offsetAccountId: 1100,
        }, 1, null, `revalue-count-${costingMethod}-${expectedCount}-purchase`);
        const correctedMovementId = latestMovementId(db, item.id);
        markMovementPosted(db, correctedMovementId, 9101, 9201);
        for (let index = 0; index < expectedCount; index += 1) {
          inventory.recordInventorySale(item.id, {
            movementDate: '2026-12-31',
            quantity: 1,
          }, 1, null, `revalue-count-${costingMethod}-${expectedCount}-sale-${index + 1}`);
          markMovementPosted(db, latestMovementId(db, item.id), 9102 + index, 9202 + index);
        }
        const before = snapshotStockState(db);
        const result = inventory.deriveInventoryCostRevaluationFacts(
          item.id,
          correctedMovementId,
          {
            correctionId: 120 + expectedCount + (costingMethod === 'fifo' ? 0 : 10),
            replayId: '3b241101-e2bb-4255-8caf-4136c566a962',
            unitCostCents: 2000,
            totalCostCents: 8000,
          },
          1
        );
        assert.equal(result.facts.length, expectedCount);
        assert.equal(result.eligibleAffectedIssueEventCount, expectedCount);
        assert.deepEqual(snapshotStockState(db), before, 'event-count derivation must not mutate Stock persistence');
      } finally {
        db.close();
      }
    }
  }
});


test('Stock cost-revaluation batch manifest enforces independent ledger-scoped correction and replay uniqueness', () => {
  const db = openStockDatabase(':memory:');
  try {
    const insertBatch = ({ ledgerId, correctionId, replayId }) => db.prepare(`
      INSERT INTO stock_inventory_cost_revaluation_batches (
        ledger_id, entity_id, item_id, corrected_movement_id, correction_id, replay_id,
        costing_method, request_fingerprint_version, request_fingerprint_algorithm,
        request_fingerprint, derived_facts_fingerprint_version, derived_facts_fingerprint_algorithm,
        derived_facts_fingerprint, conservation_json, eligible_affected_issue_event_count
      ) VALUES (?, 'default', 31, 41, ?, ?, 'fifo', 1, 'sha256', ?, 1, 'sha256', ?, ?, 0)
    `).run(
      ledgerId,
      correctionId,
      replayId,
      'a'.repeat(64),
      'b'.repeat(64),
      JSON.stringify({
        downstreamIssueDeltaCents: 0,
        endingInventoryValueDeltaCents: 1000,
        sourceContributionDeltaCents: 1000,
        reconciledDeltaCents: 1000,
        reconciles: true,
      })
    );

    const replayA = '3b241101-e2bb-4255-8caf-4136c566a962';
    const replayB = '3b241101-e2bb-4255-8caf-4136c566a963';
    insertBatch({ ledgerId: 1, correctionId: 71, replayId: replayA });
    assert.throws(
      () => insertBatch({ ledgerId: 1, correctionId: 71, replayId: replayB }),
      /UNIQUE constraint failed: stock_inventory_cost_revaluation_batches\.ledger_id, stock_inventory_cost_revaluation_batches\.correction_id/
    );
    assert.throws(
      () => insertBatch({ ledgerId: 1, correctionId: 72, replayId: replayA }),
      /UNIQUE constraint failed: stock_inventory_cost_revaluation_batches\.ledger_id, stock_inventory_cost_revaluation_batches\.replay_id/
    );
    insertBatch({ ledgerId: 1, correctionId: 72, replayId: replayB });
    insertBatch({ ledgerId: 2, correctionId: 71, replayId: replayA });

    assert.equal(
      Number(db.prepare('SELECT COUNT(*) AS count FROM stock_inventory_cost_revaluation_batches').get().count),
      3
    );
    assert.deepEqual(
      db.prepare('SELECT ledger_id AS ledgerId, correction_id AS correctionId, replay_id AS replayId FROM stock_inventory_cost_revaluation_batches ORDER BY ledger_id, correction_id')
        .all()
        .map((row) => ({ ...row })),
      [
        { ledgerId: 1, correctionId: 71, replayId: replayA },
        { ledgerId: 1, correctionId: 72, replayId: replayB },
        { ledgerId: 2, correctionId: 71, replayId: replayA },
      ]
    );
  } finally {
    db.close();
  }
});
