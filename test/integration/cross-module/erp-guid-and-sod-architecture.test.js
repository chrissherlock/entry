import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

test('Entry.ERP Foundational Architecture: erp_guid, erp_modules, per-ERP erp.db migration, X-ERP-Id, and 3-tier Dual-Duty SoD', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-erp-arch-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });

  const sys = catalog.createSystem(
    {
      name: 'Acme Holdings ERP',
      currency: 'AUD',
      environment: 'prod',
      initialAdmin: {
        username: 'erp.admin',
        givenName: 'Alex',
        familyName: 'Admin',
        password: 'ErpAdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );

  // 1. Verify immutable erp_guid & erp_modules registry in catalog.db
  assert.match(sys.erpGuid, UUID_V4_RE, 'Expected valid UUIDv4 erpGuid');
  assert.equal(catalog.getSystemByErpGuid(sys.erpGuid)?.id, sys.id);
  const modules = catalog.listErpModules(sys.erpGuid);
  assert.equal(modules.length, 12);
  assert.deepEqual(
    modules.map((m) => m.moduleType),
    ['books', 'leases', 'loans', 'stock', 'payroll', 'treasury', 'payables', 'tax', 'assets', 'projects', 'investments', 'receivables']
  );
  const defaultActive = new Set(['books', 'leases', 'loans', 'stock', 'payroll']);
  for (const m of modules) {
    assert.match(m.moduleGuid, UUID_V4_RE);
    assert.equal(m.erpGuid, sys.erpGuid);
    assert.equal(m.status, defaultActive.has(m.moduleType) ? 'active' : 'disabled');
  }

  // 2. Verify dedicated per-ERP erp.db is created on disk and migrated losslessly
  const ctx = catalog.getSystemContext(sys.slug);
  const expectedErpDbPath = path.join(tmpDir, 'erps', sys.erpGuid, 'erp.db');
  assert.ok(fs.existsSync(expectedErpDbPath), 'Expected dedicated per-ERP erp.db on disk');
  assert.equal(catalog.getSystemById(sys.id).erpMigrated, true);

  // Create a dual-duty user who will be a Module Admin for Entry.Lease ONLY (NOT an ERP Admin)
  const leaseSpecialist = ctx.auth.createUser({
    username: 'lease.mgr',
    givenName: 'Jamie',
    familyName: 'Leasing',
    password: 'LeaseOpPassword123!',
    role: 'bookkeeper',
    hasAdminDuty: true,
    adminRole: 'admin',
    adminPassword: 'LeaseAdminPassword123!',
    allSystemsAccess: true,
    allAppsAccess: true,
  });

  const app = createApp(catalog, { erpDataDir: tmpDir });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // 3. Sign in as ERP Admin under Admin Duty
    const erpAdminLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'erp.admin',
        password: 'ErpAdminPassword123!',
        duty: 'admin',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(erpAdminLogin.status, 200);
    const erpAdminCookie = erpAdminLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    // GET /api/v1/erp/settings returns X-ERP-Id header and erpGuid
    const getSettingsRes = await fetch(`${base}/api/v1/erp/settings`, {
      headers: { Cookie: erpAdminCookie },
    });
    assert.equal(getSettingsRes.status, 200);
    assert.equal(getSettingsRes.headers.get('x-erp-id'), sys.erpGuid);
    const getSettingsBody = await getSettingsRes.json();
    assert.equal(getSettingsBody.erpGuid, sys.erpGuid);
    assert.equal(getSettingsBody.modules.length, 12);

    // PATCH /api/v1/erp/settings updates global ERP settings in erp.db
    const patchSettingsRes = await fetch(`${base}/api/v1/erp/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: erpAdminCookie },
      body: JSON.stringify({ entityName: 'Acme Holdings Pty Ltd', timezone: 'Australia/Melbourne' }),
    });
    assert.equal(patchSettingsRes.status, 200);
    const patchSettingsBody = await patchSettingsRes.json();
    assert.equal(patchSettingsBody.globalSettings.entityName, 'Acme Holdings Pty Ltd');
    assert.equal(patchSettingsBody.globalSettings.timezone, 'Australia/Melbourne');

    // Configure granular ERP & Module Grants for lease.mgr:
    // - NOT an ERP Admin (isErpAdmin: false)
    // - Entry.Lease: operationalRole = 'operator', isModuleAdmin = true
    // - Entry.Stock: operationalRole = 'none', isModuleAdmin = false
    const grantRes = await fetch(`${base}/api/v1/erp/users/${leaseSpecialist.id}/grants`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: erpAdminCookie },
      body: JSON.stringify({
        isErpAdmin: false,
        modules: {
          books: { operationalRole: 'viewer', isModuleAdmin: false },
          leases: { operationalRole: 'operator', isModuleAdmin: true },
          loans: { operationalRole: 'none', isModuleAdmin: false },
          stock: { operationalRole: 'none', isModuleAdmin: false },
          payroll: { operationalRole: 'none', isModuleAdmin: false },
        },
      }),
    });
    assert.equal(grantRes.status, 200);
    const grantBody = await grantRes.json();
    assert.equal(grantBody.grants.isErpAdmin, false);
    assert.equal(grantBody.grants.modules.leases.isModuleAdmin, true);
    assert.equal(grantBody.grants.modules.stock.operationalRole, 'none');

    // 4. Sign in as lease.mgr under Operational Duty
    const opLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'lease.mgr',
        password: 'LeaseOpPassword123!',
        duty: 'operator',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(opLogin.status, 200);
    const opCookie = opLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    // Operational Duty: allowed on Entry.Lease (with X-ERP-Id header), blocked on Entry.Stock
    const leaseOpRes = await fetch(`${base}/leases/api/v1/status`, { headers: { Cookie: opCookie } });
    assert.equal(leaseOpRes.status, 200);
    assert.equal(leaseOpRes.headers.get('x-erp-id'), sys.erpGuid);

    const stockOpRes = await fetch(`${base}/stock/api/v1/status`, { headers: { Cookie: opCookie } });
    assert.equal(stockOpRes.status, 403);
    assert.equal((await stockOpRes.json()).code, 'APP_ACCESS_DENIED');

    // Operational Duty cannot modify global ERP settings (ADMIN_DUTY_REQUIRED)
    const opSettingsPatch = await fetch(`${base}/api/v1/erp/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: opCookie },
      body: JSON.stringify({ entityName: 'Should Fail' }),
    });
    assert.equal(opSettingsPatch.status, 403);
    assert.equal((await opSettingsPatch.json()).code, 'ADMIN_DUTY_REQUIRED');

    // 5. Sign in as lease.mgr under Admin Duty (Module Admin for Entry.Lease ONLY)
    const modAdminLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'lease.mgr',
        password: 'LeaseAdminPassword123!',
        duty: 'admin',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(modAdminLogin.status, 200);
    const modAdminCookie = modAdminLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    // Module Admin for Entry.Lease CAN access Entry.Lease in Admin Duty, but CANNOT access Entry.Stock
    assert.equal((await fetch(`${base}/leases/api/v1/status`, { headers: { Cookie: modAdminCookie } })).status, 200);
    assert.equal((await fetch(`${base}/stock/api/v1/status`, { headers: { Cookie: modAdminCookie } })).status, 403);

    // Module-Only Admin (isErpAdmin: false) CANNOT modify global ERP settings (ERP_ADMIN_REQUIRED)
    const modAdminErpPatch = await fetch(`${base}/api/v1/erp/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: modAdminCookie },
      body: JSON.stringify({ entityName: 'Unauthorized ERP Edit' }),
    });
    assert.equal(modAdminErpPatch.status, 403);
    assert.equal((await modAdminErpPatch.json()).code, 'ERP_ADMIN_REQUIRED');

    // 6. Verify ERP Audit Logs in erp.db recorded both settings and grant mutations
    const auditRes = await fetch(`${base}/api/v1/erp/audit-logs`, {
      headers: { Cookie: erpAdminCookie },
    });
    assert.equal(auditRes.status, 200);
    const auditBody = await auditRes.json();
    const actions = auditBody.auditLogs.map((a) => a.action);
    assert.ok(actions.includes('erp.settings.update'));
    assert.ok(actions.includes('erp.user_grants.update'));

    // 7. Verify Catalog Admin disabling a module updates erp_modules.status
    catalog.setSystemModules(sys.id, ['loans'], 'sysadmin');
    const updatedMods = catalog.listErpModules(sys.erpGuid);
    const byType = new Map(updatedMods.map((m) => [m.moduleType, m.status]));
    assert.equal(byType.get('books'), 'active');
    assert.equal(byType.get('loans'), 'active');
    assert.equal(byType.get('leases'), 'disabled');

    // 8. Verify Catalog Admin module DB inspection & explicit on-demand provisioning APIs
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

    // Create a new ERP selecting only ['leases'] with immediate provisioning
    const createSelectiveRes = await fetch(`${base}/api/v1/catalog/systems`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: catCookie },
      body: JSON.stringify({
        name: 'Selective ERP',
        currency: 'AUD',
        enabledModules: ['leases'],
        provisionModulesNow: true,
      }),
    });
    assert.equal(createSelectiveRes.status, 201);
    const selectiveSys = (await createSelectiveRes.json()).system;

    const inspectRes = await fetch(`${base}/api/v1/catalog/systems/${selectiveSys.id}/modules`, {
      headers: { Cookie: catCookie },
    });
    assert.equal(inspectRes.status, 200);
    const inspectBody = await inspectRes.json();
    assert.equal(inspectBody.erpDb.provisioned, true);
    const modByType = new Map(inspectBody.modules.map((m) => [m.moduleType, m]));
    assert.equal(modByType.get('books').provisioned, true);
    assert.equal(modByType.get('leases').provisioned, true);
    assert.equal(modByType.get('stock').provisioned, false);

    // Provision 'stock' on demand via Catalog Admin API
    const provRes = await fetch(`${base}/api/v1/catalog/systems/${selectiveSys.id}/modules/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: catCookie },
      body: JSON.stringify({ moduleTypes: ['stock'] }),
    });
    assert.equal(provRes.status, 201);
    const provBody = await provRes.json();
    const provStock = provBody.modules.find((m) => m.moduleType === 'stock');
    assert.equal(provStock.provisioned, true);
    assert.equal(provStock.status, 'active');

    // 9. Verify modifying the default Catalog Administrator (username, displayName, password)
    const adminsRes = await fetch(`${base}/api/v1/catalog/admins`, { headers: { Cookie: catCookie } });
    assert.equal(adminsRes.status, 200);
    const defaultCatAdmin = (await adminsRes.json()).admins.find((a) => a.username === 'sysadmin');
    assert.ok(defaultCatAdmin, 'Expected default catalog admin');

    const editCatAdminRes = await fetch(`${base}/api/v1/catalog/admins/${defaultCatAdmin.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: catCookie },
      body: JSON.stringify({
        username: 'chris.catalog',
        displayName: 'Chris Sherlock (Catalog)',
        password: 'NewCatalogPassword456!',
      }),
    });
    assert.equal(editCatAdminRes.status, 200);
    const editCatBody = await editCatAdminRes.json();
    assert.equal(editCatBody.admin.username, 'chris.catalog');
    assert.equal(editCatBody.admin.displayName, 'Chris Sherlock (Catalog)');

    // Verify new credentials work for Catalog Admin login
    const reloginRes = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'catalog',
        username: 'chris.catalog',
        password: 'NewCatalogPassword456!',
      }),
    });
    assert.equal(reloginRes.status, 200);
  } finally {
    server.close();
    app.erpApps?.leaseApp?.closeAll?.();
    app.erpApps?.loanApp?.closeAll?.();
    app.erpApps?.stockApp?.closeAll?.();
    app.erpApps?.payrollApp?.closeAll?.();
    app.erpApps?.closeIdentityDb?.();
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
