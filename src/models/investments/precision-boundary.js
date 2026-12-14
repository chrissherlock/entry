/**
 * Investment Management Accounting-Precision Boundary (`src/models/investments/precision-boundary.js`).
 *
 * Implements exact BigInt scaled-integer operational math (8dp units, 6dp prices & FX)
 * and deterministic half-away-from-zero conversion into Entry.Books integer minor units
 * (cents) with strict multi-lot cent conservation (Issue #70).
 */

export const PRECISION_SCALES = Object.freeze({
  UNITS: 8,
  PRICE: 6,
  FX_RATE: 6,
  RATE: 8,
  DEFAULT_MINOR_DECIMALS: 2,
});

export function pow10BigInt(exp) {
  if (!Number.isInteger(exp) || exp < 0 || exp > 36) {
    throw new RangeError(`Invalid decimal scale: ${exp}`);
  }
  return 10n ** BigInt(exp);
}

/**
 * Parse a decimal string or number into an exact scaled BigInt without floating-point drift.
 */
export function parseScaledDecimal(value, scale) {
  const factor = pow10BigInt(scale);
  if (typeof value === 'bigint') return value * factor;
  const raw = String(value ?? '').trim();
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(raw)) {
    throw new Error(`Invalid decimal value "${value}"`);
  }
  const negative = raw.startsWith('-');
  const unsigned = raw.replace(/^[+-]/, '');
  const [intPart, fracPart = ''] = unsigned.split('.');
  if (fracPart.length > scale) {
    throw new Error(`Value "${value}" exceeds maximum precision of ${scale} decimal places.`);
  }
  const paddedFrac = fracPart.padEnd(scale, '0');
  const combined = BigInt(intPart) * factor + (paddedFrac ? BigInt(paddedFrac) : 0n);
  return negative ? -combined : combined;
}

/**
 * Format a scaled BigInt back to a fixed-scale decimal string.
 */
export function formatScaledDecimal(scaledValue, scale) {
  if (typeof scaledValue !== 'bigint') {
    throw new TypeError('scaledValue must be a BigInt');
  }
  const factor = pow10BigInt(scale);
  const negative = scaledValue < 0n;
  const abs = negative ? -scaledValue : scaledValue;
  const intPart = abs / factor;
  if (scale === 0) return `${negative ? '-' : ''}${intPart}`;
  const fracPart = (abs % factor).toString().padStart(scale, '0');
  return `${negative ? '-' : ''}${intPart}.${fracPart}`;
}

/**
 * Deterministic half-away-from-zero division: rounds exact rational `numerator / denominator`
 * to the nearest BigInt integer, tying away from zero (+0.5 -> +1, -0.5 -> -1).
 */
export function roundHalfAwayFromZero(numerator, denominator) {
  if (typeof numerator !== 'bigint' || typeof denominator !== 'bigint') {
    throw new TypeError('numerator and denominator must be BigInt');
  }
  if (denominator <= 0n) {
    throw new RangeError('denominator must be positive');
  }
  const negative = numerator < 0n;
  const absNum = negative ? -numerator : numerator;
  const quotient = absNum / denominator;
  const remainder = absNum % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;
  return negative ? -rounded : rounded;
}

/**
 * Convert an operational trade (units @ unitPrice * fxRate +/- fee) into exact
 * Entry.Books posting minor units (integer cents) at the posting boundary.
 */
