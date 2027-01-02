/**
 * Shared runtime primitives (`packages/shared-runtime/index.js`, #918).
 *
 * Depends strictly on Node.js built-ins; never imports from `src/` or `apps/`.
 */

export { utcNowIso, runInTransaction, withTransaction } from './sqlite.js';
export { HttpError, normalizeHttpError } from './http-error.js';
export { validateDate } from './date-validation.js';
export { hashPassword, verifyPassword } from './password.js';
export {
  registerTracingBridge,
  getCurrentTraceContext,
  serializeCurrentTraceContext,
  recordCurrentTraceEvent,
  runWithCurrentTraceSpan,
  runWithTraceContext,
} from './tracing-bridge.js';
export {
  DEFAULT_CURRENCY_MINOR_UNITS,
  ROUNDING_MODES,
  FX_RATE_SCALE,
  TAX_BPS_SCALE,
  MonetaryPrecisionError,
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
export {
  FIXED_POINT_SCALE,
  QUANTITY_SCALE,
  roundHalfUpBigInt,
  roundSymmetricCents,
  decimalToFixedPoint,
  rateBpsToMonthlyFixed,
  annualRateToMonthlyFixed,
  mulFixedPoint,
  divFixedPoint,
  powFixedPoint,
  discountAmountFixed,
  presentValueAnnuityFixed,
  presentValueCashFlowsScaled,
  presentValueCashFlowsFixed,
  amortizingPaymentFixed,
  solvePeriodicRateBisectionFixed,
  fixedPointToNumber,
  parseQuantityScaled,
  multiplyCentsByScaledQuantity,
  divideCentsByScaledQuantity,
} from './fixed-point-finance.js';

export { runWithBusinessActionId, getCurrentBusinessActionId } from './business-action-context.js';
