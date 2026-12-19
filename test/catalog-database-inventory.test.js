import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../src/models/catalog/catalog.js';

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
  assert.doesNotMatch(JSON.stringify(inventory), /dbFilename|attachmentsDirname|erpDbFilename|\\.db|systemsDir|dataDir/);
  assert.equal(catalog.listCatalogDatabaseInventory({ environment: 'prod' }).totalSystems, 0);
  assert.throws(() => catalog.listCatalogDatabaseInventory({ environment: 'invalid' }), /environment/);
  assert.throws(() => catalog.listCatalogDatabaseInventory({ archived: 'yes' }), /archived/);
});
