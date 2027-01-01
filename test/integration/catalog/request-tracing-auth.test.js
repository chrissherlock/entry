import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { EventEmitter } from 'node:events';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';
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
  const catalog = createCatalog(dataDir, { skipAutoSeed: true, withCoreCurrencyProvisioner: true });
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
  const tenantBIntegration = tenantBContext.integrationIdentities.createIntegration(
    {
      name: 'ERP tenant identity test integration',
      slug: 'erp-tenant-identity-test',
      capabilityTier: 'read',
      permissions: ['audit.view'],
      reason: 'Exercise Catalog-bound integration request identity.',
    },
    tenantBAdmin,
    tenantB.slug
  );
  // Give the credential row a deliberately distinct ID so token-ID substitution is observable.
  const originalCredentialId = tenantBIntegration.credential.id;
  const distinctCredentialId = originalCredentialId + 1000;
  tenantBContext.db.prepare('UPDATE api_tokens SET id = ? WHERE id = ?')
    .run(distinctCredentialId, originalCredentialId);
  tenantBIntegration.credential.id = distinctCredentialId;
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
    tenantBContext,
    tenantASlug: tenantA.slug,
    tenantBId: tenantB.id,
    tenantBSlug: tenantB.slug,
    tenantBExpectedGuid: tenantBIdentity.erpGuid,
    tenantBHumanUserId: tenantLogin.user.id,
    tenantBAdminUserId: tenantBAdmin.id,
    tenantBErpPath,
    tenantBIntegrationId: tenantBIntegration.integration.id,
    tenantBIntegrationCredentialId: tenantBIntegration.credential.id,
    tenantBIntegrationToken: tenantBIntegration.token,
    tenantBAdminCookie: cookie(tenantBAdminLogin.token, `sys.${tenantB.slug}`),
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

test('Catalog tenant GUID is bound from the trusted Catalog system for human and integration requests', async () => {
  const f = sharedFixture;
  const spoofedQuery = [
    'userId=999999',
    'principalId=caller-principal',
    'username=caller-user',
    'email=caller%40example.invalid',
    'displayName=Caller%20Display',
    'slug=tenant-a',
    'systemSlug=tenant-a',
    'tokenName=caller-token',
    'credentialId=777777',
    'integrationId=888888',
    'actorId=caller-actor',
    'externalActor=caller-external-actor',
  ].join('&');
  const cases = [
    { name: 'human session', headers: { Cookie: f.tenantCookie } },
    {
      name: 'integration bearer',
      headers: {
        Authorization: `Bearer ${f.tenantBIntegrationToken}`,
        'X-External-Actor': 'caller-external-actor',
      },
    },
  ];
  for (const item of cases) {
    const response = await fetch(`${f.baseUrl}/api/v1/identity/context?${spoofedQuery}`, {
      headers: {
        ...item.headers,
        'X-ERP-Id': '11111111-1111-4111-8111-111111111111',
        'X-Tenant-ERP-Guid': '33333333-3333-4333-8333-333333333333',
        'X-User-Id': '999999',
        'X-Principal-Id': 'caller-principal',
        'X-Username': 'caller-user',
        'X-Email': 'caller@example.invalid',
        'X-Display-Name': 'Caller Display',
        'X-Tenant-Slug': 'tenant-a',
        'X-System-Slug': 'tenant-a',
        'X-Token-Name': 'caller-token',
        'X-Credential-Id': '777777',
        'X-Integration-Id': '888888',
        'X-Actor-Id': 'caller-actor',
      },
    });
    assert.equal(response.status, 200, item.name);
    const payload = await response.json();
    assert.deepEqual(Object.keys(payload.identityContext).sort(), [
      'principalId',
      'principalType',
      'tenantErpGuid',
    ], item.name);
    assert.equal(payload.identityContext.tenantErpGuid, f.tenantBExpectedGuid, item.name);
    assert.equal(payload.context.erpGuid, f.tenantBExpectedGuid, item.name);
    const tokenParts = String(payload.contextToken || '').split('.');
    assert.equal(tokenParts.length, 3, item.name);
    assert.equal(tokenParts[0], 'erp2', item.name);
    const tokenClaims = JSON.parse(Buffer.from(tokenParts[1], 'base64url').toString('utf8'));
    assert.equal(tokenClaims.tenantErpGuid, f.tenantBExpectedGuid, item.name);
    assert.equal(tokenClaims.principalType, payload.identityContext.principalType, item.name);
    assert.equal(tokenClaims.principalId, payload.identityContext.principalId, item.name);
    if (item.name === 'human session') {
      assert.equal(payload.identityContext.principalType, 'human');
      assert.equal(payload.identityContext.principalId, String(f.tenantBHumanUserId));
    } else {
      assert.equal(payload.identityContext.principalType, 'integration');
      assert.equal(payload.identityContext.principalId, String(f.tenantBIntegrationId));
      assert.notEqual(payload.identityContext.principalId, String(f.tenantBIntegrationCredentialId));
    }
    assert.notEqual(payload.identityContext.tenantErpGuid, '11111111-1111-4111-8111-111111111111');
    assert.notEqual(payload.identityContext.tenantErpGuid, '33333333-3333-4333-8333-333333333333');
    assert.equal(payload.identityContext.externalActor, undefined, item.name);
    assert.equal(payload.context.externalActor, undefined, item.name);
  }
});

