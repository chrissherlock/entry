import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createStockApp } from '../../../../apps/stock/app.js';
import { createRequireSubroleMiddleware } from '../../../../src/middleware/require-subrole.js';
import { resolveActorCapabilities } from '../../../../src/models/auth/permission-graph.js';
import {
  CROSS_MODULE_ENVELOPE_HEADER,
  verifyCrossModuleEnvelope,
  verifyModuleDispatchHeader,
} from '../../../../packages/shared-config/index.js';

const AUTHORITATIVE_STOCK_GUID = 'a1b2c3d4-e5f6-4a7b-8c9d-0123456789ab';
const SPOOFED_GUID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const DISPATCH_ROUTES = ['/inventory-outbox/dispatch', '/outbox/dispatch'];

async function createStockHarness({
  authenticated = true,
  permissions = [],
  capabilities = ['stock:outbox:release'],
  ledgerId = 1,
  serverStockGuid = AUTHORITATIVE_STOCK_GUID,
  tenantErpGuid = null,
  useResolveModuleGuid = false,
  failNextDeliveries = 0,
} = {}) {
  const originalBooksUrl = process.env.ENTRY_BOOKS_BASE_URL;
  process.env.ENTRY_BOOKS_BASE_URL = 'http://127.0.0.1:49999';

  const outboundCalls = [];
  let nextEventId = 500;
  let nextJournalId = 900;
  let remainingFailures = failNextDeliveries;
  const fetchImpl = async (url, init = {}) => {
    outboundCalls.push({
      url: String(url),
      method: init.method || 'GET',
      headers: Object.fromEntries(
        Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v])
      ),
      body: init.body ? JSON.parse(init.body) : null,
    });
    if (remainingFailures > 0) {
      remainingFailures -= 1;
      const errBody = { error: 'Temporary Books outage', code: 'SERVICE_UNAVAILABLE' };
      return {
        ok: false,
        status: 503,
        json: async () => errBody,
        text: async () => JSON.stringify(errBody),
      };
    }
    nextEventId += 1;
    nextJournalId += 1;
    const okBody = {
      eventId: nextEventId,
      journalEntryId: nextJournalId,
    };
    return {
      ok: true,
      status: 201,
      json: async () => okBody,
      text: async () => JSON.stringify(okBody),
    };
  };

  let state = {
    authenticated,
    permissions,
    capabilities,
    ledgerId,
    serverStockGuid,
    tenantErpGuid,
  };

  const stockApp = express();
  stockApp.use(express.json());
  const stockRouter = createStockApp({
    express,
    dataDir: '/tmp/entry-stock-dispatch-authority-test',
    resolveSystemSlug: () => 'default',
    resolveSourceEntryDb: () => null,
    resolveAudit: () => ({ record() {} }),
    requireAuth: (req, res, next) => {
      if (!state.authenticated) {
        return res.status(401).json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' });
      }
      req.user = {
        id: 7,
        username: 'stock.releaser',
        permissions: state.permissions,
        capabilities: state.capabilities,
      };
      req.identityContext = state.tenantErpGuid ? { tenantErpGuid: state.tenantErpGuid } : {};
      req.ctx = {
        system: {
          modules: state.serverStockGuid
            ? [{ moduleType: 'stock', moduleGuid: state.serverStockGuid }]
            : [],
        },
      };
      return next();
    },
    requirePermission: () => (_req, _res, next) => next(),
    requireSubrole: createRequireSubroleMiddleware((req) =>
      resolveActorCapabilities({
        customCapabilities: req.user?.capabilities || [],
        activeDuty: 'operational',
      })
    ),
    requireAppAccess: () => (_req, _res, next) => next(),
    getLedgerId: () => state.ledgerId,
    ...(useResolveModuleGuid ? { resolveModuleGuid: () => state.serverStockGuid } : {}),
    fetchImpl,
    inMemory: true,
    outboxRetryPolicy: { nextRetryAt: () => new Date(0).toISOString() },
  });
  stockApp.use(stockRouter);
  stockApp.use((error, _req, res, _next) => {
    res.status(error.status || 500).json({
      error: error.message,
      code: error.code || 'INTERNAL_ERROR',
    });
  });

  const server = stockApp.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  return {
    baseUrl,
    outboundCalls,
    setState(patch) {
      state = { ...state, ...patch };
    },
    async close() {
      stockRouter.closeAll();
      await new Promise((resolve) => server.close(resolve));
      if (originalBooksUrl === undefined) delete process.env.ENTRY_BOOKS_BASE_URL;
      else process.env.ENTRY_BOOKS_BASE_URL = originalBooksUrl;
    },
  };
}

