/**
 * Currency-aware minor-unit parsing, formatting, and strict `Money` value
 * helpers supporting 0-, 2-, and 3-decimal ISO-4217 currencies without
 * floating-point arithmetic.
 */

import { LedgerError } from './ledger.js';

export const DEFAULT_CURRENCY_MINOR_UNITS = Object.freeze({
  JPY: 0,
  KRW: 0,
  VND: 0,
  KWD: 3,
  BHD: 3,
  OMR: 3,
  JOD: 3,
  TND: 3,
});

const DECIMAL_INPUT_RE = /^([+-])?(\d+)(?:\.(\d+))?$/;

export function normalizeCurrencyCode(code, label = 'Currency code') {
  const normalized = String(code ?? '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalized)) {
    throw new LedgerError(`${label} must be a 3-letter ISO-4217 code (e.g. AUD, USD, JPY).`, 400);
  }
  return normalized;
}

export function resolveMinorUnits(minorUnitsOrCurrency, registry = null) {
  if (typeof minorUnitsOrCurrency === 'number') {
    if (
      !Number.isInteger(minorUnitsOrCurrency) ||
      ![0, 2, 3].includes(minorUnitsOrCurrency)
    ) {
      throw new LedgerError('Currency minor units must be 0, 2, or 3.', 400);
    }
    return minorUnitsOrCurrency;
  }

  if (minorUnitsOrCurrency && typeof minorUnitsOrCurrency === 'object') {
    const units = minorUnitsOrCurrency.minorUnits ?? minorUnitsOrCurrency.minor_units;
    if (Number.isInteger(units) && [0, 2, 3].includes(units)) {
      return units;
    }
  }

  const code = normalizeCurrencyCode(minorUnitsOrCurrency || 'AUD');
  if (registry instanceof Map && registry.has(code)) {
    return registry.get(code).minorUnits;
  }
  if (registry && typeof registry === 'object' && code in registry) {
    const entry = registry[code];
    return typeof entry === 'number' ? entry : entry.minorUnits;
  }
  return code in DEFAULT_CURRENCY_MINOR_UNITS ? DEFAULT_CURRENCY_MINOR_UNITS[code] : 2;
}

export function parseAmountToMinorUnits(
  value,
  minorUnitsOrCurrency = 2,
  label = 'Amount',
  registry = null
) {
  const minorUnits = resolveMinorUnits(minorUnitsOrCurrency, registry);
  const currencyTag =
    typeof minorUnitsOrCurrency === 'string'
      ? ` for ${normalizeCurrencyCode(minorUnitsOrCurrency)}`
      : '';

  if (value === undefined || value === null || value === '') {
    throw new LedgerError(`${label} is required.`, 400);
  }

  let rawStr;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new LedgerError(`${label} must be a valid finite number.`, 400);
    }
    rawStr = value.toString();
    if (/[eE]/.test(rawStr)) {
      rawStr = value.toFixed(Math.max(minorUnits + 2, 6)).replace(/\.?0+$/, '');
    }
  } else if (typeof value === 'string') {
    rawStr = value.trim();
  } else {
    throw new LedgerError(`${label} must be a number or decimal string.`, 400);
  }

  const match = rawStr.match(DECIMAL_INPUT_RE);
  if (!match) {
    throw new LedgerError(`${label} "${value}" is not a valid decimal amount.`, 400);
  }

  const sign = match[1] === '-' ? -1n : 1n;
  const wholePart = match[2];
  const rawFrac = match[3] || '';
  const trimmedFrac = rawFrac.replace(/0+$/, '');

  if (trimmedFrac.length > minorUnits) {
    throw new LedgerError(
      `${label} cannot have more than ${minorUnits} decimal place${minorUnits === 1 ? '' : 's'}${currencyTag}.`,
      400
    );
  }

  const paddedFrac = rawFrac.slice(0, minorUnits).padEnd(minorUnits, '0');
  const scale = 10n ** BigInt(minorUnits);
  const absMinor = BigInt(wholePart) * scale + (minorUnits > 0 ? BigInt(paddedFrac) : 0n);
  const signedMinor = absMinor === 0n ? 0n : sign * absMinor;

  if (
    signedMinor > BigInt(Number.MAX_SAFE_INTEGER) ||
    signedMinor < BigInt(Number.MIN_SAFE_INTEGER)
  ) {
    throw new LedgerError(`${label} exceeds safe integer bounds.`, 400);
  }

  return Number(signedMinor);
}

