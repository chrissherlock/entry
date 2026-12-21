import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { buildSystemContext } from '../../../src/models/catalog/catalog.js';

test('#14 GAAP Reporting Spec: fixture-based statements match independently calculated totals across opening balances, accruals, reversals, period boundaries, and year-end close', () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  try {
    const { ledger, reports } = buildSystemContext(db);
    const admin = { id: 1, username: 'admin', role: 'admin', activeDuty: 'operator' };

    const accounts = ledger.listAccounts(1);
    const cash = accounts.find((a) => a.type === 'asset' && /cash|checking|bank/i.test(a.name)) || accounts.find((a) => a.type === 'asset');
    const liability = accounts.find((a) => a.type === 'liability');
    const revenue = accounts.find((a) => a.type === 'income');
    const expense = accounts.find((a) => a.type === 'expense');
    assert.ok(cash && liability && revenue && expense);

    // RPT-01: Opening Balance = $10,000.00 Cash -> $10,000.00 Opening Balance Equity (2025-07-01)
    ledger.saveOpeningBalances(
      {
        entryDate: '2025-07-01',
        balances: [{ accountId: cash.id, amount: '10000.00' }],
      },
      1,
      admin
    );

    // FY2026 transactions (2025-07-01 to 2026-06-30):
    // 1. Cash Sale: +$2,500.00 Cash, +$2,500.00 Revenue
    ledger.createJournalEntry(
      {
        entryDate: '2025-08-15',
        description: 'Consulting engagement A',
        lines: [
          { accountId: cash.id, debit: '2500.00', credit: '0.00' },
          { accountId: revenue.id, debit: '0.00', credit: '2500.00' },
        ],
      },
      1,
      admin
    );

    // 2. Erroneous Sale ($100.00) later reversed via voidJournalEntry -> Net effect = $0.00
    const errSale = ledger.createJournalEntry(
      {
        entryDate: '2025-09-01',
        description: 'Duplicate invoice posted in error',
        lines: [
          { accountId: cash.id, debit: '100.00', credit: '0.00' },
          { accountId: revenue.id, debit: '0.00', credit: '100.00' },
        ],
      },
      1,
      admin
    );
    ledger.voidJournalEntry(errSale.id, 'Duplicate entry reversal', 1, admin, {
      reversalDate: '2025-09-02',
    });

    // 3. Operating Expense paid in cash: $900.00
    ledger.createJournalEntry(
      {
        entryDate: '2025-10-10',
        description: 'Software subscriptions',
        lines: [
          { accountId: expense.id, debit: '900.00', credit: '0.00' },
          { accountId: cash.id, debit: '0.00', credit: '900.00' },
        ],
      },
      1,
      admin
    );

    // 4. Period-End Adjusting Accrual (unpaid expense): DR Expense $300.00, CR Liability $300.00
    ledger.createJournalEntry(
      {
        entryDate: '2026-06-30',
        entryType: 'adjusting',
        description: 'Accrued utilities at year-end',
        lines: [
          { accountId: expense.id, debit: '300.00', credit: '0.00' },
          { accountId: liability.id, debit: '0.00', credit: '300.00' },
        ],
      },
      1,
      admin
    );

    // Independently calculated expected FY2026 totals (in cents):
    // Revenue = $2,500.00 (250000) [the $100 sale + $100 reversal net to 0]
    // Expenses = $900.00 + $300.00 = $1,200.00 (120000)
    // Net Income = $1,300.00 (130000)
    // Ending Cash / Assets = $10,000.00 + $2,500.00 - $900.00 = $11,600.00 (1160000)
    // Ending Liabilities = $300.00 (30000)
    // Ending Equity = $10,000.00 Opening + $1,300.00 Net Income = $11,300.00 (1130000)
    // Check: Assets (1160000) === Liabilities (30000) + Equity (1130000)

    const tb = reports.getTrialBalance(1, { asOf: '2026-06-30' });
    assert.equal(tb.totals.totalDebitCents, tb.totals.totalCreditCents);
    assert.equal(tb.totals.isBalanced, true);
    assert.ok(tb.totals.totalDebitCents > 0);

    const is = reports.getIncomeStatement(1, { startDate: '2025-07-01', endDate: '2026-06-30' });
    assert.equal(is.totals.totalRevenueCents, 250000);
    assert.equal(is.totals.totalExpenseCents, 120000);
    assert.equal(is.totals.netIncomeCents, 130000);

    const bs = reports.getBalanceSheet(1, { asOf: '2026-06-30' });
    assert.equal(bs.totals.totalAssetsCents, 1160000);
    assert.equal(bs.totals.totalLiabilitiesCents, 30000);
    assert.equal(bs.totals.totalEquityCents, 1130000);
    assert.equal(bs.totals.isBalanced, true);

    const eq = reports.getEquityStatement(1, { startDate: '2025-07-01', endDate: '2026-06-30' });
    assert.equal(eq.totals.netIncomeCents, 130000);
    assert.equal(eq.totals.endingEquityCents, 1130000);

    // RPT-05: Period boundary — a transaction in FY2027 (2026-07-05) must NOT affect FY2026 statements
    ledger.createJournalEntry(
      {
        entryDate: '2026-07-05',
        description: 'Next fiscal year sale',
        lines: [
          { accountId: cash.id, debit: '500.00', credit: '0.00' },
          { accountId: revenue.id, debit: '0.00', credit: '500.00' },
        ],
      },
      1,
      admin
    );
    const isPrior = reports.getIncomeStatement(1, { startDate: '2025-07-01', endDate: '2026-06-30' });
    assert.equal(isPrior.totals.netIncomeCents, 130000);

    // RPT-06: Year-End Close for FY2026 rolls $1,300.00 Net Income into Retained Earnings (3200)
    const closed = ledger.closeFiscalYear(
      1,
      { periodEnd: '2026-06-30' },
      admin
    );
    assert.equal(closed.closeRecord.netIncomeCents, 130000);

    // After year-end close, Balance Sheet on 2026-06-30 remains balanced at $11,600.00
    const bsAfterClose = reports.getBalanceSheet(1, { asOf: '2026-06-30' });
    assert.equal(bsAfterClose.totals.totalAssetsCents, 1160000);
    assert.equal(bsAfterClose.totals.totalLiabilitiesCents, 30000);
    assert.equal(bsAfterClose.totals.totalEquityCents, 1130000);
    assert.equal(bsAfterClose.totals.isBalanced, true);
  } finally {
    db.close();
  }
});
