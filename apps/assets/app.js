/**
 * Entry.Assets Express Router (`apps/assets/app.js`).
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAssetsDatabase } from './db.js';
import { createAssetsService, AssetsError } from './service.js';
import {
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
} from '../../packages/shared-config/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createAssetsApp({ express, dataDir, inMemory = false, resolveSystemSlug, requireAuth, requireAppAccess = null, getLedgerId } = {}) {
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
    return res.status(500).json({ error: err?.message || 'Internal assets error', requestId: req.requestId || null });
  }

  const authMw = requireAuth || ((_req, _res, next) => next());
  const appAccessMw =
    typeof requireAppAccess === 'function'
      ? requireAppAccess('assets', 'Entry.Assets')
      : (_req, _res, next) => next();

  router.use(express.static(PUBLIC_DIR));
  router.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'Entry.Assets', moduleKey: 'entry.assets', status: 'ok', timestamp: new Date().toISOString() });
  });

  router.use('/api/v1', authMw, appAccessMw);

  router.get('/api/v1/assets', authMw, (req, res) => {
    try {
      const assets = getContext(req).assetsDb
        .prepare('SELECT id, asset_code AS assetCode, name, asset_class AS assetClass, acquisition_date AS acquisitionDate, cost_cents AS costCents, residual_value_cents AS residualValueCents, useful_life_months AS usefulLifeMonths, depreciation_method AS depreciationMethod, accumulated_depreciation_cents AS accumulatedDepreciationCents, status, disposed_date AS disposedDate FROM fixed_assets ORDER BY id DESC')
        .all()
        .map((a) => ({ ...a, netBookValueCents: a.status === 'ACTIVE' ? a.costCents - a.accumulatedDepreciationCents : 0 }));
      res.json({ assets });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/reconciliation/control-balances', authMw, (req, res) => {
    try {
      const asOfDate = String(req.query.asOf || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const { assetsDb } = getContext(req);
      const row = assetsDb
        .prepare("SELECT COALESCE(SUM(cost_cents - accumulated_depreciation_cents), 0) AS nbv, COUNT(*) AS cnt FROM fixed_assets WHERE status = 'ACTIVE' AND acquisition_date <= ?")
        .get(asOfDate);
      const pendRow = assetsDb
        .prepare("SELECT COUNT(*) AS cnt FROM asset_events_outbox WHERE status IN ('pending', 'failed') AND effective_date <= ?")
        .get(asOfDate);
      const nbvCents = Number(row?.nbv || 0);
      res.json({
        asOfDate,
        moduleKey: 'entry.assets',
        moduleGuid: req.query.moduleGuid || req.headers['x-module-guid'] || null,
        balances: [
          {
            controlAccountRole: 'FIXED_ASSETS_NBV',
            subledgerBalanceCents: nbvCents,
            subledgerBalance: Number((nbvCents / 100).toFixed(2)),
            activeContractCount: Number(row?.cnt || 0),
            pendingOutboxCount: Number(pendRow?.cnt || 0),
            pendingOutboxNetCents: 0,
            pendingOutboxNetAmount: 0,
          },
        ],
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/assets', authMw, (req, res) => {
    try {
      res.status(201).json(getContext(req).service.capitalizeAsset(req.body ?? {}));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/assets/:id/depreciate', authMw, (req, res) => {
    try {
      res.status(201).json(getContext(req).service.runMonthlyDepreciation({ assetId: req.params.id, ...(req.body ?? {}) }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/assets/:id/dispose', authMw, (req, res) => {
    try {
      res.json(getContext(req).service.disposeAsset({ assetId: req.params.id, ...(req.body ?? {}) }));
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
      const events = rows.map((row) => ({
        sourceOutboxId: Number(row.id),
        idempotencyKey: row.idempotency_key,
        eventType: row.event_type,
        entityId: row.entity_id,
        ledgerId: Number(row.ledger_id),
        effectiveDate: row.effective_date,
        status: row.status,
        attempts: Number(row.attempts || 0),
        lastError: row.last_error || '',
        ledgerEventId: row.ledger_event_id == null ? null : Number(row.ledger_event_id),
        journalEntryId: row.journal_entry_id == null ? null : Number(row.journal_entry_id),
        requestId: row.request_id || null,
        postedAt: row.posted_at || null,
        createdAt: row.created_at,
      }));
      res.json({ events });
    } catch (err) {
      handleError(res, req, err);
    }
  });
  router.post('/api/v1/outbox/dispatch', authMw, async (req, res) => {
    try {
      const baseUrl = resolveTrustedErpBooksBaseUrl(req);
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) return res.status(403).json({ error: 'An authorized ledger context is required for outbox dispatch.', code: 'OUTBOX_LEDGER_CONTEXT_REQUIRED' });
      const authHeaders = {};
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      res.json(await getContext(req).service.dispatchAssetsOutbox({ erpBooksBaseUrl: baseUrl, authHeaders, ledgerId }));
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      handleError(res, req, err);
    }
  });

  router.closeAll = () => {
    for (const { assetsDb } of dbCache.values()) {
      try { assetsDb.close(); } catch { /* ignore */ }
    }
    dbCache.clear();
  };

  return router;
}
