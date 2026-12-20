import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
import { createApp } from '../../../src/app.js';
import { DEFAULT_ERP_APPS } from '../../../apps/shell/index.js';
import { openLeasingDatabase } from '../../../apps/leasing/db.js';
import { openLeaseDatabase } from '../../../apps/leases/db.js';
import { migrateLegacyNovatedToLeasing } from '../../../apps/leasing/migrate-novated.js';

test('#66: Provisioning, diagnostics, and /leases deprecation compatibility adapter', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-lease-consol-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
  });
  const sys = catalog.createSystem(
    {
      name: 'Lease Consolidation Test',
      slug: 'lease-consol',
      environment: 'prod',
      enabledModules: ['leases', 'loans'],
      adminUser: {
        username: 'admin.lc',
        givenName: 'Admin',
        familyName: 'LC',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );
  const ctx = catalog.getSystemContext(sys.slug);
  ctx.auth.createUser({
    username: 'ops.lc',
    givenName: 'Ops',
    familyName: 'LC',
    password: 'OpsPassword123!',
    role: 'owner',
    allSystemsAccess: true,
  });

  const app = createApp(catalog, { erpDataDir: tmpDir });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const loginRes = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'ops.lc',
        password: 'OpsPassword123!',
        duty: 'operator',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    // 1. Diagnostics lists exactly one Lease module pointing to /leasing/health
    const diagRes = await fetch(`${base}/api/v1/erp/diagnostics`, { headers: { Cookie: cookie } });
    assert.equal(diagRes.status, 200);
    const diag = await diagRes.json();
    const leaseDiags = diag.modules.filter((m) => m.key === 'leases' || m.key === 'leasing');
    assert.equal(leaseDiags.length, 1);
    assert.equal(leaseDiags[0].canonicalPath, '/leasing');
    assert.equal(leaseDiags[0].healthPath, '/leasing/health');

    // 2. Provisioning normalizes legacy 'leases' to canonical 'leasing' without duplicate DB
    const provRes = await fetch(`${base}/api/v1/erp/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ systemSlug: sys.slug, modules: ['leases', 'leasing'] }),
    });
    assert.equal(provRes.status, 201);
    const prov = await provRes.json();
    assert.deepEqual(
      prov.initialized.map((i) => i.module),
      ['leasing']
    );
    assert.equal(fs.existsSync(path.join(tmpDir, 'apps', 'leasing', `${sys.slug}.db`)), true);
    assert.equal(fs.existsSync(path.join(tmpDir, 'apps', 'leases', `${sys.slug}.db`)), false);

    // 3. Legacy /leases compatibility adapter emits explicit deprecation headers
    const legacyRes = await fetch(`${base}/leases/api/v1/status`, { headers: { Cookie: cookie } });
    assert.equal(legacyRes.status, 200);
    assert.equal(legacyRes.headers.get('deprecation'), 'true');
    assert.equal(legacyRes.headers.get('x-canonical-module'), 'entry.lease');
    assert.equal(legacyRes.headers.get('x-canonical-path'), '/leasing');
    assert.equal(legacyRes.headers.get('link'), '</leasing>; rel="successor-version"');

    // 4. Canonical /leasing endpoint does NOT emit Deprecation header
    const canonRes = await fetch(`${base}/leasing/health`, { headers: { Cookie: cookie } });
    assert.equal(canonRes.status, 200);
    assert.equal(canonRes.headers.get('deprecation'), null);
  } finally {
    server.close();
    app.erpApps.closeIdentityDb();
    if (typeof catalog.closeAll === 'function') await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
