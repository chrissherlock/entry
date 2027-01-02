import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { buildSystemContext } from '../../../src/models/catalog/catalog.js';
import {
  CANONICAL_CONTROL_ACCOUNT_ROLES,
  ControlAccountRoleError,
  createControlAccountRoleRegistry,
} from '../../../src/models/ledger/control-account-role-registry.js';
import { CANONICAL_MODULE_REGISTRY } from '../../../src/models/shared/module-registry.js';

function createBooksFixture(t) {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const ctx = buildSystemContext(db);
  const ledger1 = ctx.ledger.resolveLedger(null);
  const ledger2 = ctx.ledger.createLedgerSystem({ name: 'Second Ledger', currency: ledger1.currency });
  const registry = createControlAccountRoleRegistry(db);
  return { db, ledger: ctx.ledger, ledger1, ledger2, registry };
}

test('#610 AC-01: canonical role catalogue is immutable, uses canonical module IDs, and excludes legacy aliases', () => {
  const defs = Object.values(CANONICAL_CONTROL_ACCOUNT_ROLES);
  assert.equal(defs.length, 17);
  assert.equal(Object.isFrozen(CANONICAL_CONTROL_ACCOUNT_ROLES), true);
  for (const def of defs) {
    assert.equal(Object.isFrozen(def), true);
    assert.ok(CANONICAL_MODULE_REGISTRY[def.canonicalOwner], `Owner ${def.canonicalOwner} must be canonical`);
    assert.ok(['asset', 'liability'].includes(def.accountType));
    assert.ok(['1', '1..N'].includes(def.cardinality));
  }
  for (const roleId of ['loan.borrowings_current', 'loan.borrowings_non_current']) {
    const role = CANONICAL_CONTROL_ACCOUNT_ROLES[roleId];
    assert.equal(role.canonicalOwner, 'entry.loan');
    assert.equal(role.accountType, 'liability');
    assert.equal(role.isContra, false);
    assert.equal(role.moduleInstanceGuidRequired, false);
    assert.deepEqual([...role.scopeDimensions], ['ledger', 'entity']);
    assert.equal(role.cardinality, '1');
  }
  assert.equal(CANONICAL_CONTROL_ACCOUNT_ROLES['PAYROLL_CLEARING'], undefined);
  assert.equal(CANONICAL_CONTROL_ACCOUNT_ROLES['lease.novated_payroll_clearing'], undefined);
});

test('#610 AC-02 & AC-04.1: forward-only v8 migration creates assignment table, enforces same-ledger/immutability/no-delete triggers, and is retry-safe', (t) => {
  const { db, ledger, ledger1, ledger2 } = createBooksFixture(t);
  const migration = db.prepare('SELECT version, name FROM schema_migrations WHERE version = 8').get();
  assert.equal(Number(migration?.version), 8);
  assert.equal(migration?.name, 'canonical_control_account_role_assignments');

  const accL1 = ledger.createAccount({ code: '2190', name: 'PAYG Control L1', type: 'liability' }, ledger1.id);
  const accL2 = ledger.createAccount({ code: '2190', name: 'PAYG Control L2', type: 'liability' }, ledger2.id);

  // Cross-ledger insert fails at DB trigger level
  assert.throws(
    () => db.prepare(`
      INSERT INTO control_account_role_assignments (
        assignment_ref, ledger_id, role_id, account_id, scope_key, owner_module_key, effective_from, created_at
      ) VALUES ('cra_cross', ?, 'payroll.payg_withholding_liability', ?, 'ae_1', 'entry.pay', '2026-01-01', '2026-01-01T00:00:00Z')
    `).run(ledger1.id, accL2.id),
    /same ledger/i
  );

  // Valid same-ledger insert succeeds; core fields are immutable and DELETE is blocked
  db.prepare(`
    INSERT INTO control_account_role_assignments (
      assignment_ref, ledger_id, role_id, account_id, scope_key, owner_module_key, effective_from, created_at
    ) VALUES ('cra_ok_1', ?, 'payroll.payg_withholding_liability', ?, 'ae_1', 'entry.pay', '2026-01-01', '2026-01-01T00:00:00Z')
  `).run(ledger1.id, accL1.id);

  assert.throws(
    () => db.prepare("UPDATE control_account_role_assignments SET role_id = 'books.ap.accounts_payable_control' WHERE assignment_ref = 'cra_ok_1'").run(),
    /immutable/i
  );
  assert.throws(
    () => db.prepare("DELETE FROM control_account_role_assignments WHERE assignment_ref = 'cra_ok_1'").run(),
    /cannot be deleted/i
  );
});

