import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { AsyncLocalStorage } from 'node:async_hooks';

const contextStore = new AsyncLocalStorage();
const REDACTED = '[REDACTED]';
const SENSITIVE_KEY = /(secret|password|token|authorization|cookie|connection.?string|private.?key|api[_-]?key|access[_-]?key|signing[_-]?key|hash|^credentials?$|credential(?:secret|value|material|data|blob))/i;
const STRING_LABEL_PATTERN = 'password|secret|token|authorization|cookie|x[_-]?api[_-]?key|api[_-]?key|access[_-]?key|signing[_-]?key|private[_-]?key|connection[_-]?string';
const JSON_LABEL_RE = new RegExp(
  `(["'])(${STRING_LABEL_PATTERN})\\1(\\s*:\\s*)(?:"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|[^\\s,}\\]]+)`,
  'gi'
);
const PLAIN_LABEL_RE = new RegExp(
  `(?<![A-Za-z0-9_.-])(${STRING_LABEL_PATTERN})\\s*[:=]\\s*(?:"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|[^\\s,;}\\]]+)`,
  'gi'
);

function redactString(value, maxLength = 2000) {
  return String(value ?? '').slice(0, maxLength)
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/\bcatinv_\d+_[A-Za-z0-9_-]{20,}\b/g, REDACTED)
    .replace(/\bent_[A-Za-z0-9-]+_[A-Za-z0-9_-]{20,}\b/g, REDACTED)
    .replace(JSON_LABEL_RE, '$1$2$1$3"[REDACTED]"')
    .replace(PLAIN_LABEL_RE, '$1=[REDACTED]');
}

function sanitise(value, key = '', depth = 0) {
  if (SENSITIVE_KEY.test(key)) return REDACTED;
  if (depth > 8) return '[TRUNCATED]';
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'number') return value ?? null;
  if (typeof value === 'string') return redactString(value, 2000);
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => sanitise(item, '', depth + 1));
  if (typeof value !== 'object') return String(value).slice(0, 200);
  return Object.fromEntries(Object.entries(value).slice(0, 100).map(([k, v]) => [k, sanitise(v, k, depth + 1)]));
}

