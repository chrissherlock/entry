import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensureWarehouseSchema, createWarehouseEngine } from '../../../../apps/stock/warehouse-engine.js';

function seededWarehouse(t) {
  const db = new DatabaseSync(':memory:');
  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    db?.close();
  };
  t.after(cleanup);
  ensureWarehouseSchema(db);
  const engine = createWarehouseEngine(db);
  const location = engine.createLocation({ code: 'WH1', name: 'Main Warehouse' });
  engine.receiveAtLocation({ sku: 'SKU-A', locationId: location.id, qty: 1, totalCostCents: 900 });
  engine.receiveAtLocation({ sku: 'SKU-B', locationId: location.id, qty: 3, totalCostCents: 100 });
  engine.receiveAtLocation({ sku: 'SKU-C', locationId: location.id, qty: 2, totalCostCents: 300 });
  return { db, engine, location, cleanup };
}

test('Wave 0.5 stock: landed cost uses independent value- and quantity-weighted largest-remainder vectors', (t) => {
  // Independent value weights 900:100:300 allocate 101 cents as 70:8:23.
  const byValue = seededWarehouse(t);
  try {
    const result = byValue.engine.allocateLandedCost({
      totalCostCents: 101,
      allocationBasis: 'VALUE',
      targets: ['SKU-A', 'SKU-B', 'SKU-C'].map((sku) => ({ sku, locationId: byValue.location.id })),
    });
    assert.deepEqual(result.allocations.map((a) => a.allocatedCents), [70, 8, 23]);
    assert.equal(result.allocations.reduce((sum, a) => sum + a.allocatedCents, 0), 101);
    assert.deepEqual(
      ['SKU-A', 'SKU-B', 'SKU-C'].map((sku) =>
        byValue.db.prepare('SELECT total_value_cents AS value FROM stock_location_balances WHERE sku = ?').get(sku).value
      ),
      [970, 108, 323]
    );
  } finally {
    byValue.cleanup();
  }

  // Independent quantity weights 1:3:2 allocate 101 cents as 17:50:34.
  const byQuantity = seededWarehouse(t);
  try {
    const result = byQuantity.engine.allocateLandedCost({
      totalCostCents: 101,
      allocationBasis: 'QUANTITY',
      targets: ['SKU-A', 'SKU-B', 'SKU-C'].map((sku) => ({ sku, locationId: byQuantity.location.id })),
    });
    assert.deepEqual(result.allocations.map((a) => a.allocatedCents), [17, 50, 34]);
    assert.equal(result.allocations.reduce((sum, a) => sum + a.allocatedCents, 0), 101);
    assert.deepEqual(
      ['SKU-A', 'SKU-B', 'SKU-C'].map((sku) =>
        byQuantity.db.prepare('SELECT total_value_cents AS value FROM stock_location_balances WHERE sku = ?').get(sku).value
      ),
      [917, 150, 334]
    );
  } finally {
    byQuantity.cleanup();
  }
});

test('Wave 0.5 stock: partial transfer and default quantity adjustment conserve independently rounded cents', () => {
  let db = null;
  try {
    db = new DatabaseSync(':memory:');
    ensureWarehouseSchema(db);
    const engine = createWarehouseEngine(db);
    const source = engine.createLocation({ code: 'SRC', name: 'Source' });
    const destination = engine.createLocation({ code: 'DST', name: 'Destination' });
    engine.receiveAtLocation({ sku: 'ODD-COST', locationId: source.id, qty: 3, totalCostCents: 1001 });

    // One of three units receives round(1001 / 3) = 334 cents; 667 cents remain.
    const transfer = engine.dispatchTransfer({
      sku: 'ODD-COST',
      fromLocationId: source.id,
      toLocationId: destination.id,
      qty: 1,
    });
    assert.equal(transfer.transfer_value_cents, 334);
    assert.equal(engine.getTotalValuationSummary().totalInventoryCents, 1001);
    assert.equal(engine.getTotalValuationSummary().inTransitCents, 334);

    engine.receiveTransfer(transfer.id);
    assert.equal(engine.getTotalValuationSummary().totalInventoryCents, 1001);
    assert.equal(engine.getTotalValuationSummary().inTransitCents, 0);
    assert.equal(
      db.prepare('SELECT total_value_cents FROM stock_location_balances WHERE sku = ? AND location_id = ?').get('ODD-COST', source.id).total_value_cents,
      667
    );
    assert.equal(
      db.prepare('SELECT total_value_cents FROM stock_location_balances WHERE sku = ? AND location_id = ?').get('ODD-COST', destination.id).total_value_cents,
      334
    );

    // Removing one of the two remaining units uses symmetric half-away-from-zero rounding: 667 / 2 = 333.5 -> 334 cents.
    const adjustment = engine.recordReasonAdjustment({
      sku: 'ODD-COST',
      locationId: source.id,
      reasonCode: 'DAMAGE',
      qtyDelta: -1,
    });
    assert.equal(adjustment.value_delta_cents, -334);
    const remaining = db.prepare('SELECT qty_base, total_value_cents FROM stock_location_balances WHERE sku = ? AND location_id = ?').get('ODD-COST', source.id);
    assert.equal(remaining.qty_base, 1);
    assert.equal(remaining.total_value_cents, 333);
    assert.equal(engine.getTotalValuationSummary().totalInventoryCents, 667);
  } finally {
    db.close();
  }
});
