/**
 * Entry.Assets Express Router (`apps/assets/app.js`).
 */

import { createModuleRouteAuthority } from '../../src/middleware/module-route-authority.js';
import { MODULE_ROUTE_RULES } from './route-authority.js';
import path from 'node:path';
import { createModuleMutationAuditMiddleware } from '../../src/models/shared/module-audit-adapter.js';
import { resolveTrustedProducerModuleGuid } from '../../src/models/shared/producer-module-identity.js';
import { mapOutboxRecoveryRows } from '../../packages/shared-outbox/recovery.js';
import { fileURLToPath } from 'node:url';
import { openAssetsDatabase } from './db.js';
import { createAssetsService, AssetsError } from './service.js';
import {
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
  verifyModuleDispatchHeader,
} from '../../packages/shared-config/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createAssetsApp({ express, dataDir, inMemory = false, resolveSystemSlug, requireAuth, requireAppAccess = null, requireSubrole = null, requireCapabilityNode = null, getLedgerId, resolveModuleGuid = (req, moduleType) => resolveTrustedProducerModuleGuid(req, moduleType, { catalogMode: Boolean(req?.system?.erpGuid) }) } = {}) {
  const router = express.Router();
  const dbCache = new Map();

  function getContext(req) {
    const slug = String(resolveSystemSlug?.(req) || 'default').trim().toLowerCase();
    let entry = dbCache.get(slug);
    if (!entry) {
      const dbPath = inMemory
        ? ':memory:'
        : path.join(path.resolve(dataDir || 'data'), 'apps', 'assets', `${slug}.db`);
      const assetsDb = openAssetsDatabase(dbPath);
      const service = createAssetsService(assetsDb);
      entry = { assetsDb, service };
      dbCache.set(slug, entry);
    }
    return entry;
  }

  function handleError(res, req, err) {
    if (err instanceof AssetsError) {
      return res.status(err.status).json({ error: err.message, code: err.code, requestId: req.requestId || null });
    }
    if (Number.isInteger(err?.status) && err?.code) {
      return res.status(err.status).json({ error: err.message, code: err.code, requestId: req.requestId || null });
    }
    return res.status(500).json({ error: err?.message || 'Internal assets error', requestId: req.requestId || null });
  }

  const authMw = requireAuth || ((_req, _res, next) => next());
  const appAccessMw =
    typeof requireAppAccess === 'function'
      ? requireAppAccess('assets', 'Entry.Assets')
      : (_req, _res, next) => next();
  const outboxReleaseMw =
    typeof requireSubrole === 'function'
      ? requireSubrole('assets:outbox:releaser')
      : (_req, res) => res.status(503).json({
        error: 'Assets outbox release authorisation is unavailable.',
        code: 'ASSETS_OUTBOX_GUARD_UNAVAILABLE',
      });

  router.use(express.static(PUBLIC_DIR));
  router.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'Entry.Assets', moduleKey: 'entry.assets', status: 'ok', timestamp: new Date().toISOString() });
  });

  router.use('/api/v1', authMw, appAccessMw, createModuleMutationAuditMiddleware({
    moduleKey: 'entry.assets',
    getDb: (req) => getContext(req).assetsDb,
  }));
  if (typeof requireCapabilityNode === 'function') {
    router.use(createModuleRouteAuthority({ moduleKey: 'entry.assets', rules: MODULE_ROUTE_RULES, requireCapabilityNode }));
  }

  router.get('/api/v1/assets', authMw, (req, res) => {
    try {
      const assets = getContext(req).assetsDb
        .prepare('SELECT id, book_id AS bookId, asset_code AS assetCode, name, asset_class AS assetClass, acquisition_date AS acquisitionDate, cost_cents AS costCents, residual_value_cents AS residualValueCents, useful_life_months AS usefulLifeMonths, depreciation_method AS depreciationMethod, accumulated_depreciation_cents AS accumulatedDepreciationCents, accumulated_impairment_cents AS accumulatedImpairmentCents, ledger_id AS ledgerId, source_project_id AS sourceProjectId, source_system AS sourceSystem, source_record_id AS sourceRecordId, source_version AS sourceVersion, source_event_id AS sourceEventId, depreciation_basis_cents AS depreciationBasisCents, status, disposed_date AS disposedDate FROM fixed_assets ORDER BY id DESC')
        .all()
        .map((a) => ({ ...a, netBookValueCents: a.status === 'ACTIVE' ? a.costCents - a.accumulatedDepreciationCents - a.accumulatedImpairmentCents : 0 }));
      res.json({ assets });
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
        return res.status(400).json({ error: 'Query parameter "asOf" must be a valid YYYY-MM-DD date.', code: 'ASSETS_INVALID_AS_OF_DATE' });
      }
      const parsedDate = new Date(`${rawAsOf}T00:00:00.000Z`);
      if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== rawAsOf) {
        return res.status(400).json({ error: 'Query parameter "asOf" is not a calendar-valid date.', code: 'ASSETS_INVALID_AS_OF_DATE' });
      }
      const asOfDate = rawAsOf;
      const rawGuid = req.query.moduleGuid || req.headers['x-module-guid'] || null;
      const moduleGuid = rawGuid ? String(rawGuid).trim() : null;
      if (moduleGuid && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(moduleGuid)) {
        return res.status(400).json({ error: 'moduleGuid must be a valid UUID when provided.', code: 'INVALID_MODULE_GUID' });
      }
      const rawLedger = req.query.ledgerId ?? req.headers['x-ledger-id'] ?? null;
      if (rawLedger === null || rawLedger === undefined || String(rawLedger).trim() === '') {
        return res.status(400).json({ error: 'An explicit authorized ledgerId is required for Assets reconciliation.', code: 'ASSETS_SCOPE_REQUIRED' });
      }
      const parsedLedgerId = Number(rawLedger);
      if (!Number.isSafeInteger(parsedLedgerId) || parsedLedgerId <= 0) {
        return res.status(400).json({ error: 'ledgerId must be a positive integer.', code: 'ASSETS_SCOPE_REQUIRED' });
      }
      let ledgerId;
      try {
        ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : parsedLedgerId;
      } catch (err) {
        return res.status(Number.isInteger(err?.status) ? err.status : 403).json({
          error: err?.message || 'The requested Assets ledger scope is not authorized.',
          code: err?.code || 'ASSETS_LEDGER_SCOPE_FORBIDDEN',
        });
      }
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0 || ledgerId !== parsedLedgerId) {
        return res.status(403).json({ error: 'The requested Assets ledger scope is not authorized.', code: 'ASSETS_LEDGER_SCOPE_FORBIDDEN' });
      }

      const queryBookId = req.query.bookId !== undefined && req.query.bookId !== '' ? String(req.query.bookId).trim() : null;
      const queryEntityId = req.query.entityId !== undefined && req.query.entityId !== '' ? String(req.query.entityId).trim() : null;
      const headerBookId = req.headers['x-book-id'] ? String(req.headers['x-book-id']).trim() : null;
      const headerEntityId = req.headers['x-entity-id'] ? String(req.headers['x-entity-id']).trim() : null;
      const suppliedScopes = [queryBookId, queryEntityId, headerBookId, headerEntityId].filter(Boolean);
      if (suppliedScopes.length === 0) {
        return res.status(400).json({ error: 'An explicit bookId or entityId scope is required for Assets reconciliation.', code: 'ASSETS_SCOPE_REQUIRED' });
      }
      if (new Set(suppliedScopes.map((scope) => scope.toLowerCase())).size > 1) {
        return res.status(422).json({ error: 'Supplied Assets book and entity scopes do not match.', code: 'ASSETS_SCOPE_MISMATCH' });
      }
      const requestedBookId = suppliedScopes[0];
      const entityId = requestedBookId;
      const { assetsDb } = getContext(req);
      const assetClauses = ['acquisition_date <= ?', 'ledger_id = ?', 'book_id = ?'];
      const assetParams = [asOfDate, ledgerId, entityId];
      const row = assetsDb.prepare(`
        SELECT COALESCE(SUM(CASE WHEN status = 'ACTIVE' THEN cost_cents - accumulated_depreciation_cents - accumulated_impairment_cents ELSE 0 END), 0) AS nbv,
               SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) AS cnt
        FROM fixed_assets WHERE ${assetClauses.join(' AND ')}
      `).get(...assetParams);
      const outboxClauses = ["o.effective_date <= ?", "o.status IN ('pending', 'failed')", 'o.ledger_id = ?', 'f.book_id = ?'];
      const outboxParams = [asOfDate, ledgerId, entityId];
      const pendingRows = assetsDb.prepare(`
        SELECT o.event_type AS eventType, o.payload_json AS payloadJson
        FROM asset_events_outbox o JOIN fixed_assets f ON f.id = o.asset_id
        WHERE ${outboxClauses.join(' AND ')}
      `).all(...outboxParams);
      let pendingNetCents = 0;
      for (const pending of pendingRows) {
        let p = {};
        try { p = JSON.parse(pending.payloadJson || '{}'); } catch { p = {}; }
        let delta = 0;
        if (pending.eventType === 'ASSET_CAPITALIZED') delta = Number(p.amountCents || 0);
        else if (pending.eventType === 'ASSET_DEPRECIATION_POSTED' || pending.eventType === 'ASSET_IMPAIRED') delta = -Number(p.amountCents || 0);
        else if (pending.eventType === 'ASSET_DISPOSED') delta = -Number(p.netBookValueCents ?? (Number(p.costCents || 0) - Number(p.accumulatedDepreciationCents || 0)));
        if (p.reversalOfLedgerEventId) delta = -delta;
        pendingNetCents += delta;
      }
      const nbvCents = Number(row?.nbv || 0);
      res.json({
        asOfDate,
        ledgerId,
        bookId: entityId,
        entityId,
        moduleKey: 'entry.assets',
        moduleGuid,
        balances: [{
          controlAccountRole: 'FIXED_ASSETS_NBV',
          subledgerBalanceCents: nbvCents,
          subledgerBalance: Number((nbvCents / 100).toFixed(2)),
          activeContractCount: Number(row?.cnt || 0),
          pendingOutboxCount: pendingRows.length,
          pendingOutboxNetCents: pendingNetCents,
          pendingOutboxNetAmount: Number((pendingNetCents / 100).toFixed(2)),
        }],
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/assets', authMw, (req, res) => {
    try {
      const body = req.body ?? {};
      const trustedBookId = String(req?.system?.slug || resolveSystemSlug?.(req) || req?._forcedSlug || 'default').trim();
      res.status(201).json(getContext(req).service.capitalizeAsset({
        ...body,
        bookId: body.bookId || trustedBookId,
        actor: req.user,
      }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/assets/:id/depreciate', authMw, (req, res) => {
    try {
      res.status(201).json(getContext(req).service.runMonthlyDepreciation({ ...(req.body ?? {}), assetId: req.params.id, actor: req.user }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/assets/:id/impair', authMw, (req, res) => {
    try {
      res.status(201).json(getContext(req).service.impairAsset({ ...(req.body ?? {}), assetId: req.params.id, actor: req.user }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/assets/events/:outboxEventId/reverse', authMw, (req, res) => {
    try {
      res.status(201).json(getContext(req).service.reverseAssetEvent({ ...(req.body ?? {}), outboxEventId: req.params.outboxEventId, actor: req.user }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/assets/:id/dispose', authMw, (req, res) => {
    try {
      res.json(getContext(req).service.disposeAsset({ ...(req.body ?? {}), assetId: req.params.id, actor: req.user }));
    } catch (err) {
      handleError(res, req, err);
    }
  });


  router.get('/api/v1/outbox', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
        return res.status(403).json({ error: 'An authorized ledger context is required for Assets outbox recovery.', code: 'ASSETS_OUTBOX_LEDGER_CONTEXT_REQUIRED' });
      }
      const status = String(req.query.status || '').trim();
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
      const db = getContext(req).assetsDb;
      const rows = db.prepare(`
        SELECT * FROM asset_events_outbox
        WHERE ledger_id = ? AND (? = '' OR status = ?)
        ORDER BY id DESC LIMIT ?
      `).all(ledgerId, status, status, limit);
      const events = mapOutboxRecoveryRows(rows);
      res.json({ events });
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
      const moduleGuid = resolveModuleGuid(req, 'assets');
      res.json(await getContext(req).service.dispatchAssetsOutbox({ erpBooksBaseUrl: baseUrl, authHeaders, ledgerId, moduleGuid }));
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      handleError(res, req, err);
    }
  });

  // Authenticated Payables-to-Assets capital purchase receiver (#1183 AC-03.1)
  router.post('/api/v1/capital-purchase-requests', authMw, (req, res) => {
    try {
      const payload = req.body ?? {};
      const verified = verifyModuleDispatchHeader(
        req.headers['x-entry-module-auth'],
        {
          moduleKey: String(req.headers['x-entry-module-key'] || payload.sourceSystem || ''),
          moduleGuid: String(req.headers['x-module-guid'] || ''),
          idempotencyKey: String(req.headers['x-idempotency-key'] || payload.idempotencyKey || ''),
        },
      );
      const result = getContext(req).service.receiveCapitalPurchaseRequest(payload, {
        trustedProducer: verified,
        actor: req.user,
      });
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/capital-purchase-requests', authMw, (req, res) => {
    try {
      res.json({ requests: getContext(req).service.listAcquisitionRequests({ status: req.query.status || '' }) });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/capital-purchase-requests/:id/capitalize', authMw, (req, res) => {
    try {
      const result = getContext(req).service.capitalizeAcquisitionRequest({
        ...(req.body ?? {}),
        requestId: req.params.id,
        actor: req.user,
      });
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/capital-purchase-requests/:id/reject', authMw, (req, res) => {
    try {
      res.json(getContext(req).service.rejectAcquisitionRequest({
        ...(req.body ?? {}),
        requestId: req.params.id,
        actor: req.user,
      }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.getServiceForRequest = (req) => getContext(req).service;

  router.closeAll = () => {
    for (const { assetsDb } of dbCache.values()) {
      try { assetsDb.close(); } catch { /* ignore */ }
    }
    dbCache.clear();
  };

  return router;
}