test('integration principal remains stable across credential rotation and disabled integrations fail closed', async () => {
  const f = sharedFixture;
  const initial = f.tenantBContext.auth.authenticateServiceToken(f.tenantBIntegrationToken);
  assert.equal(initial.principalType, 'integration');
  assert.equal(initial.integrationId, f.tenantBIntegrationId);
  assert.equal(initial.tokenId, f.tenantBIntegrationCredentialId);

  const rotateResponse = await fetch(
    `${f.baseUrl}/api/v1/integrations/${f.tenantBIntegrationId}/rotate`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: f.tenantBAdminCookie,
      },
      body: JSON.stringify({
        revokePrevious: true,
        reason: 'Verify stable principal identity across credential rotation',
      }),
    }
  );
  assert.equal(rotateResponse.status, 201);
  const rotated = await rotateResponse.json();
  assert.notEqual(rotated.token, f.tenantBIntegrationToken);

  const rotatedAuth = f.tenantBContext.auth.authenticateServiceToken(rotated.token);
  assert.equal(rotatedAuth.principalType, 'integration');
  assert.equal(rotatedAuth.integrationId, f.tenantBIntegrationId);
  assert.notEqual(rotatedAuth.tokenId, initial.tokenId);

  const oldCredential = await fetch(`${f.baseUrl}/api/v1/identity/context`, {
    headers: { Authorization: `Bearer ${f.tenantBIntegrationToken}` },
  });
  assert.equal(oldCredential.status, 401);

  const rotatedContext = await fetch(`${f.baseUrl}/api/v1/identity/context`, {
    headers: { Authorization: `Bearer ${rotated.token}` },
  });
  assert.equal(rotatedContext.status, 200);
  const rotatedPayload = await rotatedContext.json();
  assert.deepEqual(rotatedPayload.identityContext, {
    tenantErpGuid: f.tenantBExpectedGuid,
    principalType: 'integration',
    principalId: String(f.tenantBIntegrationId),
  }, 'credential rotation must preserve the exact canonical tenant and integration principal envelope');

  const revokeResponse = await fetch(
    `${f.baseUrl}/api/v1/integrations/${f.tenantBIntegrationId}/revoke`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: f.tenantBAdminCookie,
      },
      body: JSON.stringify({ reason: 'Verify disabled integration principal rejection' }),
    }
  );
  assert.equal(revokeResponse.status, 200);
  const disabledCredential = await fetch(`${f.baseUrl}/api/v1/identity/context`, {
    headers: { Authorization: `Bearer ${rotated.token}` },
  });
  assert.equal(disabledCredential.status, 401);
});

