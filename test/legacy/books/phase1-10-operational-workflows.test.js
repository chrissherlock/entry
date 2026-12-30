import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';
import { HttpError } from '../../../packages/shared-runtime/index.js';
import { createAuth } from '../../../src/models/auth/auth.js';
import { createReports } from '../../../src/models/finance/reports.js';
import { createReconciliation, parseBankStatement } from '../../../src/models/ledger/reconciliation.js';
import { createBudgets } from '../../../src/models/finance/budgets.js';
import { createRecurring } from '../../../src/models/ledger/recurring.js';
import { createPeriods } from '../../../src/models/ledger/periods.js';
import { createAssets } from '../../../src/models/operations/assets.js';
import { createPayables } from '../../../src/models/operations/payables.js';
import { createReceivables } from '../../../src/models/operations/receivables.js';
import { createApprovals, detectSodWarnings } from '../../../src/models/operations/approvals.js';
import { createInventory } from '../../../apps/stock/inventory-service.js';
import { openStockDatabase } from '../../../apps/stock/db.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { createPayroll } from '../../../apps/payroll/payroll-service.js';

























































test('Phase 1 account taxonomy, contra-account math, archiving, and cost center tags work end-to-end', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  const ledger = createLedger(db);
  const auth = createAuth(db);
  const admin = auth.listUsers()[0];

  const initialAccounts = ledger.listAccounts();
  const cash = initialAccounts.find((a) => a.code === '1000');
  const equity = initialAccounts.find((a) => a.code === '3000');
  const sales = initialAccounts.find((a) => a.code === '4000');
  const retained = initialAccounts.find((a) => a.code === '3200');

  // 1. Default taxonomy metadata
  assert.equal(cash.subtype, 'cash_bank');
  assert.equal(cash.cashFlowBucket, 'cash');
  assert.equal(cash.normalSide, 'debit');
  assert.equal(cash.isContra, false);
  assert.equal(cash.isActive, true);
  assert.equal(retained.subtype, 'retained_earnings');
  assert.equal(retained.cashFlowBucket, 'none');

  // 2. PP&E parent with Equipment + Contra-Asset Accumulated Depreciation + Non-Cash Depreciation Expense
  const ppe = ledger.createAccount({
    code: '1500',
    name: 'Property, Plant & Equipment',
    type: 'asset',
    subtype: 'ppe',
  });
  assert.equal(ppe.cashFlowBucket, 'investing');

  const equipment = ledger.createAccount({
    code: '1510',
    name: 'Equipment',
    type: 'asset',
    subtype: 'ppe',
    parentAccountId: ppe.id,
  });
  const accumDepr = ledger.createAccount({
    code: '1590',
    name: 'Accumulated Depreciation',
    type: 'asset',
    subtype: 'ppe',
    isContra: true,
    parentAccountId: ppe.id,
  });
  assert.equal(accumDepr.isContra, true);
  assert.equal(accumDepr.normalSide, 'credit');

  const deprExp = ledger.createAccount({
    code: '5900',
    name: 'Depreciation Expense',
    type: 'expense',
    subtype: 'operating_expense',
    isNonCash: true,
  });
  assert.equal(deprExp.isNonCash, true);

  // Contra-Income (Sales Discounts) & Contra-Equity (Owner Draws)
  const salesDiscounts = ledger.createAccount({
    code: '4050',
    name: 'Sales Discounts',
    type: 'income',
    subtype: 'operating_revenue',
    isContra: true,
  });
  assert.equal(salesDiscounts.normalSide, 'debit');

  const ownerDraws = ledger.createAccount({
    code: '3100',
    name: 'Owner Draws',
    type: 'equity',
    subtype: 'dividends_draws',
  });
  assert.equal(ownerDraws.isContra, true);
  assert.equal(ownerDraws.normalSide, 'debit');
  assert.equal(ownerDraws.isTemporary, true);

  // Fund cash & buy equipment ($10,000), record $1,000 depreciation, $500 sale with $50 discount, $200 draw
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-01',
      description: 'Owner capital',
      lines: [
        { accountId: cash.id, debit: '12000.00' },
        { accountId: equity.id, credit: '12000.00' },
      ],
    },
    undefined,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-02',
      description: 'Purchase equipment',
      lines: [
        { accountId: equipment.id, debit: '10000.00' },
        { accountId: cash.id, credit: '10000.00' },
      ],
    },
    undefined,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-31',
      description: 'Monthly depreciation',
      lines: [
        { accountId: deprExp.id, debit: '1000.00' },
        { accountId: accumDepr.id, credit: '1000.00' },
      ],
    },
    undefined,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-02-01',
      description: 'Cash sale with discount',
      lines: [
        { accountId: cash.id, debit: '450.00' },
        { accountId: salesDiscounts.id, debit: '50.00' },
        { accountId: sales.id, credit: '500.00' },
      ],
    },
    undefined,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-02-05',
      description: 'Owner draw',
      lines: [
        { accountId: ownerDraws.id, debit: '200.00' },
        { accountId: cash.id, credit: '200.00' },
      ],
    },
    undefined,
    admin
  );

  const summary = ledger.getSummary();
  const ppeAfter = summary.accounts.find((a) => a.id === ppe.id);
  const accumAfter = summary.accounts.find((a) => a.id === accumDepr.id);
  assert.equal(accumAfter.balanceCents, 100000); // $1,000 credit-normal
  assert.equal(accumAfter.categorySignedBalanceCents, -100000); // reduces Assets
  assert.equal(ppeAfter.rollupBalanceCents, 900000); // Net PP&E = $10,000 - $1,000 = $9,000

  // Cash: 12000 - 10000 + 450 - 200 = 2250; Net PP&E: 9000 -> Total Assets = 11250
  assert.equal(summary.totals.assetsCents, 1125000);
  // Equity: 12000 - 200 draw = 11800; Net Income: (500 - 50) - 1000 = -550 -> 11800 - 550 = 11250
  assert.equal(summary.totals.equityCents, 1180000);
  assert.equal(summary.totals.incomeCents, 45000);
  assert.equal(summary.totals.expensesCents, 100000);
  assert.equal(summary.totals.netIncomeCents, -55000);
  assert.equal(summary.totals.isTrialBalanceBalanced, true);
  assert.equal(summary.totals.isAccountingEquationBalanced, true);

  // 3. Soft-Archiving rules
  // Cannot archive parent while children are active
  assert.throws(
    () => ledger.updateAccount(ppe.id, { isActive: false }),
    (err) => err instanceof LedgerError && err.status === 409
  );
  // Can archive a used account (unlike delete)
  const archivedDepr = ledger.updateAccount(deprExp.id, { isActive: false });
  assert.equal(archivedDepr.isActive, false);
  // Posting to archived account is blocked
  assert.throws(
    () =>
      ledger.createJournalEntry(
        {
          entryDate: '2026-02-28',
          description: 'Blocked posting',
          lines: [
            { accountId: deprExp.id, debit: '100.00' },
            { accountId: accumDepr.id, credit: '100.00' },
          ],
        },
        undefined,
        admin
      ),
    (err) => err instanceof LedgerError && err.status === 400
  );
  // Restoring re-enables posting
  const restoredDepr = ledger.updateAccount(deprExp.id, { isActive: true });
  assert.equal(restoredDepr.isActive, true);

  // 4. Cost Centers / Tags (departments)
  const deptHome = ledger.createDepartment({ code: 'HOME', name: 'Household', description: 'Home costs' });
  assert.equal(deptHome.isActive, true);
  assert.equal(deptHome.usageCount, 0);

  const taggedEntry = ledger.createItemizedExpense(
    {
      entryDate: '2026-02-10',
      merchant: 'Woolworths',
      description: 'Tagged groceries',
      paidFromAccountId: cash.id,
      departmentId: deptHome.id,
      items: [
        { itemName: 'Milk', accountId: ledger.listAccounts().find((a) => a.code === '5000').id, quantity: 1, unitPrice: '4.00' },
      ],
    },
    undefined,
    admin
  );
  const expLine = taggedEntry.lines.find((l) => l.debitCents > 0);
  assert.equal(expLine.departmentId, deptHome.id);
  assert.equal(expLine.departmentName, 'Household');

  // Reversal preserves department_id
  const { reversalEntry } = ledger.voidJournalEntry(taggedEntry.id, { reason: 'Test void' }, undefined, admin);
  const revLine = reversalEntry.lines.find((l) => l.creditCents > 0);
  assert.equal(revLine.departmentId, deptHome.id);

  // Used tag cannot be deleted, but can be archived and then blocks new postings
  assert.throws(
    () => ledger.deleteDepartment(deptHome.id),
    (err) => err instanceof LedgerError && err.status === 409
  );
  const archivedDept = ledger.updateDepartment(deptHome.id, { isActive: false });
  assert.equal(archivedDept.isActive, false);
  assert.throws(
    () =>
      ledger.createJournalEntry(
        {
          entryDate: '2026-02-12',
          description: 'Blocked archived tag',
          lines: [
            { accountId: deprExp.id, debit: '10.00', departmentId: deptHome.id },
            { accountId: cash.id, credit: '10.00' },
          ],
        },
        undefined,
        admin
      ),
    (err) => err instanceof LedgerError && err.status === 400
  );

  // Unused tag can be deleted cleanly
  const unusedDept = ledger.createDepartment({ name: 'Temp Project' });
  const deletedDept = ledger.deleteDepartment(unusedDept.id);
  assert.equal(deletedDept.deletedId, unusedDept.id);

});

