/**
 * Entry.Receivables satellite router. Operational AR data is tenant-isolated;
 * Books remains the authoritative ledger through the transactional outbox.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openReceivablesDatabase } from './db.js';
import { createReceivablesService, ReceivablesError } from './service.js';
import { migrateLegacyReceivables } from './migrate-legacy.js';
import { resolveTrustedErpBooksBaseUrl, UntrustedServiceUrlError } from '../../packages/shared-config/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createReceivablesApp({
  express, dataDir, inMemory = false, resolveSystemSlug, requireAuth,
  requireAppAccess = null, getLedgerId = null,
} = {}) {
  const router = express.Router();
  const dbCache = new Map();

  function getContext(req) {
    const slug = String(resolveSystemSlug?.(req) || 'default').trim().toLowerCase();
    let entry = dbCache.get(slug);
    if (!entry) {
      const dbPath = inMemory ? ':memory:' : path.join(path.resolve(dataDir || 'data'), 'apps', 'receivables', `${slug}.db`);
      const receivablesDb = openReceivablesDatabase(dbPath);
      entry = { receivablesDb, service: createReceivablesService(receivablesDb) };
      dbCache.set(slug, entry);
    }
    return entry;
  }

  function bookId(req) {
    const requested = req.query?.bookId ?? req.body?.bookId;
    if (requested !== undefined && requested !== null && requested !== '') return String(requested);
    try { return String(getLedgerId?.(req) ?? 'default'); } catch { return 'default'; }
  }

  function ledgerId(req) {
    try { return Number(getLedgerId?.(req) ?? req.body?.ledgerId ?? req.query?.ledgerId ?? 1); } catch { return Number(req.body?.ledgerId ?? req.query?.ledgerId ?? 1); }
  }

  function handleError(res, req, err) {
    if (err instanceof ReceivablesError) {
      return res.status(err.status).json({ error: err.message, code: err.code, ...(err.details ? { details: err.details } : {}), requestId: req.requestId || null });
    }
    return res.status(500).json({ error: 'Internal receivables error.', code: 'RECEIVABLES_INTERNAL_ERROR', requestId: req.requestId || null });
  }

  const authMw = requireAuth || ((_req, _res, next) => next());
  const appAccessMw = typeof requireAppAccess === 'function'
    ? requireAppAccess('receivables', 'Entry.Receivables')
    : (_req, _res, next) => next();

  function requireDomainRole(...allowed) {
    return (req, res, next) => {
      const store = req.ctx?.erpStore;
      if (!store || !req.user?.id) return next();
      const grant = store.getUserGrants(req.user.id)?.modules?.receivables;
      const role = String(grant?.domainRole || '').toLowerCase();
      const opRole = String(grant?.operationalRole || 'none').toLowerCase();
      if (role === 'ar_cash_applier' && ['approver', 'owner'].includes(opRole)) {
        return res.status(403).json({ error: 'AR cash application and approval authority must remain segregated.', code: 'RECEIVABLES_SOD_CONFLICT' });
      }
      if (opRole === 'owner') return next();
      if (!['operator', 'approver'].includes(opRole) || !allowed.includes(role)) {
        return res.status(403).json({ error: 'An active Receivables module grant and the required domain role are required for this action.', code: 'RECEIVABLES_DOMAIN_ROLE_REQUIRED', requiredRoles: allowed });
      }
      if (role === 'ar_approver' && opRole !== 'approver') {
        return res.status(403).json({ error: 'AR Approver actions require the approver operational tier.', code: 'RECEIVABLES_APPROVAL_TIER_REQUIRED' });
      }
      return next();
    };
  }

  router.use(express.static(PUBLIC_DIR));
  router.get('/', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));
  router.get('/health', (_req, res) => res.json({
    ok: true, service: 'Entry.Receivables', moduleKey: 'entry.receivables',
    status: 'ok', timestamp: new Date().toISOString(),
  }));

  router.use('/api/v1', authMw, appAccessMw);

  router.post('/api/v1/admin/migrate-legacy', requireDomainRole('ar_approver'), (req, res) => {
    try {
      if (!req.ctx?.receivables || !req.ctx?.payables) {
        return res.status(503).json({ error: 'Legacy Books receivables context is unavailable.', code: 'LEGACY_AR_CONTEXT_UNAVAILABLE' });
      }
      const { receivablesDb } = getContext(req);
      const result = migrateLegacyReceivables({
        legacyReceivables: req.ctx.receivables,
        legacyPayables: req.ctx.payables,
        targetDb: receivablesDb,
        ledgerId: ledgerId(req),
        actor: req.user?.username || 'migration',
      });
      res.json(result);
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/customers', (req, res) => {
    try {
      res.json({ customers: getContext(req).service.listCustomers({ bookId: bookId(req), limit: req.query.limit }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/customers', requireDomainRole('ar_billing_clerk', 'credit_analyst', 'ar_approver'), (req, res) => {
    try {
      const customer = getContext(req).service.createCustomer({ ...(req.body || {}), bookId: bookId(req) });
      res.status(201).json({ customer });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/customers/:id/credit-hold', requireDomainRole('credit_analyst', 'ar_approver'), (req, res) => {
    try {
      const customer = getContext(req).service.setCreditHold({
        customerId: req.params.id, bookId: bookId(req), held: req.body?.held,
        reason: req.body?.reason, actorId: req.user?.username,
      });
      res.json({ customer });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/invoices', (req, res) => {
    try {
      res.json({ invoices: getContext(req).service.listInvoices({ bookId: bookId(req), customerId: req.query.customerId, limit: req.query.limit }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/invoices', requireDomainRole('ar_billing_clerk', 'ar_approver'), (req, res) => {
    try {
      const invoice = getContext(req).service.createInvoice({ ...(req.body || {}), bookId: bookId(req) }, req.user);
      res.status(201).json({ invoice });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/invoices/:id', (req, res) => {
    try {
      res.json({ invoice: getContext(req).service.getInvoice(req.params.id, bookId(req)) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/invoices/:id/issue', requireDomainRole('ar_billing_clerk', 'ar_approver'), (req, res) => {
    try {
      const service = getContext(req).service;
      const draft = service.getInvoice(req.params.id, bookId(req));
      const grant = req.ctx?.erpStore?.getUserGrants(req.user?.id)?.modules?.receivables;
      if (draft.invoice_type === 'CREDIT_MEMO' && grant &&
          grant.domainRole !== 'ar_approver' && grant.operationalRole !== 'owner') {
        return res.status(403).json({ error: 'Only an AR Approver may issue a credit memo.', code: 'AR_APPROVAL_REQUIRED' });
      }
      const result = service.issueInvoice({
        invoiceId: req.params.id, bookId: bookId(req), ledgerId: ledgerId(req),
        entityId: req.ctx?.system?.erpGuid || req.system?.erpGuid || req.systemSlug || 'default',
        requestId: req.requestId, creditOverride: false, actor: req.user,
      });
      res.status(202).json(result);
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/customers/:id/statement', (req, res) => {
    try {
      res.json(getContext(req).service.getCustomerStatement({
        customerId: req.params.id, bookId: bookId(req),
        startDate: req.query.startDate, endDate: req.query.endDate,
      }));
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/receipts/unapplied', (req, res) => {
    try {
      res.json({ receipts: getContext(req).service.listUnappliedReceipts({ bookId: bookId(req), limit: req.query.limit }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/receipts', requireDomainRole('ar_cash_applier'), (req, res) => {
    try {
      const result = getContext(req).service.recordReceipt({
        ...(req.body || {}), bookId: bookId(req), ledgerId: ledgerId(req),
        entityId: req.system?.erpGuid || 'default', requestId: req.requestId,
        idempotencyKey: req.get?.('Idempotency-Key') || req.headers?.['idempotency-key'] || '',
      }, req.user);
      res.status(202).json(result);
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/receipts/:id/apply', requireDomainRole('ar_cash_applier'), (req, res) => {
    try {
      const applications = getContext(req).service.applyReceipt({
        receiptId: req.params.id, bookId: bookId(req), applications: req.body?.applications || [],
        ledgerId: ledgerId(req), entityId: req.system?.erpGuid || 'default',
        requestId: req.requestId, idempotencyKey: req.get?.('Idempotency-Key') || req.headers?.['idempotency-key'] || '', actor: req.user,
      });
      res.status(202).json({ applications });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/receipt-applications/:id/reverse', requireDomainRole('ar_approver'), (req, res) => {
    try {
      const result = getContext(req).service.reverseReceiptApplication({
        applicationId: req.params.id, bookId: bookId(req), reason: req.body?.reason,
        ledgerId: ledgerId(req), entityId: req.system?.erpGuid || 'default',
        requestId: req.requestId, actor: req.user,
      });
      res.status(202).json(result);
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/reports/aging', (req, res) => {
    try {
      res.json(getContext(req).service.getAging({ bookId: bookId(req), asOfDate: req.query.asOf || undefined }));
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/disputes', (req, res) => {
    try { res.json({ disputes: getContext(req).service.listDisputes({ bookId: bookId(req), status: req.query.status, limit: req.query.limit }) }); }
    catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/disputes', requireDomainRole('ar_billing_clerk', 'ar_cash_applier', 'collections_specialist', 'ar_approver'), (req, res) => {
    try { res.status(201).json({ dispute: getContext(req).service.createDispute({ ...(req.body || {}), bookId: bookId(req) }, req.user) }); }
    catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/disputes/:id/attachments', requireDomainRole('ar_billing_clerk', 'ar_cash_applier', 'collections_specialist', 'ar_approver'), (req, res) => {
    try {
      res.status(201).json({ attachment: getContext(req).service.addDisputeAttachment({
        disputeId: req.params.id, bookId: bookId(req), documentRef: req.body?.documentRef,
        fileName: req.body?.fileName, contentType: req.body?.contentType, actorId: req.user?.username,
      }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/disputes/:id/resolve', requireDomainRole('collections_specialist', 'ar_approver'), (req, res) => {
    try {
      res.json({ dispute: getContext(req).service.resolveDispute({
        disputeId: req.params.id, bookId: bookId(req), resolutionType: req.body?.resolutionType,
        resolutionNote: req.body?.resolutionNote,
      }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/collections/queue', (req, res) => {
    try { res.json({ queue: getContext(req).service.getCollectionsQueue({ bookId: bookId(req), asOfDate: req.query.asOf, limit: req.query.limit }) }); }
    catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/collections/activities', requireDomainRole('collections_specialist'), (req, res) => {
    try { res.status(201).json({ activity: getContext(req).service.recordCollectionActivity({ ...(req.body || {}), bookId: bookId(req) }, req.user) }); }
    catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/collections/dunning/run', requireDomainRole('collections_specialist'), (req, res) => {
    try { res.json(getContext(req).service.runDunning({ bookId: bookId(req), asOfDate: req.body?.asOfDate })); }
    catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/collections/payment-plans/missed', (req, res) => {
    try { res.json({ installments: getContext(req).service.getMissedPaymentPlanInstallments({ bookId: bookId(req), asOfDate: req.query.asOf }) }); }
    catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/collections/dunning', (req, res) => {
    try { res.json({ queue: getContext(req).service.getDunningQueue({ bookId: bookId(req), limit: req.query.limit }) }); }
    catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/collections/payment-plans', (req, res) => {
    try { res.json({ plans: getContext(req).service.listPaymentPlans({ bookId: bookId(req), status: req.query.status }) }); }
    catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/collections/payment-plans', requireDomainRole('collections_specialist'), (req, res) => {
    try { res.status(201).json({ plan: getContext(req).service.createPaymentPlan({ ...(req.body || {}), bookId: bookId(req) }, req.user) }); }
    catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/collections/payment-plans/:id/approve', requireDomainRole('ar_approver'), (req, res) => {
    try { res.json({ plan: getContext(req).service.approvePaymentPlan({ planId: req.params.id, approvalReason: req.body?.approvalReason, actor: req.user }) }); }
    catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/credit/review-queue', requireDomainRole('credit_analyst', 'ar_approver'), (req, res) => {
    try { res.json({ customers: getContext(req).service.getCreditReviewQueue({ bookId: bookId(req), asOfDate: req.query.asOf, days: req.query.days }) }); }
    catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/credit/security-expiry', requireDomainRole('credit_analyst', 'ar_approver'), (req, res) => {
    try { res.json({ instruments: getContext(req).service.getExpiringSecurityInstruments({ bookId: bookId(req), asOfDate: req.query.asOf, days: req.query.days }) }); }
    catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/maintenance/clutter', (req, res) => {
    try { res.json(getContext(req).service.getClutterSummary({ bookId: bookId(req), asOfDate: req.query.asOf })); }
    catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/security-instruments', requireDomainRole('credit_analyst', 'ar_approver'), (req, res) => {
    try { res.json({ instruments: getContext(req).service.listSecurityInstruments({ customerId: req.query.customerId, bookId: bookId(req) }) }); }
    catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/security-instruments', requireDomainRole('credit_analyst', 'ar_approver'), (req, res) => {
    try { res.status(201).json({ instrument: getContext(req).service.createSecurityInstrument({ ...(req.body || {}), bookId: bookId(req) }) }); }
    catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/portfolio/resegment', requireDomainRole('credit_analyst', 'ar_approver'), (req, res) => {
    try { res.json(getContext(req).service.getPortfolioAnalysis({ bookId: bookId(req), asOfDate: req.body?.asOfDate, persistSegments: true })); }
    catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/portfolio/analysis', (req, res) => {
    try { res.json(getContext(req).service.getPortfolioAnalysis({ bookId: bookId(req), asOfDate: req.query.asOf })); }
    catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/reserves/calculate', requireDomainRole('ar_approver'), (req, res) => {
    try { res.json(getContext(req).service.calculateBadDebtProvisions({ ...req.body, bookId: bookId(req) }, req.user)); }
    catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/reserves/:id/post', requireDomainRole('ar_approver'), (req, res) => {
    try {
      res.status(202).json(getContext(req).service.postBadDebtProvision({
        provisionId: req.params.id, bookId: bookId(req), ledgerId: ledgerId(req),
        entityId: req.system?.erpGuid || 'default', requestId: req.requestId,
      }));
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/write-offs', requireDomainRole('ar_approver', 'credit_analyst'), (req, res) => {
    try { res.json({ requests: getContext(req).service.listWriteOffRequests({ bookId: bookId(req), status: req.query.status }) }); }
    catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/write-offs', requireDomainRole('collections_specialist', 'credit_analyst'), (req, res) => {
    try {
      res.status(201).json({ request: getContext(req).service.requestWriteOff({
        invoiceId: req.body?.invoiceId, bookId: bookId(req), amountCents: req.body?.amountCents,
        reason: req.body?.reason, actor: req.user,
      }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/write-offs/:id/approve', requireDomainRole('ar_approver'), (req, res) => {
    try {
      res.status(202).json(getContext(req).service.approveWriteOff({
        requestId: req.params.id, approvalReason: req.body?.approvalReason,
        actor: req.user, ledgerId: ledgerId(req), entityId: req.system?.erpGuid || 'default',
        requestTraceId: req.requestId,
      }));
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/reports/metrics', (req, res) => {
    try {
      res.json(getContext(req).service.getMetrics({
        bookId: bookId(req), startDate: req.query.startDate, endDate: req.query.endDate,
      }));
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/reconciliation/control-balances', (req, res) => {
    try {
      const slug = String(resolveSystemSlug?.(req) || 'default');
      const modRow = (req.ctx?.system?.modules || []).find((m) => m.moduleType === 'receivables');
      res.json(getContext(req).service.getControlBalancesForSlug(slug, {
        asOfDate: req.query.asOf || undefined, ledgerId: ledgerId(req),
        moduleGuid: req.query.moduleGuid || req.headers['x-module-guid'] || modRow?.moduleGuid || null,
      }));
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/outbox/dispatch', async (req, res) => {
    try {
      const erpBooksBaseUrl = resolveTrustedErpBooksBaseUrl(req);
      const authHeaders = { 'X-Requested-With': 'fetch' };
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      const modRow = (req.ctx?.system?.modules || []).find((m) => m.moduleType === 'receivables');
      const result = await getContext(req).service.dispatchReceivablesOutbox({
        erpBooksBaseUrl, authHeaders, moduleGuid: modRow?.moduleGuid || null,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      handleError(res, req, err);
    }
  });

  router.closeAll = () => {
    for (const { receivablesDb } of dbCache.values()) {
      try { receivablesDb.close(); } catch { /* ignore */ }
    }
    dbCache.clear();
  };
  router.getControlBalancesForSlug = (slug, options = {}) => {
    const key = String(slug || 'default').trim().toLowerCase();
    let entry = dbCache.get(key);
    if (!entry) {
      const dbPath = inMemory ? ':memory:' : path.join(path.resolve(dataDir || 'data'), 'apps', 'receivables', `${key}.db`);
      const receivablesDb = openReceivablesDatabase(dbPath);
      entry = { receivablesDb, service: createReceivablesService(receivablesDb) };
      dbCache.set(key, entry);
    }
    return entry.service.getControlBalancesForSlug(key, options);
  };
  return router;
}