test('missing and cross-tenant integration records cannot establish an integration principal', async () => {
  const f = sharedFixture;
  const createResponse = await fetch(`${f.baseUrl}/api/v1/integrations`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
      Cookie: f.tenantBAdminCookie,
    },
    body: JSON.stringify({
      name: 'Tenant-local integration boundary fixture',
      slug: 'tenant-local-integration-boundary-fixture',
      capabilityTier: 'read',
      permissions: ['audit.view'],
      reason: 'Verify integration principal tenant-local lookup and missing-record rejection',
    }),
  });
  assert.equal(createResponse.status, 201);
  const created = await createResponse.json();

  const tenantBAuth = f.tenantBContext.auth.authenticateServiceToken(created.token);
  assert.equal(tenantBAuth.principalType, 'integration');
  assert.equal(tenantBAuth.integrationId, created.integration.id);

  const tenantAContext = f.catalog.getSystemContext(f.tenantASlug);
  assert.equal(tenantAContext.auth.authenticateServiceToken(created.token), null);

  const db = f.tenantBContext.db;
  try {
    db.exec('PRAGMA foreign_keys = OFF');
    db.prepare('DELETE FROM integrations WHERE id = ?').run(created.integration.id);
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }

  const orphanedCredential = await fetch(`${f.baseUrl}/api/v1/identity/context`, {
    headers: { Authorization: `Bearer ${created.token}` },
  });
  assert.equal(orphanedCredential.status, 401);
});

test('generic service tokens cannot obtain Core membership from token IDs, names or owner metadata', async () => {
  const f = sharedFixture;
  const candidates = [
    { name: 'Core Owner Service Token A', ownerEntity: 'owner-record-a' },
    { name: 'Core Owner Service Token B', ownerEntity: 'owner-record-b' },
  ];
  const tokenRecords = [];

  for (const candidate of candidates) {
    const createResponse = await fetch(`${f.baseUrl}/api/v1/tokens`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: f.tenantBAdminCookie,
      },
      body: JSON.stringify({
        ...candidate,
        permissions: ['audit.view'],
        reason: 'Verify generic service tokens cannot join Entry.Core',
      }),
    });
    assert.equal(createResponse.status, 201);
    const created = await createResponse.json();
    tokenRecords.push(created.record);

    const authenticated = f.tenantBContext.auth.authenticateServiceToken(created.token);
    assert.equal(authenticated.principalType, 'service_token');
    assert.equal(authenticated.isServiceToken, true);
    assert.equal(authenticated.isIntegration, false);
    assert.equal(authenticated.integrationId, null);
    assert.equal(authenticated.tokenId, created.record.id);
    assert.equal(authenticated.ownerEntity, null);

    const identityResponse = await fetch(`${f.baseUrl}/api/v1/identity/context`, {
      headers: { Authorization: `Bearer ${created.token}` },
    });
    assert.equal(identityResponse.status, 403);
    const identityPayload = await identityResponse.json();
    assert.equal(identityPayload.code, 'TYPED_PRINCIPAL_REQUIRED');

    const coreResponse = await fetch(`${f.baseUrl}/api/v1/core/context/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${created.token}`,
      },
      body: JSON.stringify({
        book_id: 'book_generic_service_token',
        actor_id: candidate.ownerEntity,
        action_scope: 'LOAN_ADJUSTMENT',
      }),
    });
    assert.equal(coreResponse.status, 403);
    const corePayload = await coreResponse.json();
    assert.equal(corePayload.code, 'CORE_PRINCIPAL_REQUIRED');
  }

  assert.notEqual(tokenRecords[0].id, tokenRecords[1].id);
});