test('Phase 2 financial statements (Balance Sheet, Income Statement, Indirect Cash Flow, Equity, As-Of Trial Balance) satisfy all GAAP invariants', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  const ledger = createLedger(db);
  const reports = createReports(db, ledger);
  const auth = createAuth(db);
  const admin = auth.listUsers()[0];

  const initial = ledger.listAccounts();
  const cash = initial.find((a) => a.code === '1000');
  const ap = initial.find((a) => a.code === '2100');
  const equity = initial.find((a) => a.code === '3000');
  const sales = initial.find((a) => a.code === '4000');
  const genExp = initial.find((a) => a.code === '5000');

  // Create classified accounts spanning every Balance Sheet, Income Statement & Cash Flow bucket
  const ar = ledger.createAccount({ code: '1150', name: 'Accounts Receivable', type: 'asset', subtype: 'current_asset' });
  const equipment = ledger.createAccount({ code: '1510', name: 'Equipment', type: 'asset', subtype: 'ppe' });
  const accumDepr = ledger.createAccount({
    code: '1590',
    name: 'Accumulated Depreciation',
    type: 'asset',
    subtype: 'ppe',
    isContra: true,
  });
  const shortLoan = ledger.createAccount({
    code: '2200',
    name: 'Short-Term Loan Payable',
    type: 'liability',
    subtype: 'short_term_debt',
  });
  const ownerDraws = ledger.createAccount({
    code: '3100',
    name: 'Owner Draws',
    type: 'equity',
    subtype: 'dividends_draws',
  });
  const salesDiscounts = ledger.createAccount({
    code: '4050',
    name: 'Sales Discounts',
    type: 'income',
    subtype: 'operating_revenue',
    isContra: true,
  });
  const interestInc = ledger.createAccount({
    code: '4900',
    name: 'Interest Income',
    type: 'income',
    subtype: 'non_operating_revenue',
  });
  const cogs = ledger.createAccount({ code: '5050', name: 'Cost of Goods Sold', type: 'expense', subtype: 'cogs' });
  const deprExp = ledger.createAccount({
    code: '5900',
    name: 'Depreciation Expense',
    type: 'expense',
    subtype: 'operating_expense',
    isNonCash: true,
  });
  const interestExp = ledger.createAccount({
    code: '5950',
    name: 'Interest Expense',
    type: 'expense',
    subtype: 'non_operating_expense',
  });

  const deptOps = ledger.createDepartment({ code: 'OPS', name: 'Operations' });

  // Jan 2026: Capital, Equipment, Short-Term Loan, Non-Cash Equipment-for-Equity Exchange, and Operations
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-01',
      description: 'Owner capital contribution',
      lines: [
        { accountId: cash.id, debit: '12000.00' },
        { accountId: equity.id, credit: '12000.00' },
      ],
    },
    undefined,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-02',
      description: 'Buy equipment for cash',
      lines: [
        { accountId: equipment.id, debit: '10000.00' },
        { accountId: cash.id, credit: '10000.00' },
      ],
    },
    undefined,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-05',
      description: 'Short-term bank loan',
      lines: [
        { accountId: cash.id, debit: '2000.00' },
        { accountId: shortLoan.id, credit: '2000.00' },
      ],
    },
    undefined,
    admin
  );
  // Pure non-cash Investing <-> Financing exchange (disclosed in Supplemental, excluded from CFI/CFF)
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-06',
      description: 'Acquire equipment by issuing equity',
      lines: [
        { accountId: equipment.id, debit: '3000.00' },
        { accountId: equity.id, credit: '3000.00' },
      ],
    },
    undefined,
    admin
  );
  // Credit sale $1,000 + Cash sale $500 less $50 discount = $450 + COGS $300 paid cash
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-10',
      description: 'Credit service sale',
      lines: [
        { accountId: ar.id, debit: '1000.00' },
        { accountId: sales.id, credit: '1000.00', departmentId: deptOps.id },
      ],
    },
    undefined,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-15',
      description: 'Cash sale with discount',
      lines: [
        { accountId: cash.id, debit: '450.00' },
        { accountId: salesDiscounts.id, debit: '50.00' },
        { accountId: sales.id, credit: '500.00' },
      ],
    },
    undefined,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-16',
      description: 'Inventory COGS paid cash',
      lines: [
        { accountId: cogs.id, debit: '300.00', departmentId: deptOps.id },
        { accountId: cash.id, credit: '300.00' },
      ],
    },
    undefined,
    admin
  );
  // Unpaid vendor bill $200, Interest Income $40, Interest Expense $60 (cash), Depreciation $1,000, Owner Draw $200
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-20',
      description: 'Unpaid utility bill',
      lines: [
        { accountId: genExp.id, debit: '200.00' },
        { accountId: ap.id, credit: '200.00' },
      ],
    },
    undefined,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-25',
      description: 'Bank interest earned',
      lines: [
        { accountId: cash.id, debit: '40.00' },
        { accountId: interestInc.id, credit: '40.00' },
      ],
    },
    undefined,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-26',
      description: 'Loan interest paid',
      lines: [
        { accountId: interestExp.id, debit: '60.00' },
        { accountId: cash.id, credit: '60.00' },
      ],
    },
    undefined,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-31',
      description: 'Monthly depreciation',
      lines: [
        { accountId: deprExp.id, debit: '1000.00' },
        { accountId: accumDepr.id, credit: '1000.00' },
      ],
    },
    undefined,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-31',
      description: 'Owner draw',
      lines: [
        { accountId: ownerDraws.id, debit: '200.00' },
        { accountId: cash.id, credit: '200.00' },
      ],
    },
    undefined,
    admin
  );

  // 1. Classified Balance Sheet (Interim, before year-end close) + Comparative vs Jan 5
  const bs = reports.getBalanceSheet(undefined, { asOf: '2026-01-31', compareAsOf: '2026-01-05' });
  assert.equal(bs.totals.isBalanced, true);
  // Cash: 12000 - 10000 + 2000 + 450 - 300 + 40 - 60 - 200 = 3930; AR = 1000 -> Current Assets = 4930
  assert.equal(bs.totals.currentAssetsCents, 493000);
  // Net PP&E: 10000 + 3000 - 1000 = 12000
  assert.equal(bs.sections.ppe.totalCents, 1200000);
  assert.equal(bs.totals.totalAssetsCents, 1693000);
  // Current Liabilities: Short-Term Loan 2000 + AP 200 = 2200
  assert.equal(bs.totals.currentLiabilitiesCents, 220000);
  // Working Capital = 4930 - 2200 = 2730
  assert.equal(bs.totals.workingCapitalCents, 273000);
  assert.equal(bs.totals.totalLiabilitiesAndEquityCents, bs.totals.totalAssetsCents);
  assert.ok(bs.compareTotals !== null);
  assert.equal(bs.compareTotals.totalAssetsCents, 1400000);

  // 2. Income Statement: Multi-Step vs Single-Step + Tag filter
  const isMulti = reports.getIncomeStatement(undefined, {
    startDate: '2026-01-01',
    endDate: '2026-01-31',
    format: 'multi',
  });
  const isSingle = reports.getIncomeStatement(undefined, {
    startDate: '2026-01-01',
    endDate: '2026-01-31',
    format: 'single',
  });
  // Net Operating Revenue = 1000 + 500 - 50 = 1450; COGS = 300 -> Gross Profit = 1150
  assert.equal(isMulti.totals.totalOperatingRevenueCents, 145000);
  assert.equal(isMulti.totals.totalCogsCents, 30000);
  assert.equal(isMulti.totals.grossProfitCents, 115000);
  // Operating Expenses = 200 + 1000 = 1200 -> Operating Income = -50
  assert.equal(isMulti.totals.operatingIncomeCents, -5000);
  // Non-op +40 - 60 = -20 -> Net Income = -70
  assert.equal(isMulti.totals.netIncomeCents, -7000);
  assert.equal(isSingle.totals.netIncomeCents, isMulti.totals.netIncomeCents);

  // Tag filter (Operations): Sales $1,000 - COGS $300 = $700
  const isOps = reports.getIncomeStatement(undefined, {
    startDate: '2026-01-01',
    endDate: '2026-01-31',
    departmentId: deptOps.id,
  });
  assert.equal(isOps.totals.netIncomeCents, 70000);

  // 3. Indirect Cash Flow Statement
  const cf = reports.getCashFlowStatement(undefined, {
    startDate: '2026-01-01',
    endDate: '2026-01-31',
  });
  assert.equal(cf.reconciliation.isReconciled, true);
  assert.equal(cf.reconciliation.beginningCashCents, 0);
  assert.equal(cf.reconciliation.endingCashCents, 393000);
  // Operating: NI (-70) + Depr (+1000) - ΔAR (-1000) + ΔAP (+200) = +130
  assert.equal(cf.operating.totalCents, 13000);
  // Investing: Cash equipment purchase (-10000); non-cash $3,000 exchange excluded!
  assert.equal(cf.investing.totalCents, -1000000);
  // Financing: Cash owner capital (+12000) + Short-term loan (+2000) - Owner draw (-200) = +13800
  assert.equal(cf.financing.totalCents, 1380000);
  assert.equal(cf.operating.totalCents + cf.investing.totalCents + cf.financing.totalCents, 393000);
  // Supplemental disclosures
  assert.equal(cf.supplemental.cashPaidForInterestCents, 6000);
  assert.equal(cf.supplemental.nonCashInvestingFinancing.length, 1);
  assert.equal(cf.supplemental.nonCashInvestingFinancing[0].amountCents, 300000);

  // 4. Statement of Equity matches Balance Sheet Total Equity
  const eq = reports.getEquityStatement(undefined, {
    startDate: '2026-01-01',
    endDate: '2026-01-31',
  });
  assert.equal(eq.totals.beginningEquityCents, 0);
  assert.equal(eq.totals.netIncomeCents, -7000);
  // Ending Equity: 12000 + 3000 - 200 draw - 70 net loss = 14730
  assert.equal(eq.totals.endingEquityCents, bs.totals.totalEquityCents);
  assert.equal(eq.totals.endingEquityCents, 1473000);

  // 5. As-Of Trial Balance: Adjusted vs Post-Closing after Year-End Close
  ledger.closeFiscalYear(undefined, { periodEnd: '2026-12-31', description: 'Close FY 2026' }, admin);
  const tbPost = reports.getTrialBalance(undefined, { asOf: '2026-12-31', mode: 'post_closing' });
  const tbAdj = reports.getTrialBalance(undefined, { asOf: '2026-12-31', mode: 'adjusted' });
  assert.equal(tbPost.totals.isBalanced, true);
  assert.equal(tbAdj.totals.isBalanced, true);
  // Post-closing: temporary Sales account has net 0 balance
  const postSales = tbPost.rows.find((r) => r.accountId === sales.id);
  assert.equal(postSales ? postSales.netCreditCents : 0, 0);
  // Income Statement for 2026 still shows exact -$70 Net Income even after closing entry!
  const isAfterClose = reports.getIncomeStatement(undefined, {
    startDate: '2026-01-01',
    endDate: '2026-12-31',
  });
  assert.equal(isAfterClose.totals.netIncomeCents, -7000);
  // Balance Sheet post-close stays balanced with zero unclosed net income
  const bsPostClose = reports.getBalanceSheet(undefined, { asOf: '2026-12-31' });
  assert.equal(bsPostClose.totals.isBalanced, true);
  assert.equal(bsPostClose.totals.totalEquityCents, 1473000);

});

