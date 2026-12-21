/**
 * Transactional Outbox Dispatcher & Permanent Rejection / Correction / Replay
 * Semantics for `erp.leasing` (`apps/leasing/outbox-dispatcher.js`, Issue #65).
 *
 * Lifecycle states:
 *   - `pending`: Ready for dispatch.
 *   - `leased`: Claimed by a worker with bounded TTL (`leased_by`, `lease_expires_at`).
 *   - `posted`: Delivered & reconciled to an authoritative `Entry.Books` `journal_entry_id`.
 *   - `failed`: Retryable transient failure (network timeout, 5xx, 408, 429) with backoff.
 *   - `dead_letter`: Permanent accounting/contract rejection (4xx non-retryable).
 *   - `corrected`: Permanently rejected original superseded by a linked correction event
 *                  (`superseded_by_event_id`), preserving immutable original payload & audit trail.
 *   - `replayed`: Event re-queued after resolving external config (posting rule / control owner)
 *                 using the exact immutable original payload and `Idempotency-Key`.
 */

import crypto from 'node:crypto';
import { signModuleDispatchHeader } from '../../packages/shared-config/index.js';
import { withTransaction, utcNowIso } from '../../src/models/ledger/db.js';
import { getCurrentTraceContext, recordCurrentTraceEvent, runWithCurrentTraceSpan, runWithTraceContext } from '../../src/middleware/request-tracing.js';

export const OUTBOX_DELIVERY_STATES = Object.freeze({
  PENDING: 'pending',
  LEASED: 'leased',
  POSTED: 'posted',
  FAILED: 'failed',
  DEAD_LETTER: 'dead_letter',
  CORRECTED: 'corrected',
  REPLAYED: 'replayed',
});

export const NON_RETRYABLE_REJECTION_CODES = new Set([
  'CONTROL_ACCOUNT_OWNER_MISMATCH',
  'CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN',
  'CONTROL_ACCOUNT_REVERSAL_FORBIDDEN',
  'UNMAPPED_EVENT_TYPE',
  'ACCOUNT_INACTIVE',
  'ACCOUNT_TYPE_MISMATCH',
  'PERIOD_LOCKED',
  'FISCAL_PERIOD_CLOSED',
  'UNSUPPORTED_EVENT_VERSION',
  'UNKNOWN_MODULE_IDENTIFIER',
  'AMBIGUOUS_MODULE_IDENTIFIER',
  'IDEMPOTENCY_PAYLOAD_MISMATCH',
]);

export const LOCKED_PERIOD_CODES = new Set([
  'PERIOD_LOCKED',
  'FISCAL_PERIOD_CLOSED',
]);

