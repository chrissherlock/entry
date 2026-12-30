/**
 * Extended Financial Reporting & Multi-Scenario Budgeting
 * (`src/models/ledger/reporting-extensions.js`).
 *
 * Implements:
 * 1. Dimensional Income Statement & Balance Sheet filtered by departmentId, projectId, locationId.
 * 2. Direct-Method Statement of Cash Flows (Operating / Investing / Financing + Cash Reconciliation).
 * 3. Named Multi-Scenario Budgets (e.g. Original vs. Reforecast vs. Actual).
 */

import { utcNowIso } from '../../../packages/shared-runtime/index.js';
import { LedgerError } from './ledger.js';
import { createDimensions } from '../accounting/dimensions.js';

export function getDimensionalStatement(
  db,
  ledgerId = 1,
  {
    statementType = 'income_statement',
    fromDate = '1900-01-01',
    toDate = '2999-12-31',
    asOfDate = null,
    departmentId = null,
    projectId = null,
    locationId = null,
  } = {}
) {
  createDimensions(db);
  const isBalanceSheet = statementType === 'balance_sheet';
  const types = isBalanceSheet ? ['asset', 'liability', 'equity'] : ['income', 'expense'];
  const clauses = [
    'je.ledger_id = ?',
    'je.voided_by_entry_id IS NULL',
    "COALESCE(je.approval_status, 'approved') != 'pending'",
    `a.type IN (${types.map(() => '?').join(', ')})`,
  ];
  const params = [Number(ledgerId), ...types];

  if (isBalanceSheet) {
    clauses.push('substr(je.entry_date, 1, 10) <= ?');
    params.push(String(asOfDate || toDate || '2999-12-31').slice(0, 10));
  } else {
    clauses.push('substr(je.entry_date, 1, 10) BETWEEN ? AND ?');
    params.push(String(fromDate).slice(0, 10), String(toDate).slice(0, 10));
  }

  if (departmentId) {
    clauses.push('jl.department_id = ?');
    params.push(Number(departmentId));
  }
  if (projectId) {
    clauses.push('jl.project_id = ?');
    params.push(Number(projectId));
  }
  if (locationId) {
    clauses.push('jl.location_id = ?');
    params.push(Number(locationId));
  }

  const rows = db
    .prepare(
      `SELECT a.id, a.code, a.name, a.type,
              COALESCE(SUM(jl.debit_cents), 0) AS debit_cents,
              COALESCE(SUM(jl.credit_cents), 0) AS credit_cents
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE ${clauses.join(' AND ')}
       GROUP BY a.id, a.code, a.name, a.type
       ORDER BY a.code ASC`
    )
    .all(...params);

  const accounts = rows.map((r) => {
    const dr = Number(r.debit_cents || 0);
    const cr = Number(r.credit_cents || 0);
    const balanceCents = r.type === 'asset' || r.type === 'expense' ? dr - cr : cr - dr;
    return {
      accountId: Number(r.id),
      code: r.code,
      name: r.name,
      type: r.type,
      balanceCents,
    };
  });

  if (isBalanceSheet) {
    const assetsCents = accounts.filter((a) => a.type === 'asset').reduce((s, a) => s + a.balanceCents, 0);
    const liabilitiesCents = accounts.filter((a) => a.type === 'liability').reduce((s, a) => s + a.balanceCents, 0);
    const equityCents = accounts.filter((a) => a.type === 'equity').reduce((s, a) => s + a.balanceCents, 0);
    return {
      statementType: 'balance_sheet',
      asOfDate: String(asOfDate || toDate || '2999-12-31').slice(0, 10),
      filters: { departmentId: departmentId ? Number(departmentId) : null, projectId: projectId ? Number(projectId) : null, locationId: locationId ? Number(locationId) : null },
      totals: { assetsCents, liabilitiesCents, equityCents },
      accounts,
    };
  }

  const revenueCents = accounts.filter((a) => a.type === 'income').reduce((s, a) => s + a.balanceCents, 0);
  const expenseCents = accounts.filter((a) => a.type === 'expense').reduce((s, a) => s + a.balanceCents, 0);
  return {
    statementType: 'income_statement',
    fromDate: String(fromDate).slice(0, 10),
    toDate: String(toDate).slice(0, 10),
    filters: { departmentId: departmentId ? Number(departmentId) : null, projectId: projectId ? Number(projectId) : null, locationId: locationId ? Number(locationId) : null },
    totals: { revenueCents, expenseCents, netIncomeCents: revenueCents - expenseCents },
    accounts,
  };
}

function isCashAccountRow(acc) {
  if (acc.type !== 'asset') return false;
  const n = String(acc.name || '').toLowerCase();
  return (
    n.includes('cash') ||
    n.includes('bank') ||
    n.includes('checking') ||
    n.includes('cheque') ||
    n.includes('savings') ||
    n.includes('everyday') ||
    n.includes('offset')
  );
}

