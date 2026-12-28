/**
 * Normative currency-aware fixed-point monetary precision engine (`#126`).
 *
 * Lives in `packages/shared-runtime/money.js` with zero imports from `src/` or `apps/`
 * so Books, shared packages, and all satellite modules share one exact `BigInt`
 * implementation for minor-unit parsing, formatting, rounding, FX conversion,
 * tax basis-point calculation, and remainder-preserving allocations.
 */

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

export const ROUNDING_MODES = Object.freeze({
  HALF_EVEN: 'HALF_EVEN',
  HALF_UP: 'HALF_UP',
  TRUNCATE: 'TRUNCATE',
});

export const FX_RATE_SCALE = 1_000_000_000n;
export const TAX_BPS_SCALE = 10_000n;

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const DECIMAL_INPUT_RE = /^([+-])?(\d+)(?:\.(\d+))?$/;

/**
 * Typed error raised when monetary parsing, currency matching, rounding, or
 * safe-integer boundary checks fail.
 */
export class MonetaryPrecisionError extends Error {
  /**
   * @param {string} message - Human-readable error description.
   * @param {string} [code='MONETARY_PRECISION_ERROR'] - Stable machine-readable error code.
   * @param {number} [status=400] - Suggested HTTP status code.
   */
  constructor(message, code = 'MONETARY_PRECISION_ERROR', status = 400) {
    super(message);
    this.name = 'MonetaryPrecisionError';
    this.code = code;
    this.status = status;
  }
}

/**
 * Validate and normalize a 3-letter ISO-4217 currency code.
 *
 * @param {string} code - Currency code input.
 * @param {string} [label='Currency code'] - Field label for error messages.
 * @returns {string} Uppercase 3-letter ISO-4217 currency code.
 * @throws {MonetaryPrecisionError} When `code` is not a 3-letter alphabetic code.
 */
export function normalizeCurrencyCode(code, label = 'Currency code') {
  const normalized = String(code ?? '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalized)) {
    throw new MonetaryPrecisionError(
      `${label} must be a 3-letter ISO-4217 code (e.g. AUD, USD, JPY).`,
      'INVALID_CURRENCY_CODE',
      400
    );
  }
  return normalized;
}

/**
 * Resolve the minor-unit exponent (`0`, `2`, or `3`) for a currency code,
 * descriptor object, or explicit integer minor-unit count.
 *
 * @param {number|string|{ minorUnits?: number, minor_units?: number }} minorUnitsOrCurrency
 * @param {Map<string, { minorUnits: number }>|Record<string, number|{ minorUnits: number }>|null} [registry=null]
 * @returns {0|2|3} Supported minor-unit exponent.
 * @throws {MonetaryPrecisionError} When minor units are not `0`, `2`, or `3` or currency code is invalid.
 */
