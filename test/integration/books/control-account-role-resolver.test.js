import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { openErpDatabase, createErpStore } from '../../../src/models/erp/erp-db.js';
import { ControlAccountRoleError } from '../../../src/models/ledger/control-account-role-registry.js';
import { resolveCanonicalTieOutRole } from '../../../src/models/ledger/control-account-role-resolver.js';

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
  const admin = { id: 1, username: 'admin_alice', role: 'admin' };
  return { booksDb, ledger, erpStore, admin };
}

test('#600 AC-02.1 & AC-04.1: familiar account codes/names cannot substitute for missing role assignments, and renamed/re-coded assigned accounts resolve cleanly', (t) => {
  const { booksDb, ledger, erpStore, admin } = createFixture(t);

  // Familiar code/name accounts WITHOUT canonical role assignment MUST fail closed
  const familiarPayg = ledger.createAccount({ code: '2120', name: 'PAYG Withholding Payable', type: 'liability' }, 1);
  ledger.updateAccount(
    familiarPayg.id,
    { isControlAccount: true, ownerModuleKey: 'entry.pay', ownerModuleGuid: null },
    1,
    { actor: admin, erpStore }
  );

  assert.throws(
    () =>
      ledger.resolvePostingControlAccount({
        ledgerId: 1,
        roleId: 'payroll.payg_withholding_liability',
        scopeKey: 'ae_0123456789abcdef0123456789abcdef',
        callerModuleKey: 'entry.pay',
      }),
    (err) => err instanceof ControlAccountRoleError && err.status === 422 && err.code === 'CONTROL_ACCOUNT_ROLE_UNASSIGNED'
  );

  // Non-standard code/name account WITH canonical role assignment resolves cleanly
  const customAp = ledger.createAccount({ code: '9981', name: 'Vendor Obligations Custom', type: 'liability' }, 1);
  ledger.updateAccount(
    customAp.id,
    { isControlAccount: true, ownerModuleKey: 'entry.books.ap', ownerModuleGuid: null },
    1,
    { actor: admin, erpStore }
  );
  ledger.assignRole({
    ledgerId: 1,
    roleId: 'books.ap.accounts_payable_control',
    accountId: customAp.id,
    ownerModuleKey: 'entry.books.ap',
    actor: admin,
    activeDuty: 'admin',
    reason: 'Assign custom AP control account by canonical role',
    erpStore,
  });

  const resolved = ledger.resolvePostingControlAccount({
    ledgerId: 1,
    roleId: 'books.ap.accounts_payable_control',
    callerModuleKey: 'entry.books.ap',
  });
  assert.equal(resolved.accountId, customAp.id);
  assert.equal(resolved.accountCode, '9981');
  assert.equal(resolveCanonicalTieOutRole(booksDb, 1, customAp.id), 'ACCOUNTS_PAYABLE');

  // Caller ownership spoofing rejected (403 ROLE_OWNER_MISMATCH)
  assert.throws(
    () =>
      ledger.resolvePostingControlAccount({
        ledgerId: 1,
        roleId: 'books.ap.accounts_payable_control',
        callerModuleKey: 'entry.treasury',
      }),
    (err) => err instanceof ControlAccountRoleError && err.status === 403 && err.code === 'ROLE_OWNER_MISMATCH'
  );
});

