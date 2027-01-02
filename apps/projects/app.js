/**
 * Entry.Projects Express Router (`apps/projects/app.js`).
 */

import { createModuleRouteAuthority } from '../../src/middleware/module-route-authority.js';
import { MODULE_ROUTE_RULES } from './route-authority.js';
import path from 'node:path';
import { createModuleMutationAuditMiddleware } from '../../src/models/shared/module-audit-adapter.js';
import { resolveTrustedProducerModuleGuid } from '../../src/models/shared/producer-module-identity.js';
import { mapOutboxRecoveryRows } from '../../packages/shared-outbox/recovery.js';
import { fileURLToPath } from 'node:url';
import { openProjectsDatabase } from './db.js';
import { createProjectsService, ProjectsError } from './service.js';
import {
  parseCreateProjectBody,
  parseReconciliationControlBalancesQuery,
} from './request-schemas.js';
import { createJobCostingService } from './job-costing.js';
import {
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
  verifyModuleDispatchHeader,
} from '../../packages/shared-config/index.js';
import { evaluateCrossModuleAuthority } from '../../src/models/shared/cross-module-security.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createProjectsApp({ express, dataDir, inMemory = false, resolveSystemSlug, requireAuth, requireAppAccess = null, requireSubrole = null, requireCapabilityNode = null, resolveAssetsService = null, fetchImpl = null, getLedgerId, resolveModuleGuid = (req, moduleType) => resolveTrustedProducerModuleGuid(req, moduleType, { catalogMode: Boolean(req?.system?.erpGuid) }) } = {}) {
  const router = express.Router();
  const dbCache = new Map();

  function getContext(req) {
    const slug = String(resolveSystemSlug?.(req) || 'default').trim().toLowerCase();
    let entry = dbCache.get(slug);
    if (!entry) {
      const dbPath = inMemory
        ? ':memory:'
        : path.join(path.resolve(dataDir || 'data'), 'apps', 'projects', `${slug}.db`);
      const projectsDb = openProjectsDatabase(dbPath);
      const service = createProjectsService(projectsDb);
      entry = { projectsDb, service };
      dbCache.set(slug, entry);
    }
    return entry;
  }

  function handleError(res, req, err) {
    if (err instanceof ProjectsError) {
      return res.status(err.status).json({ error: err.message, code: err.code, requestId: req.requestId || null });
    }
    if (Number.isInteger(err?.status) && err?.code) {
      return res.status(err.status).json({ error: err.message, code: err.code, requestId: req.requestId || null });
    }
    return res.status(500).json({ error: err?.message || 'Internal projects error', requestId: req.requestId || null });
  }

  const authMw = requireAuth || ((_req, _res, next) => next());
  const appAccessMw =
    typeof requireAppAccess === 'function'
      ? requireAppAccess('projects', 'Entry.Projects')
      : (_req, _res, next) => next();
  const outboxReleaseMw =
    typeof requireSubrole === 'function'
      ? requireSubrole('projects:outbox:releaser')
      : (_req, res) => res.status(503).json({
        error: 'Projects outbox release authorisation is unavailable.',
        code: 'PROJECTS_OUTBOX_GUARD_UNAVAILABLE',
      });

  router.use(express.static(PUBLIC_DIR));
  router.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'Entry.Projects', moduleKey: 'entry.projects', status: 'ok', timestamp: new Date().toISOString() });
  });

  router.use('/api/v1', authMw, appAccessMw, createModuleMutationAuditMiddleware({
    moduleKey: 'entry.projects',
    getDb: (req) => getContext(req).projectsDb,
  }));
  if (typeof requireCapabilityNode === 'function') {
    router.use(createModuleRouteAuthority({ moduleKey: 'entry.projects', rules: MODULE_ROUTE_RULES, requireCapabilityNode }));
  }

  router.get('/api/v1/projects', authMw, (req, res) => {
    try {
      res.json({ projects: getContext(req).service.listProjects() });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/reconciliation/control-balances', authMw, (req, res) => {
    try {
      const input = parseReconciliationControlBalancesQuery(req.query, req.headers);
      if (typeof getLedgerId === 'function') {
        let authorized;
        try {
          authorized = Number(getLedgerId(req));
        } catch (err) {
          return res.status(Number.isInteger(err?.status) ? err.status : 403).json({
            error: err?.message || 'The requested Projects ledger scope is not authorized.',
            code: err?.code || 'PROJECTS_LEDGER_SCOPE_FORBIDDEN',
          });
        }
        if (!Number.isSafeInteger(authorized) || authorized <= 0 || authorized !== input.ledgerId) {
          return res.status(403).json({ error: 'The requested Projects ledger scope is not authorized.', code: 'PROJECTS_LEDGER_SCOPE_FORBIDDEN' });
        }
        input.ledgerId = authorized;
      }
      res.json(getContext(req).service.getControlBalanceReconciliation(input));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/projects', authMw, (req, res) => {
    try {
      const validated = parseCreateProjectBody(req.body ?? {});
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : 1;
      res.status(201).json({ project: getContext(req).service.createProject({
        ...validated,
        ledgerId: Number.isSafeInteger(ledgerId) && ledgerId > 0 ? ledgerId : 1,
      }) });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.patch('/api/v1/projects/:id', authMw, (req, res) => {
    try {
      const body = req.body ?? {};
      res.json({
        project: getContext(req).service.amendProject({
          projectId: req.params.id,
          name: body.name !== undefined ? body.name : null,
          contractValueCents: body.contractValueCents !== undefined ? body.contractValueCents : null,
          budgetTotalCents: body.budgetTotalCents !== undefined ? body.budgetTotalCents : null,
          actor: req.user,
        }),
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/projects/:id/status-history', authMw, (req, res) => {
    try {
      res.json({ history: getContext(req).service.getProjectStatusHistory(req.params.id) });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/projects/:id/status', authMw, (req, res) => {
    try {
      const body = req.body ?? {};
      res.json(getContext(req).service.transitionProjectStatus({
        projectId: req.params.id,
        toStatus: body.status ?? body.toStatus,
        reason: body.reason || '',
        changedBy: req.user?.username || req.user?.id || 'system',
      }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/projects/:id/wbs', authMw, (req, res) => {
    try {
      res.status(201).json({ wbs: getContext(req).service.createWbsElement({ projectId: req.params.id, ...(req.body ?? {}) }) });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.patch('/api/v1/wbs/:id', authMw, (req, res) => {
    try {
      const body = req.body ?? {};
      res.json({
        wbs: getContext(req).service.amendWbsElement({
          wbsElementId: req.params.id,
          name: body.name !== undefined ? body.name : null,
          baselineBudgetCents: body.baselineBudgetCents !== undefined ? body.baselineBudgetCents : null,
          percentCompleteBps: body.percentCompleteBps !== undefined ? body.percentCompleteBps : null,
          actor: req.user,
        }),
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/wbs/:id/approve-capex-gate', authMw, (req, res) => {
    try {
      // Derive attestedBy exclusively from authenticated session (Issue #71)
      res.json({
        wbs: getContext(req).service.approveCapitalizationGate({
          wbsElementId: req.params.id,
          attestedBy: req.user?.username || 'cfo',
          notes: req.body?.notes || '',
        }),
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/projects/:id/costs', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : Number(req.body?.ledgerId || 1);
      const result = getContext(req).service.recordCostEntry({
        ...(req.body ?? {}),
        projectId: req.params.id,
        idempotencyKey: req.headers['idempotency-key'] || '',
        ledgerId: Number.isSafeInteger(ledgerId) && ledgerId > 0 ? ledgerId : 1,
        actor: req.user,
      });
      res.status(201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/cip-commissionings', authMw, (req, res) => {
    try {
      res.json({
        commissionings: getContext(req).service.listCipCommissionings({
          projectId: req.query.projectId || null,
        }),
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/projects/:id/cip-commissionings', authMw, (req, res) => {
    try {
      const body = req.body ?? {};
      let ledgerId = 1;
      if (typeof getLedgerId === 'function') {
        const authorized = Number(getLedgerId(req));
        if (!Number.isSafeInteger(authorized) || authorized <= 0) {
          return res.status(403).json({ error: 'An authorized ledger context is required for CIP commissioning.', code: 'PROJECTS_COMMISSIONING_LEDGER_REQUIRED' });
        }
        if (body.ledgerId !== undefined && Number(body.ledgerId) !== authorized) {
          return res.status(403).json({ error: 'The requested ledger scope is not authorized for CIP commissioning.', code: 'PROJECTS_COMMISSIONING_LEDGER_FORBIDDEN' });
        }
        ledgerId = authorized;
      } else if (body.ledgerId !== undefined && body.ledgerId !== null) {
        ledgerId = Number(body.ledgerId);
      }
      const result = getContext(req).service.requestCipCommissioning({
        ...body,
        projectId: req.params.id,
        ledgerId,
        idempotencyKey: req.headers['idempotency-key'] || body.idempotencyKey || '',
        actor: req.user,
      });
      res.status(201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/cip-commissionings/dispatch', authMw, (req, res) => {
    try {
      const assetsService = typeof resolveAssetsService === 'function' ? resolveAssetsService(req) : null;
      if (!assetsService || typeof assetsService.capitalizeProjectCipAsset !== 'function') {
        return res.status(503).json({ error: 'The tenant Entry.Assets service is unavailable.', code: 'ASSETS_COMMISSIONING_SERVICE_UNAVAILABLE' });
      }
      res.json(getContext(req).service.dispatchCipCommissionings(assetsService, { actor: req.user }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/cip-commissionings/:id/approve', authMw, (req, res) => {
    try {
      const result = getContext(req).service.approveCipCommissioning({
        commissioningId: req.params.id,
        approvedBy: req.user?.username || req.user?.id || '',
        notes: req.body?.notes || '',
      });
      res.json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/cip-commissionings/:id/reject', authMw, (req, res) => {
    try {
      const result = getContext(req).service.rejectCipCommissioning({
        commissioningId: req.params.id,
        rejectedBy: req.user?.username || req.user?.id || '',
        reason: req.body?.reason || req.body?.notes || '',
      });
      res.json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/projects/:id/wip/accumulate', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : Number(req.body?.ledgerId || 1);
      const result = getContext(req).service.accumulateBillableWip({
        ...(req.body ?? {}),
        projectId: req.params.id,
        idempotencyKey: req.headers['idempotency-key'] || '',
        ledgerId: Number.isSafeInteger(ledgerId) && ledgerId > 0 ? ledgerId : 1,
        actor: req.user,
      });
      res.status(201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/projects/:id/wip/release', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : Number(req.body?.ledgerId || 1);
      const result = getContext(req).service.releaseBillableWip({
        ...(req.body ?? {}),
        projectId: req.params.id,
        idempotencyKey: req.headers['idempotency-key'] || '',
        ledgerId: Number.isSafeInteger(ledgerId) && ledgerId > 0 ? ledgerId : 1,
        actor: req.user,
      });
      res.status(201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/projects/:id/poc/revalue', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : Number(req.body?.ledgerId || 1);
      const result = getContext(req).service.revaluePercentageOfCompletion({
        ...(req.body ?? {}),
        projectId: req.params.id,
        idempotencyKey: req.headers['idempotency-key'] || '',
        ledgerId: Number.isSafeInteger(ledgerId) && ledgerId > 0 ? ledgerId : 1,
        actor: req.user,
      });
      res.status(201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/projects/:id/evm-poc', authMw, (req, res) => {
    try {
      res.json({ metrics: getContext(req).service.computeProjectEvmAndPoc({ projectId: req.params.id, ...(req.body ?? {}) }) });
    } catch (err) {
      handleError(res, req, err);
    }
  });


  router.get('/api/v1/outbox', authMw, (req, res) => {
    try {
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
        return res.status(403).json({ error: 'An authorized ledger context is required for Projects outbox recovery.', code: 'PROJECTS_OUTBOX_LEDGER_CONTEXT_REQUIRED' });
      }
      const rows = getContext(req).service.listOutboxEvents({
        ledgerId,
        status: req.query.status,
        limit: req.query.limit,
      });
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
      const moduleGuid = resolveModuleGuid(req, 'projects');
      res.json(await getContext(req).service.dispatchProjectsOutbox({
        erpBooksBaseUrl: baseUrl,
        authHeaders,
        ledgerId,
        moduleGuid,
        ...(typeof fetchImpl === 'function' ? { fetchImpl } : {}),
      }));
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/material-requests', authMw, (req, res) => {
    try {
      res.json({
        requests: getContext(req).service.listMaterialRequests({
          projectId: req.query.projectId ?? null,
          status: req.query.status || '',
        }),
      });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/projects/:id/material-requests', authMw, (req, res) => {
    try {
      const body = req.body ?? {};
      let ledgerId = 1;
      if (typeof getLedgerId === 'function') {
        const authorized = Number(getLedgerId(req));
        if (!Number.isSafeInteger(authorized) || authorized <= 0) {
          return res.status(403).json({ error: 'An authorized ledger context is required for a material request.', code: 'PROJECTS_MATERIAL_LEDGER_REQUIRED' });
        }
        if (body.ledgerId !== undefined && body.ledgerId !== null && Number(body.ledgerId) !== authorized) {
          return res.status(403).json({ error: 'The requested ledger scope is not authorized for a material request.', code: 'PROJECTS_MATERIAL_LEDGER_FORBIDDEN' });
        }
        ledgerId = authorized;
      } else if (body.ledgerId !== undefined && body.ledgerId !== null) {
        ledgerId = Number(body.ledgerId);
      }
      const result = getContext(req).service.createMaterialRequest({
        ...body,
        projectId: req.params.id,
        ledgerId,
        idempotencyKey: req.headers['idempotency-key'] || body.idempotencyKey || '',
        entityId: req.identityContext?.tenantErpGuid || req.system?.erpGuid || body.entityId || 'default',
        actor: req.user,
      });
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/material-requests/dispatch', authMw, outboxReleaseMw, async (req, res) => {
    try {
      const baseUrl = String(process.env.ENTRY_STOCK_BASE_URL || '').trim()
        || `${resolveTrustedErpBooksBaseUrl(req)}/stock`;
      const authHeaders = {};
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      let ledgerId = null;
      if (typeof getLedgerId === 'function') {
        ledgerId = Number(getLedgerId(req));
        if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
          return res.status(403).json({ error: 'An authorized ledger context is required for material request dispatch.', code: 'PROJECTS_MATERIAL_LEDGER_REQUIRED' });
        }
      }
      const out = await getContext(req).service.dispatchMaterialRequests({
        stockBaseUrl: baseUrl,
        moduleGuid: resolveModuleGuid(req, 'projects'),
        tenantErpGuid: req.identityContext?.tenantErpGuid || req.system?.erpGuid || 'default',
        authHeaders,
        ...(typeof fetchImpl === 'function' ? { fetchImpl } : {}),
        ledgerId,
        limit: req.body?.limit || 25,
      });
      res.json(out);
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/internal/stock-material-costs', (req, res) => {
    try {
      const idempotencyKey = String(req.headers['idempotency-key'] || req.body?.idempotencyKey || '').trim();
      const moduleGuid = String(req.headers['x-module-guid'] || '').trim().toLowerCase();
      const validHmac = verifyModuleDispatchHeader(req.headers['x-entry-module-auth'], {
        moduleKey: 'entry.stock',
        moduleGuid,
        idempotencyKey,
      });
      if (!validHmac) {
        return res.status(403).json({
          error: 'Valid Entry.Stock X-Entry-Module-Auth HMAC proof is required.',
          code: 'UNTRUSTED_STOCK_PRODUCER',
        });
      }
      const decision = evaluateCrossModuleAuthority({
        envelopeHeader: req.headers['x-entry-security-envelope'] || '',
        legacyModuleAuthHeader: '',
        expectedRecipientModule: 'entry.projects',
        expectedCapability: 'projects:cost:attribute',
        producerModule: 'entry.stock',
        producerGuid: moduleGuid,
        idempotencyKey,
        tenantErpGuid: req.identityContext?.tenantErpGuid || req.system?.erpGuid || '',
        ledgerId: req.body?.ledgerId === undefined || req.body?.ledgerId === null ? null : Number(req.body.ledgerId),
        transport: 'async',
        allowLegacyV1: false,
      });
      if (!decision.allowed) {
        return res.status(403).json({
          error: decision.reason,
          code: 'UNTRUSTED_STOCK_PRODUCER',
        });
      }
      req.crossModuleAuth = decision;
      const result = getContext(req).service.receiveStockMaterialCost({ ...(req.body ?? {}), idempotencyKey });
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handleError(res, req, err);
    }
  });

  // Issue #29: Job Costing, Time & Billable Expense Capture, WIP & Profitability
  router.post('/api/v1/projects/:id/quote', authMw, (req, res) => {
    try {
      const quote = createJobCostingService(getContext(req).projectsDb).setJobQuote({ projectId: req.params.id, ...(req.body ?? {}) });
      res.json({ quote });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/projects/:id/time-entries', authMw, (req, res) => {
    try {
      const entry = createJobCostingService(getContext(req).projectsDb).recordTimeEntry({ projectId: req.params.id, ...(req.body ?? {}) });
      res.status(201).json({ entry });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/projects/:id/billable-expenses', authMw, (req, res) => {
    try {
      const expense = createJobCostingService(getContext(req).projectsDb).recordBillableExpense({ projectId: req.params.id, ...(req.body ?? {}) });
      res.status(201).json({ expense });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/projects/:id/bill-wip', authMw, (req, res) => {
    try {
      const result = createJobCostingService(getContext(req).projectsDb).createBillingRequest({
        ...(req.body ?? {}),
        projectId: req.params.id,
        ledgerId: typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : (req.body?.ledgerId ?? null),
        entityId: req.identityContext?.tenantErpGuid || req.system?.erpGuid || req.body?.entityId || 'default',
        idempotencyKey: req.headers['idempotency-key'] || req.body?.idempotencyKey || '',
        actor: req.user,
      });
      res.status(result.idempotentReplay ? 200 : 202).json(result);
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/projects/:id/billing-requests', authMw, (req, res) => {
    try {
      res.json({
        requests: createJobCostingService(getContext(req).projectsDb).listBillingRequests({
          projectId: req.params.id,
          status: req.query.status || '',
        }),
      });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/billing-requests/dispatch', authMw, outboxReleaseMw, async (req, res) => {
    try {
      const baseUrl = String(process.env.ENTRY_RECEIVABLES_BASE_URL || '').trim()
        || `${resolveTrustedErpBooksBaseUrl(req)}/receivables`;
      const authHeaders = {};
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      let ledgerId = null;
      if (typeof getLedgerId === 'function') {
        ledgerId = Number(getLedgerId(req));
        if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
          return res.status(403).json({ error: 'An authorized ledger context is required for billing dispatch.', code: 'PROJECTS_BILLING_LEDGER_REQUIRED' });
        }
      }
      const out = await createJobCostingService(getContext(req).projectsDb).dispatchBillingRequests({
        receivablesBaseUrl: baseUrl,
        moduleGuid: resolveModuleGuid(req, 'projects'),
        tenantErpGuid: req.identityContext?.tenantErpGuid || req.system?.erpGuid || 'default',
        authHeaders,
        ...(typeof fetchImpl === 'function' ? { fetchImpl } : {}),
        ledgerId,
        limit: req.body?.limit || 25,
      });
      res.json(out);
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/billing-requests/:id/credit-notes', authMw, (req, res) => {
    try {
      const result = createJobCostingService(getContext(req).projectsDb).createBillingCreditNote({
        ...(req.body ?? {}),
        billingRequestId: req.params.id,
        entityId: req.identityContext?.tenantErpGuid || req.system?.erpGuid || req.body?.entityId || 'default',
        idempotencyKey: req.headers['idempotency-key'] || req.body?.idempotencyKey || '',
        actor: req.user,
      });
      res.status(result.idempotentReplay ? 200 : 202).json(result);
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/projects/:id/milestones', authMw, (req, res) => {
    try {
      const milestone = createJobCostingService(getContext(req).projectsDb).recordBillableMilestone({
        ...(req.body ?? {}), projectId: req.params.id,
      });
      res.status(201).json({ milestone });
    } catch (err) { handleError(res, req, err); }
  });

  router.post('/api/v1/milestones/:id/approve', authMw, (req, res) => {
    try {
      const milestone = createJobCostingService(getContext(req).projectsDb).approveBillableMilestone({
        milestoneId: req.params.id,
        approvedBy: req.user?.username || req.user?.id || 'system',
      });
      res.json({ milestone });
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/projects/:id/profitability', authMw, (req, res) => {
    try {
      const profitability = createJobCostingService(getContext(req).projectsDb).getProjectProfitability(req.params.id);
      res.json({ profitability });
    } catch (err) { handleError(res, req, err); }
  });

  router.getServiceForRequest = (req) => getContext(req).service;

  router.closeAll = () => {
    for (const { projectsDb } of dbCache.values()) {
      try { projectsDb.close(); } catch { /* ignore */ }
    }
    dbCache.clear();
  };

  return router;
}
