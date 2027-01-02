/**
 * Entry.Receivables O2C service.
 *
 * Operational state and its Books event are committed together. This service
 * never writes to Books tables and never accepts caller-supplied journal lines.
 */
import crypto from 'node:crypto';
import { dispatchSharedOutbox, attachOutboxProvenance } from '../../packages/shared-outbox/index.js';
import { withTransaction, utcNowIso } from '../../packages/shared-runtime/index.js';
import {
  validateProjectBillingInvoiceRequestPayload,
  validateProjectBillingCreditNoteRequestPayload,
} from '../../src/models/shared/cross-module-contracts.js';

export class ReceivablesError extends Error {
  constructor(message, status = 400, code = 'RECEIVABLES_ERROR', details = null) {
    super(message);
    this.name = 'ReceivablesError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function normalizeCustomerName(raw) {
  return String(raw || '')
    .normalize('NFKC')
    .toUpperCase()
    .replace(/^THE\s+/, '')
    .replace(/\b(PTY|LTD|LIMITED|INC|LLC|CORP|CO)\b\.?/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function dateOnly(value, label) {
  const raw = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    throw new ReceivablesError(`${label} must be an ISO date (YYYY-MM-DD).`, 400, 'INVALID_DATE');
  }
  const date = new Date(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw) {
    throw new ReceivablesError(`${label} is not a valid calendar date.`, 400, 'INVALID_DATE');
  }
  return raw;
}

function addDays(date, days) {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(later, earlier) {
  return Math.floor((Date.parse(`${later}T00:00:00.000Z`) - Date.parse(`${earlier}T00:00:00.000Z`)) / 86400000);
}

function nonNegativeCents(value, label) {
  const cents = Number(value);
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new ReceivablesError(`${label} must be a non-negative integer number of cents.`, 400, 'INVALID_AMOUNT');
  }
  return cents;
}

function normalizeAuditActor(actor) {
  if (typeof actor === 'string') {
    const id = actor.trim().slice(0, 160);
    return id
      ? { type: 'human', id, label: id, role: '', duty: '' }
      : { type: 'system', id: 'receivables.internal', label: 'Receivables internal operation', role: '', duty: 'system' };
  }
  const type = String(actor?.type || 'system').toLowerCase();
  if (!['human', 'service_token', 'integration', 'system'].includes(type)) {
    throw new ReceivablesError('Audit actor type is invalid.', 400, 'INVALID_AUDIT_ACTOR');
  }
  const id = String(actor?.id || '').trim().slice(0, 160);
  if (!id) throw new ReceivablesError('A stable audit actor identity is required.', 400, 'AUDIT_ACTOR_REQUIRED');
  return {
    type, id,
    label: String(actor?.label || id).trim().slice(0, 200),
    role: String(actor?.role || '').trim().slice(0, 80),
    duty: String(actor?.duty || '').trim().slice(0, 40),
  };
}

function positiveInteger(value, label, { min = 1, max = 3650 } = {}) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw new ReceivablesError(`${label} must be an integer between ${min} and ${max}.`, 400, 'INVALID_VALUE');
  }
  return n;
}

export function calculateInvoiceLineTotalCents(quantityMilli, unitPriceCents) {
  const quantity = BigInt(positiveInteger(quantityMilli, 'quantityMilli', { min: 1, max: 1000000000 }));
  const unitPrice = BigInt(nonNegativeCents(unitPriceCents, 'unitPriceCents'));
  const numerator = quantity * unitPrice;
  const rounded = (numerator + 500n) / 1000n;
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ReceivablesError('Invoice line total exceeds the supported safe integer range.', 400, 'AMOUNT_OVERFLOW');
  }
  return Number(rounded);
}

/**
 * Create the Entry.Receivables domain service for customers, invoices, receipts, credit exceptions, and outbox events.
 *
 * @param {import('node:sqlite').DatabaseSync} db - Receivables module SQLite database handle.
 * @param {{
 *   getLedgerCurrency?: (ledgerId: number) => string,
 *   getTaxCodeVersion?: Function|null,
 *   now?: () => string,
 * }} [options={}] - Optional currency resolver, tax-code resolver, and clock override.
 * @returns {Record<string, Function>} Receivables service API.
 * @throws {ReceivablesError} When customer, invoice, credit-exception, or state-transition invariants fail.
 */
