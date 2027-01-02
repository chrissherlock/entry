import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { createAssetsApp } from '../../../../apps/assets/app.js';

test('#1038 AC-08.2: Assets route authority separates create from approve and protects depreciation, impairment, disposal and reversal', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-assets-route-authority-'));
  const requiredNodes = [];
  const router = createAssetsApp({
    express,
    dataDir,
    resolveSystemSlug: () => 'default',
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'assets.router.admin', role: 'admin', activeDuty: 'admin' };
      next();
    },
    getLedgerId: () => 1,
    requireCapabilityNode: (node) => (req, res, next) => {
      requiredNodes.push(node);
      const capabilities = String(req.headers['x-test-capabilities'] || '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
      if (capabilities.includes(node)) return next();
      return res.status(403).json({
        error: 'Insufficient authority.',
        code: capabilities.length ? 'DOMAIN_ROLE_FORBIDDEN' : 'APP_ACCESS_DENIED',
        requiredCapabilities: [node],
      });
    },
  });
  const app = express();
  app.use(express.json());
  app.use('/assets', router);
  app.use((err, _req, res, _next) => {
    res.status(Number(err?.status || 500)).json({
      error: err?.message || 'Assets error',
      code: err?.code || 'ASSETS_ERROR',
    });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/assets/api/v1`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    router.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const request = async (method, urlPath, { capabilities = [], body = null } = {}) => {
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers: {
        'X-Requested-With': 'fetch',
        ...(capabilities.length ? { 'X-Test-Capabilities': capabilities.join(',') } : {}),
        ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };

  const readAllowed = await request('GET', '/assets', { capabilities: ['assets:asset:read'] });
  assert.equal(readAllowed.status, 200);
  assert.equal(requiredNodes.at(-1), 'assets:asset:read');

  const readDenied = await request('GET', '/assets', { capabilities: ['assets:asset:create'] });
  assert.equal(readDenied.status, 403);
  assert.deepEqual(readDenied.body.requiredCapabilities, ['assets:asset:read']);

  const createDenied = await request('POST', '/assets', {
    capabilities: ['assets:asset:read'],
    body: { assetCode: 'FA-AUTH-DENIED', name: 'Denied Asset', acquisitionDate: '2027-01-01', costCents: 100000, usefulLifeMonths: 10 },
  });
  assert.equal(createDenied.status, 403);
  assert.deepEqual(createDenied.body.requiredCapabilities, ['assets:asset:create']);

  const created = await request('POST', '/assets', {
    capabilities: ['assets:asset:create'],
    body: { assetCode: 'FA-AUTH-1', name: 'Authority Asset', acquisitionDate: '2027-01-01', costCents: 100000, usefulLifeMonths: 10 },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(requiredNodes.at(-1), 'assets:asset:create');
  const assetId = created.body.asset.id;
  const outboxEventId = created.body.outboxEvent.outboxEventId;

  const depDenied = await request('POST', `/assets/${assetId}/depreciate`, {
    capabilities: ['assets:asset:create'],
    body: { periodDate: '2027-01-31', ledgerId: 1 },
  });
  assert.equal(depDenied.status, 403, 'depreciation requires approve rather than create');
  assert.deepEqual(depDenied.body.requiredCapabilities, ['assets:asset:approve']);

  const depAllowed = await request('POST', `/assets/${assetId}/depreciate`, {
    capabilities: ['assets:asset:approve'],
    body: { periodDate: '2027-01-31', ledgerId: 1 },
  });
  assert.equal(depAllowed.status, 201, JSON.stringify(depAllowed.body));
  assert.equal(requiredNodes.at(-1), 'assets:asset:approve');

  const impairDenied = await request('POST', `/assets/${assetId}/impair`, {
    capabilities: ['assets:asset:create'],
    body: { periodDate: '2027-02-01', amountCents: 5000, ledgerId: 1 },
  });
  assert.equal(impairDenied.status, 403);
  assert.deepEqual(impairDenied.body.requiredCapabilities, ['assets:asset:approve']);

  const impairAllowed = await request('POST', `/assets/${assetId}/impair`, {
    capabilities: ['assets:asset:approve'],
    body: { periodDate: '2027-02-01', amountCents: 5000, ledgerId: 1 },
  });
  assert.equal(impairAllowed.status, 201, JSON.stringify(impairAllowed.body));

  const disposeDenied = await request('POST', `/assets/${assetId}/dispose`, {
    capabilities: ['assets:asset:create'],
    body: { disposedDate: '2027-03-01', proceedsCents: 0, disposalCostsCents: 0, ledgerId: 1 },
  });
  assert.equal(disposeDenied.status, 403);
  assert.deepEqual(disposeDenied.body.requiredCapabilities, ['assets:asset:approve']);

  const reverseDenied = await request('POST', `/assets/events/${outboxEventId}/reverse`, {
    capabilities: ['assets:asset:create'],
    body: { reversalDate: '2027-03-02', ledgerId: 1 },
  });
  assert.equal(reverseDenied.status, 403);
  assert.deepEqual(reverseDenied.body.requiredCapabilities, ['assets:asset:approve']);
});
