import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DatabaseSync } from 'node:sqlite';
import { createTestCatalog as createCatalog, installTestCatalogIdentityRegistry } from '../../helpers/catalog-identity.js';
import { openReceivablesDatabase } from '../../../apps/receivables/db.js';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Issue #81: backupSystemDatabase and restoreSystemFromZip preserve erp.db and satellite module DBs', async () => {
  const dataDir = makeTempDir('entry-backup-multidb-');
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  try {
    const sys = catalog.createSystem(
      { name: 'Acme MultiDB', currency: 'AUD', accountingMethod: 'accrual' },
      'admin'
    );
    const ctx = catalog.getSystemContext(sys.slug);
    assert.ok(ctx.erpStore?.db, 'erp.db should be initialized');

    // Write a custom setting into erp.db
    ctx.erpStore.db
      .prepare("UPDATE erp_settings SET entity_name = 'Verified ERP Marker' WHERE id = 1")
      .run();

    // Create a satellite SQLite DB under data/apps/stock/<slug>.db
    const stockDir = path.join(dataDir, 'apps', 'stock');
    fs.mkdirSync(stockDir, { recursive: true });
    const stockDbPath = path.join(stockDir, `${sys.slug}.db`);
    const stockDb = new DatabaseSync(stockDbPath);
    stockDb.exec('CREATE TABLE stock_marker (id INTEGER PRIMARY KEY, label TEXT);');
    stockDb.prepare("INSERT INTO stock_marker (label) VALUES ('satellite-ok')").run();
    stockDb.close();

    // Receivables is a first-class satellite and must travel through backup/restore.
    const receivablesDir = path.join(dataDir, 'apps', 'receivables');
    const receivablesPath = path.join(receivablesDir, `${sys.slug}.db`);
    const receivablesDb = openReceivablesDatabase(receivablesPath);
    receivablesDb.exec('CREATE TABLE receivables_backup_marker (id INTEGER PRIMARY KEY, label TEXT);');
    receivablesDb.prepare("INSERT INTO receivables_backup_marker (label) VALUES ('receivables-ok')").run();
    receivablesDb.close();

    // Backup the system
    const backup = catalog.backupSystemDatabase(sys.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);
    assert.ok(backup.buffer.length > 0);

    // Restore as a brand-new system (Mode B)
    const restored = catalog.restoreSystemFromZip(
      backup.buffer,
      { operation: 'restore_as_new', nameOverride: 'Acme Restored Copy', bootstrapAdminUsername: 'restored-bootstrap', bootstrapAdminPassword: 'RestoreBootstrapPassword123!' },
      'admin'
    );
    assert.equal(restored.mode, 'new');
    assert.equal(restored.erpRestored, true);
    assert.ok(restored.appDbsRestored.includes('stock'), 'stock satellite DB should be restored');
    assert.ok(restored.appDbsRestored.includes('receivables'), 'Receivables satellite DB should be restored');

    // Verify restored erp.db contains our marker
    const restoredCtx = catalog.getSystemContext(restored.system.slug);
    assert.notEqual(restored.system.erpGuid, sys.erpGuid, 'restore-as-new must allocate a fresh ERP GUID');
    const restoredIdentity = restoredCtx.erpStore.db
      .prepare('SELECT erp_guid FROM erp_metadata WHERE id = 1')
      .get();
    assert.equal(restoredIdentity?.erp_guid, restored.system.erpGuid,
      'staged ERP metadata must be rebound before the target context opens');
    const targetModuleGuids = new Map(
      restored.system.modules.map((module) => [module.moduleType, module.moduleGuid])
    );
    const restoredGrantIdentities = restoredCtx.erpStore.db
      .prepare('SELECT DISTINCT module_type, module_guid FROM user_module_grants')
      .all();
    for (const grant of restoredGrantIdentities) {
      assert.equal(grant.module_guid, targetModuleGuids.get(grant.module_type),
        'restored ERP module grants must reference only fresh target module GUIDs');
    }
    const erpMarker = restoredCtx.erpStore.db
      .prepare('SELECT entity_name AS val FROM erp_settings WHERE id = 1')
      .get();
    assert.equal(erpMarker?.val, 'Verified ERP Marker');

    // Verify restored stock satellite DB contains our marker
    const restoredStockPath = path.join(stockDir, `${restored.system.slug}.db`);
    assert.ok(fs.existsSync(restoredStockPath), 'restored satellite DB file must exist');
    const restoredStockDb = new DatabaseSync(restoredStockPath);
    const stockMarker = restoredStockDb.prepare('SELECT label FROM stock_marker LIMIT 1').get();
    restoredStockDb.close();
    assert.equal(stockMarker?.label, 'satellite-ok');

    const restoredReceivablesPath = path.join(receivablesDir, `${restored.system.slug}.db`);
    assert.ok(fs.existsSync(restoredReceivablesPath), 'restored Receivables DB file must exist');
    const restoredReceivablesDb = new DatabaseSync(restoredReceivablesPath);
    const receivablesMarker = restoredReceivablesDb.prepare('SELECT label FROM receivables_backup_marker LIMIT 1').get();
    restoredReceivablesDb.close();
    assert.equal(receivablesMarker?.label, 'receivables-ok');
  } finally {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
