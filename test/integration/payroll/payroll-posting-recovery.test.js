import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { buildSystemContext } from '../../../src/models/catalog/catalog.js';
import { openPayrollDatabase } from '../../../apps/payroll/db.js';
import { createPayroll } from '../../../apps/payroll/payroll-service.js';

test('Entry.Pay resumes a persisted posting intent when Books committed but its response was lost', () => {
  const booksDb = createDatabase(':memory:', { seedDefaultAdmin: true });
  const payrollDb = openPayrollDatabase(':memory:');
  try {
    const ctx = buildSystemContext(booksDb);
    const actor = { id: 1, username: 'admin', role: 'admin', activeDuty: 'operator' };
    const accounts = ctx.ledger.listAccounts(1);
    const cash = accounts.find((account) => account.type === 'asset');
    const wages = accounts.find((account) => account.type === 'expense');
    const taxPayable = accounts.find((account) => account.type === 'liability');
    assert.ok(cash && wages && taxPayable);

    let loseFirstResponse = true;
    const accountingCommands = {
      executeCommand(...args) {
        const result = ctx.accountingCommands.executeCommand(...args);
        if (loseFirstResponse) {
          loseFirstResponse = false;
          throw new Error('Simulated process/response loss after Books commit');
        }
        return result;
      },
    };
    const payroll = createPayroll(payrollDb, ctx.ledger, { entryDb: booksDb, accountingCommands });
    const input = {
      idempotencyKey: 'payroll-recovery-001',
      payPeriodStart: '2026-12-01',
      payPeriodEnd: '2026-12-14',
      payDate: '2026-12-15',
      description: 'Recovery test payroll',
      cashAccountId: cash.id,
      wagesExpenseAccountId: wages.id,
      taxPayableAccountId: taxPayable.id,
      lines: [{
        employeeName: 'Recovery Employee',
        grossCents: 10000,
        employerTaxCents: 0,
        taxWithheldCents: 1000,
        superBenefitCents: 0,
      }],
    };

    const beforeJournals = ctx.ledger.listJournalEntries(1).length;
    assert.throws(() => payroll.createPayrollRun(input, 1, actor), /response loss/i);
    assert.equal(ctx.ledger.listJournalEntries(1).length, beforeJournals + 1);
    assert.equal(payroll.listPayrollRuns(1, actor).length, 0);
    assert.equal(
      payrollDb.prepare('SELECT status FROM payroll_posting_operations WHERE idempotency_key = ?').get(input.idempotencyKey).status,
      'PENDING_BOOKS'
    );

    const recovered = payroll.createPayrollRun(input, 1, actor);
    assert.equal(recovered.idempotentReplay, true);
    assert.ok(recovered.run.id > 0);
    assert.ok(recovered.journalEntry.id > 0);
    assert.equal(recovered.run.currency, 'AUD', 'direct Payroll posting snapshots the resolved Books currency');
    assert.equal(recovered.run.currencyVerified, 1);
    assert.equal(ctx.ledger.listJournalEntries(1).length, beforeJournals + 1);
    assert.equal(payroll.listPayrollRuns(1, actor).length, 1);
    assert.equal(
      payrollDb.prepare('SELECT status FROM payroll_posting_operations WHERE idempotency_key = ?').get(input.idempotencyKey).status,
      'COMPLETED'
    );

    assert.throws(
      () => payroll.createPayrollRun({ ...input, description: 'Changed payload' }, 1, actor),
      (error) => error.status === 409
    );
  } finally {
    payrollDb.close();
    booksDb.close();
  }
});