test('Phase 3 bank & credit card reconciliation, CSV/OFX import, bank-fee adjustments, void protection, and reopen work end-to-end', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  const ledger = createLedger(db);
  const rec = createReconciliation(db, ledger);
  const auth = createAuth(db);
  const admin = auth.listUsers()[0];

  const initial = ledger.listAccounts();
  const checking = initial.find((a) => a.code === '1100');
  const card = initial.find((a) => a.code === '2000');
  const equity = initial.find((a) => a.code === '3000');
  const sales = initial.find((a) => a.code === '4000');
  const expense = initial.find((a) => a.code === '5000');
  const bankFees = ledger.createAccount({ code: '5400', name: 'Bank Fees Expense', type: 'expense' });

  // Checking transactions for Nov 2026:
  // 1) Deposit $1,000 (cleared on bank stmt)
  const dep1 = ledger.createJournalEntry(
    {
      entryDate: '2026-11-01',
      description: 'Client payment',
      lines: [
        { accountId: checking.id, debit: '1000.00' },
        { accountId: sales.id, credit: '1000.00' },
      ],
    },
    undefined,
    admin
  );
  // 2) Check #101 $250 (cleared on bank stmt)
  ledger.createJournalEntry(
    {
      entryDate: '2026-11-10',
      description: 'Check #101 Supplies',
      lines: [
        { accountId: expense.id, debit: '250.00' },
        { accountId: checking.id, credit: '250.00' },
      ],
    },
    undefined,
    admin
  );
  // 3) Check #102 $120 (outstanding check - NOT yet on bank stmt)
  ledger.createJournalEntry(
    {
      entryDate: '2026-11-28',
      description: 'Check #102 Vendor',
      lines: [
        { accountId: expense.id, debit: '120.00' },
        { accountId: checking.id, credit: '120.00' },
      ],
    },
    undefined,
    admin
  );
  // 4) Deposit in transit $300 (NOT yet on bank stmt)
  ledger.createJournalEntry(
    {
      entryDate: '2026-11-30',
      description: 'Late month deposit',
      lines: [
        { accountId: checking.id, debit: '300.00' },
        { accountId: sales.id, credit: '300.00' },
      ],
    },
    undefined,
    admin
  );

  // Bank statement shows ending balance $716.00 ($1,000 - $250 - $34 bank fee not yet in GL)
  const started = rec.startOrUpdateReconciliation(
    {
      accountId: checking.id,
      statementDate: '2026-11-30',
      statementEndingBalance: '716.00',
      notes: 'Nov 2026 checking statement',
    },
    undefined,
    admin
  );
  assert.equal(started.summary.beginningBalanceCents, 0);
  assert.equal(started.summary.differenceCents, 71600);
  assert.equal(started.lines.length, 4);

  // Cannot finish while difference != 0
  assert.throws(
    () => rec.completeReconciliation(started.reconciliation.id, undefined, admin),
    (err) => err instanceof LedgerError && err.status === 400
  );

  // Import CSV bank statement: 2 match GL lines (auto-cleared), 1 unmatched ($34 bank fee)
  const csvContent = [
    'Date,Description,Amount',
    '02/11/2026,CLIENT PAYMENT,1000.00',
    '11/11/2026,CHECK 101,-250.00',
    '30/11/2026,MONTHLY BANK FEE,-34.00',
  ].join('\n');

  const imported = rec.importAndMatchStatement(
    started.reconciliation.id,
    { content: csvContent, dateFormat: 'DMY', autoClear: true },
    undefined,
    admin
  );
  assert.equal(imported.format, 'csv');
  assert.equal(imported.totalImported, 3);
  assert.equal(imported.matchedCount, 2);
  assert.equal(imported.unmatchedCount, 1);
  assert.equal(imported.unmatched[0].amountCents, -3400);
  assert.equal(imported.workspace.summary.clearedBalanceCents, 75000); // 1000 - 250
  assert.equal(imported.workspace.summary.differenceCents, -3400); // 716 - 750 = -34

  // Post missing $34 bank service charge -> auto-clears and brings difference to $0.00!
  const adj = rec.postReconciliationAdjustment(
    started.reconciliation.id,
    {
      entryDate: '2026-11-30',
      direction: 'decrease',
      amount: '34.00',
      offsetAccountId: bankFees.id,
      description: 'Monthly bank fee',
    },
    undefined,
    admin
  );
  assert.equal(adj.workspace.summary.differenceCents, 0);
  assert.equal(adj.workspace.summary.isReadyToFinish, true);
  assert.equal(adj.workspace.summary.depositsInTransitCents, 30000);
  assert.equal(adj.workspace.summary.outstandingPaymentsCents, 12000);
  // Adjusted Bank Balance ($716 + $300 - $120 = $896) === Book Balance as of Nov 30 ($896)!
  assert.equal(adj.workspace.summary.adjustedBankBalanceCents, 89600);
  assert.equal(adj.workspace.summary.bookBalanceAsOfStatementCents, 89600);

  // Finish reconciliation
  const finished = rec.completeReconciliation(started.reconciliation.id, undefined, admin);
  assert.equal(finished.reconciliation.status, 'completed');
  assert.equal(finished.summary.clearedCount, 3);

  // Reconciled entry is protected against voiding (409)
  assert.throws(
    () => ledger.voidJournalEntry(dep1.id, { reason: 'Try void reconciled' }, undefined, admin),
    (err) => err instanceof LedgerError && err.status === 409
  );

  // Account ledger reports isReconciled flags accurately
  const accReg = ledger.getAccountLedger(checking.id);
  const reconciledCount = accReg.entries.filter((e) => e.isReconciled).length;
  assert.equal(reconciledCount, 3);

  // Next month reconciliation starts with beginningBalanceCents === 71600
  const listAfter = rec.listReconciliations(checking.id);
  assert.equal(listAfter.lastEndingBalanceCents, 71600);
  assert.equal(listAfter.history.length, 1);

  // Period lock blocks reopening (423); unlocking allows reopening (journal.void)
  ledger.setPeriodLock(undefined, { lockThroughDate: '2026-11-30' }, admin);
  assert.throws(
    () => rec.reopenReconciliation(finished.reconciliation.id, undefined, admin),
    (err) => err instanceof LedgerError && err.status === 423
  );
  ledger.setPeriodLock(undefined, { lockThroughDate: '' }, admin);
  const reopened = rec.reopenReconciliation(finished.reconciliation.id, undefined, admin);
  assert.equal(reopened.reconciliation.status, 'in_progress');

  // OFX statement parser + Credit Card (credit-normal) reconciliation
  const ofxSample = `
    <OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>
      <STMTTRN><DTPOSTED>20261115120000<TRNAMT>-85.50<FITID>CC1<NAME>WOOLWORTHS</STMTTRN>
      <STMTTRN><DTPOSTED>20261120120000<TRNAMT>50.00<FITID>CC2<NAME>CARD PAYMENT</STMTTRN>
    </BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>
  `;
  const parsedOfx = parseBankStatement(ofxSample, { invertSign: true });
  assert.equal(parsedOfx.format, 'ofx');
  assert.equal(parsedOfx.transactions.length, 2);
  assert.equal(parsedOfx.transactions[0].amountCents, 8550); // charge increases credit card liability
  assert.equal(parsedOfx.transactions[1].amountCents, -5000); // payment reduces liability

  ledger.createJournalEntry(
    {
      entryDate: '2026-11-15',
      description: 'Woolworths groceries',
      lines: [
        { accountId: expense.id, debit: '85.50' },
        { accountId: card.id, credit: '85.50' },
      ],
    },
    undefined,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-11-20',
      description: 'Credit card payment',
      lines: [
        { accountId: card.id, debit: '50.00' },
        { accountId: equity.id, credit: '50.00' },
      ],
    },
    undefined,
    admin
  );

  const ccStart = rec.startOrUpdateReconciliation(
    { accountId: card.id, statementDate: '2026-11-30', statementEndingBalance: '35.50' },
    undefined,
    admin
  );
  const ccImp = rec.importAndMatchStatement(
    ccStart.reconciliation.id,
    { content: ofxSample, autoClear: true },
    undefined,
    admin
  );
  assert.equal(ccImp.matchedCount, 2);
  assert.equal(ccImp.workspace.summary.differenceCents, 0);
  const ccDone = rec.completeReconciliation(ccStart.reconciliation.id, undefined, admin);
  assert.equal(ccDone.reconciliation.status, 'completed');

});

