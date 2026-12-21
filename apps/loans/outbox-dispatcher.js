/**
 * Entry.Loan Transactional Outbox Dispatcher & Control-Account Tie-Out
 * (`apps/loans/outbox-dispatcher.js`).
 */

import crypto from 'node:crypto';
import { signModuleDispatchHeader } from '../../packages/shared-config/index.js';
import { withTransaction, utcNowIso } from '../../src/models/ledger/db.js';
import { getCurrentTraceContext, recordCurrentTraceEvent, runWithCurrentTraceSpan, runWithTraceContext } from '../../src/middleware/request-tracing.js';

const NON_RETRYABLE_CODES = new Set([
  'CONTROL_ACCOUNT_OWNER_MISMATCH',
  'PERIOD_LOCKED',
  'UNTRUSTED_EVENT_PRODUCER',
  'UNMAPPED_EVENT_TYPE',
  'ARBITRARY_POSTING_LINES_FORBIDDEN',
]);

export function enqueueLoanOutboxEvent(
  db,
  {
    eventType,
    facilityId = 0,
    entityId = 'default',
    ledgerId = 1,
    effectiveDate = utcNowIso().slice(0, 10),
    externalRef = '',
    description = '',
    payload = {},
    idempotencyKey = null,
  } = {}
) {
  const idem =
    idempotencyKey ||
    `ln_${String(eventType || 'event').toLowerCase()}_${facilityId}_${crypto.randomBytes(4).toString('hex')}`;
  const info = db
    .prepare(`
      INSERT INTO loan_events_outbox (
        idempotency_key, event_type, facility_id, entity_id, ledger_id,
        effective_date, external_ref, description, payload_json, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
    `)
    .run(
      idem,
      String(eventType),
      Number(facilityId || 0),
      String(entityId || 'default'),
      Number(ledgerId || 1),
      String(effectiveDate).slice(0, 10),
      String(externalRef || ''),
      String(description || ''),
      JSON.stringify(payload ?? {})
    );
  return {
    outboxEventId: Number(info.lastInsertRowid),
    idempotencyKey: idem,
    eventType: String(eventType),
    status: 'pending',
  };
}

