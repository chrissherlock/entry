import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createZipBuffer, parseZipBuffer } from '../../../src/models/catalog/catalog.js';
import { createTestCatalog as createCatalog, installTestCatalogIdentityRegistry } from '../../helpers/catalog-identity.js';

test('restore overwrite preflights every attachment destination before replacing tenant files', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-preflight-'));
  let catalog = null;
  try {
    catalog = createCatalog(dataDir, { skipAutoSeed: true });
    const target = catalog.createSystem({ name: 'Restore Preflight Target', provisionModulesNow: false });
    const attachmentsDir = path.join(dataDir, 'systems', target.attachmentsDirname);
    fs.mkdirSync(attachmentsDir, { recursive: true });
    const existingAttachment = path.join(attachmentsDir, 'keep.txt');
    fs.writeFileSync(existingAttachment, 'must-survive-invalid-restore');

    const backup = catalog.backupSystemDatabase(target.id);
    installTestCatalogIdentityRegistry(catalog);
    const beforeDb = fs.readFileSync(path.join(dataDir, 'systems', target.dbFilename));
    const entries = [...parseZipBuffer(backup.buffer).entries()];
    entries.push(['attachments/invalid:name.txt', Buffer.from('invalid')]);
    const maliciousArchive = createZipBuffer(entries.map(([name, data]) => ({ name, data })));

    assert.throws(
      () => catalog.restoreSystemFromZip(maliciousArchive, { operation: 'overwrite_same_tenant', overwriteSystemId: target.id }),
      /unsafe path component/i
    );
    assert.deepEqual(fs.readFileSync(path.join(dataDir, 'systems', target.dbFilename)), beforeDb);
    assert.equal(fs.readFileSync(existingAttachment, 'utf8'), 'must-survive-invalid-restore');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore overwrite preflights module DB and sidecar paths before replacing the Books database', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-module-preflight-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-module-outside-'));
  let catalog = null;
  try {
    catalog = createCatalog(dataDir, { skipAutoSeed: true });
    const target = catalog.createSystem({ name: 'Restore Module Target', provisionModulesNow: false });
    catalog.provisionErpModules(target.id, ['leases']);
    const backup = catalog.backupSystemDatabase(target.id);
    installTestCatalogIdentityRegistry(catalog);
    const moduleDbPath = path.join(dataDir, 'apps', 'leasing', target.slug + '.db');
    const outsideFile = path.join(outsideDir, 'module-sentinel.db');
    fs.writeFileSync(outsideFile, 'outside-module-sentinel');
    fs.rmSync(moduleDbPath, { force: true });
    fs.symlinkSync(outsideFile, moduleDbPath);

    const booksDbPath = path.join(dataDir, 'systems', target.dbFilename);
    const beforeBooks = fs.readFileSync(booksDbPath);
    assert.throws(
      () => catalog.restoreSystemFromZip(backup.buffer, { operation: 'overwrite_same_tenant', overwriteSystemId: target.id }),
      /symbolic link/i
    );
    assert.deepEqual(fs.readFileSync(booksDbPath), beforeBooks);
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'outside-module-sentinel');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});


test('restore as new preflights every attachment destination before creating the restored system', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-new-preflight-'));
  let catalog = null;
  try {
    catalog = createCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Restore New Preflight Source', provisionModulesNow: false });
    const backup = catalog.backupSystemDatabase(source.id);
    installTestCatalogIdentityRegistry(catalog);
    const entries = [...parseZipBuffer(backup.buffer).entries()];
    entries.push(['attachments/late:invalid.txt', Buffer.from('invalid')]);
    const maliciousArchive = createZipBuffer(entries.map(([name, data]) => ({ name, data })));

    assert.throws(
      () => catalog.restoreSystemFromZip(maliciousArchive, { operation: 'restore_as_new', nameOverride: 'Restore New Invalid Target' }),
      /unsafe path component/i
    );
    assert.equal(catalog.getSystemBySlug('restore-new-invalid-target'), null);
    assert.equal(fs.existsSync(path.join(dataDir, 'systems', 'restore-new-invalid-target.db')), false);
    assert.equal(fs.existsSync(path.join(dataDir, 'systems', 'restore-new-invalid-target')), false);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore overwrite preflights module DB sidecars before replacing the Books database', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-sidecar-preflight-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-sidecar-outside-'));
  let catalog = null;
  try {
    catalog = createCatalog(dataDir, { skipAutoSeed: true });
    const target = catalog.createSystem({ name: 'Restore Sidecar Target', provisionModulesNow: false });
    catalog.provisionErpModules(target.id, ['leases']);
    const backup = catalog.backupSystemDatabase(target.id);
    installTestCatalogIdentityRegistry(catalog);
    const moduleDbPath = path.join(dataDir, 'apps', 'leasing', target.slug + '.db');
    const outsideFile = path.join(outsideDir, 'module-sidecar-sentinel');
    fs.writeFileSync(outsideFile, 'outside-module-sidecar-sentinel');
    fs.rmSync(moduleDbPath + '-wal', { force: true });
    fs.symlinkSync(outsideFile, moduleDbPath + '-wal');

    const booksDbPath = path.join(dataDir, 'systems', target.dbFilename);
    const beforeBooks = fs.readFileSync(booksDbPath);
    assert.throws(
      () => catalog.restoreSystemFromZip(backup.buffer, { operation: 'overwrite_same_tenant', overwriteSystemId: target.id }),
      /symbolic link/i
    );
    assert.deepEqual(fs.readFileSync(booksDbPath), beforeBooks);
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'outside-module-sidecar-sentinel');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});
