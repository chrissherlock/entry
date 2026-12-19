/**
 * Shared Resilient Transactional Outbox Dispatcher (`packages/shared-outbox/index.js`).
 *
 * Addresses Issues #80 (Entry.Stock outbox dispatcher) and #94 (backoff, attempt caps,
 * dead-lettering, safe JSON parsing, X-Module-Guid, and HMAC producer auth across satellites).
 */

import crypto from 'node:crypto';
import { utcNowIso, withTransaction } from '../../src/models/ledger/db.js';
import { signModuleDispatchHeader } from '../shared-config/index.js';
import { getCurrentTraceContext, recordCurrentTraceEvent, runWithCurrentTraceSpan, runWithTraceContext } from '../../src/middleware/request-tracing.js';

const PERMANENT_REJECTION_CODES = new Set([
  'CONTROL_ACCOUNT_OWNER_MISMATCH',
  'CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN',
  'CONTROL_ACCOUNT_REVERSAL_FORBIDDEN',
  'UNMAPPED_EVENT_TYPE',
  'PERIOD_LOCKED',
  'ARBITRARY_POSTING_LINES_FORBIDDEN',
  'UNTRUSTED_EVENT_PRODUCER',
  'UNSUPPORTED_EVENT_VERSION',
]);

function isPermanentRejection(httpStatus, code, details, additionalCodes = []) {
  if (details?.nonRetryable) return true;
  if (code && (PERMANENT_REJECTION_CODES.has(String(code)) || additionalCodes.includes(String(code)))) return true;
  if ([400, 403, 404, 422, 423].includes(Number(httpStatus))) return true;
  return false;
}

function getTableColumns(db, tableName) {
  try {
    return new Set(db.prepare(`PRAGMA table_info(${tableName})`).all().map((c) => c.name));
  } catch {
    return new Set();
  }
}

