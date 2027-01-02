import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { createLeasingRouter } from '../../../../apps/leasing/app.js';

async function createRouteAuthorityFixture(t) {
  const requiredNodes = [];
  const router = createLeasingRouter({
    express,
    inMemory: true,
    resolveSystemSlug: () => 'route-authority-test',
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'lease.router.admin', role: 'admin', activeDuty: 'admin' };
      next();
    },
    requireCapabilityNode: (node) => (req, res, next) => {
      requiredNodes.push(node);
      const capabilities = String(req.headers['x-test-capabilities'] || '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
      if (capabilities.includes(node)) return next();
      return res.status(403).json({
        error: 'Insufficient authority.',
        code: capabilities.length
          ? 'DOMAIN_ROLE_FORBIDDEN'
          : 'APP_ACCESS_DENIED',
        requiredCapabilities: [node],
      });
    },
  });
  const app = express();
  app.use(express.json());
  app.use('/leasing', router);
  app.use((err, _req, res, _next) => {
    res.status(Number(err?.status || 500)).json({
      error: err?.message || 'Leasing error',
      code: err?.code || 'LEASING_ERROR',
    });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}/leasing`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    router.closeAll();
  });
  const request = (method, urlPath, { capabilities = [], body = null } = {}) => fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'X-Requested-With': 'fetch',
      ...(capabilities.length ? { 'X-Test-Capabilities': capabilities.join(',') } : {}),
      ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  return { request, requiredNodes };
}

test('#1034 AC-08.2: Leasing route authority requires declared read/create/approve capability nodes and preserves HTTP positive paths', async (t) => {
  const { request, requiredNodes } = await createRouteAuthorityFixture(t);

  const allowedRead = await request('GET', '/api/v1/contracts', { capabilities: ['leases:contract:read'] });
  assert.equal(allowedRead.status, 200);
  assert.equal(requiredNodes.at(-1), 'leases:contract:read');

  const deniedRead = await request('GET', '/api/v1/contracts', { capabilities: ['leases:contract:create'] });
  assert.equal(deniedRead.status, 403);
  assert.deepEqual((await deniedRead.json()).requiredCapabilities, ['leases:contract:read']);

  const deniedNoModuleAccess = await request('GET', '/api/v1/contracts');
  assert.equal(deniedNoModuleAccess.status, 403);
  assert.equal((await deniedNoModuleAccess.json()).code, 'APP_ACCESS_DENIED');

  const deniedCreate = await request('POST', '/api/v1/contracts', {
    capabilities: ['leases:contract:read'],
    body: { role: 'LESSOR', leaseType: 'finance', title: 'Denied Contract', counterpartyName: 'Denied Counterparty' },
  });
  assert.equal(deniedCreate.status, 403);
  assert.deepEqual((await deniedCreate.json()).requiredCapabilities, ['leases:contract:create']);

  const allowedCreate = await request('POST', '/api/v1/contracts', {
    capabilities: ['leases:contract:create'],
    body: { role: 'LESSOR', leaseType: 'finance', title: 'Authority Contract', counterpartyName: 'Authority Counterparty' },
  });
  assert.equal(allowedCreate.status, 201);
  assert.equal(requiredNodes.at(-1), 'leases:contract:create');
  const contractId = (await allowedCreate.json()).contract.id;
  assert.ok(contractId);

  const deniedApproval = await request('POST', `/api/v1/contracts/${contractId}/credit-reviews`, {
    capabilities: ['leases:contract:create'],
    body: { creditGrade: 'GOOD', requestedAmountCents: 1000000 },
  });
  assert.equal(deniedApproval.status, 403);
  assert.deepEqual((await deniedApproval.json()).requiredCapabilities, ['leases:contract:approve']);

  const allowedApproval = await request('POST', '/api/v1/credit-reviews/999/approve', {
    capabilities: ['leases:contract:approve'],
    body: { decision: 'APPROVED' },
  });
  assert.notEqual(allowedApproval.status, 403, 'the approve capability passes route authority before service handling');
  assert.equal(requiredNodes.at(-1), 'leases:contract:approve');

  const deniedSettlement = await request('POST', '/api/v1/novated-deeds/1/settle', {
    capabilities: ['leases:contract:create'],
    body: { settlementDate: '2027-01-02' },
  });
  assert.equal(deniedSettlement.status, 403);
  assert.deepEqual((await deniedSettlement.json()).requiredCapabilities, ['leases:contract:approve']);
});
