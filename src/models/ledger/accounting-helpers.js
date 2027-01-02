/**
 * Shared monetary parsing, formatting, currency-aware minor-unit helpers,
 * and active-account lookup utilities used across sub-ledger domain models.
 */

import { LedgerError, parseAmountToCents } from './ledger.js';
import { formatMinorUnits } from './money.js';

export {
  DEFAULT_CURRENCY_MINOR_UNITS,
  ROUNDING_MODES,
  FX_RATE_SCALE,
  TAX_BPS_SCALE,
  normalizeCurrencyCode,
  resolveMinorUnits,
  toMinorBigInt,
  toSafeMinorNumber,
  parseDecimalToMinorBigInt,
  parseAmountToMinorUnits,
  assertPositiveMinorInt,
  assertNonNegativeMinorInt,
  parsePositiveMinor,
  parseNonNegativeMinor,
  formatMinorUnits,
  roundBigIntRatio,
  createMoney,
  assertSameCurrency,
  addMoney,
  subtractMoney,
  negateMoney,
  sumMoney,
  calculateTaxMinor,
  convertMoneyWithFxRate,
  allocateMoney,
} from './money.js';

function parseExplicitCents(value, label, { allowZero = false } = {}) {
  let cents;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new LedgerError(
        `${label} must be a safe integer number of minor units. Use a decimal amount key for dollars or an integer *Cents key for cents.`,
        400,
        'INVALID_CENTS_AMOUNT'
      );
    }
    cents = value;
  } else if (typeof value === 'string') {
    const raw = value.trim();
    if (!/^\d+$/.test(raw)) {
      throw new LedgerError(
        `${label} must be an integer number of minor units. Use a decimal amount key for dollars or an integer *Cents key for cents.`,
        400,
        'INVALID_CENTS_AMOUNT'
      );
    }
    cents = Number(raw);
    if (!Number.isSafeInteger(cents)) {
      throw new LedgerError(`${label} is outside the supported safe-integer range.`, 400, 'INVALID_CENTS_AMOUNT');
    }
  } else {
    throw new LedgerError(`${label} must be an integer number of minor units.`, 400, 'INVALID_CENTS_AMOUNT');
  }
  if (allowZero ? cents < 0 : cents <= 0) {
    throw new LedgerError(
      allowZero ? `${label} cannot be negative.` : `${label} must be greater than zero.`,
      400
    );
  }
  return cents;
}

function parseDecimalCents(value, label, { allowZero = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (allowZero) return 0;
    throw new LedgerError(`${label} must be greater than zero.`, 400);
  }
  const cents = parseAmountToCents(value);
  if (!Number.isSafeInteger(cents)) {
    throw new LedgerError(`${label} is outside the supported safe-integer range.`, 400, 'INVALID_CENTS_AMOUNT');
  }
  if (allowZero ? cents < 0 : cents <= 0) {
    throw new LedgerError(
      allowZero ? `${label} cannot be negative.` : `${label} must be greater than zero.`,
      400
    );
  }
  return cents;
}

export function parsePositiveCents(value, label) {
  return parseExplicitCents(value, label, { allowZero: false });
}

export function parseNonNegativeCents(value, label) {
  if (value === undefined || value === null || value === '') return 0;
  return parseExplicitCents(value, label, { allowZero: true });
}

export function parsePositiveDecimalToCents(value, label) {
  return parseDecimalCents(value, label, { allowZero: false });
}

export function parseNonNegativeDecimalToCents(value, label) {
  return parseDecimalCents(value, label, { allowZero: true });
}

export function formatCentsToDecimal(cents, currency = 'AUD') {
  if (!Number.isSafeInteger(cents)) {
    throw new LedgerError('Cents amount must be a safe integer.', 400, 'INVALID_CENTS_AMOUNT');
  }
  return formatMinorUnits(cents, currency);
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