test('#1106 AC-01.1: Stock dispatch routes reject unauthenticated, missing stock:outbox:releaser, and invalid ledger scope', async (t) => {
  const harness = await createStockHarness();
  t.after(() => harness.close());

  for (const route of DISPATCH_ROUTES) {
    // 1. Unauthenticated -> 401
    harness.setState({ authenticated: false, capabilities: [], ledgerId: 1 });
    const unauth = await fetch(`${harness.baseUrl}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(unauth.status, 401, `${route} must reject unauthenticated caller with 401`);

    // 2. Authenticated without stock:outbox:releaser -> 403
    harness.setState({
      authenticated: true,
      capabilities: ['stock:outbox:read', 'stock:movement:void'],
      ledgerId: 1,
    });
    const forbiddenRole = await fetch(`${harness.baseUrl}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(forbiddenRole.status, 403, `${route} must reject caller lacking stock:outbox:releaser with 403`);
    assert.equal((await forbiddenRole.json()).code, 'MISSING_SUBROLE');

    // 3. Authenticated releaser without valid ledgerId -> 403 STOCK_LEDGER_CONTEXT_REQUIRED
    harness.setState({
      authenticated: true,
      capabilities: ['stock:outbox:release'],
      ledgerId: null,
    });
    const missingLedger = await fetch(`${harness.baseUrl}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const missingLedgerBody = await missingLedger.json();
    assert.equal(missingLedger.status, 403, `${route} must reject missing ledger scope with 403`);
    assert.equal(missingLedgerBody.code, 'STOCK_LEDGER_CONTEXT_REQUIRED');
  }

  assert.equal(harness.outboundCalls.length, 0, 'No Books outbox deliveries may occur for rejected requests');
});

test('#1106 AC-01.2: Stock dispatch routes reject spoofed X-Module-Guid header and body.moduleGuid fail-closed', async (t) => {
  const harness = await createStockHarness({
    authenticated: true,
    capabilities: ['stock:outbox:release'],
    ledgerId: 1,
    serverStockGuid: AUTHORITATIVE_STOCK_GUID,
  });
  t.after(() => harness.close());

  for (const route of DISPATCH_ROUTES) {
    // 1. Mismatched X-Module-Guid header -> 403 STOCK_MODULE_GUID_SPOOFING_REJECTED
    const spoofedHeader = await fetch(`${harness.baseUrl}${route}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Module-Guid': SPOOFED_GUID,
      },
      body: JSON.stringify({}),
    });
    const spoofedHeaderBody = await spoofedHeader.json();
    assert.equal(spoofedHeader.status, 403, `${route} must reject mismatched X-Module-Guid header`);
    assert.equal(spoofedHeaderBody.code, 'STOCK_MODULE_GUID_SPOOFING_REJECTED');

    // 2. Mismatched body.moduleGuid -> 403 STOCK_MODULE_GUID_SPOOFING_REJECTED
    const spoofedBody = await fetch(`${harness.baseUrl}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ moduleGuid: SPOOFED_GUID }),
    });
    const spoofedBodyJson = await spoofedBody.json();
    assert.equal(spoofedBody.status, 403, `${route} must reject mismatched body.moduleGuid`);
    assert.equal(spoofedBodyJson.code, 'STOCK_MODULE_GUID_SPOOFING_REJECTED');
  }

  // 3. Caller-supplied GUID when server has no configured module GUID -> 403 STOCK_MODULE_GUID_SPOOFING_REJECTED
  harness.setState({ serverStockGuid: null, tenantErpGuid: null });
  for (const route of DISPATCH_ROUTES) {
    const unconfigured = await fetch(`${harness.baseUrl}${route}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Module-Guid': SPOOFED_GUID,
      },
      body: JSON.stringify({}),
    });
    const unconfiguredBody = await unconfigured.json();
    assert.equal(unconfigured.status, 403, `${route} must reject caller GUID when server has no configured GUID`);
    assert.equal(unconfiguredBody.code, 'STOCK_MODULE_GUID_SPOOFING_REJECTED');
  }

  assert.equal(harness.outboundCalls.length, 0, 'No Books outbox deliveries may occur when GUID spoofing is detected');
});

