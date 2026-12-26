import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

test('Catalog settings changes roll back when their structured audit append fails', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-settings-audit-'));
  let catalog = null;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  catalog = createCatalog(dataDir, { skipAutoSeed: true });
  const before = catalog.getCatalogSettings();
  catalog.catalogDb.exec(`
    CREATE TRIGGER reject_catalog_settings_audit
    BEFORE INSERT ON catalog_audit_events
    WHEN NEW.action = 'catalog.settings_update'
    BEGIN SELECT RAISE(ABORT, 'simulated audit storage failure'); END;
  `);
  assert.throws(() => catalog.updateCatalogSettings({ country: 'NZ' }, 'operator'),
    /simulated audit storage failure/);
  assert.equal(catalog.getCatalogSettings().country, before.country);
});
