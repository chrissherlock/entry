/**
 * Shared monetary parsing, formatting, currency-aware minor-unit helpers,
 * and active-account lookup utilities used across sub-ledger domain models.
 */

import { LedgerError, parseAmountToCents } from './ledger.js';

export {
  DEFAULT_CURRENCY_MINOR_UNITS,
  normalizeCurrencyCode,
  resolveMinorUnits,
  parseAmountToMinorUnits,
  assertPositiveMinorInt,
  assertNonNegativeMinorInt,
  parsePositiveMinor,
  parseNonNegativeMinor,
  formatMinorUnits,
  createMoney,
  assertSameCurrency,
  addMoney,
  subtractMoney,
  negateMoney,
  sumMoney,
} from './money.js';

export function parsePositiveCents(value, label) {
  const cents =
    typeof value === 'number' && Number.isInteger(value)
      ? value
      : parseAmountToCents(value);
  if (!Number.isInteger(cents) || cents <= 0) {
    throw new LedgerError(`${label} must be greater than zero.`, 400);
  }
  return cents;
}

export function parseNonNegativeCents(value, label) {
  if (value === undefined || value === null || value === '') return 0;
  const cents =
    typeof value === 'number' && Number.isInteger(value)
      ? value
      : parseAmountToCents(value);
  if (!Number.isInteger(cents) || cents < 0) {
    throw new LedgerError(`${label} cannot be negative.`, 400);
  }
  return cents;
}

export function formatCentsToDecimal(cents) {
  return (cents / 100).toFixed(2);
}

export function findActiveAccount(db, ledgerId, accountId, label) {
  const id = Number(accountId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new LedgerError(`Select a valid ${label}.`, 400);
  }
  const acc = db
    .prepare(`
      SELECT id, code, name, type, subtype, is_contra AS isContra,
             cash_flow_bucket AS cashFlowBucket, is_system AS isSystem, is_active AS isActive
      FROM accounts
      WHERE id = ? AND ledger_id = ?
    `)
    .get(id, ledgerId);
  if (!acc || acc.isSystem) {
    throw new LedgerError(`Selected ${label} does not exist in this system.`, 400);
  }
  if (!acc.isActive) {
    throw new LedgerError(`Selected ${label} "${acc.code} ${acc.name}" is archived.`, 400);
  }
  return acc;
}
