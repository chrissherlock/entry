import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';

test('per-user bookkeeping system permissions and login system selection', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const ledger = createLedger(db);
  const auth = createAuth(db);
  const admin = auth.listUsers()[0];

  const defaultSys = ledger.listLedgers()[0];
  const burgerSys = ledger.createLedgerSystem({ name: 'Burger Van', currency: 'AUD' }, admin);
  const cafeSys = ledger.createLedgerSystem({ name: 'Corner Cafe', currency: 'AUD' }, admin);
  const allLedgers = ledger.listLedgers();
  assert.equal(allLedgers.length, 3);

  // Admin always has access to all systems
  assert.equal(admin.allSystemsAccess, true);
  assert.equal(auth.userCanAccessLedger(admin, defaultSys.id), true);
  assert.equal(auth.userCanAccessLedger(admin, burgerSys.id), true);
  assert.equal(auth.filterLedgersForUser(admin, allLedgers).length, 3);

  // Create a user restricted to only Burger Van
  const sam = auth.createUser({
    username: 'sam',
    givenName: 'Sam',
    password: 'Ledger-Pass-91!',
    role: 'owner',
    allSystemsAccess: false,
    allowedLedgerIds: [burgerSys.id],
  });
  assert.equal(sam.allSystemsAccess, false);
  assert.deepEqual(sam.allowedLedgerIds, [burgerSys.id]);
  assert.equal(auth.userCanAccessLedger(sam, defaultSys.id), false);
  assert.equal(auth.userCanAccessLedger(sam, burgerSys.id), true);
  assert.equal(auth.userCanAccessLedger(sam, cafeSys.id), false);
  assert.deepEqual(
    auth.filterLedgersForUser(sam, allLedgers).map((l) => l.id),
    [burgerSys.id]
  );

  // Login with Auto selects Sam's first permitted system (Burger Van)
  const autoLogin = auth.login({ username: 'sam', password: 'Ledger-Pass-91!' });
  assert.equal(autoLogin.activeLedgerId, burgerSys.id);

  // Login picking Burger Van succeeds
  const explicitLogin = auth.login({
    username: 'sam',
    password: 'Ledger-Pass-91!',
    ledgerId: burgerSys.id,
  });
  assert.equal(explicitLogin.activeLedgerId, burgerSys.id);

  // Login picking an unauthorized system fails with 403
  assert.throws(
    () => auth.login({ username: 'sam', password: 'Ledger-Pass-91!', ledgerId: defaultSys.id }),
    (err) => err instanceof LedgerError && err.status === 403
  );

  // Admin updates Sam to also access Corner Cafe and records audit diff
  const { user: updatedSam, changes } = auth.updateUserWithDiff(
    sam.id,
    { allSystemsAccess: false, allowedLedgerIds: [burgerSys.id, cafeSys.id] },
    admin.id
  );
  assert.deepEqual(updatedSam.allowedLedgerIds, [burgerSys.id, cafeSys.id]);
  assert.equal(changes.systemAccess.from, 'Burger Van');
  assert.equal(changes.systemAccess.to, 'Burger Van, Corner Cafe');

  // Login picking Corner Cafe now succeeds
  const cafeLogin = auth.login({
    username: 'sam',
    password: 'Ledger-Pass-91!',
    ledgerId: cafeSys.id,
  });
  assert.equal(cafeLogin.activeLedgerId, cafeSys.id);

  // Restricting a user to 0 systems blocks login with a clear 403 error
  auth.updateUserWithDiff(
    sam.id,
    { allSystemsAccess: false, allowedLedgerIds: [] },
    admin.id
  );
  assert.throws(
    () => auth.login({ username: 'sam', password: 'Ledger-Pass-91!' }),
    (err) => err instanceof LedgerError && err.status === 403
  );

  // Promoting a user to admin automatically restores all-systems access
  const { user: promoted } = auth.updateUserWithDiff(sam.id, { role: 'admin' }, admin.id);
  assert.equal(promoted.allSystemsAccess, true);
  assert.equal(auth.userCanAccessLedger(promoted, defaultSys.id), true);
});
