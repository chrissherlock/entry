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
      req.user = { id: 1, username: 'projects.tester', role: 'owner' };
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
  const request = async (method, urlPath, body = null, headers = {}) => {
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers: {
        'X-Requested-With': 'fetch',
        ...headers,
        ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  return { request };
}

async function createWipProject(request, { bookId, code, amountCents, effectiveDate = '2026-12-10' }) {
  const project = await request('POST', '/projects', {
    bookId,
    projectCode: code,
    name: `Project ${code}`,
    accountingTrack: 'CLIENT_BILLABLE_WIP',
    revenueMethod: 'PERCENTAGE_OF_COMPLETION',
    contractValueCents: amountCents * 2,
  });
  assert.equal(project.status, 201, JSON.stringify(project.body));
  const projectId = project.body.project.id;
  const wbs = await request('POST', `/projects/${projectId}/wbs`, {
    wbsCode: '1.1', name: 'Billable WIP', costTreatment: 'ACCUMULATE_CLIENT_WIP', baselineBudgetCents: amountCents,
  });
  assert.equal(wbs.status, 201, JSON.stringify(wbs.body));
  const cost = await request('POST', `/projects/${projectId}/costs`, {
    wbsElementId: wbs.body.wbs.id, costType: 'S', amountCents, effectiveDate, description: 'WIP cost',
  });
  assert.equal(cost.status, 201, JSON.stringify(cost.body));
  assert.equal(cost.body.effectiveTreatment, 'ACCUMULATE_CLIENT_WIP');
  return projectId;
}

test('#1039 AC-08.2: Projects WIP control reconciliation isolates book/ledger scope and as-of date', async (t) => {
  const { request } = await startServer(t);
  await createWipProject(request, { bookId: 'book-a', code: 'PRJ-A1', amountCents: 100000 });
  await createWipProject(request, { bookId: 'book-a', code: 'PRJ-A2', amountCents: 50000, effectiveDate: '2026-12-15' });
  await createWipProject(request, { bookId: 'book-b', code: 'PRJ-B1', amountCents: 250000 });

  const a = await request('GET', '/reconciliation/control-balances?asOf=2026-12-31&ledgerId=1&bookId=book-a');
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body.bookId, 'book-a');
  assert.equal(a.body.entityId, 'book-a');
  assert.equal(a.body.ledgerId, 1);
  const aWip = a.body.balances.find((row) => row.controlAccountRole === 'PROJECT_WIP');
  assert.equal(aWip.subledgerBalanceCents, 150000);
  assert.equal(aWip.activeContractCount, 2);

  const b = await request('GET', '/reconciliation/control-balances?asOf=2026-12-31&ledgerId=1&entityId=book-b');
  assert.equal(b.status, 200, JSON.stringify(b.body));
  const bWip = b.body.balances.find((row) => row.controlAccountRole === 'PROJECT_WIP');
  assert.equal(bWip.subledgerBalanceCents, 250000);
  assert.equal(bWip.activeContractCount, 1);

  const headerScope = await request('GET', '/reconciliation/control-balances?asOf=2026-12-31&ledgerId=1', null, { 'X-Book-Id': 'book-a' });
  assert.equal(headerScope.status, 200, JSON.stringify(headerScope.body));
  assert.equal(headerScope.body.bookId, 'book-a');

  const beforePeriod = await request('GET', '/reconciliation/control-balances?asOf=2026-12-01&ledgerId=1&bookId=book-a');
  assert.equal(beforePeriod.status, 200, JSON.stringify(beforePeriod.body));
  assert.equal(beforePeriod.body.balances.find((row) => row.controlAccountRole === 'PROJECT_WIP').subledgerBalanceCents, 0);
  assert.equal(beforePeriod.body.balances.find((row) => row.controlAccountRole === 'PROJECT_WIP').activeContractCount, 0);

  const emptyBook = await request('GET', '/reconciliation/control-balances?asOf=2026-12-31&ledgerId=1&bookId=book-empty');
  assert.equal(emptyBook.status, 200, JSON.stringify(emptyBook.body));
  assert.equal(emptyBook.body.balances.find((row) => row.controlAccountRole === 'PROJECT_WIP').subledgerBalanceCents, 0);
  assert.equal(emptyBook.body.balances.find((row) => row.controlAccountRole === 'PROJECT_WIP').activeContractCount, 0);

  const missingBook = await request('GET', '/reconciliation/control-balances?asOf=2026-12-31&ledgerId=1');
  assert.equal(missingBook.status, 400);
  assert.equal(missingBook.body.code, 'PROJECTS_SCOPE_REQUIRED');
  const missingLedger = await request('GET', '/reconciliation/control-balances?asOf=2026-12-31&bookId=book-a');
  assert.equal(missingLedger.status, 400);
  assert.equal(missingLedger.body.code, 'PROJECTS_SCOPE_REQUIRED');
  const ambiguous = await request('GET', '/reconciliation/control-balances?asOf=2026-12-31&ledgerId=1&bookId=book-a&entityId=book-b');
  assert.equal(ambiguous.status, 422);
  assert.equal(ambiguous.body.code, 'PROJECTS_SCOPE_MISMATCH');
  const wrongLedger = await request('GET', '/reconciliation/control-balances?asOf=2026-12-31&ledgerId=2&bookId=book-a');
  assert.equal(wrongLedger.status, 403);
  assert.equal(wrongLedger.body.code, 'PROJECTS_LEDGER_SCOPE_FORBIDDEN');
  const invalidDate = await request('GET', '/reconciliation/control-balances?asOf=2026-02-30&ledgerId=1&bookId=book-a');
  assert.equal(invalidDate.status, 400);
  assert.equal(invalidDate.body.code, 'INVALID_AS_OF_DATE');
});
