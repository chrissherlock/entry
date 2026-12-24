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

test('Issue #783: restore-overwrite fences a failed post-close trust revalidation for manual repair', { timeout: 30_000 }, async () => {
  const dataDir = tempDir('entry-restore-overwrite-revalidation-fence-');
  let cat = null;
  let rejectRevalidation = false;
  let restoreAuditCalls = 0;
  const unsafe = new Error('unsafe restore generation revalidation');
  try {
    cat = createCatalog(dataDir, {
      skipAutoSeed: true,
      disableTraceStore: true,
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
    console.error('[#783 revalidation] before source create');
    const source = cat.createSystem({ name: 'Revalidation Source', provisionModulesNow: false }, 'admin');
    console.error('[#783 revalidation] before target create');
    const target = cat.createSystem({ name: 'Revalidation Target', provisionModulesNow: false }, 'admin');
    console.error('[#783 revalidation] before backup');
    const backup = cat.backupSystemDatabase(source.id, 'admin');
    const targetDbPath = path.join(dataDir, 'systems', target.dbFilename);
    const original = fs.readFileSync(targetDbPath);
    rejectRevalidation = true;

    console.error('[#783 revalidation] before restore-overwrite');
    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { overwriteSystemId: target.id }, 'admin'),
      (error) => error === unsafe,
    );
    console.error('[#783 revalidation] after restore-overwrite');
    console.error('[#783 revalidation] before target bytes read');
    const restoredBytes = fs.readFileSync(targetDbPath);
    console.error('[#783 revalidation] after target bytes read; lengths', restoredBytes.length, original.length);
    assert.equal(restoredBytes.length, original.length);
    assert.ok(restoredBytes.equals(original), 'restore-overwrite must leave the target Books database unchanged after failed revalidation');
    console.error('[#783 revalidation] after target bytes assertion');
    console.error('[#783 revalidation] before generation read');
    const generation = cat.pathReservations.read({
      generationId: target.pathGenerationId,
      erpGuid: target.erpGuid,
    });
    console.error('[#783 revalidation] after generation read');
    assert.equal(generation.lifecycleState, 'manual_repair');
    assert.ok(generation.claims.every((claim) => claim.state === 'manual_repair'));
    console.error('[#783 revalidation] before mutation-claim read');
    assert.equal(cat.pathReservations.readMutationClaim({ generationId: target.pathGenerationId }).ownerId, null);
  } finally {
    console.error('[#783 revalidation] before closeAll');
    await cat?.closeAll();
    console.error('[#783 revalidation] after closeAll');
    console.error('[#783 revalidation] before temp cleanup');
    fs.rmSync(dataDir, { recursive: true, force: true });
    console.error('[#783 revalidation] after temp cleanup');
  }
});
