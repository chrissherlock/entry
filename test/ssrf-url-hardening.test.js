import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertTrustedServiceUrl,
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
} from '../packages/shared-config/index.js';
import { createCatalog } from '../src/models/catalog/catalog.js';
import { createApp } from '../src/app.js';

test('assertTrustedServiceUrl rejects SSRF vectors and embedded credentials', () => {
  assert.throws(
    () => assertTrustedServiceUrl('http://169.254.169.254/latest/meta-data', { allowLoopback: true }),
    UntrustedServiceUrlError
  );
  assert.throws(
    () => assertTrustedServiceUrl('http://evil.example.com', { allowLoopback: true }),
    UntrustedServiceUrlError
  );
  assert.throws(
    () => assertTrustedServiceUrl('file:///etc/passwd', { allowLoopback: true }),
    UntrustedServiceUrlError
  );
  assert.throws(
    () => assertTrustedServiceUrl('http://user:pass@127.0.0.1:3000', { allowLoopback: true }),
    UntrustedServiceUrlError
  );
  assert.equal(
    assertTrustedServiceUrl('http://127.0.0.1:3000/ignored/path', { allowLoopback: true }),
    'http://127.0.0.1:3000'
  );
});

test('resolveTrustedErpBooksBaseUrl ignores Host header and rejects untrusted client erpBooksBaseUrl', () => {
  const fakeReq = {
    socket: { localPort: 4123 },
    headers: { host: 'evil.example.com:80' },
    body: {},
  };
  assert.equal(resolveTrustedErpBooksBaseUrl(fakeReq), 'http://127.0.0.1:4123');

  // Matching self origin is permitted
  assert.equal(
    resolveTrustedErpBooksBaseUrl({ ...fakeReq, body: { erpBooksBaseUrl: 'http://127.0.0.1:4123' } }),
    'http://127.0.0.1:4123'
  );

  // Arbitrary external or cloud metadata URL is rejected
  assert.throws(
    () => resolveTrustedErpBooksBaseUrl({ ...fakeReq, body: { erpBooksBaseUrl: 'http://169.254.169.254' } }),
    UntrustedServiceUrlError
  );
  assert.throws(
    () => resolveTrustedErpBooksBaseUrl({ ...fakeReq, body: { erpBooksBaseUrl: 'http://127.0.0.1:9999' } }),
    UntrustedServiceUrlError
  );
});

test('HTTP SSRF hardening (#72, #73): tie-out ignores leasingBaseUrl and all 7 satellite dispatchers reject untrusted erpBooksBaseUrl', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ssrf-test-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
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
        payables: { operationalRole: 'owner', isModuleAdmin: false },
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