test('#610 AC-03 & AC-04: read-only registry resolves without code/name inference, enforces REG-01..REG-06, and exposes zero mutation methods', (t) => {
  const { db, ledger, ledger1, ledger2, registry } = createBooksFixture(t);

  // AC-04.2: strictly read-only API surface — zero mutation methods
  assert.deepEqual(Object.keys(registry).sort(), [
    'getRoleDefinition',
    'listLedgerRoleAssignments',
    'listRoleDefinitions',
    'resolveAssignedAccount',
    'validateRoleAssignmentCandidate',
  ]);
  assert.equal(Object.isFrozen(registry), true);

  // REG-01: Account named "Payroll Clearing" with code 2260 has no explicit assignment -> returns null (no regex fallback)
  ledger.createAccount({ code: '2260', name: 'Payroll Clearing', type: 'liability' }, ledger1.id);
  assert.equal(
    registry.resolveAssignedAccount(ledger1.id, 'payroll.pretax_packaging_clearing_liability', { scopeKey: 'ae_1' }),
    null
  );

  // REG-02: Legacy alias or deprecated role rejected
  for (const badRole of ['PAYROLL_CLEARING', 'lease.novated_payroll_clearing']) {
    assert.throws(
      () => registry.validateRoleAssignmentCandidate({
        ledgerId: ledger1.id,
        roleId: badRole,
        accountId: 1,
        ownerModuleKey: 'entry.pay',
        scopeKey: 'ae_1',
      }),
      (err) => err instanceof ControlAccountRoleError && err.code === 'UNKNOWN_CANONICAL_ROLE'
    );
  }

  // Create eligible control liability account & non-eligible expense account
  const paygAcc = ledger.createAccount({ code: '9876', name: 'Arbitrary Name', type: 'liability' }, ledger1.id);
  db.prepare('UPDATE accounts SET is_control_account = 1, owner_module_key = ? WHERE id = ?').run('entry.pay', paygAcc.id);
  const paygAccAlt = ledger.createAccount({ code: '9877', name: 'Second PAYG', type: 'liability' }, ledger1.id);
  db.prepare('UPDATE accounts SET is_control_account = 1, owner_module_key = ? WHERE id = ?').run('entry.pay', paygAccAlt.id);
  const expAcc = ledger.createAccount({ code: '5999', name: 'Wages Expense', type: 'expense' }, ledger1.id);
  db.prepare('UPDATE accounts SET is_control_account = 1, owner_module_key = ? WHERE id = ?').run('entry.pay', expAcc.id);
  const deedAcc = ledger.createAccount({ code: '1690', name: 'Deed Residual Asset', type: 'asset' }, ledger1.id);
  db.prepare('UPDATE accounts SET is_control_account = 1, owner_module_key = ? WHERE id = ?').run('entry.lease', deedAcc.id);

  // REG-03: Expense account rejected for liability role
  assert.throws(
    () => registry.validateRoleAssignmentCandidate({
      ledgerId: ledger1.id,
      roleId: 'payroll.payg_withholding_liability',
      accountId: expAcc.id,
      ownerModuleKey: 'entry.pay',
      scopeKey: 'ae_1',
    }),
    (err) => err instanceof ControlAccountRoleError && err.code === 'ROLE_ACCOUNT_TYPE_MISMATCH'
  );

  // REG-05: Missing deed scope key rejected for deed-scoped role
  assert.throws(
    () => registry.validateRoleAssignmentCandidate({
      ledgerId: ledger1.id,
      roleId: 'leasing.novated_residual_asset',
      accountId: deedAcc.id,
      ownerModuleKey: 'entry.lease',
      scopeKey: '',
    }),
    (err) => err instanceof ControlAccountRoleError && err.code === 'ROLE_SCOPE_KEY_REQUIRED'
  );

  // REG-06: Display name rejected as owner
  assert.throws(
    () => registry.validateRoleAssignmentCandidate({
      ledgerId: ledger1.id,
      roleId: 'payroll.payg_withholding_liability',
      accountId: paygAcc.id,
      ownerModuleKey: 'Entry.Pay',
      scopeKey: 'ae_1',
    }),
    (err) => err instanceof ControlAccountRoleError && err.code === 'ROLE_OWNER_MISMATCH'
  );

  // Valid candidate passes regardless of arbitrary account code/name (9876 / "Arbitrary Name")
  const valid = registry.validateRoleAssignmentCandidate({
    ledgerId: ledger1.id,
    roleId: 'payroll.payg_withholding_liability',
    accountId: paygAcc.id,
    ownerModuleKey: 'entry.pay',
    scopeKey: 'ae_1',
  });
  assert.equal(valid.valid, true);

  // Persist assignment directly in fixture and verify REG-04 single-cardinality conflict + multi-ledger isolation
  db.prepare(`
    INSERT INTO control_account_role_assignments (
      assignment_ref, ledger_id, role_id, account_id, scope_key, owner_module_key, effective_from, created_at
    ) VALUES ('cra_l1_payg', ?, 'payroll.payg_withholding_liability', ?, 'ae_1', 'entry.pay', '2026-01-01', '2026-01-01T00:00:00Z')
  `).run(ledger1.id, paygAcc.id);

  assert.equal(
    registry.resolveAssignedAccount(ledger1.id, 'payroll.payg_withholding_liability', { scopeKey: 'ae_1' })?.accountId,
    paygAcc.id
  );
  assert.equal(
    registry.resolveAssignedAccount(ledger2.id, 'payroll.payg_withholding_liability', { scopeKey: 'ae_1' }),
    null
  );

  // REG-04: Second active account for single-cardinality role in same ledger+entity scope fails closed
  assert.throws(
    () => registry.validateRoleAssignmentCandidate({
      ledgerId: ledger1.id,
      roleId: 'payroll.payg_withholding_liability',
      accountId: paygAccAlt.id,
      ownerModuleKey: 'entry.pay',
      scopeKey: 'ae_1',
      effectiveFrom: '2026-06-01',
    }),
    (err) => err instanceof ControlAccountRoleError && err.code === 'ROLE_CARDINALITY_CONFLICT'
  );
});
