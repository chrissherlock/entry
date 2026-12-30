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
    // These are real system-admin creation paths. The ERP-admin flag is retained,
    // but neither IAM role may inherit operational or module-admin authority.
    for (const adminRole of ['it_admin', 'security_admin']) {
      const username = `${adminRole}.root`;
      const system = catalog.createSystem(
        {
          name: `Role Provisioning ${adminRole}`,
          currency: 'AUD',
          provisionModulesNow: false,
          initialAdmin: {
            username,
            password: 'SystemAdminPassword123!',
            adminRole,
          },
        },
        'catalog.admin'
      );
      const ctx = catalog.getSystemContext(system.slug);
      const user = ctx.db.prepare('SELECT id FROM users WHERE username = ?').get(username);
      assert.ok(user, `Expected seeded Books user for ${adminRole}`);
      ctx.erpStore.syncUserGrantsFromAppAccess(
        user.id,
        { allAppsAccess: true, allowedAppKeys: [], role: adminRole, hasAdminDuty: true }
      );
      const grants = ctx.erpStore.getUserGrants(user.id);
      assert.equal(grants.isErpAdmin, true, `${adminRole} retains ERP/IAM administration`);
      assertGrantVector(grants, {}, adminRole);
    }

    // allAppsAccess is deliberately true: a missing role/module mapping must
    // still remain none rather than being filled by an inferred operator role.
    const system = catalog.createSystem(
      {
        name: 'Role Provisioning Specialist Coverage',
        currency: 'AUD',
        provisionModulesNow: false,
        initialAdmin: {
          username: 'erp.bootstrap',
          password: 'SystemAdminPassword123!',
          adminRole: 'admin',
        },
      },
      'catalog.admin'
    );
    const ctx = catalog.getSystemContext(system.slug);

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

    for (const { role, expected } of cases) {
      const user = ctx.auth.createUser({
        username: `seeded.${role}`,
        password: 'RoleFixturePassword123!',
        role,
        hasAdminDuty: false,
        allSystemsAccess: true,
        allAppsAccess: true,
      });
      ctx.erpStore.syncUserGrantsFromAppAccess(
        user.id,
        { allAppsAccess: true, allowedAppKeys: [], role, hasAdminDuty: false }
      );
      const grants = ctx.erpStore.getUserGrants(user.id);
      assert.equal(grants.isErpAdmin, false, `${role} is not an ERP administrator`);
      assertGrantVector(grants, expected, role);
    }
  } finally {
    await catalog?.closeAll?.();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
