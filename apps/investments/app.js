/**
 * Entry.Investments Express Router (`apps/investments/app.js`).
 */

import path from 'node:path';
import { createModuleMutationAuditMiddleware } from '../../src/models/shared/module-audit-adapter.js';
import { resolveTrustedProducerModuleGuid } from '../../src/models/shared/producer-module-identity.js';
import { fileURLToPath } from 'node:url';
import { openInvestmentsDatabase } from './db.js';
import { createInvestmentsService, InvestmentsError } from './service.js';
import {
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
} from '../../packages/shared-config/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createInvestmentsApp({ express, dataDir, inMemory = false, resolveSystemSlug, requireAuth, requireAppAccess = null, requireSubrole = null, getLedgerId, resolveModuleGuid = (req, moduleType) => resolveTrustedProducerModuleGuid(req, moduleType, { catalogMode: Boolean(req?.system?.erpGuid) }) } = {}) {
  const router = express.Router();
  const dbCache = new Map();

  function getContext(req) {
    const slug = String(req?._forcedSlug || resolveSystemSlug?.(req) || 'default').trim().toLowerCase();
    let entry = dbCache.get(slug);
    if (!entry) {
      const dbPath = inMemory
        ? ':memory:'
        : path.join(path.resolve(dataDir || 'data'), 'apps', 'investments', `${slug}.db`);
      const investmentsDb = openInvestmentsDatabase(dbPath);
      const service = createInvestmentsService(investmentsDb);
      entry = { investmentsDb, service };
      dbCache.set(slug, entry);
    }
    return entry;
  }

  function handleError(res, req, err) {
    if (err instanceof InvestmentsError) {
      return res.status(err.status).json({ error: err.message, code: err.code, requestId: req.requestId || null });
    }
    if (Number.isInteger(err?.status) && err?.code) {
      return res.status(err.status).json({ error: err.message, code: err.code, requestId: req.requestId || null });
    }
    return res.status(500).json({ error: err?.message || 'Internal investments error', requestId: req.requestId || null });
  }

  const authMw = requireAuth || ((_req, _res, next) => next());
  const appAccessMw =
    typeof requireAppAccess === 'function'
      ? requireAppAccess('investments', 'Entry.Investments')
      : (_req, _res, next) => next();
  const outboxReleaseMw =
    typeof requireSubrole === 'function'
      ? requireSubrole('investments:outbox:releaser')
      : (_req, res) => res.status(503).json({
        error: 'Investments outbox release authorisation is unavailable.',
        code: 'INVESTMENTS_OUTBOX_GUARD_UNAVAILABLE',
      });

  router.use(express.static(PUBLIC_DIR));
  router.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'Entry.Investments', moduleKey: 'entry.investments', status: 'ok', timestamp: new Date().toISOString() });
  });

  router.use('/api/v1', authMw, appAccessMw, createModuleMutationAuditMiddleware({
    moduleKey: 'entry.investments',
    getDb: (req) => getContext(req).investmentsDb,
  }));

  router.get('/api/v1/securities', authMw, (req, res) => {
    try {
      const rows = getContext(req).investmentsDb
        .prepare(`
          SELECT id, book_id AS bookId, ticker, name, asset_class AS assetClass,
                 exchange_code AS exchangeCode, currency
          FROM investment_securities
          ORDER BY ticker ASC
        `)
        .all();
      res.json({ securities: rows });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/securities', authMw, (req, res) => {
    try {
      res.status(201).json({ security: getContext(req).service.createSecurity(req.body ?? {}) });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/trades/buy', authMw, (req, res) => {
    try {
      res.status(201).json(getContext(req).service.recordBuyTrade({ ...(req.body ?? {}), actor: req.user }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/trades/sell', authMw, (req, res) => {
    try {
      res.status(201).json(getContext(req).service.recordSellTrade({ ...(req.body ?? {}), actor: req.user }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/reconciliation/control-balances', authMw, (req, res) => {
    try {
      const asOfDate = String(req.query.asOf || new Date().toISOString().slice(0, 10)).slice(0, 10);
      res.json(getContext(req).service.getControlBalances({ asOfDate, moduleGuid: req.headers['x-module-guid'] || null }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/outbox/dispatch', authMw, outboxReleaseMw, async (req, res) => {
    try {
      const baseUrl = resolveTrustedErpBooksBaseUrl(req);
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) return res.status(403).json({ error: 'An authorized ledger context is required for outbox dispatch.', code: 'OUTBOX_LEDGER_CONTEXT_REQUIRED' });
      const authHeaders = {};
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      const moduleGuid = resolveModuleGuid(req, 'investments');
      res.json(await getContext(req).service.dispatchInvestmentsOutbox({ erpBooksBaseUrl: baseUrl, authHeaders, ledgerId, moduleGuid }));
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      handleError(res, req, err);
    }
  });

  router.getControlBalancesForSlug = (slug, { asOfDate, moduleGuid = null } = {}) => {
    const ctx = getContext({ _forcedSlug: slug });
    return ctx.service.getControlBalances({ asOfDate, moduleGuid });
  };

  router.closeAll = () => {
    for (const { investmentsDb } of dbCache.values()) {
      try { investmentsDb.close(); } catch { /* ignore */ }
    }
    dbCache.clear();
  };

  return router;
}
