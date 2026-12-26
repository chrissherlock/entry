import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

test('catalog inventory represents archived and tutorial systems and filters them consistently', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-inventory-'));
  let catalog = null;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  catalog = createCatalog(dataDir, { skipAutoSeed: true });

  const active = catalog.createSystem({
    name: 'Inventory Active System',
    currency: 'AUD',
    environment: 'prod',
    enabledModules: [],
    provisionModulesNow: false,
  }, 'test');
  const archived = catalog.createSystem({
    name: 'Inventory Archived System',
    currency: 'AUD',
    environment: 'test',
    enabledModules: [],
    provisionModulesNow: false,
  }, 'test');
  const tutorial = catalog.createSystem({
    name: 'Inventory Tutorial System',
    currency: 'AUD',
    environment: 'dev',
    isTutorial: true,
    enabledModules: [],
    provisionModulesNow: false,
  }, 'test');
  catalog.setSystemArchived(archived.id, true, 'test');

  const all = catalog.listCatalogDatabaseInventory();
  const archivedEntry = all.systems.find((system) => system.slug === archived.slug);
  const tutorialEntry = all.systems.find((system) => system.slug === tutorial.slug);
  assert.equal(all.totalSystems, 3);
  assert.equal(archivedEntry.isArchived, true);
  assert.equal(tutorialEntry.isTutorial, true);
  assert.equal(all.systems.find((system) => system.slug === active.slug).isArchived, false);

  const archivedOnly = catalog.listCatalogDatabaseInventory({ archived: 'true' });
  assert.deepEqual(archivedOnly.systems.map((system) => system.slug), [archived.slug]);
  const activeOnly = catalog.listCatalogDatabaseInventory({ archived: 'false' });
  assert.equal(activeOnly.systems.some((system) => system.slug === archived.slug), false);
  assert.equal(activeOnly.systems.some((system) => system.slug === tutorial.slug), true);
  const developmentOnly = catalog.listCatalogDatabaseInventory({ environment: 'dev' });
  assert.deepEqual(developmentOnly.systems.map((system) => system.slug), [tutorial.slug]);
});
