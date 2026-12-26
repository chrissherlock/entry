import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';

test('#83: Commercial Lifecycle endpoints enforce requirePermission (viewer blocked on all mutations)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-comm-rbac-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });
  const sys = catalog.createSystem(
    {
      name: 'Commercial RBAC Corp',
      slug: 'comm-rbac',
      environment: 'prod',
      adminUser: {
        username: 'admin.c',
        givenName: 'Admin',
        familyName: 'C',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );
  const ctx = catalog.getSystemContext(sys.slug);
  ctx.auth.createUser({
    username: 'viewer.c',
    givenName: 'View',
    familyName: 'Only',
    password: 'ViewerPassword123!',
    role: 'viewer',
  });

  const app = createApp(catalog, { erpDataDir: tmpDir });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'viewer.c', password: 'ViewerPassword123!', duty: 'operator', systemSlug: sys.slug }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];

    const routes = [
      '/api/v1/commercial/quotes',
      '/api/v1/commercial/quotes/1/accept',
      '/api/v1/commercial/sales-orders/1/deliver',
      '/api/v1/commercial/sales-orders/1/invoice',
      '/api/v1/commercial/sales-orders/1/credit-note',
      '/api/v1/commercial/purchase-requests',
      '/api/v1/commercial/purchase-requests/1/approve',
      '/api/v1/commercial/purchase-requests/1/convert-to-po',
      '/api/v1/commercial/purchase-orders/1/receive',
      '/api/v1/commercial/purchase-orders/1/three-way-match',
    ];
    for (const r of routes) {
      const res = await fetch(`${base}${r}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Requested-With': 'fetch' },
        body: JSON.stringify({}),
      });
      assert.equal(res.status, 403, `Expected 403 for viewer on ${r}, got ${res.status}`);
    }
  } finally {
    server.close();
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
