import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';
import { FX_RATE_IDENTITY_NANOS, createFx } from '../../../src/models/finance/fx.js';

test('FX service manages currencies, rates, CSV imports, lookups, and default FX accounts', () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  try {
    const ledger = createLedger(db);
    const fx = createFx(db, ledger);
    const activeLedger = ledger.resolveLedger();

    const currencies = fx.listCurrencies();
    assert.ok(currencies.some((c) => c.code === 'AUD' && c.minorUnits === 2));
    assert.ok(currencies.some((c) => c.code === 'JPY' && c.minorUnits === 0));
    assert.ok(currencies.some((c) => c.code === 'KWD' && c.minorUnits === 3));

    const custom = fx.upsertCurrency({
      code: 'FJD',
      name: 'Fijian Dollar',
      symbol: 'FJ$',
      minorUnits: 2,
    });
    assert.equal(custom.code, 'FJD');
    assert.equal(fx.setCurrencyActive('FJD', false).isActive, false);

    const baseCode = activeLedger.baseCurrency || activeLedger.currency || 'AUD';
    const quoteCode = baseCode === 'USD' ? 'EUR' : 'USD';

    const r1 = fx.recordExchangeRate(activeLedger.id, {
      baseCurrency: baseCode,
      quoteCurrency: quoteCode,
      rateDate: '2026-01-10',
      rate: '1.50',
      rateType: 'spot',
    });
    assert.equal(r1.rateNanos, 1_500_000_000);

    // Exact match
    const exact = fx.lookupExchangeRate(activeLedger.id, quoteCode, '2026-01-10', {
      baseCurrency: baseCode,
    });
    assert.equal(exact.rateNanos, 1_500_000_000);
    assert.equal(exact.exactDateMatch, true);

    // Prior-date fallback
    const prior = fx.lookupExchangeRate(activeLedger.id, quoteCode, '2026-01-20', {
      baseCurrency: baseCode,
    });
    assert.equal(prior.rateDate, '2026-01-10');
    assert.equal(prior.exactDateMatch, false);

    // Identity lookup
    const identity = fx.lookupExchangeRate(activeLedger.id, baseCode, '2026-01-20', {
      baseCurrency: baseCode,
    });
    assert.equal(identity.rateNanos, FX_RATE_IDENTITY_NANOS);

    // Inverse lookup
    const inverted = fx.lookupExchangeRate(activeLedger.id, baseCode, '2026-01-10', {
      baseCurrency: quoteCode,
    });
    assert.equal(inverted.inverted, true);
    assert.equal(inverted.rateNanos, 666_666_667);

    // CSV import
    const csv = [
      'rate_date,quote_currency,rate,rate_type,source',
      '2026-01-31,JPY,0.0105,period_end,rba',
      `2026-01-31,${quoteCode},1.52,period_end,rba`,
    ].join('\n');
    const imported = fx.importExchangeRatesCsv(activeLedger.id, csv);
    assert.equal(imported.importedCount, 2);

    // End-to-end amount conversion (decimal string and integer minor units)
    const conv = fx.convertAmount(activeLedger.id, {
      amount: '10000',
      fromCurrency: 'JPY',
      toCurrency: baseCode,
      rateDate: '2026-01-31',
      rateType: 'period_end',
    });
    assert.equal(conv.fromMinor, 10_000);
    assert.equal(conv.toMinor, 10_500);
    assert.equal(conv.toFormatted, '105.00');

    const convFromMinor = fx.convertAmount(activeLedger.id, {
      amountMinor: 10_000,
      fromCurrency: 'JPY',
      toCurrency: baseCode,
      rateDate: '2026-01-31',
      rateType: 'period_end',
    });
    assert.equal(convFromMinor.toMinor, 10_500);

    // Reject coerced / non-integer amountMinor inputs
    for (const badMinor of ['', true, false, '10000', 12.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(
        () =>
          fx.convertAmount(activeLedger.id, {
            amountMinor: badMinor,
            fromCurrency: 'JPY',
            toCurrency: baseCode,
            rateDate: '2026-01-31',
            rateType: 'period_end',
          }),
        /amountMinor must be a safe integer/i
      );
    }

    // RBAC denial check for unprivileged actor
    const restrictedActor = { id: 99, role: 'viewer', permissions: ['ledger.view'] };
    assert.throws(
      () =>
        fx.recordExchangeRate(
          activeLedger.id,
          {
            baseCurrency: baseCode,
            quoteCurrency: quoteCode,
            rateDate: '2026-02-01',
            rate: '1.55',
          },
          restrictedActor
        ),
      /Insufficient permissions/
    );

    // Default FX Gain/Loss account seeding is idempotent
    const firstSeed = fx.ensureLedgerFxAccounts(activeLedger.id);
    assert.equal(firstSeed.length, 4);
    const secondSeed = fx.ensureLedgerFxAccounts(activeLedger.id);
    assert.equal(secondSeed.length, 0);
  } finally {
    db.close();
  }
});
