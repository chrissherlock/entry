import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTraceStore } from '../../../src/models/diagnostics/trace-store.js';
import { createRequestTracing, runWithTraceContext } from '../../../src/middleware/request-tracing.js';

function runRequest(tracing, { requestId = 'req_test', traceId = 'a'.repeat(32) } = {}, callback = () => {}) {
  const req = { requestId, headers: { 'x-trace-id': traceId }, method: 'GET', path: '/api/v1/example' };
  const res = new EventEmitter();
  res.headers = {};
  res.setHeader = (key, value) => { res.headers[key] = value; };
  tracing.middleware(req, res, callback);
  return { req, res, traceId: res.headers['X-Trace-Id'], upstreamTraceId: traceId };
}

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
