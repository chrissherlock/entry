import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { buildSystemContext } from '../../../src/models/catalog/catalog.js';
import { openPayrollDatabase } from '../../../apps/payroll/db.js';
import { createPayroll } from '../../../apps/payroll/payroll-service.js';

test('Payroll account-role mappings are validated, effective-dated and immutable', () => {
  const booksDb = createDatabase(':memory:', { seedDefaultAdmin: true });
  const payrollDb = openPayrollDatabase(':memory:');
  try {
    const ctx = buildSystemContext(booksDb);
    const actor = { id: 1, username: 'admin', role: 'admin', activeDuty: 'admin' };
    const accounts = ctx.ledger.listAccounts(1);
    const cash = accounts.find((account) => account.type === 'asset');
    const wages = accounts.find((account) => account.type === 'expense');
    const liability = accounts.find((account) => account.type === 'liability');
    assert.ok(cash && wages && liability);

    const payroll = createPayroll(payrollDb, ctx.ledger, { entryDb: booksDb });
    const mappings = {
      GROSS_WAGES_EXPENSE: wages.id,
      NET_PAY_CLEARING: cash.id,
      PAYG_WITHHOLDING_PAYABLE: liability.id,
    };
    const saved = payroll.savePayrollAccountMappings({
      effectiveFrom: '2026-01-01',
      mappings,
    }, 1, actor);
    assert.equal(saved.length, 3);
    assert.deepEqual(
      payroll.resolvePayrollAccountMappings(
        Object.keys(mappings), '2026-02-01', 1
      ).GROSS_WAGES_EXPENSE.id,
      wages.id
    );

    assert.throws(
      () => payroll.resolvePayrollAccountMappings(['SUPER_PAYABLE'], '2025-12-31', 1),
      (error) => error.status === 409
    );

    assert.throws(
      () => payroll.savePayrollAccountMappings({
        effectiveFrom: '2026-01-01',
        mappings: { GROSS_WAGES_EXPENSE: cash.id },
      }, 1, actor),
      (error) => error.status === 422
    );

    assert.throws(
      () => payroll.savePayrollAccountMappings({
        effectiveFrom: '2026-01-01',
        mappings: { GROSS_WAGES_EXPENSE: cash.id + 999999 },
      }, 1, actor),
      (error) => error.status === 404 || error.status === 400
    );

    assert.throws(
      () => payroll.savePayrollAccountMappings({
        effectiveFrom: '2026-01-01',
        mappings: { GROSS_WAGES_EXPENSE: cash.id },
      }, 1, actor),
      (error) => error.status === 422 || error.status === 409
    );

    const laterWages = accounts.find((account) => account.type === 'expense' && account.id !== wages.id);
    if (laterWages) {
      payroll.savePayrollAccountMappings({
        effectiveFrom: '2026-03-01',
        mappings: { GROSS_WAGES_EXPENSE: laterWages.id },
      }, 1, actor);
      assert.equal(
        payroll.resolvePayrollAccountMappings(['GROSS_WAGES_EXPENSE'], '2026-02-28', 1).GROSS_WAGES_EXPENSE.id,
        wages.id
      );
      assert.equal(
        payroll.resolvePayrollAccountMappings(['GROSS_WAGES_EXPENSE'], '2026-03-01', 1).GROSS_WAGES_EXPENSE.id,
        laterWages.id
      );
    }

    assert.throws(
      () => payrollDb.prepare('UPDATE payroll_account_role_mappings SET account_id = ? WHERE role = ?').run(cash.id, 'GROSS_WAGES_EXPENSE'),
      /immutable/i
    );
    assert.throws(
      () => payrollDb.prepare('DELETE FROM payroll_account_role_mappings WHERE role = ?').run('GROSS_WAGES_EXPENSE'),
      /cannot be deleted|immutable/i
    );
  } finally {
    payrollDb.close();
    booksDb.close();
  }
});
