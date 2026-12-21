import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { buildSystemContext } from '../../../src/models/catalog/catalog.js';
import { openPayrollDatabase } from '../../../apps/payroll/db.js';
import { createPayroll } from '../../../apps/payroll/payroll-service.js';

test('calculated Payroll batch posts through Books and recovers after a lost response', () => {
  const booksDb = createDatabase(':memory:', { seedDefaultAdmin: true });
  const payrollDb = openPayrollDatabase(':memory:');
  try {
    const ctx = buildSystemContext(booksDb);
    const actor = { id: 1, username: 'admin', role: 'admin', activeDuty: 'admin' };
    const accounts = ctx.ledger.listAccounts(1);
    const expenseAccounts = accounts.filter((account) => account.type === 'expense');
    const liability = accounts.find((account) => account.type === 'liability');
    assert.ok(expenseAccounts.length >= 3 && liability);

    let loseFirstResponse = true;
    const accountingCommands = {
      executeCommand(...args) {
        const result = ctx.accountingCommands.executeCommand(...args);
        if (loseFirstResponse) {
          loseFirstResponse = false;
          throw new Error('Simulated response loss after Books committed the calculated payroll journal');
        }
        return result;
      },
    };
    const payroll = createPayroll(payrollDb, ctx.ledger, { entryDb: booksDb, accountingCommands });

    const batch = payroll.createPayrollCalculationBatch({
      idempotencyKey: 'calc-batch-novated-001',
      payPeriodStart: '2026-12-01',
      payPeriodEnd: '2026-12-14',
      payDate: '2026-12-15',
      description: 'Novated calculation posting test',
      workers: [{
        workerId: 'worker-001',
        workerName: 'Payroll Test Worker',
        ordinaryEarningsCents: 100000,
        overtimeEarningsCents: 0,
        allowancesCents: 0,
        casualLoadingBps: 0,
        paygWithheldCents: 20000,
        helpWithholdingCents: 0,
        superRateBps: 1200,
        employerPayrollTaxCents: 1000,
        protectedNetFloorCents: 0,
        ordinaryHours: 76,
        annualLeaveAccrualRateBps: 769,
        hourlyRateCents: 0,
        preTaxComponents: [{
          componentType: 'NOVATED_PRE_TAX',
          amountCents: 10000,
          agreementId: 'novated-agreement-001',
          effectiveDate: '2026-12-10',
          sourceReference: 'novated-pre-tax-001',
          evidence: { source: 'leasing', evidenceId: 'pre-tax-001' },
        }],
        postTaxDeductions: [{
          componentType: 'NOVATED_ECM',
          amountCents: 5000,
          priorityRank: 10,
          agreementId: 'novated-agreement-001',
          effectiveDate: '2026-12-10',
          sourceReference: 'novated-ecm-001',
          evidence: { source: 'leasing', evidenceId: 'ecm-001' },
        }],
        oteRuleCode: 'TEST_OTE',
        oteRuleVersion: '1',
        superRuleCode: 'TEST_SUPER',
        superRuleVersion: '1',
        paygRuleCode: 'TEST_PAYG',
        paygRuleVersion: '1',
        payrollTaxRuleCode: 'TEST_PAYROLL_TAX',
        payrollTaxRuleVersion: '1',
        ruleEffectiveFrom: '2026-01-01',
        ruleEvidence: { policy: 'test-fixture', version: '1' },
      }],
    }, 1, actor);

    const mappingRoles = {
      GROSS_WAGES_EXPENSE: expenseAccounts[0].id,
      EMPLOYER_SUPER_EXPENSE: expenseAccounts[1].id,
      PAYROLL_TAX_EXPENSE: expenseAccounts[2].id,
      NET_PAY_CLEARING: liability.id,
      PAYG_WITHHOLDING_PAYABLE: liability.id,
      PRETAX_PACKAGING_CLEARING: liability.id,
      POSTTAX_DEDUCTION_CLEARING: liability.id,
      SUPER_PAYABLE: liability.id,
      PAYROLL_TAX_PAYABLE: liability.id,
    };
    payroll.savePayrollAccountMappings({
      effectiveFrom: '2026-12-01',
      mappings: mappingRoles,
    }, 1, actor);

    const batchLine = batch.lines[0];
    const novatedEcm = batchLine.deductions.find((item) => item.component_type === 'NOVATED_ECM');
    assert.equal(novatedEcm.requested_cents, 5000);
    assert.equal(novatedEcm.applied_cents, 5000);
    assert.equal(novatedEcm.shortfall_cents, 0);

    const beforeJournals = ctx.ledger.listJournalEntries(1).length;
    const input = {
      calculationBatchId: batch.id,
      idempotencyKey: 'posted-calc-novated-001',
    };
    assert.throws(
      () => payroll.createPayrollRunFromCalculationBatch(input, 1, actor),
      /response loss/i
    );
    assert.equal(ctx.ledger.listJournalEntries(1).length, beforeJournals + 1);
    assert.equal(payroll.listPayrollRuns(1, actor).length, 0);
    assert.equal(
      payrollDb.prepare('SELECT status FROM payroll_posting_operations WHERE calculation_batch_id = ?').get(batch.id).status,
      'PENDING_BOOKS'
    );

    const posted = payroll.createPayrollRunFromCalculationBatch(input, 1, actor);
    assert.equal(posted.idempotentReplay, true);
    assert.equal(posted.run.calculationBatchId, batch.id);
    assert.ok(posted.run.id > 0);
    assert.ok(posted.journalEntry.id > 0);
    assert.equal(posted.run.lines.length, 1);
    assert.equal(posted.run.lines[0].calculationLineId, batchLine.id);
    assert.equal(posted.run.lines[0].grossCents, 100000);
    assert.equal(posted.run.lines[0].taxWithheldCents, 20000);
    assert.equal(posted.run.lines[0].netPayCents, 65000);
    assert.equal(payroll.getPayrollCalculationBatch(batch.id, 1, actor).postedPayrollRunId, posted.run.id);
    assert.equal(ctx.ledger.listJournalEntries(1).length, beforeJournals + 1);
    assert.equal(payroll.listPayrollRuns(1, actor).length, 1);
    assert.equal(
      payrollDb.prepare('SELECT COUNT(*) AS count FROM payroll_run_calculation_links WHERE calculation_batch_id = ?').get(batch.id).count,
      1
    );
    assert.equal(
      payrollDb.prepare('SELECT COUNT(*) AS count FROM payroll_run_calculation_line_links').get().count,
      1
    );
    assert.throws(
      () => payrollDb.prepare('UPDATE payroll_posting_operations SET payload_json = ? WHERE calculation_batch_id = ?').run('{}', batch.id),
      /intent is immutable/i
    );
    assert.throws(
      () => payrollDb.prepare('DELETE FROM payroll_posting_operations WHERE calculation_batch_id = ?').run(batch.id),
      /history cannot be deleted/i
    );
    assert.throws(
      () => payrollDb.prepare('UPDATE payroll_run_calculation_links SET calculation_batch_id = ? WHERE payroll_run_id = ?').run(batch.id + 1, posted.run.id),
      /links are immutable/i
    );

    const replay = payroll.createPayrollRunFromCalculationBatch(input, 1, actor);
    assert.equal(replay.run.id, posted.run.id);
    assert.equal(replay.journalEntry.id, posted.journalEntry.id);
    assert.equal(replay.idempotentReplay, true);
    assert.equal(ctx.ledger.listJournalEntries(1).length, beforeJournals + 1);

    assert.throws(
      () => payroll.createPayrollRunFromCalculationBatch({
        calculationBatchId: batch.id,
        idempotencyKey: 'different-key-for-same-batch',
      }, 1, actor),
      (error) => error.status === 409
    );
  } finally {
    payrollDb.close();
    booksDb.close();
  }
});