test('#1106 AC-02.1: Authorized releaser dispatches with server-owned Stock moduleGuid, valid HMAC, and v2 security envelope', async (t) => {
  const harness = await createStockHarness({
    authenticated: true,
    permissions: ['journal.create'],
    capabilities: ['stock:outbox:release', 'stock:item:manage', 'stock:movement:create'],
    ledgerId: 1,
    serverStockGuid: AUTHORITATIVE_STOCK_GUID,
    useResolveModuleGuid: true,
    failNextDeliveries: 1,
  });
  t.after(() => harness.close());

  // Create an inventory item and record a purchase; initial delivery returns 503 so the event stays retryable for explicit dispatch.
  const createItemRes = await fetch(`${harness.baseUrl}/items`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'stock-auth-1106-item-1',
    },
    body: JSON.stringify({
      sku: 'SKU-AUTH-1106',
      name: 'Authority Test Widget',
      costingMethod: 'fifo',
      inventoryAccountId: 11,
      cogsAccountId: 12,
      shrinkageAccountId: 12,
    }),
  });
  assert.equal(createItemRes.status, 201);
  const { item } = await createItemRes.json();

  const purchaseRes = await fetch(`${harness.baseUrl}/items/${item.id}/purchase`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'stock-auth-1106-purchase-1',
    },
    body: JSON.stringify({
      quantity: 3,
      unitCostCents: 1000,
      movementDate: '2027-01-01',
      offsetAccountId: 13,
    }),
  });
  assert.equal(purchaseRes.status, 202, 'Initial purchase with 503 Books outage should return 202 pending');

  // Switch to pure stock:outbox:releaser with zero Books permissions and dispatch explicitly
  harness.setState({ permissions: [], capabilities: ['stock:outbox:release'] });
  const dispatchRes = await fetch(`${harness.baseUrl}/inventory-outbox/dispatch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(dispatchRes.status, 200);
  const dispatchBody = await dispatchRes.json();
  assert.equal(dispatchBody.posted, 1, 'Explicit releaser dispatch must post the pending Stock event');
  assert.equal(harness.outboundCalls.length, 2, 'Expected initial failed attempt + explicit releaser dispatch');

  const delivery = harness.outboundCalls[1];
  assert.equal(delivery.headers['x-module-guid'], AUTHORITATIVE_STOCK_GUID);
  assert.equal(delivery.body.sourceModuleGuid, AUTHORITATIVE_STOCK_GUID);
  assert.equal(delivery.body.sourceSystem, 'entry.stock');

  // Verify X-Entry-Module-Auth HMAC binds the authoritative server Stock GUID
  const hmacValid = verifyModuleDispatchHeader(delivery.headers['x-entry-module-auth'], {
    moduleKey: 'entry.stock',
    moduleGuid: AUTHORITATIVE_STOCK_GUID,
    idempotencyKey: delivery.headers['idempotency-key'],
  });
  assert.equal(hmacValid, true, 'Expected valid HMAC for server Stock GUID');

  // Verify v2 X-Entry-Security-Envelope is attached and valid (#1104)
  const envelopeHeader = delivery.headers[CROSS_MODULE_ENVELOPE_HEADER.toLowerCase()];
  assert.ok(envelopeHeader, 'v2 X-Entry-Security-Envelope header must be attached');
  const envelopeCheck = verifyCrossModuleEnvelope(envelopeHeader, {
    expectedProducerModule: 'entry.stock',
    expectedRecipientModule: 'entry.books',
    expectedCapability: 'books:ledger_events:post',
    expectedLedgerId: 1,
    expectedIdempotencyKey: delivery.headers['idempotency-key'],
  });
  assert.equal(envelopeCheck.valid, true, `Expected valid v2 security envelope: ${envelopeCheck.reason}`);
  assert.equal(envelopeCheck.envelope.producerGuid, AUTHORITATIVE_STOCK_GUID);

  // Explicit dispatch on both routes succeeds when caller omits X-Module-Guid or supplies matching case-insensitive GUID
  for (const route of DISPATCH_ROUTES) {
    const okNoHeader = await fetch(`${harness.baseUrl}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(okNoHeader.status, 200, `${route} must succeed for authorized releaser without caller GUID`);

    const okMatchingHeader = await fetch(`${harness.baseUrl}${route}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Module-Guid': AUTHORITATIVE_STOCK_GUID.toUpperCase(),
      },
      body: JSON.stringify({ moduleGuid: AUTHORITATIVE_STOCK_GUID.toUpperCase() }),
    });
    assert.equal(okMatchingHeader.status, 200, `${route} must accept matching server GUID (case-insensitive)`);
  }
});
