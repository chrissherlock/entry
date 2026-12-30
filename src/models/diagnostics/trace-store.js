import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from '../shared/migrations.js';

const DEFAULT_MAX_TRACES = 10_000;
const DEFAULT_RETENTION_DAYS = 30;
const DEFAULT_MAX_EVENTS_PER_TRACE = 250;
const DEFAULT_MAX_QUEUED_EVENTS = 5_000;

export function createTraceStore({
  dbPath = ':memory:',
  maxTraces = DEFAULT_MAX_TRACES,
  retentionDays = DEFAULT_RETENTION_DAYS,
  maxEventsPerTrace = DEFAULT_MAX_EVENTS_PER_TRACE,
  maxQueuedEvents = DEFAULT_MAX_QUEUED_EVENTS,
  database = null,
  workerFactory = (url, options) => new Worker(url, options),
} = {}) {
  for (const [name, value] of Object.entries({ maxTraces, retentionDays, maxEventsPerTrace, maxQueuedEvents })) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new RangeError(`${name} must be a positive whole number.`);
    }
  }
  const ownsDatabase = !database;
  if (dbPath !== ':memory:' && ownsDatabase) {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = database || new DatabaseSync(dbPath);
  if (dbPath !== ':memory:' && ownsDatabase) {
    try { fs.chmodSync(dbPath, 0o600); } catch { /* retain platform defaults if chmod is unsupported */ }
  }
  db.exec('PRAGMA busy_timeout = 250;');
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');

  try {
    runMigrations(db, {
      dbName: 'request-traces',
      dbPath,
      minSupported: 1,
      migrations: [{
        version: 1,
        name: 'durable_request_trace_store',
        up: (connection) => {
          connection.exec(`
            CREATE TABLE traces (
              trace_id TEXT PRIMARY KEY,
              request_id TEXT,
              started_at TEXT NOT NULL,
              completed_at TEXT,
              tenant_slug TEXT,
              database_id TEXT,
              ledger_id TEXT,
              module TEXT,
              event_count INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX idx_traces_started_at ON traces(started_at DESC);
            CREATE INDEX idx_traces_tenant_started ON traces(tenant_slug, started_at DESC);
            CREATE INDEX idx_traces_request_id ON traces(request_id);
            CREATE INDEX idx_traces_ledger_id ON traces(ledger_id);
            CREATE INDEX idx_traces_module ON traces(module);
            CREATE TABLE trace_events (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              trace_id TEXT NOT NULL REFERENCES traces(trace_id) ON DELETE CASCADE,
              sequence INTEGER NOT NULL,
              occurred_at TEXT NOT NULL,
              event TEXT NOT NULL,
              level TEXT NOT NULL,
              event_json TEXT NOT NULL
            );
            CREATE INDEX idx_trace_events_trace_sequence ON trace_events(trace_id, sequence, id);
          `);
        },
      }, {
        version: 2,
        name: 'persist_actor_and_duty_trace_context',
        up: (connection) => {
          connection.exec(`
            ALTER TABLE traces ADD COLUMN actor_id TEXT;
            ALTER TABLE traces ADD COLUMN duty TEXT;
          `);
        },
      }, {
        version: 3,
        name: 'index_upstream_trace_correlation',
        up: (connection) => {
          connection.exec(`
            CREATE INDEX idx_trace_events_upstream_trace_id
              ON trace_events(json_extract(event_json, '$.upstreamTraceId'));
          `);
        },
      }, {
        version: 4,
        name: 'persist_upstream_trace_id_on_trace_aggregate',
        up: (connection) => {
          connection.exec(`
            ALTER TABLE traces ADD COLUMN upstream_trace_id TEXT;
            UPDATE traces SET upstream_trace_id = (
              SELECT json_extract(event_json, '$.upstreamTraceId')
              FROM trace_events
              WHERE trace_events.trace_id = traces.trace_id
                AND json_extract(event_json, '$.upstreamTraceId') IS NOT NULL
              ORDER BY id ASC LIMIT 1
            );
            CREATE INDEX idx_traces_upstream_trace_id
              ON traces(upstream_trace_id) WHERE upstream_trace_id IS NOT NULL;
          `);
        },
      }],
    });
  } catch (error) {
    if (ownsDatabase) {
      try { db.close(); } catch { /* ignore cleanup errors */ }
    }
    throw error;
  }

  const insertTrace = db.prepare(`
    INSERT INTO traces (
      trace_id, request_id, started_at, completed_at, tenant_slug,
      database_id, ledger_id, module, event_count, actor_id, duty, upstream_trace_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    ON CONFLICT(trace_id) DO UPDATE SET
      request_id = COALESCE(excluded.request_id, traces.request_id),
      completed_at = COALESCE(excluded.completed_at, traces.completed_at),
      tenant_slug = COALESCE(excluded.tenant_slug, traces.tenant_slug),
      database_id = COALESCE(excluded.database_id, traces.database_id),
      ledger_id = COALESCE(excluded.ledger_id, traces.ledger_id),
      module = COALESCE(excluded.module, traces.module),
      actor_id = COALESCE(excluded.actor_id, traces.actor_id),
      duty = COALESCE(excluded.duty, traces.duty),
      upstream_trace_id = COALESCE(excluded.upstream_trace_id, traces.upstream_trace_id),
      event_count = traces.event_count + 1
  `);
  const insertEvent = db.prepare(`
    INSERT INTO trace_events (trace_id, sequence, occurred_at, event, level, event_json)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const trimEvents = db.prepare(`
    DELETE FROM trace_events WHERE trace_id = ? AND id NOT IN (
      SELECT id FROM trace_events WHERE trace_id = ? ORDER BY id DESC LIMIT ?
    )
  `);
  const updateEventCount = db.prepare('UPDATE traces SET event_count = (SELECT COUNT(*) FROM trace_events WHERE trace_id = ?) WHERE trace_id = ?');

  let writesSincePrune = 0;
  let closed = false;
  let closePromise = null;
  const asynchronousWriter = dbPath !== ':memory:';
  const queueLimit = maxQueuedEvents;
  const queue = [];
  const flushWaiters = [];
  let inFlight = false;
  let inFlightCount = 0;
  let nextMessageId = 1;
  let workerFailed = false;
  let closing = false;
  let closeResolve = null;
  let closeSent = false;
  let acceptedEvents = 0;
  let droppedEvents = 0;
  let failedEvents = 0;
  let worker = null;

  function settleFlushWaiters() {
    if (queue.length || inFlightCount) return;
    if (!closing) worker?.unref?.();
    for (const resolve of flushWaiters.splice(0)) resolve();
  }

  function dispatchNext() {
    if (!asynchronousWriter || workerFailed || inFlight) return;
    if (queue.length) {
      const batch = queue.splice(0, 100);
      inFlight = true;
      inFlightCount = batch.length;
      try {
        worker.postMessage({ type: 'batch', id: batch[0].id, events: batch.map((entry) => entry.event) });
      } catch {
        inFlight = false;
        failedEvents += batch.length;
        inFlightCount = 0;
        workerFailed = true;
        queue.length = 0;
        settleFlushWaiters();
      }
      return;
    }
    settleFlushWaiters();
    if (closing && closeResolve && !closeSent) {
      closeSent = true;
      try {
        worker.postMessage({ type: 'close' });
      } catch {
        workerFailed = true;
        const resolve = closeResolve;
        closeResolve = null;
        resolve();
      }
    }
  }

  // Complete startup pruning before the worker opens its independent SQLite connection.
  prune();

  if (asynchronousWriter) {
    worker = workerFactory(new URL('./trace-store-worker.js', import.meta.url), {
      workerData: {
        dbPath: path.resolve(dbPath),
        maxTraces,
        retentionDays,
        maxEventsPerTrace,
      },
    });
    if (!worker || typeof worker.on !== 'function' || typeof worker.postMessage !== 'function') {
      throw new TypeError('workerFactory must return a Worker-compatible instance.');
    }
    worker.on('message', (message) => {
      if (message.type === 'written' || message.type === 'write-error') {
        inFlight = false;
        inFlightCount = 0;
        if (message.type === 'written') acceptedEvents += Number(message.count) || 0;
        else failedEvents += Number(message.count) || 0;
        dispatchNext();
      } else if (message.type === 'closed') {
        // The worker exits after closing its database connection.
      }
    });
    worker.on('error', () => {
      workerFailed = true;
      inFlight = false;
      failedEvents += queue.length + inFlightCount;
      inFlightCount = 0;
      queue.length = 0;
      settleFlushWaiters();
      if (closeResolve) {
        const resolve = closeResolve;
        closeResolve = null;
        resolve();
      }
    });
    // Do not keep otherwise-idle processes alive solely for optional diagnostics.
    // flush() and close() take a temporary reference while callers await durability.
    worker.unref();
    worker.on('exit', () => {
      if (!closing && !workerFailed) {
        workerFailed = true;
        failedEvents += queue.length + inFlightCount;
        queue.length = 0;
        inFlight = false;
        inFlightCount = 0;
      }
      settleFlushWaiters();
      if (closeResolve) {
        const resolve = closeResolve;
        closeResolve = null;
        resolve();
      }
    });
  }

  function recordEvent(event) {
    if (closed || !event?.traceId || !event?.event) return false;
    if (asynchronousWriter) {
      if (workerFailed || closing || queue.length + inFlightCount >= queueLimit) {
        droppedEvents += 1;
        return false;
      }
      queue.push({ id: nextMessageId++, event });
      dispatchNext();
      return true;
    }

    const context = event.context || {};
    const timestamp = String(event.timestamp || new Date().toISOString());
    const completedAt = event.event === 'http.request.completed' ? timestamp : null;
    const traceId = String(event.traceId);
    const eventLimit = Math.max(1, Number(maxEventsPerTrace) || DEFAULT_MAX_EVENTS_PER_TRACE);
    db.exec('BEGIN IMMEDIATE;');
    try {
      insertTrace.run(
        traceId,
        event.requestId == null ? null : String(event.requestId),
        timestamp,
        completedAt,
        context.tenantSlug == null ? null : String(context.tenantSlug),
        context.databaseId == null ? null : String(context.databaseId),
        context.ledgerId == null ? null : String(context.ledgerId),
        context.module == null ? null : String(context.module),
        context.actorId == null ? null : String(context.actorId),
        context.duty == null ? null : String(context.duty),
        event.upstreamTraceId == null ? null : String(event.upstreamTraceId),
      );
      insertEvent.run(
        traceId,
        Number(event.sequence) || 0,
        timestamp,
        String(event.event).slice(0, 120),
        String(event.level || 'info').slice(0, 16),
        JSON.stringify(event),
      );
      trimEvents.run(traceId, traceId, eventLimit);
      updateEventCount.run(traceId, traceId);
      db.exec('COMMIT;');
    } catch (error) {
      try { db.exec('ROLLBACK;'); } catch { /* preserve original storage error */ }
      throw error;
    }
    writesSincePrune += 1;
    if (writesSincePrune >= 100) {
      prune();
      writesSincePrune = 0;
    }
    return true;
  }

  function prune() {
    const days = Math.max(1, Number(retentionDays) || DEFAULT_RETENTION_DAYS);
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    db.prepare('DELETE FROM traces WHERE started_at < ?').run(cutoff);
    const cap = Math.max(1, Number(maxTraces) || DEFAULT_MAX_TRACES);
    db.prepare(`
      DELETE FROM traces
      WHERE trace_id IN (
        SELECT trace_id FROM traces ORDER BY started_at DESC, trace_id DESC
        LIMIT -1 OFFSET ?
      )
    `).run(cap);
  }

  function search({
    requestId = '',
    traceId = '',
    tenantSlug = '',
    ledgerId = '',
    module = '',
    limit = 50,
  } = {}) {
    const where = [];
    const params = [];
    if (requestId) { where.push('request_id = ?'); params.push(String(requestId)); }
    if (traceId) { where.push('trace_id = ?'); params.push(String(traceId).trim().toLowerCase()); }
    if (tenantSlug) { where.push('tenant_slug = ?'); params.push(String(tenantSlug)); }
    if (ledgerId) { where.push('ledger_id = ?'); params.push(String(ledgerId)); }
    if (module) { where.push('module = ?'); params.push(String(module)); }
    params.push(Math.min(200, Math.max(1, Number(limit) || 50)));
    return db.prepare(`
      SELECT trace_id AS traceId, upstream_trace_id AS upstreamTraceId, request_id AS requestId,
             started_at AS startedAt, completed_at AS completedAt, tenant_slug AS tenantSlug,
             ledger_id AS ledgerId, module, event_count AS eventCount
      FROM traces
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY started_at DESC, trace_id DESC
      LIMIT ?
    `).all(...params).map((row) => ({
      ...row,
      eventCount: Number(row.eventCount),
    }));
  }

  function getTrace(traceId) {
    const row = db.prepare(`
      SELECT trace_id AS traceId, request_id AS requestId, started_at AS startedAt,
             completed_at AS completedAt, tenant_slug AS tenantSlug,
             database_id AS databaseId, ledger_id AS ledgerId, module,
             actor_id AS actorId, duty, upstream_trace_id AS upstreamTraceId
      FROM traces WHERE trace_id = ?
    `).get(String(traceId || '').trim().toLowerCase());
    if (!row) return null;
    const events = db.prepare(`
      SELECT event_json AS eventJson FROM trace_events
      WHERE trace_id = ? ORDER BY id ASC
    `).all(row.traceId).map((item) => {
      try { return JSON.parse(item.eventJson); } catch { return null; }
    }).filter(Boolean);
    return {
      traceId: row.traceId,
      upstreamTraceId: row.upstreamTraceId,
      requestId: row.requestId,
      startedAt: row.startedAt,
      completedAt: row.completedAt,
      context: {
        tenantSlug: row.tenantSlug,
        databaseId: row.databaseId,
        ledgerId: row.ledgerId,
        module: row.module,
        actorId: row.actorId,
        duty: row.duty,
      },
      events,
    };
  }

  function findRelatedTraces(upstreamTraceId, { tenantSlug = '', limit = 20 } = {}) {
    const params = [String(upstreamTraceId || '').trim().toLowerCase()];
    const tenantClause = tenantSlug ? 'AND t.tenant_slug = ?' : '';
    if (tenantSlug) params.push(String(tenantSlug));
    params.push(Math.min(100, Math.max(1, Number(limit) || 20)));
    return db.prepare(`
      SELECT t.trace_id AS traceId, t.upstream_trace_id AS upstreamTraceId,
             t.request_id AS requestId, t.started_at AS startedAt, t.completed_at AS completedAt,
             t.tenant_slug AS tenantSlug, t.ledger_id AS ledgerId,
             t.module, t.event_count AS eventCount
      FROM traces t
      WHERE t.upstream_trace_id = ?
      ${tenantClause}
      ORDER BY t.started_at DESC, t.trace_id DESC
      LIMIT ?
    `).all(...params).map((row) => ({ ...row, eventCount: Number(row.eventCount) }));
  }

  function flush() {
    if (!asynchronousWriter || (!queue.length && !inFlight)) return Promise.resolve();
    worker.ref();
    return new Promise((resolve) => {
      flushWaiters.push(resolve);
      dispatchNext();
    });
  }

  function close() {
    if (closed) return closePromise || Promise.resolve();
    closed = true;
    if (!asynchronousWriter) {
      if (ownsDatabase) {
        try { db.exec('PRAGMA wal_checkpoint(PASSIVE);' ); } catch { /* best effort */ }
        db.close();
      }
      closePromise = Promise.resolve();
      return closePromise;
    }
    closing = true;
    worker.ref();
    closePromise = (async () => {
      await flush();
      if (!workerFailed) {
        await new Promise((resolve) => {
          closeResolve = resolve;
          dispatchNext();
        });
      } else {
        try { await worker.terminate(); } catch { /* best effort */ }
      }
      if (ownsDatabase) {
        try { db.exec('PRAGMA wal_checkpoint(PASSIVE);' ); } catch { /* best effort */ }
        try { db.close(); } catch { /* best effort */ }
      }
    })();
    return closePromise;
  }

  return {
    recordEvent, search, getTrace, findRelatedTraces, prune, flush, close,
    get stats() {
      return {
        queuedEvents: queue.length + inFlightCount,
        acceptedEvents,
        droppedEvents,
        failedEvents,
        workerAvailable: asynchronousWriter ? !workerFailed : true,
      };
    },
    database: db,
    dbPath,
  };
}
