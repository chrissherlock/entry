import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStockDatabase } from '../../../../apps/stock/db.js';
import { createInventory } from '../../../../apps/stock/inventory-service.js';
import { replayStockInventoryOutbox, StockOutboxRecoveryError } from '../../../../apps/stock/outbox-recovery.js';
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


test('#1110: dead-letter replay is scoped, reasoned, actor-attributed and preserves immutable Books identity', async () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db, { entityId: 'entity-stock-replay-test' });
    const item = inventory.createInventoryItem({
      sku: 'REPLAY-01',
      name: 'Replay Test Item',
      costingMethod: 'weighted_average',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 7);
    const operation = {
      movementDate: '2026-12-30',
      quantity: 2,
      unitCost: '8.25',
      offsetAccountId: 1100,
    };
    const result = inventory.recordInventoryPurchase(item.id, operation, 7, null, 'stock-command-replay-001');
    const eventId = result.posting.outboxEventId;
    const original = db.prepare('SELECT idempotency_key, payload_json, aggregate_id AS movementId FROM stock_inventory_outbox WHERE id = ?').get(eventId);

    db.prepare("UPDATE stock_inventory_outbox SET status = 'dead_letter', attempts = 5, last_error = 'ACCOUNTING_PERIOD_LOCKED' WHERE id = ?")
      .run(eventId);

    assert.throws(
      () => replayStockInventoryOutbox(db, eventId, {
        ledgerId: 7,
        identityContext: { principalType: 'human', principalId: '42' },
        actorUsername: 'stock-admin',
        reason: 'Retry after resolving the rejected Books account configuration.',
      }),
      (error) => error instanceof StockOutboxRecoveryError &&
        error.code === 'STOCK_OUTBOX_PERIOD_REOPEN_CONFIRMATION_REQUIRED'
    );
    assert.throws(
      () => replayStockInventoryOutbox(db, eventId, {
        ledgerId: 8,
        identityContext: { principalType: 'human', principalId: '42' },
        reason: 'Retry after correcting the Books configuration.',
      }),
      (error) => error.code === 'STOCK_OUTBOX_EVENT_NOT_FOUND'
    );
    assert.throws(
      () => replayStockInventoryOutbox(db, eventId, {
        ledgerId: 7,
        reason: 'Replay without a verified actor context.',
      }),
      (error) => error.code === 'STOCK_OUTBOX_REPLAY_PRINCIPAL_REQUIRED'
    );
    assert.throws(
      () => replayStockInventoryOutbox(db, eventId, {
        ledgerId: 7,
        identityContext: { principalType: 'human', principalId: '42' },
        reason: 'short',
        confirmPeriodReopened: true,
      }),
      (error) => error.code === 'STOCK_OUTBOX_REPLAY_REASON_REQUIRED'
    );

    const replay = replayStockInventoryOutbox(db, eventId, {
      ledgerId: 7,
      identityContext: { principalType: 'human', principalId: '42' },
      actorUsername: 'stock-admin',
      reason: 'Accounting period was reopened and the original configuration rejection was corrected.',
      confirmPeriodReopened: true,
    });
    assert.equal(replay.status, 'pending');
    assert.equal(replay.replayCount, 1);
    assert.equal(replay.replayedBy, 'human:42');
    assert.equal(replay.payloadUnchanged, true);

    const row = db.prepare('SELECT status, attempts, replay_count, last_replayed_by FROM stock_inventory_outbox WHERE id = ?').get(eventId);
    assert.equal(row.status, 'pending');
    assert.equal(row.attempts, 0);
    assert.equal(row.replay_count, 1);
    assert.equal(row.last_replayed_by, 'human:42');
    assert.equal(db.prepare('SELECT posting_status FROM inventory_movements WHERE id = ?').get(original.movementId)?.posting_status, 'pending');
    const audit = db.prepare('SELECT principal_type, principal_id, actor_username, reason, confirmed_period_reopened FROM stock_inventory_outbox_replays WHERE outbox_event_id = ?').get(eventId);
    assert.equal(audit.principal_type, 'human');
    assert.equal(audit.principal_id, '42');
    assert.equal(audit.actor_username, 'stock-admin');
    assert.equal(audit.confirmed_period_reopened, 1);
    assert.match(audit.reason, /period was reopened/);
    assert.throws(() => db.prepare('UPDATE stock_inventory_outbox_replays SET reason = ? WHERE outbox_event_id = ?').run('tampered', eventId), /append-only/);
    assert.throws(() => db.prepare('DELETE FROM stock_inventory_outbox_replays WHERE outbox_event_id = ?').run(eventId), /append-only/);

    const after = db.prepare('SELECT idempotency_key, payload_json FROM stock_inventory_outbox WHERE id = ?').get(eventId);
    assert.equal(after.idempotency_key, original.idempotency_key);
    assert.equal(after.payload_json, original.payload_json);

    const sent = [];
    const delivery = await dispatchSharedOutbox(db, {
      tableName: 'stock_inventory_outbox',
      sourceSystem: 'entry.stock',
      requestPrefix: 'req_stk_inv_replay',
      erpBooksBaseUrl: 'https://books.example.test',
      moduleGuid: '11111111-1111-4111-8111-111111111111',
      fetchImpl: async (_url, options) => {
        sent.push({
          idempotencyKey: options.headers['Idempotency-Key'],
          payload: JSON.parse(options.body),
        });
        return { ok: true, status: 201, json: async () => ({ eventId: 801, journalEntryId: 901 }) };
      },
      ledgerId: 7,
    });
    assert.equal(delivery.posted, 1);
    assert.equal(sent[0].idempotencyKey, original.idempotency_key);
    assert.equal(db.prepare('SELECT status FROM stock_inventory_outbox WHERE id = ?').get(eventId).status, 'posted');
    assert.throws(
      () => replayStockInventoryOutbox(db, eventId, {
        ledgerId: 7,
        identityContext: { principalType: 'human', principalId: '42' },
        reason: 'Attempt to replay a Books-posted event should be rejected.',
      }),
      (error) => error.code === 'STOCK_OUTBOX_EVENT_ALREADY_POSTED'
    );
  } finally {
    db.close();
  }
});


