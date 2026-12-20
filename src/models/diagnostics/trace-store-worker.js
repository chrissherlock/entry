import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(workerData.dbPath);
db.exec('PRAGMA busy_timeout = 100;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');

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

function prune() {
  const days = Math.max(1, Number(workerData.retentionDays) || 30);
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  db.prepare('DELETE FROM traces WHERE started_at < ?').run(cutoff);
  const cap = Math.max(1, Number(workerData.maxTraces) || 10_000);
  db.prepare(`
    DELETE FROM traces
    WHERE trace_id IN (
      SELECT trace_id FROM traces ORDER BY started_at DESC, trace_id DESC
      LIMIT -1 OFFSET ?
    )
  `).run(cap);
}

let writesSincePrune = 0;
parentPort.on('message', (message) => {
  if (message.type === 'batch') {
    const events = Array.isArray(message.events) ? message.events : [];
    try {
      db.exec('BEGIN IMMEDIATE;');
      try {
        const affectedTraces = new Map();
        for (const event of events) {
          const context = event.context || {};
          const timestamp = String(event.timestamp || new Date().toISOString());
          const completedAt = event.event === 'http.request.completed' ? timestamp : null;
          const traceId = String(event.traceId);
          const eventLimit = Math.max(1, Number(workerData.maxEventsPerTrace) || 250);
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
          affectedTraces.set(traceId, eventLimit);
        }
        // The batch is one SQLite transaction, so readers cannot observe intermediate
        // over-cap rows or counts; reconcile once per trace after all inserts.
        for (const [traceId, eventLimit] of affectedTraces) {
          trimEvents.run(traceId, traceId, eventLimit);
          updateEventCount.run(traceId, traceId);
        }
        db.exec('COMMIT;');
      } catch (error) {
        try { db.exec('ROLLBACK;'); } catch { /* preserve original error */ }
        throw error;
      }
      writesSincePrune += events.length;
      if (writesSincePrune >= 100) {
        try { prune(); } catch { /* retention cleanup must not discard committed trace writes */ }
        writesSincePrune = 0;
      }
      parentPort.postMessage({ type: 'written', id: message.id, count: events.length });
    } catch (error) {
      parentPort.postMessage({ type: 'write-error', id: message.id, count: events.length, message: error.message });
    }
    return;
  }
  if (message.type === 'close') {
    try {
      db.exec('PRAGMA wal_checkpoint(PASSIVE);');
    } catch { /* best effort */ }
    db.close();
    parentPort.postMessage({ type: 'closed' });
    parentPort.close();
  }
});