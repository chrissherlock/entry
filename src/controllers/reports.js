/**
 * Express router for financial reporting endpoints, including trial balance,
 * balance sheet, income statement, cash flow, equity statement, and budget
 * variance reports.
 */

import { computeControlAccountTieOut } from '../models/ledger/control-accounts.js';

export function createReportsRouter(deps) {
  const {
    express,
    ledger,
    reports,
    budgets,
    resolveDb,
    fetchSubledgerBalances,
    requireAuth,
    requirePermission,
    getLedgerId,
  } = deps;
  const router = express.Router();

  router.get('/reports/trial-balance', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json(
      reports.getTrialBalance(ledgerId, {
        asOf: req.query.asOf,
        mode: req.query.mode,
      })
    );
  });

  router.get('/reports/balance-sheet', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json(
      reports.getBalanceSheet(ledgerId, {
        asOf: req.query.asOf,
        compareAsOf: req.query.compareAsOf,
      })
    );
  });

  router.get('/reports/income-statement', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json(
      reports.getIncomeStatement(ledgerId, {
        startDate: req.query.startDate,
        endDate: req.query.endDate,
        format: req.query.format,
        compareStartDate: req.query.compareStartDate,
        compareEndDate: req.query.compareEndDate,
        departmentId: req.query.departmentId,
      })
    );
  });

  router.get('/reports/cash-flow', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json(
      reports.getCashFlowStatement(ledgerId, {
        startDate: req.query.startDate,
        endDate: req.query.endDate,
      })
    );
  });

  router.get('/reports/equity', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json(
      reports.getEquityStatement(ledgerId, {
        startDate: req.query.startDate,
        endDate: req.query.endDate,
      })
    );
  });

  router.get('/merchants', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json({
      merchants: ledger.listMerchantSuggestions(ledgerId, {
        prefix: req.query.q || req.query.prefix || '',
        limit: req.query.limit,
      }),
    });
  });

  router.get('/reports/expenses-by-business', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json(
      ledger.getExpensesByBusiness(ledgerId, {
        startDate: req.query.startDate,
        endDate: req.query.endDate,
        accountId: req.query.accountId,
        merchantCategory: req.query.merchantCategory,
      })
    );
  });

  router.get('/reports/giving', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json(
      ledger.getTaxDeductibleGivingReport(ledgerId, {
        financialYear: req.query.fy || req.query.financialYear || '',
        startDate: req.query.startDate,
        endDate: req.query.endDate,
      })
    );
  });

  router.get('/reports/budget-variance', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    res.json(
      budgets.getBudgetVariance(ledgerId, {
        budgetId: req.query.budgetId,
        startDate: req.query.startDate,
        endDate: req.query.endDate,
        departmentId: req.query.departmentId,
      })
    );
  });

  router.get(
    '/reports/control-account-tie-out',
    requireAuth,
    requirePermission('ledger.view'),
    async (req, res, next) => {
      try {
        const ledgerId = getLedgerId(req);
        const asOfDate = String(req.query.asOf || new Date().toISOString().slice(0, 10)).slice(0, 10);
        const db = typeof resolveDb === 'function' ? resolveDb(req) : null;
        const report = await computeControlAccountTieOut(db, {
          ledgerId,
          asOfDate,
          fetchSubledgerBalances:
            typeof fetchSubledgerBalances === 'function'
              ? (moduleKey, date) => fetchSubledgerBalances(req, moduleKey, date, ledgerId)
              : null,
        });
        res.json(report);
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
