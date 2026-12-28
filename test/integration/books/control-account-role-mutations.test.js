import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { openErpDatabase, createErpStore } from '../../../src/models/erp/erp-db.js';
import { ControlAccountRoleError } from '../../../src/models/ledger/control-account-role-registry.js';

function createFixture(t) {
  const booksDb = createDatabase(':memory:');
  const ledger = createLedger(booksDb);
  const erpGuid = '11111111-2222-4333-8444-555555555555';
  const erpDb = openErpDatabase(':memory:', { erpGuid, systemName: 'Test ERP' });
  const erpStore = createErpStore(erpDb, { erpGuid, systemName: 'Test ERP' });
  t.after(() => {
    try { booksDb.close(); } catch { /* ignore */ }
    try { erpStore.close(); } catch { /* ignore */ }
  });

  const adminActor = { id: 1, username: 'admin_alice', role: 'admin', permissions: ['journal.create', 'control_account.override', 'accounts.manage'] };
  const paygAcc1 = ledger.createAccount({ code: '2120', name: 'PAYG Withholding 1', type: 'liability' }, 1);
  const paygAcc2 = ledger.createAccount({ code: '2121', name: 'PAYG Withholding 2', type: 'liability' }, 1);
  const cashAcc = ledger.listAccounts(1).find((a) => a.code === '1000');

  ledger.updateAccount(
    paygAcc1.id,
    { isControlAccount: true, ownerModuleKey: 'entry.pay', ownerModuleGuid: null, allowManualOverride: true },
    1,
    { actor: adminActor, erpStore, reason: 'Mark 2120 as payroll control account' }
  );
  ledger.updateAccount(
    paygAcc2.id,
    { isControlAccount: true, ownerModuleKey: 'entry.pay', ownerModuleGuid: null, allowManualOverride: true },
    1,
    { actor: adminActor, erpStore, reason: 'Mark 2121 as replacement payroll control account' }
  );

  return { booksDb, ledger, erpStore, adminActor, paygAcc1, paygAcc2, cashAcc };
}

test('#611 AC-02.1, AC-03.1 & AC-03.2: governed assign -> replace -> deactivate lifecycle preserves immutable history and delivers CONTROL_ACCOUNT_ROLE_ASSIGNMENT receipts to ERP', async (t) => {
  const { ledger, erpStore, adminActor, paygAcc1, paygAcc2 } = createFixture(t);
  const scopeKey = 'ae_0123456789abcdef0123456789abcdef';

  // 1. Assign role
  const { assignment: a1, auditIntent: i1 } = ledger.assignRole({
    ledgerId: 1,
    roleId: 'payroll.payg_withholding_liability',
    accountId: paygAcc1.id,
    ownerModuleKey: 'entry.pay',
    scopeKey,
    effectiveFrom: '2026-01-01',
    actor: adminActor,
    activeDuty: 'admin',
    reason: 'Initial canonical PAYG withholding assignment',
    erpStore,
  });
  assert.equal(a1.status, 'ACTIVE');
  assert.equal(i1.targetKind, 'CONTROL_ACCOUNT_ROLE_ASSIGNMENT');
  assert.equal(i1.eventType, 'books.control_account.role_assigned');

  // 2. Replace assignment -> old row SUPERSEDED, new row ACTIVE
  const { superseded, assignment: a2 } = ledger.replaceRoleAssignment({
    ledgerId: 1,
    currentAssignmentRef: a1.assignmentRef,
    newAccountId: paygAcc2.id,
    effectiveFrom: '2026-07-01',
    actor: adminActor,
    activeDuty: 'admin',
    reason: 'Migrate PAYG liability to dedicated control account',
    erpStore,
  });
  assert.equal(superseded.status, 'SUPERSEDED');
  assert.equal(superseded.effectiveTo, '2026-07-01');
  assert.equal(a2.status, 'ACTIVE');
  assert.equal(a2.accountId, paygAcc2.id);

  // Stale assignment version rejected (409 STALE_ASSIGNMENT_VERSION)
  assert.throws(
    () =>
      ledger.replaceRoleAssignment({
        ledgerId: 1,
        currentAssignmentRef: a1.assignmentRef,
        newAccountId: paygAcc1.id,
        effectiveFrom: '2026-08-01',
        actor: adminActor,
        activeDuty: 'admin',
        reason: 'Attempt stale replacement on superseded ref',
        erpStore,
      }),
    (err) => err instanceof ControlAccountRoleError && err.status === 409 && err.code === 'STALE_ASSIGNMENT_VERSION'
  );

  // 3. Deactivate active assignment -> DEACTIVATED (never deleted)
  const { assignment: a2Deactivated } = ledger.deactivateRoleAssignment({
    ledgerId: 1,
    assignmentRef: a2.assignmentRef,
    effectiveTo: '2026-12-31',
    actor: adminActor,
    activeDuty: 'admin',
    reason: 'Decommission legacy PAYG control account',
    erpStore,
  });
  assert.equal(a2Deactivated.status, 'DEACTIVATED');
  assert.equal(a2Deactivated.effectiveTo, '2026-12-31');

  // Full immutable history remains inspectable
  const fullHistory = ledger.inspectRoleAssignments(1, { roleId: 'payroll.payg_withholding_liability', activeOnly: false });
  assert.equal(fullHistory.length, 2);
  assert.equal(fullHistory[0].status, 'SUPERSEDED');
  assert.equal(fullHistory[1].status, 'DEACTIVATED');

  // 4. Shared outbox delivers all ordered per-account intents to ERP receiver
  let totalPosted = 0;
  for (let round = 0; round < 5; round += 1) {
    const dispatch = await ledger.dispatchGovernanceAuditOutbox({ erpStore, ledgerId: 1, limit: 20 });
    assert.equal(dispatch.failed, 0);
    assert.equal(dispatch.deadLettered, 0);
    totalPosted += dispatch.posted;
    if (dispatch.processed === 0) break;
  }
  assert.equal(totalPosted, 5);
  const roleAuditRows = erpStore.listErpAuditLogs(20).filter((l) => l.action === 'books.control_account.role_assigned');
  assert.equal(roleAuditRows.length, 3);
  assert.ok(roleAuditRows.every((r) => r.details.targetKind === 'CONTROL_ACCOUNT_ROLE_ASSIGNMENT'));
});