/**
 * Direct-Method Statement of Cash Flows: classifies every cash/bank movement
 * by its counterparty accounts into Operating, Investing, or Financing cash flows
 * and reconciles Opening Cash + Net Change = Closing Cash.
 */
export function getDirectMethodCashFlow(
  db,
  ledgerId = 1,
  { fromDate = '1900-01-01', toDate = '2999-12-31' } = {}
) {
  const start = String(fromDate).slice(0, 10);
  const end = String(toDate).slice(0, 10);
  const allAccounts = db
    .prepare('SELECT id, code, name, type FROM accounts WHERE ledger_id = ?')
    .all(Number(ledgerId));
  const cashIds = new Set(allAccounts.filter(isCashAccountRow).map((a) => Number(a.id)));

  if (!cashIds.size) {
    return {
      method: 'DIRECT',
      fromDate: start,
      toDate: end,
      openingCashCents: 0,
      operating: { cashReceiptsFromCustomersCents: 0, cashPaidToSuppliersAndExpensesCents: 0, netOperatingCashCents: 0 },
      investing: { netInvestingCashCents: 0 },
      financing: { netFinancingCashCents: 0 },
      netChangeInCashCents: 0,
      closingCashCents: 0,
      reconciled: true,
    };
  }

  const cashIdList = [...cashIds];
  const placeholders = cashIdList.map(() => '?').join(', ');

  const openingRow = db
    .prepare(
      `SELECT COALESCE(SUM(jl.debit_cents - jl.credit_cents), 0) AS bal
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       WHERE je.ledger_id = ?
         AND je.voided_by_entry_id IS NULL
         AND COALESCE(je.approval_status, 'approved') != 'pending'
         AND substr(je.entry_date, 1, 10) < ?
         AND jl.account_id IN (${placeholders})`
    )
    .get(Number(ledgerId), start, ...cashIdList);
  const openingCashCents = Number(openingRow?.bal || 0);

  // Pull all entries touching any cash account in [start, end]
  const entryIds = db
    .prepare(
      `SELECT DISTINCT je.id
       FROM journal_entries je
       JOIN journal_lines jl ON jl.entry_id = je.id
       WHERE je.ledger_id = ?
         AND je.voided_by_entry_id IS NULL
         AND COALESCE(je.approval_status, 'approved') != 'pending'
         AND substr(je.entry_date, 1, 10) BETWEEN ? AND ?
         AND jl.account_id IN (${placeholders})`
    )
    .all(Number(ledgerId), start, end, ...cashIdList)
    .map((r) => Number(r.id));

  let receiptsCustomersCents = 0;
  let paidSuppliersExpensesCents = 0;
  let investingCents = 0;
  let financingCents = 0;

  const linesStmt = db.prepare(
    `SELECT jl.account_id, jl.debit_cents, jl.credit_cents, a.type, a.name
     FROM journal_lines jl
     JOIN accounts a ON a.id = jl.account_id
     WHERE jl.entry_id = ?`
  );

  for (const eid of entryIds) {
    const lines = linesStmt.all(eid);
    const cashDelta = lines
      .filter((l) => cashIds.has(Number(l.account_id)))
      .reduce((s, l) => s + Number(l.debit_cents) - Number(l.credit_cents), 0);
    if (cashDelta === 0) continue; // internal bank-to-bank transfer nets to $0 cash change

    const nonCash = lines.filter((l) => !cashIds.has(Number(l.account_id)));
    const hasEquityOrLoan = nonCash.some(
      (l) =>
        l.type === 'equity' ||
        (l.type === 'liability' && /loan|debt|mortgage|lease|borrowing|note/i.test(String(l.name || '')))
    );
    const hasFixedOrInvest = nonCash.some(
      (l) =>
        l.type === 'asset' &&
        /equipment|vehicle|property|fixed|building|computer|investment|share|etf|rou/i.test(String(l.name || ''))
    );

    if (hasEquityOrLoan) {
      financingCents += cashDelta;
    } else if (hasFixedOrInvest) {
      investingCents += cashDelta;
    } else if (cashDelta > 0) {
      receiptsCustomersCents += cashDelta;
    } else {
      paidSuppliersExpensesCents += cashDelta;
    }
  }

  const netOperatingCashCents = receiptsCustomersCents + paidSuppliersExpensesCents;
  const netChangeInCashCents = netOperatingCashCents + investingCents + financingCents;
  const closingCashCents = openingCashCents + netChangeInCashCents;

  return {
    method: 'DIRECT',
    fromDate: start,
    toDate: end,
    openingCashCents,
    operating: {
      cashReceiptsFromCustomersCents: receiptsCustomersCents,
      cashPaidToSuppliersAndExpensesCents: paidSuppliersExpensesCents,
      netOperatingCashCents,
    },
    investing: { netInvestingCashCents: investingCents },
    financing: { netFinancingCashCents: financingCents },
    netChangeInCashCents,
    closingCashCents,
    reconciled: openingCashCents + netChangeInCashCents === closingCashCents,
  };
}

