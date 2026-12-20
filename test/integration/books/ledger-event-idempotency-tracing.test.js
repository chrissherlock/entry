import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsRouter } from '../../../src/controllers/ledger-events.js';
import { signModuleDispatchHeader } from '../../../packages/shared-config/index.js';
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