test('#1110: committed Stock command and immutable Books event recover after the Stock database is closed and reopened', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-stock-outbox-restart-'));
  const databasePath = path.join(tempDir, 'stock.db');
  let db = openStockDatabase(databasePath);
  try {
    const inventory = createInventory(db, { entityId: 'entity-stock-restart-test' });
    const item = inventory.createInventoryItem({
      sku: 'RESTART-01',
      name: 'Restart Recovery Item',
      costingMethod: 'fifo',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 9);
    const operation = {
      movementDate: '2026-12-30',
      quantity: 4,
      unitCost: '7.50',
      offsetAccountId: 1100,
    };
    const original = inventory.recordInventoryPurchase(item.id, operation, 9, null, 'stock-command-restart-001');
    const originalOutbox = db.prepare('SELECT idempotency_key, payload_json, aggregate_id FROM stock_inventory_outbox WHERE id = ?')
      .get(original.posting.outboxEventId);
    db.close();

    db = openStockDatabase(databasePath);
    const restartedInventory = createInventory(db, { entityId: 'entity-stock-restart-test' });
    const commandReplay = restartedInventory.recordInventoryPurchase(item.id, operation, 9, null, 'stock-command-restart-001');
    assert.equal(commandReplay.idempotentReplay, true);
    assert.equal(commandReplay.posting.outboxEventId, original.posting.outboxEventId);

    const sent = [];
    const delivery = await dispatchSharedOutbox(db, {
      tableName: 'stock_inventory_outbox',
      sourceSystem: 'entry.stock',
      requestPrefix: 'req_stk_restart',
      erpBooksBaseUrl: 'https://books.example.test',
      moduleGuid: null,
      fetchImpl: async (_url, options) => {
        sent.push({
          idempotencyKey: options.headers['Idempotency-Key'],
          payload: JSON.parse(options.body),
        });
        return { ok: true, status: 201, json: async () => ({ eventId: 901, journalEntryId: 902 }) };
      },
      ledgerId: 9,
      onPosted: (event, _payload, _body, acknowledgement) => {
        db.prepare("UPDATE inventory_movements SET journal_entry_id = ?, posting_status = 'posted' WHERE id = ? AND ledger_id = ?")
          .run(Number(acknowledgement.journalEntryId), Number(event.aggregate_id), 9);
      },
    });
    assert.equal(delivery.posted, 1);
    assert.equal(sent[0].idempotencyKey, originalOutbox.idempotency_key);
    assert.equal(sent[0].payload.payload?.movementId, Number(originalOutbox.aggregate_id), `Unexpected Books request body: ${JSON.stringify(sent[0].payload)}`);
    assert.equal(db.prepare('SELECT status FROM stock_inventory_outbox WHERE id = ?').get(original.posting.outboxEventId).status, 'posted');
    assert.equal(db.prepare('SELECT posting_status FROM inventory_movements WHERE id = ?').get(Number(originalOutbox.aggregate_id)).posting_status, 'posted');
  } finally {
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('#1200: Stock purchase, sale, and count bind original operator provenance and preserve it across replay and different dispatcher', async () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db, { entityId: 'entity-stock-prov-test' });
    const stockOperator = { id: 'stock-op-11', username: 'operator_alice', role: 'operator', permissions: ['journal.create'] };

    const item = inventory.createInventoryItem({
      sku: 'PROV-01',
      name: 'Provenance Widget',
      costingMethod: 'weighted_average',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 7, stockOperator);

    const buy = inventory.recordInventoryPurchase(
      item.id,
      { movementDate: '2026-12-30', quantity: 10, unitCost: '10.00', offsetAccountId: 1100 },
      7,
      stockOperator,
      'stock-prov-buy-1'
    );
    const sell = inventory.recordInventorySale(
      item.id,
      { movementDate: '2026-12-30', quantity: 3 },
      7,
      stockOperator,
      'stock-prov-sell-1'
    );
    const count = inventory.recordPhysicalCount(
      item.id,
      { movementDate: '2026-12-30', countedQuantity: 6 },
      7,
      stockOperator,
      'stock-prov-count-1'
    );

    for (const [label, res, expectedAction] of [
      ['purchase', buy, 'stock.inventory.purchase'],
      ['sale', sell, 'stock.inventory.sale'],
      ['count', count, 'stock.inventory.count_adjustment'],
    ]) {
      const row = db.prepare('SELECT initiating_provenance_json FROM stock_inventory_outbox WHERE id = ?')
        .get(res.posting.outboxEventId);
      assert.ok(row?.initiating_provenance_json, `${label} must persist initiating_provenance_json`);
      const prov = JSON.parse(row.initiating_provenance_json);
      assert.equal(prov.initiatingActorId, 'stock-op-11');
      assert.equal(prov.initiatingActorType, 'human');
      assert.equal(prov.sourceActionRef, expectedAction);
      assert.match(prov.sourceRecordRef, /^inventory_movements:\d+$/);
    }

    // Dead-letter the purchase event, then replay under a DIFFERENT user (replayer_charlie)
    db.prepare("UPDATE stock_inventory_outbox SET status = 'dead_letter', last_error = 'Temporary failure' WHERE id = ?")
      .run(buy.posting.outboxEventId);
    replayStockInventoryOutbox(db, buy.posting.outboxEventId, {
      ledgerId: 7,
      identityContext: { principalType: 'human', principalId: '88', username: 'replayer_charlie' },
      reason: 'Replaying after transient Books rejection.',
    });

    // Dispatch all 3 events; verify signed X-Entry-Provenance-Auth (v2.) carries original operator_alice ('stock-op-11')
    const captured = [];
    const delivery = await dispatchSharedOutbox(db, {
      tableName: 'stock_inventory_outbox',
      sourceSystem: 'entry.stock',
      requestPrefix: 'req_stk_prov',
      erpBooksBaseUrl: 'https://books.example.test',
      moduleGuid: null,
      fetchImpl: async (_url, options) => {
        captured.push({
          provenanceAuth: options.headers['X-Entry-Provenance-Auth'],
          body: JSON.parse(options.body),
        });
        return { ok: true, status: 201, json: async () => ({ eventId: 500 + captured.length, journalEntryId: 600 + captured.length }) };
      },
      ledgerId: 7,
    });
    assert.equal(delivery.posted, 3);
    assert.equal(captured.length, 3);
    for (const req of captured) {
      assert.ok(String(req.provenanceAuth || '').startsWith('v2.'), 'Expected signed v2. X-Entry-Provenance-Auth header');
      assert.equal(req.body.provenance?.initiatingActorId, 'stock-op-11');
      assert.equal(req.body.provenance?.initiatingActorType, 'human');
    }
  } finally {
    db.close();
  }
});


test('#1202: posted Stock movement reversal restores only the exact latest costing snapshot and emits a linked immutable compensation event', () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db, { entityId: 'entity-stock-reversal-test' });
    const item = inventory.createInventoryItem({
      sku: 'REVERSAL-01',
      name: 'Reversal Test Item',
      costingMethod: 'fifo',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
      shrinkageAccountId: 5150,
    }, 1);
    const purchase = inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30',
      quantity: 3,
      unitCostCents: 1250,
      offsetAccountId: 1100,
    }, 1, null, 'stock-reversal-original-001');
    const originalMovementId = db.prepare('SELECT id FROM inventory_movements WHERE item_id = ?').get(item.id).id;
    db.prepare(`
      UPDATE stock_inventory_outbox
      SET status = 'posted', ledger_event_id = 701, journal_entry_id = 901
      WHERE id = ?
    `).run(purchase.posting.outboxEventId);
    db.prepare(`
      UPDATE inventory_movements
      SET posting_status = 'posted', journal_entry_id = 901
      WHERE id = ?
    `).run(originalMovementId);
    const originalOutbox = db.prepare('SELECT initiating_provenance_json AS provenanceJson FROM stock_inventory_outbox WHERE id = ?')
      .get(purchase.posting.outboxEventId);
    assert.ok(originalOutbox.provenanceJson);
    assert.throws(() => db.prepare('UPDATE stock_inventory_outbox SET initiating_provenance_json = ? WHERE id = ?')
      .run('{}', purchase.posting.outboxEventId), /Stock inventory outbox facts and initiating provenance are immutable/);
    assert.throws(() => db.prepare('UPDATE stock_inventory_outbox SET payload_json = ? WHERE id = ?')
      .run('{}', purchase.posting.outboxEventId), /Stock inventory outbox facts and initiating provenance are immutable/);
    assert.throws(() => db.prepare('DELETE FROM stock_inventory_outbox WHERE id = ?')
      .run(purchase.posting.outboxEventId), /Stock inventory outbox history is append-only/);

    // Authorization is enforced at the HTTP boundary by the canonical Stock Movement Reverser subrole.
    // The inventory service records the initiating actor but does not re-check legacy Books permissions.

    const reversed = inventory.reverseInventoryMovement(originalMovementId, {
      reversalDate: '2026-12-31',
      reason: 'Supplier purchase entered against the wrong stock item.',
    }, 1, null, 'stock-reversal-command-001');

    assert.equal(reversed.originalMovementId, originalMovementId);
    assert.ok(reversed.compensatingMovementId > originalMovementId);
    assert.equal(reversed.item.quantityOnHand, 0);
    assert.equal(reversed.item.totalValueCents, 0);
    assert.deepEqual(reversed.item.fifoLayers, []);
    assert.equal(reversed.posting.status, 'pending');

    const original = db.prepare('SELECT posting_status, journal_entry_id FROM inventory_movements WHERE id = ?').get(originalMovementId);
    assert.equal(original.posting_status, 'posted');
    assert.equal(original.journal_entry_id, 901);

    const compensation = db.prepare(`
      SELECT original_movement_id AS originalMovementId,
             original_ledger_event_id AS originalEventId,
             original_journal_entry_id AS originalJournalEntryId,
             compensating_movement_id AS compensatingMovementId,
             compensating_outbox_event_id AS compensatingOutboxEventId,
             status
      FROM stock_inventory_movement_corrections WHERE original_movement_id = ?
    `).get(originalMovementId);
    assert.equal(compensation.originalMovementId, originalMovementId);
    assert.equal(compensation.originalEventId, 701);
    assert.equal(compensation.originalJournalEntryId, 901);
    assert.equal(compensation.compensatingMovementId, reversed.compensatingMovementId);
    assert.equal(compensation.status, 'pending');
    assert.throws(() => db.prepare('UPDATE inventory_movements SET costing_after_json = ? WHERE id = ?').run('{}', originalMovementId),
      /Stock movement (?:costing snapshots|business facts) are immutable/);
    assert.throws(() => db.prepare('UPDATE inventory_movements SET quantity_delta = 999 WHERE id = ?').run(originalMovementId),
      /Stock movement business facts are immutable/);
    assert.throws(() => db.prepare('DELETE FROM inventory_movements WHERE id = ?').run(originalMovementId),
      /Stock movement history is append-only/);
    assert.throws(() => db.prepare('UPDATE stock_inventory_movement_corrections SET reason = ? WHERE original_movement_id = ?').run('rewrite', originalMovementId),
      /Stock movement correction identity is immutable/);
    assert.throws(() => db.prepare('DELETE FROM stock_inventory_movement_corrections WHERE original_movement_id = ?').run(originalMovementId),
      /Stock movement correction history is append-only/);

    const event = db.prepare('SELECT event_type, payload_json FROM stock_inventory_outbox WHERE id = ?')
      .get(compensation.compensatingOutboxEventId);
    assert.equal(event.event_type, 'STOCK_INVENTORY_MOVEMENT_REVERSED');
    const payload = JSON.parse(event.payload_json);
    assert.equal(payload.originalMovementId, originalMovementId);
    assert.equal(payload.originalBooksEventId, 701);
    assert.equal(payload.originalJournalEntryId, 901);
    assert.equal(payload.compensatingMovementId, reversed.compensatingMovementId);
    assert.equal(payload.originalEventType, 'STOCK_INVENTORY_PURCHASED');

    const replay = inventory.reverseInventoryMovement(originalMovementId, {
      reversalDate: '2026-12-31',
      reason: 'Supplier purchase entered against the wrong stock item.',
    }, 1, null, 'stock-reversal-command-001');
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.compensatingMovementId, reversed.compensatingMovementId);
    assert.throws(() => inventory.reverseInventoryMovement(originalMovementId, {
      reversalDate: '2026-12-31',
      reason: 'The same idempotency key cannot carry a different correction payload.',
    }, 1, null, 'stock-reversal-command-001'), (error) => error.status === 409);
    assert.throws(() => inventory.reverseInventoryMovement(originalMovementId, {
      reversalDate: '2026-12-31',
      reason: 'A second reversal must not be allowed.',
    }, 1, null, 'stock-reversal-command-002'), (error) => error.code === 'STOCK_MOVEMENT_ALREADY_REVERSED');
  } finally {
    db.close();
  }
});

