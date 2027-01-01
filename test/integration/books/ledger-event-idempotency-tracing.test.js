import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsRouter } from '../../../src/controllers/ledger-events.js';
import { signModuleDispatchHeader, signModuleProvenanceHeader, normalizeProvenanceEnvelope } from '../../../packages/shared-config/index.js';
import { createRequestTracing } from '../../../src/middleware/request-tracing.js';

test('ledger-event HTTP controller distinguishes an idempotent replay from a payload conflict', async (t) => {
  const db = createDatabase(':memory:', {
    initialAdmin: { username: 'admin.test', password: 'AdminPassword123!' },
  });
  const ledger = createLedger(db);
  const tracing = createRequestTracing();
  const actor = { id: 1, username: 'admin.test', permissions: [] };
  let requestNumber = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.requestId = `req-ledger-event-${++requestNumber}`;
    next();
  });
  app.use(tracing.middleware);
  app.use('/api/v1', createLedgerEventsRouter({
    resolveDb: () => db,
    ledger,
    audit: { record() {} },
    requireAuth: (req, _res, next) => {
      req.user = actor;
      req.ctx = { db, ledger };
      next();
    },
    requirePermission: () => (_req, _res, next) => next(),
    getLedgerId: () => 1,
    resolveAuthorizedLedgerId: (_user, ledgerId) => ledgerId,
  }));
  app.use((error, _req, res, _next) => {
    res.status(error.status || 500).json({
      error: error.message,
      code: error.code || 'INTERNAL_ERROR',
    });
  });

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });

  const idempotencyKey = 'http-idempotency-ledger-event-1';
  const moduleAuth = signModuleDispatchHeader({
    moduleKey: 'erp.leasing',
    moduleGuid: '',
    idempotencyKey,
  });
  const post = (amountCents) => fetch(
    `http://127.0.0.1:${server.address().port}/api/v1/ledger-events`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
        'X-Entry-Module-Auth': moduleAuth,
      },
      body: JSON.stringify({
        eventType: 'lease.commenced',
        sourceSystem: 'erp.leasing',
        effectiveDate: '2026-12-19',
        externalRef: 'LEASE-HTTP-IDEMPOTENCY-1',
        payload: { amountCents, role: 'LESSEE' },
      }),
    }
  );

  const firstResponse = await post(100000);
  assert.equal(firstResponse.status, 201);
  const first = await firstResponse.json();

  const replayResponse = await post(100000);
  assert.equal(replayResponse.status, 200);
  const replay = await replayResponse.json();
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.eventId, first.eventId);
  assert.equal(replay.journalEntryId, first.journalEntryId);

  const replayTrace = tracing.getTrace(replayResponse.headers.get('x-trace-id'));
  assert.ok(replayTrace.events.some((event) => event.event === 'ledger_event.idempotency_replay'));
  assert.equal(replayTrace.events.some((event) => event.event === 'ledger_event.idempotency_conflict'), false);

  const conflictResponse = await post(100001);
  assert.equal(conflictResponse.status, 409);
  assert.match((await conflictResponse.json()).error, /Idempotency-Key/);

  const conflictTrace = tracing.getTrace(conflictResponse.headers.get('x-trace-id'));
  assert.ok(conflictTrace.events.some((event) => event.event === 'ledger_event.idempotency_conflict'));
  assert.equal(conflictTrace.events.some((event) => event.event === 'ledger_event.idempotency_replay'), false);

  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_events_inbox').get().count, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count, 1);
  const journalActor = db.prepare(
    'SELECT created_by_user_id AS userId, created_by_username AS username, source_module_key AS moduleKey FROM journal_entries WHERE id = ?'
  ).get(first.journalEntryId);
  assert.equal(journalActor.userId, 1);
  assert.equal(journalActor.username, 'admin.test');
  assert.equal(journalActor.moduleKey, 'entry.lease');
});


test('unsigned first-party ledger events are rejected even when the human has journal.create', async (t) => {
  const db = createDatabase(':memory:', {
    initialAdmin: { username: 'admin.test', password: 'AdminPassword123!' },
  });
  const ledger = createLedger(db);
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createLedgerEventsRouter({
    resolveDb: () => db,
    ledger,
    audit: { record() {} },
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'admin.test', permissions: ['journal.create'] };
      req.ctx = { db, ledger };
      next();
    },
    requirePermission: () => (_req, _res, next) => next(),
    getLedgerId: () => 1,
    resolveAuthorizedLedgerId: (_user, ledgerId) => ledgerId,
  }));
  app.use((err, _req, res, _next) => {
    res.status(err.status || 500).json({
      error: err.message,
      code: err.code || 'INTERNAL_ERROR',
      details: err.details || null,
    });
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/ledger-events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'unsigned-module-event-1' },
    body: JSON.stringify({
      eventType: 'lease.commenced',
      sourceSystem: 'erp.leasing',
      effectiveDate: '2026-12-19',
      externalRef: 'LEASE-UNSIGNED-1',
      payload: { amountCents: 100000, role: 'LESSEE' },
    }),
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, 'UNTRUSTED_EVENT_PRODUCER');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count, 0);
  const rejection = db.prepare('SELECT error_code AS code FROM ledger_events_rejections WHERE idempotency_key = ?').get('unsigned-module-event-1');
  assert.equal(rejection.code, 'UNTRUSTED_EVENT_PRODUCER');
});