export function resolveMinorUnits(minorUnitsOrCurrency, registry = null) {
  if (typeof minorUnitsOrCurrency === 'number') {
    if (!Number.isInteger(minorUnitsOrCurrency) || ![0, 2, 3].includes(minorUnitsOrCurrency)) {
      throw new MonetaryPrecisionError('Currency minor units must be 0, 2, or 3.', 'INVALID_MINOR_UNITS', 400);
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

/**
 * Convert an integer `Number` or `BigInt` minor-unit value to `BigInt`, failing closed
 * on non-integers or unsafe `Number` values.
 *
 * @param {number|bigint} value
 * @param {string} [label='Amount']
 * @returns {bigint}
 * @throws {MonetaryPrecisionError}
 */
export function toMinorBigInt(value, label = 'Amount') {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    return BigInt(value);
  }
  throw new MonetaryPrecisionError(`${label} must be a safe integer or BigInt in minor units.`, 'INVALID_MINOR_AMOUNT', 400);
}

/**
 * Convert a `BigInt` minor-unit value to a JavaScript safe `Number`, failing closed
 * if the value exceeds `Number.MIN_SAFE_INTEGER..Number.MAX_SAFE_INTEGER`.
 *
 * @param {bigint} value
 * @param {string} [label='Amount']
 * @returns {number}
 * @throws {MonetaryPrecisionError}
 */
export function toSafeMinorNumber(value, label = 'Amount') {
  if (typeof value !== 'bigint') {
    throw new MonetaryPrecisionError(`${label} must be a BigInt.`, 'INVALID_MINOR_AMOUNT', 400);
  }
  if (value > MAX_SAFE_BIGINT || value < MIN_SAFE_BIGINT) {
    throw new MonetaryPrecisionError(`${label} exceeds safe integer bounds.`, 'SAFE_INTEGER_OVERFLOW', 400);
  }
  return Number(value);
}

/**
 * Parse a decimal string or finite number into exact `BigInt` minor units without
 * rejecting values above `Number.MAX_SAFE_INTEGER`.
 *
 * @param {string|number} value
 * @param {number|string|object} [minorUnitsOrCurrency=2]
 * @param {string} [label='Amount']
 * @param {Map|Record<string, unknown>|null} [registry=null]
 * @returns {bigint}
 * @throws {MonetaryPrecisionError}
 */
export function parseDecimalToMinorBigInt(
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
    throw new MonetaryPrecisionError(`${label} is required.`, 'AMOUNT_REQUIRED', 400);
  }

  let rawStr;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new MonetaryPrecisionError(`${label} must be a valid finite number.`, 'INVALID_AMOUNT', 400);
    }
    rawStr = value.toString();
    if (/[eE]/.test(rawStr)) {
      rawStr = value.toFixed(Math.max(minorUnits + 2, 6)).replace(/\.?0+$/, '');
    }
  } else if (typeof value === 'string') {
    rawStr = value.trim();
  } else {
    throw new MonetaryPrecisionError(`${label} must be a number or decimal string.`, 'INVALID_AMOUNT', 400);
  }

  const match = rawStr.match(DECIMAL_INPUT_RE);
  if (!match) {
    throw new MonetaryPrecisionError(`${label} "${value}" is not a valid decimal amount.`, 'INVALID_AMOUNT', 400);
  }

  const sign = match[1] === '-' ? -1n : 1n;
  const wholePart = match[2];
  const rawFrac = match[3] || '';
  const trimmedFrac = rawFrac.replace(/0+$/, '');

  if (trimmedFrac.length > minorUnits) {
    throw new MonetaryPrecisionError(
      `${label} cannot have more than ${minorUnits} decimal place${minorUnits === 1 ? '' : 's'}${currencyTag}.`,
      'EXCESS_DECIMAL_PRECISION',
      400
    );
  }

  const paddedFrac = rawFrac.slice(0, minorUnits).padEnd(minorUnits, '0');
  const scale = 10n ** BigInt(minorUnits);
  const absMinor = BigInt(wholePart) * scale + (minorUnits > 0 ? BigInt(paddedFrac) : 0n);
  return absMinor === 0n ? 0n : sign * absMinor;
}

/**
 * Parse a decimal amount into a safe integer in currency minor units.
 *
 * @param {string|number} value
 * @param {number|string|object} [minorUnitsOrCurrency=2]
 * @param {string} [label='Amount']
 * @param {Map|Record<string, unknown>|null} [registry=null]
 * @returns {number}
 * @throws {MonetaryPrecisionError}
 */
export function parseAmountToMinorUnits(
  value,
  minorUnitsOrCurrency = 2,
  label = 'Amount',
  registry = null
) {
  const signedMinor = parseDecimalToMinorBigInt(value, minorUnitsOrCurrency, label, registry);
  return toSafeMinorNumber(signedMinor, label);
}

/**
 * Assert that `value` is a positive safe integer in minor units.
 *
 * @param {number} value
 * @param {string} [label='Amount']
 * @returns {number}
 * @throws {MonetaryPrecisionError}
 */
export function assertPositiveMinorInt(value, label = 'Amount') {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new MonetaryPrecisionError(`${label} must be a positive integer in minor units.`, 'INVALID_MINOR_AMOUNT', 400);
  }
  return value;
}

/**
 * Assert that `value` is a non-negative safe integer in minor units.
 *
 * @param {number} value
 * @param {string} [label='Amount']
 * @returns {number}
 * @throws {MonetaryPrecisionError}
 */
export function assertNonNegativeMinorInt(value, label = 'Amount') {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new MonetaryPrecisionError(`${label} must be a non-negative integer in minor units.`, 'INVALID_MINOR_AMOUNT', 400);
  }
  return value;
}

/**
 * Parse a decimal input and require a strictly positive minor-unit integer.
 *
 * @param {string|number} value
 * @param {number|string|object} [minorUnitsOrCurrency=2]
 * @param {string} [label='Amount']
 * @param {Map|Record<string, unknown>|null} [registry=null]
 * @returns {number}
 * @throws {MonetaryPrecisionError}
 */
