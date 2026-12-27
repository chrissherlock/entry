import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createTestCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';

test('catalog inventory HTTP boundary allows only catalog administrators and read-scoped tokens', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-inventory-http-'));
  let catalog = null;
  let app = null;
  let server = null;
  t.after(async () => {
    server?.closeAllConnections?.();
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    await app?.closeAll?.();
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  catalog = createTestCatalog(dataDir, { skipAutoSeed: true, withCoreCurrencyProvisioner: true });
  const adminPassword = 'A-strong-test-password-123';
  catalog.createCatalogAdmin({
    username: 'catalog-admin',
    displayName: 'Catalog Admin',
    password: adminPassword,
  }, 'test');
  const catalogSession = catalog.loginCatalogAdmin({
    username: 'catalog-admin',
    password: adminPassword,
  }).token;
  const issued = catalog.createCatalogReadToken({ name: 'HTTP inventory monitor' }, {
    id: catalog.listCatalogAdmins()[0].id,
    username: 'catalog-admin',
  });

  const systemPassword = 'A-strong-system-password-123';
  const system = catalog.createSystem({
    name: 'Tenant Boundary Acceptance',
    currency: 'AUD',
    enabledModules: [],
    provisionModulesNow: false,
    initialAdmin: {
      username: 'tenant-admin',
      password: systemPassword,
      adminRole: 'admin',
      givenName: 'Tenant',
      familyName: 'Administrator',
    },
  }, 'catalog-admin');
  const tenantContext = catalog.getSystemContext(system.slug);
  const tenantSession = tenantContext.auth.login({
    username: 'tenant-admin',
    password: systemPassword,
    duty: 'admin',
  }).token;

  app = createApp(catalog);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const baseURL = `http://127.0.0.1:${server.address().port}`;

  const request = (route, options = {}) => fetch(new URL(route, baseURL), options);
  const catalogCookie = `entry_session=${encodeURIComponent(`catalog.${catalogSession}`)}`;
  const tenantCookie = `entry_session=${encodeURIComponent(`sys.${system.slug}.${tenantSession}`)}`;

  const tokenResponse = await request('/api/v1/catalog/database-inventory', {
    headers: { Authorization: `Bearer ${issued.token}` },
  });
  assert.equal(tokenResponse.status, 200);
  assert.match(tokenResponse.headers.get('cache-control') || '', /no-store/i);
  const tokenInventory = await tokenResponse.json();
  assert.ok(Array.isArray(tokenInventory.systems));
  assert.doesNotMatch(JSON.stringify(tokenInventory), /dbFilename|attachmentsDirname|erpDbFilename|systemsDir|dataDir/);

  const adminResponse = await request('/api/v1/catalog/database-inventory', {
    headers: { Cookie: catalogCookie },
  });
  assert.equal(adminResponse.status, 200);

  const tenantResponse = await request('/api/v1/catalog/database-inventory', {
    headers: { Cookie: tenantCookie },
  });
  assert.equal(tenantResponse.status, 403);

  const anonymousResponse = await request('/api/v1/catalog/database-inventory');
  assert.equal(anonymousResponse.status, 403);

  const invalidCatalogTokenResponse = await request('/api/v1/catalog/database-inventory', {
    headers: { Authorization: 'Bearer catinv_999_not-a-valid-secret-which-is-long-enough' },
  });
  assert.equal(invalidCatalogTokenResponse.status, 401);

  const malformedBearerResponse = await request('/api/v1/catalog/database-inventory', {
    headers: { Authorization: 'Bearer not-a-catalog-or-tenant-token' },
  });
  assert.equal(malformedBearerResponse.status, 401);

  const invalidTenantBearerResponse = await request('/api/v1/catalog/database-inventory', {
    headers: { Authorization: `Bearer ent_${system.slug}_${'x'.repeat(32)}` },
  });
  assert.equal(invalidTenantBearerResponse.status, 401);

  const tokenCannotListCredentials = await request('/api/v1/catalog/read-tokens', {
    headers: { Authorization: `Bearer ${issued.token}` },
  });
  assert.equal(tokenCannotListCredentials.status, 401);

  const tokenCannotMutateCatalog = await request('/api/v1/catalog/systems', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${issued.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ name: 'Must Not Be Created' }),
  });
  assert.equal(tokenCannotMutateCatalog.status, 401);

  const audit = catalog.listCatalogAuditEvents({ limit: 200 }).events;
  assert.ok(audit.some((entry) => entry.action === 'catalog.inventory_access_denied' && entry.actor === 'erp-user:tenant-admin'));
  assert.ok(audit.some((entry) => entry.action === 'catalog.inventory_access_denied' && entry.actor === 'anonymous'));
  assert.ok(audit.some((entry) => entry.action === 'catalog.inventory_access_denied' && entry.actor === 'unverified-bearer'));
  assert.ok(audit.some((entry) => entry.action === 'catalog.authorization_denied' && entry.actor === 'erp-user:tenant-admin'));
  assert.ok(audit.some((entry) => entry.action === 'catalog.inventory_read' && entry.actor === 'catalog-admin:catalog-admin'));
  const inventoryTokenAfterRead = catalog.listCatalogReadTokens().find((token) => token.id === issued.credential.id);
  assert.ok(inventoryTokenAfterRead?.lastUsedAt, 'successful bearer inventory read must update last_used_at');
  assert.ok(
    audit.some((entry) => entry.action === 'catalog.inventory_read' &&
      entry.actor === `catalog-token:${issued.credential.id}`),
    `expected bearer inventory audit event; lastUsedAt=${inventoryTokenAfterRead?.lastUsedAt || 'null'}; events=${JSON.stringify(audit.map(({ action, actor }) => ({ action, actor })))}`
  );
  assert.equal(JSON.stringify(audit).includes(issued.token), false);
});

