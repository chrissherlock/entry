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
import { createPayroll } from '../../../apps/payroll/payroll-service.js';
import { createPayrollApp } from '../../../apps/payroll/app.js';
import { computeControlAccountTieOut } from '../../../src/models/ledger/control-accounts.js';
import { fetchSubledgerControlBalances } from '../../../src/models/ledger/subledger-balance-client.js';

async function startPayrollReconciliationFixture(t, { entityRef = 'ae_0123456789abcdef0123456789abcdef' } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-payroll-613-api-'));
  const booksDb = createDatabase(':memory:', { seedDefaultAdmin: true });
  const ctx = buildSystemContext(booksDb);
  const activeLedger = ctx.ledger.resolveLedger(null);
  const payrollPath = path.join(dataDir, 'apps', 'payroll', 'default.db');
  const payrollDb = openPayrollDatabase(payrollPath);
  const payroll = createPayroll(payrollDb, ctx.ledger, {
    entryDb: booksDb,
    accountingCommands: ctx.accountingCommands,
  });
  const actor = { id: 1, username: 'payroll-owner', role: 'owner', activeDuty: 'owner' };

  const accounts = ctx.ledger.listAccounts(activeLedger.id);
  const byCode = new Map(accounts.map((a) => [String(a.code), a]));
  const ensureAcc = (code, name, type) => {
    if (byCode.has(code)) return byCode.get(code);
    const created = ctx.ledger.createAccount({ code, name, type }, activeLedger.id);
    byCode.set(code, created);
    return created;
  };
  const bankAcc = ensureAcc('1000', 'Operating Bank', 'asset');
  const wagesExp = ensureAcc('5100', 'Wages Expense', 'expense');
  const superExp = ensureAcc('5110', 'Employer Super Expense', 'expense');
  const payrollTaxExp = ensureAcc('5120', 'Payroll Tax Expense', 'expense');
  const netPayLiab = ensureAcc('2110', 'Net Pay Clearing', 'liability');
  const paygLiab = ensureAcc('2120', 'PAYG Withholding Payable', 'liability');
  const superLiab = ensureAcc('2130', 'Superannuation Payable', 'liability');
  const payrollTaxLiab = ensureAcc('2140', 'Payroll Tax Payable', 'liability');

  payroll.savePayrollAccountMappings({
    effectiveFrom: '2026-01-01',
    mappings: {
      GROSS_WAGES_EXPENSE: wagesExp.id,
      EMPLOYER_SUPER_EXPENSE: superExp.id,
      PAYROLL_TAX_EXPENSE: payrollTaxExp.id,
      NET_PAY_CLEARING: netPayLiab.id,
      PAYG_WITHHOLDING_PAYABLE: paygLiab.id,
      SUPER_PAYABLE: superLiab.id,
      PAYROLL_TAX_PAYABLE: payrollTaxLiab.id,
    },
  }, activeLedger.id, actor);

  const router = createPayrollApp({
    express,
    dataDir,
    resolveSystemSlug: () => 'default',
    resolveSourceEntryDb: () => booksDb,
    resolveEntryLedger: () => ctx.ledger,
    resolveAccountingCommands: () => ctx.accountingCommands,
    requireAuth: (req, _res, next) => {
      req.accountingScope = { entityRef, ledgerRef: String(activeLedger.id) };
      next();
    },
    requirePermission: () => (_req, _res, next) => next(),
    getLedgerId: () => activeLedger.id,
  });

  const app = express();
  app.use('/payroll', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}/payroll`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    router.closeAll();
    payrollDb.close();
    booksDb.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  return {
    baseUrl,
    booksDb,
    payrollDb,
    ledger: ctx.ledger,
    activeLedger,
    payroll,
    actor,
    entityRef,
    accounts: { bankAcc, wagesExp, superExp, payrollTaxExp, netPayLiab, paygLiab, superLiab, payrollTaxLiab },
  };
}

function postSampleRun(payroll, activeLedger, actor, entityRef, keySuffix, payDate = '2026-06-15') {
  const batch = payroll.createPayrollCalculationBatch({
    idempotencyKey: `calc-613-${keySuffix}`,
    payPeriodStart: '2026-06-01',
    payPeriodEnd: '2026-06-14',
    payDate,
    description: `June Payroll ${keySuffix}`,
    currency: activeLedger.currency,
    workers: [
      {
        workerId: `emp-${keySuffix}`,
        workerName: 'Jordan Lee',
        ordinaryEarningsCents: 200000,
        overtimeEarningsCents: 0,
        allowancesCents: 0,
        casualLoadingBps: 0,
        paygWithheldCents: 40000,
        helpWithholdingCents: 0,
        superRateBps: 1150,
        employerPayrollTaxCents: 10000,
        protectedNetFloorCents: 0,
        ordinaryHours: 76,
        annualLeaveAccrualRateBps: 0,
        hourlyRateCents: 0,
        preTaxComponents: [],
        postTaxDeductions: [],
        oteRuleCode: 'AU_SGAA_OTE',
        oteRuleVersion: '2026.1',
        superRuleCode: 'AU_SG_11_5',
        superRuleVersion: '2026.1',
        paygRuleCode: 'AU_PAYG_SCHED1',
        paygRuleVersion: '2026.1',
        payrollTaxRuleCode: 'NSW_PTAX',
        payrollTaxRuleVersion: '2026.1',
        ruleEffectiveFrom: '2026-01-01',
        ruleEvidence: { source: 'ATO_2026_SCHEDULE' },
      },
    ],
  }, activeLedger.id, actor);
  return payroll.createPayrollRunFromCalculationBatch({
    calculationBatchId: batch.id,
    idempotencyKey: `post-613-${keySuffix}`,
    entityId: entityRef,
  }, activeLedger.id, actor);
}

test('#613 AC-02/AC-03/AC-04: reconciliation endpoint enforces strict asOf, empty UNAVAILABLE, evidence-backed IN_BALANCE, PENDING settlement, outbox separation, and OUT_OF_BALANCE', async (t) => {
  const { baseUrl, payrollDb, ledger, activeLedger, payroll, actor, entityRef, accounts } =
    await startPayrollReconciliationFixture(t);

  // 1. Invalid asOf calendar date fails closed (400)
  const badDateRes = await fetch(`${baseUrl}/api/v1/reconciliation/control-balances?asOf=2026-02-30`);
  assert.equal(badDateRes.status, 400);
  const badDateBody = await badDateRes.json();
  assert.equal(badDateBody.code, 'PAYROLL_INVALID_AS_OF_DATE');

  // 2. Empty ledger returns UNAVAILABLE and empty balances (no fabricated zero)
  const emptyRes = await fetch(`${baseUrl}/api/v1/reconciliation/control-balances?asOf=2026-06-30`);
  assert.equal(emptyRes.status, 200);
  const emptyBody = await emptyRes.json();
  assert.equal(emptyBody.reconciliationStatus, 'UNAVAILABLE');
  assert.deepEqual(emptyBody.balances, []);
  assert.equal(emptyBody.entityRef, entityRef);
  assert.equal(emptyBody.operationalMetrics.payrollRunCount, 0);

  // 3. Multiple correlated runs reconcile IN_BALANCE with per-role mapped balances (never PAYROLL_CLEARING)
  const run1 = postSampleRun(payroll, activeLedger, actor, entityRef, 'r1', '2026-06-15');
  postSampleRun(payroll, activeLedger, actor, entityRef, 'r2', '2026-06-29');

  const inBalRes = await fetch(`${baseUrl}/api/v1/reconciliation/control-balances?asOf=2026-06-30`);
  assert.equal(inBalRes.status, 200);
  const inBalBody = await inBalRes.json();
  assert.equal(inBalBody.reconciliationStatus, 'IN_BALANCE');
  assert.equal(inBalBody.balances.some((b) => b.controlAccountRole === 'PAYROLL_CLEARING'), false);
  assert.equal(inBalBody.operationalMetrics.payrollRunCount, 2);
  assert.equal(inBalBody.operationalMetrics.verifiedSameCurrencyGrossCents, 400000);
  const paygBal = inBalBody.balances.find((b) => b.controlAccountRole === 'PAYG_WITHHOLDING_LIABILITY');
  assert.ok(paygBal);
  assert.equal(paygBal.subledgerBalanceCents, 80000);
  assert.equal(paygBal.booksControlBalanceCents, 80000);
  assert.equal(paygBal.varianceCents, 0);
  assert.equal(paygBal.evidence.length, 2);

  // 4. Pending acknowledgement outbox row is reported in operationalMetrics only and does NOT reduce balances
  payrollDb.prepare(`
    INSERT INTO payroll_acknowledgement_outbox (
      event_id, idempotency_key, entity_id, ledger_id, event_type, payload_json, status, created_at
    ) VALUES ('evt-ack-1', 'ack-key-1', ?, ?, 'PAYROLL_DEDUCTION_ACKNOWLEDGED', '{}', 'pending', '2026-06-16T00:00:00Z')
  `).run(entityRef, activeLedger.id);

  // 5. Verified settlement awaiting Books commit reports PENDING without reducing balance
  const paygOb1 = run1.obligations.find((o) => o.obligationRoleRef === 'PAYG_WITHHOLDING_LIABILITY');
  const verifiedSettle = payroll.recordPayrollSettlementEvent({
    idempotencyKey: 'api-ato-partial-1',
    entityRef,
    currency: activeLedger.currency,
    sourceAuthorityType: 'ATO_PAYMENT_RECEIPT',
    sourceTransactionRef: 'ato-api-001',
    verifierRef: 'rule-ato-v1',
    valueDate: '2026-06-20',
    amountCents: 25000,
    allocations: [{ obligationRef: paygOb1.obligationRef, amountCents: 25000 }],
  }, activeLedger.id);

  const pendingRes = await fetch(`${baseUrl}/api/v1/reconciliation/control-balances?asOf=2026-06-30`);
  const pendingBody = await pendingRes.json();
  assert.equal(pendingBody.reconciliationStatus, 'PENDING');
  assert.equal(pendingBody.operationalMetrics.pendingAcknowledgementOutboxCount, 1);
  assert.equal(pendingBody.operationalMetrics.pendingSettlementEventCount, 1);
  assert.equal(
    pendingBody.balances.find((b) => b.controlAccountRole === 'PAYG_WITHHOLDING_LIABILITY').subledgerBalanceCents,
    80000
  );

  // 6. Confirm Books settlement commit -> IN_BALANCE with reduced PAYG balance (55,000 cents)
  const settleJe = ledger.createJournalEntry({
    entryDate: '2026-06-20',
    description: 'ATO partial payment',
    lines: [
      { accountId: accounts.paygLiab.id, debit: '250.00', credit: '0', memo: 'PAYG partial' },
      { accountId: accounts.bankAcc.id, debit: '0', credit: '250.00', memo: 'Bank' },
    ],
  }, activeLedger.id);
  const settleLine = settleJe.lines.find((l) => l.accountId === accounts.paygLiab.id);
  payroll.confirmPayrollSettlementCommit({
    settlementEventRef: verifiedSettle.settlementEventRef,
    booksSettlementEntryId: settleJe.id,
    booksSettlementLineId: settleLine.id,
  }, activeLedger.id);

  const settledRes = await fetch(`${baseUrl}/api/v1/reconciliation/control-balances?asOf=2026-06-30`);
  const settledBody = await settledRes.json();
  assert.equal(settledBody.reconciliationStatus, 'IN_BALANCE');
  const paygSettled = settledBody.balances.find((b) => b.controlAccountRole === 'PAYG_WITHHOLDING_LIABILITY');
  assert.equal(paygSettled.subledgerBalanceCents, 55000);
  assert.equal(paygSettled.booksControlBalanceCents, 55000);
  assert.equal(paygSettled.varianceCents, 0);

  // 7. Unlinked manual Books entry on PAYG control account triggers OUT_OF_BALANCE
  ledger.createJournalEntry({
    entryDate: '2026-06-25',
    description: 'Unlinked manual Books adjustment',
    lines: [
      { accountId: accounts.paygLiab.id, debit: '10.00', credit: '0', memo: 'Unlinked adjustment' },
      { accountId: accounts.bankAcc.id, debit: '0', credit: '10.00', memo: 'Cash' },
    ],
  }, activeLedger.id);

  const oobRes = await fetch(`${baseUrl}/api/v1/reconciliation/control-balances?asOf=2026-06-30`);
  const oobBody = await oobRes.json();
  assert.equal(oobBody.reconciliationStatus, 'OUT_OF_BALANCE');
  const paygOob = oobBody.balances.find((b) => b.controlAccountRole === 'PAYG_WITHHOLDING_LIABILITY');
  assert.equal(paygOob.status, 'OUT_OF_BALANCE');
  assert.equal(paygOob.varianceCents, -1000);
});

test('#1179 AC-04.2: mounted Payroll control-balance API reconciles exact-cent through Books #1119 HTTP bridge and fails closed on stale/scope/unavailable', async (t) => {
  const { baseUrl, booksDb, ledger, activeLedger, payroll, actor, entityRef, accounts } = await startPayrollReconciliationFixture(t);
  const guid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const markControl = booksDb.prepare('UPDATE accounts SET is_control_account = 1, is_active = 1, owner_module_key = ? WHERE id = ?');
  for (const acc of [accounts.netPayLiab, accounts.paygLiab, accounts.superLiab, accounts.payrollTaxLiab]) {
    markControl.run('entry.pay', acc.id);
  }
  postSampleRun(payroll, activeLedger, actor, entityRef, 'bridge-1', '2026-06-15');
  postSampleRun(payroll, activeLedger, actor, entityRef, 'bridge-2', '2026-06-29');
  booksDb.prepare('UPDATE accounts SET owner_module_guid = ? WHERE is_control_account = 1 AND owner_module_key = ?').run(guid, 'entry.pay');
  const localPort = Number(new URL(baseUrl).port);

  const fetchPayrollBalances = () => fetchSubledgerControlBalances({
    moduleKey: 'entry.pay', asOfDate: '2026-06-30', ledgerId: activeLedger.id,
    req: { socket: { localPort }, ctx: { system: { modules: [{ moduleType: 'payroll', moduleGuid: guid }] } } },
    env: {},
  });
  const report = await computeControlAccountTieOut(booksDb, {
    ledgerId: activeLedger.id, asOfDate: '2026-06-30', fetchSubledgerBalances: async () => fetchPayrollBalances(),
  });
  const payrollItems = report.items.filter((item) => item.ownerModuleKey === 'entry.pay');
  assert.equal(payrollItems.length, 4);
  assert.ok(payrollItems.every((item) => item.status === 'IN_BALANCE'), JSON.stringify(payrollItems));
  assert.equal(payrollItems.find((i) => i.controlAccountRole === 'PAYG_WITHHOLDING_LIABILITY').subledgerBalanceCents, 80000);

  const scopeReport = await computeControlAccountTieOut(booksDb, {
    ledgerId: activeLedger.id, asOfDate: '2026-06-30',
    fetchSubledgerBalances: async (modKey) => modKey === 'entry.pay'
      ? { ...(await fetchPayrollBalances()), moduleGuid: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }
      : null,
  });
  assert.equal(scopeReport.items.find((i) => i.ownerModuleKey === 'entry.pay').status, 'SCOPE_MISMATCH');

  const staleReport = await computeControlAccountTieOut(booksDb, {
    ledgerId: activeLedger.id, asOfDate: '2026-06-30',
    fetchSubledgerBalances: async (modKey) => modKey === 'entry.pay'
      ? { ...(await fetchPayrollBalances()), asOfDate: '2026-06-29' }
      : null,
  });
  assert.equal(staleReport.items.find((i) => i.ownerModuleKey === 'entry.pay').status, 'STALE_DATA');

  await assert.rejects(() => fetchSubledgerControlBalances({ moduleKey: 'entry.pay', asOfDate: '2026-06-30', ledgerId: activeLedger.id, req: {}, env: {} }), (err) => err.code === 'SUBLEDGER_ENDPOINT_UNAVAILABLE');
});
