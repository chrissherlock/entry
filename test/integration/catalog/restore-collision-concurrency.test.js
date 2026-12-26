import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog, installTestCatalogIdentityRegistry } from '../../helpers/catalog-identity.js';
import { auditCatalogStorageTargets } from '../../../scripts/catalog-storage-trust.mjs';

function tempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function restoreOptions(provisioningOperationKey = 'ac08-restore-replay') {
  return {
    operation: 'restore_as_new',
    nameOverride: 'AC08 Collision Restore',
    provisioningOperationKey,
    bootstrapAdminUsername: 'ac08-bootstrap',
    bootstrapAdminPassword: 'AC08-Restore-Bootstrap-Password-123!',
  };
}

test('restore-overwrite rejects another active tenant identity without changing either tenant', { timeout: 30_000 }, async () => {
  const dataDir = tempDir('entry-ac08-cross-tenant-restore-');
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'AC08 Source Tenant', provisionModulesNow: false }, 'admin');
    const target = catalog.createSystem({ name: 'AC08 Different Target Tenant', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const targetBooksPath = path.join(dataDir, 'systems', target.dbFilename);
    const targetErpPath = path.join(dataDir, 'erps', target.erpGuid, 'erp.db');
    const before = {
      systems: catalog.listSystems({ includeArchived: true }).map((item) => ({
        id: item.id, erpGuid: item.erpGuid, pathGenerationId: item.pathGenerationId,
      })).sort((a, b) => a.id - b.id),
      targetBooks: fs.readFileSync(targetBooksPath),
      targetErp: fs.readFileSync(targetErpPath),
      generations: catalog.catalogDb.prepare(
        'SELECT generation_id, erp_guid, lifecycle_state FROM catalog_path_generations ORDER BY generation_id'
      ).all(),
      journals: catalog.catalogDb.prepare(
        'SELECT operation_id, mode, generation_id, phase FROM catalog_restore_operations ORDER BY operation_id'
      ).all(),
      systemFiles: fs.readdirSync(catalog.systemsDir).sort(),
    };

    assert.throws(
      () => catalog.restoreSystemFromZip(backup.buffer, {
        operation: 'overwrite_same_tenant',
        overwriteSystemId: target.id,
      }, 'admin'),
      (error) => error.code === 'RESTORE_IDENTITY_MISMATCH',
      'an archive belonging to a different active tenant cannot be applied to this target',
    );

    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((item) => ({
      id: item.id, erpGuid: item.erpGuid, pathGenerationId: item.pathGenerationId,
    })).sort((a, b) => a.id - b.id), before.systems);
    assert.deepEqual(fs.readFileSync(targetBooksPath), before.targetBooks);
    assert.deepEqual(fs.readFileSync(targetErpPath), before.targetErp);
    assert.deepEqual(catalog.catalogDb.prepare(
      'SELECT generation_id, erp_guid, lifecycle_state FROM catalog_path_generations ORDER BY generation_id'
    ).all(), before.generations);
    assert.deepEqual(catalog.catalogDb.prepare(
      'SELECT operation_id, mode, generation_id, phase FROM catalog_restore_operations ORDER BY operation_id'
    ).all(), before.journals);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), before.systemFiles);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new idempotency prevents a duplicate active tenant and rejects a conflicting replay', { timeout: 30_000 }, async () => {
  const dataDir = tempDir('entry-ac08-restore-idempotency-');
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'AC08 Idempotency Source', provisionModulesNow: false }, 'admin');
    const otherSource = catalog.createSystem({ name: 'AC08 Different Replay Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const otherBackup = catalog.backupSystemDatabase(otherSource.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const beforeCount = catalog.listSystems({ includeArchived: true }).length;
    const first = catalog.restoreSystemFromZip(backup.buffer, restoreOptions(), 'admin');
    const replay = catalog.restoreSystemFromZip(backup.buffer, restoreOptions(), 'admin');

    assert.equal(first.system.id, replay.system.id);
    assert.equal(first.system.erpGuid, replay.system.erpGuid);
    assert.equal(replay.operationAlreadyCompleted, true);
    assert.equal(catalog.listSystems({ includeArchived: false }).length, beforeCount + 1);
    assert.equal(
      catalog.catalogDb.prepare(
        'SELECT COUNT(*) AS count FROM catalog_erp_identities WHERE erp_guid = ? AND lifecycle_state = \'ACTIVE\''
      ).get(first.system.erpGuid).count,
      1,
      'the idempotency replay must leave exactly one active ERP identity',
    );

    const beforeConflict = {
      systems: catalog.listSystems({ includeArchived: true }).map((item) => item.id).sort((a, b) => a - b),
      generations: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_path_generations').get().count,
      files: fs.readdirSync(catalog.systemsDir).sort(),
    };
    assert.throws(
      () => catalog.restoreSystemFromZip(otherBackup.buffer, restoreOptions(), 'admin'),
      (error) => error.code === 'IDEMPOTENCY_KEY_REUSED',
      'the same operation key cannot be rebound to another archive',
    );
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((item) => item.id).sort((a, b) => a - b), beforeConflict.systems);
    assert.equal(catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_path_generations').get().count, beforeConflict.generations);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeConflict.files);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rejects a generation that becomes stale after reservation and before publication', { timeout: 30_000 }, async () => {
  const dataDir = tempDir('entry-ac08-stale-restore-generation-');
  let catalog = null;
  let injectStaleGeneration = false;
  let injectedGenerationId = null;
  const storageTrustAuditor = {
    dataDir,
    auditTargets(targets, { optionalTargets = [] } = {}) {
      if (injectStaleGeneration && !injectedGenerationId) {
        const generation = catalog.catalogDb.prepare(
          "SELECT generation_id AS generationId FROM catalog_path_generations WHERE lifecycle_state = 'provisioning' ORDER BY created_at DESC LIMIT 1"
        ).get();
        assert.ok(generation, 'restore must reserve a generation before auditing its target inventory');
        injectedGenerationId = generation.generationId;
        catalog.catalogDb.prepare(
          "UPDATE catalog_path_claims SET claim_state = 'released' WHERE generation_id = ? AND claim_state = 'reserved'"
        ).run(injectedGenerationId);
        catalog.catalogDb.prepare(
          "UPDATE catalog_path_generations SET lifecycle_state = 'retired', terminal_metadata_json = ? WHERE generation_id = ? AND lifecycle_state = 'provisioning'"
        ).run(JSON.stringify({ testStaleGeneration: true }), injectedGenerationId);
      }
      return auditCatalogStorageTargets({
        dataDir,
        targets,
        optionalTargets,
        inspectObject: () => Object.freeze({ verified: true }),
      });
    },
  };

  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true, storageTrustAuditor });
    const source = catalog.createSystem({ name: 'AC08 Stale Generation Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);
    const beforeSystemIds = catalog.listSystems({ includeArchived: true }).map((item) => item.id).sort((a, b) => a - b);
    const beforeFiles = fs.readdirSync(catalog.systemsDir).sort();
    injectStaleGeneration = true;

    assert.throws(
      () => catalog.restoreSystemFromZip(backup.buffer, restoreOptions('ac08-stale-generation'), 'admin'),
      (error) => error.status === 409 && /path generation is not in the provisioning state/i.test(error.message),
      'a restore must revalidate its exact generation before the first target write',
    );

    assert.ok(injectedGenerationId, 'the test must invalidate the generation after restore reservation');
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((item) => item.id).sort((a, b) => a - b), beforeSystemIds);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeFiles);
    const generation = catalog.catalogDb.prepare(
      'SELECT lifecycle_state FROM catalog_path_generations WHERE generation_id = ?'
    ).get(injectedGenerationId);
    assert.equal(generation.lifecycle_state, 'retired');
    const journal = catalog.catalogDb.prepare(
      'SELECT phase, disposition FROM catalog_restore_operations WHERE generation_id = ?'
    ).get(injectedGenerationId);
    assert.equal(journal.phase, 'manual_repair', 'the journal must preserve the rejected stale-generation outcome for explicit repair');
    assert.equal(journal.disposition, 'cleanup_incomplete_or_unverified_manual_repair');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
