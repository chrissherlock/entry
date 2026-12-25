import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

test('catalog inventory exposes enabled state separately from database provisioning state', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-inventory-'));
  let catalog = null;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  catalog = createCatalog(dataDir, { skipAutoSeed: true });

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