export function computeTradeSettlementCents({
  side = 'BUY',
  units,
  unitPrice,
  fxRate = '1',
  feeCents = 0,
  currencyMinorDecimals = PRECISION_SCALES.DEFAULT_MINOR_DECIMALS,
} = {}) {
  const cleanSide = String(side || 'BUY').toUpperCase();
  if (cleanSide !== 'BUY' && cleanSide !== 'SELL') {
    throw new Error(`Unsupported trade side "${side}". Expected BUY or SELL.`);
  }
  const unitsScaled = parseScaledDecimal(units, PRECISION_SCALES.UNITS);
  const priceScaled = parseScaledDecimal(unitPrice, PRECISION_SCALES.PRICE);
  const fxScaled = parseScaledDecimal(fxRate, PRECISION_SCALES.FX_RATE);
  if (unitsScaled <= 0n) throw new Error('Trade units must be positive.');
  if (priceScaled < 0n) throw new Error('Trade unitPrice cannot be negative.');
  if (fxScaled <= 0n) throw new Error('FX rate must be positive.');

  const minorFactor = pow10BigInt(currencyMinorDecimals);
  const totalOperationalScale = pow10BigInt(
    PRECISION_SCALES.UNITS + PRECISION_SCALES.PRICE + PRECISION_SCALES.FX_RATE
  );

  // Gross consideration in functional currency minor units (single rounding at posting boundary)
  const grossMinorBig = roundHalfAwayFromZero(
    unitsScaled * priceScaled * fxScaled * minorFactor,
    totalOperationalScale
  );
  const grossCents = Number(grossMinorBig);
  const cleanFeeCents = Math.round(Number(feeCents || 0));
  if (!Number.isSafeInteger(grossCents) || !Number.isSafeInteger(cleanFeeCents) || cleanFeeCents < 0) {
    throw new Error('Computed settlement amount or fee is out of safe integer range.');
  }

  // BUY: total cash outflow = gross + fee (cost basis includes brokerage)
  // SELL: net cash proceeds = gross - fee
  const netSettlementCents = cleanSide === 'BUY' ? grossCents + cleanFeeCents : grossCents - cleanFeeCents;

  return {
    side: cleanSide,
    unitsScaled: unitsScaled.toString(),
    priceScaled: priceScaled.toString(),
    fxRateScaled: fxScaled.toString(),
    currencyMinorDecimals,
    grossCents,
    feeCents: cleanFeeCents,
    netSettlementCents,
  };
}

/**
 * Allocate total integer-cent disposal proceeds across multiple tax lots with
 * guaranteed exact cent conservation (zero rounding drift).
 */
export function allocateDisposalLotsToCents({ lots = [], totalProceedsCents = 0 } = {}) {
  if (!Array.isArray(lots) || lots.length === 0) {
    throw new Error('At least one disposal lot is required.');
  }
  const targetCents = BigInt(Math.round(Number(totalProceedsCents)));
  const parsedLots = lots.map((lot, idx) => {
    const u = parseScaledDecimal(lot.unitsDisposed, PRECISION_SCALES.UNITS);
    if (u <= 0n) throw new Error(`Lot #${idx + 1} unitsDisposed must be positive.`);
    const costCents = Math.round(Number(lot.costBasisCents || 0));
    return {
      lotId: lot.lotId ?? idx + 1,
      unitsScaled: u,
      costBasisCents: costCents,
    };
  });

  const totalUnits = parsedLots.reduce((acc, l) => acc + l.unitsScaled, 0n);
  let allocatedSum = 0n;
  const rawAllocations = parsedLots.map((l) => {
    const share = roundHalfAwayFromZero(targetCents * l.unitsScaled, totalUnits);
    allocatedSum += share;
    return { ...l, proceedsCents: share };
  });

  // Conserve exact totalProceedsCents by applying any sub-cent residual to the final lot
  const residual = targetCents - allocatedSum;
  rawAllocations[rawAllocations.length - 1].proceedsCents += residual;

  const allocations = rawAllocations.map((a) => {
    const proceeds = Number(a.proceedsCents);
    return {
      lotId: a.lotId,
      unitsScaled: a.unitsScaled.toString(),
      costBasisCents: a.costBasisCents,
      proceedsCents: proceeds,
      realizedGainLossCents: proceeds - a.costBasisCents,
    };
  });

  return {
    totalProceedsCents: Number(targetCents),
    roundingResidualCents: Number(residual),
    allocations,
  };
}

/**
 * Reconcile Entry.Investments subledger cost basis against Entry.Books GL control balance.
 */
export function reconcilePortfolioControlBalance({
  subledgerCostBasisCents = 0,
  glControlBalanceCents = 0,
  pendingOutboxNetCents = 0,
} = {}) {
  const sub = Math.round(Number(subledgerCostBasisCents));
  const gl = Math.round(Number(glControlBalanceCents));
  const pending = Math.round(Number(pendingOutboxNetCents));
  const rawVarianceCents = gl - sub;
  const unexplainedVarianceCents = gl + pending - sub;
  const status =
    unexplainedVarianceCents === 0
      ? pending === 0
        ? 'IN_BALANCE'
        : 'PENDING_OUTBOX'
      : 'OUT_OF_BALANCE';
  return {
    subledgerCostBasisCents: sub,
    glControlBalanceCents: gl,
    pendingOutboxNetCents: pending,
    rawVarianceCents,
    unexplainedVarianceCents,
    status,
  };
}
