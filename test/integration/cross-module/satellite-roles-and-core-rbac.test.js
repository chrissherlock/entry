import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';

test('#84 & #85: Satellite operationalRole/domainRole enforcement and /api/v1/core/* actor/RBAC/tenant guards', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-sat-core-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });
  const sysA = catalog.createSystem(
    {
      name: 'Tenant A',
      slug: 'tenant-a',
      environment: 'prod',
      enabledModules: ['treasury', 'payables'],
      adminUser: {
        username: 'admin.a',
        givenName: 'Admin',
        familyName: 'A',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );
  const sysB = catalog.createSystem(
    {
      name: 'Tenant B',
      slug: 'tenant-b',
      environment: 'prod',
      adminUser: {
        username: 'admin.b',
        givenName: 'Admin',
        familyName: 'B',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );
  const ctxA = catalog.getSystemContext(sysA.slug);

  // Viewer across treasury & payables
  const viewer = ctxA.auth.createUser({
    username: 'auditor.a',
    givenName: 'Aud',
    familyName: 'Itor',
    password: 'ViewerPassword123!',
    role: 'viewer',
  });
  ctxA.erpStore.setUserGrants(
    viewer.id,
    {
      isErpAdmin: false,
      enforceSod: false,
      modules: {
        books: { operationalRole: 'viewer', isModuleAdmin: false },
        treasury: { operationalRole: 'viewer', isModuleAdmin: false },
        payables: { operationalRole: 'viewer', isModuleAdmin: false },
      },
    },
    'system'
  );

  // AP Clerk (cannot approve payment batches) & Bank Reconciler (cannot initiate payments)
  const clerk = ctxA.auth.createUser({
    username: 'clerk.a',
    givenName: 'AP',
    familyName: 'Clerk',
    password: 'ClerkPassword123!',
    role: 'bookkeeper',
  });
  ctxA.erpStore.setUserGrants(
    clerk.id,
    {
      isErpAdmin: false,
      enforceSod: false,
      modules: {
        books: { operationalRole: 'operator', isModuleAdmin: false },
        payables: { operationalRole: 'approver', domainRole: 'ap_clerk', isModuleAdmin: false },
        treasury: { operationalRole: 'operator', domainRole: 'bank_reconciler', isModuleAdmin: false },
      },
    },
    'system'
  );

  const app = createApp(catalog, { erpDataDir: tmpDir });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const vLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'auditor.a', password: 'ViewerPassword123!', duty: 'operator', systemSlug: sysA.slug }),
    });
    const vCookie = vLogin.headers.get('set-cookie').split(';')[0];

    const cLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'clerk.a', password: 'ClerkPassword123!', duty: 'operator', systemSlug: sysA.slug }),
    });
    const cCookie = cLogin.headers.get('set-cookie').split(';')[0];

    // #84: Viewer cannot write to Treasury or Payables
    const vTreasury = await fetch(`${base}/treasury/api/v1/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: vCookie, 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ name: 'Rogue Account' }),
    });
    assert.equal(vTreasury.status, 403);
    assert.equal((await vTreasury.json()).code, 'MODULE_WRITE_FORBIDDEN');

    // #84: ap_clerk cannot approve AP payment batch
    const clerkApprove = await fetch(`${base}/payables/api/v1/payment-batches/1/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cCookie, 'X-Requested-With': 'fetch' },
      body: JSON.stringify({}),
    });
    assert.equal(clerkApprove.status, 403);
    assert.equal((await clerkApprove.json()).code, 'DOMAIN_ROLE_FORBIDDEN');

    // #84: bank_reconciler cannot initiate Treasury payment
    const recPay = await fetch(`${base}/treasury/api/v1/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cCookie, 'X-Requested-With': 'fetch' },
      body: JSON.stringify({}),
    });
    assert.equal(recPay.status, 403);
    assert.equal((await recPay.json()).code, 'DOMAIN_ROLE_FORBIDDEN');

    // #85: Viewer cannot append forged audit-log entry or write /core/parties
    const forgedAudit = await fetch(`${base}/api/v1/core/audit-log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: vCookie, 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ book_id: sysA.slug, actor_id: 'admin.a', action_type: 'FORGED' }),
    });
    assert.equal(forgedAudit.status, 403);

    // #85: Bookkeeper cannot append direct /core/audit-log entry
    const bkAudit = await fetch(`${base}/api/v1/core/audit-log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cCookie, 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ book_id: sysA.slug, actor_id: 'admin.a', action_type: 'FORGED' }),
    });
    assert.equal(bkAudit.status, 403);
    const bkAuditBody = await bkAudit.json();
    assert.equal(bkAuditBody.code || bkAuditBody.error?.code, 'AUDIT_APPEND_FORBIDDEN');

    // #85: Cross-tenant book_id IDOR is denied with the same non-enumerating response as a missing book.
    const idorRes = await fetch(`${base}/api/v1/core/parties?book_id=${sysB.slug}`, {
      headers: { Cookie: cCookie },
    });
    assert.equal(idorRes.status, 404);
    const idorBody = await idorRes.json();
    assert.equal(idorBody.code || idorBody.error?.code, 'CORE_BOOK_NOT_FOUND');
  } finally {
    server.close();
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
