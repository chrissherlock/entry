/**
 * Governed Admin-Duty Control-Account Role Assignment Mutations (#611).
 *
 * Single authoritative write boundary for `control_account_role_assignments`.
 * Delegates all role/account/ledger/owner/scope/cardinality validation to #610
 * (`createControlAccountRoleRegistry`), enforces Admin Duty + independent SoD
 * reconciliation attestation on non-zero-balance changes, preserves immutable
 * effective-dated history (`SUPERSEDED` / `DEACTIVATED`), and commits a
 * `CONTROL_ACCOUNT_ROLE_ASSIGNMENT` audit intent atomically via #605
 * (`recordGovernanceAuditIntentInTransaction`).
 */

import crypto from 'node:crypto';
import { runInTransaction, utcNowIso } from '../../../packages/shared-runtime/index.js';
import {
  ControlAccountRoleError,
  createControlAccountRoleRegistry,
} from './control-account-role-registry.js';
import {
  buildGovernanceAuditEnvelope,
  recordGovernanceAuditIntentInTransaction,
} from './governance-audit-outbox.js';
import { GOVERNANCE_AUDIT_TARGET_KINDS } from '../shared/governance-audit-contract.js';

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function isAdminDutyActor(actor, activeDuty, erpStore = null) {
  if (!actor || typeof actor !== 'object' || !String(actor.username || '').trim()) {
    return false;
  }
  const normalizedDuty = String(activeDuty || '').trim().toLowerCase();
  if (normalizedDuty !== 'admin') return false;
  const role = String(actor.role || '').trim().toLowerCase();
  if (role === 'admin' || role === 'owner' || actor.isErpAdmin === true || actor.isBooksAdmin === true) {
    return true;
  }
  if (erpStore && typeof erpStore.getUserById === 'function' && Number(actor.id) > 0) {
    const erpUser = erpStore.getUserById(Number(actor.id));
    if (erpUser && (erpUser.isErpAdmin || erpUser.role === 'admin')) return true;
  }
  return false;
}

function recordRejectedAttemptSafely({ onRejectedAttempt, erpStore, actor, operation, ledgerId, roleId, reason, error }) {
  try {
    if (typeof onRejectedAttempt === 'function') {
      onRejectedAttempt({ operation, ledgerId, roleId, actor, reason, code: error?.code || 'REJECTED', error: error?.message });
    } else if (erpStore && typeof erpStore.recordErpAudit === 'function') {
      erpStore.recordErpAudit(
        actor || 'anonymous',
        'books.control_account.role_assignment_rejected',
        'control_account_role',
        String(roleId || 'unknown'),
        { operation, ledgerId, reason: reason || '', code: error?.code || 'REJECTED', error: String(error?.message || error) }
      );
    }
  } catch {
    // Security-audit logging failure must NEVER promote a rejected mutation to success.
  }
}

function getAccountNetBalanceCents(db, accountId) {
  const row = db
    .prepare(
      'SELECT COALESCE(SUM(debit_cents), 0) AS debits, COALESCE(SUM(credit_cents), 0) AS credits FROM journal_lines WHERE account_id = ?'
    )
    .get(Number(accountId));
  return Number(row?.debits || 0) - Number(row?.credits || 0);
}

function assertNonZeroBalanceAttestation({ db, accountId, actor, confirmNonZeroBalance, reconciliationAttestation }) {
  const netBalanceCents = getAccountNetBalanceCents(db, accountId);
  if (netBalanceCents === 0) return;

  if (!confirmNonZeroBalance || !reconciliationAttestation || typeof reconciliationAttestation !== 'object') {
    throw new ControlAccountRoleError(
      `Account ${accountId} has a non-zero posted balance (${netBalanceCents} cents). Explicit confirmNonZeroBalance and independent reconciliationAttestation are required.`,
      409,
      'NON_ZERO_BALANCE_ATTESTATION_REQUIRED',
      { accountId: Number(accountId), netBalanceCents }
    );
  }
  const attestedBy = String(reconciliationAttestation.attestedBy || '').trim();
  const reference = String(reconciliationAttestation.reference || '').trim();
  if (!attestedBy || !reference) {
    throw new ControlAccountRoleError(
      'reconciliationAttestation requires non-empty attestedBy and reference fields.',
      422,
      'INVALID_RECONCILIATION_ATTESTATION'
    );
  }
  const actorUsername = String(actor?.username || '').trim().toLowerCase();
  if (attestedBy.toLowerCase() === actorUsername) {
    throw new ControlAccountRoleError(
      'Separation of duties violation: actor cannot self-approve reconciliationAttestation.',
      403,
      'SOD_SELF_APPROVAL_FORBIDDEN'
    );
  }
}

