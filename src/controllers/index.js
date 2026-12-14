/**
 * Aggregates all versioned `/api/v1/*` domain sub-routers (Entry.Books,
 * Posting Rules, Entry.Core `/api/v1/core/*`, Catalog Admin, and ERP Admin)
 * alongside `/meta`, `/openapi.json`, and the RFC 8594 legacy operational
 * deprecation/write-freeze guard (`#64`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
import { createIntegrationsRouter } from './integrations.js';
import { createDimensionsRouter } from './dimensions.js';
import { createPostingRulesRouter } from './posting-rules.js';
import { createCoreRouter } from './core.js';
import { createCommercialRouter } from './commercial.js';
import { createLegacyOperationalGuard } from '../middleware/legacy-operational-deprecation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OPENAPI_V1_PATH = path.resolve(__dirname, '..', '..', 'docs', 'openapi', 'v1.json');

export function createApiV1Router(deps) {
  const router = deps.express.Router();

  router.get('/meta', (_req, res) => {
    res.json({ apiVersion: '1', status: 'ok' });
  });

  router.get('/openapi.json', (_req, res) => {
    const raw = fs.readFileSync(OPENAPI_V1_PATH, 'utf8');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(raw);
  });

  router.use(createLegacyOperationalGuard());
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
  const disableLegacyRoutes = process.env.ENTRY_DISABLE_LEGACY_OPERATIONAL_ROUTES === '1';
  if (!disableLegacyRoutes) {
    router.use(createInventoryRouter(deps));
    router.use(createPayrollRouter(deps));
  }
  router.use(createTaxRouter(deps));
  router.use(createFxRouter(deps));
  if (!disableLegacyRoutes) {
    router.use(createLoanAuditRouter(deps));
    router.use(createNovatedLeaseRouter(deps));
  }
  router.use(createTutorialsRouter(deps));
  router.use(createAccountingCommandsRouter(deps));
  router.use(createIntegrationsRouter(deps));
  router.use(createDimensionsRouter(deps));
  router.use(createPostingRulesRouter(deps));
  router.use(createCoreRouter(deps));
  router.use(createCommercialRouter(deps));

  return router;
}
