import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';

test('Catalog Admin Module Governance & Diagnostics: enable/disable per-system modules, 403 MODULE_DISABLED, and debug logging', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-erp-catalog-gov-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });

  const sys = catalog.createSystem(
    {
      name: 'Governed Books',
      slug: 'governed-prod',
      environment: 'prod',
      adminUser: {
        username: 'admin.gov',
        givenName: 'Gov',
        familyName: 'Admin',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );

  const ctx = catalog.getSystemContext(sys.slug);
  ctx.auth.createUser({
    username: 'op.gov',
    givenName: 'Op',
    familyName: 'User',
    password: 'OpPassword123!',
    role: 'owner',
    allSystemsAccess: true,
    allAppsAccess: true,
  });

  const app = createApp(catalog, { erpDataDir: tmpDir });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Login as Catalog Admin
    const catLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'catalog',
        username: 'sysadmin',
        password: 'CatalogPassword123!',
      }),
    });
    assert.equal(catLogin.status, 200);
    const catCookie = catLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    // 2. Disable stock & payroll for this system (keep leases & loans enabled)
    const modPatch = await fetch(`${base}/api/v1/catalog/systems/${sys.id}/modules`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: catCookie },
      body: JSON.stringify({ enabledModules: ['leases', 'loans'] }),
    });
    assert.equal(modPatch.status, 200);
    const modPatchBody = await modPatch.json();
    assert.deepEqual(modPatchBody.system.enabledModules, ['leases', 'loans']);

    // 3. Sign in as operator on that system
    const opLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'op.gov',
        password: 'OpPassword123!',
        duty: 'operator',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(opLogin.status, 200);
    const opCookie = opLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    // /api/v1/erp/apps omits disabled modules (stock, payroll) and includes entry, leases, loans
    const appsRes = await fetch(`${base}/api/v1/erp/apps`, { headers: { Cookie: opCookie } });
    assert.equal(appsRes.status, 200);
    const appsBody = await appsRes.json();
    const keys = appsBody.apps.map((a) => a.key);
    assert.deepEqual(keys, ['entry', 'leases', 'loans']);

    // Disabled module returns 403 MODULE_DISABLED; enabled module returns 200
    const stockRes = await fetch(`${base}/stock/api/v1/status`, { headers: { Cookie: opCookie } });
    assert.equal(stockRes.status, 403);
    const stockBody = await stockRes.json();
    assert.equal(stockBody.code, 'MODULE_DISABLED');

    const leaseRes = await fetch(`${base}/leases/api/v1/status`, { headers: { Cookie: opCookie } });
    assert.equal(leaseRes.status, 200);

    // 4. Re-enable stock and verify immediate access without losing data
    const reEnableRes = await fetch(`${base}/api/v1/catalog/systems/${sys.id}/modules`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: catCookie },
      body: JSON.stringify({ enabledModules: ['leases', 'loans', 'stock'] }),
    });
    assert.equal(reEnableRes.status, 200);
    assert.equal((await fetch(`${base}/stock/api/v1/status`, { headers: { Cookie: opCookie } })).status, 200);

    // 5. Toggle debugLogging in Catalog Settings and inspect /api/v1/catalog/diagnostics
    const settingsRes = await fetch(`${base}/api/v1/catalog/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: catCookie },
      body: JSON.stringify({ debugLogging: true }),
    });
    assert.equal(settingsRes.status, 200);
    const settingsBody = await settingsRes.json();
    assert.equal(settingsBody.settings.debugLogging, true);

    const diagRes = await fetch(`${base}/api/v1/catalog/diagnostics`, { headers: { Cookie: catCookie } });
    assert.equal(diagRes.status, 200);
    const diagBody = await diagRes.json();
    assert.equal(diagBody.debugLogging, true);
    assert.ok(diagBody.logging);
    assert.ok(['journald', 'files', 'console'].includes(diagBody.logging.destination));
    assert.ok(Array.isArray(diagBody.modules));
    assert.equal(diagBody.modules.length, 12);
    assert.deepEqual(
      diagBody.modules.map((m) => m.name),
      [
        'Entry.Books',
        'Entry.Treasury',
        'Entry.Payables',
        'Entry.Receivables',
        'Entry.Lease',
        'Entry.Loan',
        'Entry.Stock',
        'Entry.Pay',
        'Entry.Tax',
        'Entry.Assets',
        'Entry.Projects',
        'Entry.Investments',
      ]
    );
  } finally {
    server.close();
    app.erpApps?.leaseApp?.closeAll?.();
    app.erpApps?.loanApp?.closeAll?.();
    app.erpApps?.stockApp?.closeAll?.();
    app.erpApps?.payrollApp?.closeAll?.();
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
