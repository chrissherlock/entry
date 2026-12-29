import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { applyCatalogErpIdentityMigrationV1 } from '../../../src/models/catalog/erp-identity-migration.js';

function createCatalogForDeletionFixture(tmpDir, options = {}) {
  return createCatalog(tmpDir, { skipAutoSeed: true, ...options });
}

function measureFixturePhase(phase, operation) {
  const target = process.env.ENTRY_TEST_FIXTURE_TIMING_FILE;
  if (!target) return operation();
  const startedAt = performance.now();
  try {
    return operation();
  } finally {
    fs.appendFileSync(target, `${JSON.stringify({
      test: 'tutorial-reset-16-system-boundary',
      phase,
      totalMs: Number((performance.now() - startedAt).toFixed(3)),
    })}\n`);
  }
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


test('#857: all-tutorials reset enforces the 16-system cap on both sides of the boundary', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tut-reset-batch-limit-'));
  let catalog = null;
  let auditCalls = 0;
  let listenerCalls = 0;
  let wakeCalls = 0;
  try {
    catalog = measureFixturePhase('createCatalog', () => createCatalogForDeletionFixture(tmpDir, {
      storageTrustAuditor: {
        dataDir: tmpDir,
        auditTargets() {
          auditCalls += 1;
          return Object.freeze({ manifest: Object.freeze([]) });
        },
      },
      onCleanupJobsAvailable() { wakeCalls += 1; },
    }));
    const business = measureFixturePhase('createOrdinarySystem', () => catalog.createSystem({
      name: 'Batch Limit Ordinary Business',
      provisionModulesNow: false,
    }, 'admin'));
    const tutorials = measureFixturePhase('create17TutorialSystems', () => Array.from({ length: 17 }, (_, index) => catalog.createSystem({
      name: 'Batch Limit Tutorial ' + String(index + 1).padStart(2, '0'),
      isTutorial: true,
      provisionModulesNow: false,
    }, 'admin')));
    catalog.catalogDb.prepare(
      'UPDATE catalog_settings SET default_system_id = ? WHERE id = 1'
    ).run(business.id);
    measureFixturePhase('applyIdentityMigration', () => applyIdentityMigration(catalog));
    catalog.onSystemDeleted(() => { listenerCalls += 1; });
    auditCalls = 0;

    measureFixturePhase('reject17SystemReset', () => assert.throws(
      () => catalog.resetTutorialSystems('admin', {
        authority: 'catalog-admin',
        allTutorials: true,
        actor: catalogAdminActor(),
        idempotencyKey: 'tutorial-reset-batch-limit',
      }),
      (error) => error.code === 'TUTORIAL_RESET_BATCH_TOO_LARGE' &&
        /17 systems/.test(error.message) &&
        /maximum is 16/.test(error.message)
    ));

    assert.equal(auditCalls, 0, 'oversized selection must be rejected before cleanup trust preflight');
    assert.equal(listenerCalls, 0, 'no deletion listener may run');
    assert.equal(wakeCalls, 0, 'cleanup worker must not be woken');
    assert.equal(catalog.catalogDb.prepare(
      'SELECT default_system_id FROM catalog_settings WHERE id = 1'
    ).get().default_system_id, business.id, 'default system pointer must remain unchanged');
    for (const table of [
      'catalog_deletion_operations',
      'catalog_cleanup_jobs',
      'catalog_cleanup_manifests',
      'catalog_cleanup_manifest_entries',
      'catalog_cleanup_progress',
    ]) {
      assert.equal(Number(catalog.catalogDb.prepare(
        'SELECT COUNT(*) AS count FROM ' + table
      ).get().count), 0, table + ' must remain empty');
    }
    assert.equal(Number(catalog.catalogDb.prepare(
      "SELECT COUNT(*) AS count FROM catalog_audit_events WHERE action = 'tutorial.factory_reset'"
    ).get().count), 0, 'no tutorial-reset audit event may be written');
    for (const tutorial of tutorials) {
      assert.ok(catalog.getSystemById(tutorial.id), 'every selected tutorial registration must remain');
      assert.equal(catalog.catalogDb.prepare(
        'SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?'
      ).get(tutorial.erpGuid).lifecycle_state, 'ACTIVE');
      assert.equal(catalog.pathReservations.read({
        generationId: tutorial.pathGenerationId,
        erpGuid: tutorial.erpGuid,
      }).lifecycleState, 'active');
      assert.ok(fs.existsSync(path.join(tmpDir, 'systems', tutorial.dbFilename)));
    }

    // Reclassify one target as an ordinary system; the remaining 16 form an
    // exact-boundary all-tutorials request using the same isolated Catalog.
    catalog.setSystemTutorial(tutorials[16].id, false, 'admin');
    const result = measureFixturePhase('accept16SystemReset', () => catalog.resetTutorialSystems('admin', {
      authority: 'catalog-admin',
      allTutorials: true,
      actor: catalogAdminActor(),
      idempotencyKey: 'tutorial-reset-batch-limit-exact',
    }));

    assert.equal(result.deletedCount, 16);
    assert.equal(result.cleanupJobIds.length, 16);
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_deletion_operations'
    ).get().count), 1, 'one request-level operation must represent the complete batch');
    assert.equal(Number(catalog.catalogDb.prepare(
      "SELECT COUNT(*) AS count FROM catalog_cleanup_jobs WHERE status = 'PENDING'"
    ).get().count), 16, 'one durable PENDING job must be created per target');
    assert.equal(Number(catalog.catalogDb.prepare(
      "SELECT COUNT(*) AS count FROM catalog_audit_events WHERE action = 'tutorial.factory_reset'"
    ).get().count), 16, 'one target-specific audit event must be created per target');
    assert.equal(catalog.catalogDb.prepare(
      'SELECT default_system_id FROM catalog_settings WHERE id = 1'
    ).get().default_system_id, business.id, 'unselected default system must remain selected');
    assert.ok(catalog.getSystemById(business.id), 'ordinary business system must remain untouched');
    assert.ok(catalog.getSystemById(tutorials[16].id), 'the seventeenth, now ordinary system must remain untouched');
    for (const tutorial of tutorials.slice(0, 16)) {
      assert.equal(catalog.getSystemById(tutorial.id), null, 'every selected tutorial registration must be retired');
      assert.equal(catalog.pathReservations.read({
        generationId: tutorial.pathGenerationId,
        erpGuid: tutorial.erpGuid,
      }).lifecycleState, 'cleanup_pending');
      assert.ok(
        fs.existsSync(path.join(tmpDir, 'systems', tutorial.dbFilename)),
        'request-side intent must leave physical cleanup to the #656 worker'
      );
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
