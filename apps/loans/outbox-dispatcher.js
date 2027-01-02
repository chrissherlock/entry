/**
 * Entry.Loan Transactional Outbox Dispatcher & Control-Account Tie-Out
 * (`apps/loans/outbox-dispatcher.js`).
 */

import crypto from 'node:crypto';
import {
  utcNowIso,
  getCurrentTraceContext,
  runWithTraceContext,
} from '../../packages/shared-runtime/index.js';
import { createBooksOutboxAdapter, dispatchSharedOutbox, attachOutboxProvenance } from '../../packages/shared-outbox/index.js';

export const ALLOWED_LOAN_EVENT_TYPES = Object.freeze([
  'LOAN_OPENING_RECORDED',
  'LOAN_REPAYMENT_POSTED',
  'LOAN_INTEREST_ACCRUED',
  'LOAN_LIABILITY_RECLASSIFIED',
  'LOAN_MODIFIED_OR_EXTINGUISHED',
]);

export class LoanOutboxSecurityError extends Error {
  constructor(message, status = 400, code = 'LOAN_OUTBOX_ERROR') {
    super(message);
    this.name = 'LoanOutboxSecurityError';
    this.status = status;
    this.code = code;
  }
}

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
    requireExplicitIdempotencyKey = false,
    enforceEventAllowlist = false,
    actor = null,
    sourceActionRef = '',
    sourceRecordRef = '',
  } = {}
) {
  const cleanEventType = String(eventType || '').trim();
  if (enforceEventAllowlist && !ALLOWED_LOAN_EVENT_TYPES.includes(cleanEventType)) {
    throw new LoanOutboxSecurityError(
      `Event type "${cleanEventType}" is not an allowed Entry.Loan accounting event.`,
      400,
      'INVALID_LOAN_EVENT_TYPE'
    );
  }
  const explicitKey = typeof idempotencyKey === 'string' ? idempotencyKey.trim() : '';
  if (requireExplicitIdempotencyKey && explicitKey.length < 6) {
    throw new LoanOutboxSecurityError(
      'A stable caller-supplied idempotencyKey (min 6 characters) is required.',
      400,
      'IDEMPOTENCY_KEY_REQUIRED'
    );
  }
  const idem =
    explicitKey ||
    `ln_${String(cleanEventType || 'event').toLowerCase()}_${facilityId}_${crypto.randomBytes(4).toString('hex')}`;

  const existing = db
    .prepare('SELECT id, idempotency_key AS idempotencyKey, event_type AS eventType, status FROM loan_events_outbox WHERE idempotency_key = ?')
    .get(idem);
  if (existing) {
    return {
      outboxEventId: Number(existing.id),
      idempotencyKey: existing.idempotencyKey,
      eventType: existing.eventType,
      status: existing.status,
      idempotentReplay: true,
    };
  }

  const info = db
    .prepare(`
      INSERT INTO loan_events_outbox (
        idempotency_key, event_type, facility_id, aggregate_id, entity_id, ledger_id,
        effective_date, external_ref, description, payload_json, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
    `)
    .run(
      idem,
      cleanEventType,
      Number(facilityId || 0),
      Number(facilityId || 0),
      String(entityId || 'default'),
      Number(ledgerId || 1),
      String(effectiveDate).slice(0, 10),
      String(externalRef || ''),
      String(description || ''),
      JSON.stringify(payload ?? {})
    );
  const outboxEventId = Number(info.lastInsertRowid);
  attachOutboxProvenance(db, 'loan_events_outbox', outboxEventId, actor, {
    sourceActionRef: sourceActionRef || `loans.${cleanEventType.toLowerCase()}`,
    sourceRecordRef: sourceRecordRef || `loan_facilities:${Number(facilityId || 0)}`,
    sourceEventRef: `loan_events_outbox:${outboxEventId}`,
    fallbackSystemActorId: 'system:loans.internal',
  });
  return {
    outboxEventId,
    idempotencyKey: idem,
    eventType: cleanEventType,
    status: 'pending',
    idempotentReplay: false,
  };
}

/**
 * Deliver Loan's Books events through the shared, fenced outbox lifecycle.
 * Loan retains its five-attempt exponential retry policy and public result
 * counters while the Books adapter owns the ledger-event transport contract.
 */