test('Phase 4 budgeting, hierarchical sub-account roll-ups, variance analysis, and copy-from-prior-year work end-to-end', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  const ledger = createLedger(db);
  const budgets = createBudgets(db, ledger);
  const auth = createAuth(db);
  const admin = auth.listUsers()[0];
  const viewer = auth.createUser({
    username: 'budget_viewer',
    givenName: 'View',
    familyName: 'Only',
    password: 'Ledger-Pass-91!',
    role: 'viewer',
  });

  const initial = ledger.listAccounts();
  const cash = initial.find((a) => a.code === '1000');
  const sales = initial.find((a) => a.code === '4000');

  const groceries = ledger.createAccount({ code: '5100', name: 'Groceries', type: 'expense' });
  const fruitVeg = ledger.createAccount({
    code: '5101',
    name: 'Fruit & Veg',
    type: 'expense',
    parentAccountId: groceries.id,
  });
  const sweets = ledger.createAccount({
    code: '5102',
    name: 'Sweets',
    type: 'expense',
    parentAccountId: groceries.id,
  });

  // Viewer cannot create budgets (403)
  assert.throws(
    () => budgets.createBudget({ name: 'Blocked', fiscalYear: 2026 }, undefined, viewer),
    (err) => err instanceof LedgerError && err.status === 403
  );

  // Create 2026 budget and set January targets
  const created = budgets.createBudget(
    { name: '2026 Household Budget', fiscalYear: 2026, notes: 'Diet & grocery targets' },
    undefined,
    admin
  );
  budgets.updateBudget(
    created.budget.id,
    {
      lines: [
        { accountId: sales.id, periodMonth: 1, amount: '3000.00' },
        { accountId: fruitVeg.id, periodMonth: 1, amount: '200.00' },
        { accountId: sweets.id, periodMonth: 1, amount: '50.00' },
      ],
    },
    undefined,
    admin
  );

  // Post actual January 2026 transactions
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-10',
      description: 'January salary / sales',
      lines: [
        { accountId: cash.id, debit: '3200.00' },
        { accountId: sales.id, credit: '3200.00' },
      ],
    },
    undefined,
    admin
  );
  ledger.createItemizedExpense(
    {
      entryDate: '2026-01-15',
      merchant: 'Woolworths',
      description: 'Grocery shop',
      paidFromAccountId: cash.id,
      items: [
        { itemName: 'Fresh Produce', accountId: fruitVeg.id, quantity: 1, unitPrice: '180.00' },
        { itemName: 'Chocolate & Biscuits', accountId: sweets.id, quantity: 1, unitPrice: '75.00' },
      ],
    },
    undefined,
    admin
  );

  // Run Budget vs. Actual variance for Jan 2026
  const report = budgets.getBudgetVariance(undefined, {
    budgetId: created.budget.id,
    startDate: '2026-01-01',
    endDate: '2026-01-31',
  });
  assert.deepEqual(report.monthsIncluded, [1]);

  // Income: Actual $3,200 vs Budget $3,000 -> +$200 Favorable
  assert.equal(report.totals.actualRevenueCents, 320000);
  assert.equal(report.totals.budgetRevenueCents, 300000);
  assert.equal(report.totals.revenueVarianceCents, 20000);

  // Groceries parent rolls up children ($255 actual vs $250 budget -> -$5 Unfavorable), with NO double-counting in grand totals!
  const grocRow = report.expenseRows.find((r) => r.accountId === groceries.id);
  const fvRow = report.expenseRows.find((r) => r.accountId === fruitVeg.id);
  const swRow = report.expenseRows.find((r) => r.accountId === sweets.id);
  assert.equal(grocRow.budgetCents, 25000);
  assert.equal(grocRow.actualCents, 25500);
  assert.equal(grocRow.varianceCents, -500);
  assert.equal(grocRow.isFavorable, false);

  assert.equal(fvRow.varianceCents, 2000); // $20 under budget (favorable)
  assert.equal(fvRow.isFavorable, true);
  assert.equal(fvRow.utilizationPercent, 90);

  assert.equal(swRow.varianceCents, -2500); // $25 over budget (unfavorable)
  assert.equal(swRow.isFavorable, false);
  assert.equal(swRow.utilizationPercent, 150);

  assert.equal(report.totals.budgetExpenseCents, 25000);
  assert.equal(report.totals.actualExpenseCents, 25500);
  assert.equal(report.totals.expenseVarianceCents, -500);
  assert.equal(report.totals.netIncomeVarianceCents, 19500);

  // Seed 2027 budget from 2026 actuals
  const seeded = budgets.createBudget(
    { name: '2027 Budget', fiscalYear: 2027, copyFromYear: 2026 },
    undefined,
    admin
  );
  const seededSales = seeded.rows.find((r) => r.accountId === sales.id);
  const seededFv = seeded.rows.find((r) => r.accountId === fruitVeg.id);
  const seededSw = seeded.rows.find((r) => r.accountId === sweets.id);
  assert.equal(seededSales.months[1], 320000);
  assert.equal(seededFv.months[1], 18000);
  assert.equal(seededSw.months[1], 7500);

  // Delete budget cleanly
  const deleted = budgets.deleteBudget(seeded.budget.id, undefined, admin);
  assert.equal(deleted.deletedId, seeded.budget.id);
  assert.equal(budgets.listBudgets().length, 1);

});

test('Phase 5 adjusting entry guardrails, auto-reversing accruals, and fixed/formula recurring templates work end-to-end', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  const ledger = createLedger(db);
  const reports = createReports(db, ledger);
  const recurring = createRecurring(db, ledger);
  const auth = createAuth(db);
  const admin = auth.listUsers()[0];

  const initial = ledger.listAccounts();
  const cash = initial.find((a) => a.code === '1000');
  const ap = initial.find((a) => a.code === '2100');
  const sales = initial.find((a) => a.code === '4000');
  const genExp = initial.find((a) => a.code === '5000');

  const accruedLiab = ledger.createAccount({ code: '2150', name: 'Accrued Liabilities', type: 'liability', subtype: 'current_liability' });
  const repairsExp = ledger.createAccount({ code: '5300', name: 'Repairs Expense', type: 'expense' });
  const rentExp = ledger.createAccount({ code: '5310', name: 'Rent Expense', type: 'expense' });
  const badDebtExp = ledger.createAccount({ code: '5320', name: 'Bad Debts Expense', type: 'expense' });
  const allowance = ledger.createAccount({
    code: '1155',
    name: 'Allowance for Doubtful Accounts',
    type: 'asset',
    subtype: 'current_asset',
    isContra: true,
  });

  // 1. Adjusting Entry Guardrails (Section 12)
  // Reject Cash account in an adjusting entry
  assert.throws(
    () =>
      ledger.createJournalEntry(
        {
          entryDate: '2026-12-31',
          description: 'Invalid cash adjusting entry',
          entryType: 'adjusting',
          lines: [
            { accountId: repairsExp.id, debit: '100.00' },
            { accountId: cash.id, credit: '100.00' },
          ],
        },
        undefined,
        admin
      ),
    (err) => err instanceof LedgerError && err.status === 400
  );

  // Reject BS-only adjusting entry (must touch >= 1 BS AND >= 1 IS)
  assert.throws(
    () =>
      ledger.createJournalEntry(
        {
          entryDate: '2026-12-31',
          description: 'Invalid BS-only adjusting entry',
          entryType: 'adjusting',
          lines: [
            { accountId: accruedLiab.id, debit: '100.00' },
            { accountId: ap.id, credit: '100.00' },
          ],
        },
        undefined,
        admin
      ),
    (err) => err instanceof LedgerError && err.status === 400
  );

  // 2. Section 13 Auto-Reversing Accrual Worked Example (Dec 31 $6,000 Repairs accrual -> Jan 1 auto-reverse -> Jan 5 bill)
  const accrual = ledger.createJournalEntry(
    {
      entryDate: '2026-12-31',
      description: 'Accrue December repairs',
      entryType: 'adjusting',
      adjustingCategory: 'accrued_expense',
      autoReverse: true,
      lines: [
        { accountId: repairsExp.id, debit: '6000.00' },
        { accountId: accruedLiab.id, credit: '6000.00' },
      ],
    },
    undefined,
    admin
  );
  assert.equal(accrual.entryType, 'adjusting');
  assert.equal(accrual.autoReverse, true);
  assert.equal(accrual.reverseDate.slice(0, 10), '2027-01-01');

  // Unadjusted vs Adjusted Trial Balance distinguishes adjusting entries!
  const tbUnadj = reports.getTrialBalance(undefined, { asOf: '2026-12-31', mode: 'unadjusted' });
  const tbAdj = reports.getTrialBalance(undefined, { asOf: '2026-12-31', mode: 'adjusted' });
  assert.equal(tbUnadj.rows.find((r) => r.accountId === repairsExp.id), undefined);
  assert.equal(tbAdj.rows.find((r) => r.accountId === repairsExp.id).netDebitCents, 600000);

  // Year-end close 2026, then post due auto-reversals on 2027-01-01
  ledger.closeFiscalYear(undefined, { periodEnd: '2026-12-31', description: 'Close FY 2026' }, admin);
  const revRun1 = recurring.postDueAutoReversals(undefined, { asOf: '2027-01-01' }, admin);
  assert.equal(revRun1.postedCount, 1);
  // Idempotent on second run
  const revRun2 = recurring.postDueAutoReversals(undefined, { asOf: '2027-01-01' }, admin);
  assert.equal(revRun2.postedCount, 0);

  // Routine Jan 5 vendor invoice for $6,000 -> Jan 2027 Repairs Expense nets to $0.00!
  ledger.createJournalEntry(
    {
      entryDate: '2027-01-05',
      description: 'Repairs vendor invoice',
      lines: [
        { accountId: repairsExp.id, debit: '6000.00' },
        { accountId: ap.id, credit: '6000.00' },
      ],
    },
    undefined,
    admin
  );
  const isJan2027 = reports.getIncomeStatement(undefined, {
    startDate: '2027-01-01',
    endDate: '2027-01-31',
  });
  assert.equal(isJan2027.totals.totalExpenseCents, 0);

  // 3. Fixed Recurring Template (JE10 Monthly Rent $2,000) & Idempotency
  const rentTpl = recurring.createTemplate(
    {
      code: 'JE10',
      name: 'Monthly Rent',
      templateKind: 'fixed',
      entryType: 'standard',
      frequency: 'monthly',
      startDate: '2027-01-01',
      lines: [
        { accountId: rentExp.id, debit: '2000.00', credit: '0' },
        { accountId: cash.id, debit: '0', credit: '2000.00' },
      ],
    },
    undefined,
    admin
  );
  const runFixed1 = recurring.postDueTemplates(undefined, { asOf: '2027-02-05' }, admin);
  assert.equal(runFixed1.postedCount, 2); // Jan 1 and Feb 1
  const runFixed2 = recurring.postDueTemplates(undefined, { asOf: '2027-02-05' }, admin);
  assert.equal(runFixed2.postedCount, 0); // Idempotent!
  const rentAfter = recurring.listTemplates().find((t) => t.id === rentTpl.id);
  assert.equal(rentAfter.nextRunDate.slice(0, 10), '2027-03-01');
  assert.equal(rentAfter.runCount, 2);

  // 4. Formula Recurring Template (JE03 Bad Debts = 0.2% of Monthly Sales)
  ledger.createJournalEntry(
    {
      entryDate: '2027-01-15',
      description: 'January credit sales',
      lines: [
        { accountId: cash.id, debit: '100000.00' },
        { accountId: sales.id, credit: '100000.00' },
      ],
    },
    undefined,
    admin
  );
  const badDebtTpl = recurring.createTemplate(
    {
      code: 'JE03',
      name: 'Monthly Bad Debt Estimate',
      templateKind: 'formula',
      entryType: 'adjusting',
      adjustingCategory: 'other',
      frequency: 'monthly',
      startDate: '2027-01-31',
      formula: {
        sourceAccountId: sales.id,
        rate: 0.002,
        debitAccountId: badDebtExp.id,
        creditAccountId: allowance.id,
      },
    },
    undefined,
    admin
  );
  const runFormula = recurring.postDueTemplates(
    undefined,
    { asOf: '2027-01-31', templateIds: [badDebtTpl.id] },
    admin
  );
  assert.equal(runFormula.postedCount, 1);
  assert.equal(runFormula.posted[0].amountCents, 20000); // 0.2% of $100,000 = $200.00

});