test('#600 AC-03.2: resolves Treasury, AR (ADR-0016), Payroll PRETAX_PACKAGING_CLEARING, and deed-scoped Novated residual asset with strict GUID and inactive guards', (t) => {
  const { ledger, erpStore, admin } = createFixture(t);
  const entityScope = 'ae_0123456789abcdef0123456789abcdef';
  const deedScope = 'deed_au_0042';
  const leaseGuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  const bankAcc = ledger.createAccount({ code: '9100', name: 'Operating Treasury Settlement', type: 'asset' }, 1);
  const arAcc = ledger.createAccount({ code: '9120', name: 'Customer Trade Receivables', type: 'asset' }, 1);
  const pretaxAcc = ledger.createAccount({ code: '9215', name: 'Employee Pre-Tax Clearing', type: 'liability' }, 1);
  const residualAcc = ledger.createAccount({ code: '9165', name: 'Deed 42 Residual Savings', type: 'asset' }, 1);

  ledger.updateAccount(bankAcc.id, { isControlAccount: true, ownerModuleKey: 'entry.treasury' }, 1, { actor: admin, erpStore });
  ledger.updateAccount(arAcc.id, { isControlAccount: true, ownerModuleKey: 'entry.books.ar' }, 1, { actor: admin, erpStore });
  ledger.updateAccount(pretaxAcc.id, { isControlAccount: true, ownerModuleKey: 'entry.pay' }, 1, { actor: admin, erpStore });
  ledger.updateAccount(residualAcc.id, { isControlAccount: true, ownerModuleKey: 'entry.lease', ownerModuleGuid: leaseGuid }, 1, { actor: admin, erpStore });

  ledger.assignRole({ ledgerId: 1, roleId: 'treasury.cash_at_bank_control', accountId: bankAcc.id, ownerModuleKey: 'entry.treasury', actor: admin, activeDuty: 'admin', reason: 'Assign Treasury bank role', erpStore });
  ledger.assignRole({ ledgerId: 1, roleId: 'books.ar.accounts_receivable_control', accountId: arAcc.id, ownerModuleKey: 'entry.books.ar', actor: admin, activeDuty: 'admin', reason: 'Assign AR control role', erpStore });
  ledger.assignRole({ ledgerId: 1, roleId: 'payroll.pretax_packaging_clearing_liability', accountId: pretaxAcc.id, ownerModuleKey: 'entry.pay', scopeKey: entityScope, actor: admin, activeDuty: 'admin', reason: 'Assign Payroll pre-tax clearing liability', erpStore });
  ledger.assignRole({ ledgerId: 1, roleId: 'leasing.novated_residual_asset', accountId: residualAcc.id, ownerModuleKey: 'entry.lease', ownerModuleGuid: leaseGuid, scopeKey: deedScope, actor: admin, activeDuty: 'admin', reason: 'Assign deed-scoped Novated residual asset', erpStore });

  assert.equal(ledger.resolvePostingControlAccount({ ledgerId: 1, roleId: 'treasury.cash_at_bank_control', callerModuleKey: 'entry.treasury' }).accountId, bankAcc.id);
  assert.equal(ledger.resolvePostingControlAccount({ ledgerId: 1, roleId: 'books.ar.accounts_receivable_control', callerModuleKey: 'entry.books.ar' }).accountId, arAcc.id);
  assert.equal(ledger.resolvePostingControlAccount({ ledgerId: 1, roleId: 'payroll.pretax_packaging_clearing_liability', scopeKey: entityScope, callerModuleKey: 'entry.pay' }).accountId, pretaxAcc.id);

  // Wrong GUID for deed-scoped Novated residual asset fails closed (403 OWNER_MODULE_GUID_MISMATCH)
  assert.throws(
    () =>
      ledger.resolvePostingControlAccount({
        ledgerId: 1,
        roleId: 'leasing.novated_residual_asset',
        scopeKey: deedScope,
        callerModuleKey: 'entry.lease',
        callerModuleGuid: '99999999-9999-4999-8999-999999999999',
      }),
    (err) => err instanceof ControlAccountRoleError && err.status === 403 && err.code === 'OWNER_MODULE_GUID_MISMATCH'
  );

  // Exact GUID resolves cleanly
  assert.equal(
    ledger.resolvePostingControlAccount({
      ledgerId: 1,
      roleId: 'leasing.novated_residual_asset',
      scopeKey: deedScope,
      callerModuleKey: 'entry.lease',
      callerModuleGuid: leaseGuid,
    }).accountId,
    residualAcc.id
  );

  // Deactivating account causes posting-time resolution to fail closed (422 ACCOUNT_INACTIVE)
  ledger.updateAccount(bankAcc.id, { isActive: false }, 1, { actor: admin, erpStore });
  assert.throws(
    () => ledger.resolvePostingControlAccount({ ledgerId: 1, roleId: 'treasury.cash_at_bank_control', callerModuleKey: 'entry.treasury' }),
    (err) => err instanceof ControlAccountRoleError && err.status === 422 && err.code === 'ACCOUNT_INACTIVE'
  );
});
