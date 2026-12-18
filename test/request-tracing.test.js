import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTraceStore } from '../src/models/diagnostics/trace-store.js';
import { createRequestTracing, getCurrentTraceContext, recordCurrentTraceEvent, runWithTraceContext } from '../src/middleware/request-tracing.js';

function runRequest(tracing, { requestId = 'req_test', traceId = 'a'.repeat(32) } = {}, callback = () => {}) {
  const req = { requestId, headers: { 'x-trace-id': traceId }, method: 'GET', path: '/api/v1/example' };
  const res = new EventEmitter();
  res.headers = {};
  res.setHeader = (key, value) => { res.headers[key] = value; };
  tracing.middleware(req, res, callback);
  return { req, res, traceId: res.headers['X-Trace-Id'], upstreamTraceId: traceId };
}

test('request tracing correlates async work and records tenant-scoped execution events', async () => {
  const emitted = [];
  const tracing = createRequestTracing({ onEvent: (event) => emitted.push(event) });
  let current;
  let completion;
  const { res, traceId } = runRequest(tracing, {}, () => {
    completion = (async () => {
      tracing.setContext({ tenantSlug: 'tenant-one', databaseId: 'tenant:tenant-one', actorId: 'user-7', duty: 'admin' });
      current = tracing.currentContext();
      await tracing.withSpan('accounts.read', { accountId: 42 }, async () => {
        await Promise.resolve();
        assert.equal(tracing.currentContext().traceId, traceId);
        tracing.record('account.read.completed', { accountId: 42, password: 'must-not-be-recorded', customerPayload: 'must-not-be-recorded' });
        recordCurrentTraceEvent('database.transaction.committed', { depth: 0 });
        assert.equal(getCurrentTraceContext().traceId, traceId);
      });
    })();
  });
  await completion;
  assert.equal(current.context.tenantSlug, 'tenant-one');
  res.emit('finish');
  const trace = tracing.getTrace(traceId);
  assert.ok(trace);
  assert.equal(trace.context.tenantSlug, 'tenant-one');
  assert.ok(trace.events.some((event) => event.event === 'span.started' && event.operation === 'accounts.read'));
  assert.ok(trace.events.some((event) => event.event === 'span.completed' && event.outcome === 'ok'));
  assert.ok(trace.events.some((event) => event.event === 'account.read.completed' && event.accountId === 42));
  assert.ok(trace.events.some((event) => event.event === 'database.transaction.committed' && event.depth === 0));
  assert.ok(trace.events.every((event) => event.traceId === traceId && event.requestId === 'req_test'));
  assert.equal(traceId, res.headers['X-Trace-Id']);
  assert.notEqual(traceId, 'a'.repeat(32));
  assert.ok(trace.events.some((event) => event.event === 'http.request.started' && event.upstreamTraceId === 'a'.repeat(32)));
  const serialized = JSON.stringify(trace);
  assert.equal(serialized.includes('must-not-be-recorded'), false);
  assert.ok(emitted.length >= trace.events.length);
});

test('trace search filters by tenant and request ID', () => {
  const tracing = createRequestTracing();
  const one = runRequest(tracing, { requestId: 'req-one', traceId: '1'.repeat(32) }, () => {
    tracing.setContext({ tenantSlug: 'tenant-one', ledgerId: 1 });
  });
  const two = runRequest(tracing, { requestId: 'req-two', traceId: '2'.repeat(32) }, () => {
    tracing.setContext({ tenantSlug: 'tenant-two', ledgerId: 2 });
  });
  one.res.emit('finish');
  two.res.emit('finish');
  assert.deepEqual(tracing.search({ tenantSlug: 'tenant-one' }).map((row) => row.traceId), [one.traceId], JSON.stringify({ expected: one.traceId, traces: tracing.search(), trace: tracing.getTrace(one.traceId) }));
  assert.deepEqual(tracing.search({ requestId: 'req-two', tenantSlug: 'tenant-two' }).map((row) => row.traceId), [two.traceId], JSON.stringify({ expected: two.traceId, traces: tracing.search(), trace: tracing.getTrace(two.traceId) }));
});

