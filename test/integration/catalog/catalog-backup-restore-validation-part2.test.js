import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createTestCatalog as createCatalog, installTestCatalogIdentityRegistry } from '../../helpers/catalog-identity.js';
import { createZipBuffer, parseZipBuffer } from '../../../src/models/catalog/catalog.js';
import { auditCatalogStorageTargets } from '../../../scripts/catalog-storage-trust.mjs';
import { openLeasingDatabase } from '../../../apps/leasing/db.js';

const restoreDebugEnabled = process.env.ENTRY_RESTORE_DEBUG === '1';
const restoreDebug = (phase, details = {}) => {
  if (!restoreDebugEnabled) return;
  const memory = process.memoryUsage();
  console.error('[restore-debug]', JSON.stringify({
    phase,
    at: new Date().toISOString(),
    rssMiB: Math.round(memory.rss / 1024 / 1024),
    heapUsedMiB: Math.round(memory.heapUsed / 1024 / 1024),
    externalMiB: Math.round(memory.external / 1024 / 1024),
    arrayBuffersMiB: Math.round(memory.arrayBuffers / 1024 / 1024),
    ...details,
  }));
};

test.beforeEach((context) => restoreDebug('test:start', { test: context.name }));
test.afterEach((context) => restoreDebug('test:end', { test: context.name }));

