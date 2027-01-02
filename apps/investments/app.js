/**
 * Entry.Investments Express Router (`apps/investments/app.js`).
 */

import { createModuleRouteAuthority } from '../../src/middleware/module-route-authority.js';
import { MODULE_ROUTE_RULES } from './route-authority.js';
import path from 'node:path';
import { createModuleMutationAuditMiddleware } from '../../src/models/shared/module-audit-adapter.js';
import { resolveTrustedProducerModuleGuid } from '../../src/models/shared/producer-module-identity.js';
import { fileURLToPath } from 'node:url';
import { openInvestmentsDatabase } from './db.js';
import { createInvestmentsService, InvestmentsError } from './service.js';
import { evaluateCrossModuleAuthority } from '../../src/models/shared/cross-module-security.js';
import {
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
} from '../../packages/shared-config/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createInvestmentsApp({ express, dataDir, inMemory = false, resolveSystemSlug, requireAuth, requireAppAccess = null, requireSubrole = null, requireCapabilityNode = null, getLedgerId, resolveModuleGuid = (req, moduleType) => resolveTrustedProducerModuleGuid(req, moduleType, { catalogMode: Boolean(req?.system?.erpGuid) }) } = {}) {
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
  if (typeof requireCapabilityNode === 'function') {
    router.use(createModuleRouteAuthority({ moduleKey: 'entry.investments', rules: MODULE_ROUTE_RULES, requireCapabilityNode }));
  }

  function verifySecuritiesReadScope(req, res) {
    const rawEnvelope = req.headers['x-entry-security-envelope'];
    if (rawEnvelope) {
      const decision = evaluateCrossModuleAuthority({
        envelopeHeader: rawEnvelope,
        legacyModuleAuthHeader: '',
        expectedRecipientModule: 'entry.investments',
        expectedCapability: 'loans:hedge_instrument:read',
        producerModule: 'entry.loans',
        producerGuid: req.headers['x-module-guid'] || '',
        idempotencyKey: req.headers['idempotency-key'] || '',
        tenantErpGuid: req.identityContext?.tenantErpGuid || req.system?.erpGuid || '',
        ledgerId: req.headers['x-ledger-id'] ? Number(req.headers['x-ledger-id']) : null,
        transport: 'sync',
        allowLegacyV1: false,
      });
      if (!decision.allowed) {
        res.status(decision.status || 403).json({ error: decision.reason, code: decision.code });
        return false;
      }
      req.crossModuleAuth = decision;
    }
    return true;
  }

  function verifySecurityBookScope(req, res, security) {
    const trustedBook = String(resolveSystemSlug?.(req) || req?.system?.slug || req?._forcedSlug || 'default').trim();
    const requested = [req.query.bookId, req.query.entityId, req.headers['x-book-id'], req.headers['x-entity-id']]
      .filter((value) => value !== undefined && value !== null && String(value).trim() !== '')
      .map((value) => String(value).trim());
    if (requested.some((value) => value.toLowerCase() !== trustedBook.toLowerCase())) {
      res.status(403).json({ error: 'Requested Investments book or entity scope is not authorized.', code: 'INVESTMENTS_INSTRUMENT_SCOPE_FORBIDDEN' });
      return false;
    }
    if (String(security.bookId || '').toLowerCase() !== trustedBook.toLowerCase()) {
      res.status(403).json({ error: 'Investments instrument belongs to a different book or entity.', code: 'INVESTMENTS_INSTRUMENT_SCOPE_FORBIDDEN' });
      return false;
    }
    return true;
  }

  router.get('/api/v1/securities', authMw, (req, res) => {
    try {
      const rows = getContext(req).investmentsDb
        .prepare(`
          SELECT id, book_id AS bookId, ticker, name, asset_class AS assetClass,
                 exchange_code AS exchangeCode, currency, instrument_type AS instrumentType,
                 lifecycle_status AS lifecycleStatus, effective_from AS effectiveFrom,
                 effective_to AS effectiveTo, version, updated_at AS updatedAt
          FROM investment_securities
          ORDER BY ticker ASC
        `)
        .all();
      res.json({ securities: rows });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/securities/:id', authMw, (req, res) => {
    try {
      if (!verifySecuritiesReadScope(req, res)) return;
      const security = getContext(req).service.getSecurity(req.params.id);
      if (!verifySecurityBookScope(req, res, security)) return;
      res.json({ instrument: security });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.put('/api/v1/securities/:id', authMw, (req, res) => {
    try {
      if (!verifySecuritiesReadScope(req, res)) return;
      const existing = getContext(req).service.getSecurity(req.params.id);
      if (!verifySecurityBookScope(req, res, existing)) return;
      res.json({ instrument: getContext(req).service.updateSecurityLifecycle(req.params.id, req.body ?? {}) });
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
      const rawAsOf = req.query.asOf !== undefined && req.query.asOf !== ''
        ? String(req.query.asOf).trim()
        : new Date().toISOString().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rawAsOf)) {
        return res.status(400).json({ error: 'Query parameter "asOf" must be a valid YYYY-MM-DD date.', code: 'INVESTMENTS_INVALID_AS_OF_DATE' });
      }
      const parsedDate = new Date(`${rawAsOf}T00:00:00.000Z`);
      if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== rawAsOf) {
        return res.status(400).json({ error: 'Query parameter "asOf" is not a calendar-valid date.', code: 'INVESTMENTS_INVALID_AS_OF_DATE' });
      }
      const rawGuid = req.query.moduleGuid || req.headers['x-module-guid'] || null;
      const moduleGuid = rawGuid ? String(rawGuid).trim() : null;
      if (moduleGuid && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(moduleGuid)) {
        return res.status(400).json({ error: 'moduleGuid must be a valid UUID when provided.', code: 'INVESTMENTS_INVALID_MODULE_GUID' });
      }

      const rawLedger = req.query.ledgerId ?? req.headers['x-ledger-id'] ?? null;
      if (rawLedger === null || rawLedger === undefined || String(rawLedger).trim() === '') {
        return res.status(400).json({ error: 'An explicit authorized ledgerId is required for Investments reconciliation.', code: 'INVESTMENTS_SCOPE_REQUIRED' });
      }
      const parsedLedgerId = Number(rawLedger);
      if (!Number.isSafeInteger(parsedLedgerId) || parsedLedgerId <= 0) {
        return res.status(400).json({ error: 'ledgerId must be a positive integer.', code: 'INVESTMENTS_SCOPE_REQUIRED' });
      }
      let ledgerId;
      try {
        ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : parsedLedgerId;
      } catch (err) {
        return res.status(Number.isInteger(err?.status) ? err.status : 403).json({
          error: err?.message || 'The requested Investments ledger scope is not authorized.',
          code: err?.code || 'INVESTMENTS_LEDGER_SCOPE_FORBIDDEN',
        });
      }
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0 || ledgerId !== parsedLedgerId) {
        return res.status(403).json({ error: 'The requested Investments ledger scope is not authorized.', code: 'INVESTMENTS_LEDGER_SCOPE_FORBIDDEN' });
      }

      const trustedBookId = String(resolveSystemSlug?.(req) || req?.system?.slug || 'default').trim();
      const queryBookId = req.query.bookId !== undefined && req.query.bookId !== '' ? String(req.query.bookId).trim() : null;
      const queryEntityId = req.query.entityId !== undefined && req.query.entityId !== '' ? String(req.query.entityId).trim() : null;
      const headerBookId = req.headers['x-book-id'] ? String(req.headers['x-book-id']).trim() : null;
      const headerEntityId = req.headers['x-entity-id'] ? String(req.headers['x-entity-id']).trim() : null;
      const suppliedScopes = [queryBookId, queryEntityId, headerBookId, headerEntityId].filter(Boolean);
      if (suppliedScopes.length === 0) {
        return res.status(400).json({ error: 'An explicit bookId or entityId scope is required for Investments reconciliation.', code: 'INVESTMENTS_SCOPE_REQUIRED' });
      }
      if (new Set(suppliedScopes.map((s) => s.toLowerCase())).size > 1) {
        return res.status(422).json({ error: 'Supplied Investments book and entity scopes do not match.', code: 'INVESTMENTS_SCOPE_MISMATCH' });
      }
      const requestedBookId = suppliedScopes[0];
      if (requestedBookId.toLowerCase() !== trustedBookId.toLowerCase()) {
        return res.status(403).json({ error: 'The requested Investments book scope is not authorized.', code: 'INVESTMENTS_BOOK_SCOPE_FORBIDDEN' });
      }

      res.json(getContext(req).service.getControlBalances({
        asOfDate: rawAsOf,
        moduleGuid,
        bookId: trustedBookId,
        ledgerId,
        entityId: trustedBookId,
      }));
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

  router.getControlBalancesForSlug = (slug, { asOfDate, moduleGuid = null, bookId = slug, ledgerId = 1 } = {}) => {
    const ctx = getContext({ _forcedSlug: slug });
    return ctx.service.getControlBalances({ asOfDate, moduleGuid, bookId, ledgerId, entityId: bookId });
  };

  router.closeAll = () => {
    for (const { investmentsDb } of dbCache.values()) {
      try { investmentsDb.close(); } catch { /* ignore */ }
    }
    dbCache.clear();
  };

  return router;
}
