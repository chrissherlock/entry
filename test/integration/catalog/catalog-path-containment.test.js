import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

test('Catalog rejects traversal in persisted Books and ERP database paths before outside files are touched', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-path-fields-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-path-outside-'));
  let catalog = null;
  try {
    catalog = createCatalog(dataDir, { skipAutoSeed: true });
    const books = catalog.createSystem({ name: 'Books Path Guard', provisionModulesNow: false });
    const booksSentinel = path.join(outsideDir, 'books.db');
    fs.writeFileSync(booksSentinel, 'outside-books-sentinel');
    // Simulate offline Catalog-file tampering: normal updates are blocked by
    // the path-generation immutability trigger, but persisted path reads must
    // still fail closed if metadata has been corrupted outside the application.
    catalog.catalogDb.exec('DROP TRIGGER IF EXISTS trg_catalog_system_path_generation_immutable');
    catalog.catalogDb
      .prepare('UPDATE systems SET db_filename = ? WHERE id = ?')
      .run('../' + path.basename(outsideDir) + '/books.db', books.id);
    catalog.closeSystemContext(books.slug);
    assert.throws(() => catalog.getSystemContext(books.slug), /not reserved by this system's active path generation/i);
    assert.equal(fs.readFileSync(booksSentinel, 'utf8'), 'outside-books-sentinel');

    const erp = catalog.createSystem({ name: 'ERP Path Guard', provisionModulesNow: false });
    const erpSentinel = path.join(outsideDir, 'erp.db');
    fs.writeFileSync(erpSentinel, 'outside-erp-sentinel');
    catalog.catalogDb
      .prepare('UPDATE systems SET erp_db_filename = ? WHERE id = ?')
      .run('../' + path.basename(outsideDir) + '/erp.db', erp.id);
    catalog.closeSystemContext(erp.slug);
    assert.throws(() => catalog.getSystemContext(erp.slug), /not reserved by this system's active path generation/i);
    assert.equal(fs.readFileSync(erpSentinel, 'utf8'), 'outside-erp-sentinel');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('Catalog startup rejects symlinked root-level database and systems directory targets', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-root-path-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-root-outside-'));
  let catalog = null;
  try {
    const outsideDb = path.join(outsideDir, 'catalog.db');
    fs.writeFileSync(outsideDb, 'outside-catalog-sentinel');
    fs.symlinkSync(outsideDb, path.join(dataDir, 'catalog.db'));
    assert.throws(() => createCatalog(dataDir, { skipAutoSeed: true }), /symbolic link/i);
    assert.equal(fs.readFileSync(outsideDb, 'utf8'), 'outside-catalog-sentinel');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('Catalog startup rejects a symlinked systems root before creating tenant files', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-systems-root-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-systems-outside-'));
  let catalog = null;
  try {
    fs.symlinkSync(outsideDir, path.join(dataDir, 'systems'), 'dir');
    assert.throws(() => createCatalog(dataDir, { skipAutoSeed: true }), /symbolic link/i);
    assert.deepEqual(fs.readdirSync(outsideDir), []);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});
