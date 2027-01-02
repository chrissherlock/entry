/**
 * Entry.Receivables Express application (`apps/receivables/app.js`).
 */
import { createModuleRouteAuthority } from '../../src/middleware/module-route-authority.js';
import { MODULE_ROUTE_RULES } from './route-authority.js';
import path from 'node:path';
import { createModuleMutationAuditMiddleware } from '../../src/models/shared/module-audit-adapter.js';
import { resolveTrustedProducerModuleGuid } from '../../src/models/shared/producer-module-identity.js';
import { fileURLToPath } from 'node:url';
import { openReceivablesDatabase } from './db.js';
import { createReceivablesService, ReceivablesError } from './service.js';
import { fetchReceivablesBooksMetadata } from './books-metadata-client.js';
import { createIdempotencyMiddleware } from '../../src/middleware/idempotency.js';
import { getCurrentTraceContext } from '../../packages/shared-runtime/index.js';
import { mapModuleGrantToCapabilities } from '../../src/models/auth/permission-graph.js';
import {
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
  verifyModuleDispatchHeader,
} from '../../packages/shared-config/index.js';
import { evaluateCrossModuleAuthority } from '../../src/models/shared/cross-module-security.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createReceivablesApp({
  express,
  dataDir,
  inMemory = false,
  resolveSystemSlug,
  requireAuth,
  requireAppAccess = null,
  requireSubrole = null, requireCapabilityNode = null,
  getLedgerId = null,
  resolveModuleGuid = (req, moduleType) => resolveTrustedProducerModuleGuid(req, moduleType, { catalogMode: Boolean(req?.system?.erpGuid) }),
  fetchImpl = null,
  idempotencyTtlMs,
  idempotencyClock = () => new Date(),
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
      entry = {
        receivablesDb,
        service: createReceivablesService(receivablesDb, {
          getLedgerCurrency() {
            throw new Error('Books ledger metadata must be resolved through the published Books API.');
          },
          getTaxCodeVersion() {
            throw new Error('Books tax metadata must be resolved through the published Books API.');
          },
        }),
      };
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

  async function loadBooksMetadata(req, { ledgerId, entityId, effectiveDate, taxCodes = [] }) {
    const authHeaders = {};
    if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
    if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
    return fetchReceivablesBooksMetadata({
      booksBaseUrl: resolveTrustedErpBooksBaseUrl(req),
      ledgerId: Number(ledgerId),
      entityId: String(entityId || 'default'),
      effectiveDate: String(effectiveDate),
      taxCodes,
      moduleGuid: resolveModuleGuid(req, 'receivables'),
      tenantErpGuid: req.identityContext?.tenantErpGuid || req.system?.erpGuid || 'default',
      authHeaders,
      ...(typeof fetchImpl === 'function' ? { fetchImpl } : {}),
    });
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
    // Keep internal failures diagnosable without exposing implementation details to API clients.
    console.error('[Entry.Receivables] Unhandled request error', {
      requestId: req.requestId || null,
      method: req.method,
      path: req.originalUrl || req.url,
      name: err?.name || 'Error',
      message: err?.message || String(err),
      stack: err?.stack || null,
    });
    return res.status(500).json({
      error: 'Internal receivables error.',
      requestId: req.requestId || null,
    });
  }

  function auditActorFor(req) {
    const user = req.user || null;
    if (!user) return { type: 'system', id: 'receivables.internal', label: 'Receivables internal operation', duty: 'system' };
    const type = user.isIntegration || user.principalType === 'integration'
      ? 'integration'
      : (user.isServiceToken || user.principalType === 'service_token' ? 'service_token' : 'human');
    const principalId = type === 'human' && user.id !== null && user.id !== undefined
      ? `user:${user.id}`
      : (type === 'integration' && user.integrationId
        ? `integration:${user.integrationId}`
        : (type === 'service_token' && user.tokenId
          ? `token:${user.tokenId}`
          : String(user.username || (user.id !== null && user.id !== undefined ? user.id : '')).trim()));
    return {
      type,
      id: principalId,
      label: String(user.displayName || user.formattedName || user.username || user.id || '').trim(),
      role: String(user.role || '').trim(),
      duty: String(user.activeDuty || '').trim(),
    };
  }

  function auditTraceId() {
    return getCurrentTraceContext()?.traceId || '';
  }

  function getModuleGrant(req) {
    const store = req.ctx?.erpStore || null;
    if (!store || !req.user?.id) return null;
    return store.getUserGrants(req.user.id)?.modules?.receivables || null;
  }

  function hasDomainRole(req, allowedRoles, { legacyRoles = [] } = {}) {
    const globalRole = String(req.user?.role || '').toLowerCase();
    const erpStore = req.ctx?.erpStore || null;
    if (req.user?.activeDuty === 'admin') return false;
    if (req.user?.isServiceToken) {
      const scopes = new Set(Array.isArray(req.user.permissions) ? req.user.permissions : []);
      return (allowedRoles.includes('ar_billing_clerk') && scopes.has('ar.post')) ||
        (allowedRoles.includes('ar_cash_applier') && scopes.has('cash.receive')) ||
        (allowedRoles.includes('ar_approver') && scopes.has('ar.post') && scopes.has('journal.approve')) ||
        (allowedRoles.includes('credit_analyst') && allowedRoles.includes('ar_cash_applier') &&
          allowedRoles.includes('ar_approver') && scopes.has('audit.view'));
    }
    if (!erpStore && ['admin', 'owner'].includes(globalRole)) return true;
    const grant = getModuleGrant(req);
    const operationalRole = String(grant?.operationalRole || '').toLowerCase();
    if (operationalRole === 'owner') return true;
    if (operationalRole === 'approver' && allowedRoles.includes('ar_approver')) return true;
    const domainRole = String(grant?.domainRole || '').toLowerCase();
    return allowedRoles.includes(domainRole) || (!erpStore && legacyRoles.includes(globalRole));
  }

  function hasCapability(req, capability) {
    if (!req.user || req.user.isServiceToken || req.user.activeDuty === 'admin') return false;
    const grant = getModuleGrant(req);
    if (!grant) return false;
    return mapModuleGrantToCapabilities('receivables', grant).includes(capability);
  }

  function requireCapability(capability) {
    return (req, res, next) => {
      if (hasCapability(req, capability)) return next();
      return res.status(403).json({
        error: 'A dedicated Receivables capability is required for this credit-policy operation.',
        code: 'RECEIVABLES_CAPABILITY_REQUIRED',
        capability,
        requestId: req.requestId || null,
      });
    };
  }

  function requireDomainRole(allowedRoles, { legacyRoles = [] } = {}) {
    return (req, res, next) => {
      if (hasDomainRole(req, allowedRoles, { legacyRoles })) return next();
      if (req.user?.isServiceToken) {
        return res.status(403).json({
          error: 'The service principal lacks a permission scope for this Receivables operation.',
          code: 'RECEIVABLES_SERVICE_SCOPE_REQUIRED',
        });
      }
      if (req.user?.activeDuty === 'admin') {
        return res.status(403).json({
          error: 'Operational Receivables access is not available while on Admin Duty.',
          code: 'RECEIVABLES_DOMAIN_ROLE_REQUIRED',
        });
      }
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
  const outboxReleaseMw =
    typeof requireSubrole === 'function'
      ? requireSubrole('receivables:outbox:releaser')
      : (_req, res) => res.status(503).json({
        error: 'Receivables outbox release authorisation is unavailable.',
        code: 'RECEIVABLES_OUTBOX_GUARD_UNAVAILABLE',
      });

  const enforceReceivablesIdempotency = createIdempotencyMiddleware({
    resolveDb: (req) => getContext(req).receivablesDb,
    ttlMs: idempotencyTtlMs,
    retainExpiredKeys: true,
    clock: idempotencyClock,
    resolveRequestContext: (req) => ({
      // Entity selection changes the operation, but must not create a new
      // namespace that lets the same actor reuse a key to execute it twice.
      entityId: String(req.headers['x-entity-id'] || req.body?.entityId || 'default').trim().slice(0, 80),
    }),
    resolveActor: (req) => {
      if (!req.user) return null;
      const ledgerScope = `:ledger:${Number(ledgerIdFor(req) || 1)}`;
      return req.user.isServiceToken
        ? { ...req.user, tokenId: `${req.user.tokenId}${ledgerScope}` }
        : { ...req.user, id: `${req.user.id}${ledgerScope}` };
    },
  });
  const requireFinancialIdempotencyKey = (req, res, next) => {
    const raw = req.headers['idempotency-key'];
    const key = Array.isArray(raw) ? String(raw[0] || '') : String(raw || '');
    if (!/^[\x20-\x7E]{1,255}$/.test(key)) {
      return res.status(400).json({
        error: 'A valid Idempotency-Key header (1 to 255 printable ASCII characters) is required for this financial operation.',
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        requestId: req.requestId || null,
      });
    }
    return enforceReceivablesIdempotency(req, res, next);
  };

  router.use(express.static(PUBLIC_DIR));
  router.get('/', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));
  router.get('/health', (_req, res) => {
    res.json({
      ok: true, service: 'Entry.Receivables', moduleKey: 'entry.books.ar',
      status: 'ok', timestamp: new Date().toISOString(),
    });
  });

  router.use('/api/v1', authMw, appAccessMw, createModuleMutationAuditMiddleware({
    moduleKey: 'entry.books.ar',
    getDb: (req) => getContext(req).receivablesDb,
  }));
  if (typeof requireCapabilityNode === 'function') {
    router.use(createModuleRouteAuthority({ moduleKey: 'entry.books.ar', rules: MODULE_ROUTE_RULES, requireCapabilityNode }));
  }

  router.get('/api/v1/workbench/capabilities', (req, res) => {
    res.json({
      canViewAdjustments: hasDomainRole(req, ['ar_billing_clerk', 'ar_approver', 'credit_analyst'], { legacyRoles: ['ar_specialist'] }),
      canPrepareAdjustments: hasDomainRole(req, ['ar_billing_clerk'], { legacyRoles: ['ar_specialist'] }),
      canAssessLateFees: hasDomainRole(req, ['ar_billing_clerk'], { legacyRoles: ['ar_specialist'] }),
      canManageLateFeePolicies: hasDomainRole(req, ['ar_approver']),
      canApproveAdjustments: hasDomainRole(req, ['ar_approver']),
      canViewCreditLimitPolicies: hasCapability(req, 'receivables:credit_limit:read_policy'),
      canManageCreditLimitPolicies: hasCapability(req, 'receivables:credit_limit:manage_policy'),
      canAcknowledgeCreditLimitWarnings: hasCapability(req, 'receivables:credit_limit:acknowledge_warning'),
      canPrepareCreditLimitExceptions: hasCapability(req, 'receivables:credit_limit:prepare_exception'),
      canDecideCreditLimitExceptions: hasCapability(req, 'receivables:credit_limit:approve_override'),
      canReverseReceiptApplications: hasDomainRole(req, ['ar_cash_applier'], { legacyRoles: ['ar_specialist'] }),
      canReverseReceipts: hasDomainRole(req, ['ar_approver']),
      canManageDunning: hasDomainRole(req, ['collections_specialist'], { legacyRoles: ['ar_specialist'] }),
      canRecordCommunicationDelivery: hasDomainRole(req, ['collections_specialist', 'ar_billing_clerk'], { legacyRoles: ['ar_specialist', 'bookkeeper'] }),
      canGenerateStatements: hasDomainRole(req, ['ar_billing_clerk'], { legacyRoles: ['ar_specialist'] }),
      canManagePaymentPlans: hasDomainRole(req, ['collections_specialist'], { legacyRoles: ['ar_specialist'] }),
      canApprovePaymentPlanAdjustments: hasDomainRole(req, ['ar_approver']),
      canViewReports: hasDomainRole(req, ['ar_billing_clerk', 'ar_approver', 'collections_specialist', 'credit_analyst'], { legacyRoles: ['ar_specialist', 'bookkeeper'] }),
    });
  });

  router.get('/api/v1/credit-limit-policies', requireCapability('receivables:credit_limit:read_policy'), (req, res) => {
    try {
      const { service } = getContext(req);
      const ledgerId = ledgerIdFor(req);
      res.json({
        policies: service.listCreditLimitPolicies(ledgerId),
        effectivePolicy: service.getEffectiveCreditLimitPolicy(ledgerId),
      });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/credit-limit-policies',
    requireCapability('receivables:credit_limit:manage_policy'),
    requireFinancialIdempotencyKey,
    (req, res) => {
      try {
        const { service } = getContext(req);
        const result = service.createCreditLimitPolicy(ledgerIdFor(req), {
          mode: req.body?.mode,
          effectiveFrom: req.body?.effectiveFrom,
          reason: req.body?.reason,
        }, auditActorFor(req), {
          entityId: req.headers['x-entity-id'] || 'default',
          requestId: req.requestId || '',
          traceId: auditTraceId(),
        });
        res.status(201).json({ ...result, requestId: req.requestId || null });
      } catch (err) { handleError(res, req, err); }
    });

  router.post('/api/v1/credit-limit-policies/:id/close',
    requireCapability('receivables:credit_limit:manage_policy'),
    requireFinancialIdempotencyKey,
    (req, res) => {
      try {
        const { service } = getContext(req);
        const result = service.closeCreditLimitPolicy(ledgerIdFor(req), req.params.id, {
          effectiveTo: req.body?.effectiveTo,
          reason: req.body?.reason,
        }, auditActorFor(req), {
          entityId: req.headers['x-entity-id'] || 'default',
          requestId: req.requestId || '',
          traceId: auditTraceId(),
        });
        res.json({ ...result, requestId: req.requestId || null });
      } catch (err) { handleError(res, req, err); }
    });

  router.post('/api/v1/credit-limit-exception-requests',
    requireCapability('receivables:credit_limit:prepare_exception'),
    requireFinancialIdempotencyKey,
    (req, res) => {
      try {
        const { service } = getContext(req);
        const result = service.prepareCreditLimitException({
          ...(req.body || {}),
          ledgerId: ledgerIdFor(req),
          entityId: req.headers['x-entity-id'] || req.body?.entityId || 'default',
          requestId: req.requestId || '',
          actor: auditActorFor(req),
          traceId: auditTraceId(),
          reason: req.body?.reason,
          canPrepareCreditLimitException: hasCapability(req, 'receivables:credit_limit:prepare_exception'),
        });
        res.status(202).json({ ...result, requestId: req.requestId || null });
      } catch (err) { handleError(res, req, err); }
    });

  router.get('/api/v1/credit-limit-exception-requests',
    requireCapability('receivables:credit_limit:approve_override'),
    (req, res) => {
      try {
        const { service } = getContext(req);
        const result = service.listCreditLimitExceptionRequests(ledgerIdFor(req), {
          status: req.query.status || 'PENDING_APPROVAL',
          limit: req.query.limit === undefined ? 50 : req.query.limit,
          beforeId: req.query.beforeId || null,
        });
        res.json(result);
      } catch (err) { handleError(res, req, err); }
    });

  router.get('/api/v1/credit-limit-exception-requests/:id',
    requireCapability('receivables:credit_limit:approve_override'),
    (req, res) => {
      try {
        const { service } = getContext(req);
        const request = service.getCreditLimitExceptionRequest(ledgerIdFor(req), req.params.id);
        res.json({ request });
      } catch (err) { handleError(res, req, err); }
    });

  router.post('/api/v1/credit-limit-exception-requests/:id/approve',
    requireCapability('receivables:credit_limit:approve_override'),
    requireFinancialIdempotencyKey,
    (req, res) => {
      try {
        const { service } = getContext(req);
        const result = service.decideCreditLimitException(
          ledgerIdFor(req), req.params.id, 'APPROVE', req.body?.reason,
          auditActorFor(req), {
            requestId: req.requestId || '',
            traceId: auditTraceId(),
          }
        );
        res.status(202).json({ ...result, requestId: req.requestId || null });
      } catch (err) { handleError(res, req, err); }
    });

  router.post('/api/v1/credit-limit-exception-requests/:id/reject',
    requireCapability('receivables:credit_limit:approve_override'),
    requireFinancialIdempotencyKey,
    (req, res) => {
      try {
        const { service } = getContext(req);
        const result = service.decideCreditLimitException(
          ledgerIdFor(req), req.params.id, 'REJECT', req.body?.reason,
          auditActorFor(req), {
            requestId: req.requestId || '',
            traceId: auditTraceId(),
          }
        );
        res.json({ ...result, requestId: req.requestId || null });
      } catch (err) { handleError(res, req, err); }
    });

  router.post('/api/v1/credit-limit-exception-requests/:id/execute',
    requireCapability('receivables:credit_limit:approve_override'),
    requireFinancialIdempotencyKey,
    async (req, res) => {
      try {
        const { service } = getContext(req);
        const ledgerId = ledgerIdFor(req);
        const requestView = service.getCreditLimitExceptionRequest(ledgerId, req.params.id);
        let booksMetadata = null;
        if (requestView?.status === 'PENDING_APPROVAL' && requestView.invoiceSnapshot) {
          const intent = requestView.invoiceSnapshot;
          const taxCodes = Array.isArray(intent.lines) ? intent.lines.map((line) => line?.taxCode).filter(Boolean) : [];
          booksMetadata = await loadBooksMetadata(req, {
            ledgerId: ledgerIdFor(req),
            entityId: intent.entityId || req.headers['x-entity-id'] || 'default',
            effectiveDate: intent.issueDate || new Date().toISOString().slice(0, 10),
            taxCodes,
          });
        }
        const result = service.executeApprovedCreditLimitException(
          ledgerId, req.params.id, auditActorFor(req), {
            requestId: req.requestId || '',
            traceId: auditTraceId(),
            booksMetadata,
          }
        );
        res.status(result.stale ? 409 : 200).json({ ...result, requestId: req.requestId || null });
      } catch (err) { handleError(res, req, err); }
    });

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
      res.json({ exposure: service.getCreditExposure(ledgerIdFor(req), req.params.id) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/customers/:id/credit-hold', requireDomainRole(['credit_analyst', 'ar_approver']), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const { service } = getContext(req);
      const result = service.setCreditHold(ledgerIdFor(req), req.params.id, {
        held: req.body?.held,
        reason: req.body?.reason,
      }, auditActorFor(req), {
        entityId: req.headers['x-entity-id'] || 'default',
        requestId: req.requestId || '',
        traceId: auditTraceId(),
      });
      res.json(result);
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/audit', requireDomainRole(['credit_analyst', 'ar_approver', 'ar_cash_applier']), (req, res) => {
    try {
      const { service } = getContext(req);
      res.json({ audit: service.listOperationalAudit(ledgerIdFor(req), {
        customerId: req.query.customerId || null,
        subjectType: req.query.subjectType || null,
        subjectId: req.query.subjectId || null,
        limit: req.query.limit || 100,
      }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/invoices', (req, res) => {
    try {
      const { service } = getContext(req);
      res.json({ invoices: service.listInvoices(ledgerIdFor(req), {
        customerId: req.query.customerId || null,
        invoiceNumber: req.query.invoiceNumber || null,
        status: req.query.status || null,
        limit: req.query.limit || 100,
      }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/internal/project-billing-requests', async (req, res) => {
    try {
      const body = req.body ?? {};
      const idempotencyKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '').trim();
      const moduleGuid = String(req.headers['x-module-guid'] || '').trim().toLowerCase();
      const validHmac = verifyModuleDispatchHeader(req.headers['x-entry-module-auth'], {
        moduleKey: 'entry.projects',
        moduleGuid,
        idempotencyKey,
      });
      if (!validHmac) {
        return res.status(403).json({ error: 'Valid Entry.Projects X-Entry-Module-Auth HMAC proof is required.', code: 'UNTRUSTED_PROJECTS_PRODUCER' });
      }
      const candidateLedgerId = Number(body.ledgerId);
      if (!Number.isSafeInteger(candidateLedgerId) || candidateLedgerId <= 0) {
        return res.status(400).json({ error: 'ledgerId must be a positive integer.', code: 'INVALID_LEDGER_ID' });
      }
      if (Number(ledgerIdFor(req)) !== candidateLedgerId) {
        return res.status(403).json({ error: 'The requested Receivables billing ledger scope is not authorized.', code: 'RECEIVABLES_LEDGER_SCOPE_FORBIDDEN' });
      }
      const entityId = String(body.entityId || '').trim();
      if (!entityId || (req.headers['x-entity-id'] && String(req.headers['x-entity-id']).trim() !== entityId)) {
        return res.status(403).json({ error: 'Project billing entity scope is missing or does not match the request scope.', code: 'RECEIVABLES_BILLING_SCOPE_FORBIDDEN' });
      }
      const decision = evaluateCrossModuleAuthority({
        envelopeHeader: req.headers['x-entry-security-envelope'] || '',
        legacyModuleAuthHeader: '',
        expectedRecipientModule: 'entry.receivables',
        expectedCapability: 'receivables:wip_invoice:create',
        producerModule: 'entry.projects',
        producerGuid: moduleGuid,
        idempotencyKey,
        tenantErpGuid: req.identityContext?.tenantErpGuid || req.system?.erpGuid || 'default',
        ledgerId: candidateLedgerId,
        transport: 'async',
        allowLegacyV1: false,
      });
      if (!decision.allowed) {
        return res.status(403).json({ error: decision.reason, code: 'UNTRUSTED_PROJECTS_PRODUCER' });
      }
      req.crossModuleAuth = decision;
      let booksMetadata = null;
      if (body.eventType === 'PROJECT_BILLING_INVOICE_REQUESTED') {
        const taxCodes = Array.isArray(body.lines) ? body.lines.map((line) => line?.taxCode).filter(Boolean) : [];
        booksMetadata = await loadBooksMetadata(req, {
          ledgerId: candidateLedgerId,
          entityId,
          effectiveDate: body.issueDate || new Date().toISOString().slice(0, 10),
          taxCodes,
        });
      }
      const result = getContext(req).service.ingestProjectBillingRequest(body, {
        booksMetadata,
        actor: 'entry.projects.billing',
      });
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handleError(res, req, err);
    }
  });

  router.post('/api/v1/invoices', requireDomainRole(['ar_billing_clerk', 'ar_approver', 'credit_warning_acknowledger'], { legacyRoles: ['ar_specialist', 'bookkeeper'] }), requireFinancialIdempotencyKey, async (req, res) => {
    try {
      const { service } = getContext(req);
      const ledgerId = ledgerIdFor(req);
      const entityId = req.headers['x-entity-id'] || req.body?.entityId || 'default';
      const issueDate = req.body?.issueDate ? String(req.body.issueDate) : new Date().toISOString().slice(0, 10);
      const taxCodes = Array.isArray(req.body?.lines)
        ? req.body.lines.map((line) => line?.taxCode).filter(Boolean)
        : [];
      const booksMetadata = await loadBooksMetadata(req, { ledgerId, entityId, effectiveDate: issueDate, taxCodes });
      const result = service.createInvoice({
        ...(req.body || {}),
        ledgerId,
        entityId,
        booksMetadata,
        requestId: req.requestId || '',
        actor: auditActorFor(req),
        traceId: auditTraceId(),
        // Internal preparation context is accepted only from the dedicated route.
        creditLimitExceptionPreparation: null,
        creditLimitWarningAcknowledgement: { reason: req.body?.creditLimitWarningReason },
        canAcknowledgeCreditLimitWarning: hasCapability(req, 'receivables:credit_limit:acknowledge_warning'),
      });
      res.status(202).json({ ...result, requestId: req.requestId || null });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/invoices/:id/credit-memo-source', (req, res) => {
    try {
      const source = getContext(req).service.getCreditMemoSource(ledgerIdFor(req), req.params.id);
      res.json({ source });
    } catch (err) { handleError(res, req, err); }
  });
  router.post('/api/v1/invoices/:id/credit-memos', requireDomainRole(['ar_billing_clerk'], { legacyRoles: ['ar_specialist'] }), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const { service } = getContext(req);
      const result = service.createCreditMemo({
        ...(req.body || {}),
        ledgerId: ledgerIdFor(req),
        invoiceId: req.params.id,
        entityId: req.headers['x-entity-id'] || req.body?.entityId || 'default',
        requestId: req.requestId || '',
        actor: auditActorFor(req),
        traceId: auditTraceId(),
      });
      res.status(202).json({ ...result, requestId: req.requestId || null });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/invoices/:id/adjustment-source', requireDomainRole(['ar_billing_clerk', 'ar_approver'], { legacyRoles: ['ar_specialist'] }), (req, res) => {
    try {
      const source = getContext(req).service.getAdjustmentSource(ledgerIdFor(req), req.params.id);
      res.json({ source });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/invoices/:id/debit-memos', requireDomainRole(['ar_billing_clerk'], { legacyRoles: ['ar_specialist'] }), requireFinancialIdempotencyKey, async (req, res) => {
    try {
      const ledgerId = ledgerIdFor(req);
      const entityId = req.headers['x-entity-id'] || req.body?.entityId || 'default';
      const memoDate = req.body?.memoDate ? String(req.body.memoDate) : new Date().toISOString().slice(0, 10);
      const taxCodes = Array.isArray(req.body?.lines)
        ? req.body.lines.map((line) => line?.taxCode).filter(Boolean)
        : [];
      const booksMetadata = await loadBooksMetadata(req, { ledgerId, entityId, effectiveDate: memoDate, taxCodes });
      const result = getContext(req).service.createDebitMemo({
        ...(req.body || {}), ledgerId, invoiceId: req.params.id,
        entityId, booksMetadata,
        requestId: req.requestId || '', actor: auditActorFor(req), traceId: auditTraceId(),
      });
      res.status(202).json({ ...result, requestId: req.requestId || null });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/adjustments', requireDomainRole(['ar_billing_clerk', 'ar_approver', 'credit_analyst'], { legacyRoles: ['ar_specialist'] }), (req, res) => {
    try {
      const adjustments = getContext(req).service.listAdjustments(ledgerIdFor(req), {
        sourceInvoiceId: req.query.sourceInvoiceId || null,
        documentType: req.query.documentType || null,
        status: req.query.status || null,
        limit: req.query.limit || 100,
      });
      res.json({ adjustments });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/adjustments/:id', requireDomainRole(['ar_billing_clerk', 'ar_approver', 'credit_analyst'], { legacyRoles: ['ar_specialist'] }), (req, res) => {
    try {
      const adjustment = getContext(req).service.getAdjustment(ledgerIdFor(req), req.params.id);
      res.json({ adjustment });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/late-fee-policies', requireDomainRole(['ar_approver', 'ar_billing_clerk'], { legacyRoles: ['ar_specialist'] }), (req, res) => {
    try {
      res.json({ policies: getContext(req).service.listLateFeePolicies(ledgerIdFor(req)) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/late-fee-policies', requireDomainRole(['ar_approver']), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const policy = getContext(req).service.createLateFeePolicy(
        ledgerIdFor(req), req.body || {}, req.user?.username || req.user?.id || ''
      );
      res.status(201).json({ policy });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/invoices/:id/late-fees/assess', requireDomainRole(['ar_billing_clerk'], { legacyRoles: ['ar_specialist'] }), requireFinancialIdempotencyKey, async (req, res) => {
    try {
      const { service, receivablesDb } = getContext(req);
      const ledgerId = ledgerIdFor(req);
      const entityId = req.headers['x-entity-id'] || req.body?.entityId || 'default';
      const assessmentDate = req.body?.assessmentDate ? String(req.body.assessmentDate) : new Date().toISOString().slice(0, 10);
      const taxCodes = receivablesDb.prepare(
        'SELECT DISTINCT tax_code AS taxCode FROM ar_late_fee_policies WHERE ledger_id = ? AND is_active = 1'
      ).all(Number(ledgerId || 1)).map((row) => row.taxCode).filter(Boolean);
      const booksMetadata = await loadBooksMetadata(req, { ledgerId, entityId, effectiveDate: assessmentDate, taxCodes });
      const result = service.createLateFee({
        ...(req.body || {}), ledgerId, invoiceId: req.params.id,
        entityId, booksMetadata,
        requestId: req.requestId || '', actor: auditActorFor(req), traceId: auditTraceId(),
      });
      res.status(202).json({ ...result, requestId: req.requestId || null });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/adjustments/:id/approve', requireDomainRole(['ar_approver']), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const adjustment = getContext(req).service.approveAdjustment(
        ledgerIdFor(req), req.params.id, auditActorFor(req)
      );
      res.json({ adjustment });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/adjustments/:id/reject', requireDomainRole(['ar_approver']), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const adjustment = getContext(req).service.rejectAdjustment(
        ledgerIdFor(req), req.params.id, auditActorFor(req), req.body?.reason
      );
      res.json({ adjustment });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/approvals/pending', requireDomainRole(['ar_approver']), (req, res) => {
    try {
      const approvals = getContext(req).service.listPendingApprovals(ledgerIdFor(req));
      res.json(approvals);
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/credit-memos/:id/approve', requireDomainRole(['ar_approver']), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const creditMemo = getContext(req).service.approveCreditMemo(
        ledgerIdFor(req), req.params.id, req.user?.username || req.user?.id || ''
      );
      res.json({ creditMemo });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/credit-memos/:id/reject', requireDomainRole(['ar_approver']), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const creditMemo = getContext(req).service.rejectCreditMemo(
        ledgerIdFor(req), req.params.id, req.user?.username || req.user?.id || '', req.body?.reason
      );
      res.json({ creditMemo });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/aging', (req, res) => {
    try {
      const { service } = getContext(req);
      res.json({ aging: service.getAging(ledgerIdFor(req), {
        asOfDate: req.query.asOf || new Date().toISOString().slice(0, 10),
      }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/receipts', (req, res) => {
    try {
      const { service } = getContext(req);
      res.json({ receipts: service.listReceipts(ledgerIdFor(req), {
        status: req.query.status || null, limit: req.query.limit || 100,
      }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/receipts/unapplied', (req, res) => {
    try {
      const { service } = getContext(req);
      const receipts = service.listReceipts(ledgerIdFor(req), { limit: 200 })
        .filter((receipt) => Number(receipt.unappliedCents) > 0);
      res.json({ receipts });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/receipts', requireDomainRole(['ar_cash_applier'], { legacyRoles: ['ar_specialist'] }), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const { service } = getContext(req);
      const result = service.recordReceipt({
        ...(req.body || {}),
        ledgerId: ledgerIdFor(req),
        entityId: String(req.headers['x-entity-id'] || 'default').trim().slice(0, 80) || 'default',
        requestId: req.requestId || '',
        actor: auditActorFor(req),
        traceId: auditTraceId(),
      });
      res.status(202).json({ ...result, requestId: req.requestId || null });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/receipts/:id/applications', requireDomainRole(['ar_cash_applier'], { legacyRoles: ['ar_specialist'] }), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const { service } = getContext(req);
      const result = service.applyReceipt({
        ...(req.body || {}),
        ledgerId: ledgerIdFor(req),
        receiptId: req.params.id,
        entityId: req.headers['x-entity-id'] || 'default',
        requestId: req.requestId || '',
        actor: auditActorFor(req),
        traceId: auditTraceId(),
      });
      res.status(202).json({ ...result, requestId: req.requestId || null });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/receipt-applications/:id/reverse', requireDomainRole(['ar_cash_applier'], { legacyRoles: ['ar_specialist'] }), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const result = getContext(req).service.reverseReceiptApplication({
        ledgerId: ledgerIdFor(req),
        applicationId: req.params.id,
        reason: req.body?.reason || '',
        reversalDate: req.body?.reversalDate || null,
        entityId: req.headers['x-entity-id'] || 'default',
        requestId: req.requestId || '',
        actor: auditActorFor(req),
        traceId: auditTraceId(),
      });
      res.status(202).json({ ...result, requestId: req.requestId || null });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/receipts/:id/reverse', requireDomainRole(['ar_approver']), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const result = getContext(req).service.reverseReceipt({
        ledgerId: ledgerIdFor(req),
        receiptId: req.params.id,
        reason: req.body?.reason || '',
        reversalDate: req.body?.reversalDate || null,
        entityId: req.headers['x-entity-id'] || 'default',
        requestId: req.requestId || '',
        actor: auditActorFor(req),
        traceId: auditTraceId(),
      });
      res.status(202).json({ ...result, requestId: req.requestId || null });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/reports/metrics', (req, res) => {
    try {
      res.json({
        metrics: getContext(req).service.getReceivablesMetrics({
          ledgerId: ledgerIdFor(req),
          asOfDate: req.query.asOfDate || req.query.asOf || null,
          periodDays: req.query.periodDays ? Number(req.query.periodDays) : 90,
        }),
      });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/dunning-schedules', (req, res) => {
    try {
      res.json({ schedules: getContext(req).service.listDunningSchedules(ledgerIdFor(req), { activeOnly: req.query.activeOnly === 'true' }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/dunning-schedules', requireDomainRole(['collections_specialist'], { legacyRoles: ['ar_specialist'] }), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const schedule = getContext(req).service.createDunningSchedule({
        ...(req.body || {}),
        ledgerId: ledgerIdFor(req),
        actor: auditActorFor(req).id,
      });
      res.status(201).json({ schedule });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/dunning/run', requireDomainRole(['collections_specialist'], { legacyRoles: ['ar_specialist'] }), (req, res) => {
    try {
      res.json(getContext(req).service.runDunningSchedules({
        ledgerId: ledgerIdFor(req),
        asOfDate: req.body?.asOfDate || null,
        actor: auditActorFor(req).id,
      }));
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/communications', (req, res) => {
    try {
      res.json({ communications: getContext(req).service.listCommunications(ledgerIdFor(req), {
        customerId: req.query.customerId || null,
        communicationType: req.query.communicationType || null,
        status: req.query.status || null,
      }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/communications/:id/delivery', requireDomainRole(['collections_specialist', 'ar_billing_clerk'], { legacyRoles: ['ar_specialist', 'bookkeeper'] }), (req, res) => {
    try {
      res.json(getContext(req).service.recordCommunicationDelivery({
        ...(req.body || {}),
        ledgerId: ledgerIdFor(req),
        communicationId: req.params.id,
        actor: auditActorFor(req).id,
      }));
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/statements', (req, res) => {
    try {
      res.json({ statements: getContext(req).service.listCustomerStatements(ledgerIdFor(req), {
        customerId: req.query.customerId || null,
        status: req.query.status || null,
      }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/statements/:id', (req, res) => {
    try {
      res.json({ statement: getContext(req).service.getCustomerStatement(ledgerIdFor(req), req.params.id) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/customers/:id/statements', requireDomainRole(['ar_billing_clerk'], { legacyRoles: ['ar_specialist'] }), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const result = getContext(req).service.generateCustomerStatement({
        ...(req.body || {}),
        ledgerId: ledgerIdFor(req),
        customerId: req.params.id,
        generatedBy: auditActorFor(req).id,
        actor: auditActorFor(req).id,
      });
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/payment-plans', (req, res) => {
    try {
      res.json({ plans: getContext(req).service.listPaymentPlans(ledgerIdFor(req), {
        customerId: req.query.customerId || null,
        status: req.query.status || null,
      }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/payment-plans/:id/installments/:installmentId/record', requireDomainRole(['collections_specialist'], { legacyRoles: ['ar_specialist'] }), requireFinancialIdempotencyKey, (req, res) => {
    try {
      res.json(getContext(req).service.recordPaymentPlanInstallment({
        ...(req.body || {}),
        ledgerId: ledgerIdFor(req),
        planId: req.params.id,
        installmentId: req.params.installmentId,
        actor: auditActorFor(req).id,
      }));
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/payment-plans/:id/adjust', requireDomainRole(['collections_specialist', 'ar_approver'], { legacyRoles: ['ar_specialist'] }), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const result = getContext(req).service.adjustPaymentPlan({
        ...(req.body || {}),
        ledgerId: ledgerIdFor(req),
        planId: req.params.id,
        preparedBy: auditActorFor(req).id,
      });
      res.json(result);
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/collections/queue', (req, res) => {
    try {
      const { service } = getContext(req);
      const asOfDate = req.query.asOf || new Date().toISOString().slice(0, 10);
      const aging = service.getAging(ledgerIdFor(req), { asOfDate });
      const disputes = service.listDisputes(ledgerIdFor(req), { overdueOnly: true });
      res.json({ overdueInvoices: aging.invoices.filter((invoice) => invoice.daysPastDue > 0), overdueDisputes: disputes, asOfDate });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/disputes', (req, res) => {
    try {
      res.json({ disputes: getContext(req).service.listDisputes(ledgerIdFor(req), {
        status: req.query.status || null, overdueOnly: req.query.overdueOnly === 'true',
      }) });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/disputes', requireDomainRole(['collections_specialist', 'ar_cash_applier'], { legacyRoles: ['ar_specialist', 'bookkeeper'] }), (req, res) => {
    try {
      const dispute = getContext(req).service.createDispute({ ...(req.body || {}), ledgerId: ledgerIdFor(req) });
      res.status(201).json({ dispute });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/disputes/:id/communications', requireDomainRole(['collections_specialist'], { legacyRoles: ['ar_specialist'] }), requireFinancialIdempotencyKey, (req, res) => {
    try {
      res.status(201).json(getContext(req).service.createDisputeCommunication({
        ...(req.body || {}),
        ledgerId: ledgerIdFor(req),
        disputeId: req.params.id,
        idempotencyKey: req.headers['idempotency-key'] || req.body?.idempotencyKey || '',
        actor: auditActorFor(req).id,
      }));
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/disputes/:id/resolve', requireDomainRole(['ar_approver']), (req, res) => {
    try {
      const dispute = getContext(req).service.resolveDispute(ledgerIdFor(req), req.params.id, req.body || {});
      res.json({ dispute });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/collections/activities', requireDomainRole(['collections_specialist', 'ar_billing_clerk'], { legacyRoles: ['ar_specialist', 'bookkeeper'] }), (req, res) => {
    try {
      const activity = getContext(req).service.recordCollectionActivity({
        ...(req.body || {}), ledgerId: ledgerIdFor(req),
        actorId: req.user?.username || req.user?.id || '',
      });
      res.status(201).json({ activity });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/payment-plans', requireDomainRole(['collections_specialist'], { legacyRoles: ['ar_specialist'] }), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const plan = getContext(req).service.createPaymentPlan({
        ...(req.body || {}), ledgerId: ledgerIdFor(req),
        preparedBy: req.user?.username || req.user?.id || '',
      });
      res.status(201).json({ plan });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/payment-plans/:id/approve', requireDomainRole(['ar_approver']), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const plan = getContext(req).service.approvePaymentPlan(
        ledgerIdFor(req), req.params.id, req.user?.username || req.user?.id || ''
      );
      res.json({ plan });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/invoices/:id/write-offs', requireDomainRole(['ar_billing_clerk'], { legacyRoles: ['ar_specialist'] }), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const writeOff = getContext(req).service.createWriteOff({
        ...(req.body || {}), ledgerId: ledgerIdFor(req),
        invoiceId: req.params.id, entityId: req.headers['x-entity-id'] || 'default',
        requestId: req.requestId || '', actor: req.user?.username || req.user?.id || '',
      });
      res.status(202).json({ writeOff });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/write-offs/:id/approve', requireDomainRole(['ar_approver']), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const writeOff = getContext(req).service.approveWriteOff(
        ledgerIdFor(req), req.params.id, req.user?.username || req.user?.id || ''
      );
      res.json({ writeOff });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/write-offs/:id/reject', requireDomainRole(['ar_approver']), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const writeOff = getContext(req).service.rejectWriteOff(
        ledgerIdFor(req), req.params.id, req.user?.username || req.user?.id || '', req.body?.reason
      );
      res.json({ writeOff });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/bad-debt-provisions', requireDomainRole(['ar_approver']), requireFinancialIdempotencyKey, (req, res) => {
    try {
      const provision = getContext(req).service.createBadDebtProvision({
        ...(req.body || {}), ledgerId: ledgerIdFor(req),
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
        ledgerId: ledgerIdFor(req),
        moduleGuid,
        controlAccountCode: req.query.controlAccountCode || null,
      });
      res.json(result);
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/outbox/dispatch', outboxReleaseMw, async (req, res) => {
    try {
      const baseUrl = resolveTrustedErpBooksBaseUrl(req);
      const moduleGuid = resolveModuleGuid(req, 'receivables');
      const ledgerId = Number(ledgerIdFor(req));
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
        return res.status(403).json({ error: 'An authorized ledger context is required for Receivables accounting events.', code: 'RECEIVABLES_LEDGER_CONTEXT_REQUIRED' });
      }
      // Preserve the initiating principal for attribution and ledger scope.
      // Books separately verifies the first-party module HMAC before posting.
      const authHeaders = {};
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      const result = await getContext(req).service.dispatchReceivablesOutbox({
        erpBooksBaseUrl: baseUrl, authHeaders, moduleGuid, ledgerId,
        ...(typeof fetchImpl === 'function' ? { fetchImpl } : {}),
      });
      res.json(result);
    } catch (err) {
      if (Number.isInteger(err?.status) && err?.code) {
        return res.status(err.status).json({ error: err.message, code: err.code, requestId: req.requestId || null });
      }
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/outbox', (req, res) => {
    try {
      const db = getContext(req).receivablesDb;
      const events = db.prepare(`
        SELECT id, idempotency_key AS idempotencyKey, event_type AS eventType,
               aggregate_id AS aggregateId, status, attempts, last_error AS lastError,
               next_retry_at AS nextRetryAt, journal_entry_id AS journalEntryId,
               ledger_event_id AS ledgerEventId,
               created_at AS createdAt
        FROM ar_events_outbox WHERE ledger_id = ? ORDER BY id DESC LIMIT 100
      `).all(ledgerIdFor(req));
      res.json({ events });
    } catch (err) { handleError(res, req, err); }
  });

  router.getControlBalancesForSlug = (slug, {
    asOfDate, ledgerId = 1, moduleGuid = null, controlAccountCode = null,
  } = {}) => getContextForSlug(slug).service.getControlBalances({
    asOfDate, ledgerId, moduleGuid, controlAccountCode,
  });

  router.closeAll = () => {
    for (const entry of dbCache.values()) {
      try { entry.service.close(); } catch { /* ignore */ }
    }
    dbCache.clear();
  };

  return router;
}
