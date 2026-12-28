/**
 * Exact 18-decimal `BigInt` fixed-point financial math primitives (`#155`, `#126`).
 *
 * Replaces IEEE-754 floating-point `Math.pow` and asymmetric `Math.round` across
 * Lease (AASB 16 / ASC 842), Loan (EIR / amortising payment / modification PV),
 * and Ledger (itemised quantity × unit price) money paths.
 *
 * Zero imports from `src/` or `apps/`.
 */

import {
  ROUNDING_MODES,
  roundBigIntRatio,
  toMinorBigInt,
  toSafeMinorNumber,
} from './money.js';

export const FIXED_POINT_SCALE = 1_000_000_000_000_000_000n; // 10^18
export const QUANTITY_SCALE = 10_000n; // 4 decimal places for itemised receipt quantities

/**
 * Symmetric half-away-from-zero rounding for `BigInt` ratios:
 * `roundHalfUpBigInt(5n, 2n) === 3n` and `roundHalfUpBigInt(-5n, 2n) === -3n`.
 *
 * @param {bigint} numerator
 * @param {bigint} denominator
 * @returns {bigint}
 */
export function roundHalfUpBigInt(numerator, denominator) {
  return roundBigIntRatio(numerator, denominator, ROUNDING_MODES.HALF_UP);
}

/**
 * Symmetric half-away-from-zero rounding to an integer safe `Number` (replaces
 * asymmetric `Math.round` on monetary values).
 *
 * @param {number|bigint} value
 * @returns {number}
 */
export function roundSymmetricCents(value) {
  if (typeof value === 'bigint') return toSafeMinorNumber(value, 'Cents');
  const num = Number(value);
  if (!Number.isFinite(num) || num === 0) return 0;
  const fixed = decimalToFixedPoint(num);
  return toSafeMinorNumber(roundHalfUpBigInt(fixed, FIXED_POINT_SCALE), 'Cents');
}

/**
 * Convert a decimal string, `BigInt`, or finite `Number` into a scaled `BigInt`
 * at `scale` (default `10^18`) using exact string digit parsing.
 *
 * @param {string|number|bigint} value
 * @param {bigint} [scale=FIXED_POINT_SCALE]
 * @returns {bigint}
 */
export function decimalToFixedPoint(value, scale = FIXED_POINT_SCALE) {
  if (typeof value === 'bigint') return value * scale;
  if (value === null || value === undefined || value === '') return 0n;

  let raw;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value === 0) return 0n;
    raw = String(value);
    if (/[eE]/.test(raw)) {
      // Expand scientific notation cleanly without .toFixed()
      const [mantissa, expStr] = raw.toLowerCase().split('e');
      const exp = Number(expStr);
      const neg = mantissa.startsWith('-');
      const unsigned = neg ? mantissa.slice(1) : mantissa;
      const [intPart, fracPart = ''] = unsigned.split('.');
      const digits = intPart + fracPart;
      const decimalPos = intPart.length + exp;
      if (decimalPos <= 0) {
        raw = `${neg ? '-' : ''}0.${'0'.repeat(-decimalPos)}${digits}`;
      } else if (decimalPos >= digits.length) {
        raw = `${neg ? '-' : ''}${digits}${'0'.repeat(decimalPos - digits.length)}`;
      } else {
        raw = `${neg ? '-' : ''}${digits.slice(0, decimalPos)}.${digits.slice(decimalPos)}`;
      }
    }
  } else {
    raw = String(value).trim();
  }

  const m = raw.match(/^([+-])?(\d+)(?:\.(\d+))?$/);
  if (!m) return 0n;
  const sign = m[1] === '-' ? -1n : 1n;
  const whole = BigInt(m[2]);
  const fracStr = m[3] || '';
  const scaleDigits = scale.toString().length - 1;
  let scaledFrac;
  if (fracStr.length <= scaleDigits) {
    scaledFrac = BigInt(fracStr.padEnd(scaleDigits, '0') || '0');
  } else {
    const extra = fracStr.length - scaleDigits;
    scaledFrac = roundHalfUpBigInt(BigInt(fracStr), 10n ** BigInt(extra));
  }
  const absVal = whole * scale + scaledFrac;
  return absVal === 0n ? 0n : sign * absVal;
}