export function assertPositiveMinorInt(value, label = 'Amount') {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new LedgerError(`${label} must be a positive integer in minor units.`, 400);
  }
  return value;
}

export function assertNonNegativeMinorInt(value, label = 'Amount') {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new LedgerError(`${label} must be a non-negative integer in minor units.`, 400);
  }
  return value;
}

export function parsePositiveMinor(
  value,
  minorUnitsOrCurrency = 2,
  label = 'Amount',
  registry = null
) {
  const minor = parseAmountToMinorUnits(value, minorUnitsOrCurrency, label, registry);
  if (!Number.isInteger(minor) || minor <= 0) {
    throw new LedgerError(`${label} must be greater than zero.`, 400);
  }
  return minor;
}

export function parseNonNegativeMinor(
  value,
  minorUnitsOrCurrency = 2,
  label = 'Amount',
  registry = null
) {
  if (value === undefined || value === null || value === '') return 0;
  const minor = parseAmountToMinorUnits(value, minorUnitsOrCurrency, label, registry);
  if (!Number.isInteger(minor) || minor < 0) {
    throw new LedgerError(`${label} cannot be negative.`, 400);
  }
  return minor;
}

export function formatMinorUnits(amountMinor, minorUnitsOrCurrency = 2, registry = null) {
  if (!Number.isInteger(amountMinor)) {
    throw new LedgerError('Minor unit amount must be an integer.', 400);
  }
  const minorUnits = resolveMinorUnits(minorUnitsOrCurrency, registry);
  if (minorUnits === 0) {
    return String(amountMinor);
  }

  const negative = amountMinor < 0;
  const digits = String(Math.abs(amountMinor)).padStart(minorUnits + 1, '0');
  const splitAt = digits.length - minorUnits;
  return `${negative ? '-' : ''}${digits.slice(0, splitAt)}.${digits.slice(splitAt)}`;
}

export function createMoney(minor, currency) {
  if (!Number.isInteger(minor)) {
    throw new LedgerError('Money minor value must be an integer.', 400);
  }
  const code = normalizeCurrencyCode(currency);
  return Object.freeze({ minor, currency: code });
}

export function assertSameCurrency(a, b, context = 'Monetary operation') {
  if (!a || !b || !a.currency || !b.currency) {
    throw new LedgerError(`${context} requires valid Money objects.`, 400);
  }
  if (a.currency !== b.currency) {
    throw new LedgerError(
      `${context} currency mismatch: cannot combine ${a.currency} and ${b.currency}.`,
      400
    );
  }
}

export function addMoney(a, b) {
  assertSameCurrency(a, b, 'Addition');
  return createMoney(a.minor + b.minor, a.currency);
}

export function subtractMoney(a, b) {
  assertSameCurrency(a, b, 'Subtraction');
  return createMoney(a.minor - b.minor, a.currency);
}

export function negateMoney(money) {
  if (!money || !money.currency) {
    throw new LedgerError('Negation requires a valid Money object.', 400);
  }
  return createMoney(money.minor === 0 ? 0 : -money.minor, money.currency);
}

export function sumMoney(items, currency) {
  const code = normalizeCurrencyCode(currency);
  let total = 0;
  for (const item of items) {
    assertSameCurrency({ minor: total, currency: code }, item, 'Summation');
    total += item.minor;
  }
  return createMoney(total, code);
}
