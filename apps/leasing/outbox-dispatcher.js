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
import { createBooksOutboxAdapter, dispatchSharedOutbox, attachOutboxProvenance, ensureOutboxTraceContextColumn } from '../../packages/shared-outbox/index.js';
import {
  withTransaction,
  utcNowIso,
  getCurrentTraceContext,
  recordCurrentTraceEvent,
  runWithTraceContext,
} from '../../packages/shared-runtime/index.js';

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

/**
 * Persistence adapter for Leasing's seven-state outbox. The shared lifecycle
 * owns attempts, leases and token fencing; this adapter preserves Leasing's
 * domain states, recovery diagnostics and per-contract ordering.
 */
export function createLeasingOutboxPersistenceAdapter(db, { workerId = 'shared-leasing-worker', maxAttempts = 5 } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new TypeError('Leasing database handle is required.');
  const attemptsLimit = Math.min(20, Math.max(1, Number(maxAttempts) || 5));
  let columns = new Set();
  const has = (name) => columns.has(name);
  return {
    name: 'leasing-outbox-sqlite',
    initialize() {
      columns = new Set(db.prepare('PRAGMA table_info(outbox_events)').all().map((column) => column.name));
      if (!columns.has('lease_token')) {
        db.exec('ALTER TABLE outbox_events ADD COLUMN lease_token TEXT DEFAULT NULL');
        columns.add('lease_token');
      }
      ensureOutboxTraceContextColumn(db, 'outbox_events');
      columns = new Set(db.prepare('PRAGMA table_info(outbox_events)').all().map((column) => column.name));
      return new Set(columns);
    },
    recoverExhausted({ now, maxAttempts: requestedMax }) {
      const limit = Math.min(attemptsLimit, Math.max(1, Number(requestedMax) || attemptsLimit));
      const result = withTransaction(db, () => db.prepare(`
        UPDATE outbox_events
        SET status = 'dead_letter', next_retry_at = NULL,
            last_error = COALESCE(NULLIF(last_error, ''), 'Maximum delivery attempts exhausted.'),
            rejection_code = COALESCE(rejection_code, 'MAX_ATTEMPTS_EXCEEDED'),
            lease_token = NULL, leased_by = NULL, leased_at = NULL, lease_expires_at = NULL
        WHERE status IN ('pending', 'replayed', 'failed', 'leased')
          AND attempts >= ?
          AND (status <> 'leased' OR lease_expires_at IS NULL OR lease_expires_at <= ?)
      `).run(limit, now));
      return Number(result.changes || 0);
    },
    listCandidates({ now, limit, ledgerId = null }) {
      const ledgerClause = Number.isSafeInteger(Number(ledgerId)) && Number(ledgerId) > 0 ? ' AND ledger_id = ?' : '';
      const params = [attemptsLimit, now, now, now, now, ...(ledgerClause ? [Number(ledgerId)] : []), limit];
      return db.prepare(`
        SELECT * FROM outbox_events
        WHERE (
          status IN ('pending', 'replayed')
          OR (status = 'failed' AND attempts < ? AND (next_retry_at IS NULL OR next_retry_at <= ?))
          OR (status = 'leased' AND (lease_expires_at IS NULL OR lease_expires_at <= ?))
        )
        AND (status <> 'leased' OR lease_expires_at IS NULL OR lease_expires_at <= ?)
        AND (lease_token IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)
        AND (contract_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM outbox_events AS prior
          WHERE prior.contract_id = outbox_events.contract_id
            AND prior.id < outbox_events.id
            AND prior.status NOT IN ('posted', 'corrected')
        ))${ledgerClause}
        ORDER BY id ASC LIMIT ?
      `).all(...params);
    },
    claim({ candidate, now, leaseExpiresAt, ledgerId = null }) {
      const ledgerClause = Number.isSafeInteger(Number(ledgerId)) && Number(ledgerId) > 0 ? ' AND ledger_id = ?' : '';
      return withTransaction(db, () => {
        if (candidate.contract_id !== null && candidate.contract_id !== undefined) {
          const predecessor = db.prepare(`
            SELECT 1 AS blocked FROM outbox_events
            WHERE contract_id = ? AND id < ? AND status NOT IN ('posted', 'corrected')
            LIMIT 1
          `).get(candidate.contract_id, candidate.id);
          if (predecessor) return null;
        }
        const token = crypto.randomUUID();
        const result = db.prepare(`
          UPDATE outbox_events
          SET status = 'leased', leased_by = ?, leased_at = ?, lease_expires_at = ?,
              lease_token = ?, attempts = attempts + 1
          WHERE id = ?
            AND (
              status IN ('pending', 'replayed')
              OR (status = 'failed' AND attempts < ? AND (next_retry_at IS NULL OR next_retry_at <= ?))
              OR (status = 'leased' AND (lease_expires_at IS NULL OR lease_expires_at <= ?))
            )
            AND (status <> 'leased' OR lease_expires_at IS NULL OR lease_expires_at <= ?)
            AND (lease_token IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)
            ${ledgerClause}
        `).run(workerId, now, leaseExpiresAt, token, candidate.id, attemptsLimit, now, now, now, now, ...(ledgerClause ? [Number(ledgerId)] : []));
        if (Number(result.changes || 0) !== 1) return null;
        return { ...db.prepare('SELECT * FROM outbox_events WHERE id = ?').get(candidate.id), _leaseToken: token };
      });
    },
    updateClaimed({ id, leaseToken, assignments, values = [], metadata = null, onCommitted = null }) {
      if (!Array.isArray(assignments) || assignments.length === 0) throw new Error('Leasing claimed update requires assignments.');
      const nextAssignments = [...assignments];
      const nextValues = [...values];
      if (has('leased_by')) nextAssignments.push('leased_by = NULL');
      if (has('leased_at')) nextAssignments.push('leased_at = NULL');
      if (metadata && has('http_status')) {
        nextAssignments.push('http_status = ?');
        nextValues.push(Number.isInteger(metadata.httpStatus) ? metadata.httpStatus : (metadata.kind === 'dead_letter' ? 400 : null));
      }
      if (metadata && has('rejection_code')) {
        nextAssignments.push('rejection_code = ?');
        nextValues.push(metadata.kind === 'posted' ? null : (metadata.code || (metadata.kind === 'dead_letter' ? 'PERMANENT_REJECTION' : null)));
      }
      if (metadata && has('rejection_details_json')) {
        nextAssignments.push('rejection_details_json = ?');
        nextValues.push(metadata.details ? JSON.stringify(metadata.details) : null);
      }
      return withTransaction(db, () => {
        const result = db.prepare(`UPDATE outbox_events SET ${nextAssignments.join(', ')} WHERE id = ? AND lease_token = ?`)
          .run(...nextValues, id, leaseToken);
        const changed = Number(result.changes || 0);
        if (changed === 1 && typeof onCommitted === 'function') onCommitted();
        return changed;
      });
    },
  };
}

