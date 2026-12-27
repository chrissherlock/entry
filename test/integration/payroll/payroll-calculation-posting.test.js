import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { buildSystemContext } from '../../../src/models/catalog/catalog.js';
import { openPayrollDatabase } from '../../../apps/payroll/db.js';
import { createPayroll } from '../../../apps/payroll/payroll-service.js';
import { validateEmployeeVehicleEvent } from '../../../apps/leasing/employee-vehicle-event-contracts.js';

test('applied Novated deductions without employee/deed attribution are blocked before Books posting', () => {
  const booksDb = createDatabase(':memory:', { seedDefaultAdmin: true });
  const payrollDb = openPayrollDatabase(':memory:');
  try {
    const ctx = buildSystemContext(booksDb);
    const actor = { id: 1, username: 'admin', role: 'admin', activeDuty: 'admin' };
    const payroll = createPayroll(payrollDb, ctx.ledger, {
      entryDb: booksDb,
      accountingCommands: ctx.accountingCommands,
    });
    const batch = payroll.createPayrollCalculationBatch({
      idempotencyKey: 'calc-batch-missing-ack-identity',
      payPeriodStart: '2026-12-01',
      payPeriodEnd: '2026-12-14',
      payDate: '2026-12-15',
      currency: 'AUD',
      workers: [{
        workerId: 'worker-missing-identity',
        workerName: 'Missing Identity Worker',
        ordinaryEarningsCents: 5000,
        overtimeEarningsCents: 0,
        allowancesCents: 0,
        casualLoadingBps: 0,
        paygWithheldCents: 0,
        helpWithholdingCents: 0,
        superRateBps: 0,
        employerPayrollTaxCents: 0,
        protectedNetFloorCents: 0,
        ordinaryHours: 1,
        annualLeaveAccrualRateBps: 0,
        hourlyRateCents: 0,
        preTaxComponents: [],
        postTaxDeductions: [{
          componentType: 'NOVATED_ECM',
          amountCents: 1000,
          priorityRank: 1,
          agreementId: 'novated-agreement-missing-identity',
          effectiveDate: '2026-12-10',
          sourceReference: 'novated-ecm-missing-identity',
          evidence: { source: 'leasing', evidenceId: 'missing-identity' },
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
    const beforeJournals = ctx.ledger.listJournalEntries(1).length;
    assert.throws(
      () => payroll.createPayrollRunFromCalculationBatch({
        calculationBatchId: batch.id,
        idempotencyKey: 'post-batch-missing-ack-identity',
      }, 1, actor),
      (error) => error.status === 422
    );
    assert.equal(ctx.ledger.listJournalEntries(1).length, beforeJournals);
    assert.equal(payrollDb.prepare('SELECT COUNT(*) AS count FROM payroll_posting_operations WHERE calculation_batch_id = ?').get(batch.id).count, 0);
    assert.equal(payrollDb.prepare('SELECT COUNT(*) AS count FROM payroll_acknowledgement_outbox').get().count, 0);
  } finally {
    payrollDb.close();
    booksDb.close();
  }
});

test('calculated Payroll batch posts through Books and recovers after a lost response', () => {
  const booksDb = createDatabase(':memory:', { seedDefaultAdmin: true });
  const payrollDb = openPayrollDatabase(':memory:');
  try {
    const ctx = buildSystemContext(booksDb);
    const actor = { id: 1, username: 'admin', role: 'admin', activeDuty: 'admin' };
    const accounts = ctx.ledger.listAccounts(1);
    const expense = accounts.find((account) => account.type === 'expense');
    const liability = accounts.find((account) => account.type === 'liability');
    assert.ok(expense && liability);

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
      currency: 'AUD',
      workers: [{
        workerId: 'worker-001',
        workerName: 'Payroll Test Worker',
        employeeRef: 'EMPLOYEE-001',
        ordinaryEarningsCents: 100000,
        overtimeEarningsCents: 0,
        allowancesCents: 0,
        casualLoadingBps: 0,
        paygWithheldCents: 20000,
        helpWithholdingCents: 0,
        superRateBps: 1200,
        employerPayrollTaxCents: 1000,
        protectedNetFloorCents: 20000,
        ordinaryHours: 76,
        annualLeaveAccrualRateBps: 769,
        hourlyRateCents: 0,
        preTaxComponents: [{
          componentType: 'NOVATED_PRE_TAX',
          amountCents: 10000,
          agreementId: 'novated-agreement-001',
          profileId: 17,
          deedId: 27,
          effectiveDate: '2026-12-10',
          sourceReference: 'novated-pre-tax-001',
          evidence: { source: 'leasing', evidenceId: 'pre-tax-001' },
        }],
        postTaxDeductions: [{
          componentType: 'NOVATED_ECM',
          amountCents: 70000,
          priorityRank: 10,
          agreementId: 'novated-agreement-001',
          profileId: 17,
          deedId: 27,
          effectiveDate: '2026-12-10',
          sourceReference: 'novated-ecm-001',
          evidence: { source: 'leasing', evidenceId: 'ecm-001' },
        }, {
          componentType: 'NOVATED_ECM',
          amountCents: 10000,
          priorityRank: 20,
          agreementId: 'novated-agreement-001',
          profileId: 17,
          deedId: 27,
          effectiveDate: '2026-12-10',
          sourceReference: 'novated-ecm-002',
          evidence: { source: 'leasing', evidenceId: 'ecm-002' },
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
      GROSS_WAGES_EXPENSE: expense.id,
      EMPLOYER_SUPER_EXPENSE: expense.id,
      PAYROLL_TAX_EXPENSE: expense.id,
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
    assert.equal(novatedEcm.requested_cents, 70000);
    assert.equal(novatedEcm.applied_cents, 50000);
    assert.equal(novatedEcm.shortfall_cents, 20000);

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
    assert.equal(posted.run.currency, 'AUD');
    assert.equal(posted.run.currencyVerified, 1);
    assert.equal(posted.run.currencyStatus, 'VERIFIED');
    assert.equal(payrollDb.prepare('SELECT currency FROM payroll_runs WHERE id = ?').get(posted.run.id).currency, 'AUD');
    assert.throws(
      () => payrollDb.prepare('UPDATE payroll_runs SET currency = ? WHERE id = ?').run('USD', posted.run.id),
      /currency is immutable/i
    );
    assert.throws(
      () => payrollDb.prepare('UPDATE payroll_runs SET currency_verified = ? WHERE id = ?').run(0, posted.run.id),
      /currency is immutable/i
    );
    assert.equal(posted.run.lines.length, 1);
    assert.equal(posted.run.lines[0].calculationLineId, batchLine.id);
    assert.equal(posted.run.lines[0].grossCents, 100000);
    assert.equal(posted.run.lines[0].taxWithheldCents, 20000);
    assert.equal(posted.run.lines[0].netPayCents, 20000);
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
    const ackRows = payrollDb.prepare('SELECT * FROM payroll_acknowledgement_outbox ORDER BY id').all();
    assert.equal(ackRows.length, 2, 'only the applied pre-tax and partial ECM deductions are acknowledged');
    const ackEnvelopes = ackRows.map((row) => JSON.parse(row.payload_json));
    for (const envelope of ackEnvelopes) assert.doesNotThrow(() => validateEmployeeVehicleEvent(envelope));
    const preTaxAck = ackEnvelopes.find((event) => event.payload.componentType === 'NOVATED_PRE_TAX');
    const ecmAck = ackEnvelopes.find((event) => event.payload.componentType === 'NOVATED_ECM');
    assert.equal(preTaxAck.payload.amountCents, 10000);
    assert.equal(ecmAck.payload.amountCents, 50000, 'the acknowledgement reports the applied amount, not the 70000 requested amount');
    assert.equal(ecmAck.payload.payrollRunId, posted.run.id);
    assert.equal(ecmAck.payload.payrollLineId, posted.run.lines[0].id);
    assert.equal(ecmAck.payload.payrollJournalEntryId, posted.journalEntry.id);
    assert.equal(ecmAck.payload.profileId, 17);
    assert.equal(ecmAck.payload.deedId, 27);
    assert.equal(ecmAck.payload.employeeRef, 'EMPLOYEE-001');
    assert.equal(ecmAck.payload.currency, 'AUD');
    assert.equal(ecmAck.payload.currency, posted.run.currency, 'the acknowledgement currency matches the immutable Payroll run currency');
    assert.equal(ackRows.every((row) => row.status === 'pending' && row.entity_id === 'default' && Number(row.ledger_id) === 1), true);
    assert.equal(ackEnvelopes.some((event) => event.payload.amountCents === 0 || event.payload.sourceReference === 'novated-ecm-002'), false, 'zero-applied deductions and protected-floor shortfalls are never acknowledged');
    assert.throws(() => payrollDb.prepare('UPDATE payroll_acknowledgement_outbox SET payload_json = ? WHERE id = ?').run('{}', ackRows[0].id), /payload is immutable/i);
    assert.throws(() => payrollDb.prepare('DELETE FROM payroll_acknowledgement_outbox WHERE id = ?').run(ackRows[0].id), /history cannot be deleted/i);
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
    assert.equal(payrollDb.prepare('SELECT COUNT(*) AS count FROM payroll_acknowledgement_outbox').get().count, 2, 'retry does not duplicate acknowledgement events');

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
