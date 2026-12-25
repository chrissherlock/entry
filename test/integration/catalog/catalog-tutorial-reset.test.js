import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog, MAX_TUTORIAL_RESET_BATCH_SIZE } from '../../../src/models/catalog/catalog.js';
import { auditCatalogStorageTargets } from '../../../scripts/catalog-storage-trust.mjs';
import { applyCatalogErpIdentityMigrationV1 } from '../../../src/models/catalog/erp-identity-migration.js';

function createCatalogForDeletionFixture(tmpDir, options = {}) {
  return createCatalog(tmpDir, { skipAutoSeed: true, ...options });
}

function applyIdentityMigration(catalog) {
  return applyCatalogErpIdentityMigrationV1(catalog.catalogDb);
}

function catalogAdminActor(username = 'admin', id = 1) {
  return {
    kind: 'catalog_admin',
    principalId: 'catalog-admin:' + id,
    catalogUserId: id,
    username,
    authMethod: 'test-catalog-session',
  };
}

function tutorialActor(activeSystemId, userId = 7) {
  return {
    kind: 'tutorial_user',
    principalId: 'tutorial-user:' + activeSystemId + ':' + userId,
    userId,
    activeSystemId,
    username: 'tutorial-user',
    authMethod: 'test-system-session',
  };
}