test('trace retention is bounded and background work retains parent correlation', async () => {
  const tracing = createRequestTracing({ maxTraces: 1 });
  let parent;
  const first = runRequest(tracing, { traceId: '3'.repeat(32) }, () => {
    parent = tracing.currentContext();
    tracing.setContext({ tenantSlug: 'tenant-three' });
  });
  first.res.emit('finish');
  await tracing.runWithContext(parent, async () => {
    assert.equal(tracing.currentContext().traceId, parent.traceId);
    tracing.record('outbox.dispatch.started');
  });
  assert.ok(tracing.getTrace(parent.traceId));
  const second = runRequest(tracing, { traceId: '4'.repeat(32) });
  second.res.emit('finish');
  assert.equal(tracing.getTrace(parent.traceId), null);
  assert.ok(tracing.getTrace(second.traceId), JSON.stringify({ expected: second.traceId, traces: tracing.search(), parentTrace: tracing.getTrace(parent.traceId) }));
});

test('incoming trace identifiers are validated and invalid values are replaced', () => {
  const tracing = createRequestTracing();
  const req = { requestId: 'req-invalid', headers: { 'x-trace-id': 'not a trace id' }, method: 'GET', path: '/' };
  const res = new EventEmitter();
  res.setHeader = (key, value) => { res[key] = value; };
  tracing.middleware(req, res, () => {});
  assert.match(res['X-Trace-Id'], /^[a-f0-9]{32}$/);
});

test('W3C traceparent is retained as upstream correlation without reusing its trace ID', () => {
  const tracing = createRequestTracing();
  const upstream = 'b'.repeat(32);
  const req = {
    requestId: 'req-w3c',
    headers: { traceparent: `00-${upstream}-0123456789abcdef-01` },
    method: 'GET',
    path: '/',
  };
  const res = new EventEmitter();
  res.headers = {};
  res.setHeader = (key, value) => { res.headers[key] = value; };
  tracing.middleware(req, res, () => {});
  const localTraceId = res.headers['X-Trace-Id'];
  assert.match(localTraceId, /^[a-f0-9]{32}$/);
  assert.notEqual(localTraceId, upstream);
  const trace = tracing.getTrace(localTraceId);
  assert.ok(trace.events.some((event) => event.event === 'http.request.started' && event.upstreamTraceId === upstream));
});


test('trace details recursively redact sensitive keys and bound nested values', () => {
  const tracing = createRequestTracing();
  const nested = { safeCount: 3, card_number: '4111111111111111' };
  nested.self = nested;
  const deep = { level2: { level3: { level4: { level5: 'too-deep' } } } };
  const { res, traceId: createdTraceId } = runRequest(tracing, {}, () => {
    tracing.record('diagnostic.safe.details', {
      safe: { state: 'ok', password: 'never-store', firstName: 'Private', nested: { amount: 125.50, resultCount: 2 } },
      entries: [{ email: 'private@example.test', count: 4 }, 'visible'],
      access_token: 'never-store',
      circular: nested,
      deep,
      longText: 'x'.repeat(400),
    });
  });
  res.emit('finish');
  const event = tracing.getTrace(createdTraceId).events.find((item) => item.event === 'diagnostic.safe.details');
  assert.equal(event.safe.state, 'ok');
  assert.equal(event.safe.password, undefined);
  assert.equal(event.safe.firstName, undefined);
  assert.equal(event.safe.nested.amount, undefined);
  assert.equal(event.safe.nested.resultCount, 2);
  assert.equal(event.entries[0].email, undefined);
  assert.equal(event.entries[0].count, 4);
  assert.equal(event.entries[1], 'visible');
  assert.equal(event.access_token, undefined);
  assert.equal(event.circular.card_number, undefined);
  assert.equal(event.circular.self, '[circular]');
  assert.equal(event.deep.level2.level3.level4.level5, '[truncated]');
  assert.equal(event.longText.length, 256);
  assert.equal(JSON.stringify(event).includes('never-store'), false);
});