test('#1202: Stock refuses automatic reversal when later movements or missing costing evidence make the inverse unsafe', () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db, { entityId: 'entity-stock-reversal-safety-test' });
    const item = inventory.createInventoryItem({
      sku: 'REVERSAL-UNSAFE',
      name: 'Unsafe Reversal Item',
      costingMethod: 'weighted_average',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 1);
    const first = inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30', quantity: 5, unitCostCents: 1000, offsetAccountId: 1100,
    }, 1, null, 'stock-reversal-unsafe-001');
    const firstMovement = db.prepare('SELECT id FROM inventory_movements WHERE item_id = ? ORDER BY id ASC LIMIT 1').get(item.id);
    db.prepare("UPDATE stock_inventory_outbox SET status = 'posted', ledger_event_id = 702, journal_entry_id = 902 WHERE id = ?").run(first.posting.outboxEventId);
    db.prepare("UPDATE inventory_movements SET posting_status = 'posted', journal_entry_id = 902 WHERE id = ?").run(firstMovement.id);
    inventory.recordInventorySale(item.id, { movementDate: '2026-12-31', quantity: 1 }, 1, null, 'stock-reversal-unsafe-sale-001');
    assert.throws(() => inventory.reverseInventoryMovement(firstMovement.id, {
      reversalDate: '2026-12-31', reason: 'The original purchase must not overwrite later stock sales.',
    }, 1, null, 'stock-reversal-unsafe-command-001'), (error) => error.code === 'STOCK_MOVEMENT_NOT_LATEST');
  } finally {
    db.close();
  }
});


