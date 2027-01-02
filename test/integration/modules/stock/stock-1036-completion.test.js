import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { openStockDatabase } from '../../../../apps/stock/db.js';
import { createInventory } from '../../../../apps/stock/inventory-service.js';
import { createWarehouseEngine } from '../../../../apps/stock/warehouse-engine.js';
import { createConsumablesService } from '../../../../apps/stock/consumables.js';
import { createStockApp } from '../../../../apps/stock/app.js';
import { createRequireSubroleMiddleware } from '../../../../src/middleware/require-subrole.js';
import { resolveActorCapabilities } from '../../../../src/models/auth/permission-graph.js';

test('#1036 AC-02.2–02.3 & AC-03.3 & AC-05.2–05.3: inventory sale idempotency, negative-stock guard, stocktake state machine and approved variance posting', () => {
  const db = openStockDatabase(':memory:');
  const inventory = createInventory(db);
  try {
    const item = inventory.createInventoryItem({
      sku: 'COMP-1036-A',
      name: 'Completion Test Item',
      costingMethod: 'weighted_average',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
      shrinkageAccountId: 5150,
    }, 1);
    const seedActor = { id: 1, username: 'seed.maker', capabilities: ['stock:item:manage', 'stock:movement:create'] };
    inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-20', quantity: 10, unitCostCents: 1000, offsetAccountId: 2100,
    }, 1, seedActor, 'comp-1036-purchase-1');

    const sale = inventory.recordInventorySale(item.id, {
      movementDate: '2026-12-21', quantity: 2, offsetAccountId: 1200,
    }, 1, seedActor, 'comp-1036-sale-1');
    assert.equal(sale.item.quantityOnHand, 8);
    assert.equal(sale.item.totalValueCents, 8000);
    const saleReplay = inventory.recordInventorySale(item.id, {
      movementDate: '2026-12-21', quantity: 2, offsetAccountId: 1200,
    }, 1, seedActor, 'comp-1036-sale-1');
    assert.equal(saleReplay.idempotentReplay, true);
    assert.equal(saleReplay.item.quantityOnHand, 8);

    assert.throws(
      () => inventory.recordInventorySale(item.id, { movementDate: '2026-12-22', quantity: 99, offsetAccountId: 1200 }, 1, null, 'comp-1036-sale-over'),
      (err) => err.code === 'STOCK_INSUFFICIENT_QUANTITY' && err.status === 409
    );
    const unchanged = inventory.getInventoryItem(item.id, 1);
    assert.equal(unchanged.quantityOnHand, 8);
    assert.equal(unchanged.totalValueCents, 8000);

    const maker = { id: 1, username: 'stock.maker', capabilities: ['stock:item:manage', 'stock:movement:create'] };
    const checker = { id: 2, username: 'stock.checker', capabilities: ['stock:movement:approve', 'stock:movement:read', 'stock:movement:lookup'] };
    const session = inventory.createStocktakeSession(item.id, { movementDate: '2026-12-23', notes: 'Cycle count' }, 1, maker);
    assert.equal(session.status, 'OPEN_COUNT');
    const counted = inventory.submitStocktakeCount(session.id, { countedQuantity: 6 }, 1, maker);
    assert.equal(counted.status, 'PENDING_APPROVAL');
    assert.equal(counted.varianceQuantity, -2);
    assert.equal(counted.varianceCents, 2000);
    assert.equal(inventory.getInventoryItem(item.id, 1).quantityOnHand, 8);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM inventory_movements WHERE item_id = ?').get(item.id).c, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM stock_inventory_outbox WHERE event_type = 'STOCK_INVENTORY_COUNT_ADJUSTED'").get().c, 0);
    assert.throws(
      () => inventory.approveStocktakeVariance(session.id, {}, 1, maker),
      (err) => err.code === 'STOCK_VARIANCE_APPROVAL_REQUIRED' && err.status === 403
    );
    assert.throws(
      () => inventory.submitStocktakeCount(session.id, { countedQuantity: 5 }, 1, maker),
      (err) => err.code === 'STOCK_STOCKTAKE_STATE_INVALID'
    );
    const rejected = inventory.rejectStocktakeCount(session.id, { reason: 'Recount required' }, 1, checker);
    assert.equal(rejected.status, 'OPEN_COUNT');
    assert.equal(rejected.countedQuantity, null);

    const recounted = inventory.submitStocktakeCount(session.id, { countedQuantity: 6 }, 1, maker);
    assert.equal(recounted.varianceCents, 2000);
    const approved = inventory.approveStocktakeVariance(session.id, {}, 1, checker);
    assert.equal(approved.stocktake.status, 'POSTED');
    assert.equal(approved.stocktake.postedMovementId, approved.movementId);
    assert.equal(approved.adjustmentCents, 2000);
    assert.equal(approved.item.quantityOnHand, 6);
    assert.equal(approved.item.totalValueCents, 6000);
    const countEvent = db.prepare("SELECT payload_json FROM stock_inventory_outbox WHERE event_type = 'STOCK_INVENTORY_COUNT_ADJUSTED'").get();
    const payload = JSON.parse(countEvent.payload_json);
    assert.equal(payload.amountCents, 2000);
    assert.equal(payload.adjustmentDirection, 'decrease');
    assert.equal(payload.quantityDelta, -2);

    const overSession = inventory.createStocktakeSession(item.id, { movementDate: '2026-12-24' }, 1, maker);
    const overCount = inventory.submitStocktakeCount(overSession.id, { countedQuantity: 8, unitCostCents: 900 }, 1, maker);
    assert.equal(overCount.varianceQuantity, 2);
    assert.equal(overCount.varianceCents, 1800);
    const overApproved = inventory.approveStocktakeVariance(overSession.id, {}, 1, checker);
    assert.equal(overApproved.stocktake.status, 'POSTED');
    assert.equal(overApproved.item.quantityOnHand, 8);
    assert.equal(overApproved.item.totalValueCents, 7800);
    const overPayload = JSON.parse(db.prepare("SELECT payload_json FROM stock_inventory_outbox WHERE event_type = 'STOCK_INVENTORY_COUNT_ADJUSTED' ORDER BY id DESC LIMIT 1").get().payload_json);
    assert.equal(overPayload.adjustmentDirection, 'increase');
    assert.equal(overPayload.amountCents, 1800);

    const cancelSession = inventory.createStocktakeSession(item.id, { movementDate: '2026-12-25' }, 1, maker);
    const cancelled = inventory.cancelStocktakeSession(cancelSession.id, { reason: 'Superseded' }, 1, maker);
    assert.equal(cancelled.status, 'CANCELLED');
    assert.throws(
      () => inventory.submitStocktakeCount(cancelSession.id, { countedQuantity: 7 }, 1, maker),
      (err) => err.code === 'STOCK_STOCKTAKE_STATE_INVALID'
    );
    assert.equal(inventory.listStocktakeSessions({ status: 'POSTED' }, 1).length, 2);
  } finally {
    db.close();
  }
});