function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + stableJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function createCatalogAuditEvents(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS catalog_audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_version INTEGER NOT NULL DEFAULT 1,
      actor_id TEXT NOT NULL DEFAULT '',
      actor TEXT NOT NULL,
      auth_method TEXT NOT NULL DEFAULT 'unknown',
      action TEXT NOT NULL,
      target_type TEXT NOT NULL DEFAULT '',
      target_id TEXT NOT NULL DEFAULT '',
      outcome TEXT NOT NULL CHECK (outcome IN ('success', 'denied', 'failure')),
      reason_code TEXT NOT NULL DEFAULT '',
      request_id TEXT NOT NULL DEFAULT '',
      source_ip TEXT NOT NULL DEFAULT '',
      user_agent TEXT NOT NULL DEFAULT '',
      details_json TEXT NOT NULL DEFAULT '{}',
      occurred_at TEXT NOT NULL,
      previous_hash TEXT NOT NULL,
      event_hash TEXT NOT NULL UNIQUE
    );
    CREATE INDEX IF NOT EXISTS idx_catalog_audit_events_occurred
      ON catalog_audit_events(occurred_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_catalog_audit_events_actor
      ON catalog_audit_events(actor, id DESC);
    CREATE INDEX IF NOT EXISTS idx_catalog_audit_events_action
      ON catalog_audit_events(action, id DESC);
    CREATE TRIGGER IF NOT EXISTS catalog_audit_events_no_update
      BEFORE UPDATE ON catalog_audit_events
      BEGIN SELECT RAISE(ABORT, 'catalog audit events are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS catalog_audit_events_no_delete
      BEFORE DELETE ON catalog_audit_events
      BEGIN SELECT RAISE(ABORT, 'catalog audit events are append-only'); END;
  `);

  const selectHeadHashStmt = db.prepare(
    'SELECT event_hash AS hash FROM catalog_audit_events ORDER BY id DESC LIMIT 1'
  );
  const insertEventStmt = db.prepare(`
    INSERT INTO catalog_audit_events
      (event_version, actor_id, actor, auth_method, action, target_type, target_id,
       outcome, reason_code, request_id, source_ip, user_agent, details_json,
       occurred_at, previous_hash, event_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const selectAllEventsStmt = db.prepare(`
    SELECT id, event_version, actor_id, actor, auth_method, action, target_type,
      target_id, outcome, reason_code, request_id, source_ip, user_agent,
      details_json, occurred_at, previous_hash, event_hash
    FROM catalog_audit_events ORDER BY id ASC
  `);

  function record(event = {}, options = undefined) {
    const context = contextStore.getStore() || {};
    const details = sanitise(event.details || {});
    const onTiming = typeof options?.onTiming === 'function' ? options.onTiming : null;
    const timed = (name, operation) => {
      if (!onTiming) return operation();
      const started = performance.now();
      try { return operation(); }
      finally { onTiming(name, Number((performance.now() - started).toFixed(3))); }
    };
    const write = () => {
      const previousHash = timed('auditChainHeadLookupMs', () => String(
        selectHeadHashStmt.get()?.hash || '0'.repeat(64)
      ));
      const occurredAt = String(event.occurredAt || new Date().toISOString());
      const payload = {
        eventVersion: 1,
        actorId: String(event.actorId || ''),
        actor: redactString(event.actor || 'unknown', 160),
        authMethod: redactString(event.authMethod || context.authMethod || 'unknown', 40),
        action: redactString(event.action || 'catalog.unknown', 160),
        targetType: redactString(event.targetType || '', 80),
        targetId: redactString(event.targetId || '', 160),
        outcome: ['success', 'denied', 'failure'].includes(event.outcome) ? event.outcome : 'success',
        reasonCode: redactString(event.reasonCode || '', 120),
        requestId: redactString(event.requestId || context.requestId || '', 160),
        sourceIp: redactString(event.sourceIp || context.sourceIp || '', 80),
        userAgent: redactString(event.userAgent || context.userAgent || '', 500),
        details,
        occurredAt,
        previousHash,
      };
      const eventHash = timed('auditPayloadAndHashMs', () =>
        crypto.createHash('sha256').update(previousHash + stableJson(payload)).digest('hex'));
      const result = timed('auditEventInsertMs', () => insertEventStmt.run(
        payload.eventVersion, payload.actorId, payload.actor, payload.authMethod,
        payload.action, payload.targetType, payload.targetId, payload.outcome,
        payload.reasonCode, payload.requestId, payload.sourceIp, payload.userAgent,
        JSON.stringify(details), occurredAt, previousHash, eventHash
      ));
      return { id: Number(result.lastInsertRowid), eventHash };
    };
    if (db.isTransaction) return write();
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = write();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function list({ cursor = null, limit = 100, actor = '', action = '', outcome = '', from = '', to = '' } = {}) {
    const size = Math.max(1, Math.min(500, Number(limit) || 100));
    const clauses = [];
    const params = [];
    if (cursor !== null && cursor !== '') {
      const numericCursor = Number(cursor);
      if (!Number.isSafeInteger(numericCursor) || numericCursor <= 0) throw new Error('Invalid audit cursor.');
      clauses.push('id < ?'); params.push(numericCursor);
    }
    if (actor) { clauses.push('actor LIKE ?'); params.push('%' + String(actor).slice(0, 100) + '%'); }
    if (action) { clauses.push('action = ?'); params.push(String(action).slice(0, 160)); }
    if (outcome) {
      if (!['success', 'denied', 'failure'].includes(outcome)) throw new Error('Invalid audit outcome filter.');
      clauses.push('outcome = ?'); params.push(outcome);
    }
    if (from) { clauses.push('occurred_at >= ?'); params.push(String(from)); }
    if (to) { clauses.push('occurred_at <= ?'); params.push(String(to)); }
    const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
    const rows = db.prepare(`
      SELECT id, event_version AS eventVersion, actor_id AS actorId, actor,
        auth_method AS authMethod, action, target_type AS targetType, target_id AS targetId,
        outcome, reason_code AS reasonCode, request_id AS requestId, source_ip AS sourceIp,
        user_agent AS userAgent, details_json AS detailsJson, occurred_at AS occurredAt,
        previous_hash AS previousHash, event_hash AS eventHash
      FROM catalog_audit_events ${where} ORDER BY id DESC LIMIT ?
    `).all(...params, size + 1);
    const hasMore = rows.length > size;
    const events = rows.slice(0, size).map((row) => {
      let details = {};
      try { details = JSON.parse(row.detailsJson || '{}'); } catch { /* corrupted legacy payload */ }
      const { detailsJson, ...rest } = row;
      return { ...rest, id: Number(row.id), details };
    });
    return { events, nextCursor: hasMore ? String(events[events.length - 1].id) : null };
  }

  function verify() {
    const rows = selectAllEventsStmt.all();
    let previousHash = '0'.repeat(64);
    for (const row of rows) {
      let details;
      try { details = JSON.parse(row.details_json || '{}'); } catch { return { valid: false, eventId: Number(row.id), reason: 'invalid-details-json' }; }
      const payload = {
        eventVersion: Number(row.event_version), actorId: row.actor_id, actor: row.actor,
        authMethod: row.auth_method, action: row.action, targetType: row.target_type,
        targetId: row.target_id, outcome: row.outcome, reasonCode: row.reason_code,
        requestId: row.request_id, sourceIp: row.source_ip, userAgent: row.user_agent,
        details, occurredAt: row.occurred_at, previousHash,
      };
      const expected = crypto.createHash('sha256').update(previousHash + stableJson(payload)).digest('hex');
      if (row.previous_hash !== previousHash || row.event_hash !== expected) {
        return { valid: false, eventId: Number(row.id), reason: 'hash-chain-mismatch' };
      }
      previousHash = row.event_hash;
    }
    return { valid: true, eventCount: rows.length, headHash: previousHash };
  }

  function withContext(context, callback) {
    return contextStore.run({
      requestId: String(context?.requestId || ''),
      sourceIp: String(context?.sourceIp || ''),
      userAgent: String(context?.userAgent || ''),
      authMethod: String(context?.authMethod || 'catalog-session'),
    }, callback);
  }

  return { record, list, verify, withContext };
}
