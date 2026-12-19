import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../src/models/catalog/catalog.js';
import { createApp } from '../src/app.js';

test('catalog read credentials are scoped, hashed, expiring and revocable', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-inventory-'));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const admin = catalog.createCatalogAdmin({
    username: 'catalog-admin',
    displayName: 'Catalog Admin',
    password: 'A-strong-test-password-123',
  }, 'test');
  const issued = catalog.createCatalogReadToken({
    name: 'Inventory monitor',
    expiresInDays: 30,
  }, admin);

  assert.match(issued.token, /^catinv_\d+_[A-Za-z0-9_-]{40,}$/);
  assert.equal(issued.credential.scope, 'catalog.systems.read');
  assert.equal(catalog.authenticateCatalogReadToken(issued.token)?.scope, 'catalog.systems.read');
  assert.equal(catalog.authenticateCatalogReadToken(`${issued.token}x`), null);

  const stored = catalog.catalogDb.prepare(
    'SELECT token_hash, scope FROM catalog_read_tokens WHERE id = ?'
  ).get(issued.credential.id);
  assert.notEqual(stored.token_hash, issued.token);
  assert.equal(stored.scope, 'catalog.systems.read');

  catalog.catalogDb.prepare('UPDATE catalog_read_tokens SET expires_at = ? WHERE id = ?')
    .run(new Date(Date.now() - 60_000).toISOString(), issued.credential.id);
  assert.equal(catalog.authenticateCatalogReadToken(issued.token), null);

  const revoked = catalog.revokeCatalogReadToken(issued.credential.id, admin);
  assert.ok(revoked.revokedAt);
  assert.equal(catalog.authenticateCatalogReadToken(issued.token), null);
  assert.equal(catalog.listCatalogReadTokens()[0].revokedAt, revoked.revokedAt);
});

test('catalog read-token create and revoke operations roll back if their audit record fails', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-inventory-'));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const admin = catalog.createCatalogAdmin({
    username: 'catalog-admin',
    displayName: 'Catalog Admin',
    password: 'A-strong-test-password-123',
  }, 'test');

  catalog.catalogDb.exec(`
    CREATE TRIGGER reject_catalog_token_create_audit
    BEFORE INSERT ON catalog_audit_logs
    WHEN NEW.action = 'catalog.read_token_create'
    BEGIN SELECT RAISE(ABORT, 'simulated audit write failure'); END;
  `);
  assert.throws(
    () => catalog.createCatalogReadToken({ name: 'Must roll back' }, admin),
    /simulated audit write failure/
  );
  assert.equal(catalog.listCatalogReadTokens().length, 0);
  catalog.catalogDb.exec('DROP TRIGGER reject_catalog_token_create_audit');

  const issued = catalog.createCatalogReadToken({ name: 'Revoke rollback' }, admin);
  catalog.catalogDb.exec(`
    CREATE TRIGGER reject_catalog_token_revoke_audit
    BEFORE INSERT ON catalog_audit_logs
    WHEN NEW.action = 'catalog.read_token_revoke'
    BEGIN SELECT RAISE(ABORT, 'simulated audit write failure'); END;
  `);
  assert.throws(
    () => catalog.revokeCatalogReadToken(issued.credential.id, admin),
    /simulated audit write failure/
  );
  assert.equal(catalog.authenticateCatalogReadToken(issued.token)?.scope, 'catalog.systems.read');
});