test('Phase 6 monthly fiscal periods (OPEN/SOFT_CLOSED/CLOSED), closing checklist dependencies, and upgraded year-end close work end-to-end', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  const ledger = createLedger(db);
  const auth = createAuth(db);
  const periods = createPeriods(db, ledger);
  const admin = auth.listUsers().find((u) => u.role === 'admin');
  const clerk = auth.createUser({
    username: 'p6clerk',
    givenName: 'Sam',
    familyName: 'Clerk',
    password: 'Ledger-Pass-91!',
    role: 'clerk',
  });

  // Set calendar fiscal year 2026 (Jan 1 – Dec 31, 2026)
  const active = ledger.getLedger();
  db.prepare(
    "UPDATE ledgers SET fiscal_year_start = '2026-01-01T00:00:00.000Z', fiscal_year_end = '2026-12-31T00:00:00.000Z', fiscal_year_start_month = 1 WHERE id = ?"
  ).run(active.id);

  // 1. Auto-seed 12 monthly periods and 7 default closing tasks per period
  const fy2026 = periods.listFiscalPeriods(active.id, { fiscalYear: 2026 });
  assert.equal(fy2026.periods.length, 12);
  assert.equal(fy2026.periods[0].label, 'Jan 2026');
  assert.equal(fy2026.periods[0].startDate, '2026-01-01');
  assert.equal(fy2026.periods[0].endDate, '2026-01-31');
  assert.equal(fy2026.periods[11].label, 'Dec 2026');
  assert.equal(fy2026.periods[11].endDate, '2026-12-31');
  assert.equal(fy2026.counts.open, 12);

  const janDetail = periods.getFiscalPeriod(fy2026.periods[0].id, active.id);
  assert.equal(janDetail.tasks.length, 7);
  assert.equal(janDetail.tasks[0].dueLabel, 'Close + 2');
  assert.equal(janDetail.tasks[0].dueDate, '2026-02-02');

  // 2. Checklist dependency enforcement: Task 4 depends on Task 1 (Bank Rec)
  const bankRecTask = janDetail.tasks[0];
  const adjustingTask = janDetail.tasks[3];
  assert.equal(adjustingTask.dependsOnTaskId, bankRecTask.id);
  assert.equal(adjustingTask.isBlockedByDependency, true);

  assert.throws(
    () => periods.updateClosingTask(adjustingTask.id, { status: 'completed' }, active.id, admin),
    (err) => err instanceof LedgerError && err.status === 409
  );

  // Completing prerequisite unblocks dependent task
  periods.updateClosingTask(bankRecTask.id, { status: 'completed' }, active.id, admin);
  const unlocked = periods.updateClosingTask(adjustingTask.id, { status: 'completed' }, active.id, admin);
  assert.equal(unlocked.task.status, 'completed');
  assert.equal(unlocked.period.completedTasks, 2);

  // Custom task create & delete
  const custom = periods.createClosingTask(
    janDetail.id,
    { title: 'Verify petty cash count', relativeDueDay: 1 },
    active.id,
    admin
  );
  assert.equal(custom.period.totalTasks, 8);
  const afterDel = periods.deleteClosingTask(custom.task.id, active.id, admin);
  assert.equal(afterDel.period.totalTasks, 7);

  // Accounts for posting tests
  const cash = ledger.listAccounts(active.id).find((a) => a.code === '1100');
  const sales = ledger.listAccounts(active.id).find((a) => a.code === '4000');
  const generalExp = ledger.listAccounts(active.id).find((a) => a.code === '5000');
  const accruedLiab = ledger.createAccount(
    { code: '2150', name: 'Accrued Expenses', type: 'liability', subtype: 'current_liability' },
    active.id
  );
  const ownerDraws = ledger.createAccount(
    {
      code: '3300',
      name: 'Owner Draws',
      type: 'equity',
      subtype: 'dividends_draws',
      isContra: true,
    },
    active.id
  );

  // 3. SOFT_CLOSED enforcement on Jan 2026
  periods.setPeriodStatus(janDetail.id, { status: 'soft_closed' }, active.id, admin);

  // Routine standard entry in soft_closed period is blocked (423) even for admin
  assert.throws(
    () =>
      ledger.createJournalEntry(
        {
          entryDate: '2026-01-15',
          description: 'Late routine sale',
          lines: [
            { accountId: cash.id, debit: '500.00' },
            { accountId: sales.id, credit: '500.00' },
          ],
        },
        active.id,
        admin
      ),
    (err) => err instanceof LedgerError && err.status === 423
  );

  // Adjusting entry in soft_closed period is BLOCKED for clerk (no period.lock / period.close_year)
  assert.throws(
    () =>
      ledger.createJournalEntry(
        {
          entryDate: '2026-01-31',
          description: 'Clerk accrual attempt',
          entryType: 'adjusting',
          lines: [
            { accountId: generalExp.id, debit: '100.00' },
            { accountId: accruedLiab.id, credit: '100.00' },
          ],
        },
        active.id,
        clerk
      ),
    (err) => err instanceof LedgerError && err.status === 423
  );

  // Adjusting entry in soft_closed period IS PERMITTED for admin
  const softAdj = ledger.createJournalEntry(
    {
      entryDate: '2026-01-31',
      description: 'Controller Jan accrual',
      entryType: 'adjusting',
      adjustingCategory: 'accrued_expense',
      lines: [
        { accountId: generalExp.id, debit: '100.00' },
        { accountId: accruedLiab.id, credit: '100.00' },
      ],
    },
    active.id,
    admin
  );
  assert.equal(softAdj.entryType, 'adjusting');

  // 4. CLOSED enforcement on Jan 2026 blocks BOTH standard and adjusting entries (423)
  periods.setPeriodStatus(janDetail.id, { status: 'closed' }, active.id, admin);
  assert.throws(
    () =>
      ledger.createJournalEntry(
        {
          entryDate: '2026-01-31',
          description: 'Adjusting in closed period',
          entryType: 'adjusting',
          lines: [
            { accountId: generalExp.id, debit: '50.00' },
            { accountId: accruedLiab.id, credit: '50.00' },
          ],
        },
        active.id,
        admin
      ),
    (err) => err instanceof LedgerError && err.status === 423
  );

  // 5. Upgraded Year-End Close: closes Income, Expense, AND dividends_draws into Retained Earnings + closes all 12 periods
  // Post Feb 2026 revenue ($10,000), expense ($3,900 + $100 Jan accrual = $4,000), and Owner Draws ($1,500)
  ledger.createJournalEntry(
    {
      entryDate: '2026-02-10',
      description: 'Consulting revenue',
      lines: [
        { accountId: cash.id, debit: '10000.00' },
        { accountId: sales.id, credit: '10000.00' },
      ],
    },
    active.id,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-02-12',
      description: 'Operating expenses',
      lines: [
        { accountId: generalExp.id, debit: '3900.00' },
        { accountId: cash.id, credit: '3900.00' },
      ],
    },
    active.id,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-02-20',
      description: 'Owner cash draw',
      lines: [
        { accountId: ownerDraws.id, debit: '1500.00' },
        { accountId: cash.id, credit: '1500.00' },
      ],
    },
    active.id,
    admin
  );

  const preview = ledger.previewYearEndClose(active.id);
  assert.equal(preview.netIncomeCents, 600000); // $10,000 - $4,000
  assert.equal(preview.totalDividendsDrawsCents, 150000); // $1,500
  assert.equal(preview.retainedEarningsTransferCents, 450000); // $6,000 - $1,500 = $4,500

  ledger.closeFiscalYear(active.id, { description: 'Close FY 2026' }, admin);

  const accountsAfterClose = ledger.listAccounts(active.id);
  const drawsAfter = accountsAfterClose.find((a) => a.id === ownerDraws.id);
  const retainedAfter = accountsAfterClose.find((a) => a.code === '3200');
  assert.equal(drawsAfter.balanceCents, 0); // Owner Draws zeroed out!
  assert.equal(retainedAfter.balanceCents, 450000); // Net Income ($6,000) - Draws ($1,500) = $4,500

  // All 12 periods of FY 2026 are now permanently closed and cannot be reopened
  const fy2026After = periods.listFiscalPeriods(active.id, { fiscalYear: 2026 });
  assert.equal(fy2026After.counts.closed, 12);
  assert.throws(
    () => periods.setPeriodStatus(fy2026After.periods[5].id, { status: 'open' }, active.id, admin),
    (err) => err instanceof LedgerError && err.status === 409
  );

});