async function dispatchLoanOutboxInContext(
  db,
  {
    erpBooksBaseUrl,
    authHeaders = {},
    moduleGuid = null,
    fetchImpl = globalThis.fetch,
    limit = 25,
    maxAttempts = 5,
  } = {}
) {
  if (!erpBooksBaseUrl) {
    throw new Error('erpBooksBaseUrl is required to dispatch Entry.Loan outbox events.');
  }
  const nowIso = utcNowIso();
  const rows = db
    .prepare(`
      SELECT id, idempotency_key AS idempotencyKey, event_type AS eventType,
             facility_id AS facilityId, entity_id AS entityId, ledger_id AS ledgerId,
             effective_date AS effectiveDate, external_ref AS externalRef,
             description, payload_json AS payloadJson, attempts
      FROM loan_events_outbox
      WHERE status IN ('pending', 'failed')
        AND (next_retry_at IS NULL OR next_retry_at <= ?)
      ORDER BY id ASC
      LIMIT ?
    `)
    .all(nowIso, Math.min(100, Math.max(1, Number(limit || 25))));

  const endpoint = `${String(erpBooksBaseUrl).replace(/\/+$/, '')}/api/v1/ledger-events`;
  const results = [];
  const traceContext = getCurrentTraceContext();
  recordCurrentTraceEvent('outbox.dispatch.started', { sourceSystem: 'entry.loan', tableName: 'loan_events_outbox', eventCount: rows.length });

  for (const evt of rows) {
    const requestId = `req_ln_${crypto.randomBytes(6).toString('hex')}`;
    await runWithCurrentTraceSpan('outbox.delivery', { outboxEventId: Number(evt.id), eventType: evt.eventType }, async (setSpanOutcome) => {

    recordCurrentTraceEvent('outbox.event.dispatch.started', { outboxEventId: Number(evt.id), eventType: evt.eventType, deliveryRequestId: requestId });
    let payload;
    try {
      payload = JSON.parse(evt.payloadJson || '{}');
    } catch {
      setSpanOutcome('error', { code: 'MALFORMED_OUTBOX_PAYLOAD' });
      const error = new Error('Malformed loan outbox payload.');
      error.code = 'MALFORMED_OUTBOX_PAYLOAD';
      error.nonRetryable = true;
      withTransaction(db, () => db.prepare(`
        UPDATE loan_events_outbox
        SET status = 'dead_letter', attempts = attempts + 1, next_retry_at = NULL,
            last_error = ?, request_id = ?
        WHERE id = ?
      `).run(error.message, requestId, evt.id));
      results.push({ outboxEventId: Number(evt.id), eventType: evt.eventType, status: 'dead_letter', code: error.code, requestId });
      recordCurrentTraceEvent('outbox.event.dead_lettered', { outboxEventId: Number(evt.id), eventType: evt.eventType, outcome: 'dead_letter', code: error.code, deliveryRequestId: requestId }, 'error');
      
      return;
    }

    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': evt.idempotencyKey,
          'X-Request-Id': requestId,
          ...(traceContext?.traceId ? { 'X-Trace-Id': traceContext.traceId } : {}),
          'X-Entity-Id': String(evt.entityId || 'default'),
          'X-Ledger-Id': String(evt.ledgerId || 1),
          'X-Entry-Module-Auth': signModuleDispatchHeader({
            moduleKey: 'entry.loan',
            moduleGuid: moduleGuid || '',
            idempotencyKey: evt.idempotencyKey,
          }),
          ...(moduleGuid ? { 'X-Module-Guid': String(moduleGuid) } : {}),
          ...authHeaders,
        },
        body: JSON.stringify({
          eventType: evt.eventType,
          sourceSystem: 'entry.loan',
          ...(moduleGuid ? { sourceModuleGuid: moduleGuid } : {}),
          entityId: evt.entityId,
          ledgerId: Number(evt.ledgerId),
          effectiveDate: evt.effectiveDate,
          externalRef: evt.externalRef,
          description: evt.description,
          payload,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMsg =
          (typeof body.error === 'string' ? body.error : body.error?.message) ||
          `HTTP ${res.status}`;
        const err = new Error(errMsg);
        err.code = body.code || body.errorDetails?.code || null;
        err.nonRetryable = NON_RETRYABLE_CODES.has(err.code) || Boolean(body.details?.nonRetryable);
        throw err;
      }

      if (
        !body || typeof body !== 'object'
        || !Number.isSafeInteger(Number(body.eventId)) || Number(body.eventId) <= 0
        || !Number.isSafeInteger(Number(body.journalEntryId)) || Number(body.journalEntryId) <= 0
      ) {
        const ackError = new Error('Books returned a successful HTTP status without valid positive eventId and journalEntryId values.');
        ackError.code = 'INVALID_BOOKS_ACKNOWLEDGEMENT';
        throw ackError;
      }

      const postedAt = utcNowIso();
      withTransaction(db, () => {
        db.prepare(`
          UPDATE loan_events_outbox
          SET status = 'posted', attempts = attempts + 1, next_retry_at = NULL,
              last_error = '', request_id = ?, journal_entry_id = ?, ledger_event_id = ?, posted_at = ?
          WHERE id = ?
        `).run(requestId, Number(body.journalEntryId), Number(body.eventId), postedAt, evt.id);
      });

      results.push({
        outboxEventId: Number(evt.id),
        eventType: evt.eventType,
        status: 'posted',
        eventId: Number(body.eventId),
        journalEntryId: Number(body.journalEntryId),
        idempotentReplay: Boolean(body.idempotentReplay),
        requestId,
      });
      recordCurrentTraceEvent('outbox.event.dispatch.completed', { outboxEventId: Number(evt.id), eventType: evt.eventType, eventId: Number(body.eventId), journalEntryId: Number(body.journalEntryId), idempotentReplay: Boolean(body.idempotentReplay), outcome: 'posted', deliveryRequestId: requestId });
      
    } catch (err) {
      setSpanOutcome('error', { code: err?.code || 'OUTBOX_DELIVERY_FAILED' });
      const nextAttempts = Number(evt.attempts || 0) + 1;
      const isDeadLetter = Boolean(err?.nonRetryable) || nextAttempts >= Math.max(1, Number(maxAttempts) || 5);
      const nextStatus = isDeadLetter ? 'dead_letter' : 'failed';
      const backoffSec = Math.min(300, Math.pow(2, nextAttempts) * 5);
      const nextRetryAt = isDeadLetter ? null : new Date(Date.now() + backoffSec * 1000).toISOString();

      withTransaction(db, () => {
        db.prepare(`
          UPDATE loan_events_outbox
          SET status = ?, attempts = ?, next_retry_at = ?, last_error = ?, request_id = ?
          WHERE id = ?
        `).run(nextStatus, isDeadLetter ? 99 : nextAttempts, nextRetryAt, String(err?.message || err).slice(0, 500), requestId, evt.id);
      });

      results.push({
        outboxEventId: Number(evt.id),
        eventType: evt.eventType,
        status: nextStatus,
        code: err?.code || null,
        error: String(err?.message || err),
        requestId,
      });
      recordCurrentTraceEvent('outbox.event.dispatch.failed', { outboxEventId: Number(evt.id), eventType: evt.eventType, outcome: nextStatus, code: err?.code || 'OUTBOX_DELIVERY_FAILED', deliveryRequestId: requestId }, 'error');
      recordCurrentTraceEvent(isDeadLetter ? 'outbox.event.dead_lettered' : 'outbox.event.retry_scheduled', { outboxEventId: Number(evt.id), eventType: evt.eventType, attempt: nextAttempts, outcome: nextStatus, code: err?.code || 'OUTBOX_DELIVERY_FAILED', nextRetryAt, deliveryRequestId: requestId }, isDeadLetter ? 'error' : 'warn');
      
    }
    });
  }

  recordCurrentTraceEvent('outbox.dispatch.completed', { sourceSystem: 'entry.loan', tableName: 'loan_events_outbox', processed: results.length, posted: results.filter((r) => r.status === 'posted').length, failed: results.filter((r) => r.status === 'failed').length, deadLettered: results.filter((r) => r.status === 'dead_letter').length });
  return {
    processed: results.length,
    postedCount: results.filter((r) => r.status === 'posted').length,
    failedCount: results.filter((r) => r.status === 'failed').length,
    deadLetterCount: results.filter((r) => r.status === 'dead_letter').length,
    results,
  };
}


