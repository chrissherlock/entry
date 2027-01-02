/**
 * Express application factory (`createApp`) supporting both single-SQLite-DB
 * and multi-database catalog modes.
 *
 * Wires the HTTP security pipeline (proxy trust, security headers, `/readyz`,
 * CSRF/origin checks, rate limits, auth lockout, and idempotency), scopes
 * per-request domain models via `AsyncLocalStorage` proxies, and mounts the
 * versioned `/api/v1` controller router and static assets.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createSystemLogger, generateRequestId, stripFilePathsFromText } from './middleware/logger.js';
import { normalizeHttpError, runWithBusinessActionId } from '../packages/shared-runtime/index.js';
import { createRequestTracing } from './middleware/request-tracing.js';
import { ensureBusinessActionSchema, createBusinessAction, getBusinessAction, registerBusinessActionEvidence, resolveBusinessActionIdFromAuditRecord, buildBusinessActionReport, viewerCanViewActionReport, ACTION_REPORT_PERMISSION, BUSINESS_ACTION_MODULE_CAPABILITIES } from './models/shared/business-action-lineage.js';
import {
  EXTERNAL_SUPPORT_REDACTION_PROFILE,
  EXTERNAL_SUPPORT_POLICY_VERSION,
  MAX_EXTERNAL_RELATED_TRACES,
  buildExternalSupportTraceBundle,
} from './models/diagnostics/external-support-redactor.js';

import { createApiV1Router } from './controllers/index.js';
import { createAuthRouter } from './controllers/auth.js';
import {
  PLATFORM_ADMIN_COOKIE_NAME,
  classifyPlatformAdminRequestHost,
  resolvePlatformAdminEndpointConfig,
} from './models/auth/platform-admin-endpoint.js';
import { fetchSubledgerControlBalances } from './models/ledger/subledger-balance-client.js';
import {
  MODULE_ROLE_CATALOG,
  JOB_ROLE_TEMPLATES,
  SOD_CONFLICT_RULES,
  mapLegacyGlobalRoleToModuleGrants,
} from './models/erp/sod-conflict-matrix.js';
import {
  authorizeExternalReviewerAction,
  ensureNaturalPersonIndependenceSchema,
  evaluateExternalReviewCompletion,
  evaluateExternalReviewerIndependence,
  evaluateNaturalPersonIndependence,
  getExternalPartyContract,
  listExternalPartyContracts,
  listNaturalPersonBindings,
  listSharedCredentials,
  recordSharedCredential,
  registerNaturalPersonBinding,
  saveExternalPartyContract,
} from './models/erp/natural-person-independence.js';
import {
  ACCOUNT_ACCESS_TIER_CATALOG,
  CAPABILITY_REGISTRY,
  INTER_MODULE_REFERENCE_PICKERS,
  SENSITIVE_FIELD_GROUPS,
  buildSodEdges,
  getDirectPrerequisites,
  mapModuleGrantToCapabilities,
  resolveActorCapabilities,
  resolveEffectiveCustomRoleScopes,
  buildPermissionTree,
  hasFullDagPermission,
} from './models/auth/permission-graph.js';
import {
  SUBROLE_CATALOG,
  SUBROLE_REGISTRY,
  MIN_SUBROLE_FOR_CAPABILITY,
  evaluateSubroleSod,
  resolveSubrolesFromCapabilities,
} from './models/auth/subrole-registry.js';
import { diagnoseTenantAccess } from './models/auth/access-diagnostics.js';
import {
  CURRENT_UI_RELEASE,
  DIAGNOSTIC_MODULES,
  UI_RELEASES,
  resolveUiRelease,
} from './models/shared/compatibility.js';
import { createErpShellRouter } from '../apps/shell/index.js';
import { isErpIdentityOpenError } from './models/erp/erp-db.js';
import { createLeaseApp } from '../apps/leases/app.js';
import { createTreasuryApp } from '../apps/treasury/app.js';
import { createLoanApp } from '../apps/loans/app.js';
import { createStockApp } from '../apps/stock/app.js';
import { createPayrollApp } from '../apps/payroll/app.js';
import { createPayablesApp } from '../apps/payables/app.js';
import { createReceivablesApp } from '../apps/receivables/app.js';
import { createTaxApp } from '../apps/tax/app.js';
import { createProjectsApp } from '../apps/projects/app.js';
import { createInvestmentsApp } from '../apps/investments/app.js';
import { createAssetsApp } from '../apps/assets/app.js';
import { createLeasingRouter } from '../apps/leasing/app.js';
import { createLedgerEventsRouter } from './controllers/ledger-events.js';
import { openIdentityDatabase, createSharedIdentity, createTrustedIdentityContext } from '../packages/shared-identity/index.js';
import { openLoanDatabase } from '../apps/loans/db.js';
import { openStockDatabase } from '../apps/stock/db.js';
import { openPayrollDatabase } from '../apps/payroll/db.js';
import { openReceivablesDatabase } from '../apps/receivables/db.js';
import { openLeasingDatabase } from '../apps/leasing/db.js';
import { createIdempotencyMiddleware } from './middleware/idempotency.js';
import { createSecurityHeadersMiddleware } from './middleware/security-headers.js';
import { createSlidingWindowRateLimiter } from './middleware/rate-limit.js';
import { createAuthLockoutMiddleware, enforceNoStoreAuthHeaders } from './middleware/auth-lockout.js';
import { createRequireSubroleMiddleware } from './middleware/require-subrole.js';
import {
  authorizeInterModulePicker,
  loadTrustedReferencePicker,
} from './models/auth/reference-pickers.js';
import {
  ACCOUNT_SUBTYPE_LABELS,
  ACCOUNT_SUBTYPES_BY_TYPE,
  CASH_FLOW_BUCKETS,
  DEFAULT_ACCOUNTS,
} from './models/ledger/db.js';
import {
  detectAttachmentMimeType,
  LedgerError,
  MAX_ATTACHMENT_BYTES,
} from './models/ledger/ledger.js';
import {
  parseAndValidateLogoDataUrl,
  parseCookies,
  PERMISSIONS,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
} from './models/auth/auth.js';
import { actorHasPermission } from './models/auth/permissions.js';
import { extractTextFromReceiptBuffer } from './models/ocr/ocr.js';
import { parseReceiptOcr } from './models/ocr/receipt-parser.js';
import { buildSystemContext } from './models/catalog/catalog.js';
import { ensureLocalErpIdentitySchema, resolveLocalErpIdentity } from './models/auth/local-erp-identity.js';
import { buildLivenessMiddleware, buildReadinessMiddleware } from './runtime.js';
import { resolveTrustedProducerModuleGuid } from './models/shared/producer-module-identity.js';
import { resolveTraceConfig } from './models/diagnostics/trace-config.js';
import {
  getTutorialCurriculumById,
  listAvailableTutorials,
  MAZO_ACCOUNTS,
  MAZO_FISCAL_YEAR_END,
  MAZO_FISCAL_YEAR_START,
} from './models/tutorials/tutorial-mazo.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const MANUAL_DIR = path.resolve(__dirname, '..', 'docs', 'manual');
const SCREENSHOTS_DIR = path.resolve(__dirname, '..', 'docs', 'screenshots');

function bindCatalogTenantIdentity(req, system, context, authenticatedHuman = null, authenticatedIntegration = null) {
  // Catalog systems.erp_guid is the authority. The ERP metadata row is only
  // accepted as a verified mirror by getSystemContext()/openErpDatabase().
  const tenantErpGuid = String(system?.erpGuid ?? '').trim().toLowerCase();
  const mirroredErpGuid = String(
    context?.erpStore?.getErpMetadata?.()?.erpGuid ?? ''
  ).trim().toLowerCase();
  if (!tenantErpGuid || !mirroredErpGuid || mirroredErpGuid !== tenantErpGuid) {
    throw new LedgerError(
      'The Catalog tenant identity could not be verified against ERP metadata.',
      409,
      'ERP_IDENTITY_MISMATCH'
    );
  }
  const identityContext = { tenantErpGuid };
  if (authenticatedHuman !== null) {
    const userId = Number(authenticatedHuman?.id);
    if (
      !Number.isSafeInteger(userId) ||
      userId <= 0 ||
      authenticatedHuman?.isDisabled !== false
    ) {
      throw new LedgerError(
        'The authenticated tenant-local human principal could not be verified.',
        401,
        'HUMAN_PRINCIPAL_UNAVAILABLE'
      );
    }
    identityContext.principalType = 'human';
    identityContext.principalId = String(userId);
  }
  if (authenticatedIntegration !== null) {
    if (authenticatedHuman !== null) {
      throw new LedgerError(
        'A request cannot bind more than one authenticated principal.',
        401,
        'PRINCIPAL_CONTEXT_AMBIGUOUS'
      );
    }
    const integrationId = Number(authenticatedIntegration?.integrationId);
    if (
      authenticatedIntegration?.principalType !== 'integration' ||
      authenticatedIntegration?.isIntegration !== true ||
      authenticatedIntegration?.integrationIsDisabled !== false ||
      !Number.isSafeInteger(integrationId) ||
      integrationId <= 0
    ) {
      throw new LedgerError(
        'The authenticated tenant-local integration principal could not be verified.',
        401,
        'INTEGRATION_PRINCIPAL_UNAVAILABLE'
      );
    }
    identityContext.principalType = 'integration';
    identityContext.principalId = String(integrationId);
  }
  Object.defineProperty(req, 'identityContext', {
    value: createTrustedIdentityContext(identityContext),
    enumerable: true,
    configurable: false,
    writable: false,
  });
}

function bindLocalDatabaseTenantIdentity(req, db) {
  const { erpGuid } = resolveLocalErpIdentity(db);
  const identityContext = { tenantErpGuid: erpGuid };
  const user = req.user;
  if (req.sessionMode === 'token') {
    const claimsIntegrationPrincipal =
      user?.principalType === 'integration' || user?.isIntegration === true;
    if (claimsIntegrationPrincipal) {
      const integrationId = Number(user?.integrationId);
      if (
        user?.principalType !== 'integration' ||
        user?.isIntegration !== true ||
        user?.integrationIsDisabled !== false ||
        !Number.isSafeInteger(integrationId) ||
        integrationId <= 0
      ) {
        throw new LedgerError(
          'The authenticated local integration principal could not be verified.',
          401,
          'INTEGRATION_PRINCIPAL_UNAVAILABLE'
        );
      }
      identityContext.principalType = 'integration';
      identityContext.principalId = String(integrationId);
    } else if (user?.principalType && user.principalType !== 'service_token') {
      throw new LedgerError(
        'The authenticated local token principal type is unsupported.',
        401,
        'PRINCIPAL_TYPE_UNSUPPORTED'
      );
    }
  } else {
    const userId = Number(user?.id);
    if (
      !Number.isSafeInteger(userId) ||
      userId <= 0 ||
      user?.isDisabled !== false
    ) {
      throw new LedgerError(
        'The authenticated local human principal could not be verified.',
        401,
        'HUMAN_PRINCIPAL_UNAVAILABLE'
      );
    }
    identityContext.principalType = 'human';
    identityContext.principalId = String(userId);
  }
  if (Object.prototype.hasOwnProperty.call(req, 'identityContext')) {
    throw new LedgerError(
      'A local tenant identity context was already attached before trusted resolution.',
      401,
      'IDENTITY_CONTEXT_PREATTACHED'
    );
  }
  Object.defineProperty(req, 'identityContext', {
    value: createTrustedIdentityContext(identityContext),
    enumerable: true,
    configurable: false,
    writable: false,
  });
  return identityContext;
}

function recordErpIdentityOpenFailure(requestTracing, system, error) {
  // The trace is the operator-facing diagnostic reference. Store only the
  // server-resolved Catalog record reference and safe failure category; never
  // include either the expected or conflicting ERP GUID or a filesystem path.
  requestTracing.setContext({
    tenantSlug: system.slug,
    databaseId: system.id,
    module: 'entry.erp',
  });
  requestTracing.record('erp.identity.open.rejected', {
    database: 'erp',
    code: String(error?.code || 'ERP_IDENTITY_OPEN_FAILED'),
    statusCode: Number.isInteger(error?.status) ? error.status : 409,
  }, 'warn');
}

export function createApp(dbOrCatalog, options = {}) {
  const app = express();
  const systemLogger = createSystemLogger({ service: 'entry' });
  const traceStore = options.traceStore || (dbOrCatalog?.isCatalog ? dbOrCatalog.traceStore : null);
  const traceConfig = resolveTraceConfig(options.traceConfig);
  const requestTracing = createRequestTracing({
    maxTraces: traceConfig.maxTraces,
    maxEventsPerTrace: traceConfig.maxEventsPerTrace,
    store: traceStore,
    onEvent: (event) => {
      try { systemLogger.writeLogRecord(event.level, 'trace.event', event); } catch { /* logging must remain non-blocking for domain work */ }
    },
  });
  app.locals.requestTracing = requestTracing;
  app.locals.traceStore = traceStore;
  app.use((req, res, next) => {
    const requestId = generateRequestId(req.headers['x-request-id']);
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    const reqPath = String(req.path || req.originalUrl || '');
    const isCatalogOrAuthPath = reqPath.startsWith('/api/v1/catalog/') || reqPath.startsWith('/api/v1/auth/');
    if (isCatalogOrAuthPath && dbOrCatalog?.isCatalog && dbOrCatalog.withCatalogAuditContext) {
      const preCtx = {
        requestId,
        sourceIp: req.ip || req.socket?.remoteAddress || '',
        userAgent: req.headers['user-agent'] || '',
        authMethod: 'unknown',
      };
      if (reqPath.startsWith('/api/v1/catalog/')) {
        res.once('finish', () => {
          if (req._catalogRouteAuditRecorded || res.statusCode < 400) return;
          try {
            dbOrCatalog.recordCatalogAuditEvent({
              actorId: req.catalogUser?.id ? String(req.catalogUser.id) :
                req.catalogReadToken?.id ? String(req.catalogReadToken.id) : '',
              actor: req.catalogUser?.username ? `catalog-admin:${req.catalogUser.username}` :
                req.catalogReadToken?.id ? `catalog-token:${req.catalogReadToken.id}` :
                  req.user?.username ? `erp-user:${req.user.username}` : 'anonymous',
              authMethod: req.sessionMode === 'catalog-token' ? 'catalog-bearer' :
                req.catalogUser ? 'catalog-session' :
                  req.sessionMode === 'token' ? 'tenant-bearer' : 'unknown',
              action: 'catalog.pre_router_security_rejected',
              targetType: 'catalog-api-route',
              targetId: reqPath.split('?')[0].slice(0, 240),
              outcome: res.statusCode === 401 || res.statusCode === 403 || res.statusCode === 429 ? 'denied' : 'failure',
              reasonCode: `PRE_ROUTER_HTTP_${res.statusCode}`,
              requestId,
              sourceIp: preCtx.sourceIp,
              userAgent: preCtx.userAgent,
              details: { method: req.method, statusCode: res.statusCode },
            });
          } catch {
            // Best-effort pre-router audit append
          }
        });
      }
      return dbOrCatalog.withCatalogAuditContext(preCtx, () => next());
    }
    next();
  });
  app.use((req, res, next) => {
    const requestId = req.requestId;
    const t0 = process.hrtime.bigint();
    const isCatalogRevoke = process.env.ENTRY_CATALOG_REQUEST_TIMINGS === '1' &&
      req.method === 'DELETE' &&
      /^\/api\/v1\/catalog\/read-tokens\/[^/?]+(?:\?.*)?$/.test(req.originalUrl || req.url || '');
    if (isCatalogRevoke) {
      req.catalogRevokeTiming = { startedAt: performance.now(), phases: {} };
      req.catalogRevokeTiming.mark = (name) => {
        req.catalogRevokeTiming.phases[name] = Number((performance.now() - req.catalogRevokeTiming.startedAt).toFixed(3));
      };
    }
    res.on('finish', () => {
      if (isCatalogRevoke) {
        req.catalogRevokeTiming.mark('responseFinished');
        console.info('[catalog-request-timing] read-token-revoke', JSON.stringify({
          requestId: req.requestId,
          statusCode: res.statusCode,
          phases: req.catalogRevokeTiming.phases,
        }));
      }
      systemLogger.recordHttpRequest(req, res, Number(process.hrtime.bigint() - t0) / 1e6);
    });
    next();
  });
  app.use(requestTracing.middleware);
  app.disable('x-powered-by');
  // Runtime validation owns parsing and normalization; the application
  // consumes only the typed value supplied by the process entrypoint.
  app.set('trust proxy', options.trustProxy ?? false);
  app.use(createSecurityHeadersMiddleware(options.securityHeaders));
  const isMultiDb = Boolean(dbOrCatalog?.isCatalog);
  const platformAdminEndpointConfig = resolvePlatformAdminEndpointConfig({
    catalogAdminHost: options.catalogAdminHost,
    tenantHost: options.tenantHost,
    nodeEnv: options.nodeEnv,
  });
  const catalog = isMultiDb ? dbOrCatalog : null;
  if (!isMultiDb) ensureLocalErpIdentitySchema(dbOrCatalog);
  const fallbackCtx = isMultiDb ? null : buildSystemContext(dbOrCatalog);

  app.get('/livez', buildLivenessMiddleware());

  app.get(
    '/readyz',
    buildReadinessMiddleware({
      db: isMultiDb ? null : dbOrCatalog || null,
      catalog,
    })
  );

  const ctxStore = new AsyncLocalStorage();

  /**
   * Creates a Proxy that dynamically delegates property and method access to the
   * active request's tenant context slice (via `ctxStore`), falling back to
   * `fallbackCtx` when no async request store is active.
   *
   * Allows routes and controllers wired once at startup to transparently resolve
   * per-request multi-DB instances. Retrieved functions are bound to `store[key]`
   * to preserve `this`.
   *
   * @param {string} key - Context slice name to expose (e.g. `'db'`, `'ledger'`, `'auth'`).
   * @returns {Proxy} Request-scoped proxy forwarding access to `store[key]`.
   * @throws {LedgerError} 401 error if neither an active store nor `fallbackCtx` provides `key`.
   */
  function makeCtxProxy(key) {
    return new Proxy(
      {},
      {
        get(_target, prop) {
          const store = ctxStore.getStore() || fallbackCtx;
          if (!store || !store[key]) {
            throw new LedgerError('Authentication to a bookkeeping system is required.', 401);
          }
          const val = store[key][prop];
          return typeof val === 'function' ? val.bind(store[key]) : val;
        },
      }
    );
  }

  const ledger = makeCtxProxy('ledger');
  const reports = makeCtxProxy('reports');
  const reconciliation = makeCtxProxy('reconciliation');
  const budgets = makeCtxProxy('budgets');
  const recurring = makeCtxProxy('recurring');
  const periods = makeCtxProxy('periods');
  const assets = makeCtxProxy('assets');
  const payables = makeCtxProxy('payables');
  const receivables = makeCtxProxy('receivables');
  const approvals = makeCtxProxy('approvals');
  const tax = makeCtxProxy('tax');
  const fx = makeCtxProxy('fx');
  const novatedLease = makeCtxProxy('novatedLease');
  const auth = makeCtxProxy('auth');
  const audit = makeCtxProxy('audit');
  const tutorial = makeCtxProxy('tutorial');
  const accountingCommands = makeCtxProxy('accountingCommands');
  const integrationIdentities = makeCtxProxy('integrationIdentities');
  const outbox = makeCtxProxy('outbox');
  const integrationObservability = makeCtxProxy('integrationObservability');
  const moduleRegistry = makeCtxProxy('moduleRegistry');
  const dimensions = makeCtxProxy('dimensions');

  const defaultJsonParser = express.json();
  const logoJsonParser = express.json({ limit: '1mb' });
  app.use((req, res, next) => {
    if (
      /^\/api\/v1\/journal-entries\/\d+\/attachments(?:\/|$)/.test(req.path) ||
      req.path === '/api/v1/ocr/receipt' ||
      req.path === '/api/v1/catalog/systems/restore' ||
      req.path === '/api/v1/system-settings/logo' ||
      /^\/api\/v1\/reconciliations\/\d+\/import(?:\/|$)/.test(req.path) ||
      req.path === '/treasury/api/v1/statements/import-csv'
    ) {
      next();
      return;
    }
    defaultJsonParser(req, res, next);
  });
  app.use((req, res, next) => {
    if (!isMultiDb) {
      req.platformAdminContext = { isPlatform: false, isTenant: true, sharedDevelopmentLoopback: false, configured: false };
      next();
      return;
    }
    const context = classifyPlatformAdminRequestHost(req, platformAdminEndpointConfig);
    req.platformAdminContext = context;
    const requestPath = String(req.path || '/');
    if (context.invalidHost || context.unknownHost) {
      res.status(421).json({
        error: 'Misdirected request: unrecognized Host header.',
        code: 'MISDIRECTED_REQUEST',
      });
      return;
    }
    if (context.sharedDevelopmentLoopback) {
      next();
      return;
    }
    const platformSurface = requestPath === '/platform-admin' ||
      requestPath === '/platform-admin/' ||
      requestPath === '/platform-admin.html' ||
      requestPath === '/platform-admin.js' ||
      requestPath === '/systems' ||
      requestPath === '/systems.html' ||
      requestPath === '/systems.js' ||
      requestPath.startsWith('/systems/') ||
      requestPath.startsWith('/api/v1/platform-admin/') ||
      requestPath.startsWith('/api/v1/catalog/');
    if (platformSurface) {
      if (!platformAdminEndpointConfig.configured && platformAdminEndpointConfig.production) {
        res.status(503).json({
          error: 'Catalog Administrator endpoint is not configured.',
          code: 'CATALOG_ADMIN_ENDPOINT_NOT_CONFIGURED',
        });
        return;
      }
      if (!context.isPlatform) {
        res.status(404).json({
          error: 'Catalog Administrator endpoint is not available on the tenant endpoint.',
          code: 'PLATFORM_ADMIN_ENDPOINT_REQUIRED',
        });
        return;
      }
    }
    if (context.isPlatform) {
      if (requestPath === '/') {
        res.redirect(302, '/platform-admin');
        return;
      }
      const allowedPlatformSurface =
        requestPath === '/platform-admin' ||
        requestPath === '/platform-admin/' ||
        requestPath === '/platform-admin.html' ||
        requestPath === '/platform-admin.js' ||
        requestPath === '/systems' ||
        requestPath === '/systems.html' ||
        requestPath === '/systems.js' ||
        requestPath.startsWith('/systems/') ||
        requestPath === '/styles.css' ||
        requestPath === '/theme.js' ||
        requestPath === '/time.js' ||
        requestPath === '/tokens-ui.js' ||
        requestPath === '/api-client.js' ||
        requestPath === '/livez' ||
        requestPath === '/readyz' ||
        requestPath.startsWith('/erp-shared/') ||
        requestPath.startsWith('/manual/') ||
        requestPath === '/api/v1/auth/login' ||
        requestPath === '/api/v1/auth/setup' ||
        requestPath === '/api/v1/auth/logout' ||
        requestPath === '/api/v1/auth/setup-status' ||
        requestPath.startsWith('/api/v1/platform-admin/') ||
        requestPath.startsWith('/api/v1/catalog/');
      if (!allowedPlatformSurface) {
        res.status(404).json({
          error: 'Tenant application routes are not available on the Catalog Administrator endpoint.',
          code: 'PLATFORM_ADMIN_SURFACE_ONLY',
        });
        return;
      }
      if (platformAdminEndpointConfig.configured &&
          (requestPath === '/api/v1/auth/login' || requestPath === '/api/v1/auth/setup' ||
           requestPath === '/api/v1/auth/logout' || requestPath === '/api/v1/auth/setup-status')) {
        res.status(403).json({
          error: 'Use the dedicated Catalog Administrator authentication endpoint.',
          code: 'PLATFORM_ADMIN_ENDPOINT_REQUIRED',
        });
        return;
      }
      if (requestPath === '/api/v1/auth/login' && req.body?.mode !== 'catalog') {
        res.status(403).json({
          error: 'Tenant ERP sign-in is not available on the Catalog Administrator endpoint.',
          code: 'PLATFORM_ADMIN_ENDPOINT_ONLY',
        });
        return;
      }
      next();
      return;
    }
    if (requestPath === '/api/v1/auth/login' && req.body?.mode === 'catalog') {
      res.status(403).json({
        error: 'Catalog Administrator sign-in is not available on the tenant endpoint.',
        code: 'PLATFORM_ADMIN_ENDPOINT_REQUIRED',
      });
      return;
    }
    if (requestPath === '/api/v1/auth/setup') {
      res.status(403).json({
        error: 'Catalog Administrator setup is not available on the tenant endpoint.',
        code: 'PLATFORM_ADMIN_ENDPOINT_REQUIRED',
      });
      return;
    }
    next();
  });
  app.use(express.static(PUBLIC_DIR));

  app.get('/users', (_req, res) => {
    res.redirect('/settings#users');
  });

  app.get('/platform-admin', (_req, res) => {
    if (!isMultiDb) {
      res.status(404).json({ error: 'Catalog administration is only available in multi-database mode.' });
      return;
    }
    res.sendFile(path.join(PUBLIC_DIR, 'platform-admin.html'));
  });

  app.get('/systems/new', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'new-system.html'));
  });

  app.get('/systems', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'systems.html'));
  });

  app.get('/settings', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'settings.html'));
  });

  app.get('/diagnostics/traces', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'request-traces.html'));
  });

  app.get('/erp/settings', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'settings.html'));
  });

  app.get('/onboarding', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'onboarding.html'));
  });

  app.get('/tutorials', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'tutorials.html'));
  });

  app.get('/tutorial', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'tutorial-shell.html'));
  });

  app.get('/manual', (req, res, next) => {
    if (!req.originalUrl.endsWith('/')) {
      res.redirect(301, '/manual/');
      return;
    }
    next();
  });
  app.use('/manual', express.static(MANUAL_DIR));
  app.use('/screenshots', express.static(SCREENSHOTS_DIR));

  function getRawCookieToken(req) {
    const cookies = parseCookies(req.headers.cookie);
    return cookies[SESSION_COOKIE_NAME] || '';
  }

  function getPlatformAdminCookieToken(req) {
    const cookies = parseCookies(req.headers.cookie);
    return cookies[PLATFORM_ADMIN_COOKIE_NAME] || '';
  }

  function getSessionToken(req) {
    if (req.rawSessionToken !== undefined) {
      return req.rawSessionToken;
    }
    return getRawCookieToken(req) || getPlatformAdminCookieToken(req);
  }

  function parseScopedCookie(raw) {
    if (typeof raw !== 'string' || !raw) return { mode: null, slug: '', token: '' };
    if (raw.startsWith('catalog.')) {
      return { mode: 'catalog', slug: '', token: raw.slice(8) };
    }
    if (raw.startsWith('sys.')) {
      const rest = raw.slice(4);
      const dot = rest.indexOf('.');
      if (dot > 0) {
        return { mode: 'system', slug: rest.slice(0, dot), token: rest.slice(dot + 1) };
      }
    }
    return { mode: 'legacy', slug: '', token: raw };
  }

  function extractBearerToken(req) {
    const header = String(req.headers.authorization || '').trim();
    if (!header.toLowerCase().startsWith('bearer ')) return '';
    return header.slice(7).trim();
  }

  // CSRF defense-in-depth: require matching Origin and custom X-Requested-With on simple-form mutating cookie-authenticated API calls
  const enforceCsrfProtection = (req, res, next) => {
    if (extractBearerToken(req)) {
      next();
      return;
    }
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      next();
      return;
    }
    if (req.path === '/auth/login' || req.path === '/auth/setup') {
      next();
      return;
    }
    const origin = req.headers.origin;
    if (origin && req.headers.host) {
      try {
        const originHost = new URL(origin).host;
        if (originHost !== req.headers.host) {
          res.status(403).json({ error: 'Cross-origin state-mutating request blocked.', code: 'CSRF_ORIGIN_MISMATCH' });
          return;
        }
      } catch {
        res.status(403).json({ error: 'Invalid Origin header.', code: 'CSRF_INVALID_ORIGIN' });
        return;
      }
    }
    const hasCookie = Boolean(getRawCookieToken(req));
    const hasCustomHeader = Boolean(req.headers['x-requested-with']);
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    const isSimpleFormContent =
      ct.includes('application/x-www-form-urlencoded') ||
      ct.includes('multipart/form-data') ||
      ct.includes('text/plain');
    if (hasCookie && isSimpleFormContent && !hasCustomHeader) {
      res.status(403).json({ error: 'Missing X-Requested-With header on state-mutating request.', code: 'CSRF_HEADER_REQUIRED' });
      return;
    }
    next();
  };
  app.use('/api/v1', enforceCsrfProtection);

  // Catalog-scoped bearer calls are rate-limited before credential lookup,
  // so invalid tokens cannot force unbounded catalog database queries.
  const catalogInventoryBearerAuthRateLimiter = createSlidingWindowRateLimiter({
    windowMs: 60 * 1000,
    max: 300,
    keyGenerator: (req) => `catalog-inventory-auth:${req.ip || req.socket?.remoteAddress || 'unknown'}`,
    message: 'Too many catalog inventory requests. Please try again later.',
    skip: (req) => {
      const requestPath = String(req.originalUrl || req.path || '').split('?')[0];
      const bearer = extractBearerToken(req);
      return !isMultiDb || requestPath !== '/api/v1/catalog/database-inventory' ||
        !bearer.startsWith('catinv_');
    },
  });
  app.use('/api/v1/catalog/database-inventory', catalogInventoryBearerAuthRateLimiter);

  // Attach multi-DB session context (Bearer Service Token, Catalog Admin, OR System DB)
  app.use((req, res, next) => {
    const bearer = extractBearerToken(req);
    if (bearer) {
      const requestPath = String(req.originalUrl || req.path || '').split('?')[0];
      if (isMultiDb && requestPath === '/api/v1/catalog/database-inventory' && bearer.startsWith('catinv_')) {
        res.setHeader('Cache-Control', 'no-store');
        const credential = catalog.authenticateCatalogReadToken(bearer);
        if (!credential) {
          catalog.recordCatalogAuditEvent({
            actor: 'unverified-catalog-bearer', authMethod: 'catalog-bearer',
            action: 'catalog.authentication_denied', targetType: 'catalog-inventory',
            outcome: 'denied', reasonCode: 'CATALOG_TOKEN_INVALID',
            requestId: req.requestId, sourceIp: req.ip || req.socket?.remoteAddress,
            userAgent: req.headers['user-agent'],
          });
          res.status(401).json({ error: 'Invalid, expired, or revoked catalog read token.', code: 'CATALOG_TOKEN_INVALID' });
          return;
        }
        req.catalogReadToken = credential;
        req.sessionMode = 'catalog-token';
        next();
        return;
      }
      const match = /^ent_([a-zA-Z0-9-]+)_[A-Za-z0-9_-]{20,}$/.exec(bearer);
      if (!match) {
        if (isMultiDb && requestPath.startsWith('/api/v1/catalog/')) {
          if (requestPath === '/api/v1/catalog/database-inventory') {
            catalog.recordCatalogInventoryAccess({ allowed: false, actor: 'unverified-bearer' });
          }
          catalog.recordCatalogAuditEvent({
            actor: 'unverified-bearer', authMethod: 'bearer',
            action: 'catalog.authentication_denied', targetType: 'catalog-route',
            targetId: requestPath, outcome: 'denied', reasonCode: 'INVALID_BEARER_FORMAT',
            requestId: req.requestId, sourceIp: req.ip || req.socket?.remoteAddress,
            userAgent: req.headers['user-agent'],
          });
        }
        res.status(401).json({ error: 'Invalid service token format.' });
        return;
      }
      const tokenSlug = match[1];
      if (isMultiDb) {
        const sys = catalog.getSystemBySlug(tokenSlug);
        if (!sys || sys.isArchived) {
          if (requestPath.startsWith('/api/v1/catalog/')) {
            catalog.recordCatalogAuditEvent({ actor: `tenant-token:${tokenSlug}`, authMethod: 'tenant-bearer', action: 'catalog.authentication_denied', targetType: 'catalog-route', targetId: requestPath, outcome: 'denied', reasonCode: 'TENANT_TOKEN_INVALID', requestId: req.requestId, sourceIp: req.ip || req.socket?.remoteAddress, userAgent: req.headers['user-agent'] });
            if (requestPath === '/api/v1/catalog/database-inventory') catalog.recordCatalogInventoryAccess({ allowed: false, actor: `tenant-token:${tokenSlug}` });
          }
          res.status(401).json({ error: 'Service token system is unavailable or archived.' });
          return;
        }
        try {
          const ctx = catalog.getSystemContext(sys.slug);
          const tokenUser = ctx.auth.authenticateServiceToken(bearer);
          if (!tokenUser) {
            if (requestPath.startsWith('/api/v1/catalog/')) {
              catalog.recordCatalogAuditEvent({
                actor: `tenant-token:${tokenSlug}`,
                authMethod: 'tenant-bearer',
                action: 'catalog.authentication_denied',
                targetType: 'catalog-route',
                targetId: requestPath,
                outcome: 'denied',
                reasonCode: 'TENANT_TOKEN_INVALID',
                requestId: req.requestId,
                sourceIp: req.ip || req.socket?.remoteAddress || '',
                userAgent: req.headers['user-agent'] || '',
              });
              req._catalogRouteAuditRecorded = true;
            }
            if (requestPath === '/api/v1/catalog/database-inventory') {
              catalog.recordCatalogInventoryAccess({ allowed: false, actor: `tenant-token:${tokenSlug}` });
            }
            res.status(401).json({ error: 'Invalid, expired, or revoked service token.' });
            return;
          }
          // External actor is attribution metadata only; it never participates in principal binding.
          const extActor = String(req.headers['x-external-actor'] || '').trim().slice(0, 120);
          if (extActor) tokenUser.externalActor = extActor;
          tokenUser.requestId = req.requestId || null;
          bindCatalogTenantIdentity(req, sys, ctx, null, tokenUser.isIntegration ? tokenUser : null);
          req.ctx = ctx;
          req.system = sys;
          req.user = tokenUser;
          req.sessionMode = 'token';
          ctxStore.run(ctx, () => next());
          return;
        } catch (error) {
          if (isErpIdentityOpenError(error)) {
            recordErpIdentityOpenFailure(requestTracing, sys, error);
            next(error);
            return;
          }
          if (requestPath.startsWith('/api/v1/catalog/')) {
            catalog.recordCatalogAuditEvent({ actor: `tenant-token:${tokenSlug}`, authMethod: 'tenant-bearer', action: 'catalog.authentication_denied', targetType: 'catalog-route', targetId: requestPath, outcome: 'denied', reasonCode: 'TENANT_TOKEN_INVALID', requestId: req.requestId, sourceIp: req.ip || req.socket?.remoteAddress, userAgent: req.headers['user-agent'] });
            if (requestPath === '/api/v1/catalog/database-inventory') catalog.recordCatalogInventoryAccess({ allowed: false, actor: `tenant-token:${tokenSlug}` });
          }
          res.status(401).json({ error: 'Unable to authenticate service token.' });
          return;
        }
      }
      const tokenUser = auth.authenticateServiceToken(bearer);
      if (!tokenUser) {
        res.status(401).json({ error: 'Invalid, expired, or revoked service token.' });
        return;
      }
      // External actor is attribution metadata only; it never participates in principal binding.
      const extActor = String(req.headers['x-external-actor'] || '').trim().slice(0, 120);
      if (extActor) tokenUser.externalActor = extActor;
      tokenUser.requestId = req.requestId || null;
      req.user = tokenUser;
      req.sessionMode = 'token';
      next();
      return;
    }
    const raw = getRawCookieToken(req);
    if (!isMultiDb) {
      req.rawSessionToken = raw;
      next();
      return;
    }
    const platformRaw = getPlatformAdminCookieToken(req);
    const parsed = parseScopedCookie(raw);
    const platformParsed = parseScopedCookie(platformRaw);
    const platformContext = req.platformAdminContext || {};
    const platformAllowed = platformContext.isPlatform === true;
    const tenantAllowed = platformContext.isTenant === true;
    const legacyCatalogAllowed = platformContext.sharedDevelopmentLoopback === true ||
      (!platformAdminEndpointConfig.configured && platformAllowed);
    const catalogSessionToken = platformAllowed && platformParsed.mode === 'catalog' && platformParsed.token
      ? platformParsed.token
      : (tenantAllowed && legacyCatalogAllowed && parsed.mode === 'catalog' && parsed.token
        ? parsed.token
        : '');
    if (catalogSessionToken) {
      const authStarted = req.catalogRevokeTiming ? performance.now() : 0;
      const catUser = catalog.getCatalogSessionUser(catalogSessionToken);
      if (req.catalogRevokeTiming) {
        req.catalogRevokeTiming.phases.catalogSessionLookupMs =
          Number((performance.now() - authStarted).toFixed(3));
        req.catalogRevokeTiming.mark('sessionResolved');
      }
      if (catUser) {
        req.catalogUser = catUser;
        req.sessionMode = 'catalog';
        req.rawSessionToken = catalogSessionToken;
      }
      next();
      return;
    }
    const tenantParsed = parsed.mode === 'system' ? parsed : { mode: null, slug: '', token: '' };
    if (tenantAllowed && tenantParsed.mode === 'system' && tenantParsed.slug && tenantParsed.token) {
      const sys = catalog.getSystemBySlug(tenantParsed.slug);
      if (sys && !sys.isArchived) {
        try {
          const ctx = catalog.getSystemContext(sys.slug);
          const user = ctx.auth.getSessionUser(tenantParsed.token);
          if (user) {
            bindCatalogTenantIdentity(req, sys, ctx, user);
            req.ctx = ctx;
            req.system = sys;
            req.user = user;
            req.sessionMode = 'system';
            req.rawSessionToken = tenantParsed.token;
            ctxStore.run(ctx, () => next());
            return;
          }
        } catch (error) {
          if (isErpIdentityOpenError(error)) {
            recordErpIdentityOpenFailure(requestTracing, sys, error);
            next(error);
            return;
          }
          // Invalid sessions still fall through as unauthenticated. Storage
          // identity failures are different: propagate the fail-closed result
          // instead of disguising it as an expired or invalid session.
        }
      }
    }
    next();
  });

  // Enrich traces only from server-resolved context, never caller-supplied
  // tenant or actor identifiers.
  app.use((req, res, next) => {
    const user = req.user || req.catalogUser || null;
    const tenantSlug = req.system?.slug || (isMultiDb ? null : 'single');
    const moduleByPrefix = [
      ['/receivables', 'entry.books.ar'], ['/payables', 'entry.books.ap'],
      ['/payroll', 'entry.pay'], ['/treasury', 'entry.treasury'],
      ['/loans', 'entry.loans'], ['/stock', 'entry.stock'],
      ['/projects', 'entry.projects'], ['/investments', 'entry.investments'],
      ['/assets', 'entry.assets'], ['/leasing', 'entry.leasing'],
      ['/leases', 'entry.leases'], ['/tax', 'entry.tax'],
    ];
    const moduleKey = moduleByPrefix.find(([prefix]) => req.path.startsWith(prefix))?.[1] || 'entry.books';
    requestTracing.setContext({
      tenantSlug,
      databaseId: req.ctx ? (req.system?.slug || 'tenant-db') : (isMultiDb ? null : 'single-db'),
      actorId: user?.id ?? user?.userId ?? null,
      duty: user?.activeDuty ?? user?.duty ?? null,
      module: moduleKey,
    });
    requestTracing.record('request.security-context.resolved', {
      sessionMode: req.sessionMode || 'anonymous',
      authenticated: Boolean(user),
      tenantResolved: Boolean(tenantSlug),
    });
    next();
  });

  function isHttpsRequest(req) {
    return Boolean(req.secure);
  }

  function setSessionCookie(req, res, token) {
    const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
    const isCatalogSession = String(token || '').startsWith('catalog.');
    const requestPath = String(req.originalUrl || req.path || '').split('?')[0];
    const usePlatformCookie = isCatalogSession && requestPath.startsWith('/api/v1/platform-admin/');
    const cookieName = usePlatformCookie ? PLATFORM_ADMIN_COOKIE_NAME : SESSION_COOKIE_NAME;
    const sameSite = usePlatformCookie ? 'Strict' : 'Lax';
    const parts = [
      `${cookieName}=${encodeURIComponent(token)}`,
      'HttpOnly',
      `SameSite=${sameSite}`,
      'Path=/',
      `Max-Age=${maxAgeSec}`,
    ];
    if (isHttpsRequest(req)) {
      parts.push('Secure');
    }
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  function clearSessionCookie(req, res) {
    const buildCookie = (name, sameSite) => {
      const parts = [
        `${name}=`,
        'HttpOnly',
        `SameSite=${sameSite}`,
        'Path=/',
        'Max-Age=0',
      ];
      if (isHttpsRequest(req)) {
        parts.push('Secure');
      }
      return parts.join('; ');
    };
    res.setHeader('Set-Cookie', [
      buildCookie(SESSION_COOKIE_NAME, 'Lax'),
      buildCookie(PLATFORM_ADMIN_COOKIE_NAME, 'Strict'),
    ]);
  }

  function requireCatalogAuth(req, res, next) {
    req.catalogRevokeTiming?.mark('catalogAuthorizationEntered');
    if (!isMultiDb) {
      res.status(404).json({ error: 'Catalog administration is only available in multi-database mode.' });
      return;
    }
    if (!req.catalogUser) {
      catalog.recordCatalogAuditEvent({
        actor: req.user?.username ? `erp-user:${req.user.username}` :
          req.sessionMode === 'token' ? 'tenant-integration-token' : 'anonymous',
        authMethod: req.sessionMode || 'anonymous',
        action: 'catalog.authorization_denied', targetType: 'catalog-route',
        targetId: String(req.originalUrl || req.path).split('?')[0],
        outcome: 'denied', reasonCode: 'CATALOG_ADMIN_REQUIRED',
        requestId: req.requestId, sourceIp: req.ip || req.socket?.remoteAddress,
        userAgent: req.headers['user-agent'],
      });
      res.status(401).json({ error: 'Catalog Administrator authentication required.' });
      return;
    }
    next();
  }

  function requireCatalogInventoryAuth(req, res, next) {
    res.setHeader('Cache-Control', 'no-store');
    if (!isMultiDb) {
      res.status(404).json({ error: 'Catalog inventory is only available in multi-database mode.' });
      return;
    }
    if (!req.catalogUser && req.catalogReadToken?.scope !== 'catalog.systems.read') {
      catalog.recordCatalogInventoryAccess({
        allowed: false,
        actor: req.user?.username ? `erp-user:${req.user.username}` : 'anonymous',
      });
      catalog.recordCatalogAuditEvent({
        actor: req.user?.username ? `erp-user:${req.user.username}` :
          req.sessionMode === 'token' ? 'tenant-integration-token' : 'anonymous',
        authMethod: req.sessionMode || 'anonymous',
        action: 'catalog.authorization_denied', targetType: 'catalog-inventory',
        outcome: 'denied', reasonCode: 'CATALOG_INVENTORY_SCOPE_REQUIRED',
        requestId: req.requestId, sourceIp: req.ip || req.socket?.remoteAddress,
        userAgent: req.headers['user-agent'],
      });
      res.status(403).json({
        error: 'Catalog Administrator authentication or catalog.systems.read bearer scope required.',
        code: 'CATALOG_INVENTORY_FORBIDDEN',
      });
      return;
    }
    next();
  }

  function resolveBusinessActionDb(req) {
    return req?.ctx?.erpStore?.db || ctxStore.getStore()?.erpStore?.db || fallbackCtx?.erpStore?.db || null;
  }
  function businessActionModuleForPath(path) {
    const p = String(path || '');
    const map = [
      ['/payables/', 'entry.books.ap'], ['/receivables/', 'entry.books.ar'], ['/treasury/', 'entry.treasury'],
      ['/loans/', 'entry.loan'], ['/leasing/', 'entry.lease'], ['/leases/', 'entry.lease'],
      ['/payroll/', 'entry.pay'], ['/stock/', 'entry.stock'], ['/tax/', 'entry.tax'],
      ['/assets/', 'entry.assets'], ['/projects/', 'entry.projects'], ['/investments/', 'entry.investments'],
    ];
    for (const [prefix, mod] of map) if (p.startsWith(prefix)) return mod;
    if (p.startsWith('/api/v1/catalog/')) return 'platform';
    return 'entry.books';
  }
  function businessActionResponseNumbers(body) {
    let eventId = null; let journalEntryId = null;
    const visit = (value) => {
      if (!value || typeof value !== 'object') return;
      if (!eventId && Number.isSafeInteger(Number(value.eventId)) && Number(value.eventId) > 0) eventId = Number(value.eventId);
      if (!journalEntryId && Number.isSafeInteger(Number(value.journalEntryId)) && Number(value.journalEntryId) > 0) journalEntryId = Number(value.journalEntryId);
      for (const v of Object.values(value)) if (v && typeof v === 'object') visit(v);
    };
    visit(body);
    return { eventId, journalEntryId };
  }
  function withBusinessActionContext(req, res, next) {
    if (req._businessActionContextApplied) return next();
    req._businessActionContextApplied = true;
    const method = String(req.method || '').toUpperCase();
    const path = String(req.originalUrl || req.path || '').split('?')[0];
    const isCoreApiPath = path.startsWith('/api/v1/');
    const isModuleApiPath = /^\/(?:leases|leasing|treasury|loans|stock|payroll|payables|receivables|tax|projects|investments|assets)\/api\/v1(?:\/|$)/.test(path);
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) || (!isCoreApiPath && !isModuleApiPath) || path.startsWith('/api/v1/auth/')) {
      return next();
    }
    const registryDb = resolveBusinessActionDb(req);
    if (!registryDb) return next();
    let action = null;
    try {
      ensureBusinessActionSchema(registryDb);
      const suppliedId = String(req.headers['x-business-action-id'] || '').trim();
      if (suppliedId) action = getBusinessAction(registryDb, suppliedId);
      if (!action) {
        const moduleKey = businessActionModuleForPath(path);
        const created = createBusinessAction(registryDb, {
          actionKey: `${method} ${path}`,
          title: `${method} ${path}`,
          initiatingModule: moduleKey,
          initiatingPrincipal: {
            id: req.user?.id ?? req.user?.username ?? 'unknown',
            type: req.user?.isIntegration ? 'integration' : 'human',
            label: req.user?.formattedName || req.user?.displayName || req.user?.username || 'User',
          },
          tenantId: req.identityContext?.tenantErpGuid || req.system?.erpGuid || req.system?.slug || 'default',
          entityId: req.system?.slug || 'default',
          ledgerId: (() => { try { return getLedgerId(req); } catch { return null; } })(),
        });
        action = created.action;
      }
      req.businessActionId = action.businessActionId;
      req.businessActionRootId = action.rootBusinessActionId;
      req._businessActionDb = registryDb;
      res.setHeader('X-Business-Action-Id', action.businessActionId);
    } catch {
      return next();
    }
    const originalJson = res.json.bind(res);
    let capturedBody = null;
    res.json = (body) => { capturedBody = body; return originalJson(body); };
    res.on('finish', () => {
      try {
        const status = Number(res.statusCode || 200);
        const outcome = status >= 500 ? 'failed' : status >= 400 ? 'rejected' : 'success';
        const moduleKey = businessActionModuleForPath(path);
        const { eventId, journalEntryId } = businessActionResponseNumbers(capturedBody);
        registerBusinessActionEvidence(registryDb, {
          businessActionId: action.businessActionId,
          moduleKey,
          evidenceType: eventId || journalEntryId ? 'ledger_posting' : (path.includes('outbox') ? 'delivery_attempt' : 'http_request'),
          category: eventId || journalEntryId ? 'financial.posting' : 'integration.delivery',
          action: `${moduleKey}.${method.toLowerCase()}.${path.replace(/^\/+/, '').replace(/\//g, '.')}`,
          outcome,
          occurredAt: new Date().toISOString(),
          actor: {
            id: req.user?.id ?? req.user?.username ?? 'unknown',
            type: req.user?.isIntegration ? 'integration' : 'human',
            label: req.user?.formattedName || req.user?.displayName || req.user?.username || 'User',
          },
          summary: `${method} ${path} returned HTTP ${status}`,
          sourceRecordRef: `http:${method}:${path}`,
          sourceAuditRef: eventId ? `ledger_events_inbox:${eventId}` : null,
          sourceEventRef: eventId ? `ledger_events_inbox:${eventId}` : null,
          booksEventId: eventId,
          booksJournalEntryId: journalEntryId,
          requiredCapability: BUSINESS_ACTION_MODULE_CAPABILITIES[moduleKey] || null,
          metadata: { httpMethod: method, path, statusCode: status },
        });
      } catch { /* report registry evidence is supplementary */ }
    });
    return runWithBusinessActionId(action.businessActionId, next);
  }

  function requireAuth(req, res, next) {
    // Catalog Admin authentication is a separate authority plane. Its req.catalogUser
    // must never be promoted into a tenant ERP/Core principal.
    if (isMultiDb && req.catalogUser && !req.user) {
      requestTracing.record('auth.request.rejected', {
        reason: 'catalog_admin_not_tenant_principal',
      }, 'warn');
      res.status(401).json({
        error: 'Catalog Admin authentication is not a tenant ERP/Core principal.',
        code: 'CATALOG_ADMIN_NOT_TENANT_PRINCIPAL',
      });
      return;
    }

    if (!isMultiDb && !req.user) {
      const token = getSessionToken(req);
      const user = auth.getSessionUser(token);
      if (!user) {
        requestTracing.record('auth.request.rejected', { reason: 'invalid_session' }, 'warn');
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      req.user = user;
      req.sessionMode = 'session';
    }

    if (isMultiDb && (!req.user || !req.ctx)) {
      requestTracing.record('auth.request.rejected', { reason: 'missing_tenant_session' }, 'warn');
      res.status(401).json({ error: 'Authentication to a bookkeeping system is required.' });
      return;
    }
    if (!req.user) {
      requestTracing.record('auth.request.rejected', { reason: 'missing_authenticated_principal' }, 'warn');
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    if (!isMultiDb) {
      try {
        bindLocalDatabaseTenantIdentity(req, dbOrCatalog);
      } catch (error) {
        requestTracing.record('auth.request.rejected', {
          reason: 'local_tenant_identity_unavailable',
          code: String(error?.code || 'ERP_IDENTITY_CONTEXT_REQUIRED'),
        }, 'warn');
        const status = Number.isInteger(error?.status) ? error.status : 409;
        res.status(status).json({
          error: 'Verified local tenant identity context is required.',
          code: String(error?.code || 'ERP_IDENTITY_CONTEXT_REQUIRED'),
        });
        return;
      }
    }

    const hasTrustedTenantIdentity = isMultiDb
      ? Boolean(
        req.system?.erpGuid &&
        req.identityContext?.tenantErpGuid === String(req.system.erpGuid).trim().toLowerCase()
      )
      : Boolean(req.identityContext?.tenantErpGuid);
    const requiresHumanPrincipal = req.sessionMode === 'system' || req.sessionMode === 'session';
    const hasTrustedHumanPrincipal = !requiresHumanPrincipal || Boolean(
      req.identityContext?.principalType === 'human' &&
      req.identityContext?.principalId === String(req.user?.id ?? '') &&
      Number.isSafeInteger(Number(req.user?.id)) &&
      Number(req.user.id) > 0 &&
      req.user?.isDisabled === false
    );
    const claimsIntegrationPrincipal =
      req.user?.principalType === 'integration' || req.user?.isIntegration === true;
    const hasTrustedIntegrationPrincipal = !claimsIntegrationPrincipal || Boolean(
      req.user?.principalType === 'integration' &&
      req.user?.isIntegration === true &&
      req.identityContext?.principalType === 'integration' &&
      req.identityContext?.principalId === String(req.user?.integrationId ?? '') &&
      Number.isSafeInteger(Number(req.user?.integrationId)) &&
      Number(req.user.integrationId) > 0 &&
      req.user?.integrationIsDisabled === false
    );

    if (!hasTrustedTenantIdentity) {
      requestTracing.record('auth.request.rejected', {
        reason: 'missing_or_mismatched_tenant_identity_context',
      }, 'warn');
      res.status(401).json({
        error: 'Verified tenant identity context is required.',
        code: 'TENANT_IDENTITY_CONTEXT_REQUIRED',
      });
      return;
    }
    if (requiresHumanPrincipal && !hasTrustedHumanPrincipal) {
      requestTracing.record('auth.request.rejected', {
        reason: 'missing_or_mismatched_human_principal',
      }, 'warn');
      res.status(401).json({
        error: 'Verified tenant human principal is required.',
        code: 'HUMAN_PRINCIPAL_REQUIRED',
      });
      return;
    }
    if (req.sessionMode === 'token' && claimsIntegrationPrincipal && !hasTrustedIntegrationPrincipal) {
      requestTracing.record('auth.request.rejected', {
        reason: 'missing_or_mismatched_integration_principal',
      }, 'warn');
      res.status(401).json({
        error: 'Verified tenant integration principal is required.',
        code: 'INTEGRATION_PRINCIPAL_REQUIRED',
      });
      return;
    }
    if (req.sessionMode === 'token') {
      requestTracing.setContext({ actorId: req.user.id ?? req.user.userId ?? null, duty: req.user.activeDuty ?? req.user.duty ?? null });
      requestTracing.record('auth.request.authorized', { sessionMode: 'token' });
      withBusinessActionContext(req, res, next);
      return;
    }
    if (isMultiDb) {
      requestTracing.setContext({
        tenantSlug: req.system?.slug || null,
        databaseId: req.system?.slug ? `tenant:${req.system.slug}` : null,
        actorId: req.user.id ?? req.user.userId ?? null,
        duty: req.user.activeDuty ?? req.user.duty ?? null,
      });
      requestTracing.record('auth.request.authorized', { sessionMode: req.sessionMode || 'system' });
      withBusinessActionContext(req, res, next);
      return;
    }
    requestTracing.setContext({
      tenantSlug: 'single', databaseId: 'single-db',
      actorId: req.user.id ?? req.user.userId ?? null, duty: req.user.activeDuty ?? req.user.duty ?? null,
    });
    requestTracing.record('auth.request.authorized', { sessionMode: req.sessionMode || 'session' });
    return withBusinessActionContext(req, res, next);
  }

  function requirePermission(permission) {
    return (req, res, next) => {
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      if (!actorHasPermission(req.user, permission)) {
        res.status(403).json({
          error: `Permission "${permission}" is required for this action.`,
        });
        return;
      }
      next();
    };
  }

  function auditListIfAllowed(user) {
    return actorHasPermission(user, 'audit.view') ? { auditLogs: audit.list({ limit: 100 }) } : {};
  }

  function getAccessibleLedgers(user) {
    return auth.filterLedgersForUser(user, ledger.listLedgers());
  }

  function resolveAuthorizedLedgerId(user, rawLedgerId) {
    const accessible = getAccessibleLedgers(user);
    if (accessible.length === 0) {
      throw new LedgerError(
        'You do not have access to any bookkeeping systems. Contact an administrator.',
        403
      );
    }
    const selectedLedgerId = rawLedgerId === undefined || rawLedgerId === null || rawLedgerId === ''
      ? accessible[0].id
      : Number(rawLedgerId);
    if (!Number.isInteger(Number(selectedLedgerId)) || Number(selectedLedgerId) <= 0) {
      throw new LedgerError('Invalid bookkeeping system ID.', 400);
    }
    if (!accessible.some((l) => Number(l.id) === Number(selectedLedgerId))) {
      throw new LedgerError('You do not have access to this bookkeeping system.', 403);
    }
    requestTracing.setContext({ ledgerId: Number(selectedLedgerId) });
    requestTracing.record('ledger.context.resolved', { ledgerId: Number(selectedLedgerId) });
    return Number(selectedLedgerId);
  }

  function getLedgerId(req) {
    const raw = req.query.ledgerId ?? req.body?.ledgerId;
    if (req.user) {
      return resolveAuthorizedLedgerId(req.user, raw);
    }
    if (raw === undefined || raw === null || raw === '') {
      return undefined;
    }
    return raw;
  }

  function shouldIncludeState(req) {
    const queryVal = String(req.query?.include || '').trim().toLowerCase();
    if (queryVal === 'state' || queryVal.split(',').map((s) => s.trim()).includes('state')) {
      return true;
    }
    const headerVal = String(req.headers?.['x-entry-include'] || '').trim().toLowerCase();
    return headerVal === 'state' || headerVal.split(',').map((s) => s.trim()).includes('state');
  }

  function buildStatePayload(ledgerId, user) {
    const authorizedLedgerId = resolveAuthorizedLedgerId(user, ledgerId);
    const summary = ledger.getSummary(authorizedLedgerId);
    const activeId = summary.activeLedger.id;
    const openingBalances = ledger.getOpeningBalances(activeId);
    const journalEntries = ledger.listJournalEntries(activeId);
    const fiscalCloses = ledger.listFiscalCloses(activeId);
    const departments = ledger.listDepartments(activeId);
    const budgetList = budgets.listBudgets(activeId);
    const dueTemplatesCount = recurring.listTemplates(activeId).filter((t) => t.isDue).length;
    const dueReversalsCount = recurring.listPendingAutoReversals(activeId).filter((r) => r.isDue).length;
    const periodsSummary = periods.getPeriodsSummary(activeId);
    const taxConfig = tax.getTaxConfig(activeId);
    const ledgers = getAccessibleLedgers(user);
    return {
      user,
      ledgers,
      ...summary,
      departments,
      budgets: budgetList,
      recurringSummary: { dueTemplatesCount, dueReversalsCount },
      periodsSummary,
      taxConfig,
      accountMeta: {
        subtypesByType: ACCOUNT_SUBTYPES_BY_TYPE,
        subtypeLabels: ACCOUNT_SUBTYPE_LABELS,
        cashFlowBuckets: CASH_FLOW_BUCKETS,
      },
      openingBalances,
      journalEntries,
      fiscalCloses,
    };
  }

  const rawAttachmentParser = express.raw({
    type: ['image/*', 'application/pdf', 'application/octet-stream'],
    limit: '10mb',
  });
  const jsonAttachmentParser = express.json({ limit: '15mb' });
  const statementJsonParser = express.json({ limit: '5mb' });

  async function runReceiptOcrForLedger({ buffer, ledgerId, user }) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new LedgerError('Uploaded receipt file is empty.', 400);
    }
    if (buffer.length > MAX_ATTACHMENT_BYTES) {
      throw new LedgerError(
        `Receipt file exceeds the ${Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024))} MB limit.`,
        413
      );
    }
    const detectedMime = detectAttachmentMimeType(buffer);
    if (!detectedMime) {
      throw new LedgerError(
        'Unsupported file type for OCR. Allowed formats: JPEG, PNG, WebP, GIF, and PDF.',
        400
      );
    }

    const activeLedger = ledger.resolveLedger(ledgerId);
    const ocr = await extractTextFromReceiptBuffer({
      buffer,
      mimeType: detectedMime,
    });
    const accounts = ledger.listAccounts(activeLedger.id);
    const history = ledger.getCategorizationHistory(activeLedger.id);
    const parsed = parseReceiptOcr({
      rawText: ocr.rawText,
      rows: ocr.rows,
      accounts,
      history,
      dateFormat: user?.dateFormat || 'DMY',
    });

    return {
      engine: ocr.engine,
      engineLabel: ocr.engineLabel,
      pages: ocr.pages,
      mimeType: detectedMime,
      averageConfidence: ocr.averageConfidence,
      rawText: ocr.rawText,
      parsed,
    };
  }

  const apiV1Deps = {
    express,
    systemLogger,
    isMultiDb,
    catalog,
    // Core's tenant-bound books and memberships live in one shared core.db
    // under the verified Catalog DATA_DIR. Direct single-DB callers may opt
    // into durable Core storage with coreDataDir; tests can keep the memory default.
    dataDir: catalog?.dataDir || options.coreDataDir || null,
    ledger,
    reports,
    reconciliation,
    budgets,
    recurring,
    periods,
    assets,
    payables,
    receivables,
    approvals,
    tax,
    fx,
    novatedLease,
    auth,
    audit,
    tutorial,
    accountingCommands,
    integrationIdentities,
    outbox,
    integrationObservability,
    moduleRegistry,
    dimensions,
    requireAuth,
    requireCatalogAuth,
    requireCatalogInventoryAuth,
    requirePermission,
    getSessionToken,
    setSessionCookie,
    clearSessionCookie,
    auditListIfAllowed,
    getAccessibleLedgers,
    getLedgerId,
    resolveAuthorizedLedgerId,
    resolveDb: (req) =>
      req.ctx?.db || ctxStore.getStore()?.db || fallbackCtx?.db || (isMultiDb ? null : dbOrCatalog),
    resolveErpStore: (req) =>
      req.ctx?.erpStore || ctxStore.getStore()?.erpStore || fallbackCtx?.erpStore || null,
    fetchSubledgerBalances: async (req, moduleKey, asOfDate, ledgerId) => {
      let controlAccountCode = null;
      if (moduleKey === 'entry.books.ar') {
        const arControlAccounts = ledger.listAccounts(ledgerId).filter((account) =>
          account.isActive &&
          account.isControlAccount &&
          account.type === 'asset' &&
          !account.isContra &&
          account.ownerModuleKey === 'entry.books.ar' &&
          !/ar cash clearing|unapplied cash clearing|undeposited funds/i.test(
            `${account.code} ${account.name}`
          )
        );
        if (arControlAccounts.length !== 1) {
          throw new LedgerError(
            'Receivables reconciliation requires exactly one active Entry.Books AR-owned asset control account.',
            422,
            'AR_CONTROL_ACCOUNT_CONFIGURATION_REQUIRED',
            { matchingAccountCount: arControlAccounts.length, nonRetryable: true }
          );
        }
        controlAccountCode = arControlAccounts[0].code;
      }
      return fetchSubledgerControlBalances({
        req,
        moduleKey,
        asOfDate,
        ledgerId,
        controlAccountCode,
        fetchImpl: options.subledgerFetchImpl || globalThis.fetch,
      });
    },
    buildStatePayload,
    shouldIncludeState,
    logoJsonParser,
    rawAttachmentParser,
    jsonAttachmentParser,
    statementJsonParser,
    runReceiptOcrForLedger,
    LedgerError,
    DEFAULT_ACCOUNTS,
    PERMISSIONS,
    actorHasPermission,
    parseAndValidateLogoDataUrl,
    listAvailableTutorials,
    getTutorialCurriculumById,
    MAZO_ACCOUNTS,
    MAZO_FISCAL_YEAR_START,
    MAZO_FISCAL_YEAR_END,
  };

  const enforceIdempotency = createIdempotencyMiddleware({
    resolveDb(req) {
      return req.ctx?.db || ctxStore.getStore()?.db || fallbackCtx?.db || (isMultiDb ? null : dbOrCatalog);
    },
    resolveActor(req) {
      if (req.user) return req.user;
      if (!isMultiDb) {
        const token = getSessionToken(req);
        if (token) return auth.getSessionUser(token);
      }
      return null;
    },
  });

  const rateLimitDisabled = options.disableRateLimit === true;

  const authRateLimiter = createSlidingWindowRateLimiter({
    windowMs: options.rateLimit?.authWindowMs ?? 15 * 60 * 1000,
    max: options.rateLimit?.authMax ?? 30,
    keyGenerator: (req) => `auth:${req.ip || req.socket?.remoteAddress || 'unknown'}`,
    message: 'Too many authentication attempts. Please try again later.',
    skip: () => rateLimitDisabled,
  });

  const apiWriteRateLimiter = createSlidingWindowRateLimiter({
    windowMs: options.rateLimit?.writeWindowMs ?? 60 * 1000,
    max: options.rateLimit?.writeMax ?? 120,
    skip: (req) =>
      rateLimitDisabled ||
      req.method === 'GET' ||
      req.method === 'HEAD' ||
      req.method === 'OPTIONS',
  });

  const apiReadRateLimiter = createSlidingWindowRateLimiter({
    windowMs: options.rateLimit?.readWindowMs ?? 60 * 1000,
    max: options.rateLimit?.readMax ?? 300,
    skip: (req) => rateLimitDisabled || (req.method !== 'GET' && req.method !== 'HEAD'),
  });

  const authLockoutDisabled = options.disableAuthLockout === true;

  function shouldSkipAuthLockout(req) {
    if (authLockoutDisabled) return true;
    const body = req.body ?? {};
    if (body.mode === 'catalog') return false;
    try {
      if (isMultiDb) {
        let targetSys = null;
        if (body.systemSlug) {
          targetSys = catalog.getSystemBySlug(body.systemSlug);
        } else if (body.ledgerId !== undefined && body.ledgerId !== null && body.ledgerId !== '') {
          targetSys = catalog.getSystemById(body.ledgerId) || catalog.getSystemBySlug(body.ledgerId);
        } else {
          targetSys = catalog.listSystems({ includeArchived: false })[0] || null;
        }
        if (!targetSys?.isTutorial) return false;
        if (catalog.getCatalogSettings()?.disableTutorialAccountLockout) {
          return true;
        }
        const ctx = catalog.getSystemContext(targetSys.slug);
        if (ctx?.auth?.getSystemSettings?.()?.disableLoginLockout) {
          return true;
        }
        return false;
      }
      // Single-DB mode: only allow disableLoginLockout on tutorial ledgers
      const activeLedger = fallbackCtx?.ledger?.resolveLedger?.(body.ledgerId);
      const isTut = Boolean(activeLedger && /^tutorial:|mazo\s*resells/i.test(activeLedger.name || ''));
      if (isTut && fallbackCtx?.auth?.getSystemSettings?.()?.disableLoginLockout) {
        return true;
      }
    } catch {
      // Fail closed: keep lockout active on lookup errors
    }
    return false;
  }

  const authLockout = createAuthLockoutMiddleware({
    maxAttempts: options.authLockout?.maxAttempts ?? 5,
    lockoutMs: options.authLockout?.lockoutMs ?? 15 * 60 * 1000,
    skip: shouldSkipAuthLockout,
  });

  app.use('/api/v1/auth', enforceNoStoreAuthHeaders);
  app.use('/api/v1/tokens', enforceNoStoreAuthHeaders);
  app.use('/api/v1/auth/login', authRateLimiter, authLockout);
  app.use('/api/v1/auth/setup', authRateLimiter);
  app.use('/api/v1/auth/me/password', authRateLimiter);
  app.use('/api/v1/catalog/me/password', authRateLimiter);
  app.use('/api/v1/platform-admin/auth', enforceNoStoreAuthHeaders);
  app.use('/api/v1/platform-admin/auth/login', authRateLimiter, authLockout);
  app.use('/api/v1/platform-admin/auth/setup', authRateLimiter);
  const requireSubrole = createRequireSubroleMiddleware((req) => resolveRequestCapabilities(req));
  apiV1Deps.requireSubrole = requireSubrole;
  const platformAdminAuthRouter = createAuthRouter(apiV1Deps);
  app.use(
    '/api/v1/platform-admin',
    apiReadRateLimiter,
    apiWriteRateLimiter,
    (req, res, next) => {
      if (!isMultiDb) {
        res.status(404).json({ error: 'Catalog administration is only available in multi-database mode.' });
        return;
      }
      if (req.path === '/auth/login' && req.body?.mode !== 'catalog') {
        res.status(403).json({
          error: 'The Catalog Administrator endpoint accepts Catalog Administrator sign-in only.',
          code: 'CATALOG_ADMIN_LOGIN_REQUIRED',
        });
        return;
      }
      next();
    },
    platformAdminAuthRouter
  );
  const apiV1Router = createApiV1Router(apiV1Deps);
  app.locals.coreDataDir = apiV1Deps.dataDir;
  app.use(
    '/api/v1',
    apiReadRateLimiter,
    apiWriteRateLimiter,
    enforceIdempotency,
    apiV1Router
  );

  // Entry.ERP Single-Origin Portal Shell, Shared Identity & Mounted Isolated Apps (ADR-0004 & Master Plan)
  const erpDataDir = options.erpDataDir || (isMultiDb ? catalog.dataDir : path.resolve(__dirname, 'data'));
  const erpInMemory = options.erpInMemory ?? (!isMultiDb && options.erpDataDir === undefined);
  const sharedIdentityDb = openIdentityDatabase(
    erpInMemory ? ':memory:' : path.join(path.resolve(erpDataDir), 'identity.db')
  );
  const sharedIdentity = createSharedIdentity(sharedIdentityDb, {
    signingSecret: options.identitySecret,
  });

  // Mount authoritative POST /api/v1/ledger-events on erp.books
  app.use(
    '/api/v1',
    createLedgerEventsRouter({
      resolveDb: (req) =>
        req.ctx?.db || ctxStore.getStore()?.db || fallbackCtx?.db || (isMultiDb ? null : dbOrCatalog),
      ledger,
      tax,
      audit,
      requireAuth,
      requirePermission,
      getLedgerId,
    })
  );

  // Unified Identity & Context Envelope endpoints
  const requireSharedIdentityPrincipal = (req, res) => {
    const identity = req.identityContext;
    if (
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(identity?.tenantErpGuid || '')) &&
      ['human', 'integration'].includes(identity?.principalType) &&
      /^[1-9][0-9]*$/.test(String(identity?.principalId || '')) &&
      Number.isSafeInteger(Number(identity.principalId))
    ) return true;
    res.status(403).json({
      error: 'A tenant-bound human or integration principal is required for a shared identity context token.',
      code: 'TYPED_PRINCIPAL_REQUIRED',
    });
    return false;
  };

  app.get('/api/v1/identity/context', requireAuth, (req, res) => {
    if (!requireSharedIdentityPrincipal(req, res)) return;
    const activeLedger = ledger.resolveLedger(getLedgerId(req));
    const slug = isMultiDb ? req.system?.slug || 'default' : 'default';
    const erpGuid = String(
      req.identityContext?.tenantErpGuid || (isMultiDb ? req.system?.erpGuid : '') || ''
    ).trim().toLowerCase();
    const erpStore = req.ctx?.erpStore || null;
    const grants = erpStore ? erpStore.getUserGrants(req.user.id) : null;
    const activeEntityId = String(req.headers['x-entity-id'] || erpGuid || slug);
    const requestedAccountingEntityRef = String(req.headers['x-accounting-entity-ref'] || '').trim();
    const requireAccountingScope = String(req.query?.requireAccountingScope || '').toLowerCase() === 'true';
    let accountingScope = null;
    if (erpStore?.resolveAuthoritativeLedgerOwner && erpGuid) {
      try {
        const resolved = erpStore.resolveAuthoritativeLedgerOwner({
          ledgerId: String(activeLedger.id),
          bookkeepingSystemRef: erpGuid,
        });
        if (requestedAccountingEntityRef && requestedAccountingEntityRef !== resolved.accountingEntityRef) {
          return res.status(403).json({
            error: 'Requested accounting entity does not match the server-resolved Books ledger owner.',
            code: 'ACCOUNTING_SCOPE_ENTITY_MISMATCH',
          });
        }
        accountingScope = {
          version: 1,
          entityRef: resolved.accountingEntityRef,
          ledgerRef: String(activeLedger.id),
          ownershipAssignmentRef: resolved.ownerEventRef,
          ownershipVersion: resolved.ownerVersion,
        };
      } catch (error) {
        if (requireAccountingScope || requestedAccountingEntityRef) {
          return res.status(error?.status || 409).json({
            error: error.message || 'Active ledger legal-entity ownership is unresolved.',
            code: error?.code || 'LEDGER_OWNER_UNRESOLVED',
          });
        }
      }
    } else if (requireAccountingScope) {
      return res.status(503).json({
        error: 'Authoritative ledger-owner resolver is unavailable.',
        code: 'ACCOUNTING_SCOPE_RESOLVER_UNAVAILABLE',
      });
    }
    if (erpGuid) res.setHeader('X-ERP-Id', erpGuid);
    const context = {
      userId: req.user.id,
      username: req.user.username,
      displayName: req.user.formattedName || req.user.displayName || req.user.username,
      erpGuid,
      activeEntityId,
      ...(accountingScope ? { accountingScope } : {}),
      activeLedgerId: Number(activeLedger.id),
      activeSystemSlug: slug,
      duty: req.user.activeDuty || 'operator',
      isErpAdmin: grants ? Boolean(grants.isErpAdmin) : Boolean(req.user.hasAdminDuty || req.user.role === 'admin'),
      moduleGrants: grants ? grants.modules : null,
      roles: [req.user.role, ...(req.user.adminRole ? [req.user.adminRole] : [])].filter(Boolean),
      allAppsAccess: req.user.allAppsAccess !== false,
      allowedAppKeys: Array.isArray(req.user.allowedAppKeys) ? req.user.allowedAppKeys : [],
    };
    const contextToken = sharedIdentity.issueContextToken(context, req.identityContext);
    res.json({
      context,
      contextToken,
      identityContext: req.identityContext || null,
      requestId: req.requestId || '',
    });
  });

  // UI-Shaped Read Endpoints (Stage 2 UX Foundations — Entry UX Architecture Spec Section 3.2)
  const resolveRequestCapabilities = (req) => {
    const erpStore = req.ctx?.erpStore || null;
    const grants = erpStore ? erpStore.getUserGrants(req.user.id) : null;
    const moduleGrants = grants ? grants.modules : mapLegacyGlobalRoleToModuleGrants(req.user.role || 'viewer');
    const isErpAdmin = grants
      ? Boolean(grants.isErpAdmin)
      : Boolean(req.user.hasAdminDuty || req.user.role === 'admin');
    const activeDuty = req.user.activeDuty || 'operator';
    const entityContext = erpStore ? erpStore.getEntityContext() : null;
    const governanceMode = entityContext?.governanceMode || 'DUAL_DUTY_MAKER_CHECKER';
    const effectiveUiPrefs = erpStore ? erpStore.getEffectiveUiPreferences(req.user.id) : null;
    const uiProfile = req.user.uiProfile || effectiveUiPrefs?.uiProfile || 'FULL_ACCOUNTING';
    const uiRel = resolveUiRelease(effectiveUiPrefs?.uiVersion) || CURRENT_UI_RELEASE;

    const isPersonalBook =
      entityContext?.bookPurpose === 'HOUSEHOLD' ||
      entityContext?.entityType === 'INDIVIDUAL_PERSONAL';
    const customRoleAssignment = erpStore ? erpStore.getUserCustomRoles(req.user.id) : null;
    const customCapabilities = customRoleAssignment ? customRoleAssignment.capabilities : [];
    // Custom-role scope metadata is stored separately from capability grants.
    const effectiveScopes = resolveEffectiveCustomRoleScopes({
      userAccessTiers: req.user.accessTiers,
      customAccessTiers: customRoleAssignment?.accessTiers,
      userFieldScopes: req.user.fieldScopes,
      customFieldScopes: customRoleAssignment?.fieldScopes,
      activeDuty,
    });
    const accessTiers = effectiveScopes.accessTiers;
    const fieldScopes = effectiveScopes.fieldScopes;

    const resolvedCaps = resolveActorCapabilities({
      moduleGrants,
      customCapabilities,
      isErpAdmin,
      activeDuty,
      governanceMode,
      uiProfile,
      accessTiers,
    });
    return {
      ...resolvedCaps,
      subroles: resolveSubrolesFromCapabilities(resolvedCaps.capabilities),
      fieldScopes,
      customRoles: customRoleAssignment ? customRoleAssignment.roles.map((r) => ({ id: r.id, slug: r.slug, name: r.name })) : [],
      bookType: isPersonalBook ? 'PERSONAL' : 'BUSINESS',
      uiVersion: uiRel.version,
      uiCodename: uiRel.codename,
      supportedUiReleases: Object.values(UI_RELEASES),
    };
  };

  const requireCapabilityNode = (capabilities, { allowAdminDuty = false, denialCode = 'MISSING_CAPABILITY' } = {}) => {
    const required = Array.isArray(capabilities) ? capabilities.filter(Boolean) : [capabilities].filter(Boolean);
    if (required.length === 0) throw new Error('requireCapabilityNode requires at least one canonical capability node.');
    return (req, res, next) => {
      if (!req.user) return res.status(401).json({ error: 'Authentication required.', code: 'UNAUTHENTICATED' });
      const resolved = resolveRequestCapabilities(req) || {};
      const activeDuty = String(resolved.activeDuty || req.user.activeDuty || 'operational').toLowerCase();
      if (allowAdminDuty && activeDuty === 'admin' && (req.user.hasAdminDuty || req.user.role === 'admin' || req.user.isAdmin)) {
        return next();
      }
      const capSet = new Set(Array.isArray(resolved.capabilities) ? resolved.capabilities : []);
      if (required.some((node) => capSet.has(node))) return next();
      if (capSet.size === 0) {
        return res.status(403).json({
          error: 'Module access is not granted for this actor.',
          code: 'APP_ACCESS_DENIED',
        });
      }
      const prefix = String(required[0] || '').split(':')[0] + ':';
      const hasModuleWrite = [...capSet].some((cap) => String(cap).startsWith(prefix) && /:(create|write|manage|approve|release|draft|delete)$/.test(String(cap)));
      const effectiveDenialCode = ['GET', 'HEAD'].includes(req.method)
        ? 'MISSING_SUBROLE'
        : (hasModuleWrite ? 'DOMAIN_ROLE_FORBIDDEN' : 'MODULE_WRITE_FORBIDDEN');
      return res.status(403).json({
        error: `Insufficient authority. Requires canonical capability: ${required.join(' or ')}.`,
        code: effectiveDenialCode,
        requiredCapabilities: required,
      });
    };
  };

  app.get('/api/v1/me/capabilities', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const resolved = resolveRequestCapabilities(req);
    res.json({
      user: {
        id: req.user.id,
        username: req.user.username,
        displayName: req.user.formattedName || req.user.displayName || req.user.username,
        hasAdminDuty: Boolean(req.user.hasAdminDuty),
        hasOperationalDuty: req.user.hasOperationalDuty !== false,
      },
      system: {
        slug: req.system?.slug || 'default',
        name: req.system?.name || 'Entry.Books',
        currency: req.system?.currency || 'AUD',
        environment: req.system?.environment || 'prod',
      },
      ...resolved,
      requestId: req.requestId || '',
    });
  });

  // Trusted Inter-Module Reference Picker Endpoint (ADR-0036)
  // Authorises strictly via the consumer module's capability/subrole — never requires
  // foreign-module user permissions — and returns minimal non-sensitive picker rows only.
  app.get('/api/v1/modules/:module/pickers/:pickerKey', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const resolved = resolveRequestCapabilities(req);
    const consumerModule = String(req.params.module || '').trim().toLowerCase();
    const pickerKey = String(req.params.pickerKey || '').trim().toLowerCase();
    try {
      const decision = authorizeInterModulePicker({
        consumerModule,
        pickerKey,
        actorCapabilities: resolved.capabilities,
        activeDuty: resolved.activeDuty,
      });
      const ledgerId = getLedgerId(req);
      const loaded = loadTrustedReferencePicker({
        pickerKey,
        booksDb: req.ctx?.db || null,
        ledgerId,
      });
      res.json({
        module: consumerModule,
        pickerKey,
        trustPlane: decision.trustPlane,
        authorizedByCapability: decision.authorizedByCapability,
        optionalModuleAvailable: loaded.optionalModuleAvailable,
        items: loaded.items,
      });
    } catch (err) {
      res.status(err.status || 403).json({
        error: err.message || 'Inter-module reference picker denied.',
        code: err.code || 'INTER_MODULE_PICKER_DENIED',
        ...(err.details ? { details: err.details } : {}),
      });
    }
  });

  app.get('/api/v1/workbench/summary', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const resolved = resolveRequestCapabilities(req);
    const capSet = new Set(resolved.capabilities);
    const headlineMetrics = [];
    const needsAttention = [];

    if (capSet.has('books:journal:read')) {
      try {
        const journalRow = req.ctx.db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get();
        const journalCount = Number(journalRow?.count || 0);
        const accountsRow = req.ctx.db.prepare('SELECT COUNT(*) AS count FROM accounts WHERE is_active = 1').get();
        const activeAccounts = Number(accountsRow?.count || 0);
        headlineMetrics.push(
          { id: 'books.active_accounts', label: 'Active Accounts', value: activeAccounts, module: 'books' },
          { id: 'books.posted_journals', label: 'Posted Journals', value: journalCount, module: 'books' }
        );
        if (journalCount === 0) {
          needsAttention.push({
            id: 'books.onboarding',
            module: 'books',
            severity: 'info',
            title: 'Start Discovery & Opening Balances',
            actionHref: '/onboarding',
          });
        }
      } catch {
        // non-fatal ledger metric probe
      }
    }

    const workspaces = Object.entries(resolved.ui.workbenches)
      .filter(([, wb]) => wb.visible)
      .map(([moduleKey, wb]) => ({
        module: moduleKey,
        label: resolved.modules[moduleKey]?.label || moduleKey,
        defaultLandingTab: wb.defaultLandingTab,
        handoffMode: wb.handoffMode,
        actionCount: wb.actions.length,
      }));

    res.json({
      governanceMode: resolved.governanceMode,
      uiProfile: resolved.uiProfile,
      zeroPermissionFallback: resolved.ui.zeroPermissionFallback,
      headlineMetrics: headlineMetrics.slice(0, 4),
      needsAttention,
      workspaces,
      requestId: req.requestId || '',
    });
  });

  app.post('/api/v1/identity/context', requireAuth, (req, res) => {
    if (!requireSharedIdentityPrincipal(req, res)) return;
    const body = req.body ?? {};
    // Enforce authorized ledger & server-derived system slug (#87)
    const authorizedLedgerId = resolveAuthorizedLedgerId(req.user, body.activeLedgerId || getLedgerId(req));
    const activeLedger = ledger.resolveLedger(authorizedLedgerId);
    const serverSlug = isMultiDb ? req.system?.slug || 'default' : 'default';
    if (
      body.activeSystemSlug &&
      String(body.activeSystemSlug).trim().toLowerCase() !== String(serverSlug).trim().toLowerCase()
    ) {
      return res.status(403).json({
        error: 'Cannot mint identity context for a different system slug.',
        code: 'CROSS_TENANT_CONTEXT_FORBIDDEN',
      });
    }
    const slug = String(serverSlug);
    const erpGuid = String(req.identityContext?.tenantErpGuid || '').trim().toLowerCase();
    const erpStore = req.ctx?.erpStore || null;
    const grants = erpStore ? erpStore.getUserGrants(req.user.id) : null;
    const activeEntityId = String(body.activeEntityId || erpGuid || slug);
    const requestedAccountingEntityRef = String(body.accountingEntityRef || '').trim();
    const requireAccountingScope = body.requireAccountingScope === true;
    const requestedAudience = body.audience ? String(body.audience).trim() : null;
    let accountingScope = null;
    if (erpStore?.resolveAuthoritativeLedgerOwner && erpGuid) {
      try {
        const resolved = erpStore.resolveAuthoritativeLedgerOwner({
          ledgerId: String(activeLedger.id),
          bookkeepingSystemRef: erpGuid,
        });
        if (requestedAccountingEntityRef && requestedAccountingEntityRef !== resolved.accountingEntityRef) {
          return res.status(403).json({
            error: 'Requested accounting entity does not match the server-resolved Books ledger owner.',
            code: 'ACCOUNTING_SCOPE_ENTITY_MISMATCH',
          });
        }
        accountingScope = {
          version: 1,
          entityRef: resolved.accountingEntityRef,
          ledgerRef: String(activeLedger.id),
          ownershipAssignmentRef: resolved.ownerEventRef,
          ownershipVersion: resolved.ownerVersion,
        };
      } catch (error) {
        if (requireAccountingScope || requestedAccountingEntityRef) {
          return res.status(error?.status || 409).json({
            error: error.message || 'Active ledger legal-entity ownership is unresolved.',
            code: error?.code || 'LEDGER_OWNER_UNRESOLVED',
          });
        }
      }
    } else if (requireAccountingScope) {
      return res.status(503).json({
        error: 'Authoritative ledger-owner resolver is unavailable.',
        code: 'ACCOUNTING_SCOPE_RESOLVER_UNAVAILABLE',
      });
    }
    if (erpGuid) res.setHeader('X-ERP-Id', erpGuid);
    const context = {
      userId: req.user.id,
      username: req.user.username,
      displayName: req.user.formattedName || req.user.displayName || req.user.username,
      erpGuid,
      activeEntityId,
      ...(accountingScope ? { accountingScope } : {}),
      ...(requestedAudience ? { audience: requestedAudience } : {}),
      activeLedgerId: Number(activeLedger.id),
      activeSystemSlug: slug,
      duty: req.user.activeDuty || 'operator',
      isErpAdmin: grants ? Boolean(grants.isErpAdmin) : Boolean(req.user.hasAdminDuty || req.user.role === 'admin'),
      moduleGrants: grants ? grants.modules : null,
      roles: [req.user.role, ...(req.user.adminRole ? [req.user.adminRole] : [])].filter(Boolean),
      allAppsAccess: req.user.allAppsAccess !== false,
      allowedAppKeys: Array.isArray(req.user.allowedAppKeys) ? req.user.allowedAppKeys : [],
    };
    const contextToken = sharedIdentity.issueContextToken(context, req.identityContext);
    res.json({ context, contextToken, requestId: req.requestId || '' });
  });

  // Entry.ERP Control Plane APIs (backed by per-ERP erp.db)
  const requireErpAdminDuty = (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (req.user.activeDuty !== 'admin') {
      return res.status(403).json({
        error: 'Entry.ERP Administration requires an active Admin Duty session (Separation of Duties).',
        code: 'ADMIN_DUTY_REQUIRED',
      });
    }
    const erpStore = req.ctx?.erpStore || null;
    const grants = erpStore ? erpStore.getUserGrants(req.user.id) : null;
    const isErpAdmin = grants
      ? Boolean(grants.isErpAdmin)
      : actorHasPermission(req.user, 'users.manage') || actorHasPermission(req.user, 'settings.system');
    if (!isErpAdmin) {
      return res.status(403).json({
        error: 'ERP Administrator privileges are required for this action.',
        code: 'ERP_ADMIN_REQUIRED',
      });
    }
    return next();
  };

  app.get('/api/v1/erp/settings', requireAuth, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    const erpGuid = isMultiDb ? req.system?.erpGuid || '' : '';
    if (erpGuid) res.setHeader('X-ERP-Id', erpGuid);
    res.json({
      erpGuid,
      metadata: erpStore ? erpStore.getErpMetadata() : { erpGuid, slug: req.system?.slug || 'default', name: req.system?.name || 'Entry.ERP' },
      globalSettings: erpStore ? erpStore.getGlobalSettings() : auth.getSystemSettings(),
      systemDefaultUiPreferences: erpStore
        ? erpStore.getSystemDefaultUiPreferences()
        : { uiProfile: 'FULL_ACCOUNTING', showAccountingDetails: true },
      entityContext: erpStore ? erpStore.getEntityContext() : null,
      modules: isMultiDb && erpGuid ? catalog.listErpModules(erpGuid) : [],
    });
  });

  app.patch('/api/v1/erp/settings', requireAuth, requireErpAdminDuty, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    const erpGuid = isMultiDb ? req.system?.erpGuid || '' : '';
    if (erpGuid) res.setHeader('X-ERP-Id', erpGuid);
    if (!erpStore) {
      const { systemSettings } = auth.updateSystemSettingsWithDiff(req.body ?? {});
      return res.json({ erpGuid, globalSettings: systemSettings });
    }
    const globalSettings = erpStore.updateGlobalSettings(req.body ?? {}, req.user);
    return res.json({ erpGuid, globalSettings });
  });

  app.put('/api/v1/erp/settings/ui-default', requireAuth, requireErpAdminDuty, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    const erpGuid = isMultiDb ? req.system?.erpGuid || '' : '';
    if (erpGuid) res.setHeader('X-ERP-Id', erpGuid);
    if (!erpStore) {
      return res.status(400).json({ error: 'System-default UI preferences require multi-database ERP mode.' });
    }
    try {
      const systemDefaultUiPreferences = erpStore.setSystemDefaultUiPreferences(req.body ?? {}, req.user);
      return res.json({ erpGuid, systemDefaultUiPreferences });
    } catch (err) {
      return res.status(err.status || 400).json({
        error: err.message || 'Invalid UI preferences.',
        code: err.code || 'INVALID_UI_PROFILE',
      });
    }
  });

  app.post('/api/v1/erp/entity-conversion/preview', requireAuth, requireErpAdminDuty, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    const erpGuid = isMultiDb ? req.system?.erpGuid || '' : '';
    if (erpGuid) res.setHeader('X-ERP-Id', erpGuid);
    if (!erpStore) {
      return res.status(400).json({ error: 'Entity conversion requires multi-database ERP mode.' });
    }
    try {
      const booksDb = req.ctx?.db || null;
      let activeUserCount = 1;
      if (booksDb) {
        try {
          activeUserCount = Number(booksDb.prepare('SELECT COUNT(*) AS c FROM users WHERE is_active = 1').get()?.c || 1);
        } catch {
          activeUserCount = 1;
        }
      }
      const preview = erpStore.previewEntityConversion({
        targetContext: req.body?.targetContext ?? req.body ?? {},
        booksDb,
        activeUserCount,
      });
      return res.json({ erpGuid, ...preview });
    } catch (err) {
      return res.status(err.status || 400).json({
        error: err.message || 'Invalid entity conversion request.',
        code: err.code || 'INVALID_ENTITY_CONVERSION',
      });
    }
  });

  app.post('/api/v1/erp/entity-conversion/apply', requireAuth, requireErpAdminDuty, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    const erpGuid = isMultiDb ? req.system?.erpGuid || '' : '';
    if (erpGuid) res.setHeader('X-ERP-Id', erpGuid);
    if (!erpStore) {
      return res.status(400).json({ error: 'Entity conversion requires multi-database ERP mode.' });
    }
    try {
      const booksDb = req.ctx?.db || null;
      let activeUserCount = 1;
      if (booksDb) {
        try {
          activeUserCount = Number(booksDb.prepare('SELECT COUNT(*) AS c FROM users WHERE is_active = 1').get()?.c || 1);
        } catch {
          activeUserCount = 1;
        }
      }
      const body = req.body ?? {};
      const addStarterAccountCodes = Array.isArray(body.addStarterAccountCodes) ? body.addStarterAccountCodes : [];
      const candidateLedgerId = req.headers['x-ledger-id'] || 1;
      const ledgerId = addStarterAccountCodes.length > 0
        ? resolveAuthorizedLedgerId(req.user, candidateLedgerId)
        : (Number(candidateLedgerId) || 1);
      const result = erpStore.applyEntityConversion({
        targetContext: body.targetContext ?? body,
        confirmConversion: body.confirmConversion === true,
        addStarterAccountCodes,
        defaultUiProfile: body.defaultUiProfile || null,
        actor: req.user,
        booksDb,
        booksLedger: ledger,
        ledgerId,
        activeUserCount,
      });
      return res.json({ erpGuid, ...result });
    } catch (err) {
      return res.status(err.status || 400).json({
        error: err.message || 'Entity conversion failed.',
        code: err.code || 'ENTITY_CONVERSION_FAILED',
      });
    }
  });

  app.get('/api/v1/erp/rbac/catalog', requireAuth, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    res.json({
      erpGuid: isMultiDb ? req.system?.erpGuid || '' : '',
      governanceMode: erpStore ? erpStore.getEntityContext().governanceMode : 'DUAL_DUTY_MAKER_CHECKER',
      moduleRoleCatalog: MODULE_ROLE_CATALOG,
      jobRoleTemplates: Object.values(JOB_ROLE_TEMPLATES),
      sodRules: SOD_CONFLICT_RULES.map(({ evaluate: _fn, ...meta }) => meta),
    });
  });

  const withErpAdminDatabase = (handler) => (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    if (!erpStore?.db) {
      res.status(400).json({ error: 'ERP identity database is not available in this mode.', code: 'ERP_STORE_UNAVAILABLE' });
      return;
    }
    try {
      ensureNaturalPersonIndependenceSchema(erpStore.db);
      return handler(req, res, erpStore.db);
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message || 'Natural-person independence request failed.', code: err.code || 'NATURAL_PERSON_INDEPENDENCE_ERROR' });
    }
  };

  app.get('/api/v1/erp/natural-person-bindings', requireAuth, requireErpAdminDuty, withErpAdminDatabase((_req, res, db) => {
    res.json({ bindings: listNaturalPersonBindings(db), sharedCredentials: listSharedCredentials(db) });
  }));

  app.post('/api/v1/erp/natural-person-bindings', requireAuth, requireErpAdminDuty, withErpAdminDatabase((req, res, db) => {
    const binding = registerNaturalPersonBinding(db, req.body || {});
    res.status(201).json({ binding });
  }));

  app.post('/api/v1/erp/shared-credentials', requireAuth, requireErpAdminDuty, withErpAdminDatabase((req, res, db) => {
    const record = recordSharedCredential(db, req.body || {});
    res.status(201).json({ sharedCredential: record });
  }));

  app.post('/api/v1/erp/natural-person-independence/evaluate', requireAuth, requireErpAdminDuty, withErpAdminDatabase((req, res, db) => {
    const bindings = listNaturalPersonBindings(db);
    const sharedCredentialRefs = [...new Set([
      ...listSharedCredentials(db).map((row) => row.credentialRef),
      ...((Array.isArray(req.body?.sharedCredentialRefs) ? req.body.sharedCredentialRefs : [])),
    ])];
    const result = evaluateNaturalPersonIndependence({
      actors: req.body?.actors || [],
      bindings,
      sharedCredentialRefs,
    });
    res.json({ result });
  }));

  app.get('/api/v1/erp/external-party-contracts', requireAuth, requireErpAdminDuty, withErpAdminDatabase((_req, res, db) => {
    res.json({ contracts: listExternalPartyContracts(db) });
  }));

  app.post('/api/v1/erp/external-party-contracts', requireAuth, requireErpAdminDuty, withErpAdminDatabase((req, res, db) => {
    const contract = saveExternalPartyContract(db, req.body || {});
    res.status(201).json({ contract });
  }));

  app.post('/api/v1/erp/external-party-contracts/:id/independence', requireAuth, requireErpAdminDuty, withErpAdminDatabase((req, res, db) => {
    const row = getExternalPartyContract(db, req.params.id);
    if (!row) return res.status(404).json({ error: 'External party contract not found.', code: 'EXTERNAL_PARTY_NOT_FOUND' });
    const result = evaluateExternalReviewerIndependence({
      contract: row.contract,
      reviewActivity: req.body?.reviewActivity || '',
      reviewScope: req.body?.reviewScope || [],
    });
    res.status(result.independent ? 200 : 403).json({ result });
  }));

  app.post('/api/v1/erp/external-party-contracts/:id/authorize', requireAuth, requireErpAdminDuty, withErpAdminDatabase((req, res, db) => {
    const row = getExternalPartyContract(db, req.params.id);
    if (!row) return res.status(404).json({ error: 'External party contract not found.', code: 'EXTERNAL_PARTY_NOT_FOUND' });
    const result = authorizeExternalReviewerAction({ contract: row.contract, action: req.body?.action || '' });
    res.status(result.allowed ? 200 : 403).json({ result });
  }));

  app.post('/api/v1/erp/external-party-contracts/:id/review-completion', requireAuth, requireErpAdminDuty, withErpAdminDatabase((req, res, db) => {
    const row = getExternalPartyContract(db, req.params.id);
    if (!row) return res.status(404).json({ error: 'External party contract not found.', code: 'EXTERNAL_PARTY_NOT_FOUND' });
    const result = evaluateExternalReviewCompletion({ contract: row.contract, evidence: req.body?.evidence || null });
    res.status(result.completed ? 200 : 409).json({ result });
  }));

  app.get('/api/v1/erp/roles', requireAuth, requireErpAdminDuty, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    const governanceMode = erpStore?.getEntityContext()?.governanceMode || 'DUAL_DUTY_MAKER_CHECKER';

    const builtInRoles = Object.entries(JOB_ROLE_TEMPLATES).map(([key, tpl]) => {
      const rawCaps = [];
      for (const [modKey, grant] of Object.entries(tpl.modules || {})) {
        rawCaps.push(...mapModuleGrantToCapabilities(modKey, grant));
      }
      const sod = evaluateSubroleSod(rawCaps, { governanceMode });
      return {
        key,
        name: tpl.label || key,
        description: tpl.description || '',
        modules: Object.keys(tpl.modules || {}),
        moduleGrants: tpl.modules || {},
        subroles: sod.subroles,
        capabilities: sod.closure,
        sodConflicts: sod.conflicts,
        subroleSodConflicts: sod.subroleConflicts,
        isSodValid: sod.isValid,
      };
    });

    const domainRoles = [];
    for (const [modKey, meta] of Object.entries(MODULE_ROLE_CATALOG)) {
      for (const dr of meta.domainRoles || []) {
        if (!dr.key) continue;
        const rawCaps = mapModuleGrantToCapabilities(modKey, { operationalRole: 'approver', domainRole: dr.key });
        const sod = evaluateSubroleSod(rawCaps, { governanceMode });
        domainRoles.push({
          module: modKey,
          moduleLabel: meta.label,
          key: dr.key,
          label: dr.label,
          subroles: sod.subroles,
          capabilities: sod.closure,
          sodConflicts: sod.conflicts,
          subroleSodConflicts: sod.subroleConflicts,
          isSodValid: sod.isValid,
        });
      }
    }

    const capabilityCatalog = Object.entries(MODULE_ROLE_CATALOG).map(([modKey, meta]) => ({
      module: modKey,
      label: meta.label,
      capabilities: Object.values(CAPABILITY_REGISTRY)
        .filter((c) => c.module === modKey)
        .map((c) => ({
          key: c.key,
          resource: c.resource,
          action: c.action,
          kind: c.kind,
          controlRole: c.controlRole || null,
          prerequisites: getDirectPrerequisites(c.key),
        })),
    }));

    const customRoles = erpStore ? erpStore.listCustomRoles() : [];
    return res.json({
      governanceMode,
      builtInRoles,
      domainRoles,
      customRoles,
      subroleCatalog: SUBROLE_CATALOG.filter((m) => m.module !== 'settings'),
      capabilityCatalog,
      accountAccessTiers: ACCOUNT_ACCESS_TIER_CATALOG,
      sensitiveFieldGroups: SENSITIVE_FIELD_GROUPS,
      sodEdges: buildSodEdges(),
      supportsCustomRoles: Boolean(erpStore),
    });
  });

  app.post('/api/v1/erp/roles', requireAuth, requireErpAdminDuty, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    if (!erpStore) {
      return res.status(400).json({ error: 'Custom roles require multi-database ERP mode.' });
    }
    try {
      const body = req.body ?? {};
      const role = erpStore.createCustomRole(
        {
          name: body.name,
          description: body.description,
          subroles: body.subroles,
          capabilities: body.capabilities,
          accessTiers: body.accessTiers,
          fieldScopes: body.fieldScopes,
        },
        req.user
      );
      return res.status(201).json({ role });
    } catch (err) {
      return res.status(err.status || 400).json({
        error: err.message || 'Unable to create custom role.',
        code: err.code || 'CUSTOM_ROLE_CREATE_FAILED',
      });
    }
  });

  app.patch('/api/v1/erp/roles/:id', requireAuth, requireErpAdminDuty, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    if (!erpStore) {
      return res.status(400).json({ error: 'Custom roles require multi-database ERP mode.' });
    }
    try {
      const body = req.body ?? {};
      const role = erpStore.updateCustomRole(
        Number(req.params.id),
        {
          name: body.name,
          description: body.description,
          subroles: body.subroles,
          capabilities: body.capabilities,
          accessTiers: body.accessTiers,
          fieldScopes: body.fieldScopes,
        },
        req.user
      );
      return res.json({ role });
    } catch (err) {
      return res.status(err.status || 400).json({
        error: err.message || 'Unable to update custom role.',
        code: err.code || 'CUSTOM_ROLE_UPDATE_FAILED',
      });
    }
  });

  app.delete('/api/v1/erp/roles/:id', requireAuth, requireErpAdminDuty, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    if (!erpStore) {
      return res.status(400).json({ error: 'Custom roles require multi-database ERP mode.' });
    }
    try {
      const outcome = erpStore.deleteCustomRole(Number(req.params.id), req.user);
      return res.json(outcome);
    } catch (err) {
      return res.status(err.status || 400).json({
        error: err.message || 'Unable to delete custom role.',
        code: err.code || 'CUSTOM_ROLE_DELETE_FAILED',
      });
    }
  });

  app.get('/api/v1/erp/users/:id/custom-roles', requireAuth, requireErpAdminDuty, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: 'Valid user ID is required.' });
    }
    if (!erpStore) {
      return res.status(400).json({ error: 'Custom role assignments require multi-database ERP mode.' });
    }
    return res.json(erpStore.getUserCustomRoles(userId));
  });

  app.put('/api/v1/erp/users/:id/custom-roles', requireAuth, requireErpAdminDuty, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: 'Valid user ID is required.' });
    }
    if (!erpStore) {
      return res.status(400).json({ error: 'Custom role assignments require multi-database ERP mode.' });
    }
    try {
      const body = req.body ?? {};
      const updated = erpStore.setUserCustomRoles(userId, body.roleIds ?? [], req.user);
      return res.json(updated);
    } catch (err) {
      return res.status(err.status || 400).json({
        error: err.message || 'Unable to update user custom roles.',
        code: err.code || 'USER_CUSTOM_ROLES_FAILED',
      });
    }
  });

  app.get('/api/v1/erp/users/:id/grants', requireAuth, requireErpAdminDuty, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: 'Valid user ID is required.' });
    }
    if (!erpStore) {
      return res.status(400).json({ error: 'Per-ERP grant store requires multi-database ERP mode.' });
    }
    const grants = erpStore.getUserGrants(userId);
    const sodEvaluation = erpStore.previewUserGrantsSod(userId, {}, req.user);
    return res.json({ erpGuid: req.system?.erpGuid || '', grants, sodEvaluation });
  });

  app.post('/api/v1/erp/users/:id/grants/preview-sod', requireAuth, requireErpAdminDuty, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: 'Valid user ID is required.' });
    }
    if (!erpStore) {
      return res.status(400).json({ error: 'Per-ERP grant store requires multi-database ERP mode.' });
    }
    try {
      const body = req.body ?? {};
      const sodEvaluation = erpStore.previewUserGrantsSod(
        userId,
        {
          isErpAdmin: body.isErpAdmin,
          modules: body.modules,
          waivers: body.waivers,
        },
        req.user
      );
      return res.json({ erpGuid: req.system?.erpGuid || '', sodEvaluation });
    } catch (err) {
      return res.status(err.status || 400).json({
        error: err.message || 'Unable to preview SoD conflicts.',
        code: err.code || 'INVALID_SOD_PREVIEW',
      });
    }
  });

  app.get('/api/v1/erp/users/:id/sod-waivers', requireAuth, requireErpAdminDuty, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: 'Valid user ID is required.' });
    }
    if (!erpStore) {
      return res.status(400).json({ error: 'Per-ERP grant store requires multi-database ERP mode.' });
    }
    return res.json({ erpGuid: req.system?.erpGuid || '', waivers: erpStore.listUserSodWaivers(userId) });
  });

  app.delete('/api/v1/erp/users/:id/sod-waivers/:waiverId', requireAuth, requireErpAdminDuty, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    const userId = Number(req.params.id);
    const waiverId = Number(req.params.waiverId);
    if (!erpStore) {
      return res.status(400).json({ error: 'Per-ERP grant store requires multi-database ERP mode.' });
    }
    try {
      const result = erpStore.revokeUserSodWaiver(userId, waiverId, req.user);
      return res.json({ erpGuid: req.system?.erpGuid || '', ...result });
    } catch (err) {
      return res.status(err.status || 400).json({
        error: err.message || 'Unable to revoke SoD waiver.',
        code: err.code || 'SOD_WAIVER_REVOKE_FAILED',
      });
    }
  });

  app.patch('/api/v1/erp/users/:id/grants', requireAuth, requireErpAdminDuty, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: 'Valid user ID is required.' });
    }
    if (!erpStore) {
      return res.status(400).json({ error: 'Per-ERP grant store requires multi-database ERP mode.' });
    }
    const body = req.body ?? {};
    let grants;
    try {
      grants = erpStore.setUserGrants(
        userId,
        {
          isErpAdmin: body.isErpAdmin,
          modules: body.modules,
          waivers: body.waivers,
        },
        req.user
      );
    } catch (err) {
      return res.status(err.status || 400).json({
        error: err.message || 'Unable to update user grants.',
        code: err.code || 'USER_GRANTS_UPDATE_FAILED',
        ...(err.details ? { sodEvaluation: err.details } : {}),
      });
    }
    // Keep Entry.Books legacy user_app_access synchronized with operational module grants
    try {
      const allowedAppKeys = [];
      for (const [modType, spec] of Object.entries(grants.modules || {})) {
        if (spec.operationalRole !== 'none' || spec.isModuleAdmin) {
          allowedAppKeys.push(modType === 'books' ? 'entry' : modType);
        }
      }
      auth.updateUser(userId, {
        allAppsAccess: false,
        allowedAppKeys: allowedAppKeys.length ? allowedAppKeys : ['entry'],
      });
    } catch {
      // ignore if user row update has constraints
    }
    return res.json({ erpGuid: req.system?.erpGuid || '', grants, sodEvaluation: grants.sodEvaluation });
  });

  app.get('/api/v1/erp/access-diagnostics', requireAuth, requireErpAdminDuty, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const erpStore = req.ctx?.erpStore || null;
    const entityContext = erpStore ? erpStore.getEntityContext() : null;
    const governanceMode = entityContext?.governanceMode || 'DUAL_DUTY_MAKER_CHECKER';
    const isPersonalBook =
      entityContext?.bookPurpose === 'HOUSEHOLD' ||
      entityContext?.entityType === 'INDIVIDUAL_PERSONAL';
    const users = typeof auth.listUsers === 'function' ? auth.listUsers() : [];
    const report = diagnoseTenantAccess({
      users,
      getUserGrants: erpStore ? (userId) => erpStore.getUserGrants(userId) : null,
      getUserCustomRoles: erpStore ? (userId) => erpStore.getUserCustomRoles(userId) : null,
      governanceMode,
      bookType: isPersonalBook ? 'PERSONAL' : 'BUSINESS',
      supportsPerUserGrants: Boolean(erpStore),
    });
    res.json({
      erpGuid: req.system?.erpGuid || '',
      ...report,
      requestId: req.requestId || '',
    });
  });

  app.get('/api/v1/erp/permission-tree', requireAuth, requireErpAdminDuty, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const erpStore = req.ctx?.erpStore || null;
    const entityContext = erpStore ? erpStore.getEntityContext() : null;
    const governanceMode = entityContext?.governanceMode || 'DUAL_DUTY_MAKER_CHECKER';
    const rawUsers = typeof auth.listUsers === 'function' ? auth.listUsers() : [];
    const activeUsers = rawUsers
      .filter((u) => u && u.isActive !== false && u.is_active !== 0 && !u.disabled)
      .map((u) => ({
        id: u.id,
        username: u.username,
        displayName: u.formattedName || u.displayName || u.username,
        role: u.role || 'viewer',
        hasAdminDuty: Boolean(u.hasAdminDuty || u.adminRole || u.role === 'admin'),
        hasOperationalDuty: u.hasOperationalDuty !== false,
      }));

    const requestedUserId = req.query.userId ? Number(req.query.userId) : req.user.id;
    const targetUser =
      activeUsers.find((u) => Number(u.id) === Number(requestedUserId)) ||
      activeUsers[0] || {
        id: req.user.id,
        username: req.user.username,
        displayName: req.user.formattedName || req.user.displayName || req.user.username,
        role: req.user.role || 'owner',
        hasAdminDuty: Boolean(req.user.hasAdminDuty),
        hasOperationalDuty: req.user.hasOperationalDuty !== false,
      };

    const grants = erpStore ? erpStore.getUserGrants(targetUser.id) : null;
    const customRoleAssignment = erpStore ? erpStore.getUserCustomRoles(targetUser.id) : null;
    const customCapabilities = Array.isArray(customRoleAssignment?.capabilities) ? customRoleAssignment.capabilities : [];
    const accessTiers = Array.isArray(customRoleAssignment?.accessTiers) && customRoleAssignment.accessTiers.length > 0
      ? customRoleAssignment.accessTiers
      : ['general'];
    const fieldScopes = Array.isArray(customRoleAssignment?.fieldScopes) ? customRoleAssignment.fieldScopes : [];
    const moduleGrants = grants?.modules || mapLegacyGlobalRoleToModuleGrants(targetUser.role || 'viewer');
    const isTargetAdmin = grants ? Boolean(grants.isErpAdmin) : Boolean(targetUser.hasAdminDuty);
    const tree = buildPermissionTree({
      moduleGrants: targetUser.hasOperationalDuty ? moduleGrants : {},
      isErpAdmin: isTargetAdmin,
      governanceMode,
    });
    const resolvedTarget = targetUser.hasOperationalDuty
      ? resolveActorCapabilities({
          moduleGrants,
          customCapabilities,
          isErpAdmin: false,
          activeDuty: 'operational',
          governanceMode,
          uiProfile: 'FULL_ACCOUNTING',
          accessTiers,
        })
      : { capabilities: [], accessTiers: [] };
    const subroleSod = evaluateSubroleSod(resolvedTarget.capabilities, { governanceMode });
    const effectiveSubroles = (subroleSod.subroles || [])
      .map((k) => SUBROLE_REGISTRY[k])
      .filter(Boolean)
      .map((sr) => ({
        key: sr.key,
        label: sr.label,
        module: sr.module,
        moduleLabel: sr.moduleLabel,
        resource: sr.resource,
        resourceLabel: sr.resourceLabel,
        actions: sr.actions,
        hasIntraSod: sr.hasIntraSod,
      }));

    const callerGrants = erpStore ? erpStore.getUserGrants(req.user.id) : null;
    const callerModuleGrants = callerGrants?.modules || mapLegacyGlobalRoleToModuleGrants(req.user.role || 'viewer');
    const callerIsAdmin = Boolean(req.user.hasAdminDuty || req.user.isSuperAdmin || callerGrants?.isErpAdmin);
    const callerCanViewFullDag = hasFullDagPermission({
      moduleGrants: callerModuleGrants,
      isErpAdmin: callerIsAdmin,
    });

    res.json({
      erpGuid: req.system?.erpGuid || '',
      governanceMode,
      canViewFullDag: callerCanViewFullDag,
      users: activeUsers,
      selectedUser: {
        ...targetUser,
        customRoles: Array.isArray(customRoleAssignment?.roles)
          ? customRoleAssignment.roles.map((r) => ({ id: r.id, slug: r.slug, name: r.name }))
          : [],
        accessTiers,
        fieldScopes,
      },
      effectiveSubroles,
      subroleSodConflicts: subroleSod.subroleConflicts,
      accountAccessTiers: ACCOUNT_ACCESS_TIER_CATALOG,
      sensitiveFieldGroups: SENSITIVE_FIELD_GROUPS,
      tree,
      requestId: req.requestId || '',
    });
  });

  app.post('/api/v1/erp/permission-tree/preview', requireAuth, requireErpAdminDuty, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const erpStore = req.ctx?.erpStore || null;
    const entityContext = erpStore ? erpStore.getEntityContext() : null;
    const governanceMode = entityContext?.governanceMode || 'DUAL_DUTY_MAKER_CHECKER';
    const moduleGrants = req.body?.moduleGrants && typeof req.body.moduleGrants === 'object' ? req.body.moduleGrants : {};
    const isTargetAdmin = Boolean(req.body?.isErpAdmin);
    const tree = buildPermissionTree({
      moduleGrants,
      isErpAdmin: isTargetAdmin,
      governanceMode,
    });
    res.json({
      erpGuid: req.system?.erpGuid || '',
      tree,
      requestId: req.requestId || '',
    });
  });

  app.get('/api/v1/erp/system-blueprint', requireAuth, requireErpAdminDuty, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const erpStore = req.ctx?.erpStore || null;
    const entityContext = erpStore ? erpStore.getEntityContext() : null;
    const governanceMode = entityContext?.governanceMode || 'DUAL_DUTY_MAKER_CHECKER';

    const callerGrants = erpStore ? erpStore.getUserGrants(req.user.id) : null;
    const callerModuleGrants = callerGrants?.modules || mapLegacyGlobalRoleToModuleGrants(req.user.role || 'viewer');
    const callerIsAdmin = Boolean(req.user.hasAdminDuty || req.user.isSuperAdmin || callerGrants?.isErpAdmin);
    const canViewFullDag = hasFullDagPermission({
      moduleGrants: callerModuleGrants,
      isErpAdmin: callerIsAdmin,
    });
    if (!canViewFullDag) {
      return res.status(403).json({
        error: 'Viewing the System Overview & Full Blueprint requires the View Full Permission DAG permission (enabled for Business Owners and Super Admins).',
        code: 'FULL_DAG_PERMISSION_REQUIRED',
      });
    }

    // Project the complete, unfiltered system blueprint across all 12 workspaces + Tenant Settings
    const allOwnerGrants = {};
    for (const modKey of Object.keys(MODULE_ROLE_CATALOG)) {
      allOwnerGrants[modKey] = { operationalRole: 'owner', domainRole: '' };
    }
    const blueprint = buildPermissionTree({
      moduleGrants: allOwnerGrants,
      isErpAdmin: true,
      governanceMode,
    });

    res.json({
      erpGuid: req.system?.erpGuid || '',
      system: {
        slug: req.system?.slug || 'default',
        name: req.system?.name || 'Entry.ERP',
        currency: req.system?.currency || 'AUD',
      },
      governanceMode,
      blueprint,
      subroleCatalog: SUBROLE_CATALOG,
      subroleSummary: {
        totalSubroles: Object.keys(SUBROLE_REGISTRY).length,
        totalResources: SUBROLE_CATALOG.reduce((sum, m) => sum + (m.resources?.length || 0), 0),
        minSubroleByCapability: MIN_SUBROLE_FOR_CAPABILITY,
      },
      interModulePickers: INTER_MODULE_REFERENCE_PICKERS,
      requestId: req.requestId || '',
    });
  });

  function actionReportViewer(req) {
    const resolved = resolveRequestCapabilities(req) || {};
    const permissions = [];
    if (actorHasPermission(req.user, 'audit.view')) permissions.push('audit.view');
    if (actorHasPermission(req.user, ACTION_REPORT_PERMISSION)) permissions.push(ACTION_REPORT_PERMISSION);
    if (Array.isArray(req.user?.permissions)) permissions.push(...req.user.permissions);
    return {
      id: req.user?.id ?? req.user?.username ?? null,
      label: req.user?.formattedName || req.user?.displayName || req.user?.username || 'User',
      username: req.user?.username || '',
      permissions: [...new Set(permissions)],
      capabilities: resolved.capabilities || [],
      accessTiers: resolved.accessTiers || ['general'],
      isAdmin: req.user?.role === 'admin' || req.user?.isAdmin === true,
    };
  }
  function requireActionReportAccess(req, res, next) {
    const viewer = actionReportViewer(req);
    if (!viewerCanViewActionReport(viewer)) {
      return res.status(403).json({ error: 'Action report permission is required.', code: 'ACTION_REPORT_FORBIDDEN' });
    }
    req.actionReportViewer = viewer;
    return next();
  }
  app.get('/api/v1/business-actions/:businessActionId/report', requireAuth, requireActionReportAccess, (req, res) => {
    try {
      const db = resolveBusinessActionDb(req);
      if (!db) return res.status(503).json({ error: 'Business action registry is unavailable.', code: 'BUSINESS_ACTION_REGISTRY_UNAVAILABLE' });
      const report = buildBusinessActionReport(db, req.params.businessActionId, { viewer: req.actionReportViewer });
      return res.json({ report });
    } catch (err) {
      return res.status(Number.isInteger(err?.status) ? err.status : 500).json({ error: err?.message || 'Report generation failed.', code: err?.code });
    }
  });
  app.get('/api/v1/audit-records/action-report', requireAuth, requireActionReportAccess, (req, res) => {
    try {
      const db = resolveBusinessActionDb(req);
      if (!db) return res.status(503).json({ error: 'Business action registry is unavailable.', code: 'BUSINESS_ACTION_REGISTRY_UNAVAILABLE' });
      const ref = String(req.query.auditRecordId || req.query.auditRecordRef || '').trim();
      if (!ref) return res.status(400).json({ error: 'auditRecordId is required.', code: 'AUDIT_RECORD_REF_REQUIRED' });
      const resolved = resolveBusinessActionIdFromAuditRecord(db, ref);
      if (!resolved) return res.status(404).json({ error: 'No business action is linked to this audit record.', code: 'NO_BUSINESS_ACTION_LINKED' });
      const report = buildBusinessActionReport(db, resolved.rootBusinessActionId, { viewer: req.actionReportViewer });
      return res.json({ report });
    } catch (err) {
      return res.status(Number.isInteger(err?.status) ? err.status : 500).json({ error: err?.message || 'Report generation failed.', code: err?.code });
    }
  });

  app.get('/api/v1/erp/audit-logs', requireAuth, requireErpAdminDuty, (req, res) => {
    const erpStore = req.ctx?.erpStore || null;
    const limit = Number(req.query.limit || 50);
    res.json({
      erpGuid: req.system?.erpGuid || '',
      auditLogs: erpStore ? erpStore.listErpAuditLogs(limit) : [],
    });
  });

  // Provisioning hook: initialize isolated satellite SQLite databases for a system slug.
  // Per ADR-0011, `apps/leasing` is the single canonical Lease module; legacy `'leases'`
  // aliases normalize to `'leasing'` so no duplicate lease database is provisioned.
  app.post('/api/v1/erp/provision', requireAuth, (req, res) => {
    // Require Admin Duty, Owner, or settings.system and pin to active system slug (#88)
    const canProvision =
      req.user?.activeDuty === 'admin' ||
      req.user?.role === 'admin' ||
      req.user?.role === 'owner' ||
      actorHasPermission(req.user, 'settings.system');
    if (!canProvision) {
      return res.status(403).json({
        error: 'Administrator or Owner privileges are required to provision module databases.',
        code: 'PROVISION_FORBIDDEN',
      });
    }
    const serverSlug = isMultiDb ? req.system?.slug || 'default' : 'default';
    if (
      isMultiDb &&
      req.body?.systemSlug &&
      String(req.body.systemSlug).trim().toLowerCase() !== String(serverSlug).trim().toLowerCase()
    ) {
      return res.status(403).json({
        error: 'Cannot provision module databases for a different system slug.',
        code: 'CROSS_TENANT_PROVISION_FORBIDDEN',
      });
    }
    const rawSlug = String(isMultiDb ? serverSlug : (req.body?.systemSlug || serverSlug))
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-');
    const rawModules = Array.isArray(req.body?.modules) && req.body.modules.length
      ? req.body.modules
      : ['leasing', 'loans', 'stock', 'payroll', 'receivables'];
    const modules = [...new Set(rawModules.map((m) => (String(m).toLowerCase() === 'leases' ? 'leasing' : String(m).toLowerCase())))];
    const initialized = [];
    if (!erpInMemory) {
      const openers = {
        leasing: openLeasingDatabase,
        loans: openLoanDatabase,
        stock: openStockDatabase,
        payroll: openPayrollDatabase,
        receivables: openReceivablesDatabase,
      };
      for (const mod of modules) {
        const opener = openers[mod];
        if (!opener) continue;
        const dbFile = path.join(path.resolve(erpDataDir), 'apps', mod, `${rawSlug}.db`);
        const d = opener(dbFile);
        d.close();
        initialized.push({ module: mod, ready: true });
      }
    } else {
      for (const mod of modules) initialized.push({ module: mod, ready: true, inMemory: true });
    }
    res.status(201).json({ systemSlug: rawSlug, initialized, requestId: req.requestId || '' });
  });

  const isCatalogAdmin = (req) =>
    Boolean(isMultiDb && req.catalogUser) || req.user?.isCatalogAdmin === true;

  const canViewTraceDiagnostics = (req) =>
    isCatalogAdmin(req) ||
    String(req.user?.activeDuty || '').toLowerCase() === 'admin' ||
    actorHasPermission(req.user, 'audit.view');

  // Catalog administrators have a catalog session rather than a tenant
  // bookkeeping context. Permit that identity for cross-tenant diagnostics;
  // ordinary system users still pass through the normal tenant auth guard.
  function requireTraceDiagnosticsAuth(req, res, next) {
    if (isMultiDb && req.catalogUser) {
      req.user = req.catalogUser;
      next();
      return;
    }
    return requireAuth(req, res, next);
  }

  app.get('/api/v1/erp/diagnostics/traces', requireTraceDiagnosticsAuth, (req, res) => {
    if (!canViewTraceDiagnostics(req)) {
      return res.status(403).json({ error: 'Viewing request traces requires audit.view permission or Admin Duty.', code: 'DIAGNOSTICS_FORBIDDEN' });
    }
    const catalogAdmin = isCatalogAdmin(req);
    if (isMultiDb && !catalogAdmin && !req.system?.slug) {
      return res.status(403).json({ error: 'A resolved tenant context is required to search traces.', code: 'TRACE_TENANT_REQUIRED' });
    }
    const tenantSlug = isMultiDb && !catalogAdmin ? req.system.slug : '';
    const traces = requestTracing.search({
      requestId: String(req.query.requestId || '').trim(),
      traceId: String(req.query.traceId || '').trim().toLowerCase(),
      tenantSlug,
      ledgerId: String(req.query.ledgerId || '').trim(),
      module: String(req.query.module || '').trim(),
      limit: req.query.limit,
    });
    res.json({ requestId: req.requestId || '', traces });
  });

  app.get('/api/v1/erp/diagnostics/traces/:traceId/export', requireTraceDiagnosticsAuth, (req, res) => {
    if (!canViewTraceDiagnostics(req)) {
      return res.status(403).json({ error: 'Exporting request traces requires audit.view permission or Admin Duty.', code: 'DIAGNOSTICS_FORBIDDEN' });
    }
    const catalogAdmin = isCatalogAdmin(req);
    if (isMultiDb && !catalogAdmin && !req.system?.slug) {
      return res.status(403).json({ error: 'A resolved tenant context is required to export traces.', code: 'TRACE_TENANT_REQUIRED' });
    }
    const activeSlug = isMultiDb && !catalogAdmin ? req.system.slug : '';
    const traceId = String(req.params.traceId || '').toLowerCase();
    if (!/^[a-f0-9]{32}$/i.test(traceId)) {
      return res.status(404).json({ error: 'Trace not found or expired.', code: 'TRACE_NOT_FOUND' });
    }
    const trace = requestTracing.getTrace(traceId);
    if (!trace || (activeSlug && trace.context.tenantSlug !== activeSlug)) {
      return res.status(404).json({ error: 'Trace not found or expired.', code: 'TRACE_NOT_FOUND' });
    }
    const requestedProfile = String(req.query.profile || 'internal').trim().toLowerCase();
    if (requestedProfile !== 'internal' && requestedProfile !== EXTERNAL_SUPPORT_REDACTION_PROFILE) {
      return res.status(400).json({
        error: `Unsupported trace export redaction profile "${requestedProfile}". Supported profiles: internal, ${EXTERNAL_SUPPORT_REDACTION_PROFILE}.`,
        code: 'INVALID_REDACTION_PROFILE',
      });
    }
    const relatedLimit = requestedProfile === EXTERNAL_SUPPORT_REDACTION_PROFILE ? MAX_EXTERNAL_RELATED_TRACES : 20;
    const relatedRows = requestTracing.findRelatedTraces(traceId, { tenantSlug: activeSlug, limit: relatedLimit });
    const relatedTraces = relatedRows
      .map((row) => requestTracing.getTrace(row.traceId))
      .filter((item) => item && (!activeSlug || item.context.tenantSlug === activeSlug));
    const baseLimitations = ['Trace storage is best-effort; events dropped under queue pressure, not persisted before worker failure, held only in another worker\'s local cache, or lost during forced shutdown may be unavailable to this export. Missing diagnostic traces are not evidence that a business action did not occur or that durable audit history is absent.'];
    const bundle = requestedProfile === EXTERNAL_SUPPORT_REDACTION_PROFILE
      ? buildExternalSupportTraceBundle({
        trace,
        relatedTraces,
        exportedAt: new Date().toISOString(),
        limitations: baseLimitations,
      })
      : {
        format: 'entry.request-trace-bundle',
        formatVersion: 1,
        exportedAt: new Date().toISOString(),
        trace,
        relatedTraces,
        limitations: baseLimitations,
      };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (requestedProfile === EXTERNAL_SUPPORT_REDACTION_PROFILE) {
      res.setHeader('X-Entry-Trace-Redaction-Profile', EXTERNAL_SUPPORT_REDACTION_PROFILE);
      res.setHeader('X-Entry-Trace-Redaction-Policy-Version', EXTERNAL_SUPPORT_POLICY_VERSION);
      res.setHeader('Content-Disposition', `attachment; filename="entry-trace-${traceId}-${EXTERNAL_SUPPORT_REDACTION_PROFILE}.json"`);
    } else {
      res.setHeader('Content-Disposition', `attachment; filename="entry-trace-${traceId}.json"`);
    }
    return res.status(200).send(JSON.stringify(bundle, null, 2));
  });

  app.get('/api/v1/erp/diagnostics/traces/:traceId', requireTraceDiagnosticsAuth, (req, res) => {
    if (!canViewTraceDiagnostics(req)) {
      return res.status(403).json({ error: 'Viewing request traces requires audit.view permission or Admin Duty.', code: 'DIAGNOSTICS_FORBIDDEN' });
    }
    const traceId = String(req.params.traceId || '').toLowerCase();
    const trace = requestTracing.getTrace(traceId);
    if (!trace) return res.status(404).json({ error: 'Trace not found or expired.', code: 'TRACE_NOT_FOUND' });
    const catalogAdmin = isCatalogAdmin(req);
    if (isMultiDb && !catalogAdmin && !req.system?.slug) {
      return res.status(403).json({ error: 'A resolved tenant context is required to view traces.', code: 'TRACE_TENANT_REQUIRED' });
    }
    const activeSlug = isMultiDb && !catalogAdmin ? req.system.slug : '';
    if (activeSlug && trace.context.tenantSlug !== activeSlug) {
      return res.status(404).json({ error: 'Trace not found or expired.', code: 'TRACE_NOT_FOUND' });
    }
    res.json({ requestId: req.requestId || '', trace });
  });

  // Central Diagnostics aggregation across erp.books and registered canonical modules (ADR-0011)
  app.get('/api/v1/erp/diagnostics', requireAuth, (req, res) => {
    const isAdminOrCatalog =
      req.user?.isCatalogAdmin === true ||
      String(req.user?.activeDuty || '').toLowerCase() === 'admin' ||
      actorHasPermission(req.user, 'audit.view');
    if (!isAdminOrCatalog) {
      return res.status(403).json({
        error: 'Viewing ERP diagnostics requires audit.view permission or Admin Duty.',
        code: 'DIAGNOSTICS_FORBIDDEN',
      });
    }
    const searchRequestId = String(req.query.requestId || '').trim();
    const recentErrors = systemLogger.getRecentErrors ? systemLogger.getRecentErrors() : [];
    const activeSlug = isMultiDb && !req.user?.isCatalogAdmin ? req.system?.slug || '' : '';
    const tenantErrors = activeSlug
      ? recentErrors.filter((e) => !e.systemSlug || e.systemSlug === activeSlug)
      : recentErrors;
    const filteredErrors = searchRequestId
      ? tenantErrors.filter((e) => String(e.requestId || '').includes(searchRequestId))
      : tenantErrors;
    res.json({
      service: 'Entry.ERP',
      requestId: req.requestId || '',
      logging: systemLogger.getLogDestination(),
      modules: DIAGNOSTIC_MODULES,
      recentErrors: filteredErrors.slice(0, 50),
      recentTraces: requestTracing.search({ requestId: searchRequestId, tenantSlug: activeSlug, limit: 50 }),
    });
  });

  const resolveErpSessionUser = (req) => {
    if (req.user) return req.user;
    try {
      const cookies = parseCookies(req.headers.cookie || '');
      const token = cookies[SESSION_COOKIE_NAME];
      if (!token) return null;
      return auth.getSessionUser(token) || null;
    } catch {
      return null;
    }
  };

  const isModuleEnabledForRequest = (req, appKey) => {
    const key = String(appKey || '').toLowerCase();
    if (key === 'entry') return true;
    const normalized = key === 'leasing' ? 'leases' : key;
    if (!isMultiDb) return true;
    const slug = req.system?.slug || null;
    if (!slug) return true;
    const sys = catalog.getSystemBySlug(slug);
    if (!sys || !Array.isArray(sys.enabledModules)) return true;
    return sys.enabledModules.includes(normalized);
  };

  const canUserAccessErpApp = (user, appKey, req) => {
    if (!user) return false;
    const erpStore = req?.ctx?.erpStore || null;
    if (erpStore) {
      const duty = user.activeDuty === 'admin' ? 'admin' : 'operator';
      return erpStore.canAccessModule(user.id, appKey, duty);
    }
    return auth.userCanAccessApp(user, appKey);
  };

  const requireAppAccess = (appKey, appLabel) => (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (req.system?.erpGuid) {
      res.setHeader('X-ERP-Id', req.system.erpGuid);
    }
    if (!isModuleEnabledForRequest(req, appKey)) {
      return res.status(403).json({
        error: `${appLabel || appKey} is not enabled for this ERP system. Enable it in Catalog Admin (/systems).`,
        code: 'MODULE_DISABLED',
        appKey,
      });
    }
    if (!canUserAccessErpApp(req.user, appKey, req)) {
      return res.status(403).json({
        error: `Your account does not have ${req.user.activeDuty === 'admin' ? 'Module Admin' : 'operational'} access to ${appLabel || appKey}. Ask an ERP Administrator to update your module grants in Entry.ERP Administration (/erp/settings).`,
        code: 'APP_ACCESS_DENIED',
        appKey,
      });
    }

    // Enforce operationalRole (viewer vs operator vs approver/owner) & domainRole on satellite mutations (#84)
    const method = String(req.method || 'GET').toUpperCase();
    const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(method);
    if (isMutation) {
      const erpStore = req.ctx?.erpStore || null;
      const normKey = String(appKey || '').toLowerCase() === 'leasing' ? 'leases' : String(appKey || '').toLowerCase();
      const modGrant = erpStore ? erpStore.getUserGrants(req.user.id)?.modules?.[normKey] : null;
      const opRole = modGrant ? String(modGrant.operationalRole || 'none').toLowerCase() : null;
      const domRole = modGrant ? String(modGrant.domainRole || '').toLowerCase() : '';
      const isAdminDutyConfig =
        req.user.activeDuty === 'admin' &&
        (req.path === '/api/v1/config' || req.path === '/api/v1/roles');

      if (!isAdminDutyConfig) {
        if (opRole === 'viewer' || (!modGrant && ['viewer', 'auditor'].includes(String(req.user.role || '').toLowerCase()))) {
          return res.status(403).json({
            error: `Read-only "viewer" access on ${appLabel || appKey} cannot perform write operations.`,
            code: 'MODULE_WRITE_FORBIDDEN',
          });
        }
        const reqPath = String(req.path || '').toLowerCase();
        const isApprovalRoute = /\/approve($|\/|-)/.test(reqPath);
        if (isApprovalRoute && modGrant) {
          if (!['approver', 'owner'].includes(opRole)) {
            return res.status(403).json({
              error: `Approver or Owner role on ${appLabel || appKey} is required for approval actions.`,
              code: 'MODULE_APPROVAL_FORBIDDEN',
            });
          }
          if (normKey === 'payables' && domRole === 'ap_clerk') {
            return res.status(403).json({
              error: 'AP Clerk domain role cannot approve payment batches; AP Approver is required.',
              code: 'DOMAIN_ROLE_FORBIDDEN',
            });
          }
        }
        if (normKey === 'treasury' && /\/payments\/?$/.test(reqPath) && domRole === 'bank_reconciler') {
          return res.status(403).json({
            error: 'Bank Reconciler domain role cannot initiate Treasury payments.',
            code: 'DOMAIN_ROLE_FORBIDDEN',
          });
        }
      }
    }

    return next();
  };

  app.use(
    createErpShellRouter({
      express,
      resolveUser: resolveErpSessionUser,
      resolveErpContext: (req, user) => {
        const erpStore = req?.ctx?.erpStore || null;
        return {
          erpGuid: isMultiDb ? req?.system?.erpGuid || '' : '',
          erpName: isMultiDb ? req?.system?.name || '' : '',
          grants: erpStore && user ? erpStore.getUserGrants(user.id) : null,
        };
      },
      canAccessApp: canUserAccessErpApp,
      isModuleEnabled: isModuleEnabledForRequest,
      resolveUiPreferences: (req, user) => {
        const erpStore = req?.ctx?.erpStore || null;
        if (!erpStore) return null;
        return erpStore.getEffectiveUiPreferences(user?.id || null);
      },
      saveUiPreferences: (req, user, _erpCtx, payload) => {
        const erpStore = req?.ctx?.erpStore || null;
        if (!erpStore || !user?.id) return null;
        return erpStore.setUserUiPreferences(user.id, payload);
      },
    })
  );

  const erpAppOpts = {
    express,
    dataDir: erpDataDir,
    inMemory: erpInMemory,
    resolveSystemSlug: (req) => (isMultiDb ? req.system?.slug || 'default' : 'default'),
    resolveSourceEntryDb: (req) =>
      req.ctx?.db || ctxStore.getStore()?.db || fallbackCtx?.db || (isMultiDb ? null : dbOrCatalog),
    resolveAccountingCommands: () => accountingCommands,
    // Stock's factory intentionally ignores this Books service dependency; other modules still use their existing adapter.
    resolveEntryLedger: () => ledger,
    resolveEntryTax: () => tax,
    resolveAudit: () => audit,
    requireAuth,
    requirePermission,
    requireSubrole,
    requireCapabilityNode,
    requireAppAccess,
    verifyContextToken: (token) => sharedIdentity.verifyContextToken(token),
    resolveTenantErpGuid: (req) => {
      if (isMultiDb) {
        const slug = String(req?.system?.slug || '').trim();
        if (!slug) throw new LedgerError('The receiving Catalog tenant is unavailable.', 503, 'RECEIVER_TENANT_UNAVAILABLE');
        const system = catalog.getSystemBySlug(slug);
        if (!system?.erpGuid) throw new LedgerError('The receiving Catalog tenant identity is unavailable.', 503, 'RECEIVER_TENANT_UNAVAILABLE');
        const context = catalog.getSystemContext(slug);
        const canonicalGuid = String(system.erpGuid).trim().toLowerCase();
        const mirroredGuid = String(context?.erpStore?.getErpMetadata?.()?.erpGuid || '').trim().toLowerCase();
        if (!canonicalGuid || canonicalGuid !== mirroredGuid) {
          throw new LedgerError('The receiving Catalog tenant identity failed verification.', 503, 'RECEIVER_TENANT_UNAVAILABLE');
        }
        return canonicalGuid;
      }
      return resolveLocalErpIdentity(dbOrCatalog).erpGuid;
    },
    getLedgerId,
  };
  const producerIdentityOpts = {
    ...erpAppOpts,
    resolveModuleGuid: (req, moduleType) => resolveTrustedProducerModuleGuid(req, moduleType, { catalogMode: isMultiDb }),
  };
  const leaseApp = createLeaseApp(erpAppOpts);
  const treasuryApp = createTreasuryApp({ ...producerIdentityOpts, requestTracing });
  const loanApp = createLoanApp({ ...erpAppOpts, resolveModuleGuid: producerIdentityOpts.resolveModuleGuid });
  const stockAppOpts = { ...erpAppOpts };
  delete stockAppOpts.resolveEntryLedger;
  const stockApp = createStockApp(stockAppOpts);
  const payrollApp = createPayrollApp({ ...erpAppOpts, requestTracing });
  const assetsApp = createAssetsApp(producerIdentityOpts);
  const projectsApp = createProjectsApp({
    ...producerIdentityOpts,
    resolveAssetsService: (req) => assetsApp.getServiceForRequest(req),
  });
  const payablesApp = createPayablesApp({
    ...producerIdentityOpts,
    resolveProjectsService: (req) => projectsApp.getServiceForRequest(req),
  });
  const receivablesAppOpts = { ...producerIdentityOpts };
  delete receivablesAppOpts.resolveEntryLedger;
  delete receivablesAppOpts.resolveEntryTax;
  const receivablesApp = createReceivablesApp(receivablesAppOpts);
  const taxApp = createTaxApp(erpAppOpts);
  const investmentsApp = createInvestmentsApp(producerIdentityOpts);
  const leasingApp = createLeasingRouter({
    ...producerIdentityOpts,
    resolveAssetsService: (req) => assetsApp.getServiceForRequest(req),
  });
  const SATELLITE_API_PREFIXES = [
    '/leases/api/v1',
    '/leasing/api/v1',
    '/treasury/api/v1',
    '/loans/api/v1',
    '/stock/api/v1',
    '/payroll/api/v1',
    '/payables/api/v1',
    '/receivables/api/v1',
    '/tax/api/v1',
    '/projects/api/v1',
    '/investments/api/v1',
    '/assets/api/v1',
  ];
  for (const prefix of SATELLITE_API_PREFIXES) {
    app.use(prefix, enforceCsrfProtection, apiReadRateLimiter, apiWriteRateLimiter);
  }
  // Legacy /leases compatibility adapter (ADR-0011): apps/leasing (/leasing) is the
  // single canonical Lease module. Legacy novated-lease routes remain reachable with
  // explicit deprecation headers until legacy UI bookmarks are sunset.
  app.use(
    '/leases',
    (_req, res, next) => {
      res.setHeader('Deprecation', 'true');
      res.setHeader('X-Canonical-Module', 'entry.lease');
      res.setHeader('X-Canonical-Path', '/leasing');
      res.setHeader('Link', '</leasing>; rel="successor-version"');
      next();
    },
    leaseApp
  );
  app.use('/treasury', treasuryApp);
  app.use('/loans', loanApp);
  app.use('/stock', stockApp);
  app.use('/payroll', payrollApp);
  app.use('/payables', payablesApp);
  app.use('/receivables', receivablesApp);
  app.use('/tax', taxApp);
  app.use('/projects', projectsApp);
  app.use('/investments', investmentsApp);
  app.use('/assets', assetsApp);
  app.use('/leasing', leasingApp);
  const satelliteApps = [
    leaseApp,
    treasuryApp,
    loanApp,
    stockApp,
    payrollApp,
    payablesApp,
    receivablesApp,
    taxApp,
    projectsApp,
    investmentsApp,
    assetsApp,
    leasingApp,
  ];
  const closeSatelliteApps = () => {
    for (const sat of satelliteApps) {
      try {
        sat?.closeAll?.();
      } catch {
        /* ignore */
      }
    }
  };
  if (isMultiDb && typeof catalog?.onSystemDeleted === 'function') {
    catalog.onSystemDeleted(() => {
      closeSatelliteApps();
    });
  }
  app.closeAll = async () => {
    closeSatelliteApps();
    try { apiV1Router.closeAll?.(); } catch { /* ignore Core router shutdown errors */ }
    try {
      sharedIdentityDb.close();
    } catch {
      /* ignore */
    }
    // In catalog mode the catalog owns this store and closes it after the app.
    // A single-database deployment may inject its own durable trace store.
    if (!isMultiDb) {
      try { await traceStore?.close?.(); } catch { /* best-effort diagnostics cleanup */ }
    }
  };
  app.erpApps = {
    leaseApp,
    treasuryApp,
    loanApp,
    stockApp,
    payrollApp,
    payablesApp,
    receivablesApp,
    taxApp,
    projectsApp,
    investmentsApp,
    assetsApp,
    leasingApp,
    sharedIdentity,
    closeIdentityDb: () => {
      try { sharedIdentityDb.close(); } catch { /* ignore */ }
    },
    closeAll: app.closeAll,
  };

  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: 'Unversioned /api/* endpoints are no longer available. Use /api/v1/* instead.',
    });
  });

  // Error handler for LedgerError, malformed JSON, and unexpected errors
  app.use((err, req, res, _next) => {
    const requestId = req.requestId || generateRequestId();
    const traceId = requestTracing.currentContext()?.traceId || null;
    requestTracing.record('http.error', {
      code: err?.code || (Number.isInteger(err?.status) ? `HTTP_${err.status}` : 'INTERNAL_SERVER_ERROR'),
      statusCode: err?.status || 500,
    }, 'error');
    const isDev = (options.nodeEnv ?? process.env.NODE_ENV) === 'development';
    const sanitizeMessage = (msg) => (isDev ? String(msg) : stripFilePathsFromText(String(msg)));

    if (err instanceof LedgerError) {
      const code = err.code || `HTTP_${err.status}`;
      const message = sanitizeMessage(err.message);
      if (err.status >= 500) {
        systemLogger.recordSystemError('http.error', err, {
          requestId,
          traceId,
          method: req.method,
          path: req.originalUrl || req.url,
          statusCode: err.status,
          code,
        });
      }
      const payload = {
        error: message,
        code,
        requestId,
        traceId,
        ...(err.details ? { details: err.details } : {}),
        errorDetails: {
          code,
          message,
          requestId,
          traceId,
          ...(err.details ? { details: err.details } : {}),
        },
      };
      if (Array.isArray(err.validationErrors)) {
        payload.validationErrors = err.validationErrors;
      }
      res.status(err.status).json(payload);
      return;
    }
    if (err?.type === 'entity.parse.failed') {
      const code = 'INVALID_JSON';
      const message = 'Invalid JSON request body.';
      res.status(400).json({ error: message, code, requestId, traceId, errorDetails: { code, message, requestId, traceId } });
      return;
    }
    if (err?.type === 'entity.too.large') {
      const code = 'PAYLOAD_TOO_LARGE';
      const message = 'Uploaded file exceeds the 10 MB size limit.';
      res.status(413).json({ error: message, code, requestId, traceId, errorDetails: { code, message, requestId, traceId } });
      return;
    }
    if (Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 && err.message) {
      const normalized = normalizeHttpError(err, { sanitizeMessage });
      const { status, code, message, details, validationErrors } = normalized;
      if (status >= 500) {
        systemLogger.recordSystemError('http.error', err, {
          requestId,
          method: req.method,
          path: req.originalUrl || req.url,
          statusCode: status,
          code,
        });
      }
      const detailsField = details !== undefined ? { details } : {};
      const validationErrorsField = validationErrors !== undefined ? { validationErrors } : {};
      res.status(status).json({
        error: message,
        code,
        requestId,
        traceId,
        ...detailsField,
        errorDetails: { code, message, requestId, traceId, ...detailsField },
        ...validationErrorsField,
      });
      return;
    }
    const code = err?.code || 'INTERNAL_SERVER_ERROR';
    systemLogger.recordSystemError('http.unhandled_error', err, {
      requestId,
      method: req.method,
      path: req.originalUrl || req.url,
      statusCode: 500,
      code,
    });
    const message = 'Internal server error.';
    res.status(500).json({ error: message, code, requestId, traceId, errorDetails: { code, message, requestId, traceId } });
  });

  return app;
}
