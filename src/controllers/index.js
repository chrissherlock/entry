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
import { createTaxRouter } from './tax.js';
import { createFxRouter } from './fx.js';
import { createNovatedLeaseRouter } from './novated-lease.js';
import { createTutorialsRouter } from './tutorials.js';
import { createAccountingCommandsRouter } from './accounting-commands.js';
import { createIntegrationsRouter } from './integrations.js';
import { createDimensionsRouter } from './dimensions.js';
import { createPostingRulesRouter } from './posting-rules.js';
import { createCoreRouter } from './core.js';
import { createEntryCoreService, openCoreDatabase } from '../models/core/index.js';
import { createLegalEntityAdministrationRouter } from './legal-entity-administration.js';
import { createCommercialRouter } from './commercial.js';
import { createLegacyOperationalGuard } from '../middleware/legacy-operational-deprecation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OPENAPI_V1_PATH = path.resolve(__dirname, '..', '..', 'docs', 'openapi', 'v1.json');

export function createApiV1Router(deps) {
  const router = deps.express.Router();
  const inheritedCoreService = deps.coreService || deps.catalog?.getCoreService?.() || null;
  const ownsCoreService = !inheritedCoreService;
  const coreDbPath = deps.dataDir ? path.join(path.resolve(deps.dataDir), 'core.db') : ':memory:';
  const coreService = inheritedCoreService || createEntryCoreService(openCoreDatabase(coreDbPath));
  const sharedDeps = { ...deps, coreService };
  if (typeof sharedDeps.catalog?.setCoreCurrencyProvisioner === 'function') {
    sharedDeps.catalog.setCoreCurrencyProvisioner(coreService);
  }

  router.get('/meta', (_req, res) => {
    res.json({ apiVersion: '1', status: 'ok' });
  });

  router.get('/openapi.json', (_req, res) => {
    const raw = fs.readFileSync(OPENAPI_V1_PATH, 'utf8');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(raw);
  });

  router.use(createLegacyOperationalGuard());
  router.use(createAuthRouter(sharedDeps));
  router.use(createTokensRouter(sharedDeps));
  router.use(createCatalogRouter(sharedDeps));
  router.use(createSettingsRouter(sharedDeps));
  router.use(createLedgerRouter(sharedDeps));
  router.use(createReportsRouter(sharedDeps));
  router.use(createReconciliationsRouter(sharedDeps));
  router.use(createBudgetsRouter(sharedDeps));
  router.use(createPeriodsRouter(sharedDeps));
  const disableLegacyRoutes = process.env.ENTRY_DISABLE_LEGACY_OPERATIONAL_ROUTES === '1';
  if (!disableLegacyRoutes) {
    router.use(createAssetsRouter(sharedDeps));
    router.use(createPayablesRouter(sharedDeps));
    router.use(createReceivablesRouter(sharedDeps));
    router.use(createApprovalsRouter(sharedDeps));
    router.use(createNovatedLeaseRouter(sharedDeps));
  }
  router.use(createTaxRouter(sharedDeps));
  router.use(createFxRouter(sharedDeps));
  router.use(createTutorialsRouter(sharedDeps));
  router.use(createAccountingCommandsRouter(sharedDeps));
  router.use(createIntegrationsRouter(sharedDeps));
  router.use(createDimensionsRouter(sharedDeps));
  router.use(createPostingRulesRouter(sharedDeps));
  router.use(createLegalEntityAdministrationRouter(sharedDeps));
  const coreRouter = createCoreRouter(sharedDeps);
  router.use(coreRouter);
  router.closeAll = () => {
    coreRouter.closeAll?.();
    if (ownsCoreService) {
      try { coreService.db.close(); } catch { /* best-effort shared Core shutdown */ }
    }
  };
  if (!disableLegacyRoutes) {
    router.use(createCommercialRouter(sharedDeps));
  }

  return router;
}
