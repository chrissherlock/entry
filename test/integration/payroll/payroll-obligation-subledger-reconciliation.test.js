import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { buildSystemContext } from '../../../src/models/catalog/catalog.js';
import { openPayrollDatabase } from '../../../apps/payroll/db.js';
import { createPayroll } from '../../../apps/payroll/payroll-service.js';

function createFixture(t, { accountingCommandsOverride = null } = {}) {
  const entryDb = createDatabase(':memory:', { seedDefaultAdmin: true });
  const payrollDb = openPayrollDatabase(':memory:');
  t.after(() => {
    payrollDb.close();
    entryDb.close();
  });

  const ctx = buildSystemContext(entryDb);
  const ledger = ctx.ledger;
  const activeLedger = ledger.resolveLedger(null);
  const accountingCommands = accountingCommandsOverride || ctx.accountingCommands;
  const payroll = createPayroll(payrollDb, ledger, { entryDb, accountingCommands });
  const actor = { id: 1, username: 'payroll-owner', role: 'owner', activeDuty: 'owner' };

  const accounts = ledger.listAccounts(activeLedger.id);
  const byCode = new Map(accounts.map((a) => [String(a.code), a]));
  const ensureAcc = (code, name, type) => {
    if (byCode.has(code)) return byCode.get(code);
    const created = ledger.createAccount({ code, name, type }, activeLedger.id);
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

  return {
    entryDb,
    payrollDb,
    ledger,
    activeLedger,
    accountingCommands,
    payroll,
    actor,
    accounts: { bankAcc, wagesExp, superExp, payrollTaxExp, netPayLiab, paygLiab, superLiab, payrollTaxLiab },
  };
}

function createSampleBatch(payroll, activeLedger, actor, keySuffix = '1') {
  return payroll.createPayrollCalculationBatch({
    idempotencyKey: `calc-batch-${keySuffix}`,
    payPeriodStart: '2026-06-01',
    payPeriodEnd: '2026-06-14',
    payDate: '2026-06-15',
    description: `June Payroll ${keySuffix}`,
    currency: activeLedger.currency,
    workers: [
      {
        workerId: 'emp-001',
        workerName: 'Alex Rivera',
        ordinaryEarningsCents: 400000,
        overtimeEarningsCents: 0,
        allowancesCents: 0,
        casualLoadingBps: 0,
        paygWithheldCents: 80000,
        helpWithholdingCents: 0,
        superRateBps: 1150,
        employerPayrollTaxCents: 20000,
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
}

test('#615 AC-02.3: calculated Payroll posting persists immutable obligations correlated to committed Books lines and recovers safely on lost response', (t) => {
  const { payrollDb, ledger, activeLedger, payroll, actor } = createFixture(t);
  const entityRef = 'ae_0123456789abcdef0123456789abcdef';
  const batch = createSampleBatch(payroll, activeLedger, actor, 'corr-1');

  const posted = payroll.createPayrollRunFromCalculationBatch({
    calculationBatchId: batch.id,
    idempotencyKey: 'post-op-corr-1',
    entityId: entityRef,
  }, activeLedger.id, actor);

  assert.ok(Array.isArray(posted.obligations) && posted.obligations.length > 0);
  const eligible = posted.obligations.filter((o) => o.eligibilityState === 'ELIGIBLE_LIABILITY');
  const provenanceOnly = posted.obligations.filter((o) => o.eligibilityState === 'PROVENANCE_ONLY');
  assert.ok(eligible.length >= 3, 'Expected liability obligations for net pay, PAYG, super, payroll tax');
  assert.ok(provenanceOnly.length >= 1, 'Expected expense lines to remain PROVENANCE_ONLY');

  // Every obligation links directly to an actual committed Books journal line carrying the same sourceCorrelationRef
  const committedById = new Map(posted.journalEntry.lines.map((l) => [l.id, l]));
  for (const ob of posted.obligations) {
    const booksLine = committedById.get(ob.booksJournalLineId);
    assert.ok(booksLine, `Missing committed Books line ${ob.booksJournalLineId}`);
    assert.equal(booksLine.sourceCorrelationRef, ob.payrollPostingLineRef);
    assert.equal(booksLine.accountId, ob.accountId);
  }

  // Immutability triggers reject UPDATE and DELETE on payroll_obligations
  assert.throws(
    () => payrollDb.prepare('UPDATE payroll_obligations SET amount_cents = 1 WHERE id = ?').run(eligible[0].id),
    /immutable/i
  );
  assert.throws(
    () => payrollDb.prepare('DELETE FROM payroll_obligations WHERE id = ?').run(eligible[0].id),
    /cannot be deleted/i
  );

  // Idempotent retry returns the same obligations without duplication
  const replay = payroll.createPayrollRunFromCalculationBatch({
    calculationBatchId: batch.id,
    idempotencyKey: 'post-op-corr-1',
    entityId: entityRef,
  }, activeLedger.id, actor);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(payroll.listPayrollObligations(activeLedger.id).length, posted.obligations.length);
});

test('#615 AC-02.3: lost Books response recovery attaches original committed Books line IDs once with zero duplicate obligations', (t) => {
  const base = createFixture(t);
  let failOnce = true;
  const flakyCommands = {
    executeCommand(cmd, ledgerId, actor) {
      const res = base.accountingCommands.executeCommand(cmd, ledgerId, actor);
      if (failOnce) {
        failOnce = false;
        throw new Error('Simulated timeout after Books commit');
      }
      return res;
    },
  };
  const payroll = createPayroll(base.payrollDb, base.ledger, { entryDb: base.entryDb, accountingCommands: flakyCommands });
  const entityRef = 'ae_0123456789abcdef0123456789abcdef';
  const batch = createSampleBatch(payroll, base.activeLedger, base.actor, 'recover-1');

  assert.throws(
    () => payroll.createPayrollRunFromCalculationBatch({
      calculationBatchId: batch.id,
      idempotencyKey: 'post-op-recover-1',
      entityId: entityRef,
    }, base.activeLedger.id, base.actor),
    /Simulated timeout/
  );
  assert.equal(payroll.listPayrollObligations(base.activeLedger.id).length, 0);

  const recovered = payroll.createPayrollRunFromCalculationBatch({
    calculationBatchId: batch.id,
    idempotencyKey: 'post-op-recover-1',
    entityId: entityRef,
  }, base.activeLedger.id, base.actor);
  assert.equal(recovered.idempotentReplay, true);
  assert.ok(recovered.obligations.length > 0);
  assert.equal(payroll.listPayrollObligations(base.activeLedger.id).length, recovered.obligations.length);
});

test('#615 AC-03.3, AC-04.1, AC-04.2, AC-05.1: settlement lifecycle enforces authority, partial/return transitions, replay safety, and truthful IN_BALANCE/PENDING/OUT_OF_BALANCE statuses', (t) => {
  const { ledger, activeLedger, payroll, actor, accounts } = createFixture(t);
  const entityRef = 'ae_0123456789abcdef0123456789abcdef';
  const batch = createSampleBatch(payroll, activeLedger, actor, 'settle-1');
  const posted = payroll.createPayrollRunFromCalculationBatch({
    calculationBatchId: batch.id,
    idempotencyKey: 'post-op-settle-1',
    entityId: entityRef,
  }, activeLedger.id, actor);

  // Initial reconciliation is IN_BALANCE with exact Books tie-out
  const initialRecon = payroll.reconcilePayrollObligations({ asOfDate: '2026-06-30' }, activeLedger.id);
  assert.equal(initialRecon.status, 'IN_BALANCE');
  assert.equal(initialRecon.legacyUnreconciledRunIds.length, 0);
  assert.ok(initialRecon.rows.every((r) => r.status === 'IN_BALANCE' && r.varianceCents === 0));

  const paygOb = posted.obligations.find((o) => o.obligationRoleRef === 'PAYG_WITHHOLDING_LIABILITY');
  assert.ok(paygOb, 'Expected PAYG liability obligation');

  // Operational notification / approval / dispatch are rejected and never reduce balance
  for (const badSource of ['PAYROLL_DEDUCTION_ACKNOWLEDGED', 'PAYMENT_APPROVAL', 'PAYMENT_DISPATCH', 'PAY_DATE']) {
    assert.throws(
      () => payroll.recordPayrollSettlementEvent({
        idempotencyKey: `bad-${badSource}`,
        entityRef,
        currency: activeLedger.currency,
        sourceAuthorityType: badSource,
        sourceTransactionRef: `tx-${badSource}`,
        verifierRef: 'rule-v1',
        valueDate: '2026-06-20',
        amountCents: 10000,
        allocations: [{ obligationRef: paygOb.obligationRef, amountCents: 10000 }],
      }, activeLedger.id),
      /not authoritative settlement evidence/i
    );
  }

  // Cross-currency settlement fails closed (#622)
  assert.throws(
    () => payroll.recordPayrollSettlementEvent({
      idempotencyKey: 'settle-wrong-ccy',
      entityRef,
      currency: activeLedger.currency === 'AUD' ? 'USD' : 'AUD',
      sourceAuthorityType: 'ATO_PAYMENT_RECEIPT',
      sourceTransactionRef: 'ato-wrong-ccy',
      verifierRef: 'rule-ato-v1',
      valueDate: '2026-06-20',
      amountCents: 10000,
      allocations: [{ obligationRef: paygOb.obligationRef, amountCents: 10000 }],
    }, activeLedger.id),
    /currency/i
  );

  // Two-phase VERIFIED settlement (before Books commit) keeps liability outstanding and reports PENDING
  const partial1 = payroll.recordPayrollSettlementEvent({
    idempotencyKey: 'ato-partial-1',
    entityRef,
    currency: activeLedger.currency,
    sourceAuthorityType: 'ATO_PAYMENT_RECEIPT',
    sourceTransactionRef: 'ato-rcpt-001',
    verifierRef: 'rule-ato-v1',
    valueDate: '2026-06-20',
    amountCents: 30000,
    allocations: [{ obligationRef: paygOb.obligationRef, amountCents: 30000 }],
  }, activeLedger.id);
  assert.equal(partial1.status, 'VERIFIED');

  const pendingRecon = payroll.reconcilePayrollObligations({ asOfDate: '2026-06-30' }, activeLedger.id);
  assert.equal(pendingRecon.status, 'PENDING');
  const paygRowPending = pendingRecon.rows.find((r) => r.obligationRoleRef === 'PAYG_WITHHOLDING_LIABILITY');
  assert.equal(paygRowPending.expectedOutstandingCents, paygOb.amountCents, 'VERIFIED event must not reduce balance before Books commit');

  // Post Books settlement journal for partial1 (30,000 cents) and confirm commit
  const settleJe1 = ledger.createJournalEntry({
    entryDate: '2026-06-20',
    description: 'ATO PAYG partial remittance 1',
    lines: [
      { accountId: accounts.paygLiab.id, debit: '300.00', credit: '0', memo: 'PAYG settlement 1' },
      { accountId: accounts.bankAcc.id, debit: '0', credit: '300.00', memo: 'Bank payment' },
    ],
  }, activeLedger.id);
  const settleLine1 = settleJe1.lines.find((l) => l.accountId === accounts.paygLiab.id);

  const confirmed1 = payroll.confirmPayrollSettlementCommit({
    settlementEventRef: partial1.settlementEventRef,
    booksSettlementEntryId: settleJe1.id,
    booksSettlementLineId: settleLine1.id,
  }, activeLedger.id);
  assert.equal(confirmed1.status, 'POSTED');

  // Re-confirming the same Books commit is idempotent
  const confirmed1Replay = payroll.confirmPayrollSettlementCommit({
    settlementEventRef: partial1.settlementEventRef,
    booksSettlementEntryId: settleJe1.id,
    booksSettlementLineId: settleLine1.id,
  }, activeLedger.id);
  assert.equal(confirmed1Replay.idempotentReplay, true);

  const afterPartialRecon = payroll.reconcilePayrollObligations({ asOfDate: '2026-06-30' }, activeLedger.id);
  assert.equal(afterPartialRecon.status, 'IN_BALANCE');
  const paygRowAfterPartial = afterPartialRecon.rows.find((r) => r.obligationRoleRef === 'PAYG_WITHHOLDING_LIABILITY');
  assert.equal(paygRowAfterPartial.expectedOutstandingCents, paygOb.amountCents - 30000);
  assert.equal(paygRowAfterPartial.booksControlBalanceCents, paygOb.amountCents - 30000);
  assert.equal(paygRowAfterPartial.varianceCents, 0);

  // Over-allocation beyond remaining balance (50,000 remaining) fails closed
  assert.throws(
    () => payroll.recordPayrollSettlementEvent({
      idempotencyKey: 'ato-over-alloc',
      entityRef,
      currency: activeLedger.currency,
      sourceAuthorityType: 'ATO_PAYMENT_RECEIPT',
      sourceTransactionRef: 'ato-rcpt-over',
      verifierRef: 'rule-ato-v1',
      valueDate: '2026-06-21',
      amountCents: 60000,
      allocations: [{ obligationRef: paygOb.obligationRef, amountCents: 60000 }],
    }, activeLedger.id),
    /exceeds outstanding balance/i
  );

  // Duplicate source transaction with a different idempotencyKey fails closed
  assert.throws(
    () => payroll.recordPayrollSettlementEvent({
      idempotencyKey: 'ato-dup-source',
      entityRef,
      currency: activeLedger.currency,
      sourceAuthorityType: 'ATO_PAYMENT_RECEIPT',
      sourceTransactionRef: 'ato-rcpt-001',
      verifierRef: 'rule-ato-v1',
      valueDate: '2026-06-20',
      amountCents: 30000,
      allocations: [{ obligationRef: paygOb.obligationRef, amountCents: 30000 }],
    }, activeLedger.id),
    /already consumed/i
  );

  // Mutated payload under the same idempotencyKey fails closed (409)
  assert.throws(
    () => payroll.recordPayrollSettlementEvent({
      idempotencyKey: 'ato-partial-1',
      entityRef,
      currency: activeLedger.currency,
      sourceAuthorityType: 'ATO_PAYMENT_RECEIPT',
      sourceTransactionRef: 'ato-rcpt-001',
      verifierRef: 'rule-ato-v1',
      valueDate: '2026-06-20',
      amountCents: 25000,
      allocations: [{ obligationRef: paygOb.obligationRef, amountCents: 25000 }],
    }, activeLedger.id),
    /different payload/i
  );

  // Post-settlement RETURN restores liability via compensating Books line without mutating original settlement
  const returnJe = ledger.createJournalEntry({
    entryDate: '2026-06-22',
    description: 'ATO PAYG return',
    lines: [
      { accountId: accounts.bankAcc.id, debit: '300.00', credit: '0', memo: 'Returned funds' },
      { accountId: accounts.paygLiab.id, debit: '0', credit: '300.00', memo: 'Restore PAYG liability' },
    ],
  }, activeLedger.id);
  const returnLine = returnJe.lines.find((l) => l.accountId === accounts.paygLiab.id);

  const returned = payroll.recordPayrollSettlementEvent({
    idempotencyKey: 'ato-return-1',
    entityRef,
    currency: activeLedger.currency,
    eventKind: 'RETURN',
    sourceAuthorityType: 'ATO_PAYMENT_RECEIPT',
    sourceTransactionRef: 'ato-ret-001',
    verifierRef: 'rule-ato-v1',
    valueDate: '2026-06-22',
    predecessorEventRef: partial1.settlementEventRef,
    booksSettlementEntryId: returnJe.id,
    booksSettlementLineId: returnLine.id,
    amountCents: 30000,
    allocations: [{ obligationRef: paygOb.obligationRef, amountCents: 30000, direction: 'RESTORE' }],
  }, activeLedger.id);
  assert.equal(returned.status, 'RETURNED');

  const afterReturnRecon = payroll.reconcilePayrollObligations({ asOfDate: '2026-06-30' }, activeLedger.id);
  assert.equal(afterReturnRecon.status, 'IN_BALANCE');
  assert.equal(
    afterReturnRecon.rows.find((r) => r.obligationRoleRef === 'PAYG_WITHHOLDING_LIABILITY').expectedOutstandingCents,
    paygOb.amountCents
  );

  // Unlinked manual Books adjustment on control account triggers OUT_OF_BALANCE with exact variance
  ledger.createJournalEntry({
    entryDate: '2026-06-25',
    description: 'Unlinked manual Books adjustment',
    lines: [
      { accountId: accounts.paygLiab.id, debit: '50.00', credit: '0', memo: 'Manual adjustment' },
      { accountId: accounts.bankAcc.id, debit: '0', credit: '50.00', memo: 'Cash' },
    ],
  }, activeLedger.id);
  const oobRecon = payroll.reconcilePayrollObligations({ asOfDate: '2026-06-30' }, activeLedger.id);
  assert.equal(oobRecon.status, 'OUT_OF_BALANCE');
  const oobRow = oobRecon.rows.find((r) => r.obligationRoleRef === 'PAYG_WITHHOLDING_LIABILITY');
  assert.equal(oobRow.status, 'OUT_OF_BALANCE');
  assert.equal(oobRow.varianceCents, -5000);
});

test('#615 AC-04.3: legacy/manual runs without obligation-to-line provenance remain unreconciled and force UNAVAILABLE', (t) => {
  const { payrollDb, activeLedger, payroll, actor, accounts } = createFixture(t);

  // Insert a legacy manual run with unverified currency and no payroll_obligations
  const info = payrollDb.prepare(`
    INSERT INTO payroll_runs (
      ledger_id, pay_period_start, pay_period_end, pay_date, description,
      total_gross_cents, total_employer_tax_cents, total_tax_withheld_cents, total_super_benefit_cents, total_net_pay_cents,
      cash_account_id, wages_expense_account_id, payroll_tax_expense_account_id, tax_payable_account_id, super_payable_account_id,
      journal_entry_id, created_by_user_id, created_by_username, created_at, currency, currency_verified
    ) VALUES (?, '2025-12-01', '2025-12-14', '2025-12-15', 'Legacy Manual Run',
      100000, 5000, 20000, 11500, 80000, ?, ?, ?, ?, ?, 9999, 1, 'legacy', '2025-12-15T00:00:00Z', NULL, 0)
  `).run(activeLedger.id, accounts.netPayLiab.id, accounts.wagesExp.id, accounts.payrollTaxExp.id, accounts.paygLiab.id, accounts.superLiab.id);

  // Even after a valid new correlated run is posted, legacy ambiguity forces UNAVAILABLE and is never fabricated
  const batch = createSampleBatch(payroll, activeLedger, actor, 'legacy-1');
  payroll.createPayrollRunFromCalculationBatch({
    calculationBatchId: batch.id,
    idempotencyKey: 'post-op-legacy-1',
    entityId: 'ae_0123456789abcdef0123456789abcdef',
  }, activeLedger.id, actor);

  const recon = payroll.reconcilePayrollObligations({ asOfDate: '2026-06-30' }, activeLedger.id);
  assert.equal(recon.status, 'UNAVAILABLE');
  assert.deepEqual(recon.legacyUnreconciledRunIds, [Number(info.lastInsertRowid)]);
});
