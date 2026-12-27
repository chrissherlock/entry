import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { buildSystemContext } from '../../../src/models/catalog/catalog.js';
import { openPayrollDatabase } from '../../../apps/payroll/db.js';
import { createPayroll } from '../../../apps/payroll/payroll-service.js';

const actor = { id: 1, username: 'payroll-admin', role: 'admin', activeDuty: 'admin' };

function calculationInput(idempotencyKey, currency) {
  return {
    idempotencyKey,
    payPeriodStart: '2026-12-01',
    payPeriodEnd: '2026-12-14',
    payDate: '2026-12-15',
    ...(currency === undefined ? {} : { currency }),
    workers: [{
      workerId: 'currency-worker-001',
      workerName: 'Currency Test Worker',
      ordinaryEarningsCents: 10000,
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
      postTaxDeductions: [],
      oteRuleCode: 'TEST_OTE',
      oteRuleVersion: '1',
      superRuleCode: 'TEST_SUPER',
      superRuleVersion: '1',
      paygRuleCode: 'TEST_PAYG',
      paygRuleVersion: '1',
      payrollTaxRuleCode: 'TEST_PAYROLL_TAX',
      payrollTaxRuleVersion: '1',
      ruleEffectiveFrom: '2026-01-01',
      ruleEvidence: { policy: 'currency-test', version: '1' },
    }],
  };
}

test('calculation batches default only to the resolved Books currency and reject caller mismatches', () => {
  const booksDb = createDatabase(':memory:', { seedDefaultAdmin: true });
  const payrollDb = openPayrollDatabase(':memory:');
  try {
    const ctx = buildSystemContext(booksDb);
    const payroll = createPayroll(payrollDb, ctx.ledger, { entryDb: booksDb });
    const batch = payroll.createPayrollCalculationBatch(calculationInput('currency-defaults-to-books'), 1, actor);

    assert.equal(batch.currency, 'AUD');
    assert.equal(batch.currency_verified, 1);
    assert.equal(batch.currencyStatus, 'VERIFIED');

    assert.throws(
      () => payroll.createPayrollCalculationBatch(calculationInput('currency-mismatch-usd', 'USD'), 1, actor),
      (error) => error.status === 409 && error.code === 'PAYROLL_CURRENCY_MISMATCH'
    );
    assert.throws(
      () => payroll.createPayrollCalculationBatch(calculationInput('currency-empty-string', ''), 1, actor),
      (error) => error.status === 400 && error.code === 'PAYROLL_CURRENCY_INVALID'
    );
    assert.equal(
      payrollDb.prepare('SELECT COUNT(*) AS count FROM payroll_calculation_batches').get().count,
      1,
      'mismatched or empty currency requests must not persist a calculation batch'
    );
  } finally {
    payrollDb.close();
    booksDb.close();
  }
});

test('missing authoritative Books ledger currency fails closed before a calculation is persisted', () => {
  const payrollDb = openPayrollDatabase(':memory:');
  try {
    const payroll = createPayroll(payrollDb, { resolveLedger: () => ({ id: 1, currency: null }) });
    assert.throws(
      () => payroll.createPayrollCalculationBatch(calculationInput('currency-no-ledger-authority'), 1, actor),
      (error) => error.status === 409 && error.code === 'PAYROLL_LEDGER_CURRENCY_UNAVAILABLE'
    );
    assert.equal(payrollDb.prepare('SELECT COUNT(*) AS count FROM payroll_calculation_batches').get().count, 0);
  } finally {
    payrollDb.close();
  }
});

test('legacy calculation batches with the historical AUD default cannot be posted or promoted', () => {
  const payrollDb = openPayrollDatabase(':memory:');
  try {
    const info = payrollDb.prepare(`
      INSERT INTO payroll_calculation_batches (
        ledger_id, pay_period_start, pay_period_end, pay_date, calculation_version,
        idempotency_key, payload_hash, total_gross_cents, total_ote_cents,
        total_pre_tax_deductions_cents, total_taxable_gross_cents, total_payg_withheld_cents,
        total_help_withholding_cents, total_post_tax_deductions_cents, total_net_pay_cents,
        total_employer_super_cents, total_employer_payroll_tax_cents,
        total_leave_liability_delta_cents, created_at
      ) VALUES (
        1, '2025-12-01', '2025-12-14', '2025-12-15', 'ENTRY_PAY_GROSS_TO_NET_V1',
        'legacy-default-key', 'legacy-payload-hash', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        '2025-12-15T00:00:00.000Z'
      )
    `).run();
    const ledger = { resolveLedger: () => ({ id: 1, currency: 'AUD' }) };
    const payroll = createPayroll(payrollDb, ledger, {
      accountingCommands: { executeCommand() { throw new Error('Books must not be called for an UNKNOWN legacy batch.'); } },
    });
    const legacy = payrollDb.prepare('SELECT currency, currency_verified FROM payroll_calculation_batches WHERE id = ?').get(Number(info.lastInsertRowid));
    assert.equal(legacy.currency, 'AUD');
    assert.equal(legacy.currency_verified, 0);
    assert.throws(
      () => payroll.createPayrollRunFromCalculationBatch({
        calculationBatchId: Number(info.lastInsertRowid),
        idempotencyKey: 'legacy-default-posting-key',
      }, 1, actor),
      (error) => error.status === 422 && error.code === 'PAYROLL_CURRENCY_UNKNOWN'
    );
    assert.equal(payrollDb.prepare('SELECT COUNT(*) AS count FROM payroll_posting_operations').get().count, 0);
  } finally {
    payrollDb.close();
  }
});

test('posting re-resolves ledger currency and rejects a stale batch before creating a posting intent', () => {
  const payrollDb = openPayrollDatabase(':memory:');
  try {
    let ledgerCurrency = 'AUD';
    const ledger = { resolveLedger: () => ({ id: 1, currency: ledgerCurrency }) };
    let booksCommandCalled = false;
    const payroll = createPayroll(payrollDb, ledger, {
      accountingCommands: {
        executeCommand() {
          booksCommandCalled = true;
          throw new Error('Books command must not be reached for a currency mismatch.');
        },
      },
    });
    const batch = payroll.createPayrollCalculationBatch(calculationInput('currency-stale-at-posting'), 1, actor);
    assert.throws(
      () => payrollDb.prepare('UPDATE payroll_calculation_batches SET currency = ? WHERE id = ?').run('USD', batch.id),
      /immutable/i,
      'a calculation batch currency cannot be altered after creation'
    );
    ledgerCurrency = 'USD';

    assert.throws(
      () => payroll.createPayrollRunFromCalculationBatch({
        calculationBatchId: batch.id,
        idempotencyKey: 'currency-stale-posting-key',
      }, 1, actor),
      (error) => error.status === 409 && error.code === 'PAYROLL_CURRENCY_MISMATCH'
    );
    assert.equal(booksCommandCalled, false);
    assert.equal(payrollDb.prepare('SELECT COUNT(*) AS count FROM payroll_posting_operations').get().count, 0);
  } finally {
    payrollDb.close();
  }
});