test('#1202: Stock compensation rolls back atomically when the compensating outbox insert fails', () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db, { entityId: 'entity-stock-reversal-rollback' });
    const item = inventory.createInventoryItem({
      sku: 'REVERSAL-ROLLBACK',
      name: 'Reversal Rollback Item',
      costingMethod: 'fifo',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 1);
    const purchase = inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30',
      quantity: 4,
      unitCostCents: 875,
      offsetAccountId: 1100,
    }, 1, null, 'stock-reversal-rollback-purchase');
    const originalMovementId = db.prepare('SELECT id FROM inventory_movements WHERE item_id = ?').get(item.id).id;
    db.prepare(`
      UPDATE stock_inventory_outbox
      SET status = 'posted', ledger_event_id = 711, journal_entry_id = 911
      WHERE id = ?
    `).run(purchase.posting.outboxEventId);
    db.prepare(`
      UPDATE inventory_movements SET posting_status = 'posted', journal_entry_id = 911 WHERE id = ?
    `).run(originalMovementId);

    db.exec(`
      CREATE TRIGGER inject_stock_compensation_outbox_failure
      BEFORE INSERT ON stock_inventory_outbox
      WHEN NEW.event_type = 'STOCK_INVENTORY_MOVEMENT_REVERSED'
      BEGIN
        SELECT RAISE(ABORT, 'injected Stock compensation outbox failure');
      END;
    `);
    assert.throws(() => inventory.reverseInventoryMovement(originalMovementId, {
      reversalDate: '2026-12-31',
      reason: 'The purchase must be reversed but the outbox insert is faulted.',
    }, 1, null, 'stock-reversal-rollback-command'), /injected Stock compensation outbox failure/);

    const unchanged = inventory.getInventoryItem(item.id, 1);
    assert.equal(unchanged.quantityOnHand, 4);
    assert.equal(unchanged.totalValueCents, 3500);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM inventory_movements WHERE item_id = ?').get(item.id).count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_inventory_movement_corrections WHERE original_movement_id = ?').get(originalMovementId).count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_inventory_outbox WHERE event_type = ?').get('STOCK_INVENTORY_MOVEMENT_REVERSED').count, 0);
  } finally {
    db.close();
  }
});


