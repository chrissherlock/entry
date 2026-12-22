import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createCatalog } from '../../../src/models/catalog/catalog.js';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Issue #96: deleteSystem and resetTutorialSystems clean up erp.db, erp_modules, and satellite DBs', async () => {
  const dataDir = makeTempDir('entry-delete-cleanup-');
  let catalog = null;
  try {
    catalog = createCatalog(dataDir, { skipAutoSeed: true });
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

    const resetRes = catalog.resetTutorialSystems('admin', { authority: 'catalog-admin', systemId: tut.id });
    assert.equal(resetRes.deletedCount, 1);
    assert.equal(fs.existsSync(tutErpDir), false, 'tutorial erpDir must be deleted');
    assert.equal(fs.existsSync(tutLoanDb), false, 'tutorial satellite DB must be deleted');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
