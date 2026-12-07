/**
 * Standalone & Mountable Express App for `erp.leasing` (`apps/leasing/app.js`).
 *
 * Operates on its own isolated SQLite database (`data/leasing.sqlite` or
 * `<dataDir>/apps/leasing/<slug>.db`), exposes `/health`, `/api/v1/config`,
 * generic LESSOR/LESSEE contract/asset/schedule/loss endpoints, and an
 * API-only transactional outbox dispatcher posting exclusively to
 * `erp.books` (`POST /api/v1/ledger-events`).
 */

import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import expressPkg from 'express';
import { LedgerError } from '../../src/models/ledger/ledger.js';
import { getLocalConfig, mountStandardModuleEndpoints } from '../../packages/shared-config/index.js';
import { openLeasingDatabase } from './db.js';
import { createLeasingService } from './service.js';
import { dispatchLeasingOutbox } from './outbox-dispatcher.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

const DEFAULT_LEASING_CONFIG = {
  erpBooksBaseUrl: 'http://127.0.0.1:3000',
  apiToken: '',
  defaultEntityId: 'default',
  defaultLedgerId: 1,
  defaultRole: 'LESSEE',
  autoDispatchOutbox: false,
};

const ALLOWED_CONFIG_KEYS = [
  'erpBooksBaseUrl',
  'apiToken',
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
  requireAppAccess = null,
  verifyContextToken = null,
} = {}) {
  const router = express.Router();
  const dbCache = new Map();

  function getLeasingContext(req) {
    const slug = String(resolveSystemSlug?.(req) || 'standalone').trim().toLowerCase();
    let entry = dbCache.get(slug);
    if (!entry) {
      const targetPath = inMemory
        ? ':memory:'
        : dbPath || path.join(path.resolve(dataDir || path.resolve(__dirname, '..', '..', 'data')), 'apps', 'leasing', `${slug}.db`);
      const leasingDb = openLeasingDatabase(targetPath);
      entry = { slug, leasingDb, service: createLeasingService(leasingDb) };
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

  // Optional shared-identity context token verification for standalone mode
  const authGuard = (req, res, next) => {
    if (req.user) return next();
    const tokenHeader = req.headers['x-entry-identity'] || '';
    const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const candidate = tokenHeader || (bearer.startsWith('erp1.') ? bearer : '');
    if (candidate && typeof verifyContextToken === 'function') {
      const claims = verifyContextToken(candidate);
      if (claims) {
        req.user = {
          id: claims.userId,
          username: claims.username,
          role: claims.roles?.[0] || 'owner',
          activeDuty: claims.duty || 'operator',
          allAppsAccess: claims.allAppsAccess,
          allowedAppKeys: claims.allowedAppKeys,
        };
        req.context = claims;
        return next();
      }
    }
    return requireAuth(req, res, next);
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
  });

  router.use('/api/v1', authGuard, checkAppAccess);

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

  router.post('/api/v1/contracts/:id/events', (req, res) => {
    const ctx = getLeasingContext(req);
    const body = req.body ?? {};
    const statusMap = {
      'lease.accepted': 'accepted',
      'lease.commenced': 'active',
      'lease.modified': 'modified',
      'lease.rate_adjusted': 'modified',
      'lease.casualty_settled': 'casualty_settled',
      'lease.terminated_early': 'terminated_early',
      'lease.expired': 'expired',
      'lease.asset_disposed': 'expired',
    };
    const result = ctx.service.transitionAndEmitEvent(req.params.id, {
      nextStatus: statusMap[body.eventType] || null,
      eventType: body.eventType,
      effectiveDate: body.effectiveDate,
      amountCents: body.amountCents,
      debitAccountId: body.debitAccountId,
      creditAccountId: body.creditAccountId,
      description: body.description,
      extraPayload: body.payload || {},
      idempotencyKey: req.headers['idempotency-key'] || body.idempotencyKey || '',
      requestId: req.requestId,
    });
    res.status(201).json(result);
  });

  router.get('/api/v1/outbox', (req, res) => {
    const ctx = getLeasingContext(req);
    const events = ctx.service.listOutboxEvents({
      status: req.query.status || null,
      limit: req.query.limit || 50,
    });
    res.json({ events });
  });

  router.post('/api/v1/outbox/dispatch', async (req, res, next) => {
    try {
      const ctx = getLeasingContext(req);
      const localCfg = getLocalConfig(ctx.leasingDb, DEFAULT_LEASING_CONFIG);
      const erpBooksBaseUrl =
        req.body?.erpBooksBaseUrl ||
        localCfg.erpBooksBaseUrl ||
        `${req.protocol}://${req.get('host')}`;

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
    const status = err instanceof LedgerError ? err.status : 500;
    res.status(status).json({
      error: {
        code: err?.code || `HTTP_${status}`,
        message: String(err?.message || 'Unexpected error'),
        requestId: req.requestId || '',
      },
      requestId: req.requestId || '',
    });
  });
  app.closeAll = router.closeAll;
  return app;
}
