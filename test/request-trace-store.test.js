import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTraceStore } from '../src/models/diagnostics/trace-store.js';

test('trace store persists complete traces across store instances and filters by tenant', (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-store-'));
  const dbPath = path.join(dataDir, 'traces.db');
  let reopened = null;
  t.after(() => {
    reopened?.close();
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
    level: 'info', context: { tenantSlug: 'tenant-one', databaseId: 'tenant:tenant-one', ledgerId: '7', module: 'entry.books' },
  });
  first.recordEvent({
    traceId, requestId: 'req-persisted', sequence: 3,
    timestamp: '2026-12-18T01:00:02.000Z', event: 'http.request.completed',
    level: 'info', context: { tenantSlug: 'tenant-one', databaseId: 'tenant:tenant-one', ledgerId: '7', module: 'entry.books' },
  });
  first.close();

  reopened = createTraceStore({ dbPath });
  const trace = reopened.getTrace(traceId);
  assert.equal(trace.traceId, traceId);
  assert.equal(trace.requestId, 'req-persisted');
  assert.equal(trace.context.tenantSlug, 'tenant-one');
  assert.equal(trace.context.databaseId, 'tenant:tenant-one');
  assert.equal(trace.context.ledgerId, '7');
  assert.equal(trace.completedAt, '2026-12-18T01:00:02.000Z');
  assert.equal(trace.events.length, 3);
  assert.deepEqual(reopened.search({ tenantSlug: 'tenant-one' }).map((row) => row.traceId), [traceId]);
  assert.deepEqual(reopened.search({ tenantSlug: 'tenant-two' }), []);
  assert.deepEqual(reopened.search({ requestId: 'req-persisted', module: 'entry.books' }).map((row) => row.traceId), [traceId]);
});

test('trace store prunes excess traces with cascading event cleanup', (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-prune-'));
  const dbPath = path.join(dataDir, 'traces.db');
  let store = null;
  t.after(() => {
    store?.close();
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
  store.prune();
  assert.equal(store.getTrace('1'.repeat(32)), null);
  assert.ok(store.getTrace('2'.repeat(32)));
  assert.equal(store.database.prepare('SELECT COUNT(*) AS count FROM trace_events').get().count, 1);
});


test('trace store enforces the per-trace event cap', (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-event-cap-'));
  const dbPath = path.join(dataDir, 'traces.db');
  let store = null;
  t.after(() => {
    store?.close();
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
  const trace = store.getTrace(traceId);
  assert.equal(trace.events.length, 2);
  assert.deepEqual(trace.events.map((event) => event.event), ['test.event.2', 'test.event.3']);
  assert.equal(store.search({ traceId })[0].eventCount, 2);
});


test('trace store expires records older than the configured retention window', (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-expiry-'));
  const dbPath = path.join(dataDir, 'traces.db');
  let store = null;
  t.after(() => {
    store?.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  store = createTraceStore({ dbPath, retentionDays: 30 });
  store.recordEvent({
    traceId: 'd'.repeat(32), requestId: 'req-expired', sequence: 1,
    timestamp: '2020-01-01T00:00:00.000Z', event: 'http.request.started',
    level: 'info', context: { tenantSlug: 'tenant-one', module: 'entry' },
  });
  store.prune();
  assert.equal(store.getTrace('d'.repeat(32)), null);
  assert.equal(store.database.prepare('SELECT COUNT(*) AS count FROM trace_events').get().count, 0);
});
