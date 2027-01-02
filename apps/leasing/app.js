/**
 * Standalone & Mountable Express App for unified `Entry.Lease` (`apps/leasing/app.js`).
 *
 * Operates on its own isolated SQLite database (`data/leasing.sqlite` or
 * `<dataDir>/apps/leasing/<slug>.db`), exposes `/health`, `/api/v1/config`,
 * commercial AASB 16 & novated packaging contract/asset/schedule/loss endpoints,
 * standardized control-balance tie-out (`GET /api/v1/reconciliation/control-balances`),
 * and a 7-state transactional outbox dispatcher + recovery API
 * (`/api/v1/outbox/{dispatch,recovery,:id/replay,:id/correct}`, `ADR-0010`)
 * posting exclusively to `Entry.Books` (`POST /api/v1/ledger-events`).
 */

import { createModuleRouteAuthority } from '../../src/middleware/module-route-authority.js';
import { MODULE_ROUTE_RULES } from './route-authority.js';
import crypto from 'node:crypto';
import path from 'node:path';
import { createModuleMutationAuditMiddleware } from '../../src/models/shared/module-audit-adapter.js';
import { fileURLToPath } from 'node:url';
import expressPkg from 'express';
import { createTrustedIdentityContext, isTrustedIdentityContext } from '../../packages/shared-identity/index.js';
import { resolveTrustedProducerModuleGuid } from '../../src/models/shared/producer-module-identity.js';
import { resolveCanonicalLedgerEventType } from '../../src/models/shared/books-ledger-event-types.js';
import { HttpError, normalizeHttpError, withTransaction } from '../../packages/shared-runtime/index.js';
import {
  getLocalConfig,
  mountStandardModuleEndpoints,
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
  verifyModuleDispatchHeader,
} from '../../packages/shared-config/index.js';
import { openLeasingDatabase } from './db.js';
import { createLeasingService } from './service.js';
import { createLeasingEnterpriseService } from './enterprise-service.js';
import { employeeVehicleEventSignatureKey } from './employee-vehicle-event-contracts.js';
import { estimateAtoMinimumResidual } from './ato-residual.js';
import {
  computeGlAndTaxWorkpaper,
  runLeasePeriodEndBatch,
  evaluateLeaseExemptionWizard,
  verifyLessorInvoice,
  bulkImportLeaseContracts,
  attachLeaseDocument,
  listLeaseDocuments,
} from './operational-tools.js';
import { LeasingRbacError } from './rbac.js';
import {
  dispatchLeasingOutbox,
  replayRejectedOutboxEvent,
  createCorrectedOutboxEvent,
  getOutboxRecoverySummary,
  OutboxLifecycleError,
} from './outbox-dispatcher.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

const DEFAULT_LEASING_CONFIG = {
  erpBooksBaseUrl: 'http://127.0.0.1:3000',
  apiToken: '',
  defaultEntityId: 'default',
  defaultLedgerId: 1,
  defaultRole: 'LESSEE',
  autoDispatchOutbox: true,
};

const ALLOWED_CONFIG_KEYS = [
  'defaultEntityId',
  'defaultLedgerId',
  'defaultRole',
  'autoDispatchOutbox',
];