function toAssignmentSnapshot(row) {
  return {
    assignmentRef: row.assignmentRef,
    roleId: row.roleId,
    accountId: Number(row.accountId),
    scopeKey: row.scopeKey ?? '',
    ownerModuleKey: row.ownerModuleKey,
    ownerModuleGuid: row.ownerModuleGuid ?? null,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo ?? null,
    status: row.status,
  };
}

export function createControlAccountRoleMutationService(db) {
  if (!db || typeof db.prepare !== 'function') {
    throw new Error('A valid Books SQLite database handle is required.');
  }
  const registry = createControlAccountRoleRegistry(db);

  function assertGovernedAuthority({ actor, activeDuty, reason, erpStore, requireGovernanceAuditAdapter = false }) {
    if (!isAdminDutyActor(actor, activeDuty, erpStore)) {
      throw new ControlAccountRoleError(
        'Admin Duty (activeDuty: "admin" with admin authority) is required to mutate control-account role assignments.',
        403,
        'ADMIN_DUTY_REQUIRED'
      );
    }
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 8) {
      throw new ControlAccountRoleError(
        'A meaningful governance reason (at least 8 characters) is required.',
        422,
        'GOVERNANCE_REASON_REQUIRED'
      );
    }
    if ((requireGovernanceAuditAdapter || erpStore) && typeof erpStore?.receiveBooksGovernanceAuditIntent !== 'function') {
      throw new ControlAccountRoleError(
        'A valid ERP governance audit receiver adapter (receiveBooksGovernanceAuditIntent) is required.',
        500,
        'GOVERNANCE_AUDIT_ADAPTER_REQUIRED'
      );
    }
    return cleanReason;
  }

  function loadAssignmentByRef(assignmentRef) {
    const cleanRef = String(assignmentRef || '').trim();
    if (!cleanRef) return null;
    const row = db.prepare(`
      SELECT
        id, assignment_ref AS assignmentRef, ledger_id AS ledgerId, role_id AS roleId,
        account_id AS accountId, scope_key AS scopeKey, owner_module_key AS ownerModuleKey,
        owner_module_guid AS ownerModuleGuid, effective_from AS effectiveFrom,
        effective_to AS effectiveTo, status, created_at AS createdAt
      FROM control_account_role_assignments
      WHERE assignment_ref = ?
    `).get(cleanRef);
    return row ? { ...row, id: Number(row.id), ledgerId: Number(row.ledgerId), accountId: Number(row.accountId) } : null;
  }

  function assignRole(input = {}) {
    const {
      ledgerId,
      roleId,
      accountId,
      ownerModuleKey,
      ownerModuleGuid = null,
      scopeKey = '',
      effectiveFrom = utcNowIso().slice(0, 10),
      effectiveTo = null,
      actor,
      activeDuty,
      reason,
      accountingScope = null,
      erpStore = null,
      requireGovernanceAuditAdapter = false,
      requestId = null,
      correlationId = null,
      reconciliationAttestation = null,
      confirmNonZeroBalance = false,
      onRejectedAttempt = null,
    } = input;

    try {
      const cleanReason = assertGovernedAuthority({ actor, activeDuty, reason, erpStore, requireGovernanceAuditAdapter });
      if (!ISO_DATE_REGEX.test(String(effectiveFrom || ''))) {
        throw new ControlAccountRoleError('effectiveFrom must be YYYY-MM-DD.', 422, 'INVALID_EFFECTIVE_DATE');
      }
      if (effectiveTo !== null && effectiveTo !== undefined && !ISO_DATE_REGEX.test(String(effectiveTo))) {
        throw new ControlAccountRoleError('effectiveTo must be YYYY-MM-DD or null.', 422, 'INVALID_EFFECTIVE_DATE');
      }

      const validated = registry.validateRoleAssignmentCandidate({
        ledgerId,
        roleId,
        accountId,
        ownerModuleKey,
        ownerModuleGuid,
        scopeKey,
        effectiveFrom,
        effectiveTo,
      });

      assertNonZeroBalanceAttestation({
        db,
        accountId: validated.accountId,
        actor,
        confirmNonZeroBalance,
        reconciliationAttestation,
      });

      return runInTransaction(db, () => {
        const assignmentRef = `cra_${crypto.randomBytes(10).toString('hex')}`;
        const createdAt = utcNowIso();
        db.prepare(`
          INSERT INTO control_account_role_assignments (
            assignment_ref, ledger_id, role_id, account_id, scope_key,
            owner_module_key, owner_module_guid, effective_from, effective_to, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?)
        `).run(
          assignmentRef,
          validated.ledgerId,
          validated.role.roleId,
          validated.accountId,
          validated.scopeKey,
          validated.ownerModuleKey,
          validated.ownerModuleGuid,
          effectiveFrom,
          effectiveTo ?? null,
          createdAt
        );

        const created = loadAssignmentByRef(assignmentRef);
        const envelope = buildGovernanceAuditEnvelope({
          targetKind: GOVERNANCE_AUDIT_TARGET_KINDS.CONTROL_ACCOUNT_ROLE_ASSIGNMENT,
          ledgerId: validated.ledgerId,
          accountId: validated.accountId,
          scope: accountingScope,
          actor,
          activeDuty,
          reason: cleanReason,
          requestId,
          correlationId,
          roleId: validated.role.roleId,
          assignmentRef,
          scopeKey: validated.scopeKey,
          before: null,
          after: toAssignmentSnapshot(created),
        });
        const auditIntent = recordGovernanceAuditIntentInTransaction(db, {
          ledgerId: validated.ledgerId,
          accountId: validated.accountId,
          envelope,
        });
        return { assignment: created, auditIntent };
      });
    } catch (err) {
      recordRejectedAttemptSafely({ onRejectedAttempt, erpStore, actor, operation: 'assignRole', ledgerId, roleId, reason, error: err });
      throw err;
    }
  }

  function replaceRoleAssignment(input = {}) {
    const {
      ledgerId,
      currentAssignmentRef,
      newAccountId,
      ownerModuleKey = null,
      ownerModuleGuid = undefined,
      effectiveFrom = utcNowIso().slice(0, 10),
      effectiveTo = null,
      actor,
      activeDuty,
      reason,
      accountingScope = null,
      erpStore = null,
      requireGovernanceAuditAdapter = false,
      requestId = null,
      correlationId = null,
      reconciliationAttestation = null,
      confirmNonZeroBalance = false,
      onRejectedAttempt = null,
    } = input;

    let trackedRoleId = null;
    try {
      const cleanReason = assertGovernedAuthority({ actor, activeDuty, reason, erpStore, requireGovernanceAuditAdapter });
      if (!ISO_DATE_REGEX.test(String(effectiveFrom || ''))) {
        throw new ControlAccountRoleError('effectiveFrom must be YYYY-MM-DD.', 422, 'INVALID_EFFECTIVE_DATE');
      }

      return runInTransaction(db, () => {
        const current = loadAssignmentByRef(currentAssignmentRef);
        if (!current) {
          throw new ControlAccountRoleError(`Assignment "${currentAssignmentRef}" not found.`, 404, 'ASSIGNMENT_NOT_FOUND');
        }
        trackedRoleId = current.roleId;
        if (Number(current.ledgerId) !== Number(ledgerId)) {
          throw new ControlAccountRoleError('Assignment belongs to a different ledger.', 422, 'CROSS_LEDGER_ASSIGNMENT_FORBIDDEN');
        }
        if (current.status !== 'ACTIVE') {
          throw new ControlAccountRoleError(
            `Assignment "${current.assignmentRef}" is "${current.status}" and cannot be replaced (stale version).`,
            409,
            'STALE_ASSIGNMENT_VERSION'
          );
        }

        // Check non-zero balances on BOTH outgoing and incoming accounts
        assertNonZeroBalanceAttestation({
          db,
          accountId: current.accountId,
          actor,
          confirmNonZeroBalance,
          reconciliationAttestation,
        });
        assertNonZeroBalanceAttestation({
          db,
          accountId: Number(newAccountId),
          actor,
          confirmNonZeroBalance,
          reconciliationAttestation,
        });

        // Mark outgoing row SUPERSEDED (immutable core preserved; never deleted)
        db.prepare(`
          UPDATE control_account_role_assignments
          SET status = 'SUPERSEDED', effective_to = ?
          WHERE id = ? AND status = 'ACTIVE'
        `).run(effectiveFrom, current.id);

        const validated = registry.validateRoleAssignmentCandidate({
          ledgerId: current.ledgerId,
          roleId: current.roleId,
          accountId: newAccountId,
          ownerModuleKey: ownerModuleKey || current.ownerModuleKey,
          ownerModuleGuid: ownerModuleGuid !== undefined ? ownerModuleGuid : current.ownerModuleGuid,
          scopeKey: current.scopeKey,
          effectiveFrom,
          effectiveTo,
        });

        const newAssignmentRef = `cra_${crypto.randomBytes(10).toString('hex')}`;
        const createdAt = utcNowIso();
        db.prepare(`
          INSERT INTO control_account_role_assignments (
            assignment_ref, ledger_id, role_id, account_id, scope_key,
            owner_module_key, owner_module_guid, effective_from, effective_to, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?)
        `).run(
          newAssignmentRef,
          validated.ledgerId,
          validated.role.roleId,
          validated.accountId,
          validated.scopeKey,
          validated.ownerModuleKey,
          validated.ownerModuleGuid,
          effectiveFrom,
          effectiveTo ?? null,
          createdAt
        );

        const replaced = loadAssignmentByRef(newAssignmentRef);
        const superseded = loadAssignmentByRef(current.assignmentRef);
        const envelope = buildGovernanceAuditEnvelope({
          targetKind: GOVERNANCE_AUDIT_TARGET_KINDS.CONTROL_ACCOUNT_ROLE_ASSIGNMENT,
          ledgerId: validated.ledgerId,
          accountId: validated.accountId,
          scope: accountingScope,
          actor,
          activeDuty,
          reason: cleanReason,
          requestId,
          correlationId,
          roleId: validated.role.roleId,
          assignmentRef: newAssignmentRef,
          scopeKey: validated.scopeKey,
          before: null,
          after: toAssignmentSnapshot(replaced),
        });
        const auditIntent = recordGovernanceAuditIntentInTransaction(db, {
          ledgerId: validated.ledgerId,
          accountId: validated.accountId,
          envelope,
        });

        return { superseded, assignment: replaced, auditIntent };
      });
    } catch (err) {
      recordRejectedAttemptSafely({ onRejectedAttempt, erpStore, actor, operation: 'replaceRoleAssignment', ledgerId, roleId: trackedRoleId, reason, error: err });
      throw err;
    }
  }

  function deactivateRoleAssignment(input = {}) {
    const {
      ledgerId,
      assignmentRef,
      effectiveTo = utcNowIso().slice(0, 10),
      actor,
      activeDuty,
      reason,
      accountingScope = null,
      erpStore = null,
      requireGovernanceAuditAdapter = false,
      requestId = null,
      correlationId = null,
      reconciliationAttestation = null,
      confirmNonZeroBalance = false,
      onRejectedAttempt = null,
    } = input;

    let trackedRoleId = null;
    try {
      const cleanReason = assertGovernedAuthority({ actor, activeDuty, reason, erpStore, requireGovernanceAuditAdapter });
      if (!ISO_DATE_REGEX.test(String(effectiveTo || ''))) {
        throw new ControlAccountRoleError('effectiveTo must be YYYY-MM-DD.', 422, 'INVALID_EFFECTIVE_DATE');
      }

      return runInTransaction(db, () => {
        const current = loadAssignmentByRef(assignmentRef);
        if (!current) {
          throw new ControlAccountRoleError(`Assignment "${assignmentRef}" not found.`, 404, 'ASSIGNMENT_NOT_FOUND');
        }
        trackedRoleId = current.roleId;
        if (Number(current.ledgerId) !== Number(ledgerId)) {
          throw new ControlAccountRoleError('Assignment belongs to a different ledger.', 422, 'CROSS_LEDGER_ASSIGNMENT_FORBIDDEN');
        }
        if (current.status !== 'ACTIVE') {
          throw new ControlAccountRoleError(
            `Assignment "${current.assignmentRef}" is "${current.status}" and cannot be deactivated (stale version).`,
            409,
            'STALE_ASSIGNMENT_VERSION'
          );
        }

        assertNonZeroBalanceAttestation({
          db,
          accountId: current.accountId,
          actor,
          confirmNonZeroBalance,
          reconciliationAttestation,
        });

        db.prepare(`
          UPDATE control_account_role_assignments
          SET status = 'DEACTIVATED', effective_to = ?
          WHERE id = ? AND status = 'ACTIVE'
        `).run(effectiveTo, current.id);

        const deactivated = loadAssignmentByRef(current.assignmentRef);
        const envelope = buildGovernanceAuditEnvelope({
          targetKind: GOVERNANCE_AUDIT_TARGET_KINDS.CONTROL_ACCOUNT_ROLE_ASSIGNMENT,
          ledgerId: current.ledgerId,
          accountId: current.accountId,
          scope: accountingScope,
          actor,
          activeDuty,
          reason: cleanReason,
          requestId,
          correlationId,
          roleId: current.roleId,
          assignmentRef: current.assignmentRef,
          scopeKey: current.scopeKey,
          before: toAssignmentSnapshot(current),
          after: toAssignmentSnapshot(deactivated),
        });
        const auditIntent = recordGovernanceAuditIntentInTransaction(db, {
          ledgerId: current.ledgerId,
          accountId: current.accountId,
          envelope,
        });

        return { assignment: deactivated, auditIntent };
      });
    } catch (err) {
      recordRejectedAttemptSafely({ onRejectedAttempt, erpStore, actor, operation: 'deactivateRoleAssignment', ledgerId, roleId: trackedRoleId, reason, error: err });
      throw err;
    }
  }

  function inspectRoleAssignments(ledgerId, opts = {}) {
    return registry.listLedgerRoleAssignments(ledgerId, opts);
  }

  return Object.freeze({
    assignRole,
    replaceRoleAssignment,
    deactivateRoleAssignment,
    inspectRoleAssignments,
  });
}
