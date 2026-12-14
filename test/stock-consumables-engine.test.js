import test from 'node:test';
import assert from 'node:assert/strict';
import { openStockDatabase } from '../apps/stock/db.js';
import { createConsumablesService, convertPackToUnits } from '../apps/stock/consumables.js';

test('Layer 3 Slice 3: Bulk pack-to-unit conversion calculates exact micro-cent unit cost', () => {
  // 2 boxes x 500 rubber bands = 1,000 units for $12.50 (1250 cents) -> 1.25 cents = 12,500 micro-cents/unit
  const conv = convertPackToUnits({ packs: 2, packSizeUnits: 500, totalCostCents: 1250 });
  assert.equal(conv.totalUnits, 1000);
  assert.equal(conv.unitCostMicrocents, 12500);
});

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