test('restore-as-new rejects a superseded provisioning generation before the first target mutation', async () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-generation-fence-')));
  let cat = null;
  let injected = false;
  let superseded = null;
  try {
    cat = createCatalog(tmpDir, {
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir: tmpDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          if (!injected && targets.some((target) =>
            target.includes(path.join('systems', 'new-restore-target')))) {
            const row = cat.catalogDb.prepare(
              "SELECT generation_id AS generationId, erp_guid AS erpGuid FROM catalog_path_generations WHERE lifecycle_state = 'provisioning' ORDER BY created_at DESC LIMIT 1"
            ).get();
            assert.ok(row, 'restore preflight must already own its provisioning generation');
            cat.pathReservations.transition({
              generationId: row.generationId,
              erpGuid: row.erpGuid,
              action: 'manual_repair',
            });
            superseded = row;
            injected = true;
          }
          return auditCatalogStorageTargets({
            dataDir: tmpDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
    });
    const source = cat.createSystem({ name: 'Restore Fence Source', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(cat);

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, {
        operation: 'restore_as_new',
        nameOverride: 'New Restore Target',
        bootstrapAdminUsername: 'restore-fence-admin',
        bootstrapAdminPassword: 'RestoreFencePassword123!',
        provisioningOperationKey: 'restore-generation-fence-key',
      }, 'admin'),
      /not in the provisioning state|target claims no longer match/i,
    );
    assert.equal(injected, true, 'the fault injector must supersede the reserved generation during preflight');
    const generation = cat.pathReservations.read(superseded);
    assert.equal(generation.lifecycleState, 'manual_repair');
    for (const claim of generation.claims) {
      const target = path.resolve(tmpDir, claim.relativePath);
      assert.equal(fs.existsSync(target), false, 'a stale restore owner must not create or publish any reserved target');
    }
    assert.equal(
      cat.catalogDb.prepare('SELECT COUNT(*) AS count FROM systems WHERE path_generation_id = ?')
        .get(superseded.generationId).count,
      0,
      'a superseded restore must not register or activate a Catalog system',
    );
  } finally {
    await cat?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('AC-03.01: restore-as-new failure removes only owned targets or retains manual-repair fencing', async () => {
  for (const failurePoint of ['after_books_database_switch', 'after_attachments_switch', 'after_database_switches', 'after_system_registration', 'before_restore_activation']) {
    const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-new-rollback-')));
    let cat = null;
    let failureContext = null;
    const injected = new Error('injected restore-as-new failure: ' + failurePoint);
    try {
      cat = createCatalog(dataDir, {
        requireStorageTrust: true,
        storageTrustAuditor: {
          dataDir,
          auditTargets(targets, { optionalTargets = [] } = {}) {
            return auditCatalogStorageTargets({
              dataDir,
              targets,
              optionalTargets,
              inspectObject: () => Object.freeze({ verified: true }),
            });
          },
        },
        restoreFaultInjector(point, context) {
          if (point === failurePoint) {
            failureContext = context;
            throw injected;
          }
        },
      });
      const source = cat.createSystem({ name: 'Restore New Rollback Source', provisionModulesNow: false }, 'admin');
      const backup = cat.backupSystemDatabase(source.id, 'admin');
      installTestCatalogIdentityRegistry(cat);

      assert.throws(
        () => cat.restoreSystemFromZip(backup.buffer, {
          operation: 'restore_as_new',
          nameOverride: 'Restore New Rollback Target',
          bootstrapAdminUsername: 'restore-rollback-admin',
          bootstrapAdminPassword: 'RestoreRollbackPassword123!',
          provisioningOperationKey: 'restore-new-rollback-' + failurePoint,
        }, 'admin'),
        (error) => error === injected,
        'the requested restore-as-new failure boundary must be reached: ' + failurePoint,
      );
      assert.ok(failureContext?.generationId, 'fault context must identify the reserved generation');
      const generation = cat.pathReservations.read({
        generationId: failureContext.generationId,
        erpGuid: failureContext.erpGuid,
      });
      assert.equal(generation.lifecycleState, 'retired', 'complete owned cleanup must release the failed provisioning generation');
      assert.ok(generation.claims.every((claim) => claim.state === 'released'));
      assert.equal(
        cat.catalogDb.prepare('SELECT COUNT(*) AS count FROM systems WHERE path_generation_id = ?')
          .get(failureContext.generationId).count,
        0,
        'failed restore must not leave an operational Catalog row',
      );
      for (const claim of generation.claims) {
        assert.equal(
          fs.existsSync(path.join(dataDir, claim.relativePath)),
          false,
          'failed restore must remove every operation-owned reserved target',
        );
      }
    } finally {
      await cat?.closeAll();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }

  // If an external/unowned file appears inside an operation-created directory,
  // cleanup must preserve it and keep the generation fenced for manual repair.
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-new-unowned-')));
  let cat = null;
  let failureContext = null;
  const injected = new Error('injected failure with an unowned attachment');
  let sentinelPath = null;
  try {
    cat = createCatalog(dataDir, {
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          return auditCatalogStorageTargets({
            dataDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
      restoreFaultInjector(point, context) {
        if (point === 'after_attachments_switch') {
          failureContext = context;
          sentinelPath = path.join(context.attachmentsDir, 'operator-owned-sentinel.txt');
          fs.writeFileSync(sentinelPath, 'must survive failed restore cleanup');
          throw injected;
        }
      },
    });
    const source = cat.createSystem({ name: 'Restore New Unowned Source', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(cat);

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, {
        operation: 'restore_as_new',
        nameOverride: 'Restore New Unowned Target',
        bootstrapAdminUsername: 'restore-unowned-admin',
        bootstrapAdminPassword: 'RestoreUnownedPassword123!',
        provisioningOperationKey: 'restore-new-unowned-cleanup',
      }, 'admin'),
      (error) => error === injected,
    );
    const generation = cat.pathReservations.read({
      generationId: failureContext.generationId,
      erpGuid: failureContext.erpGuid,
    });
    assert.equal(fs.readFileSync(sentinelPath, 'utf8'), 'must survive failed restore cleanup');
    assert.equal(generation.lifecycleState, 'manual_repair', 'unowned content must prevent release of the generation claims');
    assert.equal(
      cat.catalogDb.prepare('SELECT COUNT(*) AS count FROM systems WHERE path_generation_id = ?')
        .get(failureContext.generationId).count,
      0,
      'failed restore must remove its operational Catalog row even when filesystem cleanup is incomplete',
    );
  } finally {
    await cat?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