function ensureLeaseColumns(db, tableName, leaseTokenColumn, leaseExpiresAtColumn) {
  for (const name of [tableName, leaseTokenColumn, leaseExpiresAtColumn]) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(name || ''))) throw new Error('Valid outbox table and lease column names are required.');
  }
  let columns = getTableColumns(db, tableName);
  for (const name of [leaseTokenColumn, leaseExpiresAtColumn]) {
    if (!columns.has(name)) {
      try { db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${name} TEXT`); }
      catch (error) { if (!/duplicate column name/i.test(String(error?.message || error))) throw error; }
      columns = getTableColumns(db, tableName);
      if (!columns.has(name)) throw new Error(`Unable to add ${name} to ${tableName}.`);
    }
  }
  return columns;
}

/**
 * Dispatches pending/retryable outbox rows from any satellite outbox table
 * to Entry.Books (`POST /api/v1/ledger-events`) with:
 * - Exponential backoff (`next_retry_at` when column exists)
 * - Max attempt cap (`maxAttempts`) transitioning exhausted rows to `dead_letter`
 * - Immediate `dead_letter` on permanent 4xx rejections or malformed JSON payloads
 * - `X-Module-Guid` and HMAC `X-Entry-Module-Auth` producer authentication
 */
async function dispatchSharedOutboxInContext(
  db,
  {
    tableName,
    sourceSystem,
    requestPrefix = 'req_out',
    erpBooksBaseUrl,
    authHeaders = {},
    moduleGuid = null,
    fetchImpl = globalThis.fetch,
    limit = 25,
    ledgerId = null,
    maxAttempts = 5,
    leaseTtlSeconds = 120,
    nowProvider = () => new Date(),
    onPosted = null,
    onDeadLetter = null,
    leaseTokenColumn,
    leaseExpiresAtColumn,
    permanentRejectionCodes = [],
  } = {}
) {
  if (!erpBooksBaseUrl) {
    throw new Error(`erpBooksBaseUrl is required to dispatch ${sourceSystem} outbox events.`);
  }
  const cols = ensureLeaseColumns(db, tableName, leaseTokenColumn || '${leaseTokenColumn || 'lease_token'}', leaseExpiresAtColumn || '${leaseExpiresAtColumn || 'lease_expires_at'}');
  const hasNextRetry = cols.has('next_retry_at');
  const hasEntityId = cols.has('entity_id');
  const hasLedgerId = cols.has('ledger_id');
  const hasExternalRef = cols.has('external_ref');
  const hasDescription = cols.has('description');
  const hasRequestId = cols.has('request_id');
  const hasJournalEntryId = cols.has('journal_entry_id');
  const hasPostedAt = cols.has('posted_at');
  const hasLastError = cols.has('last_error');
  const hasAttempts = cols.has('attempts');

  const nowValue = nowProvider();
  const nowIso = (nowValue instanceof Date ? nowValue : new Date(nowValue)).toISOString();
  const leaseExpiresAt = new Date(Date.parse(nowIso) + Math.max(5, Number(leaseTtlSeconds || 120)) * 1000).toISOString();
  const traceContext = getCurrentTraceContext();
  const maxRows = Math.min(100, Math.max(1, Number(limit || 25)));
  const requestedLedgerId = ledgerId === null || ledgerId === undefined ? null : Number(ledgerId);
  const filterLedger = hasLedgerId && Number.isSafeInteger(requestedLedgerId) && requestedLedgerId > 0;
  const retryClause = hasNextRetry ? "status IN ('pending', 'failed') AND (next_retry_at IS NULL OR next_retry_at <= ?)" : "status IN ('pending', 'failed')";
  const whereRetry = retryClause + (filterLedger ? ' AND ledger_id = ?' : '');
  const claimed = withTransaction(db, () => {
    const candidates = db.prepare(`SELECT * FROM ${tableName} WHERE ${whereRetry} AND (${leaseTokenColumn || 'lease_token'} IS NULL OR ${leaseExpiresAtColumn || 'lease_expires_at'} IS NULL OR ${leaseExpiresAtColumn || 'lease_expires_at'} <= ?) ORDER BY id ASC LIMIT ?`).all(
      ...(hasNextRetry ? [nowIso] : []), ...(filterLedger ? [requestedLedgerId] : []), nowIso, maxRows);
    const owned = [];
    const claimStmt = db.prepare(`UPDATE ${tableName} SET ${leaseTokenColumn || 'lease_token'} = ?, ${leaseExpiresAtColumn || 'lease_expires_at'} = ? WHERE id = ? AND ${whereRetry} AND (${leaseTokenColumn || 'lease_token'} IS NULL OR ${leaseExpiresAtColumn || 'lease_expires_at'} IS NULL OR ${leaseExpiresAtColumn || 'lease_expires_at'} <= ?)`);
    for (const row of candidates) {
      const token = crypto.randomUUID();
      const params = [token, leaseExpiresAt, row.id, ...(hasNextRetry ? [nowIso] : []), ...(filterLedger ? [requestedLedgerId] : []), nowIso];
      if (Number(claimStmt.run(...params).changes || 0) === 1) owned.push({ ...row, _leaseToken: token });
    }
    return owned;
  });
  const endpoint = `${String(erpBooksBaseUrl).replace(/\/+$/, '')}/api/v1/ledger-events`;
  const results = [];
  recordCurrentTraceEvent('outbox.dispatch.started', { sourceSystem, tableName, eventCount: claimed.length });

  for (const evt of claimed) {
    const requestId = `${requestPrefix}_${crypto.randomBytes(6).toString('hex')}`;
    await runWithCurrentTraceSpan('outbox.delivery', { outboxEventId: Number(evt.id), eventType: evt.event_type }, async (setSpanOutcome) => {
    recordCurrentTraceEvent('outbox.event.dispatch.started', { outboxEventId: Number(evt.id), eventType: evt.event_type, deliveryRequestId: requestId });

    const idemKey = String(evt.idempotency_key || `${requestPrefix}_${evt.id}`);
    const entityId = hasEntityId ? String(evt.entity_id || 'default') : 'default';
    const ledgerId = hasLedgerId ? Number(evt.ledger_id || 1) : 1;
    const externalRef = hasExternalRef ? String(evt.external_ref || '') : String(evt.aggregate_id || '');
    const description = hasDescription ? String(evt.description || '') : `[${sourceSystem}] ${evt.event_type}`;

    let payload;
    try {
      payload = JSON.parse(evt.payload_json || '{}');
    } catch (parseErr) {
      setSpanOutcome('error', { code: 'MALFORMED_OUTBOX_PAYLOAD' });
      const acknowledged = withTransaction(db, () => {
        const setParts = ["status = 'dead_letter'"];
        const params = [];
        if (hasAttempts) { setParts.push('attempts = attempts + 1'); }
        if (hasLastError) { setParts.push('last_error = ?'); params.push(`Malformed payload_json: ${parseErr.message}`.slice(0, 500)); }
        if (hasNextRetry) { setParts.push('next_retry_at = NULL'); }
        if (hasRequestId) { setParts.push('request_id = ?'); params.push(requestId); }
        setParts.push('${leaseTokenColumn || 'lease_token'} = NULL', '${leaseExpiresAtColumn || 'lease_expires_at'} = NULL');
        params.push(evt.id, evt._leaseToken);
        const update = db.prepare(`UPDATE ${tableName} SET ${setParts.join(', ')} WHERE id = ? AND ${leaseTokenColumn || 'lease_token'} = ?`).run(...params);
        if (Number(update.changes || 0) === 1 && typeof onDeadLetter === 'function') onDeadLetter(evt, null, parseErr);
        return Number(update.changes || 0);
      });
      if (Number(acknowledged || 0) !== 1) { results.push({ outboxEventId: Number(evt.id), status: 'claim_lost' }); return; }
      results.push({ outboxEventId: Number(evt.id), status: 'dead_letter', error: 'Malformed outbox payload.' });
      recordCurrentTraceEvent('outbox.event.dispatch.failed', { outboxEventId: Number(evt.id), eventType: evt.event_type, outcome: 'dead_letter', code: 'MALFORMED_OUTBOX_PAYLOAD', deliveryRequestId: requestId }, 'error');
      recordCurrentTraceEvent('outbox.event.dead_lettered', { outboxEventId: Number(evt.id), eventType: evt.event_type, outcome: 'dead_letter', code: 'MALFORMED_OUTBOX_PAYLOAD', deliveryRequestId: requestId }, 'error');
      
      return;
    }

    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          'Idempotency-Key': idemKey,
          'X-Request-Id': requestId,
          ...(traceContext?.traceId ? { 'X-Trace-Id': traceContext.traceId } : {}),
          'X-Entity-Id': entityId,
          'X-Ledger-Id': String(ledgerId),
          'X-Entry-Module-Auth': signModuleDispatchHeader({
            moduleKey: sourceSystem,
            moduleGuid: moduleGuid || '',
            idempotencyKey: idemKey,
          }),
          ...(moduleGuid ? { 'X-Module-Guid': String(moduleGuid) } : {}),
          ...authHeaders,
        },
        body: JSON.stringify({
          eventType: evt.event_type,
          sourceSystem,
          ...(moduleGuid ? { sourceModuleGuid: moduleGuid } : {}),
          entityId,
          ledgerId,
          effectiveDate: evt.effective_date,
          externalRef,
          description,
          payload,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMsg = (typeof body.error === 'string' ? body.error : body.error?.message) || `HTTP ${res.status}`;
        const err = new Error(errMsg);
        err.httpStatus = res.status;
        err.code = body.code || body.error?.code || null;
        err.details = body.details || body.error?.details || null;
        err.nonRetryable = isPermanentRejection(res.status, err.code, err.details, permanentRejectionCodes);
        throw err;
      }

      const postedAt = utcNowIso();
      const acknowledged = withTransaction(db, () => {
        const setParts = ["status = 'posted'"];
        const params = [];
        if (hasAttempts) { setParts.push('attempts = attempts + 1'); }
        if (hasRequestId) { setParts.push('request_id = ?'); params.push(requestId); }
        if (hasJournalEntryId) { setParts.push('journal_entry_id = ?'); params.push(Number(body.journalEntryId || 0)); }
        if (hasPostedAt) { setParts.push('posted_at = ?'); params.push(postedAt); }
        if (hasNextRetry) { setParts.push('next_retry_at = NULL'); }
        if (hasLastError) { setParts.push("last_error = ''"); }
        setParts.push('${leaseTokenColumn || 'lease_token'} = NULL', '${leaseExpiresAtColumn || 'lease_expires_at'} = NULL');
        params.push(evt.id, evt._leaseToken);
        const update = db.prepare(`UPDATE ${tableName} SET ${setParts.join(', ')} WHERE id = ? AND ${leaseTokenColumn || 'lease_token'} = ?`).run(...params);
        if (Number(update.changes || 0) === 1 && typeof onPosted === 'function') onPosted(evt, payload, body);
        return Number(update.changes || 0);
      });
      if (Number(acknowledged || 0) !== 1) { results.push({ outboxEventId: Number(evt.id), eventType: evt.event_type, status: 'claim_lost' }); return; }
      results.push({
        outboxEventId: Number(evt.id),
        eventType: evt.event_type,
        status: 'posted',
        journalEntryId: Number(body.journalEntryId || 0),
        requestId,
      });
      recordCurrentTraceEvent('outbox.event.dispatch.completed', { outboxEventId: Number(evt.id), eventType: evt.event_type, journalEntryId: Number(body.journalEntryId || 0), outcome: 'posted', deliveryRequestId: requestId });
      
    } catch (err) {
      setSpanOutcome('error', { code: err?.code || 'OUTBOX_DELIVERY_FAILED' });
      const nextAttempts = Number(evt.attempts || 0) + 1;
      const isDeadLetter = Boolean(err?.nonRetryable) || nextAttempts >= maxAttempts;
      const nextStatus = isDeadLetter ? 'dead_letter' : 'failed';
      const backoffSec = Math.min(300, Math.pow(2, nextAttempts) * 5);
      const nextRetryAt = isDeadLetter ? null : new Date(Date.now() + backoffSec * 1000).toISOString();

      const acknowledged = withTransaction(db, () => {
        const updateStatus = (st) => {
          const setParts = ['status = ?'];
          const params = [st];
          if (hasAttempts) { setParts.push('attempts = ?'); params.push(nextAttempts); }
          if (hasLastError) { setParts.push('last_error = ?'); params.push(String(err?.message || err).slice(0, 500)); }
          if (hasNextRetry) { setParts.push('next_retry_at = ?'); params.push(nextRetryAt); }
          if (hasRequestId) { setParts.push('request_id = ?'); params.push(requestId); }
          setParts.push('${leaseTokenColumn || 'lease_token'} = NULL', '${leaseExpiresAtColumn || 'lease_expires_at'} = NULL');
          params.push(evt.id, evt._leaseToken);
          return db.prepare(`UPDATE ${tableName} SET ${setParts.join(', ')} WHERE id = ? AND ${leaseTokenColumn || 'lease_token'} = ?`).run(...params);
        };
        let deadLettered = false;
        let update;
        try { update = updateStatus(nextStatus); deadLettered = isDeadLetter; }
        catch { update = updateStatus('failed'); }
        if (Number(update?.changes || 0) === 1 && deadLettered && typeof onDeadLetter === 'function') onDeadLetter(evt, payload, err);
        return Number(update?.changes || 0);
      });
      if (Number(acknowledged || 0) !== 1) { results.push({ outboxEventId: Number(evt.id), eventType: evt.event_type, status: 'claim_lost' }); return; }
      results.push({
        outboxEventId: Number(evt.id),
        eventType: evt.event_type,
        status: nextStatus,
        code: err?.code || null,
        error: String(err?.message || err),
        requestId,
      });
      recordCurrentTraceEvent('outbox.event.dispatch.failed', { outboxEventId: Number(evt.id), eventType: evt.event_type, outcome: nextStatus, code: err?.code || null, deliveryRequestId: requestId }, 'error');
      recordCurrentTraceEvent(isDeadLetter ? 'outbox.event.dead_lettered' : 'outbox.event.retry_scheduled', { outboxEventId: Number(evt.id), eventType: evt.event_type, attempt: nextAttempts, outcome: nextStatus, code: err?.code || 'OUTBOX_DELIVERY_FAILED', nextRetryAt, deliveryRequestId: requestId }, isDeadLetter ? 'error' : 'warn');
      
    }
    });
  }

  const posted = results.filter((r) => r.status === 'posted').length;
  recordCurrentTraceEvent('outbox.dispatch.completed', { sourceSystem, tableName, processed: results.length, posted, failed: results.filter((r) => r.status === 'failed').length, deadLettered: results.filter((r) => r.status === 'dead_letter').length });
  return {
    processed: results.length,
    posted,
    postedCount: posted,
    failed: results.filter((r) => r.status === 'failed').length,
    deadLettered: results.filter((r) => r.status === 'dead_letter').length,
    results,
  };
}


/**
 * Run every dispatch inside an explicit trace context. When called from an
 * HTTP request, the active trace is linked automatically. Scheduled workers
 * pass their application's requestTracing instance to persist detached runs.
 */
export async function dispatchSharedOutbox(db, options = {}) {
  const parent = getCurrentTraceContext() || (options.traceContext ? { context: options.traceContext } : null);
  return runWithTraceContext(options.requestTracing || null, parent, () =>
    dispatchSharedOutboxInContext(db, options)
  );
}
