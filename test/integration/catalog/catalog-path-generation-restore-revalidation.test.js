import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTestCatalog as createCatalog, installTestCatalogIdentityRegistry } from '../../helpers/catalog-identity.js';
import { auditCatalogStorageTargets } from '../../../scripts/catalog-storage-trust.mjs';

function tempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function readLedgerName(databasePath) {
  const db = new DatabaseSync(databasePath);
  try {
    db.exec('PRAGMA query_only = ON;');
    return db.prepare('SELECT name FROM ledgers WHERE id = 1').get()?.name ?? null;
  } finally {
    db.close();
  }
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
            // Four staged-inventory audits and the initial destination preflight
            // precede the post-close revalidation that must fence publication.
            if (restoreAuditCalls === 6) throw unsafe;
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
    const backup = cat.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(cat);
    const targetDbPath = path.join(dataDir, 'systems', target.dbFilename);
    const originalLedgerName = readLedgerName(targetDbPath);
    rejectRevalidation = true;

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { operation: 'overwrite_same_tenant', overwriteSystemId: target.id }, 'admin'),
      (error) => error === unsafe,
    );
    // Closing the target context checkpoints SQLite's WAL into the main DB.
    // Compare logical data, not raw database bytes, across that checkpoint.
    assert.equal(readLedgerName(targetDbPath), originalLedgerName);
    const generation = cat.pathReservations.read({
      generationId: target.pathGenerationId,
      erpGuid: target.erpGuid,
    });
    assert.equal(restoreAuditCalls, 6, 'the injected failure must occur at post-close trust revalidation');
    assert.equal(generation.lifecycleState, 'manual_repair');
    assert.ok(generation.claims.every((claim) => claim.state === 'manual_repair'));
    assert.equal(cat.pathReservations.readMutationClaim({ generationId: target.pathGenerationId }).ownerId, null);
  } finally {
    await cat?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
