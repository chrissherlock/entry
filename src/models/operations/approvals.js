/**
 * Enterprise control settings, segregation-of-duties (SoD) conflict checks,
 * and four-eyes approval request submission, approval, and rejection
 * workflows across accounting entities.
 */

import { utcNowIso, runInTransaction } from '../../../packages/shared-runtime/index.js';
import { normalizeUtcTimestamp } from '../ledger/db.js';
import { LedgerError } from '../ledger/ledger.js';
import { parseNonNegativeCents, parseNonNegativeDecimalToCents } from '../ledger/accounting-helpers.js';
import { actorHasPermission } from '../auth/permissions.js';

export const APPROVAL_ENTITY_TYPES = [
  'journal_entry',
  'purchase_order',
  'bill_payment',
  'credit_memo',
];

export function detectSodWarnings(permissions = []) {
  const set = new Set(permissions || []);
  const warnings = [];
  if (set.has('cash.receive') && set.has('bank.reconcile')) {
    warnings.push(
      'Segregation of Duties conflict: combining "cash.receive" with "bank.reconcile" allows concealing cash skimming.'
    );
  }
  if (set.has('journal.create') && set.has('journal.approve') && !set.has('settings.system')) {
    warnings.push(
      'Note: users with both "journal.create" and "journal.approve" still cannot approve their own entries (enforced by 4-eyes check).'
    );
  }
  return warnings;
}

