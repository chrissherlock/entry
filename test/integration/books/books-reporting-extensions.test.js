import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createDimensions } from '../../../src/models/accounting/dimensions.js';
import {
  getDimensionalStatement,
  getDirectMethodCashFlow,
  upsertBudgetScenarioLine,
  listBudgetScenarios,
  compareBudgetScenarios,
} from '../../../src/models/ledger/reporting-extensions.js';

test('Dimensional P&L & Balance Sheet filter accurately by projectId and locationId', () => {
  const db = createDatabase(':memory:');
  createDimensions(db);
  const ledger = createLedger(db);
  try {
    const accounts = ledger.listAccounts(1);
    const cashAcc = accounts.find((a) => a.type === 'asset');
    const revAcc = accounts.find((a) => a.type === 'income');
    const expAcc = accounts.find((a) => a.type === 'expense');

    const p1 = Number(
      db.prepare("INSERT INTO projects (ledger_id, code, name, created_at) VALUES (1, 'PRJ-A', 'Project Alpha', '2026-01-01T00:00:00Z')").run().lastInsertRowid
    );
    const p2 = Number(
      db.prepare("INSERT INTO projects (ledger_id, code, name, created_at) VALUES (1, 'PRJ-B', 'Project Beta', '2026-01-01T00:00:00Z')").run().lastInsertRowid
    );
    const loc1 = Number(
      db.prepare("INSERT INTO locations (ledger_id, code, name, created_at) VALUES (1, 'SYD', 'Sydney', '2026-01-01T00:00:00Z')").run().lastInsertRowid
    );

    ledger.createJournalEntry(
      {
        entryDate: '2026-08-05',
        description: 'Alpha revenue',
        lines: [
          { accountId: cashAcc.id, debitCents: 500_000, creditCents: 0, projectId: p1, locationId: loc1 },
          { accountId: revAcc.id, debitCents: 0, creditCents: 500_000, projectId: p1, locationId: loc1 },
        ],
      },
      1
    );
    ledger.createJournalEntry(
      {
        entryDate: '2026-08-06',
        description: 'Beta expense',
        lines: [
          { accountId: expAcc.id, debitCents: 120_000, creditCents: 0, projectId: p2 },
          { accountId: cashAcc.id, debitCents: 0, creditCents: 120_000, projectId: p2 },
        ],
      },
      1
    );

    const alphaPnl = getDimensionalStatement(db, 1, {
      statementType: 'income_statement',
      fromDate: '2026-08-01',
      toDate: '2026-08-31',
      projectId: p1,
      locationId: loc1,
    });
    assert.equal(alphaPnl.totals.revenueCents, 500_000);
    assert.equal(alphaPnl.totals.expenseCents, 0);

    const betaBs = getDimensionalStatement(db, 1, {
      statementType: 'balance_sheet',
      asOfDate: '2026-08-31',
      projectId: p2,
    });
    assert.equal(betaBs.totals.assetsCents, -120_000);
  } finally {
    db.close();
  }
});

test('Direct-Method Cash Flow reconciles Opening + Operating + Investing + Financing = Closing Cash', () => {
  const db = createDatabase(':memory:');
  const ledger = createLedger(db);
  try {
    const accounts = ledger.listAccounts(1);
    const cashAcc = accounts.find((a) => a.type === 'asset');
    const revAcc = accounts.find((a) => a.type === 'income');
    const expAcc = accounts.find((a) => a.type === 'expense');
    const eqAcc = accounts.find((a) => a.type === 'equity');
    const equipAcc = ledger.createAccount({ code: '1610', name: 'Office Equipment', type: 'asset' }, 1);

    // Financing: owner capital contribution $10,000
    ledger.createJournalEntry(
      {
        entryDate: '2026-08-01',
        description: 'Owner equity injection',
        lines: [
          { accountId: cashAcc.id, debitCents: 1_000_000, creditCents: 0 },
          { accountId: eqAcc.id, debitCents: 0, creditCents: 1_000_000 },
        ],
      },
      1
    );
    // Operating inflow: $4,000
    ledger.createJournalEntry(
      {
        entryDate: '2026-08-10',
        description: 'Customer receipt',
        lines: [
          { accountId: cashAcc.id, debitCents: 400_000, creditCents: 0 },
          { accountId: revAcc.id, debitCents: 0, creditCents: 400_000 },
        ],
      },
      1
    );
    // Operating outflow: $1,500
    ledger.createJournalEntry(
      {
        entryDate: '2026-08-12',
        description: 'Supplier bill paid',
        lines: [
          { accountId: expAcc.id, debitCents: 150_000, creditCents: 0 },
          { accountId: cashAcc.id, debitCents: 0, creditCents: 150_000 },
        ],
      },
      1
    );
    // Investing outflow: $3,000 equipment purchase
    ledger.createJournalEntry(
      {
        entryDate: '2026-08-15',
        description: 'Bought office equipment',
        lines: [
          { accountId: equipAcc.id, debitCents: 300_000, creditCents: 0 },
          { accountId: cashAcc.id, debitCents: 0, creditCents: 300_000 },
        ],
      },
      1
    );

    const cf = getDirectMethodCashFlow(db, 1, { fromDate: '2026-08-01', toDate: '2026-08-31' });
    assert.equal(cf.method, 'DIRECT');
    assert.equal(cf.operating.cashReceiptsFromCustomersCents, 400_000);
    assert.equal(cf.operating.cashPaidToSuppliersAndExpensesCents, -150_000);
    assert.equal(cf.operating.netOperatingCashCents, 250_000);
    assert.equal(cf.investing.netInvestingCashCents, -300_000);
    assert.equal(cf.financing.netFinancingCashCents, 1_000_000);
    assert.equal(cf.closingCashCents, 950_000);
    assert.equal(cf.reconciled, true);
  } finally {
    db.close();
  }
});

test('Multi-Scenario Budgets compare Original vs. Reforecast cleanly', () => {
  const db = createDatabase(':memory:');
  const ledger = createLedger(db);
  try {
    const revAcc = ledger.listAccounts(1).find((a) => a.type === 'income');
    upsertBudgetScenarioLine(db, 1, { fiscalYear: 2027, scenarioName: 'Original', accountId: revAcc.id, month: 1, budgetCents: 1_000_000 });
    upsertBudgetScenarioLine(db, 1, { fiscalYear: 2027, scenarioName: 'Reforecast', accountId: revAcc.id, month: 1, budgetCents: 1_250_000 });

    const list = listBudgetScenarios(db, 1, 2027);
    assert.equal(list.length, 2);

    const cmp = compareBudgetScenarios(db, 1, { fiscalYear: 2027, baselineScenario: 'Original', comparisonScenario: 'Reforecast' });
    assert.equal(cmp.totalBaselineCents, 1_000_000);
    assert.equal(cmp.totalComparisonCents, 1_250_000);
    assert.equal(cmp.totalVarianceCents, 250_000);
  } finally {
    db.close();
  }
});