export class OutboxLifecycleError extends Error {
  constructor(message, status = 400, code = 'OUTBOX_LIFECYCLE_ERROR', details = null) {
    super(message);
    this.name = 'OutboxLifecycleError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isPermanentRejection({ httpStatus = null, code = null, nonRetryableFlag = false } = {}) {
  if (nonRetryableFlag) return true;
  if (code && NON_RETRYABLE_REJECTION_CODES.has(String(code).toUpperCase())) return true;
  const st = Number(httpStatus);
  if (Number.isInteger(st) && st >= 400 && st < 500 && st !== 408 && st !== 429) {
    return true;
  }
  return false;
}

async function dispatchLeasingOutboxInContext(
  db,
  {
    erpBooksBaseUrl,
    authHeaders = {},
    moduleGuid = null,
    workerId = `worker_${process.pid}_${crypto.randomBytes(3).toString('hex')}`,
    leaseTtlSeconds = 60,
    fetchImpl = globalThis.fetch,
    limit = 25,
    maxAttempts = 5,
  } = {}
) {
  if (!erpBooksBaseUrl) {
    throw new Error('erpBooksBaseUrl is required to dispatch leasing outbox events.');
  }
  const nowIso = utcNowIso();
  const leaseExpiresAt = new Date(Date.now() + Math.max(5, Number(leaseTtlSeconds || 60)) * 1000).toISOString();
  const maxBatch = Math.min(100, Math.max(1, Number(limit || 25)));

  // Atomically claim eligible rows (pending, replayed, retryable failed, or expired leases)
  const claimed = withTransaction(db, () => {
    const candidates = db
      .prepare(`
        SELECT id, idempotency_key AS idempotencyKey, contract_id AS contractId,
               event_type AS eventType, entity_id AS entityId, ledger_id AS ledgerId,
               effective_date AS effectiveDate, external_ref AS externalRef,
               description, payload_json AS payloadJson, attempts, request_id AS requestId,
               replay_count AS replayCount
        FROM outbox_events
        WHERE status IN ('pending', 'replayed')
           OR (status = 'failed' AND attempts < 5 AND (next_retry_at IS NULL OR next_retry_at <= ?))
           OR (status = 'leased' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
        ORDER BY id ASC
        LIMIT ?
      `)
      .all(nowIso, nowIso, maxBatch);

    const leaseStmt = db.prepare(`
      UPDATE outbox_events
      SET status = 'leased', leased_by = ?, leased_at = ?, lease_expires_at = ?
      WHERE id = ?
    `);
    for (const row of candidates) {
      try {
        leaseStmt.run(workerId, nowIso, leaseExpiresAt, row.id);
      } catch {
        // Legacy DBs whose CHECK constraint predates 'leased' can still dispatch safely
      }
    }
    return candidates;
  });

  const results = [];
  const traceContext = getCurrentTraceContext();
  recordCurrentTraceEvent('outbox.dispatch.started', { sourceSystem: 'erp.leasing', tableName: 'outbox_events', eventCount: claimed.length });
  const baseUrl = String(erpBooksBaseUrl).replace(/\/+$/, '');

  for (const evt of claimed) {
    const requestId = `req_lease_${crypto.randomBytes(6).toString('hex')}`;
    await runWithCurrentTraceSpan('outbox.delivery', { outboxEventId: Number(evt.id), eventType: evt.eventType }, async (setSpanOutcome) => {

    recordCurrentTraceEvent('outbox.event.dispatch.started', { outboxEventId: Number(evt.id), eventType: evt.eventType, deliveryRequestId: requestId });
    let payload;
    try {
      payload = JSON.parse(evt.payloadJson || '{}');
    } catch {
      setSpanOutcome('error', { code: 'MALFORMED_OUTBOX_PAYLOAD' });
      const code = 'MALFORMED_OUTBOX_PAYLOAD';
      const message = 'Malformed leasing outbox payload.';
      withTransaction(db, () => {
        try {
          db.prepare(`
            UPDATE outbox_events
            SET status = 'dead_letter', attempts = attempts + 1, next_retry_at = NULL,
                last_error = ?, request_id = ?, http_status = 400, rejection_code = ?,
                rejection_details_json = NULL, leased_by = NULL, leased_at = NULL, lease_expires_at = NULL
            WHERE id = ?
          `).run(message, requestId, code, evt.id);
        } catch {
          // Older schemas may lack the extended columns or dead_letter status.
          db.prepare(`
            UPDATE outbox_events
            SET status = 'failed', attempts = attempts + 1, last_error = ?, request_id = ?
            WHERE id = ?
          `).run(message, requestId, evt.id);
        }
      });
      results.push({ outboxEventId: Number(evt.id), eventType: evt.eventType, status: 'dead_letter', code, requestId });
      recordCurrentTraceEvent('outbox.event.dispatch.failed', { outboxEventId: Number(evt.id), eventType: evt.eventType, outcome: 'dead_letter', code, deliveryRequestId: requestId }, 'error');
      recordCurrentTraceEvent('outbox.event.dead_lettered', { outboxEventId: Number(evt.id), eventType: evt.eventType, outcome: 'dead_letter', code, deliveryRequestId: requestId }, 'error');
      
      return;
    }

    try {
      const res = await fetchImpl(`${baseUrl}/api/v1/ledger-events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          'Idempotency-Key': evt.idempotencyKey,
          'X-Request-Id': requestId,
          ...(traceContext?.traceId ? { 'X-Trace-Id': traceContext.traceId } : {}),
          'X-Entity-Id': String(evt.entityId || 'default'),
          'X-Ledger-Id': String(evt.ledgerId || 1),
          'X-Entry-Module-Auth': signModuleDispatchHeader({
            moduleKey: 'erp.leasing',
            moduleGuid: moduleGuid || '',
            idempotencyKey: evt.idempotencyKey,
          }),
          ...(moduleGuid ? { 'X-Module-Guid': String(moduleGuid) } : {}),
          ...authHeaders,
        },
        body: JSON.stringify({
          eventType: evt.eventType,
          sourceSystem: 'erp.leasing',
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
        err.httpStatus = res.status;
        err.code = body.code || body.error?.code || body.errorDetails?.code || null;
        err.details = body.details || body.error?.details || null;
        err.nonRetryable = isPermanentRejection({
          httpStatus: res.status,
          code: err.code,
          nonRetryableFlag: Boolean(body.details?.nonRetryable || body.error?.details?.nonRetryable),
        });
        throw err;
      }

      const postedAt = utcNowIso();
      withTransaction(db, () => {
        const journalEntryId = Number(body.journalEntryId || 0);
        const booksEventId = Number(body.eventId || 0) || null;
        db.prepare(`
          UPDATE outbox_events
          SET status = 'posted', journal_entry_id = ?, books_event_id = ?, request_id = ?,
              posted_at = ?, last_error = '', attempts = attempts + 1,
              http_status = ?, rejection_code = NULL, rejection_details_json = NULL,
              leased_by = NULL, leased_at = NULL, lease_expires_at = NULL
          WHERE id = ?
        `).run(journalEntryId, booksEventId, requestId, postedAt, Number(res.status || 200), evt.id);

        if (evt.eventType === 'LEASE_NOVATED_OPENING_RECORDED') {
          const profileId = Number(payload.profileId);
          const openingVersion = Number(payload.openingVersion);
          const updated = db.prepare(
            "UPDATE novated_packaging_profiles SET opening_balance_status = 'POSTED', opening_balance_books_event_id = ?, " +
            "opening_journal_entry_id = ? WHERE id = ? AND opening_balance_version = ? AND opening_balance_outbox_event_id = ? AND opening_balance_status = 'PENDING'"
          ).run(booksEventId, journalEntryId, profileId, openingVersion, Number(evt.id));
          if (Number(updated.changes) !== 1) {
            throw new OutboxLifecycleError('Books posted the Novated opening event but the profile lifecycle state no longer matches its outbox event.', 409, 'NOVATED_OPENING_PROFILE_STATE_MISMATCH');
          }
          db.prepare(
            'UPDATE novated_deeds SET opening_journal_entry_id = ? WHERE profile_id = ? AND opening_residual_savings_cents > 0'
          ).run(journalEntryId, profileId);
        } else if (evt.eventType === 'LEASE_NOVATED_OPENING_REVERSED') {
          const profileId = Number(payload.profileId);
          const openingVersion = Number(payload.openingVersion);
          const updated = db.prepare(
            "UPDATE novated_packaging_profiles SET opening_balance_status = 'REVERSED', opening_reversal_books_event_id = ?, " +
            "opening_reversal_journal_entry_id = ? WHERE id = ? AND opening_balance_version = ? AND opening_reversal_outbox_event_id = ? AND opening_balance_status = 'REVERSAL_PENDING'"
          ).run(booksEventId, journalEntryId, profileId, openingVersion, Number(evt.id));
          if (Number(updated.changes) !== 1) {
            throw new OutboxLifecycleError('Books reversed the Novated opening event but the profile lifecycle state no longer matches its reversal outbox event.', 409, 'NOVATED_OPENING_PROFILE_STATE_MISMATCH');
          }
        }
      });

      results.push({
        outboxEventId: Number(evt.id),
        eventType: evt.eventType,
        status: 'posted',
        journalEntryId: Number(body.journalEntryId || 0),
        booksEventId: Number(body.eventId || 0) || null,
        idempotentReplay: Boolean(body.idempotentReplay),
        replayCount: Number(evt.replayCount || 0),
        httpStatus: Number(res.status || 200),
        requestId,
      });
      recordCurrentTraceEvent('outbox.event.dispatch.completed', { outboxEventId: Number(evt.id), eventType: evt.eventType, journalEntryId: Number(body.journalEntryId || 0), outcome: 'posted', deliveryRequestId: requestId });
      
    } catch (err) {
      setSpanOutcome('error', { code: err?.code || 'OUTBOX_DELIVERY_FAILED' });
      const nextAttempts = Number(evt.attempts || 0) + 1;
      const isDeadLetter = Boolean(err?.nonRetryable) || nextAttempts >= maxAttempts;
      const nextStatus = isDeadLetter ? 'dead_letter' : 'failed';
      const backoffSec = Math.min(300, Math.pow(2, nextAttempts) * 5);
      const nextRetryAt = isDeadLetter ? null : new Date(Date.now() + backoffSec * 1000).toISOString();
      const httpStatus = Number.isInteger(err?.httpStatus) ? err.httpStatus : null;
      const rejectionCode = err?.code ? String(err.code) : isDeadLetter ? 'PERMANENT_REJECTION' : null;
      const rejectionDetailsJson = err?.details ? JSON.stringify(err.details) : null;

      withTransaction(db, () => {
        try {
          db.prepare(`
            UPDATE outbox_events
            SET status = ?, attempts = ?, next_retry_at = ?,
                last_error = ?, request_id = ?,
                http_status = ?, rejection_code = ?, rejection_details_json = ?,
                leased_by = NULL, leased_at = NULL, lease_expires_at = NULL
            WHERE id = ?
          `).run(
            nextStatus,
            isDeadLetter ? 99 : nextAttempts,
            nextRetryAt,
            String(err?.message || err).slice(0, 500),
            requestId,
            httpStatus,
            rejectionCode,
            rejectionDetailsJson,
            evt.id
          );
        } catch {
          db.prepare(`
            UPDATE outbox_events
            SET status = 'failed', attempts = ?, next_retry_at = NULL,
                last_error = ?, request_id = ?
            WHERE id = ?
          `).run(99, String(err?.message || err).slice(0, 500), requestId, evt.id);
        }
      });
      results.push({
        outboxEventId: Number(evt.id),
        eventType: evt.eventType,
        status: nextStatus,
        httpStatus,
        code: rejectionCode,
        error: String(err?.message || err),
        requestId,
      });
      recordCurrentTraceEvent('outbox.event.dispatch.failed', { outboxEventId: Number(evt.id), eventType: evt.eventType, outcome: nextStatus, code: rejectionCode || 'OUTBOX_DELIVERY_FAILED', deliveryRequestId: requestId }, 'error');
      recordCurrentTraceEvent(isDeadLetter ? 'outbox.event.dead_lettered' : 'outbox.event.retry_scheduled', { outboxEventId: Number(evt.id), eventType: evt.eventType, attempt: nextAttempts, outcome: nextStatus, code: rejectionCode || 'OUTBOX_DELIVERY_FAILED', nextRetryAt, deliveryRequestId: requestId }, isDeadLetter ? 'error' : 'warn');
      
    }
    });
  }

  recordCurrentTraceEvent('outbox.dispatch.completed', { sourceSystem: 'erp.leasing', tableName: 'outbox_events', processed: results.length, posted: results.filter((r) => r.status === 'posted').length, failed: results.filter((r) => r.status === 'failed').length, deadLettered: results.filter((r) => r.status === 'dead_letter').length });
  return {
    workerId,
    processed: results.length,
    posted: results.filter((r) => r.status === 'posted').length,
    failed: results.filter((r) => r.status === 'failed').length,
    deadLettered: results.filter((r) => r.status === 'dead_letter').length,
    results,
  };
}

export async function dispatchLeasingOutbox(db, options = {}) {
  const parent = getCurrentTraceContext() || (options.traceContext ? { context: options.traceContext } : null);
  return runWithTraceContext(options.requestTracing || null, parent, () =>
    dispatchLeasingOutboxInContext(db, options)
  );
}

/**
 * Re-queue a permanently rejected (or failed) outbox event for safe idempotent replay
 * AFTER an authorized user resolves the external configuration issue (e.g. missing
 * posting rule or control-account owner).
 *
 * Preserves the exact immutable original `payload_json` and `idempotency_key`.
 * Never silently alters `effective_date` or bypasses locked periods.
 */
export function replayRejectedOutboxEvent(
  db,
  eventId,
  { actorId = 'system', reason = '', confirmPeriodReopened = false } = {}
) {
  const id = Number(eventId);
  const row = db
    .prepare(`
      SELECT id, idempotency_key AS idempotencyKey, status, effective_date AS effectiveDate,
             rejection_code AS rejectionCode, last_error AS lastError,
             superseded_by_event_id AS supersededByEventId, replay_count AS replayCount
      FROM outbox_events WHERE id = ?
    `)
    .get(id);

  if (!row) {
    throw new OutboxLifecycleError(`Outbox event #${id} not found.`, 404, 'OUTBOX_EVENT_NOT_FOUND');
  }
  if (row.status === 'posted') {
    throw new OutboxLifecycleError(
      `Outbox event #${id} is already posted and reconciled to Entry.Books.`,
      409,
      'OUTBOX_EVENT_ALREADY_POSTED'
    );
  }
  if (row.status === 'corrected' || row.supersededByEventId) {
    throw new OutboxLifecycleError(
      `Outbox event #${id} was superseded by correction event #${row.supersededByEventId} and cannot be replayed directly.`,
      409,
      'OUTBOX_EVENT_SUPERSEDED',
      { supersededByEventId: row.supersededByEventId }
    );
  }

  const isLockedRejection =
    LOCKED_PERIOD_CODES.has(String(row.rejectionCode || '').toUpperCase()) ||
    /period.*lock|closed.*period/i.test(String(row.lastError || ''));
  if (isLockedRejection && !confirmPeriodReopened) {
    throw new OutboxLifecycleError(
      `Outbox event #${id} was rejected due to a locked accounting period (${row.effectiveDate}). Reopen the period in Entry.Books (with confirmPeriodReopened: true) or create an explicitly authorized dated correction event — never silently alter the posting date.`,
      409,
      'LOCKED_PERIOD_REPLAY_REQUIRES_REOPEN',
      { outboxEventId: id, effectiveDate: row.effectiveDate, rejectionCode: row.rejectionCode }
    );
  }

  const nowIso = utcNowIso();
  const nextReplayCount = Number(row.replayCount || 0) + 1;
  withTransaction(db, () => {
    db.prepare(`
      UPDATE outbox_events
      SET status = 'replayed', attempts = 0, next_retry_at = NULL,
          replay_count = ?, replayed_at = ?, replayed_by = ?,
          leased_by = NULL, leased_at = NULL, lease_expires_at = NULL
      WHERE id = ?
    `).run(nextReplayCount, nowIso, String(actorId || 'system'), id);
  });

  recordCurrentTraceEvent('outbox.event.replayed', { outboxEventId: id, actorId: String(actorId || 'system'), replayCount: nextReplayCount, outcome: 'replayed' });
  return {
    outboxEventId: id,
    idempotencyKey: row.idempotencyKey,
    status: 'replayed',
    replayCount: nextReplayCount,
    replayedAt: nowIso,
    replayedBy: String(actorId || 'system'),
    reason: String(reason || '').trim(),
  };
}

/**
 * Create a new linked correction event that supersedes a permanently rejected original
 * without erasing or mutating the original event's immutable payload or rejection audit trail.
 */
export function createCorrectedOutboxEvent(
  db,
  originalEventId,
  {
    correctedPayload = null,
    effectiveDate = null,
    description = null,
    reason = '',
    actorId = 'system',
    authorizeLockedPeriodAdjustment = false,
  } = {}
) {
  const id = Number(originalEventId);
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 10) {
    throw new OutboxLifecycleError(
      'A correction reason of at least 10 characters is required.',
      400,
      'CORRECTION_REASON_REQUIRED'
    );
  }

  const orig = db
    .prepare(`
      SELECT id, idempotency_key AS idempotencyKey, contract_id AS contractId,
             event_type AS eventType, entity_id AS entityId, ledger_id AS ledgerId,
             effective_date AS effectiveDate, external_ref AS externalRef,
             description, payload_json AS payloadJson, status,
             rejection_code AS rejectionCode, last_error AS lastError,
             superseded_by_event_id AS supersededByEventId
      FROM outbox_events WHERE id = ?
    `)
    .get(id);

  if (!orig) {
    throw new OutboxLifecycleError(`Outbox event #${id} not found.`, 404, 'OUTBOX_EVENT_NOT_FOUND');
  }
  if (orig.status === 'posted') {
    throw new OutboxLifecycleError(
      `Outbox event #${id} is already posted. Emit a reversing/compensating event instead of correcting an unposted rejection.`,
      409,
      'OUTBOX_EVENT_ALREADY_POSTED'
    );
  }
  if (orig.status === 'corrected' || orig.supersededByEventId) {
    throw new OutboxLifecycleError(
      `Outbox event #${id} has already been superseded by event #${orig.supersededByEventId}.`,
      409,
      'OUTBOX_EVENT_ALREADY_SUPERSEDED'
    );
  }

  const nextDate = effectiveDate ? String(effectiveDate).slice(0, 10) : orig.effectiveDate;
  const dateChanged = nextDate !== orig.effectiveDate;
  const isLockedRejection =
    LOCKED_PERIOD_CODES.has(String(orig.rejectionCode || '').toUpperCase()) ||
    /period.*lock|closed.*period/i.test(String(orig.lastError || ''));

  if ((isLockedRejection || dateChanged) && dateChanged && !authorizeLockedPeriodAdjustment) {
    throw new OutboxLifecycleError(
      `Changing posting date from ${orig.effectiveDate} to ${nextDate} requires explicit authorizeLockedPeriodAdjustment: true authorization.`,
      403,
      'LOCKED_PERIOD_ADJUSTMENT_AUTHORIZATION_REQUIRED',
      { originalEffectiveDate: orig.effectiveDate, requestedEffectiveDate: nextDate }
    );
  }

  const origPayload = (() => {
    try { return JSON.parse(orig.payloadJson || '{}'); } catch { return {}; }
  })();
  const finalPayload = correctedPayload && typeof correctedPayload === 'object'
    ? { ...origPayload, ...correctedPayload, correctsOutboxEventId: id }
    : { ...origPayload, correctsOutboxEventId: id };

  const newKey = `${orig.idempotencyKey}:corr:${crypto.randomBytes(4).toString('hex')}`;
  const nowIso = utcNowIso();

  const newEventId = withTransaction(db, () => {
    const info = db
      .prepare(`
        INSERT INTO outbox_events (
          idempotency_key, contract_id, event_type, entity_id, ledger_id,
          effective_date, external_ref, description, payload_json, status,
          corrects_event_id, correction_reason, corrected_by, corrected_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)
      `)
      .run(
        newKey,
        orig.contractId,
        orig.eventType,
        orig.entityId,
        orig.ledgerId,
        nextDate,
        orig.externalRef,
        description ? String(description).trim() : `${orig.description} [Correction of #${id}]`,
        JSON.stringify(finalPayload),
        id,
        cleanReason,
        String(actorId || 'system'),
        nowIso
      );

    const createdId = Number(info.lastInsertRowid);
    db.prepare(`
      UPDATE outbox_events
      SET status = 'corrected', superseded_by_event_id = ?,
          correction_reason = ?, corrected_by = ?, corrected_at = ?,
          next_retry_at = NULL, leased_by = NULL, leased_at = NULL, lease_expires_at = NULL
      WHERE id = ?
    `).run(createdId, cleanReason, String(actorId || 'system'), nowIso, id);

    return createdId;
  });

  recordCurrentTraceEvent('outbox.event.corrected', { originalEventId: id, correctedEventId: newEventId, actorId: String(actorId || 'system'), outcome: 'corrected' });
  return {
    originalEventId: id,
    originalStatus: 'corrected',
    correctedEventId: newEventId,
    correctedIdempotencyKey: newKey,
    effectiveDate: nextDate,
    reason: cleanReason,
    correctedBy: String(actorId || 'system'),
    correctedAt: nowIso,
  };
}

/**
 * Operational recovery and GL reconciliation summary for outbox events.
 */
export function getOutboxRecoverySummary(db) {
  const rows = db
    .prepare(`
      SELECT id, idempotency_key AS idempotencyKey, contract_id AS contractId,
             event_type AS eventType, effective_date AS effectiveDate,
             status, attempts, next_retry_at AS nextRetryAt,
             leased_by AS leasedBy, lease_expires_at AS leaseExpiresAt,
             http_status AS httpStatus, rejection_code AS rejectionCode,
             last_error AS lastError, journal_entry_id AS journalEntryId,
             superseded_by_event_id AS supersededByEventId,
             corrects_event_id AS correctsEventId,
             correction_reason AS correctionReason,
             replay_count AS replayCount, replayed_at AS replayedAt,
             posted_at AS postedAt
      FROM outbox_events
      ORDER BY id DESC
    `)
    .all();

  const countsByState = {
    pending: 0,
    leased: 0,
    posted: 0,
    failed: 0,
    dead_letter: 0,
    corrected: 0,
    replayed: 0,
  };
  for (const r of rows) {
    if (countsByState[r.status] !== undefined) countsByState[r.status] += 1;
  }

  return {
    countsByState,
    permanentlyRejected: rows.filter((r) => r.status === 'dead_letter'),
    correctedChains: rows.filter((r) => r.status === 'corrected' || r.correctsEventId != null),
    reconciled: rows
      .filter((r) => r.status === 'posted')
      .map((r) => ({
        outboxEventId: r.id,
        idempotencyKey: r.idempotencyKey,
        eventType: r.eventType,
        journalEntryId: r.journalEntryId,
        postedAt: r.postedAt,
        replayCount: r.replayCount,
      })),
  };
}
