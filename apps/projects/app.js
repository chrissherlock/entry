/**
 * Entry.Projects Express Router (`apps/projects/app.js`).
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openProjectsDatabase } from './db.js';
import { createProjectsService, ProjectsError } from './service.js';
import { createJobCostingService } from './job-costing.js';
import {
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
} from '../../packages/shared-config/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createProjectsApp({ express, dataDir, inMemory = false, resolveSystemSlug, requireAuth, requireAppAccess = null, getLedgerId } = {}) {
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
    return res.status(500).json({ error: err?.message || 'Internal projects error', requestId: req.requestId || null });
  }

  const authMw = requireAuth || ((_req, _res, next) => next());
  const appAccessMw =
    typeof requireAppAccess === 'function'
      ? requireAppAccess('projects', 'Entry.Projects')
      : (_req, _res, next) => next();

  router.use(express.static(PUBLIC_DIR));
  router.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'Entry.Projects', moduleKey: 'entry.projects', status: 'ok', timestamp: new Date().toISOString() });
  });

  router.use('/api/v1', authMw, appAccessMw);

  router.get('/api/v1/projects', authMw, (req, res) => {
    try {
      const projects = getContext(req).projectsDb.prepare('SELECT * FROM projects ORDER BY id DESC').all();
      res.json({ projects });
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.get('/api/v1/reconciliation/control-balances', authMw, (req, res) => {
    try {
      const asOfDate = String(req.query.asOf || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const { projectsDb } = getContext(req);
      const row = projectsDb
        .prepare('SELECT COALESCE(SUM(amount_cents), 0) AS wip, COUNT(DISTINCT project_id) AS cnt FROM project_cost_entries WHERE cost_date <= ?')
        .get(asOfDate);
      const pendRow = projectsDb
        .prepare("SELECT COUNT(*) AS cnt FROM project_events_outbox WHERE status IN ('pending', 'failed') AND effective_date <= ?")
        .get(asOfDate);
      const wipCents = Number(row?.wip || 0);
      res.json({
        asOfDate,
        moduleKey: 'entry.projects',
        moduleGuid: req.query.moduleGuid || req.headers['x-module-guid'] || null,
        balances: [
          {
            controlAccountRole: 'PROJECT_WIP',
            subledgerBalanceCents: wipCents,
            subledgerBalance: Number((wipCents / 100).toFixed(2)),
            activeContractCount: Number(row?.cnt || 0),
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

  router.post('/api/v1/projects', authMw, (req, res) => {
    try {
      res.status(201).json({ project: getContext(req).service.createProject(req.body ?? {}) });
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
      res.status(201).json(getContext(req).service.recordCostEntry({ projectId: req.params.id, ...(req.body ?? {}) }));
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
      const status = String(req.query.status || '').trim();
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
      const db = getContext(req).projectsDb;
      const rows = db.prepare(`
        SELECT * FROM project_events_outbox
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
      const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
      if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) return res.status(403).json({ error: 'An authorized ledger context is required for outbox dispatch.', code: 'OUTBOX_LEDGER_CONTEXT_REQUIRED' });
      const authHeaders = {};
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      res.json(await getContext(req).service.dispatchProjectsOutbox({ erpBooksBaseUrl: baseUrl, authHeaders, ledgerId }));
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      handleError(res, req, err);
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
      const billing = createJobCostingService(getContext(req).projectsDb).billUnbilledWip({ projectId: req.params.id, ...(req.body ?? {}) });
      res.json(billing);
    } catch (err) { handleError(res, req, err); }
  });

  router.get('/api/v1/projects/:id/profitability', authMw, (req, res) => {
    try {
      const profitability = createJobCostingService(getContext(req).projectsDb).getProjectProfitability(req.params.id);
      res.json({ profitability });
    } catch (err) { handleError(res, req, err); }
  });

  router.closeAll = () => {
    for (const { projectsDb } of dbCache.values()) {
      try { projectsDb.close(); } catch { /* ignore */ }
    }
    dbCache.clear();
  };

  return router;
}