test('Phase 7 fixed assets (land never depreciated, straight-line cap, gain/loss disposal) and prepaid/deferred amortization schedules work end-to-end', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  const ledger = createLedger(db);
  const auth = createAuth(db);
  const assets = createAssets(db, ledger);
  const admin = auth.listUsers().find((u) => u.role === 'admin');
  const active = ledger.getLedger();

  const cash = ledger.listAccounts(active.id).find((a) => a.code === '1100');
  const sales = ledger.listAccounts(active.id).find((a) => a.code === '4000');
  const vehiclesAcc = ledger.createAccount(
    { code: '1500', name: 'Vehicles', type: 'asset', subtype: 'ppe' },
    active.id
  );
  const landAcc = ledger.createAccount(
    { code: '1510', name: 'Land', type: 'asset', subtype: 'ppe' },
    active.id
  );
  const equipmentAcc = ledger.createAccount(
    { code: '1520', name: 'Computer Equipment', type: 'asset', subtype: 'ppe' },
    active.id
  );
  const accumDeprAcc = ledger.createAccount(
    {
      code: '1590',
      name: 'Accumulated Depreciation',
      type: 'asset',
      subtype: 'ppe',
      isContra: true,
    },
    active.id
  );
  const deprExpAcc = ledger.createAccount(
    {
      code: '5400',
      name: 'Depreciation Expense',
      type: 'expense',
      subtype: 'operating_expense',
      isNonCash: true,
    },
    active.id
  );
  const gainDispAcc = ledger.createAccount(
    { code: '4900', name: 'Gain on Asset Disposal', type: 'income', subtype: 'non_operating_revenue' },
    active.id
  );
  const lossDispAcc = ledger.createAccount(
    { code: '5900', name: 'Loss on Asset Disposal', type: 'expense', subtype: 'non_operating_expense' },
    active.id
  );
  const prepaidInsAcc = ledger.createAccount(
    { code: '1300', name: 'Prepaid Insurance', type: 'asset', subtype: 'current_asset' },
    active.id
  );
  const insExpAcc = ledger.createAccount(
    { code: '5300', name: 'Insurance Expense', type: 'expense', subtype: 'operating_expense' },
    active.id
  );
  const deferredRevAcc = ledger.createAccount(
    { code: '2300', name: 'Deferred Subscription Revenue', type: 'liability', subtype: 'current_liability' },
    active.id
  );

  // Record purchase journal entries for Van ($10,000) and Laptop ($3,000)
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-01',
      description: 'Purchase Delivery Van',
      lines: [
        { accountId: vehiclesAcc.id, debit: '10000.00' },
        { accountId: cash.id, credit: '10000.00' },
      ],
    },
    active.id,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-01-01',
      description: 'Purchase Office Laptop',
      lines: [
        { accountId: equipmentAcc.id, debit: '3000.00' },
        { accountId: cash.id, credit: '3000.00' },
      ],
    },
    active.id,
    admin
  );

  // 1. Register Land (NEVER depreciated) + Delivery Van ($10,000 cost, $1,000 salvage, 3 mo = $3,000/mo)
  const land = assets.createFixedAsset(
    {
      assetCode: 'FA-LAND',
      name: 'Warehouse Land',
      assetAccountId: landAcc.id,
      purchaseDate: '2026-01-01',
      cost: '100000.00',
      isLand: true,
    },
    active.id,
    admin
  );
  assert.equal(land.isLand, true);
  assert.equal(land.monthlyDepreciationCents, 0);
  assert.equal(land.depreciableBaseCents, 0);

  const van = assets.createFixedAsset(
    {
      assetCode: 'FA-001',
      name: 'Delivery Van',
      assetAccountId: vehiclesAcc.id,
      accumDeprAccountId: accumDeprAcc.id,
      deprExpenseAccountId: deprExpAcc.id,
      purchaseDate: '2026-01-01',
      cost: '10000.00',
      salvageValue: '1000.00',
      usefulLifeMonths: 3,
    },
    active.id,
    admin
  );
  assert.equal(van.monthlyDepreciationCents, 300000);

  // 2. Monthly depreciation runner + idempotency + strict cap
  const runJan = assets.postMonthlyDepreciation(active.id, { periodMonth: '2026-01' }, admin);
  assert.equal(runJan.postedCount, 1); // Land skipped!
  assert.equal(runJan.totalAmountCents, 300000);
  // Idempotent on re-run
  const runJanDup = assets.postMonthlyDepreciation(active.id, { periodMonth: '2026-01' }, admin);
  assert.equal(runJanDup.postedCount, 0);

  assets.postMonthlyDepreciation(active.id, { periodMonth: '2026-02' }, admin);
  assets.postMonthlyDepreciation(active.id, { periodMonth: '2026-03' }, admin);

  const vanFull = assets.getFixedAsset(van.id, active.id);
  assert.equal(vanFull.accumulatedDepreciationCents, 900000); // Capped at $9,000 (cost - salvage)
  assert.equal(vanFull.bookValueCents, 100000); // $1,000 salvage
  assert.equal(vanFull.status, 'fully_depreciated');

  // Month 4 posts nothing
  const runApr = assets.postMonthlyDepreciation(active.id, { periodMonth: '2026-04' }, admin);
  assert.equal(runApr.postedCount, 0);

  // 3. Asset Disposal with Gain ($2,500 proceeds - $1,000 NBV = +$1,500 Gain)
  const dispVan = assets.disposeFixedAsset(
    van.id,
    {
      disposalDate: '2026-04-15',
      proceeds: '2500.00',
      proceedsAccountId: cash.id,
      gainLossAccountId: gainDispAcc.id,
    },
    active.id,
    admin
  );
  assert.equal(dispVan.bookValueCents, 100000);
  assert.equal(dispVan.gainLossCents, 150000);
  assert.equal(dispVan.asset.status, 'disposed');

  const accountsAfterVanDisp = ledger.listAccounts(active.id);
  assert.equal(accountsAfterVanDisp.find((a) => a.id === vehiclesAcc.id).balanceCents, 0);
  assert.equal(accountsAfterVanDisp.find((a) => a.id === accumDeprAcc.id).balanceCents, 0);
  assert.equal(accountsAfterVanDisp.find((a) => a.id === gainDispAcc.id).balanceCents, 150000);

  // 4. Asset Disposal with Loss (Laptop $3,000 cost, 1 mo depr $1,000 -> NBV $2,000, sold for $1,200 -> -$800 Loss)
  const laptop = assets.createFixedAsset(
    {
      name: 'Office Laptop',
      assetAccountId: equipmentAcc.id,
      accumDeprAccountId: accumDeprAcc.id,
      deprExpenseAccountId: deprExpAcc.id,
      purchaseDate: '2026-01-01',
      cost: '3000.00',
      salvageValue: '0.00',
      usefulLifeMonths: 3,
    },
    active.id,
    admin
  );
  assets.postMonthlyDepreciation(active.id, { periodMonth: '2026-01', assetIds: [laptop.id] }, admin);
  const dispLaptop = assets.disposeFixedAsset(
    laptop.id,
    {
      disposalDate: '2026-02-10',
      proceeds: '1200.00',
      proceedsAccountId: cash.id,
      gainLossAccountId: lossDispAcc.id,
    },
    active.id,
    admin
  );
  assert.equal(dispLaptop.bookValueCents, 200000);
  assert.equal(dispLaptop.gainLossCents, -80000);
  assert.equal(ledger.listAccounts(active.id).find((a) => a.id === lossDispAcc.id).balanceCents, 80000);

  // 5. Prepaid Expense ($1,000 over 3 months -> exact penny reconciliation $333.33 + $333.33 + $333.34 = $1,000.00)
  const prepaidSched = assets.createAmortizationSchedule(
    {
      name: 'Quarterly Business Insurance',
      scheduleType: 'prepaid_expense',
      balanceSheetAccountId: prepaidInsAcc.id,
      incomeStatementAccountId: insExpAcc.id,
      startDate: '2026-01-01',
      totalAmount: '1000.00',
      totalMonths: 3,
    },
    active.id,
    admin
  );
  const defRevSched = assets.createAmortizationSchedule(
    {
      name: 'Bi-Monthly SaaS Retainer',
      scheduleType: 'deferred_revenue',
      balanceSheetAccountId: deferredRevAcc.id,
      incomeStatementAccountId: sales.id,
      startDate: '2026-01-01',
      totalAmount: '600.00',
      totalMonths: 2,
    },
    active.id,
    admin
  );

  const am1 = assets.postMonthlyAmortization(active.id, { periodMonth: '2026-01' }, admin);
  assert.equal(am1.postedCount, 2);
  // Idempotent
  const am1Dup = assets.postMonthlyAmortization(active.id, { periodMonth: '2026-01' }, admin);
  assert.equal(am1Dup.postedCount, 0);

  assets.postMonthlyAmortization(active.id, { periodMonth: '2026-02' }, admin);
  const am3 = assets.postMonthlyAmortization(active.id, { periodMonth: '2026-03' }, admin);
  assert.equal(am3.postedCount, 1); // Only prepaid insurance left for month 3 ($333.34)
  assert.equal(am3.posted[0].amountCents, 33334);

  const prepaidAfter = assets.listAmortizationSchedules(active.id).schedules.find((s) => s.id === prepaidSched.id);
  const defRevAfter = assets.listAmortizationSchedules(active.id).schedules.find((s) => s.id === defRevSched.id);
  assert.equal(prepaidAfter.status, 'completed');
  assert.equal(prepaidAfter.recognizedCents, 100000);
  assert.equal(prepaidAfter.remainingCents, 0);
  assert.equal(defRevAfter.status, 'completed');
  assert.equal(defRevAfter.recognizedCents, 60000);
  assert.equal(ledger.listAccounts(active.id).find((a) => a.id === insExpAcc.id).balanceCents, 100000);
  assert.equal(ledger.listAccounts(active.id).find((a) => a.id === sales.id).balanceCents, 60000);

});

test('Phase 8 contacts, purchase orders, vendor bills, partial/multi-bill payments, and AP Aging reconciled to GL work end-to-end', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  const ledger = createLedger(db);
  const auth = createAuth(db);
  const payables = createPayables(db, ledger);
  const admin = auth.listUsers().find((u) => u.role === 'admin');
  const active = ledger.getLedger();

  const cash = ledger.listAccounts(active.id).find((a) => a.code === '1100');
  const ap = ledger.listAccounts(active.id).find((a) => a.code === '2100');
  const generalExp = ledger.listAccounts(active.id).find((a) => a.code === '5000');

  // 1. Vendors & duplicate name check
  const acme = payables.createContact(
    {
      contactType: 'vendor',
      name: 'Acme Supplies',
      paymentTermsDays: 30,
      email: 'ap@acme.test',
      taxId: 'ABN-111',
    },
    active.id,
    admin
  );
  assert.equal(acme.paymentTermsLabel, 'Net 30');
  assert.throws(
    () => payables.createContact({ contactType: 'vendor', name: 'acme supplies' }, active.id, admin),
    (err) => err instanceof LedgerError && err.status === 409
  );

  const cloudCo = payables.createContact(
    { contactType: 'vendor', name: 'Cloud Hosting Co', paymentTermsDays: 15 },
    active.id,
    admin
  );

  // 2. Purchase Order -> Convert to Bill (auto-posts Dr Expense / Cr AP + stamps contact_id)
  const po = payables.createPurchaseOrder(
    {
      vendorId: acme.id,
      poDate: '2026-01-10',
      description: 'Office chairs order',
      lines: [{ accountId: generalExp.id, amount: '1000.00', description: '5 ergonomic chairs' }],
    },
    active.id,
    admin
  );
  assert.equal(po.poNumber, 'PO-0001');
  assert.equal(po.status, 'open');

  const conv = payables.convertPurchaseOrderToBill(po.id, {}, active.id, admin);
  assert.equal(conv.purchaseOrder.status, 'billed');
  assert.equal(conv.bill.dueDate, '2026-02-09'); // 2026-01-10 + 30 days
  assert.equal(conv.bill.totalCents, 100000);

  // Verify contact_id stamped on journal_lines
  const stampedLines = db
    .prepare('SELECT contact_id AS contactId FROM journal_lines WHERE entry_id = ?')
    .all(conv.journalEntry.id);
  assert.ok(stampedLines.every((l) => Number(l.contactId) === acme.id));

  // 3. Additional bills across aging buckets (as of 2026-06-01)
  // Bill B (Acme): due 2026-06-15 -> Current ($500)
  const billB = payables.createBill(
    {
      vendorId: acme.id,
      billNumber: 'AC-002',
      billDate: '2026-05-16',
      dueDate: '2026-06-15',
      lines: [{ accountId: generalExp.id, amount: '500.00' }],
    },
    active.id,
    admin
  ).bill;

  // Bill C (CloudCo): due 2026-05-15 -> 17 days past due -> 1-30 bucket ($200)
  payables.createBill(
    {
      vendorId: cloudCo.id,
      billNumber: 'CL-101',
      billDate: '2026-04-30',
      dueDate: '2026-05-15',
      lines: [{ accountId: generalExp.id, amount: '200.00' }],
    },
    active.id,
    admin
  );

  // Bill D (CloudCo): due 2026-04-15 -> 47 days past due -> 31-60 bucket ($300)
  payables.createBill(
    {
      vendorId: cloudCo.id,
      billNumber: 'CL-102',
      billDate: '2026-03-31',
      dueDate: '2026-04-15',
      lines: [{ accountId: generalExp.id, amount: '300.00' }],
    },
    active.id,
    admin
  );

  // Bill E (CloudCo): due 2026-03-20 -> 73 days past due -> 61-90 bucket ($400)
  payables.createBill(
    {
      vendorId: cloudCo.id,
      billNumber: 'CL-103',
      billDate: '2026-03-05',
      dueDate: '2026-03-20',
      lines: [{ accountId: generalExp.id, amount: '400.00' }],
    },
    active.id,
    admin
  );

  // Bill F (Acme, unpaid) to test voiding
  const billToVoid = payables.createBill(
    {
      vendorId: acme.id,
      billNumber: 'AC-ERR',
      billDate: '2026-05-20',
      lines: [{ accountId: generalExp.id, amount: '99.00' }],
    },
    active.id,
    admin
  ).bill;
  const voided = payables.voidBill(billToVoid.id, { reason: 'Duplicate invoice' }, active.id, admin);
  assert.equal(voided.bill.status, 'void');

  // 4. Multi-bill partial + full payment run on 2026-05-25:
  // Pay $300 of PO Bill ($1,000 -> $700 remaining, 90+ days past due as of 2026-06-01) + $500 of Bill B (paid in full)
  const payRes = payables.payBills(
    {
      paymentDate: '2026-05-25',
      paymentAccountId: cash.id,
      paymentMethod: 'check',
      referenceNumber: 'CHK-1001',
      allocations: [
        { billId: conv.bill.id, amount: '300.00' },
        { billId: billB.id, amount: '500.00' },
      ],
    },
    active.id,
    admin
  );
  assert.equal(payRes.payment.totalCents, 80000);
  assert.equal(payRes.payment.allocations.length, 2);

  // Cannot void a partially paid bill
  assert.throws(
    () => payables.voidBill(conv.bill.id, {}, active.id, admin),
    (err) => err instanceof LedgerError && err.status === 409
  );

  // 5. AP Aging as of 2026-06-01 -> Reconciles to GL Accounts Payable ($1,600.00)!
  const aging = payables.getApAging(active.id, { asOf: '2026-06-01' });
  assert.equal(aging.totals.currentCents, 0); // Bill B was paid!
  assert.equal(aging.totals.days1to30Cents, 20000); // CL-101 ($200)
  assert.equal(aging.totals.days31to60Cents, 30000); // CL-102 ($300)
  assert.equal(aging.totals.days61to90Cents, 40000); // CL-103 ($400)
  assert.equal(aging.totals.days90PlusCents, 70000); // PO Bill ($700 remaining, due 2026-02-09 = 112 days past due)
  assert.equal(aging.totals.totalCents, 160000); // $1,600.00
  assert.equal(aging.glApBalanceCents, 160000);
  assert.equal(aging.reconcilesToGl, true);
  assert.equal(ledger.listAccounts(active.id).find((a) => a.id === ap.id).balanceCents, 160000);

});

