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
  getLedgerId,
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
    res.json({ ok: true, service: 'Entry.Payables', moduleKey: 'entry.books.ap', status: 'ok', timestamp: new Date().toISOString() });
  });

  router.use('/api/v1', authMw, appAccessMw);

  router.get('/api/v1/suppliers', authMw, (req, res) => {
    try {
      const suppliers = getContext(req).payablesDb.prepare('SELECT * FROM suppliers ORDER BY id DESC').all();
      res.json({ suppliers });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/invoices', authMw, (req, res) => {
    try {
      const invoices = getContext(req).payablesDb.prepare('SELECT * FROM supplier_invoices ORDER BY id DESC LIMIT 100').all();
      res.json({ invoices });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/payment-batches', authMw, (req, res) => {
    try {
      const batches = getContext(req).payablesDb.prepare('SELECT * FROM payment_batches ORDER BY id DESC LIMIT 50').all();
      res.json({ batches });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/reconciliation/control-balances', authMw, (req, res) => {
    try {
      const asOfDate = String(req.query.asOf || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const { payablesDb } = getContext(req);
      const openRow = payablesDb
        .prepare("SELECT COALESCE(SUM(total_cents), 0) AS bal, COUNT(*) AS cnt FROM supplier_invoices WHERE status != 'PAID' AND invoice_date <= ?")
        .get(asOfDate);
      const pendRow = payablesDb
        .prepare("SELECT COUNT(*) AS cnt FROM payables_events_outbox WHERE status IN ('pending', 'failed') AND effective_date <= ?")
        .get(asOfDate);
      const balCents = Number(openRow?.bal || 0);
      res.json({
        asOfDate,
        moduleKey: 'entry.books.ap',
        moduleGuid: req.query.moduleGuid || req.headers['x-module-guid'] || null,
        balances: [
          {
            controlAccountRole: 'ACCOUNTS_PAYABLE',
            subledgerBalanceCents: balCents,
            subledgerBalance: Number((balCents / 100).toFixed(2)),
            activeContractCount: Number(openRow?.cnt || 0),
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


  router.get('/api/v1/outbox', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
        return res.status(403).json({ error: 'An authorized ledger context is required for Payables outbox recovery.', code: 'PAYABLES_OUTBOX_LEDGER_CONTEXT_REQUIRED' });
      }
      const status = String(req.query.status || '').trim();
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
      const db = getContext(req).payablesDb;
      const rows = db.prepare(`
        SELECT * FROM payables_events_outbox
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
      const authHeaders = {};
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
        return res.status(403).json({ error: 'An authorized ledger context is required for Payables accounting events.', code: 'PAYABLES_LEDGER_CONTEXT_REQUIRED' });
      }
      const out = await getContext(req).service.dispatchPayablesOutbox({ erpBooksBaseUrl: baseUrl, authHeaders, ledgerId });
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
