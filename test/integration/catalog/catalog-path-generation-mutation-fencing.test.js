import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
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
    const backup = cat.backupSystemDatabase(source.id, 'admin');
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
      () => cat.restoreSystemFromZip(backup.buffer, { overwriteSystemId: target.id }, 'admin'),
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

test('Issue #783: restore-overwrite rejects a cleanup-pending generation before changing files', { timeout: 30_000 }, async () => {
  const dataDir = tempDir('entry-restore-overwrite-cleanup-pending-');
  let cat = null;
  try {
    cat = createCatalog(dataDir, { skipAutoSeed: true });
    const source = cat.createSystem({ name: 'Pending Cleanup Source', provisionModulesNow: false }, 'admin');
    const target = cat.createSystem({ name: 'Pending Cleanup Target', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(source.id, 'admin');
    const targetDbPath = path.join(dataDir, 'systems', target.dbFilename);
    const original = fs.readFileSync(targetDbPath);

    cat.pathReservations.transition({
      generationId: target.pathGenerationId,
      erpGuid: target.erpGuid,
      action: 'cleanup_pending',
    });
    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { overwriteSystemId: target.id }, 'admin'),
      /not usable for provisioning/,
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

test('Issue #783: restore-overwrite fences a failed post-close trust revalidation for manual repair', { timeout: 30_000 }, async () => {
  const dataDir = tempDir('entry-restore-overwrite-revalidation-fence-');
  let cat = null;
  let rejectRevalidation = false;
  let restoreAuditCalls = 0;
  const unsafe = new Error('unsafe restore generation revalidation');
  try {
    cat = createCatalog(dataDir, {
      skipAutoSeed: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          if (rejectRevalidation) {
            restoreAuditCalls += 1;
            if (restoreAuditCalls === 2) throw unsafe;
          }
          return auditCatalogStorageTargets({
            dataDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
    });
    const source = cat.createSystem({ name: 'Revalidation Source', provisionModulesNow: false }, 'admin');
    const target = cat.createSystem({ name: 'Revalidation Target', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(source.id, 'admin');
    const targetDbPath = path.join(dataDir, 'systems', target.dbFilename);
    const original = fs.readFileSync(targetDbPath);
    rejectRevalidation = true;

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { overwriteSystemId: target.id }, 'admin'),
      (error) => error === unsafe,
    );
    assert.deepEqual(fs.readFileSync(targetDbPath), original);
    const generation = cat.pathReservations.read({
      generationId: target.pathGenerationId,
      erpGuid: target.erpGuid,
    });
    assert.equal(generation.lifecycleState, 'manual_repair');
    assert.ok(generation.claims.every((claim) => claim.state === 'manual_repair'));
    assert.equal(cat.pathReservations.readMutationClaim({ generationId: target.pathGenerationId }).ownerId, null);
  } finally {
    await cat?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
