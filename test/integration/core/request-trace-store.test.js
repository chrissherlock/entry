import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { createTraceStore } from '../../../src/models/diagnostics/trace-store.js';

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


test('trace store retains upstream correlation after the originating event is trimmed', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-upstream-cap-'));
  const dbPath = path.join(dataDir, 'traces.db');
  const store = createTraceStore({ dbPath, maxEventsPerTrace: 1 });
  t.after(async () => {
    await store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const upstream = 'a'.repeat(32);
  const downstream = 'b'.repeat(32);
  const base = {
    traceId: downstream, requestId: 'req-downstream',
    level: 'info', context: { tenantSlug: 'tenant-one', module: 'entry.books' },
  };
  store.recordEvent({
    ...base, sequence: 1, timestamp: '2026-12-19T00:00:00.000Z',
    event: 'http.request.started', upstreamTraceId: upstream,
  });
  store.recordEvent({
    ...base, sequence: 2, timestamp: '2026-12-19T00:00:01.000Z',
    event: 'http.request.completed',
  });
  await store.flush();
  assert.equal(store.getTrace(downstream).events.length, 1);
  assert.equal(store.getTrace(downstream).upstreamTraceId, upstream);
  assert.deepEqual(store.findRelatedTraces(upstream).map((row) => row.traceId), [downstream]);
});

test('trace store v3 databases migrate and backfill upstream correlation onto trace aggregates', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-v3-upgrade-'));
  const dbPath = path.join(dataDir, 'traces.db');
  const upstream = 'c'.repeat(32);
  const downstream = 'd'.repeat(32);
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE traces (
      trace_id TEXT PRIMARY KEY, request_id TEXT, started_at TEXT NOT NULL,
      completed_at TEXT, tenant_slug TEXT, database_id TEXT, ledger_id TEXT,
      module TEXT, event_count INTEGER NOT NULL DEFAULT 0, actor_id TEXT, duty TEXT
    );
    CREATE TABLE trace_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trace_id TEXT NOT NULL REFERENCES traces(trace_id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL, occurred_at TEXT NOT NULL, event TEXT NOT NULL,
      level TEXT NOT NULL, event_json TEXT NOT NULL
    );
    PRAGMA user_version = 3;
  `);
  legacy.prepare(`
    INSERT INTO traces (trace_id, request_id, started_at, tenant_slug, event_count)
    VALUES (?, ?, ?, ?, 1)
  `).run(downstream, 'req-v3', '2026-12-19T00:00:00.000Z', 'tenant-v3');
  legacy.prepare(`
    INSERT INTO trace_events (trace_id, sequence, occurred_at, event, level, event_json)
    VALUES (?, 1, ?, 'http.request.started', 'info', ?)
  `).run(downstream, '2026-12-19T00:00:00.000Z', JSON.stringify({
    traceId: downstream, event: 'http.request.started', upstreamTraceId: upstream,
    context: { tenantSlug: 'tenant-v3' },
  }));
  legacy.close();

  const store = createTraceStore({ dbPath });
  t.after(async () => {
    await store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  assert.equal(store.database.prepare('PRAGMA user_version').get().user_version, 4);
  assert.equal(store.getTrace(downstream).upstreamTraceId, upstream);
  assert.deepEqual(store.findRelatedTraces(upstream, { tenantSlug: 'tenant-v3' }).map((row) => row.traceId), [downstream]);
});

test('trace worker trims and recounts multiple traces once per batch', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-batch-retention-'));
  const dbPath = path.join(dataDir, 'traces.db');
  const store = createTraceStore({ dbPath, maxEventsPerTrace: 2 });
  t.after(async () => {
    await store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const traceA = 'a'.repeat(32);
  const traceB = 'b'.repeat(32);
  const add = (traceId, sequence) => store.recordEvent({
    traceId, requestId: `req-${traceId[0]}`, sequence,
    timestamp: new Date(Date.now() + sequence).toISOString(),
    event: `batch.event.${sequence}`, level: 'info',
    context: { tenantSlug: 'tenant-batch', module: 'entry.books' },
  });

  add(traceA, 1);
  add(traceB, 1);
  add(traceA, 2);
  add(traceB, 2);
  add(traceA, 3);
  add(traceB, 3);
  await store.flush();

  for (const traceId of [traceA, traceB]) {
    const trace = store.getTrace(traceId);
    assert.deepEqual(trace.events.map((event) => event.event), ['batch.event.2', 'batch.event.3']);
    assert.equal(store.search({ traceId })[0].eventCount, 2);
  }
});

test('trace store normalizes uppercase trace IDs and exposes upstreamTraceId on summary rows', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-case-norm-'));
  const dbPath = path.join(dataDir, 'traces.db');
  const store = createTraceStore({ dbPath });
  t.after(async () => {
    await store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const upstream = 'a1b2c3d4'.repeat(4);
  const downstream = 'f0e1d2c3'.repeat(4);
  store.recordEvent({
    traceId: downstream,
    requestId: 'req-case-norm',
    sequence: 1,
    timestamp: '2026-12-21T00:00:00.000Z',
    event: 'http.request.started',
    upstreamTraceId: upstream,
    level: 'info',
    context: { tenantSlug: 'tenant-case', module: 'entry.books' },
  });
  await store.flush();

  const fetched = store.getTrace(downstream.toUpperCase());
  assert.ok(fetched);
  assert.equal(fetched.traceId, downstream);
  assert.equal(fetched.upstreamTraceId, upstream);

  const searched = store.search({ traceId: downstream.toUpperCase() });
  assert.equal(searched.length, 1);
  assert.equal(searched[0].upstreamTraceId, upstream);

  const related = store.findRelatedTraces(upstream.toUpperCase(), { tenantSlug: 'tenant-case' });
  assert.equal(related.length, 1);
  assert.equal(related[0].traceId, downstream);
  assert.equal(related[0].upstreamTraceId, upstream);
});


class ControlledTraceWorker extends EventEmitter {
  constructor() {
    super();
    this.messages = [];
    this.terminated = false;
  }

  postMessage(message) {
    this.messages.push(message);
    if (message.type === 'close') {
      this.emit('message', { type: 'closed' });
      this.emit('exit', 0);
    }
  }

  ref() { return this; }
  unref() { return this; }

  async terminate() {
    this.terminated = true;
    return 1;
  }
}

function makeWorkerTestEvent(sequence) {
  return {
    traceId: 'f'.repeat(32),
    requestId: 'req-worker-failure',
    sequence,
    timestamp: new Date(Date.now() + sequence).toISOString(),
    event: `worker.failure.${sequence}`,
    level: 'info',
    context: { tenantSlug: 'tenant-worker', module: 'entry.books' },
  };
}

for (const failureMode of ['error', 'unexpected exit']) {
  test(`trace worker ${failureMode} settles flush and accounts for in-flight and queued events exactly once`, async (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `entry-trace-worker-${failureMode.replaceAll(' ', '-')}-`));
    const dbPath = path.join(dataDir, 'traces.db');
    const worker = new ControlledTraceWorker();
    const store = createTraceStore({
      dbPath,
      maxQueuedEvents: 10,
      workerFactory: () => worker,
    });
    t.after(async () => {
      await store.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    });

    assert.equal(store.recordEvent(makeWorkerTestEvent(1)), true);
    assert.equal(store.recordEvent(makeWorkerTestEvent(2)), true);
    assert.equal(store.recordEvent(makeWorkerTestEvent(3)), true);
    assert.equal(worker.messages.filter((message) => message.type === 'batch').length, 1);
    assert.equal(store.stats.queuedEvents, 3);

    let flushSettled = false;
    const pendingFlush = store.flush().then(() => { flushSettled = true; });

    if (failureMode === 'error') {
      worker.emit('error', new Error('controlled worker failure'));
      // A real Worker may emit exit after error; it must not account the same
      // in-flight and queued events a second time.
      worker.emit('exit', 1);
    } else {
      worker.emit('exit', 17);
    }

    await pendingFlush;
    assert.equal(flushSettled, true);
    assert.equal(store.stats.workerAvailable, false);
    assert.equal(store.stats.queuedEvents, 0);
    assert.equal(store.stats.failedEvents, 3);
    assert.equal(store.stats.acceptedEvents, 0);
    assert.equal(store.recordEvent(makeWorkerTestEvent(4)), false);
    assert.equal(store.stats.droppedEvents, 1);

    await store.close();
    assert.equal(worker.terminated, true);
    assert.equal(store.stats.failedEvents, 3, 'failure accounting must not be repeated during close');
  });
}

test('trace worker batch write-error is distinct from worker termination and permits subsequent batches', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-worker-write-error-'));
  const dbPath = path.join(dataDir, 'traces.db');
  const worker = new ControlledTraceWorker();
  const store = createTraceStore({ dbPath, workerFactory: () => worker });
  t.after(async () => {
    await store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  assert.equal(store.recordEvent(makeWorkerTestEvent(1)), true);
  const firstFlush = store.flush();
  worker.emit('message', { type: 'write-error', id: 1, count: 1, message: 'controlled batch failure' });
  await firstFlush;

  assert.equal(store.stats.failedEvents, 1);
  assert.equal(store.stats.workerAvailable, true);
  assert.equal(store.stats.queuedEvents, 0);

  assert.equal(store.recordEvent(makeWorkerTestEvent(2)), true);
  const secondFlush = store.flush();
  worker.emit('message', { type: 'written', id: 2, count: 1 });
  await secondFlush;
  assert.equal(store.stats.acceptedEvents, 1);
  assert.equal(store.stats.failedEvents, 1);
  assert.equal(store.stats.workerAvailable, true);

  await store.close();
  assert.equal(worker.terminated, false);
});
