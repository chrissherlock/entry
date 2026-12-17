import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequestTracing, getCurrentTraceContext, recordCurrentTraceEvent } from '../src/middleware/request-tracing.js';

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
      const end = tracing.startSpan('accounts.read', { accountId: 42 });
      await Promise.resolve();
      assert.equal(tracing.currentContext().traceId, traceId);
      end('ok', { accountFound: true });
      tracing.record('account.read.completed', { accountId: 42, password: 'must-not-be-recorded', customerPayload: 'must-not-be-recorded' });
      recordCurrentTraceEvent('database.transaction.committed', { depth: 0 });
      assert.equal(getCurrentTraceContext().traceId, traceId);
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
