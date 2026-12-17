import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createCatalog } from '../src/models/catalog/catalog.js';
import { createApp } from '../src/app.js';
import { SESSION_COOKIE_NAME } from '../src/models/auth/auth.js';

async function startServer(app) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

async function closeServer(server) {
  await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
}

function addTrace(tracing, tenantSlug, requestId) {
  const req = { requestId, headers: {}, method: 'GET', path: '/test/trace' };
  const res = new EventEmitter();
  res.setHeader = () => {};
  tracing.middleware(req, res, () => {
    tracing.setContext({ tenantSlug, databaseId: `tenant:${tenantSlug}`, module: 'entry.books' });
    tracing.record('test.trace.created');
  });
  res.emit('finish');
  return res;
}

async function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-auth-'));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  const adminPassword = 'Catalog-Admin-2026!';
  catalog.createCatalogAdmin({ username: 'catalog_admin', password: adminPassword });

  const tenantA = catalog.createSystem({
    name: 'Trace Tenant A',
    currency: 'AUD',
    provisionModulesNow: false,
  });
  const tenantB = catalog.createSystem({
    name: 'Trace Tenant B',
    currency: 'AUD',
    provisionModulesNow: false,
  });

  const tenantBContext = catalog.getSystemContext(tenantB.slug);
  tenantBContext.auth.createUser({
    username: 'tenant_auditor',
    password: 'Tenant-Auditor-2026!',
    role: 'auditor',
  });
  const tenantLogin = tenantBContext.auth.login({
    username: 'tenant_auditor',
    password: 'Tenant-Auditor-2026!',
  });
  const catalogLogin = catalog.loginCatalogAdmin({
    username: 'catalog_admin',
    password: adminPassword,
  });

  const app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
  const { server, baseUrl } = await startServer(app);
  t.after(async () => {
    await closeServer(server);
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const traceRes = addTrace(app.locals.requestTracing, tenantA.slug, 'req-cross-tenant');
  const traceId = traceRes.getHeader?.('X-Trace-Id') || app.locals.requestTracing.search({ tenantSlug: tenantA.slug })[0]?.traceId;
  assert.ok(traceId, 'fixture should create a trace for tenant A');

  const cookie = (token, mode) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(`${mode}.${token}`)}`;
  return {
    baseUrl,
    traceId,
    tenantASlug: tenantA.slug,
    catalogCookie: cookie(catalogLogin.token, 'catalog'),
    tenantCookie: cookie(tenantLogin.token, `sys.${tenantB.slug}`),
  };
}

test('catalog administrator can search traces across tenants and retrieve another tenant trace', async (t) => {
  const f = await fixture(t);
  const headers = { Cookie: f.catalogCookie };
  const search = await fetch(`${f.baseUrl}/api/v1/erp/diagnostics/traces`, { headers });
  assert.equal(search.status, 200);
  const searchBody = await search.json();
  assert.ok(searchBody.traces.some((trace) => trace.traceId === f.traceId));

  const detail = await fetch(`${f.baseUrl}/api/v1/erp/diagnostics/traces/${f.traceId}`, { headers });
  assert.equal(detail.status, 200);
  const detailBody = await detail.json();
  assert.equal(detailBody.trace.traceId, f.traceId);
  assert.equal(detailBody.trace.context.tenantSlug, f.tenantASlug);
});

test('tenant user cannot search or retrieve another tenant trace by ID', async (t) => {
  const f = await fixture(t);
  const headers = { Cookie: f.tenantCookie };
  const search = await fetch(`${f.baseUrl}/api/v1/erp/diagnostics/traces`, { headers });
  assert.equal(search.status, 200);
  const searchBody = await search.json();
  assert.equal(searchBody.traces.some((trace) => trace.traceId === f.traceId), false);

  const detail = await fetch(`${f.baseUrl}/api/v1/erp/diagnostics/traces/${f.traceId}`, { headers });
  assert.equal(detail.status, 404);
  const detailBody = await detail.json();
  assert.equal(detailBody.code, 'TRACE_NOT_FOUND');
});

test('unauthenticated requests cannot search or retrieve traces', async (t) => {
  const f = await fixture(t);
  const search = await fetch(`${f.baseUrl}/api/v1/erp/diagnostics/traces`);
  assert.equal(search.status, 401);

  const detail = await fetch(`${f.baseUrl}/api/v1/erp/diagnostics/traces/${f.traceId}`);
  assert.equal(detail.status, 401);
});