// ---------- Multi-Scenario Budgets (Original vs. Reforecast vs. Actual) ----------
export function ensureBudgetScenarioSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS budget_scenario_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL DEFAULT 1,
      fiscal_year INTEGER NOT NULL,
      scenario_name TEXT NOT NULL,
      account_id INTEGER NOT NULL,
      month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
      budget_cents INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      UNIQUE(ledger_id, fiscal_year, scenario_name, account_id, month),
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );
  `);
}

export function upsertBudgetScenarioLine(
  db,
  ledgerId = 1,
  { fiscalYear, scenarioName = 'Original', accountId, month, budgetCents = 0 } = {}
) {
  ensureBudgetScenarioSchema(db);
  const fy = Number(fiscalYear);
  const m = Number(month);
  const accId = Number(accountId);
  const name = String(scenarioName || '').trim();
  if (!name) throw new LedgerError('scenarioName is required.', 400);
  if (!Number.isInteger(fy) || fy < 1990 || fy > 2100) throw new LedgerError('Invalid fiscalYear.', 400);
  if (!Number.isInteger(m) || m < 1 || m > 12) throw new LedgerError('month must be 1..12.', 400);
  if (!Number.isInteger(accId) || accId <= 0) throw new LedgerError('Invalid accountId.', 400);

  const cents = Math.round(Number(budgetCents || 0));
  const now = utcNowIso();
  db.prepare(
    `INSERT INTO budget_scenario_lines (ledger_id, fiscal_year, scenario_name, account_id, month, budget_cents, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(ledger_id, fiscal_year, scenario_name, account_id, month)
     DO UPDATE SET budget_cents = excluded.budget_cents, updated_at = excluded.updated_at`
  ).run(Number(ledgerId), fy, name, accId, m, cents, now);

  return { ledgerId: Number(ledgerId), fiscalYear: fy, scenarioName: name, accountId: accId, month: m, budgetCents: cents };
}

export function listBudgetScenarios(db, ledgerId = 1, fiscalYear = null) {
  ensureBudgetScenarioSchema(db);
  const sql = fiscalYear
    ? `SELECT scenario_name AS scenarioName, fiscal_year AS fiscalYear, COUNT(*) AS lineCount, SUM(budget_cents) AS totalBudgetCents
       FROM budget_scenario_lines WHERE ledger_id = ? AND fiscal_year = ? GROUP BY scenario_name, fiscal_year ORDER BY scenario_name`
    : `SELECT scenario_name AS scenarioName, fiscal_year AS fiscalYear, COUNT(*) AS lineCount, SUM(budget_cents) AS totalBudgetCents
       FROM budget_scenario_lines WHERE ledger_id = ? GROUP BY scenario_name, fiscal_year ORDER BY fiscal_year DESC, scenario_name`;
  const rows = fiscalYear
    ? db.prepare(sql).all(Number(ledgerId), Number(fiscalYear))
    : db.prepare(sql).all(Number(ledgerId));
  return rows.map((r) => ({
    scenarioName: r.scenarioName,
    fiscalYear: Number(r.fiscalYear),
    lineCount: Number(r.lineCount),
    totalBudgetCents: Number(r.totalBudgetCents || 0),
  }));
}

export function compareBudgetScenarios(
  db,
  ledgerId = 1,
  { fiscalYear, baselineScenario = 'Original', comparisonScenario = 'Reforecast' } = {}
) {
  ensureBudgetScenarioSchema(db);
  const fy = Number(fiscalYear);
  const rows = db
    .prepare(
      `SELECT b.account_id, a.code, a.name, a.type,
              SUM(CASE WHEN b.scenario_name = ? THEN b.budget_cents ELSE 0 END) AS baseline_cents,
              SUM(CASE WHEN b.scenario_name = ? THEN b.budget_cents ELSE 0 END) AS comparison_cents
       FROM budget_scenario_lines b
       JOIN accounts a ON a.id = b.account_id
       WHERE b.ledger_id = ? AND b.fiscal_year = ? AND b.scenario_name IN (?, ?)
       GROUP BY b.account_id, a.code, a.name, a.type
       ORDER BY a.code ASC`
    )
    .all(baselineScenario, comparisonScenario, Number(ledgerId), fy, baselineScenario, comparisonScenario);

  const accounts = rows.map((r) => {
    const base = Number(r.baseline_cents || 0);
    const comp = Number(r.comparison_cents || 0);
    return {
      accountId: Number(r.account_id),
      code: r.code,
      name: r.name,
      type: r.type,
      baselineCents: base,
      comparisonCents: comp,
      varianceCents: comp - base,
    };
  });

  return {
    fiscalYear: fy,
    baselineScenario,
    comparisonScenario,
    totalBaselineCents: accounts.reduce((s, a) => s + a.baselineCents, 0),
    totalComparisonCents: accounts.reduce((s, a) => s + a.comparisonCents, 0),
    totalVarianceCents: accounts.reduce((s, a) => s + a.varianceCents, 0),
    accounts,
  };
}