/**
 * Convert an annual basis-point rate (e.g. `600` = 6.00%) to a monthly `10^18` fixed-point rate.
 *
 * @param {number|bigint} annualRateBps
 * @returns {bigint}
 */
export function rateBpsToMonthlyFixed(annualRateBps) {
  const bps = typeof annualRateBps === 'bigint' ? annualRateBps : BigInt(roundSymmetricCents(annualRateBps));
  return roundHalfUpBigInt(bps * FIXED_POINT_SCALE, 120_000n);
}

/**
 * Convert an annual decimal rate (e.g. `0.06` = 6.00%) to a monthly `10^18` fixed-point rate.
 *
 * @param {number|string|bigint} annualRateDecimal
 * @returns {bigint}
 */
export function annualRateToMonthlyFixed(annualRateDecimal) {
  return roundHalfUpBigInt(decimalToFixedPoint(annualRateDecimal), 12n);
}

/**
 * Multiply two `10^18` fixed-point numbers with symmetric half-up rounding.
 *
 * @param {bigint} aFixed
 * @param {bigint} bFixed
 * @returns {bigint}
 */
export function mulFixedPoint(aFixed, bFixed) {
  return roundHalfUpBigInt(aFixed * bFixed, FIXED_POINT_SCALE);
}

/**
 * Divide two `10^18` fixed-point numbers with symmetric half-up rounding.
 *
 * @param {bigint} aFixed
 * @param {bigint} bFixed
 * @returns {bigint}
 */
export function divFixedPoint(aFixed, bFixed) {
  return roundHalfUpBigInt(aFixed * FIXED_POINT_SCALE, bFixed);
}

/**
 * Compute `baseFixed^exponent` at `10^18` fixed-point scale using binary exponentiation.
 *
 * @param {bigint} baseFixed - Base scaled by `FIXED_POINT_SCALE`.
 * @param {number} exponent - Non-negative integer exponent.
 * @returns {bigint}
 */
export function powFixedPoint(baseFixed, exponent) {
  let exp = Math.max(0, Math.trunc(Number(exponent) || 0));
  let result = FIXED_POINT_SCALE;
  let base = baseFixed;
  while (exp > 0) {
    if (exp & 1) {
      result = mulFixedPoint(result, base);
    }
    exp >>= 1;
    if (exp > 0) {
      base = mulFixedPoint(base, base);
    }
  }
  return result;
}

/**
 * Discount a single future amount (`amountCents`) over `periods` at `periodicRateFixed`,
 * rounding once to integer cents at the boundary.
 *
 * @param {number|bigint} amountCents
 * @param {bigint} periodicRateFixed
 * @param {number} periods
 * @returns {number}
 */
export function discountAmountFixed(amountCents, periodicRateFixed, periods) {
  const amt = toMinorBigInt(amountCents, 'Future amount');
  const n = Math.max(0, Math.trunc(Number(periods) || 0));
  if (amt === 0n || n === 0 || periodicRateFixed === 0n) {
    return toSafeMinorNumber(amt, 'Discounted amount');
  }
  const factor = powFixedPoint(FIXED_POINT_SCALE + periodicRateFixed, n);
  return toSafeMinorNumber(roundHalfUpBigInt(amt * FIXED_POINT_SCALE, factor), 'Discounted amount');
}

/**
 * Compute present value of an annuity (`paymentCents` over `periods` at `periodicRateFixed`),
 * accumulating in exact `10^18` fixed-point and rounding once to cents at the boundary.
 *
 * @param {number|bigint} paymentCents
 * @param {bigint} periodicRateFixed
 * @param {number} periods
 * @param {boolean} [inAdvance=false]
 * @returns {number}
 */
