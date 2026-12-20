import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { LedgerError } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';
import { createAuditLog } from '../../../src/models/auth/audit.js';

test('Specialized Admin & Operational SoD roles enforce strict Separation of Duties (dual-account auditing)', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);

  const roles = auth.listRoles();
  const byKey = new Map(roles.map((r) => [r.key, r]));

  // Verify specialized Admin & Governance roles exist with proper categories
  for (const key of ['admin', 'it_admin', 'security_admin', 'compliance_officer']) {
    assert.ok(byKey.has(key), `Missing admin/governance role: ${key}`);
    assert.equal(byKey.get(key).category, 'administration');
  }
  for (const key of ['owner', 'controller', 'accountant', 'treasurer', 'ap_specialist', 'ar_specialist', 'payroll_admin', 'bookkeeper', 'clerk']) {
    assert.ok(byKey.has(key), `Missing operational role: ${key}`);
    assert.equal(byKey.get(key).category, 'operations');
  }
  for (const key of ['auditor', 'viewer']) {
    assert.ok(byKey.has(key), `Missing oversight role: ${key}`);
    assert.equal(byKey.get(key).category, 'oversight');
  }

  // Dual-account pattern: Matthew has an operational account (owner) AND a separate IT admin account (it_admin)
  const matthewOps = auth.createUser({
    username: 'matthew',
    givenName: 'Matthew',
    familyName: 'Sherlock',
    password: 'Password123!',
    role: 'owner',
  });
  const matthewAdmin = auth.createUser({
    username: 'matthew-admin',
    givenName: 'Matthew',
    familyName: 'Sherlock (IT Admin)',
    password: 'Password123!',
    role: 'it_admin',
  });

  // Operational account can post & close books, but CANNOT manage users/roles/system settings
  assert.equal(matthewOps.permissions.includes('journal.create'), true);
  assert.equal(matthewOps.permissions.includes('period.close_year'), true);
  assert.equal(matthewOps.permissions.includes('users.manage'), false);
  assert.equal(matthewOps.permissions.includes('roles.manage'), false);
  assert.equal(matthewOps.permissions.includes('settings.system'), false);

  // IT Admin account can manage users & system settings + view audit logs, but CANNOT view or post financial entries
  assert.equal(matthewAdmin.permissions.includes('users.manage'), true);
  assert.equal(matthewAdmin.permissions.includes('settings.system'), true);
  assert.equal(matthewAdmin.permissions.includes('audit.view'), true);
  assert.equal(matthewAdmin.permissions.includes('ledger.view'), false);
  assert.equal(matthewAdmin.permissions.includes('journal.create'), false);
  assert.equal(matthewAdmin.permissions.includes('journal.void'), false);
  assert.equal(matthewAdmin.permissions.includes('journal.approve'), false);

  // Security / IAM Admin is isolated from both financial ledgers and system regional settings
  const secAdmin = byKey.get('security_admin');
  assert.equal(secAdmin.permissions.includes('users.manage'), true);
  assert.equal(secAdmin.permissions.includes('roles.manage'), true);
  assert.equal(secAdmin.permissions.includes('ledger.view'), false);
  assert.equal(secAdmin.permissions.includes('settings.system'), false);

  // Compliance Officer can approve & lock periods, but cannot originate or void transactions
  const compliance = byKey.get('compliance_officer');
  assert.equal(compliance.permissions.includes('journal.approve'), true);
  assert.equal(compliance.permissions.includes('ap.approve'), true);
  assert.equal(compliance.permissions.includes('period.lock'), true);
  assert.equal(compliance.permissions.includes('journal.create'), false);
  assert.equal(compliance.permissions.includes('journal.void'), false);
  assert.equal(compliance.permissions.includes('users.manage'), false);

  // Specialized sub-ledger SoD: Treasurer vs AR Specialist vs AP Specialist vs Payroll Admin
  const treasurer = byKey.get('treasurer');
  assert.equal(treasurer.permissions.includes('bank.reconcile'), true);
  assert.equal(treasurer.permissions.includes('ap.approve'), true);
  assert.equal(treasurer.permissions.includes('cash.receive'), false);
  assert.equal(treasurer.permissions.includes('journal.create'), false);

  const arSpec = byKey.get('ar_specialist');
  assert.equal(arSpec.permissions.includes('ar.post'), true);
  assert.equal(arSpec.permissions.includes('cash.receive'), true);
  assert.equal(arSpec.permissions.includes('bank.reconcile'), false);

  const apSpec = byKey.get('ap_specialist');
  assert.equal(apSpec.permissions.includes('journal.create'), true);
  assert.equal(apSpec.permissions.includes('ap.approve'), false);

  const payroll = byKey.get('payroll_admin');
  assert.equal(payroll.permissions.includes('payroll.manage'), true);
  assert.equal(payroll.permissions.includes('journal.create'), false);
  assert.equal(payroll.permissions.includes('users.manage'), false);
});