test('trace storage failures never interrupt request work and retain bounded local diagnostics', () => {
  const failingStore = {
    recordEvent() { throw new Error('trace database unavailable'); },
    search() { throw new Error('trace database unavailable'); },
    getTrace() { throw new Error('trace database unavailable'); },
  };
  const tracing = createRequestTracing({ store: failingStore });
  let handlerRan = false;
  const { res, traceId } = runRequest(tracing, {}, () => {
    handlerRan = true;
    tracing.record('business.operation.completed', { resultCount: 1 });
  });
  res.emit('finish');
  assert.equal(handlerRan, true);
  assert.ok(tracing.search({ traceId }).some((row) => row.traceId === traceId));
  assert.ok(tracing.getTrace(traceId).events.some((event) => event.event === 'business.operation.completed'));
});


test('worker-backed traces remain immediately searchable before durable writes flush', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-live-cache-'));
  const store = createTraceStore({ dbPath: path.join(dataDir, 'traces.db') });
  t.after(async () => {
    await store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const tracing = createRequestTracing({ store });
  const { res, traceId } = runRequest(tracing, { requestId: 'req-live-cache' }, () => {
    tracing.setContext({ tenantSlug: 'tenant-live', module: 'entry.books' });
    tracing.record('diagnostics.live-cache.check', { visible: true });
  });
  res.emit('finish');

  assert.equal(tracing.search({ tenantSlug: 'tenant-live' })[0].traceId, traceId);
  const liveTrace = tracing.getTrace(traceId);
  assert.ok(liveTrace.events.some((event) => event.event === 'diagnostics.live-cache.check'));

  await store.flush();
  assert.equal(store.getTrace(traceId).events.length, liveTrace.events.length);
});

test('detached background work creates a durable trace when no HTTP context exists', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-detached-trace-'));
  const store = createTraceStore({ dbPath: path.join(dataDir, 'traces.db') });
  t.after(async () => {
    await store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const tracing = createRequestTracing({ store });
  let observedTraceId = null;
  await runWithTraceContext(tracing, null, async () => {
    observedTraceId = tracing.currentContext().traceId;
    assert.match(observedTraceId, /^[a-f0-9]{32}$/);
    tracing.record('background.job.completed', { outcome: 'ok', processedCount: 2 });
  });
  await store.flush();
  const trace = store.getTrace(observedTraceId);
  assert.ok(trace);
  assert.ok(trace.events.some((event) => event.event === 'background.operation.started'));
  assert.ok(trace.events.some((event) => event.event === 'background.job.completed' && event.processedCount === 2));
});



test('span context is restored after an asynchronous operation throws', async () => {
  const tracing = createRequestTracing();
  let rootSpanId;
  let completion;
  const { res, traceId } = runRequest(tracing, { requestId: 'req-span-finally' }, () => {
    rootSpanId = tracing.currentContext().spanId;
    completion = (async () => {
      await assert.rejects(
        tracing.withSpan('operation.fails', {}, async () => {
          await Promise.resolve();
          throw Object.assign(new Error('expected failure'), { code: 'EXPECTED_FAILURE' });
        }),
        /expected failure/
      );
      assert.equal(tracing.currentContext().spanId, rootSpanId);
      tracing.record('operation.after_failure');
    })();
  });
  await completion;
  res.emit('finish');
  const trace = tracing.getTrace(traceId);
  const completed = trace.events.find((event) => event.event === 'span.completed' && event.operation === 'operation.fails');
  const afterFailure = trace.events.find((event) => event.event === 'operation.after_failure');
  assert.equal(completed.outcome, 'error');
  assert.equal(completed.code, 'EXPECTED_FAILURE');
  assert.equal(afterFailure.spanId, rootSpanId);
});
