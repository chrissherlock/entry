import { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createApp } from '../../../src/app.js';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';
import { actorHasPermission } from '../../../src/models/auth/permissions.js';
import { createFxRouter } from '../../../src/controllers/fx.js';
import { FX_RATE_IDENTITY_NANOS, createFx } from '../../../src/models/finance/fx.js';

test('Mounted /api/v1 FX endpoints work end-to-end through createApp with auth and audit logging', async () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  bootstrapTestLocalErpIdentity(db);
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
  bootstrapTestLocalErpIdentity(db);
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
