import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';

test('Wave 1 Auth Hardening (#86, #87, #88, #89)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-wave1-auth-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });
  const sys = catalog.createSystem(
    {
      name: 'Wave 1 Auth Corp',
      slug: 'wave1-auth',
      environment: 'prod',
      enabledModules: ['leases', 'stock'],
      adminUser: {
        username: 'admin.w1',
        givenName: 'Admin',
        familyName: 'W1',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );
  const ctx = catalog.getSystemContext(sys.slug);

  // Create a second ledger so we can test ledger-scope restrictions
  const ledger2Info = ctx.db
    .prepare("INSERT INTO ledgers (name, currency) VALUES ('Restricted Secondary Ledger', 'AUD')")
    .run();
  const ledger2 = { id: Number(ledger2Info.lastInsertRowid) };

  // Viewer user
  const viewerUser = ctx.auth.createUser({
    username: 'viewer.w1',
    givenName: 'View',
    familyName: 'Only',
    password: 'ViewerPassword123!',
    role: 'viewer',
    allSystemsAccess: false,
    allowedLedgerIds: [1],
  });
  ctx.erpStore.setUserGrants(
    viewerUser.id,
    {
      isErpAdmin: false,
      enforceSod: false,
      modules: {
        books: { operationalRole: 'viewer', isModuleAdmin: false },
        stock: { operationalRole: 'viewer', isModuleAdmin: false },
        leases: { operationalRole: 'viewer', isModuleAdmin: false },
      },
    },
    'system'
  );

  // Owner user
  ctx.auth.createUser({
    username: 'owner.w1',
    givenName: 'Owner',
    familyName: 'W1',
    password: 'OwnerPassword123!',
    role: 'owner',
    allSystemsAccess: true,
  });

  // Ledger-restricted security_admin (only allowedLedgerIds: [1]) for #89
  const secAdmin = ctx.auth.createUser({
    username: 'secadmin.w1',
    givenName: 'Sec',
    familyName: 'Admin',
    password: 'SecPassword123!',
    role: 'security_admin',
    allSystemsAccess: false,
    allowedLedgerIds: [1],
  });

  const app = createApp(catalog, { erpDataDir: tmpDir });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // Login as viewer
    const vLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'viewer.w1',
        password: 'ViewerPassword123!',
        duty: 'operator',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(vLogin.status, 200);
    const vCookie = vLogin.headers.get('set-cookie').split(';')[0];

    // Login as owner
    const oLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'owner.w1',
        password: 'OwnerPassword123!',
        duty: 'operator',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(oLogin.status, 200);
    const oCookie = oLogin.headers.get('set-cookie').split(';')[0];

    // #86: Viewer cannot write module config
    const cfgStock = await fetch(`${base}/stock/api/v1/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: vCookie, 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ defaultCostingMethod: 'fifo' }),
    });
    assert.equal(cfgStock.status, 403);
    assert.ok(['CONFIG_WRITE_FORBIDDEN', 'MODULE_WRITE_FORBIDDEN'].includes((await cfgStock.json()).code));

    const cfgLeasing = await fetch(`${base}/leasing/api/v1/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: vCookie, 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ erpBooksBaseUrl: 'http://evil.example.com', apiToken: 'stolen' }),
    });
    assert.equal(cfgLeasing.status, 403);

    // #87: Viewer restricted to ledger 1 cannot mint identity context for ledger 2 or another slug
    const badCtxLedger = await fetch(`${base}/api/v1/identity/context`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: vCookie, 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ activeLedgerId: ledger2.id }),
    });
    assert.equal(badCtxLedger.status, 403);

    const badCtxSlug = await fetch(`${base}/api/v1/identity/context`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: vCookie, 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ activeSystemSlug: 'victim-tenant' }),
    });
    assert.equal(badCtxSlug.status, 403);
    assert.equal((await badCtxSlug.json()).code, 'CROSS_TENANT_CONTEXT_FORBIDDEN');

    // #88: Viewer cannot call /api/v1/erp/provision, and owner cannot provision another slug
    const badProvViewer = await fetch(`${base}/api/v1/erp/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: vCookie, 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ systemSlug: sys.slug }),
    });
    assert.equal(badProvViewer.status, 403);
    assert.equal((await badProvViewer.json()).code, 'PROVISION_FORBIDDEN');

    const badProvCrossTenant = await fetch(`${base}/api/v1/erp/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: oCookie, 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ systemSlug: 'other-tenant-db' }),
    });
    assert.equal(badProvCrossTenant.status, 403);
    assert.equal((await badProvCrossTenant.json()).code, 'CROSS_TENANT_PROVISION_FORBIDDEN');

    // #89: Ledger-restricted security_admin omitting allowedLedgerIds must NOT get allSystemsAccess: true
    const restrictedIssuer = {
      ...secAdmin,
      allSystemsAccess: false,
      allowedLedgerIds: [1],
    };
    const minted = ctx.auth.createServiceToken(
      {
        name: 'Scoped Token Without Explicit Ledgers',
        permissions: ['tokens.manage'],
        // allowedLedgerIds intentionally omitted
      },
      restrictedIssuer,
      sys.slug
    );
    const resolvedTokenUser = ctx.auth.authenticateServiceToken(minted.token);
    assert.ok(resolvedTokenUser);
    assert.equal(resolvedTokenUser.allSystemsAccess, false);
    assert.deepEqual(resolvedTokenUser.allowedLedgerIds, [1]);
  } finally {
    server.close();
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
