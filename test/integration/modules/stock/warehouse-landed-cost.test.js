import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensureWarehouseSchema, createWarehouseEngine } from '../../../../apps/stock/warehouse-engine.js';

test('Issues #95 & #108: warehouse engine rejects negative stock value and uses largest-remainder landed-cost allocation', () => {
  let db = null;
  try {
    db = new DatabaseSync(':memory:');
    ensureWarehouseSchema(db);
    const eng = createWarehouseEngine(db);
    const loc = eng.createLocation({ code: 'WH1', name: 'Main Warehouse' });
    eng.receiveAtLocation({ sku: 'SKU-A', locationId: loc.id, qty: 10, totalCostCents: 1000 });
    eng.receiveAtLocation({ sku: 'SKU-B', locationId: loc.id, qty: 10, totalCostCents: 1000 });
    eng.receiveAtLocation({ sku: 'SKU-C', locationId: loc.id, qty: 10, totalCostCents: 1000 });

    // Negative value adjustment beyond available value must be rejected (not silently clamped by MAX(0, ...))
    assert.throws(
      () =>
        eng.recordReasonAdjustment({
          sku: 'SKU-A',
          locationId: loc.id,
          reasonCode: 'DAMAGE',
          qtyDelta: -1,
          valueDeltaCents: -2000,
        }),
      (err) => err.status === 409 && err.code === 'NEGATIVE_STOCK_VALUE_FORBIDDEN'
    );

    // 100 cents across 3 equal weights -> 34, 33, 33 (largest remainder, sum === 100)
    const alloc = eng.allocateLandedCost({
      costType: 'FREIGHT',
      totalCostCents: 100,
      allocationBasis: 'VALUE',
      targets: [
        { sku: 'SKU-A', locationId: loc.id },
        { sku: 'SKU-B', locationId: loc.id },
        { sku: 'SKU-C', locationId: loc.id },
      ],
    });
    const amounts = alloc.allocations.map((a) => a.allocatedCents);
    assert.equal(amounts.reduce((s, x) => s + x, 0), 100);
    assert.deepEqual(amounts, [34, 33, 33]);
  } finally {
    db?.close();
  }
});