test('#611 AC-02.2, AC-03.2 & AC-04.1: enforces Admin Duty, SoD non-zero-balance attestation, rejected-attempt audit isolation, and atomic rollback on intent fault', (t) => {
  const { booksDb, ledger, erpStore, adminActor, paygAcc1, cashAcc } = createFixture(t);
  const scopeKey = 'ae_0123456789abcdef0123456789abcdef';

  // 1. Non-admin actor rejected (403) even if rejected-attempt audit hook throws
  assert.throws(
    () =>
      ledger.assignRole({
        ledgerId: 1,
        roleId: 'payroll.payg_withholding_liability',
        accountId: paygAcc1.id,
        ownerModuleKey: 'entry.pay',
        scopeKey,
        actor: { id: 2, username: 'clerk_bob', role: 'bookkeeper' },
        activeDuty: 'bookkeeper',
        reason: 'Unauthorized role assignment attempt',
        erpStore,
        onRejectedAttempt: () => {
          throw new Error('Security audit sink unavailable');
        },
      }),
    (err) => err instanceof ControlAccountRoleError && err.status === 403 && err.code === 'ADMIN_DUTY_REQUIRED'
  );
  assert.equal(ledger.inspectRoleAssignments(1, { activeOnly: false }).length, 0);

  // 2. Seed a posted non-zero balance on paygAcc1 -> requires confirmNonZeroBalance + independent SoD attestation
  const jeInfo = booksDb
    .prepare(`INSERT INTO journal_entries (ledger_id, entry_date, description) VALUES (1, '2026-06-01', 'Seed PAYG balance')`)
    .run();
  booksDb
    .prepare(`INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents) VALUES (?, ?, 10000, 0), (?, ?, 0, 10000)`)
    .run(Number(jeInfo.lastInsertRowid), cashAcc.id, Number(jeInfo.lastInsertRowid), paygAcc1.id);

  // Missing attestation -> 409 NON_ZERO_BALANCE_ATTESTATION_REQUIRED
  assert.throws(
    () =>
      ledger.assignRole({
        ledgerId: 1,
        roleId: 'payroll.payg_withholding_liability',
        accountId: paygAcc1.id,
        ownerModuleKey: 'entry.pay',
        scopeKey,
        actor: adminActor,
        activeDuty: 'admin',
        reason: 'Assign account with non-zero balance',
        erpStore,
      }),
    (err) => err instanceof ControlAccountRoleError && err.status === 409 && err.code === 'NON_ZERO_BALANCE_ATTESTATION_REQUIRED'
  );

  // Self-approval -> 403 SOD_SELF_APPROVAL_FORBIDDEN
  assert.throws(
    () =>
      ledger.assignRole({
        ledgerId: 1,
        roleId: 'payroll.payg_withholding_liability',
        accountId: paygAcc1.id,
        ownerModuleKey: 'entry.pay',
        scopeKey,
        actor: adminActor,
        activeDuty: 'admin',
        reason: 'Attempt self-approved non-zero assignment',
        confirmNonZeroBalance: true,
        reconciliationAttestation: { attestedBy: 'admin_alice', reference: 'WP-SELF' },
        erpStore,
      }),
    (err) => err instanceof ControlAccountRoleError && err.status === 403 && err.code === 'SOD_SELF_APPROVAL_FORBIDDEN'
  );

  // 3. Atomic rollback on audit-intent persistence failure (even with valid independent attestation)
  booksDb.exec(`
    CREATE TRIGGER trg_test_611_intent_fault
      BEFORE INSERT ON books_governance_audit_events
      BEGIN SELECT RAISE(ABORT, 'Simulated #611 intent failure'); END;
  `);
  assert.throws(
    () =>
      ledger.assignRole({
        ledgerId: 1,
        roleId: 'payroll.payg_withholding_liability',
        accountId: paygAcc1.id,
        ownerModuleKey: 'entry.pay',
        scopeKey,
        actor: adminActor,
        activeDuty: 'admin',
        reason: 'Assign with independent attestation under fault',
        confirmNonZeroBalance: true,
        reconciliationAttestation: { attestedBy: 'controller_carol', reference: 'WP-2026-01' },
        erpStore,
      }),
    /Simulated #611 intent failure/
  );
  assert.equal(ledger.inspectRoleAssignments(1, { activeOnly: false }).length, 0);
  booksDb.exec(`DROP TRIGGER trg_test_611_intent_fault;`);

  // 4. Independent attestation succeeds once fault clears
  const { assignment } = ledger.assignRole({
    ledgerId: 1,
    roleId: 'payroll.payg_withholding_liability',
    accountId: paygAcc1.id,
    ownerModuleKey: 'entry.pay',
    scopeKey,
    actor: adminActor,
    activeDuty: 'admin',
    reason: 'Assign with independent controller attestation',
    confirmNonZeroBalance: true,
    reconciliationAttestation: { attestedBy: 'controller_carol', reference: 'WP-2026-01' },
    erpStore,
  });
  assert.equal(assignment.status, 'ACTIVE');
});
