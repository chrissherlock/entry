import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createApiV1Router } from './controllers/index.js';
import { createIdempotencyMiddleware } from './middleware/idempotency.js';
import { createSecurityHeadersMiddleware } from './middleware/security-headers.js';
import { createSlidingWindowRateLimiter } from './middleware/rate-limit.js';
import { createAuthLockoutMiddleware, enforceNoStoreAuthHeaders } from './middleware/auth-lockout.js';
import {
  ACCOUNT_SUBTYPE_LABELS,
  ACCOUNT_SUBTYPES_BY_TYPE,
  CASH_FLOW_BUCKETS,
  DEFAULT_ACCOUNTS,
} from './models/db.js';
import {
  detectAttachmentMimeType,
  LedgerError,
  MAX_ATTACHMENT_BYTES,
} from './models/ledger.js';
import {
  parseAndValidateLogoDataUrl,
  parseCookies,
  PERMISSIONS,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
} from './models/auth.js';
import { actorHasPermission } from './models/permissions.js';
import { extractTextFromReceiptBuffer } from './models/ocr.js';
import { parseReceiptOcr } from './models/receipt-parser.js';
import { buildSystemContext } from './models/catalog.js';
import { buildReadinessMiddleware } from './runtime.js';
import {
  getTutorialCurriculumById,
  listAvailableTutorials,
  MAZO_ACCOUNTS,
  MAZO_FISCAL_YEAR_END,
  MAZO_FISCAL_YEAR_START,
} from './models/tutorial-mazo.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const MANUAL_DIR = path.resolve(__dirname, '..', 'docs', 'manual');
const SCREENSHOTS_DIR = path.resolve(__dirname, '..', 'docs', 'screenshots');

