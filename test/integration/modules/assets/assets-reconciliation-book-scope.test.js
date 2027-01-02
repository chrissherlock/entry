import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { createAssetsApp } from '../../../../apps/assets/app.js';

async function createFixture(t, { ledgerId = 1 } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-assets-book-scope-'));
  const router = createAssetsApp({
    express,
    dataDir,
    resolveSystemSlug: () => 'default',
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'assets.operator', role: 'owner' };
      next();
    },
    getLedgerId: () => ledgerId,
  });
  const app = express();
  app.use(express.json());
  app.use('/assets', router);
  app.use((err, _req, res, _next) => {
    res.status(Number(err?.status || 500)).json({ error: err?.message || 'Assets error', code: err?.code || 'ASSETS_ERROR' });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/assets/api/v1`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    router.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const request = async (method, urlPath, { body = null, headers = {} } = {}) => {
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers: {
        'X-Requested-With': 'fetch',
        ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  return { request };
}

test('#1038 AC-07.1: control-balance reconciliation isolates book and ledger scope and rejects missing/ambiguous scope', async (t) => {
  const { request } = await createFixture(t);
  const bookA = await request('POST', '/assets', {
    body: {
      bookId: 'book-a',
      assetCode: 'A-1',
      name: 'Book A Asset',
      acquisitionDate: '2026-01-01',
      costCents: 100000,
      residualValueCents: 0,
      usefulLifeMonths: 10,
      depreciationMethod: 'STRAIGHT_LINE',
      ledgerId: 1,
    },
  });
  assert.equal(bookA.status, 201, JSON.stringify(bookA.body));
  const bookB = await request('POST', '/assets', {
    body: {
      bookId: 'book-b',
      assetCode: 'B-1',
      name: 'Book B Asset',
      acquisitionDate: '2026-01-01',
      costCents: 200000,
      residualValueCents: 0,
      usefulLifeMonths: 10,
      depreciationMethod: 'STRAIGHT_LINE',
      ledgerId: 1,
    },
  });
  assert.equal(bookB.status, 201, JSON.stringify(bookB.body));
  assert.equal((await request('POST', `/assets/${bookA.body.asset.id}/depreciate`, { body: { periodDate: '2026-01-31', ledgerId: 1 } })).status, 201);
  assert.equal((await request('POST', `/assets/${bookB.body.asset.id}/depreciate`, { body: { periodDate: '2026-01-31', ledgerId: 1 } })).status, 201);

  const aAsOf = await request('GET', '/reconciliation/control-balances?asOf=2026-01-31&ledgerId=1&bookId=book-a');
  assert.equal(aAsOf.status, 200, JSON.stringify(aAsOf.body));
  assert.equal(aAsOf.body.bookId, 'book-a');
  assert.equal(aAsOf.body.entityId, 'book-a');
  assert.equal(aAsOf.body.ledgerId, 1);
  assert.equal(aAsOf.body.balances[0].subledgerBalanceCents, 90000);
  assert.equal(aAsOf.body.balances[0].activeContractCount, 1);
  assert.equal(aAsOf.body.balances[0].pendingOutboxNetCents, 90000);

  const bAsOf = await request('GET', '/reconciliation/control-balances?asOf=2026-01-31&ledgerId=1&entityId=book-b');
  assert.equal(bAsOf.status, 200, JSON.stringify(bAsOf.body));
  assert.equal(bAsOf.body.bookId, 'book-b');
  assert.equal(bAsOf.body.balances[0].subledgerBalanceCents, 180000);
  assert.equal(bAsOf.body.balances[0].activeContractCount, 1);
  assert.equal(bAsOf.body.balances[0].pendingOutboxNetCents, 180000);

  const aHeaderScope = await request('GET', '/reconciliation/control-balances?asOf=2026-01-31&ledgerId=1', {
    headers: { 'X-Book-Id': 'book-a' },
  });
  assert.equal(aHeaderScope.status, 200, JSON.stringify(aHeaderScope.body));
  assert.equal(aHeaderScope.body.bookId, 'book-a');
  assert.equal(aHeaderScope.body.balances[0].subledgerBalanceCents, 90000);
  assert.equal(aHeaderScope.body.balances[0].activeContractCount, 1);

  const beforeAcquisition = await request('GET', '/reconciliation/control-balances?asOf=2025-12-31&ledgerId=1&bookId=book-a');
  assert.equal(beforeAcquisition.status, 200, JSON.stringify(beforeAcquisition.body));
  assert.equal(beforeAcquisition.body.bookId, 'book-a');
  assert.equal(beforeAcquisition.body.balances[0].subledgerBalanceCents, 0);
  assert.equal(beforeAcquisition.body.balances[0].activeContractCount, 0);
  assert.equal(beforeAcquisition.body.balances[0].pendingOutboxNetCents, 0);

  const missingBook = await request('GET', '/reconciliation/control-balances?asOf=2026-01-31&ledgerId=1');
  assert.equal(missingBook.status, 400);
  assert.equal(missingBook.body.code, 'ASSETS_SCOPE_REQUIRED');

  const missingLedger = await request('GET', '/reconciliation/control-balances?asOf=2026-01-31&bookId=book-a');
  assert.equal(missingLedger.status, 400);
  assert.equal(missingLedger.body.code, 'ASSETS_SCOPE_REQUIRED');

  const ambiguous = await request('GET', '/reconciliation/control-balances?asOf=2026-01-31&ledgerId=1&bookId=book-a&entityId=book-b');
  assert.equal(ambiguous.status, 422);
  assert.equal(ambiguous.body.code, 'ASSETS_SCOPE_MISMATCH');

  const wrongLedger = await request('GET', '/reconciliation/control-balances?asOf=2026-01-31&ledgerId=2&bookId=book-a');
  assert.equal(wrongLedger.status, 403);
  assert.equal(wrongLedger.body.code, 'ASSETS_LEDGER_SCOPE_FORBIDDEN');

  const invalidDate = await request('GET', '/reconciliation/control-balances?asOf=2026-02-30&ledgerId=1&bookId=book-a');
  assert.equal(invalidDate.status, 400);
  assert.equal(invalidDate.body.code, 'ASSETS_INVALID_AS_OF_DATE');
});
