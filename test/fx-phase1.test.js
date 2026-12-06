import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { createApp } from '../src/app.js';
import { createDatabase } from '../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../src/models/ledger/ledger.js';
import { actorHasPermission } from '../src/models/auth/permissions.js';
import { createFxRouter } from '../src/controllers/fx.js';
import {
  addMoney,
  assertNonNegativeMinorInt,
  assertPositiveMinorInt,
  createMoney,
  formatMinorUnits,
  negateMoney,
  parseAmountToMinorUnits,
  parseNonNegativeMinor,
  parsePositiveMinor,
  subtractMoney,
  sumMoney,
} from '../src/models/ledger/accounting-helpers.js';
import {
  FX_RATE_IDENTITY_NANOS,
  convertBaseToForeignMinor,
  convertForeignToBaseMinor,
  createFx,
  formatFxRateFromNanos,
  invertFxRateNanos,
  parseFxRateToNanos,
  roundHalfEvenBigInt,
} from '../src/models/finance/fx.js';

test('Money helpers parse and format 0-, 2-, and 3-decimal currencies strictly', () => {
  assert.equal(parseAmountToMinorUnits('100.50', 'AUD'), 10050);
  assert.equal(parseAmountToMinorUnits('-0.05', 'AUD'), -5);
  assert.equal(parseAmountToMinorUnits('10000', 'JPY'), 10000);
  assert.equal(parseAmountToMinorUnits('12.345', 'KWD'), 12345);

  assert.throws(() => parseAmountToMinorUnits('10.50', 'JPY'), /0 decimal places/);
  assert.throws(() => parseAmountToMinorUnits('12.3456', 'KWD'), /3 decimal places/);
  assert.throws(() => parsePositiveMinor('0.00', 'AUD'), /greater than zero/);
  assert.equal(parseNonNegativeMinor('', 'AUD'), 0);

  assert.equal(formatMinorUnits(10050, 'AUD'), '100.50');
  assert.equal(formatMinorUnits(-5, 'AUD'), '-0.05');
  assert.equal(formatMinorUnits(10000, 'JPY'), '10000');
  assert.equal(formatMinorUnits(5, 'KWD'), '0.005');

  const a = createMoney(500, 'AUD');
  const b = createMoney(250, 'AUD');
  const u = createMoney(100, 'USD');
  assert.deepEqual(addMoney(a, b), { minor: 750, currency: 'AUD' });
  assert.deepEqual(subtractMoney(a, b), { minor: 250, currency: 'AUD' });
  assert.deepEqual(negateMoney(a), { minor: -500, currency: 'AUD' });
  assert.deepEqual(sumMoney([a, b], 'AUD'), { minor: 750, currency: 'AUD' });
  assert.throws(() => addMoney(a, u), /currency mismatch/i);
});

test('BigInt FX engine enforces exact half-to-even rounding across decimal precisions', () => {
  assert.equal(roundHalfEvenBigInt(5n, 2n), 2n);
  assert.equal(roundHalfEvenBigInt(7n, 2n), 4n);
  assert.equal(roundHalfEvenBigInt(-5n, 2n), -2n);
  assert.equal(roundHalfEvenBigInt(-7n, 2n), -4n);

  assert.equal(parseFxRateToNanos('1.54321'), 1_543_210_000);
  assert.equal(parseFxRateToNanos('0.0105'), 10_500_000);
  assert.equal(formatFxRateFromNanos(1_543_210_000), '1.54321');
  assert.equal(invertFxRateNanos(1_500_000_000), 666_666_667);

  // 10,000 JPY (0 dec) * 0.0105 AUD/JPY = 105.00 AUD (2 dec)
  assert.equal(convertForeignToBaseMinor(10_000, 10_500_000, 0, 2), 10_500);
  assert.equal(convertBaseToForeignMinor(10_500, 10_500_000, 0, 2), 10_000);

  // 100.000 KWD (3 dec) * 5.00 AUD/KWD = 500.00 AUD (2 dec)
  assert.equal(convertForeignToBaseMinor(100_000, 5_000_000_000, 3, 2), 50_000);

  // Half-to-even tie: 100.00 USD * 1.00005 -> 10000.5 -> 10000 (even)
  assert.equal(convertForeignToBaseMinor(10_000, 1_000_050_000, 2, 2), 10_000);
  // Half-to-even tie: 100.01 USD * 1.00005 -> 10001.50005 -> 10002
  assert.equal(convertForeignToBaseMinor(10_001, 1_000_050_000, 2, 2), 10_002);
});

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