test('#1202: separate Stock service instances cannot compensate one original movement twice with competing keys', async () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventoryA = createInventory(db, { entityId: 'entity-stock-reversal-concurrency' });
    const inventoryB = createInventory(db, { entityId: 'entity-stock-reversal-concurrency' });
    const item = inventoryA.createInventoryItem({
      sku: 'REVERSAL-CONCURRENT', name: 'Concurrent Reversal Item', costingMethod: 'weighted_average',
      inventoryAccountId: 1300, cogsAccountId: 5100,
    }, 1);
    const purchase = inventoryA.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30', quantity: 2, unitCostCents: 1500, offsetAccountId: 1100,
    }, 1, null, 'stock-reversal-concurrent-purchase');
    const originalMovementId = db.prepare('SELECT id FROM inventory_movements WHERE item_id = ?').get(item.id).id;
    db.prepare("UPDATE stock_inventory_outbox SET status = 'posted', ledger_event_id = 721, journal_entry_id = 921 WHERE id = ?")
      .run(purchase.posting.outboxEventId);
    db.prepare("UPDATE inventory_movements SET posting_status = 'posted', journal_entry_id = 921 WHERE id = ?")
      .run(originalMovementId);

    const outcomes = await Promise.allSettled([
      Promise.resolve().then(() => inventoryA.reverseInventoryMovement(originalMovementId, {
        reversalDate: '2026-12-31', reason: 'First competing correction request is valid.',
      }, 1, null, 'stock-reversal-concurrent-a')),
      Promise.resolve().then(() => inventoryB.reverseInventoryMovement(originalMovementId, {
        reversalDate: '2026-12-31', reason: 'Second competing correction request is also valid.',
      }, 1, null, 'stock-reversal-concurrent-b')),
    ]);
    assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
    assert.equal(outcomes.filter((outcome) => outcome.status === 'rejected').length, 1);
    const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
    assert.equal(rejected.reason.status, 409);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_inventory_movement_corrections WHERE original_movement_id = ?').get(originalMovementId).count, 1);
    assert.equal(inventoryA.getInventoryItem(item.id, 1).quantityOnHand, 0);
  } finally {
    db.close();
  }
});


test('#1202: Stock reverses posted sale, count-shrinkage and count-overage movements to exact saved costing states', () => {
  const cases = [
    {
      name: 'sale',
      eventType: 'STOCK_INVENTORY_SOLD',
      apply: (inventory, item) => inventory.recordInventorySale(item.id, {
        movementDate: '2026-12-31', quantity: 2,
      }, 1, null, 'stock-reversal-sale-apply'),
    },
    {
      name: 'count shrinkage',
      eventType: 'STOCK_INVENTORY_COUNT_ADJUSTED',
      apply: (inventory, item) => inventory.recordPhysicalCount(item.id, {
        movementDate: '2026-12-31', countedQuantity: 3,
      }, 1, null, 'stock-reversal-count-shrink-apply'),
    },
    {
      name: 'count overage',
      eventType: 'STOCK_INVENTORY_COUNT_ADJUSTED',
      apply: (inventory, item) => inventory.recordPhysicalCount(item.id, {
        movementDate: '2026-12-31', countedQuantity: 7, unitCostCents: 1000,
      }, 1, null, 'stock-reversal-count-overage-apply'),
    },
  ];

  for (const scenario of cases) {
    const db = openStockDatabase(':memory:');
    try {
      const inventory = createInventory(db, { entityId: `entity-stock-reversal-${scenario.name.replaceAll(' ', '-')}` });
      const item = inventory.createInventoryItem({
        sku: `REVERSAL-${scenario.name.toUpperCase().replaceAll(' ', '-')}`,
        name: `Reversal ${scenario.name}`,
        costingMethod: 'fifo',
        inventoryAccountId: 1300,
        cogsAccountId: 5100,
        shrinkageAccountId: 5150,
      }, 1);
      const purchase = inventory.recordInventoryPurchase(item.id, {
        movementDate: '2026-12-30', quantity: 5, unitCostCents: 1000, offsetAccountId: 1100,
      }, 1, null, `stock-reversal-${scenario.name.replaceAll(' ', '-')}-purchase`);
      const purchaseMovementId = db.prepare('SELECT id FROM inventory_movements WHERE item_id = ? ORDER BY id ASC LIMIT 1').get(item.id).id;
      db.prepare("UPDATE stock_inventory_outbox SET status = 'posted', ledger_event_id = 730, journal_entry_id = 930 WHERE id = ?").run(purchase.posting.outboxEventId);
      db.prepare("UPDATE inventory_movements SET posting_status = 'posted', journal_entry_id = 930 WHERE id = ?").run(purchaseMovementId);

      const beforeCorrection = inventory.getInventoryItem(item.id, 1);
      const operation = scenario.apply(inventory, item);
      const originalMovementId = db.prepare('SELECT id FROM inventory_movements WHERE item_id = ? ORDER BY id DESC LIMIT 1').get(item.id).id;
      db.prepare("UPDATE stock_inventory_outbox SET status = 'posted', ledger_event_id = 731, journal_entry_id = 931 WHERE id = ?").run(operation.posting.outboxEventId);
      db.prepare("UPDATE inventory_movements SET posting_status = 'posted', journal_entry_id = 931 WHERE id = ?").run(originalMovementId);

      const reversed = inventory.reverseInventoryMovement(originalMovementId, {
        reversalDate: '2026-12-31',
        reason: `Reverse posted Stock ${scenario.name} movement.`,
      }, 1, null, `stock-reversal-${scenario.name.replaceAll(' ', '-')}-reverse`);
      assert.equal(reversed.item.quantityOnHand, beforeCorrection.quantityOnHand, scenario.name);
      assert.equal(reversed.item.totalValueCents, beforeCorrection.totalValueCents, scenario.name);
      assert.equal(reversed.item.unitCostCents, beforeCorrection.unitCostCents, scenario.name);
      assert.deepEqual(reversed.item.fifoLayers, beforeCorrection.fifoLayers, scenario.name);
      const payload = JSON.parse(db.prepare('SELECT payload_json FROM stock_inventory_outbox WHERE id = ?').get(reversed.posting.outboxEventId).payload_json);
      assert.equal(payload.originalMovementId, originalMovementId, scenario.name);
      assert.equal(payload.originalEventType, scenario.eventType, scenario.name);
    } finally {
      db.close();
    }
  }
});


