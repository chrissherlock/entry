import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertPayrollSettlementCurrencyMatch,
  classifyLegacyPayrollCurrency,
  normalizePayrollCurrency,
} from '../../../../apps/payroll/payroll-currency.js';

test('Payroll currency normalization accepts supported ISO codes and rejects missing or unsupported values', () => {
  assert.equal(normalizePayrollCurrency(' aud '), 'AUD');
  assert.equal(normalizePayrollCurrency('USD'), 'USD');
  assert.equal(normalizePayrollCurrency(''), null);
  assert.equal(normalizePayrollCurrency(null), null);
  assert.equal(normalizePayrollCurrency('ZZZ'), null);
  assert.equal(normalizePayrollCurrency('XXX'), null);
  assert.equal(normalizePayrollCurrency('AUDD'), null);
});

test('legacy Payroll currency remains UNKNOWN when AUD came from an unverified migration default', () => {
  assert.equal(classifyLegacyPayrollCurrency({ currency: 'AUD', currencyVerified: 0 }), 'UNKNOWN');
  assert.equal(classifyLegacyPayrollCurrency({ currency: null, currencyVerified: 0 }), 'UNKNOWN');
  assert.equal(classifyLegacyPayrollCurrency({ currency: 'not-a-currency', currencyVerified: 1 }), 'UNKNOWN');
  assert.equal(classifyLegacyPayrollCurrency({ currency: 'AUD', currencyVerified: 1 }), 'AUD');
});

test('acknowledgement and settlement currency boundaries require exact verified equality', () => {
  assert.equal(assertPayrollSettlementCurrencyMatch({ sourceCurrency: 'AUD', targetCurrency: 'aud' }), 'AUD');
  assert.throws(
    () => assertPayrollSettlementCurrencyMatch({ sourceCurrency: 'AUD', targetCurrency: 'USD' }),
    (error) => error.code === 'PAYROLL_CURRENCY_MISMATCH'
  );
  assert.throws(
    () => assertPayrollSettlementCurrencyMatch({ sourceCurrency: 'AUD', targetCurrency: 'NZD' }),
    (error) => error.code === 'PAYROLL_CURRENCY_MISMATCH',
    'a reversal must preserve the originating currency'
  );
  assert.throws(
    () => assertPayrollSettlementCurrencyMatch({ sourceCurrency: null, targetCurrency: 'AUD' }),
    (error) => error.code === 'PAYROLL_CURRENCY_UNKNOWN'
  );
});
