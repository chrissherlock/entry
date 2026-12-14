/**
 * Entry.Projects Express Router (`apps/projects/app.js`).
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openProjectsDatabase } from './db.js';
import { createProjectsService, ProjectsError } from './service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createProjectsApp({ express, dataDir, inMemory = false, resolveSystemSlug, requireAuth } = {}) {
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

  router.use(express.static(PUBLIC_DIR));
  router.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  router.get('/health', (_req, res) => {
    res.json({ service: 'Entry.Projects', moduleKey: 'entry.projects', status: 'ok', timestamp: new Date().toISOString() });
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
      res.json({
        wbs: getContext(req).service.approveCapitalizationGate({
          wbsElementId: req.params.id,
          attestedBy: req.body?.attestedBy || req.user?.username || 'cfo',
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

  router.post('/api/v1/outbox/dispatch', authMw, async (req, res) => {
    try {
      const baseUrl = req.body?.erpBooksBaseUrl || `${req.protocol}://${req.get('host')}`;
      const authHeaders = { 'X-Requested-With': 'fetch' };
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      res.json(await getContext(req).service.dispatchProjectsOutbox({ erpBooksBaseUrl: baseUrl, authHeaders }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.closeAll = () => {
    for (const { projectsDb } of dbCache.values()) {
      try { projectsDb.close(); } catch { /* ignore */ }
    }
    dbCache.clear();
  };

  return router;
}
