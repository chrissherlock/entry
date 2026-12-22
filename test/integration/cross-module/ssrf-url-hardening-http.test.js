import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
import { createApp } from '../../../src/app.js';

test('HTTP SSRF hardening (#72, #73): tie-out ignores leasingBaseUrl and all 7 satellite dispatchers reject untrusted erpBooksBaseUrl', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ssrf-test-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });
  const sys = catalog.createSystem(
    {
      name: 'SSRF Test Books',
      slug: 'ssrf-test',
      environment: 'prod',
      enabledModules: ['leases', 'loans', 'treasury', 'payables', 'projects', 'assets', 'investments'],
      adminUser: {
        username: 'admin.ssrf',
        givenName: 'Admin',
        familyName: 'SSRF',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );
  const ctx = catalog.getSystemContext(sys.slug);
  const opsUser = ctx.auth.createUser({
    username: 'ops.ssrf',
    givenName: 'Ops',
    familyName: 'SSRF',
    password: 'OpsPassword123!',
    role: 'owner',
    allSystemsAccess: true,
    allAppsAccess: true,
  });
  ctx.erpStore.setUserGrants(
    opsUser.id,
    {
      isErpAdmin: false,
      enforceSod: false,
      modules: {
        books: { operationalRole: 'owner', isModuleAdmin: false },
        leases: { operationalRole: 'owner', isModuleAdmin: false },
        loans: { operationalRole: 'owner', isModuleAdmin: false },
        treasury: { operationalRole: 'owner', isModuleAdmin: false },
        payables: { operationalRole: 'operator', domainRole: 'ap_clerk', isModuleAdmin: false },
        projects: { operationalRole: 'owner', isModuleAdmin: false },
        assets: { operationalRole: 'owner', isModuleAdmin: false },
        investments: { operationalRole: 'owner', isModuleAdmin: false },
      },
    },
    { id: 'sys', username: 'sysadmin', role: 'admin', activeDuty: 'admin' }
  );

  const app = createApp(catalog, { erpDataDir: tmpDir });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'ops.ssrf',
        password: 'OpsPassword123!',
        duty: 'operator',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];

    // #72: tie-out must ignore client-supplied leasingBaseUrl (must NOT attempt outbound SSRF)
    const tieOut = await fetch(
      `${base}/api/v1/reports/control-account-tie-out?asOf=2026-12-15&leasingBaseUrl=${encodeURIComponent('http://169.254.169.254/latest/meta-data')}`,
      { headers: { Cookie: cookie } }
    );
    assert.equal(tieOut.status, 200);
    const tieOutBody = await tieOut.json();
    assert.ok(Array.isArray(tieOutBody.accounts) || Array.isArray(tieOutBody.rows) || Boolean(tieOutBody.asOfDate));

    // #73: all 7 satellite outbox dispatch endpoints must reject untrusted erpBooksBaseUrl with 400
    const dispatchPaths = [
      '/leasing/api/v1/outbox/dispatch',
      '/loans/api/v1/outbox/dispatch',
      '/treasury/api/v1/outbox/dispatch',
      '/payables/api/v1/outbox/dispatch',
      '/projects/api/v1/outbox/dispatch',
      '/assets/api/v1/outbox/dispatch',
      '/investments/api/v1/outbox/dispatch',
    ];
    for (const p of dispatchPaths) {
      const res = await fetch(`${base}${p}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookie,
          'X-Requested-With': 'fetch',
        },
        body: JSON.stringify({ erpBooksBaseUrl: 'http://169.254.169.254/latest/meta-data' }),
      });
      assert.equal(res.status, 400, `Expected 400 UNTRUSTED_SERVICE_URL for ${p}, got ${res.status}`);
      const body = await res.json();
      assert.equal(body?.error?.code, 'UNTRUSTED_SERVICE_URL', `Expected UNTRUSTED_SERVICE_URL code for ${p}`);
    }
  } finally {
    server.close();
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
