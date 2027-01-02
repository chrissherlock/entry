/**
 * Entry.Tax Express Router (`apps/tax/app.js`).
 */

import { createModuleRouteAuthority } from '../../src/middleware/module-route-authority.js';
import { MODULE_ROUTE_RULES } from './route-authority.js';
import path from 'node:path';
import { createModuleMutationAuditMiddleware } from '../../src/models/shared/module-audit-adapter.js';
import { fileURLToPath } from 'node:url';
import { openTaxDatabase } from './db.js';
import { createTaxService, TaxError } from './service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createTaxApp({
  express,
  dataDir,
  inMemory = false,
  resolveSystemSlug,
  requireAuth,
  requireAppAccess = null, requireCapabilityNode = null,
} = {}) {
  const router = express.Router();
  const dbCache = new Map();

  function getContext(req) {
    const slug = String(resolveSystemSlug?.(req) || 'default').trim().toLowerCase();
    let entry = dbCache.get(slug);
    if (!entry) {
      const dbPath = inMemory
        ? ':memory:'
        : path.join(path.resolve(dataDir || 'data'), 'apps', 'tax', `${slug}.db`);
      const taxDb = openTaxDatabase(dbPath);
      const service = createTaxService(taxDb);
      entry = { taxDb, service };
      dbCache.set(slug, entry);
    }
    return entry;
  }

  function handleError(res, req, err) {
    if (err instanceof TaxError) {
      return res.status(err.status).json({ error: err.message, code: err.code, requestId: req.requestId || null });
    }
    return res.status(500).json({ error: err?.message || 'Internal tax error', requestId: req.requestId || null });
  }

  const authMw = requireAuth || ((_req, _res, next) => next());
  const appAccessMw =
    typeof requireAppAccess === 'function'
      ? requireAppAccess('tax', 'Entry.Tax')
      : (_req, _res, next) => next();

  router.use(express.static(PUBLIC_DIR));
  router.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'Entry.Tax', moduleKey: 'entry.tax', status: 'ok', timestamp: new Date().toISOString() });
  });

  router.use('/api/v1', authMw, appAccessMw, createModuleMutationAuditMiddleware({
    moduleKey: 'entry.tax',
    getDb: (req) => getContext(req).taxDb,
  }));
  if (typeof requireCapabilityNode === 'function') {
    router.use(createModuleRouteAuthority({ moduleKey: 'entry.tax', rules: MODULE_ROUTE_RULES, requireCapabilityNode }));
  }

  router.get('/api/v1/periods', authMw, (req, res) => {
    try {
      const periods = getContext(req).taxDb.prepare('SELECT * FROM tax_periods ORDER BY start_date DESC, created_at DESC').all();
      res.json({ periods });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/periods', authMw, (req, res) => {
    try {
      const period = getContext(req).service.createTaxPeriod(req.body ?? {});
      res.status(201).json({ period });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.patch('/api/v1/periods/:id/status', authMw, (req, res) => {
    try {
      const period = getContext(req).service.setTaxPeriodStatus(req.params.id, req.body?.status);
      res.json({ period });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/loan-interest-summaries/ingest', authMw, (req, res) => {
    try {
      const out = getContext(req).service.ingestLoanInterestSummary({
        ...(req.body ?? {}),
        idempotencyKey: req.headers['idempotency-key'] || req.body?.idempotencyKey || null,
        requestId: req.requestId || '',
      });
      res.status(out.replayed ? 200 : 201).json(out);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/employee-vehicle/gst-component-assessments', authMw, (req, res) => {
    try {
      const out = getContext(req).service.createEmployeeVehicleGstComponentAssessment({
        ...(req.body ?? {}),
        idempotencyKey: req.headers['idempotency-key'] || req.body?.idempotencyKey,
        assessorUserId: req.user?.username || req.user?.id || '',
      });
      res.status(out.replayed ? 200 : 201).json(out);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/employee-vehicle/gst-component-assessments/:id', authMw, (req, res) => {
    try {
      const assessment = getContext(req).service.getEmployeeVehicleGstComponentAssessment(req.params.id);
      if (!assessment) return res.status(404).json({ error: 'GST component assessment not found.', code: 'GST_ASSESSMENT_NOT_FOUND' });
      res.json({ assessment });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/employee-vehicle/gst-component-assessments/:id/decision', authMw, (req, res) => {
    try {
      const assessment = getContext(req).service.decideEmployeeVehicleGstComponentAssessment(req.params.id, {
        ...(req.body ?? {}),
        approverUserId: req.user?.username || req.user?.id || '',
      });
      res.status(201).json({ assessment });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/employee-vehicle/fbt-assessments', authMw, (req, res) => {
    try {
      const out = getContext(req).service.createEmployeeVehicleFbtAssessment({
        ...(req.body ?? {}),
        idempotencyKey: req.headers['idempotency-key'] || req.body?.idempotencyKey,
        assessorUserId: req.user?.username || req.user?.id || '',
      });
      res.status(out.replayed ? 200 : 201).json(out);
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/employee-vehicle/fbt-assessments/:id', authMw, (req, res) => {
    try {
      const assessment = getContext(req).service.getEmployeeVehicleFbtAssessment(req.params.id);
      if (!assessment) return res.status(404).json({ error: 'FBT assessment not found.', code: 'FBT_ASSESSMENT_NOT_FOUND' });
      res.json({ assessment });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/employee-vehicle/fbt-assessments/:id/decision', authMw, (req, res) => {
    try {
      const assessment = getContext(req).service.decideEmployeeVehicleFbtAssessment(req.params.id, {
        ...(req.body ?? {}),
        approverUserId: req.user?.username || req.user?.id || '',
      });
      res.status(201).json({ assessment });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/periods/:id/workpaper', authMw, (req, res) => {
    try {
      const workpaper = getContext(req).service.getPeriodWorkpaper(req.params.id);
      res.json({ workpaper });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/periods/:id/review-pack', authMw, (req, res) => {
    try {
      const pack = getContext(req).service.generateReviewPack({
        taxPeriodId: req.params.id,
        evidenceDocIds: req.body?.evidenceDocIds || [],
        createdBy: req.user?.username || 'system',
        requestId: req.requestId || '',
      });
      res.status(201).json({ reviewPack: pack });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.closeAll = () => {
    for (const { taxDb } of dbCache.values()) {
      try { taxDb.close(); } catch { /* ignore */ }
    }
    dbCache.clear();
  };

  return router;
}
