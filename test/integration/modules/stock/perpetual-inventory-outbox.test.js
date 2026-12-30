import test from 'node:test';
import assert from 'node:assert/strict';
import { openStockDatabase } from '../../../../apps/stock/db.js';
import { createInventory } from '../../../../apps/stock/inventory-service.js';
import { dispatchSharedOutbox } from '../../../../packages/shared-outbox/index.js';

test('#1110: Stock core inventory mutation and Books intent commit together, deduplicate commands, and retry an uncertain Books acknowledgement', async () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db, { entityId: 'entity-stock-test' });
    const item = inventory.createInventoryItem({
      sku: 'OUTBOX-01',
      name: 'Outbox Test Item',
      costingMethod: 'fifo',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
      shrinkageAccountId: 5150,
    }, 1);

    const operation = {
      movementDate: '2026-12-30',
      quantity: 2,
      unitCost: '12.50',
      offsetAccountId: 1100,
    };
    const first = inventory.recordInventoryPurchase(item.id, operation, 1, null, 'stock-command-001');
    assert.equal(first.item.quantityOnHand, 2);
    assert.equal(first.posting.status, 'pending');
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM inventory_movements WHERE item_id = ?").get(item.id).count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM stock_inventory_outbox WHERE ledger_id = 1").get().count, 1);

    const replay = inventory.recordInventoryPurchase(item.id, operation, 1, null, 'stock-command-001');
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.posting.outboxEventId, first.posting.outboxEventId);
    assert.equal(inventory.getInventoryItem(item.id, 1).quantityOnHand, 2);
    assert.throws(
      () => inventory.recordInventoryPurchase(item.id, { ...operation, quantity: 3 }, 1, null, 'stock-command-001'),
      (error) => error.status === 409 && error.code === 'IDEMPOTENCY_KEY_CONFLICT'
    );
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM inventory_movements WHERE item_id = ?").get(item.id).count, 1);

    const noOpCount = inventory.recordPhysicalCount(item.id, {
      movementDate: '2026-12-30',
      countedQuantity: 2,
    }, 1, null, 'stock-command-noop-001');
    assert.equal(noOpCount.posting, null);
    const noOpReplay = inventory.recordPhysicalCount(item.id, {
      movementDate: '2026-12-30',
      countedQuantity: 2,
    }, 1, null, 'stock-command-noop-001');
    assert.equal(noOpReplay.idempotentReplay, true);

    const otherLedgerItem = inventory.createInventoryItem({
      sku: 'OUTBOX-OTHER-LEDGER',
      name: 'Other Ledger Item',
      costingMethod: 'fifo',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 2);
    inventory.recordInventoryPurchase(otherLedgerItem.id, operation, 2, null, 'other-ledger-command-001');
    assert.equal(db.prepare("SELECT status FROM stock_inventory_outbox WHERE ledger_id = 2").get().status, 'pending');

    const movementId = db.prepare('SELECT id FROM inventory_movements WHERE item_id = ?').get(item.id).id;
    const remoteBooksInbox = new Map();
    const sent = [];
    const fakeFetch = async (_url, options) => {
      const key = options.headers['Idempotency-Key'];
      const payload = JSON.parse(options.body);
      sent.push({ key, payload, headers: options.headers });
      if (!remoteBooksInbox.has(key)) {
        remoteBooksInbox.set(key, { eventId: 501, journalEntryId: 901 });
      }
      // Simulate Books committing before the HTTP acknowledgement is lost.
      if (sent.length === 1) throw new Error('Simulated connection loss after Books commit.');
      return {
        ok: true,
        status: 201,
        json: async () => remoteBooksInbox.get(key),
      };
    };
    const dispatch = (now) => dispatchSharedOutbox(db, {
      tableName: 'stock_inventory_outbox',
      sourceSystem: 'entry.stock',
      requestPrefix: 'req_stk_inv_test',
      erpBooksBaseUrl: 'https://books.example.test',
      authHeaders: { Authorization: 'Bearer test-session' },
      moduleGuid: '11111111-1111-4111-8111-111111111111',
      fetchImpl: fakeFetch,
      ledgerId: 1,
      nowProvider: () => new Date(now),
      retryPolicy: {
        maxAttempts: 5,
        nextRetryAt: () => new Date('2026-12-29T00:00:00.000Z'),
      },
      onPosted: (event, _payload, _body, acknowledgement) => {
        db.prepare("UPDATE inventory_movements SET journal_entry_id = ?, posting_status = 'posted' WHERE id = ? AND ledger_id = 1")
          .run(acknowledgement.journalEntryId, Number(event.aggregate_id));
      },
      onDeadLetter: (event) => {
        db.prepare("UPDATE inventory_movements SET posting_status = 'dead_letter' WHERE id = ? AND ledger_id = 1")
          .run(Number(event.aggregate_id));
      },
    });

    const firstDelivery = await dispatch('2026-12-30T00:00:00.000Z');
    assert.equal(firstDelivery.failed, 1);
    assert.equal(db.prepare('SELECT status FROM stock_inventory_outbox WHERE id = ?').get(first.posting.outboxEventId).status, 'failed');
    assert.equal(db.prepare('SELECT posting_status FROM inventory_movements WHERE id = ?').get(movementId).posting_status, 'pending');

    const retry = await dispatch('2026-12-30T00:00:10.000Z');
    assert.equal(retry.posted, 1);
    assert.equal(sent.length, 2);
    assert.equal(sent[0].key, sent[1].key, 'retry must reuse the original Books idempotency key');
    assert.deepEqual(sent[0].payload, sent[1].payload, 'retry must reuse the immutable event payload');
    assert.equal(sent[0].payload.eventType, 'STOCK_INVENTORY_PURCHASED');
    assert.equal(sent[0].headers['X-Entity-Id'], 'entity-stock-test');
    assert.equal(sent[0].headers['X-Ledger-Id'], '1');
    assert.ok(sent[0].headers['X-Entry-Module-Auth'].startsWith('v1.'));

    const outbox = db.prepare('SELECT status, journal_entry_id AS journalEntryId, ledger_event_id AS ledgerEventId FROM stock_inventory_outbox WHERE id = ?').get(first.posting.outboxEventId);
    assert.equal(outbox.status, 'posted');
    assert.equal(outbox.journalEntryId, 901);
    assert.equal(outbox.ledgerEventId, 501);
    const movement = db.prepare('SELECT journal_entry_id AS journalEntryId, posting_status AS postingStatus FROM inventory_movements WHERE id = ?').get(movementId);
    assert.equal(movement.journalEntryId, 901);
    assert.equal(movement.postingStatus, 'posted');
    assert.equal(db.prepare('SELECT status FROM stock_inventory_outbox WHERE ledger_id = 2').get().status, 'pending', 'dispatch for ledger 1 must not deliver ledger 2 events');

    const shrinkage = inventory.recordPhysicalCount(item.id, {
      movementDate: '2026-12-30',
      countedQuantity: 1,
    }, 1, null, 'stock-command-count-shrink-001');
    assert.equal(shrinkage.posting.status, 'pending');
    const shrinkageEvent = db.prepare('SELECT event_type, payload_json FROM stock_inventory_outbox WHERE id = ?').get(shrinkage.posting.outboxEventId);
    assert.equal(shrinkageEvent.event_type, 'STOCK_INVENTORY_COUNT_ADJUSTED');
    assert.equal(JSON.parse(shrinkageEvent.payload_json).adjustmentDirection, 'decrease');
    const shrinkageReplay = inventory.recordPhysicalCount(item.id, {
      movementDate: '2026-12-30',
      countedQuantity: 1,
    }, 1, null, 'stock-command-count-shrink-001');
    assert.equal(shrinkageReplay.idempotentReplay, true);
    assert.equal(shrinkageReplay.posting.outboxEventId, shrinkage.posting.outboxEventId);

    const overage = inventory.recordPhysicalCount(item.id, {
      movementDate: '2026-12-30',
      countedQuantity: 3,
      unitCost: '12.50',
    }, 1, null, 'stock-command-count-overage-001');
    assert.equal(overage.posting.status, 'pending');
    const overageEvent = db.prepare('SELECT event_type, payload_json FROM stock_inventory_outbox WHERE id = ?').get(overage.posting.outboxEventId);
    assert.equal(overageEvent.event_type, 'STOCK_INVENTORY_COUNT_ADJUSTED');
    assert.equal(JSON.parse(overageEvent.payload_json).adjustmentDirection, 'increase');
  } finally {
    db.close();
  }
});


test('#1110: a failed outbox insert rolls back the Stock quantity/value projection and movement', () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db, { entityId: 'entity-stock-atomicity-test' });
    const item = inventory.createInventoryItem({
      sku: 'ATOMIC-01',
      name: 'Atomicity Test Item',
      costingMethod: 'weighted_average',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 1);

    db.exec(`
      CREATE TRIGGER reject_stock_inventory_outbox
      BEFORE INSERT ON stock_inventory_outbox
      BEGIN
        SELECT RAISE(ABORT, 'injected outbox persistence failure');
      END;
    `);

    assert.throws(
      () => inventory.recordInventoryPurchase(
        item.id,
        { movementDate: '2026-12-30', quantity: 3, unitCost: '5.00', offsetAccountId: 1100 },
        1,
        null,
        'stock-command-atomicity-001'
      ),
      /injected outbox persistence failure/
    );
    assert.equal(inventory.getInventoryItem(item.id, 1).quantityOnHand, 0);
    assert.equal(inventory.getInventoryItem(item.id, 1).totalValueCents, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE item_id = ?').get(item.id).count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_inventory_outbox').get().count, 0);
  } finally {
    db.close();
  }
});
