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

test('Issue #783: restore-overwrite cannot acquire a generation already held by another mutation owner', { timeout: 30_000 }, async () => {
  const dataDir = tempDir('entry-restore-overwrite-claim-busy-');
  let cat = null;
  try {
    cat = createCatalog(dataDir, { skipAutoSeed: true });
    const source = cat.createSystem({ name: 'Claim Busy Source', provisionModulesNow: false }, 'admin');
    const target = cat.createSystem({ name: 'Claim Busy Target', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(cat);
    const targetDbPath = path.join(dataDir, 'systems', target.dbFilename);
    const original = fs.readFileSync(targetDbPath);
    const generation = cat.pathReservations.read({
      generationId: target.pathGenerationId,
      erpGuid: target.erpGuid,
    });
    const otherOwner = cat.pathReservations.acquireMutationClaim({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      ownerId: 'restore-overwrite-existing-owner',
      mutationKind: 'restore_overwrite',
    });

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { operation: 'overwrite_same_tenant', overwriteSystemId: target.id }, 'admin'),
      (error) => error.code === 'MUTATION_CLAIM_BUSY',
    );
    assert.deepEqual(fs.readFileSync(targetDbPath), original);
    assert.equal(
      fs.readdirSync(cat.systemsDir).some((name) => name.startsWith(target.dbFilename + '.pre-restore-')),
      false,
      'a competing owner must be rejected before the pre-restore backup is created',
    );
    cat.pathReservations.releaseMutationClaim(otherOwner);
  } finally {
    await cat?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