export function createApp(dbOrCatalog, options = {}) {
  const app = express();
  app.disable('x-powered-by');
  const rawTrustProxy =
    options.trustProxy !== undefined ? options.trustProxy : process.env.ENTRY_TRUST_PROXY;
  if (rawTrustProxy !== undefined && rawTrustProxy !== '') {
    if (rawTrustProxy === true || rawTrustProxy === 'true') {
      app.set('trust proxy', true);
    } else if (rawTrustProxy === false || rawTrustProxy === 'false') {
      app.set('trust proxy', false);
    } else if (/^\d+$/.test(String(rawTrustProxy))) {
      app.set('trust proxy', Number(rawTrustProxy));
    } else {
      app.set('trust proxy', String(rawTrustProxy));
    }
  } else {
    app.set('trust proxy', false);
  }
  app.use(createSecurityHeadersMiddleware(options.securityHeaders));

  const isCatalog = Boolean(
    dbOrCatalog && typeof dbOrCatalog === 'object' && 'catalogDb' in dbOrCatalog
  );
  app.get(
    '/readyz',
    buildReadinessMiddleware({
      db: isCatalog ? null : dbOrCatalog || null,
      catalog: isCatalog ? dbOrCatalog : null,
    })
  );
  const isMultiDb = Boolean(dbOrCatalog?.isCatalog);
  const catalog = isMultiDb ? dbOrCatalog : null;
  const fallbackCtx = isMultiDb ? null : buildSystemContext(dbOrCatalog);

  const ctxStore = new AsyncLocalStorage();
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
  const enterprise = makeCtxProxy('enterprise');
  const tax = makeCtxProxy('tax');
  const auth = makeCtxProxy('auth');
  const audit = makeCtxProxy('audit');
  const tutorial = makeCtxProxy('tutorial');

  const defaultJsonParser = express.json();
  const logoJsonParser = express.json({ limit: '1mb' });
  app.use((req, res, next) => {
    if (
      /^\/api\/v1\/journal-entries\/\d+\/attachments(?:\/|$)/.test(req.path) ||
      req.path === '/api/v1/ocr/receipt' ||
      req.path === '/api/v1/catalog/systems/restore' ||
      req.path === '/api/v1/system-settings/logo' ||
      /^\/api\/v1\/reconciliations\/\d+\/import(?:\/|$)/.test(req.path)
    ) {
      next();
      return;
    }
    defaultJsonParser(req, res, next);
  });
  app.use(express.static(PUBLIC_DIR));

  app.get('/users', (_req, res) => {
    res.redirect('/settings#users');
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

  function getSessionToken(req) {
    if (req.rawSessionToken !== undefined) {
      return req.rawSessionToken;
    }
    return getRawCookieToken(req);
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

  // CSRF defense-in-depth: require custom X-Requested-With header on mutating cookie-authenticated API calls
  app.use('/api/v1', (req, res, next) => {
    if (extractBearerToken(req)) {
      next();
      return;
    }
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      next();
      return;
    }
    if (req.path === '/auth/login') {
      next();
      return;
    }
    const origin = req.headers.origin;
    if (origin && req.headers.host) {
      try {
        const originHost = new URL(origin).host;
        if (originHost !== req.headers.host) {
          res.status(403).json({ error: 'Cross-origin state-mutating request blocked.' });
          return;
        }
      } catch {
        res.status(403).json({ error: 'Invalid Origin header.' });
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
      res.status(403).json({ error: 'Missing X-Requested-With header on state-mutating request.' });
      return;
    }
    next();
  });

  // Attach multi-DB session context (Bearer Service Token, Catalog Admin, OR System DB)
  app.use((req, res, next) => {
    const bearer = extractBearerToken(req);
    if (bearer) {
      const match = /^ent_([a-zA-Z0-9-]+)_[A-Za-z0-9_-]{20,}$/.exec(bearer);
      if (!match) {
        res.status(401).json({ error: 'Invalid service token format.' });
        return;
      }
      const tokenSlug = match[1];
      if (isMultiDb) {
        const sys = catalog.getSystemBySlug(tokenSlug);
        if (!sys || sys.isArchived) {
          res.status(401).json({ error: 'Service token system is unavailable or archived.' });
          return;
        }
        try {
          const ctx = catalog.getSystemContext(sys.slug);
          const tokenUser = ctx.auth.authenticateServiceToken(bearer);
          if (!tokenUser) {
            res.status(401).json({ error: 'Invalid, expired, or revoked service token.' });
            return;
          }
          req.ctx = ctx;
          req.system = sys;
          req.user = tokenUser;
          req.sessionMode = 'token';
          ctxStore.run(ctx, () => next());
          return;
        } catch {
          res.status(401).json({ error: 'Unable to authenticate service token.' });
          return;
        }
      }
      const tokenUser = auth.authenticateServiceToken(bearer);
      if (!tokenUser) {
        res.status(401).json({ error: 'Invalid, expired, or revoked service token.' });
        return;
      }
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
    const parsed = parseScopedCookie(raw);
    if (parsed.mode === 'catalog' && parsed.token) {
      const catUser = catalog.getCatalogSessionUser(parsed.token);
      if (catUser) {
        req.catalogUser = catUser;
        req.sessionMode = 'catalog';
        req.rawSessionToken = parsed.token;
      }
      next();
      return;
    }
    if (parsed.mode === 'system' && parsed.slug && parsed.token) {
      const sys = catalog.getSystemBySlug(parsed.slug);
      if (sys && !sys.isArchived) {
        try {
          const ctx = catalog.getSystemContext(sys.slug);
          const user = ctx.auth.getSessionUser(parsed.token);
          if (user) {
            req.ctx = ctx;
            req.system = sys;
            req.user = user;
            req.sessionMode = 'system';
            req.rawSessionToken = parsed.token;
            ctxStore.run(ctx, () => next());
            return;
          }
        } catch {
          // fall through as unauthenticated
        }
      }
    }
    next();
  });

  function isHttpsRequest(req) {
    return Boolean(req.secure);
  }

  function setSessionCookie(req, res, token) {
    const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
    const parts = [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      'HttpOnly',
      'SameSite=Lax',
      'Path=/',
      `Max-Age=${maxAgeSec}`,
    ];
    if (isHttpsRequest(req)) {
      parts.push('Secure');
    }
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  function clearSessionCookie(req, res) {
    const parts = [
      `${SESSION_COOKIE_NAME}=`,
      'HttpOnly',
      'SameSite=Lax',
      'Path=/',
      'Max-Age=0',
    ];
    if (isHttpsRequest(req)) {
      parts.push('Secure');
    }
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  function requireCatalogAuth(req, res, next) {
    if (!isMultiDb) {
      res.status(404).json({ error: 'Catalog administration is only available in multi-database mode.' });
      return;
    }
    if (!req.catalogUser) {
      res.status(401).json({ error: 'Catalog Administrator authentication required.' });
      return;
    }
    next();
  }

  function requireAuth(req, res, next) {
    if (req.sessionMode === 'token' && req.user) {
      next();
      return;
    }
    if (isMultiDb) {
      if (!req.user || !req.ctx) {
        res.status(401).json({ error: 'Authentication to a bookkeeping system is required.' });
        return;
      }
      next();
      return;
    }
    const token = getSessionToken(req);
    const user = auth.getSessionUser(token);
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    req.user = user;
    next();
  }

  function requirePermission(permission) {
    return (req, res, next) => {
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
    if (rawLedgerId === undefined || rawLedgerId === null || rawLedgerId === '') {
      return accessible[0].id;
    }
    const requestedId = Number(rawLedgerId);
    if (!Number.isInteger(requestedId) || requestedId <= 0) {
      throw new LedgerError('Invalid bookkeeping system ID.', 400);
    }
    if (!accessible.some((l) => Number(l.id) === requestedId)) {
      throw new LedgerError('You do not have access to this bookkeeping system.', 403);
    }
    return requestedId;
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

  /* ---------------- Auth Routes (Public) ---------------- */

  /* ---------------- Catalog Administration Routes (Catalog Admins Only) ---------------- */

  // Catalog Admin helper to provision (or unarchive) the dedicated Mazo Resells Tutorial DB
  // Never silently switches the active session — the user explicitly signs out of Catalog Admin
  // and signs into the new tutorial system with the System Admin credentials they chose.

  /* ---------------- System Settings, Users, Roles & Audit Routes (RBAC Protected) ---------------- */

  /* ---------------- Protected Ledger Routes (RBAC Protected) ---------------- */

  /* ---------------- Receipt Image / PDF Attachments (RBAC Protected) ---------------- */

  const rawAttachmentParser = express.raw({
    type: ['image/*', 'application/pdf', 'application/octet-stream'],
    limit: '10mb',
  });
  const jsonAttachmentParser = express.json({ limit: '15mb' });

  /* ---------------- Receipt OCR & Auto-Itemization Routes ---------------- */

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

  /* ---------------- Financial Statements & Reporting Routes (Phase 2) ---------------- */

  /* ---------------- Budgeting Routes (Phase 4) ---------------- */

  /* ---------------- Adjusting Entries, Auto-Reversals & Recurring Templates (Phase 5) ---------------- */

  /* ---------------- Bank & Credit Card Reconciliation Routes (Phase 3) ---------------- */

  const statementJsonParser = express.json({ limit: '5mb' });

  /* ---------------- Period Locking & Year-End Close Routes (RBAC Protected) ---------------- */

  /* ---------------- Monthly Fiscal Periods & Closing Checklist (Phase 6) ---------------- */

  /* ---------------- Fixed Assets, Depreciation & Amortization Schedules (Phase 7) ---------------- */

  /* ---------------- Contacts & Accounts Payable (AP) Sub-Ledger (Phase 8) ---------------- */

  /* ---------------- Accounts Receivable (AR) Sub-Ledger & Statements (Phase 9) ---------------- */

  /* ---------------- Enterprise Controls, 4-Eyes Approvals, Inventory & Payroll (Phase 10) ---------------- */

  /* ---------------- International Tax & GST/VAT/BAS Routes ---------------- */

  /* ---------------- Interactive Tutorial Routes (DSL-Driven) ---------------- */

  // Dynamic :tutorialId alias (supports /api/tutorial/mazo/* and any tutorials/*.tutorial id)

  const apiV1Deps = {
    express,
    isMultiDb,
    catalog,
    ledger,
    reports,
    reconciliation,
    budgets,
    recurring,
    periods,
    assets,
    payables,
    receivables,
    enterprise,
    tax,
    auth,
    audit,
    tutorial,
    requireAuth,
    requireCatalogAuth,
    requirePermission,
    getSessionToken,
    setSessionCookie,
    clearSessionCookie,
    auditListIfAllowed,
    getAccessibleLedgers,
    getLedgerId,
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

  const rateLimitDisabled =
    options.disableRateLimit === true || process.env.ENTRY_DISABLE_RATE_LIMIT === '1';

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

  const authLockoutDisabled =
    options.disableAuthLockout === true || process.env.ENTRY_DISABLE_AUTH_LOCKOUT === '1';

  const authLockout = createAuthLockoutMiddleware({
    maxAttempts: options.authLockout?.maxAttempts ?? 5,
    lockoutMs: options.authLockout?.lockoutMs ?? 15 * 60 * 1000,
    skip: () => authLockoutDisabled,
  });

  app.use('/api/v1/auth', enforceNoStoreAuthHeaders);
  app.use('/api/v1/tokens', enforceNoStoreAuthHeaders);
  app.use('/api/v1/auth/login', authRateLimiter, authLockout);
  app.use('/api/v1/auth/me/password', authRateLimiter);
  app.use('/api/v1/catalog/me/password', authRateLimiter);
  app.use(
    '/api/v1',
    apiReadRateLimiter,
    apiWriteRateLimiter,
    enforceIdempotency,
    createApiV1Router(apiV1Deps)
  );

  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: 'Unversioned /api/* endpoints are no longer available. Use /api/v1/* instead.',
    });
  });

  // Error handler for LedgerError, malformed JSON, and unexpected errors
  app.use((err, _req, res, _next) => {
    if (err instanceof LedgerError) {
      const payload = { error: err.message };
      if (Array.isArray(err.validationErrors)) {
        payload.validationErrors = err.validationErrors;
      }
      res.status(err.status).json(payload);
      return;
    }
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    if (err?.type === 'entity.too.large') {
      res.status(413).json({ error: 'Uploaded file exceeds the 10 MB size limit.' });
      return;
    }
    if (Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 && err.message) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}