export function presentValueAnnuityFixed(paymentCents, periodicRateFixed, periods, inAdvance = false) {
  const n = Math.max(0, Math.trunc(Number(periods) || 0));
  const pmt = toMinorBigInt(paymentCents, 'Payment');
  if (n === 0 || pmt === 0n) return 0;
  if (periodicRateFixed === 0n) {
    return toSafeMinorNumber(pmt * BigInt(n), 'Annuity PV');
  }

  const onePlusR = FIXED_POINT_SCALE + periodicRateFixed;
  let totalScaled = 0n;
  let discountDenom = FIXED_POINT_SCALE;

  for (let t = 1; t <= n; t += 1) {
    if (inAdvance) {
      if (t > 1) discountDenom = mulFixedPoint(discountDenom, onePlusR);
    } else {
      discountDenom = mulFixedPoint(discountDenom, onePlusR);
    }
    totalScaled += roundHalfUpBigInt(pmt * FIXED_POINT_SCALE * FIXED_POINT_SCALE, discountDenom);
  }

  return toSafeMinorNumber(roundHalfUpBigInt(totalScaled, FIXED_POINT_SCALE), 'Annuity PV');
}

/**
 * Compute present value of an array of period cash flows (`cashFlowsCents[t]` at period `t + 1`),
 * accumulating in exact `10^18` fixed-point and rounding once to cents at the boundary.
 *
 * @param {Array<number|bigint>} cashFlowsCents
 * @param {bigint} periodicRateFixed
 * @param {{ inAdvance?: boolean }} [options={}]
 * @returns {bigint} Present value in `10^18`-scaled cents (divide by `FIXED_POINT_SCALE` once at posting boundary).
 */
export function presentValueCashFlowsScaled(cashFlowsCents, periodicRateFixed, { inAdvance = false } = {}) {
  const onePlusR = FIXED_POINT_SCALE + periodicRateFixed;
  let totalScaled = 0n;
  let discountDenom = FIXED_POINT_SCALE;

  for (let t = 0; t < cashFlowsCents.length; t += 1) {
    if (inAdvance) {
      if (t > 0) discountDenom = mulFixedPoint(discountDenom, onePlusR);
    } else {
      discountDenom = mulFixedPoint(discountDenom, onePlusR);
    }
    const cf = toMinorBigInt(cashFlowsCents[t], `CashFlow[${t}]`);
    totalScaled += roundHalfUpBigInt(cf * FIXED_POINT_SCALE * FIXED_POINT_SCALE, discountDenom);
  }
  return totalScaled;
}

/**
 * Compute present value of period cash flows rounded once to integer cents.
 *
 * @param {Array<number|bigint>} cashFlowsCents
 * @param {bigint} periodicRateFixed
 * @param {{ inAdvance?: boolean }} [options={}]
 * @returns {number}
 */
export function presentValueCashFlowsFixed(cashFlowsCents, periodicRateFixed, options = {}) {
  const scaled = presentValueCashFlowsScaled(cashFlowsCents, periodicRateFixed, options);
  return toSafeMinorNumber(roundHalfUpBigInt(scaled, FIXED_POINT_SCALE), 'Cash flows PV');
}

/**
 * Compute level amortising payment in cents using exact `10^18` fixed-point math.
 *
 * @param {number|bigint} principalCents
 * @param {bigint} periodicRateFixed
 * @param {number} periods
 * @returns {number}
 */
