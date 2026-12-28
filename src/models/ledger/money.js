/**
 * Books currency-aware minor-unit parsing, formatting, and fixed-point `Money`
 * adapter (`src/models/ledger/money.js`, #126).
 *
 * Delegates all arithmetic, rounding, FX, tax, and allocation logic to the
 * normative shared runtime engine (`packages/shared-runtime/money.js`) while
 * translating `MonetaryPrecisionError` into `LedgerError` for Books callers.
 */

import { LedgerError } from './ledger.js';
import * as sharedMoney from '../../../packages/shared-runtime/money.js';

export {
  DEFAULT_CURRENCY_MINOR_UNITS,
  ROUNDING_MODES,
  FX_RATE_SCALE,
  TAX_BPS_SCALE,
} from '../../../packages/shared-runtime/money.js';

function wrapLedgerError(fn) {
  return (...args) => {
    try {
      return fn(...args);
    } catch (error) {
      if (error instanceof sharedMoney.MonetaryPrecisionError) {
        throw new LedgerError(error.message, error.status || 400, error.code);
      }
      throw error;
    }
  };
}

export const normalizeCurrencyCode = wrapLedgerError(sharedMoney.normalizeCurrencyCode);
export const resolveMinorUnits = wrapLedgerError(sharedMoney.resolveMinorUnits);
export const toMinorBigInt = wrapLedgerError(sharedMoney.toMinorBigInt);
export const toSafeMinorNumber = wrapLedgerError(sharedMoney.toSafeMinorNumber);
export const parseDecimalToMinorBigInt = wrapLedgerError(sharedMoney.parseDecimalToMinorBigInt);
export const parseAmountToMinorUnits = wrapLedgerError(sharedMoney.parseAmountToMinorUnits);
export const assertPositiveMinorInt = wrapLedgerError(sharedMoney.assertPositiveMinorInt);
export const assertNonNegativeMinorInt = wrapLedgerError(sharedMoney.assertNonNegativeMinorInt);
export const parsePositiveMinor = wrapLedgerError(sharedMoney.parsePositiveMinor);
export const parseNonNegativeMinor = wrapLedgerError(sharedMoney.parseNonNegativeMinor);
export const formatMinorUnits = wrapLedgerError(sharedMoney.formatMinorUnits);
export const roundBigIntRatio = wrapLedgerError(sharedMoney.roundBigIntRatio);
export const createMoney = wrapLedgerError(sharedMoney.createMoney);
export const assertSameCurrency = wrapLedgerError(sharedMoney.assertSameCurrency);
export const addMoney = wrapLedgerError(sharedMoney.addMoney);
export const subtractMoney = wrapLedgerError(sharedMoney.subtractMoney);
export const negateMoney = wrapLedgerError(sharedMoney.negateMoney);
export const sumMoney = wrapLedgerError(sharedMoney.sumMoney);
export const calculateTaxMinor = wrapLedgerError(sharedMoney.calculateTaxMinor);
export const convertMoneyWithFxRate = wrapLedgerError(sharedMoney.convertMoneyWithFxRate);
export const allocateMoney = wrapLedgerError(sharedMoney.allocateMoney);
