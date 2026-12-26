import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { EventEmitter } from 'node:events';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';
import { SESSION_COOKIE_NAME } from '../../../src/models/auth/auth.js';

async function startServer(app) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

async function closeServer(server) {
  await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
}

function addTrace(tracing, tenantSlug, requestId, upstreamTraceId = null) {
  const req = { requestId, headers: upstreamTraceId ? { 'x-trace-id': upstreamTraceId } : {}, method: 'GET', path: '/test/trace' };
  const res = new EventEmitter();
  res.headers = {};
  res.setHeader = (key, value) => { res.headers[key] = value; };
  tracing.middleware(req, res, () => {
    tracing.setContext({ tenantSlug, databaseId: `tenant:${tenantSlug}`, module: 'entry.books' });
    tracing.record('test.trace.created');
  });
  res.emit('finish');
  return res.headers['X-Trace-Id'];
}

async function fixture() {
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
  const tenantBAdmin = tenantBContext.auth.createUser({
    username: 'tenant_b_admin',
    password: 'Tenant-B-Admin-2026!',
    role: 'admin',
  });
  const tenantBAdminLogin = tenantBContext.auth.login({
    username: 'tenant_b_admin',
    password: 'Tenant-B-Admin-2026!',
  });
  const tenantBServiceToken = tenantBContext.auth.createServiceToken(
    { name: 'ERP identity diagnostics token', permissions: ['audit.view'] },
    tenantBAdmin,
    tenantB.slug
  );
  tenantBContext.auth.createUser({
    username: 'tenant_auditor',
    password: 'Tenant-Auditor-2026!',
    role: 'auditor',
  });
  const tenantLogin = tenantBContext.auth.login({
    username: 'tenant_auditor',
    password: 'Tenant-Auditor-2026!',
  });
  tenantBContext.auth.createUser({
    username: 'tenant_viewer',
    password: 'Tenant-Viewer-2026!',
    role: 'viewer',
  });
  const viewerLogin = tenantBContext.auth.login({
    username: 'tenant_viewer',
    password: 'Tenant-Viewer-2026!',
  });
  const catalogLogin = catalog.loginCatalogAdmin({
    username: 'catalog_admin',
    password: adminPassword,
  });

  const tenantBIdentity = catalog.getSystemById(tenantB.id);
  assert.equal(tenantBIdentity.slug, tenantB.slug);
  const tenantBErpPath = path.join(dataDir, tenantBIdentity.erpDbFilename || `erps/${tenantBIdentity.erpGuid}/erp.db`);
  assert.equal(fs.existsSync(tenantBErpPath), true, 'the test must tamper the ERP file registered to tenant B');
  const app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
  const { server, baseUrl } = await startServer(app);
  const cleanup = async () => {
    await closeServer(server);
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  };

  const traceId = addTrace(app.locals.requestTracing, tenantA.slug, 'req-cross-tenant');
  addTrace(app.locals.requestTracing, tenantA.slug, 'req-downstream', traceId);
  assert.ok(traceId, 'fixture should create a trace for tenant A');

  const cookie = (token, mode) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(`${mode}.${token}`)}`;
  return {
    baseUrl,
    traceId,
    dataDir,
    catalog,
    tenantASlug: tenantA.slug,
    tenantBId: tenantB.id,
    tenantBSlug: tenantB.slug,
    tenantBExpectedGuid: tenantBIdentity.erpGuid,
    tenantBErpPath,
    tenantBAdminCookie: cookie(tenantBAdminLogin.token, `sys.${tenantB.slug}`),
    tenantBServiceToken: tenantBServiceToken.token,
    catalogCookie: cookie(catalogLogin.token, 'catalog'),
    tenantCookie: cookie(tenantLogin.token, `sys.${tenantB.slug}`),
    viewerCookie: cookie(viewerLogin.token, `sys.${tenantB.slug}`),
    cleanup,
  };
}

let sharedFixture;

before(async () => {
  sharedFixture = await fixture();
});

after(async () => {
  if (sharedFixture) await sharedFixture.cleanup();
});

test('catalog administrator can search traces across tenants and retrieve another tenant trace', async () => {
  const f = sharedFixture;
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

test('tenant user cannot search or retrieve another tenant trace by ID', async () => {
  const f = sharedFixture;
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

test('unauthenticated requests cannot search or retrieve traces', async () => {
  const f = sharedFixture;
  const search = await fetch(`${f.baseUrl}/api/v1/erp/diagnostics/traces`);
  assert.equal(search.status, 401);

  const detail = await fetch(`${f.baseUrl}/api/v1/erp/diagnostics/traces/${f.traceId}`);
  assert.equal(detail.status, 401);
});

test('catalog administrator can export a sanitised trace bundle', async () => {
  const f = sharedFixture;
  const response = await fetch(`${f.baseUrl}/api/v1/erp/diagnostics/traces/${f.traceId.toUpperCase()}/export`, {
    headers: { Cookie: f.catalogCookie },
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /application\/json/i);
  assert.match(response.headers.get('content-disposition') || '', /attachment; filename="entry-trace-/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const bundle = await response.json();
  assert.equal(bundle.format, 'entry.request-trace-bundle');
  assert.equal(bundle.formatVersion, 1);
  assert.equal(bundle.trace.traceId, f.traceId);
  assert.equal(bundle.relatedTraces.length, 1);
  assert.equal(bundle.relatedTraces[0].events[0].upstreamTraceId, f.traceId);
});

test('tenant user cannot export another tenant trace', async () => {
  const f = sharedFixture;
  const response = await fetch(`${f.baseUrl}/api/v1/erp/diagnostics/traces/${f.traceId}/export`, {
    headers: { Cookie: f.tenantCookie },
  });
  assert.equal(response.status, 404);
  assert.equal((await response.json()).code, 'TRACE_NOT_FOUND');
});

test('unauthenticated users cannot export traces', async () => {
  const f = sharedFixture;
  const response = await fetch(`${f.baseUrl}/api/v1/erp/diagnostics/traces/${f.traceId}/export`);
  assert.equal(response.status, 401);
});


test('trace detail lookup normalises uppercase hexadecimal IDs', async () => {
  const f = sharedFixture;
  const response = await fetch(`${f.baseUrl}/api/v1/erp/diagnostics/traces/${f.traceId.toUpperCase()}`, {
    headers: { Cookie: f.catalogCookie },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.trace.traceId, f.traceId);
});


test('authenticated tenant users without audit.view cannot export trace bundles', async () => {
  const f = sharedFixture;
  const response = await fetch(`${f.baseUrl}/api/v1/erp/diagnostics/traces/${f.traceId}/export`, {
    headers: { Cookie: f.viewerCookie },
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, 'DIAGNOSTICS_FORBIDDEN');
});


test('ERP identity failures remain explicit through tenant session and service-token authentication without GUID disclosure', async () => {
  const f = sharedFixture;
  f.catalog.closeSystemContext(f.tenantBSlug);
  const conflictingGuid = '22222222-2222-4222-8222-222222222222';
  assert.notEqual(conflictingGuid, f.tenantBExpectedGuid);
  const beforeTamper = new DatabaseSync(f.tenantBErpPath, { readOnly: true });
  try {
    assert.equal(
      beforeTamper.prepare('SELECT erp_guid FROM erp_metadata WHERE id = 1').get()?.erp_guid,
      f.tenantBExpectedGuid,
      'the selected ERP file must initially belong to tenant B'
    );
  } finally {
    beforeTamper.close();
  }
  const tamper = new DatabaseSync(f.tenantBErpPath);
  try {
    tamper.prepare('UPDATE erp_metadata SET erp_guid = ? WHERE id = 1').run(conflictingGuid);
  } finally {
    tamper.close();
  }
  const tamperedBytes = fs.readFileSync(f.tenantBErpPath);
  const capturedLogs = [];
  const originalLog = console.log;
  const originalError = console.error;
  const results = [];
  console.log = (...args) => capturedLogs.push(args.join(' '));
  console.error = (...args) => capturedLogs.push(args.join(' '));
  try {
    for (const url of [
      `${f.baseUrl}/api/v1/auth/systems`,
    ]) {
      const response = await fetch(url);
      const responseText = await response.text();
      let payload;
      try {
        payload = JSON.parse(responseText);
      } catch {
        throw new Error(`Expected a JSON identity error from ${url}; received HTTP ${response.status} with body: ${responseText.slice(0, 160)}`);
      }
      assert.equal(response.status, 409,
        'system discovery/logo controllers must not turn an ERP identity failure into a successful empty-logo fallback');
      assert.equal(payload.code, 'ERP_IDENTITY_MISMATCH');
      assert.equal(JSON.stringify(payload).includes(conflictingGuid), false);
      assert.match(payload.requestId, /^req_[a-f0-9]+$/);
      assert.match(payload.traceId, /^[a-f0-9]{32}$/);
      results.push({ requestId: payload.requestId, traceId: payload.traceId });
    }
    for (const attempt of [
      { mode: 'tenant-cookie', headers: { Cookie: f.tenantBAdminCookie } },
      { mode: 'service-token', headers: { Authorization: `Bearer ${f.tenantBServiceToken}` } },
    ]) {
      const response = await fetch(`${f.baseUrl}/api/v1/erp/diagnostics/traces`, { headers: attempt.headers });
      const payload = await response.json();
      assert.equal(response.status, 409, `${attempt.mode} must preserve the ERP identity rejection`);
      assert.equal(payload.code, 'ERP_IDENTITY_MISMATCH');
      assert.match(payload.requestId, /^req_[a-f0-9]+$/);
      assert.match(payload.traceId, /^[a-f0-9]{32}$/);
      assert.equal(payload.error.includes(conflictingGuid), false);
      assert.equal(JSON.stringify(payload).includes(conflictingGuid), false);
      assert.equal(payload.details, undefined);
      assert.deepEqual(fs.readFileSync(f.tenantBErpPath), tamperedBytes,
        'identity failure must not mutate the conflicting ERP database');
      results.push({ requestId: payload.requestId, traceId: payload.traceId });
    }
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }

  assert.equal(JSON.stringify(capturedLogs).includes(conflictingGuid), false,
    'application logs must not contain the conflicting tenant GUID');

  for (const result of results) {
    const traceResponse = await fetch(
      `${f.baseUrl}/api/v1/erp/diagnostics/traces/${result.traceId}`,
      { headers: { Cookie: f.catalogCookie } }
    );
    assert.equal(traceResponse.status, 200);
    const tracePayload = await traceResponse.json();
    const trace = tracePayload.trace;
    assert.equal(trace.requestId, result.requestId);
    assert.equal(trace.context.tenantSlug, f.tenantBSlug);
    assert.equal(trace.context.databaseId, String(f.tenantBId));
    assert.equal(trace.context.module, 'entry.erp');
    const rejection = trace.events.find((event) => event.event === 'erp.identity.open.rejected');
    assert.ok(rejection, 'operator trace must include an explicit identity rejection event');
    assert.equal(rejection.database, 'erp');
    assert.equal(rejection.code, 'ERP_IDENTITY_MISMATCH');
    assert.equal(JSON.stringify(trace).includes(conflictingGuid), false);
  }

  // A failed lazy attachment must not leave a poisoned cached context or open
  // handle that prevents a later, correctly identified open.
  const repair = new DatabaseSync(f.tenantBErpPath);
  try {
    repair.prepare('UPDATE erp_metadata SET erp_guid = ? WHERE id = 1')
      .run(f.tenantBExpectedGuid);
  } finally {
    repair.close();
  }
  const recovered = await fetch(`${f.baseUrl}/api/v1/auth/me`, {
    headers: { Cookie: f.tenantBAdminCookie },
  });
  assert.equal(recovered.status, 200);
  assert.equal((await recovered.json()).authenticated, true);
});