test('#1202: concurrent requests with the same correction key converge on one compensating movement', async () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventoryA = createInventory(db, { entityId: 'entity-stock-reversal-same-key' });
    const inventoryB = createInventory(db, { entityId: 'entity-stock-reversal-same-key' });
    const item = inventoryA.createInventoryItem({
      sku: 'REVERSAL-SAME-KEY', name: 'Same Key Reversal Item', costingMethod: 'fifo',
      inventoryAccountId: 1300, cogsAccountId: 5100,
    }, 1);
    const purchase = inventoryA.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30', quantity: 1, unitCostCents: 2000, offsetAccountId: 1100,
    }, 1, null, 'stock-reversal-same-key-purchase');
    const originalMovementId = db.prepare('SELECT id FROM inventory_movements WHERE item_id = ?').get(item.id).id;
    db.prepare("UPDATE stock_inventory_outbox SET status = 'posted', ledger_event_id = 741, journal_entry_id = 941 WHERE id = ?").run(purchase.posting.outboxEventId);
    db.prepare("UPDATE inventory_movements SET posting_status = 'posted', journal_entry_id = 941 WHERE id = ?").run(originalMovementId);
    const command = () => ({
      reversalDate: '2026-12-31',
      reason: 'Concurrent identical correction requests must converge safely.',
    });
    const outcomes = await Promise.all([
      Promise.resolve().then(() => inventoryA.reverseInventoryMovement(originalMovementId, command(), 1, null, 'stock-reversal-same-key-command')),
      Promise.resolve().then(() => inventoryB.reverseInventoryMovement(originalMovementId, command(), 1, null, 'stock-reversal-same-key-command')),
    ]);
    assert.equal(outcomes[0].compensatingMovementId, outcomes[1].compensatingMovementId);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_inventory_movement_corrections WHERE original_movement_id = ?').get(originalMovementId).count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM stock_inventory_outbox WHERE event_type = 'STOCK_INVENTORY_MOVEMENT_REVERSED'").get().count, 1);
  } finally {
    db.close();
  }
});

test('#1202: pending Stock compensation survives database restart and dispatches the same durable outbox intent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-stock-reversal-restart-'));
  const dbPath = path.join(dir, 'stock.db');
  let db = openStockDatabase(dbPath);
  try {
    let inventory = createInventory(db, { entityId: 'entity-stock-reversal-restart' });
    const item = inventory.createInventoryItem({
      sku: 'REVERSAL-RESTART', name: 'Restart Reversal Item', costingMethod: 'fifo',
      inventoryAccountId: 1300, cogsAccountId: 5100,
    }, 1);
    const purchase = inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30', quantity: 2, unitCostCents: 2250, offsetAccountId: 1100,
    }, 1, null, 'stock-reversal-restart-purchase');
    const originalMovementId = db.prepare('SELECT id FROM inventory_movements WHERE item_id = ?').get(item.id).id;
    db.prepare("UPDATE stock_inventory_outbox SET status = 'posted', ledger_event_id = 751, journal_entry_id = 951 WHERE id = ?").run(purchase.posting.outboxEventId);
    db.prepare("UPDATE inventory_movements SET posting_status = 'posted', journal_entry_id = 951 WHERE id = ?").run(originalMovementId);
    const reversal = inventory.reverseInventoryMovement(originalMovementId, {
      reversalDate: '2026-12-31',
      reason: 'Persist the compensating intent before restarting the Stock process.',
    }, 1, null, 'stock-reversal-restart-command');
    const compensatingMovementId = reversal.compensatingMovementId;
    const outboxEventId = reversal.posting.outboxEventId;
    db.close();

    db = openStockDatabase(dbPath);
    inventory = createInventory(db, { entityId: 'entity-stock-reversal-restart' });
    assert.equal(inventory.getInventoryItem(item.id, 1).quantityOnHand, 0);
    const correction = db.prepare(`
      SELECT status, compensating_movement_id AS movementId, compensating_outbox_event_id AS outboxEventId
      FROM stock_inventory_movement_corrections WHERE original_movement_id = ?
    `).get(originalMovementId);
    assert.equal(correction.status, 'pending');
    assert.equal(correction.movementId, compensatingMovementId);
    assert.equal(correction.outboxEventId, outboxEventId);

    const dispatched = await dispatchSharedOutbox(db, {
      tableName: 'stock_inventory_outbox',
      sourceSystem: 'entry.stock',
      requestPrefix: 'req_stock_reversal_restart',
      erpBooksBaseUrl: 'http://127.0.0.1:3000',
      moduleGuid: '7f8a2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d',
      ledgerId: 1,
      fetchImpl: async () => new Response(JSON.stringify({ eventId: 752, journalEntryId: 952 }), {
        status: 201, headers: { 'content-type': 'application/json' },
      }),
      onPosted: (event, _payload, _body, acknowledgement) => {
        db.prepare("UPDATE inventory_movements SET journal_entry_id = ?, posting_status = 'posted' WHERE id = ?")
          .run(Number(acknowledgement.journalEntryId), Number(event.aggregate_id));
        db.prepare(`
          UPDATE stock_inventory_movement_corrections
          SET status = 'posted', compensating_ledger_event_id = ?, compensating_journal_entry_id = ?
          WHERE compensating_movement_id = ?
        `).run(Number(acknowledgement.eventId), Number(acknowledgement.journalEntryId), Number(event.aggregate_id));
      },
    });
    assert.equal(dispatched.posted, 1);
    assert.equal(db.prepare('SELECT status FROM stock_inventory_movement_corrections WHERE original_movement_id = ?').get(originalMovementId).status, 'posted');
    assert.equal(db.prepare('SELECT status FROM stock_inventory_outbox WHERE id = ?').get(outboxEventId).status, 'posted');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('#1202: legacy Stock movements without immutable costing snapshots fail closed', () => {
  const db = openStockDatabase(':memory:');
  try {
    const inventory = createInventory(db, { entityId: 'entity-stock-reversal-legacy' });
    const item = inventory.createInventoryItem({
      sku: 'REVERSAL-LEGACY', name: 'Legacy Movement Item', costingMethod: 'fifo',
      inventoryAccountId: 1300, cogsAccountId: 5100,
    }, 1);
    const purchase = inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-30', quantity: 2, unitCostCents: 1200, offsetAccountId: 1100,
    }, 1, null, 'stock-reversal-legacy-purchase');
    const originalMovementId = db.prepare('SELECT id FROM inventory_movements WHERE item_id = ?').get(item.id).id;
    db.prepare("UPDATE stock_inventory_outbox SET status = 'posted', ledger_event_id = 761, journal_entry_id = 961 WHERE id = ?").run(purchase.posting.outboxEventId);
    db.prepare("UPDATE inventory_movements SET posting_status = 'posted', journal_entry_id = 961 WHERE id = ?").run(originalMovementId);
    db.exec('DROP TRIGGER trg_stock_inventory_costing_snapshots_immutable');
    db.exec('DROP TRIGGER trg_stock_inventory_movements_business_fields_immutable');
    db.prepare('UPDATE inventory_movements SET costing_before_json = NULL, costing_after_json = NULL WHERE id = ?').run(originalMovementId);

    assert.throws(() => inventory.reverseInventoryMovement(originalMovementId, {
      reversalDate: '2026-12-31',
      reason: 'Legacy movement has no immutable costing evidence.',
    }, 1, null, 'stock-reversal-legacy-command'),
    (error) => error.status === 409 && error.code === 'STOCK_MOVEMENT_COSTING_EVIDENCE_UNAVAILABLE');
    assert.equal(inventory.getInventoryItem(item.id, 1).quantityOnHand, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_inventory_movement_corrections').get().count, 0);
  } finally {
    db.close();
  }
});