test('#661: Catalog reset retires only selected tutorial registrations and leaves PENDING cleanup jobs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tut-reset-'));
  let catalog = null;
  try {
    catalog = createCatalogForDeletionFixture(tmpDir);
    const realSys = catalog.createSystem({
      name: 'My Real Business',
      currency: 'AUD',
      accountingMethod: 'accrual',
      provisionModulesNow: false,
    });
    const tutSys = catalog.createSystem({
      name: 'Tutorial: Mazo Resells (Year 1)',
      currency: 'AUD',
      accountingMethod: 'accrual',
      isTutorial: true,
      provisionModulesNow: false,
    });
    assert.ok(catalog.getSystemById(realSys.id));
    assert.ok(catalog.getSystemById(tutSys.id));

    // Toggle tutorial flag on an existing system cleanly
    const marked = catalog.setSystemTutorial(realSys.id, true, 'admin');
    assert.equal(marked.isTutorial, true);
    const unmarked = catalog.setSystemTutorial(realSys.id, false, 'admin');
    assert.equal(unmarked.isTutorial, false);

    applyIdentityMigration(catalog);
    const res = catalog.resetTutorialSystems('admin', { authority: 'catalog-admin', allTutorials: true, actor: catalogAdminActor() });
    assert.equal(res.ok, true);
    assert.equal(res.deletedCount, 1);
    assert.deepEqual(res.deletedNames, ['Tutorial: Mazo Resells (Year 1)']);

    // The Catalog identity is retired immediately; physical cleanup remains a durable PENDING job.
    assert.equal(catalog.getSystemById(tutSys.id), null);
    assert.equal(catalog.catalogDb.prepare(
      "SELECT status FROM catalog_cleanup_jobs WHERE erp_guid = ?"
    ).get(tutSys.erpGuid).status, 'PENDING');
    assert.equal(catalog.pathReservations.read({ generationId: tutSys.pathGenerationId, erpGuid: tutSys.erpGuid }).lifecycleState, 'cleanup_pending');
    assert.ok(catalog.getSystemById(realSys.id));
  } finally {
    await catalog?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('tutorial self-service reset is limited to the exact active marked tutorial system', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tut-self-service-'));
  let catalog = null;
  try {
    catalog = createCatalogForDeletionFixture(tmpDir);
    const first = catalog.createSystem({ name: 'Tutorial One', isTutorial: true, provisionModulesNow: false });
    const second = catalog.createSystem({ name: 'Tutorial Two', isTutorial: true, provisionModulesNow: false });
    applyIdentityMigration(catalog);
    const result = catalog.resetTutorialSystems('tutorial-user', {
      authority: 'tutorial-self-service',
      activeSystemId: first.id,
      actor: tutorialActor(first.id),
    });
    assert.equal(result.deletedCount, 1);
    assert.deepEqual(result.deletedNames, ['Tutorial One']);
    assert.equal(catalog.getSystemById(first.id), null);
    assert.ok(catalog.getSystemById(second.id));
  } finally {
    await catalog?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('tutorial self-service rejects missing, mismatched, missing-row and non-tutorial identities', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tut-self-deny-'));
  let catalog = null;
  try {
    catalog = createCatalogForDeletionFixture(tmpDir);
    const tutorial = catalog.createSystem({ name: 'Marked Tutorial', isTutorial: true, provisionModulesNow: false });
    const business = catalog.createSystem({ name: 'Ordinary Business', provisionModulesNow: false });
    applyIdentityMigration(catalog);
    const attempt = (activeSystemId, systemId) => catalog.resetTutorialSystems('tutorial-user', {
      authority: 'tutorial-self-service',
      activeSystemId,
      ...(systemId === undefined ? {} : { systemId }),
      actor: tutorialActor(Number(activeSystemId) || tutorial.id),
    });
    assert.throws(() => attempt(undefined), /active tutorial system/i);
    assert.throws(() => attempt(tutorial.id, business.id), /only their active tutorial/i);
    assert.throws(() => attempt(business.id), /not an eligible Tutorial System/i);
    assert.throws(() => attempt(999999), /not an eligible Tutorial System/i);
    assert.ok(catalog.getSystemById(tutorial.id));
    assert.ok(catalog.getSystemById(business.id));
  } finally {
    await catalog?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('tutorial self-service rejects archived and legacy-name-only tutorial candidates', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tut-self-legacy-'));
  let catalog = null;
  try {
    catalog = createCatalogForDeletionFixture(tmpDir);
    // Keep an ordinary active bookkeeping system so the Catalog's archive
    // invariant is satisfied while exercising the archived-tutorial guard.
    catalog.createSystem({ name: 'Ordinary Business', provisionModulesNow: false });
    const archived = catalog.createSystem({ name: 'Archived Tutorial', isTutorial: true, provisionModulesNow: false });
    catalog.setSystemArchived(archived.id, true, 'admin');
    const legacy = catalog.createSystem({ name: 'Mazo Resells legacy label', provisionModulesNow: false });
    const legacyPrefix = catalog.createSystem({ name: 'Tutorial: Legacy Prefix', provisionModulesNow: false });
    assert.equal(legacy.isTutorial, false, 'a Mazo Resells name must not set tutorial authority');
    assert.equal(legacyPrefix.isTutorial, false, 'a Tutorial: prefix must not set tutorial authority');
    // Names are descriptive only; tutorial authority comes from the explicit marker.
    applyIdentityMigration(catalog);
    assert.throws(() => catalog.resetTutorialSystems('tutorial-user', {
      authority: 'tutorial-self-service',
      activeSystemId: archived.id,
      actor: tutorialActor(archived.id),
    }), /not an eligible Tutorial System/i);
    applyIdentityMigration(catalog);
    assert.throws(() => catalog.resetTutorialSystems('tutorial-user', {
      authority: 'tutorial-self-service',
      activeSystemId: legacy.id,
      actor: tutorialActor(legacy.id),
    }), /not an eligible Tutorial System/i);
    applyIdentityMigration(catalog);
    assert.throws(() => catalog.resetTutorialSystems('tutorial-user', {
      authority: 'tutorial-self-service',
      activeSystemId: legacyPrefix.id,
      actor: tutorialActor(legacyPrefix.id),
    }), /not an eligible Tutorial System/i);
    assert.ok(catalog.getSystemById(archived.id));
    assert.ok(catalog.getSystemById(legacy.id));
    assert.ok(catalog.getSystemById(legacyPrefix.id));
  } finally {
    await catalog?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('tutorial reset rejects empty, whitespace-only and non-string trusted audit actors', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tut-invalid-actor-'));
  let catalog = null;
  try {
    catalog = createCatalogForDeletionFixture(tmpDir);
    const tutorial = catalog.createSystem({
      name: 'Actor Validation Tutorial',
      isTutorial: true,
      provisionModulesNow: false,
    });

    for (const actor of ['', '   ', null, 42]) {
      assert.throws(
        () => catalog.resetTutorialSystems(actor, {
          authority: 'catalog-admin',
          systemId: tutorial.id,
        }),
        /trusted audit actor/i,
        `actor ${String(actor)} must be rejected before reset`
      );
      assert.ok(
        catalog.getSystemById(tutorial.id),
        `tutorial must remain intact when actor ${String(actor)} is invalid`
      );
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('tutorial reset requires explicit authority and Catalog admin batch confirmation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tut-explicit-authority-'));
  let catalog = null;
  try {
    catalog = createCatalogForDeletionFixture(tmpDir);
    const tutorial = catalog.createSystem({ name: 'Admin Tutorial', isTutorial: true, provisionModulesNow: false });
    applyIdentityMigration(catalog);
    assert.throws(() => catalog.resetTutorialSystems('admin'), /explicit tutorial reset authority/i);
    applyIdentityMigration(catalog);
    assert.throws(() => catalog.resetTutorialSystems('admin', { authority: 'catalog-admin', actor: catalogAdminActor() }), /explicit system ID or allTutorials confirmation/i);
    assert.ok(catalog.getSystemById(tutorial.id));
    applyIdentityMigration(catalog);
    const result = catalog.resetTutorialSystems('admin', {
      authority: 'catalog-admin',
      allTutorials: true,
      actor: catalogAdminActor(),
    });
    assert.equal(result.deletedCount, 1);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('Catalog Administrator must explicitly opt in before resetting archived tutorials', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tut-reset-archived-'));
  let catalog = null;
  try {
    catalog = createCatalogForDeletionFixture(tmpDir);
    const active = catalog.createSystem({ name: 'Active Tutorial', isTutorial: true, provisionModulesNow: false });
    const archived = catalog.createSystem({ name: 'Archived Tutorial', isTutorial: true, provisionModulesNow: false });
    catalog.setSystemArchived(archived.id, true, 'admin');

    applyIdentityMigration(catalog);
    const defaultBatch = catalog.resetTutorialSystems('admin', {
      authority: 'catalog-admin',
      allTutorials: true,
      actor: catalogAdminActor(),
    });
    assert.equal(defaultBatch.deletedCount, 1);
    assert.equal(catalog.getSystemById(active.id), null);
    assert.ok(catalog.getSystemById(archived.id), 'archived tutorial must be excluded by default');

    applyIdentityMigration(catalog);
    const optedInBatch = catalog.resetTutorialSystems('admin', {
      authority: 'catalog-admin',
      allTutorials: true,
      includeArchived: true,
      actor: catalogAdminActor(),
    });
    assert.equal(optedInBatch.deletedCount, 1);
    assert.equal(catalog.getSystemById(archived.id), null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('#661: tutorial-all idempotency rejects a changed target set after a new tutorial is created', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tut-reset-idempotency-'));
  let catalog = null;
  try {
    catalog = createCatalogForDeletionFixture(tmpDir);
    const original = catalog.createSystem({
      name: 'Original Idempotent Tutorial',
      isTutorial: true,
      provisionModulesNow: false,
    });
    // Pre-create an ordinary system so this test stays within #661 and does
    // not depend on the separate #649 post-migration identity-registration work.
    const added = catalog.createSystem({
      name: 'Tutorial Added After Initial Batch',
      isTutorial: false,
      provisionModulesNow: false,
    });
    applyIdentityMigration(catalog);
    const initial = catalog.resetTutorialSystems('admin', {
      authority: 'catalog-admin',
      allTutorials: true,
      actor: catalogAdminActor(),
      idempotencyKey: 'tutorial-all-target-set',
    });
    assert.equal(initial.deletedCount, 1);
    assert.equal(catalog.getSystemById(original.id), null);

    catalog.setSystemTutorial(added.id, true, 'admin');
    assert.throws(
      () => catalog.resetTutorialSystems('admin', {
        authority: 'catalog-admin',
        allTutorials: true,
        actor: catalogAdminActor(),
        idempotencyKey: 'tutorial-all-target-set',
      }),
      (error) => error.code === 'IDEMPOTENCY_KEY_REUSED'
    );
    assert.ok(catalog.getSystemById(added.id), 'a changed all-tutorials target set must not be silently replayed or deleted');
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_deletion_operations'
    ).get().count), 1);
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_cleanup_jobs'
    ).get().count), 1);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('#857: exactly 16 selected Tutorial Systems are accepted as one atomic batch', async () => {
  const tmpDir = makeTempDir('entry-tutorial-reset-limit-exact-');
  let catalog = null;
  let listenerCalls = 0;
  let wakeCalls = 0;
  try {
    catalog = createCatalogForDeletionFixture(tmpDir, {
      onCleanupJobsAvailable() { wakeCalls += 1; },
    });
    const systems = Array.from({ length: MAX_TUTORIAL_RESET_BATCH_SIZE }, (_, index) =>
      catalog.createSystem({
        name: 'Tutorial Batch Limit ' + (index + 1),
        isTutorial: true,
        provisionModulesNow: false,
      }, 'admin')
    );
    applyIdentityMigration(catalog);
    catalog.onSystemDeleted(() => { listenerCalls += 1; });

    const result = catalog.resetTutorialSystems('admin', {
      authority: 'catalog-admin',
      allTutorials: true,
      idempotencyKey: 'tutorial-batch-exact-limit-16',
    });

    assert.equal(MAX_TUTORIAL_RESET_BATCH_SIZE, 16);
    assert.equal(result.deletedCount, 16);
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_deletion_operations'
    ).get().count), 1);
    assert.equal(Number(catalog.catalogDb.prepare(
      "SELECT COUNT(*) AS count FROM catalog_cleanup_jobs WHERE status = 'PENDING'"
    ).get().count), 16);
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_cleanup_manifests'
    ).get().count), 16);
    assert.ok(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_cleanup_progress'
    ).get().count) >= 16);
    assert.equal(Number(catalog.catalogDb.prepare(
      "SELECT COUNT(*) AS count FROM catalog_audit_events WHERE action = 'tutorial.factory_reset'"
    ).get().count), 16);
    assert.equal(listenerCalls, 16);
    assert.equal(wakeCalls, 1);

    for (const system of systems) {
      const generation = catalog.pathReservations.read({
        generationId: system.pathGenerationId,
        erpGuid: system.erpGuid,
      });
      assert.equal(generation.lifecycleState, 'cleanup_pending');
      assert.ok(generation.claims.every((claim) => claim.state === 'cleanup_pending'));
      assert.equal(catalog.catalogDb.prepare(
        'SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?'
      ).get(system.erpGuid).lifecycle_state, 'TOMBSTONED');
      assert.ok(fs.existsSync(path.join(tmpDir, 'systems', system.dbFilename)));
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('#857: 17 selected Tutorial Systems reject before cleanup-plan trust preflight or writes', async () => {
  const tmpDir = makeTempDir('entry-tutorial-reset-limit-over-');
  let catalog = null;
  let auditCalls = 0;
  let rejectPreflight = false;
  let listenerCalls = 0;
  let wakeCalls = 0;
  try {
    catalog = createCatalogForDeletionFixture(tmpDir, {
      requireStorageTrust: true,
      onCleanupJobsAvailable() { wakeCalls += 1; },
      storageTrustAuditor: {
        dataDir: tmpDir,
        auditTargets(targets) {
          auditCalls += 1;
          if (rejectPreflight) throw new Error('oversized tutorial batch must not reach trust preflight');
          return auditCatalogStorageTargets({
            dataDir: tmpDir,
            targets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
    });
    const systems = Array.from({ length: MAX_TUTORIAL_RESET_BATCH_SIZE + 1 }, (_, index) =>
      catalog.createSystem({
        name: 'Tutorial Batch Oversize ' + (index + 1),
        isTutorial: true,
        provisionModulesNow: false,
      }, 'admin')
    );
    applyIdentityMigration(catalog);
    catalog.onSystemDeleted(() => { listenerCalls += 1; });
    auditCalls = 0;
    rejectPreflight = true;

    assert.throws(
      () => catalog.resetTutorialSystems('admin', {
        authority: 'catalog-admin',
        allTutorials: true,
        idempotencyKey: 'tutorial-batch-over-limit-17',
      }),
      (error) => {
        assert.equal(error.code, 'TUTORIAL_RESET_BATCH_TOO_LARGE');
        assert.equal(error.status, 400);
        assert.deepEqual(error.details, { maximum: 16, selectedCount: 17 });
        assert.match(error.message, /17.*16/);
        assert.doesNotMatch(JSON.stringify(error.details), /Tutorial Batch Oversize/);
        return true;
      }
    );

    assert.equal(auditCalls, 0, 'limit rejection must precede cleanup-plan trust preflight');
    assert.equal(listenerCalls, 0);
    assert.equal(wakeCalls, 0);
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM systems'
    ).get().count), 17);
    for (const table of [
      'catalog_deletion_operations',
      'catalog_cleanup_jobs',
      'catalog_cleanup_manifests',
      'catalog_cleanup_progress',
    ]) {
      assert.equal(Number(catalog.catalogDb.prepare(
        'SELECT COUNT(*) AS count FROM ' + table
      ).get().count), 0, table + ' must remain untouched');
    }
    assert.equal(Number(catalog.catalogDb.prepare(
      "SELECT COUNT(*) AS count FROM catalog_audit_events WHERE action = 'tutorial.factory_reset'"
    ).get().count), 0);
    for (const system of systems) {
      assert.equal(catalog.catalogDb.prepare(
        'SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?'
      ).get(system.erpGuid).lifecycle_state, 'ACTIVE');
      const generation = catalog.pathReservations.read({
        generationId: system.pathGenerationId,
        erpGuid: system.erpGuid,
      });
      assert.equal(generation.lifecycleState, 'active');
      assert.ok(generation.claims.every((claim) => claim.state === 'active'));
      assert.ok(fs.existsSync(path.join(tmpDir, 'systems', system.dbFilename)));
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('#857: transaction-boundary batch recheck rejects a changed all-tutorials target set', async () => {
  const tmpDir = makeTempDir('entry-tutorial-reset-limit-recheck-');
  let catalog = null;
  let injectNewTutorial = false;
  let lateTutorial = null;
  let listenerCalls = 0;
  let wakeCalls = 0;
  try {
    catalog = createCatalogForDeletionFixture(tmpDir, {
      requireStorageTrust: true,
      onCleanupJobsAvailable() { wakeCalls += 1; },
      storageTrustAuditor: {
        dataDir: tmpDir,
        auditTargets(targets) {
          if (injectNewTutorial && !lateTutorial) {
            lateTutorial = catalog.createSystem({
              name: 'Tutorial Added During Preflight',
              isTutorial: true,
              provisionModulesNow: false,
            }, 'admin');
          }
          return auditCatalogStorageTargets({
            dataDir: tmpDir,
            targets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
    });
    const initialSystems = Array.from({ length: MAX_TUTORIAL_RESET_BATCH_SIZE }, (_, index) =>
      catalog.createSystem({
        name: 'Tutorial Batch Recheck ' + (index + 1),
        isTutorial: true,
        provisionModulesNow: false,
      }, 'admin')
    );
    applyIdentityMigration(catalog);
    catalog.onSystemDeleted(() => { listenerCalls += 1; });
    injectNewTutorial = true;

    assert.throws(
      () => catalog.resetTutorialSystems('admin', {
        authority: 'catalog-admin',
        allTutorials: true,
        idempotencyKey: 'tutorial-batch-concurrent-addition',
      }),
      (error) => {
        assert.equal(error.code, 'TUTORIAL_RESET_BATCH_TOO_LARGE');
        assert.deepEqual(error.details, { maximum: 16, selectedCount: 17 });
        return true;
      }
    );

    assert.ok(lateTutorial, 'the injected concurrent tutorial must be created during preflight');
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM systems'
    ).get().count), 17);
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_deletion_operations'
    ).get().count), 0);
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_cleanup_jobs'
    ).get().count), 0);
    assert.equal(Number(catalog.catalogDb.prepare(
      "SELECT COUNT(*) AS count FROM catalog_audit_events WHERE action = 'tutorial.factory_reset'"
    ).get().count), 0);
    assert.equal(listenerCalls, 0);
    assert.equal(wakeCalls, 0);
    for (const system of [...initialSystems, lateTutorial]) {
      assert.ok(catalog.getSystemById(system.id), 'all selected and concurrently added systems remain registered');
      assert.equal(catalog.catalogDb.prepare(
        'SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?'
      ).get(system.erpGuid).lifecycle_state, 'ACTIVE');
      const generation = catalog.pathReservations.read({
        generationId: system.pathGenerationId,
        erpGuid: system.erpGuid,
      });
      assert.equal(generation.lifecycleState, 'active');
      assert.ok(generation.claims.every((claim) => claim.state === 'active'));
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
