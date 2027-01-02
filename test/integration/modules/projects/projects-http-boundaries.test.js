import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { createProjectsApp } from '../../../../apps/projects/app.js';
import {
  parseCreateProjectBody,
  parseReconciliationControlBalancesQuery,
} from '../../../../apps/projects/request-schemas.js';
import { ProjectsError } from '../../../../apps/projects/service.js';

function startProjectsServer(t) {
  const app = express();
  app.use(express.json());
  const projectsRouter = createProjectsApp({ express, inMemory: true });
  app.use(projectsRouter);
  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      t.after(() => {
        try { projectsRouter.close?.(); } catch { /* ignore */ }
        server.close();
      });
      resolve({ baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

test('#920 AC-02.2: Projects request schemas validate query/body inputs and reject mass-assignment and malformed dates', () => {
  const validQuery = parseReconciliationControlBalancesQuery({
    asOf: '2026-12-28',
    moduleGuid: '11111111-2222-4333-8444-555555555555',
    ledgerId: '1',
    bookId: 'default',
  });
  assert.equal(validQuery.asOfDate, '2026-12-28');
  assert.equal(validQuery.moduleGuid, '11111111-2222-4333-8444-555555555555');
  assert.equal(validQuery.ledgerId, 1);
  assert.equal(validQuery.entityId, 'default');

  assert.throws(
    () => parseReconciliationControlBalancesQuery({ asOf: '2026-02-30' }),
    (err) => err instanceof ProjectsError && err.status === 400 && err.code === 'INVALID_AS_OF_DATE'
  );
  assert.throws(
    () => parseReconciliationControlBalancesQuery({ asOf: '2026-12-28', moduleGuid: 'not-a-uuid' }),
    (err) => err instanceof ProjectsError && err.status === 400 && err.code === 'INVALID_MODULE_GUID'
  );

  // Mass-assignment unknown field rejected before service/persistence
  assert.throws(
    () => parseCreateProjectBody({ name: 'HQ Fitout', isAdminOverride: true }),
    (err) => err instanceof ProjectsError && err.status === 400 && err.code === 'PROJECT_MASS_ASSIGNMENT_FORBIDDEN'
  );
  assert.throws(
    () => parseCreateProjectBody({ name: 'HQ Fitout', budgetTotalCents: -100 }),
    (err) => err instanceof ProjectsError && err.status === 400 && err.code === 'INVALID_PROJECT_AMOUNT'
  );
});

test('#920 AC-02.1 & AC-02.2: Projects HTTP routes delegate to service and reject invalid inputs with 400 without mutating state', async (t) => {
  const { baseUrl } = await startProjectsServer(t);

  // 1. Mass-assignment POST rejected with 400 and writes zero projects
  const badPost = await fetch(`${baseUrl}/api/v1/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Bad Project', unexpectedField: 'inject' }),
  });
  assert.equal(badPost.status, 400);
  const badPostBody = await badPost.json();
  assert.equal(badPostBody.code, 'PROJECT_MASS_ASSIGNMENT_FORBIDDEN');

  // 2. Valid POST creates project; GET /api/v1/projects returns it via service.listProjects()
  const okPost = await fetch(`${baseUrl}/api/v1/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Office Refit', accountingTrack: 'INTERNAL_CAPEX', budgetTotalCents: 250000 }),
  });
  assert.equal(okPost.status, 201);
  const listRes = await fetch(`${baseUrl}/api/v1/projects`);
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.projects.length, 1);
  assert.equal(listBody.projects[0].name, 'Office Refit');

  // 3. Invalid asOf query rejected with 400; valid asOf returns control-balance shape via service
  const badRec = await fetch(`${baseUrl}/api/v1/reconciliation/control-balances?asOf=not-a-date`);
  assert.equal(badRec.status, 400);

  const okRec = await fetch(`${baseUrl}/api/v1/reconciliation/control-balances?asOf=2026-12-28&ledgerId=1&bookId=default`);
  assert.equal(okRec.status, 200);
  const recBody = await okRec.json();
  assert.equal(recBody.asOfDate, '2026-12-28');
  assert.equal(recBody.moduleKey, 'entry.projects');
  assert.equal(recBody.balances[0].controlAccountRole, 'PROJECT_WIP');
});
