import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCatalog } from '../src/models/catalog/catalog.js';
import { createApp } from '../src/app.js';
import { createGracefulShutdown } from '../src/runtime.js';
import { openReceivablesDatabase } from '../apps/receivables/db.js';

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
    assert.ok(backup.buffer.length > 0);

    // Restore as a brand-new system (Mode B)
    const restored = catalog.restoreSystemFromZip(
      backup.buffer,
      { nameOverride: 'Acme Restored Copy' },
      'admin'
    );
    assert.equal(restored.mode, 'new');
    assert.equal(restored.erpRestored, true);
    assert.ok(restored.appDbsRestored.includes('stock'), 'stock satellite DB should be restored');
    assert.ok(restored.appDbsRestored.includes('receivables'), 'Receivables satellite DB should be restored');

    // Verify restored erp.db contains our marker
    const restoredCtx = catalog.getSystemContext(restored.system.slug);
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

test('Issue #96: deleteSystem and resetTutorialSystems clean up erp.db, erp_modules, and satellite DBs', async () => {
  const dataDir = makeTempDir('entry-delete-cleanup-');
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  try {
    const sys = catalog.createSystem({ name: 'Disposable Corp' }, 'admin');
    catalog.getSystemContext(sys.slug);

    const erpDir = path.join(dataDir, 'erps', sys.erpGuid);
    assert.ok(fs.existsSync(erpDir), 'erpDir should exist before delete');

    const leasingDir = path.join(dataDir, 'apps', 'leasing');
    fs.mkdirSync(leasingDir, { recursive: true });
    const leasingDbPath = path.join(leasingDir, `${sys.slug}.db`);
    fs.writeFileSync(leasingDbPath, 'placeholder');
    const receivablesDir = path.join(dataDir, 'apps', 'receivables');
    fs.mkdirSync(receivablesDir, { recursive: true });
    const receivablesDbPath = path.join(receivablesDir, `${sys.slug}.db`);
    fs.writeFileSync(receivablesDbPath, 'receivables-placeholder');
    fs.writeFileSync(`${receivablesDbPath}-wal`, 'wal-placeholder');
    fs.writeFileSync(`${receivablesDbPath}-shm`, 'shm-placeholder');

    const modsBefore = catalog.catalogDb
      .prepare('SELECT COUNT(*) AS cnt FROM erp_modules WHERE erp_guid = ?')
      .get(sys.erpGuid).cnt;
    assert.ok(Number(modsBefore) > 0, 'erp_modules rows should exist before delete');

    let listenerSlug = null;
    catalog.onSystemDeleted((slug) => {
      listenerSlug = slug;
    });

    catalog.deleteSystem(sys.id, 'admin');

    assert.equal(listenerSlug, sys.slug, 'onSystemDeleted callback must fire');
    assert.equal(fs.existsSync(erpDir), false, 'erpDir must be deleted');
    assert.equal(fs.existsSync(leasingDbPath), false, 'satellite leasing DB must be deleted');
    assert.equal(fs.existsSync(receivablesDbPath), false, 'Receivables satellite DB must be deleted');
    assert.equal(fs.existsSync(`${receivablesDbPath}-wal`), false, 'Receivables WAL must be deleted');
    assert.equal(fs.existsSync(`${receivablesDbPath}-shm`), false, 'Receivables SHM must be deleted');
    const modsAfter = catalog.catalogDb
      .prepare('SELECT COUNT(*) AS cnt FROM erp_modules WHERE erp_guid = ?')
      .get(sys.erpGuid).cnt;
    assert.equal(Number(modsAfter), 0, 'erp_modules rows must be deleted');

    // Now test resetTutorialSystems cleanup as well
    const tut = catalog.createSystem(
      { name: 'Tutorial: Cleanup Test', isTutorial: true },
      'admin'
    );
    catalog.getSystemContext(tut.slug);
    const tutErpDir = path.join(dataDir, 'erps', tut.erpGuid);
    const tutLoanDir = path.join(dataDir, 'apps', 'loans');
    fs.mkdirSync(tutLoanDir, { recursive: true });
    const tutLoanDb = path.join(tutLoanDir, `${tut.slug}.db`);
    fs.writeFileSync(tutLoanDb, 'placeholder');

    const resetRes = catalog.resetTutorialSystems('admin', { systemId: tut.id });
    assert.equal(resetRes.deletedCount, 1);
    assert.equal(fs.existsSync(tutErpDir), false, 'tutorial erpDir must be deleted');
    assert.equal(fs.existsSync(tutLoanDb), false, 'tutorial satellite DB must be deleted');
  } finally {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Issue #97: createGracefulShutdown invokes app.closeAll() and catalog.closeAll()', async () => {
  const dataDir = makeTempDir('entry-shutdown-');
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  const app = createApp(catalog);
  assert.equal(typeof app.closeAll, 'function', 'app.closeAll must be exposed');

  let appClosed = false;
  const origCloseAll = app.closeAll;
  app.closeAll = async () => {
    appClosed = true;
    await origCloseAll();
  };

  let exitCode = null;
  const shutdown = createGracefulShutdown({
    catalog,
    app,
    timeoutMs: 2000,
    onExit(code) {
      exitCode = code;
    },
  });

  const result = await shutdown('SIGTERM');
  assert.equal(result.ok, true);
  assert.equal(appClosed, true, 'app.closeAll() must be invoked during graceful shutdown');
  assert.equal(exitCode, 0);
  fs.rmSync(dataDir, { recursive: true, force: true });
});