/**
 * Dispatch Leasing's Books events through the shared lifecycle while retaining
 * Leasing-specific status, rejection diagnostics, replay and correction APIs.
 */
export async function dispatchLeasingOutbox(db, options = {}) {
  const parent = getCurrentTraceContext() || (options.traceContext ? { context: options.traceContext } : null);
  const workerId = options.workerId || `worker_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
  return runWithTraceContext(options.requestTracing || null, parent, async () => {
    if (!options.erpBooksBaseUrl) throw new Error('erpBooksBaseUrl is required to dispatch leasing outbox events.');
    const maxAttempts = Math.min(20, Math.max(1, Number(options.maxAttempts) || 5));
    const result = await dispatchSharedOutbox(db, {
      tableName: 'outbox_events',
      sourceSystem: 'erp.leasing',
      requestPrefix: 'req_lease',
      erpBooksBaseUrl: options.erpBooksBaseUrl,
      authHeaders: options.authHeaders || {},
      moduleGuid: options.moduleGuid || null,
      fetchImpl: options.fetchImpl || globalThis.fetch,
      limit: options.limit ?? 25,
      maxAttempts,
      leaseTtlSeconds: options.leaseTtlSeconds ?? 60,
      requestTimeoutMs: options.requestTimeoutMs ?? 30000,
      retryPolicy: {
        maxAttempts,
        nextRetryAt: ({ attempt, now }) => new Date(
          now.getTime() + Math.min(300, Math.pow(2, attempt) * 5) * 1000
        ).toISOString(),
        isPermanentFailure: ({ error }) => Boolean(error?.nonRetryable),
      },
      deliveryAdapter: Object.assign(
        createBooksOutboxAdapter({
          erpBooksBaseUrl: options.erpBooksBaseUrl,
          permanentRejectionCodes: [...NON_RETRYABLE_REJECTION_CODES],
        }),
        { maxErrorLength: 500 }
      ),
      persistenceAdapter: createLeasingOutboxPersistenceAdapter(db, { workerId, maxAttempts }),
    });
    return {
      workerId,
      processed: result.processed,
      posted: result.posted,
      failed: result.failed,
      deadLettered: result.deadLettered,
      results: result.results.map((item) => ({
        ...item,
        ...(item.eventId !== undefined ? { ledgerEventId: item.eventId } : {}),
      })),
    };
  });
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
          leased_by = NULL, leased_at = NULL, lease_expires_at = NULL, lease_token = NULL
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
    attachOutboxProvenance(
      db,
      'outbox_events',
      createdId,
      actorId ? { id: String(actorId), type: 'human', label: String(actorId) } : null,
      {
        sourceActionRef: 'leasing.outbox.correct',
        sourceRecordRef: `outbox_events:${id}`,
        sourceEventRef: `outbox_events:${createdId}`,
        parentEventRef: orig.idempotencyKey,
        reason: cleanReason,
        fallbackSystemActorId: 'system:leasing.correction',
      }
    );
    db.prepare(`
      UPDATE outbox_events
      SET status = 'corrected', superseded_by_event_id = ?,
          correction_reason = ?, corrected_by = ?, corrected_at = ?,
          next_retry_at = NULL, leased_by = NULL, leased_at = NULL, lease_expires_at = NULL, lease_token = NULL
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
             ledger_event_id AS ledgerEventId,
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
        ledgerEventId: r.ledgerEventId,
        journalEntryId: r.journalEntryId,
        postedAt: r.postedAt,
        replayCount: r.replayCount,
      })),
  };
}
