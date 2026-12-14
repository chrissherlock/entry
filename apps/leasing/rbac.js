/**
 * Role-Based Access Control (RBAC) & Segregation of Duties (SoD) Engine for
 * `erp.leasing` (Section 4 of the Entry Leasing Module Implementation Plan).
 */

export const LEASING_ROLES = Object.freeze([
  'LEASING_ADMIN',
  'LEASING_ORIGINATOR',
  'CREDIT_UNDERWRITER',
  'CREDIT_COMMITTEE_APPROVER',
  'LEASE_ADMINISTRATOR',
  'LEASE_ACCOUNTANT',
  'COLLECTIONS_SPECIALIST',
  'NOVATED_PACKAGING_ADMIN',
  'LEASING_AUDITOR',
  'LEASING_VIEWER',
  'BOOK_OWNER',
]);

export class LeasingRbacError extends Error {
  constructor(message, code = 'LEASING_RBAC_DENIED', status = 403) {
    super(message);
    this.name = 'LeasingRbacError';
    this.code = code;
    this.status = status;
  }
}

export function createLeasingRbac(db) {
  function assignRole({
    bookId = 'default',
    userId,
    roleKey,
    approvalLimitCents = 0,
    grantedBy = 'system',
  }) {
    const cleanRole = String(roleKey || '').trim().toUpperCase();
    if (!LEASING_ROLES.includes(cleanRole)) {
      throw new LeasingRbacError(`Unknown leasing role "${roleKey}".`, 'INVALID_ROLE', 400);
    }
    const uid = String(userId || '').trim();
    if (!uid) throw new LeasingRbacError('userId is required.', 'INVALID_USER', 400);

    // SoD Guardrail #4: LEASING_AUDITOR cannot hold operational write roles simultaneously
    const existingRoles = getUserRoles(uid, bookId).map((r) => r.roleKey);
    const operationalWriteRoles = new Set(['LEASING_ORIGINATOR', 'LEASE_ADMINISTRATOR']);
    if (cleanRole === 'LEASING_AUDITOR' && existingRoles.some((r) => operationalWriteRoles.has(r))) {
      throw new LeasingRbacError(
        'Segregation of Duties violation: LEASING_AUDITOR cannot also hold LEASING_ORIGINATOR or LEASE_ADMINISTRATOR.',
        'SOD_AUDITOR_CONFLICT',
        409
      );
    }
    if (operationalWriteRoles.has(cleanRole) && existingRoles.includes('LEASING_AUDITOR')) {
      throw new LeasingRbacError(
        'Segregation of Duties violation: an independent LEASING_AUDITOR cannot be granted operational write roles.',
        'SOD_AUDITOR_CONFLICT',
        409
      );
    }

    const info = db
      .prepare(
        `INSERT INTO lease_role_assignments (book_id, user_id, role_key, approval_limit_cents, granted_by)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(String(bookId || 'default'), uid, cleanRole, Math.max(0, Math.round(Number(approvalLimitCents || 0))), String(grantedBy || 'system'));

    return db
      .prepare(
        `SELECT id, book_id AS bookId, user_id AS userId, role_key AS roleKey,
                approval_limit_cents AS approvalLimitCents, granted_by AS grantedBy, granted_at AS grantedAt
         FROM lease_role_assignments WHERE id = ?`
      )
      .get(Number(info.lastInsertRowid));
  }

  function getUserRoles(userId, bookId = 'default') {
    const uid = String(userId || '').trim();
    if (!uid) return [];
    return db
      .prepare(
        `SELECT id, book_id AS bookId, user_id AS userId, role_key AS roleKey,
                approval_limit_cents AS approvalLimitCents, granted_by AS grantedBy, granted_at AS grantedAt
         FROM lease_role_assignments
         WHERE user_id = ? AND book_id = ? AND revoked_at IS NULL`
      )
      .all(uid, String(bookId || 'default'));
  }

  function recordApprovalLog({
    aggregateType,
    aggregateId,
    action,
    actorUserId,
    actorRole,
    approvalAmountCents = 0,
    decision = 'APPROVED',
    reason = '',
  }) {
    const info = db
      .prepare(
        `INSERT INTO lease_approval_logs (
           aggregate_type, aggregate_id, action, actor_user_id, actor_role,
           approval_amount_cents, decision, reason
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        String(aggregateType),
        String(aggregateId),
        String(action),
        String(actorUserId || 'system'),
        String(actorRole || 'BOOK_OWNER'),
        Math.round(Number(approvalAmountCents || 0)),
        String(decision),
        String(reason || '')
      );
    return db.prepare('SELECT * FROM lease_approval_logs WHERE id = ?').get(Number(info.lastInsertRowid));
  }

  function listApprovalLogs(limit = 100) {
    const lim = Math.max(1, Math.min(500, Number(limit) || 100));
    return db
      .prepare('SELECT * FROM lease_approval_logs ORDER BY id DESC LIMIT ?')
      .all(lim);
  }

  /**
   * Authorizes an action for a user against a contract/book with full SoD checks.
   * If no explicit lease_role_assignments exist for a book, defaults to BOOK_OWNER
   * compatibility for single-user / legacy callers.
   */
  function assertAuthorized({
    userId,
    bookId = 'default',
    allowedRoles = [],
    contract = null,
    action = '',
    amountCents = 0,
    governanceMode = null,
  }) {
    const uid = String(userId || 'system');
    const allBookRolesCount = Number(
      db
        .prepare('SELECT COUNT(*) AS c FROM lease_role_assignments WHERE book_id = ? AND revoked_at IS NULL')
        .get(String(bookId || 'default')).c
    );

    // Legacy / single-user personal book compatibility ONLY when not in ENTERPRISE_SOD mode (#75)
    if (allBookRolesCount === 0) {
      if (String(governanceMode || '').toUpperCase() === 'ENTERPRISE_SOD') {
        throw new LeasingRbacError(
          `User "${uid}" has no assigned leasing role in ENTERPRISE_SOD book "${bookId}".`,
          'LEASING_ROLE_REQUIRED',
          403
        );
      }
      return { roleKey: 'BOOK_OWNER', bypassedSoD: true };
    }

    const userRoles = getUserRoles(uid, bookId);
    const roleKeys = userRoles.map((r) => r.roleKey);

    if (roleKeys.length === 0) {
      throw new LeasingRbacError(
        `User "${uid}" has no assigned leasing role in book "${bookId}".`,
        'LEASING_ROLE_REQUIRED',
        403
      );
    }

    // BOOK_OWNER bypasses multi-user SoD for single-user personal books while keeping audit trail
    if (roleKeys.includes('BOOK_OWNER')) {
      return { roleKey: 'BOOK_OWNER', bypassedSoD: true };
    }

    // Strictly enforce read-only LEASING_AUDITOR on operational mutations
    if (
      roleKeys.includes('LEASING_AUDITOR') &&
      !allowedRoles.includes('LEASING_AUDITOR')
    ) {
      throw new LeasingRbacError(
        'LEASING_AUDITOR is strictly read-only on operational lease tables.',
        'AUDITOR_READ_ONLY',
        403
      );
    }

    // NOVATED_PACKAGING_ADMIN is scoped strictly to arrangement_type = 'NOVATED'
    const matched = userRoles.filter((r) => allowedRoles.includes(r.roleKey));
    if (matched.length === 0) {
      throw new LeasingRbacError(
        `Action "${action}" requires one of [${allowedRoles.join(', ')}].`,
        'LEASING_RBAC_DENIED',
        403
      );
    }

    const effective = matched[0];
    if (
      effective.roleKey === 'NOVATED_PACKAGING_ADMIN' &&
      matched.every((r) => r.roleKey === 'NOVATED_PACKAGING_ADMIN') &&
      contract &&
      String(contract.arrangementType || contract.arrangement_type || 'STANDARD').toUpperCase() !== 'NOVATED'
    ) {
      throw new LeasingRbacError(
        'NOVATED_PACKAGING_ADMIN is strictly scoped to NOVATED lease arrangements and cannot access non-novated commercial leases.',
        'NOVATED_SCOPE_VIOLATION',
        403
      );
    }

    // SoD Guardrail #1: Origination vs Credit Approval
    if (action === 'CREDIT_APPROVE' && contract) {
      const creator = String(contract.createdBy || contract.created_by || '');
      if (creator && creator === uid) {
        throw new LeasingRbacError(
          'Segregation of Duties violation: the originator who drafted this contract cannot self-approve its credit package.',
          'SOD_SELF_APPROVAL_BLOCKED',
          403
        );
      }
      // SoD Guardrail #2: Tiered Dollar Authority
      const maxLimit = Math.max(...matched.map((r) => Number(r.approvalLimitCents || 0)));
      if (maxLimit > 0 && Number(amountCents || 0) > maxLimit) {
        throw new LeasingRbacError(
          `Requested amount ($${(Number(amountCents) / 100).toFixed(2)}) exceeds approver dollar authority limit ($${(maxLimit / 100).toFixed(2)}).`,
          'APPROVAL_LIMIT_EXCEEDED',
          403
        );
      }
    }

    return { roleKey: effective.roleKey, bypassedSoD: false, approvalLimitCents: effective.approvalLimitCents };
  }

  return {
    assignRole,
    getUserRoles,
    recordApprovalLog,
    listApprovalLogs,
    assertAuthorized,
  };
}
