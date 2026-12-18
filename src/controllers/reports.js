/**
 * Express router for financial reporting endpoints, including trial balance,
 * balance sheet, income statement, cash flow, equity statement, and budget
 * variance reports.
 */

import { computeControlAccountTieOut } from '../models/ledger/control-accounts.js';
import { inspectLegacyOperationalTables } from '../models/ledger/legacy-parity.js';
import {
  getDimensionalStatement,
  getDirectMethodCashFlow,
  upsertBudgetScenarioLine,
  listBudgetScenarios,
  compareBudgetScenarios,
} from '../models/ledger/reporting-extensions.js';
import {
  sealAuditLogChain,
  verifyAuditLogChain,
  buildAuditorExportBundle,
} from '../models/ledger/audit-chain.js';
import { consolidateEntityReports } from '../models/ledger/consolidation.js';
import { recordCurrentTraceEvent, runWithCurrentTraceSpan } from '../middleware/request-tracing.js';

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

  router.get('/reports/legacy-retirement-readiness', requireAuth, requirePermission('audit.view'), (req, res) => {
    const db = resolveDb(req);
    res.json(inspectLegacyOperationalTables(db));
  });

  router.get('/reports/audit-chain/verify', requireAuth, requirePermission('audit.view'), (req, res) => {
    const db = resolveDb(req);
    sealAuditLogChain(db);
    res.json(verifyAuditLogChain(db));
  });

  router.get('/reports/auditor-export', requireAuth, requirePermission('audit.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const bundle = buildAuditorExportBundle(resolveDb(req), ledger, reports, active.id, {
      asOfDate: typeof req.query.asOfDate === 'string' ? req.query.asOfDate : undefined,
      fromDate: typeof req.query.fromDate === 'string' ? req.query.fromDate : undefined,
      toDate: typeof req.query.toDate === 'string' ? req.query.toDate : undefined,
    });
    res.json(bundle);
  });

  router.post('/reports/consolidated', requireAuth, requirePermission('ledger.view'), (req, res) => {
    res.json(consolidateEntityReports(req.body ?? {}));
  });

  router.get('/reports/dimensional-statement', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    res.json(
      getDimensionalStatement(resolveDb(req), active.id, {
        statementType: req.query.statementType || 'income_statement',
        fromDate: req.query.fromDate,
        toDate: req.query.toDate,
        asOfDate: req.query.asOfDate,
        departmentId: req.query.departmentId,
        projectId: req.query.projectId,
        locationId: req.query.locationId,
      })
    );
  });

  router.get('/reports/cash-flow-direct', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    res.json(
      getDirectMethodCashFlow(resolveDb(req), active.id, {
        fromDate: req.query.fromDate,
        toDate: req.query.toDate,
      })
    );
  });

  router.get('/reports/budget-scenarios', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    res.json({
      scenarios: listBudgetScenarios(resolveDb(req), active.id, req.query.fiscalYear || null),
    });
  });

  router.post('/reports/budget-scenarios', requireAuth, requirePermission('journal.create'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    const line = upsertBudgetScenarioLine(resolveDb(req), active.id, req.body ?? {});
    res.status(201).json({ line });
  });

  router.get('/reports/budget-scenarios/compare', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const active = ledger.resolveLedger(ledgerId);
    res.json(
      compareBudgetScenarios(resolveDb(req), active.id, {
        fiscalYear: req.query.fiscalYear,
        baselineScenario: req.query.baselineScenario || 'Original',
        comparisonScenario: req.query.comparisonScenario || 'Reforecast',
      })
    );
  });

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
      let ledgerId = null;
      let asOfDate = '';
      try {
        ledgerId = getLedgerId(req);
        asOfDate = String(req.query.asOf || new Date().toISOString().slice(0, 10)).slice(0, 10);
        const report = await runWithCurrentTraceSpan(
          'accounting.control_account_reconciliation',
          { ledgerId: Number(ledgerId), asOfDate },
          async () => {
            recordCurrentTraceEvent('accounting.reconciliation.started', { report: 'control_account_tie_out', ledgerId: Number(ledgerId), asOfDate });
            const db = typeof resolveDb === 'function' ? resolveDb(req) : null;
            const result = await computeControlAccountTieOut(db, {
              ledgerId,
              asOfDate,
              fetchSubledgerBalances:
                typeof fetchSubledgerBalances === 'function'
                  ? async (moduleKey, date) => runWithCurrentTraceSpan(
                    'accounting.subledger_balance.fetch',
                    {
                      moduleKey: String(moduleKey || '').slice(0, 80),
                      ledgerId: Number(ledgerId),
                    },
                    async () => {
                      recordCurrentTraceEvent('accounting.subledger.fetch.started', {
                        moduleKey: String(moduleKey || '').slice(0, 80),
                        ledgerId: Number(ledgerId),
                        asOfDate: String(date || asOfDate).slice(0, 10),
                      });
                      try {
                        const subledgerResult = await fetchSubledgerBalances(req, moduleKey, date, ledgerId);
                        recordCurrentTraceEvent('accounting.subledger.fetch.completed', {
                          moduleKey: String(moduleKey || '').slice(0, 80),
                          ledgerId: Number(ledgerId),
                          outcome: String(subledgerResult?.status || 'received').slice(0, 40),
                        });
                        return subledgerResult;
                      } catch (error) {
                        recordCurrentTraceEvent('accounting.subledger.fetch.failed', {
                          moduleKey: String(moduleKey || '').slice(0, 80),
                          ledgerId: Number(ledgerId),
                          code: error?.code || 'SUBLEDGER_FETCH_FAILED',
                        }, 'error');
                        throw error;
                      }
                    }
                  )
                  : null,
            });
            const statuses = {};
            for (const item of result.items || []) {
              const status = String(item.status || 'UNKNOWN');
              statuses[status] = (statuses[status] || 0) + 1;
            }
            recordCurrentTraceEvent('accounting.reconciliation.completed', { report: 'control_account_tie_out', ledgerId: Number(ledgerId), itemCount: (result.items || []).length, statuses });
            return result;
          }
        );
        res.json(report);
      } catch (err) {
        recordCurrentTraceEvent('accounting.reconciliation.failed', { report: 'control_account_tie_out', ledgerId: Number(ledgerId), code: err?.code || 'RECONCILIATION_FAILED' }, 'error');
        next(err);
      }
    }
  );

  // Issue #29: Dimensional Management Profitability (by Department / Project / Customer)
  router.get('/reports/dimensional-profitability', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const db = typeof resolveDb === 'function' ? resolveDb(req) : req.ctx?.db;
    const groupBy = String(req.query.groupBy || 'department').toLowerCase();
    if (!db) return res.json({ groupBy, rows: [] });

    let rows = [];
    if (groupBy === 'department') {
      rows = db
        .prepare(
          `SELECT COALESCE(d.name, 'Unassigned') AS dimensionName,
                  COALESCE(SUM(CASE WHEN a.type = 'income' THEN jl.credit_cents - jl.debit_cents ELSE 0 END), 0) AS revenueCents,
                  COALESCE(SUM(CASE WHEN a.type = 'expense' THEN jl.debit_cents - jl.credit_cents ELSE 0 END), 0) AS expenseCents
           FROM journal_lines jl
           JOIN journal_entries je ON je.id = jl.entry_id
           JOIN accounts a ON a.id = jl.account_id
           LEFT JOIN departments d ON d.id = jl.department_id
           WHERE je.ledger_id = ? AND a.type IN ('income', 'expense')
           GROUP BY COALESCE(d.name, 'Unassigned')
           ORDER BY revenueCents DESC`
        )
        .all(ledgerId)
        .map((r) => {
          const rev = Number(r.revenueCents || 0);
          const exp = Number(r.expenseCents || 0);
          const net = rev - exp;
          return {
            dimensionName: r.dimensionName,
            revenueCents: rev,
            expenseCents: exp,
            netProfitCents: net,
            marginPct: rev > 0 ? Number(((net / rev) * 100).toFixed(2)) : 0,
          };
        });
    } else if (groupBy === 'customer') {
      rows = db
        .prepare(
          `SELECT COALESCE(c.name, 'Unknown Customer') AS dimensionName,
                  COALESCE(SUM(i.total_cents), 0) AS revenueCents,
                  0 AS expenseCents
           FROM invoices i
           LEFT JOIN contacts c ON c.id = i.customer_id
           WHERE i.ledger_id = ? AND i.status != 'void'
           GROUP BY COALESCE(c.name, 'Unknown Customer')
           ORDER BY revenueCents DESC`
        )
        .all(ledgerId)
        .map((r) => ({
          dimensionName: r.dimensionName,
          revenueCents: Number(r.revenueCents || 0),
          expenseCents: 0,
          netProfitCents: Number(r.revenueCents || 0),
          marginPct: Number(r.revenueCents || 0) > 0 ? 100 : 0,
        }));
    }
    res.json({ ledgerId, groupBy, rows });
  });

  // Issue #29: Rolling Cash-Flow & Working-Capital Forecast (30/60/90 days)
  router.get('/reports/rolling-cashflow-forecast', requireAuth, requirePermission('ledger.view'), (req, res) => {
    const ledgerId = getLedgerId(req);
    const db = typeof resolveDb === 'function' ? resolveDb(req) : req.ctx?.db;
    const horizonDays = Math.max(7, Math.min(365, Number(req.query.horizonDays || 90)));
    const asOfDate = String(req.query.asOf || new Date().toISOString().slice(0, 10)).slice(0, 10);
    if (!db) return res.json({ asOfDate, horizonDays, currentCashCents: 0, buckets: [] });

    const cashRow = db
      .prepare(
        `SELECT COALESCE(SUM(jl.debit_cents - jl.credit_cents), 0) AS cashCents
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.entry_id
         JOIN accounts a ON a.id = jl.account_id
         WHERE je.ledger_id = ? AND a.subtype = 'cash_bank'`
      )
      .get(ledgerId);
    const currentCashCents = Number(cashRow?.cashCents || 0);

    const openAr = db
      .prepare("SELECT due_date AS dueDate, (total_cents - paid_cents) AS openCents FROM invoices WHERE ledger_id = ? AND status IN ('open', 'partial')")
      .all(ledgerId);
    const openAp = db
      .prepare("SELECT due_date AS dueDate, (total_cents - paid_cents) AS openCents FROM bills WHERE ledger_id = ? AND status IN ('open', 'partial')")
      .all(ledgerId);

    const baseMs = Date.parse(`${asOfDate}T00:00:00Z`);
    const windows = [30, 60, 90].filter((d) => d <= horizonDays);
    if (!windows.includes(horizonDays)) windows.push(horizonDays);

    let prevDays = -9999;
    let runningCash = currentCashCents;
    const buckets = windows.map((maxDays) => {
      const inflowsCents = openAr
        .filter((r) => {
          const diff = Math.floor((Date.parse(`${r.dueDate}T00:00:00Z`) - baseMs) / 86400000);
          return diff > prevDays && diff <= maxDays;
        })
        .reduce((s, r) => s + Number(r.openCents || 0), 0);
      const outflowsCents = openAp
        .filter((r) => {
          const diff = Math.floor((Date.parse(`${r.dueDate}T00:00:00Z`) - baseMs) / 86400000);
          return diff > prevDays && diff <= maxDays;
        })
        .reduce((s, r) => s + Number(r.openCents || 0), 0);
      const netFlowCents = inflowsCents - outflowsCents;
      runningCash += netFlowCents;
      const bucket = {
        horizonDays: maxDays,
        expectedInflowsCents: inflowsCents,
        expectedOutflowsCents: outflowsCents,
        netWorkingCapitalFlowCents: netFlowCents,
        projectedClosingCashCents: runningCash,
      };
      prevDays = maxDays;
      return bucket;
    });

    res.json({
      ledgerId,
      asOfDate,
      horizonDays,
      currentCashCents,
      projectedEndCashCents: runningCash,
      buckets,
    });
  });

  return router;
}