test('#1205 AC-01.1: FIFO receipts, exact issue allocations and replay facts are immutable and survive restart', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-stock-fifo-evidence-'));
  const databasePath = path.join(tempDir, 'stock.db');
  let db = openStockDatabase(databasePath);
  try {
    const inventory = createInventory(db, { entityId: 'entity-stock-fifo-evidence' });
    const item = inventory.createInventoryItem({
      sku: 'FIFO-EVIDENCE-01',
      name: 'FIFO Evidence Item',
      costingMethod: 'fifo',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
      shrinkageAccountId: 5150,
    }, 1);

    const firstReceipt = inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-01', quantity: 10, unitCostCents: 1000, offsetAccountId: 1100,
    }, 1, null, 'fifo-evidence-receipt-001');
    const secondReceipt = inventory.recordInventoryPurchase(item.id, {
      movementDate: '2026-12-02', quantity: 10, unitCostCents: 2000, offsetAccountId: 1100,
    }, 1, null, 'fifo-evidence-receipt-002');
    const issue = inventory.recordInventorySale(item.id, {
      movementDate: '2026-12-03', quantity: 12,
    }, 1, null, 'fifo-evidence-issue-001');
    const shrinkage = inventory.recordPhysicalCount(item.id, {
      movementDate: '2026-12-04', countedQuantity: 7,
    }, 1, null, 'fifo-evidence-count-shrink-001');
    const overage = inventory.recordPhysicalCount(item.id, {
      movementDate: '2026-12-05', countedQuantity: 9, unitCostCents: 2500,
    }, 1, null, 'fifo-evidence-count-overage-001');

    const receiptLayers = db.prepare(`
      SELECT layer_id AS layerId, source_movement_id AS sourceMovementId,
        original_quantity AS originalQuantity, unit_cost_cents AS unitCostCents,
        original_cost_cents AS originalCostCents
      FROM stock_inventory_fifo_layers
      WHERE ledger_id = ? AND item_id = ?
      ORDER BY source_movement_id ASC
    `).all(1, item.id);
    assert.equal(receiptLayers.length, 3);
    assert.deepEqual(receiptLayers.map((row) => [Number(row.originalQuantity), Number(row.unitCostCents), Number(row.originalCostCents)]), [
      [10, 1000, 10000], [10, 2000, 20000], [2, 2500, 5000],
    ]);
    assert.equal(Number(receiptLayers[0].sourceMovementId), Number(db.prepare('SELECT aggregate_id FROM stock_inventory_outbox WHERE id = ?').get(firstReceipt.posting.outboxEventId).aggregate_id));
    assert.equal(Number(receiptLayers[1].sourceMovementId), Number(db.prepare('SELECT aggregate_id FROM stock_inventory_outbox WHERE id = ?').get(secondReceipt.posting.outboxEventId).aggregate_id));

    const issueMovementId = Number(db.prepare('SELECT aggregate_id FROM stock_inventory_outbox WHERE id = ?').get(issue.posting.outboxEventId).aggregate_id);
    const shrinkageMovementId = Number(db.prepare('SELECT aggregate_id FROM stock_inventory_outbox WHERE id = ?').get(shrinkage.posting.outboxEventId).aggregate_id);
    const allocations = db.prepare(`
      SELECT issue_movement_id AS issueMovementId, layer_id AS layerId,
        allocation_sequence AS allocationSequence, quantity, carrying_amount_cents AS carryingAmountCents
      FROM stock_inventory_fifo_allocations
      WHERE ledger_id = ? AND item_id = ?
      ORDER BY issue_movement_id ASC, allocation_sequence ASC
    `).all(1, item.id);
    assert.equal(allocations.length, 3);
    assert.deepEqual(allocations.filter((row) => Number(row.issueMovementId) === issueMovementId).map((row) => [
      Number(row.quantity), Number(row.carryingAmountCents),
    ]), [[10, 10000], [2, 4000]]);
    assert.deepEqual(allocations.filter((row) => Number(row.issueMovementId) === shrinkageMovementId).map((row) => [
      Number(row.quantity), Number(row.carryingAmountCents),
    ]), [[1, 2000]]);
    assert.equal(issue.cogsCents, 14000);
    assert.equal(shrinkage.adjustmentCents, 2000);
    assert.equal(overage.adjustmentCents, 5000);

    const evidence = inventory.listInventoryMovementReplayFacts(item.id, 1);
    assert.equal(evidence.length, 5);
    assert.deepEqual(evidence.map((entry) => entry.movementSequence), evidence.map((entry) => entry.movementId));
    assert.equal(evidence[0].facts.schemaVersion, 1);
    assert.equal(evidence[0].facts.costingMethod, 'fifo');
    assert.equal(evidence[0].facts.operationFacts.offsetAccountId, 1100);
    assert.equal(evidence[0].facts.fifo.receiptLayerId, receiptLayers[0].layerId);
    assert.equal(evidence[2].facts.movementType, 'sale');
    assert.deepEqual(evidence[2].fifoAllocations.map((row) => [row.layerId, row.quantity, row.carryingAmountCents]), [
      [receiptLayers[0].layerId, 10, 10000],
      [receiptLayers[1].layerId, 2, 4000],
    ]);
    assert.equal(evidence[3].facts.operationFacts.adjustmentDirection, 'decrease');
    assert.equal(evidence[4].facts.fifo.receiptLayerId, receiptLayers[2].layerId);
    assert.deepEqual(inventory.getInventoryItem(item.id, 1).fifoLayers.map((layer) => [layer.layerId, layer.qty]), [
      [receiptLayers[1].layerId, 7],
      [receiptLayers[2].layerId, 2],
    ]);

    assert.throws(
      () => db.prepare('UPDATE stock_inventory_fifo_layers SET original_quantity = 99 WHERE layer_id = ?').run(receiptLayers[0].layerId),
      /Stock FIFO receipt-layer facts are immutable/
    );
    assert.throws(
      () => db.prepare('DELETE FROM stock_inventory_fifo_layers WHERE layer_id = ?').run(receiptLayers[0].layerId),
      /Stock FIFO receipt-layer history is append-only/
    );
    assert.throws(
      () => db.prepare('UPDATE stock_inventory_fifo_allocations SET quantity = 99 WHERE issue_movement_id = ?').run(issueMovementId),
      /Stock FIFO issue allocations are immutable/
    );
    assert.throws(
      () => db.prepare('DELETE FROM stock_inventory_fifo_allocations WHERE issue_movement_id = ?').run(issueMovementId),
      /Stock FIFO allocation history is append-only/
    );
    assert.throws(
      () => db.prepare('UPDATE inventory_movements SET replay_facts_json = ? WHERE id = ?').run('{}', issueMovementId),
      /Stock movement business facts are immutable/
    );

    const legacyItem = inventory.createInventoryItem({
      sku: 'FIFO-LEGACY-UNLINKED',
      name: 'Legacy FIFO Layer Item',
      costingMethod: 'fifo',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 1);
    db.prepare(`
      UPDATE inventory_items SET quantity_on_hand = 5, total_value_cents = 5000,
        unit_cost_cents = 1000, fifo_layers_json = ?
      WHERE id = ? AND ledger_id = ?
    `).run(JSON.stringify([{ qty: 5, unitCostCents: 1000 }]), legacyItem.id, 1);
    assert.throws(
      () => inventory.recordInventorySale(legacyItem.id, {
        movementDate: '2026-12-06', quantity: 1,
      }, 1, null, 'fifo-evidence-legacy-issue-001'),
      (error) => error.code === 'STOCK_FIFO_LAYER_EVIDENCE_UNAVAILABLE'
    );
    db.prepare(`
      INSERT INTO inventory_movements (
        item_id, ledger_id, movement_type, movement_date, quantity_delta,
        unit_cost_cents, total_cost_cents, posting_status, notes, created_by_username, created_at
      ) VALUES (?, ?, 'purchase', '2026-11-30', 5, 1000, 5000, 'posted', 'legacy row without replay facts', 'legacy', '2026-11-30T00:00:00.000Z')
    `).run(legacyItem.id, 1);
    assert.throws(
      () => inventory.listInventoryMovementReplayFacts(legacyItem.id, 1),
      (error) => error.code === 'STOCK_REPLAY_EVIDENCE_UNAVAILABLE'
    );

    const wacItem = inventory.createInventoryItem({
      sku: 'WAC-REPLAY-FACTS-01',
      name: 'Moving Average Replay Facts Item',
      costingMethod: 'weighted_average',
      inventoryAccountId: 1300,
      cogsAccountId: 5100,
    }, 1);
    inventory.recordInventoryPurchase(wacItem.id, {
      movementDate: '2026-12-01', quantity: 4, unitCostCents: 500, offsetAccountId: 1100,
    }, 1, null, 'wac-evidence-receipt-001');
    inventory.recordInventorySale(wacItem.id, {
      movementDate: '2026-12-02', quantity: 1,
    }, 1, null, 'wac-evidence-issue-001');
    const wacEvidence = inventory.listInventoryMovementReplayFacts(wacItem.id, 1);
    assert.equal(wacEvidence.length, 2);
    assert.equal(wacEvidence[0].facts.costingMethod, 'weighted_average');
    assert.equal(wacEvidence[1].facts.operationFacts.requestedQuantity, 1);
    assert.equal(wacEvidence[1].facts.totalCostCents, 500);

    db.close();
    db = openStockDatabase(databasePath);
    const restartedInventory = createInventory(db, { entityId: 'entity-stock-fifo-evidence' });
    const restartedEvidence = restartedInventory.listInventoryMovementReplayFacts(item.id, 1);
    assert.deepEqual(restartedEvidence, evidence);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_inventory_fifo_layers WHERE item_id = ?').get(item.id).count, 3);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_inventory_fifo_allocations WHERE item_id = ?').get(item.id).count, 3);
  } finally {
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
