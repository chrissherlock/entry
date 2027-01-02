import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { createProjectsApp } from '../../../../apps/projects/app.js';

async function startServer(t) {
  const router = createProjectsApp({
    express,
    inMemory: true,
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: String(req.headers['x-test-user'] || 'project.operator'), role: 'owner' };
      next();
    },
    getLedgerId: () => 1,
  });
  const app = express();
  app.use(express.json());
  app.use('/projects', router);
  app.use((err, _req, res, _next) => {
    res.status(Number(err?.status || 500)).json({ error: err?.message || 'Projects error', code: err?.code || 'PROJECTS_ERROR' });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    router.closeAll?.();
  });
  const base = `http://127.0.0.1:${server.address().port}/projects/api/v1`;
  const request = async (method, urlPath, body = null, actor = 'project.operator') => {
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers: {
        'X-Requested-With': 'fetch',
        'X-Test-User': actor,
        ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  return { request };
}

test('#1039 AC-02.1/AC-02.2: project amendment, WBS budget amendment and lifecycle transitions persist history', async (t) => {
  const { request } = await startServer(t);
  const created = await request('POST', '/projects', {
    projectCode: 'PRJ-LIFE-1',
    name: 'Lifecycle Project',
    accountingTrack: 'CLIENT_BILLABLE_WIP',
    revenueMethod: 'PERCENTAGE_OF_COMPLETION',
    contractValueCents: 200000,
    budgetTotalCents: 100000,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const projectId = created.body.project.id;

  const amended = await request('PATCH', `/projects/${projectId}`, {
    name: 'Lifecycle Project Revised',
    contractValueCents: 220000,
    budgetTotalCents: 110000,
  });
  assert.equal(amended.status, 200, JSON.stringify(amended.body));
  assert.equal(amended.body.project.name, 'Lifecycle Project Revised');
  assert.equal(amended.body.project.contractValueCents, 220000);
  assert.equal(amended.body.project.budgetTotalCents, 110000);

  const wbs = await request('POST', `/projects/${projectId}/wbs`, {
    wbsCode: '1.1',
    name: 'WBS Package',
    costTreatment: 'ACCUMULATE_CLIENT_WIP',
    baselineBudgetCents: 100000,
  });
  assert.equal(wbs.status, 201, JSON.stringify(wbs.body));
  const wbsId = wbs.body.wbs.id;
  const wbsAmended = await request('PATCH', `/wbs/${wbsId}`, {
    name: 'WBS Package Revised',
    baselineBudgetCents: 120000,
    percentCompleteBps: 2500,
  });
  assert.equal(wbsAmended.status, 200, JSON.stringify(wbsAmended.body));
  assert.equal(wbsAmended.body.wbs.name, 'WBS Package Revised');
  assert.equal(wbsAmended.body.wbs.baselineBudgetCents, 120000);
  assert.equal(wbsAmended.body.wbs.percentCompleteBps, 2500);

  const invalidTransition = await request('POST', `/projects/${projectId}/status`, { status: 'PLANNING' });
  assert.equal(invalidTransition.status, 409);
  assert.equal(invalidTransition.body.code, 'PROJECT_STATUS_TRANSITION_INVALID');
  const manualCapitalized = await request('POST', `/projects/${projectId}/status`, { status: 'CAPITALIZED' });
  assert.equal(manualCapitalized.status, 409);
  assert.equal(manualCapitalized.body.code, 'PROJECT_STATUS_MANUAL_TRANSITION_FORBIDDEN');

  const onHold = await request('POST', `/projects/${projectId}/status`, { status: 'ON_HOLD', reason: 'Client review' });
  assert.equal(onHold.status, 200, JSON.stringify(onHold.body));
  assert.equal(onHold.body.project.status, 'ON_HOLD');
  assert.equal((await request('POST', `/projects/${projectId}/status`, { status: 'ACTIVE' })).body.project.status, 'ACTIVE');
  assert.equal((await request('POST', `/projects/${projectId}/status`, { status: 'SUBSTANTIALLY_COMPLETE' })).body.project.status, 'SUBSTANTIALLY_COMPLETE');
  const closeNoReason = await request('POST', `/projects/${projectId}/status`, { status: 'CLOSED' });
  assert.equal(closeNoReason.status, 400);
  assert.equal(closeNoReason.body.code, 'PROJECT_STATUS_REASON_REQUIRED');
  const closed = await request('POST', `/projects/${projectId}/status`, { status: 'CLOSED', reason: 'Final close approved' });
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  assert.equal(closed.body.project.status, 'CLOSED');

  const history = await request('GET', `/projects/${projectId}/status-history`);
  assert.equal(history.status, 200);
  assert.deepEqual(history.body.history.map((row) => row.toStatus), ['ON_HOLD', 'ACTIVE', 'SUBSTANTIALLY_COMPLETE', 'CLOSED']);
  assert.equal(history.body.history.at(-1).reason, 'Final close approved');
  assert.equal(history.body.history.at(-1).changedBy, 'project.operator');

  const closedCost = await request('POST', `/projects/${projectId}/costs`, {
    wbsElementId: wbsId, costType: 'S', amountCents: 1000, effectiveDate: '2026-12-10', description: 'Late cost',
  });
  assert.equal(closedCost.status, 409);
  assert.equal(closedCost.body.code, 'PROJECT_STATUS_NOT_MUTABLE');
  const closedWbs = await request('POST', `/projects/${projectId}/wbs`, { wbsCode: '1.2', name: 'New work' });
  assert.equal(closedWbs.status, 409);
  const closedWbsAmend = await request('PATCH', `/wbs/${wbsId}`, { baselineBudgetCents: 130000 });
  assert.equal(closedWbsAmend.status, 409);
  const closedProjectAmend = await request('PATCH', `/projects/${projectId}`, { budgetTotalCents: 130000 });
  assert.equal(closedProjectAmend.status, 409);
  const closedCommissioning = await request('POST', `/projects/${projectId}/cip-commissionings`, {
    inServiceDate: '2026-12-31', usefulLifeMonths: 60, wbsElementIds: [wbsId],
  });
  assert.equal(closedCommissioning.status, 409);
});

test('#1039 AC-07.1: cancelled projects retain state and reject new operational facts', async (t) => {
  const { request } = await startServer(t);
  const created = await request('POST', '/projects', {
    projectCode: 'PRJ-CANCEL-1',
    name: 'Cancelled Project',
    accountingTrack: 'INTERNAL_OPEX',
  });
  assert.equal(created.status, 201);
  const projectId = created.body.project.id;
  const wbs = await request('POST', `/projects/${projectId}/wbs`, {
    wbsCode: '1.1', name: 'Cancelled Work', costTreatment: 'EXPENSE_IMMEDIATE',
  });
  assert.equal(wbs.status, 201);
  const cancelled = await request('POST', `/projects/${projectId}/status`, { status: 'CANCELLED', reason: 'Project abandoned by sponsor' });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal(cancelled.body.project.status, 'CANCELLED');
  const cost = await request('POST', `/projects/${projectId}/costs`, {
    wbsElementId: wbs.body.wbs.id, costType: 'M', amountCents: 500, effectiveDate: '2026-12-10',
  });
  assert.equal(cost.status, 409);
  assert.equal(cost.body.code, 'PROJECT_STATUS_NOT_MUTABLE');
  const history = await request('GET', `/projects/${projectId}/status-history`);
  assert.equal(history.body.history.at(-1).toStatus, 'CANCELLED');
  assert.equal(history.body.history.at(-1).reason, 'Project abandoned by sponsor');
});
