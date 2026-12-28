import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePayrollCsv as parseFromCsvModule } from '../../../apps/payroll/csv-parser.js';
import { createPayroll, parsePayrollCsv as parseFromFacade } from '../../../apps/payroll/payroll-service.js';
import { createPayrollCalculationBatchService } from '../../../apps/payroll/calculation-batch-service.js';
import { createPayrollRunLifecycleService } from '../../../apps/payroll/run-lifecycle-service.js';

test('#923 AC-02.1: csv-parser.js parses RFC-4180 payroll rows independently and is re-exported identically by payroll-service.js', () => {
  assert.equal(parseFromFacade, parseFromCsvModule);
  const csv = [
    'Employee,Gross,Employer Tax,Tax Withheld,Super/Benefits',
    '"Smith, Alice",5000.00,250.00,1200.00,575.00',
    'Bob Jones,3000.00,150.00,600.00,345.00',
  ].join('\n');

  const rows = parseFromCsvModule(csv);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    employeeName: 'Smith, Alice',
    grossCents: 500000,
    employerTaxCents: 25000,
    taxWithheldCents: 120000,
    superBenefitCents: 57500,
  });
  assert.equal(rows[1].employeeName, 'Bob Jones');
  assert.deepEqual(parseFromCsvModule(''), []);
});

test('#923 AC-02.1: calculation-batch-service, run-lifecycle-service, and payroll-service facade expose exact public contract', () => {
  assert.equal(typeof createPayrollCalculationBatchService, 'function');
  assert.equal(typeof createPayrollRunLifecycleService, 'function');
  assert.equal(typeof createPayroll, 'function');

  const stubLedger = { resolveLedger: () => ({ id: 1, currency: 'AUD' }) };
  const payroll = createPayroll({}, stubLedger);
  assert.deepEqual(Object.keys(payroll).sort(), [
    'confirmPayrollSettlementCommit',
    'createPayrollCalculationBatch',
    'createPayrollRun',
    'createPayrollRunFromCalculationBatch',
    'getPayrollCalculationBatch',
    'listPayrollAccountMappings',
    'listPayrollObligations',
    'listPayrollRuns',
    'reconcilePayrollObligations',
    'recordPayrollSettlementEvent',
    'resolvePayrollAccountMappings',
    'savePayrollAccountMappings',
  ]);
});
