import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { buildSystemContext } from '../../../src/models/catalog/catalog.js';
import { createPayrollApp } from '../../../apps/payroll/app.js';

function createWorkerTestFixture() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-payroll-ack-worker-'));
  const booksDb = createDatabase(':memory:', { seedDefaultAdmin: true });
  const ctx = buildSystemContext(booksDb);
  const activeLedger = ctx.ledger.resolveLedger(null);
  const router = createPayrollApp({
    express,
    dataDir,
    resolveSystemSlug: () => 'default',
    resolveSourceEntryDb: () => booksDb,
    resolveEntryLedger: () => ctx.ledger,
    resolveAccountingCommands: () => ctx.accountingCommands,
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'payroll-owner', role: 'owner', activeDuty: 'owner' };
      next();
    },
    requirePermission: () => (_req, _res, next) => next(),
    getLedgerId: () => activeLedger.id,
  });
  const app = express();
  app.use(express.json());
  app.use('/payroll', router);
  return {
    router,
    app,
    dataDir,
    booksDb,
    cleanup: () => {
      router.closeAll();
      booksDb.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

test('#1034 AC-06.2: tenant acknowledgement worker clears timers, ignores stale callbacks and recreates after close', async (t) => {
  const originalSetInterval = global.setInterval;
  const originalClearInterval = global.clearInterval;
  const originalFetch = global.fetch;
  const createdTimers = [];
  const clearedTimers = [];
  global.setInterval = (fn, ms) => {
    const timer = {
      fn,
      ms,
      unref() { return this; },
    };
    createdTimers.push(timer);
    return timer;
  };
  global.clearInterval = (timer) => {
    clearedTimers.push(timer);
  };

  const fixture = createWorkerTestFixture();
  const server = fixture.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}/payroll`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fixture.cleanup();
    global.setInterval = originalSetInterval;
    global.clearInterval = originalClearInterval;
    global.fetch = originalFetch;
  });

  try {
    const first = await fetch(`${baseUrl}/api/v1/status`);
    assert.equal(first.status, 200);
    assert.equal(createdTimers.length, 1, 'the first authenticated Payroll request starts one worker timer');
    assert.equal(createdTimers[0].ms, 30000);
    assert.equal(clearedTimers.length, 0);

    let staleFetchCalls = 0;
    global.fetch = async (...args) => {
      staleFetchCalls += 1;
      return originalFetch(...args);
    };
    fixture.router.closeAll();
    assert.equal(clearedTimers.filter((timer) => timer === createdTimers[0]).length, 1, 'closeAll clears the tenant worker timer');
    createdTimers[0].fn();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(staleFetchCalls, 0, 'a stale callback must not dispatch against a closed database');
  } finally {
    global.fetch = originalFetch;
  }

  const recreated = await fetch(`${baseUrl}/api/v1/status`);
  assert.equal(recreated.status, 200);
  assert.equal(createdTimers.length, 2, 'recreating/first-requesting the same tenant slug attaches a fresh worker');
  assert.notEqual(createdTimers[1], createdTimers[0]);

  fixture.router.closeAll();
  fixture.router.closeAll();
  assert.equal(clearedTimers.filter((timer) => timer === createdTimers[1]).length, 1, 'the recreated timer is cleared once');
  createdTimers[1].fn();
  await new Promise((resolve) => setTimeout(resolve, 10));
});

test('#1034 AC-06.2: two tenant slugs keep independent workers and closeAll clears both', async (t) => {
  const originalSetInterval = global.setInterval;
  const originalClearInterval = global.clearInterval;
  const createdTimers = [];
  const clearedTimers = [];
  global.setInterval = (fn, ms) => {
    const timer = { fn, ms, unref() { return this; } };
    createdTimers.push({ timer, slug: null });
    return timer;
  };
  global.clearInterval = (timer) => clearedTimers.push(timer);

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-payroll-ack-multi-'));
  const booksDb = createDatabase(':memory:', { seedDefaultAdmin: true });
  const ctx = buildSystemContext(booksDb);
  const activeLedger = ctx.ledger.resolveLedger(null);
  const router = createPayrollApp({
    express,
    dataDir,
    resolveSystemSlug: (req) => String(req.headers['x-test-tenant'] || 'default'),
    resolveSourceEntryDb: () => booksDb,
    resolveEntryLedger: () => ctx.ledger,
    resolveAccountingCommands: () => ctx.accountingCommands,
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'payroll-owner', role: 'owner', activeDuty: 'owner' };
      next();
    },
    requirePermission: () => (_req, _res, next) => next(),
    getLedgerId: () => activeLedger.id,
  });
  const app = express();
  app.use(express.json());
  app.use('/payroll', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}/payroll`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    router.closeAll();
    booksDb.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    global.setInterval = originalSetInterval;
    global.clearInterval = originalClearInterval;
  });

  try {
    assert.equal((await fetch(`${baseUrl}/api/v1/status`, { headers: { 'x-test-tenant': 'tenant-a' } })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/v1/status`, { headers: { 'x-test-tenant': 'tenant-b' } })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/v1/status`, { headers: { 'x-test-tenant': 'tenant-a' } })).status, 200);
    assert.equal(createdTimers.length, 2, 'each tenant slug has one lazy worker');
    router.closeAll();
    assert.equal(clearedTimers.length, 2, 'closeAll clears every tenant timer');
    for (const { timer } of createdTimers) timer.fn();
    await new Promise((resolve) => setTimeout(resolve, 10));
  } finally {
    global.setInterval = originalSetInterval;
    global.clearInterval = originalClearInterval;
  }
});