export function createReceivablesService(db, { getLedgerCurrency = () => 'AUD', getTaxCodeVersion = null, now = utcNowIso } = {}) {
  // Only dedicated service operations can mint these unforgeable workflow contexts.
  const CREDIT_EXCEPTION_INTERNAL_TOKEN = Symbol('receivables-credit-exception-preparation');
  const CREDIT_EXCEPTION_EXECUTION_TOKEN = Symbol('receivables-credit-exception-execution');
  function appendOperationalAudit({
    ledgerId, entityId = 'default', actor, action, subjectType, subjectId,
    customerId = null, outboxId = null, requestId = '', traceId = '', reason = '',
    before = null, after,
  }) {
    const principal = normalizeAuditActor(actor);
    const info = db.prepare(`
      INSERT INTO ar_operational_audit (
        ledger_id, entity_id, actor_type, actor_id, actor_label, actor_role, actor_duty,
        action, subject_type, subject_id, outbox_id, customer_id, request_id, trace_id, reason,
        before_json, after_json, occurred_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      Number(ledgerId || 1), String(entityId || 'default').slice(0, 80),
      principal.type, principal.id, principal.label, principal.role, principal.duty,
      String(action).slice(0, 100), String(subjectType).slice(0, 60), Number(subjectId),
      outboxId === null ? null : Number(outboxId),
      customerId === null ? null : Number(customerId),
      String(requestId || '').slice(0, 120), String(traceId || '').slice(0, 128),
      String(reason || '').slice(0, 500),
      before === null ? null : JSON.stringify(before), JSON.stringify(after),
      String(now())
    );
    return Number(info.lastInsertRowid);
  }

  function listOperationalAudit(ledgerId = 1, {
    customerId = null, subjectType = null, subjectId = null, limit = 100,
  } = {}) {
    const clauses = ['ledger_id = ?'];
    const params = [Number(ledgerId || 1)];
    if (customerId !== null && customerId !== '') {
      clauses.push('customer_id = ?'); params.push(Number(customerId));
    }
    if (subjectType) { clauses.push('subject_type = ?'); params.push(String(subjectType).slice(0, 60)); }
    if (subjectId !== null && subjectId !== '') {
      clauses.push('subject_id = ?'); params.push(Number(subjectId));
    }
    params.push(Math.min(200, Math.max(1, Number(limit || 100))));
    return db.prepare(`
      SELECT id, ledger_id AS ledgerId, entity_id AS entityId,
        actor_type AS actorType, actor_id AS actorId, actor_label AS actorLabel,
        actor_role AS actorRole, actor_duty AS actorDuty, action,
        subject_type AS subjectType, subject_id AS subjectId, outbox_id AS outboxId, customer_id AS customerId,
        request_id AS requestId, trace_id AS traceId, reason,
        before_json AS beforeJson, after_json AS afterJson, occurred_at AS occurredAt
      FROM ar_operational_audit
      WHERE ${clauses.join(' AND ')}
      ORDER BY occurred_at DESC, id DESC LIMIT ?
    `).all(...params).map((row) => ({
      ...row,
      before: row.beforeJson ? JSON.parse(row.beforeJson) : null,
      after: JSON.parse(row.afterJson),
      beforeJson: undefined,
      afterJson: undefined,
    }));
  }

  function creditLimitPolicyRow(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      version: Number(row.version),
      mode: String(row.mode),
      effectiveFrom: String(row.effectiveFrom),
      effectiveTo: row.effectiveTo || null,
      changedBy: String(row.changedBy),
      changeReason: String(row.changeReason),
      closedBy: String(row.closedBy || ''),
      closeReason: String(row.closeReason || ''),
      createdAt: String(row.createdAt),
    };
  }

  function listCreditLimitPolicies(ledgerId = 1) {
    const ledger = positiveInteger(ledgerId, 'ledgerId', { min: 1, max: Number.MAX_SAFE_INTEGER });
    return db.prepare(`
      SELECT id, ledger_id AS ledgerId, version, mode,
        effective_from AS effectiveFrom, effective_to AS effectiveTo,
        changed_by AS changedBy, change_reason AS changeReason,
        closed_by AS closedBy, close_reason AS closeReason, created_at AS createdAt
      FROM ar_credit_limit_policies
      WHERE ledger_id = ?
      ORDER BY version DESC
    `).all(ledger).map(creditLimitPolicyRow);
  }

  function creditExceptionDecisionRow(row) {
    if (!row || !row.decisionId) return null;
    return {
      id: Number(row.decisionId),
      value: String(row.decision),
      actor: {
        type: String(row.decisionActorType),
        id: String(row.decisionActorId),
        label: String(row.decisionActorLabel || ''),
        role: String(row.decisionActorRole || ''),
        duty: String(row.decisionActorDuty || ''),
      },
      reason: String(row.decisionReasonText),
      decidedAt: String(row.decisionAt),
      requestId: String(row.decisionRequestId || ''),
      traceId: String(row.decisionTraceId || ''),
    };
  }

  function creditExceptionRequestRow(row) {
    if (!row) return null;
    const decision = creditExceptionDecisionRow(row);
    const decisionStatus = decision?.value === 'APPROVE'
      ? (row.status === 'PENDING_APPROVAL' ? 'APPROVED_PENDING_EXECUTION' : String(row.status))
      : decision?.value === 'REJECT' ? 'REJECTED' : String(row.status);
    return {
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      entityId: String(row.entityId),
      customerId: Number(row.customerId),
      invoiceNumber: String(row.invoiceNumber),
      policy: {
        id: Number(row.policyId),
        version: Number(row.policyVersion),
        mode: String(row.policyMode),
        effectiveFrom: String(row.policyEffectiveFrom),
        effectiveTo: row.policyEffectiveTo || null,
      },
      invoiceSnapshot: JSON.parse(String(row.invoiceSnapshotJson)),
      breachSnapshot: JSON.parse(String(row.breachSnapshotJson)),
      reason: String(row.requestReason),
      status: String(row.status),
      decisionStatus,
      decision,
      preparedBy: String(row.preparedBy),
      preparedAt: String(row.preparedAt),
      decidedBy: String(row.decidedBy || ''),
      decidedAt: row.decidedAt || null,
      decisionReason: String(row.decisionReason || ''),
      invoiceId: row.invoiceId === null || row.invoiceId === undefined ? null : Number(row.invoiceId),
      requestId: String(row.requestId || ''),
      traceId: String(row.traceId || ''),
      createdAt: String(row.createdAt),
    };
  }

  const CREDIT_EXCEPTION_REQUEST_SELECT = `
    SELECT r.id, r.ledger_id AS ledgerId, r.entity_id AS entityId,
      r.customer_id AS customerId, r.invoice_number AS invoiceNumber,
      r.policy_id AS policyId, r.policy_version AS policyVersion,
      p.mode AS policyMode, r.policy_effective_from AS policyEffectiveFrom,
      r.policy_effective_to AS policyEffectiveTo,
      r.invoice_snapshot_json AS invoiceSnapshotJson,
      r.breach_snapshot_json AS breachSnapshotJson,
      r.request_reason AS requestReason, r.status,
      r.prepared_by AS preparedBy, r.prepared_at AS preparedAt,
      r.decided_by AS decidedBy, r.decided_at AS decidedAt,
      r.decision_reason AS decisionReason, r.invoice_id AS invoiceId,
      r.request_id AS requestId, r.trace_id AS traceId, r.created_at AS createdAt,
      d.id AS decisionId, d.decision AS decision,
      d.actor_type AS decisionActorType, d.actor_id AS decisionActorId,
      d.actor_label AS decisionActorLabel, d.actor_role AS decisionActorRole,
      d.actor_duty AS decisionActorDuty, d.reason AS decisionReasonText,
      d.decided_at AS decisionAt, d.operation_request_id AS decisionRequestId,
      d.trace_id AS decisionTraceId
    FROM ar_credit_exception_requests r
    JOIN ar_credit_limit_policies p
      ON p.id = r.policy_id AND p.ledger_id = r.ledger_id
      AND p.version = r.policy_version
    LEFT JOIN ar_credit_exception_decisions d
      ON d.request_id = r.id AND d.ledger_id = r.ledger_id
  `;

  function listCreditLimitExceptionRequests(ledgerId = 1, {
    status = 'PENDING_APPROVAL', limit = 50, beforeId = null,
  } = {}) {
    const ledger = positiveInteger(ledgerId, 'ledgerId', { min: 1, max: Number.MAX_SAFE_INTEGER });
    const cleanStatus = String(status || 'PENDING_APPROVAL').trim().toUpperCase();
    if (!['PENDING_APPROVAL', 'APPROVED_PENDING_EXECUTION', 'APPROVED', 'REJECTED', 'STALE', 'ALL'].includes(cleanStatus)) {
      throw new ReceivablesError(
        'status must be PENDING_APPROVAL, APPROVED_PENDING_EXECUTION, APPROVED, REJECTED, STALE or ALL.',
        400,
        'INVALID_CREDIT_EXCEPTION_STATUS'
      );
    }
    const pageSize = positiveInteger(limit, 'limit', { min: 1, max: 100 });
    const cursor = beforeId === null || beforeId === undefined || beforeId === ''
      ? null
      : positiveInteger(beforeId, 'beforeId', { min: 1, max: Number.MAX_SAFE_INTEGER });
    const rows = db.prepare(`
      ${CREDIT_EXCEPTION_REQUEST_SELECT}
      WHERE r.ledger_id = ?
        AND (? = 'ALL' OR
          CASE
            WHEN r.status = 'PENDING_APPROVAL' AND d.decision = 'APPROVE' THEN 'APPROVED_PENDING_EXECUTION'
            WHEN r.status = 'PENDING_APPROVAL' AND d.id IS NULL THEN 'PENDING_APPROVAL'
            ELSE r.status
          END = ?)
        AND (? IS NULL OR r.id < ?)
      ORDER BY r.id DESC
      LIMIT ?
    `).all(ledger, cleanStatus, cleanStatus, cursor, cursor, pageSize + 1);
    const hasMore = rows.length > pageSize;
    const page = rows.slice(0, pageSize).map(creditExceptionRequestRow);
    return {
      requests: page,
      nextCursor: hasMore && page.length ? String(page[page.length - 1].id) : null,
      hasMore,
    };
  }

  function getCreditLimitExceptionRequest(ledgerId = 1, requestId) {
    const ledger = positiveInteger(ledgerId, 'ledgerId', { min: 1, max: Number.MAX_SAFE_INTEGER });
    const id = positiveInteger(requestId, 'requestId', { min: 1, max: Number.MAX_SAFE_INTEGER });
    const row = db.prepare(`
      ${CREDIT_EXCEPTION_REQUEST_SELECT}
      WHERE r.ledger_id = ? AND r.id = ?
      LIMIT 1
    `).get(ledger, id);
    if (!row) {
      throw new ReceivablesError('Credit-exception request not found.', 404, 'CREDIT_EXCEPTION_REQUEST_NOT_FOUND');
    }
    return creditExceptionRequestRow(row);
  }

  function getEffectiveCreditLimitPolicy(ledgerId = 1, asOfDate = String(now()).slice(0, 10)) {
    const ledger = positiveInteger(ledgerId, 'ledgerId', { min: 1, max: Number.MAX_SAFE_INTEGER });
    const date = dateOnly(asOfDate, 'asOfDate');
    const row = db.prepare(`
      SELECT id, ledger_id AS ledgerId, version, mode,
        effective_from AS effectiveFrom, effective_to AS effectiveTo,
        changed_by AS changedBy, change_reason AS changeReason,
        closed_by AS closedBy, close_reason AS closeReason, created_at AS createdAt
      FROM ar_credit_limit_policies
      WHERE ledger_id = ? AND effective_from <= ?
        AND (effective_to IS NULL OR effective_to > ?)
      ORDER BY version DESC LIMIT 1
    `).get(ledger, date, date);
    return creditLimitPolicyRow(row) || {
      id: null, ledgerId: ledger, version: 0, mode: 'HARD_STOP',
      effectiveFrom: null, effectiveTo: null, changedBy: '', changeReason: '',
      closedBy: '', closeReason: '', createdAt: null, isFallback: true,
    };
  }

  function createCreditLimitPolicy(ledgerId = 1, {
    mode, effectiveFrom, reason,
  } = {}, actor, {
    entityId = 'default', requestId = '', traceId = '',
  } = {}) {
    const ledger = positiveInteger(ledgerId, 'ledgerId', { min: 1, max: Number.MAX_SAFE_INTEGER });
    const cleanMode = String(mode || '').trim().toUpperCase();
    if (!['HARD_STOP', 'WARN_AND_ACKNOWLEDGE', 'APPROVAL_REQUIRED'].includes(cleanMode)) {
      throw new ReceivablesError('mode must be HARD_STOP, WARN_AND_ACKNOWLEDGE or APPROVAL_REQUIRED.', 400, 'INVALID_CREDIT_LIMIT_POLICY_MODE');
    }
    // Warning acknowledgement is available only after the complete invoice,
    // outbox and immutable audit transaction is implemented. Approval remains
    // disabled until the independent-checker lifecycle in #814 ships.
    if (cleanMode === 'APPROVAL_REQUIRED') {
      throw new ReceivablesError('The approval-required credit-limit policy mode is not enabled until its complete independent-checker workflow is delivered.', 409, 'CREDIT_LIMIT_POLICY_MODE_NOT_AVAILABLE');
    }
    const starts = dateOnly(effectiveFrom, 'effectiveFrom');
    const today = dateOnly(String(now()).slice(0, 10), 'today');
    if (starts < today) {
      throw new ReceivablesError('Credit-limit policy versions cannot be created retroactively.', 409, 'CREDIT_LIMIT_POLICY_RETROACTIVE');
    }
    const cleanReason = String(reason || '').trim().slice(0, 500);
    if (cleanReason.length < 10) {
      throw new ReceivablesError('A meaningful policy change reason of at least 10 characters is required.', 400, 'CREDIT_LIMIT_POLICY_REASON_REQUIRED');
    }
    const principal = normalizeAuditActor(actor);
    if (principal.type !== 'human') {
      throw new ReceivablesError('Credit-limit policy changes require an authenticated human actor.', 403, 'CREDIT_LIMIT_POLICY_HUMAN_REQUIRED');
    }

    try {
      return withTransaction(db, () => {
        const latest = db.prepare(`
          SELECT id, version, effective_from AS effectiveFrom, effective_to AS effectiveTo,
            mode, changed_by AS changedBy, change_reason AS changeReason
          FROM ar_credit_limit_policies
          WHERE ledger_id = ? ORDER BY version DESC LIMIT 1
        `).get(ledger) || null;
        if (latest && starts <= String(latest.effectiveFrom)) {
          throw new ReceivablesError('A new policy version must start after the previous version.', 409, 'CREDIT_LIMIT_POLICY_EFFECTIVE_ORDER');
        }
        const active = latest && !latest.effectiveTo ? latest : null;
        if (active) {
          const closed = db.prepare(`
            UPDATE ar_credit_limit_policies
            SET effective_to = ?, closed_by = ?, close_reason = ?
            WHERE id = ? AND ledger_id = ? AND effective_to IS NULL
          `).run(starts, principal.id, cleanReason, Number(active.id), ledger);
          if (Number(closed.changes) !== 1) {
            throw new ReceivablesError('The current credit-limit policy changed; reload and retry.', 409, 'CREDIT_LIMIT_POLICY_STALE');
          }
        }
        const version = Number(latest?.version || 0) + 1;
        const inserted = db.prepare(`
          INSERT INTO ar_credit_limit_policies (
            ledger_id, version, mode, effective_from, changed_by, change_reason
          ) VALUES (?, ?, ?, ?, ?, ?)
        `).run(ledger, version, cleanMode, starts, principal.id, cleanReason);
        const policy = creditLimitPolicyRow(db.prepare(`
          SELECT id, ledger_id AS ledgerId, version, mode,
            effective_from AS effectiveFrom, effective_to AS effectiveTo,
            changed_by AS changedBy, change_reason AS changeReason,
            closed_by AS closedBy, close_reason AS closeReason, created_at AS createdAt
          FROM ar_credit_limit_policies WHERE id = ? AND ledger_id = ?
        `).get(Number(inserted.lastInsertRowid), ledger));
        appendOperationalAudit({
          ledgerId: ledger, entityId, actor: principal,
          action: 'credit_limit_policy.created', subjectType: 'credit_limit_policy',
          subjectId: policy.id, requestId, traceId, reason: cleanReason,
          before: active ? {
            id: Number(active.id), version: Number(active.version),
            mode: String(active.mode), effectiveFrom: String(active.effectiveFrom),
          } : null,
          after: policy,
        });
        if (active) {
          appendOperationalAudit({
            ledgerId: ledger, entityId, actor: principal,
            action: 'credit_limit_policy.closed', subjectType: 'credit_limit_policy',
            subjectId: Number(active.id), requestId, traceId, reason: cleanReason,
            before: {
              id: Number(active.id), version: Number(active.version),
              mode: String(active.mode), effectiveFrom: String(active.effectiveFrom),
              effectiveTo: null,
            },
            after: {
              id: Number(active.id), version: Number(active.version),
              mode: String(active.mode), effectiveFrom: String(active.effectiveFrom),
              effectiveTo: starts, closedBy: principal.id, closeReason: cleanReason,
            },
          });
        }
        return { policy, closedPreviousVersion: active ? Number(active.id) : null };
      });
    } catch (err) {
      if (err instanceof ReceivablesError) throw err;
      if (/effective periods cannot overlap|immutable|retroactive|UNIQUE constraint failed/i.test(String(err?.message || err))) {
        throw new ReceivablesError('The policy change conflicts with an existing effective period or exception request.', 409, 'CREDIT_LIMIT_POLICY_CONFLICT');
      }
      throw err;
    }
  }

  function closeCreditLimitPolicy(ledgerId = 1, policyId, {
    effectiveTo, reason,
  } = {}, actor, {
    entityId = 'default', requestId = '', traceId = '',
  } = {}) {
    const ledger = positiveInteger(ledgerId, 'ledgerId', { min: 1, max: Number.MAX_SAFE_INTEGER });
    const id = positiveInteger(policyId, 'policyId', { min: 1, max: Number.MAX_SAFE_INTEGER });
    const ends = dateOnly(effectiveTo, 'effectiveTo');
    const today = dateOnly(String(now()).slice(0, 10), 'today');
    if (ends <= today) {
      throw new ReceivablesError('A policy cannot be closed retroactively or on the current date; choose a future effectiveTo date.', 409, 'CREDIT_LIMIT_POLICY_RETROACTIVE');
    }
    const cleanReason = String(reason || '').trim().slice(0, 500);
    if (cleanReason.length < 10) {
      throw new ReceivablesError('A meaningful policy closure reason of at least 10 characters is required.', 400, 'CREDIT_LIMIT_POLICY_REASON_REQUIRED');
    }
    const principal = normalizeAuditActor(actor);
    if (principal.type !== 'human') {
      throw new ReceivablesError('Credit-limit policy changes require an authenticated human actor.', 403, 'CREDIT_LIMIT_POLICY_HUMAN_REQUIRED');
    }
    try {
      return withTransaction(db, () => {
        const current = db.prepare(`
          SELECT id, ledger_id AS ledgerId, version, mode,
            effective_from AS effectiveFrom, effective_to AS effectiveTo,
            changed_by AS changedBy, change_reason AS changeReason,
            closed_by AS closedBy, close_reason AS closeReason, created_at AS createdAt
          FROM ar_credit_limit_policies WHERE ledger_id = ? AND id = ?
        `).get(ledger, id);
        if (!current) throw new ReceivablesError('Credit-limit policy version not found.', 404, 'CREDIT_LIMIT_POLICY_NOT_FOUND');
        if (current.effectiveTo) throw new ReceivablesError('Credit-limit policy version is already closed.', 409, 'CREDIT_LIMIT_POLICY_ALREADY_CLOSED');
        if (ends <= String(current.effectiveFrom)) {
          throw new ReceivablesError('effectiveTo must be after the policy effectiveFrom date.', 400, 'INVALID_CREDIT_LIMIT_POLICY_PERIOD');
        }
        const changed = db.prepare(`
          UPDATE ar_credit_limit_policies SET effective_to = ?, closed_by = ?, close_reason = ?
          WHERE ledger_id = ? AND id = ? AND effective_to IS NULL
        `).run(ends, principal.id, cleanReason, ledger, id);
        if (Number(changed.changes) !== 1) {
          throw new ReceivablesError('The credit-limit policy changed; reload and retry.', 409, 'CREDIT_LIMIT_POLICY_STALE');
        }
        const closed = creditLimitPolicyRow(db.prepare(`
          SELECT id, ledger_id AS ledgerId, version, mode,
            effective_from AS effectiveFrom, effective_to AS effectiveTo,
            changed_by AS changedBy, change_reason AS changeReason,
            closed_by AS closedBy, close_reason AS closeReason, created_at AS createdAt
          FROM ar_credit_limit_policies WHERE ledger_id = ? AND id = ?
        `).get(ledger, id));
        appendOperationalAudit({
          ledgerId: ledger, entityId, actor: principal,
          action: 'credit_limit_policy.closed', subjectType: 'credit_limit_policy',
          subjectId: id, requestId, traceId, reason: cleanReason,
          before: creditLimitPolicyRow(current), after: closed,
        });
        return { policy: closed };
      });
    } catch (err) {
      if (err instanceof ReceivablesError) throw err;
      if (/immutable|retroactive|UNIQUE constraint failed/i.test(String(err?.message || err))) {
        throw new ReceivablesError('The policy cannot be closed because its effective period is already relied upon by existing exception evidence.', 409, 'CREDIT_LIMIT_POLICY_CONFLICT');
      }
      throw err;
    }
  }

  function getCustomer(ledgerId, customerId) {
    return db.prepare(`
      SELECT id, ledger_id AS ledgerId, customer_code AS customerCode,
             legal_name AS legalName, normalized_name AS normalizedName,
             parent_customer_id AS parentCustomerId, tax_id_ref AS taxIdRef,
             billing_address_json AS billingAddressJson,
             shipping_address_json AS shippingAddressJson,
             payment_terms_days AS paymentTermsDays, discount_bps AS discountBps,
             discount_days AS discountDays, credit_limit_cents AS creditLimitCents,
             credit_score AS creditScore, risk_class AS riskClass,
             credit_review_due_date AS creditReviewDueDate,
             credit_hold_flag AS creditHoldFlag, hold_reason AS holdReason,
             segment, status, created_at AS createdAt, updated_at AS updatedAt
      FROM ar_customers WHERE ledger_id = ? AND id = ?
    `).get(Number(ledgerId || 1), Number(customerId)) || null;
  }

  function getPendingInvoiceReservations(ledgerId, invoiceId) {
    const ledger = Number(ledgerId || 1);
    const invoice = Number(invoiceId);
    const pendingApplications = db.prepare(`
      SELECT COALESCE(SUM(a.applied_cents), 0) AS cents
      FROM ar_receipt_applications a
      JOIN ar_receipts r ON r.id = a.receipt_id
      WHERE r.ledger_id = ? AND a.invoice_id = ?
        AND a.posting_status = 'PENDING' AND a.reversed_at IS NULL
    `).get(ledger, invoice);
    const pendingCreditMemos = db.prepare(`
      SELECT COALESCE(SUM(total_cents), 0) AS cents
      FROM ar_invoices
      WHERE ledger_id = ? AND related_invoice_id = ?
        AND invoice_type = 'CREDIT_MEMO' AND posting_status = 'PENDING'
        AND approval_status IN ('PENDING_APPROVAL', 'APPROVED', 'NOT_REQUIRED')
    `).get(ledger, invoice);
    const pendingWriteOffs = db.prepare(`
      SELECT COALESCE(SUM(amount_cents), 0) AS cents
      FROM ar_write_offs
      WHERE ledger_id = ? AND invoice_id = ? AND status = 'PENDING_POSTING'
    `).get(ledger, invoice);
    return Number(pendingApplications.cents || 0) +
      Number(pendingCreditMemos.cents || 0) +
      Number(pendingWriteOffs.cents || 0);
  }

  function listCustomers(ledgerId = 1, { status = null, search = '' } = {}) {
    const clauses = ['ledger_id = ?'];
    const params = [Number(ledgerId || 1)];
    if (status) { clauses.push('status = ?'); params.push(String(status).toUpperCase()); }
    if (search) {
      clauses.push('(legal_name LIKE ? OR customer_code LIKE ?)');
      params.push(`%${String(search).slice(0, 100)}%`, `%${String(search).slice(0, 100)}%`);
    }
    return db.prepare(`
      SELECT id, ledger_id AS ledgerId, customer_code AS customerCode,
             legal_name AS legalName, parent_customer_id AS parentCustomerId,
             payment_terms_days AS paymentTermsDays, credit_limit_cents AS creditLimitCents,
             risk_class AS riskClass, credit_review_due_date AS creditReviewDueDate,
             credit_hold_flag AS creditHoldFlag, hold_reason AS holdReason,
             segment, status
      FROM ar_customers WHERE ${clauses.join(' AND ')}
      ORDER BY legal_name COLLATE NOCASE, id
    `).all(...params);
  }

  function createCustomer({
    ledgerId = 1, customerCode, legalName, parentCustomerId = null,
    externalPartyId = '', taxIdRef = '', billingAddress = {}, shippingAddress = {},
    paymentTermsDays = 30, discountBps = 0, discountDays = 0,
    creditLimitCents = 0, creditScore = null, riskClass = 'STANDARD',
    creditReviewDueDate = null, segment = 'B',
  } = {}) {
    const code = String(customerCode || '').trim().toUpperCase().slice(0, 40);
    const name = String(legalName || '').trim().slice(0, 200);
    const normalized = normalizeCustomerName(name);
    if (!code || !name || !normalized) {
      throw new ReceivablesError('customerCode and legalName are required.', 400, 'CUSTOMER_REQUIRED_FIELDS');
    }
    const terms = positiveInteger(paymentTermsDays, 'paymentTermsDays', { min: 0, max: 3650 });
    const discount = nonNegativeCents(discountBps, 'discountBps');
    if (discount > 10000) throw new ReceivablesError('discountBps cannot exceed 10000.', 400, 'INVALID_DISCOUNT');
    const dDays = positiveInteger(discountDays, 'discountDays', { min: 0, max: 3650 });
    const limit = nonNegativeCents(creditLimitCents, 'creditLimitCents');
    const score = creditScore === null || creditScore === '' ? null : positiveInteger(creditScore, 'creditScore', { min: 0, max: 1000 });
    const risk = String(riskClass || 'STANDARD').toUpperCase();
    if (!['LOW', 'STANDARD', 'ELEVATED', 'HIGH', 'UNRATED'].includes(risk)) {
      throw new ReceivablesError('riskClass is invalid.', 400, 'INVALID_RISK_CLASS');
    }
    const cleanSegment = String(segment || 'B').toUpperCase();
    if (!['A', 'B', 'C', 'D'].includes(cleanSegment)) throw new ReceivablesError('segment must be A, B, C or D.', 400, 'INVALID_SEGMENT');
    const reviewDue = creditReviewDueDate ? dateOnly(creditReviewDueDate, 'creditReviewDueDate') : null;
    const parentId = parentCustomerId === null || parentCustomerId === '' ? null : Number(parentCustomerId);
    if (parentId !== null && !getCustomer(ledgerId, parentId)) {
      throw new ReceivablesError('Parent customer does not exist in this ledger.', 404, 'PARENT_CUSTOMER_NOT_FOUND');
    }
    try {
      const info = db.prepare(`
        INSERT INTO ar_customers (
          ledger_id, customer_code, legal_name, normalized_name, external_party_id,
          parent_customer_id, tax_id_ref, billing_address_json, shipping_address_json,
          payment_terms_days, discount_bps, discount_days, credit_limit_cents,
          credit_score, risk_class, credit_review_due_date, segment
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        Number(ledgerId || 1), code, name, normalized, String(externalPartyId || '').slice(0, 120),
        parentId, String(taxIdRef || '').slice(0, 120),
        JSON.stringify(billingAddress || {}), JSON.stringify(shippingAddress || {}),
        terms, discount, dDays, limit, score, risk, reviewDue, cleanSegment
      );
      return getCustomer(ledgerId, Number(info.lastInsertRowid));
    } catch (err) {
      if (/UNIQUE constraint failed/i.test(String(err?.message))) {
        throw new ReceivablesError(`Customer code "${code}" already exists in this ledger.`, 409, 'DUPLICATE_CUSTOMER');
      }
      throw err;
    }
  }

  function getCreditExposure(ledgerId, customerId) {
    const customer = getCustomer(ledgerId, customerId);
    if (!customer) throw new ReceivablesError('Customer not found.', 404, 'CUSTOMER_NOT_FOUND');
    const rows = db.prepare(`
      WITH RECURSIVE customer_group(id) AS (
        SELECT id FROM ar_customers WHERE ledger_id = ? AND id = ?
        UNION ALL
        SELECT c.id FROM ar_customers c JOIN customer_group g ON c.parent_customer_id = g.id
        WHERE c.ledger_id = ?
      )
      SELECT COALESCE(SUM(i.balance_cents + COALESCE((
               SELECT SUM(a.total_cents) FROM ar_invoices a
               WHERE a.ledger_id = i.ledger_id AND a.related_invoice_id = i.id
                 AND a.invoice_type IN ('DEBIT_MEMO', 'LATE_FEE')
                 AND a.posting_status = 'PENDING'
                 AND a.approval_status IN ('APPROVED', 'NOT_REQUIRED')
                 AND a.status = 'PENDING_POSTING'
             ), 0)), 0) AS exposureCents,
             COUNT(*) AS openInvoiceCount
      FROM ar_invoices i JOIN customer_group g ON g.id = i.customer_id
      WHERE i.ledger_id = ? AND i.invoice_type = 'INVOICE'
        AND (
          i.status IN ('OPEN', 'PARTIAL', 'PENDING_POSTING')
          OR EXISTS (
            SELECT 1 FROM ar_invoices pending_adjustment
            WHERE pending_adjustment.ledger_id = i.ledger_id
              AND pending_adjustment.related_invoice_id = i.id
              AND pending_adjustment.invoice_type IN ('DEBIT_MEMO', 'LATE_FEE')
              AND pending_adjustment.posting_status = 'PENDING'
              AND pending_adjustment.status = 'PENDING_POSTING'
              AND pending_adjustment.approval_status = 'APPROVED'
          )
        )
    `).get(Number(ledgerId || 1), Number(customerId), Number(ledgerId || 1), Number(ledgerId || 1));
    return {
      customerId: customer.id,
      creditLimitCents: customer.creditLimitCents,
      exposureCents: Number(rows.exposureCents || 0),
      openInvoiceCount: Number(rows.openInvoiceCount || 0),
      creditHold: Boolean(customer.creditHoldFlag) || customer.status === 'ON_HOLD' || customer.status === 'BLOCKED',
      reviewOverdue: Boolean(customer.creditReviewDueDate && customer.creditReviewDueDate < utcNowIso().slice(0, 10)),
      creditLimitConfigured: Number(customer.creditLimitCents) > 0,
      // A zero limit means no configured ceiling, not zero available credit.
      availableCreditCents: Number(customer.creditLimitCents) > 0
        ? Math.max(0, Number(customer.creditLimitCents) - Number(rows.exposureCents || 0))
        : null,
    };
  }

  function getApplicableCreditLimitBreaches(ledgerId, customerId, proposedAmountCents) {
    const ledger = Number(ledgerId || 1);
    let current = getCustomer(ledger, customerId);
    if (!current) throw new ReceivablesError('Customer not found.', 404, 'CUSTOMER_NOT_FOUND');
    const breaches = [];
    // Every configured limit in the ancestry constrains the whole subtree.
    // This makes parent/group limits apply to invoices raised for descendants.
    while (current) {
      const limit = Number(current.creditLimitCents || 0);
      if (limit > 0) {
        const exposure = getCreditExposure(ledger, current.id);
        const projectedExposureCents = Number(exposure.exposureCents) + Number(proposedAmountCents);
        if (projectedExposureCents > limit) {
          breaches.push({
            customerId: current.id,
            customerCode: current.customerCode,
            customerName: current.legalName,
            creditLimitCents: limit,
            currentExposureCents: Number(exposure.exposureCents),
            proposedAmountCents: Number(proposedAmountCents),
            projectedExposureCents,
            excessCents: projectedExposureCents - limit,
          });
        }
      }
      current = current.parentCustomerId === null
        ? null
        : getCustomer(ledger, current.parentCustomerId);
    }
    return breaches;
  }

  function buildCreditExceptionInvoiceIntent({
    ledgerId, entityId, customerId, invoiceNumber, issueDate, dueDate,
    discountDueDate, subtotalCents, taxCents, totalCents, currency,
    poNumber, description, lines,
  }) {
    return {
      ledgerId: Number(ledgerId || 1),
      entityId: String(entityId || 'default'),
      customerId: Number(customerId),
      invoiceNumber: String(invoiceNumber),
      issueDate: String(issueDate),
      dueDate: String(dueDate),
      discountDueDate: discountDueDate || null,
      subtotalCents: Number(subtotalCents),
      taxCents: Number(taxCents),
      totalCents: Number(totalCents),
      currency: String(currency),
      poNumber: String(poNumber || '').trim().slice(0, 100),
      description: String(description || '').trim().slice(0, 500),
      lines: lines.map((line) => ({
        lineNumber: line.lineNumber,
        sku: line.sku,
        description: line.description,
        quantityMilli: line.quantityMilli,
        unitPriceCents: line.unitPriceCents,
        lineTotalCents: line.lineTotalCents,
        taxCode: line.taxCode,
        revenueAccountCode: line.revenueAccountCode,
        taxCodeId: line.taxCodeId ?? null,
        taxCodeVersionId: line.taxCodeVersionId ?? null,
        taxRateBps: line.taxRateBps ?? null,
        taxAppliesTo: line.taxAppliesTo ?? null,
        taxIsRecoverable: line.taxIsRecoverable ?? null,
        taxReportCategory: line.taxReportCategory ?? null,
      })),
    };
  }

  function setCreditHold(ledgerId, customerId, { held, reason = '' } = {}, actor = '', {
    entityId = 'default', requestId = '', traceId = '',
  } = {}) {
    if (typeof held !== 'boolean') throw new ReceivablesError('held must be a boolean.', 400, 'INVALID_HOLD_STATE');
    return withTransaction(db, () => {
      const customer = getCustomer(ledgerId, customerId);
      if (!customer) throw new ReceivablesError('Customer not found.', 404, 'CUSTOMER_NOT_FOUND');
      const cleanReason = String(reason || '').trim().slice(0, 500);
      const before = {
        creditHoldFlag: Number(customer.creditHoldFlag),
        holdReason: customer.holdReason || '',
        status: customer.status,
      };
      const nextStatus = held ? 'ON_HOLD' : (customer.status === 'ON_HOLD' ? 'ACTIVE' : customer.status);
      const after = {
        creditHoldFlag: held ? 1 : 0,
        holdReason: cleanReason,
        status: nextStatus,
      };
      db.prepare(`
        UPDATE ar_customers SET credit_hold_flag = ?, hold_reason = ?,
          status = ?, updated_at = ? WHERE ledger_id = ? AND id = ?
      `).run(after.creditHoldFlag, cleanReason, nextStatus, utcNowIso(), Number(ledgerId || 1), Number(customerId));
      if (before.creditHoldFlag !== after.creditHoldFlag ||
          before.holdReason !== after.holdReason || before.status !== after.status) {
        appendOperationalAudit({
          ledgerId, entityId, actor, action: held ? 'customer.credit_hold.placed' : 'customer.credit_hold.released',
          subjectType: 'customer', subjectId: customer.id, customerId: customer.id,
          requestId, traceId, reason: cleanReason, before, after,
        });
      }
      return { customer: getCustomer(ledgerId, customerId), changedBy: normalizeAuditActor(actor).id };
    });
  }

  function listInvoices(ledgerId = 1, { customerId = null, invoiceNumber = null, status = null, limit = 100 } = {}) {
    const clauses = ['i.ledger_id = ?'];
    const params = [Number(ledgerId || 1)];
    if (customerId !== null && customerId !== undefined && customerId !== '') {
      clauses.push('i.customer_id = ?'); params.push(Number(customerId));
    }
    if (invoiceNumber) { clauses.push('i.invoice_number = ?'); params.push(String(invoiceNumber).trim().toUpperCase().slice(0, 60)); }
    if (status) { clauses.push('i.status = ?'); params.push(String(status).toUpperCase()); }
    params.push(Math.min(200, Math.max(1, Number(limit || 100))));
    return db.prepare(`
      SELECT i.id, i.ledger_id AS ledgerId, i.customer_id AS customerId,
             c.legal_name AS customerName, i.invoice_number AS invoiceNumber,
             i.invoice_type AS invoiceType, i.related_invoice_id AS relatedInvoiceId,
             i.issue_date AS issueDate, i.due_date AS dueDate,
             i.discount_due_date AS discountDueDate, i.subtotal_cents AS subtotalCents,
             i.tax_cents AS taxCents, i.total_cents AS totalCents,
             i.balance_cents AS balanceCents, i.currency, i.status,
             i.posting_status AS postingStatus, i.approval_status AS approvalStatus,
             i.prepared_by AS preparedBy, i.approved_by AS approvedBy,
             i.approved_at AS approvedAt, i.rejected_by AS rejectedBy,
             i.rejected_at AS rejectedAt, i.rejection_reason AS rejectionReason,
             i.po_number AS poNumber, i.is_disputed AS isDisputed,
             i.journal_entry_id AS journalEntryId, i.description, i.created_at AS createdAt
      FROM ar_invoices i JOIN ar_customers c ON c.id = i.customer_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY i.issue_date DESC, i.id DESC LIMIT ?
    `).all(...params);
  }

  function getCreditMemoSource(ledgerId = 1, invoiceId) {
    const ledger = Number(ledgerId || 1);
    const invoice = db.prepare(
      'SELECT i.id, i.ledger_id AS ledgerId, i.customer_id AS customerId, c.legal_name AS customerName, ' +
      'i.invoice_number AS invoiceNumber, i.issue_date AS issueDate, i.currency, i.status, ' +
      'i.posting_status AS postingStatus, i.subtotal_cents AS subtotalCents, i.tax_cents AS taxCents, ' +
      'i.total_cents AS totalCents, i.balance_cents AS balanceCents ' +
      'FROM ar_invoices i JOIN ar_customers c ON c.id = i.customer_id ' +
      'WHERE i.ledger_id = ? AND i.id = ? AND i.invoice_type = \'INVOICE\''
    ).get(ledger, Number(invoiceId));
    if (!invoice) throw new ReceivablesError('Original invoice not found.', 404, 'INVOICE_NOT_FOUND');

    const sourceLines = db.prepare(
      'SELECT id, line_number AS lineNumber, description, line_total_cents AS lineTotalCents, tax_code AS taxCode, ' +
      'tax_code_id AS taxCodeId, tax_code_version_id AS taxCodeVersionId, tax_rate_bps AS taxRateBps, ' +
      'tax_applies_to AS taxAppliesTo, tax_is_recoverable AS taxIsRecoverable, tax_report_category AS taxReportCategory, tax_amount_cents AS taxAmountCents ' +
      'FROM ar_invoice_lines WHERE invoice_id = ? ORDER BY line_number, id'
    ).all(Number(invoice.id));
    const lines = sourceLines.map((line) => {
      const credited = db.prepare(
        'SELECT COALESCE(SUM(cl.line_total_cents), 0) AS cents ' +
        'FROM ar_invoice_lines cl JOIN ar_invoices cm ON cm.id = cl.invoice_id ' +
        'WHERE cm.ledger_id = ? AND cm.related_invoice_id = ? AND cm.invoice_type = \'CREDIT_MEMO\' ' +
        'AND cm.status NOT IN (\'REJECTED\', \'VOID\') AND cl.source_line_id = ?'
      ).get(ledger, Number(invoice.id), Number(line.id));
      const creditedCents = Number(credited.cents || 0);
      const pendingCredit = db.prepare(`
        SELECT COUNT(*) AS count FROM ar_invoice_lines cl JOIN ar_invoices cm ON cm.id = cl.invoice_id
        WHERE cm.ledger_id = ? AND cm.related_invoice_id = ? AND cm.invoice_type = 'CREDIT_MEMO'
          AND cm.status NOT IN ('REJECTED', 'VOID') AND cm.posting_status <> 'POSTED'
          AND cl.source_line_id = ?
      `).get(ledger, Number(invoice.id), Number(line.id));
      return {
        id: Number(line.id), lineNumber: Number(line.lineNumber),
        description: String(line.description || ''),
        lineTotalCents: Number(line.lineTotalCents),
        taxCode: String(line.taxCode || '').trim(),
        taxCodeId: line.taxCodeId === null ? null : Number(line.taxCodeId),
        taxCodeVersionId: line.taxCodeVersionId === null ? null : Number(line.taxCodeVersionId),
        taxRateBps: line.taxRateBps === null ? null : Number(line.taxRateBps),
        taxAppliesTo: line.taxAppliesTo || null,
        taxIsRecoverable: line.taxIsRecoverable === null ? null : Boolean(line.taxIsRecoverable),
        taxReportCategory: line.taxReportCategory || null,
        taxAmountCents: Number(line.taxAmountCents || 0),
        creditedTaxCents: Number(db.prepare(`SELECT COALESCE(SUM(cl.tax_amount_cents), 0) AS cents FROM ar_invoice_lines cl JOIN ar_invoices cm ON cm.id = cl.invoice_id WHERE cm.ledger_id = ? AND cm.related_invoice_id = ? AND cm.invoice_type = 'CREDIT_MEMO' AND cm.status NOT IN ('REJECTED', 'VOID') AND cl.source_line_id = ?`).get(ledger, Number(invoice.id), Number(line.id)).cents || 0),
        creditedCents,
        pendingCredit: Number(pendingCredit.count) > 0,
        remainingCents: Math.max(0, Number(line.lineTotalCents) - creditedCents),
      };
    });
    const reservedCents = getPendingInvoiceReservations(ledger, invoice.id);
    const availableToCreditCents = Math.max(0, Number(invoice.balanceCents) - reservedCents);
    let unavailableReason = '';
    if (invoice.postingStatus !== 'POSTED') {
      unavailableReason = 'The original invoice has not been posted to Entry.Books.';
    } else if (!['OPEN', 'PARTIAL'].includes(String(invoice.status).toUpperCase()) || Number(invoice.balanceCents) <= 0) {
      unavailableReason = 'The original invoice is fully settled or is no longer open for credit.';
    } else if (!lines.length) {
      unavailableReason = 'The original invoice has no persisted invoice lines to credit.';
    } else if (lines.some((line) => !line.taxCode)) {
      unavailableReason = 'The original invoice is missing a complete persisted tax-code breakdown.';
    } else if (lines.some((line) => line.taxCodeId === null || line.taxRateBps === null)) {
      unavailableReason = 'Books has not returned the authoritative tax allocation for every original invoice line.';
    } else if (lines.every((line) => line.remainingCents <= 0)) {
      unavailableReason = 'All original invoice line amounts have already been credited.';
    } else if (availableToCreditCents <= 0) {
      unavailableReason = 'No invoice balance remains available after pending applications, credit memos and write-offs.';
    }
    return {
      invoice: { ...invoice, id: Number(invoice.id), ledgerId: Number(invoice.ledgerId),
        customerId: Number(invoice.customerId), subtotalCents: Number(invoice.subtotalCents),
        taxCents: Number(invoice.taxCents), totalCents: Number(invoice.totalCents),
        balanceCents: Number(invoice.balanceCents) },
      lines, reservedCents, availableToCreditCents,
      eligible: !unavailableReason, unavailableReason,
    };
  }
  function createInvoice({
    ledgerId = 1, customerId, invoiceNumber, issueDate, dueDate = null,
    discountDueDate = null, poNumber = '', description = '', lines = [],
    taxCents = 0, currency = 'AUD', entityId = 'default', requestId = '',
    actor = '',
    creditLimitWarningAcknowledgement = null,
    canAcknowledgeCreditLimitWarning = false,
    creditLimitExceptionPreparation = null,
    creditLimitExceptionExecution = null,
    booksMetadata = null,
    traceId = '',
  } = {}) {
    const isCreditExceptionExecution =
      creditLimitExceptionExecution?.token === CREDIT_EXCEPTION_EXECUTION_TOKEN;
    const customer = getCustomer(ledgerId, customerId);
    if (!customer && !isCreditExceptionExecution) {
      throw new ReceivablesError('Customer not found.', 404, 'CUSTOMER_NOT_FOUND');
    }
    if (!isCreditExceptionExecution && (customer.status === 'INACTIVE' || customer.status === 'BLOCKED')) {
      throw new ReceivablesError('Invoices cannot be issued to an inactive or blocked customer.', 409, 'CUSTOMER_NOT_BILLABLE');
    }
    if (!isCreditExceptionExecution && (customer.creditHoldFlag || customer.status === 'ON_HOLD')) {
      throw new ReceivablesError('Invoices cannot be issued while the customer is on credit hold.', 409, 'CUSTOMER_ON_CREDIT_HOLD');
    }
    const number = String(invoiceNumber || '').trim().toUpperCase().slice(0, 60);
    if (!number) throw new ReceivablesError('invoiceNumber is required.', 400, 'INVOICE_NUMBER_REQUIRED');
    const issue = issueDate ? dateOnly(issueDate, 'issueDate') : utcNowIso().slice(0, 10);
    const due = dueDate ? dateOnly(dueDate, 'dueDate') : addDays(issue, customer.paymentTermsDays);
    const discountDue = discountDueDate ? dateOnly(discountDueDate, 'discountDueDate') : (!isCreditExceptionExecution && customer?.discountDays > 0 ? addDays(issue, customer.discountDays) : null);
    if (due < issue) throw new ReceivablesError('dueDate cannot be earlier than issueDate.', 400, 'INVALID_DUE_DATE');
    if (!Array.isArray(lines) || lines.length === 0 || lines.length > 500) {
      throw new ReceivablesError('Invoice must contain between 1 and 500 lines.', 400, 'INVOICE_LINES_REQUIRED');
    }
    const cleanLines = lines.map((line, index) => {
      const descriptionText = String(line?.description || '').trim().slice(0, 500);
      if (!descriptionText) throw new ReceivablesError(`Line ${index + 1} requires a description.`, 400, 'INVOICE_LINE_DESCRIPTION_REQUIRED');
      const quantityMilli = positiveInteger(line.quantityMilli ?? 1000, `lines[${index}].quantityMilli`, { min: 1, max: 1000000000 });
      const unitPriceCents = nonNegativeCents(line.unitPriceCents, `lines[${index}].unitPriceCents`);
      const lineTotalCents = calculateInvoiceLineTotalCents(quantityMilli, unitPriceCents);
      return {
        lineNumber: index + 1,
        sku: String(line.sku || '').trim().slice(0, 80),
        description: descriptionText,
        quantityMilli,
        unitPriceCents,
        lineTotalCents,
        taxCode: String(line.taxCode || '').trim().slice(0, 40),
        revenueAccountCode: String(line.revenueAccountCode || '').trim().slice(0, 40),
      };
    });
    if (cleanLines.some((line) => !line.taxCode)) {
      throw new ReceivablesError('Every invoice line requires an explicit tax code.', 400, 'INVOICE_LINE_TAX_CODE_REQUIRED');
    }
    const metadataTaxVersions = booksMetadata?.taxVersions && typeof booksMetadata.taxVersions === 'object'
      ? booksMetadata.taxVersions
      : null;
    if (metadataTaxVersions || typeof getTaxCodeVersion === 'function') {
      for (const line of cleanLines) {
        let snapshot;
        try {
          snapshot = metadataTaxVersions
            ? (metadataTaxVersions[line.taxCode] ?? metadataTaxVersions[line.taxCode.toUpperCase()] ?? null)
            : getTaxCodeVersion(Number(ledgerId || 1), line.taxCode, issue);
        } catch (err) {
          throw new ReceivablesError('Books tax configuration could not be resolved for the invoice date.', 503, 'TAX_CONFIGURATION_UNAVAILABLE');
        }
        if (!snapshot || !snapshot.isActive || !['both', 'sales'].includes(String(snapshot.appliesTo || '').toLowerCase())) {
          throw new ReceivablesError(`Tax code "${line.taxCode}" is not valid for sales on ${issue}.`, 409, 'TAX_CODE_NOT_VALID_ON_DATE', { taxCode: line.taxCode, effectiveDate: issue });
        }
        line.taxCodeId = Number(snapshot.taxCodeId);
        line.taxCodeVersionId = Number(snapshot.versionId);
        line.taxRateBps = Number(snapshot.rateBps);
        line.taxAppliesTo = snapshot.appliesTo;
        line.taxIsRecoverable = Boolean(snapshot.isRecoverable);
        line.taxReportCategory = String(snapshot.reportCategory || 'standard');
        if (!Number.isSafeInteger(line.taxCodeId) || line.taxCodeId <= 0 ||
            !Number.isSafeInteger(line.taxCodeVersionId) || line.taxCodeVersionId <= 0 ||
            !Number.isSafeInteger(line.taxRateBps) || line.taxRateBps < 0 || line.taxRateBps > 10000) {
          throw new ReceivablesError('Books returned an invalid tax-code version snapshot.', 503, 'TAX_CONFIGURATION_INVALID');
        }
      }
    }
    const subtotal = cleanLines.reduce((sum, line) => sum + line.lineTotalCents, 0);
    if (!Number.isSafeInteger(subtotal)) throw new ReceivablesError('Invoice subtotal exceeds supported range.', 400, 'AMOUNT_OVERFLOW');
    if (subtotal <= 0) throw new ReceivablesError('Invoice subtotal must be greater than zero.', 400, 'INVALID_INVOICE_SUBTOTAL');
    const tax = nonNegativeCents(taxCents, 'taxCents');
    const total = subtotal + tax;
    if (!Number.isSafeInteger(total) || total <= 0) throw new ReceivablesError('Invoice total must be greater than zero and within the supported range.', 400, 'INVALID_INVOICE_TOTAL');
    const cleanCurrency = String(currency || 'AUD').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(cleanCurrency)) throw new ReceivablesError('currency must be a three-letter ISO code.', 400, 'INVALID_CURRENCY');
    let functionalCurrency;
    try {
      functionalCurrency = booksMetadata?.functionalCurrency
        ? String(booksMetadata.functionalCurrency).trim().toUpperCase()
        : String(getLedgerCurrency(Number(ledgerId || 1)) || '').trim().toUpperCase();
    } catch (err) {
      throw new ReceivablesError('The ledger functional currency could not be resolved.', 503, 'LEDGER_CURRENCY_UNAVAILABLE');
    }
    if (!/^[A-Z]{3}$/.test(functionalCurrency)) {
      throw new ReceivablesError('The ledger functional currency could not be resolved.', 503, 'LEDGER_CURRENCY_UNAVAILABLE');
    }
    if (cleanCurrency !== functionalCurrency) {
      throw new ReceivablesError(
        `Receivables currently supports invoices only in the ledger functional currency (${functionalCurrency}); foreign-currency invoices are not yet supported.`,
        409,
        'FOREIGN_CURRENCY_NOT_SUPPORTED',
        { requestedCurrency: cleanCurrency, functionalCurrency }
      );
    }
    const cleanEntity = String(entityId || 'default').trim().slice(0, 80);
    const idemKey = `ar-invoice:${Number(ledgerId || 1)}:${number}:posted:v1`;

    try {
      return withTransaction(db, () => {
        const isCreditExceptionPreparation =
          creditLimitExceptionPreparation?.token === CREDIT_EXCEPTION_INTERNAL_TOKEN;
        // Re-read all credit controls after BEGIN IMMEDIATE. The initial
        // validation above is only a fast failure path; this is the
        // authoritative check protected by the tenant database write lock.
        const currentCustomer = getCustomer(ledgerId, customerId);
        let executionRequest = null;
        if (isCreditExceptionExecution) {
          const executionRequestId = positiveInteger(
            creditLimitExceptionExecution.creditExceptionRequestId, 'creditExceptionRequestId',
            { min: 1, max: Number.MAX_SAFE_INTEGER }
          );
          executionRequest = getCreditLimitExceptionRequest(ledgerId, executionRequestId);
          if (executionRequest.status === 'APPROVED') {
            const existingInvoice = executionRequest.invoiceId
              ? listInvoices(ledgerId, { customerId }).find((row) => row.id === executionRequest.invoiceId)
              : null;
            if (!existingInvoice) {
              throw new ReceivablesError('Approved credit exception has no linked invoice.', 500, 'CREDIT_EXCEPTION_APPROVED_INVOICE_MISSING');
            }
            const existingOutbox = db.prepare(`
              SELECT status FROM ar_events_outbox
              WHERE ledger_id = ? AND aggregate_id = ? AND event_type = 'AR_INVOICE_POSTED'
              ORDER BY id DESC LIMIT 1
            `).get(Number(ledgerId || 1), existingInvoice.id);
            return {
              invoice: existingInvoice,
              outboxStatus: existingOutbox?.status || null,
              creditExceptionRequest: executionRequest,
              replayed: true,
            };
          }
          if (executionRequest.status === 'STALE') {
            return { request: executionRequest, stale: true, replayed: true };
          }
          if (executionRequest.status !== 'PENDING_APPROVAL' ||
              executionRequest.decision?.value !== 'APPROVE') {
            throw new ReceivablesError(
              'Only a pending request with an immutable approval grant can be executed.',
              409, 'CREDIT_EXCEPTION_APPROVAL_GRANT_REQUIRED'
            );
          }
        }
        if (!currentCustomer && !isCreditExceptionExecution) {
          throw new ReceivablesError('Customer not found.', 404, 'CUSTOMER_NOT_FOUND');
        }
        if (!isCreditExceptionExecution && (currentCustomer.status === 'INACTIVE' || currentCustomer.status === 'BLOCKED')) {
          throw new ReceivablesError('Invoices cannot be issued to an inactive or blocked customer.', 409, 'CUSTOMER_NOT_BILLABLE');
        }
        if (!isCreditExceptionExecution && (currentCustomer.creditHoldFlag || currentCustomer.status === 'ON_HOLD')) {
          throw new ReceivablesError('Invoices cannot be issued while the customer is on credit hold.', 409, 'CUSTOMER_ON_CREDIT_HOLD');
        }
        const pendingException = db.prepare(`
          SELECT id FROM ar_credit_exception_requests
          WHERE ledger_id = ? AND invoice_number = ? AND status = 'PENDING_APPROVAL'
        `).get(Number(ledgerId || 1), number);
        if (pendingException && !isCreditExceptionPreparation &&
            !(isCreditExceptionExecution && Number(pendingException.id) === executionRequest.id)) {
          throw new ReceivablesError(
            'This invoice number is reserved by a pending credit-exception request.',
            409, 'CREDIT_EXCEPTION_INVOICE_RESERVED'
          );
        }
        const creditLimitBreaches = currentCustomer
          ? getApplicableCreditLimitBreaches(ledgerId, customerId, total)
          : [];
        let warningAcknowledgement = null;
        if (isCreditExceptionExecution) {
          const staleReasons = [];
          if (!currentCustomer) {
            staleReasons.push('The customer no longer exists.');
          } else {
            if (currentCustomer.status === 'INACTIVE' || currentCustomer.status === 'BLOCKED') {
              staleReasons.push('The customer is inactive or blocked.');
            }
            if (currentCustomer.creditHoldFlag || currentCustomer.status === 'ON_HOLD') {
              staleReasons.push('The customer is on credit hold.');
            }
          }
          const policy = getEffectiveCreditLimitPolicy(ledgerId);
          const policyMatches = Number(policy.id) === Number(executionRequest.policy?.id) &&
            Number(policy.version) === Number(executionRequest.policy?.version) &&
            policy.mode === 'APPROVAL_REQUIRED' &&
            policy.mode === executionRequest.policy?.mode &&
            policy.effectiveFrom === executionRequest.policy?.effectiveFrom &&
            (policy.effectiveTo || null) === (executionRequest.policy?.effectiveTo || null);
          if (!policyMatches) {
            staleReasons.push('The effective credit policy identity, version or effectivity changed after approval.');
          }
          const currentInvoiceIntent = buildCreditExceptionInvoiceIntent({
            ledgerId, entityId: cleanEntity, customerId, invoiceNumber: number,
            issueDate: issue, dueDate: due, discountDueDate: discountDue,
            subtotalCents: subtotal, taxCents: tax, totalCents: total,
            currency: cleanCurrency, poNumber, description, lines: cleanLines,
          });
          if (JSON.stringify(currentInvoiceIntent) !== JSON.stringify(executionRequest.invoiceSnapshot)) {
            staleReasons.push('The normalized invoice intent or tax configuration differs from the immutable reviewed snapshot.');
          }
          if (JSON.stringify(creditLimitBreaches) !== JSON.stringify(executionRequest.breachSnapshot)) {
            staleReasons.push('Customer or ancestor-group credit exposure/breach facts changed after approval.');
          }
          if (!pendingException || Number(pendingException.id) !== executionRequest.id) {
            staleReasons.push('The original invoice number is no longer reserved by this pending request.');
          }
          const invoiceExists = db.prepare(`
            SELECT id FROM ar_invoices WHERE ledger_id = ? AND invoice_number = ? LIMIT 1
          `).get(Number(ledgerId || 1), number);
          if (invoiceExists) {
            staleReasons.push('An invoice already exists for the reserved invoice identity.');
          }
          if (staleReasons.length) {
            const checker = executionRequest.decision.actor;
            const staleReason = staleReasons.join(' ');
            const changed = db.prepare(`
              UPDATE ar_credit_exception_requests
              SET status = 'STALE', decided_by = ?, decided_at = ?,
                decision_reason = ?, invoice_id = NULL
              WHERE ledger_id = ? AND id = ? AND status = 'PENDING_APPROVAL'
            `).run(
              checker.id, executionRequest.decision.decidedAt,
              executionRequest.decision.reason, Number(ledgerId || 1), executionRequest.id
            );
            if (Number(changed.changes) !== 1) {
              throw new ReceivablesError('Credit-exception request changed during stale transition.', 409, 'CREDIT_EXCEPTION_REQUEST_NOT_PENDING');
            }
            const staleRequest = getCreditLimitExceptionRequest(ledgerId, executionRequest.id);
            appendOperationalAudit({
              ledgerId, entityId: executionRequest.entityId, actor: creditLimitExceptionExecution.executor,
              action: 'credit_limit.exception.execution_stale',
              subjectType: 'credit_limit_exception_request', subjectId: executionRequest.id,
              customerId: executionRequest.customerId,
              requestId: creditLimitExceptionExecution.requestId || requestId || executionRequest.requestId,
              traceId: creditLimitExceptionExecution.traceId || traceId || executionRequest.traceId,
              reason: staleReason,
              before: { status: 'PENDING_APPROVAL', decision: executionRequest.decision },
              after: {
                request: staleRequest, staleReason,
                invoiceCreated: false, invoiceLinesCreated: false, booksOutboxCreated: false,
              },
            });
            return { request: staleRequest, stale: true, staleReason, replayed: false };
          }
        }
        if (isCreditExceptionPreparation && creditLimitBreaches.length === 0) {
          throw new ReceivablesError(
            'An approval-required exception can only be prepared for a current credit-limit breach.',
            409,
            'CREDIT_EXCEPTION_NOT_REQUIRED'
          );
        }
        if (creditLimitBreaches.length && !isCreditExceptionExecution) {
          const policy = getEffectiveCreditLimitPolicy(ledgerId);
          if (isCreditExceptionPreparation) {
            if (policy.mode !== 'APPROVAL_REQUIRED') {
              throw new ReceivablesError(
                'The effective credit policy does not permit approval-required exception preparation.',
                409,
                'CREDIT_LIMIT_POLICY_MODE_NOT_AVAILABLE',
                { policyMode: policy.mode, policyVersion: policy.version }
              );
            }
            if (!creditLimitExceptionPreparation.canPrepare) {
              throw new ReceivablesError(
                'A dedicated credit-exception preparation capability is required.',
                403,
                'CREDIT_EXCEPTION_PREPARATION_CAPABILITY_REQUIRED'
              );
            }
            const rawReason = creditLimitExceptionPreparation?.reason;
            const reason = typeof rawReason === 'string' ? rawReason.trim().slice(0, 500) : '';
            if (reason.length < 10) {
              throw new ReceivablesError(
                'A meaningful credit-exception preparation reason of at least 10 characters is required.',
                400,
                'CREDIT_EXCEPTION_REASON_REQUIRED'
              );
            }
            const principal = normalizeAuditActor(actor);
            if (principal.type !== 'human') {
              throw new ReceivablesError(
                'Credit-exception preparation requires an authenticated human actor.',
                403,
                'CREDIT_EXCEPTION_HUMAN_REQUIRED'
              );
            }
            const invoiceIntent = buildCreditExceptionInvoiceIntent({
              ledgerId, entityId: cleanEntity, customerId, invoiceNumber: number,
              issueDate: issue, dueDate: due, discountDueDate: discountDue,
              subtotalCents: subtotal, taxCents: tax, totalCents: total,
              currency: cleanCurrency, poNumber, description, lines: cleanLines,
            });
            const preparedAt = String(now());
            const inserted = db.prepare(`
              INSERT INTO ar_credit_exception_requests (
                ledger_id, entity_id, customer_id, invoice_number, policy_id, policy_version,
                policy_effective_from, policy_effective_to,
                invoice_snapshot_json, breach_snapshot_json, request_reason,
                prepared_by, prepared_at, request_id, trace_id
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
              Number(ledgerId || 1), cleanEntity, Number(customerId), number,
              Number(policy.id), Number(policy.version), policy.effectiveFrom, policy.effectiveTo,
              JSON.stringify(invoiceIntent), JSON.stringify(creditLimitBreaches),
              reason, principal.id, preparedAt,
              String(requestId || '').slice(0, 120), String(traceId || '').slice(0, 120)
            );
            const requestIdValue = Number(inserted.lastInsertRowid);
            const request = {
              id: requestIdValue,
              ledgerId: Number(ledgerId || 1),
              entityId: cleanEntity,
              customerId: Number(customerId),
              invoiceNumber: number,
              policyId: Number(policy.id),
              policyVersion: Number(policy.version),
              policyEffectiveFrom: policy.effectiveFrom,
              policyEffectiveTo: policy.effectiveTo,
              invoiceSnapshot: invoiceIntent,
              breachSnapshot: creditLimitBreaches,
              reason,
              status: 'PENDING_APPROVAL',
              decisionStatus: 'PENDING_APPROVAL',
              decision: null,
              preparedBy: principal.id,
              preparedAt,
              requestId: String(requestId || '').slice(0, 120),
              traceId: String(traceId || '').slice(0, 120),
            };
            appendOperationalAudit({
              ledgerId, entityId: cleanEntity, actor: principal,
              action: 'credit_limit.exception.prepared',
              subjectType: 'credit_limit_exception_request',
              subjectId: requestIdValue,
              customerId: Number(customerId),
              requestId, traceId, reason,
              after: request,
            });
            return { request };
          }
          if (policy.mode !== 'WARN_AND_ACKNOWLEDGE') {
            throw new ReceivablesError(
              'Invoice would exceed a configured customer or customer-group credit limit.',
              409,
              'CREDIT_LIMIT_EXCEEDED',
              {
                ledgerId: Number(ledgerId || 1), customerId: Number(customerId),
                policyMode: policy.mode, policyVersion: policy.version,
                requiredAction: policy.mode === 'APPROVAL_REQUIRED' ? 'APPROVAL_REQUIRED' : 'HARD_STOP',
                creditLimitBreaches,
              }
            );
          }
          if (!canAcknowledgeCreditLimitWarning) {
            throw new ReceivablesError(
              'A dedicated credit-warning acknowledgement capability is required for this breach.',
              403,
              'CREDIT_LIMIT_WARNING_CAPABILITY_REQUIRED',
              { policyVersion: policy.version, creditLimitBreaches }
            );
          }
          const rawReason = creditLimitWarningAcknowledgement?.reason;
          const reason = typeof rawReason === 'string' ? rawReason.trim().slice(0, 500) : '';
          if (reason.length < 10) {
            throw new ReceivablesError(
              'A meaningful credit-warning acknowledgement reason of at least 10 characters is required.',
              400,
              'CREDIT_LIMIT_WARNING_REASON_REQUIRED',
              { policyVersion: policy.version }
            );
          }
          const principal = normalizeAuditActor(actor);
          if (principal.type !== 'human') {
            throw new ReceivablesError(
              'Credit-warning acknowledgement requires an authenticated human actor.',
              403,
              'CREDIT_LIMIT_WARNING_HUMAN_REQUIRED'
            );
          }
          warningAcknowledgement = {
            policy: {
              id: policy.id, version: policy.version, mode: policy.mode,
              effectiveFrom: policy.effectiveFrom, effectiveTo: policy.effectiveTo,
            },
            actor: principal,
            reason,
            acknowledgedAt: String(now()),
            creditLimitBreaches,
            invoiceIntent: {
              ledgerId: Number(ledgerId || 1),
              customerId: Number(customerId),
              invoiceNumber: number,
              issueDate: issue,
              dueDate: due,
              discountDueDate: discountDue,
              subtotalCents: subtotal,
              taxCents: tax,
              totalCents: total,
              currency: cleanCurrency,
              poNumber: String(poNumber || '').trim().slice(0, 100),
              description: String(description || '').trim().slice(0, 500),
              lines: cleanLines.map((line) => ({
                lineNumber: line.lineNumber, sku: line.sku, description: line.description,
                quantityMilli: line.quantityMilli, unitPriceCents: line.unitPriceCents,
                lineTotalCents: line.lineTotalCents, taxCode: line.taxCode,
                taxCodeId: line.taxCodeId ?? null, taxCodeVersionId: line.taxCodeVersionId ?? null,
                taxRateBps: line.taxRateBps ?? null,
              })),
            },
          };
        }

        const info = db.prepare(`
          INSERT INTO ar_invoices (
            ledger_id, customer_id, invoice_number, issue_date, due_date, discount_due_date,
            subtotal_cents, tax_cents, total_cents, balance_cents, currency, po_number,
            description, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          Number(ledgerId || 1), Number(customerId), number, issue, due, discountDue,
          subtotal, tax, total, total, cleanCurrency, String(poNumber || '').trim().slice(0, 100),
          String(description || '').trim().slice(0, 500),
          String(typeof actor === 'string' ? actor : (actor?.id || '')).slice(0, 120)
        );
        const invoiceId = Number(info.lastInsertRowid);
        const postedLines = [];
        const insertLine = db.prepare(`
          INSERT INTO ar_invoice_lines (
            invoice_id, line_number, sku, description, quantity_milli,
            unit_price_cents, line_total_cents, tax_code, revenue_account_code,
            tax_code_id, tax_code_version_id, tax_rate_bps, tax_applies_to,
            tax_is_recoverable, tax_report_category
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const line of cleanLines) {
          const inserted = insertLine.run(invoiceId, line.lineNumber, line.sku, line.description, line.quantityMilli,
            line.unitPriceCents, line.lineTotalCents, line.taxCode, line.revenueAccountCode,
            line.taxCodeId ?? null, line.taxCodeVersionId ?? null, line.taxRateBps ?? null,
            line.taxAppliesTo ?? null, line.taxIsRecoverable === undefined ? null : (line.taxIsRecoverable ? 1 : 0),
            line.taxReportCategory ?? null);
          postedLines.push({ ...line, sourceLineId: Number(inserted.lastInsertRowid) });
        }
        const payload = {
          amountCents: total,
          subtotalCents: subtotal,
          taxCents: tax,
          taxTreatment: 'TAX_EXCLUSIVE',
          lines: postedLines.map((line) => ({
            sourceLineId: line.sourceLineId,
            lineNumber: line.lineNumber,
            amountCents: line.lineTotalCents,
            taxCode: line.taxCode,
            ...(line.taxCodeVersionId ? {
              taxCodeId: line.taxCodeId,
              taxCodeVersionId: line.taxCodeVersionId,
              taxRateBps: line.taxRateBps,
              taxAppliesTo: line.taxAppliesTo,
              taxIsRecoverable: line.taxIsRecoverable,
              taxReportCategory: line.taxReportCategory,
            } : {}),
          })),
          invoiceId,
          invoiceType: 'INVOICE',
          invoiceNumber: number,
          customerId: Number(customerId),
          currency: cleanCurrency,
        };
        const outboxInfo = db.prepare(`
          INSERT INTO ar_events_outbox (
            idempotency_key, request_id, event_type, aggregate_id, entity_id, ledger_id,
            effective_date, external_ref, description, payload_json
          ) VALUES (?, ?, 'AR_INVOICE_POSTED', ?, ?, ?, ?, ?, ?, ?)
        `).run(idemKey, String(requestId || '').slice(0, 120), invoiceId, cleanEntity,
          Number(ledgerId || 1), issue, number, `AR invoice ${number}`, JSON.stringify(payload));
        attachOutboxProvenance(
          db,
          'ar_events_outbox',
          Number(outboxInfo.lastInsertRowid),
          isCreditExceptionExecution ? creditLimitExceptionExecution.executor : normalizeAuditActor(actor),
          {
            sourceActionRef: 'receivables.invoice.create',
            sourceRecordRef: `ar_invoices:${invoiceId}`,
            sourceEventRef: `ar_events_outbox:${Number(outboxInfo.lastInsertRowid)}`,
          }
        );
        if (warningAcknowledgement) {
          appendOperationalAudit({
            ledgerId, entityId: cleanEntity, actor: warningAcknowledgement.actor,
            action: 'credit_limit.warning_acknowledged', subjectType: 'invoice',
            subjectId: invoiceId, customerId: Number(customerId),
            outboxId: Number(outboxInfo.lastInsertRowid),
            requestId, traceId, reason: warningAcknowledgement.reason,
            after: {
              policy: warningAcknowledgement.policy,
              acknowledgedAt: warningAcknowledgement.acknowledgedAt,
              invoiceIntent: warningAcknowledgement.invoiceIntent,
              creditLimitBreaches: warningAcknowledgement.creditLimitBreaches,
            },
          });
        }
        let creditExceptionRequest = null;
        if (isCreditExceptionExecution) {
          const checkerDecision = executionRequest.decision;
          const changed = db.prepare(`
            UPDATE ar_credit_exception_requests
            SET status = 'APPROVED', decided_by = ?, decided_at = ?,
              decision_reason = ?, invoice_id = ?
            WHERE ledger_id = ? AND id = ? AND status = 'PENDING_APPROVAL'
          `).run(
            checkerDecision.actor.id, checkerDecision.decidedAt, checkerDecision.reason,
            invoiceId, Number(ledgerId || 1), executionRequest.id
          );
          if (Number(changed.changes) !== 1) {
            throw new ReceivablesError('Credit-exception request changed before invoice finalisation.', 409, 'CREDIT_EXCEPTION_REQUEST_NOT_PENDING');
          }
          creditExceptionRequest = getCreditLimitExceptionRequest(ledgerId, executionRequest.id);
          appendOperationalAudit({
            ledgerId, entityId: cleanEntity, actor: creditLimitExceptionExecution.executor,
            action: 'credit_limit.exception.executed',
            subjectType: 'credit_limit_exception_request', subjectId: executionRequest.id,
            customerId: Number(customerId), outboxId: Number(outboxInfo.lastInsertRowid),
            requestId: creditLimitExceptionExecution.requestId || requestId || executionRequest.requestId,
            traceId: creditLimitExceptionExecution.traceId || traceId || executionRequest.traceId,
            reason: checkerDecision.reason,
            before: { status: 'PENDING_APPROVAL', decision: checkerDecision },
            after: {
              request: creditExceptionRequest,
              invoiceId, invoiceNumber: number, outboxId: Number(outboxInfo.lastInsertRowid),
              invoiceIntent: executionRequest.invoiceSnapshot,
              booksJournalWritten: false,
            },
          });
        }
        return {
          invoice: listInvoices(ledgerId, { customerId }).find((row) => row.id === invoiceId),
          outboxStatus: 'pending',
          ...(isCreditExceptionExecution ? { creditExceptionRequest, replayed: false } : {}),
        };
      });
    } catch (err) {
      if (/UNIQUE constraint failed: ar_credit_exception_requests\.ledger_id, ar_credit_exception_requests\.invoice_number/i.test(String(err?.message))) {
        throw new ReceivablesError(
          `An approval-required credit-exception request already exists for invoice "${number}" in this ledger.`,
          409,
          'CREDIT_EXCEPTION_ALREADY_EXISTS'
        );
      }
      if (/UNIQUE constraint failed/i.test(String(err?.message))) {
        throw new ReceivablesError(`Invoice number "${number}" already exists in this ledger.`, 409, 'DUPLICATE_INVOICE');
      }
      throw err;
    }
  }

  function prepareCreditLimitException(input = {}) {
    const {
      reason,
      canPrepareCreditLimitException = false,
      ...invoiceIntent
    } = input;
    return createInvoice({
      ...invoiceIntent,
      creditLimitExceptionPreparation: {
        reason,
        canPrepare: canPrepareCreditLimitException === true,
        token: CREDIT_EXCEPTION_INTERNAL_TOKEN,
      },
    });
  }

  function executeApprovedCreditLimitException(ledgerId, requestId, actor, {
    requestId: operationRequestId = '', traceId = '', booksMetadata = null,
  } = {}) {
    const ledger = positiveInteger(ledgerId, 'ledgerId', { min: 1, max: Number.MAX_SAFE_INTEGER });
    const id = positiveInteger(requestId, 'requestId', { min: 1, max: Number.MAX_SAFE_INTEGER });
    const executor = normalizeAuditActor(actor);
    if (executor.type !== 'human') {
      throw new ReceivablesError('Credit-exception execution requires an authenticated human actor.', 403, 'CREDIT_EXCEPTION_EXECUTOR_HUMAN_REQUIRED');
    }
    const request = getCreditLimitExceptionRequest(ledger, id);
    if (request.status === 'APPROVED') {
      const invoice = request.invoiceId
        ? listInvoices(ledger, { customerId: request.customerId }).find((row) => row.id === request.invoiceId)
        : null;
      if (!invoice) {
        throw new ReceivablesError('Approved credit exception has no linked invoice.', 500, 'CREDIT_EXCEPTION_APPROVED_INVOICE_MISSING');
      }
      const outbox = db.prepare(`
        SELECT status FROM ar_events_outbox
        WHERE ledger_id = ? AND aggregate_id = ? AND event_type = 'AR_INVOICE_POSTED'
        ORDER BY id DESC LIMIT 1
      `).get(ledger, invoice.id);
      return { request, invoice, outboxStatus: outbox?.status || null, replayed: true };
    }
    if (request.status === 'STALE') {
      return { request, stale: true, replayed: true };
    }
    if (request.status !== 'PENDING_APPROVAL' || request.decision?.value !== 'APPROVE') {
      throw new ReceivablesError(
        'Only a pending request with an immutable approval grant can be executed.',
        409, 'CREDIT_EXCEPTION_APPROVAL_GRANT_REQUIRED'
      );
    }

    const intent = request.invoiceSnapshot;
    const result = createInvoice({
      ledgerId: intent.ledgerId,
      entityId: intent.entityId,
      customerId: intent.customerId,
      invoiceNumber: intent.invoiceNumber,
      issueDate: intent.issueDate,
      dueDate: intent.dueDate,
      discountDueDate: intent.discountDueDate,
      poNumber: intent.poNumber,
      description: intent.description,
      lines: intent.lines,
      taxCents: intent.taxCents,
      currency: intent.currency,
      booksMetadata,
      requestId: String(operationRequestId || request.requestId || '').slice(0, 120),
      actor: executor,
      traceId: String(traceId || request.traceId || '').slice(0, 128),
      creditLimitExceptionExecution: {
        token: CREDIT_EXCEPTION_EXECUTION_TOKEN,
        creditExceptionRequestId: id,
        executor,
        requestId: String(operationRequestId || request.requestId || '').slice(0, 120),
        traceId: String(traceId || request.traceId || '').slice(0, 128),
      },
    });
    if (result.stale) return result;
    return {
      ...result,
      request: result.creditExceptionRequest || getCreditLimitExceptionRequest(ledger, id),
      creditExceptionRequest: undefined,
    };
  }

  function decideCreditLimitException(ledgerId, requestId, decision, reason, actor, {
    requestId: operationRequestId = '', traceId = '',
  } = {}) {
    const ledger = positiveInteger(ledgerId, 'ledgerId', { min: 1, max: Number.MAX_SAFE_INTEGER });
    const id = positiveInteger(requestId, 'requestId', { min: 1, max: Number.MAX_SAFE_INTEGER });
    const cleanDecision = String(decision || '').trim().toUpperCase();
    if (!['APPROVE', 'REJECT'].includes(cleanDecision)) {
      throw new ReceivablesError('decision must be APPROVE or REJECT.', 400, 'INVALID_CREDIT_EXCEPTION_DECISION');
    }
    const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 500) : '';
    if (cleanReason.length < 10) {
      throw new ReceivablesError('A meaningful string decision reason of at least 10 characters is required.', 400, 'CREDIT_EXCEPTION_DECISION_REASON_REQUIRED');
    }
    const principal = normalizeAuditActor(actor);
    if (principal.type !== 'human') {
      throw new ReceivablesError('Credit-exception decisions require an authenticated human checker.', 403, 'CREDIT_EXCEPTION_CHECKER_HUMAN_REQUIRED');
    }

    return withTransaction(db, () => {
      const request = getCreditLimitExceptionRequest(ledger, id);
      const existing = db.prepare(`
        SELECT id, decision, actor_type AS actorType, actor_id AS actorId,
          actor_label AS actorLabel, actor_role AS actorRole, actor_duty AS actorDuty,
          reason, decided_at AS decidedAt, operation_request_id AS operationRequestId,
          trace_id AS traceId
        FROM ar_credit_exception_decisions
        WHERE ledger_id = ? AND request_id = ?
      `).get(ledger, id);
      if (existing) {
        const exactReplay = existing.decision === cleanDecision &&
          existing.actorId === principal.id && existing.reason === cleanReason;
        if (!exactReplay) {
          throw new ReceivablesError(
            'A different or changed checker decision already exists for this request.',
            409, 'CREDIT_EXCEPTION_DECISION_CONFLICT'
          );
        }
        return {
          request,
          decision: request.decision,
          decisionStatus: request.decisionStatus,
          replayed: true,
        };
      }
      if (request.status !== 'PENDING_APPROVAL') {
        throw new ReceivablesError('Credit-exception request is not awaiting a checker decision.', 409, 'CREDIT_EXCEPTION_REQUEST_NOT_PENDING');
      }
      if (request.preparedBy.toLowerCase() === principal.id.toLowerCase()) {
        throw new ReceivablesError('The request maker cannot decide their own credit exception.', 403, 'SOD_SELF_APPROVAL_FORBIDDEN');
      }

      const decidedAt = String(now());
      db.prepare(`
        INSERT INTO ar_credit_exception_decisions (
          ledger_id, request_id, decision, actor_type, actor_id,
          actor_label, actor_role, actor_duty, reason, decided_at,
          operation_request_id, trace_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        ledger, id, cleanDecision, principal.type, principal.id,
        principal.label || '', principal.role || '', principal.duty || '',
        cleanReason, decidedAt, String(operationRequestId || '').slice(0, 120),
        String(traceId || '').slice(0, 128)
      );

      if (cleanDecision === 'REJECT') {
        const changed = db.prepare(`
          UPDATE ar_credit_exception_requests
          SET status = 'REJECTED', decided_by = ?, decided_at = ?,
            decision_reason = ?, invoice_id = NULL
          WHERE ledger_id = ? AND id = ? AND status = 'PENDING_APPROVAL'
        `).run(principal.id, decidedAt, cleanReason, ledger, id);
        if (Number(changed.changes) !== 1) {
          throw new ReceivablesError('Credit-exception request is no longer pending a decision.', 409, 'CREDIT_EXCEPTION_REQUEST_NOT_PENDING');
        }
      }

      const after = getCreditLimitExceptionRequest(ledger, id);
      appendOperationalAudit({
        ledgerId: ledger, entityId: request.entityId, actor: principal,
        action: cleanDecision === 'APPROVE'
          ? 'credit_limit.exception.approval_decided'
          : 'credit_limit.exception.rejected',
        subjectType: 'credit_limit_exception_request', subjectId: id,
        customerId: request.customerId,
        requestId: operationRequestId, traceId, reason: cleanReason,
        before: { status: 'PENDING_APPROVAL', decisionStatus: 'PENDING_APPROVAL', preparedBy: request.preparedBy },
        after: {
          request: after,
          decision: after.decision,
          decisionStatus: after.decisionStatus,
          invoiceCreated: false,
          booksOutboxCreated: false,
        },
      });
      return {
        request: after,
        decision: after.decision,
        decisionStatus: after.decisionStatus,
        replayed: false,
      };
    });
  }

  function createCreditMemo({
    ledgerId = 1, invoiceId, creditMemoNumber, memoDate,
    reason, subtotalCents = null, taxCents = null, lines: creditLines = [],
    entityId = 'default', requestId = '', actor = '',
  } = {}) {
    const number = String(creditMemoNumber || '').trim().toUpperCase().slice(0, 60);
    try {
      return withTransaction(db, () => {
        const original = db.prepare(`
          SELECT id, customer_id AS customerId, invoice_number AS invoiceNumber,
                 issue_date AS issueDate, balance_cents AS balanceCents,
                 tax_cents AS taxCents, status, posting_status AS postingStatus
          FROM ar_invoices
          WHERE ledger_id = ? AND id = ? AND invoice_type = 'INVOICE'
        `).get(Number(ledgerId || 1), Number(invoiceId));
        if (!original) throw new ReceivablesError('Original invoice not found.', 404, 'INVOICE_NOT_FOUND');
        if (original.postingStatus !== 'POSTED') {
          throw new ReceivablesError('The original invoice must be posted to Entry.Books before a credit memo can be issued.', 409, 'ORIGINAL_INVOICE_NOT_POSTED');
        }
        if (!['OPEN', 'PARTIAL'].includes(original.status) || Number(original.balanceCents) <= 0) {
          throw new ReceivablesError('Credit memos can only be issued against an open or partially paid invoice.', 409, 'INVOICE_NOT_CREDITABLE');
        }
        const originalLines = db.prepare(`
          SELECT id, line_number AS lineNumber, description,
                 line_total_cents AS lineTotalCents, tax_code AS taxCode,
                 tax_code_id AS taxCodeId, tax_code_version_id AS taxCodeVersionId,
                 tax_rate_bps AS taxRateBps, tax_applies_to AS taxAppliesTo,
                 tax_is_recoverable AS taxIsRecoverable, tax_report_category AS taxReportCategory,
                 tax_amount_cents AS taxAmountCents
          FROM ar_invoice_lines WHERE invoice_id = ? ORDER BY line_number, id
        `).all(Number(original.id));
        if (originalLines.length === 0 || originalLines.some((line) => !String(line.taxCode || '').trim())) {
          throw new ReceivablesError('The original invoice must have a complete persisted tax-code breakdown before it can be credited.', 409, 'ORIGINAL_INVOICE_TAX_CODES_INCOMPLETE');
        }
        if (!Array.isArray(creditLines) || creditLines.length === 0 || creditLines.length > 500) {
          throw new ReceivablesError('Credit memo lines must identify the original invoice lines being credited.', 400, 'CREDIT_MEMO_LINES_REQUIRED');
        }
        const memoLines = creditLines.map((line, index) => {
          const sourceLineId = positiveInteger(line?.originalLineId, `lines[${index}].originalLineId`, { min: 1, max: Number.MAX_SAFE_INTEGER });
          const source = originalLines.find((item) => Number(item.id) === sourceLineId);
          if (!source) throw new ReceivablesError(`Credit memo line ${index + 1} does not belong to the original invoice.`, 400, 'INVALID_CREDIT_MEMO_SOURCE_LINE');
          const amountCents = nonNegativeCents(line.amountCents, `lines[${index}].amountCents`);
          if (amountCents <= 0) throw new ReceivablesError(`Credit memo line ${index + 1} amount must be greater than zero.`, 400, 'INVALID_CREDIT_MEMO_LINE_AMOUNT');
          if ((Number(original.taxCents) > 0 && (source.taxCodeId === null || source.taxRateBps === null)) ||
              !Number.isSafeInteger(Number(source.taxAmountCents))) {
            throw new ReceivablesError('Books has not returned the authoritative tax allocation for this source invoice line.', 409, 'ORIGINAL_INVOICE_TAX_ALLOCATION_UNAVAILABLE');
          }
          const pendingCredit = db.prepare(`
            SELECT COUNT(*) AS count
            FROM ar_invoice_lines cl JOIN ar_invoices cm ON cm.id = cl.invoice_id
            WHERE cm.ledger_id = ? AND cm.related_invoice_id = ? AND cm.invoice_type = 'CREDIT_MEMO'
              AND cm.status NOT IN ('REJECTED', 'VOID') AND cm.posting_status <> 'POSTED'
              AND cl.source_line_id = ?
          `).get(Number(ledgerId || 1), Number(original.id), sourceLineId);
          if (Number(pendingCredit.count) > 0) {
            throw new ReceivablesError('A credit memo for this source invoice line is still awaiting Books posting. Complete or reject it before preparing another credit.', 409, 'CREDIT_MEMO_SOURCE_LINE_PENDING');
          }
          const previousCredits = db.prepare('SELECT COALESCE(SUM(cl.line_total_cents), 0) AS netCents, COALESCE(SUM(cl.tax_amount_cents), 0) AS taxCents FROM ar_invoice_lines cl JOIN ar_invoices cm ON cm.id = cl.invoice_id WHERE cm.ledger_id = ? AND cm.related_invoice_id = ? AND cm.invoice_type = \'CREDIT_MEMO\' AND cm.status NOT IN (\'REJECTED\', \'VOID\') AND cl.source_line_id = ?').get(Number(ledgerId || 1), Number(original.id), sourceLineId);
          const previouslyCreditedCents = Number(previousCredits.netCents || 0);
          const previouslyCreditedTaxCents = Number(previousCredits.taxCents || 0);
          const remaining = Number(source.lineTotalCents) - previouslyCreditedCents;
          if (amountCents > remaining) {
            throw new ReceivablesError(`Credit memo line ${index + 1} exceeds the uncredited amount of its original invoice line.`, 400, 'CREDIT_MEMO_LINE_EXCEEDS_REMAINING');
          }
          const cumulativeNetCents = previouslyCreditedCents + amountCents;
          const cumulativeTaxCents = Number((BigInt(source.taxAmountCents) * BigInt(cumulativeNetCents) * 2n + BigInt(source.lineTotalCents)) / (2n * BigInt(source.lineTotalCents)));
          const taxDeltaCents = cumulativeTaxCents - previouslyCreditedTaxCents;
          if (!Number.isSafeInteger(taxDeltaCents) || taxDeltaCents < 0 || cumulativeTaxCents > Number(source.taxAmountCents)) {
            throw new ReceivablesError('Cumulative source-line tax reversal is inconsistent with the original invoice allocation.', 409, 'CREDIT_MEMO_TAX_ALLOCATION_INVALID');
          }
          return {
            sourceLineId,
            lineNumber: index + 1,
            description: source.description,
            amountCents,
            taxCode: String(source.taxCode).trim(),
            taxCodeId: Number(source.taxCodeId),
            taxCodeVersionId: source.taxCodeVersionId === null ? null : Number(source.taxCodeVersionId),
            taxRateBps: Number(source.taxRateBps),
            taxAppliesTo: source.taxAppliesTo || 'sales',
            taxIsRecoverable: source.taxIsRecoverable === null ? true : Boolean(source.taxIsRecoverable),
            taxReportCategory: source.taxReportCategory || 'standard',
            taxAmountCents: taxDeltaCents,
          };
        });
        const allocatedSourceIds = memoLines.map((line) => line.sourceLineId);
        if (new Set(allocatedSourceIds).size !== allocatedSourceIds.length) {
          throw new ReceivablesError('Each original invoice line may appear only once in a credit memo allocation.', 400, 'DUPLICATE_CREDIT_MEMO_SOURCE_LINE');
        }
        const allocatedSubtotal = memoLines.reduce((sum, line) => sum + line.amountCents, 0);
        if (!Number.isSafeInteger(allocatedSubtotal) ||
            (subtotalCents !== null && nonNegativeCents(subtotalCents, 'subtotalCents') !== allocatedSubtotal)) {
          throw new ReceivablesError('Credit memo subtotal must equal the sum of its original-line allocations.', 400, 'CREDIT_MEMO_SUBTOTAL_MISMATCH');
        }
        const cleanReason = String(reason || '').trim().slice(0, 500);
        const preparer = String(actor || '').trim();
        if (!preparer) throw new ReceivablesError('An authenticated preparer identity is required.', 400, 'PREPARER_REQUIRED');
        if (!number || !cleanReason) {
          throw new ReceivablesError('creditMemoNumber and reason are required.', 400, 'CREDIT_MEMO_REQUIRED_FIELDS');
        }
        const date = memoDate ? dateOnly(memoDate, 'memoDate') : utcNowIso().slice(0, 10);
        if (date < original.issueDate) {
          throw new ReceivablesError('Credit memo date cannot be earlier than the original invoice date.', 400, 'INVALID_MEMO_DATE');
        }
        const expectedTaxCents = memoLines.reduce((sum, line) => sum + line.taxAmountCents, 0);
        if (!Number.isSafeInteger(expectedTaxCents)) throw new ReceivablesError('Credit memo tax exceeds the supported integer-cent range.', 400, 'AMOUNT_OVERFLOW');
        const suppliedTaxCents = taxCents === null || taxCents === undefined ? expectedTaxCents : nonNegativeCents(taxCents, 'taxCents');
        if (suppliedTaxCents !== expectedTaxCents) {
          throw new ReceivablesError('Credit memo tax must equal the cumulative source-line tax reversal.', 422, 'CREDIT_MEMO_TAX_MISMATCH', { expectedTaxCents, suppliedTaxCents });
        }
        const tax = expectedTaxCents;
        const reservedCents = getPendingInvoiceReservations(ledgerId, original.id);
        const availableToCredit = Number(original.balanceCents) - reservedCents;
        const subtotal = allocatedSubtotal;
        if (subtotal <= 0) throw new ReceivablesError('Credit memo subtotal must be greater than zero.', 400, 'INVALID_CREDIT_MEMO_SUBTOTAL');
        const total = subtotal + tax;
        if (!Number.isSafeInteger(total) || total <= 0 || total > availableToCredit) {
          throw new ReceivablesError('Credit memo total must be positive and cannot exceed the invoice balance available after pending applications, credit memos and write-offs.', 400, 'CREDIT_MEMO_EXCEEDS_BALANCE');
        }
        const info = db.prepare(`
          INSERT INTO ar_invoices (
            ledger_id, customer_id, related_invoice_id, invoice_number, invoice_type,
            issue_date, due_date, subtotal_cents, tax_cents, total_cents, balance_cents,
            currency, status, posting_status, description, created_by,
            approval_status, prepared_by, approval_entity_id, approval_request_id
          )
          SELECT ?, ?, ?, ?, 'CREDIT_MEMO', ?, ?, ?, ?, ?, ?, currency,
                 'PENDING_POSTING', 'PENDING', ?, ?, 'PENDING_APPROVAL', ?, ?, ?
          FROM ar_invoices WHERE id = ? AND ledger_id = ?
        `).run(
          Number(ledgerId || 1), Number(original.customerId), Number(original.id), number,
          date, date, subtotal, tax, total, total, `Credit memo: ${cleanReason}`,
          String(actor || '').slice(0, 120), preparer.slice(0, 120),
          String(entityId || 'default').slice(0, 80), String(requestId || '').slice(0, 120),
          Number(original.id), Number(ledgerId || 1)
        );
        const memoId = Number(info.lastInsertRowid);
        const insertMemoLine = db.prepare(`
          INSERT INTO ar_invoice_lines (
            invoice_id, line_number, description, quantity_milli,
            unit_price_cents, line_total_cents, tax_code, source_line_id,
            tax_code_id, tax_code_version_id, tax_rate_bps, tax_applies_to,
            tax_is_recoverable, tax_report_category, tax_amount_cents
          ) VALUES (?, ?, ?, 1000, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const line of memoLines) {
          insertMemoLine.run(memoId, line.lineNumber, line.description,
            line.amountCents, line.amountCents, line.taxCode, line.sourceLineId,
            line.taxCodeId, line.taxCodeVersionId, line.taxRateBps, line.taxAppliesTo,
            line.taxIsRecoverable ? 1 : 0, line.taxReportCategory, line.taxAmountCents);
        }
        return {
          creditMemo: listInvoices(ledgerId, { customerId: original.customerId }).find((row) => row.id === memoId),
          approvalStatus: 'PENDING_APPROVAL',
          outboxStatus: 'awaiting_approval',
        };
      });
    } catch (err) {
      if (/UNIQUE constraint failed/i.test(String(err?.message))) {
        throw new ReceivablesError(`Credit memo number "${number}" already exists in this ledger.`, 409, 'DUPLICATE_CREDIT_MEMO');
      }
      throw err;
    }
  }

  function listAdjustments(ledgerId = 1, { sourceInvoiceId = null, documentType = null, status = null, limit = 100 } = {}) {
    const clauses = ["i.ledger_id = ?", "i.invoice_type IN ('DEBIT_MEMO', 'LATE_FEE')"];
    const params = [Number(ledgerId || 1)];
    if (sourceInvoiceId !== null && sourceInvoiceId !== undefined && sourceInvoiceId !== '') {
      clauses.push('i.related_invoice_id = ?');
      params.push(Number(sourceInvoiceId));
    }
    if (documentType) {
      const type = String(documentType).trim().toUpperCase();
      if (!['DEBIT_MEMO', 'LATE_FEE'].includes(type)) throw new ReceivablesError('documentType must be DEBIT_MEMO or LATE_FEE.', 400, 'INVALID_ADJUSTMENT_TYPE');
      clauses.push('i.invoice_type = ?');
      params.push(type);
    }
    if (status) {
      clauses.push('i.status = ?');
      params.push(String(status).trim().toUpperCase());
    }
    const requestedLimit = Number(limit || 100);
    const pageSize = Number.isSafeInteger(requestedLimit) ? Math.min(250, Math.max(1, requestedLimit)) : 100;
    return db.prepare(`
      SELECT i.id, i.invoice_type AS documentType, i.invoice_number AS documentNumber,
        i.related_invoice_id AS sourceInvoiceId, source.invoice_number AS sourceInvoiceNumber,
        i.customer_id AS customerId, c.legal_name AS customerName,
        i.issue_date AS issueDate, i.due_date AS dueDate,
        i.subtotal_cents AS subtotalCents, i.tax_cents AS taxCents, i.total_cents AS totalCents,
        i.balance_cents AS balanceCents, i.currency, i.status, i.posting_status AS postingStatus,
        i.approval_status AS approvalStatus, i.journal_entry_id AS journalEntryId,
        i.adjustment_policy_code AS policyCode, i.adjustment_policy_version AS policyVersion,
        i.assessment_period AS assessmentPeriod, i.assessment_balance_cents AS assessmentBalanceCents,
        i.assessment_overdue_days AS assessmentOverdueDays, i.description, i.created_at AS createdAt
      FROM ar_invoices i
      JOIN ar_invoices source ON source.id = i.related_invoice_id AND source.ledger_id = i.ledger_id
        AND source.invoice_type = 'INVOICE'
      JOIN ar_customers c ON c.id = i.customer_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY i.issue_date DESC, i.id DESC LIMIT ?
    `).all(...params, pageSize);
  }

  function getAdjustment(ledgerId = 1, adjustmentId) {
    const ledger = Number(ledgerId || 1);
    const adjustment = db.prepare(`
      SELECT i.id, i.invoice_type AS documentType, i.invoice_number AS documentNumber,
        i.related_invoice_id AS sourceInvoiceId, source.invoice_number AS sourceInvoiceNumber,
        source.balance_cents AS sourceInvoiceBalanceCents, source.status AS sourceInvoiceStatus,
        source.due_date AS sourceInvoiceDueDate,
        i.customer_id AS customerId, c.legal_name AS customerName,
        i.issue_date AS issueDate, i.due_date AS dueDate,
        i.subtotal_cents AS subtotalCents, i.tax_cents AS taxCents, i.total_cents AS totalCents,
        i.balance_cents AS balanceCents, i.currency, i.status, i.posting_status AS postingStatus,
        i.approval_status AS approvalStatus, i.prepared_by AS preparedBy,
        i.approved_by AS approvedBy, i.rejected_by AS rejectedBy, i.rejection_reason AS rejectionReason,
        i.journal_entry_id AS journalEntryId, i.adjustment_policy_code AS policyCode,
        i.adjustment_policy_version AS policyVersion, i.assessment_period AS assessmentPeriod,
        i.assessment_balance_cents AS assessmentBalanceCents,
        i.assessment_overdue_days AS assessmentOverdueDays, i.description, i.created_at AS createdAt
      FROM ar_invoices i
      JOIN ar_invoices source ON source.id = i.related_invoice_id AND source.ledger_id = i.ledger_id
        AND source.invoice_type = 'INVOICE'
      JOIN ar_customers c ON c.id = i.customer_id
      WHERE i.ledger_id = ? AND i.id = ? AND i.invoice_type IN ('DEBIT_MEMO', 'LATE_FEE')
    `).get(ledger, Number(adjustmentId));
    if (!adjustment) throw new ReceivablesError('Adjustment document not found.', 404, 'ADJUSTMENT_NOT_FOUND');
    const lines = db.prepare(`
      SELECT id, line_number AS lineNumber, description,
        quantity_milli AS quantityMilli, unit_price_cents AS unitPriceCents,
        line_total_cents AS amountCents, tax_code AS taxCode, tax_code_id AS taxCodeId, tax_code_version_id AS taxCodeVersionId,
        tax_rate_bps AS taxRateBps, tax_applies_to AS taxAppliesTo,
        tax_is_recoverable AS taxIsRecoverable, tax_report_category AS taxReportCategory,
        tax_amount_cents AS taxAmountCents
      FROM ar_invoice_lines WHERE invoice_id = ? ORDER BY line_number, id
    `).all(Number(adjustment.id));
    return { ...adjustment, lines };
  }

    function getAdjustmentSource(ledgerId = 1, invoiceId) {
    const ledger = Number(ledgerId || 1);
    const invoice = db.prepare(`
      SELECT i.id, i.ledger_id AS ledgerId, i.customer_id AS customerId,
        c.legal_name AS customerName, i.invoice_number AS invoiceNumber,
        i.issue_date AS issueDate, i.due_date AS dueDate, i.currency,
        i.status, i.posting_status AS postingStatus,
        i.subtotal_cents AS subtotalCents, i.tax_cents AS taxCents,
        i.total_cents AS totalCents, i.balance_cents AS balanceCents
      FROM ar_invoices i JOIN ar_customers c ON c.id = i.customer_id
      WHERE i.ledger_id = ? AND i.id = ? AND i.invoice_type = 'INVOICE'
    `).get(ledger, Number(invoiceId));
    if (!invoice) throw new ReceivablesError('Source invoice not found.', 404, 'SOURCE_INVOICE_NOT_FOUND');
    const lines = db.prepare(`
      SELECT id, line_number AS lineNumber, description,
        line_total_cents AS lineTotalCents, tax_code AS taxCode,
        tax_code_id AS taxCodeId, tax_code_version_id AS taxCodeVersionId,
        tax_rate_bps AS taxRateBps, tax_applies_to AS taxAppliesTo,
        tax_is_recoverable AS taxIsRecoverable, tax_report_category AS taxReportCategory
      FROM ar_invoice_lines WHERE invoice_id = ? ORDER BY line_number, id
    `).all(Number(invoice.id)).map((line) => ({
      ...line,
      id: Number(line.id),
      lineNumber: Number(line.lineNumber),
      lineTotalCents: Number(line.lineTotalCents),
      taxCodeId: line.taxCodeId === null ? null : Number(line.taxCodeId),
      taxCodeVersionId: line.taxCodeVersionId === null ? null : Number(line.taxCodeVersionId),
      taxRateBps: line.taxRateBps === null ? null : Number(line.taxRateBps),
      taxIsRecoverable: line.taxIsRecoverable === null ? null : Boolean(line.taxIsRecoverable),
    }));
    const eligible = invoice.postingStatus === 'POSTED' &&
      ['OPEN', 'PARTIAL'].includes(String(invoice.status).toUpperCase()) &&
      Number(invoice.balanceCents) > 0 && lines.length > 0 &&
      lines.every((line) => line.taxCode && line.taxCodeId !== null && line.taxCodeVersionId !== null);
    return {
      invoice: { ...invoice, id: Number(invoice.id), ledgerId: Number(invoice.ledgerId),
        customerId: Number(invoice.customerId), subtotalCents: Number(invoice.subtotalCents),
        taxCents: Number(invoice.taxCents), totalCents: Number(invoice.totalCents),
        balanceCents: Number(invoice.balanceCents) },
      lines,
      eligible,
      unavailableReason: eligible ? '' :
        invoice.postingStatus !== 'POSTED' ? 'The source invoice has not been posted to Entry.Books.' :
        !['OPEN', 'PARTIAL'].includes(String(invoice.status).toUpperCase()) || Number(invoice.balanceCents) <= 0
          ? 'The source invoice is fully settled or no longer open.' :
        !lines.length ? 'The source invoice has no persisted lines.' :
        'Books has not returned authoritative tax provenance for every source line.',
    };
  }

  function listLateFeePolicies(ledgerId = 1) {
    return db.prepare(`
      SELECT id, policy_code AS policyCode, version, recurrence, overdue_days AS overdueDays,
        calculation_type AS calculationType, fixed_fee_cents AS fixedFeeCents,
        rate_bps AS rateBps, max_fee_cents AS maxFeeCents, tax_code AS taxCode,
        is_active AS isActive
      FROM ar_late_fee_policies WHERE ledger_id = ?
      ORDER BY policy_code, version DESC
    `).all(Number(ledgerId || 1)).map((row) => ({ ...row, isActive: Boolean(row.isActive) }));
  }

  function createLateFeePolicy(ledgerId, input = {}, actor = '') {
    const ledger = Number(ledgerId || 1);
    const code = String(input.policyCode || '').trim().toUpperCase().slice(0, 40);
    const recurrence = String(input.recurrence || 'ONCE').toUpperCase();
    const calculationType = String(input.calculationType || '').toUpperCase();
    const overdueDays = positiveInteger(input.overdueDays, 'overdueDays', { min: 0, max: 3650 });
    const fixedFeeCents = nonNegativeCents(input.fixedFeeCents ?? 0, 'fixedFeeCents');
    const rateBps = positiveInteger(input.rateBps ?? 0, 'rateBps', { min: 0, max: 10000 });
    const maxFeeCents = input.maxFeeCents === null || input.maxFeeCents === undefined || input.maxFeeCents === ''
      ? null : positiveInteger(input.maxFeeCents, 'maxFeeCents', { min: 1, max: Number.MAX_SAFE_INTEGER });
    const taxCode = String(input.taxCode || '').trim().slice(0, 40);
    if (!code || !taxCode || !['ONCE', 'MONTHLY'].includes(recurrence) ||
        !['FIXED', 'RATE'].includes(calculationType) ||
        (calculationType === 'FIXED' && fixedFeeCents <= 0) ||
        (calculationType === 'RATE' && rateBps <= 0)) {
      throw new ReceivablesError('A policy code, tax code, valid recurrence and positive fixed-fee or rate configuration are required.', 400, 'INVALID_LATE_FEE_POLICY');
    }
    return withTransaction(db, () => {
      const version = Number(db.prepare(
        'SELECT COALESCE(MAX(version), 0) + 1 AS version FROM ar_late_fee_policies WHERE ledger_id = ? AND policy_code = ?'
      ).get(ledger, code).version);
      db.prepare('UPDATE ar_late_fee_policies SET is_active = 0 WHERE ledger_id = ? AND policy_code = ? AND is_active = 1')
        .run(ledger, code);
      const info = db.prepare(`
        INSERT INTO ar_late_fee_policies (
          ledger_id, policy_code, version, recurrence, overdue_days, calculation_type,
          fixed_fee_cents, rate_bps, max_fee_cents, tax_code, is_active, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      `).run(ledger, code, version, recurrence, overdueDays, calculationType,
        fixedFeeCents, rateBps, maxFeeCents, taxCode, String(actor || '').slice(0, 120));
      return db.prepare(`
        SELECT id, policy_code AS policyCode, version, recurrence, overdue_days AS overdueDays,
          calculation_type AS calculationType, fixed_fee_cents AS fixedFeeCents,
          rate_bps AS rateBps, max_fee_cents AS maxFeeCents, tax_code AS taxCode,
          is_active AS isActive
        FROM ar_late_fee_policies WHERE id = ?
      `).get(Number(info.lastInsertRowid));
    });
  }

  function createAdjustmentDocument({
    ledgerId = 1, invoiceId, documentType, documentNumber, issueDate = null,
    reason = '', lines = [], taxCents = 0, entityId = 'default', requestId = '',
    actor = '', traceId = '', policy = null, assessment = null, booksMetadata = null,
  } = {}) {
    const ledger = Number(ledgerId || 1);
    const type = String(documentType || '').toUpperCase();
    if (!['DEBIT_MEMO', 'LATE_FEE'].includes(type)) {
      throw new ReceivablesError('Adjustment document type is invalid.', 400, 'INVALID_ADJUSTMENT_TYPE');
    }
    const number = String(documentNumber || '').trim().toUpperCase().slice(0, 60);
    const cleanReason = String(reason || '').trim().slice(0, 500);
    const date = issueDate ? dateOnly(issueDate, 'issueDate') : utcNowIso().slice(0, 10);
    const preparer = normalizeAuditActor(actor).id;
    if (!number || !cleanReason) throw new ReceivablesError('Document number and reason are required.', 400, 'ADJUSTMENT_REQUIRED_FIELDS');
    if (!Array.isArray(lines) || lines.length === 0 || lines.length > 100) {
      throw new ReceivablesError('An adjustment must contain between 1 and 100 lines.', 400, 'ADJUSTMENT_LINES_REQUIRED');
    }
    const cleanLines = lines.map((line, index) => {
      const description = String(line?.description || '').trim().slice(0, 500);
      const quantityMilli = line?.quantityMilli === undefined ? 1000 : Number(line.quantityMilli);
      const unitPriceCents = line?.unitPriceCents === undefined
        ? nonNegativeCents(line?.amountCents, `lines[${index}].amountCents`)
        : nonNegativeCents(line.unitPriceCents, `lines[${index}].unitPriceCents`);
      if (!Number.isSafeInteger(quantityMilli) || quantityMilli <= 0 || unitPriceCents <= 0) {
        throw new ReceivablesError(`Adjustment line ${index + 1} requires a positive quantity, unit price and tax code.`, 400, 'INVALID_ADJUSTMENT_LINE');
      }
      const amountCents = Number((BigInt(quantityMilli) * BigInt(unitPriceCents) + 500n) / 1000n);
      const taxCode = String(line?.taxCode || '').trim().slice(0, 40);
      if (!description || !Number.isSafeInteger(amountCents) || amountCents <= 0 || !taxCode) {
        throw new ReceivablesError(`Adjustment line ${index + 1} requires a description, positive extended amount and tax code.`, 400, 'INVALID_ADJUSTMENT_LINE');
      }
      let snapshot;
      try {
        const metadataVersions = booksMetadata?.taxVersions && typeof booksMetadata.taxVersions === 'object'
          ? booksMetadata.taxVersions
          : null;
        snapshot = metadataVersions
          ? (metadataVersions[taxCode] ?? metadataVersions[taxCode.toUpperCase()] ?? null)
          : getTaxCodeVersion?.(ledger, taxCode, date);
      }
      catch { throw new ReceivablesError('Books tax configuration could not be resolved for the adjustment date.', 503, 'TAX_CONFIGURATION_UNAVAILABLE'); }
      if (!snapshot || !snapshot.isActive || !['both', 'sales'].includes(String(snapshot.appliesTo || '').toLowerCase()) ||
          !Number.isSafeInteger(Number(snapshot.taxCodeId)) || !Number.isSafeInteger(Number(snapshot.versionId))) {
        throw new ReceivablesError(`Tax code "${taxCode}" has no valid effective version for the adjustment date.`, 409, 'TAX_CODE_NOT_VALID_ON_DATE');
      }
      return {
        lineNumber: index + 1, description, quantityMilli, unitPriceCents, amountCents, taxCode,
        taxCodeId: Number(snapshot.taxCodeId), taxCodeVersionId: Number(snapshot.versionId),
        taxRateBps: Number(snapshot.rateBps), taxAppliesTo: snapshot.appliesTo,
        taxIsRecoverable: Boolean(snapshot.isRecoverable),
        taxReportCategory: String(snapshot.reportCategory || 'standard'),
      };
    });
    const subtotal = cleanLines.reduce((sum, line) => sum + line.amountCents, 0);
    if (!Number.isSafeInteger(subtotal) || subtotal <= 0) throw new ReceivablesError('Adjustment subtotal must be positive and within the supported range.', 400, 'INVALID_ADJUSTMENT_SUBTOTAL');
    const tax = nonNegativeCents(taxCents, 'taxCents');
    const total = subtotal + tax;
    if (!Number.isSafeInteger(total) || total <= 0) throw new ReceivablesError('Adjustment total is invalid.', 400, 'INVALID_ADJUSTMENT_TOTAL');

    try {
      return withTransaction(db, () => {
      const source = db.prepare(`
        SELECT id, customer_id AS customerId, invoice_number AS invoiceNumber,
          issue_date AS issueDate, due_date AS dueDate, currency,
          balance_cents AS balanceCents, status, posting_status AS postingStatus
        FROM ar_invoices WHERE ledger_id = ? AND id = ? AND invoice_type = 'INVOICE'
      `).get(ledger, Number(invoiceId));
      if (!source) throw new ReceivablesError('Source invoice not found in this ledger.', 404, 'SOURCE_INVOICE_NOT_FOUND');
      if (source.postingStatus !== 'POSTED' || !['OPEN', 'PARTIAL'].includes(source.status) || Number(source.balanceCents) <= 0) {
        throw new ReceivablesError('Adjustments require a posted source invoice with an outstanding balance.', 409, 'SOURCE_INVOICE_NOT_ADJUSTABLE');
      }
      if (date < source.issueDate) throw new ReceivablesError('Adjustment date cannot precede the source invoice date.', 400, 'INVALID_ADJUSTMENT_DATE');
      if (type === 'LATE_FEE') {
        const currentPolicy = db.prepare(`
          SELECT id, version, recurrence, overdue_days AS overdueDays,
            calculation_type AS calculationType, fixed_fee_cents AS fixedFeeCents,
            rate_bps AS rateBps, max_fee_cents AS maxFeeCents
          FROM ar_late_fee_policies
          WHERE ledger_id = ? AND id = ? AND version = ? AND is_active = 1
        `).get(ledger, Number(policy?.id), Number(policy?.version));
        if (!currentPolicy) throw new ReceivablesError('The late-fee policy changed before assessment could be committed; reassess using its current version.', 409, 'LATE_FEE_POLICY_CHANGED');
        if (!assessment || Number(assessment.balanceCents) !== Number(source.balanceCents)) {
          throw new ReceivablesError('The source invoice balance changed while the late fee was being calculated; reassess against the current posted balance.', 409, 'LATE_FEE_BASIS_CHANGED');
        }
        const actualOverdueDays = Math.max(0, daysBetween(date, source.dueDate));
        if (actualOverdueDays < Number(currentPolicy.overdueDays) || actualOverdueDays !== Number(assessment.overdueDays)) {
          throw new ReceivablesError('The source invoice no longer satisfies the late-fee policy threshold.', 409, 'LATE_FEE_NOT_ELIGIBLE');
        }
        const expectedPeriod = currentPolicy.recurrence === 'ONCE' ? 'ONCE' : date.slice(0, 7);
        if (assessment.period !== expectedPeriod) throw new ReceivablesError('Late-fee assessment period does not match the policy recurrence.', 409, 'LATE_FEE_PERIOD_INVALID');
        const expectedFee = currentPolicy.calculationType === 'FIXED'
          ? Number(currentPolicy.fixedFeeCents)
          : Number((BigInt(source.balanceCents) * BigInt(currentPolicy.rateBps) + 5000n) / 10000n);
        const cappedFee = currentPolicy.maxFeeCents === null ? expectedFee : Math.min(expectedFee, Number(currentPolicy.maxFeeCents));
        if (subtotal !== cappedFee) throw new ReceivablesError('Late-fee amount does not match the active policy calculation.', 409, 'LATE_FEE_AMOUNT_INVALID');
        const rate = Number(cleanLines[0]?.taxRateBps);
        if (!Number.isSafeInteger(rate) || rate < 0 || rate > 10000 ||
            tax !== Number((BigInt(subtotal) * BigInt(rate) + 5000n) / 10000n)) {
          throw new ReceivablesError('Late-fee tax does not match the effective tax-code version.', 409, 'LATE_FEE_TAX_AMOUNT_INVALID');
        }
        const existingAssessment = db.prepare(`
          SELECT id, invoice_number AS invoiceNumber FROM ar_invoices
          WHERE ledger_id = ? AND related_invoice_id = ? AND invoice_type = 'LATE_FEE'
            AND adjustment_policy_code = ? AND assessment_period = ?
        `).get(ledger, Number(source.id), String(policy.policyCode), expectedPeriod);
        if (existingAssessment) {
          return {
            adjustment: listInvoices(ledger, { invoiceNumber: existingAssessment.invoiceNumber })[0],
            approvalStatus: 'PENDING_OR_COMPLETE', outboxStatus: 'existing_assessment',
          };
        }
      }
      const info = db.prepare(`
        INSERT INTO ar_invoices (
          ledger_id, customer_id, related_invoice_id, invoice_number, invoice_type,
          issue_date, due_date, subtotal_cents, tax_cents, total_cents, balance_cents,
          currency, status, posting_status, description, created_by,
          approval_status, prepared_by, approval_entity_id, approval_request_id,
          adjustment_policy_id, adjustment_policy_code, adjustment_policy_version, assessment_period,
          assessment_balance_cents, assessment_overdue_days
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'PENDING_POSTING', 'PENDING',
          ?, ?, 'PENDING_APPROVAL', ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        ledger, Number(source.customerId), Number(source.id), number, type,
        date, source.dueDate, subtotal, tax, total, source.currency,
        `${type === 'LATE_FEE' ? 'Late fee' : 'Debit memo'}: ${cleanReason}`,
        preparer, preparer, String(entityId || 'default').slice(0, 80), String(requestId || '').slice(0, 120),
        policy?.id ?? null, policy?.policyCode ?? null, policy?.version ?? null, assessment?.period ?? null,
        assessment?.balanceCents ?? null, assessment?.overdueDays ?? null
      );
      const adjustmentId = Number(info.lastInsertRowid);
      const insertLine = db.prepare(`
        INSERT INTO ar_invoice_lines (
          invoice_id, line_number, description, quantity_milli, unit_price_cents,
          line_total_cents, tax_code, tax_code_id, tax_code_version_id, tax_rate_bps,
          tax_applies_to, tax_is_recoverable, tax_report_category
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const line of cleanLines) {
        insertLine.run(adjustmentId, line.lineNumber, line.description, line.quantityMilli, line.unitPriceCents,
          line.amountCents, line.taxCode, line.taxCodeId, line.taxCodeVersionId,
          line.taxRateBps, line.taxAppliesTo, line.taxIsRecoverable ? 1 : 0,
          line.taxReportCategory);
      }
      appendOperationalAudit({
        ledgerId, entityId, actor, action: type === 'LATE_FEE' ? 'invoice.late_fee.assessed' : 'invoice.debit_memo.created',
        subjectType: type.toLowerCase(), subjectId: adjustmentId, customerId: source.customerId,
        requestId, traceId, reason: cleanReason, after: {
          adjustmentId, documentType: type, sourceInvoiceId: Number(source.id),
          totalCents: total, postingStatus: 'PENDING', approvalStatus: 'PENDING_APPROVAL',
          policyId: policy?.id ?? null, policyVersion: policy?.version ?? null,
          assessmentPeriod: assessment?.period ?? null,
        },
      });
      return {
        adjustment: listInvoices(ledger, { customerId: source.customerId }).find((row) => row.id === adjustmentId),
        approvalStatus: 'PENDING_APPROVAL', outboxStatus: 'awaiting_approval',
      };
      });
    } catch (err) {
      if (/UNIQUE constraint failed/i.test(String(err?.message || err))) {
        throw new ReceivablesError(`Adjustment document number "${number}" already exists in this ledger.`, 409, 'DUPLICATE_ADJUSTMENT_DOCUMENT');
      }
      throw err;
    }
  }

  function createDebitMemo({ ledgerId = 1, invoiceId, debitMemoNumber, memoDate, reason, lines = [], taxCents = 0, entityId = 'default', requestId = '', actor = '', traceId = '', booksMetadata = null } = {}) {
    return createAdjustmentDocument({
      ledgerId, invoiceId, documentType: 'DEBIT_MEMO', documentNumber: debitMemoNumber,
      issueDate: memoDate, reason, lines, taxCents, entityId, requestId, actor, traceId, booksMetadata,
    });
  }

  function createLateFee({ ledgerId = 1, invoiceId, policyCode, assessmentDate = null, documentNumber, entityId = 'default', requestId = '', actor = '', traceId = '', booksMetadata = null } = {}) {
    const ledger = Number(ledgerId || 1);
    const date = assessmentDate ? dateOnly(assessmentDate, 'assessmentDate') : utcNowIso().slice(0, 10);
    const source = db.prepare(`
      SELECT id, due_date AS dueDate, balance_cents AS balanceCents, status,
        posting_status AS postingStatus
      FROM ar_invoices WHERE ledger_id = ? AND id = ? AND invoice_type = 'INVOICE'
    `).get(ledger, Number(invoiceId));
    if (!source) throw new ReceivablesError('Source invoice not found in this ledger.', 404, 'SOURCE_INVOICE_NOT_FOUND');
    if (source.postingStatus !== 'POSTED' || !['OPEN', 'PARTIAL'].includes(source.status) || Number(source.balanceCents) <= 0) {
      throw new ReceivablesError('Late fees require a posted source invoice with an outstanding balance.', 409, 'SOURCE_INVOICE_NOT_ADJUSTABLE');
    }
    const policy = db.prepare(`
      SELECT id, policy_code AS policyCode, version, recurrence, overdue_days AS overdueDays,
        calculation_type AS calculationType, fixed_fee_cents AS fixedFeeCents,
        rate_bps AS rateBps, max_fee_cents AS maxFeeCents, tax_code AS taxCode
      FROM ar_late_fee_policies
      WHERE ledger_id = ? AND policy_code = ? AND is_active = 1
    `).get(ledger, String(policyCode || '').trim().toUpperCase());
    if (!policy) throw new ReceivablesError('No active late-fee policy is configured for this ledger.', 404, 'LATE_FEE_POLICY_NOT_FOUND');
    const overdueDays = Math.max(0, daysBetween(date, source.dueDate));
    if (overdueDays < Number(policy.overdueDays)) {
      throw new ReceivablesError('The source invoice has not reached the policy overdue threshold.', 409, 'LATE_FEE_NOT_ELIGIBLE', { overdueDays, requiredOverdueDays: Number(policy.overdueDays) });
    }
    const period = policy.recurrence === 'ONCE' ? 'ONCE' : date.slice(0, 7);
    const alreadyAssessed = db.prepare(`
      SELECT id, invoice_number AS invoiceNumber FROM ar_invoices
      WHERE ledger_id = ? AND related_invoice_id = ? AND invoice_type = 'LATE_FEE'
        AND adjustment_policy_code = ? AND assessment_period = ?
    `).get(ledger, Number(invoiceId), String(policy.policyCode), period);
    if (alreadyAssessed) return { adjustment: listInvoices(ledger, { invoiceNumber: alreadyAssessed.invoiceNumber })[0], approvalStatus: 'PENDING_OR_COMPLETE', outboxStatus: 'existing_assessment' };
    const basis = Number(source.balanceCents);
    let fee = policy.calculationType === 'FIXED'
      ? Number(policy.fixedFeeCents)
      : Number((BigInt(basis) * BigInt(policy.rateBps) + 5000n) / 10000n);
    if (policy.maxFeeCents !== null) fee = Math.min(fee, Number(policy.maxFeeCents));
    if (!Number.isSafeInteger(fee) || fee <= 0) throw new ReceivablesError('Late-fee policy calculated a zero or invalid amount.', 409, 'LATE_FEE_AMOUNT_INVALID');
    let taxSnapshot;
    try {
      const metadataVersions = booksMetadata?.taxVersions && typeof booksMetadata.taxVersions === 'object'
        ? booksMetadata.taxVersions
        : null;
      taxSnapshot = metadataVersions
        ? (metadataVersions[policy.taxCode] ?? metadataVersions[String(policy.taxCode).toUpperCase()] ?? null)
        : getTaxCodeVersion?.(ledger, policy.taxCode, date);
    }
    catch { throw new ReceivablesError('Books tax configuration could not be resolved for the late-fee date.', 503, 'TAX_CONFIGURATION_UNAVAILABLE'); }
    if (!taxSnapshot || !taxSnapshot.isActive || !['both', 'sales'].includes(String(taxSnapshot.appliesTo || '').toLowerCase())) {
      throw new ReceivablesError('The late-fee policy tax code is not valid on the assessment date.', 409, 'LATE_FEE_TAX_CODE_INVALID');
    }
    const taxRateBps = Number(taxSnapshot.rateBps);
    if (!Number.isSafeInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > 10000) {
      throw new ReceivablesError('The late-fee policy tax code returned an invalid effective rate.', 409, 'LATE_FEE_TAX_CODE_INVALID');
    }
    const tax = Number((BigInt(fee) * BigInt(taxRateBps) + 5000n) / 10000n);
    const number = documentNumber || `LF-${String(invoiceId).padStart(8, '0')}-${period.replace('-', '')}-P${policy.id}`;
    return createAdjustmentDocument({
      ledgerId, invoiceId, documentType: 'LATE_FEE', documentNumber: number,
      issueDate: date, reason: `Policy ${policy.policyCode} v${policy.version} late fee assessment`,
      lines: [{ description: `Late fee under policy ${policy.policyCode} v${policy.version}`, amountCents: fee, taxCode: policy.taxCode }],
      taxCents: tax, entityId, requestId, actor, traceId, policy, booksMetadata,
      assessment: { period, balanceCents: basis, overdueDays },
    });
  }

  function approveAdjustment(ledgerId, adjustmentId, approverId) {
    const ledger = Number(ledgerId || 1);
    const approverActor = normalizeAuditActor(approverId);
    const approver = approverActor.id;
    if (!approver) throw new ReceivablesError('An authenticated approver identity is required.', 400, 'APPROVER_REQUIRED');
    return withTransaction(db, () => {
      const adjustment = db.prepare(`
        SELECT id, customer_id AS customerId, related_invoice_id AS sourceInvoiceId,
          invoice_number AS invoiceNumber, invoice_type AS invoiceType,
          issue_date AS issueDate, total_cents AS totalCents, subtotal_cents AS subtotalCents,
          tax_cents AS taxCents, approval_status AS approvalStatus,
          prepared_by AS preparedBy, approval_entity_id AS entityId, approval_request_id AS requestId
        FROM ar_invoices WHERE ledger_id = ? AND id = ?
          AND invoice_type IN ('DEBIT_MEMO', 'LATE_FEE')
      `).get(ledger, Number(adjustmentId));
      if (!adjustment) throw new ReceivablesError('Adjustment document not found.', 404, 'ADJUSTMENT_NOT_FOUND');
      if (adjustment.approvalStatus !== 'PENDING_APPROVAL') throw new ReceivablesError('Adjustment is not awaiting approval.', 409, 'ADJUSTMENT_NOT_PENDING');
      if (String(adjustment.preparedBy).trim().toLowerCase() === approver.toLowerCase()) throw new ReceivablesError('Adjustment preparer cannot approve their own adjustment.', 403, 'SOD_SELF_APPROVAL_FORBIDDEN');
      const source = db.prepare(`
        SELECT id FROM ar_invoices WHERE ledger_id = ? AND id = ? AND invoice_type = 'INVOICE'
          AND posting_status = 'POSTED' AND status IN ('OPEN', 'PARTIAL')
      `).get(ledger, Number(adjustment.sourceInvoiceId));
      if (!source) throw new ReceivablesError('The source invoice is no longer eligible for this adjustment.', 409, 'SOURCE_INVOICE_NOT_ADJUSTABLE');
      const changed = db.prepare(`
        UPDATE ar_invoices SET approval_status = 'APPROVED', approved_by = ?, approved_at = ?
        WHERE ledger_id = ? AND id = ? AND approval_status = 'PENDING_APPROVAL'
      `).run(approver.slice(0, 120), utcNowIso(), ledger, Number(adjustmentId));
      if (Number(changed.changes) !== 1) throw new ReceivablesError('Adjustment is no longer awaiting approval.', 409, 'ADJUSTMENT_NOT_PENDING');
      const lines = db.prepare(`
        SELECT id, line_number AS lineNumber, quantity_milli AS quantityMilli,
          unit_price_cents AS unitPriceCents, line_total_cents AS amountCents, tax_code AS taxCode,
          tax_code_id AS taxCodeId, tax_code_version_id AS taxCodeVersionId,
          tax_rate_bps AS taxRateBps, tax_applies_to AS taxAppliesTo,
          tax_is_recoverable AS taxIsRecoverable, tax_report_category AS taxReportCategory
        FROM ar_invoice_lines WHERE invoice_id = ? ORDER BY line_number, id
      `).all(Number(adjustment.id));
      const payload = {
        amountCents: Number(adjustment.totalCents),
        subtotalCents: Number(adjustment.subtotalCents),
        taxCents: Number(adjustment.taxCents),
        taxTreatment: 'TAX_EXCLUSIVE',
        lines: lines.map((line) => ({
          sourceLineId: Number(line.id), lineNumber: Number(line.lineNumber),
          quantityMilli: Number(line.quantityMilli), unitPriceCents: Number(line.unitPriceCents),
          amountCents: Number(line.amountCents), taxCode: String(line.taxCode),
          taxCodeId: Number(line.taxCodeId), taxCodeVersionId: Number(line.taxCodeVersionId),
          taxRateBps: Number(line.taxRateBps), taxAppliesTo: line.taxAppliesTo || 'sales',
          taxIsRecoverable: Boolean(line.taxIsRecoverable), taxReportCategory: line.taxReportCategory || 'standard',
        })),
        invoiceId: Number(adjustment.id), relatedInvoiceId: Number(adjustment.sourceInvoiceId),
        invoiceType: adjustment.invoiceType, invoiceNumber: adjustment.invoiceNumber,
        customerId: Number(adjustment.customerId),
      };
      const eventType = adjustment.invoiceType === 'DEBIT_MEMO' ? 'AR_DEBIT_MEMO_POSTED' : 'AR_LATE_FEE_POSTED';
      const adjOutboxInfo = db.prepare(`
        INSERT INTO ar_events_outbox (
          idempotency_key, request_id, event_type, aggregate_id, entity_id, ledger_id,
          effective_date, external_ref, description, payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(`ar-${adjustment.invoiceType.toLowerCase()}:${ledger}:${adjustment.invoiceNumber}:posted:v1`,
        String(adjustment.requestId || '').slice(0, 120), eventType, Number(adjustment.id),
        String(adjustment.entityId || 'default').slice(0, 80), ledger, adjustment.issueDate,
        adjustment.invoiceNumber, `AR ${adjustment.invoiceType.toLowerCase()} ${adjustment.invoiceNumber} against invoice ${adjustment.sourceInvoiceId}`,
        JSON.stringify(payload));
      const outboxId = Number(adjOutboxInfo.lastInsertRowid);
      const auditId = appendOperationalAudit({
        ledgerId, entityId: adjustment.entityId, actor: approverActor,
        action: adjustment.invoiceType === 'DEBIT_MEMO' ? 'invoice.debit_memo.approved' : 'invoice.late_fee.approved',
        subjectType: adjustment.invoiceType.toLowerCase(), subjectId: Number(adjustment.id),
        customerId: Number(adjustment.customerId), outboxId, requestId: adjustment.requestId,
        reason: 'Approved for Books posting',
        after: { adjustmentId: Number(adjustment.id), sourceInvoiceId: Number(adjustment.sourceInvoiceId), approvalStatus: 'APPROVED' },
      });
      attachOutboxProvenance(db, 'ar_events_outbox', outboxId, approverActor, {
        sourceActionRef: adjustment.invoiceType === 'DEBIT_MEMO' ? 'receivables.debit_memo.approve' : 'receivables.late_fee.approve',
        sourceRecordRef: `ar_invoices:${Number(adjustment.id)}`,
        sourceAuditRef: auditId ? `ar_operational_audit:${auditId}` : '',
        sourceEventRef: `ar_events_outbox:${outboxId}`,
      });
      return db.prepare('SELECT * FROM ar_invoices WHERE ledger_id = ? AND id = ?').get(ledger, Number(adjustmentId));
    });
  }

  function rejectAdjustment(ledgerId, adjustmentId, approverId, reason = '') {
    const ledger = Number(ledgerId || 1);
    const approverActor = normalizeAuditActor(approverId);
    const approver = approverActor.id;
    const cleanReason = String(reason || '').trim().slice(0, 500);
    if (!approver || !cleanReason) throw new ReceivablesError('An authenticated approver and rejection reason are required.', 400, 'REJECTION_REQUIRED');
    return withTransaction(db, () => {
      const adjustment = db.prepare(`
        SELECT id, approval_status AS approvalStatus, prepared_by AS preparedBy,
          approval_entity_id AS entityId, approval_request_id AS requestId,
          customer_id AS customerId, related_invoice_id AS sourceInvoiceId, invoice_type AS invoiceType
        FROM ar_invoices WHERE ledger_id = ? AND id = ?
          AND invoice_type IN ('DEBIT_MEMO', 'LATE_FEE')
      `).get(ledger, Number(adjustmentId));
      if (!adjustment) throw new ReceivablesError('Adjustment document not found.', 404, 'ADJUSTMENT_NOT_FOUND');
      if (adjustment.approvalStatus !== 'PENDING_APPROVAL') throw new ReceivablesError('Adjustment is not awaiting approval.', 409, 'ADJUSTMENT_NOT_PENDING');
      if (String(adjustment.preparedBy).trim().toLowerCase() === approver.toLowerCase()) throw new ReceivablesError('Adjustment preparer cannot reject their own adjustment.', 403, 'SOD_SELF_APPROVAL_FORBIDDEN');
      db.prepare(`
        UPDATE ar_invoices SET approval_status = 'REJECTED', rejected_by = ?, rejected_at = ?,
          rejection_reason = ?, status = 'REJECTED', posting_status = 'FAILED', balance_cents = 0
        WHERE ledger_id = ? AND id = ? AND approval_status = 'PENDING_APPROVAL'
      `).run(approver.slice(0, 120), utcNowIso(), cleanReason, ledger, Number(adjustmentId));
      appendOperationalAudit({
        ledgerId, entityId: adjustment.entityId, actor: approverActor,
        action: 'invoice.adjustment.rejected', subjectType: String(adjustment.invoiceType || 'adjustment').toLowerCase(),
        subjectId: Number(adjustmentId), customerId: Number(adjustment.customerId),
        requestId: adjustment.requestId, reason: cleanReason,
        after: { adjustmentId: Number(adjustmentId), sourceInvoiceId: Number(adjustment.sourceInvoiceId), approvalStatus: 'REJECTED' },
      });
      return db.prepare('SELECT * FROM ar_invoices WHERE ledger_id = ? AND id = ?').get(ledger, Number(adjustmentId));
    });
  }

    function listReceipts(ledgerId = 1, { status = null, limit = 100 } = {}) {
    const clauses = ['r.ledger_id = ?'];
    const params = [Number(ledgerId || 1)];
    if (status) { clauses.push('r.status = ?'); params.push(String(status).toUpperCase()); }
    params.push(Math.min(200, Math.max(1, Number(limit || 100))));
    return db.prepare(`
      SELECT r.id, r.ledger_id AS ledgerId, r.customer_id AS customerId,
             c.legal_name AS customerName, r.receipt_date AS receiptDate,
             r.method, r.reference, r.total_cents AS totalCents,
             r.unapplied_cents AS unappliedCents, r.status,
             r.posting_status AS postingStatus, r.gl_event_id AS glEventId, r.journal_entry_id AS journalEntryId,
             r.created_at AS createdAt
      FROM ar_receipts r LEFT JOIN ar_customers c ON c.id = r.customer_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY r.receipt_date DESC, r.id DESC LIMIT ?
    `).all(...params);
  }

  function getAging(ledgerId = 1, { asOfDate = utcNowIso().slice(0, 10) } = {}) {
    const asOf = dateOnly(asOfDate, 'asOfDate');
    const rows = db.prepare(`
      WITH movements AS (
        SELECT i.id AS invoiceId, i.total_cents AS amountCents, i.issue_date AS effectiveDate
        FROM ar_invoices i
        WHERE i.ledger_id = ? AND i.invoice_type = 'INVOICE'
          AND i.posting_status = 'POSTED' AND i.status NOT IN ('VOID', 'REJECTED', 'DRAFT')
        UNION ALL
        SELECT adj.related_invoice_id AS invoiceId, adj.total_cents AS amountCents, adj.issue_date AS effectiveDate
        FROM ar_invoices adj
        WHERE adj.ledger_id = ? AND adj.invoice_type IN ('DEBIT_MEMO', 'LATE_FEE')
          AND adj.related_invoice_id IS NOT NULL AND adj.posting_status = 'POSTED'
          AND adj.status NOT IN ('VOID', 'REJECTED', 'DRAFT')
        UNION ALL
        SELECT cm.related_invoice_id AS invoiceId, -cm.total_cents AS amountCents, cm.issue_date AS effectiveDate
        FROM ar_invoices cm
        WHERE cm.ledger_id = ? AND cm.invoice_type = 'CREDIT_MEMO'
          AND cm.related_invoice_id IS NOT NULL AND cm.posting_status = 'POSTED'
          AND cm.status NOT IN ('VOID', 'REJECTED', 'DRAFT')
        UNION ALL
        SELECT a.invoice_id AS invoiceId, -a.applied_cents AS amountCents,
          COALESCE(
            (SELECT o.effective_date FROM ar_events_outbox o
             WHERE o.aggregate_id = a.id AND o.event_type = 'AR_CASH_APPLIED' AND o.status = 'posted'
             ORDER BY o.id DESC LIMIT 1),
            substr(a.posted_at, 1, 10), substr(a.created_at, 1, 10)
          ) AS effectiveDate
        FROM ar_receipt_applications a
        JOIN ar_receipts r ON r.id = a.receipt_id
        WHERE r.ledger_id = ? AND a.posting_status = 'POSTED' AND a.reversed_at IS NULL
        UNION ALL
        SELECT w.invoice_id AS invoiceId, -w.amount_cents AS amountCents,
          COALESCE(
            (SELECT o.effective_date FROM ar_events_outbox o
             WHERE o.aggregate_id = w.id AND o.event_type = 'AR_WRITE_OFF' AND o.status = 'posted'
             ORDER BY o.id DESC LIMIT 1),
            substr(w.posted_at, 1, 10), substr(w.created_at, 1, 10)
          ) AS effectiveDate
        FROM ar_write_offs w
        WHERE w.ledger_id = ? AND w.status = 'POSTED'
      ),
      invoice_balances AS (
        SELECT invoiceId, SUM(amountCents) AS balanceCents
        FROM movements
        WHERE effectiveDate IS NOT NULL AND effectiveDate <= ?
        GROUP BY invoiceId
        HAVING SUM(amountCents) > 0
      )
      SELECT i.id, i.customer_id AS customerId, c.legal_name AS customerName,
             i.invoice_number AS invoiceNumber, i.issue_date AS issueDate,
             i.due_date AS dueDate, b.balanceCents,
             i.is_disputed AS isDisputed
      FROM ar_invoices i
      JOIN ar_customers c ON c.id = i.customer_id
      JOIN invoice_balances b ON b.invoiceId = i.id
      WHERE i.ledger_id = ? AND i.invoice_type = 'INVOICE'
        AND i.posting_status = 'POSTED' AND i.issue_date <= ?
      ORDER BY c.legal_name COLLATE NOCASE, i.due_date, i.id
    `).all(
      Number(ledgerId || 1), Number(ledgerId || 1), Number(ledgerId || 1),
      Number(ledgerId || 1), Number(ledgerId || 1),
      asOf, Number(ledgerId || 1), asOf
    );
    const buckets = ['current', 'days1to30', 'days31to60', 'days61to90', 'days90Plus'];
    const totals = Object.fromEntries(buckets.map((key) => [`${key}Cents`, 0]));
    totals.totalCents = 0;
    const customers = new Map();
    const invoices = rows.map((row) => {
      const daysPastDue = Math.max(0, daysBetween(asOf, row.dueDate));
      const bucket = daysPastDue === 0 ? 'current'
        : daysPastDue <= 30 ? 'days1to30'
        : daysPastDue <= 60 ? 'days31to60'
        : daysPastDue <= 90 ? 'days61to90' : 'days90Plus';
      const amount = Number(row.balanceCents);
      totals[`${bucket}Cents`] += amount;
      totals.totalCents += amount;
      if (!customers.has(row.customerId)) {
        customers.set(row.customerId, {
          customerId: row.customerId, customerName: row.customerName,
          ...Object.fromEntries(buckets.map((key) => [`${key}Cents`, 0])),
          totalCents: 0, openInvoiceCount: 0,
        });
      }
      const customer = customers.get(row.customerId);
      customer[`${bucket}Cents`] += amount;
      customer.totalCents += amount;
      customer.openInvoiceCount += 1;
      return { ...row, daysPastDue, agingBucket: bucket };
    });
    return { ledgerId: Number(ledgerId || 1), asOfDate: asOf, totals, customers: [...customers.values()], invoices };
  }

  function recordReceipt({
    ledgerId = 1, customerId = null, receiptDate = null, method = 'EFT',
    reference = '', totalCents, entityId = 'default', requestId = '', actor = { type: 'system', id: 'receivables.internal' }, traceId = '',
  } = {}) {
    const date = receiptDate ? dateOnly(receiptDate, 'receiptDate') : utcNowIso().slice(0, 10);
    const amount = nonNegativeCents(totalCents, 'totalCents');
    if (amount <= 0) throw new ReceivablesError('Receipt total must be greater than zero.', 400, 'INVALID_RECEIPT_AMOUNT');
    const cleanMethod = String(method || 'OTHER').trim().toUpperCase();
    if (!['ACH', 'EFT', 'CHECK', 'CARD', 'WIRE', 'CASH', 'OTHER'].includes(cleanMethod)) {
      throw new ReceivablesError('Receipt method is invalid.', 400, 'INVALID_RECEIPT_METHOD');
    }
    const customer = customerId === null || customerId === '' ? null : getCustomer(ledgerId, customerId);
    if (customerId !== null && customerId !== '' && !customer) {
      throw new ReceivablesError('Customer not found.', 404, 'CUSTOMER_NOT_FOUND');
    }
    const cleanRef = String(reference || '').trim().slice(0, 120);
    return withTransaction(db, () => {
      const info = db.prepare(`
        INSERT INTO ar_receipts (
          ledger_id, customer_id, receipt_date, method, reference, total_cents, unapplied_cents
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(Number(ledgerId || 1), customer?.id || null, date, cleanMethod, cleanRef, amount, amount);
      const receiptId = Number(info.lastInsertRowid);
      const payload = {
        amountCents: amount, receiptId, customerId: customer?.id || null,
        receiptReference: cleanRef, method: cleanMethod,
      };
      db.prepare(`
        INSERT INTO ar_events_outbox (
          idempotency_key, request_id, event_type, aggregate_id, entity_id, ledger_id,
          effective_date, external_ref, description, payload_json
        ) VALUES (?, ?, 'AR_CASH_RECEIVED', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        `ar-cash-received:${Number(ledgerId || 1)}:${receiptId}:v1`,
        String(requestId || '').slice(0, 120), receiptId,
        String(entityId || 'default').slice(0, 80), Number(ledgerId || 1),
        date, cleanRef, `Customer receipt ${cleanRef || receiptId}`, JSON.stringify(payload)
      );
      const outboxId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
      const receiptAuditId = appendOperationalAudit({
        ledgerId, entityId, actor, action: 'receipt.created',
        subjectType: 'receipt', subjectId: receiptId, customerId: customer?.id || null,
        outboxId, requestId, traceId, after: {
          receiptId, receiptDate: date, method: cleanMethod, totalCents: amount,
          unappliedCents: amount, postingStatus: 'PENDING',
        },
      });
      attachOutboxProvenance(db, 'ar_events_outbox', outboxId, normalizeAuditActor(actor), {
        sourceActionRef: 'receivables.receipt.create',
        sourceRecordRef: `ar_receipts:${receiptId}`,
        sourceAuditRef: receiptAuditId ? `ar_operational_audit:${receiptAuditId}` : '',
        sourceEventRef: `ar_events_outbox:${outboxId}`,
      });

      return { receipt: listReceipts(ledgerId).find((row) => row.id === receiptId), outboxStatus: 'pending' };
    });
  }

  function applyReceipt({
    ledgerId = 1, receiptId, allocations = [], applicationDate = utcNowIso().slice(0, 10), requestId = '', entityId = 'default',
    actor = { type: 'system', id: 'receivables.internal' }, traceId = '',
  } = {}) {
    // Balance checks and reservation inserts must share one IMMEDIATE
    // transaction. Otherwise a pending credit memo/write-off can race a cash
    // application and allow the combined adjustments to exceed invoice AR.
    return withTransaction(db, () => {
      const effectiveDate = dateOnly(applicationDate, 'applicationDate');
      const receipt = db.prepare(`
        SELECT id, customer_id AS customerId, receipt_date AS receiptDate,
               reference, total_cents AS totalCents, unapplied_cents AS unappliedCents,
               status, posting_status AS postingStatus, gl_event_id AS glEventId
        FROM ar_receipts WHERE ledger_id = ? AND id = ?
      `).get(Number(ledgerId || 1), Number(receiptId));
      if (!receipt) throw new ReceivablesError('Receipt not found.', 404, 'RECEIPT_NOT_FOUND');
      if (receipt.postingStatus !== 'POSTED') {
        throw new ReceivablesError('Receipt must be accepted by Entry.Books before it can be applied.', 409, 'RECEIPT_NOT_POSTED');
      }
      if (effectiveDate < receipt.receiptDate) {
        throw new ReceivablesError('Application date cannot be earlier than the receipt date.', 400, 'INVALID_APPLICATION_DATE');
      }
      if (!['UNAPPLIED', 'PARTIAL'].includes(receipt.status)) {
        throw new ReceivablesError('Receipt has no unapplied balance.', 409, 'RECEIPT_NOT_APPLICABLE');
      }
      const pendingReceipt = db.prepare(`
        SELECT COALESCE(SUM(applied_cents), 0) AS pendingCents
        FROM ar_receipt_applications
        WHERE receipt_id = ? AND posting_status = 'PENDING' AND reversed_at IS NULL
      `).get(Number(receiptId));
      const availableCents = Number(receipt.unappliedCents) - Number(pendingReceipt.pendingCents || 0);
      if (availableCents <= 0) throw new ReceivablesError('Receipt has no unapplied balance available.', 409, 'NO_UNAPPLIED_CASH');

      let requested = allocations;
      if (!Array.isArray(requested) || requested.length === 0) {
        const matches = db.prepare(`
          SELECT id, customer_id AS customerId, balance_cents AS balanceCents
          FROM ar_invoices
          WHERE ledger_id = ? AND invoice_type = 'INVOICE'
            AND invoice_number = ? AND posting_status = 'POSTED'
            AND status IN ('OPEN', 'PARTIAL') AND balance_cents > 0
        `).all(Number(ledgerId || 1), String(receipt.reference || '').trim().toUpperCase());
        if (matches.length !== 1 || Number(matches[0].balanceCents) !== availableCents ||
            (receipt.customerId && Number(matches[0].customerId) !== Number(receipt.customerId))) {
          throw new ReceivablesError('No exact invoice-number and amount match was found. Supply explicit remittance allocations; cash is not applied to the oldest invoice automatically.', 409, 'NO_EXACT_CASH_MATCH');
        }
        requested = [{ invoiceId: matches[0].id, appliedCents: availableCents }];
      }
      if (requested.length > 100) throw new ReceivablesError('A receipt can be applied to at most 100 invoices per request.', 400, 'TOO_MANY_ALLOCATIONS');

      const seen = new Set();
      const resolved = [];
      let totalApplied = 0;
      for (const item of requested) {
        const invoiceId = Number(item?.invoiceId);
        if (!Number.isSafeInteger(invoiceId) || seen.has(invoiceId)) {
          throw new ReceivablesError('Each invoice may appear only once in an application request.', 400, 'INVALID_ALLOCATION');
        }
        seen.add(invoiceId);
        const amount = nonNegativeCents(item.appliedCents, 'appliedCents');
        if (amount <= 0) throw new ReceivablesError('appliedCents must be greater than zero.', 400, 'INVALID_ALLOCATION');
        const invoice = db.prepare(`
          SELECT id, customer_id AS customerId, invoice_number AS invoiceNumber,
                 issue_date AS issueDate, balance_cents AS balanceCents,
                 status, posting_status AS postingStatus
          FROM ar_invoices
          WHERE ledger_id = ? AND id = ? AND invoice_type = 'INVOICE'
        `).get(Number(ledgerId || 1), invoiceId);
        if (!invoice || invoice.postingStatus !== 'POSTED' || !['OPEN', 'PARTIAL'].includes(invoice.status)) {
          throw new ReceivablesError(`Invoice #${invoiceId} is not open for cash application.`, 409, 'INVOICE_NOT_APPLICABLE');
        }
        if (effectiveDate < invoice.issueDate) {
          throw new ReceivablesError('Application date cannot be earlier than the invoice date.', 400, 'INVALID_APPLICATION_DATE');
        }
        if (receipt.customerId && Number(invoice.customerId) !== Number(receipt.customerId)) {
          throw new ReceivablesError('Receipt and invoice must belong to the same customer.', 400, 'CUSTOMER_MISMATCH');
        }
        const reservedCents = getPendingInvoiceReservations(ledgerId, invoiceId);
        const remaining = Number(invoice.balanceCents) - reservedCents;
        if (amount > remaining) {
          throw new ReceivablesError(`Application exceeds the invoice balance available after pending applications, credit memos and write-offs for ${invoice.invoiceNumber}.`, 400, 'APPLICATION_EXCEEDS_INVOICE');
        }
        totalApplied += amount;
        if (!Number.isSafeInteger(totalApplied)) {
          throw new ReceivablesError('Application total exceeds the supported range.', 400, 'AMOUNT_OVERFLOW');
        }
        resolved.push({ invoice, amount });
      }
      if (totalApplied > availableCents) {
        throw new ReceivablesError('Applications exceed the receipt’s unapplied balance.', 400, 'APPLICATION_EXCEEDS_RECEIPT');
      }

      const results = [];
      for (const item of resolved) {
        const info = db.prepare(`
          INSERT INTO ar_receipt_applications (receipt_id, invoice_id, applied_cents)
          VALUES (?, ?, ?)
        `).run(Number(receiptId), item.invoice.id, item.amount);
        const applicationId = Number(info.lastInsertRowid);
        const payload = {
          amountCents: item.amount, receiptId: Number(receiptId),
          invoiceId: item.invoice.id, applicationId,
          customerId: Number(item.invoice.customerId),
        };
        db.prepare(`
          INSERT INTO ar_events_outbox (
            idempotency_key, request_id, event_type, aggregate_id, entity_id, ledger_id,
            effective_date, external_ref, description, payload_json
          ) VALUES (?, ?, 'AR_CASH_APPLIED', ?, ?, ?, ?, ?, ?, ?)
        `).run(
          `ar-cash-applied:${Number(ledgerId || 1)}:${applicationId}:v1`,
          String(requestId || '').slice(0, 120), applicationId,
          String(entityId || 'default').slice(0, 80), Number(ledgerId || 1),
          effectiveDate, item.invoice.invoiceNumber,
          `Apply receipt ${receipt.reference || receiptId} to ${item.invoice.invoiceNumber}`,
          JSON.stringify(payload)
        );
        const outboxId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
        const appAuditId = appendOperationalAudit({
          ledgerId, entityId, actor, action: 'receipt.application.created',
          subjectType: 'receipt_application', subjectId: applicationId,
          customerId: Number(item.invoice.customerId), outboxId, requestId, traceId,
          before: {
            invoiceBalanceCents: Number(item.invoice.balanceCents),
            receiptUnappliedCents: Number(receipt.unappliedCents),
            pendingInvoiceReservationsCents: getPendingInvoiceReservations(ledgerId, item.invoice.id) - item.amount,
          },
          after: {
            invoiceId: Number(item.invoice.id), receiptId: Number(receiptId),
            appliedCents: item.amount, invoiceBalanceCents: Number(item.invoice.balanceCents),
            receiptUnappliedCents: Number(receipt.unappliedCents),
            pendingInvoiceReservationsCents: getPendingInvoiceReservations(ledgerId, item.invoice.id),
            postingStatus: 'PENDING',
          },
        });
        attachOutboxProvenance(db, 'ar_events_outbox', outboxId, normalizeAuditActor(actor), {
          sourceActionRef: 'receivables.receipt.apply',
          sourceRecordRef: `ar_receipt_applications:${applicationId}`,
          sourceAuditRef: appAuditId ? `ar_operational_audit:${appAuditId}` : '',
          sourceEventRef: `ar_events_outbox:${outboxId}`,
        });

        results.push({ applicationId, invoiceId: item.invoice.id, appliedCents: item.amount, outboxStatus: 'pending' });
      }
      return { receiptId: Number(receiptId), applications: results, unappliedCents: availableCents - totalApplied };
    });
  }

  function createDispute({
    ledgerId = 1, customerId, invoiceId = null, receiptId = null,
    disputeType = 'DISPUTE', reasonCode, amountCents, assignedDept = '',
    assignedTo = '', slaDueDate = null,
  } = {}) {
    const customer = getCustomer(ledgerId, customerId);
    if (!customer) throw new ReceivablesError('Customer not found.', 404, 'CUSTOMER_NOT_FOUND');
    const type = String(disputeType || 'DISPUTE').toUpperCase();
    if (!['DISPUTE', 'DEDUCTION'].includes(type)) throw new ReceivablesError('disputeType must be DISPUTE or DEDUCTION.', 400, 'INVALID_DISPUTE_TYPE');
    const reason = String(reasonCode || '').trim().toUpperCase();
    const allowedReasons = ['PRICE_ERROR', 'DAMAGED_GOODS', 'MISSING_PO', 'SERVICE_QUALITY', 'TAX_DISPUTE', 'SHORT_PAY', 'DUPLICATE_BILLING', 'OTHER'];
    if (!allowedReasons.includes(reason)) throw new ReceivablesError('reasonCode is not supported.', 400, 'INVALID_DISPUTE_REASON');
    const amount = nonNegativeCents(amountCents, 'amountCents');
    if (amount <= 0) throw new ReceivablesError('Dispute amount must be greater than zero.', 400, 'INVALID_DISPUTE_AMOUNT');
    if (invoiceId) {
      const invoice = db.prepare("SELECT customer_id AS customerId, balance_cents AS balanceCents FROM ar_invoices WHERE ledger_id = ? AND id = ? AND invoice_type = 'INVOICE'").get(Number(ledgerId || 1), Number(invoiceId));
      if (!invoice || Number(invoice.customerId) !== Number(customerId)) throw new ReceivablesError('Disputes must reference a source invoice belonging to the selected customer; adjustment documents are not independent receivables.', 400, 'CUSTOMER_MISMATCH');
      if (amount > Number(invoice.balanceCents)) throw new ReceivablesError('Dispute amount cannot exceed the linked invoice balance.', 400, 'DISPUTE_EXCEEDS_BALANCE');
    }
    if (receiptId) {
      const receipt = db.prepare('SELECT customer_id AS customerId FROM ar_receipts WHERE ledger_id = ? AND id = ?').get(Number(ledgerId || 1), Number(receiptId));
      if (!receipt || (receipt.customerId && Number(receipt.customerId) !== Number(customerId))) throw new ReceivablesError('Dispute receipt must belong to the selected customer.', 400, 'CUSTOMER_MISMATCH');
    }
    const due = slaDueDate ? dateOnly(slaDueDate, 'slaDueDate') : addDays(utcNowIso().slice(0, 10), 5);
    const info = withTransaction(db, () => {
      const inserted = db.prepare(`
        INSERT INTO ar_disputes (
          ledger_id, customer_id, invoice_id, receipt_id, dispute_type, reason_code,
          amount_cents, assigned_dept, assigned_to, sla_due_date
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(Number(ledgerId || 1), Number(customerId), invoiceId ? Number(invoiceId) : null,
        receiptId ? Number(receiptId) : null, type, reason, amount,
        String(assignedDept || '').slice(0, 80), String(assignedTo || '').slice(0, 120), due);
      if (invoiceId) {
        db.prepare('UPDATE ar_invoices SET is_disputed = 1 WHERE ledger_id = ? AND id = ?')
          .run(Number(ledgerId || 1), Number(invoiceId));
      }
      return inserted;
    });
    return getDispute(ledgerId, Number(info.lastInsertRowid));
  }

  function getDispute(ledgerId, disputeId) {
    return db.prepare(`
      SELECT d.id, d.ledger_id AS ledgerId, d.customer_id AS customerId,
             c.legal_name AS customerName, d.invoice_id AS invoiceId,
             d.receipt_id AS receiptId, d.dispute_type AS disputeType,
             d.reason_code AS reasonCode, d.amount_cents AS amountCents,
             d.assigned_dept AS assignedDept, d.assigned_to AS assignedTo,
             d.sla_due_date AS slaDueDate, d.status,
             d.resolution_type AS resolutionType, d.resolved_at AS resolvedAt,
             d.created_at AS createdAt
      FROM ar_disputes d JOIN ar_customers c ON c.id = d.customer_id
      WHERE d.ledger_id = ? AND d.id = ?
    `).get(Number(ledgerId || 1), Number(disputeId)) || null;
  }

  function listDisputes(ledgerId = 1, { status = null, overdueOnly = false } = {}) {
    const clauses = ['d.ledger_id = ?'];
    const params = [Number(ledgerId || 1)];
    if (status) { clauses.push('d.status = ?'); params.push(String(status).toUpperCase()); }
    if (overdueOnly) { clauses.push("d.status IN ('OPEN', 'IN_REVIEW') AND d.sla_due_date < ?"); params.push(utcNowIso().slice(0, 10)); }
    return db.prepare(`
      SELECT d.id, d.customer_id AS customerId, c.legal_name AS customerName,
             d.invoice_id AS invoiceId, d.receipt_id AS receiptId,
             d.dispute_type AS disputeType, d.reason_code AS reasonCode,
             d.amount_cents AS amountCents, d.assigned_dept AS assignedDept,
             d.assigned_to AS assignedTo, d.sla_due_date AS slaDueDate,
             d.status, d.resolution_type AS resolutionType, d.created_at AS createdAt
      FROM ar_disputes d JOIN ar_customers c ON c.id = d.customer_id
      WHERE ${clauses.join(' AND ')} ORDER BY d.sla_due_date, d.id
    `).all(...params);
  }

  function resolveDispute(ledgerId, disputeId, { resolutionType, creditMemoId = null, applicationId = null, writeOffId = null } = {}) {
    const dispute = getDispute(ledgerId, disputeId);
    if (!dispute) throw new ReceivablesError('Dispute not found.', 404, 'DISPUTE_NOT_FOUND');
    if (!['OPEN', 'IN_REVIEW'].includes(dispute.status)) throw new ReceivablesError('Dispute is already closed.', 409, 'DISPUTE_ALREADY_CLOSED');
    const resolution = String(resolutionType || '').toUpperCase();
    if (!['CREDIT_MEMO', 'CASH_APPLIED', 'WRITE_OFF', 'DENIED', 'NO_ACTION'].includes(resolution)) {
      throw new ReceivablesError('resolutionType is invalid.', 400, 'INVALID_DISPUTE_RESOLUTION');
    }
    if (resolution === 'CREDIT_MEMO') {
      const memo = db.prepare(`
        SELECT id FROM ar_invoices WHERE ledger_id = ? AND id = ?
          AND invoice_type = 'CREDIT_MEMO' AND posting_status = 'POSTED'
          AND related_invoice_id = ?
      `).get(Number(ledgerId || 1), Number(creditMemoId), Number(dispute.invoiceId));
      if (!memo) throw new ReceivablesError('A posted credit memo against the disputed invoice is required.', 409, 'CREDIT_MEMO_NOT_POSTED');
    }
    if (resolution === 'CASH_APPLIED') {
      if (!dispute.invoiceId) {
        throw new ReceivablesError('Cash-application resolution requires an invoice-linked dispute.', 409, 'DISPUTE_INVOICE_REQUIRED');
      }
      const application = db.prepare(`
        SELECT id FROM ar_receipt_applications
        WHERE id = ? AND posting_status = 'POSTED' AND invoice_id = ?
      `).get(Number(applicationId), Number(dispute.invoiceId));
      if (!application) throw new ReceivablesError('A posted cash application against the disputed invoice is required.', 409, 'CASH_APPLICATION_NOT_POSTED');
    }
    if (resolution === 'WRITE_OFF') {
      const writeOff = db.prepare(`
        SELECT id FROM ar_write_offs
        WHERE ledger_id = ? AND id = ? AND invoice_id = ? AND status = 'POSTED'
      `).get(Number(ledgerId || 1), Number(writeOffId), Number(dispute.invoiceId));
      if (!writeOff) throw new ReceivablesError('A posted write-off against the disputed invoice is required.', 409, 'WRITE_OFF_NOT_POSTED');
    }
    withTransaction(db, () => {
      const updated = db.prepare(`
        UPDATE ar_disputes SET status = 'RESOLVED', resolution_type = ?, resolved_at = ?
        WHERE ledger_id = ? AND id = ? AND status IN ('OPEN', 'IN_REVIEW')
      `).run(resolution, utcNowIso(), Number(ledgerId || 1), Number(disputeId));
      if (Number(updated.changes) !== 1) {
        throw new ReceivablesError('Dispute is already closed.', 409, 'DISPUTE_ALREADY_CLOSED');
      }
      if (dispute.invoiceId) {
        const remaining = db.prepare(`
          SELECT COUNT(*) AS count FROM ar_disputes
          WHERE ledger_id = ? AND invoice_id = ? AND status IN ('OPEN', 'IN_REVIEW')
        `).get(Number(ledgerId || 1), Number(dispute.invoiceId));
        db.prepare('UPDATE ar_invoices SET is_disputed = ? WHERE ledger_id = ? AND id = ?')
          .run(Number(remaining.count) > 0 ? 1 : 0, Number(ledgerId || 1), Number(dispute.invoiceId));
      }
    });
    return getDispute(ledgerId, disputeId);
  }

  function recordCollectionActivity({
    ledgerId = 1, customerId, invoiceId = null, activityType,
    notes = '', promiseAmountCents = null, promiseDate = null,
    nextActionDate = null, actorId = '',
  } = {}) {
    if (!getCustomer(ledgerId, customerId)) throw new ReceivablesError('Customer not found.', 404, 'CUSTOMER_NOT_FOUND');
    const type = String(activityType || '').toUpperCase();
    if (!['CALL', 'EMAIL', 'DUNNING', 'VISIT', 'PROMISE', 'NOTE'].includes(type)) {
      throw new ReceivablesError('activityType is invalid.', 400, 'INVALID_ACTIVITY_TYPE');
    }
    if (invoiceId) {
      const invoice = db.prepare("SELECT customer_id FROM ar_invoices WHERE ledger_id = ? AND id = ? AND invoice_type = 'INVOICE'").get(Number(ledgerId || 1), Number(invoiceId));
      if (!invoice || Number(invoice.customer_id) !== Number(customerId)) throw new ReceivablesError('Collection activity must reference a source invoice belonging to the selected customer; adjustment documents are not independent receivables.', 400, 'CUSTOMER_MISMATCH');
    }
    const amount = promiseAmountCents === null || promiseAmountCents === '' ? null : nonNegativeCents(promiseAmountCents, 'promiseAmountCents');
    const promise = promiseDate ? dateOnly(promiseDate, 'promiseDate') : null;
    const next = nextActionDate ? dateOnly(nextActionDate, 'nextActionDate') : null;
    if (type === 'PROMISE' && (!amount || !promise)) throw new ReceivablesError('A promise requires promiseAmountCents and promiseDate.', 400, 'PROMISE_REQUIRED_FIELDS');
    const info = db.prepare(`
      INSERT INTO ar_collection_activities (
        ledger_id, customer_id, invoice_id, activity_type, notes,
        promise_amount_cents, promise_date, next_action_date, actor_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(Number(ledgerId || 1), Number(customerId), invoiceId ? Number(invoiceId) : null,
      type, String(notes || '').slice(0, 2000), amount, promise, next, String(actorId || '').slice(0, 120));
    return db.prepare('SELECT * FROM ar_collection_activities WHERE id = ?').get(Number(info.lastInsertRowid));
  }

  function createPaymentPlan({
    ledgerId = 1, customerId, totalCents, installments = [], preparedBy = '',
  } = {}) {
    if (!getCustomer(ledgerId, customerId)) throw new ReceivablesError('Customer not found.', 404, 'CUSTOMER_NOT_FOUND');
    const total = nonNegativeCents(totalCents, 'totalCents');
    const exposure = getCreditExposure(ledgerId, customerId).exposureCents;
    if (total > exposure) throw new ReceivablesError('Payment plan cannot exceed the customer group’s open receivables exposure.', 400, 'PAYMENT_PLAN_EXCEEDS_EXPOSURE');
    if (total <= 0 || !Array.isArray(installments) || installments.length < 2 || installments.length > 60) {
      throw new ReceivablesError('Payment plan requires a positive total and between 2 and 60 installments.', 400, 'INVALID_PAYMENT_PLAN');
    }
    const rows = installments.map((item) => ({
      dueDate: dateOnly(item.dueDate, 'installment.dueDate'),
      amountCents: nonNegativeCents(item.amountCents, 'installment.amountCents'),
    }));
    if (rows.some((item, index) => item.amountCents <= 0 || (index > 0 && item.dueDate < rows[index - 1].dueDate)) || rows.reduce((sum, item) => sum + item.amountCents, 0) !== total) {
      throw new ReceivablesError('Installments must be positive and sum exactly to totalCents.', 400, 'PAYMENT_PLAN_TOTAL_MISMATCH');
    }
    return withTransaction(db, () => {
      const info = db.prepare(`
        INSERT INTO ar_payment_plans (ledger_id, customer_id, total_cents, prepared_by)
        VALUES (?, ?, ?, ?)
      `).run(Number(ledgerId || 1), Number(customerId), total, String(preparedBy || '').slice(0, 120));
      const planId = Number(info.lastInsertRowid);
      const insert = db.prepare('INSERT INTO ar_payment_plan_installments (payment_plan_id, due_date, amount_cents) VALUES (?, ?, ?)');
      for (const item of rows) insert.run(planId, item.dueDate, item.amountCents);
      return { id: planId, customerId: Number(customerId), totalCents: total, status: 'PENDING_APPROVAL', installments: rows };
    });
  }

  function approvePaymentPlan(ledgerId, planId, approverId) {
    return withTransaction(db, () => {
      const plan = db.prepare(`
        SELECT id, prepared_by AS preparedBy, status FROM ar_payment_plans
        WHERE ledger_id = ? AND id = ?
      `).get(Number(ledgerId || 1), Number(planId));
      if (!plan) throw new ReceivablesError('Payment plan not found.', 404, 'PAYMENT_PLAN_NOT_FOUND');
      if (plan.status !== 'PENDING_APPROVAL') throw new ReceivablesError('Payment plan is not awaiting approval.', 409, 'PAYMENT_PLAN_NOT_PENDING');
      if (String(plan.preparedBy).trim().toLowerCase() === String(approverId).trim().toLowerCase()) {
        throw new ReceivablesError('Payment plan preparer cannot approve their own plan.', 403, 'SOD_SELF_APPROVAL_FORBIDDEN');
      }
      const updated = db.prepare(`
        UPDATE ar_payment_plans SET status = 'ACTIVE', approved_by = ?
        WHERE id = ? AND ledger_id = ? AND status = 'PENDING_APPROVAL'
      `).run(String(approverId || '').slice(0, 120), Number(planId), Number(ledgerId || 1));
      if (Number(updated.changes) !== 1) {
        throw new ReceivablesError('Payment plan is not awaiting approval.', 409, 'PAYMENT_PLAN_NOT_PENDING');
      }
      return db.prepare('SELECT * FROM ar_payment_plans WHERE id = ? AND ledger_id = ?')
        .get(Number(planId), Number(ledgerId || 1));
    });
  }

  function createWriteOff({
    ledgerId = 1, invoiceId, amountCents, reason, actor = '',
    entityId = 'default', requestId = '',
  } = {}) {
    const amount = nonNegativeCents(amountCents, 'amountCents');
    const cleanReason = String(reason || '').trim().slice(0, 500);
    const preparer = String(actor || '').trim();
    if (!preparer) throw new ReceivablesError('An authenticated preparer identity is required.', 400, 'PREPARER_REQUIRED');
    return withTransaction(db, () => {
      const invoice = db.prepare(`
        SELECT id, invoice_number AS invoiceNumber, balance_cents AS balanceCents,
               status, posting_status AS postingStatus
        FROM ar_invoices WHERE ledger_id = ? AND id = ? AND invoice_type = 'INVOICE'
      `).get(Number(ledgerId || 1), Number(invoiceId));
      if (!invoice || invoice.postingStatus !== 'POSTED' || !['OPEN', 'PARTIAL'].includes(invoice.status)) {
        throw new ReceivablesError('Only posted open invoices can be written off.', 409, 'INVOICE_NOT_WRITEOFFABLE');
      }
      const reservedCents = getPendingInvoiceReservations(ledgerId, invoiceId);
      const availableToWriteOff = Number(invoice.balanceCents) - reservedCents;
      if (amount <= 0 || amount > availableToWriteOff || !cleanReason) {
        throw new ReceivablesError('Write-off amount must be positive, within the invoice balance available after pending applications, credit memos and write-offs, and include a reason.', 400, 'INVALID_WRITE_OFF');
      }
      const info = db.prepare(`
        INSERT INTO ar_write_offs (
          ledger_id, invoice_id, amount_cents, reason, created_by,
          approval_status, prepared_by, entity_id, request_id
        ) VALUES (?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?)
      `).run(Number(ledgerId || 1), Number(invoiceId), amount, cleanReason,
        String(actor || '').slice(0, 120), preparer.slice(0, 120),
        String(entityId || 'default').slice(0, 80), String(requestId || '').slice(0, 120));
      const writeOffId = Number(info.lastInsertRowid);
      return db.prepare('SELECT * FROM ar_write_offs WHERE id = ? AND ledger_id = ?')
        .get(writeOffId, Number(ledgerId || 1));
    });
  }

  function listPendingApprovals(ledgerId = 1) {
    const ledger = Number(ledgerId || 1);
    const creditMemos = db.prepare(`
      SELECT i.id, i.invoice_number AS invoiceNumber, i.related_invoice_id AS originalInvoiceId,
        original.invoice_number AS originalInvoiceNumber, c.legal_name AS customerName,
        i.total_cents AS totalCents, i.description, i.prepared_by AS preparedBy,
        i.created_at AS preparedAt
      FROM ar_invoices i
      JOIN ar_invoices original ON original.id = i.related_invoice_id AND original.ledger_id = i.ledger_id
      JOIN ar_customers c ON c.id = i.customer_id
      WHERE i.ledger_id = ? AND i.invoice_type = 'CREDIT_MEMO'
        AND i.approval_status = 'PENDING_APPROVAL'
      ORDER BY i.created_at, i.id
    `).all(ledger);
    const adjustments = db.prepare(`
      SELECT i.id, i.invoice_type AS documentType, i.invoice_number AS documentNumber,
        i.related_invoice_id AS sourceInvoiceId, original.invoice_number AS sourceInvoiceNumber,
        c.legal_name AS customerName, i.total_cents AS totalCents, i.description,
        i.prepared_by AS preparedBy, i.created_at AS preparedAt
      FROM ar_invoices i
      JOIN ar_invoices original ON original.id = i.related_invoice_id AND original.ledger_id = i.ledger_id
      JOIN ar_customers c ON c.id = i.customer_id
      WHERE i.ledger_id = ? AND i.invoice_type IN ('DEBIT_MEMO', 'LATE_FEE')
        AND i.approval_status = 'PENDING_APPROVAL'
      ORDER BY i.created_at, i.id
    `).all(ledger);
        const writeOffs = db.prepare(`
      SELECT w.id, w.invoice_id AS invoiceId, i.invoice_number AS invoiceNumber,
        c.legal_name AS customerName, w.amount_cents AS amountCents, w.reason,
        w.prepared_by AS preparedBy, w.created_at AS preparedAt
      FROM ar_write_offs w
      JOIN ar_invoices i ON i.id = w.invoice_id AND i.ledger_id = w.ledger_id AND i.invoice_type = 'INVOICE'
      JOIN ar_customers c ON c.id = i.customer_id
      WHERE w.ledger_id = ? AND w.approval_status = 'PENDING_APPROVAL'
        AND w.status = 'PENDING_POSTING'
      ORDER BY w.created_at, w.id
    `).all(ledger);
    return { creditMemos, adjustments, writeOffs };
  }

  function approveCreditMemo(ledgerId, memoId, approverId) {
    const ledger = Number(ledgerId || 1);
    const approver = String(approverId || '').trim();
    if (!approver) throw new ReceivablesError('An authenticated approver identity is required.', 400, 'APPROVER_REQUIRED');
    return withTransaction(db, () => {
      const memo = db.prepare(`SELECT id, customer_id AS customerId, related_invoice_id AS originalInvoiceId,
        invoice_number AS invoiceNumber, issue_date AS issueDate, total_cents AS totalCents,
        subtotal_cents AS subtotalCents, tax_cents AS taxCents, approval_status AS approvalStatus,
        prepared_by AS preparedBy, approved_by AS approvedBy, approval_entity_id AS entityId, approval_request_id AS requestId
        FROM ar_invoices WHERE ledger_id = ? AND id = ? AND invoice_type = 'CREDIT_MEMO'`).get(ledger, Number(memoId));
      if (!memo) throw new ReceivablesError('Credit memo not found.', 404, 'CREDIT_MEMO_NOT_FOUND');
      if (memo.approvalStatus === 'APPROVED' && String(memo.approvedBy).toLowerCase() === approver.toLowerCase()) return db.prepare('SELECT * FROM ar_invoices WHERE ledger_id = ? AND id = ?').get(ledger, Number(memoId));
      if (memo.approvalStatus !== 'PENDING_APPROVAL') throw new ReceivablesError('Credit memo is not awaiting approval.', 409, 'CREDIT_MEMO_NOT_PENDING');
      if (String(memo.preparedBy).trim().toLowerCase() === approver.toLowerCase()) throw new ReceivablesError('Credit memo preparer cannot approve their own credit memo.', 403, 'SOD_SELF_APPROVAL_FORBIDDEN');
      const original = db.prepare('SELECT invoice_number AS invoiceNumber FROM ar_invoices WHERE ledger_id = ? AND id = ?').get(ledger, Number(memo.originalInvoiceId));
      if (!original) throw new ReceivablesError('Original invoice not found.', 404, 'INVOICE_NOT_FOUND');
      const changed = db.prepare(`UPDATE ar_invoices SET approval_status = 'APPROVED', approved_by = ?, approved_at = ?
        WHERE ledger_id = ? AND id = ? AND approval_status = 'PENDING_APPROVAL'`).run(approver.slice(0, 120), utcNowIso(), ledger, Number(memoId));
      if (Number(changed.changes) !== 1) throw new ReceivablesError('Credit memo is no longer awaiting approval.', 409, 'CREDIT_MEMO_NOT_PENDING');
      const memoLines = db.prepare(`
        SELECT line_number AS lineNumber, line_total_cents AS amountCents, tax_code AS taxCode,
               source_line_id AS sourceLineId, tax_code_id AS taxCodeId,
               tax_code_version_id AS taxCodeVersionId, tax_rate_bps AS taxRateBps,
               tax_applies_to AS taxAppliesTo, tax_is_recoverable AS taxIsRecoverable,
               tax_report_category AS taxReportCategory
        FROM ar_invoice_lines WHERE invoice_id = ? ORDER BY line_number, id
      `).all(Number(memo.id));
      if (memoLines.length === 0 || memoLines.some((line) => !String(line.taxCode || '').trim())) {
        throw new ReceivablesError('Credit memo requires a complete persisted line tax-code breakdown.', 409, 'CREDIT_MEMO_TAX_CODES_INCOMPLETE');
      }
      const payload = {
        amountCents: Number(memo.totalCents),
        subtotalCents: Number(memo.subtotalCents),
        taxCents: Number(memo.taxCents),
        taxTreatment: 'TAX_EXCLUSIVE',
        lines: memoLines.map((line) => ({
          sourceLineId: Number(line.sourceLineId),
          lineNumber: Number(line.lineNumber),
          amountCents: Number(line.amountCents),
          taxCode: String(line.taxCode).trim(),
          ...(Number(line.taxCodeVersionId) > 0 ? {
            taxCodeId: Number(line.taxCodeId),
            taxCodeVersionId: Number(line.taxCodeVersionId),
            taxRateBps: Number(line.taxRateBps),
            taxAppliesTo: line.taxAppliesTo || 'sales',
            taxIsRecoverable: Boolean(line.taxIsRecoverable),
            taxReportCategory: line.taxReportCategory || 'standard',
          } : {}),
        })),
        invoiceId: Number(memo.id),
        originalInvoiceId: Number(memo.originalInvoiceId),
        invoiceType: 'CREDIT_MEMO',
        invoiceNumber: memo.invoiceNumber,
        customerId: Number(memo.customerId),
      };
      const cmOutbox = db.prepare(`INSERT INTO ar_events_outbox (
        idempotency_key, request_id, event_type, aggregate_id, entity_id, ledger_id,
        effective_date, external_ref, description, payload_json
      ) VALUES (?, ?, 'AR_CREDIT_MEMO_POSTED', ?, ?, ?, ?, ?, ?, ?)`).run(
        `ar-credit-memo:${ledger}:${memo.invoiceNumber}:posted:v1`, String(memo.requestId || '').slice(0, 120),
        Number(memo.id), String(memo.entityId || 'default').slice(0, 80), ledger, memo.issueDate,
        memo.invoiceNumber, `AR credit memo ${memo.invoiceNumber} against ${original.invoiceNumber}`, JSON.stringify(payload));
      attachOutboxProvenance(db, 'ar_events_outbox', Number(cmOutbox.lastInsertRowid), normalizeAuditActor(approverId), {
        sourceActionRef: 'receivables.credit_memo.approve',
        sourceRecordRef: `ar_invoices:${Number(memo.id)}`,
        sourceEventRef: `ar_events_outbox:${Number(cmOutbox.lastInsertRowid)}`,
        parentEventRef: `ar-invoice:${ledger}:${original.invoiceNumber}:posted:v1`,
      });
      return db.prepare('SELECT * FROM ar_invoices WHERE ledger_id = ? AND id = ?').get(ledger, Number(memoId));
    });
  }

  function rejectCreditMemo(ledgerId, memoId, approverId, reason) {
    const ledger = Number(ledgerId || 1), approver = String(approverId || '').trim();
    const rejectionReason = String(reason || '').trim().slice(0, 500);
    if (!approver || !rejectionReason) throw new ReceivablesError('Approver identity and rejection reason are required.', 400, 'REJECTION_DETAILS_REQUIRED');
    return withTransaction(db, () => {
      const memo = db.prepare(`SELECT prepared_by AS preparedBy, approval_status AS approvalStatus
        FROM ar_invoices WHERE ledger_id = ? AND id = ? AND invoice_type = 'CREDIT_MEMO'`).get(ledger, Number(memoId));
      if (!memo) throw new ReceivablesError('Credit memo not found.', 404, 'CREDIT_MEMO_NOT_FOUND');
      if (memo.approvalStatus !== 'PENDING_APPROVAL') throw new ReceivablesError('Credit memo is not awaiting approval.', 409, 'CREDIT_MEMO_NOT_PENDING');
      if (String(memo.preparedBy).trim().toLowerCase() === approver.toLowerCase()) throw new ReceivablesError('Credit memo preparer cannot reject their own credit memo.', 403, 'SOD_SELF_APPROVAL_FORBIDDEN');
      db.prepare(`UPDATE ar_invoices SET approval_status = 'REJECTED', status = 'REJECTED',
        rejected_by = ?, rejected_at = ?, rejection_reason = ? WHERE ledger_id = ? AND id = ? AND approval_status = 'PENDING_APPROVAL'`)
        .run(approver.slice(0, 120), utcNowIso(), rejectionReason, ledger, Number(memoId));
      return db.prepare('SELECT * FROM ar_invoices WHERE ledger_id = ? AND id = ?').get(ledger, Number(memoId));
    });
  }

  function approveWriteOff(ledgerId, writeOffId, approverId) {
    const ledger = Number(ledgerId || 1), approver = String(approverId || '').trim();
    if (!approver) throw new ReceivablesError('An authenticated approver identity is required.', 400, 'APPROVER_REQUIRED');
    return withTransaction(db, () => {
      const row = db.prepare(`SELECT w.*, i.invoice_number AS invoiceNumber FROM ar_write_offs w
        JOIN ar_invoices i ON i.id = w.invoice_id AND i.ledger_id = w.ledger_id AND i.invoice_type = 'INVOICE'
        WHERE w.ledger_id = ? AND w.id = ?`).get(ledger, Number(writeOffId));
      if (!row) throw new ReceivablesError('Write-off not found.', 404, 'WRITE_OFF_NOT_FOUND');
      if (row.approval_status === 'APPROVED' && String(row.approved_by).toLowerCase() === approver.toLowerCase()) return row;
      if (row.approval_status !== 'PENDING_APPROVAL' || row.status !== 'PENDING_POSTING') throw new ReceivablesError('Write-off is not awaiting approval.', 409, 'WRITE_OFF_NOT_PENDING');
      if (String(row.prepared_by).trim().toLowerCase() === approver.toLowerCase()) throw new ReceivablesError('Write-off preparer cannot approve their own write-off.', 403, 'SOD_SELF_APPROVAL_FORBIDDEN');
      const changed = db.prepare(`UPDATE ar_write_offs SET approval_status = 'APPROVED', approved_by = ?, approved_at = ?
        WHERE ledger_id = ? AND id = ? AND approval_status = 'PENDING_APPROVAL'`).run(approver.slice(0, 120), utcNowIso(), ledger, Number(writeOffId));
      if (Number(changed.changes) !== 1) throw new ReceivablesError('Write-off is no longer awaiting approval.', 409, 'WRITE_OFF_NOT_PENDING');
      const payload = { amountCents: Number(row.amount_cents), invoiceId: Number(row.invoice_id), writeOffId: Number(row.id) };
      const woOutbox = db.prepare(`INSERT INTO ar_events_outbox (
        idempotency_key, request_id, event_type, aggregate_id, entity_id, ledger_id,
        effective_date, external_ref, description, payload_json
      ) VALUES (?, ?, 'AR_WRITE_OFF', ?, ?, ?, ?, ?, ?, ?)`).run(
        `ar-write-off:${ledger}:${Number(row.id)}:v1`, String(row.request_id || '').slice(0, 120),
        Number(row.id), String(row.entity_id || 'default').slice(0, 80), ledger,
        now().slice(0, 10), row.invoiceNumber, `AR write-off ${row.invoiceNumber}`, JSON.stringify(payload));
      attachOutboxProvenance(db, 'ar_events_outbox', Number(woOutbox.lastInsertRowid), normalizeAuditActor(approverId), {
        sourceActionRef: 'receivables.write_off.approve',
        sourceRecordRef: `ar_write_offs:${Number(row.id)}`,
        sourceEventRef: `ar_events_outbox:${Number(woOutbox.lastInsertRowid)}`,
      });
      return db.prepare('SELECT * FROM ar_write_offs WHERE ledger_id = ? AND id = ?').get(ledger, Number(writeOffId));
    });
  }

  function rejectWriteOff(ledgerId, writeOffId, approverId, reason) {
    const ledger = Number(ledgerId || 1), approver = String(approverId || '').trim();
    const rejectionReason = String(reason || '').trim().slice(0, 500);
    if (!approver || !rejectionReason) throw new ReceivablesError('Approver identity and rejection reason are required.', 400, 'REJECTION_DETAILS_REQUIRED');
    return withTransaction(db, () => {
      const row = db.prepare('SELECT * FROM ar_write_offs WHERE ledger_id = ? AND id = ?').get(ledger, Number(writeOffId));
      if (!row) throw new ReceivablesError('Write-off not found.', 404, 'WRITE_OFF_NOT_FOUND');
      if (row.approval_status !== 'PENDING_APPROVAL' || row.status !== 'PENDING_POSTING') throw new ReceivablesError('Write-off is not awaiting approval.', 409, 'WRITE_OFF_NOT_PENDING');
      if (String(row.prepared_by).trim().toLowerCase() === approver.toLowerCase()) throw new ReceivablesError('Write-off preparer cannot reject their own write-off.', 403, 'SOD_SELF_APPROVAL_FORBIDDEN');
      db.prepare(`UPDATE ar_write_offs SET approval_status = 'REJECTED', status = 'REJECTED',
        rejected_by = ?, rejected_at = ?, rejection_reason = ? WHERE ledger_id = ? AND id = ? AND approval_status = 'PENDING_APPROVAL'`)
        .run(approver.slice(0, 120), utcNowIso(), rejectionReason, ledger, Number(writeOffId));
      return db.prepare('SELECT * FROM ar_write_offs WHERE ledger_id = ? AND id = ?').get(ledger, Number(writeOffId));
    });
  }

  function createBadDebtProvision({
    ledgerId = 1, period, riskClass = '', customerId = null, reserveCents,
    entityId = 'default', requestId = '', actor = null,
  } = {}) {
    const cleanPeriod = String(period || '').trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(cleanPeriod)) throw new ReceivablesError('period must be YYYY-MM.', 400, 'INVALID_PERIOD');
    const amount = nonNegativeCents(reserveCents, 'reserveCents');
    if (amount <= 0) throw new ReceivablesError('reserveCents must be greater than zero.', 400, 'INVALID_RESERVE');
    if (customerId && !getCustomer(ledgerId, customerId)) throw new ReceivablesError('Customer not found.', 404, 'CUSTOMER_NOT_FOUND');
    const risk = String(riskClass || '').toUpperCase();
    if (risk && !['LOW', 'STANDARD', 'ELEVATED', 'HIGH', 'UNRATED'].includes(risk)) throw new ReceivablesError('riskClass is invalid.', 400, 'INVALID_RISK_CLASS');
    const effectiveDate = new Date(Date.UTC(
      Number(cleanPeriod.slice(0, 4)), Number(cleanPeriod.slice(5, 7)), 0
    )).toISOString().slice(0, 10);
    try {
      return withTransaction(db, () => {
      const info = db.prepare(`
        INSERT INTO ar_bad_debt_provisions (ledger_id, period, risk_class, specific_customer_id, reserve_cents)
        VALUES (?, ?, ?, ?, ?)
      `).run(Number(ledgerId || 1), cleanPeriod, risk, customerId ? Number(customerId) : null, amount);
      const provisionId = Number(info.lastInsertRowid);
      const payload = { amountCents: amount, provisionId, period: cleanPeriod, riskClass: risk, customerId: customerId ? Number(customerId) : null };
      const bdOutbox = db.prepare(`
        INSERT INTO ar_events_outbox (
          idempotency_key, request_id, event_type, aggregate_id, entity_id, ledger_id,
          effective_date, external_ref, description, payload_json
        ) VALUES (?, ?, 'AR_BAD_DEBT_PROVISION', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        `ar-bad-debt:${Number(ledgerId || 1)}:${cleanPeriod}:${risk || 'ALL'}:${customerId || 'ALL'}:v1`,
        String(requestId || '').slice(0, 120), provisionId,
        String(entityId || 'default').slice(0, 80), Number(ledgerId || 1),
        effectiveDate, String(provisionId), `AR bad debt provision ${cleanPeriod}`, JSON.stringify(payload)
      );
      attachOutboxProvenance(db, 'ar_events_outbox', Number(bdOutbox.lastInsertRowid), actor ? normalizeAuditActor(actor) : null, {
        sourceActionRef: 'receivables.bad_debt_provision.create',
        sourceRecordRef: `ar_bad_debt_provisions:${provisionId}`,
        sourceEventRef: `ar_events_outbox:${Number(bdOutbox.lastInsertRowid)}`,
        fallbackSystemActorId: 'system:receivables.provision',
      });
      return db.prepare('SELECT * FROM ar_bad_debt_provisions WHERE id = ?').get(provisionId);
      });
    } catch (err) {
      if (/UNIQUE constraint failed/i.test(String(err?.message))) {
        throw new ReceivablesError('A bad-debt provision already exists for this ledger, period, risk class and customer scope.', 409, 'DUPLICATE_BAD_DEBT_PROVISION');
      }
      throw err;
    }
  }

  function getControlBalances({ asOfDate = utcNowIso().slice(0, 10), ledgerId = 1, moduleGuid = null, controlAccountCode = null } = {}) {
    const asOf = dateOnly(asOfDate, 'asOfDate');
    const accountCode = String(controlAccountCode || '').trim();
    if (!accountCode) {
      throw new ReceivablesError('Books did not provide the configured Receivables control account.', 422, 'AR_CONTROL_ACCOUNT_UNRESOLVED');
    }
    // Reconstruct the balance from dated, posted source transactions. The
    // mutable ar_invoices.balance_cents is a current-state cache and must not
    // be used for historical reconciliation.
    const row = db.prepare(`
      WITH movements AS (
        SELECT i.id AS invoiceId, i.total_cents AS amountCents, i.issue_date AS effectiveDate
        FROM ar_invoices i
        WHERE i.ledger_id = ? AND i.invoice_type = 'INVOICE'
          AND i.posting_status = 'POSTED' AND i.status NOT IN ('VOID', 'REJECTED', 'DRAFT')
          AND i.issue_date <= ?
        UNION ALL
        SELECT adj.related_invoice_id AS invoiceId, adj.total_cents AS amountCents, adj.issue_date AS effectiveDate
        FROM ar_invoices adj
        WHERE adj.ledger_id = ? AND adj.invoice_type IN ('DEBIT_MEMO', 'LATE_FEE')
          AND adj.related_invoice_id IS NOT NULL AND adj.posting_status = 'POSTED'
          AND adj.status NOT IN ('VOID', 'REJECTED', 'DRAFT') AND adj.issue_date <= ?
        UNION ALL
        SELECT COALESCE(cm.related_invoice_id, -cm.id) AS invoiceId, -cm.total_cents AS amountCents, cm.issue_date AS effectiveDate
        FROM ar_invoices cm
        WHERE cm.ledger_id = ? AND cm.invoice_type = 'CREDIT_MEMO'
          AND cm.posting_status = 'POSTED' AND cm.status NOT IN ('VOID', 'REJECTED', 'DRAFT')
          AND cm.issue_date <= ?
        UNION ALL
        SELECT a.invoice_id AS invoiceId, -a.applied_cents AS amountCents,
          COALESCE(
            (SELECT o.effective_date FROM ar_events_outbox o
             WHERE o.aggregate_id = a.id AND o.event_type = 'AR_CASH_APPLIED' AND o.status = 'posted'
             ORDER BY o.id DESC LIMIT 1),
            substr(a.posted_at, 1, 10), substr(a.created_at, 1, 10)
          ) AS effectiveDate
        FROM ar_receipt_applications a
        JOIN ar_receipts r ON r.id = a.receipt_id
        WHERE r.ledger_id = ? AND a.posting_status = 'POSTED'
          AND a.reversed_at IS NULL
        UNION ALL
        SELECT w.invoice_id AS invoiceId, -w.amount_cents AS amountCents,
          COALESCE(
            (SELECT o.effective_date FROM ar_events_outbox o
             WHERE o.aggregate_id = w.id AND o.event_type = 'AR_WRITE_OFF' AND o.status = 'posted'
             ORDER BY o.id DESC LIMIT 1),
            substr(w.posted_at, 1, 10), substr(w.created_at, 1, 10)
          ) AS effectiveDate
        FROM ar_write_offs w
        WHERE w.ledger_id = ? AND w.status = 'POSTED'
      ),
      invoice_balances AS (
        SELECT invoiceId, SUM(amountCents) AS balanceCents
        FROM movements
        WHERE effectiveDate IS NOT NULL AND effectiveDate <= ?
        GROUP BY invoiceId
      )
      SELECT COALESCE(SUM(balanceCents), 0) AS balanceCents,
             SUM(CASE WHEN balanceCents > 0 THEN 1 ELSE 0 END) AS invoiceCount
      FROM invoice_balances
    `).get(
      Number(ledgerId || 1), asOf,
      Number(ledgerId || 1), asOf,
      Number(ledgerId || 1), asOf,
      Number(ledgerId || 1),
      Number(ledgerId || 1),
      asOf
    );
    const balanceCents = Number(row.balanceCents || 0);
    const recordCount = Number(row.invoiceCount || 0);
    return {
      asOfDate: asOf,
      moduleKey: 'entry.books.ar',
      moduleGuid: moduleGuid || null,
      // Entry.Books' tie-out contract matches each control account by role.
      // AR currently owns one general receivables control account.
      balances: [{
        controlAccountRole: 'GENERAL_CONTROL',
        controlAccountCode: accountCode,
        subledgerBalanceCents: balanceCents,
        recordCount,
      }],
      // Retain the explicit AR shape for existing diagnostics/consumers.
      controlAccounts: [{ accountCode, balanceCents, recordCount }],
      balanceCents,
      recordCount,
    };
  }

  function realtimeArMovements(ledgerId, customerId = null, asOfDate = utcNowIso().slice(0, 10)) {
    return db.prepare(`
      WITH movements AS (
        SELECT i.id AS invoiceId, i.customer_id AS customerId, 'INVOICE' AS movementType,
               i.invoice_number AS reference, i.issue_date AS effectiveDate, i.total_cents AS amountCents
        FROM ar_invoices i
        WHERE i.ledger_id = ? AND i.invoice_type = 'INVOICE' AND i.posting_status = 'POSTED'
          AND i.status NOT IN ('VOID', 'REJECTED', 'DRAFT')
        UNION ALL
        SELECT i.related_invoice_id, i.customer_id, i.invoice_type, i.invoice_number, i.issue_date, i.total_cents
        FROM ar_invoices i
        WHERE i.ledger_id = ? AND i.invoice_type IN ('DEBIT_MEMO', 'LATE_FEE') AND i.posting_status = 'POSTED'
          AND i.status NOT IN ('VOID', 'REJECTED', 'DRAFT')
        UNION ALL
        SELECT i.related_invoice_id, i.customer_id, 'CREDIT_MEMO', i.invoice_number, i.issue_date, -i.total_cents
        FROM ar_invoices i
        WHERE i.ledger_id = ? AND i.invoice_type = 'CREDIT_MEMO' AND i.posting_status = 'POSTED'
          AND i.status NOT IN ('VOID', 'REJECTED', 'DRAFT')
        UNION ALL
        SELECT a.invoice_id, i.customer_id, 'RECEIPT_APPLICATION', r.reference,
               COALESCE(substr(a.posted_at, 1, 10), substr(a.created_at, 1, 10)), -a.applied_cents
        FROM ar_receipt_applications a
        JOIN ar_receipts r ON r.id = a.receipt_id
        JOIN ar_invoices i ON i.id = a.invoice_id
        WHERE r.ledger_id = ? AND a.posting_status = 'POSTED'
        UNION ALL
        SELECT rv.invoice_id, i.customer_id, 'APPLICATION_REVERSAL', r.reference,
               COALESCE(substr(rv.posted_at, 1, 10), substr(rv.created_at, 1, 10)), rv.amount_cents
        FROM ar_receipt_application_reversals rv
        JOIN ar_receipts r ON r.id = rv.receipt_id
        JOIN ar_invoices i ON i.id = rv.invoice_id
        WHERE rv.ledger_id = ? AND rv.status = 'POSTED'
        UNION ALL
        SELECT w.invoice_id, i.customer_id, 'WRITE_OFF', '',
               COALESCE(substr(w.posted_at, 1, 10), substr(w.created_at, 1, 10)), -w.amount_cents
        FROM ar_write_offs w
        JOIN ar_invoices i ON i.id = w.invoice_id
        WHERE w.ledger_id = ? AND w.status = 'POSTED'
      )
      SELECT * FROM movements
      WHERE (? IS NULL OR customerId = ?) AND effectiveDate <= ?
      ORDER BY effectiveDate, invoiceId
    `).all(
      Number(ledgerId || 1), Number(ledgerId || 1), Number(ledgerId || 1),
      Number(ledgerId || 1), Number(ledgerId || 1), Number(ledgerId || 1),
      customerId === null || customerId === undefined ? null : Number(customerId),
      customerId === null || customerId === undefined ? null : Number(customerId),
      dateOnly(asOfDate, 'asOfDate')
    );
  }

  function getCustomerBalanceAsOf(ledgerId, customerId, asOfDate) {
    return realtimeArMovements(ledgerId, customerId, asOfDate)
      .reduce((sum, row) => sum + Number(row.amountCents), 0);
  }

  function mapCommunication(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      ledgerId: Number(row.ledger_id),
      customerId: Number(row.customer_id),
      invoiceId: row.invoice_id ? Number(row.invoice_id) : null,
      disputeId: row.dispute_id ? Number(row.dispute_id) : null,
      statementId: row.statement_id ? Number(row.statement_id) : null,
      paymentPlanId: row.payment_plan_id ? Number(row.payment_plan_id) : null,
      dunningScheduleId: row.dunning_schedule_id ? Number(row.dunning_schedule_id) : null,
      communicationType: row.communication_type,
      channel: row.channel,
      escalationLevel: Number(row.escalation_level || 0),
      periodKey: row.period_key || '',
      subject: row.subject || '',
      bodySummary: row.body_summary || '',
      status: row.status,
      providerReference: row.provider_reference || '',
      failureReason: row.failure_reason || '',
      attemptedAt: row.attempted_at || null,
      deliveredAt: row.delivered_at || null,
      actorId: row.actor_id || '',
      createdAt: row.created_at,
    };
  }

  function createDunningSchedule({ ledgerId = 1, scheduleCode, escalationLevel, daysOverdue, channel, templateRef = '', active = true, actor = '' } = {}) {
    const ledger = Number(ledgerId || 1);
    const code = String(scheduleCode || '').trim().toUpperCase().slice(0, 60);
    const level = Number(escalationLevel);
    const days = Number(daysOverdue);
    const cleanChannel = String(channel || '').trim().toUpperCase();
    if (!code) throw new ReceivablesError('scheduleCode is required.', 400, 'DUNNING_SCHEDULE_CODE_REQUIRED');
    if (!Number.isSafeInteger(level) || level < 1 || level > 10) throw new ReceivablesError('escalationLevel must be between 1 and 10.', 400, 'DUNNING_ESCALATION_INVALID');
    if (!Number.isSafeInteger(days) || days < 0) throw new ReceivablesError('daysOverdue must be a non-negative integer.', 400, 'DUNNING_DAYS_INVALID');
    if (!['EMAIL', 'LETTER', 'PHONE', 'OTHER'].includes(cleanChannel)) throw new ReceivablesError('channel is invalid.', 400, 'DUNNING_CHANNEL_INVALID');
    return withTransaction(db, () => {
      const existing = db.prepare('SELECT id FROM ar_dunning_schedules WHERE ledger_id = ? AND schedule_code = ?').get(ledger, code);
      if (existing) throw new ReceivablesError('A dunning schedule with this code already exists.', 409, 'DUNNING_SCHEDULE_DUPLICATE');
      const now = utcNowIso();
      const info = db.prepare(`
        INSERT INTO ar_dunning_schedules (
          ledger_id, schedule_code, escalation_level, days_overdue, channel, template_ref, active, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(ledger, code, level, days, cleanChannel, String(templateRef || '').trim().slice(0, 120), active ? 1 : 0, String(actor || '').slice(0, 120), now, now);
      return mapDunningSchedule(db.prepare('SELECT * FROM ar_dunning_schedules WHERE id = ?').get(Number(info.lastInsertRowid)));
    });
  }

  function mapDunningSchedule(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      ledgerId: Number(row.ledger_id),
      scheduleCode: row.schedule_code,
      escalationLevel: Number(row.escalation_level),
      daysOverdue: Number(row.days_overdue),
      channel: row.channel,
      templateRef: row.template_ref || '',
      active: Boolean(row.active),
      createdBy: row.created_by || '',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function listDunningSchedules(ledgerId = 1, { activeOnly = false } = {}) {
    const rows = db.prepare(`
      SELECT * FROM ar_dunning_schedules
      WHERE ledger_id = ? AND (? = 0 OR active = 1)
      ORDER BY days_overdue ASC, escalation_level ASC, id ASC
    `).all(Number(ledgerId || 1), activeOnly ? 1 : 0);
    return rows.map(mapDunningSchedule);
  }

  function runDunningSchedules({ ledgerId = 1, asOfDate = null, actor = '' } = {}) {
    const ledger = Number(ledgerId || 1);
    const asOf = asOfDate ? dateOnly(asOfDate, 'asOfDate') : utcNowIso().slice(0, 10);
    const periodKey = asOf.slice(0, 7);
    const schedules = listDunningSchedules(ledger, { activeOnly: true });
    if (schedules.length === 0) return { ledgerId: ledger, asOfDate: asOf, generated: [], skipped: 0 };
    const aging = getAging(ledger, { asOfDate: asOf });
    const generated = [];
    let skipped = 0;
    return withTransaction(db, () => {
      const insertCommunication = db.prepare(`
        INSERT INTO ar_customer_communications (
          ledger_id, customer_id, invoice_id, dunning_schedule_id, communication_type,
          channel, escalation_level, period_key, subject, body_summary, idempotency_key, status, actor_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED', ?)
      `);
      const insertActivity = db.prepare(`
        INSERT INTO ar_collection_activities (
          ledger_id, customer_id, invoice_id, activity_type, notes, next_action_date, actor_id
        ) VALUES (?, ?, ?, 'DUNNING', ?, ?, ?)
      `);
      for (const invoice of aging.invoices) {
        const eligible = schedules
          .filter((schedule) => Number(schedule.daysOverdue) <= Number(invoice.daysPastDue))
          .sort((a, b) => (b.daysOverdue - a.daysOverdue) || (b.escalationLevel - a.escalationLevel))[0];
        if (!eligible) continue;
        const idempotencyKey = `dunning:${ledger}:${eligible.id}:${invoice.id}:${periodKey}`;
        const existing = db.prepare('SELECT * FROM ar_customer_communications WHERE idempotency_key = ?').get(idempotencyKey);
        if (existing) { skipped += 1; continue; }
        const subject = `Dunning level ${eligible.escalationLevel} for invoice ${invoice.invoiceNumber}`;
        const body = `Invoice ${invoice.invoiceNumber} is ${invoice.daysPastDue} days overdue with ${invoice.balanceCents} cents outstanding.`;
        const info = insertCommunication.run(
          ledger, Number(invoice.customerId), Number(invoice.id), Number(eligible.id),
          eligible.escalationLevel >= 3 ? 'DUNNING' : 'REMINDER', eligible.channel,
          eligible.escalationLevel, periodKey, subject, body, idempotencyKey, String(actor || '').slice(0, 120)
        );
        const communicationId = Number(info.lastInsertRowid);
        insertActivity.run(
          ledger, Number(invoice.customerId), Number(invoice.id),
          `${subject}: ${body}`, addDays(asOf, 7), String(actor || '').slice(0, 120)
        );
        generated.push(mapCommunication(db.prepare('SELECT * FROM ar_customer_communications WHERE id = ?').get(communicationId)));
      }
      return { ledgerId: ledger, asOfDate: asOf, generated, skipped };
    });
  }

  function listCommunications(ledgerId = 1, { customerId = null, communicationType = null, status = null } = {}) {
    const rows = db.prepare(`
      SELECT * FROM ar_customer_communications
      WHERE ledger_id = ?
        AND (? IS NULL OR customer_id = ?)
        AND (? IS NULL OR communication_type = ?)
        AND (? IS NULL OR status = ?)
      ORDER BY id DESC
    `).all(
      Number(ledgerId || 1),
      customerId === null || customerId === undefined ? null : Number(customerId),
      customerId === null || customerId === undefined ? null : Number(customerId),
      communicationType || null, communicationType || null,
      status || null, status || null
    );
    return rows.map(mapCommunication);
  }

  function recordCommunicationDelivery({
    ledgerId = 1, communicationId, status = 'DELIVERED', providerReference = '',
    failureReason = '', deliveredAt = null, actor = '',
  } = {}) {
    const ledger = Number(ledgerId || 1);
    const cleanStatus = String(status || '').trim().toUpperCase();
    if (!['SENT', 'DELIVERED', 'FAILED'].includes(cleanStatus)) {
      throw new ReceivablesError('Communication delivery status must be SENT, DELIVERED or FAILED.', 400, 'COMMUNICATION_STATUS_INVALID');
    }
    return withTransaction(db, () => {
      const communication = db.prepare('SELECT * FROM ar_customer_communications WHERE ledger_id = ? AND id = ?').get(ledger, Number(communicationId));
      if (!communication) throw new ReceivablesError('Communication not found.', 404, 'COMMUNICATION_NOT_FOUND');
      if (['DELIVERED', 'FAILED'].includes(communication.status) && communication.status === cleanStatus) {
        return {
          communication: mapCommunication(communication),
          statement: communication.statement_id ? getCustomerStatement(ledger, communication.statement_id) : null,
          idempotentReplay: true,
        };
      }
      const now = utcNowIso();
      const delivered = cleanStatus === 'DELIVERED';
      const cleanReference = String(providerReference || '').trim().slice(0, 200);
      const cleanFailure = cleanStatus === 'FAILED' ? String(failureReason || 'Delivery failed').trim().slice(0, 500) : '';
      if (cleanStatus === 'FAILED' && !cleanFailure) throw new ReceivablesError('failureReason is required for failed delivery.', 400, 'COMMUNICATION_FAILURE_REASON_REQUIRED');
      db.prepare(`
        UPDATE ar_customer_communications
        SET status = ?, provider_reference = CASE WHEN ? <> '' THEN ? ELSE provider_reference END,
            failure_reason = ?, attempted_at = COALESCE(attempted_at, ?),
            delivered_at = CASE WHEN ? THEN COALESCE(?, ?) ELSE delivered_at END
        WHERE id = ? AND ledger_id = ?
      `).run(
        cleanStatus, cleanReference, cleanReference, cleanFailure, now,
        delivered ? 1 : 0, deliveredAt ? dateOnly(deliveredAt, 'deliveredAt') : now, now,
        Number(communicationId), ledger
      );
      if (communication.statement_id) {
        db.prepare(`
          UPDATE ar_customer_statements
          SET status = ?, delivery_method = ?, delivery_reference = ?,
              delivered_at = CASE WHEN ? THEN COALESCE(?, ?) ELSE delivered_at END,
              delivery_error = ?
          WHERE id = ? AND ledger_id = ?
        `).run(
          cleanStatus === 'DELIVERED' ? 'DELIVERED' : cleanStatus === 'FAILED' ? 'FAILED' : 'GENERATED',
          communication.channel, cleanReference,
          delivered ? 1 : 0, deliveredAt ? dateOnly(deliveredAt, 'deliveredAt') : now, now,
          cleanFailure, Number(communication.statement_id), ledger
        );
      }
      appendOperationalAudit({
        ledgerId: ledger,
        entityId: 'default',
        actor: { type: 'human', id: String(actor || 'receivables.delivery'), label: String(actor || 'receivables.delivery') },
        action: 'communication.delivery.recorded',
        subjectType: 'communication',
        subjectId: Number(communicationId),
        customerId: Number(communication.customer_id),
        after: { status: cleanStatus, providerReference: cleanReference, failureReason: cleanFailure },
      });
      return {
        communication: mapCommunication(db.prepare('SELECT * FROM ar_customer_communications WHERE id = ?').get(Number(communicationId))),
        statement: communication.statement_id ? getCustomerStatement(ledger, communication.statement_id) : null,
        idempotentReplay: false,
      };
    });
  }

  function createDisputeCommunication({
    ledgerId = 1, disputeId, channel = 'EMAIL', subject = '', bodySummary = '',
    idempotencyKey = '', actor = '',
  } = {}) {
    const ledger = Number(ledgerId || 1);
    const dispute = db.prepare('SELECT * FROM ar_disputes WHERE ledger_id = ? AND id = ?').get(ledger, Number(disputeId));
    if (!dispute) throw new ReceivablesError('Dispute not found.', 404, 'DISPUTE_NOT_FOUND');
    const cleanChannel = String(channel || '').trim().toUpperCase();
    if (!['EMAIL', 'LETTER', 'PHONE', 'OTHER'].includes(cleanChannel)) throw new ReceivablesError('channel is invalid.', 400, 'COMMUNICATION_CHANNEL_INVALID');
    const key = String(idempotencyKey || '').trim() || `dispute:${ledger}:${disputeId}:${utcNowIso()}`;
    const existing = db.prepare('SELECT * FROM ar_customer_communications WHERE idempotency_key = ?').get(key);
    if (existing) return { communication: mapCommunication(existing), idempotentReplay: true };
    const info = db.prepare(`
      INSERT INTO ar_customer_communications (
        ledger_id, customer_id, invoice_id, dispute_id, communication_type, channel,
        subject, body_summary, idempotency_key, status, actor_id
      ) VALUES (?, ?, ?, ?, 'DISPUTE', ?, ?, ?, ?, 'QUEUED', ?)
    `).run(
      ledger, Number(dispute.customer_id), dispute.invoice_id ? Number(dispute.invoice_id) : null,
      Number(dispute.id), cleanChannel, String(subject || '').slice(0, 200),
      String(bodySummary || '').slice(0, 2000), key, String(actor || '').slice(0, 120)
    );
    return {
      communication: mapCommunication(db.prepare('SELECT * FROM ar_customer_communications WHERE id = ?').get(Number(info.lastInsertRowid))),
      idempotentReplay: false,
    };
  }

  function mapStatement(row) {
    if (!row) return null;
    let aging = {};
    let lineItems = [];
    try { aging = JSON.parse(row.aging_json || '{}'); } catch { aging = {}; }
    try { lineItems = JSON.parse(row.line_items_json || '[]'); } catch { lineItems = []; }
    return {
      id: Number(row.id),
      ledgerId: Number(row.ledger_id),
      customerId: Number(row.customer_id),
      statementNumber: row.statement_number,
      periodStart: row.period_start,
      periodEnd: row.period_end,
      openingBalanceCents: Number(row.opening_balance_cents),
      invoicedCents: Number(row.invoiced_cents),
      adjustmentsCents: Number(row.adjustments_cents),
      receiptsCents: Number(row.receipts_cents),
      closingBalanceCents: Number(row.closing_balance_cents),
      aging,
      lineItems,
      status: row.status,
      deliveryMethod: row.delivery_method || '',
      deliveryReference: row.delivery_reference || '',
      deliveredAt: row.delivered_at || null,
      deliveryError: row.delivery_error || '',
      generatedBy: row.generated_by || '',
      createdAt: row.created_at,
    };
  }

  function getCustomerStatement(ledgerId, statementId) {
    const row = db.prepare('SELECT * FROM ar_customer_statements WHERE ledger_id = ? AND id = ?').get(Number(ledgerId || 1), Number(statementId));
    if (!row) throw new ReceivablesError('Customer statement not found.', 404, 'CUSTOMER_STATEMENT_NOT_FOUND');
    return mapStatement(row);
  }

  function listCustomerStatements(ledgerId = 1, { customerId = null, status = null } = {}) {
    const rows = db.prepare(`
      SELECT * FROM ar_customer_statements
      WHERE ledger_id = ?
        AND (? IS NULL OR customer_id = ?)
        AND (? IS NULL OR status = ?)
      ORDER BY period_end DESC, id DESC
    `).all(
      Number(ledgerId || 1),
      customerId === null || customerId === undefined ? null : Number(customerId),
      customerId === null || customerId === undefined ? null : Number(customerId),
      status || null, status || null
    );
    return rows.map(mapStatement);
  }

  function generateCustomerStatement({
    ledgerId = 1, customerId, periodStart, periodEnd, statementNumber = null,
    generatedBy = '', channel = 'EMAIL', actor = '',
  } = {}) {
    const ledger = Number(ledgerId || 1);
    const customer = getCustomer(ledger, customerId);
    if (!customer) throw new ReceivablesError('Customer not found.', 404, 'CUSTOMER_NOT_FOUND');
    const start = dateOnly(periodStart, 'periodStart');
    const end = dateOnly(periodEnd, 'periodEnd');
    if (end < start) throw new ReceivablesError('periodEnd cannot be earlier than periodStart.', 400, 'STATEMENT_PERIOD_INVALID');
    const number = String(statementNumber || `ST-${customerId}-${start.replace(/-/g, '')}-${end.replace(/-/g, '')}`).trim().toUpperCase().slice(0, 80);
    const existing = db.prepare('SELECT * FROM ar_customer_statements WHERE ledger_id = ? AND statement_number = ?').get(ledger, number);
    if (existing) {
      const communication = db.prepare('SELECT * FROM ar_customer_communications WHERE ledger_id = ? AND statement_id = ? ORDER BY id DESC LIMIT 1').get(ledger, Number(existing.id));
      return { statement: mapStatement(existing), communication: mapCommunication(communication), idempotentReplay: true };
    }
    const movements = realtimeArMovements(ledger, Number(customerId), end);
    let opening = 0;
    const periodMovements = [];
    for (const movement of movements) {
      if (movement.effectiveDate < start) opening += Number(movement.amountCents);
      else if (movement.effectiveDate <= end) periodMovements.push(movement);
    }
    const sumType = (types) => periodMovements
      .filter((movement) => types.includes(movement.movementType))
      .reduce((sum, movement) => sum + Number(movement.amountCents), 0);
    const invoicedCents = sumType(['INVOICE']);
    const adjustmentsCents = sumType(['DEBIT_MEMO', 'LATE_FEE', 'CREDIT_MEMO']);
    const receiptsCents = -sumType(['RECEIPT_APPLICATION', 'APPLICATION_REVERSAL']);
    const closing = opening + periodMovements.reduce((sum, movement) => sum + Number(movement.amountCents), 0);
    const aging = getAging(ledger, { asOfDate: end });
    const customerAging = aging.customers.find((item) => Number(item.customerId) === Number(customerId)) || {
      currentCents: 0, days1to30Cents: 0, days31to60Cents: 0, days61to90Cents: 0, days90PlusCents: 0, totalCents: 0,
    };
    return withTransaction(db, () => {
      const info = db.prepare(`
        INSERT INTO ar_customer_statements (
          ledger_id, customer_id, statement_number, period_start, period_end,
          opening_balance_cents, invoiced_cents, adjustments_cents, receipts_cents,
          closing_balance_cents, aging_json, line_items_json, status, generated_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'GENERATED', ?, ?)
      `).run(
        ledger, Number(customerId), number, start, end, opening, invoicedCents,
        adjustmentsCents, receiptsCents, closing, JSON.stringify(customerAging),
        JSON.stringify(periodMovements), String(generatedBy || actor || '').slice(0, 120), utcNowIso()
      );
      const statementId = Number(info.lastInsertRowid);
      const commInfo = db.prepare(`
        INSERT INTO ar_customer_communications (
          ledger_id, customer_id, statement_id, communication_type, channel,
          period_key, subject, body_summary, idempotency_key, status, actor_id
        ) VALUES (?, ?, ?, 'STATEMENT', ?, ?, ?, ?, ?, 'QUEUED', ?)
      `).run(
        ledger, Number(customerId), statementId, String(channel || 'EMAIL').toUpperCase(),
        `${start}:${end}`, `Customer statement ${number}`, `Closing balance ${closing} cents`,
        `statement:${ledger}:${statementId}:v1`, String(actor || generatedBy || '').slice(0, 120)
      );
      return {
        statement: mapStatement(db.prepare('SELECT * FROM ar_customer_statements WHERE id = ?').get(statementId)),
        communication: mapCommunication(db.prepare('SELECT * FROM ar_customer_communications WHERE id = ?').get(Number(commInfo.lastInsertRowid))),
        idempotentReplay: false,
      };
    });
  }

  function mapPaymentPlan(row) {
    if (!row) return null;
    const installments = db.prepare(`
      SELECT id, due_date AS dueDate, amount_cents AS amountCents, status,
             paid_at AS paidAt, receipt_id AS receiptId, paid_cents AS paidCents,
             adjustment_reason AS adjustmentReason, adjusted_at AS adjustedAt
      FROM ar_payment_plan_installments WHERE payment_plan_id = ? ORDER BY due_date ASC, id ASC
    `).all(Number(row.id)).map((item) => ({
      id: Number(item.id),
      dueDate: item.dueDate,
      amountCents: Number(item.amountCents),
      status: item.status,
      paidAt: item.paidAt || null,
      receiptId: item.receiptId ? Number(item.receiptId) : null,
      paidCents: item.paidCents === null ? null : Number(item.paidCents),
      adjustmentReason: item.adjustmentReason || '',
      adjustedAt: item.adjustedAt || null,
    }));
    return {
      id: Number(row.id),
      ledgerId: Number(row.ledger_id),
      customerId: Number(row.customer_id),
      status: row.status,
      totalCents: Number(row.total_cents),
      preparedBy: row.prepared_by || '',
      approvedBy: row.approved_by || '',
      defaultedAt: row.defaulted_at || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at || row.created_at,
      installments,
    };
  }

  function listPaymentPlans(ledgerId = 1, { customerId = null, status = null } = {}) {
    const rows = db.prepare(`
      SELECT * FROM ar_payment_plans
      WHERE ledger_id = ?
        AND (? IS NULL OR customer_id = ?)
        AND (? IS NULL OR status = ?)
      ORDER BY id DESC
    `).all(
      Number(ledgerId || 1),
      customerId === null || customerId === undefined ? null : Number(customerId),
      customerId === null || customerId === undefined ? null : Number(customerId),
      status || null, status || null
    );
    return rows.map(mapPaymentPlan);
  }

  function getPaymentPlan(ledgerId, planId) {
    const row = db.prepare('SELECT * FROM ar_payment_plans WHERE ledger_id = ? AND id = ?').get(Number(ledgerId || 1), Number(planId));
    if (!row) throw new ReceivablesError('Payment plan not found.', 404, 'PAYMENT_PLAN_NOT_FOUND');
    return mapPaymentPlan(row);
  }

  function recordPaymentPlanInstallment({
    ledgerId = 1, planId, installmentId, status = 'PAID', paidCents = null,
    receiptId = null, paymentDate = null, note = '', actor = '',
  } = {}) {
    const ledger = Number(ledgerId || 1);
    const cleanStatus = String(status || '').trim().toUpperCase();
    if (!['PAID', 'MISSED'].includes(cleanStatus)) {
      throw new ReceivablesError('Installment status must be PAID or MISSED.', 400, 'PAYMENT_PLAN_INSTALLMENT_STATUS_INVALID');
    }
    const effectiveDate = paymentDate ? dateOnly(paymentDate, 'paymentDate') : utcNowIso().slice(0, 10);
    return withTransaction(db, () => {
      const plan = db.prepare('SELECT * FROM ar_payment_plans WHERE ledger_id = ? AND id = ?').get(ledger, Number(planId));
      if (!plan) throw new ReceivablesError('Payment plan not found.', 404, 'PAYMENT_PLAN_NOT_FOUND');
      if (!['ACTIVE', 'DEFAULTED'].includes(plan.status)) {
        throw new ReceivablesError('Only active or defaulted payment plans can record installments.', 409, 'PAYMENT_PLAN_NOT_ACTIVE');
      }
      const installment = db.prepare(`
        SELECT * FROM ar_payment_plan_installments WHERE payment_plan_id = ? AND id = ?
      `).get(Number(planId), Number(installmentId));
      if (!installment) throw new ReceivablesError('Payment-plan installment not found.', 404, 'PAYMENT_PLAN_INSTALLMENT_NOT_FOUND');
      if (installment.status === 'PAID') {
        if (cleanStatus === 'PAID') return { plan: getPaymentPlan(ledger, planId), idempotentReplay: true };
        throw new ReceivablesError('A paid installment cannot be marked missed.', 409, 'PAYMENT_PLAN_INSTALLMENT_ALREADY_PAID');
      }
      if (cleanStatus === 'PAID') {
        if (effectiveDate < installment.due_date) {
          throw new ReceivablesError('Payment date cannot be earlier than the installment due date.', 400, 'INVALID_PAYMENT_DATE');
        }
        const paid = paidCents === null || paidCents === undefined
          ? Number(installment.amount_cents)
          : nonNegativeCents(paidCents, 'paidCents');
        if (paid <= 0) throw new ReceivablesError('paidCents must be positive.', 400, 'INVALID_PAYMENT_AMOUNT');
        let cleanReceiptId = null;
        if (receiptId !== null && receiptId !== undefined) {
          const receipt = db.prepare('SELECT id, customer_id AS customerId FROM ar_receipts WHERE ledger_id = ? AND id = ?').get(ledger, Number(receiptId));
          if (!receipt) throw new ReceivablesError('Receipt not found.', 404, 'RECEIPT_NOT_FOUND');
          if (Number(receipt.customerId) !== Number(plan.customer_id)) throw new ReceivablesError('Receipt customer does not match the payment plan.', 409, 'CUSTOMER_MISMATCH');
          cleanReceiptId = Number(receipt.id);
        }
        db.prepare(`
          UPDATE ar_payment_plan_installments
          SET status = 'PAID', paid_at = ?, receipt_id = ?, paid_cents = ?, adjustment_reason = CASE WHEN ? <> '' THEN ? ELSE adjustment_reason END, adjusted_at = ?
          WHERE id = ?
        `).run(effectiveDate, cleanReceiptId, paid, String(note || ''), String(note || ''), utcNowIso(), Number(installmentId));
        const remaining = db.prepare("SELECT COUNT(*) AS c FROM ar_payment_plan_installments WHERE payment_plan_id = ? AND status <> 'PAID'").get(Number(planId)).c;
        if (Number(remaining) === 0) {
          db.prepare("UPDATE ar_payment_plans SET status = 'COMPLETED', updated_at = ? WHERE id = ?").run(utcNowIso(), Number(planId));
        } else {
          db.prepare('UPDATE ar_payment_plans SET updated_at = ? WHERE id = ?').run(utcNowIso(), Number(planId));
        }
      } else {
        if (effectiveDate < installment.due_date) {
          throw new ReceivablesError('An installment cannot be marked missed before its due date.', 400, 'PAYMENT_PLAN_NOT_OVERDUE');
        }
        db.prepare(`
          UPDATE ar_payment_plan_installments
          SET status = 'MISSED', adjustment_reason = ?, adjusted_at = ?
          WHERE id = ?
        `).run(String(note || 'Missed payment').slice(0, 500), utcNowIso(), Number(installmentId));
        db.prepare(`
          UPDATE ar_payment_plans SET status = 'DEFAULTED', defaulted_at = COALESCE(defaulted_at, ?), updated_at = ?
          WHERE id = ?
        `).run(effectiveDate, utcNowIso(), Number(planId));
        db.prepare(`
          INSERT INTO ar_collection_activities (
            ledger_id, customer_id, activity_type, notes, next_action_date, actor_id
          ) VALUES (?, ?, 'NOTE', ?, ?, ?)
        `).run(
          ledger, Number(plan.customer_id),
          `Missed payment-plan installment #${installmentId}: ${String(note || '').slice(0, 1000)}`,
          addDays(effectiveDate, 3), String(actor || '').slice(0, 120)
        );
      }
      return { plan: getPaymentPlan(ledger, planId), idempotentReplay: false };
    });
  }

  function adjustPaymentPlan({
    ledgerId = 1, planId, installments = [], reason = '', preparedBy = '', approvedBy = '',
  } = {}) {
    const ledger = Number(ledgerId || 1);
    const cleanReason = String(reason || '').trim().slice(0, 500);
    const prepared = String(preparedBy || '').trim();
    const approved = String(approvedBy || '').trim();
    if (!cleanReason || !prepared || !approved) {
      throw new ReceivablesError('reason, preparedBy and approvedBy are required to adjust a payment plan.', 400, 'PAYMENT_PLAN_ADJUSTMENT_REQUIRED');
    }
    if (prepared.toLowerCase() === approved.toLowerCase()) {
      throw new ReceivablesError('Payment-plan adjustment requires an independent approver.', 403, 'SOD_SELF_APPROVAL_FORBIDDEN');
    }
    if (!Array.isArray(installments) || installments.length === 0 || installments.length > 60) {
      throw new ReceivablesError('Adjusted payment plan requires 1 to 60 installments.', 400, 'INVALID_PAYMENT_PLAN');
    }
    return withTransaction(db, () => {
      const plan = db.prepare('SELECT * FROM ar_payment_plans WHERE ledger_id = ? AND id = ?').get(ledger, Number(planId));
      if (!plan) throw new ReceivablesError('Payment plan not found.', 404, 'PAYMENT_PLAN_NOT_FOUND');
      if (!['ACTIVE', 'DEFAULTED'].includes(plan.status)) {
        throw new ReceivablesError('Only active or defaulted plans can be adjusted.', 409, 'PAYMENT_PLAN_NOT_ADJUSTABLE');
      }
      const prior = db.prepare("SELECT * FROM ar_payment_plan_installments WHERE payment_plan_id = ? AND status IN ('DUE', 'MISSED') ORDER BY due_date, id").all(Number(planId));
      if (prior.length === 0) throw new ReceivablesError('Payment plan has no unpaid installments to adjust.', 409, 'PAYMENT_PLAN_NOTHING_TO_ADJUST');
      const outstanding = prior.reduce((sum, item) => sum + Number(item.amount_cents), 0);
      const rows = installments.map((item) => ({
        dueDate: dateOnly(item.dueDate, 'installment.dueDate'),
        amountCents: nonNegativeCents(item.amountCents, 'installment.amountCents'),
      }));
      if (rows.some((item, index) => item.amountCents <= 0 || (index > 0 && item.dueDate < rows[index - 1].dueDate)) ||
          rows.reduce((sum, item) => sum + item.amountCents, 0) !== outstanding) {
        throw new ReceivablesError('Adjusted installments must be positive and sum to the outstanding unpaid amount.', 400, 'PAYMENT_PLAN_TOTAL_MISMATCH');
      }
      const now = utcNowIso();
      db.prepare('DELETE FROM ar_payment_plan_installments WHERE payment_plan_id = ? AND status IN (\'DUE\', \'MISSED\')').run(Number(planId));
      const insert = db.prepare('INSERT INTO ar_payment_plan_installments (payment_plan_id, due_date, amount_cents) VALUES (?, ?, ?)');
      for (const row of rows) insert.run(Number(planId), row.dueDate, row.amountCents);
      db.prepare(`
        INSERT INTO ar_payment_plan_adjustments (
          ledger_id, payment_plan_id, reason, prepared_by, approved_by,
          prior_installments_json, new_installments_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(ledger, Number(planId), cleanReason, prepared.slice(0, 120), approved.slice(0, 120), JSON.stringify(prior), JSON.stringify(rows), now);
      db.prepare("UPDATE ar_payment_plans SET status = 'ACTIVE', defaulted_at = NULL, updated_at = ? WHERE id = ?").run(now, Number(planId));
      db.prepare(`
        INSERT INTO ar_collection_activities (
          ledger_id, customer_id, activity_type, notes, next_action_date, actor_id
        ) VALUES (?, ?, 'NOTE', ?, ?, ?)
      `).run(ledger, Number(plan.customer_id), `Payment plan adjusted: ${cleanReason}`, addDays(rows[0].dueDate, 3), prepared.slice(0, 120));
      return { plan: getPaymentPlan(ledger, planId), adjustment: { reason: cleanReason, preparedBy: prepared, approvedBy: approved, priorInstallments: prior, newInstallments: rows }, idempotentReplay: false };
    });
  }

  function getReceivablesMetrics({ ledgerId = 1, asOfDate = null, periodDays = 90 } = {}) {
    const ledger = Number(ledgerId || 1);
    const asOf = asOfDate ? dateOnly(asOfDate, 'asOfDate') : utcNowIso().slice(0, 10);
    const days = Number(periodDays);
    if (!Number.isSafeInteger(days) || days < 1 || days > 366) throw new ReceivablesError('periodDays must be an integer between 1 and 366.', 400, 'INVALID_REPORT_PERIOD');
    const periodStart = addDays(asOf, -(days - 1));
    const aging = getAging(ledger, { asOfDate: asOf });
    const customerRows = db.prepare('SELECT id FROM ar_customers WHERE ledger_id = ?').all(ledger);
    const beginningAr = customerRows.reduce((sum, row) => sum + getCustomerBalanceAsOf(ledger, row.id, addDays(periodStart, -1)), 0);
    const creditSales = Number(db.prepare(`
      SELECT COALESCE(SUM(total_cents), 0) AS total FROM ar_invoices
      WHERE ledger_id = ? AND invoice_type = 'INVOICE' AND posting_status = 'POSTED'
        AND issue_date BETWEEN ? AND ? AND status NOT IN ('VOID', 'REJECTED', 'DRAFT')
    `).get(ledger, periodStart, asOf).total);
    const endingAr = Number(aging.totals.totalCents);
    const dsoDays = creditSales > 0 ? Math.round((endingAr * days) / creditSales) : 0;
    const bestPossibleDsoDays = creditSales > 0 ? Math.round((Number(aging.totals.currentCents) * days) / creditSales) : 0;
    const bqiBps = endingAr > 0 ? Math.round((Number(aging.totals.currentCents) * 10000) / endingAr) : 10000;
    const denominator = beginningAr + creditSales;
    const ceiBps = denominator > 0
      ? Math.max(0, Math.min(10000, Math.round(((denominator - endingAr) * 10000) / denominator)))
      : 10000;
    const collected = Number(db.prepare(`
      SELECT COALESCE(SUM(applied_cents), 0) AS total
      FROM ar_receipt_applications
      WHERE posting_status = 'POSTED'
        AND COALESCE(substr(posted_at, 1, 10), substr(created_at, 1, 10)) BETWEEN ? AND ?
        AND receipt_id IN (SELECT id FROM ar_receipts WHERE ledger_id = ?)
    `).get(periodStart, asOf, ledger).total);
    const activities = db.prepare(`
      SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN activity_type = 'PROMISE' THEN 1 ELSE 0 END), 0) AS promises,
             COALESCE(SUM(CASE WHEN activity_type = 'PROMISE' THEN COALESCE(promise_amount_cents, 0) ELSE 0 END), 0) AS promiseTotal
      FROM ar_collection_activities
      WHERE ledger_id = ? AND substr(created_at, 1, 10) BETWEEN ? AND ?
    `).get(ledger, periodStart, asOf);
    const dunning = db.prepare(`
      SELECT COUNT(*) AS total FROM ar_customer_communications
      WHERE ledger_id = ? AND communication_type IN ('DUNNING', 'REMINDER')
        AND substr(created_at, 1, 10) BETWEEN ? AND ?
    `).get(ledger, periodStart, asOf);
    const plans = db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END), 0) AS active,
             COALESCE(SUM(CASE WHEN status = 'DEFAULTED' THEN 1 ELSE 0 END), 0) AS defaulted
      FROM ar_payment_plans WHERE ledger_id = ?
    `).get(ledger);
    const collectionRateBps = denominator > 0
      ? Math.max(0, Math.min(10000, Math.round((collected * 10000) / denominator)))
      : 0;
    return {
      ledgerId: ledger,
      asOfDate: asOf,
      periodDays: days,
      periodStart,
      aging: {
        asOfDate: asOf,
        totals: aging.totals,
        customers: aging.customers,
      },
      beginningArCents: beginningAr,
      creditSalesCents: creditSales,
      endingArCents: endingAr,
      dsoDays,
      bestPossibleDsoDays,
      bqiBps,
      ceiBps,
      collectionPerformance: {
        collectedCents: collected,
        collectionRateBps,
        collectionActivities: Number(activities.total || 0),
        promiseCount: Number(activities.promises || 0),
        promiseTotalCents: Number(activities.promiseTotal || 0),
        dunningCommunications: Number(dunning.total || 0),
        activePaymentPlans: Number(plans.active || 0),
        defaultedPaymentPlans: Number(plans.defaulted || 0),
      },
    };
  }

  function reverseReceiptApplication({
    ledgerId = 1, applicationId, reason = '', reversalDate = null,
    entityId = 'default', requestId = '', actor = { type: 'system', id: 'receivables.internal' }, traceId = '',
  } = {}) {
    const ledger = Number(ledgerId || 1);
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 5) throw new ReceivablesError('A reason of at least 5 characters is required to reverse a receipt application.', 400, 'REVERSAL_REASON_REQUIRED');
    const date = reversalDate ? dateOnly(reversalDate, 'reversalDate') : utcNowIso().slice(0, 10);
    return withTransaction(db, () => {
      const application = db.prepare(`
        SELECT a.id, a.receipt_id AS receiptId, a.invoice_id AS invoiceId,
               a.applied_cents AS appliedCents, a.posting_status AS postingStatus,
               a.reversed_at AS reversedAt, r.ledger_id AS ledgerId,
               r.status AS receiptStatus, r.posting_status AS receiptPostingStatus,
               r.receipt_date AS receiptDate, r.reference AS receiptReference,
               r.customer_id AS receiptCustomerId, i.customer_id AS invoiceCustomerId,
               i.invoice_number AS invoiceNumber
        FROM ar_receipt_applications a
        JOIN ar_receipts r ON r.id = a.receipt_id
        JOIN ar_invoices i ON i.id = a.invoice_id
        WHERE a.id = ? AND r.ledger_id = ?
      `).get(Number(applicationId), ledger);
      if (!application) throw new ReceivablesError('Receipt application not found.', 404, 'RECEIPT_APPLICATION_NOT_FOUND');
      if (application.postingStatus !== 'POSTED' || !['APPLIED', 'PARTIAL'].includes(application.receiptStatus) || application.receiptPostingStatus !== 'POSTED') {
        throw new ReceivablesError('Only a posted active receipt application can be reversed.', 409, 'RECEIPT_APPLICATION_NOT_REVERSIBLE');
      }
      if (application.reversedAt) throw new ReceivablesError('Receipt application is already reversed.', 409, 'RECEIPT_APPLICATION_ALREADY_REVERSED');
      if (date < application.receiptDate) throw new ReceivablesError('Reversal date cannot be earlier than the receipt date.', 400, 'INVALID_REVERSAL_DATE');
      const existing = db.prepare('SELECT * FROM ar_receipt_application_reversals WHERE application_id = ?').get(Number(applicationId));
      if (existing) throw new ReceivablesError('Receipt application reversal already exists.', 409, 'RECEIPT_APPLICATION_REVERSAL_EXISTS');
      const info = db.prepare(`
        INSERT INTO ar_receipt_application_reversals (
          ledger_id, application_id, receipt_id, invoice_id, amount_cents, reason, status, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?)
      `).run(ledger, Number(applicationId), Number(application.receiptId), Number(application.invoiceId), Number(application.appliedCents), cleanReason.slice(0, 500), normalizeAuditActor(actor).id);
      const reversalId = Number(info.lastInsertRowid);
      const payload = {
        amountCents: Number(application.appliedCents), receiptId: Number(application.receiptId),
        invoiceId: Number(application.invoiceId), applicationId: Number(applicationId),
        reversalId, customerId: Number(application.invoiceCustomerId),
      };
      db.prepare(`
        INSERT INTO ar_events_outbox (
          idempotency_key, request_id, event_type, aggregate_id, entity_id, ledger_id,
          effective_date, external_ref, description, payload_json
        ) VALUES (?, ?, 'AR_CASH_APPLICATION_REVERSED', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        `ar-cash-application-reversed:${ledger}:${applicationId}:v1`, String(requestId || '').slice(0, 120),
        Number(applicationId), String(entityId || 'default').slice(0, 80), ledger, date,
        application.invoiceNumber, `Reverse receipt application #${applicationId} on ${application.invoiceNumber}`,
        JSON.stringify(payload)
      );
      const outboxId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
      db.prepare('UPDATE ar_receipt_application_reversals SET outbox_id = ? WHERE id = ?').run(outboxId, reversalId);
      const auditId = appendOperationalAudit({
        ledgerId: ledger, entityId, actor, action: 'receipt.application.reversal_requested',
        subjectType: 'receipt_application', subjectId: Number(applicationId),
        customerId: Number(application.invoiceCustomerId), outboxId, requestId, traceId,
        before: { appliedCents: Number(application.appliedCents), reversedAt: null },
        after: { reversalId, status: 'PENDING', reason: cleanReason.slice(0, 500), effectiveDate: date },
      });
      attachOutboxProvenance(db, 'ar_events_outbox', outboxId, normalizeAuditActor(actor), {
        sourceActionRef: 'receivables.receipt.application.reverse',
        sourceRecordRef: `ar_receipt_application_reversals:${reversalId}`,
        sourceAuditRef: auditId ? `ar_operational_audit:${auditId}` : '',
        sourceEventRef: `ar_events_outbox:${outboxId}`,
      });
      return {
        reversal: db.prepare('SELECT * FROM ar_receipt_application_reversals WHERE id = ?').get(reversalId),
        outboxStatus: 'pending',
      };
    });
  }

  function reverseReceipt({
    ledgerId = 1, receiptId, reason = '', reversalDate = null,
    entityId = 'default', requestId = '', actor = { type: 'system', id: 'receivables.internal' }, traceId = '',
  } = {}) {
    const ledger = Number(ledgerId || 1);
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 5) throw new ReceivablesError('A reason of at least 5 characters is required to reverse a receipt.', 400, 'REVERSAL_REASON_REQUIRED');
    const date = reversalDate ? dateOnly(reversalDate, 'reversalDate') : utcNowIso().slice(0, 10);
    return withTransaction(db, () => {
      const receipt = db.prepare('SELECT * FROM ar_receipts WHERE ledger_id = ? AND id = ?').get(ledger, Number(receiptId));
      if (!receipt) throw new ReceivablesError('Receipt not found.', 404, 'RECEIPT_NOT_FOUND');
      if (receipt.posting_status !== 'POSTED') throw new ReceivablesError('Only a posted receipt can be reversed.', 409, 'RECEIPT_NOT_POSTED');
      if (receipt.status === 'REVERSED') throw new ReceivablesError('Receipt is already reversed.', 409, 'RECEIPT_ALREADY_REVERSED');
      if (date < receipt.receipt_date) throw new ReceivablesError('Reversal date cannot be earlier than the receipt date.', 400, 'INVALID_REVERSAL_DATE');
      const activeApplications = db.prepare(`
        SELECT COUNT(*) AS c FROM ar_receipt_applications
        WHERE receipt_id = ? AND reversed_at IS NULL
      `).get(Number(receiptId)).c;
      if (Number(activeApplications) > 0) {
        throw new ReceivablesError('Reverse every active receipt application before reversing the receipt.', 409, 'RECEIPT_HAS_ACTIVE_APPLICATIONS');
      }
      const pendingReversals = db.prepare(`
        SELECT COUNT(*) AS c FROM ar_receipt_application_reversals
        WHERE receipt_id = ? AND status = 'PENDING'
      `).get(Number(receiptId)).c;
      if (Number(pendingReversals) > 0) {
        throw new ReceivablesError('Wait for pending application reversals to post before reversing the receipt.', 409, 'RECEIPT_APPLICATION_REVERSAL_PENDING');
      }
      if (Number(receipt.unapplied_cents) !== Number(receipt.total_cents)) {
        throw new ReceivablesError('Receipt must be fully unapplied before it can be reversed.', 409, 'RECEIPT_NOT_FULLY_UNAPPLIED');
      }
      const existing = db.prepare('SELECT * FROM ar_receipt_reversals WHERE receipt_id = ?').get(Number(receiptId));
      if (existing) throw new ReceivablesError('Receipt reversal already exists.', 409, 'RECEIPT_REVERSAL_EXISTS');
      const info = db.prepare(`
        INSERT INTO ar_receipt_reversals (
          ledger_id, receipt_id, amount_cents, reason, status, created_by
        ) VALUES (?, ?, ?, ?, 'PENDING', ?)
      `).run(ledger, Number(receiptId), Number(receipt.total_cents), cleanReason.slice(0, 500), normalizeAuditActor(actor).id);
      const reversalId = Number(info.lastInsertRowid);
      const payload = {
        amountCents: Number(receipt.total_cents), receiptId: Number(receiptId),
        reversalId, customerId: receipt.customer_id ? Number(receipt.customer_id) : null,
      };
      db.prepare(`
        INSERT INTO ar_events_outbox (
          idempotency_key, request_id, event_type, aggregate_id, entity_id, ledger_id,
          effective_date, external_ref, description, payload_json
        ) VALUES (?, ?, 'AR_CASH_RECEIPT_REVERSED', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        `ar-cash-receipt-reversed:${ledger}:${receiptId}:v1`, String(requestId || '').slice(0, 120),
        Number(receiptId), String(entityId || 'default').slice(0, 80), ledger, date,
        receipt.reference || '', `Reverse customer receipt ${receipt.reference || receiptId}`,
        JSON.stringify(payload)
      );
      const outboxId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
      db.prepare('UPDATE ar_receipt_reversals SET outbox_id = ? WHERE id = ?').run(outboxId, reversalId);
      const auditId = appendOperationalAudit({
        ledgerId: ledger, entityId, actor, action: 'receipt.reversal_requested',
        subjectType: 'receipt', subjectId: Number(receiptId),
        customerId: receipt.customer_id ? Number(receipt.customer_id) : null,
        outboxId, requestId, traceId,
        before: { totalCents: Number(receipt.total_cents), status: receipt.status },
        after: { reversalId, status: 'PENDING', reason: cleanReason.slice(0, 500), effectiveDate: date },
      });
      attachOutboxProvenance(db, 'ar_events_outbox', outboxId, normalizeAuditActor(actor), {
        sourceActionRef: 'receivables.receipt.reverse',
        sourceRecordRef: `ar_receipt_reversals:${reversalId}`,
        sourceAuditRef: auditId ? `ar_operational_audit:${auditId}` : '',
        sourceEventRef: `ar_events_outbox:${outboxId}`,
      });
      return {
        reversal: db.prepare('SELECT * FROM ar_receipt_reversals WHERE id = ?').get(reversalId),
        outboxStatus: 'pending',
      };
    });
  }

  function canonicalProjectBillingHash(payload) {
    const sortValue = (value) => {
      if (Array.isArray(value)) return value.map(sortValue);
      if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortValue(value[key])]));
      }
      return value;
    };
    return crypto.createHash('sha256').update(JSON.stringify(sortValue(payload))).digest('hex');
  }

  function ingestProjectBillingRequest(rawPayload = {}, { booksMetadata = null, actor = '' } = {}) {
    const eventType = String(rawPayload?.eventType || '');
    const validation = eventType === 'PROJECT_BILLING_INVOICE_REQUESTED'
      ? validateProjectBillingInvoiceRequestPayload(rawPayload)
      : eventType === 'PROJECT_BILLING_CREDIT_NOTE_REQUESTED'
        ? validateProjectBillingCreditNoteRequestPayload(rawPayload)
        : { valid: false, errors: [`Unsupported project billing eventType "${eventType}".`] };
    if (!validation.valid) {
      throw new ReceivablesError(`Invalid project billing request: ${validation.errors.join(' ')}`, 422, 'PROJECT_BILLING_REQUEST_INVALID', { errors: validation.errors });
    }
    const ledger = Number(rawPayload.ledgerId);
    const idempotencyKey = String(rawPayload.idempotencyKey).trim();
    const requestKind = eventType === 'PROJECT_BILLING_INVOICE_REQUESTED' ? 'INVOICE' : 'CREDIT_NOTE';
    const payloadHash = canonicalProjectBillingHash(rawPayload);
    const existing = db.prepare(`
      SELECT * FROM ar_project_billing_receipts
      WHERE source_system = 'entry.projects' AND idempotency_key = ?
    `).get(idempotencyKey);
    if (existing) {
      if (existing.payload_hash !== payloadHash) {
        throw new ReceivablesError('Project billing request was already received with a different payload.', 409, 'PROJECT_BILLING_IDEMPOTENCY_CONFLICT');
      }
      let response = {};
      try { response = JSON.parse(existing.response_json || '{}'); } catch { response = {}; }
      return { ...response, idempotentReplay: true };
    }
    const sourceRequestId = Number(rawPayload.sourceRequestId);
    const existingSource = db.prepare(`
      SELECT * FROM ar_project_billing_receipts
      WHERE source_system = 'entry.projects' AND source_request_id = ? AND request_kind = ?
    `).get(sourceRequestId, requestKind);
    if (existingSource) {
      throw new ReceivablesError('Project billing source request identity was already received for another idempotency key.', 409, 'PROJECT_BILLING_SOURCE_REQUEST_CONFLICT');
    }
    return withTransaction(db, () => {
      if (requestKind === 'INVOICE') {
        if (!booksMetadata?.taxVersions || !booksMetadata?.functionalCurrency) {
          throw new ReceivablesError('Published Books metadata is required to create a project billing invoice.', 503, 'BOOKS_METADATA_REQUIRED');
        }
        const taxVersions = booksMetadata.taxVersions;
        let taxCents = 0;
        const invoiceLines = rawPayload.lines.map((line, index) => {
          const taxCode = String(line.taxCode).trim();
          const snapshot = taxVersions[taxCode] ?? taxVersions[taxCode.toUpperCase()] ?? null;
          if (!snapshot || !snapshot.isActive || !['both', 'sales'].includes(String(snapshot.appliesTo || '').toLowerCase())) {
            throw new ReceivablesError(`Tax code "${taxCode}" is not valid for sales on ${rawPayload.issueDate}.`, 409, 'TAX_CODE_NOT_VALID_ON_DATE', { taxCode, effectiveDate: rawPayload.issueDate });
          }
          const rateBps = Number(snapshot.rateBps);
          if (!Number.isSafeInteger(rateBps) || rateBps < 0 || rateBps > 10000) {
            throw new ReceivablesError('Books returned an invalid tax-code version snapshot.', 503, 'TAX_CONFIGURATION_INVALID');
          }
          const lineTax = Number((BigInt(Number(line.amountCents)) * BigInt(rateBps) + 5000n) / 10000n);
          taxCents += lineTax;
          return {
            lineNumber: index + 1,
            sku: `${line.sourceType}-${line.sourceId}`.slice(0, 80),
            description: `${line.sourceType} #${line.sourceId}: ${String(line.description).trim()}`.slice(0, 500),
            quantityMilli: 1000,
            unitPriceCents: Number(line.amountCents),
            taxCode,
          };
        });
        if (!Number.isSafeInteger(taxCents)) {
          throw new ReceivablesError('Project billing tax exceeds the supported range.', 400, 'AMOUNT_OVERFLOW');
        }
        const invoiceResult = createInvoice({
          ledgerId: ledger,
          customerId: Number(rawPayload.customerId),
          invoiceNumber: rawPayload.invoiceNumber,
          issueDate: rawPayload.issueDate,
          dueDate: rawPayload.dueDate || null,
          poNumber: rawPayload.projectCode,
          description: rawPayload.description || `Project ${rawPayload.projectCode} billing`,
          lines: invoiceLines,
          taxCents,
          currency: rawPayload.currency,
          entityId: rawPayload.entityId,
          requestId: idempotencyKey,
          actor: actor || 'entry.projects.billing',
          booksMetadata,
        });
        const invoice = invoiceResult.invoice;
        const ack = {
          invoiceId: Number(invoice.id),
          invoiceNumber: invoice.invoiceNumber,
          invoiceType: 'INVOICE',
          invoiceStatus: invoice.status,
          postingStatus: invoice.postingStatus,
          subtotalCents: Number(invoice.subtotalCents),
          taxCents: Number(invoice.taxCents),
          totalCents: Number(invoice.totalCents),
          outboxStatus: invoiceResult.outboxStatus || 'pending',
          idempotentReplay: false,
        };
        db.prepare(`
          INSERT INTO ar_project_billing_receipts (
            ledger_id, source_system, source_request_id, idempotency_key, request_kind,
            payload_hash, receivables_document_id, receivables_document_number,
            original_invoice_id, status, response_json, created_at, updated_at
          ) VALUES (?, 'entry.projects', ?, ?, 'INVOICE', ?, ?, ?, NULL, 'ACKNOWLEDGED', ?, ?, ?)
        `).run(
          ledger, sourceRequestId, idempotencyKey, payloadHash,
          ack.invoiceId, ack.invoiceNumber, JSON.stringify(ack), utcNowIso(), utcNowIso()
        );
        return ack;
      }
      const originalReceipt = db.prepare(`
        SELECT * FROM ar_project_billing_receipts
        WHERE ledger_id = ? AND source_system = 'entry.projects'
          AND source_request_id = ? AND request_kind = 'INVOICE' AND status = 'ACKNOWLEDGED'
      `).get(ledger, Number(rawPayload.originalSourceRequestId));
      if (!originalReceipt) {
        throw new ReceivablesError('Original project billing invoice receipt was not found.', 404, 'PROJECT_BILLING_ORIGINAL_NOT_FOUND');
      }
      if (Number(originalReceipt.receivables_document_id) !== Number(rawPayload.originalReceivablesInvoiceId)) {
        throw new ReceivablesError('Original Receivables invoice identity does not match the project billing receipt.', 409, 'PROJECT_BILLING_ORIGINAL_MISMATCH');
      }
      const creditSource = getCreditMemoSource(ledger, Number(rawPayload.originalReceivablesInvoiceId));
      const creditLines = creditSource.lines.filter((line) => line.remainingCents > 0)
        .map((line) => ({ originalLineId: Number(line.id), amountCents: Number(line.remainingCents) }));
      if (creditLines.length === 0) {
        throw new ReceivablesError('Original invoice has no remaining balance available to credit.', 409, 'PROJECT_BILLING_INVOICE_NOT_CREDITABLE');
      }
      const createdMemo = createCreditMemo({
        ledgerId: ledger,
        invoiceId: Number(rawPayload.originalReceivablesInvoiceId),
        creditMemoNumber: rawPayload.creditMemoNumber,
        memoDate: rawPayload.memoDate,
        reason: rawPayload.reason,
        lines: creditLines,
        entityId: rawPayload.entityId,
        requestId: idempotencyKey,
        actor: 'entry.projects.billing',
      });
      const memoId = Number(createdMemo.creditMemo.id);
      const approvedMemo = approveCreditMemo(ledger, memoId, 'receivables.project-billing-checker');
      const ack = {
        invoiceId: Number(rawPayload.originalReceivablesInvoiceId),
        creditMemoId: memoId,
        creditMemoNumber: approvedMemo.invoice_number,
        invoiceType: 'CREDIT_MEMO',
        approvalStatus: approvedMemo.approval_status || 'APPROVED',
        invoiceStatus: approvedMemo.status,
        postingStatus: approvedMemo.posting_status,
        subtotalCents: Number(approvedMemo.subtotal_cents),
        taxCents: Number(approvedMemo.tax_cents),
        totalCents: Number(approvedMemo.total_cents),
        outboxStatus: 'pending',
        idempotentReplay: false,
      };
      db.prepare(`
        INSERT INTO ar_project_billing_receipts (
          ledger_id, source_system, source_request_id, idempotency_key, request_kind,
          payload_hash, receivables_document_id, receivables_document_number,
          original_invoice_id, status, response_json, created_at, updated_at
        ) VALUES (?, 'entry.projects', ?, ?, 'CREDIT_NOTE', ?, ?, ?, ?, 'ACKNOWLEDGED', ?, ?, ?)
      `).run(
        ledger, sourceRequestId, idempotencyKey, payloadHash,
        memoId, ack.creditMemoNumber, Number(rawPayload.originalReceivablesInvoiceId),
        JSON.stringify(ack), utcNowIso(), utcNowIso()
      );
      return ack;
    });
  }

  async function dispatchReceivablesOutbox({
    erpBooksBaseUrl, authHeaders = {}, moduleGuid = null, ledgerId = null,
    fetchImpl = globalThis.fetch, limit = 25, requestTracing = null, traceContext = null,
  } = {}) {
    return dispatchSharedOutbox(db, {
      tableName: 'ar_events_outbox',
      sourceSystem: 'entry.books.ar',
      requestPrefix: 'req_ar',
      erpBooksBaseUrl,
      authHeaders,
      moduleGuid,
      ledgerId,
      fetchImpl,
      limit,
      requestTracing,
      traceContext,
      onDeadLetter: (_evt, payload) => {
        const aggregateId = Number(_evt.aggregate_id || 0);
        const sourceId = Number(
          payload?.applicationId || payload?.writeOffId || payload?.provisionId ||
          payload?.invoiceId || payload?.receiptId || aggregateId
        );
        const eventType = String(_evt.event_type || '');
        const ledger = Number(_evt.ledger_id || 1);
        if (eventType === 'AR_CASH_RECEIVED') {
          db.prepare(`
            UPDATE ar_receipts SET posting_status = 'FAILED'
            WHERE id = ? AND ledger_id = ? AND posting_status = 'PENDING'
          `).run(sourceId, ledger);
        } else if (eventType === 'AR_CASH_APPLIED') {
          db.prepare(`
            UPDATE ar_receipt_applications SET posting_status = 'FAILED'
            WHERE id = ? AND posting_status = 'PENDING' AND reversed_at IS NULL
          `).run(sourceId);
        } else if (eventType === 'AR_CASH_APPLICATION_REVERSED' && payload?.reversalId) {
          db.prepare(`
            UPDATE ar_receipt_application_reversals SET status = 'REJECTED'
            WHERE id = ? AND status = 'PENDING'
          `).run(Number(payload.reversalId));
        } else if (eventType === 'AR_CASH_RECEIPT_REVERSED' && payload?.reversalId) {
          db.prepare(`
            UPDATE ar_receipt_reversals SET status = 'REJECTED'
            WHERE id = ? AND status = 'PENDING'
          `).run(Number(payload.reversalId));
        } else if (eventType === 'AR_WRITE_OFF') {
          db.prepare(`
            UPDATE ar_write_offs SET status = 'REJECTED'
            WHERE id = ? AND ledger_id = ? AND status = 'PENDING_POSTING'
          `).run(sourceId, ledger);
        } else if (eventType === 'AR_CREDIT_MEMO_POSTED') {
          db.prepare(`
            UPDATE ar_invoices SET posting_status = 'FAILED', status = 'REJECTED'
            WHERE id = ? AND ledger_id = ? AND invoice_type = 'CREDIT_MEMO'
              AND posting_status = 'PENDING'
          `).run(sourceId, ledger);
        } else if (eventType === 'AR_DEBIT_MEMO_POSTED' || eventType === 'AR_LATE_FEE_POSTED') {
          db.prepare(`
            UPDATE ar_invoices SET posting_status = 'FAILED', status = 'REJECTED', balance_cents = 0
            WHERE id = ? AND ledger_id = ? AND invoice_type IN ('DEBIT_MEMO', 'LATE_FEE')
              AND posting_status = 'PENDING'
          `).run(sourceId, ledger);
        } else if (eventType === 'AR_INVOICE_POSTED') {
          db.prepare(`
            UPDATE ar_invoices SET posting_status = 'FAILED', status = 'REJECTED'
            WHERE id = ? AND ledger_id = ? AND invoice_type = 'INVOICE'
              AND posting_status = 'PENDING'
          `).run(sourceId, ledger);
        }
      },
      onPosted: (_evt, payload, body) => {
        if (Array.isArray(body?.lineTaxAllocations) && payload?.invoiceId) {
          const updateInvoiceLineTax = db.prepare(`
            UPDATE ar_invoice_lines SET tax_code_id = ?, tax_code_version_id = ?, tax_rate_bps = ?, tax_applies_to = ?, tax_is_recoverable = ?, tax_report_category = ?, tax_amount_cents = ?
            WHERE invoice_id = ? AND id = ?
          `);
          const updateCreditLineTax = db.prepare(`
            UPDATE ar_invoice_lines SET tax_code_id = ?, tax_code_version_id = ?, tax_rate_bps = ?, tax_applies_to = ?, tax_is_recoverable = ?, tax_report_category = ?, tax_amount_cents = ?
            WHERE invoice_id = ? AND source_line_id = ?
          `);
          for (const allocation of body.lineTaxAllocations) {
            const sourceLineId = Number(allocation.sourceLineId);
            if (!Number.isSafeInteger(sourceLineId) || sourceLineId <= 0) continue;
            const update = payload.invoiceType === 'CREDIT_MEMO' ? updateCreditLineTax : updateInvoiceLineTax;
            update.run(Number(allocation.taxCodeId), allocation.taxCodeVersionId === null ? null : Number(allocation.taxCodeVersionId),
              Number(allocation.taxRateBps), String(allocation.appliesTo || 'sales'),
              allocation.isRecoverable ? 1 : 0, String(allocation.reportCategory || 'standard'),
              Number(allocation.taxAmountCents), Number(payload.invoiceId), sourceLineId);
          }
        }
        if (_evt.event_type === 'AR_CASH_RECEIVED' && payload?.receiptId) {
          db.prepare(`
            UPDATE ar_receipts SET posting_status = 'POSTED', gl_event_id = ?, journal_entry_id = ?
            WHERE id = ?
          `).run(Number(body.eventId || 0), Number(body.journalEntryId || 0), Number(payload.receiptId));
        } else if (_evt.event_type === 'AR_CASH_APPLIED' && payload?.applicationId) {
          const application = db.prepare(`
            SELECT receipt_id AS receiptId, invoice_id AS invoiceId, applied_cents AS appliedCents
            FROM ar_receipt_applications WHERE id = ? AND posting_status = 'PENDING' AND reversed_at IS NULL
          `).get(Number(payload.applicationId));
          if (application) {
            db.prepare(`
              UPDATE ar_invoices
              SET balance_cents = MAX(0, balance_cents - ?),
                  status = CASE WHEN balance_cents - ? <= 0 THEN 'PAID' ELSE 'PARTIAL' END
              WHERE id = ?
            `).run(Number(application.appliedCents), Number(application.appliedCents), Number(application.invoiceId));
            db.prepare(`
              UPDATE ar_receipts
              SET unapplied_cents = MAX(0, unapplied_cents - ?),
                  status = CASE WHEN unapplied_cents - ? <= 0 THEN 'APPLIED' ELSE 'PARTIAL' END
              WHERE id = ?
            `).run(Number(application.appliedCents), Number(application.appliedCents), Number(application.receiptId));
            db.prepare(`
              UPDATE ar_receipt_applications
              SET posting_status = 'POSTED', gl_event_id = ?, journal_entry_id = ?, posted_at = ?
              WHERE id = ?
            `).run(Number(body.eventId || 0), Number(body.journalEntryId || 0), utcNowIso(), Number(payload.applicationId));
          }
        } else if (_evt.event_type === 'AR_CASH_APPLICATION_REVERSED' && payload?.reversalId) {
          const reversal = db.prepare(`
            SELECT id, application_id AS applicationId, receipt_id AS receiptId, invoice_id AS invoiceId, amount_cents AS amountCents
            FROM ar_receipt_application_reversals WHERE id = ? AND status = 'PENDING'
          `).get(Number(payload.reversalId));
          if (reversal) {
            const now = utcNowIso();
            db.prepare(`
              UPDATE ar_receipt_application_reversals
              SET status = 'POSTED', posted_at = ?
              WHERE id = ? AND status = 'PENDING'
            `).run(now, Number(reversal.id));
            db.prepare(`
              UPDATE ar_receipt_applications SET reversed_at = ?
              WHERE id = ? AND reversed_at IS NULL
            `).run(now, Number(reversal.applicationId));
            db.prepare(`
              UPDATE ar_invoices
              SET balance_cents = MIN(total_cents, balance_cents + ?),
                  status = CASE WHEN balance_cents + ? >= total_cents THEN 'OPEN' ELSE 'PARTIAL' END
              WHERE id = ?
            `).run(Number(reversal.amountCents), Number(reversal.amountCents), Number(reversal.invoiceId));
            db.prepare(`
              UPDATE ar_receipts
              SET unapplied_cents = MIN(total_cents, unapplied_cents + ?),
                  status = CASE WHEN unapplied_cents + ? >= total_cents THEN 'UNAPPLIED' ELSE 'PARTIAL' END
              WHERE id = ?
            `).run(Number(reversal.amountCents), Number(reversal.amountCents), Number(reversal.receiptId));
          }
        } else if (_evt.event_type === 'AR_CASH_RECEIPT_REVERSED' && payload?.reversalId) {
          const reversal = db.prepare(`
            SELECT id, receipt_id AS receiptId FROM ar_receipt_reversals
            WHERE id = ? AND status = 'PENDING'
          `).get(Number(payload.reversalId));
          if (reversal) {
            const now = utcNowIso();
            db.prepare(`
              UPDATE ar_receipt_reversals SET status = 'POSTED', posted_at = ?
              WHERE id = ? AND status = 'PENDING'
            `).run(now, Number(reversal.id));
            db.prepare(`
              UPDATE ar_receipts SET status = 'REVERSED', unapplied_cents = 0
              WHERE id = ?
            `).run(Number(reversal.receiptId));
          }
        } else if (_evt.event_type === 'AR_WRITE_OFF' && payload?.writeOffId) {
          const writeOff = db.prepare('SELECT invoice_id AS invoiceId, amount_cents AS amountCents FROM ar_write_offs WHERE id = ? AND status = \'PENDING_POSTING\'')
            .get(Number(payload.writeOffId));
          if (writeOff) {
            db.prepare(`
              UPDATE ar_invoices SET balance_cents = MAX(0, balance_cents - ?),
                status = CASE WHEN balance_cents - ? <= 0 THEN 'PAID' ELSE 'PARTIAL' END
              WHERE id = ?
            `).run(Number(writeOff.amountCents), Number(writeOff.amountCents), Number(writeOff.invoiceId));
            db.prepare(`
              UPDATE ar_write_offs SET status = 'POSTED', gl_event_id = ?, journal_entry_id = ?, posted_at = ?
              WHERE id = ?
            `).run(Number(body.eventId || 0), Number(body.journalEntryId || 0), utcNowIso(), Number(payload.writeOffId));
          }
        } else if (_evt.event_type === 'AR_BAD_DEBT_PROVISION' && payload?.provisionId) {
          db.prepare(`
            UPDATE ar_bad_debt_provisions SET gl_event_id = ?, journal_entry_id = ?, posted_at = ?
            WHERE id = ?
          `).run(Number(body.eventId || 0), Number(body.journalEntryId || 0), utcNowIso(), Number(payload.provisionId));
        } else if (payload?.invoiceId && ['DEBIT_MEMO', 'LATE_FEE'].includes(payload.invoiceType)) {
          const adjustment = db.prepare(`
            SELECT related_invoice_id AS sourceInvoiceId, total_cents AS amountCents
            FROM ar_invoices WHERE id = ? AND ledger_id = ?
              AND invoice_type = ? AND posting_status = 'PENDING'
          `).get(Number(payload.invoiceId), Number(_evt.ledger_id || 1), String(payload.invoiceType));
          if (adjustment && Number(adjustment.sourceInvoiceId) === Number(payload.relatedInvoiceId)) {
            const postedAdjustment = db.prepare(`
              UPDATE ar_invoices SET posting_status = 'POSTED', status = 'PAID', balance_cents = 0,
                gl_event_id = ?, journal_entry_id = ?
              WHERE id = ? AND ledger_id = ? AND invoice_type = ? AND posting_status = 'PENDING'
            `).run(Number(body.eventId || 0), Number(body.journalEntryId || 0),
              Number(payload.invoiceId), Number(_evt.ledger_id || 1), String(payload.invoiceType));
            if (Number(postedAdjustment.changes) === 1) {
              db.prepare(`
                UPDATE ar_invoices SET balance_cents = balance_cents + ?,
                  status = CASE WHEN balance_cents + ? >= total_cents THEN 'OPEN' ELSE 'PARTIAL' END
                WHERE id = ? AND ledger_id = ? AND invoice_type = 'INVOICE'
              `).run(Number(adjustment.amountCents), Number(adjustment.amountCents),
                Number(adjustment.sourceInvoiceId), Number(_evt.ledger_id || 1));
            }
          }
        } else if (payload?.invoiceId && payload.invoiceType === 'CREDIT_MEMO') {
          // The outbox row may have been selected by more than one dispatcher
          // before either request received the Books acknowledgement. Books
          // deduplicates the journal, but this callback must also be idempotent:
          // only the dispatcher that transitions the memo to POSTED may reduce
          // the original invoice balance.
          const postedMemo = db.prepare(`
            UPDATE ar_invoices SET posting_status = 'POSTED', status = 'PAID',
              balance_cents = 0, gl_event_id = ?, journal_entry_id = ?
            WHERE id = ? AND ledger_id = ? AND invoice_type = 'CREDIT_MEMO'
              AND posting_status <> 'POSTED'
          `).run(Number(body.eventId || 0), Number(body.journalEntryId || 0),
            Number(payload.invoiceId), Number(_evt.ledger_id || 1));
          if (Number(postedMemo.changes) === 1) {
            db.prepare(`
              UPDATE ar_invoices
              SET balance_cents = MAX(0, balance_cents - ?),
                  status = CASE WHEN balance_cents - ? <= 0 THEN 'PAID' ELSE 'PARTIAL' END
              WHERE id = ? AND ledger_id = ?
            `).run(Number(payload.amountCents || 0), Number(payload.amountCents || 0),
              Number(payload.originalInvoiceId), Number(_evt.ledger_id || 1));
          }
        } else if (payload?.invoiceId) {
          db.prepare(`
            UPDATE ar_invoices
            SET posting_status = 'POSTED',
                status = CASE
                  WHEN balance_cents <= 0 THEN 'PAID'
                  WHEN balance_cents < total_cents THEN 'PARTIAL'
                  ELSE 'OPEN'
                END,
                gl_event_id = ?, journal_entry_id = ?
            WHERE id = ? AND ledger_id = ? AND posting_status <> 'POSTED'
          `).run(Number(body.eventId || 0), Number(body.journalEntryId || 0),
            Number(payload.invoiceId), Number(_evt.ledger_id || 1));
        }
      },
    });
  }

  function close() {
    try { db.close(); } catch { /* already closed */ }
  }

  return {
    createCustomer,
    listCustomers,
    getCustomer,
    getCreditExposure,
    listOperationalAudit,
    listCreditLimitPolicies,
    getEffectiveCreditLimitPolicy,
    createCreditLimitPolicy,
    closeCreditLimitPolicy,
    listCreditLimitExceptionRequests,
    getCreditLimitExceptionRequest,
    decideCreditLimitException,
    executeApprovedCreditLimitException,
    setCreditHold,
    createInvoice,
    prepareCreditLimitException,
    createCreditMemo,
    createDebitMemo,
    listAdjustments,
    getAdjustment,
    createLateFee,
    listLateFeePolicies,
    createLateFeePolicy,
    approveAdjustment,
    rejectAdjustment,
    getCreditMemoSource,
    getAdjustmentSource,
    listPendingApprovals,
    approveCreditMemo,
    rejectCreditMemo,
    listInvoices,
    listReceipts,
    getAging,
    recordReceipt,
    applyReceipt,
    reverseReceiptApplication,
    reverseReceipt,
    ingestProjectBillingRequest,
    getReceivablesMetrics,
    createDunningSchedule,
    listDunningSchedules,
    runDunningSchedules,
    listCommunications,
    recordCommunicationDelivery,
    createDisputeCommunication,
    generateCustomerStatement,
    getCustomerStatement,
    listCustomerStatements,
    createDispute,
    getDispute,
    listDisputes,
    resolveDispute,
    recordCollectionActivity,
    createPaymentPlan,
    approvePaymentPlan,
    listPaymentPlans,
    getPaymentPlan,
    recordPaymentPlanInstallment,
    adjustPaymentPlan,
    createWriteOff,
    approveWriteOff,
    rejectWriteOff,
    createBadDebtProvision,
    getControlBalances,
    dispatchReceivablesOutbox,
    close,
  };
}
