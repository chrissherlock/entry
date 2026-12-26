import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

test('full-unmasked clone refuses attachment symlinks that target files outside the tenant root', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-symlink-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-outside-'));
  let catalog = null;
  try {
    catalog = createCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Symlink Source', provisionModulesNow: false });
    const attachmentsDir = path.join(dataDir, 'systems', source.attachmentsDirname);
    const outsideFile = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(outsideFile, 'outside-secret');
    fs.symlinkSync(outsideFile, path.join(attachmentsDir, 'linked-secret.txt'));

    assert.throws(
      () =>
        catalog.cloneSystem(
          source.id,
          {
            name: 'Symlink Clone',
            environment: 'dev',
            cloneMode: 'full_unmasked',
            confirmUnmaskedData: true,
            devAdminUsername: 'test-bootstrap-operator',
            devPassword: 'ClonePassword123!',
          },
          'admin'
        ),
      /symbolic link|unsupported filesystem entry/i
    );
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'outside-secret');
    assert.equal(catalog.getSystemBySlug('symlink-clone'), null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('full-unmasked clone preserves nested attachment files without following links', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-nested-'));
  let catalog = null;
  try {
    catalog = createCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Nested Attachment Source', provisionModulesNow: false });
    const sourceAttachments = path.join(dataDir, 'systems', source.attachmentsDirname);
    const nestedDir = path.join(sourceAttachments, 'receipts', '2026');
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(nestedDir, 'receipt.txt'), 'nested attachment content');

    const cloned = catalog.cloneSystem(
      source.id,
      {
        name: 'Nested Attachment Clone',
        environment: 'dev',
        cloneMode: 'full_unmasked',
        confirmUnmaskedData: true,
        devAdminUsername: 'test-bootstrap-operator',
        devPassword: 'ClonePassword123!',
      },
      'admin'
    );
    const clonedFile = path.join(
      dataDir,
      'systems',
      cloned.system.attachmentsDirname,
      'receipts',
      '2026',
      'receipt.txt'
    );
    assert.equal(fs.readFileSync(clonedFile, 'utf8'), 'nested attachment content');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('full-unmasked clone refuses directory symlinks that target directories outside the tenant root', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-directory-symlink-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-directory-outside-'));
  let catalog = null;
  try {
    catalog = createCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Directory Symlink Source', provisionModulesNow: false });
    const attachmentsDir = path.join(dataDir, 'systems', source.attachmentsDirname);
    fs.mkdirSync(path.join(outsideDir, 'private'), { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'private', 'secret.txt'), 'outside-directory-secret');
    fs.symlinkSync(outsideDir, path.join(attachmentsDir, 'linked-directory'), 'dir');

    assert.throws(
      () =>
        catalog.cloneSystem(
          source.id,
          {
            name: 'Directory Symlink Clone',
            environment: 'dev',
            cloneMode: 'full_unmasked',
            confirmUnmaskedData: true,
            devAdminUsername: 'test-bootstrap-operator',
            devPassword: 'ClonePassword123!',
          },
          'admin'
        ),
      /symbolic link|unsupported filesystem entry/i
    );
    assert.equal(fs.readFileSync(path.join(outsideDir, 'private', 'secret.txt'), 'utf8'), 'outside-directory-secret');
    assert.equal(catalog.getSystemBySlug('directory-symlink-clone'), null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('full-unmasked clone refuses nested directory symlinks without copying outside sentinels', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-nested-symlink-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-nested-outside-'));
  let catalog = null;
  try {
    catalog = createCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Nested Symlink Source', provisionModulesNow: false });
    const attachmentsDir = path.join(dataDir, 'systems', source.attachmentsDirname);
    const nestedDir = path.join(attachmentsDir, 'receipts');
    fs.mkdirSync(nestedDir, { recursive: true });
    const outsideFile = path.join(outsideDir, 'nested-secret.txt');
    fs.writeFileSync(outsideFile, 'outside-nested-secret');
    fs.symlinkSync(outsideDir, path.join(nestedDir, 'linked-directory'), 'dir');

    assert.throws(
      () =>
        catalog.cloneSystem(
          source.id,
          {
            name: 'Nested Symlink Clone',
            environment: 'dev',
            cloneMode: 'full_unmasked',
            confirmUnmaskedData: true,
            devAdminUsername: 'test-bootstrap-operator',
            devPassword: 'ClonePassword123!',
          },
          'admin'
        ),
      /symbolic link|unsupported filesystem entry/i
    );
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'outside-nested-secret');
    assert.equal(catalog.getSystemBySlug('nested-symlink-clone'), null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});


test('failed full-unmasked clone rolls back only clone-owned destinations and preserves shared operator files', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-owned-rollback-'));
  let catalog = null;
  const originalCopyFileSync = fs.copyFileSync;
  let copyCalls = 0;
  try {
    catalog = createCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Rollback Source', provisionModulesNow: false });
    const systemsDir = path.join(dataDir, 'systems');
    const sourceAttachments = path.join(systemsDir, source.attachmentsDirname);
    fs.writeFileSync(path.join(sourceAttachments, 'receipt.txt'), 'source-attachment-content');

    const operatorSentinel = path.join(systemsDir, 'operator-owned-sentinel.txt');
    fs.writeFileSync(operatorSentinel, 'shared-operator-data-must-survive');
    const erpDirectoriesBefore = fs.readdirSync(path.join(dataDir, 'erps')).sort();

    // The first copy is the Books DB; fail the second copy after the target
    // directories and ERP reservation have been created.
    const concurrentSidecar = path.join(systemsDir, 'clone-rollback.db-wal');
    fs.copyFileSync = (...args) => {
      copyCalls += 1;
      if (copyCalls === 2) {
        // Simulate an external writer placing a sidecar after preflight. It
        // is not owned by this clone and must survive its rollback.
        fs.writeFileSync(concurrentSidecar, 'operator-owned-concurrent-sidecar');
        throw new Error('simulated attachment copy failure');
      }
      return originalCopyFileSync(...args);
    };
    assert.throws(
      () => catalog.cloneSystem(source.id, {
        name: 'Clone Rollback',
        environment: 'dev',
        cloneMode: 'full_unmasked',
        confirmUnmaskedData: true,
        devAdminUsername: 'test-bootstrap-operator',
        devPassword: 'ClonePassword123!',
      }),
      /simulated attachment copy failure/
    );

    assert.equal(copyCalls, 2);
    assert.equal(catalog.getSystemBySlug('clone-rollback'), null);
    assert.equal(fs.existsSync(path.join(systemsDir, 'clone-rollback')), false);
    assert.equal(fs.existsSync(path.join(systemsDir, 'clone-rollback.db')), false);
    assert.deepEqual(fs.readdirSync(path.join(dataDir, 'erps')).sort(), erpDirectoriesBefore);
    assert.equal(fs.readFileSync(operatorSentinel, 'utf8'), 'shared-operator-data-must-survive');
    assert.equal(fs.readFileSync(concurrentSidecar, 'utf8'), 'operator-owned-concurrent-sidecar');
    const failedGenerationRow = catalog.catalogDb.prepare(
      'SELECT generation_id AS generationId, erp_guid AS erpGuid, lifecycle_state AS lifecycleState FROM catalog_path_generations ORDER BY rowid DESC LIMIT 1'
    ).get();
    assert.equal(failedGenerationRow.lifecycleState, 'manual_repair', 'unowned post-preflight files must keep the generation fenced');
    const failedGeneration = catalog.pathReservations.read({
      generationId: failedGenerationRow.generationId,
      erpGuid: failedGenerationRow.erpGuid,
    });
    assert.ok(failedGeneration.claims.every((claim) => claim.state === 'manual_repair'));
    assert.equal(fs.readFileSync(path.join(sourceAttachments, 'receipt.txt'), 'utf8'), 'source-attachment-content');
    assert.equal(fs.existsSync(path.join(systemsDir, source.dbFilename)), true);
  } finally {
    fs.copyFileSync = originalCopyFileSync;
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