test('assertPositiveMinorInt and parsePositiveMinor separate integers from decimal amounts', () => {
  assert.equal(parsePositiveMinor('100', 'AUD'), 10000);
  assert.equal(parsePositiveMinor(100, 'AUD'), 10000);
  assert.equal(parsePositiveMinor('100', 'JPY'), 100);
  assert.equal(assertPositiveMinorInt(100, 'Line amount'), 100);
  assert.equal(assertNonNegativeMinorInt(0, 'Tax amount'), 0);
  assert.equal(assertNonNegativeMinorInt(250, 'Tax amount'), 250);

  assert.throws(() => assertPositiveMinorInt(0, 'Line amount'), /positive integer/i);
  assert.throws(() => assertPositiveMinorInt(-5, 'Line amount'), /positive integer/i);
  assert.throws(() => assertPositiveMinorInt(12.5, 'Line amount'), /positive integer/i);
  assert.throws(() => assertPositiveMinorInt('100', 'Line amount'), /positive integer/i);
  assert.throws(() => assertNonNegativeMinorInt(-1, 'Tax amount'), /non-negative integer/i);
  assert.throws(() => assertNonNegativeMinorInt('0', 'Tax amount'), /non-negative integer/i);
});

test('Mounted /api/v1 FX endpoints work end-to-end through createApp with auth and audit logging', async () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  const ledger = createLedger(db);
  const activeLedger = ledger.resolveLedger();
  const baseCode = activeLedger.baseCurrency || activeLedger.currency || 'AUD';
  const quoteCode = baseCode === 'USD' ? 'EUR' : 'USD';

  const app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  try {
    const { port } = server.address();
    const origin = `http://127.0.0.1:${port}`;
    const baseUrl = `${origin}/api/v1`;

    // 1. Unauthenticated requests are rejected with 401
    assert.equal((await fetch(`${baseUrl}/currencies`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/fx/rates`)).status, 401);
    assert.equal(
      (await fetch(`${baseUrl}/fx/rates/lookup?quoteCurrency=${quoteCode}&rateDate=2026-03-05`)).status,
      401
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/fx/convert`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin },
          body: JSON.stringify({ amount: '100', fromCurrency: quoteCode, rateDate: '2026-03-05' }),
        })
      ).status,
      401
    );

    // 2. Authenticate as default admin via /api/v1/auth/login
    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ username: 'admin', password: 'admin', duty: 'operator' }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get('set-cookie');
    assert.ok(setCookie, 'Expected session cookie from /api/v1/auth/login');
    const cookie = setCookie.split(';')[0];
    const authHeaders = {
      'content-type': 'application/json',
      cookie,
      origin,
    };

    // 3. GET /api/v1/currencies & PUT /api/v1/currencies/:code
    const currRes = await fetch(`${baseUrl}/currencies`, { headers: { cookie } });
    assert.equal(currRes.status, 200);
    const currBody = await currRes.json();
    assert.ok(currBody.currencies.some((c) => c.code === 'AUD' && c.minorUnits === 2));
    assert.ok(currBody.currencies.some((c) => c.code === 'JPY' && c.minorUnits === 0));

    const upsertRes = await fetch(`${baseUrl}/currencies/FJD`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ name: 'Fijian Dollar', symbol: 'FJ$', minorUnits: 2 }),
    });
    assert.equal(upsertRes.status, 200);
    assert.equal((await upsertRes.json()).currency.code, 'FJD');

    // 4. POST /api/v1/fx/rates, GET /api/v1/fx/rates, static GET /api/v1/fx/rates/lookup
    const createRes = await fetch(`${baseUrl}/fx/rates`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        baseCurrency: baseCode,
        quoteCurrency: quoteCode,
        rateDate: '2026-03-01',
        rate: '1.55',
        rateType: 'spot',
      }),
    });
    assert.equal(createRes.status, 201);
    const createdRate = (await createRes.json()).rate;
    assert.equal(createdRate.rateNanos, 1_550_000_000);

    const listRes = await fetch(`${baseUrl}/fx/rates?quoteCurrency=${quoteCode}`, {
      headers: { cookie },
    });
    assert.equal(listRes.status, 200);
    assert.equal((await listRes.json()).rates.length, 1);

    const lookupRes = await fetch(
      `${baseUrl}/fx/rates/lookup?quoteCurrency=${quoteCode}&rateDate=2026-03-05&baseCurrency=${baseCode}`,
      { headers: { cookie } }
    );
    assert.equal(lookupRes.status, 200);
    const lookupBody = await lookupRes.json();
    assert.equal(lookupBody.rate.rateNanos, 1_550_000_000);
    assert.equal(lookupBody.rate.exactDateMatch, false);

    // 5. POST /api/v1/fx/rates/import & POST /api/v1/fx/convert
    const importRes = await fetch(`${baseUrl}/fx/rates/import`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        csv: 'rate_date,quote_currency,rate,rate_type\n2026-03-31,JPY,0.0105,period_end',
      }),
    });
    assert.equal(importRes.status, 201);
    assert.equal((await importRes.json()).importedCount, 1);

    const convertRes = await fetch(`${baseUrl}/fx/convert`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        amount: '10000',
        fromCurrency: 'JPY',
        toCurrency: baseCode,
        rateDate: '2026-03-31',
        rateType: 'period_end',
      }),
    });
    assert.equal(convertRes.status, 200);
    const convBody = await convertRes.json();
    assert.equal(convBody.conversion.toMinor, 10_500);
    assert.equal(convBody.conversion.toFormatted, '105.00');

    // 6. DELETE /api/v1/fx/rates/:id
    const delRes = await fetch(`${baseUrl}/fx/rates/${createdRate.id}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    assert.equal(delRes.status, 200);
    assert.equal((await delRes.json()).deleted, true);

    // 7. Verify audit trail recorded all FX mutations
    const auditActions = db
      .prepare("SELECT action FROM audit_logs WHERE action LIKE 'fx.%' ORDER BY id ASC")
      .all()
      .map((r) => r.action);
    assert.deepEqual(auditActions, [
      'fx.currency_upsert',
      'fx.rate_record',
      'fx.rate_import_csv',
      'fx.rate_delete',
    ]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test('FX router RBAC middleware enforces ledger.view on reads and fx.rates.manage on writes', async () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  const ledger = createLedger(db);
  const fx = createFx(db, ledger);
  const activeLedger = ledger.resolveLedger();

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = req.headers['x-test-role'];
    if (role === 'viewer') {
      req.user = { id: 2, role: 'viewer', permissions: ['ledger.view'] };
    } else if (role === 'noperm') {
      req.user = { id: 3, role: 'restricted', permissions: [] };
    }
    next();
  });

  const requireAuth = (req, res, next) => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    next();
  };

  const requirePermission = (perm) => (req, res, next) => {
    if (!actorHasPermission(req.user, perm)) {
      res.status(403).json({ error: `Missing permission: ${perm}` });
      return;
    }
    next();
  };

  app.use(
    '/api/v1',
    createFxRouter({
      express,
      ledger,
      fx,
      audit: { record: () => {} },
      requireAuth,
      requirePermission,
      getLedgerId: () => activeLedger.id,
    })
  );
  app.use((err, _req, res, _next) => {
    const status = err instanceof LedgerError ? err.status : 500;
    res.status(status).json({ error: err.message });
  });

  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  try {
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}/api/v1`;

    // User without ledger.view gets 403 on read endpoints
    assert.equal(
      (await fetch(`${baseUrl}/currencies`, { headers: { 'x-test-role': 'noperm' } })).status,
      403
    );
    assert.equal(
      (await fetch(`${baseUrl}/fx/rates`, { headers: { 'x-test-role': 'noperm' } })).status,
      403
    );

    // Viewer with ledger.view can read currencies and rates, but gets 403 on writes
    assert.equal(
      (await fetch(`${baseUrl}/currencies`, { headers: { 'x-test-role': 'viewer' } })).status,
      200
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/currencies/FJD`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json', 'x-test-role': 'viewer' },
          body: JSON.stringify({ name: 'Fijian Dollar', symbol: 'FJ$', minorUnits: 2 }),
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/fx/rates`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-test-role': 'viewer' },
          body: JSON.stringify({ quoteCurrency: 'USD', rateDate: '2026-03-01', rate: '1.50' }),
        })
      ).status,
      403
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
