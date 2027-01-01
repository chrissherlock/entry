import express from 'express';
import { createRequireSubroleMiddleware } from '../../src/middleware/require-subrole.js';
import { resolveActorCapabilities } from '../../src/models/auth/permission-graph.js';

export const AUTHORITATIVE_MODULE_GUID = 'a1b2c3d4-e5f6-4a7b-8c9d-0123456789ab';
export const SPOOFED_MODULE_GUID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
export const TENANT_ERP_GUID = '11111111-1111-4111-8111-111111111111';

/**
 * Mounts one module router as the real Express app and records every Books
 * ledger-events delivery on the same origin so dispatch paths can be verified
 * without leaving the test process.
 */
export async function createOutboxAuthorityHarness({
  createApp,
  moduleType,
  dataDir,
  initial = {},
  extraAppOptions = {},
}) {
  const state = {
    authenticated: true,
    capabilities: [],
    ledgerId: 1,
    catalogMode: true,
    tenantErpGuid: TENANT_ERP_GUID,
    moduleGuid: AUTHORITATIVE_MODULE_GUID,
    moduleStatus: 'active',
    ...initial,
  };
  const booksRequests = [];

  const app = express();
  app.use(express.json());
  app.post('/api/v1/ledger-events', (req, res) => {
    booksRequests.push({
      headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v])),
      body: req.body,
    });
    res.status(201).json({ eventId: 900 + booksRequests.length, journalEntryId: 500 + booksRequests.length });
  });

  const router = createApp({
    express,
    dataDir,
    inMemory: false,
    resolveSystemSlug: () => 'default',
    requireAuth: (req, res, next) => {
      if (!state.authenticated) {
        return res.status(401).json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' });
      }
      req.user = {
        id: 7,
        username: `${moduleType}.operator`,
        permissions: [],
        capabilities: state.capabilities,
      };
      req.identityContext = { tenantErpGuid: state.tenantErpGuid };
      if (state.catalogMode) {
        req.system = {
          erpGuid: state.tenantErpGuid,
          slug: 'default',
          modules: state.moduleGuid
            ? [{ moduleType, moduleGuid: state.moduleGuid, erpGuid: state.tenantErpGuid, status: state.moduleStatus }]
            : [],
        };
      }
      return next();
    },
    requireAppAccess: () => (_req, _res, next) => next(),
    requireSubrole: createRequireSubroleMiddleware((req) =>
      resolveActorCapabilities({
        customCapabilities: req.user?.capabilities || [],
        activeDuty: 'operational',
      })
    ),
    getLedgerId: () => state.ledgerId,
    ...extraAppOptions,
  });

  app.use(router);
  app.use((error, _req, res, _next) => {
    res.status(error.status || 500).json({ error: error.message, code: error.code || 'INTERNAL_ERROR' });
  });

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  return {
    origin,
    booksRequests,
    dispatchUrl: `${origin}/api/v1/outbox/dispatch`,
    setState(patch) {
      Object.assign(state, patch);
    },
    async close() {
      if (typeof router?.closeAll === 'function') router.closeAll();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export async function postJson(url, { headers = {}, body = {} } = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
