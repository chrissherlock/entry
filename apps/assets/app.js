/**
 * Entry.Assets Express Router (`apps/assets/app.js`).
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAssetsDatabase } from './db.js';
import { createAssetsService, AssetsError } from './service.js';
import {
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
} from '../../packages/shared-config/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createAssetsApp({ express, dataDir, inMemory = false, resolveSystemSlug, requireAuth, requireAppAccess = null } = {}) {
  const router = express.Router();
  const dbCache = new Map();

  function getContext(req) {
    const slug = String(resolveSystemSlug?.(req) || 'default').trim().toLowerCase();
    let entry = dbCache.get(slug);
    if (!entry) {
      const dbPath = inMemory
        ? ':memory:'
        : path.join(path.resolve(dataDir || 'data'), 'apps', 'assets', `${slug}.db`);
      const assetsDb = openAssetsDatabase(dbPath);
      const service = createAssetsService(assetsDb);
      entry = { assetsDb, service };
      dbCache.set(slug, entry);
    }
    return entry;
  }

  function handleError(res, req, err) {
    if (err instanceof AssetsError) {
      return res.status(err.status).json({ error: err.message, code: err.code, requestId: req.requestId || null });
    }
    return res.status(500).json({ error: err?.message || 'Internal assets error', requestId: req.requestId || null });
  }

  const authMw = requireAuth || ((_req, _res, next) => next());
  const appAccessMw =
    typeof requireAppAccess === 'function'
      ? requireAppAccess('assets', 'Entry.Assets')
      : (_req, _res, next) => next();

  router.use(express.static(PUBLIC_DIR));
  router.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  router.get('/health', (_req, res) => {
    res.json({ service: 'Entry.Assets', moduleKey: 'entry.assets', status: 'ok', timestamp: new Date().toISOString() });
  });

  router.use('/api/v1', authMw, appAccessMw);

  router.post('/api/v1/assets', authMw, (req, res) => {
    try {
      res.status(201).json(getContext(req).service.capitalizeAsset(req.body ?? {}));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/assets/:id/depreciate', authMw, (req, res) => {
    try {
      res.status(201).json(getContext(req).service.runMonthlyDepreciation({ assetId: req.params.id, ...(req.body ?? {}) }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/assets/:id/dispose', authMw, (req, res) => {
    try {
      res.json(getContext(req).service.disposeAsset({ assetId: req.params.id, ...(req.body ?? {}) }));
    } catch (err) {
      handleError(res, req, err);
    }
  });

  router.post('/api/v1/outbox/dispatch', authMw, async (req, res) => {
    try {
      const baseUrl = resolveTrustedErpBooksBaseUrl(req);
      const authHeaders = { 'X-Requested-With': 'fetch' };
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      res.json(await getContext(req).service.dispatchAssetsOutbox({ erpBooksBaseUrl: baseUrl, authHeaders }));
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      handleError(res, req, err);
    }
  });

  router.closeAll = () => {
    for (const { assetsDb } of dbCache.values()) {
      try { assetsDb.close(); } catch { /* ignore */ }
    }
    dbCache.clear();
  };

  return router;
}
