/**
 * Books-Owned Posting-Time Canonical Control-Account Role Resolver (#600).
 *
 * Resolves canonical #608 role IDs strictly from persisted `control_account_role_assignments`
 * (#610/#611) in the authenticated ledger and scope with ZERO code/name/regex fallback.
 */

import {
  ControlAccountRoleError,
  createControlAccountRoleRegistry,
  getCanonicalRoleDefinition,
} from './control-account-role-registry.js';

export const CANONICAL_ROLE_TO_TIEOUT_KEY = Object.freeze({
  'leasing.right_of_use_asset': 'ROU_ASSET',
  'leasing.lease_liability': 'LEASE_LIABILITY',
  'leasing.lease_liability_current': 'LEASE_LIABILITY_CURRENT',
  'leasing.lease_liability_non_current': 'LEASE_LIABILITY_NON_CURRENT',
  'leasing.novated_packaging_pool_asset': 'NOVATED_PACKAGING_POOL',
  'leasing.novated_residual_asset': 'NOVATED_RESIDUAL_ASSET',
  'treasury.cash_at_bank_control': 'TREASURY_CASH',
  'payroll.net_pay_liability': 'PAYROLL_CLEARING',
  'payroll.payg_withholding_liability': 'PAYROLL_CLEARING',
  'payroll.superannuation_liability': 'PAYROLL_CLEARING',
  'payroll.payroll_tax_liability': 'PAYROLL_CLEARING',
  'payroll.pretax_packaging_clearing_liability': 'PAYROLL_CLEARING',
  'payroll.posttax_packaging_clearing_liability': 'PAYROLL_CLEARING',
  'books.ap.accounts_payable_control': 'ACCOUNTS_PAYABLE',
  'books.ar.accounts_receivable_control': 'ACCOUNTS_RECEIVABLE',
  'loan.borrowings_current': 'LOAN_PRINCIPAL_CURRENT',
  'loan.borrowings_non_current': 'LOAN_PRINCIPAL_NON_CURRENT',
});

export function resolveCanonicalTieOutRole(db, ledgerId, accountId) {
  try {
    const row = db
      .prepare(`
        SELECT role_id AS roleId
        FROM control_account_role_assignments
        WHERE ledger_id = ? AND account_id = ? AND status = 'ACTIVE'
        ORDER BY id DESC
        LIMIT 1
      `)
      .get(Number(ledgerId), Number(accountId));
    if (!row?.roleId) return null;
    return CANONICAL_ROLE_TO_TIEOUT_KEY[row.roleId] || row.roleId;
  } catch {
    return null;
  }
}