test('Phase 9 customer invoices, payments, credit memos, AR aging reconciled to GL, bad debt allowance, and customer statements work end-to-end', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  const ledger = createLedger(db);
  const auth = createAuth(db);
  const payables = createPayables(db, ledger);
  const receivables = createReceivables(db, ledger, payables);
  const admin = auth.listUsers().find((u) => u.role === 'admin');
  const active = ledger.getLedger();

  const cash = ledger.listAccounts(active.id).find((a) => a.code === '1100');
  const sales = ledger.listAccounts(active.id).find((a) => a.code === '4000');
  const salesReturns = ledger.createAccount(
    { code: '4050', name: 'Sales Returns & Allowances', type: 'income', isContra: true },
    active.id
  );
  const badDebtExp = ledger.createAccount(
    { code: '5450', name: 'Bad Debt Expense', type: 'expense', subtype: 'operating_expense' },
    active.id
  );
  const allowanceAcc = ledger.createAccount(
    {
      code: '1155',
      name: 'Allowance for Doubtful Accounts',
      type: 'asset',
      subtype: 'current_asset',
      isContra: true,
    },
    active.id
  );

  const cust = payables.createContact(
    { contactType: 'customer', name: 'Northstar Retail', paymentTermsDays: 30, email: 'ap@northstar.test' },
    active.id,
    admin
  );

  // 1. Issue INV-0001 ($2,000, due 2026-02-09 -> 90+ days past due on 2026-06-01) — auto-provisions 1150 AR!
  const inv1 = receivables.createInvoice(
    {
      customerId: cust.id,
      invoiceDate: '2026-01-10',
      description: 'Annual software license',
      lines: [{ accountId: sales.id, amount: '2000.00' }],
    },
    active.id,
    admin
  ).invoice;
  assert.equal(inv1.invoiceNumber, 'INV-0001');
  assert.equal(inv1.dueDate, '2026-02-09');
  assert.equal(inv1.arAccountCode, '1150');

  // Issue INV-0002 ($1,000, due 2026-06-20 -> Current on 2026-06-01)
  const inv2 = receivables.createInvoice(
    {
      customerId: cust.id,
      invoiceDate: '2026-05-21',
      dueDate: '2026-06-20',
      description: 'May support retainer',
      lines: [{ accountId: sales.id, amount: '1000.00' }],
    },
    active.id,
    admin
  ).invoice;

  // 2. Receive partial payment ($800) on INV-0001 on 2026-02-20
  const pmt = receivables.receivePayment(
    {
      paymentDate: '2026-02-20',
      depositAccountId: cash.id,
      paymentMethod: 'bank_transfer',
      referenceNumber: 'WIRE-901',
      allocations: [{ invoiceId: inv1.id, amount: '800.00' }],
    },
    active.id,
    admin
  );
  assert.equal(pmt.payment.totalCents, 80000);

  // 3. Issue Credit Memo ($200) applied to INV-0001 on 2026-03-01 -> INV-0001 balance drops to $1,000
  const cm = receivables.createCreditMemo(
    {
      customerId: cust.id,
      invoiceId: inv1.id,
      memoDate: '2026-03-01',
      returnsAccountId: salesReturns.id,
      amount: '200.00',
      reason: 'Volume rebate credit',
    },
    active.id,
    admin
  );
  assert.equal(cm.creditMemo.memoNumber, 'CM-0001');
  assert.throws(
    () => receivables.voidInvoice(inv1.id, {}, active.id, admin),
    (err) => err instanceof LedgerError && err.status === 409
  );

  // 4. AR Aging as of 2026-06-01 -> Current: $1,000 (INV-0002), 90+: $1,000 (INV-0001) = $2,000 total
  const aging = receivables.getArAging(active.id, { asOf: '2026-06-01' });
  assert.equal(aging.totals.currentCents, 100000);
  assert.equal(aging.totals.days90PlusCents, 100000);
  assert.equal(aging.totals.totalCents, 200000);
  assert.equal(aging.glArBalanceCents, 200000);
  assert.equal(aging.reconcilesToGl, true);

  // Bad Debt Estimation: 1% of $1,000 ($10) + 50% of $1,000 ($500) = $510 (51000 cents)
  assert.equal(aging.badDebtEstimate.totalEstimatedAllowanceCents, 51000);

  // Post Bad Debt Allowance Adjustment -> posts $510 adjusting entry; second call posts nothing!
  const bd1 = receivables.postBadDebtAdjustment(
    active.id,
    {
      entryDate: '2026-06-01',
      badDebtExpenseAccountId: badDebtExp.id,
      allowanceAccountId: allowanceAcc.id,
    },
    admin
  );
  assert.equal(bd1.posted, true);
  assert.equal(bd1.deltaCents, 51000);

  const bd2 = receivables.postBadDebtAdjustment(
    active.id,
    {
      entryDate: '2026-06-01',
      badDebtExpenseAccountId: badDebtExp.id,
      allowanceAccountId: allowanceAcc.id,
    },
    admin
  );
  assert.equal(bd2.posted, false);
  assert.equal(bd2.deltaCents, 0);

  // 5. Customer Statement (2026-02-01 to 2026-06-01):
  // Opening balance (before Feb 1) = $2,000 (INV-0001)
  // Activity: Feb 20 Payment (-$800), Mar 1 Credit Memo (-$200), May 21 INV-0002 (+$1,000) -> Closing = $2,000
  const stmt = receivables.getCustomerStatement(cust.id, active.id, {
    startDate: '2026-02-01',
    endDate: '2026-06-01',
  });
  assert.equal(stmt.openingBalanceCents, 200000);
  assert.equal(stmt.lines.length, 3);
  assert.equal(stmt.totalChargesCents, 100000);
  assert.equal(stmt.totalCreditsCents, 100000);
  assert.equal(stmt.closingBalanceCents, 200000);

});

