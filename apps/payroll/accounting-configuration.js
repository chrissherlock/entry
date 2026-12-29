import { runInTransaction, utcNowIso } from '../../packages/shared-runtime/index.js';
import { LedgerError, validateDate } from '../../src/models/ledger/ledger.js';
import { findActiveAccount } from '../../src/models/ledger/accounting-helpers.js';

export const PAYROLL_ACCOUNT_ROLE_TYPES = Object.freeze({
  GROSS_WAGES_EXPENSE: ['expense'],
  EMPLOYER_SUPER_EXPENSE: ['expense'],
  PAYROLL_TAX_EXPENSE: ['expense'],
  LEAVE_ACCRUAL_EXPENSE: ['expense'],
  NET_PAY_CLEARING: ['asset', 'liability'],
  PAYG_WITHHOLDING_PAYABLE: ['liability'],
  PRETAX_PACKAGING_CLEARING: ['liability'],
  POSTTAX_DEDUCTION_CLEARING: ['liability'],
  SUPER_PAYABLE: ['liability'],
  PAYROLL_TAX_PAYABLE: ['liability'],
  LEAVE_PROVISION_LIABILITY: ['liability'],
});

function normalizeEffectiveDate(value) {
  return validateDate(value).slice(0, 10);
}

function normalizeMappings(mappings = {}) {
  if (!mappings || typeof mappings !== 'object' || Array.isArray(mappings)) {
    throw new LedgerError('Payroll account mappings must be an object keyed by accounting role.', 400);
  }
  const entries = Object.entries(mappings);
  if (!entries.length) throw new LedgerError('Provide at least one Payroll account-role mapping.', 400);
  const normalized = {};
  for (const [role, rawId] of entries) {
    const allowedTypes = Object.hasOwn(PAYROLL_ACCOUNT_ROLE_TYPES, role) ? PAYROLL_ACCOUNT_ROLE_TYPES[role] : null;
    if (!allowedTypes) throw new LedgerError('Unsupported Payroll accounting role: ' + role, 400);
    const accountId = Number(rawId);
    if (!Number.isSafeInteger(accountId) || accountId <= 0) {
      throw new LedgerError('Account mapping for ' + role + ' must be a positive integer account ID.', 400);
    }
    normalized[role] = accountId;
  }
  return normalized;
}

export function savePayrollAccountRoleMappings(db, entryDb, ledger, {
  effectiveFrom,
  mappings,
} = {}, actor = null) {
  const date = normalizeEffectiveDate(effectiveFrom);
  const normalized = normalizeMappings(mappings);
  const validated = [];
  for (const [role, accountId] of Object.entries(normalized)) {
    const account = findActiveAccount(entryDb, ledger.id, accountId, 'Payroll ' + role);
    const allowedTypes = PAYROLL_ACCOUNT_ROLE_TYPES[role];
    if (!allowedTypes.includes(account.type)) {
      throw new LedgerError(
        'Payroll role ' + role + ' requires an account of type ' + allowedTypes.join(' or ') + '; account ' + accountId + ' is ' + account.type + '.',
        422
      );
    }
    validated.push({ role, accountId });
  }

  runInTransaction(db, () => {
    const find = db.prepare(
      'SELECT account_id FROM payroll_account_role_mappings WHERE ledger_id = ? AND role = ? AND effective_from = ?'
    );
    const insert = db.prepare(
      'INSERT INTO payroll_account_role_mappings (ledger_id, role, account_id, effective_from, created_by_user_id, created_by_username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    for (const mapping of validated) {
      const prior = find.get(ledger.id, mapping.role, date);
      if (prior) {
        if (Number(prior.account_id) !== mapping.accountId) {
          throw new LedgerError('A Payroll account mapping already exists for ' + mapping.role + ' effective ' + date + '; create a new effective date instead.', 409);
        }
        continue;
      }
      insert.run(
        ledger.id, mapping.role, mapping.accountId, date,
        actor?.id ? Number(actor.id) : null, actor?.username || 'system', utcNowIso()
      );
    }
  });
  return listPayrollAccountRoleMappingHistory(db, ledger.id);
}

export function listPayrollAccountRoleMappingHistory(db, ledgerId) {
  return db.prepare(
    'SELECT id, role, account_id AS accountId, effective_from AS effectiveFrom, created_by_username AS createdByUsername, created_at AS createdAt FROM payroll_account_role_mappings WHERE ledger_id = ? ORDER BY role ASC, effective_from DESC, id DESC'
  ).all(ledgerId).map((row) => ({
    ...row,
    id: Number(row.id),
    accountId: Number(row.accountId),
  }));
}

export function resolvePayrollAccountRoleMappings(db, entryDb, ledger, effectiveDate, roles) {
  const date = normalizeEffectiveDate(effectiveDate);
  const wanted = [...new Set(roles)];
  const rows = db.prepare(
    'SELECT role, account_id AS accountId FROM payroll_account_role_mappings WHERE ledger_id = ? AND role = ? AND effective_from <= ? ORDER BY effective_from DESC, id DESC LIMIT 1'
  );
  const resolved = {};
  for (const role of wanted) {
    if (!Object.hasOwn(PAYROLL_ACCOUNT_ROLE_TYPES, role)) {
      throw new LedgerError('Unsupported Payroll accounting role: ' + role, 400);
    }
    const row = rows.get(ledger.id, role, date);
    if (!row) {
      throw new LedgerError('Payroll accounting role ' + role + ' has no configured account effective on ' + date + '.', 409);
    }
    const account = findActiveAccount(entryDb, ledger.id, Number(row.accountId), 'Payroll ' + role);
    const allowedTypes = PAYROLL_ACCOUNT_ROLE_TYPES[role];
    if (!allowedTypes.includes(account.type)) {
      throw new LedgerError('Configured account for Payroll role ' + role + ' must be ' + allowedTypes.join(' or ') + '.', 422);
    }
    resolved[role] = account;
  }
  return resolved;
}
