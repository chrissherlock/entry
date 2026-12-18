import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTraceStore } from '../src/models/diagnostics/trace-store.js';

test('trace store persists complete traces across store instances and filters by tenant', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-store-'));
  const dbPath = path.join(dataDir, 'traces.db');
  let reopened = null;
  t.after(async () => {
    await reopened?.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const first = createTraceStore({ dbPath });
  const traceId = 'a'.repeat(32);
  first.recordEvent({
    traceId, requestId: 'req-persisted', sequence: 1,
    timestamp: '2026-12-18T01:00:00.000Z', event: 'http.request.started',
    level: 'info', context: { tenantSlug: null, databaseId: null, ledgerId: null, module: 'entry' },
  });
  first.recordEvent({
    traceId, requestId: 'req-persisted', sequence: 2,
    timestamp: '2026-12-18T01:00:01.000Z', event: 'trace.context.updated',
    level: 'info', context: { tenantSlug: 'tenant-one', databaseId: 'tenant:tenant-one', ledgerId: '7', module: 'entry.books', actorId: 'user-7', duty: 'admin' },
  });
  first.recordEvent({
    traceId, requestId: 'req-persisted', sequence: 3,
    timestamp: '2026-12-18T01:00:02.000Z', event: 'http.request.completed',
    level: 'info', context: { tenantSlug: 'tenant-one', databaseId: 'tenant:tenant-one', ledgerId: '7', module: 'entry.books' },
  });
  await first.flush();
  await first.close();

  reopened = createTraceStore({ dbPath });
  const trace = reopened.getTrace(traceId);
  assert.equal(trace.traceId, traceId);
  assert.equal(trace.requestId, 'req-persisted');
  assert.equal(trace.context.tenantSlug, 'tenant-one');
  assert.equal(trace.context.databaseId, 'tenant:tenant-one');
  assert.equal(trace.context.ledgerId, '7');
  assert.equal(trace.context.actorId, 'user-7');
  assert.equal(trace.context.duty, 'admin');
  assert.equal(trace.completedAt, '2026-12-18T01:00:02.000Z');
  assert.equal(trace.events.length, 3);
  assert.deepEqual(reopened.search({ tenantSlug: 'tenant-one' }).map((row) => row.traceId), [traceId]);
  assert.deepEqual(reopened.search({ tenantSlug: 'tenant-two' }), []);
  assert.deepEqual(reopened.search({ requestId: 'req-persisted', module: 'entry.books' }).map((row) => row.traceId), [traceId]);
});

test('trace store prunes excess traces with cascading event cleanup', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-prune-'));
  const dbPath = path.join(dataDir, 'traces.db');
  let store = null;
  t.after(async () => {
    await store?.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  store = createTraceStore({ dbPath, maxTraces: 1, retentionDays: 30 });

  const add = (traceId, timestamp) => store.recordEvent({
    traceId, requestId: traceId, sequence: 1, timestamp,
    event: 'http.request.started', level: 'info',
    context: { tenantSlug: 'tenant-one', module: 'entry' },
  });
  add('1'.repeat(32), '2026-12-18T00:00:00.000Z');
  add('2'.repeat(32), '2026-12-18T00:00:01.000Z');
  await store.flush();
  store.prune();
  assert.equal(store.getTrace('1'.repeat(32)), null);
  assert.ok(store.getTrace('2'.repeat(32)));
  assert.equal(store.database.prepare('SELECT COUNT(*) AS count FROM trace_events').get().count, 1);
});


test('trace store enforces the per-trace event cap', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-event-cap-'));
  const dbPath = path.join(dataDir, 'traces.db');
  let store = null;
  t.after(async () => {
    await store?.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  store = createTraceStore({ dbPath, maxEventsPerTrace: 2 });
  const traceId = 'c'.repeat(32);
  for (let sequence = 1; sequence <= 3; sequence += 1) {
    store.recordEvent({
      traceId, requestId: 'req-cap', sequence,
      timestamp: new Date(Date.now() + sequence).toISOString(),
      event: `test.event.${sequence}`, level: 'info',
      context: { tenantSlug: 'tenant-one', module: 'entry' },
    });
  }
  await store.flush();
  const trace = store.getTrace(traceId);
  assert.equal(trace.events.length, 2);
  assert.deepEqual(trace.events.map((event) => event.event), ['test.event.2', 'test.event.3']);
  assert.equal(store.search({ traceId })[0].eventCount, 2);
});


test('trace store expires records older than the configured retention window', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-expiry-'));
  const dbPath = path.join(dataDir, 'traces.db');
  let store = null;
  t.after(async () => {
    await store?.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  store = createTraceStore({ dbPath, retentionDays: 30 });
  store.recordEvent({
    traceId: 'd'.repeat(32), requestId: 'req-expired', sequence: 1,
    timestamp: '2020-01-01T00:00:00.000Z', event: 'http.request.started',
    level: 'info', context: { tenantSlug: 'tenant-one', module: 'entry' },
  });
  await store.flush();
  store.prune();
  assert.equal(store.getTrace('d'.repeat(32)), null);
  assert.equal(store.database.prepare('SELECT COUNT(*) AS count FROM trace_events').get().count, 0);
});


test('trace persistence uses a bounded worker queue and drops excess diagnostics without blocking callers', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-queue-'));
  const dbPath = path.join(dataDir, 'traces.db');
  const store = createTraceStore({ dbPath, maxQueuedEvents: 2 });
  t.after(async () => {
    await store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const traceId = 'e'.repeat(32);
  const event = (sequence) => ({
    traceId, requestId: 'req-queue', sequence,
    timestamp: new Date(Date.now() + sequence).toISOString(),
    event: `queue.event.${sequence}`, level: 'info',
    context: { tenantSlug: 'tenant-one', module: 'entry' },
  });

  assert.equal(store.recordEvent(event(1)), true);
  assert.equal(store.recordEvent(event(2)), true);
  assert.equal(store.recordEvent(event(3)), false);
  assert.ok(store.stats.queuedEvents <= 2);
  assert.equal(store.stats.droppedEvents, 1);

  await store.flush();
  const trace = store.getTrace(traceId);
  assert.deepEqual(trace.events.map((item) => item.event), ['queue.event.1', 'queue.event.2']);
  assert.equal(store.stats.failedEvents, 0);
  assert.equal(store.stats.workerAvailable, true);
});

test('trace store finds downstream traces by upstream trace ID without crossing tenant scope', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-links-'));
  const dbPath = path.join(dataDir, 'traces.db');
  const store = createTraceStore({ dbPath });
  t.after(async () => {
    await store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const upstream = 'a'.repeat(32);
  const add = (traceId, tenantSlug, upstreamTraceId) => store.recordEvent({
    traceId, requestId: null, sequence: 1,
    timestamp: new Date().toISOString(), event: 'http.request.started',
    upstreamTraceId, level: 'info', context: { tenantSlug, module: 'entry.books' },
  });
  add('b'.repeat(32), 'tenant-one', upstream);
  add('c'.repeat(32), 'tenant-two', upstream);
  await store.flush();

  assert.deepEqual(store.findRelatedTraces(upstream).map((row) => row.traceId).sort(), ['b'.repeat(32), 'c'.repeat(32)]);
  assert.deepEqual(store.findRelatedTraces(upstream, { tenantSlug: 'tenant-one' }).map((row) => row.traceId), ['b'.repeat(32)]);
});