export async function dispatchLoanOutbox(db, options = {}) {
  const parent = getCurrentTraceContext() || (options.traceContext ? { context: options.traceContext } : null);
  return runWithTraceContext(options.requestTracing || null, parent, async () => {
    if (!options.erpBooksBaseUrl) {
      throw new Error('erpBooksBaseUrl is required to dispatch Entry.Loan outbox events.');
    }
    const maxAttempts = Math.min(20, Math.max(1, Number(options.maxAttempts) || 5));
    const result = await dispatchSharedOutbox(db, {
      tableName: 'loan_events_outbox',
      sourceSystem: 'entry.loan',
      requestPrefix: 'req_ln',
      erpBooksBaseUrl: options.erpBooksBaseUrl,
      authHeaders: options.authHeaders || {},
      moduleGuid: options.moduleGuid || null,
      fetchImpl: options.fetchImpl || globalThis.fetch,
      limit: options.limit ?? 25,
      maxAttempts,
      leaseTtlSeconds: options.leaseTtlSeconds ?? 120,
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
          permanentRejectionCodes: [...NON_RETRYABLE_CODES],
        }),
        { maxErrorLength: 500 }
      ),
    });
    return {
      ...result,
      postedCount: result.posted,
      failedCount: result.failed,
      deadLetterCount: result.deadLettered,
    };
  });
}

/**
 * Standardized Tier 3 Reconciliation Contract (`control-reconciliation 1.1`, ADR-0006).
 */
export function getLoanControlBalances(
  db,
  {
    asOfDate = utcNowIso().slice(0, 10),
    moduleGuid = null,
    ledgerId = 1,
    entityId = null,
  } = {}
) {
  const cleanDate = String(asOfDate).slice(0, 10);
  const resolvedLedgerId = Number(ledgerId);
  if (!Number.isSafeInteger(resolvedLedgerId) || resolvedLedgerId <= 0) {
    throw new LoanOutboxSecurityError('A valid ledgerId is required for Loan control balances.', 400, 'LEDGER_ID_REQUIRED');
  }
  const cleanEntityId = entityId === null || entityId === undefined || String(entityId).trim() === ''
    ? null
    : String(entityId).trim();

  const facilityRows = cleanEntityId
    ? db.prepare('SELECT id FROM loan_facilities WHERE ledger_id = ? AND entity_id = ?').all(resolvedLedgerId, cleanEntityId)
    : db.prepare('SELECT id FROM loan_facilities WHERE ledger_id = ?').all(resolvedLedgerId);

  let principalCents = 0;
  for (const f of facilityRows) {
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

  const masterFacilities = cleanEntityId
    ? db.prepare(`
        SELECT id FROM loan_master_facilities
        WHERE ledger_id = ? AND entity_id = ? AND status != 'CLOSED'
      `).all(resolvedLedgerId, cleanEntityId)
    : db.prepare('SELECT id FROM loan_master_facilities WHERE ledger_id = ? AND status != ?').all(resolvedLedgerId, 'CLOSED');
  for (const mf of masterFacilities) {
    const tranches = db
      .prepare(`
        SELECT t.id, t.unamortized_fee_cents AS unamortizedFeeCents,
               (
                 SELECT s.closing_principal_cents
                 FROM loan_tranche_schedules s
                 WHERE s.tranche_id = t.id AND s.is_active = 1 AND s.period_date <= ?
                 ORDER BY s.period_date DESC, s.id DESC
                 LIMIT 1
               ) AS closingPrincipalCents
        FROM loan_tranches t
        WHERE t.facility_id = ? AND t.status = 'ACTIVE'
      `)
      .all(cleanDate, mf.id);
    for (const t of tranches) {
      if (t.closingPrincipalCents !== null && t.closingPrincipalCents !== undefined) {
        principalCents += Math.max(
          0,
          Number(t.closingPrincipalCents) - Number(t.unamortizedFeeCents || 0)
        );
      }
    }
  }

  const pendingRows = cleanEntityId
    ? db.prepare(`
        SELECT payload_json AS payloadJson FROM loan_events_outbox
        WHERE status IN ('pending', 'failed') AND effective_date <= ?
          AND ledger_id = ? AND entity_id = ?
      `).all(cleanDate, resolvedLedgerId, cleanEntityId)
    : db.prepare(`
        SELECT payload_json AS payloadJson FROM loan_events_outbox
        WHERE status IN ('pending', 'failed') AND effective_date <= ? AND ledger_id = ?
      `).all(cleanDate, resolvedLedgerId);
  let pendingNetCents = 0;
  for (const r of pendingRows) {
    try {
      pendingNetCents += Number(JSON.parse(r.payloadJson || '{}').amountCents || 0);
    } catch {
      // ignore malformed historical payload
    }
  }

  return {
    asOfDate: cleanDate,
    moduleKey: 'entry.loan',
    moduleGuid: moduleGuid || null,
    ledgerId: resolvedLedgerId,
    entityId: cleanEntityId,
    balances: [
      {
        controlAccountRole: 'LOAN_PRINCIPAL',
        subledgerBalanceCents: principalCents,
        subledgerBalance: Number((principalCents / 100).toFixed(2)),
        activeFacilityCount: facilityRows.length + masterFacilities.length,
        pendingOutboxCount: pendingRows.length,
        pendingOutboxNetCents: pendingNetCents,
      },
    ],
  };
}