export function parsePositiveMinor(
  value,
  minorUnitsOrCurrency = 2,
  label = 'Amount',
  registry = null
) {
  const minor = parseAmountToMinorUnits(value, minorUnitsOrCurrency, label, registry);
  if (!Number.isInteger(minor) || minor <= 0) {
    throw new MonetaryPrecisionError(`${label} must be greater than zero.`, 'NON_POSITIVE_AMOUNT', 400);
  }
  return minor;
}

/**
 * Parse a decimal input (defaulting empty/nullish to `0`) and require a non-negative minor-unit integer.
 *
 * @param {string|number|null|undefined} value
 * @param {number|string|object} [minorUnitsOrCurrency=2]
 * @param {string} [label='Amount']
 * @param {Map|Record<string, unknown>|null} [registry=null]
 * @returns {number}
 * @throws {MonetaryPrecisionError}
 */
export function parseNonNegativeMinor(
  value,
  minorUnitsOrCurrency = 2,
  label = 'Amount',
  registry = null
) {
  if (value === undefined || value === null || value === '') return 0;
  const minor = parseAmountToMinorUnits(value, minorUnitsOrCurrency, label, registry);
  if (!Number.isInteger(minor) || minor < 0) {
    throw new MonetaryPrecisionError(`${label} cannot be negative.`, 'NEGATIVE_AMOUNT', 400);
  }
  return minor;
}

/**
 * Format an exact integer (`Number` or `BigInt`) in currency minor units to a
 * canonical decimal string without floating-point division.
 *
 * @param {number|bigint} amountMinor
 * @param {number|string|object} [minorUnitsOrCurrency=2]
 * @param {Map|Record<string, unknown>|null} [registry=null]
 * @returns {string}
 * @throws {MonetaryPrecisionError}
 */
export function formatMinorUnits(amountMinor, minorUnitsOrCurrency = 2, registry = null) {
  const minorBig = toMinorBigInt(amountMinor, 'Minor unit amount');
  const minorUnits = resolveMinorUnits(minorUnitsOrCurrency, registry);
  if (minorUnits === 0) {
    return minorBig.toString();
  }

  const negative = minorBig < 0n;
  const absBig = negative ? -minorBig : minorBig;
  const digits = absBig.toString().padStart(minorUnits + 1, '0');
  const splitAt = digits.length - minorUnits;
  return `${negative ? '-' : ''}${digits.slice(0, splitAt)}.${digits.slice(splitAt)}`;
}

/**
 * Exact `BigInt` rational rounding (`numerator / denominator`) under an approved
 * rounding mode (`HALF_EVEN`, `HALF_UP`, or `TRUNCATE`).
 *
 * @param {bigint} numerator
 * @param {bigint} denominator - Must be non-zero.
 * @param {'HALF_EVEN'|'HALF_UP'|'TRUNCATE'} [mode='HALF_EVEN']
 * @returns {bigint}
 * @throws {MonetaryPrecisionError}
 */
export function roundBigIntRatio(numerator, denominator, mode = ROUNDING_MODES.HALF_EVEN) {
  if (typeof numerator !== 'bigint' || typeof denominator !== 'bigint' || denominator === 0n) {
    throw new MonetaryPrecisionError('Ratio rounding requires BigInt numerator and non-zero BigInt denominator.', 'INVALID_RATIO', 400);
  }
  if (!Object.values(ROUNDING_MODES).includes(mode)) {
    throw new MonetaryPrecisionError(`Unsupported rounding mode "${mode}".`, 'INVALID_ROUNDING_MODE', 400);
  }

  const negative = (numerator < 0n) !== (denominator < 0n);
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;

  const q = absNum / absDen;
  const r = absNum % absDen;
  let roundedAbs = q;

  if (r !== 0n && mode !== ROUNDING_MODES.TRUNCATE) {
    const twiceR = r * 2n;
    if (twiceR > absDen) {
      roundedAbs = q + 1n;
    } else if (twiceR === absDen) {
      if (mode === ROUNDING_MODES.HALF_UP) {
        roundedAbs = q + 1n;
      } else if (mode === ROUNDING_MODES.HALF_EVEN && q % 2n !== 0n) {
        roundedAbs = q + 1n;
      }
    }
  }

  if (roundedAbs === 0n) return 0n;
  return negative ? -roundedAbs : roundedAbs;
}

