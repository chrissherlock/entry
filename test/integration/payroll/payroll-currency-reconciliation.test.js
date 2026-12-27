import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { buildSystemContext } from '../../../src/models/catalog/catalog.js';
import { openPayrollDatabase } from '../../../apps/payroll/db.js';
import { createPayrollApp } from '../../../apps/payroll/app.js';

test('Payroll control reconciliation is ledger-scoped and excludes unknown or mismatched currency from the reported balance', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-payroll-currency-recon-'));
  const booksDb = createDatabase(':memory:', { seedDefaultAdmin: true });
  const ctx = buildSystemContext(booksDb);
  const payrollPath = path.join(dataDir, 'apps', 'payroll', 'default.db');
  const payrollDb = openPayrollDatabase(payrollPath);
  let router;
  let server;
  try {
    const insertRun = payrollDb.prepare(`
      INSERT INTO payroll_runs (
        ledger_id, pay_period_start, pay_period_end, pay_date, description,
        total_gross_cents, total_net_pay_cents, cash_account_id, wages_expense_account_id,
        created_at, currency, currency_verified
      ) VALUES (?, '2026-12-01', '2026-12-14', ?, 'currency reconciliation fixture', ?, ?, 1, 1, '2026-12-15T00:00:00.000Z', ?, ?)
    `);
    insertRun.run(1, '2026-12-10', 10000, 10000, 'AUD', 1);
    insertRun.run(2, '2026-12-10', 50000, 50000, 'USD', 1);
    insertRun.run(1, '2026-12-11', 3000, 3000, null, 0);
    insertRun.run(1, '2026-12-12', 4000, 4000, 'USD', 1);
    payrollDb.close();

    router = createPayrollApp({
      express,
      dataDir,
      resolveSystemSlug: () => 'default',
      resolveSourceEntryDb: () => booksDb,
      resolveEntryLedger: () => ctx.ledger,
      resolveAccountingCommands: () => ctx.accountingCommands,
      requireAuth: (_req, _res, next) => next(),
      requirePermission: () => (_req, _res, next) => next(),
      getLedgerId: () => 1,
    });
    const app = express();
    app.use('/payroll', router);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const response = await fetch(`http://127.0.0.1:${server.address().port}/payroll/api/v1/reconciliation/control-balances?asOf=2026-12-31`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.currency, 'AUD');
    assert.equal(body.reconciliationStatus, 'UNAVAILABLE', 'legacy runs without obligation provenance remain UNAVAILABLE');
    assert.deepEqual(body.balances, [], 'gross payroll is never published as a fabricated PAYROLL_CLEARING GL balance');
    assert.equal(body.operationalMetrics.currencyStatus, 'REVIEW_REQUIRED');
    assert.equal(body.operationalMetrics.verifiedSameCurrencyGrossCents, 10000, 'only verified same-ledger AUD runs contribute');
    assert.equal(body.operationalMetrics.payrollRunCount, 3, 'other-ledger rows are excluded');
    assert.equal(body.operationalMetrics.unknownCurrencyRunCount, 1);
    assert.equal(body.operationalMetrics.currencyMismatchRunCount, 1);
    assert.equal(body.operationalMetrics.legacyUnreconciledRunIds.length, 3);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    router?.closeAll?.();
    booksDb.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