test('#1036 AC-06.2 & AC-06.3: FEFO excludes expired batches, conserves cost and reports expired quantities', () => {
  const db = openStockDatabase(':memory:');
  const svc = createConsumablesService(db);
  try {
    const item = svc.createConsumableItem({
      bookId: 'stock-1036',
      name: 'Expiry Test Packs',
      packSizeUnits: 3,
      unitName: 'unit',
      packName: 'pack',
      reorderPointUnits: 1,
    });
    svc.recordPackPurchase({
      itemId: item.id, packs: 1, totalCostCents: 100, receivedDate: '2026-10-20',
      expiryDate: '2026-11-01', batchCode: 'EXPIRED-LOT',
    });
    svc.recordPackPurchase({
      itemId: item.id, packs: 1, totalCostCents: 101, receivedDate: '2026-11-02',
      expiryDate: '2026-12-30', batchCode: 'VALID-LOT',
    });
    const alerts = svc.getExpiringSoonAlerts({ bookId: 'stock-1036', asOfDate: '2026-11-10', horizonDays: 10 });
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].batchCode, 'EXPIRED-LOT');
    assert.equal(alerts[0].isExpired, true);

    const consumed = svc.recordConsumptionOrWaste({ itemId: item.id, units: 3, movementDate: '2026-11-10' });
    assert.equal(consumed.valueCents, 101);
    assert.equal(consumed.eventType, 'STOCK_CONSUMABLE_CONSUMED');
    const remaining = db.prepare('SELECT batch_code, units_remaining FROM stock_batches WHERE consumable_item_id = ? ORDER BY id').all(item.id);
    assert.deepEqual(remaining.map((r) => [r.batch_code, r.units_remaining]), [['EXPIRED-LOT', 3], ['VALID-LOT', 0]]);
    assert.throws(
      () => svc.recordConsumptionOrWaste({ itemId: item.id, units: 1, movementDate: '2026-11-10' }),
      (err) => err.code === 'STOCK_CONSUMABLE_EXPIRED_EXCLUSION' && err.status === 409
    );
    assert.equal(svc.getItem(item.id).onHandUnits, 3);

    svc.recordPackPurchase({
      itemId: item.id, packs: 1, totalCostCents: 50, receivedDate: '2026-11-20',
      expiryDate: '2026-12-30', batchCode: 'FUTURE-LOT',
    });
    const waste = svc.recordConsumptionOrWaste({
      itemId: item.id, units: 1, movementType: 'WASTE_OR_SPOILAGE', movementDate: '2026-12-01',
    });
    assert.equal(waste.eventType, 'STOCK_CONSUMABLE_ADJUSTED');
    assert.equal(waste.valueCents, 17);
  } finally {
    db.close();
  }
});