test('catalog inventory exposes enabled state separately from database provisioning state', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-inventory-'));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const admin = catalog.createCatalogAdmin({
    username: 'catalog-admin',
    displayName: 'Catalog Admin',
    password: 'A-strong-test-password-123',
  }, 'test');

  catalog.createSystem({
    name: 'Inventory Module State',
    currency: 'AUD',
    environment: 'test',
    enabledModules: ['receivables'],
    provisionModulesNow: false,
  }, admin.username);

  const inventory = catalog.listCatalogDatabaseInventory({ environment: 'test' });
  const system = inventory.systems[0];
  const receivables = system.databases.find((database) => database.module === 'receivables');
  const stock = system.databases.find((database) => database.module === 'stock');

  assert.deepEqual(system.enabledModules, ['receivables']);
  assert.equal(receivables.enabled, true);
  assert.equal(receivables.status, 'not-provisioned');
  assert.equal(stock.enabled, false);
  assert.equal(stock.status, 'not-provisioned');
  assert.equal(system.databases.find((database) => database.kind === 'books').enabled, true);
  assert.equal(system.databases.find((database) => database.kind === 'erp-governance').enabled, true);
});

test('catalog read credentials enforce bounded expiry and inventory filters', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-inventory-'));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const admin = catalog.createCatalogAdmin({
    username: 'catalog-admin',
    displayName: 'Catalog Admin',
    password: 'A-strong-test-password-123',
  }, 'test');

  assert.throws(() => catalog.createCatalogReadToken({ name: 'Bad expiry', expiresInDays: 0 }, admin), /expiry/);
  assert.throws(() => catalog.createCatalogReadToken({ name: 'Bad expiry', expiresInDays: 366 }, admin), /expiry/);
  assert.throws(() => catalog.createCatalogReadToken({ name: '   ' }, admin), /Token name/);

  const empty = catalog.listCatalogDatabaseInventory();
  assert.equal(empty.totalSystems, 0);
  assert.equal(empty.totalDatabases, 0);
  assert.deepEqual(empty.systems, []);

  catalog.createSystem({
    name: 'Inventory Acceptance System',
    currency: 'AUD',
    environment: 'test',
    provisionModulesNow: false,
  }, admin.username);
  const inventory = catalog.listCatalogDatabaseInventory({ environment: 'test' });
  assert.equal(inventory.totalSystems, 1);
  assert.ok(inventory.totalDatabases >= 2);
  assert.ok(inventory.systems[0].databases.some((database) => database.kind === 'books' && database.status === 'provisioned'));
  assert.ok(inventory.systems[0].databases.some((database) => database.kind === 'erp-governance'));
  assert.doesNotMatch(JSON.stringify(inventory), /dbFilename|attachmentsDirname|erpDbFilename|systemsDir|dataDir/);
  assert.equal(catalog.listCatalogDatabaseInventory({ environment: 'prod' }).totalSystems, 0);
  assert.throws(() => catalog.listCatalogDatabaseInventory({ environment: 'invalid' }), /environment/);
  assert.throws(() => catalog.listCatalogDatabaseInventory({ archived: 'yes' }), /archived/);
});


test('catalog inventory HTTP boundary allows only catalog administrators and read-scoped tokens', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-inventory-http-'));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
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

  const app = createApp(catalog);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const baseURL = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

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

  const audit = catalog.listCatalogAuditLogs(200);
  assert.ok(audit.some((entry) => entry.action === 'catalog.inventory_access_denied' && entry.actorUsername === 'erp-user:tenant-admin'));
  assert.ok(audit.some((entry) => entry.action === 'catalog.inventory_access_denied' && entry.actorUsername === 'anonymous'));
  assert.ok(audit.some((entry) => entry.action === 'catalog.inventory_access_denied' && entry.actorUsername === 'unverified-bearer'));
  assert.ok(audit.some((entry) => entry.action === 'catalog.inventory_access_denied' && entry.actorUsername === `tenant-token:${system.slug}`));
  assert.ok(audit.some((entry) => entry.action === 'catalog.inventory_read' && entry.actorUsername === 'catalog-admin:catalog-admin'));
  assert.ok(audit.some((entry) => entry.action === 'catalog.inventory_read' && entry.actorUsername === `token:${issued.credential.id}`));
  assert.doesNotMatch(JSON.stringify(audit), new RegExp(issued.token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});
