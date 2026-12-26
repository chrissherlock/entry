import { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';\nimport test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createApp } from '../../../src/app.js';

test('#22 Shared Business Dimensions: projects, locations, external references, dimensional P&L, and post-archival historical interpretability', async () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });\nbootstrapTestLocalErpIdentity(db);
  const app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  try {
    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin', duty: 'operator' }),
    });
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    // 1. Create a shared Project and a shared Location (e.g. Store / Tank / Warehouse)
    const projRes = await fetch(`${baseUrl}/dimensions/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: cookie },
      body: JSON.stringify({ code: 'PRJ-REEF', name: 'Coral Reef Display Build', budgetCents: 500000 }),
    });
    assert.equal(projRes.status, 201);
    const { project } = await projRes.json();

    const locRes = await fetch(`${baseUrl}/dimensions/locations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: cookie },
      body: JSON.stringify({ code: 'TANK-01', name: 'Freshwater Display Tank 1', locationType: 'tank' }),
    });
    assert.equal(locRes.status, 201);
    const { location } = await locRes.json();

    // 2. Map an external-system ID to Entry's stable project ID
    const extRes = await fetch(`${baseUrl}/dimensions/external-references`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: cookie },
      body: JSON.stringify({
        entityType: 'project',
        entryEntityId: project.id,
        sourceSystem: 'aquarium-ops',
        externalId: 'AQ-JOB-42',
        metadata: { manager: 'Sam' },
      }),
    });
    assert.equal(extRes.status, 201);

    const resolvedRes = await fetch(
      `${baseUrl}/dimensions/external-references?entityType=project&sourceSystem=aquarium-ops&externalId=AQ-JOB-42`,
      { headers: { Cookie: cookie } }
    );
    const { references } = await resolvedRes.json();
    assert.equal(references.length, 1);
    assert.equal(references[0].entryEntityId, project.id);

    // 3. Post revenue ($1,200) and expense ($450) tagged with projectId + locationId
    const accRes = await fetch(`${baseUrl}/accounts`, { headers: { Cookie: cookie } });
    const { accounts } = await accRes.json();
    const cash = accounts.find((a) => a.type === 'asset');
    const income = accounts.find((a) => a.type === 'income');
    const expense = accounts.find((a) => a.type === 'expense');

    const post1 = await fetch(`${baseUrl}/accounting/commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: cookie },
      body: JSON.stringify({
        commandType: 'journal.post_external',
        sourceSystem: 'aquarium-ops',
        externalReference: 'JOB-REV-1',
        payload: {
          entryDate: '2026-07-15',
          description: 'Project milestone invoice',
          lines: [
            { accountId: cash.id, debit: '1200.00', credit: '0.00', projectId: project.id, locationId: location.id },
            { accountId: income.id, debit: '0.00', credit: '1200.00', projectId: project.id, locationId: location.id },
          ],
        },
      }),
    });
    assert.equal(post1.status, 201);

    const post2 = await fetch(`${baseUrl}/accounting/commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: cookie },
      body: JSON.stringify({
        commandType: 'journal.post_external',
        sourceSystem: 'aquarium-ops',
        externalReference: 'JOB-EXP-1',
        payload: {
          entryDate: '2026-07-18',
          description: 'Project filter parts',
          lines: [
            { accountId: expense.id, debit: '450.00', credit: '0.00', projectId: project.id, locationId: location.id },
            { accountId: cash.id, debit: '0.00', credit: '450.00', projectId: project.id, locationId: location.id },
          ],
        },
      }),
    });
    assert.equal(post2.status, 201);

    // 4. Archive the project -> historical dimensional P&L MUST remain 100% interpretable!
    const archRes = await fetch(`${baseUrl}/dimensions/projects/${project.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: cookie },
      body: JSON.stringify({ status: 'archived' }),
    });
    assert.equal(archRes.status, 200);

    const sumProjRes = await fetch(`${baseUrl}/dimensions/summary?dimension=project`, {
      headers: { Cookie: cookie },
    });
    const sumProj = await sumProjRes.json();
    assert.equal(sumProj.rows.length, 1);
    assert.equal(sumProj.rows[0].code, 'PRJ-REEF');
    assert.equal(sumProj.rows[0].status, 'archived');
    assert.equal(sumProj.rows[0].revenueCents, 120000);
    assert.equal(sumProj.rows[0].expenseCents, 45000);
    assert.equal(sumProj.rows[0].netProfitCents, 75000);

    const sumLocRes = await fetch(`${baseUrl}/dimensions/summary?dimension=location`, {
      headers: { Cookie: cookie },
    });
    const sumLoc = await sumLocRes.json();
    assert.equal(sumLoc.rows.length, 1);
    assert.equal(sumLoc.rows[0].code, 'TANK-01');
    assert.equal(sumLoc.rows[0].netProfitCents, 75000);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
