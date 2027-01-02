/**
 * Canonical Control-Account Role Registry & Read-Only Assignment Authority (#610, #608).
 *
 * Provides immutable code-owned canonical role metadata and read-only
 * ledger-scoped assignment inspection/validation. Intentionally exposes ZERO
 * mutation operations (#611 owns governed Admin-Duty mutations).
 */

import { CANONICAL_MODULE_REGISTRY } from '../shared/module-registry.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STRUCTURED_SCOPE_KEY_REGEX = /^[a-z0-9][a-z0-9._:-]{0,119}$/i;

export class ControlAccountRoleError extends Error {
  constructor(message, status = 422, code = 'CONTROL_ACCOUNT_ROLE_INVALID', details = null) {
    super(message);
    this.name = 'ControlAccountRoleError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function defineRole(def) {
  if (!def.roleId || !/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(def.roleId)) {
    throw new Error(`Invalid canonical roleId "${def.roleId}".`);
  }
  if (!CANONICAL_MODULE_REGISTRY[def.canonicalOwner]) {
    throw new Error(`Role "${def.roleId}" owner "${def.canonicalOwner}" is not in CANONICAL_MODULE_REGISTRY.`);
  }
  if (!['asset', 'liability'].includes(def.accountType)) {
    throw new Error(`Role "${def.roleId}" has invalid accountType "${def.accountType}".`);
  }
  if (!['1', '1..N'].includes(def.cardinality)) {
    throw new Error(`Role "${def.roleId}" has invalid cardinality "${def.cardinality}".`);
  }
  return Object.freeze({
    roleId: def.roleId,
    canonicalOwner: def.canonicalOwner,
    accountType: def.accountType,
    isContra: Boolean(def.isContra),
    moduleInstanceGuidRequired: Boolean(def.moduleInstanceGuidRequired),
    scopeDimensions: Object.freeze([...def.scopeDimensions]),
    cardinality: def.cardinality,
    templateHint: def.templateHint ? Object.freeze({ ...def.templateHint, authoritative: false }) : null,
  });
}

const RAW_ROLES = [
  defineRole({
    roleId: 'books.ap.accounts_payable_control',
    canonicalOwner: 'entry.books.ap',
    accountType: 'liability',
    isContra: false,
    moduleInstanceGuidRequired: false,
    scopeDimensions: ['ledger'],
    cardinality: '1',
    templateHint: { code: '2000', name: 'Accounts Payable' },
  }),
  defineRole({
    roleId: 'books.ar.accounts_receivable_control',
    canonicalOwner: 'entry.books.ar',
    accountType: 'asset',
    isContra: false,
    moduleInstanceGuidRequired: false,
    scopeDimensions: ['ledger'],
    cardinality: '1',
    templateHint: { code: '1200', name: 'Accounts Receivable' },
  }),
  defineRole({
    roleId: 'treasury.cash_at_bank_control',
    canonicalOwner: 'entry.treasury',
    accountType: 'asset',
    isContra: false,
    moduleInstanceGuidRequired: false,
    scopeDimensions: ['ledger'],
    cardinality: '1..N',
    templateHint: { code: '1000', name: 'Operating Bank' },
  }),
  defineRole({
    roleId: 'payroll.net_pay_liability',
    canonicalOwner: 'entry.pay',
    accountType: 'liability',
    isContra: false,
    moduleInstanceGuidRequired: false,
    scopeDimensions: ['ledger', 'entity'],
    cardinality: '1',
  }),
  defineRole({
    roleId: 'payroll.payg_withholding_liability',
    canonicalOwner: 'entry.pay',
    accountType: 'liability',
    isContra: false,
    moduleInstanceGuidRequired: false,
    scopeDimensions: ['ledger', 'entity'],
    cardinality: '1',
  }),
  defineRole({
    roleId: 'payroll.superannuation_liability',
    canonicalOwner: 'entry.pay',
    accountType: 'liability',
    isContra: false,
    moduleInstanceGuidRequired: false,
    scopeDimensions: ['ledger', 'entity'],
    cardinality: '1',
  }),
  defineRole({
    roleId: 'payroll.payroll_tax_liability',
    canonicalOwner: 'entry.pay',
    accountType: 'liability',
    isContra: false,
    moduleInstanceGuidRequired: false,
    scopeDimensions: ['ledger', 'entity'],
    cardinality: '1',
  }),
  defineRole({
    roleId: 'payroll.pretax_packaging_clearing_liability',
    canonicalOwner: 'entry.pay',
    accountType: 'liability',
    isContra: false,
    moduleInstanceGuidRequired: false,
    scopeDimensions: ['ledger', 'entity'],
    cardinality: '1',
  }),
  defineRole({
    roleId: 'payroll.posttax_packaging_clearing_liability',
    canonicalOwner: 'entry.pay',
    accountType: 'liability',
    isContra: false,
    moduleInstanceGuidRequired: false,
    scopeDimensions: ['ledger', 'entity'],
    cardinality: '1',
  }),
  defineRole({
    roleId: 'leasing.novated_packaging_pool_asset',
    canonicalOwner: 'entry.lease',
    accountType: 'asset',
    isContra: false,
    moduleInstanceGuidRequired: false,
    scopeDimensions: ['ledger', 'entity'],
    cardinality: '1',
  }),
  defineRole({
    roleId: 'leasing.novated_residual_asset',
    canonicalOwner: 'entry.lease',
    accountType: 'asset',
    isContra: false,
    moduleInstanceGuidRequired: false,
    scopeDimensions: ['ledger', 'deed'],
    cardinality: '1..N',
  }),
  defineRole({
    roleId: 'leasing.right_of_use_asset',
    canonicalOwner: 'entry.lease',
    accountType: 'asset',
    isContra: false,
    moduleInstanceGuidRequired: false,
    scopeDimensions: ['ledger'],
    cardinality: '1..N',
  }),
  defineRole({
    roleId: 'leasing.lease_liability',
    canonicalOwner: 'entry.lease',
    accountType: 'liability',
    isContra: false,
    moduleInstanceGuidRequired: false,
    scopeDimensions: ['ledger'],
    cardinality: '1..N',
  }),
  defineRole({
    roleId: 'leasing.lease_liability_current',
    canonicalOwner: 'entry.lease',
    accountType: 'liability',
    isContra: false,
    moduleInstanceGuidRequired: false,
    scopeDimensions: ['ledger'],
    cardinality: '1..N',
    templateHint: { code: '2440', name: 'Lease Liability - Current' },
  }),
  defineRole({
    roleId: 'leasing.lease_liability_non_current',
    canonicalOwner: 'entry.lease',
    accountType: 'liability',
    isContra: false,
    moduleInstanceGuidRequired: false,
    scopeDimensions: ['ledger'],
    cardinality: '1..N',
    templateHint: { code: '2450', name: 'Lease Liability - Non-Current' },
  }),
  defineRole({
    roleId: 'loan.borrowings_current',
    canonicalOwner: 'entry.loan',
    accountType: 'liability',
    isContra: false,
    moduleInstanceGuidRequired: false,
    scopeDimensions: ['ledger', 'entity'],
    cardinality: '1',
  }),
  defineRole({
    roleId: 'loan.borrowings_non_current',
    canonicalOwner: 'entry.loan',
    accountType: 'liability',
    isContra: false,
    moduleInstanceGuidRequired: false,
    scopeDimensions: ['ledger', 'entity'],
    cardinality: '1',
  }),
];

export const CANONICAL_CONTROL_ACCOUNT_ROLES = Object.freeze(
  Object.fromEntries(RAW_ROLES.map((r) => [r.roleId, r]))
);

export function getCanonicalRoleDefinition(roleId) {
  if (typeof roleId !== 'string') return null;
  return CANONICAL_CONTROL_ACCOUNT_ROLES[roleId.trim()] || null;
}

export function listCanonicalRoleDefinitions() {
  return Object.values(CANONICAL_CONTROL_ACCOUNT_ROLES);
}

function datesOverlap(startA, endA, startB, endB) {
  const effEndA = endA || '9999-12-31';
  const effEndB = endB || '9999-12-31';
  return startA <= effEndB && startB <= effEndA;
}

export function createControlAccountRoleRegistry(db) {
  function listRoleDefinitions() {
    return listCanonicalRoleDefinitions();
  }

  function getRoleDefinition(roleId) {
    return getCanonicalRoleDefinition(roleId);
  }

  function listLedgerRoleAssignments(ledgerId, { roleId = null, activeOnly = true, asOfDate = null } = {}) {
    const resolvedLedgerId = Number(ledgerId);
    if (!Number.isSafeInteger(resolvedLedgerId) || resolvedLedgerId <= 0) {
      throw new ControlAccountRoleError('Valid ledgerId is required.', 400, 'INVALID_LEDGER_ID');
    }
    const where = ['a.ledger_id = ?'];
    const params = [resolvedLedgerId];
    if (roleId) {
      where.push('a.role_id = ?');
      params.push(String(roleId).trim());
    }
    if (activeOnly) {
      where.push("a.status = 'ACTIVE'");
    }
    if (asOfDate) {
      where.push('a.effective_from <= ?');
      where.push('(a.effective_to IS NULL OR a.effective_to >= ?)');
      params.push(String(asOfDate), String(asOfDate));
    }
    const rows = db.prepare(`
      SELECT
        a.id, a.assignment_ref AS assignmentRef, a.ledger_id AS ledgerId, a.role_id AS roleId,
        a.account_id AS accountId, acc.code AS accountCode, acc.name AS accountName,
        acc.type AS accountType, acc.is_contra AS isContra, acc.is_control_account AS isControlAccount,
        a.scope_key AS scopeKey, a.owner_module_key AS ownerModuleKey, a.owner_module_guid AS ownerModuleGuid,
        a.effective_from AS effectiveFrom, a.effective_to AS effectiveTo, a.status, a.created_at AS createdAt
      FROM control_account_role_assignments a
      JOIN accounts acc ON acc.id = a.account_id
      WHERE ${where.join(' AND ')}
      ORDER BY a.id ASC
    `).all(...params);
    return rows.map((row) => ({
      ...row,
      id: Number(row.id),
      ledgerId: Number(row.ledgerId),
      accountId: Number(row.accountId),
      isContra: Boolean(row.isContra),
      isControlAccount: Boolean(row.isControlAccount),
    }));
  }

  function resolveAssignedAccount(ledgerId, roleId, { scopeKey = '', asOfDate = null } = {}) {
    const role = getCanonicalRoleDefinition(roleId);
    if (!role) {
      throw new ControlAccountRoleError(`Unknown canonical control-account role "${roleId}".`, 422, 'UNKNOWN_CANONICAL_ROLE');
    }
    const matches = listLedgerRoleAssignments(ledgerId, { roleId: role.roleId, activeOnly: true, asOfDate })
      .filter((row) => row.scopeKey === String(scopeKey || '').trim());
    if (matches.length === 0) return null;
    if (role.cardinality === '1' && matches.length > 1) {
      throw new ControlAccountRoleError(
        `Ambiguous active assignments (${matches.length}) for single-cardinality role "${role.roleId}".`,
        409,
        'AMBIGUOUS_ROLE_ASSIGNMENT'
      );
    }
    return matches[0];
  }

  function validateRoleAssignmentCandidate({
    ledgerId,
    roleId,
    accountId,
    ownerModuleKey,
    ownerModuleGuid = null,
    scopeKey = '',
    effectiveFrom = '2026-01-01',
    effectiveTo = null,
  }) {
    const role = getCanonicalRoleDefinition(roleId);
    if (!role) {
      throw new ControlAccountRoleError(
        `Role "${roleId}" is not an admitted canonical control-account role.`,
        422,
        'UNKNOWN_CANONICAL_ROLE'
      );
    }

    const cleanOwner = typeof ownerModuleKey === 'string' ? ownerModuleKey.trim() : '';
    if (!CANONICAL_MODULE_REGISTRY[cleanOwner] || cleanOwner !== role.canonicalOwner) {
      throw new ControlAccountRoleError(
        `Role "${role.roleId}" requires canonical owner "${role.canonicalOwner}", received "${cleanOwner || 'EMPTY'}".`,
        422,
        'ROLE_OWNER_MISMATCH'
      );
    }

    const cleanGuid = ownerModuleGuid === null || ownerModuleGuid === undefined || String(ownerModuleGuid).trim() === ''
      ? null
      : String(ownerModuleGuid).trim();
    if (role.moduleInstanceGuidRequired && !cleanGuid) {
      throw new ControlAccountRoleError(
        `Role "${role.roleId}" requires an independently verified ownerModuleGuid.`,
        422,
        'OWNER_MODULE_GUID_REQUIRED'
      );
    }
    if (cleanGuid && !UUID_REGEX.test(cleanGuid)) {
      throw new ControlAccountRoleError(`Invalid ownerModuleGuid "${cleanGuid}".`, 422, 'INVALID_OWNER_MODULE_GUID');
    }

    const cleanScope = String(scopeKey || '').trim();
    const requiresNonEmptyScope = role.scopeDimensions.some((d) => d !== 'ledger');
    if (requiresNonEmptyScope && !cleanScope) {
      throw new ControlAccountRoleError(
        `Role "${role.roleId}" requires an explicit structured scopeKey for (${role.scopeDimensions.join(', ')}).`,
        422,
        'ROLE_SCOPE_KEY_REQUIRED'
      );
    }
    if (cleanScope && !STRUCTURED_SCOPE_KEY_REGEX.test(cleanScope)) {
      throw new ControlAccountRoleError(
        `Scope key "${cleanScope}" must be a structured opaque reference without spaces.`,
        422,
        'INVALID_ROLE_SCOPE_KEY'
      );
    }

    const resolvedLedgerId = Number(ledgerId);
    const resolvedAccountId = Number(accountId);
    const account = db.prepare(`
      SELECT id, ledger_id AS ledgerId, code, name, type, is_contra AS isContra,
             is_control_account AS isControlAccount, is_active AS isActive
      FROM accounts
      WHERE id = ?
    `).get(resolvedAccountId);
    if (!account) {
      throw new ControlAccountRoleError(`Account ${resolvedAccountId} does not exist.`, 404, 'ACCOUNT_NOT_FOUND');
    }
    if (Number(account.ledgerId) !== resolvedLedgerId) {
      throw new ControlAccountRoleError(
        `Account ${resolvedAccountId} belongs to ledger ${account.ledgerId}, not ledger ${resolvedLedgerId}.`,
        422,
        'CROSS_LEDGER_ACCOUNT_FORBIDDEN'
      );
    }
    if (Number(account.isActive) !== 1) {
      throw new ControlAccountRoleError(`Account ${resolvedAccountId} is inactive.`, 422, 'ACCOUNT_INACTIVE');
    }
    if (String(account.type).toLowerCase() !== role.accountType) {
      throw new ControlAccountRoleError(
        `Role "${role.roleId}" requires account type "${role.accountType}", found "${account.type}".`,
        422,
        'ROLE_ACCOUNT_TYPE_MISMATCH'
      );
    }
    if (Boolean(account.isContra) !== role.isContra) {
      throw new ControlAccountRoleError(
        `Role "${role.roleId}" requires isContra=${role.isContra}, found ${Boolean(account.isContra)}.`,
        422,
        'ROLE_CONTRA_MISMATCH'
      );
    }
    if (Number(account.isControlAccount) !== 1) {
      throw new ControlAccountRoleError(
        `Account ${resolvedAccountId} must have is_control_account = 1 for role "${role.roleId}".`,
        422,
        'ACCOUNT_NOT_CONTROL_ACCOUNT'
      );
    }

    if (role.cardinality === '1') {
      const existing = listLedgerRoleAssignments(resolvedLedgerId, { roleId: role.roleId, activeOnly: true })
        .filter((row) => row.scopeKey === cleanScope && row.accountId !== resolvedAccountId);
      for (const row of existing) {
        if (datesOverlap(String(effectiveFrom), effectiveTo, row.effectiveFrom, row.effectiveTo)) {
          throw new ControlAccountRoleError(
            `Single-cardinality role "${role.roleId}" already has an active overlapping assignment (${row.assignmentRef}) in scope "${cleanScope}".`,
            409,
            'ROLE_CARDINALITY_CONFLICT'
          );
        }
      }
    }

    return Object.freeze({
      valid: true,
      role,
      ledgerId: resolvedLedgerId,
      accountId: resolvedAccountId,
      ownerModuleKey: cleanOwner,
      ownerModuleGuid: cleanGuid,
      scopeKey: cleanScope,
    });
  }

  return Object.freeze({
    listRoleDefinitions,
    getRoleDefinition,
    listLedgerRoleAssignments,
    resolveAssignedAccount,
    validateRoleAssignmentCandidate,
  });
}
