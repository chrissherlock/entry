import test from 'node:test';
import assert from 'node:assert/strict';
import { openStockDatabase } from '../../../../apps/stock/db.js';
import { createConsumablesService } from '../../../../apps/stock/consumables.js';



test('Layer 3 Slice 3: Shared Running Low & Expiring Soon alerts work for BUSINESS and PERSONAL consumables', () => {
  const db = openStockDatabase(':memory:');
  const svc = createConsumablesService(db);
  try {
    const bags = svc.createConsumableItem({
      bookId: 'shop_1',
      name: 'Live Fish Transport Bags',
      profileCategory: 'shop_packaging',
      unitName: 'bag',
      packName: 'box',
      packSizeUnits: 100,
      reorderPointUnits: 40,
      reorderQtyUnits: 200,
    });
    const cans = svc.createConsumableItem({
      bookId: 'home_1',
      name: 'Canned Tomatoes (400g)',
      profileCategory: 'pantry',
      unitName: 'tin',
      packName: 'carton',
      packSizeUnits: 12,
      reorderPointUnits: 4,
      reorderQtyUnits: 12,
    });

    svc.recordPackPurchase({
      itemId: bags.id,
      packs: 1,
      totalCostCents: 2000,
      receivedDate: '2026-11-01',
    });
    svc.recordPackPurchase({
      itemId: cans.id,
      packs: 1,
      totalCostCents: 1800,
      receivedDate: '2026-11-01',
      expiryDate: '2026-11-20',
      expiryType: 'BEST_BEFORE',
    });

    // Consume 70 bags -> 30 remaining <= 40 reorder point -> triggers Running Low!
    const used = svc.recordConsumptionOrWaste({
      itemId: bags.id,
      units: 70,
      movementType: 'CONSUME_OUT',
      movementDate: '2026-11-10',
    });
    assert.equal(used.item.onHandUnits, 30);
    assert.equal(used.valueCents, 1400);
    assert.equal(used.eventType, 'STOCK_CONSUMABLE_CONSUMED');

    const low = svc.getRunningLowAlerts({ bookId: 'shop_1' });
    assert.equal(low.length, 1);
    assert.equal(low[0].name, 'Live Fish Transport Bags');

    // Expiring within 14 days of 2026-11-10 -> catches Canned Tomatoes expiring 2026-11-20!
    const exp = svc.getExpiringSoonAlerts({ bookId: 'home_1', asOfDate: '2026-11-10', horizonDays: 14 });
    assert.equal(exp.length, 1);
    assert.equal(exp[0].name, 'Canned Tomatoes (400g)');
    assert.equal(exp[0].isExpired, false);

    // Outbox events emitted for purchase + consumption
    const outboxCount = db.prepare('SELECT COUNT(*) AS c FROM stock_outbox').get().c;
    assert.equal(outboxCount, 3);
  } finally {
    db.close();
  }
});

test('Wave 0.5 stock: FEFO batch depletion uses independent micro-cent values and conserves the purchased cost', () => {
  const db = openStockDatabase(':memory:');
  const svc = createConsumablesService(db);
  try {
    const item = svc.createConsumableItem({
      bookId: 'stock-vectors',
      name: 'Three-unit packs',
      packSizeUnits: 3,
      unitName: 'unit',
      packName: 'pack',
    });
    svc.recordPackPurchase({
      itemId: item.id,
      packs: 1,
      totalCostCents: 100,
      receivedDate: '2026-11-01',
      expiryDate: '2026-11-30',
      batchCode: 'EARLIER-EXPIRY',
    });
    svc.recordPackPurchase({
      itemId: item.id,
      packs: 1,
      totalCostCents: 101,
      receivedDate: '2026-11-02',
      expiryDate: '2026-12-30',
      batchCode: 'LATER-EXPIRY',
    });

    // Independently: $1.00 / 3 rounds to 333,333 micro-cents/unit;
    // $1.01 / 3 rounds to 336,667 micro-cents/unit.
    // FEFO consumes all three first-batch units plus one later-batch unit:
    // round((3*333333 + 336667) / 10000) = 134 cents.
    const first = svc.recordConsumptionOrWaste({
      itemId: item.id,
      units: 4,
      movementDate: '2026-11-10',
    });
    assert.equal(first.valueCents, 134);
    assert.equal(first.item.onHandUnits, 2);

    const batches = db.prepare(
      'SELECT batch_code, units_remaining FROM stock_batches WHERE consumable_item_id = ? ORDER BY id'
    ).all(item.id);
    assert.deepEqual(batches.map((b) => [b.batch_code, b.units_remaining]), [
      ['EARLIER-EXPIRY', 0],
      ['LATER-EXPIRY', 2],
    ]);

    // Remaining value is round(2*336667 / 10000) = 67 cents; 134 + 67 = 201 cents purchased.
    const second = svc.recordConsumptionOrWaste({
      itemId: item.id,
      units: 2,
      movementDate: '2026-11-11',
    });
    assert.equal(second.valueCents, 67);
    assert.equal(second.item.onHandUnits, 0);

    const movementTotal = db.prepare(
      "SELECT SUM(value_cents) AS total FROM stock_consumable_movements WHERE consumable_item_id = ? AND movement_type IN ('CONSUME_OUT', 'WASTE_OR_SPOILAGE')"
    ).get(item.id).total;
    const purchaseTotal = db.prepare(
      'SELECT SUM(total_cost_cents) AS total FROM stock_batches WHERE consumable_item_id = ?'
    ).get(item.id).total;
    assert.equal(movementTotal, 201);
    assert.equal(purchaseTotal, 201);
    assert.equal(first.valueCents + second.valueCents, purchaseTotal);
  } finally {
    db.close();
  }
});