export function createLeasingRouter({
  express = expressPkg,
  dataDir,
  dbPath = null,
  inMemory = false,
  resolveSystemSlug = null,
  requireAuth = (_req, _res, next) => next(),
  requireAppAccess = null, requireCapabilityNode = null,
  verifyContextToken = null,
  resolveTenantErpGuid = null,
  resolveAudit = null,
  getLedgerId = null,
  resolveModuleGuid = (req, moduleType) => resolveTrustedProducerModuleGuid(req, moduleType, { catalogMode: Boolean(req?.system?.erpGuid) }),
  resolveAssetsService = null,
  erpBooksBaseUrl: serverErpBooksBaseUrl = null,
} = {}) {
  const router = express.Router();
  const dbCache = new Map();

  function getLeasingContext(req) {
    const slug = String(req?._forcedSlug || resolveSystemSlug?.(req) || 'standalone').trim().toLowerCase();
    let entry = dbCache.get(slug);
    if (!entry) {
      const baseDataDir = path.resolve(dataDir || path.resolve(__dirname, '..', '..', 'data'));
      const targetPath = inMemory
        ? ':memory:'
        : dbPath || path.join(baseDataDir, 'apps', 'leasing', `${slug}.db`);
      const leasingDb = openLeasingDatabase(targetPath);
      // Legacy Novated import is deliberately not run during app startup. The current
      // importer duplicates account-level schedules/events across vehicles; #159 replaces
      // it with an explicit, source-aware, transactional local-data migration.
      entry = {
        slug,
        leasingDb,
        service: createLeasingService(leasingDb),
        enterprise: createLeasingEnterpriseService(leasingDb),
      };
      dbCache.set(slug, entry);
    }
    return entry;
  }

  // Request correlation ID middleware for standalone mode
  router.use((req, res, next) => {
    const reqId = req.requestId || req.headers['x-request-id'] || `req_lsg_${crypto.randomBytes(6).toString('hex')}`;
    req.requestId = String(reqId);
    res.setHeader('X-Request-Id', req.requestId);
    next();
  });

  // Shared-identity receiver guard. A pre-attached actor is never trusted by
  // itself: mounted requests must pass the host requireAuth envelope checks,
  // and configured standalone auth callbacks must return a marked trusted envelope.
  const sharedIdentityConfigured =
    typeof verifyContextToken === 'function' || typeof resolveTenantErpGuid === 'function';
  const validTenantGuid = (value) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
  const unavailableTenant = (res, req) => res.status(503).json({
    error: 'The receiving tenant identity could not be resolved.',
    code: 'RECEIVER_TENANT_UNAVAILABLE',
    requestId: req.requestId || null,
  });
  const rejectIdentity = (res, req, code, error) => res.status(401).json({
    error,
    code,
    requestId: req.requestId || null,
  });

  const validateUpstreamIdentity = (req) => {
    const identityContext = req.identityContext;
    if (!isTrustedIdentityContext(identityContext) || !Object.isFrozen(identityContext)) {
      return {
        status: 401,
        code: 'TRUSTED_IDENTITY_CONTEXT_REQUIRED',
        error: 'A trusted, server-created identity context is required.',
      };
    }
    if (!req.user) {
      return {
        status: 401,
        code: 'AUTHENTICATED_PRINCIPAL_REQUIRED',
        error: 'An authenticated tenant principal is required.',
      };
    }
    const principalType = identityContext.principalType;
    const principalId = identityContext.principalId;
    if (
      !['human', 'integration'].includes(principalType) ||
      !/^[1-9][0-9]*$/.test(String(principalId || ''))
    ) {
      return {
        status: 401,
        code: 'TYPED_PRINCIPAL_REQUIRED',
        error: 'A trusted human or integration principal is required.',
      };
    }
    const actorPrincipalId = principalType === 'integration'
      ? String(req.user.integrationId ?? req.user.id ?? '')
      : String(req.user.id ?? '');
    if (
      actorPrincipalId !== principalId ||
      (principalType === 'integration' && req.user.principalType !== 'integration' && req.user.isIntegration !== true) ||
      (principalType === 'human' && (req.user.principalType === 'integration' || req.user.isIntegration === true))
    ) {
      return {
        status: 401,
        code: 'PRINCIPAL_CONTEXT_MISMATCH',
        error: 'The authenticated actor does not match the trusted principal context.',
      };
    }
    if (typeof resolveTenantErpGuid !== 'function') {
      return {
        status: 503,
        code: 'RECEIVER_TENANT_UNAVAILABLE',
        error: 'The receiving tenant identity could not be resolved.',
      };
    }
    let receiverTenantErpGuid;
    try {
      receiverTenantErpGuid = String(resolveTenantErpGuid(req) || '').trim().toLowerCase();
    } catch {
      return {
        status: 503,
        code: 'RECEIVER_TENANT_UNAVAILABLE',
        error: 'The receiving tenant identity could not be resolved.',
      };
    }
    if (!validTenantGuid(receiverTenantErpGuid)) {
      return {
        status: 503,
        code: 'RECEIVER_TENANT_UNAVAILABLE',
        error: 'The receiving tenant identity is invalid.',
      };
    }
    if (identityContext.tenantErpGuid !== receiverTenantErpGuid) {
      return {
        status: 401,
        code: 'TENANT_IDENTITY_MISMATCH',
        error: 'The identity context does not belong to the receiving tenant.',
      };
    }
    return null;
  };

  const runUpstreamAuth = (req, res, next) => requireAuth(req, res, (error) => {
    if (error) return next(error);
    if (!sharedIdentityConfigured) return next();
    const failure = validateUpstreamIdentity(req);
    if (failure) {
      return res.status(failure.status).json({
        error: failure.error,
        code: failure.code,
        requestId: req.requestId || null,
      });
    }
    return next();
  });

  const authGuard = (req, res, next) => {
    // Existing actors must be revalidated by the configured upstream auth
    // middleware; they cannot short-circuit the receiver's trust boundary.
    if (req.user || Object.prototype.hasOwnProperty.call(req, 'identityContext')) {
      return runUpstreamAuth(req, res, next);
    }

    const tokenHeader = req.headers['x-entry-identity'] || '';
    const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const candidate = tokenHeader || bearer;
    if (candidate && typeof verifyContextToken === 'function') {
      let claims = null;
      try {
        claims = verifyContextToken(candidate);
      } catch {
        claims = null;
      }
      if (!claims) {
        return rejectIdentity(res, req, 'INVALID_IDENTITY_TOKEN', 'The shared identity token is invalid.');
      }
      if (typeof resolveTenantErpGuid !== 'function') return unavailableTenant(res, req);
      let receiverTenantErpGuid = null;
      try {
        receiverTenantErpGuid = String(resolveTenantErpGuid(req) || '').trim().toLowerCase();
      } catch {
        return unavailableTenant(res, req);
      }
      const signedTenantErpGuid = String(claims.tenantErpGuid || '').trim().toLowerCase();
      if (!validTenantGuid(receiverTenantErpGuid)) return unavailableTenant(res, req);
      if (!validTenantGuid(signedTenantErpGuid) || signedTenantErpGuid !== receiverTenantErpGuid) {
        return rejectIdentity(
          res,
          req,
          'TENANT_IDENTITY_MISMATCH',
          'The identity token does not belong to the receiving tenant.'
        );
      }
      let identityContext;
      try {
        identityContext = createTrustedIdentityContext(claims);
      } catch {
        return rejectIdentity(
          res,
          req,
          'TYPED_PRINCIPAL_REQUIRED',
          'A trusted human or integration principal is required.'
        );
      }
      const primaryRole = Array.isArray(claims.roles) && typeof claims.roles[0] === 'string' && claims.roles[0].trim()
        ? claims.roles[0].trim()
        : '';
      if (!primaryRole) {
        return rejectIdentity(
          res,
          req,
          'INVALID_ROLE_CLAIM',
          'A valid non-empty role claim is required.'
        );
      }
      req.user = {
        id: claims.principalId,
        principalType: claims.principalType,
        ...(claims.principalType === 'integration'
          ? { integrationId: claims.principalId, isIntegration: true, integrationIsDisabled: false }
          : { isDisabled: false }),
        tenantErpGuid: claims.tenantErpGuid,
        username: claims.username,
        role: primaryRole,
        activeDuty: claims.duty || 'operator',
        allAppsAccess: claims.allAppsAccess,
        allowedAppKeys: claims.allowedAppKeys,
      };
      Object.defineProperty(req, 'identityContext', {
        value: identityContext,
        enumerable: true,
        configurable: false,
        writable: false,
      });
      req.context = claims;
      return next();
    }
    return runUpstreamAuth(req, res, next);
  };

  const checkAppAccess = requireAppAccess
    ? requireAppAccess('leases', 'erp.leasing')
    : (_req, _res, next) => next();

  router.use(express.static(PUBLIC_DIR));
  router.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  mountStandardModuleEndpoints(router, {
    appKey: 'leasing',
    appName: 'erp.leasing',
    getContext: getLeasingContext,
    getDb: (ctx) => ctx.leasingDb,
    defaults: DEFAULT_LEASING_CONFIG,
    allowedKeys: ALLOWED_CONFIG_KEYS,
    requireAuth: authGuard,
    requireAppAccess: checkAppAccess,
  });

  // Payroll machine-to-machine acknowledgement endpoint. This route is
  // authenticated by the first-party HMAC signature rather than a user session.
  // It records an operational deduction fact only: it never moves the packaging
  // pool or creates a Books journal.
  router.post('/api/v1/employee-vehicle/payroll-deduction-events', (req, res) => {
    const idempotencyKey = String(req.headers['idempotency-key'] || '').trim();
    const entityId = String(req.headers['x-entity-id'] || '').trim();
    const ledgerId = Number(req.headers['x-ledger-id']);
    const envelope = req.body ?? {};
    if (!idempotencyKey || envelope.idempotencyKey !== idempotencyKey) {
      return res.status(400).json({ error: 'Idempotency-Key must match the signed event envelope.', code: 'IDEMPOTENCY_KEY_REQUIRED' });
    }
    if (!entityId || !Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
      return res.status(400).json({ error: 'X-Entity-Id and a positive X-Ledger-Id are required.', code: 'EVENT_SCOPE_REQUIRED' });
    }
    if (['PROVIDER_REMITTANCE_ACKNOWLEDGED', 'PROVIDER_REMITTANCE_REVERSED'].includes(envelope.eventType) &&
        (String(envelope.entityId || '') !== entityId || Number(envelope.ledgerId) !== ledgerId)) {
      return res.status(403).json({ error: 'Signed event envelope entity/ledger does not match the authenticated delivery scope.', code: 'EVENT_SCOPE_MISMATCH' });
    }
    if (!verifyModuleDispatchHeader(req.headers['x-entry-module-auth'], {
      moduleKey: 'entry.pay', moduleGuid: '', idempotencyKey: employeeVehicleEventSignatureKey(envelope, { entityId, ledgerId }),
    })) {
      return res.status(403).json({ error: 'A valid first-party Entry.Pay signature is required.', code: 'UNTRUSTED_EVENT_PRODUCER' });
    }
    try {
      const ctx = getLeasingContext(req);
      const result = ctx.enterprise.recordEmployeeVehiclePayrollDeductionEvent(envelope, { entityId, ledgerId });
      return res.status(result.replayed ? 200 : 201).json(result);
    } catch (err) {
      const status = Number(err?.status || 500);
      return res.status(status).json({
        error: err?.message || 'Unable to record Payroll deduction acknowledgement.',
        code: err?.code || 'PAYROLL_ACKNOWLEDGEMENT_FAILED',
        requestId: req.requestId || null,
      });
    }
  });

  // Treasury machine-to-machine provider remittance inbox. This records an
  // operational acknowledgement only; it never moves the packaging pool or
  // creates a second Books journal.
  router.post('/api/v1/employee-vehicle/provider-remittance-events', (req, res) => {
    const idempotencyKey = String(req.headers['idempotency-key'] || '').trim();
    const entityId = String(req.headers['x-entity-id'] || '').trim();
    const ledgerId = Number(req.headers['x-ledger-id']);
    const envelope = req.body ?? {};
    if (!idempotencyKey || envelope.idempotencyKey !== idempotencyKey) {
      return res.status(400).json({ error: 'Idempotency-Key must match the signed event envelope.', code: 'IDEMPOTENCY_KEY_REQUIRED' });
    }
    if (!entityId || !Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
      return res.status(400).json({ error: 'X-Entity-Id and a positive X-Ledger-Id are required.', code: 'EVENT_SCOPE_REQUIRED' });
    }
    const moduleGuid = String(req.headers['x-module-guid'] || '').trim();
    let expectedGuid = '';
    try {
      expectedGuid = String(resolveModuleGuid(req, 'treasury') || '').trim();
    } catch (err) {
      return res.status(Number.isInteger(err?.status) ? err.status : 403).json({
        error: err?.message || 'The trusted Treasury module registration is unavailable.',
        code: err?.code || 'UNTRUSTED_EVENT_PRODUCER',
      });
    }
    if (moduleGuid.toLowerCase() !== expectedGuid.toLowerCase() || envelope.producerModule !== 'entry.treasury') {
      return res.status(403).json({ error: 'The signed Treasury module identity does not match the trusted registration.', code: 'UNTRUSTED_EVENT_PRODUCER' });
    }
    if (!verifyModuleDispatchHeader(req.headers['x-entry-module-auth'], {
      moduleKey: 'entry.treasury', moduleGuid,
      idempotencyKey: employeeVehicleEventSignatureKey(envelope, { entityId, ledgerId }),
    })) {
      return res.status(403).json({ error: 'A valid first-party Entry.Treasury signature is required.', code: 'UNTRUSTED_EVENT_PRODUCER' });
    }
    try {
      const ctx = getLeasingContext(req);
      const result = envelope.eventType === 'PROVIDER_REMITTANCE_REVERSED'
        ? ctx.enterprise.recordEmployeeVehicleProviderRemittanceReversalEvent(envelope, { entityId, ledgerId })
        : ctx.enterprise.recordEmployeeVehicleProviderRemittanceEvent(envelope, { entityId, ledgerId });
      return res.status(result.replayed ? 200 : 201).json(result);
    } catch (err) {
      const status = Number(err?.status || 500);
      return res.status(status).json({
        error: err?.message || 'Unable to record Treasury provider remittance acknowledgement.',
        code: err?.code || 'PROVIDER_REMITTANCE_ACKNOWLEDGEMENT_FAILED',
        requestId: req.requestId || null,
      });
    }
  });
  router.use('/api/v1', authGuard, checkAppAccess, createModuleMutationAuditMiddleware({
    moduleKey: 'entry.lease',
    getDb: (req) => getLeasingContext(req).leasingDb,
    resolveAudit,
    getLedgerId,
  }));
  if (typeof requireCapabilityNode === 'function') {
    router.use(createModuleRouteAuthority({ moduleKey: 'entry.lease', rules: MODULE_ROUTE_RULES, requireCapabilityNode }));
  }

  router.get('/api/v1/contracts', (req, res) => {
    const ctx = getLeasingContext(req);
    const contracts = ctx.service.listContracts({
      entityId: req.query.entityId || null,
      ledgerId: req.query.ledgerId ? Number(req.query.ledgerId) : null,
    });
    res.json({ app: 'erp.leasing', contracts });
  });

  router.post('/api/v1/contracts', (req, res) => {
    const ctx = getLeasingContext(req);
    const body = req.body ?? {};
    const contract = ctx.service.createContract({
      ...body,
      entityId: body.entityId || req.headers['x-entity-id'] || req.context?.activeEntityId || 'default',
      ledgerId: body.ledgerId || Number(req.headers['x-ledger-id'] || req.context?.activeLedgerId || 1),
    });
    res.status(201).json({ contract });
  });

  router.get('/api/v1/contracts/:id', (req, res) => {
    const ctx = getLeasingContext(req);
    res.json({ contract: ctx.service.getContract(req.params.id) });
  });

  router.patch('/api/v1/contracts/:id', (req, res) => {
    const ctx = getLeasingContext(req);
    const contract = ctx.service.updateContract(req.params.id, req.body ?? {});
    res.json({ contract });
  });

  router.get('/api/v1/contracts/:id/events', (req, res) => {
    const ctx = getLeasingContext(req);
    const events = ctx.service.listContractEvents(req.params.id);
    res.json({ events });
  });

  router.post('/api/v1/contracts/:id/assets', (req, res) => {
    const ctx = getLeasingContext(req);
    const contract = ctx.service.addAsset(req.params.id, req.body ?? {});
    res.status(201).json({ contract });
  });

  router.post('/api/v1/contracts/:id/schedules', (req, res) => {
    const ctx = getLeasingContext(req);
    const contract = ctx.service.addSchedule(req.params.id, req.body ?? {});
    res.status(201).json({ contract });
  });

  router.post('/api/v1/contracts/:id/loss-schedules', (req, res) => {
    const ctx = getLeasingContext(req);
    const contract = ctx.service.addLossSchedule(req.params.id, req.body ?? {});
    res.status(201).json({ contract });
  });

  router.post('/api/v1/contracts/:id/events', async (req, res, next) => {
    try {
      const ctx = getLeasingContext(req);
      const body = req.body ?? {};
      const statusMap = {
        LEASE_ACCEPTED: 'accepted',
        LEASE_COMMENCED: 'active',
        LEASE_MODIFIED: 'modified',
        LEASE_RATE_ADJUSTED: 'modified',
        LEASE_CASUALTY_SETTLED: 'casualty_settled',
        LEASE_TERMINATED_EARLY: 'terminated_early',
        LEASE_EXPIRED: 'expired',
        LEASE_ASSET_DISPOSED: 'expired',
      };
      const canonicalEventType = resolveCanonicalLedgerEventType(body.eventType);
      const existingContract = ctx.service.getContract(req.params.id);
      const debitAccountId = body.debitAccountId ?? existingContract.debitAccountId ?? null;
      const creditAccountId = body.creditAccountId ?? existingContract.creditAccountId ?? null;
      const result = ctx.service.transitionAndEmitEvent(req.params.id, {
        nextStatus: statusMap[canonicalEventType] || null,
        eventType: canonicalEventType,
        effectiveDate: body.effectiveDate,
        amountCents: body.amountCents,
        debitAccountId,
        creditAccountId,
        description: body.description,
        extraPayload: {
          ...(existingContract.taxTreatment && existingContract.taxTreatment !== 'NONE'
            ? { taxTreatment: existingContract.taxTreatment }
            : {}),
          ...(body.payload || {}),
        },
        idempotencyKey: req.headers['idempotency-key'] || body.idempotencyKey || '',
        requestId: req.requestId,
      });

      const localCfg = getLocalConfig(ctx.leasingDb, DEFAULT_LEASING_CONFIG);
      let dispatch = null;
      let dispatchError = null;
      if (localCfg.autoDispatchOutbox !== false && body.autoDispatch !== false && (req.headers.cookie || req.headers.authorization || localCfg.apiToken)) {
        try {
          const erpBooksBaseUrl = resolveTrustedErpBooksBaseUrl(req, { serverErpBooksBaseUrl });
          const authHeaders = {};
          if (localCfg.apiToken) authHeaders.Authorization = `Bearer ${localCfg.apiToken}`;
          else if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
          else if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
          dispatch = await dispatchLeasingOutbox(ctx.leasingDb, { erpBooksBaseUrl, authHeaders });
          const evtResult = (dispatch?.results || []).find(
            (r) => Number(r.outboxEventId) === Number(result.outboxEventId)
          );
          if (evtResult && evtResult.status !== 'posted') {
            dispatchError = evtResult.error || `Dispatch failed (${evtResult.status})`;
          }
        } catch (err) {
          if (err instanceof UntrustedServiceUrlError) {
            return res.status(err.status).json({ error: { code: err.code, message: err.message, requestId: req.requestId || '' } });
          }
          dispatchError = String(err?.message || err);
        }
      }

      res.status(201).json({ ...result, dispatch, dispatchError });
    } catch (err) {
      next(err);
    }
  });

  router.post('/api/v1/contracts/:id/events/:outboxId/reverse', async (req, res, next) => {
    try {
      const ctx = getLeasingContext(req);
      const events = ctx.service.listContractEvents(req.params.id);
      const orig = events.find((e) => Number(e.id) === Number(req.params.outboxId));
      if (!orig) {
        return res.status(404).json({ error: `Outbox event #${req.params.outboxId} not found.` });
      }
      if (orig.reversedByOutboxId) {
        return res.status(409).json({ error: `Event #${orig.id} has already been reversed.` });
      }
      if (orig.status !== 'posted' || !orig.journalEntryId || !orig.ledgerEventId) {
        return res.status(400).json({ error: 'Only posted events synced to Entry.Books can be reversed.' });
      }
      const contract = ctx.service.getContract(req.params.id);
      const origDebit = orig.payload?.debitAccountId || contract.debitAccountId || null;
      const origCredit = orig.payload?.creditAccountId || contract.creditAccountId || null;
      const reason = String(req.body?.reason || 'Reversed from Entry.Lease').trim();

      const revResult = ctx.service.transitionAndEmitEvent(req.params.id, {
        eventType: 'LEASE_MODIFIED',
        effectiveDate: req.body?.reversalDate || new Date().toISOString().slice(0, 10),
        amountCents: orig.amountCents,
        debitAccountId: origCredit,
        creditAccountId: origDebit,
        description: `Reversal of JE #${orig.journalEntryId}: ${orig.description || orig.eventType} (${reason})`,
        extraPayload: {
          reversesOutboxId: orig.id,
          reversesLedgerEventId: orig.ledgerEventId,
          reversesJournalEntryId: orig.journalEntryId,
          reason,
        },
        requestId: req.requestId,
      });

      const localCfg = getLocalConfig(ctx.leasingDb, DEFAULT_LEASING_CONFIG);
      let dispatch = null;
      let dispatchError = null;
      const erpBooksBaseUrl = resolveTrustedErpBooksBaseUrl(req, { serverErpBooksBaseUrl });
      const authHeaders = {};
      if (localCfg.apiToken) authHeaders.Authorization = `Bearer ${localCfg.apiToken}`;
      else if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      else if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;

      dispatch = await dispatchLeasingOutbox(ctx.leasingDb, { erpBooksBaseUrl, authHeaders });
      const revDispatch = (dispatch?.results || []).find(
        (r) => Number(r.outboxEventId) === Number(revResult.outboxEventId)
      );
      if (!revDispatch || revDispatch.status !== 'posted') {
        dispatchError = revDispatch?.error || 'Failed to post reversal to Entry.Books.';
        return res.status(502).json({ error: dispatchError, dispatch });
      }

      ctx.service.markOutboxReversed(orig.id, revResult.outboxEventId);
      res.status(201).json({
        reversedOutboxId: orig.id,
        reversalOutboxId: revResult.outboxEventId,
        ledgerEventId: revDispatch.ledgerEventId,
        journalEntryId: revDispatch.journalEntryId,
        dispatch,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/api/v1/outbox', (req, res) => {
    const ctx = getLeasingContext(req);
    const events = ctx.service.listOutboxEvents({
      status: req.query.status || null,
      limit: req.query.limit || 50,
    });
    res.json({ events });
  });

  router.get('/api/v1/outbox/recovery', (req, res) => {
    const ctx = getLeasingContext(req);
    res.json(getOutboxRecoverySummary(ctx.leasingDb));
  });

  const resolveActorAndBook = (req, ctx) => {
    // Derive identity strictly from authenticated req.user and book strictly from system slug (#75)
    const userId = String(req.user?.username || '').trim();
    const bookId = String(ctx?.slug || 'default').trim();
    return { userId: userId || 'anonymous', bookId };
  };

  router.post('/api/v1/outbox/:id/replay', (req, res, next) => {
    try {
      const ctx = getLeasingContext(req);
      const { userId: actorId, bookId } = resolveActorAndBook(req, ctx);
      const governanceMode = req.ctx?.erpStore?.getEntityContext?.()?.governanceMode || null;
      ctx.enterprise.rbac.assertAuthorized({
        userId: actorId,
        bookId,
        allowedRoles: ['LEASE_ACCOUNTANT', 'LEASING_ADMIN'],
        action: 'OUTBOX_REPLAY',
        governanceMode,
      });
      const result = replayRejectedOutboxEvent(ctx.leasingDb, req.params.id, {
        actorId,
        reason: req.body?.reason || '',
        confirmPeriodReopened: Boolean(req.body?.confirmPeriodReopened),
      });
      res.json(result);
    } catch (err) {
      if (err instanceof OutboxLifecycleError) {
        return res.status(err.status).json({ error: err.message, code: err.code, details: err.details, requestId: req.requestId });
      }
      next(err);
    }
  });

  router.post('/api/v1/outbox/:id/correct', (req, res, next) => {
    try {
      const ctx = getLeasingContext(req);
      const { userId: actorId, bookId } = resolveActorAndBook(req, ctx);
      const governanceMode = req.ctx?.erpStore?.getEntityContext?.()?.governanceMode || null;
      ctx.enterprise.rbac.assertAuthorized({
        userId: actorId,
        bookId,
        allowedRoles: ['LEASE_ACCOUNTANT', 'LEASING_ADMIN'],
        action: 'OUTBOX_CORRECT',
        governanceMode,
      });
      const result = createCorrectedOutboxEvent(ctx.leasingDb, req.params.id, {
        correctedPayload: req.body?.correctedPayload || null,
        effectiveDate: req.body?.effectiveDate || null,
        description: req.body?.description || null,
        reason: req.body?.reason || '',
        actorId,
        authorizeLockedPeriodAdjustment: Boolean(req.body?.authorizeLockedPeriodAdjustment),
      });
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof OutboxLifecycleError) {
        return res.status(err.status).json({ error: err.message, code: err.code, details: err.details, requestId: req.requestId });
      }
      next(err);
    }
  });

  router.post('/api/v1/outbox/dispatch', async (req, res, next) => {
    try {
      const ctx = getLeasingContext(req);
      const { userId: actorId, bookId } = resolveActorAndBook(req, ctx);
      const governanceMode = req.ctx?.erpStore?.getEntityContext?.()?.governanceMode || null;
      ctx.enterprise.rbac.assertAuthorized({
        userId: actorId,
        bookId,
        allowedRoles: ['LEASE_ACCOUNTANT', 'LEASING_ADMIN'],
        action: 'OUTBOX_DISPATCH',
        governanceMode,
      });
      const localCfg = getLocalConfig(ctx.leasingDb, DEFAULT_LEASING_CONFIG);
      const erpBooksBaseUrl = resolveTrustedErpBooksBaseUrl(req, { serverErpBooksBaseUrl });

      const authHeaders = {};
      if (req.body?.apiToken || localCfg.apiToken) {
        authHeaders.Authorization = `Bearer ${req.body?.apiToken || localCfg.apiToken}`;
      } else if (req.headers.authorization) {
        authHeaders.Authorization = req.headers.authorization;
      } else if (req.headers.cookie) {
        authHeaders.Cookie = req.headers.cookie;
      }

      const dispatchResult = await dispatchLeasingOutbox(ctx.leasingDb, {
        erpBooksBaseUrl,
        authHeaders,
      });
      res.json(dispatchResult);
    } catch (err) {
      next(err);
    }
  });

  // --- Enterprise Leasing RBAC, Accounting, Analytics, Compliance & Novated Routes ---
  const actorCtx = (req) => {
    const ctx = getLeasingContext(req);
    return resolveActorAndBook(req, ctx);
  };

  router.post('/api/v1/roles', (req, res, next) => {
    try {
      const ctx = getLeasingContext(req);
      const { userId: actorId, bookId } = resolveActorAndBook(req, ctx);
      const isErpOrModuleAdmin =
        req.user?.activeDuty === 'admin' ||
        req.user?.role === 'admin' ||
        Boolean(req.ctx?.erpStore?.getUserGrants?.(req.user?.id)?.isErpAdmin) ||
        Boolean(req.ctx?.erpStore?.getUserGrants?.(req.user?.id)?.modules?.leases?.isModuleAdmin);
      const callerLeasingRoles = ctx.enterprise.rbac.getUserRoles(actorId, bookId).map((r) => r.roleKey);
      if (!isErpOrModuleAdmin && !callerLeasingRoles.includes('LEASING_ADMIN')) {
        throw new LeasingRbacError(
          'Only LEASING_ADMIN or an ERP/Module Administrator may assign leasing roles.',
          'LEASING_ADMIN_REQUIRED',
          403
        );
      }
      const assigned = ctx.enterprise.rbac.assignRole({
        ...(req.body ?? {}),
        bookId,
        grantedBy: actorId,
      });
      res.status(201).json({ assignment: assigned });
    } catch (err) {
      next(err);
    }
  });

  router.get('/api/v1/approvals', (req, res) => {
    const ctx = getLeasingContext(req);
    res.json({ logs: ctx.enterprise.rbac.listApprovalLogs(req.query.limit || 100) });
  });

  router.patch('/api/v1/contracts/:id/metadata', (req, res) => {
    const ctx = getLeasingContext(req);
    const contract = ctx.enterprise.updateContractMetadata(req.params.id, req.body ?? {}, actorCtx(req));
    res.json({ contract });
  });

  router.post('/api/v1/contracts/:id/credit-reviews', (req, res) => {
    const ctx = getLeasingContext(req);
    const review = ctx.enterprise.submitCreditReview(req.params.id, req.body ?? {}, actorCtx(req));
    res.status(201).json({ review });
  });

  router.post('/api/v1/credit-reviews/:id/approve', (req, res) => {
    const ctx = getLeasingContext(req);
    const review = ctx.enterprise.approveCreditReview(req.params.id, req.body ?? {}, actorCtx(req));
    res.json({ review });
  });

  router.post('/api/v1/contracts/:id/audit-review', (req, res) => {
    const ctx = getLeasingContext(req);
    const log = ctx.enterprise.recordAuditReview(req.params.id, req.body ?? {}, actorCtx(req));
    res.status(201).json({ log });
  });

  router.post('/api/v1/contracts/:id/classify', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.classifyContract(req.params.id, req.body ?? {}, actorCtx(req));
    res.status(201).json(result);
  });

  router.post('/api/v1/contracts/:id/cpi-reset', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.applyContractCpiReset(req.params.id, req.body ?? {}, actorCtx(req));
    res.json(result);
  });

  router.post('/api/v1/contracts/:id/compliance-docs', (req, res) => {
    const ctx = getLeasingContext(req);
    const doc = ctx.enterprise.addComplianceDoc(req.params.id, req.body ?? {}, actorCtx(req));
    res.status(201).json({ doc });
  });

  router.get('/api/v1/compliance/expiring', (req, res) => {
    const ctx = getLeasingContext(req);
    const docs = ctx.enterprise.listExpiringComplianceDocs({
      withinDays: req.query.withinDays || 30,
      asOfDate: req.query.asOfDate || new Date().toISOString().slice(0, 10),
    });
    res.json({ docs });
  });

  router.post('/api/v1/contracts/:id/payment-lines', (req, res) => {
    const ctx = getLeasingContext(req);
    const line = ctx.enterprise.addPaymentLine(req.params.id, req.body ?? {});
    res.status(201).json({ line });
  });

  router.get('/api/v1/collections/aging', (req, res) => {
    const ctx = getLeasingContext(req);
    res.json(ctx.enterprise.getDelinquencyAging({ asOfDate: req.query.asOfDate }));
  });

  router.post('/api/v1/securitization/pools', (req, res) => {
    const ctx = getLeasingContext(req);
    const pool = ctx.enterprise.createSecuritizationPool(req.body ?? {});
    res.status(201).json({ pool });
  });

  const novatedScope = (req) => ({
    entityId: String(req.context?.activeEntityId || req.headers['x-entity-id'] || 'default'),
    ledgerId: Number(req.context?.activeLedgerId || req.headers['x-ledger-id'] || 1),
  });

  router.get('/api/v1/ato-residual-estimate', (req, res) => {
    const result = estimateAtoMinimumResidual({ leaseStartDate: req.query.leaseStartDate, leaseEndDate: req.query.leaseEndDate, fbtBaseCostCents: req.query.fbtBaseCostCents !== undefined ? Number(req.query.fbtBaseCostCents) : 0, termYears: req.query.termYears !== undefined ? Number(req.query.termYears) : null });
    res.json(result);
  });

  router.get('/api/v1/novated-packaging-profiles', (req, res) => {
    const ctx = getLeasingContext(req);
    const profiles = ctx.enterprise.listPackagingProfiles(novatedScope(req));
    res.json({ profiles });
  });

  router.post('/api/v1/novated-packaging-profiles', (req, res) => {
    const ctx = getLeasingContext(req);
    const profile = ctx.enterprise.createPackagingProfile(req.body ?? {}, { ...actorCtx(req), ...novatedScope(req) });
    res.status(201).json({ profile });
  });

  router.get('/api/v1/novated-packaging-profiles/:id', (req, res) => {
    const ctx = getLeasingContext(req);
    res.json({ profile: ctx.enterprise.getPackagingProfile(req.params.id, novatedScope(req)) });
  });

  router.patch('/api/v1/novated-packaging-profiles/:id', (req, res) => {
    const ctx = getLeasingContext(req);
    const profile = ctx.enterprise.updatePackagingProfile(req.params.id, req.body ?? {}, { ...actorCtx(req), ...novatedScope(req) });
    res.json({ profile });
  });

  router.get('/api/v1/novated-packaging-profiles/:id/opening-balance', (req, res) => {
    const ctx = getLeasingContext(req);
    const openingBalance = ctx.enterprise.getNovatedOpeningBalanceState(req.params.id, novatedScope(req));
    res.json({ openingBalance });
  });

  router.post('/api/v1/novated-packaging-profiles/:id/opening-balance', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.postNovatedOpeningBalance(req.params.id, {
      ...actorCtx(req), ...novatedScope(req),
    });
    res.status(201).json(result);
  });

  router.post('/api/v1/novated-packaging-profiles/:id/opening-balance/reverse', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.reverseNovatedOpeningBalance(req.params.id, req.body ?? {}, {
      ...actorCtx(req), ...novatedScope(req),
    });
    res.status(201).json(result);
  });

  router.get('/api/v1/novated-packaging-profiles/:id/schedules', (req, res) => {
    const ctx = getLeasingContext(req);
    const schedules = ctx.enterprise.listPackagingSchedules(req.params.id, { asOfDate: req.query.asOfDate ?? null, ...novatedScope(req) });
    res.json({ schedules });
  });

  router.post('/api/v1/novated-packaging-profiles/:id/schedules', (req, res) => {
    const ctx = getLeasingContext(req);
    const schedule = ctx.enterprise.createPackagingSchedule(req.params.id, req.body ?? {}, { ...actorCtx(req), ...novatedScope(req) });
    res.status(201).json({ schedule });
  });

  router.patch('/api/v1/novated-packaging-profiles/:id/schedules/:scheduleId', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.updatePackagingSchedule(
      req.params.id, req.params.scheduleId, req.body ?? {}, { ...actorCtx(req), ...novatedScope(req) }
    );
    res.json(result);
  });

  router.delete('/api/v1/novated-packaging-profiles/:id/schedules/:scheduleId', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.deletePackagingSchedule(
      req.params.id, req.params.scheduleId, { ...actorCtx(req), ...novatedScope(req) }
    );
    res.json(result);
  });

  router.get('/api/v1/novated-packaging-profiles/:id/pool', (req, res) => {
    const ctx = getLeasingContext(req);
    const transactions = ctx.enterprise.listPackagingPoolTransactions(req.params.id, { asOfDate: req.query.asOfDate ?? null, ...novatedScope(req) });
    res.json({ transactions });
  });

  router.post('/api/v1/novated-packaging-profiles/:id/pool', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.createPackagingPoolTransaction(req.params.id, req.body ?? {}, { ...actorCtx(req), ...novatedScope(req) });
    res.status(201).json(result);
  });

  router.post('/api/v1/novated-packaging-profiles/:id/pool/:transactionId/reverse', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.reversePackagingPoolTransaction(
      req.params.id, req.params.transactionId, req.body ?? {}, { ...actorCtx(req), ...novatedScope(req) }
    );
    res.status(201).json(result);
  });

  router.get('/api/v1/novated-packaging-profiles/:id/tax-report', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.getTaxSavingsReport(req.params.id, req.query, novatedScope(req));
    res.json(result);
  });

  router.get('/api/v1/novated-packaging-profiles/:id/reconcile', (req, res) => {
    const ctx = getLeasingContext(req);
    res.json(ctx.enterprise.reconcilePackagingPool(req.params.id, { asOfDate: req.query.asOfDate ?? null, ...novatedScope(req) }));
  });

  router.post('/api/v1/contracts/:id/novated-deed', (req, res) => {
    const ctx = getLeasingContext(req);
    const deed = ctx.enterprise.createNovatedDeed(req.params.id, req.body ?? {}, { ...actorCtx(req), ...novatedScope(req) });
    res.status(201).json({ deed });
  });

  // Create the underlying lease contract and its Novated deed atomically. A failed
  // deed validation must not leave an orphaned novated lease contract behind.
  router.post('/api/v1/novated-packaging-profiles/:id/deeds', (req, res) => {
    const ctx = getLeasingContext(req);
    const body = req.body ?? {};
    const result = withTransaction(ctx.leasingDb, () => {
      const contract = ctx.service.createContract({
        title: body.vehicleLabel,
        contractNumber: body.contractNumber || '',
        counterpartyName: body.financierName || '',
        role: 'LESSEE',
        leaseType: 'novated',
        primaryStartDate: body.deedStartDate,
        maturityDate: body.deedEndDate,
        periodicPaymentCents: Number(body.monthlyLeaseNetCents || 0),
        paymentFrequency: 'monthly',
        principalCents: Number(body.fbtBaseCostCents || 0),
        entityId: novatedScope(req).entityId,
        ledgerId: novatedScope(req).ledgerId,
      });
      const deed = ctx.enterprise.createNovatedDeed(contract.id, {
        ...body,
        profileId: Number(req.params.id),
      }, { ...actorCtx(req), ...novatedScope(req) });
      return { contract, deed };
    });
    res.status(201).json(result);
  });

  router.get('/api/v1/novated-deeds/:id/employee-vehicle-agreement', (req, res) => {
    const ctx = getLeasingContext(req);
    const agreement = ctx.enterprise.getEmployeeVehicleAgreementForDeed(
      req.params.id, novatedScope(req)
    );
    res.json({ agreement });
  });

  router.get('/api/v1/employee-vehicle-agreements/:agreementId/payroll-deduction-events', (req, res) => {
    const ctx = getLeasingContext(req);
    const events = ctx.enterprise.listEmployeeVehiclePayrollDeductionEvents(
      req.params.agreementId, novatedScope(req)
    );
    res.json({ events });
  });

  router.get('/api/v1/employee-vehicle-agreements/:agreementId/provider-remittance-events', (req, res) => {
    const ctx = getLeasingContext(req);
    const events = ctx.enterprise.listEmployeeVehicleProviderRemittanceEvents(
      req.params.agreementId, novatedScope(req)
    );
    res.json({ events });
  });

  router.get('/api/v1/employee-vehicle-agreements/:agreementId/provider-remittance-reversal-events', (req, res) => {
    const ctx = getLeasingContext(req);
    const events = ctx.enterprise.listEmployeeVehicleProviderRemittanceReversals(
      req.params.agreementId, novatedScope(req)
    );
    res.json({ events });
  });

  router.post('/api/v1/employee-vehicle-agreements/:agreementId/accounting-assessments', (req, res) => {
    const ctx = getLeasingContext(req);
    const assessment = ctx.enterprise.createEmployeeVehicleAccountingAssessment(
      req.params.agreementId, req.body ?? {}, { ...actorCtx(req), ...novatedScope(req) }
    );
    res.status(201).json({ assessment });
  });

  router.post('/api/v1/employee-vehicle-agreements/:agreementId/successions', (req, res) => {
    const ctx = getLeasingContext(req);
    const succession = ctx.enterprise.createEmployeeVehicleAgreementSuccession(
      req.params.agreementId, req.body ?? {}, { ...actorCtx(req), ...novatedScope(req) }
    );
    res.status(201).json({ succession });
  });

  router.post('/api/v1/employee-vehicle-agreement-successions/:id/decision', (req, res) => {
    const ctx = getLeasingContext(req);
    const succession = ctx.enterprise.decideEmployeeVehicleAgreementSuccession(
      req.params.id, req.body ?? {}, { ...actorCtx(req), ...novatedScope(req) }
    );
    res.status(201).json({ succession });
  });

  router.post('/api/v1/employee-vehicle-accounting-assessments/:id/decision', (req, res) => {
    const ctx = getLeasingContext(req);
    const assessment = ctx.enterprise.decideEmployeeVehicleAccountingAssessment(
      req.params.id, req.body ?? {}, { ...actorCtx(req), ...novatedScope(req) }
    );
    res.status(201).json({ assessment });
  });

  router.patch('/api/v1/novated-deeds/:id', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.updateNovatedDeed(req.params.id, req.body ?? {}, { ...actorCtx(req), ...novatedScope(req) });
    res.json(result);
  });

  router.post('/api/v1/novated-deeds/:id/schedules', (req, res) => {
    const ctx = getLeasingContext(req);
    const schedule = ctx.enterprise.addPackagingSchedule(req.params.id, req.body ?? {}, { ...actorCtx(req), ...novatedScope(req) });
    res.status(201).json({ schedule });
  });

  router.post('/api/v1/novated-deeds/:id/pool', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.postPackagingPoolTransaction(req.params.id, req.body ?? {}, { ...actorCtx(req), ...novatedScope(req) });
    res.status(201).json(result);
  });

  router.post('/api/v1/novated-deeds/:id/reconcile-lifecycle', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.reconcileNovatedDeedLifecycle(
      req.params.id, req.body ?? {}, { ...actorCtx(req), ...novatedScope(req) }
    );
    res.json(result);
  });

  router.post('/api/v1/novated-deeds/:id/revert', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.revertNovatedDeed(req.params.id, req.body ?? {}, { ...actorCtx(req), ...novatedScope(req) });
    res.json(result);
  });

  router.post('/api/v1/novated-deeds/:id/settle', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.settleNovatedDeed(
      req.params.id, req.body ?? {}, { ...actorCtx(req), ...novatedScope(req) }
    );
    res.status(201).json(result);
  });

  router.post('/api/v1/analytics/lease-vs-buy', (req, res) => {
    const ctx = getLeasingContext(req);
    res.json(ctx.enterprise.analytics.calculateLeaseVsBorrowToBuy(req.body ?? {}));
  });

  router.post('/api/v1/analytics/lessor-yield', (req, res) => {
    const ctx = getLeasingContext(req);
    res.json(ctx.enterprise.analytics.calculateLessorYieldAndSlv(req.body ?? {}));
  });

  router.post('/api/v1/analytics/true-lease-check', (req, res) => {
    const ctx = getLeasingContext(req);
    res.json(ctx.enterprise.analytics.evaluateUsTrueLeaseGuardrails(req.body ?? {}));
  });

  // --- ERP.Leasing Tier 1 AASB 16 Remediation Endpoints (§3.1-§3.4) ---
  router.post('/api/v1/contracts/:id/initial-conditions', (req, res) => {
    const ctx = getLeasingContext(req);
    const condition = ctx.enterprise.addInitialCondition(req.params.id, req.body ?? {}, actorCtx(req));
    res.status(201).json({ condition });
  });

  router.get('/api/v1/contracts/:id/initial-conditions', (req, res) => {
    const ctx = getLeasingContext(req);
    res.json({ conditions: ctx.enterprise.listInitialConditions(req.params.id) });
  });

  router.post('/api/v1/reclassifications/run', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.reclassifyLeaseLiabilities(req.body ?? {}, actorCtx(req));
    res.status(201).json(result);
  });

  router.post('/api/v1/contracts/:id/modifications', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.applyLeaseModification(req.params.id, req.body ?? {}, actorCtx(req));
    res.status(201).json(result);
  });

  router.post('/api/v1/modifications/batch-cpi', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.applyBatchCpiEscalation(req.body ?? {}, actorCtx(req));
    res.status(201).json(result);
  });

  router.get('/api/v1/disclosures/aasb16', (req, res) => {
    const ctx = getLeasingContext(req);
    const pack = ctx.enterprise.getAasb16DisclosurePack({
      fromDate: req.query.fromDate || undefined,
      toDate: req.query.toDate || undefined,
      entityId: req.query.entityId || 'default',
      ledgerId: req.query.ledgerId ? Number(req.query.ledgerId) : 1,
    });
    res.json(pack);
  });

  // --- ERP.Leasing Tier 2 Enterprise & Multi-Entity Parity Routes (§4.1-§4.3, §6.2) ---
  router.get('/api/v1/assets-sync/events', (req, res) => {
    const ctx = getLeasingContext(req);
    res.json({ events: ctx.enterprise.listAssetSyncEvents({ status: req.query.status || null }) });
  });

  router.post('/api/v1/assets-sync/dispatch', (req, res, next) => {
    try {
      const ctx = getLeasingContext(req);
      const assetsService = typeof resolveAssetsService === 'function' ? resolveAssetsService(req) : null;
      if (!assetsService || typeof assetsService.syncRouAsset !== 'function') {
        return res.status(503).json({
          error: { code: 'ASSETS_SYNC_SERVICE_UNAVAILABLE', message: 'The tenant Entry.Assets service is unavailable.' },
          requestId: req.requestId || '',
        });
      }
      const result = ctx.enterprise.syncPendingRouAssetsToAssetsService(assetsService);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/api/v1/subleases', (req, res) => {
    const ctx = getLeasingContext(req);
    const link = ctx.enterprise.registerSublease(req.body ?? {}, actorCtx(req));
    res.status(201).json(link);
  });

  router.patch('/api/v1/contracts/:id/currency', (req, res) => {
    const ctx = getLeasingContext(req);
    const contract = ctx.enterprise.setContractCurrencyProfile(req.params.id, req.body ?? {});
    res.json({ contract });
  });

  router.post('/api/v1/contracts/:id/fx-remeasure', (req, res) => {
    const ctx = getLeasingContext(req);
    const result = ctx.enterprise.remeasureForeignCurrencyLease(req.params.id, req.body ?? {}, actorCtx(req));
    res.status(201).json(result);
  });

  router.post('/api/v1/ibr-curves', (req, res) => {
    const ctx = getLeasingContext(req);
    const rate = ctx.enterprise.upsertIbrCurveRate(req.body ?? {});
    res.status(201).json({ rate });
  });

  router.get('/api/v1/ibr-curves/lookup', (req, res) => {
    const ctx = getLeasingContext(req);
    const rate = ctx.enterprise.lookupIbrRate({
      entityId: req.query.entityId || 'default',
      currency: req.query.currency || 'AUD',
      tenorMonths: req.query.tenorMonths ? Number(req.query.tenorMonths) : 36,
      asOfDate: req.query.asOfDate || undefined,
    });
    res.json({ rate });
  });

  router.post('/api/v1/simulator/what-if', (req, res) => {
    const ctx = getLeasingContext(req);
    res.json(ctx.enterprise.simulateLeaseWhatIf(req.body ?? {}));
  });

  router.get('/api/v1/alerts/critical-dates', (req, res) => {
    const ctx = getLeasingContext(req);
    res.json(
      ctx.enterprise.getCriticalDateAlerts({
        asOfDate: req.query.asOfDate || undefined,
        horizonMonths: req.query.horizonMonths ? Number(req.query.horizonMonths) : 12,
      })
    );
  });

  // --- ERP.Leasing Phase 6 Operational Tooling & Book-to-Tax Workpapers (§6.1–§6.2) ---
  router.get('/api/v1/reconciliations/gl-and-tax', (req, res) => {
    const ctx = getLeasingContext(req);
    res.json(
      computeGlAndTaxWorkpaper(ctx.leasingDb, ctx.enterprise, {
        fromDate: req.query.fromDate || undefined,
        toDate: req.query.toDate || req.query.asOfDate || undefined,
        taxRate: req.query.taxRate ? Number(req.query.taxRate) : 0.30,
        entityId: req.query.entityId || null,
        ledgerId: req.query.ledgerId || null,
      })
    );
  });

  router.post('/api/v1/period-end/run-batch', (req, res) => {
    const ctx = getLeasingContext(req);
    const body = req.body ?? {};
    const result = runLeasePeriodEndBatch(
      ctx.leasingDb,
      ctx.enterprise,
      {
        periodDate: body.periodDate,
        dryRun: body.dryRun !== false,
        includeReclassification: body.includeReclassification !== false,
        entityId: body.entityId || null,
        ledgerId: body.ledgerId || null,
      },
      actorCtx(req)
    );
    res.status(result.dryRun ? 200 : 201).json(result);
  });

  router.post('/api/v1/tools/exemption-check', (req, res) => {
    res.json(evaluateLeaseExemptionWizard(req.body ?? {}));
  });

  router.post('/api/v1/tools/verify-invoice', (req, res) => {
    const ctx = getLeasingContext(req);
    res.json(verifyLessorInvoice(ctx.leasingDb, req.body ?? {}));
  });

  router.post('/api/v1/tools/bulk-import', (req, res) => {
    const ctx = getLeasingContext(req);
    const rows = Array.isArray(req.body) ? req.body : req.body?.contracts || [];
    res.status(201).json(bulkImportLeaseContracts(ctx.service, rows));
  });

  router.get('/api/v1/contracts/:id/documents', (req, res) => {
    const ctx = getLeasingContext(req);
    res.json({ documents: listLeaseDocuments(ctx.leasingDb, req.params.id) });
  });

  router.post('/api/v1/contracts/:id/documents', (req, res) => {
    const ctx = getLeasingContext(req);
    const { userId: uploadedBy } = resolveActorAndBook(req, ctx);
    const doc = attachLeaseDocument(ctx.leasingDb, req.params.id, {
      ...(req.body ?? {}),
      uploadedBy,
    });
    res.status(201).json({ document: doc });
  });

  // Standardized Tier 3 Subledger Control Account Reconciliation Endpoint (v1.1.0)
  router.get('/api/v1/reconciliation/control-balances', (req, res) => {
    const rawAsOf = req.query.asOf !== undefined && req.query.asOf !== ''
      ? String(req.query.asOf).trim()
      : new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawAsOf) ||
        Number.isNaN(new Date(`${rawAsOf}T00:00:00.000Z`).getTime()) ||
        new Date(`${rawAsOf}T00:00:00.000Z`).toISOString().slice(0, 10) !== rawAsOf) {
      throw new HttpError('Query parameter "asOf" must be a valid YYYY-MM-DD date.', 400, 'INVALID_AS_OF_DATE');
    }
    const rawModuleGuid = req.query.moduleGuid || req.headers['x-module-guid'] || null;
    const moduleGuid = rawModuleGuid ? String(rawModuleGuid).trim() : null;
    if (moduleGuid && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(moduleGuid)) {
      throw new HttpError('moduleGuid must be a valid UUID when provided.', 400, 'INVALID_MODULE_GUID');
    }
    const rawLedgerId = req.query.ledgerId ?? req.headers['x-ledger-id'] ?? null;
    let ledgerId = null;
    if (rawLedgerId !== null && rawLedgerId !== undefined && String(rawLedgerId).trim() !== '') {
      ledgerId = Number(rawLedgerId);
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
        throw new HttpError('Query/header ledgerId must be a positive integer when provided.', 400, 'INVALID_LEDGER_ID');
      }
    }
    const rawEntityId = req.query.entityId || req.headers['x-entity-id'] || null;
    const entityId = rawEntityId ? String(rawEntityId).trim().slice(0, 80) : null;
    const ctx = getLeasingContext(req);
    res.json(
      ctx.enterprise.getControlBalances({
        asOfDate: rawAsOf,
        entityId,
        ledgerId,
        moduleGuid,
      })
    );
  });

  router.getLeasingContextForSlug = (slug) => getLeasingContext({ _forcedSlug: slug });

  router.use((err, req, res, next) => {
    if (err instanceof LeasingRbacError || err instanceof UntrustedServiceUrlError) {
      return res.status(err.status).json({
        error: { code: err.code, message: err.message, requestId: req.requestId || '' },
      });
    }
    return next(err);
  });

  router.closeAll = () => {
    for (const { leasingDb } of dbCache.values()) {
      try { leasingDb.close(); } catch { /* ignore */ }
    }
    dbCache.clear();
  };

  return router;
}

export function createStandaloneLeasingApp(options = {}) {
  const app = expressPkg();
  app.use(expressPkg.json({ limit: '1mb' }));
  const router = createLeasingRouter({ ...options, express: expressPkg });
  app.use(router);
  app.use((err, req, res, _next) => {
    const normalized = normalizeHttpError(err);
    const { status, code, message, details, validationErrors } = normalized;
    const detailsField = details !== undefined ? { details } : {};
    const validationErrorsField = validationErrors !== undefined ? { validationErrors } : {};
    res.status(status).json({
      error: { code, message, requestId: req.requestId || '', ...detailsField, ...validationErrorsField },
      requestId: req.requestId || '',
    });
  });
  app.closeAll = router.closeAll;
  return app;
}
