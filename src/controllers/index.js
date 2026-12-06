/**
 * Aggregates all versioned v1 API domain sub-routers under a single Express
 * router instance alongside the `/meta` health/version endpoint.
 */

import { createAuthRouter } from './auth.js';
import { createTokensRouter } from './tokens.js';
import { createCatalogRouter } from './catalog.js';
import { createSettingsRouter } from './settings.js';
import { createLedgerRouter } from './ledger.js';
import { createReportsRouter } from './reports.js';
import { createReconciliationsRouter } from './reconciliations.js';
import { createBudgetsRouter } from './budgets.js';
import { createPeriodsRouter } from './periods.js';
import { createAssetsRouter } from './assets.js';
import { createPayablesRouter } from './payables.js';
import { createReceivablesRouter } from './receivables.js';
import { createApprovalsRouter } from './approvals.js';
import { createInventoryRouter } from './inventory.js';
import { createPayrollRouter } from './payroll.js';
import { createTaxRouter } from './tax.js';
import { createFxRouter } from './fx.js';
import { createLoanAuditRouter } from './loan-audit.js';
import { createNovatedLeaseRouter } from './novated-lease.js';
import { createTutorialsRouter } from './tutorials.js';
import { createAccountingCommandsRouter } from './accounting-commands.js';

export function createApiV1Router(deps) {
  const router = deps.express.Router();

  router.get('/meta', (_req, res) => {
    res.json({ apiVersion: '1', status: 'ok' });
  });

  router.use(createAuthRouter(deps));
  router.use(createTokensRouter(deps));
  router.use(createCatalogRouter(deps));
  router.use(createSettingsRouter(deps));
  router.use(createLedgerRouter(deps));
  router.use(createReportsRouter(deps));
  router.use(createReconciliationsRouter(deps));
  router.use(createBudgetsRouter(deps));
  router.use(createPeriodsRouter(deps));
  router.use(createAssetsRouter(deps));
  router.use(createPayablesRouter(deps));
  router.use(createReceivablesRouter(deps));
  router.use(createApprovalsRouter(deps));
  router.use(createInventoryRouter(deps));
  router.use(createPayrollRouter(deps));
  router.use(createTaxRouter(deps));
  router.use(createFxRouter(deps));
  router.use(createLoanAuditRouter(deps));
  router.use(createNovatedLeaseRouter(deps));
  router.use(createTutorialsRouter(deps));
  router.use(createAccountingCommandsRouter(deps));

  return router;
}
