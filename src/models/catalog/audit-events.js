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
  if (Array.isArray(value)) {
    const len = Math.min(value.length, 100);
    return Array.from({ length: len }, (_, idx) => (idx in value ? sanitise(value[idx], '', depth + 1) : null));
  }
  if (typeof value !== 'object') return String(value).slice(0, 200);
  return Object.fromEntries(Object.entries(value).slice(0, 100).map(([k, v]) => [k, sanitise(v, k, depth + 1)]));
}

function stableJson(value) {
  if (Array.isArray(value)) {
    return '[' + Array.from({ length: value.length }, (_, idx) => (idx in value ? stableJson(value[idx]) : 'null')).join(',') + ']';
  }
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + stableJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

const VALID_OUTCOMES = new Set(['success', 'denied', 'failure']);
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

function parseValidatedTimestamp(raw, label, { endOfDayIfDateOnly = false } = {}) {
  const text = String(raw ?? '').trim();
  if (!text || !ISO_TIMESTAMP_RE.test(text)) {
    throw new RangeError(`Invalid ${label} timestamp: "${raw}". Expected ISO-8601 date or timestamp.`);
  }
  const normalizedInput = /^\d{4}-\d{2}-\d{2}$/.test(text)
    ? `${text}${endOfDayIfDateOnly ? 'T23:59:59.999Z' : 'T00:00:00.000Z'}`
    : text.replace(' ', 'T');
  const ms = Date.parse(normalizedInput);
  if (!Number.isFinite(ms)) {
    throw new RangeError(`Invalid ${label} timestamp: "${raw}".`);
  }
  return { iso: new Date(ms).toISOString(), ms };
}

function buildActionLikePattern(rawPattern) {
  const escaped = rawPattern.replace(/[\\_%]/g, '\\$&');
  return escaped.replace(/\*/g, '%');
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

  const selectHeadStmt = db.prepare(
    'SELECT id, event_hash AS hash FROM catalog_audit_events ORDER BY id DESC LIMIT 1'
  );
  const insertEventStmt = db.prepare(`
    INSERT INTO catalog_audit_events
      (id, event_version, actor_id, actor, auth_method, action, target_type, target_id,
       outcome, reason_code, request_id, source_ip, user_agent, details_json,
       occurred_at, previous_hash, event_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const selectChunkEventsStmt = db.prepare(`
    SELECT id, event_version, actor_id, actor, auth_method, action, target_type,
      target_id, outcome, reason_code, request_id, source_ip, user_agent,
      details_json, occurred_at, previous_hash, event_hash
    FROM catalog_audit_events WHERE id > ? ORDER BY id ASC LIMIT ?
  `);

  function record(event = {}, options = undefined) {
    if (event.outcome !== undefined && event.outcome !== null && !VALID_OUTCOMES.has(event.outcome)) {
      throw new RangeError(
        `Invalid Catalog audit outcome "${event.outcome}". Expected one of: success, denied, failure.`
      );
    }
    const validatedOutcome = event.outcome === undefined || event.outcome === null ? 'success' : event.outcome;
    const occurredAt = event.occurredAt !== undefined && event.occurredAt !== null && String(event.occurredAt).trim() !== ''
      ? parseValidatedTimestamp(event.occurredAt, 'occurredAt').iso
      : new Date().toISOString();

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
      const head = timed('auditChainHeadLookupMs', () => selectHeadStmt.get());
      const nextId = head ? Number(head.id) + 1 : 1;
      const previousHash = String(head?.hash || '0'.repeat(64));
      const payload = {
        id: nextId,
        eventVersion: 2,
        actorId: String(event.actorId || context.actorId || ''),
        actor: redactString(event.actor || 'unknown', 160),
        authMethod: redactString(event.authMethod || context.authMethod || 'unknown', 40),
        action: redactString(event.action || 'catalog.unknown', 160),
        targetType: redactString(event.targetType || '', 80),
        targetId: redactString(event.targetId || '', 160),
        outcome: validatedOutcome,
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
      timed('auditEventInsertMs', () => insertEventStmt.run(
        nextId, payload.eventVersion, payload.actorId, payload.actor, payload.authMethod,
        payload.action, payload.targetType, payload.targetId, payload.outcome,
        payload.reasonCode, payload.requestId, payload.sourceIp, payload.userAgent,
        JSON.stringify(details), occurredAt, previousHash, eventHash
      ));
      return { id: nextId, eventHash };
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
    let hasNumericCursor = false;
    if (cursor !== null && cursor !== '') {
      const numericCursor = Number(cursor);
      if (!Number.isSafeInteger(numericCursor) || numericCursor <= 0) throw new Error('Invalid audit cursor.');
      clauses.push('id < ?'); params.push(numericCursor);
      hasNumericCursor = true;
    }
    if (actor) { clauses.push('actor LIKE ?'); params.push('%' + String(actor).slice(0, 100) + '%'); }
    if (action) {
      const cleanAction = String(action).trim().slice(0, 160);
      if (cleanAction.includes('*')) {
        clauses.push("action LIKE ? ESCAPE '\\'");
        params.push(buildActionLikePattern(cleanAction));
      } else {
        clauses.push('action = ?');
        params.push(cleanAction);
      }
    }
    if (outcome) {
      if (!VALID_OUTCOMES.has(outcome)) throw new Error('Invalid audit outcome filter.');
      clauses.push('outcome = ?'); params.push(outcome);
    }
    let fromParsed = null;
    let toParsed = null;
    if (from) {
      fromParsed = parseValidatedTimestamp(from, 'from', { endOfDayIfDateOnly: false });
      clauses.push('occurred_at >= ?');
      params.push(fromParsed.iso);
    }
    if (to) {
      toParsed = parseValidatedTimestamp(to, 'to', { endOfDayIfDateOnly: true });
      clauses.push('occurred_at <= ?');
      params.push(toParsed.iso);
    }
    if (fromParsed && toParsed && fromParsed.ms > toParsed.ms) {
      throw new RangeError('Invalid audit time range: "from" timestamp must not be after "to" timestamp.');
    }
    const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
    const orderBy = (fromParsed || toParsed) && !hasNumericCursor && !actor && !action
      ? 'ORDER BY occurred_at DESC, id DESC'
      : 'ORDER BY id DESC';
    const rows = db.prepare(`
      SELECT id, event_version AS eventVersion, actor_id AS actorId, actor,
        auth_method AS authMethod, action, target_type AS targetType, target_id AS targetId,
        outcome, reason_code AS reasonCode, request_id AS requestId, source_ip AS sourceIp,
        user_agent AS userAgent, details_json AS detailsJson, occurred_at AS occurredAt,
        previous_hash AS previousHash, event_hash AS eventHash
      FROM catalog_audit_events ${where} ${orderBy} LIMIT ?
    `).all(...params, size + 1);
    const hasMore = rows.length > size;
    const events = rows.slice(0, size).map((row) => {
      let details = {};
      let detailsMalformed = false;
      let rawDetails = undefined;
      try {
        details = JSON.parse(row.detailsJson || '{}');
      } catch {
        details = null;
        detailsMalformed = true;
        rawDetails = redactString(row.detailsJson, 2000);
      }
      const { detailsJson, ...rest } = row;
      return {
        ...rest,
        id: Number(row.id),
        details,
        ...(detailsMalformed ? { detailsMalformed: true, rawDetails } : {}),
      };
    });
    return { events, nextCursor: hasMore ? String(events[events.length - 1].id) : null };
  }

  function verify({ chunkSize = 1000 } = {}) {
    const batchSize = Math.max(1, Math.min(5000, Number(chunkSize) || 1000));
    let previousHash = '0'.repeat(64);
    let lastId = 0;
    let eventCount = 0;

    while (true) {
      const rows = selectChunkEventsStmt.all(lastId, batchSize);
      if (rows.length === 0) break;
      for (const row of rows) {
        const version = Number(row.event_version);
        if (version !== 1 && version !== 2) {
          return { valid: false, eventId: Number(row.id), reason: 'unsupported-event-version' };
        }
        let details;
        try {
          details = JSON.parse(row.details_json || '{}');
        } catch {
          return { valid: false, eventId: Number(row.id), reason: 'invalid-details-json' };
        }
        const payload = {
          ...(version === 2 ? { id: Number(row.id) } : {}),
          eventVersion: version,
          actorId: row.actor_id,
          actor: row.actor,
          authMethod: row.auth_method,
          action: row.action,
          targetType: row.target_type,
          targetId: row.target_id,
          outcome: row.outcome,
          reasonCode: row.reason_code,
          requestId: row.request_id,
          sourceIp: row.source_ip,
          userAgent: row.user_agent,
          details,
          occurredAt: row.occurred_at,
          previousHash,
        };
        const expected = crypto.createHash('sha256').update(previousHash + stableJson(payload)).digest('hex');
        if (row.previous_hash !== previousHash || row.event_hash !== expected) {
          return { valid: false, eventId: Number(row.id), reason: 'hash-chain-mismatch' };
        }
        previousHash = row.event_hash;
        lastId = Number(row.id);
        eventCount += 1;
      }
      if (rows.length < batchSize) break;
    }
    return { valid: true, eventCount, headHash: previousHash };
  }

  function withContext(context, callback) {
    return contextStore.run({
      actorId: String(context?.actorId || ''),
      requestId: String(context?.requestId || ''),
      sourceIp: String(context?.sourceIp || ''),
      userAgent: String(context?.userAgent || ''),
      authMethod: String(context?.authMethod || 'catalog-session'),
    }, callback);
  }

  return { record, list, verify, withContext };
}