export async function dispatchLoanOutbox(db, options = {}) {
  const parent = getCurrentTraceContext() || (options.traceContext ? { context: options.traceContext } : null);
  return runWithTraceContext(options.requestTracing || null, parent, () =>
    dispatchLoanOutboxInContext(db, options)
  );
}

/**
 * Standardized Tier 3 Reconciliation Contract (`control-reconciliation 1.1`, ADR-0006).
 */
export function getLoanControlBalances(db, { asOfDate = utcNowIso().slice(0, 10), moduleGuid = null } = {}) {
  const cleanDate = String(asOfDate).slice(0, 10);
  const facilities = db.prepare('SELECT id FROM loan_facilities').all();

  let principalCents = 0;
  for (const f of facilities) {
    const latest = db
      .prepare(`
        SELECT closing_loan_balance AS bal
        FROM loan_daily_schedules
        WHERE facility_id = ? AND schedule_date <= ?
        ORDER BY schedule_date DESC
        LIMIT 1
      `)
      .get(f.id, cleanDate);
    if (latest) {
      principalCents += Math.round(Number(latest.bal || 0) * 100);
    }
  }

  const pendingRows = db
    .prepare("SELECT payload_json AS payloadJson FROM loan_events_outbox WHERE status IN ('pending', 'failed') AND effective_date <= ?")
    .all(cleanDate);
  let pendingNetCents = 0;
  for (const r of pendingRows) {
    try {
      pendingNetCents += Number(JSON.parse(r.payloadJson || '{}').amountCents || 0);
    } catch {
      // ignore
    }
  }

  return {
    asOfDate: cleanDate,
    moduleKey: 'entry.loan',
    moduleGuid: moduleGuid || null,
    balances: [
      {
        controlAccountRole: 'LOAN_PRINCIPAL',
        subledgerBalanceCents: principalCents,
        subledgerBalance: Number((principalCents / 100).toFixed(2)),
        activeFacilityCount: facilities.length,
        pendingOutboxCount: pendingRows.length,
        pendingOutboxNetCents: pendingNetCents,
      },
    ],
  };
}
