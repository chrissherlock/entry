import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';

test('Entry.ERP Per-App User Entitlements: restricted app access, 403 enforcement, filtered /api/v1/erp/apps, and audited grants', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-erp-app-access-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });

  const sys = catalog.createSystem(
    {
      name: 'App Access Books',
      slug: 'app-access-prod',
      environment: 'prod',
      adminUser: {
        username: 'admin.erp',
        givenName: 'ERP',
        familyName: 'Admin',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );

  const ctx = catalog.getSystemContext(sys.slug);
  ctx.auth.createUser({
    username: 'admin.erp',
    givenName: 'ERP',
    familyName: 'Admin',
    password: 'AdminPassword123!',
    role: 'admin',
    adminRole: 'admin',
    adminPassword: 'AdminDutyPassword123!',
  });
  const stockOnlyUser = ctx.auth.createUser({
    username: 'stock.clerk',
    givenName: 'Sam',
    familyName: 'Stock',
    password: 'StockPassword123!',
    role: 'owner',
    allSystemsAccess: true,
    allAppsAccess: false,
    allowedAppKeys: ['entry', 'stock'],
  });
  assert.equal(stockOnlyUser.allAppsAccess, false);
  assert.deepEqual(stockOnlyUser.allowedAppKeys, ['entry', 'stock']);

  const app = createApp(catalog, { erpDataDir: tmpDir });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // Sign in as stock-only operator
    const opLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'stock.clerk',
        password: 'StockPassword123!',
        duty: 'operator',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(opLogin.status, 200);
    const opCookie = opLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    // /api/v1/erp/apps reflects per-user allowed flags
    const appsRes = await fetch(`${base}/api/v1/erp/apps`, { headers: { Cookie: opCookie } });
    const appsBody = await appsRes.json();
    const byKey = new Map(appsBody.apps.map((a) => [a.key, a]));
    assert.equal(byKey.get('entry').allowed, true);
    assert.equal(byKey.get('stock').allowed, true);
    assert.equal(byKey.get('leases').allowed, false);
    assert.equal(byKey.get('loans').allowed, false);
    assert.equal(byKey.get('payroll').allowed, false);

    // Allowed app succeeds, denied apps return 403 APP_ACCESS_DENIED
    assert.equal((await fetch(`${base}/stock/api/v1/status`, { headers: { Cookie: opCookie } })).status, 200);
    for (const deniedPath of ['/leases/api/v1/status', '/loans/api/v1/status', '/payroll/api/v1/status']) {
      const res = await fetch(`${base}${deniedPath}`, { headers: { Cookie: opCookie } });
      assert.equal(res.status, 403, `Expected 403 on ${deniedPath}`);
      const body = await res.json();
      assert.equal(body.code, 'APP_ACCESS_DENIED');
    }

    // Admin signs in under Admin Duty and grants Entry.Lease access
    const adminLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'admin.erp',
        password: 'AdminDutyPassword123!',
        duty: 'admin',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    const patchRes = await fetch(`${base}/api/v1/users/${stockOnlyUser.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        allAppsAccess: false,
        allowedAppKeys: ['entry', 'stock', 'leases'],
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchBody = await patchRes.json();
    assert.deepEqual(patchBody.user.allowedAppKeys, ['entry', 'leases', 'stock']);

    // Verify Entry.Lease now succeeds for stock.clerk while Entry.Loan remains 403
    assert.equal((await fetch(`${base}/leases/api/v1/status`, { headers: { Cookie: opCookie } })).status, 200);
    assert.equal((await fetch(`${base}/loans/api/v1/status`, { headers: { Cookie: opCookie } })).status, 403);

    // Verify audit trail recorded the appAccess diff
    const auditLogs = ctx.audit.list({ limit: 10 });
    const updateEntry = auditLogs.find((a) => a.action === 'user.update' && Number(a.targetId) === stockOnlyUser.id);
    assert.ok(updateEntry, 'Expected user.update audit entry');
    assert.ok(updateEntry.details?.appAccess, 'Expected appAccess diff in audit details');
    assert.match(updateEntry.details.appAccess.to, /Entry\.Lease/);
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
