import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { actorHasPermission } from '../src/models/auth/permissions.js';
import { createCatalog } from '../src/models/catalog/catalog.js';
import { createApp } from '../src/app.js';

test('#105: actorHasPermission fails closed when actor is null or undefined', () => {
  assert.equal(actorHasPermission(null, 'journal.create'), false);
  assert.equal(actorHasPermission(undefined, 'users.manage'), false);
  assert.equal(actorHasPermission({ role: 'admin' }, 'users.manage'), true);
});

test('#74: PATCH/POST /api/v1/users strips enforceSod: false and enforces Cross-Module SoD', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-sod-74-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
  });
  const sys = catalog.createSystem(
    {
      name: 'SoD Hardening Corp',
      slug: 'sod-hardening',
      environment: 'prod',
      entityType: 'COMPANY_PTY_LTD',
      governanceMode: 'ENTERPRISE_SOD',
      adminUser: {
        username: 'admin.sod',
        givenName: 'Alice',
        familyName: 'Admin',
        password: 'AdminPassword123!',
        adminPassword: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );
  const ctx = catalog.getSystemContext(sys.slug);
  const adminUser = ctx.auth.createUser({
    username: 'alice.admin',
    givenName: 'Alice',
    familyName: 'Admin',
    password: 'AliceOpsPassword123!',
    role: 'viewer',
    allAppsAccess: false,
    allowedAppKeys: [],
    hasAdminDuty: true,
    adminRole: 'admin',
    adminPassword: 'AdminPassword123!',
  });
  ctx.erpStore.setUserGrants(
    adminUser.id,
    {
      isErpAdmin: true,
      enforceSod: false,
      modules: { books: { operationalRole: 'viewer', isModuleAdmin: false } },
    },
    'system'
  );
  const bob = ctx.auth.createUser({
    username: 'bob.ops',
    givenName: 'Bob',
    familyName: 'Ops',
    password: 'BobPassword123!',
    role: 'bookkeeper',
  });

  const app = createApp(catalog, { erpDataDir: tmpDir });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'alice.admin',
        password: 'AdminPassword123!',
        duty: 'admin',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];

    // Attempt 1: Admin tries to inject enforceSod: false to give Bob both Module Admin + Owner (SOD-CRIT-02)
    const crit2 = await fetch(`${base}/api/v1/users/${bob.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({
        erpGrants: {
          enforceSod: false,
          isErpAdmin: false,
          modules: {
            books: { operationalRole: 'owner', isModuleAdmin: true },
          },
        },
      }),
    });
    assert.equal(crit2.status, 409, 'enforceSod: false must be stripped and SOD-CRIT-02 blocked');

    // Attempt 2: Admin tries to self-escalate via enforceSod: false (SOD-CRIT-01)
    const crit1 = await fetch(`${base}/api/v1/users/${adminUser.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({
        erpGrants: {
          enforceSod: false,
          isErpAdmin: true,
          modules: {
            books: { operationalRole: 'owner', isModuleAdmin: false },
          },
        },
      }),
    });
    assert.equal(crit1.status, 409, 'Admin self-escalation via enforceSod: false must be blocked');

    // Attempt 3: Admin tries to self-escalate via syncUserGrantsFromAppAccess (allAppsAccess)
    const crit1Sync = await fetch(`${base}/api/v1/users/${adminUser.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({
        allAppsAccess: true,
        role: 'owner',
      }),
    });
    assert.equal(crit1Sync.status, 409, 'Admin self-escalation via syncUserGrantsFromAppAccess must be blocked');
  } finally {
    server.close();
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