export function amortizingPaymentFixed(principalCents, periodicRateFixed, periods) {
  const prin = toMinorBigInt(principalCents, 'Principal');
  const n = Math.max(1, Math.trunc(Number(periods) || 1));
  if (prin <= 0n) return 0;
  if (periodicRateFixed === 0n) {
    return toSafeMinorNumber(roundHalfUpBigInt(prin, BigInt(n)), 'Amortizing payment');
  }
  const factor = powFixedPoint(FIXED_POINT_SCALE + periodicRateFixed, n);
  const numerator = prin * periodicRateFixed * factor;
  const denominator = (factor - FIXED_POINT_SCALE) * FIXED_POINT_SCALE;
  return toSafeMinorNumber(roundHalfUpBigInt(numerator, denominator), 'Amortizing payment');
}

/**
 * Solve for the periodic discount rate (at `10^18` fixed-point scale) equating
 * `PV(cashFlowsCents, r)` to `targetCents` via pure `BigInt` bisection.
 *
 * @param {number|bigint} targetCents
 * @param {Array<number|bigint>} cashFlowsCents
 * @param {{ loFixed?: bigint, hiFixed?: bigint, iterations?: number }} [options={}]
 * @returns {bigint}
 */
export function solvePeriodicRateBisectionFixed(
  targetCents,
  cashFlowsCents,
  { loFixed = 0n, hiFixed = FIXED_POINT_SCALE / 2n, iterations = 72 } = {}
) {
  const targetScaled = toMinorBigInt(targetCents, 'Target PV') * FIXED_POINT_SCALE;
  let lo = loFixed;
  let hi = hiFixed;

  for (let i = 0; i < iterations; i += 1) {
    const mid = (lo + hi) / 2n;
    const pvScaled = presentValueCashFlowsScaled(cashFlowsCents, mid);
    if (pvScaled > targetScaled) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2n;
}

/**
 * Convert a `10^18` fixed-point ratio to a finite JavaScript `Number` rounded to
 * `decimals` places without using `Number.prototype.toFixed`.
 *
 * @param {bigint} fixedVal
 * @param {number} [decimals=6]
 * @returns {number}
 */
export function fixedPointToNumber(fixedVal, decimals = 6) {
  const d = Math.max(0, Math.min(12, Math.trunc(Number(decimals) || 0)));
  const factor = 10n ** BigInt(d);
  const scaled = roundHalfUpBigInt(fixedVal * factor, FIXED_POINT_SCALE);
  if (scaled === 0n) return 0;
  const neg = scaled < 0n;
  const abs = neg ? -scaled : scaled;
  if (d === 0) return Number(scaled);
  const digits = abs.toString().padStart(d + 1, '0');
  const splitAt = digits.length - d;
  return Number(`${neg ? '-' : ''}${digits.slice(0, splitAt)}.${digits.slice(splitAt)}`);
}

/**
 * Parse a positive decimal quantity into exact `10_000`-scaled `BigInt` units (4 decimal places).
 *
 * @param {string|number} rawQuantity
 * @returns {bigint}
 */
export function parseQuantityScaled(rawQuantity) {
  return decimalToFixedPoint(rawQuantity, QUANTITY_SCALE);
}

/**
 * Multiply integer cents by a `10_000`-scaled quantity using exact `BigInt` half-up rounding.
 *
 * @param {number|bigint} unitPriceCents
 * @param {bigint} quantityScaled
 * @returns {number}
 */
export function multiplyCentsByScaledQuantity(unitPriceCents, quantityScaled) {
  const price = toMinorBigInt(unitPriceCents, 'Unit price');
  return toSafeMinorNumber(roundHalfUpBigInt(price * quantityScaled, QUANTITY_SCALE), 'Line total');
}

/**
 * Divide integer line-total cents by a `10_000`-scaled quantity using exact `BigInt` half-up rounding.
 *
 * @param {number|bigint} lineTotalCents
 * @param {bigint} quantityScaled
 * @returns {number}
 */
export function divideCentsByScaledQuantity(lineTotalCents, quantityScaled) {
  const total = toMinorBigInt(lineTotalCents, 'Line total');
  return toSafeMinorNumber(roundHalfUpBigInt(total * QUANTITY_SCALE, quantityScaled), 'Unit price');
}
