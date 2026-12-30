import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

const MODULE_TYPES = [
  'books',
  'leases',
  'loans',
  'stock',
  'payroll',
  'treasury',
  'payables',
  'receivables',
  'tax',
  'assets',
  'projects',
  'investments',
];

function assertGrantVector(grants, expected, roleLabel) {
  for (const moduleType of MODULE_TYPES) {
    const actual = grants.modules[moduleType];
    const wanted = expected[moduleType] || {
      operationalRole: 'none',
      domainRole: '',
      isModuleAdmin: false,
    };
    assert.deepEqual(
      {
        operationalRole: actual.operationalRole,
        domainRole: actual.domainRole,
        isModuleAdmin: actual.isModuleAdmin,
      },
      wanted,
      `${roleLabel} effective grant for ${moduleType}`
    );
  }
}

test('Books-to-ERP provisioning grants only explicitly mapped module authority', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-legacy-role-provisioning-'));
  let catalog;
  try {
    catalog = createCatalog(tmpDir, {
      initialAdmin: { username: 'catalog.admin', password: 'CatalogPassword123!' },
      disableTraceStore: true,
    });

    // One real system creation exercises Books-to-ERP initial seeding. Keep
    // both IAM-only identities in this same tenant; creating another complete
    // Books/ERP tenant would add fixture work unrelated to role mapping.
    const system = catalog.createSystem(
      {
        name: 'Role Provisioning Coverage',
        currency: 'AUD',
        provisionModulesNow: false,
        initialAdmin: {
          username: 'it_admin.root',
          password: 'SystemAdminPassword123!',
          adminRole: 'it_admin',
        },
      },
      'catalog.admin'
    );
    const ctx = catalog.getSystemContext(system.slug);
    const itAdmin = ctx.db.prepare('SELECT id FROM users WHERE username = ?').get('it_admin.root');
    assert.ok(itAdmin, 'Expected seeded Books user for it_admin');
    ctx.erpStore.syncUserGrantsFromAppAccess(
      itAdmin.id,
      { allAppsAccess: true, allowedAppKeys: [], role: 'it_admin', hasAdminDuty: true }
    );
    const itAdminGrants = ctx.erpStore.getUserGrants(itAdmin.id);
    assert.equal(itAdminGrants.isErpAdmin, true, 'it_admin retains ERP/IAM administration');
    assertGrantVector(itAdminGrants, {}, 'it_admin');

    const securityAdmin = ctx.auth.createUser({
      username: 'security_admin.root',
      password: 'SystemAdminPassword123!',
      role: 'security_admin',
      adminRole: 'security_admin',
      adminPassword: 'SeparateSecurityPassword123!',
      hasAdminDuty: true,
      allSystemsAccess: true,
      allAppsAccess: true,
    });
    ctx.erpStore.syncUserGrantsFromAppAccess(
      securityAdmin.id,
      { allAppsAccess: true, allowedAppKeys: [], role: 'security_admin', hasAdminDuty: true }
    );
    const securityAdminGrants = ctx.erpStore.getUserGrants(securityAdmin.id);
    assert.equal(securityAdminGrants.isErpAdmin, true, 'security_admin retains ERP/IAM administration');
    assertGrantVector(securityAdminGrants, {}, 'security_admin');

    // allAppsAccess is deliberately true: missing role/module mappings must
    // remain none rather than being filled by inferred operational authority.
    const cases = [
      {
        role: 'compliance_officer',
        expected: {
          books: { operationalRole: 'approver', domainRole: 'journal_approver', isModuleAdmin: false },
          payables: { operationalRole: 'approver', domainRole: 'ap_approver', isModuleAdmin: false },
        },
      },
      {
        role: 'treasurer',
        expected: {
          books: { operationalRole: 'viewer', domainRole: '', isModuleAdmin: false },
          payables: { operationalRole: 'approver', domainRole: 'ap_approver', isModuleAdmin: false },
          treasury: { operationalRole: 'approver', domainRole: 'bank_reconciler', isModuleAdmin: false },
        },
      },
      {
        role: 'ap_specialist',
        expected: {
          books: { operationalRole: 'viewer', domainRole: '', isModuleAdmin: false },
          payables: { operationalRole: 'operator', domainRole: 'ap_clerk', isModuleAdmin: false },
        },
      },
      {
        role: 'ar_specialist',
        expected: {
          books: { operationalRole: 'viewer', domainRole: '', isModuleAdmin: false },
          receivables: { operationalRole: 'operator', domainRole: 'ar_billing_clerk', isModuleAdmin: false },
        },
      },
      {
        role: 'payroll_admin',
        expected: {
          books: { operationalRole: 'viewer', domainRole: '', isModuleAdmin: false },
          payroll: { operationalRole: 'operator', domainRole: '', isModuleAdmin: false },
        },
      },
      {
        role: 'clerk',
        expected: {
          books: { operationalRole: 'viewer', domainRole: '', isModuleAdmin: false },
        },
      },
    ];

    const specialist = ctx.auth.createUser({
      username: 'seeded.role-mapping',
      password: 'RoleFixturePassword123!',
      role: cases[0].role,
      hasAdminDuty: false,
      allSystemsAccess: true,
      allAppsAccess: true,
    });

    for (const { role, expected } of cases) {
      // Change the same user's legacy role between cases. This also proves
      // synchronisation clears stale module/domain grants on role downgrade.
      ctx.auth.updateUserWithDiff(specialist.id, { role }, itAdmin.id);
      ctx.erpStore.syncUserGrantsFromAppAccess(
        specialist.id,
        { allAppsAccess: true, allowedAppKeys: [], role, hasAdminDuty: false }
      );
      const grants = ctx.erpStore.getUserGrants(specialist.id);
      assert.equal(grants.isErpAdmin, false, `${role} is not an ERP administrator`);
      assertGrantVector(grants, expected, role);
    }
  } finally {
    await catalog?.closeAll?.();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
