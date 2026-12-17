/**
 * Entry.Receivables Express application (`apps/receivables/app.js`).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openReceivablesDatabase } from './db.js';
import { createReceivablesService, ReceivablesError } from './service.js';
import {
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
} from '../../packages/shared-config/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createReceivablesApp({
  express,
  dataDir,
  inMemory = false,
  resolveSystemSlug,
  requireAuth,
  requireAppAccess = null,
  getLedgerId = null,
} = {}) {
  const router = express.Router();
  const dbCache = new Map();

  function normalizeSlug(raw) {
    const slug = String(raw || 'default').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
    return slug || 'default';
  }

  function getContextForSlug(rawSlug) {
    const slug = normalizeSlug(rawSlug);
    let entry = dbCache.get(slug);
    if (!entry) {
      const dbPath = inMemory
        ? ':memory:'
        : path.join(path.resolve(dataDir || 'data'), 'apps', 'receivables', `${slug}.db`);
      const receivablesDb = openReceivablesDatabase(dbPath);
      entry = { receivablesDb, service: createReceivablesService(receivablesDb) };
      dbCache.set(slug, entry);
    }
    return entry;
  }

  function getContext(req) {
    return getContextForSlug(resolveSystemSlug?.(req) || 'default');
  }

  function ledgerIdFor(req) {
    return typeof getLedgerId === 'function' ? getLedgerId(req) : 1;
  }

  function handleError(res, req, err) {
    if (err instanceof ReceivablesError) {
      return res.status(err.status).json({
        error: err.message, code: err.code,
        ...(err.details ? { details: err.details } : {}),
        requestId: req.requestId || null,
      });
    }
    if (err instanceof UntrustedServiceUrlError) {
      return res.status(400).json({ error: err.message, code: 'UNTRUSTED_BOOKS_URL', requestId: req.requestId || null });
    }
    return res.status(500).json({
      error: err?.message || 'Internal receivables error',
      requestId: req.requestId || null,
    });
  }

  function getModuleGrant(req) {
    const store = req.ctx?.erpStore || null;
    if (!store || !req.user?.id) return null;
    return store.getUserGrants(req.user.id)?.modules?.receivables || null;
  }

  function requireDomainRole(allowedRoles, { legacyRoles = [] } = {}) {
    return (req, res, next) => {
      const globalRole = String(req.user?.role || '').toLowerCase();
      if (req.user?.activeDuty === 'admin' || ['admin', 'owner'].includes(globalRole)) return next();
      const grant = getModuleGrant(req);
      const operationalRole = String(grant?.operationalRole || '').toLowerCase();
      if (operationalRole === 'owner') return next();
      if (operationalRole === 'approver' && allowedRoles.includes('ar_approver')) return next();
      const domainRole = String(grant?.domainRole || '').toLowerCase();
      if (allowedRoles.includes(domainRole) || legacyRoles.includes(globalRole)) return next();
      return res.status(403).json({
        error: `One of these Receivables roles is required: ${allowedRoles.join(', ')}.`,
        code: 'RECEIVABLES_DOMAIN_ROLE_REQUIRED',
      });
    };
  }

  const authMw = requireAuth || ((_req, _res, next) => next());
  const appAccessMw = typeof requireAppAccess === 'function'
    ? requireAppAccess('receivables', 'Entry.Receivables')
    : (_req, _res, next) => next();

  router.use(express.static(PUBLIC_DIR));
  router.get('/', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));
  router.get('/health', (_req, res) => {
    res.json({
      ok: true, service: 'Entry.Receivables', moduleKey: 'entry.books.ar',
      status: 'ok', timestamp: new Date().toISOString(),
    });
  });

  router.use('/api/v1', authMw, appAccessMw);

  router.get('/api/v1/customers', (req, res) => {
    try {
      const { service } = getContext(req);
      res.json({ customers: service.listCustomers(ledgerIdFor(req), {
        status: req.query.status || null, search: req.query.search || '',
      }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/customers', requireDomainRole(['ar_billing_clerk'], { legacyRoles: ['ar_specialist', 'bookkeeper'] }), (req, res) => {
    try {
      const { service } = getContext(req);
      const customer = service.createCustomer({
        ...(req.body || {}),
        ledgerId: ledgerIdFor(req),
      });
      res.status(201).json({ customer, requestId: req.requestId || null });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/customers/:id/credit-exposure', (req, res) => {
    try {
      const { service } = getContext(req);
      res.json({ exposure: service.getCreditExposure(req.query.ledgerId || 1, req.params.id) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/customers/:id/credit-hold', requireDomainRole(['credit_analyst', 'ar_approver']), (req, res) => {
    try {
      const { service } = getContext(req);
      const result = service.setCreditHold(req.body?.ledgerId || 1, req.params.id, {
        held: req.body?.held,
        reason: req.body?.reason,
      }, req.user?.username || req.user?.id || '');
      res.json(result);
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/invoices', (req, res) => {
    try {
      const { service } = getContext(req);
      res.json({ invoices: service.listInvoices(req.query.ledgerId || 1, {
        customerId: req.query.customerId || null,
        status: req.query.status || null,
        limit: req.query.limit || 100,
      }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/invoices', requireDomainRole(['ar_billing_clerk', 'ar_approver'], { legacyRoles: ['ar_specialist', 'bookkeeper'] }), (req, res) => {
    try {
      const { service } = getContext(req);
      const result = service.createInvoice({
        ...(req.body || {}),
        ledgerId: req.body?.ledgerId || 1,
        entityId: req.headers['x-entity-id'] || req.body?.entityId || 'default',
        requestId: req.requestId || '',
        actor: req.user?.username || req.user?.id || '',
      });
      res.status(202).json({ ...result, requestId: req.requestId || null });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/invoices/:id/credit-memos', requireDomainRole(['ar_approver']), (req, res) => {
    try {
      const { service } = getContext(req);
      const result = service.createCreditMemo({
        ...(req.body || {}),
        ledgerId: req.body?.ledgerId || 1,
        invoiceId: req.params.id,
        entityId: req.headers['x-entity-id'] || req.body?.entityId || 'default',
        requestId: req.requestId || '',
        actor: req.user?.username || req.user?.id || '',
      });
      res.status(202).json({ ...result, requestId: req.requestId || null });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/aging', (req, res) => {
    try {
      const { service } = getContext(req);
      res.json({ aging: service.getAging(req.query.ledgerId || 1, {
        asOfDate: req.query.asOf || new Date().toISOString().slice(0, 10),
      }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/receipts', (req, res) => {
    try {
      const { service } = getContext(req);
      res.json({ receipts: service.listReceipts(req.query.ledgerId || 1, {
        status: req.query.status || null, limit: req.query.limit || 100,
      }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/receipts/unapplied', (req, res) => {
    try {
      const { service } = getContext(req);
      const receipts = service.listReceipts(req.query.ledgerId || 1, { limit: 200 })
        .filter((receipt) => Number(receipt.unappliedCents) > 0);
      res.json({ receipts });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/receipts', requireDomainRole(['ar_cash_applier'], { legacyRoles: ['ar_specialist'] }), (req, res) => {
    try {
      const { service } = getContext(req);
      const result = service.recordReceipt({
        ...(req.body || {}),
        ledgerId: req.body?.ledgerId || 1,
        entityId: req.headers['x-entity-id'] || req.body?.entityId || 'default',
        requestId: req.requestId || '',
        actor: req.user?.username || req.user?.id || '',
      });
      res.status(202).json({ ...result, requestId: req.requestId || null });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/receipts/:id/applications', requireDomainRole(['ar_cash_applier'], { legacyRoles: ['ar_specialist'] }), (req, res) => {
    try {
      const { service } = getContext(req);
      const result = service.applyReceipt({
        ...(req.body || {}),
        ledgerId: req.body?.ledgerId || 1,
        receiptId: req.params.id,
        entityId: req.headers['x-entity-id'] || req.body?.entityId || 'default',
        requestId: req.requestId || '',
      });
      res.status(202).json({ ...result, requestId: req.requestId || null });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/collections/queue', (req, res) => {
    try {
      const { service } = getContext(req);
      const asOfDate = req.query.asOf || new Date().toISOString().slice(0, 10);
      const aging = service.getAging(req.query.ledgerId || 1, { asOfDate });
      const disputes = service.listDisputes(req.query.ledgerId || 1, { overdueOnly: true });
      res.json({ overdueInvoices: aging.invoices.filter((invoice) => invoice.daysPastDue > 0), overdueDisputes: disputes, asOfDate });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/disputes', (req, res) => {
    try {
      res.json({ disputes: getContext(req).service.listDisputes(req.query.ledgerId || 1, {
        status: req.query.status || null, overdueOnly: req.query.overdueOnly === 'true',
      }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/disputes', requireDomainRole(['collections_specialist', 'ar_cash_applier'], { legacyRoles: ['ar_specialist', 'bookkeeper'] }), (req, res) => {
    try {
      const dispute = getContext(req).service.createDispute({ ...(req.body || {}), ledgerId: req.body?.ledgerId || 1 });
      res.status(201).json({ dispute });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/disputes/:id/resolve', requireDomainRole(['ar_approver']), (req, res) => {
    try {
      const dispute = getContext(req).service.resolveDispute(req.body?.ledgerId || 1, req.params.id, req.body || {});
      res.json({ dispute });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/collections/activities', requireDomainRole(['collections_specialist', 'ar_billing_clerk'], { legacyRoles: ['ar_specialist', 'bookkeeper'] }), (req, res) => {
    try {
      const activity = getContext(req).service.recordCollectionActivity({
        ...(req.body || {}), ledgerId: req.body?.ledgerId || 1,
        actorId: req.user?.username || req.user?.id || '',
      });
      res.status(201).json({ activity });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/payment-plans', requireDomainRole(['collections_specialist'], { legacyRoles: ['ar_specialist'] }), (req, res) => {
    try {
      const plan = getContext(req).service.createPaymentPlan({
        ...(req.body || {}), ledgerId: req.body?.ledgerId || 1,
        preparedBy: req.user?.username || req.user?.id || '',
      });
      res.status(201).json({ plan });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/payment-plans/:id/approve', requireDomainRole(['ar_approver']), (req, res) => {
    try {
      const plan = getContext(req).service.approvePaymentPlan(
        req.body?.ledgerId || 1, req.params.id, req.user?.username || req.user?.id || ''
      );
      res.json({ plan });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/invoices/:id/write-offs', requireDomainRole(['ar_approver']), (req, res) => {
    try {
      const writeOff = getContext(req).service.createWriteOff({
        ...(req.body || {}), ledgerId: req.body?.ledgerId || 1,
        invoiceId: req.params.id, entityId: req.headers['x-entity-id'] || 'default',
        requestId: req.requestId || '', actor: req.user?.username || req.user?.id || '',
      });
      res.status(202).json({ writeOff });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/bad-debt-provisions', requireDomainRole(['ar_approver']), (req, res) => {
    try {
      const provision = getContext(req).service.createBadDebtProvision({
        ...(req.body || {}), ledgerId: req.body?.ledgerId || 1,
        entityId: req.headers['x-entity-id'] || 'default', requestId: req.requestId || '',
      });
      res.status(202).json({ provision });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/reconciliation/control-balances', (req, res) => {
    try {
      const moduleGuid = String(req.query.moduleGuid || '').trim() || null;
      const result = getContext(req).service.getControlBalances({
        asOfDate: req.query.asOf || new Date().toISOString().slice(0, 10),
        ledgerId: req.query.ledgerId || 1,
        moduleGuid,
      });
      res.json(result);
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/outbox/dispatch', async (req, res) => {
    try {
      const baseUrl = resolveTrustedErpBooksBaseUrl(req);
      const modules = req.system?.modules || req.ctx?.system?.modules || [];
      const moduleRow = modules.find((m) => m.moduleType === 'receivables' || m.moduleKey === 'entry.books.ar');
      const moduleGuid = moduleRow?.moduleGuid || req.headers['x-module-guid'] || null;
      const authHeaders = { 'X-Requested-With': 'fetch' };
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      const result = await getContext(req).service.dispatchReceivablesOutbox({
        erpBooksBaseUrl: baseUrl, authHeaders, moduleGuid, ledgerId: ledgerIdFor(req),
      });
      res.json(result);
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/outbox', (req, res) => {
    try {
      const db = getContext(req).receivablesDb;
      const events = db.prepare(`
        SELECT id, idempotency_key AS idempotencyKey, event_type AS eventType,
               aggregate_id AS aggregateId, status, attempts, last_error AS lastError,
               next_retry_at AS nextRetryAt, journal_entry_id AS journalEntryId,
               created_at AS createdAt
        FROM ar_events_outbox WHERE ledger_id = ? ORDER BY id DESC LIMIT 100
      `).all(ledgerIdFor(req));
      res.json({ events });
    } catch (err) { handleError(res, req, err); }
  });

  router.getControlBalancesForSlug = (slug, { asOfDate, ledgerId = 1, moduleGuid = null } = {}) =>
    getContextForSlug(slug).service.getControlBalances({ asOfDate, ledgerId, moduleGuid });

  router.closeAll = () => {
    for (const entry of dbCache.values()) {
      try { entry.service.close(); } catch { /* ignore */ }
    }
    dbCache.clear();
  };

  return router;
}