test('Core actor resolution ignores caller-supplied identity fields in the request body', async () => {
  const f = sharedFixture;
  const bookId = 'book_ac025_body_identity';
  const createBook = await fetch(`${f.baseUrl}/api/v1/core/books`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: f.tenantBAdminCookie,
    },
    body: JSON.stringify({
      book_id: bookId,
      name: 'Caller Identity Boundary',
      profile_mode: 'PERSONAL_BOOK',
    }),
  });
  assert.equal(createBook.status, 201);

  const response = await fetch(`${f.baseUrl}/api/v1/core/context/authorize`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: f.tenantBAdminCookie,
    },
    body: JSON.stringify({
      book_id: bookId,
      action_scope: 'IDENTITY_BOUNDARY_TEST',
      actor_id: 'caller-controlled-actor',
      userId: 999999,
      principalId: 'caller-principal',
      username: 'caller-user',
      email: 'caller@example.invalid',
      displayName: 'Caller Display',
      slug: f.tenantASlug,
      tokenName: 'caller-token',
      credentialId: '777777',
      integrationId: '888888',
      externalActor: 'caller-external-actor',
    }),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.actorId, 'tenant_b_admin');
  assert.notEqual(result.actorId, 'caller-controlled-actor');

  const identityResponse = await fetch(`${f.baseUrl}/api/v1/identity/context`, {
    headers: {
      Cookie: f.tenantBAdminCookie,
      'X-User-Id': '999999',
      'X-Principal-Id': 'caller-principal',
      'X-External-Actor': 'caller-external-actor',
    },
  });
  assert.equal(identityResponse.status, 200);
  const identity = await identityResponse.json();
  assert.deepEqual(identity.identityContext, {
    tenantErpGuid: f.tenantBExpectedGuid,
    principalType: 'human',
    principalId: String(f.tenantBAdminUserId),
  }, 'caller-controlled identity and external-actor headers must not alter the trusted envelope');
});

test('Catalog Admin sessions cannot become tenant ERP or Core principals', async () => {
  const f = sharedFixture;
  const identityResponse = await fetch(
    `${f.baseUrl}/api/v1/identity/context?principalId=caller-principal&userId=999999`,
    {
      headers: {
        Cookie: f.catalogCookie,
        'X-User-Id': '999999',
        'X-Principal-Id': 'caller-principal',
      },
    }
  );
  assert.equal(identityResponse.status, 401);
  const identityError = await identityResponse.json();
  assert.equal(identityError.code, 'CATALOG_ADMIN_NOT_TENANT_PRINCIPAL');

  const coreResponse = await fetch(`${f.baseUrl}/api/v1/core/context/authorize`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: f.catalogCookie,
    },
    body: JSON.stringify({
      book_id: 'book_catalog_admin_spoof',
      actor_id: 'caller-admin-as-tenant',
      principalId: 'caller-principal',
    }),
  });
  assert.equal(coreResponse.status, 401);
  const coreError = await coreResponse.json();
  assert.equal(coreError.code, 'CATALOG_ADMIN_NOT_TENANT_PRINCIPAL');
});

test('human principal comes from the authenticated tenant-local user row, not caller identity claims', async () => {
  const f = sharedFixture;
  const response = await fetch(
    `${f.baseUrl}/api/v1/identity/context?userId=999999&principalId=attacker&username=attacker`,
    {
      headers: {
        Cookie: f.tenantCookie,
        'X-User-Id': '999999',
        'X-Principal-Id': 'attacker',
        'X-Username': 'attacker',
      },
    }
  );
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.identityContext.tenantErpGuid, f.tenantBExpectedGuid);
  assert.equal(payload.identityContext.principalType, 'human');
  assert.equal(payload.identityContext.principalId, String(f.tenantBHumanUserId));
  assert.equal(payload.context.userId, f.tenantBHumanUserId);
});

test('disabled tenant-local users cannot establish a human principal', async () => {
  const f = sharedFixture;
  const disabledUser = f.tenantBContext.auth.createUser({
    username: 'disabled_identity_user',
    password: 'Disabled-Identity-2026!',
    role: 'viewer',
  });
  const login = f.tenantBContext.auth.login({
    username: 'disabled_identity_user',
    password: 'Disabled-Identity-2026!',
  });
  f.tenantBContext.auth.updateUserWithDiff(
    disabledUser.id,
    { isDisabled: true },
    f.tenantBAdminUserId
  );

  const response = await fetch(`${f.baseUrl}/api/v1/identity/context`, {
    headers: { Cookie: `entry_session=${encodeURIComponent(`sys.${f.tenantBSlug}.${login.token}`)}` },
  });
  assert.equal(response.status, 401);
});