test('#1036 AC-04.1–04.3 & AC-08.1–08.3: fractional UoM, ordered warehouse history, workbench and action-level authorisation', async () => {
  const db = openStockDatabase(':memory:');
  const eng = createWarehouseEngine(db);
  try {
    const syd = eng.createLocation({ code: 'SYD-A', name: 'Sydney A' });
    const mel = eng.createLocation({ code: 'MEL-A', name: 'Melbourne A' });
    eng.registerUom({ code: 'BOX', name: 'Box of 12', baseUomCode: 'EA', conversionFactor: 12 });
    const rec = eng.receiveAtLocation({ sku: 'WH-1036', locationId: syd.id, qty: 2.5, uomCode: 'BOX', totalCostCents: 6000 });
    assert.equal(rec.qty_base, 30);
    assert.throws(
      () => eng.convertToBaseUnits(0.1, 'BOX'),
      (err) => err.code === 'INVALID_UOM_QUANTITY'
    );
    assert.throws(
      () => eng.convertToBaseUnits(1, 'UNKNOWN'),
      (err) => err.code === 'UNKNOWN_UOM'
    );
    const transfer = eng.dispatchTransfer({ sku: 'WH-1036', fromLocationId: syd.id, toLocationId: mel.id, qty: 1, uomCode: 'BOX' });
    assert.equal(transfer.qty_base, 12);
    assert.equal(transfer.transfer_value_cents, 2400);
    eng.receiveTransfer(transfer.id);
    eng.recordReasonAdjustment({ sku: 'WH-1036', locationId: mel.id, reasonCode: 'DAMAGE', qtyDelta: -2 });
    const history = eng.listWarehouseMovements({ sku: 'WH-1036' });
    assert.deepEqual(history.map((e) => e.type), ['LOCATION_RECEIPT', 'TRANSFER_DISPATCH', 'TRANSFER_RECEIVE', 'REASON_ADJUSTMENT']);
    assert.deepEqual(history.map((e) => e.quantityDelta), [30, -12, 12, -2]);
    assert.equal(history.reduce((sum, e) => sum + e.valueDeltaCents, 0), 6000 - 400);
    assert.ok(history.every((e) => e.immutable && e.sourceRef));

    const actorState = {
      actor: { id: 1, username: 'stock.viewer', permissions: [], capabilities: ['stock:item:read'] },
      ledgerId: 1,
    };
    const app = express();
    app.use(express.json());
    app.use(createStockApp({
      express,
      dataDir: '/tmp/entry-stock-1036-completion-test',
      inMemory: true,
      resolveSystemSlug: () => 'default-1036',
      resolveSourceEntryDb: () => null,
      resolveAudit: () => ({ record() {} }),
      requireAuth: (req, _res, next) => { req.user = actorState.actor; req.identityContext = { tenantErpGuid: 'tenant-1036' }; next(); },
      requirePermission: () => (_req, _res, next) => next(),
      requireSubrole: createRequireSubroleMiddleware((req) => resolveActorCapabilities({
        customCapabilities: req.user?.capabilities || [], activeDuty: 'operational',
      })),
      requireAppAccess: () => (_req, _res, next) => next(),
      getLedgerId: () => actorState.ledgerId,
      resolveModuleGuid: () => '7f8a2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d',
    }));
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    try {
      const deniedCreate = await fetch(`${base}/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'comp-1036-http-item-denied' },
        body: JSON.stringify({ sku: 'HTTP-1036', name: 'HTTP Item', costingMethod: 'weighted_average', inventoryAccountId: 11, cogsAccountId: 12 }),
      });
      assert.equal(deniedCreate.status, 403);
      assert.equal((await deniedCreate.json()).code, 'MISSING_SUBROLE');

      actorState.actor = { id: 1, username: 'stock.admin', permissions: [], capabilities: ['stock:item:manage', 'stock:item:read', 'stock:item:lookup'] };
      const created = await fetch(`${base}/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'comp-1036-http-item' },
        body: JSON.stringify({ sku: 'HTTP-1036', name: 'HTTP Item', costingMethod: 'weighted_average', inventoryAccountId: 11, cogsAccountId: 12 }),
      });
      assert.equal(created.status, 201);
      const item = (await created.json()).item;

      actorState.actor = { id: 1, username: 'stock.admin', permissions: [], capabilities: ['stock:item:read', 'stock:item:lookup', 'stock:movement:create', 'stock:movement:read', 'stock:movement:lookup', 'stock:location:lookup'] };
      const purchase = await fetch(`${base}/items/${item.id}/purchase`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'comp-1036-http-purchase' },
        body: JSON.stringify({ movementDate: '2026-12-20', quantity: 5, unitCostCents: 1000, offsetAccountId: 2100 }),
      });
      assert.equal(purchase.status, 202);
      const balanceAlerts = await fetch(`${base}/reorder-alerts`);
      assert.equal(balanceAlerts.status, 200);
      assert.ok(Array.isArray((await balanceAlerts.json()).alerts));

      const sessionRes = await fetch(`${base}/stocktakes`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemId: item.id, movementDate: '2026-12-21', notes: 'HTTP count' }),
      });
      assert.equal(sessionRes.status, 201);
      const session = (await sessionRes.json()).stocktake;
      const countRes = await fetch(`${base}/stocktakes/${session.id}/count`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ countedQuantity: 4 }),
      });
      assert.equal(countRes.status, 200);
      assert.equal((await countRes.json()).stocktake.varianceCents, 1000);

      const deniedApprove = await fetch(`${base}/stocktakes/${session.id}/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(deniedApprove.status, 403);
      assert.equal((await deniedApprove.json()).code, 'MISSING_SUBROLE');

      actorState.actor = { id: 2, username: 'stock.checker', permissions: [], capabilities: ['stock:movement:approve', 'stock:movement:read', 'stock:movement:lookup', 'stock:item:read', 'stock:item:lookup'] };
      const approve = await fetch(`${base}/stocktakes/${session.id}/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'comp-1036-http-approve' }, body: '{}' });
      assert.equal(approve.status, 202);
      const approvedBody = await approve.json();
      assert.equal(approvedBody.stocktake.status, 'POSTED');
      assert.equal(approvedBody.stocktake.postedMovementId, approvedBody.movementId);

      actorState.actor = { id: 1, username: 'stock.viewer', permissions: [], capabilities: ['stock:item:read', 'stock:item:lookup', 'stock:movement:read', 'stock:movement:lookup'] };
      const items = await fetch(`${base}/items`);
      assert.equal(items.status, 200);
      assert.equal((await items.json()).items[0].quantityOnHand, 4);
      const whHistory = await fetch(`${base}/warehouse-movements`);
      assert.equal(whHistory.status, 200);
      assert.ok(Array.isArray((await whHistory.json()).movements));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    db.close();
  }
});