test('Catalog Admin audit API records reads, supports filters, exports all events and verifies integrity', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-audit-http-'));
  let catalog = null;
  let app = null;
  let server = null;
  t.after(async () => {
    server?.closeAllConnections?.();
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    await app?.closeAll?.();
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  catalog = createCatalog(dataDir, { skipAutoSeed: true, withCoreCurrencyProvisioner: true });
  const password = 'A-strong-test-password-123';
  catalog.createCatalogAdmin({
    username: 'audit-admin', displayName: 'Audit Admin', password,
  }, 'test');
  const session = catalog.loginCatalogAdmin({ username: 'audit-admin', password }).token;
  const issued = catalog.createCatalogReadToken({ name: 'audit-export-test' }, {
    id: catalog.listCatalogAdmins()[0].id, username: 'audit-admin',
  });
  app = createApp(catalog);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const baseURL = `http://127.0.0.1:${server.address().port}`;
  const cookie = `entry_session=${encodeURIComponent(`catalog.${session}`)}`;
  const request = (route, options = {}) => fetch(new URL(route, baseURL), options);

  const inventory = await request('/api/v1/catalog/database-inventory', {
    headers: { Authorization: `Bearer ${issued.token}`, 'X-Request-Id': 'audit-http-req-1' },
  });
  assert.equal(inventory.status, 200);

  const denied = await request('/api/v1/catalog/audit-events');
  assert.equal(denied.status, 401);

  const firstRead = await request('/api/v1/catalog/audit-events?limit=100', { headers: { Cookie: cookie } });
  assert.equal(firstRead.status, 200);
  const firstPayload = await firstRead.json();
  assert.ok(
    firstPayload.events.some((event) => event.action === 'catalog.inventory_read' &&
      event.actor === `catalog-token:${issued.credential.id}`),
    `expected bearer inventory event in audit API; events=${JSON.stringify(firstPayload.events.map(({ action, actor }) => ({ action, actor })))}`
  );
  assert.ok(firstPayload.events.some((event) => event.action === 'catalog.authorization_denied' &&
    event.reasonCode === 'CATALOG_ADMIN_REQUIRED'));

  const secondRead = await request('/api/v1/catalog/audit-events?outcome=denied', { headers: { Cookie: cookie } });
  assert.equal(secondRead.status, 200);
  const deniedEvents = await secondRead.json();
  assert.ok(deniedEvents.events.every((event) => event.outcome === 'denied'));

  const integrity = await request('/api/v1/catalog/audit-events/integrity', { headers: { Cookie: cookie } });
  assert.equal(integrity.status, 200);
  assert.equal((await integrity.json()).valid, true);

  const exported = await request('/api/v1/catalog/audit-events/export', { headers: { Cookie: cookie } });
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-type') || '', /application\/x-ndjson/);
  const lines = (await exported.text()).trim().split('\n').filter(Boolean);
  assert.ok(lines.length >= firstPayload.events.length);
  assert.ok(lines.every((line) => JSON.parse(line).eventHash));
  assert.equal(lines.join('').includes(issued.token), false);

  const events = catalog.listCatalogAuditEvents({ limit: 500 });
  assert.ok(events.events.some((event) => event.requestId === 'audit-http-req-1'));
  assert.equal(catalog.verifyCatalogAuditChain().valid, true);
});


test('Catalog clone and restore credential dispositions require an operator reason and append attributable audit events', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-credential-audit-'));
  let catalog = null;
  let app = null;
  let server = null;
  t.after(async () => {
    server?.closeAllConnections?.();
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    await app?.closeAll?.();
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createTestCatalog(dataDir, { skipAutoSeed: true, withCoreCurrencyProvisioner: true });
  const password = 'A-strong-test-password-123';
  catalog.createCatalogAdmin({
    username: 'credential-admin',
    displayName: 'Credential Admin',
    password,
  }, 'test');
  const session = catalog.loginCatalogAdmin({ username: 'credential-admin', password }).token;
  const source = catalog.createSystem({
    name: 'Credential Audit Source',
    provisionModulesNow: false,
  }, 'credential-admin');

  app = createApp(catalog);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const baseURL = `http://127.0.0.1:${server.address().port}`;
  const cookie = `entry_session=${encodeURIComponent(`catalog.${session}`)}`;
  const request = (route, options = {}) => fetch(new URL(route, baseURL), options);

  const missingCloneReason = await request(`/api/v1/catalog/systems/${source.id}/clone`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Credential Audit Clone',
      cloneMode: 'structure_only',
      devPassword: 'FreshClonePassword123',
    }),
  });
  assert.equal(missingCloneReason.status, 400);

  const cloneResponse = await request(`/api/v1/catalog/systems/${source.id}/clone`, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Credential Audit Clone',
      cloneMode: 'structure_only',
      devAdminUsername: 'clone-bootstrap',
      devPassword: 'FreshClonePassword123',
      reason: 'Create isolated clone for credential policy verification',
    }),
  });
  assert.equal(cloneResponse.status, 201);
  const clone = await cloneResponse.json();
  const cloneAudit = catalog.listCatalogAuditEvents({ limit: 100 }).events.find(
    (event) => event.action === 'catalog.clone_credential_disposition'
  );
  assert.ok(cloneAudit);
  assert.equal(cloneAudit.actor, 'catalog-admin:credential-admin');
  assert.equal(cloneAudit.actorId, String(catalog.listCatalogAdmins().find((admin) => admin.username === 'credential-admin').id));
  assert.equal(cloneAudit.authMethod, 'catalog-session');
  assert.equal(cloneAudit.outcome, 'success');
  assert.equal(cloneAudit.reasonCode, 'OPERATOR_PROVIDED');
  assert.equal(cloneAudit.targetId, String(clone.system.id));
  assert.equal(cloneAudit.details.reason, 'Create isolated clone for credential policy verification');
  assert.equal(cloneAudit.details.operation, 'clone_as_new');
  assert.equal(cloneAudit.details.credentialDispositionStatus, 'completed');
  assert.ok(Array.isArray(cloneAudit.details.requiredCredentialActions));

  const backup = catalog.backupSystemDatabase(source.id, 'credential-admin');
  const missingRestoreReason = await request('/api/v1/catalog/systems/restore?operation=restore_as_new', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/zip' },
    body: backup.buffer,
  });
  assert.equal(missingRestoreReason.status, 400);

  const restoreResponse = await request('/api/v1/catalog/systems/restore?operation=restore_as_new', {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'Content-Type': 'application/zip',
      'X-Operation-Reason': 'Recover isolated tenant after credential review',
      'X-Bootstrap-Username': 'restore-bootstrap',
      'X-Bootstrap-Password': 'FreshRestorePassword123',
    },
    body: backup.buffer,
  });
  assert.equal(restoreResponse.status, 201);
  const restored = await restoreResponse.json();
  const restoreAudit = catalog.listCatalogAuditEvents({ limit: 100 }).events.find(
    (event) => event.action === 'catalog.restore_credential_disposition'
  );
  assert.ok(restoreAudit);
  assert.equal(restoreAudit.actor, 'catalog-admin:credential-admin');
  assert.equal(restoreAudit.actorId, String(catalog.listCatalogAdmins().find((admin) => admin.username === 'credential-admin').id));
  assert.equal(restoreAudit.authMethod, 'catalog-session');
  assert.equal(restoreAudit.outcome, 'success');
  assert.equal(restoreAudit.reasonCode, 'OPERATOR_PROVIDED');
  assert.equal(restoreAudit.targetId, String(restored.system.id));
  assert.equal(restoreAudit.details.reason, 'Recover isolated tenant after credential review');
  assert.equal(restoreAudit.details.operation, 'restore_as_new');
  assert.equal(restoreAudit.details.credentialDispositionStatus, 'completed');
  assert.equal(restoreAudit.details.bootstrapAdminUsername, 'restore-bootstrap');
  assert.ok(Array.isArray(restoreAudit.details.requiredCredentialActions));

  const overwriteResponse = await request(
    `/api/v1/catalog/systems/restore?operation=overwrite_same_tenant&overwriteSystemId=${source.id}`,
    {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/zip',
        'X-Operation-Reason': 'Restore same-tenant backup after verified recovery rehearsal',
      },
      body: backup.buffer,
    }
  );
  assert.equal(overwriteResponse.status, 201);
  const overwritten = await overwriteResponse.json();
  assert.equal(overwritten.system.id, source.id);
  const overwriteAudit = catalog.listCatalogAuditEvents({ limit: 100 }).events.find(
    (event) => event.action === 'catalog.restore_credential_disposition' &&
      event.targetId === String(source.id) &&
      event.details.operation === 'overwrite_same_tenant'
  );
  assert.ok(overwriteAudit);
  assert.equal(overwriteAudit.actor, 'catalog-admin:credential-admin');
  assert.equal(overwriteAudit.actorId, String(catalog.listCatalogAdmins().find((admin) => admin.username === 'credential-admin').id));
  assert.equal(overwriteAudit.authMethod, 'catalog-session');
  assert.equal(overwriteAudit.outcome, 'success');
  assert.equal(overwriteAudit.reasonCode, 'OPERATOR_PROVIDED');
  assert.equal(overwriteAudit.details.reason, 'Restore same-tenant backup after verified recovery rehearsal');
  assert.equal(overwriteAudit.details.operation, 'overwrite_same_tenant');
  assert.equal(overwriteAudit.details.credentialDispositionStatus, 'pending');
  assert.ok(overwriteAudit.details.requiredCredentialActions.includes(
    'invalidate target sessions and refresh-token state at the restore boundary'
  ));
  assert.ok(overwriteAudit.details.requiredCredentialActions.includes(
    'exclude archived API/service access credentials and retain target-side credential authority'
  ));
  const credentialAuditJson = JSON.stringify([cloneAudit, restoreAudit, overwriteAudit]);
  assert.equal(credentialAuditJson.includes('FreshClonePassword123'), false);
  assert.equal(credentialAuditJson.includes('FreshRestorePassword123'), false);
  assert.equal(catalog.verifyCatalogAuditChain().valid, true);
});
