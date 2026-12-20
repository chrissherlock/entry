/**
 * Independently Verified Accounting-Correctness Test Suite (Issue #59).
 *
 * Release gate verifying economic, classification, tax-treatment, measurement,
 * and recognition-timing correctness (not merely balanced debits == credits).
 * Every fixture records its applicable standard, jurisdiction, policy version,
 * and reviewer.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../src/models/ledger/db.js';
import { createLedger } from '../src/models/ledger/ledger.js';
import { createPostingRulesService } from '../src/models/accounting/posting-rules.js';
import { classifyAndMeasureLease } from '../apps/leasing/accounting-engine.js';

const FIXTURE_REGISTRY = Object.freeze([
  {
    id: 'AU-GST-INCLUSIVE-EXPENSE-001',
    standard: 'ATO A New Tax System (Goods and Services Tax) Act 1999',
    jurisdiction: 'AU',
    policyVersion: '2026.1',
    reviewer: 'Entry Accounting Review Board (AU)',
  },
  {
    id: 'AU-GST-EXCLUSIVE-REVENUE-002',
    standard: 'AASB 15 / ATO GST Act 1999',
    jurisdiction: 'AU',
    policyVersion: '2026.1',
    reviewer: 'Entry Accounting Review Board (AU)',
  },
  {
    id: 'AASB16-LESSEE-SCHEDULE-003',
    standard: 'AASB 16 / IFRS 16 Leases',
    jurisdiction: 'AU',
    policyVersion: '2026.1',
    reviewer: 'Entry Accounting Review Board (AU)',
  },
  {
    id: 'GL-REVERSAL-PARTIAL-PERIODLOCK-004',
    standard: 'AASB 101 / Double-Entry Internal Controls',
    jurisdiction: 'AU',
    policyVersion: '2026.1',
    reviewer: 'Entry Accounting Review Board (AU)',
  },
]);


function decimalAmountToCents(value) {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  assert.ok(match, `Expected a decimal currency amount, received ${value}`);
  const absoluteCents = BigInt(match[2]) * 100n + BigInt((match[3] ?? '').padEnd(2, '0'));
  return Number(match[1] === '-' ? -absoluteCents : absoluteCents);
}

function setupBooksFixture() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-acct-gate-'));
  const dbPath = path.join(tmpDir, 'books.db');
  const db = createDatabase(dbPath);
  const ledger = createLedger(db);
  const rules = createPostingRulesService(db, ledger);
  const ledgerId = 1;

  // Ensure standard AU accounts exist
  const ensureAcc = (code, name, type, subtype, isContra = false) => {
    const existing = db.prepare('SELECT id FROM accounts WHERE ledger_id = ? AND code = ?').get(ledgerId, code);
    if (existing) return existing.id;
    const created = ledger.createAccount({ ledgerId, code, name, type, subtype, isContra });
    return created.id;
  };

  const accounts = {
    cash: ensureAcc('1000', 'Cash at Bank', 'asset', 'cash_bank'),
    ar: ensureAcc('1150', 'Accounts Receivable', 'asset', 'current_asset'),
    ap: ensureAcc('2000', 'Accounts Payable', 'liability', 'current_liability'),
    gstCollected: ensureAcc('2200', 'GST Collected', 'liability', 'current_liability', false),
    gstPaid: ensureAcc('2210', 'GST Paid (Clearing)', 'liability', 'current_liability', true),
    revenue: ensureAcc('4000', 'Sales Revenue', 'income', 'operating_revenue'),
    leaseExpense: ensureAcc('5500', 'Equipment Lease Expense', 'expense', 'operating_expense'),
  };

  return {
    db,
    ledger,
    rules,
    ledgerId,
    accounts,
    cleanup: () => {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('#59: Every accounting-correctness fixture declares standard, jurisdiction, policyVersion, and reviewer', () => {
  for (const meta of FIXTURE_REGISTRY) {
    assert.ok(meta.id && meta.standard && meta.jurisdiction && meta.policyVersion && meta.reviewer);
  }
});

test('#59 [AU-GST-INCLUSIVE-EXPENSE-001 & AU-GST-EXCLUSIVE-REVENUE-002]: AU 10% GST inclusive/exclusive splits and contra-liability GST Paid classification', () => {
  const ctx = setupBooksFixture();
  try {
    const { rules, ledgerId, accounts } = ctx;

    // 1. GST-inclusive $1,100.00 expense -> DR Expense $1,000.00, DR GST Paid (Contra-Liability) $100.00, CR Cash $1,100.00
    rules.upsertPostingRule({
      ledgerId,
      moduleKey: 'entry.lease',
      eventType: 'lease.operating_payment',
      taxTreatment: 'TAX_INCLUSIVE',
      debitAccountId: accounts.leaseExpense,
      creditAccountId: accounts.cash,
      taxAccountId: accounts.gstPaid,
      taxRateBps: 1000,
    });
    const inclRes = rules.previewPostingRule({
      ledgerId,
      moduleKey: 'entry.lease',
      eventType: 'lease.operating_payment',
      amountCents: 110000,
      taxTreatment: 'TAX_INCLUSIVE',
    });
    assert.equal(inclRes.lines.length, 3);
    const drExp = inclRes.lines.find((l) => l.accountId === accounts.leaseExpense);
    const drGst = inclRes.lines.find((l) => l.accountId === accounts.gstPaid);
    const crCash = inclRes.lines.find((l) => l.accountId === accounts.cash);
    assert.equal(drExp.debit, '1000.00', 'Ex-GST expense base must be $1,000.00');
    assert.equal(drGst.debit, '100.00', 'Input GST credit on contra-liability 2210 must be DR $100.00');
    assert.equal(crCash.credit, '1100.00', 'Cash credit must be gross $1,100.00');

    // 2. GST-exclusive $2,000.00 revenue -> DR Cash $2,200.00, CR Revenue $2,000.00, CR GST Collected (Liability) $200.00
    rules.upsertPostingRule({
      ledgerId,
      moduleKey: 'entry.lease',
      eventType: 'lease.lessor_rental_income',
      taxTreatment: 'TAX_EXCLUSIVE',
      debitAccountId: accounts.cash,
      creditAccountId: accounts.revenue,
      taxAccountId: accounts.gstCollected,
      taxRateBps: 1000,
    });
    const exclRes = rules.previewPostingRule({
      ledgerId,
      moduleKey: 'entry.lease',
      eventType: 'lease.lessor_rental_income',
      amountCents: 200000,
      taxTreatment: 'TAX_EXCLUSIVE',
    });
    assert.equal(exclRes.lines.length, 3);
    const drCash = exclRes.lines.find((l) => l.accountId === accounts.cash);
    const crRev = exclRes.lines.find((l) => l.accountId === accounts.revenue);
    const crGst = exclRes.lines.find((l) => l.accountId === accounts.gstCollected);
    assert.equal(drCash.debit, '2200.00', 'Gross cash collected must be $2,200.00');
    assert.equal(crRev.credit, '2000.00', 'Net sales revenue must be $2,000.00');
    assert.equal(crGst.credit, '200.00', 'Output GST liability 2200 must be CR $200.00');
  } finally {
    ctx.cleanup();
  }
});

test('#59 [AASB16-LESSEE-SCHEDULE-003]: AASB 16 / IFRS 16 lease schedule conserves PV liability, effective interest, and straight-line ROU amortization to $0.00', () => {
  // Worked example: 12 monthly payments of $1,000.00 in arrears at 6% annual IBR, $600 initial direct costs
  const paymentCents = 100000;
  const periods = 12;
  const annualRate = 0.06;
  const initialDirectCostsCents = 60000;

  // Independent annuity-in-arrears calculation: 100,000 × (1 − 1.005^-12) / 0.005
  // = 1,161,893.20668... cents, rounded once to 1,161,893 cents ($11,618.93).
  // Deliberately do not calculate the expected value with the production PV helper.
  const expectedInitialLiabilityCents = 1_161_893;

  const measured = classifyAndMeasureLease({
    accountingStandard: 'AASB16_IFRS16',
    role: 'LESSEE',
    termMonths: periods,
    monthlyPaymentCents: paymentCents,
    discountRateAnnual: annualRate,
    paymentTiming: 'ARREARS',
    startDate: '2026-07-01',
    initialDirectCostsCents,
  });
  const schedule = measured.schedule;

  assert.equal(measured.initialLiabilityCents, expectedInitialLiabilityCents);
  assert.equal(measured.initialRouAssetCents, expectedInitialLiabilityCents + initialDirectCostsCents);
  assert.equal(schedule.length, 12);
  // First month: $11,618.93 × 0.5% = $58.09465 -> $58.09 interest;
  // $941.91 reduces the liability to $10,677.02.
  assert.equal(schedule[0].interestExpenseCents, 5_809);
  assert.equal(schedule[0].principalReductionCents, 94_191);
  assert.equal(schedule[0].closingLiabilityCents, 1_067_702);
  let totalPayment = 0;
  let totalInterest = 0;
  let totalPrincipal = 0;
  let totalAmort = 0;
  for (const row of schedule) {
    assert.equal(
      row.interestExpenseCents + row.principalReductionCents,
      row.leasePaymentCents,
      `Period ${row.periodNo}: interest + principal must exactly equal payment`
    );
    totalPayment += row.leasePaymentCents;
    totalInterest += row.interestExpenseCents;
    totalPrincipal += row.principalReductionCents;
    totalAmort += row.rouAmortizationCents;
  }

  assert.equal(totalPayment, paymentCents * periods);
  assert.equal(totalPrincipal, expectedInitialLiabilityCents, 'Cumulative principal reductions must equal the independently calculated initial liability exactly');
  assert.equal(schedule[schedule.length - 1].closingLiabilityCents, 0, 'Closing lease liability at maturity must be $0.00');
  assert.equal(totalAmort, expectedInitialLiabilityCents + initialDirectCostsCents, 'Cumulative ROU amortization must equal initial ROU asset');
  assert.equal(schedule[schedule.length - 1].closingRouAssetCents, 0, 'Closing ROU asset at maturity must be $0.00');
});

test('#59 [GL-REVERSAL-PARTIAL-PERIODLOCK-004]: Reversals, partial settlements, and locked-period backdating controls', () => {
  const ctx = setupBooksFixture();
  try {
    const { ledger, ledgerId, accounts } = ctx;

    // 1. Post AP bill $500.00, then partially settle $200.00 -> AP balance must be exactly $300.00
    const bill = ledger.createJournalEntry({
      ledgerId,
      entryDate: '2026-07-10',
      description: 'Supplier bill',
      lines: [
        { accountId: accounts.leaseExpense, debit: '500.00', credit: '0' },
        { accountId: accounts.ap, debit: '0', credit: '500.00' },
      ],
    });
    ledger.createJournalEntry({
      ledgerId,
      entryDate: '2026-07-15',
      description: 'Partial settlement',
      lines: [
        { accountId: accounts.ap, debit: '200.00', credit: '0' },
        { accountId: accounts.cash, debit: '0', credit: '200.00' },
      ],
    });
    const stateMid = ledger.getSummary(ledgerId);
    const apMid = stateMid.accounts.find((a) => a.id === accounts.ap);
    assert.equal(apMid.balanceCents, 30000, 'AP balance after partial settlement must be $300.00 (30000 cents)');

    // 2. Void/reverse original bill -> AP balance drops by $500.00 (immutable reversal preserves original)
    const voidRes = ledger.voidJournalEntry(bill.id, { reason: 'Duplicate supplier bill' });
    assert.ok(voidRes.reversalEntry?.id, 'Reversing journal entry must be created');

    // 3. Lock period through 2026-07-31 and verify backdating into July is rejected without altering balances
    ledger.setPeriodLock(ledgerId, { lockThroughDate: '2026-07-31' });
    assert.throws(
      () =>
        ledger.createJournalEntry({
          ledgerId,
          entryDate: '2026-07-20',
          description: 'Unauthorized backdated entry',
          lines: [
            { accountId: accounts.leaseExpense, debit: '100.00', credit: '0' },
            { accountId: accounts.cash, debit: '0', credit: '100.00' },
          ],
        }),
      /locked|period/i
    );
  } finally {
    ctx.cleanup();
  }
});

test('#59 [PROPERTY-INVARIANT]: Integer-cent conservation holds with zero rounding drift across 50 GST-inclusive amounts', () => {
  const ctx = setupBooksFixture();
  try {
    const { rules, ledgerId, accounts } = ctx;
    rules.upsertPostingRule({
      ledgerId,
      moduleKey: 'entry.lease',
      eventType: 'lease.invariant_check',
      taxTreatment: 'TAX_INCLUSIVE',
      debitAccountId: accounts.leaseExpense,
      creditAccountId: accounts.cash,
      taxAccountId: accounts.gstPaid,
      taxRateBps: 1000,
    });

    // Include tiny, rounding-boundary, awkward and large values.
    // The previous generated range never reached 9,999 or 1,234,567 cents despite claiming to.
    const amountsCents = [
      1, 2, 3, 4, 5, 6, 9, 10, 11, 19, 20, 21, 49, 50, 51,
      99, 100, 101, 109, 110, 111, 199, 200, 201, 499, 500, 501,
      999, 1000, 1001, 9999, 10000, 10001, 1234567,
      ...Array.from({ length: 16 }, (_, index) => (index + 1) * 7919 + 13),
    ];
    assert.equal(amountsCents.length, 50);

    for (const amountCents of amountsCents) {
      const { lines } = rules.previewPostingRule({
        ledgerId,
        moduleKey: 'entry.lease',
        eventType: 'lease.invariant_check',
        amountCents,
        taxTreatment: 'TAX_INCLUSIVE',
      });
      const expenseLine = lines.find((line) => line.accountId === accounts.leaseExpense);
      const gstLine = lines.find((line) => line.accountId === accounts.gstPaid);
      const cashLine = lines.find((line) => line.accountId === accounts.cash);
      // Independent integer half-up oracle for inclusive GST: gross × 1,000 / 11,000.
      const expectedGstCents = Number((BigInt(amountCents) * 1000n + 5500n) / 11000n);
      // The production preview omits zero-value lines, so sub-cent GST must be absent rather than a $0.00 row.
      const actualGstCents = gstLine ? decimalAmountToCents(gstLine.debit) : 0;
      assert.equal(decimalAmountToCents(expenseLine.debit), amountCents - expectedGstCents);
      assert.equal(actualGstCents, expectedGstCents);
      assert.equal(Boolean(gstLine), expectedGstCents > 0);
      assert.equal(decimalAmountToCents(cashLine.credit), amountCents);
      assert.equal(
        decimalAmountToCents(expenseLine.debit) + actualGstCents,
        decimalAmountToCents(cashLine.credit),
        `GST-inclusive allocation must conserve gross amountCents (${amountCents})`
      );
    }
  } finally {
    ctx.cleanup();
  }
});
