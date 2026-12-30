/**
 * Books Transactional Governance Audit Intent Producer & Shared Outbox Dispatcher (#605, #603).
 *
 * Commits immutable v2 governance audit envelopes atomically with Books mutations
 * (books_governance_audit_events + books_governance_audit_outbox, Books migration v9),
 * dispatches via packages/shared-outbox/index.js (`dispatchSharedOutbox`) to
 * `erpStore.receiveBooksGovernanceAuditIntent()`, and records ERP receipt IDs only
 * inside the lease-fenced `onPosted` callback.
 */

import crypto from 'node:crypto';
import { utcNowIso } from '../../../packages/shared-runtime/index.js';
import {
  GOVERNANCE_AUDIT_TARGET_KINDS,
  GovernanceAuditError,
  computeGovernanceEnvelopeHash,
  validateGovernanceAuditEnvelope,
} from '../shared/governance-audit-contract.js';
import {
  createSqliteOutboxPersistenceAdapter,
  dispatchSharedOutbox,
} from '../../../packages/shared-outbox/index.js';

export const GOVERNANCE_AUDIT_OUTBOX_TABLE = 'books_governance_audit_outbox';
export const GOVERNANCE_AUDIT_EVENTS_TABLE = 'books_governance_audit_events';

export class GovernanceAuditOutboxError extends Error {
  constructor(message, status = 500, code = 'GOVERNANCE_AUDIT_OUTBOX_ERROR', details = null) {
    super(message);
    this.name = 'GovernanceAuditOutboxError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function normalizeActorForEnvelope(actor) {
  if (actor && typeof actor === 'object') {
    const username = String(actor.username || actor.email || actor.name || 'system').trim() || 'system';
    const id = Number.isSafeInteger(Number(actor.id)) && Number(actor.id) > 0 ? Number(actor.id) : null;
    return { id, username };
  }
  const username = typeof actor === 'string' && actor.trim() ? actor.trim() : 'system';
  return { id: null, username };
}

export function buildGovernanceAuditEnvelope({
  targetKind,
  sourceEventId = null,
  ledgerId,
  accountId,
  scope = null,
  actor = 'system',
  activeDuty = 'admin',
  reason = 'Control account governance change',
  occurredAt = null,
  requestId = null,
  correlationId = null,
  before,
  after,
  roleId,
  assignmentRef,
  scopeKey,
}) {
  const cleanTargetKind = String(targetKind || '').trim();
  const isRoleAssignment = cleanTargetKind === GOVERNANCE_AUDIT_TARGET_KINDS.CONTROL_ACCOUNT_ROLE_ASSIGNMENT;
  const eventType = isRoleAssignment
    ? 'books.control_account.role_assigned'
    : 'books.control_account.configured';

  const resolvedSourceEventId = String(sourceEventId || `gov_${crypto.randomBytes(12).toString('hex')}`).trim();
  const resolvedRequestId = String(requestId || `req_gov_${crypto.randomBytes(8).toString('hex')}`).trim();
  const resolvedCorrelationId = String(correlationId || resolvedRequestId).trim();
  const resolvedOccurredAt = String(occurredAt || utcNowIso()).trim();
  const resolvedScope = scope && typeof scope === 'object'
    ? {
        ledgerRef: String(scope.ledgerRef || '').trim(),
        entityRef: String(scope.entityRef || '').trim(),
        ownershipAssignmentRef: String(scope.ownershipAssignmentRef || '').trim(),
        ownershipVersion: Number(scope.ownershipVersion),
      }
    : {
        ledgerRef: `ldg_${Number(ledgerId)}`,
        entityRef: `ae_ledger_${Number(ledgerId)}`,
        ownershipAssignmentRef: `own_ledger_${Number(ledgerId)}`,
        ownershipVersion: 1,
      };

  const base = {
    schemaVersion: 2,
    targetKind: cleanTargetKind,
    eventType,
    sourceEventId: resolvedSourceEventId,
    scope: resolvedScope,
    target: { type: 'account', id: String(accountId) },
    actor: normalizeActorForEnvelope(actor),
    activeDuty: String(activeDuty || 'admin').trim(),
    reason: String(reason || '').trim(),
    occurredAt: resolvedOccurredAt,
    requestId: resolvedRequestId,
    correlationId: resolvedCorrelationId,
    before,
    after,
    ...(isRoleAssignment
      ? {
          roleId,
          assignmentRef,
          scopeKey: scopeKey ?? '',
        }
      : {}),
  };

  const envelope = {
    ...base,
    payloadHash: computeGovernanceEnvelopeHash(base),
  };

  // Validate strictly before persisting so invalid envelopes never enter the outbox
  validateGovernanceAuditEnvelope(envelope);
  return envelope;
}

/**
 * Persists an immutable governance audit event and its mutable shared-outbox row
 * inside the caller's active Books SQLite transaction.
 */
export function recordGovernanceAuditIntentInTransaction(db, { ledgerId, accountId, envelope }) {
  const validated = validateGovernanceAuditEnvelope(envelope);
  const numericLedgerId = Number(ledgerId);
  const numericAccountId = Number(accountId);
  if (!Number.isSafeInteger(numericLedgerId) || numericLedgerId <= 0) {
    throw new GovernanceAuditOutboxError('Valid positive ledgerId is required.', 422, 'GOVERNANCE_AUDIT_INVALID_LEDGER');
  }
  if (!Number.isSafeInteger(numericAccountId) || numericAccountId <= 0) {
    throw new GovernanceAuditOutboxError('Valid positive accountId is required.', 422, 'GOVERNANCE_AUDIT_INVALID_ACCOUNT');
  }

  const now = utcNowIso();
  const payloadJson = JSON.stringify(envelope);

  db.prepare(`
    INSERT INTO ${GOVERNANCE_AUDIT_EVENTS_TABLE} (
      source_event_id, schema_version, target_kind, event_type,
      ledger_id, account_id, payload_hash, payload_json, occurred_at, created_at
    ) VALUES (?, 2, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    validated.sourceEventId,
    validated.targetKind,
    validated.eventType,
    numericLedgerId,
    numericAccountId,
    validated.payloadHash,
    payloadJson,
    validated.occurredAt,
    now
  );

  const outboxInfo = db.prepare(`
    INSERT INTO ${GOVERNANCE_AUDIT_OUTBOX_TABLE} (
      source_event_id, idempotency_key, event_type, ledger_id, aggregate_id,
      payload_json, status, attempts, last_error, replay_count, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, '', 0, ?, ?)
  `).run(
    validated.sourceEventId,
    validated.sourceEventId,
    validated.eventType,
    numericLedgerId,
    `account:${numericAccountId}`,
    payloadJson,
    now,
    now
  );

  return {
    outboxId: Number(outboxInfo.lastInsertRowid),
    sourceEventId: validated.sourceEventId,
    targetKind: validated.targetKind,
    eventType: validated.eventType,
    payloadHash: validated.payloadHash,
    status: 'pending',
    occurredAt: validated.occurredAt,
  };
}

/**
 * Destination adapter for `dispatchSharedOutbox` targeting the trusted local ERP
 * governance audit receiver (`erpStore.receiveBooksGovernanceAuditIntent`).
 */
export function createErpGovernanceAuditDeliveryAdapter({ erpStore } = {}) {
  if (!erpStore || typeof erpStore.receiveBooksGovernanceAuditIntent !== 'function') {
    throw new GovernanceAuditOutboxError(
      'A valid erpStore with receiveBooksGovernanceAuditIntent() is required for governance audit delivery.',
      500,
      'GOVERNANCE_AUDIT_ADAPTER_REQUIRED'
    );
  }

  return {
    name: 'erp-governance-audit-receiver',
    requiresAccountingContext: false,
    addsBooksColumns: false,
    clearLastErrorValue: '',
    async deliver({ payload }) {
      try {
        const receipt = erpStore.receiveBooksGovernanceAuditIntent(payload);
        return { ok: true, status: 200, body: receipt };
      } catch (err) {
        if (err instanceof GovernanceAuditError) {
          return {
            ok: false,
            status: Number(err.status) || 422,
            body: {
              error: err.message,
              code: err.code || 'GOVERNANCE_AUDIT_REJECTED',
              details: err.details || null,
            },
          };
        }
        return {
          ok: false,
          status: 503,
          body: {
            error: String(err?.message || err),
            code: err?.code || 'ERP_RECEIVER_UNAVAILABLE',
          },
        };
      }
    },
    validateAcknowledgement(body) {
      if (
        !body ||
        typeof body !== 'object' ||
        typeof body.receiptRef !== 'string' ||
        !body.receiptRef.trim() ||
        !Number.isSafeInteger(Number(body.auditLogId)) ||
        Number(body.auditLogId) <= 0
      ) {
        const err = new Error('ERP governance audit receiver returned an invalid or incomplete receipt.');
        err.code = 'INVALID_ERP_GOVERNANCE_RECEIPT';
        throw err;
      }
      return {
        receiptRef: body.receiptRef.trim(),
        auditLogId: Number(body.auditLogId),
        sourceEventId: String(body.sourceEventId || ''),
        idempotentReplay: Boolean(body.idempotentReplay),
      };
    },
    isPermanentRejection(status, code) {
      if (Number(status) === 409 && String(code) === 'GOVERNANCE_AUDIT_HASH_CONFLICT') return true;
      if ([400, 403, 404, 422].includes(Number(status))) return true;
      return false;
    },
  };
}

/**
 * Dispatches pending/retryable Books governance audit intents through `dispatchSharedOutbox`.
 * Persists `erp_receipt_ref` and `erp_audit_log_id` ONLY inside the lease-fenced `onPosted` callback.
 */
export async function dispatchGovernanceAuditOutbox(
  db,
  {
    erpStore = null,
    deliveryAdapter = null,
    persistenceAdapter = null,
    limit = 25,
    ledgerId = null,
    maxAttempts = 5,
    leaseTtlSeconds = 120,
    nowProvider = () => new Date(),
    randomProvider = Math.random,
    retryPolicy = null,
    requestTracing = null,
    onDeadLetter = null,
  } = {}
) {
  const activeAdapter = deliveryAdapter || createErpGovernanceAuditDeliveryAdapter({ erpStore });
  const activePersistence =
    persistenceAdapter ||
    createSqliteOutboxPersistenceAdapter({
      db,
      tableName: GOVERNANCE_AUDIT_OUTBOX_TABLE,
      leaseTokenColumn: 'lease_token',
      leaseExpiresAtColumn: 'lease_expires_at',
      includeBooksColumns: false,
    });

  return dispatchSharedOutbox(db, {
    tableName: GOVERNANCE_AUDIT_OUTBOX_TABLE,
    sourceSystem: 'entry.books',
    requestPrefix: 'req_gov_audit',
    deliveryAdapter: activeAdapter,
    persistenceAdapter: activePersistence,
    limit,
    ledgerId,
    maxAttempts,
    leaseTtlSeconds,
    nowProvider,
    randomProvider,
    retryPolicy,
    requestTracing,
    onDeadLetter,
    onPosted: (evt, _payload, _body, acknowledgement) => {
      db.prepare(`
        UPDATE ${GOVERNANCE_AUDIT_OUTBOX_TABLE}
        SET erp_receipt_ref = ?, erp_audit_log_id = ?, updated_at = ?
        WHERE id = ?
      `).run(
        acknowledgement.receiptRef,
        acknowledgement.auditLogId,
        utcNowIso(),
        evt.id
      );
    },
  });
}

export function listGovernanceAuditOutbox(db, { status = null, ledgerId = null, limit = 100 } = {}) {
  const clauses = [];
  const params = [];
  if (status) {
    clauses.push('o.status = ?');
    params.push(String(status));
  }
  if (ledgerId !== null && ledgerId !== undefined && Number.isSafeInteger(Number(ledgerId))) {
    clauses.push('o.ledger_id = ?');
    params.push(Number(ledgerId));
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
  return db
    .prepare(`
      SELECT
        o.id, o.source_event_id AS sourceEventId, e.target_kind AS targetKind,
        o.event_type AS eventType, o.ledger_id AS ledgerId, e.account_id AS accountId,
        e.payload_hash AS payloadHash, o.status, o.attempts, o.next_retry_at AS nextRetryAt,
        o.lease_token AS leaseToken, o.lease_expires_at AS leaseExpiresAt,
        o.erp_receipt_ref AS erpReceiptRef, o.erp_audit_log_id AS erpAuditLogId,
        o.last_error AS lastError, o.replay_count AS replayCount,
        o.posted_at AS postedAt, e.occurred_at AS occurredAt,
        o.created_at AS createdAt, o.updated_at AS updatedAt
      FROM ${GOVERNANCE_AUDIT_OUTBOX_TABLE} o
      JOIN ${GOVERNANCE_AUDIT_EVENTS_TABLE} e ON e.source_event_id = o.source_event_id
      ${where}
      ORDER BY o.id ASC
      LIMIT ?
    `)
    .all(...params, safeLimit);
}

export function getGovernanceAuditOutboxSummary(db, { ledgerId = null } = {}) {
  const hasLedger = ledgerId !== null && ledgerId !== undefined && Number.isSafeInteger(Number(ledgerId));
  const rows = db
    .prepare(`
      SELECT status, COUNT(*) AS count
      FROM ${GOVERNANCE_AUDIT_OUTBOX_TABLE}
      ${hasLedger ? 'WHERE ledger_id = ?' : ''}
      GROUP BY status
    `)
    .all(...(hasLedger ? [Number(ledgerId)] : []));
  const summary = { pending: 0, failed: 0, posted: 0, dead_letter: 0, total: 0 };
  for (const row of rows) {
    const count = Number(row.count || 0);
    if (Object.prototype.hasOwnProperty.call(summary, row.status)) summary[row.status] = count;
    summary.total += count;
  }
  return summary;
}

/**
 * Safely re-queues a dead_letter or failed governance audit intent for replay
 * without mutating any immutable event envelope field.
 */
export function replayDeadLetterGovernanceAuditIntent(db, sourceEventId) {
  const cleanId = String(sourceEventId || '').trim();
  if (!cleanId) {
    throw new GovernanceAuditOutboxError('sourceEventId is required for replay.', 422, 'GOVERNANCE_AUDIT_INVALID_EVENT_ID');
  }
  const existing = db
    .prepare(`SELECT id, status, replay_count AS replayCount FROM ${GOVERNANCE_AUDIT_OUTBOX_TABLE} WHERE source_event_id = ?`)
    .get(cleanId);
  if (!existing) {
    throw new GovernanceAuditOutboxError(`Governance audit intent "${cleanId}" not found.`, 404, 'GOVERNANCE_AUDIT_NOT_FOUND');
  }
  if (existing.status === 'posted') {
    throw new GovernanceAuditOutboxError(`Governance audit intent "${cleanId}" is already posted.`, 409, 'GOVERNANCE_AUDIT_ALREADY_POSTED');
  }
  const now = utcNowIso();
  db.prepare(`
    UPDATE ${GOVERNANCE_AUDIT_OUTBOX_TABLE}
    SET status = 'pending',
        attempts = 0,
        next_retry_at = NULL,
        lease_token = NULL,
        lease_expires_at = NULL,
        last_error = '',
        replay_count = replay_count + 1,
        updated_at = ?
    WHERE id = ?
  `).run(now, existing.id);
  return {
    sourceEventId: cleanId,
    status: 'pending',
    replayCount: Number(existing.replayCount || 0) + 1,
  };
}
