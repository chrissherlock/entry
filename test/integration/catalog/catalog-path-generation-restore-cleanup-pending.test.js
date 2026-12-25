import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog, installTestCatalogIdentityRegistry } from '../../helpers/catalog-identity.js';
import { auditCatalogStorageTargets } from '../../../scripts/catalog-storage-trust.mjs';

function tempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

test('Issue #783: restore-overwrite rejects a cleanup-pending generation before changing files', { timeout: 30_000 }, async () => {
  const dataDir = tempDir('entry-restore-overwrite-cleanup-pending-');
  let cat = null;
  try {
    cat = createCatalog(dataDir, { skipAutoSeed: true });
    const source = cat.createSystem({ name: 'Pending Cleanup Source', provisionModulesNow: false }, 'admin');
    const target = cat.createSystem({ name: 'Pending Cleanup Target', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(cat);
    const targetDbPath = path.join(dataDir, 'systems', target.dbFilename);
    const original = fs.readFileSync(targetDbPath);

    cat.pathReservations.transition({
      generationId: target.pathGenerationId,
      erpGuid: target.erpGuid,
      action: 'cleanup_pending',
    });
    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { operation: 'overwrite_same_tenant', overwriteSystemId: target.id }, 'admin'),
      /not in the required active state for restore_overwrite/,
    );
    assert.deepEqual(fs.readFileSync(targetDbPath), original);
    assert.equal(
      cat.pathReservations.read({ generationId: target.pathGenerationId, erpGuid: target.erpGuid }).lifecycleState,
      'cleanup_pending',
    );
    assert.equal(
      fs.readdirSync(cat.systemsDir).some((name) => name.startsWith(target.dbFilename + '.pre-restore-')),
      false,
    );
  } finally {
    await cat?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