test('Dual-duty authentication: one account can hold Operational + Admin duties with two separate passwords and duty-scoped sessions', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);

  // 1. Reject identical operational and admin passwords
  assert.throws(
    () =>
      auth.createUser({
        username: 'matthew',
        givenName: 'Matthew',
        familyName: 'Sherlock',
        role: 'owner',
        password: 'SamePassword1!',
        adminRole: 'it_admin',
        adminPassword: 'SamePassword1!',
      }),
    (err) => err instanceof LedgerError && /different/i.test(err.message)
  );

  // 2. Create Matthew with ONE account holding BOTH Operational (owner) and Admin (it_admin) duties
  const matthew = auth.createUser({
    username: 'matthew',
    givenName: 'Matthew',
    familyName: 'Sherlock',
    role: 'owner',
    password: 'OpsPassword123!',
    adminRole: 'it_admin',
    adminPassword: 'AdminPassword456!',
  });
  assert.equal(matthew.hasOperationalDuty, true);
  assert.equal(matthew.hasAdminDuty, true);
  assert.equal(matthew.operationalRole, 'owner');
  assert.equal(matthew.adminRole, 'it_admin');

  // 3. Sign in under Operational Duty -> only owner permissions, NO IT admin permissions
  const opLogin = auth.login({
    username: 'matthew',
    password: 'OpsPassword123!',
    duty: 'operator',
  });
  assert.equal(opLogin.user.activeDuty, 'operator');
  assert.equal(opLogin.user.role, 'owner');
  assert.equal(opLogin.user.permissions.includes('journal.create'), true);
  assert.equal(opLogin.user.permissions.includes('users.manage'), false);
  assert.equal(opLogin.user.permissions.includes('roles.manage'), false);
  assert.equal(opLogin.user.permissions.includes('settings.system'), false);
  assert.equal(opLogin.user.permissions.includes('systems.create'), false);
  assert.equal(opLogin.user.permissions.includes('systems.delete'), false);

  const opSessionUser = auth.getSessionUser(opLogin.token);
  assert.equal(opSessionUser.activeDuty, 'operator');
  assert.equal(opSessionUser.role, 'owner');

  // Cross-password rejection: Admin password cannot unlock Operational Duty
  assert.throws(
    () => auth.login({ username: 'matthew', password: 'AdminPassword456!', duty: 'operator' }),
    (err) => err instanceof LedgerError && err.status === 401
  );

  // 4. Sign in under Admin Duty -> only it_admin permissions, NO ledger/posting permissions
  const adminLogin = auth.login({
    username: 'matthew',
    password: 'AdminPassword456!',
    duty: 'admin',
  });
  assert.equal(adminLogin.user.activeDuty, 'admin');
  assert.equal(adminLogin.user.role, 'it_admin');
  assert.equal(adminLogin.user.permissions.includes('users.manage'), true);
  assert.equal(adminLogin.user.permissions.includes('settings.system'), true);
  assert.equal(adminLogin.user.permissions.includes('ledger.view'), false);
  assert.equal(adminLogin.user.permissions.includes('journal.create'), false);

  const adminSessionUser = auth.getSessionUser(adminLogin.token);
  assert.equal(adminSessionUser.activeDuty, 'admin');
  assert.equal(adminSessionUser.role, 'it_admin');

  // Cross-password rejection: Operational password cannot unlock Admin Duty
  assert.throws(
    () => auth.login({ username: 'matthew', password: 'OpsPassword123!', duty: 'admin' }),
    (err) => err instanceof LedgerError && err.status === 401
  );

  // 5. Single-duty enforcement: operational-only user blocked from Admin Duty; admin-only user blocked from Operational Duty
  auth.createUser({
    username: 'ops_only',
    givenName: 'Ops',
    familyName: 'Only',
    role: 'bookkeeper',
    password: 'OpsOnlyPass123!',
  });
  assert.throws(
    () => auth.login({ username: 'ops_only', password: 'OpsOnlyPass123!', duty: 'admin' }),
    (err) => err instanceof LedgerError && err.status === 403
  );

  auth.createUser({
    username: 'iam_only',
    givenName: 'IAM',
    familyName: 'Only',
    role: 'security_admin',
    password: 'IamOnlyPass123!',
  });
  assert.throws(
    () => auth.login({ username: 'iam_only', password: 'IamOnlyPass123!', duty: 'operator' }),
    (err) => err instanceof LedgerError && err.status === 403
  );

  // 6. Changing Admin Password leaves Operational Password intact
  auth.changeMyPassword(
    matthew.id,
    { currentPassword: 'AdminPassword456!', newPassword: 'NewAdminPass789!', duty: 'admin' },
    adminLogin.token
  );
  assert.equal(
    auth.login({ username: 'matthew', password: 'NewAdminPass789!', duty: 'admin' }).user.activeDuty,
    'admin'
  );
  assert.equal(
    auth.login({ username: 'matthew', password: 'OpsPassword123!', duty: 'operator' }).user.activeDuty,
    'operator'
  );
});

test('Audit Trail permanently records actorDuty (admin vs operator) and actorRole for dual-duty users', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);
  const audit = createAuditLog(db);

  auth.createUser({
    username: 'matthew',
    givenName: 'Matthew',
    familyName: 'Sherlock',
    role: 'owner',
    password: 'OpsPassword123!',
    adminRole: 'it_admin',
    adminPassword: 'AdminPassword456!',
  });

  const adminSession = auth.login({
    username: 'matthew',
    password: 'AdminPassword456!',
    duty: 'admin',
  });
  const opSession = auth.login({
    username: 'matthew',
    password: 'OpsPassword123!',
    duty: 'operator',
  });

  audit.record({
    actor: adminSession.user,
    action: 'user.create',
    targetType: 'user',
    targetId: '99',
    targetLabel: 'bookkeeper1',
  });
  audit.record({
    actor: opSession.user,
    action: 'journal.void',
    targetType: 'journal',
    targetId: '42',
    targetLabel: 'Entry #42',
  });

  const logs = audit.list({ limit: 10 });
  const adminEvent = logs.find((l) => l.action === 'user.create');
  const opEvent = logs.find((l) => l.action === 'journal.void');

  assert.equal(adminEvent.actorUsername, 'matthew');
  assert.equal(adminEvent.actorDuty, 'admin');
  assert.equal(adminEvent.actorRole, 'it_admin');

  assert.equal(opEvent.actorUsername, 'matthew');
  assert.equal(opEvent.actorDuty, 'operator');
  assert.equal(opEvent.actorRole, 'owner');
});
