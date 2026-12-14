/**
 * Entry.Payables Express Router (`apps/payables/app.js`).
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPayablesDatabase } from './db.js';
import { createPayablesService, PayablesError } from './service.js';
import {
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
} from '../../packages/shared-config/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createPayablesApp({
  express,
  dataDir,
  inMemory = false,
  resolveSystemSlug,
  requireAuth,
  requireAppAccess = null,
} = {}) {
  const router = express.Router();
  const dbCache = new Map();

  function getContext(req) {
    const slug = String(resolveSystemSlug?.(req) || 'default').trim().toLowerCase();
    let entry = dbCache.get(slug);
    if (!entry) {
      const dbPath = inMemory
        ? ':memory:'
        : path.join(path.resolve(dataDir || 'data'), 'apps', 'payables', `${slug}.db`);
      const payablesDb = openPayablesDatabase(dbPath);
      const service = createPayablesService(payablesDb);
      entry = { payablesDb, service };
      dbCache.set(slug, entry);
    }
    return entry;
  }

  function handleError(res, req, err) {
    if (err instanceof PayablesError) {
      return res.status(err.status).json({ error: err.message, code: err.code, requestId: req.requestId || null });
    }
    return res.status(500).json({ error: err?.message || 'Internal payables error', requestId: req.requestId || null });
  }

  const authMw = requireAuth || ((_req, _res, next) => next());
  const appAccessMw =
    typeof requireAppAccess === 'function'
      ? requireAppAccess('payables', 'Entry.Payables')
      : (_req, _res, next) => next();

  router.use(express.static(PUBLIC_DIR));
  router.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  router.get('/health', (_req, res) => {
    res.json({ service: 'Entry.Payables', moduleKey: 'entry.books.ap', status: 'ok', timestamp: new Date().toISOString() });
  });

  router.use('/api/v1', authMw, appAccessMw);

  router.post('/api/v1/suppliers', authMw, (req, res) => {
    try {
      const supplier = getContext(req).service.createSupplier(req.body ?? {});
      res.status(201).json({ supplier });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/purchase-orders', authMw, (req, res) => {
    try {
      const po = getContext(req).service.createPurchaseOrder(req.body ?? {});
      res.status(201).json({ purchaseOrder: po });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/receipts', authMw, (req, res) => {
    try {
      const receipt = getContext(req).service.recordReceipt(req.body ?? {});
      res.status(201).json({ receipt });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/invoices', authMw, (req, res) => {
    try {
      const result = getContext(req).service.captureAndMatchInvoice(req.body ?? {});
      res.status(201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/payment-batches', authMw, (req, res) => {
    try {
      // Strip client-supplied actor fields and derive exclusively from req.user (Issue #71)
      const { preparedBy: _ignoredPrep, approvedBy: _ignoredAppr, approverId: _ignoredApprId, ...safeBody } = req.body ?? {};
      const batch = getContext(req).service.createPaymentBatch({
        ...safeBody,
        preparedBy: req.user?.username || 'ap.processor',
      });
      res.status(201).json({ batch });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/payment-batches/:id/approve', authMw, (req, res) => {
    try {
      const batch = getContext(req).service.approvePaymentBatch({
        batchId: req.params.id,
        approverId: req.user?.username || 'ap.approver',
      });
      res.json({ batch });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/outbox/dispatch', authMw, async (req, res) => {
    try {
      const baseUrl = resolveTrustedErpBooksBaseUrl(req);
      const authHeaders = { 'X-Requested-With': 'fetch' };
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      const out = await getContext(req).service.dispatchPayablesOutbox({ erpBooksBaseUrl: baseUrl, authHeaders });
      res.json(out);
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      handleError(res, req, err);
    }
  });

  router.closeAll = () => {
    for (const { payablesDb } of dbCache.values()) {
      try { payablesDb.close(); } catch { /* ignore */ }
    }
    dbCache.clear();
  };

  return router;
}