test('Phase 10 enterprise 4-eyes approvals, SoD permissions, FIFO/weighted-avg inventory & COGS, and payroll CSV import work end-to-end', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  const ledger = createLedger(db);
  const auth = createAuth(db);
  const payables = createPayables(db, ledger);
  const receivables = createReceivables(db, ledger, payables);
  const approvals = createApprovals(db, ledger, payables, receivables);
  const stockDb = openStockDatabase(':memory:');
  t.after(() => stockDb.close());
  const inventory = createInventory(stockDb, { entityId: 'default' });
  const ledgerEvents = createLedgerEventsService(db, ledger);
  const payroll = createPayroll(db, ledger);
  const admin = auth.listUsers().find((u) => u.role === 'admin');

  function dispatchStockInventoryOutbox() {
    const rows = stockDb.prepare("SELECT * FROM stock_inventory_outbox WHERE status IN ('pending', 'failed') ORDER BY id").all();
    for (const row of rows) {
      const result = ledgerEvents.processLedgerEvent({
        idempotencyKey: row.idempotency_key,
        eventType: row.event_type,
        sourceSystem: 'entry.stock',
        entityId: row.entity_id,
        ledgerId: row.ledger_id,
        effectiveDate: row.effective_date,
        externalRef: row.external_ref,
        description: row.description,
        payload: JSON.parse(row.payload_json),
        verifiedModuleProducer: true,
        actor: admin,
      });
      stockDb.prepare("UPDATE stock_inventory_outbox SET status = 'posted', journal_entry_id = ?, ledger_event_id = ? WHERE id = ?")
        .run(result.journalEntryId, result.eventId, row.id);
      stockDb.prepare("UPDATE inventory_movements SET journal_entry_id = ?, posting_status = 'posted' WHERE id = ?")
        .run(result.journalEntryId, row.aggregate_id);
    }
  }
  const controller = auth.createUser({
    username: 'p10ctrl',
    givenName: 'Clara',
    familyName: 'Controller',
    password: 'Ledger-Pass-91!',
    role: 'controller',
  });
  const bookkeeper = auth.createUser({
    username: 'p10bk',
    givenName: 'Ben',
    familyName: 'Bookkeeper',
    password: 'Ledger-Pass-91!',
    role: 'bookkeeper',
  });
  const active = ledger.getLedger();

  // 10A. Granular SoD permissions & conflict detection
  assert.ok(bookkeeper.permissions.includes('cash.receive'));
  assert.ok(!bookkeeper.permissions.includes('bank.reconcile'));
  assert.ok(!bookkeeper.permissions.includes('journal.approve'));
  assert.ok(controller.permissions.includes('journal.approve'));
  assert.ok(controller.permissions.includes('ap.approve'));
  assert.ok(controller.permissions.includes('bank.reconcile'));
  assert.ok(detectSodWarnings(['cash.receive', 'bank.reconcile']).length >= 1);

  // Per-ledger enterprise controls toggle
  const cfg = approvals.updateControlsConfig(
    active.id,
    {
      approvalEnabled: true,
      approvalThreshold: '500.00',
      enableInventory: true,
      enablePayroll: true,
    },
    admin
  );
  assert.equal(cfg.approvalEnabled, true);
  assert.equal(cfg.approvalThresholdCents, 50000);
  assert.equal(cfg.enableInventory, true);
  assert.equal(cfg.enablePayroll, true);

  const cash = ledger.listAccounts(active.id).find((a) => a.code === '1100');
  const generalExp = ledger.listAccounts(active.id).find((a) => a.code === '5000');

  // 4-Eyes Approval: admin submits -> admin CANNOT self-approve -> controller CAN approve
  const req = approvals.submitApprovalRequest(
    {
      entityType: 'journal_entry',
      amountCents: 75000,
      summary: 'High-value consulting fee',
      payload: {
        entryDate: '2026-06-01',
        description: 'High-value consulting fee',
        lines: [
          { accountId: generalExp.id, debit: '750.00' },
          { accountId: cash.id, credit: '750.00' },
        ],
      },
    },
    active.id,
    admin
  );
  assert.equal(req.status, 'pending_approval');

  // Self-approval blocked (403)
  assert.throws(
    () => approvals.approveRequest(req.id, active.id, admin),
    (err) => err instanceof LedgerError && err.status === 403
  );

  // DB CHECK constraint also blocks created_by_user_id == approved_by_user_id
  assert.throws(() => {
    db.prepare('UPDATE approval_requests SET approved_by_user_id = created_by_user_id WHERE id = ?').run(
      req.id
    );
  });

  // Second authorized user (controller) approves -> entry posts to GL!
  const approved = approvals.approveRequest(req.id, active.id, controller);
  assert.equal(approved.request.status, 'posted');
  assert.equal(approved.request.approvedByUserId, controller.id);
  assert.ok(approved.postedEntry.id > 0);

  // 10B. Perpetual Inventory & COGS (FIFO + Weighted Average + Physical Count Shrinkage)
  const invAsset = ledger.createAccount(
    { code: '1350', name: 'Merchandise Inventory', type: 'asset', subtype: 'current_asset' },
    active.id
  );
  const cogsAcc = ledger.createAccount(
    { code: '5100', name: 'Cost of Goods Sold', type: 'expense', subtype: 'cogs' },
    active.id
  );
  const shrinkAcc = ledger.createAccount(
    { code: '5150', name: 'Inventory Shrinkage', type: 'expense', subtype: 'operating_expense' },
    active.id
  );

  // FIFO: Buy 10 @ $10, Buy 10 @ $20, Sell 12 -> COGS = 10*$10 + 2*$20 = $140
  const fifoItem = inventory.createInventoryItem(
    {
      sku: 'FIFO-01',
      name: 'Espresso Machine',
      costingMethod: 'fifo',
      inventoryAccountId: invAsset.id,
      cogsAccountId: cogsAcc.id,
      shrinkageAccountId: shrinkAcc.id,
    },
    active.id,
    admin
  );
  inventory.recordInventoryPurchase(
    fifoItem.id,
    { movementDate: '2026-06-02', quantity: 10, unitCost: '10.00', offsetAccountId: cash.id },
    active.id,
    admin,
    'stock-test:fifo-purchase-1'
  );
  inventory.recordInventoryPurchase(
    fifoItem.id,
    { movementDate: '2026-06-03', quantity: 10, unitCost: '20.00', offsetAccountId: cash.id },
    active.id,
    admin,
    'stock-test:fifo-purchase-2'
  );
  const fifoSale = inventory.recordInventorySale(
    fifoItem.id,
    { movementDate: '2026-06-04', quantity: 12 },
    active.id,
    admin,
    'stock-test:fifo-sale-1'
  );
  assert.equal(fifoSale.cogsCents, 14000); // $140.00
  assert.equal(fifoSale.item.quantityOnHand, 8);
  assert.equal(fifoSale.item.totalValueCents, 16000); // 8 * $20 = $160.00

  // Weighted Average: Buy 10 @ $10, Buy 10 @ $20 (avg $15), Sell 4 ($60 COGS), Count 14 (-2 shrinkage = $30)
  const avgItem = inventory.createInventoryItem(
    {
      sku: 'AVG-01',
      name: 'Coffee Beans 1kg',
      costingMethod: 'weighted_average',
      inventoryAccountId: invAsset.id,
      cogsAccountId: cogsAcc.id,
      shrinkageAccountId: shrinkAcc.id,
    },
    active.id,
    admin
  );
  inventory.recordInventoryPurchase(
    avgItem.id,
    { movementDate: '2026-06-02', quantity: 10, unitCost: '10.00', offsetAccountId: cash.id },
    active.id,
    admin,
    'stock-test:avg-purchase-1'
  );
  inventory.recordInventoryPurchase(
    avgItem.id,
    { movementDate: '2026-06-03', quantity: 10, unitCost: '20.00', offsetAccountId: cash.id },
    active.id,
    admin,
    'stock-test:avg-purchase-2'
  );
  const avgSale = inventory.recordInventorySale(
    avgItem.id,
    { movementDate: '2026-06-04', quantity: 4 },
    active.id,
    admin,
    'stock-test:avg-sale-1'
  );
  assert.equal(avgSale.cogsCents, 6000); // 4 * $15 = $60.00
  const countAdj = inventory.recordPhysicalCount(
    avgItem.id,
    { movementDate: '2026-06-30', countedQuantity: 14 },
    active.id,
    admin,
    'stock-test:avg-count-1'
  );
  assert.equal(countAdj.quantityDelta, -2);
  assert.equal(countAdj.adjustmentCents, 3000); // 2 * $15 = $30.00 shrinkage
  assert.equal(countAdj.item.totalValueCents, 21000); // 14 * $15 = $210.00
  dispatchStockInventoryOutbox();
  assert.equal(ledger.listAccounts(active.id).find((a) => a.id === shrinkAcc.id).balanceCents, 3000);

  // 10C. Payroll Register & CSV Import
  const wagesExp = ledger.createAccount(
    { code: '5200', name: 'Salaries & Wages Expense', type: 'expense', subtype: 'operating_expense' },
    active.id
  );
  const payrollTaxExp = ledger.createAccount(
    { code: '5210', name: 'Payroll Tax & Super Expense', type: 'expense', subtype: 'operating_expense' },
    active.id
  );
  const taxPayable = ledger.createAccount(
    { code: '2200', name: 'Payroll Tax Payable', type: 'liability', subtype: 'current_liability' },
    active.id
  );
  const superPayable = ledger.createAccount(
    { code: '2210', name: 'Superannuation Payable', type: 'liability', subtype: 'current_liability' },
    active.id
  );

  const csv = [
    'Employee, Gross, Employer Tax, Tax Withheld, Super',
    'Jane Doe, 4000.00, 200.00, 800.00, 440.00',
    'John Smith, 3000.00, 150.00, 600.00, 330.00',
  ].join('\n');

  const prRes = payroll.createPayrollRun(
    {
      payPeriodStart: '2026-06-01',
      payPeriodEnd: '2026-06-14',
      payDate: '2026-06-15',
      description: 'June Fortnightly Payroll',
      cashAccountId: cash.id,
      wagesExpenseAccountId: wagesExp.id,
      payrollTaxExpenseAccountId: payrollTaxExp.id,
      taxPayableAccountId: taxPayable.id,
      superPayableAccountId: superPayable.id,
      csvText: csv,
    },
    active.id,
    admin
  );
  assert.equal(prRes.run.lines.length, 2);
  assert.equal(prRes.run.totalGrossCents, 700000); // $7,000
  assert.equal(prRes.run.totalNetPayCents, 560000); // $5,600 cash
  const accsAfterPr = ledger.listAccounts(active.id);
  assert.equal(accsAfterPr.find((a) => a.id === wagesExp.id).balanceCents, 700000);
  assert.equal(accsAfterPr.find((a) => a.id === payrollTaxExp.id).balanceCents, 112000); // $350 + $770
  assert.equal(accsAfterPr.find((a) => a.id === taxPayable.id).balanceCents, 175000); // $1,400 + $350
  assert.equal(accsAfterPr.find((a) => a.id === superPayable.id).balanceCents, 77000); // $770

  // Verify Business Owner role and payroll.manage RBAC enforcement
  const owner = auth.createUser({
    username: 'p10owner',
    givenName: 'Alex',
    familyName: 'Founder',
    password: 'Ledger-Pass-91!',
    role: 'owner',
  });
  assert.ok(owner.permissions.includes('cash.receive'));
  assert.ok(owner.permissions.includes('bank.reconcile'));
  assert.ok(owner.permissions.includes('payroll.manage'));
  assert.ok(owner.permissions.includes('period.close_year'));
  assert.ok(!owner.permissions.includes('users.manage'));
  assert.ok(!owner.permissions.includes('roles.manage'));
  assert.ok(!owner.permissions.includes('settings.system'));

  // Bookkeeper cannot view or post payroll (403), while Owner and Controller can
  assert.throws(
    () => payroll.listPayrollRuns(active.id, bookkeeper),
    (err) => err instanceof HttpError && err.status === 403
  );
  assert.throws(
    () =>
      payroll.createPayrollRun(
        {
          payPeriodStart: '2026-06-15',
          payPeriodEnd: '2026-06-28',
          payDate: '2026-06-29',
          cashAccountId: cash.id,
          wagesExpenseAccountId: wagesExp.id,
          lines: [{ employeeName: 'Test', gross: '1000.00' }],
        },
        active.id,
        bookkeeper
      ),
    (err) => err instanceof HttpError && err.status === 403
  );
  assert.equal(payroll.listPayrollRuns(active.id, owner).length, 1);
  assert.equal(payroll.listPayrollRuns(active.id, controller).length, 1);

});




































