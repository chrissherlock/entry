const SUPPORTED_CURRENCY_CODES = new Set(Intl.supportedValuesOf('currency'));

export function normalizePayrollCurrency(value) {
  if (typeof value !== 'string') return null;
  const currency = value.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency) || !SUPPORTED_CURRENCY_CODES.has(currency)) return null;
  try {
    new Intl.NumberFormat('en-US', { style: 'currency', currency });
    return currency;
  } catch {
    return null;
  }
}

export function classifyLegacyPayrollCurrency({ currency, currencyVerified = false } = {}) {
  if (currencyVerified !== true && Number(currencyVerified) !== 1) return 'UNKNOWN';
  return normalizePayrollCurrency(currency) || 'UNKNOWN';
}

export function assertPayrollSettlementCurrencyMatch({ sourceCurrency, targetCurrency } = {}) {
  const source = normalizePayrollCurrency(sourceCurrency);
  const target = normalizePayrollCurrency(targetCurrency);
  if (!source || !target) {
    const error = new Error('Payroll currency is missing or unverified; cross-boundary processing is blocked.');
    error.code = 'PAYROLL_CURRENCY_UNKNOWN';
    throw error;
  }
  if (source !== target) {
    const error = new Error('Payroll currency does not match the originating ledger/run currency.');
    error.code = 'PAYROLL_CURRENCY_MISMATCH';
    throw error;
  }
  return source;
}
