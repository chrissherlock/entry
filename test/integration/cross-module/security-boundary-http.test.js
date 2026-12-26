import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';

async function startServer(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

test('Issues #104, #106, #107, #120: CSRF on satellites, diagnostics RBAC, accounting commands RBAC, and posting-rules admin scoping', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-w3-sec-'));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  catalog.createCatalogAdmin({ username: 'catadmin', password: 'Password123!' });
  const sys = catalog.createSystem(
    { name: 'Wave3 Sec Corp', currency: 'AUD', accountingMethod: 'accrual' },
    'admin'
  );
  const ctx = catalog.getSystemContext(sys.slug);

  // Create a clerk/operator user without audit.view or accounts.manage, and a custom no-ledger-view role
  const noViewRole = ctx.auth.createRole({
    name: 'No Ledger View',
    permissions: ['journal.create'],
  });
  ctx.auth.createUser({
    username: 'limited_op',
    displayName: 'Limited Op',
    password: 'Password123!',
    role: noViewRole.key,
  });

  // Create a non-books Module Admin (admin duty, but NOT ERP admin and NOT books module admin)
  const stockAdmin = ctx.auth.createUser({
    username: 'stock_mod_admin',
    displayName: 'Stock Mod Admin',
    password: 'Password123!',
    role: 'viewer',
    adminRole: 'auditor',
    adminPassword: 'AdminPassword123!',
  });
  ctx.erpStore.setUserGrants(
    stockAdmin.id,
    {
      isErpAdmin: false,
      modules: {
        books: { operationalRole: 'viewer', isModuleAdmin: false },
        stock: { operationalRole: 'none', isModuleAdmin: true },
      },
    },
    { id: 1, username: 'admin' },
    { enforceSod: false }
  );

  const app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
  const { server, baseUrl } = await startServer(app);
  try {
    // Sign in as limited_op
    const loginOp = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ systemSlug: sys.slug, username: 'limited_op', password: 'Password123!' }),
    });
    assert.equal(loginOp.status, 200);
    const opCookie = loginOp.headers.get('set-cookie').split(';')[0];

    // #104: Cross-origin mutating request to satellite API must be blocked with 403 CSRF_ORIGIN_MISMATCH
    const csrfRes = await fetch(`${baseUrl}/treasury/api/v1/accounts`, {
      method: 'POST',
      headers: {
        Cookie: opCookie,
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Evil Account' }),
    });
    assert.equal(csrfRes.status, 403);
    const csrfBody = await csrfRes.json();
    assert.equal(csrfBody.code, 'CSRF_ORIGIN_MISMATCH');

    // #107: GET /api/v1/erp/diagnostics must be blocked for users without audit.view or Admin Duty
    const diagRes = await fetch(`${baseUrl}/api/v1/erp/diagnostics`, {
      headers: { Cookie: opCookie },
    });
    assert.equal(diagRes.status, 403);
    const diagBody = await diagRes.json();
    assert.equal(diagBody.code, 'DIAGNOSTICS_FORBIDDEN');

    // #120: GET /api/v1/accounting/commands requires ledger.view permission
    const cmdRes = await fetch(`${baseUrl}/api/v1/accounting/commands`, {
      headers: { Cookie: opCookie },
    });
    assert.equal(cmdRes.status, 403);

    // #106: Stock-only Module Admin in Admin Duty must NOT bypass accounts.manage on POST /api/v1/posting-rules
    const loginStockAdmin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({
        systemSlug: sys.slug,
        username: 'stock_mod_admin',
        password: 'AdminPassword123!',
        duty: 'admin',
      }),
    });
    assert.equal(loginStockAdmin.status, 200);
    const saCookie = loginStockAdmin.headers.get('set-cookie').split(';')[0];

    const prRes = await fetch(`${baseUrl}/api/v1/posting-rules`, {
      method: 'POST',
      headers: {
        Cookie: saCookie,
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({
        moduleKey: 'entry.stock',
        eventType: 'STOCK_CONSUMABLE_PURCHASED',
        debitAccountId: 1,
        creditAccountId: 2,
      }),
    });
    assert.equal(prRes.status, 403);
  } finally {
    await new Promise((r) => server.close(r));
    await app.closeAll();
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