test('#1269 AC-03.2: HTTP receiver rejects unregistered event pairs before inbox or journal mutation', async (t) => {
  const db = createDatabase(':memory:', {
    initialAdmin: { username: 'admin.schema-registry', password: 'AdminPassword123!' },
  });
  const ledger = createLedger(db);
  const actor = { id: 1, username: 'admin.schema-registry', permissions: ['journal.create'] };
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createLedgerEventsRouter({
    resolveDb: () => db,
    ledger,
    audit: { record() {} },
    requireAuth: (req, _res, next) => {
      req.user = actor;
      req.ctx = { db, ledger };
      next();
    },
    requirePermission: () => (_req, _res, next) => next(),
    getLedgerId: () => 1,
    resolveAuthorizedLedgerId: (_user, ledgerId) => ledgerId,
  }));
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({
    error: error.message,
    code: error.code || 'INTERNAL_ERROR',
    details: error.details || null,
  }));

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });

  const post = (eventType, idempotencyKey) => fetch(
    `http://127.0.0.1:${server.address().port}/api/v1/ledger-events`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({
        eventType,
        sourceSystem: 'external',
        effectiveDate: '2026-12-31',
        payload: { amountCents: 1200, currency: 'AUD' },
      }),
    },
  );

  for (const [eventType, key] of [
    ['custom.entry.books.unregistered', 'http-unregistered-custom-1'],
    [' operational.expense ', 'http-noncanonical-event-name-1'],
  ]) {
    const response = await post(eventType, key);
    assert.equal(response.status, 400);
    const body = await response.json();
    assert.equal(body.code, 'EVENT_SCHEMA_VALIDATION_FAILED');
    assert.equal(body.details?.nonRetryable, true);
  }

  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_events_inbox').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_events_rejections').get().count, 2);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM ledger_events_rejections WHERE error_code = 'EVENT_SCHEMA_VALIDATION_FAILED'").get().count,
    2,
  );
});