export function resolvePostingControlAccount(
  db,
  {
    ledgerId,
    roleId,
    scopeKey = '',
    asOfDate = null,
    callerModuleKey,
    callerModuleGuid = null,
  } = {}
) {
  const role = getCanonicalRoleDefinition(roleId);
  if (!role) {
    throw new ControlAccountRoleError(
      `Unknown canonical control-account role "${roleId}".`,
      422,
      'UNKNOWN_CANONICAL_ROLE'
    );
  }

  const cleanCaller = String(callerModuleKey || '').trim();
  if (!cleanCaller || cleanCaller !== role.canonicalOwner) {
    throw new ControlAccountRoleError(
      `Caller module "${cleanCaller || 'EMPTY'}" is not the canonical owner "${role.canonicalOwner}" for role "${role.roleId}".`,
      403,
      'ROLE_OWNER_MISMATCH'
    );
  }

  const resolvedLedgerId = Number(ledgerId);
  if (!Number.isSafeInteger(resolvedLedgerId) || resolvedLedgerId <= 0) {
    throw new ControlAccountRoleError('Valid positive ledgerId is required.', 400, 'INVALID_LEDGER_ID');
  }

  const registry = createControlAccountRoleRegistry(db);
  const assignment = registry.resolveAssignedAccount(resolvedLedgerId, role.roleId, {
    scopeKey: String(scopeKey || '').trim(),
    asOfDate,
  });

  if (!assignment) {
    throw new ControlAccountRoleError(
      `No active canonical role assignment exists for "${role.roleId}" in ledger ${resolvedLedgerId} (scope "${String(scopeKey || '').trim()}"). Account codes and names cannot substitute for an explicit role assignment.`,
      422,
      'CONTROL_ACCOUNT_ROLE_UNASSIGNED',
      { ledgerId: resolvedLedgerId, roleId: role.roleId, scopeKey: String(scopeKey || '').trim() }
    );
  }

  const account = db
    .prepare(`
      SELECT id, ledger_id AS ledgerId, code, name, type, is_contra AS isContra,
             is_active AS isActive, is_control_account AS isControlAccount,
             owner_module_key AS ownerModuleKey, owner_module_guid AS ownerModuleGuid
      FROM accounts
      WHERE id = ?
    `)
    .get(assignment.accountId);

  if (!account || Number(account.ledgerId) !== resolvedLedgerId) {
    throw new ControlAccountRoleError('Assigned account is missing or outside the requested ledger.', 422, 'CROSS_LEDGER_ACCOUNT_FORBIDDEN');
  }
  if (Number(account.isActive) !== 1) {
    throw new ControlAccountRoleError(`Assigned account #${account.id} for role "${role.roleId}" is inactive.`, 422, 'ACCOUNT_INACTIVE');
  }
  if (Number(account.isControlAccount) !== 1) {
    throw new ControlAccountRoleError(`Assigned account #${account.id} is not marked as a control account.`, 422, 'ACCOUNT_NOT_CONTROL_ACCOUNT');
  }
  if (String(account.type).toLowerCase() !== role.accountType || Boolean(account.isContra) !== role.isContra) {
    throw new ControlAccountRoleError(`Assigned account #${account.id} does not match role "${role.roleId}" accounting semantics.`, 422, 'ROLE_ACCOUNT_TYPE_MISMATCH');
  }
  if (String(account.ownerModuleKey || '').trim().toLowerCase() !== role.canonicalOwner) {
    throw new ControlAccountRoleError(
      `Assigned account #${account.id} owner_module_key "${account.ownerModuleKey || 'EMPTY'}" has drifted from canonical role owner "${role.canonicalOwner}".`,
      422,
      'ACCOUNT_OWNER_MODULE_DRIFT'
    );
  }
  const expectedGuid = assignment.ownerModuleGuid || null;
  const accountGuid = account.ownerModuleGuid ? String(account.ownerModuleGuid).trim() : null;
  if (expectedGuid && accountGuid && accountGuid.toLowerCase() !== expectedGuid.toLowerCase()) {
    throw new ControlAccountRoleError(
      `Assigned account #${account.id} owner_module_guid "${accountGuid}" has drifted from role assignment ownerModuleGuid "${expectedGuid}".`,
      422,
      'ACCOUNT_OWNER_GUID_DRIFT'
    );
  }
  const providedGuid = callerModuleGuid ? String(callerModuleGuid).trim() : null;
  if ((role.moduleInstanceGuidRequired || expectedGuid) && expectedGuid !== providedGuid) {
    throw new ControlAccountRoleError(
      `Caller module-instance GUID "${providedGuid || 'EMPTY'}" does not match assigned ownerModuleGuid for role "${role.roleId}".`,
      403,
      'OWNER_MODULE_GUID_MISMATCH'
    );
  }

  return Object.freeze({
    roleId: role.roleId,
    assignmentRef: assignment.assignmentRef,
    accountId: Number(account.id),
    ledgerId: resolvedLedgerId,
    accountCode: account.code,
    accountName: account.name,
    accountType: account.type,
    ownerModuleKey: assignment.ownerModuleKey,
    ownerModuleGuid: expectedGuid,
    scopeKey: assignment.scopeKey,
  });
}
