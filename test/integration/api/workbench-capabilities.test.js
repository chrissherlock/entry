import { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createApp } from '../../../src/app.js';

async function startServer(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

test('Stage 2 API: GET /api/v1/me/capabilities and /api/v1/workbench/summary require auth and return permission-composed state', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-wb-cap-'));
  const dbPath = path.join(tmpDir, 'books.db');
  const db = createDatabase(dbPath);
  bootstrapTestLocalErpIdentity(db);
  const app = createApp(db, { disableTraceStore: true });
  const { server, baseUrl } = await startServer(app);

  try {
    // Unauthenticated requests are denied
    const unauthCap = await fetch(`${baseUrl}/api/v1/me/capabilities`);
    assert.equal(unauthCap.status, 401);
    const unauthSum = await fetch(`${baseUrl}/api/v1/workbench/summary`);
    assert.equal(unauthSum.status, 401);

    // Bootstrap first admin/owner user using generated first-run setup token
    const rawToken = fs.readFileSync(path.join(tmpDir, '.first-run-setup-token'), 'utf8').trim();
    const setupRes = await fetch(`${baseUrl}/api/v1/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({
        setupToken: rawToken,
        username: 'owner',
        givenName: 'Test',
        familyName: 'Owner',
        password: 'StrongPassword!2026',
        adminPassword: 'AdminPassword!2026',
      }),
    });
    assert.equal(setupRes.status, 201);
    const cookie = setupRes.headers.get('set-cookie')?.split(';')[0] || '';
    assert.ok(cookie, 'Setup must issue a session cookie');

    // Capabilities endpoint under Admin Duty enforces Three-Tier SoD (zero operational sidebar groups)
    const capRes = await fetch(`${baseUrl}/api/v1/me/capabilities`, {
      headers: { Cookie: cookie },
    });
    assert.equal(capRes.status, 200);
    assert.match(capRes.headers.get('cache-control') || '', /no-store/i);
    const capBody = await capRes.json();
    assert.equal(capBody.user.username, 'owner');
    assert.equal(capBody.activeDuty, 'admin');
    assert.deepEqual(capBody.accessTiers, ['general']);
    assert.deepEqual(capBody.fieldScopes, [], 'Admin Duty must not inherit operational sensitive-field scopes');
    assert.ok(Array.isArray(capBody.capabilities) && capBody.capabilities.includes('settings:iam:manage'));
    assert.deepEqual(capBody.ui.sidebarGroups, []);
    assert.equal(capBody.ui.zeroPermissionFallback, false);

    // Workbench summary under Admin Duty returns zero operational workspaces
    const adminSumRes = await fetch(`${baseUrl}/api/v1/workbench/summary`, {
      headers: { Cookie: cookie },
    });
    assert.equal(adminSumRes.status, 200);
    assert.match(adminSumRes.headers.get('cache-control') || '', /no-store/i);
    const adminSumBody = await adminSumRes.json();
    assert.deepEqual(adminSumBody.workspaces, []);

    // Sign in under Operational Duty to access operational capabilities & workspaces
    const opLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({
        username: 'owner',
        password: 'StrongPassword!2026',
        duty: 'operator',
      }),
    });
    assert.equal(opLoginRes.status, 200);
    const opCookie = opLoginRes.headers.get('set-cookie')?.split(';')[0] || '';
    assert.ok(opCookie, 'Operational login must issue a session cookie');

    const opCapRes = await fetch(`${baseUrl}/api/v1/me/capabilities`, {
      headers: { Cookie: opCookie },
    });
    assert.equal(opCapRes.status, 200);
    const opCapBody = await opCapRes.json();
    assert.equal(opCapBody.activeDuty, 'operator');
    assert.deepEqual(opCapBody.accessTiers, ['general']);
    assert.deepEqual(opCapBody.fieldScopes, []);
    assert.ok(Array.isArray(opCapBody.ui.sidebarGroups) && opCapBody.ui.sidebarGroups.length > 0);

    const sumRes = await fetch(`${baseUrl}/api/v1/workbench/summary`, {
      headers: { Cookie: opCookie },
    });
    assert.equal(sumRes.status, 200);
    assert.match(sumRes.headers.get('cache-control') || '', /no-store/i);
    const sumBody = await sumRes.json();
    assert.ok(Array.isArray(sumBody.headlineMetrics));
    assert.ok(Array.isArray(sumBody.needsAttention));
    assert.ok(Array.isArray(sumBody.workspaces) && sumBody.workspaces.length > 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