test('#1202: signed Stock compensation HTTP event reverses the exact original Books journal with verified provenance', async (t) => {
  const db = createDatabase(':memory:', {
    initialAdmin: { username: 'admin.stock-reversal', password: 'AdminPassword123!' },
  });
  db.prepare("INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'clerk')").run('stock.initiator', 'test-hash');
  db.prepare("INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'clerk')").run('stock.corrector', 'test-hash');
  const ledger = createLedger(db);
  const inventory = ledger.createAccount({ code: 'STK-HTTP-INV', name: 'Stock Inventory', type: 'asset' }, 1);
  const offset = ledger.createAccount({ code: 'STK-HTTP-OFF', name: 'Stock Purchase Offset', type: 'liability' }, 1);
  const actor = { id: 1, username: 'admin.stock-reversal', permissions: [] };
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createLedgerEventsRouter({
    resolveDb: () => db,
    ledger,
    audit: { record() {} },
    requireAuth: (req, _res, next) => {
      req.user = actor;
      req.ctx = { db, ledger };
      next();
    },
    requirePermission: () => (_req, _res, next) => next(),
    getLedgerId: () => 1,
    resolveAuthorizedLedgerId: (_user, ledgerId) => ledgerId,
  }));
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({
    error: error.message, code: error.code || 'INTERNAL_ERROR', details: error.details || null,
  }));
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1/ledger-events`;
  const moduleKey = 'entry.stock';
  const moduleGuid = '7f8a2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d';
  const post = async ({ key, eventType, movementId, sourceActionRef, payload, effectiveDate, initiatingActorId = 2, initiatingActorLabel = 'stock.initiator' }) => {
    const provenance = normalizeProvenanceEnvelope({
      initiatingActorId: String(initiatingActorId),
      initiatingActorType: 'human',
      initiatingActorLabel,
      initiatedAt: '2026-12-31T00:00:00.000Z',
      sourceActionRef,
      sourceRecordRef: `inventory_movements:${movementId}`,
      sourceAuditRef: `stock_audit:${movementId}`,
      sourceEventRef: `stock_inventory_outbox:${movementId + 1000}`,
    });
    const response = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
        'X-Module-Guid': moduleGuid,
        'X-Entry-Module-Auth': signModuleDispatchHeader({ moduleKey, moduleGuid, idempotencyKey: key }),
        'X-Entry-Provenance-Auth': signModuleProvenanceHeader({ moduleKey, moduleGuid, idempotencyKey: key, provenance }),
      },
      body: JSON.stringify({
        eventType,
        sourceSystem: moduleKey,
        entityId: 'default',
        ledgerId: 1,
        effectiveDate,
        externalRef: `stock-inventory-movement:${movementId}`,
        description: `Stock movement ${movementId}`,
        payload,
        provenance,
      }),
    });
    return { response, body: await response.json() };
  };

  const originalResult = await post({
    key: 'stock-http-original-1202',
    eventType: 'STOCK_INVENTORY_PURCHASED',
    movementId: 155,
    sourceActionRef: 'stock.inventory.purchase',
    effectiveDate: '2026-12-30',
    payload: {
      movementId: 155, itemId: 15, sku: 'STK-HTTP-155', quantity: 2,
      unitCostCents: 1450, amountCents: 2900,
      inventoryAccountId: inventory.id, offsetAccountId: offset.id,
    },
  });
  assert.equal(originalResult.response.status, 201);
  const original = originalResult.body;

  const reversalResult = await post({
    key: 'stock-http-reversal-1202',
    eventType: 'STOCK_INVENTORY_MOVEMENT_REVERSED',
    movementId: 156,
    sourceActionRef: 'stock.inventory.movement_reverse',
    initiatingActorId: 3,
    initiatingActorLabel: 'stock.corrector',
    effectiveDate: '2026-12-31',
    payload: {
      originalMovementId: 155,
      originalBooksEventId: original.eventId,
      originalJournalEntryId: original.journalEntryId,
      compensatingMovementId: 156,
      originalEventType: 'STOCK_INVENTORY_PURCHASED',
      reason: 'The original receipt was assigned to the wrong Stock item.',
      reversalDate: '2026-12-31',
    },
  });
  assert.equal(reversalResult.response.status, 201);
  const reversal = reversalResult.body;
  const originalJournal = db.prepare('SELECT voided_by_entry_id AS voidedByEntryId FROM journal_entries WHERE id = ?')
    .get(original.journalEntryId);
  assert.equal(originalJournal.voidedByEntryId, reversal.journalEntryId);
  const originalJournalActor = db.prepare('SELECT created_by_user_id AS actorId, created_by_username AS actorName FROM journal_entries WHERE id = ?')
    .get(original.journalEntryId);
  assert.equal(originalJournalActor.actorId, 2);
  assert.equal(originalJournalActor.actorName, 'stock.initiator');
  const reversalJournalActor = db.prepare('SELECT created_by_user_id AS actorId, created_by_username AS actorName FROM journal_entries WHERE id = ?')
    .get(reversal.journalEntryId);
  assert.equal(reversalJournalActor.actorId, 3);
  assert.equal(reversalJournalActor.actorName, 'stock.corrector');
  const lines = db.prepare('SELECT entry_id AS entryId, account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents FROM journal_lines WHERE entry_id IN (?, ?) ORDER BY entry_id, id')
    .all(original.journalEntryId, reversal.journalEntryId);
  const originalLines = lines.filter((line) => Number(line.entryId) === Number(original.journalEntryId));
  const reversalLines = lines.filter((line) => Number(line.entryId) === Number(reversal.journalEntryId));
  assert.deepEqual(reversalLines.map((line) => [Number(line.accountId), Number(line.debitCents), Number(line.creditCents)]),
    originalLines.map((line) => [Number(line.accountId), Number(line.creditCents), Number(line.debitCents)]));
  const provenance = db.prepare(`
    SELECT event_type AS eventType, initiating_actor_id AS initiatingActorId,
           source_action_ref AS sourceActionRef, source_record_ref AS sourceRecordRef,
           provenance_verified AS provenanceVerified, dispatcher_actor_id AS dispatcherActorId
    FROM ledger_events_inbox WHERE id IN (?, ?) ORDER BY id
  `).all(original.eventId, reversal.eventId);
  assert.equal(provenance.length, 2);
  assert.equal(provenance[0].provenanceVerified, 1);
  assert.equal(provenance[0].sourceActionRef, 'stock.inventory.purchase');
  assert.equal(provenance[1].provenanceVerified, 1);
  assert.equal(provenance[0].initiatingActorId, '2');
  assert.equal(provenance[0].dispatcherActorId, '1');
  assert.equal(provenance[1].initiatingActorId, '3');
  assert.equal(provenance[1].dispatcherActorId, '1');
  assert.equal(provenance[1].sourceActionRef, 'stock.inventory.movement_reverse');
  assert.equal(provenance[1].sourceRecordRef, 'inventory_movements:156');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_inventory_event_reversals').get().count, 1);

  const secondKey = 'stock-http-reversal-second-1202';
  const second = await post({
    key: secondKey,
    eventType: 'STOCK_INVENTORY_MOVEMENT_REVERSED',
    movementId: 157,
    sourceActionRef: 'stock.inventory.movement_reverse',
    initiatingActorId: 3,
    initiatingActorLabel: 'stock.corrector',
    effectiveDate: '2026-12-31',
    payload: {
      originalMovementId: 155, originalBooksEventId: original.eventId,
      originalJournalEntryId: original.journalEntryId, compensatingMovementId: 157,
      originalEventType: 'STOCK_INVENTORY_PURCHASED',
      reason: 'A second compensation must be rejected.',
      reversalDate: '2026-12-31',
    },
  });
  assert.equal(second.response.status, 409);
  assert.equal(second.body.code, 'STOCK_MOVEMENT_REVERSAL_JOURNAL_INVALID');
});
