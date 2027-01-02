import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createLoanApp } from '../../../../apps/loans/app.js';

function invokeRoute(router, method, routePath, req) {
  const layer = router.stack.find(
    (l) => l.route && l.route.path === routePath && l.route.methods[method.toLowerCase()]
  );
  assert.ok(layer, `Route ${method} ${routePath} not found on Loans router`);
  const handlers = layer.route.stack.map((s) => s.handle);

  return new Promise((resolve, reject) => {
    const out = { statusCode: 200, body: null };
    const res = {
      status(code) { out.statusCode = code; return this; },
      json(payload) { out.body = payload; resolve(out); return this; },
    };
    let idx = 0;
    const next = (err) => {
      if (err) return reject(err);
      const fn = handlers[idx++];
      if (!fn) return resolve(out);
      Promise.resolve(fn(req, res, next)).catch(reject);
    };
    next();
  });
}

test('#248 AC-01 & AC-02: ordinary operator, viewer, ungranted user, cross-scope caller, invalid eventType, and missing idempotencyKey are denied on Loan outbox routes', async (t) => {
  const router = createLoanApp({
    express,
    inMemory: true,
    resolveSystemSlug: () => 'default',
    requireAuth: (req, res, next) => {
      if (!req.user) return res.status(401).json({ error: 'Auth required', code: 'AUTH_REQUIRED' });
      return next();
    },
    requirePermission: () => (_req, _res, next) => next(),
    getLedgerId: () => 1,
  });
  t.after(() => router.closeAll?.());

  const validBody = {
    eventType: 'LOAN_REPAYMENT_POSTED',
    facilityId: 1,
    effectiveDate: '2026-11-30',
    idempotencyKey: 'ln:repay:1:2026-11-30',
    payload: { amountCents: 50000 },
  };

  // 1. Unauthenticated -> 401
  const unauth = await invokeRoute(router, 'POST', '/api/v1/outbox/enqueue', { headers: {}, body: validBody });
  assert.equal(unauth.statusCode, 401);

  // 2. Ordinary Loan operator -> 403 on enqueue and dispatch
  const opReq = {
    user: { id: 10, username: 'op1', role: 'bookkeeper', activeEntityId: 'entity-a' },
    moduleGrants: { loans: { operationalRole: 'operator', domainRole: '' } },
    headers: {},
    body: validBody,
  };
  assert.equal((await invokeRoute(router, 'POST', '/api/v1/outbox/enqueue', opReq)).statusCode, 403);
  assert.equal((await invokeRoute(router, 'POST', '/api/v1/outbox/dispatch', opReq)).statusCode, 403);

  // 3. Loan viewer -> 403 on enqueue and dispatch
  const viewerReq = {
    user: { id: 11, username: 'view1', role: 'viewer', activeEntityId: 'entity-a' },
    moduleGrants: { loans: { operationalRole: 'viewer', domainRole: '' } },
    headers: {},
    body: validBody,
  };
  assert.equal((await invokeRoute(router, 'POST', '/api/v1/outbox/enqueue', viewerReq)).statusCode, 403);
  assert.equal((await invokeRoute(router, 'POST', '/api/v1/outbox/dispatch', viewerReq)).statusCode, 403);

  // 4. User without Loan grants -> 403
  const noGrantReq = {
    user: { id: 12, username: 'nogrant', role: 'controller', activeEntityId: 'entity-a' },
    moduleGrants: { loans: { operationalRole: 'none', domainRole: '' } },
    headers: {},
    body: validBody,
  };
  assert.equal((await invokeRoute(router, 'POST', '/api/v1/outbox/enqueue', noGrantReq)).statusCode, 403);

  // 5. Cross-ledger spoofing -> 403 LOAN_OUTBOX_SCOPE_MISMATCH
  const ownerBase = {
    user: { id: 1, username: 'owner1', role: 'owner', activeEntityId: 'entity-a' },
    moduleGrants: { loans: { operationalRole: 'owner', domainRole: '' } },
    headers: {},
  };
  const crossLedger = await invokeRoute(router, 'POST', '/api/v1/outbox/enqueue', {
    ...ownerBase,
    body: { ...validBody, ledgerId: 99 },
  });
  assert.equal(crossLedger.statusCode, 403);
  assert.equal(crossLedger.body.code, 'LOAN_OUTBOX_SCOPE_MISMATCH');

  // 6. Cross-entity spoofing -> 403 LOAN_OUTBOX_SCOPE_MISMATCH
  const crossEntity = await invokeRoute(router, 'POST', '/api/v1/outbox/enqueue', {
    ...ownerBase,
    body: { ...validBody, entityId: 'entity-b' },
  });
  assert.equal(crossEntity.statusCode, 403);
  assert.equal(crossEntity.body.code, 'LOAN_OUTBOX_SCOPE_MISMATCH');

  // 7. Disallowed arbitrary eventType -> 400 INVALID_LOAN_EVENT_TYPE
  const badEvent = await invokeRoute(router, 'POST', '/api/v1/outbox/enqueue', {
    ...ownerBase,
    body: { ...validBody, eventType: 'ARBITRARY_GL_OVERRIDE' },
  });
  assert.equal(badEvent.statusCode, 400);
  assert.equal(badEvent.body.code, 'INVALID_LOAN_EVENT_TYPE');

  // 8. Missing idempotencyKey -> 400 IDEMPOTENCY_KEY_REQUIRED (no random fallback)
  const noIdem = await invokeRoute(router, 'POST', '/api/v1/outbox/enqueue', {
    ...ownerBase,
    body: { eventType: 'LOAN_REPAYMENT_POSTED', facilityId: 1, payload: { amountCents: 50000 } },
  });
  assert.equal(noIdem.statusCode, 400);
  assert.equal(noIdem.body.code, 'IDEMPOTENCY_KEY_REQUIRED');

  // 9. Authorized owner with valid allowlisted event + explicit idempotencyKey -> 201, replay -> 200 (exact-once)
  const created = await invokeRoute(router, 'POST', '/api/v1/outbox/enqueue', {
    ...ownerBase,
    body: validBody,
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.outboxEvent.idempotentReplay, false);

  const replayed = await invokeRoute(router, 'POST', '/api/v1/outbox/enqueue', {
    ...ownerBase,
    body: validBody,
  });
  assert.equal(replayed.statusCode, 200);
  assert.equal(replayed.body.outboxEvent.idempotentReplay, true);
  assert.equal(replayed.body.outboxEvent.outboxEventId, created.body.outboxEvent.outboxEventId);

  // 10. Recovery-list route projects stored outbox rows through the shared helper
  const recoveryList = await invokeRoute(router, 'GET', '/api/v1/outbox', {
    ...ownerBase,
    query: {},
  });
  assert.equal(recoveryList.statusCode, 200);
  assert.equal(Array.isArray(recoveryList.body.events), true);
  assert.equal(recoveryList.body.events.length, 1);
  assert.equal(recoveryList.body.events[0].eventType, 'LOAN_REPAYMENT_POSTED');
  assert.equal(recoveryList.body.events[0].sourceOutboxId, created.body.outboxEvent.outboxEventId);
});
