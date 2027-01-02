import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { createProjectsApp } from '../../../../apps/projects/app.js';

test('#1039 AC-04.2: Projects route authority separates read/create/approve/outbox-release capabilities', async (t) => {
  const requiredNodes = [];
  const router = createProjectsApp({
    express,
    inMemory: true,
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'projects.router.admin', role: 'admin', activeDuty: 'admin' };
      next();
    },
    getLedgerId: () => 1,
    requireCapabilityNode: (node) => (req, res, next) => {
      requiredNodes.push(node);
      const caps = String(req.headers['x-test-capabilities'] || '').split(',').map((v) => v.trim()).filter(Boolean);
      if (caps.includes(node)) return next();
      return res.status(403).json({
        error: 'Insufficient authority.',
        code: caps.length ? 'DOMAIN_ROLE_FORBIDDEN' : 'APP_ACCESS_DENIED',
        requiredCapabilities: [node],
      });
    },
  });
  const app = express();
  app.use(express.json());
  app.use('/projects', router);
  app.use((err, _req, res, _next) => {
    res.status(Number(err?.status || 500)).json({ error: err?.message || 'Projects error', code: err?.code || 'PROJECTS_ERROR' });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/projects/api/v1`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    router.closeAll?.();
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

  const readAllowed = await request('GET', '/projects', { capabilities: ['projects:project:read'] });
  assert.equal(readAllowed.status, 200);
  assert.equal(requiredNodes.at(-1), 'projects:project:read');
  const readDenied = await request('GET', '/projects', { capabilities: ['projects:entry:create'] });
  assert.equal(readDenied.status, 403);
  assert.deepEqual(readDenied.body.requiredCapabilities, ['projects:project:read']);

  const reconAllowed = await request('GET', '/reconciliation/control-balances?asOf=2026-12-31&ledgerId=1&bookId=default', {
    capabilities: ['projects:project:read'],
  });
  assert.equal(reconAllowed.status, 200, JSON.stringify(reconAllowed.body));

  const createDenied = await request('POST', '/projects', {
    capabilities: ['projects:project:read'],
    body: { projectCode: 'DENIED', name: 'Denied Project' },
  });
  assert.equal(createDenied.status, 403);
  assert.deepEqual(createDenied.body.requiredCapabilities, ['projects:entry:create']);
  const listAfterDenied = await request('GET', '/projects', { capabilities: ['projects:project:read'] });
  assert.equal(listAfterDenied.body.projects.length, 0, 'denied creation must not mutate state');

  const created = await request('POST', '/projects', {
    capabilities: ['projects:entry:create'],
    body: { projectCode: 'AUTH-1', name: 'Authority Project', accountingTrack: 'INTERNAL_CAPEX' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const projectId = created.body.project.id;
  const wbs = await request('POST', `/projects/${projectId}/wbs`, {
    capabilities: ['projects:entry:create'],
    body: { wbsCode: '1.1', name: 'Authority WBS', costTreatment: 'EXPENSE_IMMEDIATE' },
  });
  assert.equal(wbs.status, 201, JSON.stringify(wbs.body));
  const wbsId = wbs.body.wbs.id;

  const amendmentDenied = await request('PATCH', `/projects/${projectId}`, {
    capabilities: ['projects:project:read'],
    body: { name: 'Denied Amendment' },
  });
  assert.equal(amendmentDenied.status, 403);
  assert.deepEqual(amendmentDenied.body.requiredCapabilities, ['projects:entry:create']);

  const gateDenied = await request('POST', `/wbs/${wbsId}/approve-capex-gate`, {
    capabilities: ['projects:entry:create'],
    body: { notes: 'Denied gate approval' },
  });
  assert.equal(gateDenied.status, 403);
  assert.deepEqual(gateDenied.body.requiredCapabilities, ['projects:entry:approve']);
  const gateAllowed = await request('POST', `/wbs/${wbsId}/approve-capex-gate`, {
    capabilities: ['projects:entry:approve'],
    body: { notes: 'Approved gate' },
  });
  assert.equal(gateAllowed.status, 200, JSON.stringify(gateAllowed.body));
  assert.equal(gateAllowed.body.wbs.capitalizationGateStatus, 'GATE_APPROVED_CAPEX');

  const statusDenied = await request('POST', `/projects/${projectId}/status`, {
    capabilities: ['projects:entry:create'],
    body: { status: 'ON_HOLD', reason: 'Denied hold' },
  });
  assert.equal(statusDenied.status, 403);
  assert.deepEqual(statusDenied.body.requiredCapabilities, ['projects:entry:approve']);
  const statusAllowed = await request('POST', `/projects/${projectId}/status`, {
    capabilities: ['projects:entry:approve'],
    body: { status: 'ON_HOLD', reason: 'Approved hold' },
  });
  assert.equal(statusAllowed.status, 200, JSON.stringify(statusAllowed.body));

  const dispatchDenied = await request('POST', '/outbox/dispatch', {
    capabilities: ['projects:entry:approve'],
    body: {},
  });
  assert.equal(dispatchDenied.status, 403);
  assert.deepEqual(dispatchDenied.body.requiredCapabilities, ['projects:outbox:release']);
});
