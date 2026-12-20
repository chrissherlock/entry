import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';

test('RBAC provides predefined accounting-industry roles, separation of duties, and custom role management', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);
  const ledger = createLedger(db);

  // 1. All 15 predefined accounting-industry & segregated admin roles are seeded automatically
  const allRoles = auth.listRoles();
  assert.deepEqual(
    allRoles.map((r) => r.key),
    [
      'admin',
      'it_admin',
      'security_admin',
      'compliance_officer',
      'owner',
      'controller',
      'accountant',
      'treasurer',
      'ap_specialist',
      'ar_specialist',
      'payroll_admin',
      'bookkeeper',
      'clerk',
      'auditor',
      'viewer',
    ]
  );
  assert.ok(allRoles.every((r) => r.isSystem === true));

  const controller = auth.createUser({
    username: 'ctrl',
    givenName: 'Morgan',
    familyName: 'Reid',
    password: 'Ledger-Pass-91!',
    role: 'controller',
  });
  const accountant = auth.createUser({
    username: 'cpa',
    givenName: 'Priya',
    familyName: 'Patel',
    password: 'Ledger-Pass-91!',
    role: 'accountant',
  });
  const bookkeeper = auth.createUser({
    username: 'bkpr',
    givenName: 'Sam',
    familyName: 'Chen',
    password: 'Ledger-Pass-91!',
    role: 'bookkeeper',
  });
  const clerk = auth.createUser({
    username: 'clk',
    givenName: 'Alex',
    familyName: 'Kim',
    password: 'Ledger-Pass-91!',
    role: 'clerk',
  });
  const auditor = auth.createUser({
    username: 'aud',
    givenName: 'Elena',
    familyName: 'Rossi',
    password: 'Ledger-Pass-91!',
    role: 'auditor',
  });
  const viewer = auth.createUser({
    username: 'exec',
    givenName: 'David',
    familyName: 'Park',
    password: 'Ledger-Pass-91!',
    role: 'viewer',
  });

  // Separation of duties checks on permission arrays
  assert.ok(controller.permissions.includes('period.close_year'));
  assert.ok(controller.permissions.includes('audit.view'));
  assert.ok(!controller.permissions.includes('users.manage'));
  assert.ok(!controller.permissions.includes('roles.manage'));
  assert.ok(!controller.permissions.includes('settings.system'));

  assert.deepEqual(auditor.permissions, ['ledger.view', 'audit.view']);
  assert.deepEqual(viewer.permissions, ['ledger.view']);

  const checking = ledger.listAccounts().find((a) => a.code === '1100');
  const expense = ledger.listAccounts().find((a) => a.code === '5000');

  // 2. Read-only roles (Auditor & Viewer) cannot post transactions
  for (const readOnlyUser of [auditor, viewer]) {
    assert.throws(
      () =>
        ledger.createJournalEntry(
          {
            entryDate: '2026-11-29',
            description: 'Blocked',
            lines: [
              { accountId: expense.id, debit: '10.00' },
              { accountId: checking.id, credit: '10.00' },
            ],
          },
          undefined,
          readOnlyUser
        ),
      (err) => err instanceof LedgerError && err.status === 403
    );
  }

  // 3. Maker-checker: Accounting Clerk can post transactions, but CANNOT void them
  const clerkEntry = ledger.createJournalEntry(
    {
      entryDate: '2026-11-29',
      description: 'Clerk entered stationery',
      lines: [
        { accountId: expense.id, debit: '45.00' },
        { accountId: checking.id, credit: '45.00' },
      ],
    },
    undefined,
    clerk
  );
  assert.throws(
    () => ledger.voidJournalEntry(clerkEntry.id, { reason: 'Oops' }, undefined, clerk),
    (err) => err instanceof LedgerError && err.status === 403
  );

  // Bookkeeper CAN void the clerk's entry, but CANNOT set opening balances or lock periods
  const voided = ledger.voidJournalEntry(
    clerkEntry.id,
    { reason: 'Duplicate receipt' },
    undefined,
    bookkeeper
  );
  assert.equal(voided.originalEntry.isVoided, true);
  assert.throws(
    () =>
      ledger.saveOpeningBalances(
        { entryDate: '2026-01-01', balances: [{ accountId: checking.id, amount: '100' }] },
        undefined,
        bookkeeper
      ),
    (err) => err instanceof LedgerError && err.status === 403
  );
  assert.throws(
    () => ledger.setPeriodLock(undefined, { lockThroughDate: '2026-06-30' }, bookkeeper),
    (err) => err instanceof LedgerError && err.status === 403
  );

  // 4. Senior Accountant CAN set opening balances & lock periods, but CANNOT close fiscal year
  ledger.saveOpeningBalances(
    { entryDate: '2026-01-01', balances: [{ accountId: checking.id, amount: '500' }] },
    undefined,
    accountant
  );
  ledger.setPeriodLock(undefined, { lockThroughDate: '2026-03-31' }, accountant);
  assert.throws(
    () => ledger.closeFiscalYear(undefined, {}, accountant),
    (err) => err instanceof LedgerError && err.status === 403
  );

  // 5. Financial Controller CAN create systems with opening balances AND execute year-end close
  const ctrlSys = ledger.createLedgerSystem(
    {
      name: 'Controller Division',
      currency: 'AUD',
      fiscalYearStart: '2025-07-01',
      fiscalYearEnd: '2026-06-30',
      openingDate: '2025-07-01',
      openingBalances: [{ accountCode: '1100', balanceCents: 100000 }],
    },
    controller
  );
  const closed = ledger.closeFiscalYear(ctrlSys.id, {}, controller);
  assert.equal(closed.activeLedger.lockThroughDate, '2026-06-30T00:00:00.000Z');

  // 6. Custom role CRUD, immutability of system roles, and delete guard while assigned
  const custom = auth.createRole({
    key: 'treasury_analyst',
    name: 'Treasury Analyst',
    description: 'Views books, posts entries, and locks periods',
    permissions: ['ledger.view', 'journal.create', 'period.lock'],
  });
  assert.equal(custom.isSystem, false);
  assert.deepEqual(custom.permissions, ['ledger.view', 'journal.create', 'period.lock']);

  const treasurerUser = auth.createUser({
    username: 'treas',
    givenName: 'Taylor',
    familyName: 'Ng',
    password: 'Ledger-Pass-91!',
    role: 'treasury_analyst',
  });
  assert.equal(treasurerUser.roleName, 'Treasury Analyst');
  assert.deepEqual(treasurerUser.permissions, ['ledger.view', 'journal.create', 'period.lock']);

  // Cannot edit or delete predefined system roles
  assert.throws(
    () => auth.updateRoleWithDiff('auditor', { name: 'Hacked Auditor' }),
    (err) => err instanceof LedgerError && err.status === 400
  );
  assert.throws(
    () => auth.deleteRole('auditor'),
    (err) => err instanceof LedgerError && err.status === 400
  );

  // Update custom role permissions with accurate diff
  const { role: updatedCustom, changes: roleChanges } = auth.updateRoleWithDiff('treasury_analyst', {
    permissions: ['ledger.view', 'journal.create', 'journal.void'],
  });
  assert.deepEqual(roleChanges.permissionsAdded, ['journal.void']);
  assert.deepEqual(roleChanges.permissionsRemoved, ['period.lock']);
  assert.deepEqual(updatedCustom.permissions, ['ledger.view', 'journal.create', 'journal.void']);

  // Cannot delete custom role while a user is assigned (409)
  assert.throws(
    () => auth.deleteRole('treasury_analyst'),
    (err) => err instanceof LedgerError && err.status === 409
  );

  // Reassign user, then custom role deletes cleanly
  auth.updateUserWithDiff(treasurerUser.id, { role: 'bookkeeper' }, 1);
  assert.equal(auth.deleteRole('treasury_analyst').deletedKey, 'treasury_analyst');
});