/**
 * Create an immutable currency-tagged Money value object.
 *
 * @param {number} minor - Safe integer in currency minor units.
 * @param {string} currency - 3-letter ISO-4217 currency code.
 * @returns {Readonly<{ minor: number, currency: string }>}
 * @throws {MonetaryPrecisionError}
 */
export function createMoney(minor, currency) {
  if (typeof minor !== 'number' || !Number.isSafeInteger(minor)) {
    throw new MonetaryPrecisionError('Money minor value must be a safe integer.', 'INVALID_MINOR_AMOUNT', 400);
  }
  const code = normalizeCurrencyCode(currency);
  return Object.freeze({ minor: minor === 0 ? 0 : minor, currency: code });
}

/**
 * Assert that two Money objects share the exact same currency code.
 *
 * @param {{ minor: number, currency: string }} a
 * @param {{ minor: number, currency: string }} b
 * @param {string} [context='Monetary operation']
 * @returns {void}
 * @throws {MonetaryPrecisionError}
 */
export function assertSameCurrency(a, b, context = 'Monetary operation') {
  if (!a || !b || !a.currency || !b.currency) {
    throw new MonetaryPrecisionError(`${context} requires valid Money objects.`, 'INVALID_MONEY', 400);
  }
  if (a.currency !== b.currency) {
    throw new MonetaryPrecisionError(
      `${context} currency mismatch: cannot combine ${a.currency} and ${b.currency}.`,
      'CURRENCY_MISMATCH',
      400
    );
  }
}

/**
 * Add two same-currency Money values with `BigInt` overflow protection.
 *
 * @param {{ minor: number, currency: string }} a
 * @param {{ minor: number, currency: string }} b
 * @returns {Readonly<{ minor: number, currency: string }>}
 * @throws {MonetaryPrecisionError}
 */
export function addMoney(a, b) {
  assertSameCurrency(a, b, 'Addition');
  const sum = toMinorBigInt(a.minor, 'Left operand') + toMinorBigInt(b.minor, 'Right operand');
  return createMoney(toSafeMinorNumber(sum, 'Sum'), a.currency);
}

/**
 * Subtract two same-currency Money values with `BigInt` overflow protection.
 *
 * @param {{ minor: number, currency: string }} a
 * @param {{ minor: number, currency: string }} b
 * @returns {Readonly<{ minor: number, currency: string }>}
 * @throws {MonetaryPrecisionError}
 */
export function subtractMoney(a, b) {
  assertSameCurrency(a, b, 'Subtraction');
  const diff = toMinorBigInt(a.minor, 'Left operand') - toMinorBigInt(b.minor, 'Right operand');
  return createMoney(toSafeMinorNumber(diff, 'Difference'), a.currency);
}

/**
 * Negate a Money value safely.
 *
 * @param {{ minor: number, currency: string }} money
 * @returns {Readonly<{ minor: number, currency: string }>}
 * @throws {MonetaryPrecisionError}
 */
export function negateMoney(money) {
  if (!money || !money.currency) {
    throw new MonetaryPrecisionError('Negation requires a valid Money object.', 'INVALID_MONEY', 400);
  }
  const neg = -toMinorBigInt(money.minor, 'Money minor');
  return createMoney(toSafeMinorNumber(neg, 'Negated amount'), money.currency);
}

/**
 * Sum an iterable of same-currency Money values using `BigInt` accumulation so
 * intermediate totals cannot silently exceed `Number.MAX_SAFE_INTEGER`.
 *
 * @param {Iterable<{ minor: number, currency: string }>} items
 * @param {string} currency
 * @returns {Readonly<{ minor: number, currency: string }>}
 * @throws {MonetaryPrecisionError}
 */
export function sumMoney(items, currency) {
  const code = normalizeCurrencyCode(currency);
  let total = 0n;
  for (const item of items) {
    assertSameCurrency({ minor: 0, currency: code }, item, 'Summation');
    total += toMinorBigInt(item.minor, 'Summation item');
  }
  return createMoney(toSafeMinorNumber(total, 'Summation total'), code);
}

/**
 * Calculate tax in minor units from a net minor amount and integer basis-point rate
 * (`rateBps`, where `1000` = `10.00%`).
 *
 * @param {number|bigint} netMinor
 * @param {number|bigint} rateBps
 * @param {{ roundingMode?: 'HALF_EVEN'|'HALF_UP'|'TRUNCATE' }} [options={}]
 * @returns {number}
 * @throws {MonetaryPrecisionError}
 */