export function createApprovals(db, ledger, payables = null, receivables = null) {
  function resolveActiveLedger(ledgerId) {
    return ledger.resolveLedger(ledgerId);
  }

  function getControlsConfig(ledgerId = null) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const row = db
      .prepare(`
        SELECT
          approval_enabled AS approvalEnabled,
          approval_threshold_cents AS approvalThresholdCents,
          enable_inventory AS enableInventory,
          enable_payroll AS enablePayroll
        FROM ledgers
        WHERE id = ?
      `)
      .get(activeLedger.id);

    const pendingCount = Number(
      db
        .prepare(
          "SELECT COUNT(*) AS c FROM approval_requests WHERE ledger_id = ? AND status = 'pending_approval'"
        )
        .get(activeLedger.id).c
    );

    return {
      ledgerId: activeLedger.id,
      approvalEnabled: Boolean(row?.approvalEnabled),
      approvalThresholdCents: Number(row?.approvalThresholdCents || 0),
      enableInventory: Boolean(row?.enableInventory),
      enablePayroll: Boolean(row?.enablePayroll),
      pendingApprovalsCount: pendingCount,
    };
  }

  function updateControlsConfig(
    ledgerId = null,
    { approvalEnabled, approvalThreshold, approvalThresholdCents, enableInventory, enablePayroll } = {},
    actor = null
  ) {
    if (
      actor &&
      !actorHasPermission(actor, 'period.lock') &&
      !actorHasPermission(actor, 'settings.system')
    ) {
      throw new LedgerError(
        'Permission "period.lock" or "settings.system" is required to update enterprise controls.',
        403
      );
    }

    const current = getControlsConfig(ledgerId);
    const nextApprovalEnabled =
      approvalEnabled !== undefined ? Boolean(approvalEnabled) : current.approvalEnabled;
    const nextThreshold =
      approvalThresholdCents !== undefined
        ? parseNonNegativeCents(approvalThresholdCents, 'Approval threshold')
        : approvalThreshold !== undefined
        ? parseNonNegativeDecimalToCents(approvalThreshold, 'Approval threshold')
        : current.approvalThresholdCents;
    const nextInv = enableInventory !== undefined ? Boolean(enableInventory) : current.enableInventory;
    const nextPay = enablePayroll !== undefined ? Boolean(enablePayroll) : current.enablePayroll;

    if (
      actor &&
      (nextInv !== current.enableInventory || nextPay !== current.enablePayroll) &&
      !actorHasPermission(actor, 'settings.system')
    ) {
      throw new LedgerError(
        'Permission "settings.system" is required to enable or disable Inventory and Payroll modules.',
        403
      );
    }

    db.prepare(`
      UPDATE ledgers
      SET approval_enabled = ?,
          approval_threshold_cents = ?,
          enable_inventory = ?,
          enable_payroll = ?
      WHERE id = ?
    `).run(
      nextApprovalEnabled ? 1 : 0,
      nextThreshold,
      nextInv ? 1 : 0,
      nextPay ? 1 : 0,
      current.ledgerId
    );

    return getControlsConfig(current.ledgerId);
  }

  function mapApprovalRow(r) {
    return {
      id: Number(r.id),
      ledgerId: Number(r.ledgerId),
      entityType: r.entityType,
      entityId: r.entityId ? Number(r.entityId) : null,
      amountCents: Number(r.amountCents),
      summary: r.summary,
      payload: JSON.parse(r.payloadJson || '{}'),
      status: r.status,
      createdByUserId: r.createdByUserId ? Number(r.createdByUserId) : null,
      createdByUsername: r.createdByUsername || '',
      approvedByUserId: r.approvedByUserId ? Number(r.approvedByUserId) : null,
      approvedByUsername: r.approvedByUsername || '',
      approvedAt: r.approvedAt ? normalizeUtcTimestamp(r.approvedAt) : null,
      rejectionReason: r.rejectionReason || '',
      createdAt: normalizeUtcTimestamp(r.createdAt),
    };
  }

  function listApprovalRequests(ledgerId = null, { status = null } = {}) {
    const activeLedger = resolveActiveLedger(ledgerId);
    const params = [activeLedger.id];
    let where = 'WHERE ledger_id = ?';
    if (status) {
      where += ' AND status = ?';
      params.push(status);
    }
    const rows = db
      .prepare(`
        SELECT
          id, ledger_id AS ledgerId, entity_type AS entityType, entity_id AS entityId,
          amount_cents AS amountCents, summary, payload_json AS payloadJson, status,
          created_by_user_id AS createdByUserId, created_by_username AS createdByUsername,
          approved_by_user_id AS approvedByUserId, approved_by_username AS approvedByUsername,
          approved_at AS approvedAt, rejection_reason AS rejectionReason, created_at AS createdAt
        FROM approval_requests
        ${where}
        ORDER BY
          CASE status WHEN 'pending_approval' THEN 1 WHEN 'draft' THEN 2 WHEN 'posted' THEN 3 ELSE 4 END ASC,
          id DESC
      `)
      .all(...params);
    return rows.map(mapApprovalRow);
  }

  function submitApprovalRequest(
    { entityType = 'journal_entry', amountCents = 0, summary = '', payload = {} } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'journal.create')) {
      throw new LedgerError('Permission "journal.create" is required to submit for approval.', 403);
    }
    const activeLedger = resolveActiveLedger(ledgerId);
    const cleanType = String(entityType || 'journal_entry').trim();
    if (!APPROVAL_ENTITY_TYPES.includes(cleanType)) {
      throw new LedgerError(
        `Entity type must be one of: ${APPROVAL_ENTITY_TYPES.join(', ')}.`,
        400
      );
    }

    const cleanSummary = String(summary || payload?.description || '').trim().slice(0, 200);
    if (!cleanSummary) {
      throw new LedgerError('Approval request summary / description is required.', 400);
    }

    const resolvedAmt = parseNonNegativeCents(amountCents, 'Amount');
    const payloadAmountCents = computePayloadAmountCents(cleanType, payload);
    if (payloadAmountCents !== resolvedAmt) {
      throw new LedgerError(
        `Approval amountCents (${resolvedAmt}) does not match the submitted payload total (${payloadAmountCents}).`,
        422,
        'APPROVAL_AMOUNT_MISMATCH'
      );
    }

    const info = db
      .prepare(`
        INSERT INTO approval_requests (
          ledger_id, entity_type, amount_cents, summary, payload_json, status,
          created_by_user_id, created_by_username, created_at
        ) VALUES (?, ?, ?, ?, ?, 'pending_approval', ?, ?, ?)
      `)
      .run(
        activeLedger.id,
        cleanType,
        resolvedAmt,
        cleanSummary,
        JSON.stringify(payload || {}),
        actor?.id ? Number(actor.id) : null,
        actor?.username || 'system',
        utcNowIso()
      );

    return listApprovalRequests(activeLedger.id).find((r) => r.id === Number(info.lastInsertRowid));
  }

  function computePayloadAmountCents(entityType, payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new LedgerError('Approval payload must be an object.', 422, 'APPROVAL_PAYLOAD_INVALID');
    }
    if (entityType === 'journal_entry') {
      if (!Array.isArray(payload.lines) || payload.lines.length === 0) {
        throw new LedgerError('Approval journal payload requires lines.', 422, 'APPROVAL_PAYLOAD_INVALID');
      }
      let debitTotal = 0;
      let creditTotal = 0;
      for (const [index, line] of payload.lines.entries()) {
        const debit = parseNonNegativeDecimalToCents(line?.debit ?? 0, `Approval line ${index + 1} debit`);
        const credit = parseNonNegativeDecimalToCents(line?.credit ?? 0, `Approval line ${index + 1} credit`);
        debitTotal += debit;
        creditTotal += credit;
      }
      if (debitTotal !== creditTotal) {
        throw new LedgerError('Approval journal payload lines are not balanced.', 422, 'APPROVAL_PAYLOAD_UNBALANCED');
      }
      return debitTotal;
    }
    if (entityType === 'purchase_order') {
      if (!Array.isArray(payload.lines) || payload.lines.length === 0) {
        throw new LedgerError('Approval purchase order payload requires lines.', 422, 'APPROVAL_PAYLOAD_INVALID');
      }
      let total = 0;
      for (const [index, line] of payload.lines.entries()) {
        const amount = line?.amountCents !== undefined
          ? parseNonNegativeCents(line.amountCents, `Approval line ${index + 1} amount`)
          : parseNonNegativeDecimalToCents(line?.amount ?? 0, `Approval line ${index + 1} amount`);
        total += amount;
      }
      return total;
    }
    if (entityType === 'bill_payment') {
      if (!Array.isArray(payload.allocations) || payload.allocations.length === 0) {
        throw new LedgerError('Approval payment payload requires allocations.', 422, 'APPROVAL_PAYLOAD_INVALID');
      }
      let total = 0;
      for (const [index, alloc] of payload.allocations.entries()) {
        const amount = alloc?.amountCents !== undefined
          ? parseNonNegativeCents(alloc.amountCents, `Approval allocation ${index + 1} amount`)
          : parseNonNegativeDecimalToCents(alloc?.amount ?? 0, `Approval allocation ${index + 1} amount`);
        total += amount;
      }
      return total;
    }
    if (entityType === 'credit_memo') {
      if (payload.amountCents !== undefined) {
        return parseNonNegativeCents(payload.amountCents, 'Approval credit memo amount');
      }
      if (payload.amount !== undefined) {
        return parseNonNegativeDecimalToCents(payload.amount, 'Approval credit memo amount');
      }
      throw new LedgerError('Approval credit memo payload requires an amount.', 422, 'APPROVAL_PAYLOAD_INVALID');
    }
    throw new LedgerError(`Unsupported approval entity type "${entityType}".`, 422, 'APPROVAL_ENTITY_TYPE_INVALID');
  }

  function assertCanApprove(req, actor) {
    const requiredPerm =
      req.entityType === 'purchase_order' || req.entityType === 'bill_payment'
        ? 'ap.approve'
        : 'journal.approve';

    if (actor && !actorHasPermission(actor, requiredPerm)) {
      throw new LedgerError(
        `Permission "${requiredPerm}" is required to approve or reject this ${req.entityType.replace('_', ' ')}.`,
        403
      );
    }

    const creatorId = req.createdByUserId === null || req.createdByUserId === undefined ? null : Number(req.createdByUserId);
    const actorId = actor?.id === null || actor?.id === undefined ? null : Number(actor.id);
    const creatorName = String(req.createdByUsername || '').trim().toLowerCase();
    const actorName = String(actor?.username || '').trim().toLowerCase();

    if (actorId === null && !actorName) {
      throw new LedgerError(
        '4-Eyes Control violation: a named approver identity is required.',
        403,
        'APPROVER_IDENTITY_REQUIRED'
      );
    }
    if (creatorId === null && !creatorName) {
      throw new LedgerError(
        '4-Eyes Control violation: the original creator identity is missing.',
        403,
        'CREATOR_IDENTITY_REQUIRED'
      );
    }
    if (creatorId !== null && actorId !== null && creatorId === actorId) {
      throw new LedgerError(
        '4-Eyes Control violation: the user who submitted this item cannot approve it. A second authorized user must review and approve.',
        403,
        'SOD_SELF_APPROVAL_FORBIDDEN'
      );
    }
    if (creatorName && actorName && creatorName === actorName) {
      throw new LedgerError(
        '4-Eyes Control violation: the principal that submitted this item cannot approve it. A second authorized user must review and approve.',
        403,
        'SOD_SELF_APPROVAL_FORBIDDEN'
      );
    }
  }

  function getApprovalRequestById(requestId, ledgerId) {
    const row = db
      .prepare(`
        SELECT
          id, ledger_id AS ledgerId, entity_type AS entityType, entity_id AS entityId,
          amount_cents AS amountCents, summary, payload_json AS payloadJson, status,
          created_by_user_id AS createdByUserId, created_by_username AS createdByUsername,
          approved_by_user_id AS approvedByUserId, approved_by_username AS approvedByUsername,
          approved_at AS approvedAt, rejection_reason AS rejectionReason, created_at AS createdAt
        FROM approval_requests
        WHERE id = ? AND ledger_id = ?
      `)
      .get(Number(requestId), Number(ledgerId));
    return row ? mapApprovalRow(row) : null;
  }

  function approveRequest(requestId, ledgerId = null, actor = null) {
    const activeLedger = resolveActiveLedger(ledgerId);

    return runInTransaction(db, () => {
      const req = getApprovalRequestById(requestId, activeLedger.id);
      if (!req) throw new LedgerError('Approval request not found.', 404);
      if (req.status !== 'pending_approval' && req.status !== 'draft') {
        throw new LedgerError(`Approval request is already "${req.status}".`, 409);
      }

      assertCanApprove(req, actor);
      const payloadAmountCents = computePayloadAmountCents(req.entityType, req.payload);
      if (payloadAmountCents !== req.amountCents) {
        throw new LedgerError(
          `Approval request amountCents (${req.amountCents}) does not match the stored payload total (${payloadAmountCents}).`,
          422,
          'APPROVAL_AMOUNT_MISMATCH'
        );
      }
      if (req.entityType === 'purchase_order' && !payables) {
        throw new LedgerError('Payables subledger is unavailable for purchase-order approval.', 503, 'APPROVAL_SUBLEDGER_UNAVAILABLE');
      }
      if (req.entityType === 'bill_payment' && !payables) {
        throw new LedgerError('Payables subledger is unavailable for bill-payment approval.', 503, 'APPROVAL_SUBLEDGER_UNAVAILABLE');
      }
      if (req.entityType === 'credit_memo' && !receivables) {
        throw new LedgerError('Receivables subledger is unavailable for credit-memo approval.', 503, 'APPROVAL_SUBLEDGER_UNAVAILABLE');
      }

      const nowIso = utcNowIso();
      // Atomic conditional claim inside BEGIN IMMEDIATE prevents double-posting under concurrency
      const claim = db.prepare(`
        UPDATE approval_requests
        SET status = 'posted',
            approved_by_user_id = ?,
            approved_by_username = ?,
            approved_at = ?
        WHERE id = ? AND ledger_id = ? AND status IN ('pending_approval', 'draft')
      `).run(
        actor?.id ? Number(actor.id) : null,
        actor?.username || 'system',
        nowIso,
        req.id,
        activeLedger.id
      );
      if (Number(claim.changes || 0) !== 1) {
        const latest = getApprovalRequestById(req.id, activeLedger.id);
        throw new LedgerError(
          `Approval request is already "${latest?.status || 'processed'}".`,
          409
        );
      }

      let postedEntityId = null;
      let postedEntry = null;

      if (req.entityType === 'journal_entry') {
        postedEntry = ledger.createJournalEntry(req.payload, activeLedger.id, actor);
        postedEntityId = postedEntry.id;
        db.prepare(`
          UPDATE journal_entries
          SET approval_status = 'posted',
              approved_by_user_id = ?,
              approved_by_username = ?,
              approved_at = ?,
              created_by_user_id = COALESCE(?, created_by_user_id),
              created_by_username = CASE WHEN ? != '' THEN ? ELSE created_by_username END
          WHERE id = ?
        `).run(
          actor?.id ? Number(actor.id) : null,
          actor?.username || 'system',
          nowIso,
          req.createdByUserId,
          req.createdByUsername,
          req.createdByUsername,
          postedEntry.id
        );
      } else if (req.entityType === 'purchase_order' && payables) {
        const po = payables.createPurchaseOrder(req.payload, activeLedger.id, actor);
        postedEntityId = po.id;
        db.prepare(`
          UPDATE purchase_orders
          SET approval_status = 'posted', approved_by_user_id = ?, approved_by_username = ?, approved_at = ?
          WHERE id = ?
        `).run(actor?.id ? Number(actor.id) : null, actor?.username || 'system', nowIso, po.id);
      } else if (req.entityType === 'bill_payment' && payables) {
        const res = payables.payBills(req.payload, activeLedger.id, actor);
        postedEntityId = res.payment.id;
        postedEntry = res.journalEntry;
        db.prepare(`
          UPDATE bill_payments
          SET approval_status = 'posted', approved_by_user_id = ?, approved_by_username = ?, approved_at = ?
          WHERE id = ?
        `).run(
          actor?.id ? Number(actor.id) : null,
          actor?.username || 'system',
          nowIso,
          res.payment.id
        );
      } else if (req.entityType === 'credit_memo' && receivables) {
        const res = receivables.createCreditMemo(req.payload, activeLedger.id, actor);
        postedEntityId = res.creditMemo.id;
        postedEntry = res.journalEntry;
        db.prepare(`
          UPDATE credit_memos
          SET approval_status = 'posted', approved_by_user_id = ?, approved_by_username = ?, approved_at = ?
          WHERE id = ?
        `).run(
          actor?.id ? Number(actor.id) : null,
          actor?.username || 'system',
          nowIso,
          res.creditMemo.id
        );
      }

      if (postedEntityId !== null) {
        db.prepare(
          'UPDATE approval_requests SET entity_id = ? WHERE id = ? AND ledger_id = ?'
        ).run(postedEntityId, req.id, activeLedger.id);
      }

      return {
        request: getApprovalRequestById(req.id, activeLedger.id),
        postedEntry,
      };
    });
  }

  function rejectRequest(requestId, { reason = '' } = {}, ledgerId = null, actor = null) {
    const activeLedger = resolveActiveLedger(ledgerId);

    return runInTransaction(db, () => {
      const req = getApprovalRequestById(requestId, activeLedger.id);
      if (!req) throw new LedgerError('Approval request not found.', 404);
      if (req.status !== 'pending_approval' && req.status !== 'draft') {
        throw new LedgerError(`Approval request is already "${req.status}".`, 409);
      }

      assertCanApprove(req, actor);

      const updateInfo = db.prepare(`
        UPDATE approval_requests
        SET status = 'rejected',
            approved_by_user_id = ?,
            approved_by_username = ?,
            approved_at = ?,
            rejection_reason = ?
        WHERE id = ? AND ledger_id = ? AND status IN ('pending_approval', 'draft')
      `).run(
        actor?.id ? Number(actor.id) : null,
        actor?.username || 'system',
        utcNowIso(),
        String(reason || '').trim().slice(0, 300),
        req.id,
        activeLedger.id
      );

      if (Number(updateInfo.changes || 0) !== 1) {
        const latest = getApprovalRequestById(req.id, activeLedger.id);
        throw new LedgerError(
          `Approval request is already "${latest?.status || 'processed'}".`,
          409
        );
      }

      return {
        request: getApprovalRequestById(req.id, activeLedger.id),
      };
    });
  }

  return {
    getControlsConfig,
    updateControlsConfig,
    listApprovalRequests,
    submitApprovalRequest,
    approveRequest,
    rejectRequest,
  };
}
