import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
import { openOrMigrateCatalog } from '../../../src/models/catalog/migrate-to-catalog.js';

test('Catalog createSystem configures a Master System Administrator with explicit Admin Duties', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-master-admin-'));
  const catalog = createCatalog(tmpDir);
  try {
    const sys = catalog.createSystem({
      name: 'Sherlock Holdings',
      currency: 'AUD',
      accountingMethod: 'accrual',
      provisionModulesNow: false,
      initialAdmin: {
        username: 'msherlock_admin',
        givenName: 'Matthew',
        familyName: 'Sherlock',
        password: 'MasterAdminPass99!',
        adminRole: 'it_admin',
      },
    });

    const ctx = catalog.getSystemContext(sys.slug);
    const adminLogin = ctx.auth.login({
      username: 'msherlock_admin',
      password: 'MasterAdminPass99!',
      duty: 'admin',
    });
    assert.equal(adminLogin.user.activeDuty, 'admin');
    assert.equal(adminLogin.user.role, 'it_admin');
    assert.equal(adminLogin.user.adminRole, 'it_admin');
    assert.equal(adminLogin.user.givenName, 'Matthew');
    assert.equal(adminLogin.user.familyName, 'Sherlock');
    assert.equal(adminLogin.user.hasDefaultPassword, false);
    assert.equal(adminLogin.user.permissions.includes('users.manage'), true);
    assert.equal(adminLogin.user.permissions.includes('settings.system'), true);
    assert.equal(adminLogin.user.permissions.includes('ledger.view'), false);

    // Strictly segregated IT admin cannot sign in under Operational Duty
    assert.throws(
      () =>
        ctx.auth.login({
          username: 'msherlock_admin',
          password: 'MasterAdminPass99!',
          duty: 'operator',
        }),
      (err) => err instanceof LedgerError && err.status === 403
    );

    // Master Super Admin (role: 'admin') under Admin Duty also has ZERO operational bookkeeping permissions
    const sys2 = catalog.createSystem({
      name: 'Sherlock Super Admin Test',
      currency: 'AUD',
      accountingMethod: 'accrual',
      provisionModulesNow: false,
      initialAdmin: {
        username: 'matthew',
        givenName: 'Matthew',
        familyName: 'Sherlock',
        password: 'SuperAdminPass99!',
        adminRole: 'admin',
      },
    });
    const ctx2 = catalog.getSystemContext(sys2.slug);
    const superAdminLogin = ctx2.auth.login({
      username: 'matthew',
      password: 'SuperAdminPass99!',
      duty: 'admin',
    });
    assert.equal(superAdminLogin.user.activeDuty, 'admin');
    assert.equal(superAdminLogin.user.permissions.includes('users.manage'), true);
    assert.equal(superAdminLogin.user.permissions.includes('roles.manage'), true);
    assert.equal(superAdminLogin.user.permissions.includes('settings.system'), true);
    assert.equal(superAdminLogin.user.permissions.includes('audit.view'), true);
    assert.equal(superAdminLogin.user.permissions.includes('ledger.view'), false);
    assert.equal(superAdminLogin.user.permissions.includes('journal.create'), false);
    assert.equal(superAdminLogin.user.permissions.includes('journal.void'), false);
    assert.equal(superAdminLogin.user.permissions.includes('accounts.manage'), false);
    assert.throws(
      () =>
        ctx2.auth.login({
          username: 'matthew',
          password: 'SuperAdminPass99!',
          duty: 'operator',
        }),
      (err) => err instanceof LedgerError && err.status === 403
    );
  } finally {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