export function calculateTaxMinor(netMinor, rateBps, { roundingMode = ROUNDING_MODES.HALF_EVEN } = {}) {
  const net = toMinorBigInt(netMinor, 'Net amount');
  const bps = toMinorBigInt(rateBps, 'Tax rate basis points');
  if (bps < 0n) {
    throw new MonetaryPrecisionError('Tax rate basis points cannot be negative.', 'INVALID_TAX_RATE', 400);
  }
  const tax = roundBigIntRatio(net * bps, TAX_BPS_SCALE, roundingMode);
  return toSafeMinorNumber(tax, 'Tax amount');
}

/**
 * Convert an amount across currencies (supporting differing `0`/`2`/`3` minor-unit
 * exponents) using an exact `10^9`-scaled `rateNano` in a single `BigInt` ratio.
 *
 * @param {{
 *   amountMinor: number|bigint,
 *   fromCurrency: string,
 *   toCurrency: string,
 *   rateNano: number|bigint,
 *   roundingMode?: 'HALF_EVEN'|'HALF_UP'|'TRUNCATE',
 *   registry?: Map|Record<string, unknown>|null,
 * }} params
 * @returns {Readonly<{ minor: number, currency: string }>}
 * @throws {MonetaryPrecisionError}
 */
export function convertMoneyWithFxRate({
  amountMinor,
  fromCurrency,
  toCurrency,
  rateNano,
  roundingMode = ROUNDING_MODES.HALF_EVEN,
  registry = null,
}) {
  const fromCode = normalizeCurrencyCode(fromCurrency, 'Source currency');
  const toCode = normalizeCurrencyCode(toCurrency, 'Target currency');
  const amount = toMinorBigInt(amountMinor, 'Source amount');
  const rate = toMinorBigInt(rateNano, 'FX rate nanounits');
  if (rate <= 0n) {
    throw new MonetaryPrecisionError('FX rate nanounits must be strictly positive.', 'INVALID_FX_RATE', 400);
  }

  const fromScale = 10n ** BigInt(resolveMinorUnits(fromCode, registry));
  const toScale = 10n ** BigInt(resolveMinorUnits(toCode, registry));

  const numerator = amount * rate * toScale;
  const denominator = FX_RATE_SCALE * fromScale;
  const converted = roundBigIntRatio(numerator, denominator, roundingMode);
  return createMoney(toSafeMinorNumber(converted, 'Converted amount'), toCode);
}

/**
 * Split a total minor-unit amount deterministically across positive integer weights
 * using the largest-remainder method so `sum(parts) === totalMinor` always holds.
 *
 * @param {number|bigint} totalMinor
 * @param {Array<number|bigint>} weights
 * @param {string} currency
 * @returns {Array<Readonly<{ minor: number, currency: string }>>}
 * @throws {MonetaryPrecisionError}
 */
export function allocateMoney(totalMinor, weights, currency) {
  const code = normalizeCurrencyCode(currency);
  const total = toMinorBigInt(totalMinor, 'Total amount');
  if (!Array.isArray(weights) || weights.length === 0) {
    throw new MonetaryPrecisionError('Allocation requires at least one positive weight.', 'INVALID_ALLOCATION_WEIGHTS', 400);
  }

  const weightBigs = weights.map((w, idx) => {
    const wb = toMinorBigInt(w, `Weight[${idx}]`);
    if (wb <= 0n) {
      throw new MonetaryPrecisionError('All allocation weights must be strictly positive.', 'INVALID_ALLOCATION_WEIGHTS', 400);
    }
    return wb;
  });

  const weightSum = weightBigs.reduce((acc, w) => acc + w, 0n);
  const sign = total < 0n ? -1n : 1n;
  const absTotal = total < 0n ? -total : total;

  const shares = weightBigs.map((w, idx) => {
    const num = absTotal * w;
    return {
      idx,
      base: num / weightSum,
      rem: num % weightSum,
    };
  });

  let remainder = absTotal - shares.reduce((acc, s) => acc + s.base, 0n);
  const ranked = [...shares].sort((a, b) => (b.rem > a.rem ? 1 : b.rem < a.rem ? -1 : a.idx - b.idx));
  for (let i = 0; i < ranked.length && remainder > 0n; i += 1) {
    ranked[i].base += 1n;
    remainder -= 1n;
  }

  return shares.map((s) => {
    const signed = s.base === 0n ? 0n : sign * s.base;
    return createMoney(toSafeMinorNumber(signed, `Allocation[${s.idx}]`), code);
  });
}