test('orphaned sessions for unknown tenant-local users cannot establish a human principal', async () => {
  const f = sharedFixture;
  const unknownUser = f.tenantBContext.auth.createUser({
    username: 'unknown_identity_user',
    password: 'Unknown-Identity-2026!',
    role: 'viewer',
  });
  const login = f.tenantBContext.auth.login({
    username: 'unknown_identity_user',
    password: 'Unknown-Identity-2026!',
  });
  const db = f.tenantBContext.db;
  try {
    db.exec('PRAGMA foreign_keys = OFF');
    db.prepare('DELETE FROM users WHERE id = ?').run(unknownUser.id);
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }

  const response = await fetch(`${f.baseUrl}/api/v1/identity/context`, {
    headers: { Cookie: `entry_session=${encodeURIComponent(`sys.${f.tenantBSlug}.${login.token}`)}` },
  });
  assert.equal(response.status, 401);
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


test('ERP identity failures remain explicit through human and integration authentication without GUID disclosure', async () => {
  async function prepareIdentityMismatch(f) {
    const context = f.catalog.getSystemContext(f.tenantBSlug);
    assert.ok(context.erpStore, 'fixture ERP store must be attached before failure injection');
    context.erpStore.close();
    context.erpStore = null;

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
    return { conflictingGuid, tamperedBytes: fs.readFileSync(f.tenantBErpPath) };
  }

  async function assertSafeFailure(f, response, expected, tamperedBytes, conflictingGuid) {
    const responseText = await response.text();
    let payload;
    try {
      payload = JSON.parse(responseText);
    } catch {
      throw new Error(`Expected a JSON identity error; received HTTP ${response.status} with body: ${responseText.slice(0, 160)}`);
    }
    assert.equal(response.status, 409, expected);
    assert.equal(payload.code, 'ERP_IDENTITY_MISMATCH');
    assert.equal(payload.error.includes(conflictingGuid), false);
    assert.equal(JSON.stringify(payload).includes(conflictingGuid), false);
    assert.equal(payload.details, undefined);
    assert.match(payload.requestId, /^req_[a-f0-9]+$/);
    assert.match(payload.traceId, /^[a-f0-9]{32}$/);
    assert.deepEqual(fs.readFileSync(f.tenantBErpPath), tamperedBytes,
      'identity failure must not mutate the conflicting ERP database');
    return { requestId: payload.requestId, traceId: payload.traceId };
  }

  async function assertOperatorTrace(f, result, conflictingGuid) {
    const traceResponse = await fetch(
      `${f.baseUrl}/api/v1/erp/diagnostics/traces/${result.traceId}`,
      { headers: { Cookie: f.catalogCookie } }
    );
    assert.equal(traceResponse.status, 200);
    const trace = (await traceResponse.json()).trace;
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

  async function proveHandleClosureAndRestoreFixture(f, conflictingGuid) {
    const repair = new DatabaseSync(f.tenantBErpPath);
    try {
      assert.equal(
        repair.prepare('SELECT erp_guid FROM erp_metadata WHERE id = 1').get()?.erp_guid,
        conflictingGuid,
        'the rejected identity must remain present after the failed open'
      );
      repair.exec('BEGIN IMMEDIATE; ROLLBACK;');
      repair.prepare('UPDATE erp_metadata SET erp_guid = ? WHERE id = 1')
        .run(f.tenantBExpectedGuid);
    } finally {
      repair.close();
    }
    assert.throws(
      () => f.catalog.getSystemContext(f.tenantBSlug),
      /system path generation is missing or is not in an allowed lifecycle state/,
      'identity rejection must leave the Catalog path-generation manual-repair fence in force'
    );
  }

  // Each entry point gets an independent temporary Catalog. A failed
  // attachment closes its context, so later checks must not depend on sessions
  // or cache state left behind by another failure path.
  for (const mode of ['tenant-cookie', 'integration-token', 'system-discovery']) {
    const f = await fixture();
    const capturedLogs = [];
    const originalLog = console.log;
    const originalError = console.error;
    try {
      const { conflictingGuid, tamperedBytes } = await prepareIdentityMismatch(f);
      console.log = (...args) => capturedLogs.push(args.join(' '));
      console.error = (...args) => capturedLogs.push(args.join(' '));

      const url = mode === 'system-discovery'
        ? `${f.baseUrl}/api/v1/auth/systems`
        : `${f.baseUrl}/api/v1/erp/diagnostics/traces`;
      const headers = mode === 'tenant-cookie'
        ? { Cookie: f.tenantCookie }
        : mode === 'integration-token'
          ? { Authorization: `Bearer ${f.tenantBIntegrationToken}` }
          : undefined;
      const response = await fetch(url, headers ? { headers } : undefined);
      const result = await assertSafeFailure(
        f,
        response,
        mode === 'system-discovery'
          ? 'system discovery must propagate ERP identity failure instead of returning an empty-logo fallback'
          : `${mode} authentication must preserve the ERP identity rejection`,
        tamperedBytes,
        conflictingGuid
      );
      assert.equal(JSON.stringify(capturedLogs).includes(conflictingGuid), false,
        'application logs must not contain the conflicting tenant GUID');
      await assertOperatorTrace(f, result, conflictingGuid);
      await proveHandleClosureAndRestoreFixture(f, conflictingGuid);
    } finally {
      console.log = originalLog;
      console.error = originalError;
      await f.cleanup();
    }
  }
});

test('#178: external-support trace export enforces auth, tenant isolation, fail-closed profile validation, and preserves internal export', async () => {
  const f = sharedFixture;

  // 1. Unauthorized viewer without audit.view is rejected with 403
  const forbiddenRes = await fetch(
    `${f.baseUrl}/api/v1/erp/diagnostics/traces/${f.traceId}/export?profile=external-support`,
    { headers: { Cookie: f.viewerCookie } }
  );
  assert.equal(forbiddenRes.status, 403);

  // 2. Cross-tenant admin (tenant B) cannot export tenant A's trace (404)
  const crossTenantRes = await fetch(
    `${f.baseUrl}/api/v1/erp/diagnostics/traces/${f.traceId}/export?profile=external-support`,
    { headers: { Cookie: f.tenantBAdminCookie } }
  );
  assert.equal(crossTenantRes.status, 404);

  // 3. Unknown profile fails closed with 400 INVALID_REDACTION_PROFILE
  const badProfileRes = await fetch(
    `${f.baseUrl}/api/v1/erp/diagnostics/traces/${f.traceId}/export?profile=unredacted`,
    { headers: { Cookie: f.catalogCookie } }
  );
  assert.equal(badProfileRes.status, 400);
  const badBody = await badProfileRes.json();
  assert.equal(badBody.code, 'INVALID_REDACTION_PROFILE');

  // 4. Authorized Catalog Admin external-support export succeeds with headers, pseudonyms, and no raw tenant slug
  const extRes = await fetch(
    `${f.baseUrl}/api/v1/erp/diagnostics/traces/${f.traceId}/export?profile=external-support`,
    { headers: { Cookie: f.catalogCookie } }
  );
  assert.equal(extRes.status, 200);
  assert.equal(extRes.headers.get('cache-control'), 'no-store');
  assert.equal(extRes.headers.get('x-entry-trace-redaction-profile'), 'external-support');
  assert.equal(extRes.headers.get('x-entry-trace-redaction-policy-version'), '1.0.0');
  assert.match(extRes.headers.get('content-disposition') || '', /external-support\.json/);
  const extText = await extRes.text();
  assert.equal(extText.includes(f.tenantASlug), false, 'raw tenantSlug must never appear in external-support export');
  const extBundle = JSON.parse(extText);
  assert.equal(extBundle.redaction?.profile, 'external-support');
  assert.equal(extBundle.redaction?.policyVersion, '1.0.0');
  assert.equal(extBundle.redaction?.externalSharingIntended, true);
  assert.equal(extBundle.trace?.traceId, f.traceId);
  assert.match(extBundle.trace?.context?.tenantSlug || '', /^tenant_[a-f0-9]{12}$/);

  // 5. Existing default internal export remains unchanged and unmutated
  const internalRes = await fetch(
    `${f.baseUrl}/api/v1/erp/diagnostics/traces/${f.traceId}/export`,
    { headers: { Cookie: f.catalogCookie } }
  );
  assert.equal(internalRes.status, 200);
  assert.equal(internalRes.headers.get('x-entry-trace-redaction-profile'), null);
  const internalBundle = await internalRes.json();
  assert.equal(internalBundle.redaction, undefined);
  assert.equal(internalBundle.trace?.context?.tenantSlug, f.tenantASlug);
});


test('Catalog creates the durable trace store at its resolved Catalog path by default', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-catalog-default-'));
  const canonicalDataDir = fs.realpathSync(dataDir);
  const catalog = createCatalog(dataDir, { skipAutoSeed: true, withCoreCurrencyProvisioner: true });
  try {
    assert.ok(catalog.traceStore);
    assert.equal(catalog.traceStore.dbPath, path.join(canonicalDataDir, 'traces.db'));
    assert.equal(fs.existsSync(path.join(canonicalDataDir, 'traces.db')), true);
    assert.equal(catalog.traceStore.stats.workerAvailable, true);
  } finally {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Catalog trace-store construction failure preserves startup and bounded in-memory request tracing', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-catalog-fallback-'));
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(' '));
  let catalog;
  let app;
  try {
    catalog = createCatalog(dataDir, {
      skipAutoSeed: true,
      withCoreCurrencyProvisioner: true,
      traceStoreFactory: () => { throw new Error('controlled trace database construction failure'); },
    });
    assert.equal(catalog.traceStore, null);
    assert.equal(warnings.some((message) => message.includes('Durable trace storage unavailable')), true);

    app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
    assert.equal(app.locals.traceStore, null);
    const traceId = addTrace(app.locals.requestTracing, 'fallback-tenant', 'req-trace-fallback');
    assert.match(traceId, /^[a-f0-9]{32}$/);
    assert.equal(
      app.locals.requestTracing.search({ requestId: 'req-trace-fallback', tenantSlug: 'fallback-tenant' }).length,
      1,
    );
  } finally {
    console.warn = originalWarn;
    if (app) await app.closeAll();
    if (catalog) await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Catalog retains ownership of its trace store when the application shuts down', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-catalog-ownership-'));
  let closeCount = 0;
  const traceStore = {
    recordEvent() {},
    search() { return []; },
    getTrace() { return null; },
    findRelatedTraces() { return []; },
    close() { closeCount += 1; },
  };
  const catalog = createCatalog(dataDir, {
    skipAutoSeed: true,
    withCoreCurrencyProvisioner: true,
    traceStoreFactory: () => traceStore,
  });
  const app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
  try {
    await app.closeAll();
    assert.equal(closeCount, 0, 'Catalog-mode app shutdown must not close a Catalog-owned store');
    await catalog.closeAll();
    assert.equal(closeCount, 1, 'Catalog shutdown must close its owned trace store exactly once');
  } finally {
    if (closeCount === 0) await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


for (const failureMode of ['partial related-trace results with throwing detail read', 'throwing related-trace read']) {
  test(`trace export remains tenant-scoped when the durable store has ${failureMode}`, async () => {
    const f = sharedFixture;
    let rootTraceId;
    let tenantATraceId;
    let tenantBTraceId;
    const store = {
      recordEvent() {},
      search() { return []; },
      getTrace(traceId) {
        if (failureMode.startsWith('partial') && traceId === tenantATraceId) {
          throw new Error('controlled partial detail read failure');
        }
        return null;
      },
      findRelatedTraces(traceId, { tenantSlug }) {
        assert.equal(traceId, rootTraceId);
        assert.equal(tenantSlug, f.tenantBSlug);
        if (failureMode.startsWith('throwing')) {
          throw new Error('controlled related-trace query failure');
        }
        return [
          { traceId: tenantATraceId, tenantSlug: f.tenantASlug },
          { traceId: tenantBTraceId, tenantSlug: f.tenantBSlug },
        ];
      },
    };
    const app = createApp(f.catalog, {
      traceStore: store,
      disableRateLimit: true,
      disableAuthLockout: true,
    });
    let server;
    try {
      const { server: listeningServer, baseUrl } = await startServer(app);
      server = listeningServer;
      const root = addTrace(app.locals.requestTracing, f.tenantBSlug, `req-root-${failureMode}`);
      rootTraceId = root;
      const tenantATrace = addTrace(app.locals.requestTracing, f.tenantASlug, `req-a-${failureMode}`, root);
      tenantATraceId = tenantATrace;
      const tenantBTrace = addTrace(app.locals.requestTracing, f.tenantBSlug, `req-b-${failureMode}`, root);
      tenantBTraceId = tenantBTrace;

      const response = await fetch(
        `${baseUrl}/api/v1/erp/diagnostics/traces/${root}/export`,
        { headers: { Cookie: f.tenantBAdminCookie } },
      );
      assert.equal(response.status, 200);
      const bundle = await response.json();
      assert.deepEqual(bundle.relatedTraces.map((trace) => trace.traceId), [tenantBTraceId]);
      assert.ok(bundle.relatedTraces.every((trace) => trace.context.tenantSlug === f.tenantBSlug));
      assert.ok(
        bundle.limitations.some((item) => item.includes('best-effort')
          && item.includes('not evidence that a business action did not occur')
          && item.includes('durable audit history is absent')),
        'the export must explicitly distinguish missing diagnostic traces from business and durable audit history',
      );
    } finally {
      if (server) await closeServer(server);
      await app.closeAll();
    }
  });
}


test('single-database app closes only an explicitly injected trace store', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-single-db-'));
  const db = createDatabase(path.join(dataDir, 'books.db'));
  bootstrapTestLocalErpIdentity(db);
  let closeCount = 0;
  const injectedStore = {
    recordEvent() {},
    search() { return []; },
    getTrace() { return null; },
    findRelatedTraces() { return []; },
    close() { closeCount += 1; },
  };
  const app = createApp(db, {
    traceStore: injectedStore,
    disableRateLimit: true,
    disableAuthLockout: true,
  });
  try {
    assert.equal(app.locals.traceStore, injectedStore);
    await app.closeAll();
    assert.equal(closeCount, 1, 'single-database app shutdown owns and closes the explicitly injected store');
    assert.equal(db.prepare('SELECT 1 AS value').get().value, 1, 'app shutdown must not close the caller-owned Books database');
  } finally {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('single-database app defaults to in-memory tracing without an injected durable store', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-single-db-memory-'));
  const db = createDatabase(path.join(dataDir, 'books.db'));
  bootstrapTestLocalErpIdentity(db);
  const app = createApp(db, {
    disableRateLimit: true,
    disableAuthLockout: true,
  });
  try {
    assert.equal(app.locals.traceStore, null);
    const traceId = addTrace(app.locals.requestTracing, 'single-db-tenant', 'req-single-db-memory');
    assert.match(traceId, /^[a-f0-9]{32}$/);
    assert.equal(
      app.locals.requestTracing.search({ requestId: 'req-single-db-memory', tenantSlug: 'single-db-tenant' }).length,
      1,
    );
    await app.closeAll();
    assert.equal(db.prepare('SELECT 1 AS value').get().value, 1);
  } finally {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('Catalog passes the resolved trace-store limits and exact Catalog database path to its factory', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-trace-catalog-limits-'));
  const canonicalDataDir = fs.realpathSync(dataDir);
  let received;
  const traceStore = {
    recordEvent() {},
    search() { return []; },
    getTrace() { return null; },
    findRelatedTraces() { return []; },
    close() {},
  };
  const catalog = createCatalog(dataDir, {
    skipAutoSeed: true,
    traceConfig: {
      maxTraces: 101,
      maxEventsPerTrace: 202,
      storeMaxTraces: 303,
      retentionDays: 404,
      maxQueuedEvents: 505,
    },
    traceStoreFactory: (options) => {
      received = options;
      return traceStore;
    },
  });
  try {
    assert.deepEqual(received, {
      dbPath: path.join(canonicalDataDir, 'traces.db'),
      maxTraces: 303,
      retentionDays: 404,
      maxEventsPerTrace: 202,
      maxQueuedEvents: 505,
    });
    assert.equal(catalog.traceStore, traceStore);
  } finally {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
