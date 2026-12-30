import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { auditCatalogStorageTargets } from '../../../scripts/catalog-storage-trust.mjs';
import { applyCatalogErpIdentityMigrationV1 } from '../../../src/models/catalog/erp-identity-migration.js';

function makeTempDir(prefix) {
  // Catalog trust auditors are bound to the canonical DATA_DIR. macOS commonly
  // exposes temporary paths through /var while realpath resolves /private/var.
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function createCatalogForDeletionFixture(dataDir, options = {}) {
  return createCatalog(dataDir, options);
}

function applyIdentityMigration(catalog) {
  return applyCatalogErpIdentityMigrationV1(catalog.catalogDb);
}

function installSqliteIteratorTracker(activeIterators, redactSql) {
  const probeDb = new DatabaseSync(':memory:');
  const statementPrototype = Object.getPrototypeOf(probeDb.prepare('SELECT 1'));
  const originalIterate = statementPrototype.iterate;
  let nextIteratorId = 0;
  statementPrototype.iterate = function (...args) {
    const iterator = originalIterate.apply(this, args);
    const id = ++nextIteratorId;
    const record = {
      id,
      sql: redactSql(this.sourceSQL || this.expandedSQL || '<unknown SQL>'),
      startedAt: Date.now(),
      steps: 0,
    };
    activeIterators.set(id, record);
    return {
      next(...nextArgs) {
        let result;
        try {
          result = iterator.next(...nextArgs);
        } catch (error) {
          activeIterators.delete(id);
          throw error;
        }
        record.steps += 1;
        if (result.done) activeIterators.delete(id);
        return result;
      },
      return(...returnArgs) {
        try {
          return iterator.return?.(...returnArgs) ?? { done: true };
        } finally {
          activeIterators.delete(id);
        }
      },
      [Symbol.iterator]() { return this; },
    };
  };
  probeDb.close();
  return () => {
    statementPrototype.iterate = originalIterate;
  };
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

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 1) {
test('#661: deletion commits durable PENDING cleanup intent without performing filesystem removal', async () => {
  const dataDir = makeTempDir('entry-delete-cleanup-');
  let catalog = null;
  try {
    catalog = createCatalogForDeletionFixture(dataDir, { skipAutoSeed: true });
    const sys = catalog.createSystem({ name: 'Disposable Corp' }, 'admin');
    catalog.getSystemContext(sys.slug);

    const originalGenerationId = sys.pathGenerationId;
    const erpDir = path.join(dataDir, 'erps', sys.erpGuid);
    assert.ok(fs.existsSync(erpDir), 'erpDir should exist before delete');

    const leasingDir = path.join(dataDir, 'apps', 'leasing');
    fs.mkdirSync(leasingDir, { recursive: true });
    const leasingDbPath = path.join(leasingDir, `${sys.slug}.db`);
    fs.writeFileSync(leasingDbPath, 'placeholder');
    const receivablesDir = path.join(dataDir, 'apps', 'receivables');
    fs.mkdirSync(receivablesDir, { recursive: true });
    const receivablesDbPath = path.join(receivablesDir, `${sys.slug}.db`);
    fs.writeFileSync(receivablesDbPath, 'receivables-placeholder');
    fs.writeFileSync(`${receivablesDbPath}-wal`, 'wal-placeholder');
    fs.writeFileSync(`${receivablesDbPath}-shm`, 'shm-placeholder');

    const modsBefore = catalog.catalogDb
      .prepare('SELECT COUNT(*) AS cnt FROM erp_modules WHERE erp_guid = ?')
      .get(sys.erpGuid).cnt;
    assert.ok(Number(modsBefore) > 0, 'erp_modules rows should exist before delete');

    let listenerSlug = null;
    catalog.onSystemDeleted((slug) => {
      listenerSlug = slug;
    });

    // Now test resetTutorialSystems cleanup as well
    const tut = catalog.createSystem(
      { name: 'Tutorial: Cleanup Test', isTutorial: true },
      'admin'
    );
    catalog.getSystemContext(tut.slug);
    const tutorialGenerationId = tut.pathGenerationId;
    const tutErpDir = path.join(dataDir, 'erps', tut.erpGuid);
    const tutLoanDir = path.join(dataDir, 'apps', 'loans');
    fs.mkdirSync(tutLoanDir, { recursive: true });
    const tutLoanDb = path.join(tutLoanDir, `${tut.slug}.db`);
    fs.writeFileSync(tutLoanDb, 'placeholder');

    applyIdentityMigration(catalog);
    const deleted = catalog.deleteSystem(sys.id, 'admin', {
      actor: catalogAdminActor(),
      idempotencyKey: 'system-cleanup-delete-1',
    });

    assert.equal(listenerSlug, sys.slug, 'onSystemDeleted callback must fire after commit');
    assert.equal(catalog.getSystemById(sys.id), null, 'the operational system row must be retired');
    assert.equal(fs.existsSync(erpDir), true, 'filesystem cleanup must remain pending for #656');
    assert.equal(fs.existsSync(leasingDbPath), true, 'satellite database must remain until the worker runs');
    assert.equal(fs.existsSync(receivablesDbPath), true, 'Receivables database must remain until the worker runs');
    assert.equal(fs.existsSync(`${receivablesDbPath}-wal`), true, 'Receivables WAL must remain until the worker runs');
    assert.equal(fs.existsSync(`${receivablesDbPath}-shm`), true, 'Receivables SHM must remain until the worker runs');
    const modsAfter = catalog.catalogDb
      .prepare('SELECT COUNT(*) AS cnt FROM erp_modules WHERE erp_guid = ?')
      .get(sys.erpGuid).cnt;
    assert.equal(Number(modsAfter), 0, 'operational erp_modules rows must be retired');
    const deletedGeneration = catalog.pathReservations.read({ generationId: originalGenerationId, erpGuid: sys.erpGuid });
    assert.equal(deletedGeneration.lifecycleState, 'cleanup_pending');
    assert.ok(deletedGeneration.claims.every((claim) => claim.state === 'cleanup_pending'));
    assert.equal(deleted.cleanupStatus, 'PENDING');
    assert.equal(catalog.catalogDb.prepare(
      "SELECT status FROM catalog_cleanup_jobs WHERE cleanup_job_id = ?"
    ).get(deleted.cleanupJobId).status, 'PENDING');
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_cleanup_manifest_entries WHERE cleanup_job_id = ?'
    ).get(deleted.cleanupJobId).count), deletedGeneration.claims.length);
    assert.equal(Number(catalog.catalogDb.prepare(
      "SELECT COUNT(*) AS count FROM catalog_cleanup_progress WHERE cleanup_job_id = ? AND status = 'PENDING'"
    ).get(deleted.cleanupJobId).count), deletedGeneration.claims.length);
    assert.equal(catalog.catalogDb.prepare(
      'SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(sys.erpGuid).lifecycle_state, 'TOMBSTONED');


    applyIdentityMigration(catalog);
    const resetRes = catalog.resetTutorialSystems('admin', {
      authority: 'catalog-admin',
      systemId: tut.id,
      actor: catalogAdminActor(),
      idempotencyKey: 'tutorial-reset-1',
    });
    assert.equal(resetRes.deletedCount, 1);
    assert.equal(catalog.getSystemById(tut.id), null, 'tutorial operational row must be retired');
    assert.equal(fs.existsSync(tutErpDir), true, 'tutorial filesystem cleanup remains pending');
    assert.equal(fs.existsSync(tutLoanDb), true, 'tutorial satellite DB remains until the worker runs');
    const tutorialGeneration = catalog.pathReservations.read({ generationId: tutorialGenerationId, erpGuid: tut.erpGuid });
    assert.equal(tutorialGeneration.lifecycleState, 'cleanup_pending');
    assert.ok(tutorialGeneration.claims.every((claim) => claim.state === 'cleanup_pending'));
    assert.equal(resetRes.cleanupStatus, 'PENDING');

  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 1) {
test('Issue #780: deleteSystem preflights before Catalog rows, listeners, or files change', async () => {
  const dataDir = makeTempDir('entry-delete-preflight-');
  let catalog = null;
  let listenerCalled = false;
  const unsafe = new Error('unsafe late Catalog descendant');
  try {
    catalog = createCatalogForDeletionFixture(dataDir, {
      skipAutoSeed: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets) {
          assert.ok(targets.length > 1);
          throw unsafe;
        },
      },
    });
    const sys = catalog.createSystem({ name: 'Preflight Protected Corp', provisionModulesNow: false }, 'admin');
    const dbPath = path.join(dataDir, 'systems', sys.dbFilename);
    assert.ok(fs.existsSync(dbPath));
    catalog.onSystemDeleted(() => { listenerCalled = true; });

    applyIdentityMigration(catalog);
    assert.throws(() => catalog.deleteSystem(sys.id, 'admin', { actor: catalogAdminActor() }), (error) => error === unsafe);
    assert.ok(catalog.getSystemById(sys.id), 'Catalog row must remain after failed preflight');
    assert.ok(fs.existsSync(dbPath), 'database must remain after failed preflight');
    assert.equal(listenerCalled, false, 'deletion listener must not run before successful preflight');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 1) {
test('Issue #780 AC-20: failed cleanup preflight preserves an outside-root sentinel', async () => {
  const dataDir = makeTempDir('entry-delete-outside-root-sentinel-');
  const outsideSentinel = path.join(path.dirname(dataDir), `${path.basename(dataDir)}-sentinel.txt`);
  const sentinelContents = 'must remain untouched outside DATA_DIR';
  let catalog = null;
  const unsafe = new Error('unsafe late target');
  try {
    fs.writeFileSync(outsideSentinel, sentinelContents, { mode: 0o600 });
    catalog = createCatalogForDeletionFixture(dataDir, {
      skipAutoSeed: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets) {
          assert.ok(targets.length > 1);
          for (const target of targets) {
            const relative = path.relative(dataDir, target);
            assert.ok(
              relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative),
              `cleanup target must remain beneath DATA_DIR: ${target}`
            );
          }
          throw unsafe;
        },
      },
    });
    const sys = catalog.createSystem(
      { name: 'Outside Root Sentinel Corp', provisionModulesNow: false },
      'admin'
    );
    const dbPath = path.join(dataDir, 'systems', sys.dbFilename);

    applyIdentityMigration(catalog);
    assert.throws(() => catalog.deleteSystem(sys.id, 'admin', { actor: catalogAdminActor() }), (error) => error === unsafe);
    assert.ok(catalog.getSystemById(sys.id), 'Catalog row must remain after failed preflight');
    assert.ok(fs.existsSync(dbPath), 'Books database must remain after failed preflight');
    assert.equal(fs.readFileSync(outsideSentinel, 'utf8'), sentinelContents);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideSentinel, { force: true });
  }
});


}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 1) {
test('Issue #780: tutorial reset preflights every system before deleting the first', async () => {
  const dataDir = makeTempDir('entry-tutorial-preflight-');
  let catalog = null;
  let calls = 0;
  const unsafe = new Error('unsafe second tutorial target');
  try {
    catalog = createCatalogForDeletionFixture(dataDir, {
      skipAutoSeed: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets() {
          calls += 1;
          if (calls === 2) throw unsafe;
          return Object.freeze({ manifest: Object.freeze([]) });
        },
      },
    });
    const first = catalog.createSystem({ name: 'Tutorial One', isTutorial: true, provisionModulesNow: false }, 'admin');
    const second = catalog.createSystem({ name: 'Tutorial Two', isTutorial: true, provisionModulesNow: false }, 'admin');
    const firstDb = path.join(dataDir, 'systems', first.dbFilename);
    const secondDb = path.join(dataDir, 'systems', second.dbFilename);

    applyIdentityMigration(catalog);
    assert.throws(() => catalog.resetTutorialSystems('admin', { authority: 'catalog-admin', allTutorials: true, actor: catalogAdminActor() }), (error) => error === unsafe);
    assert.equal(calls, 2, 'both plans must be preflighted before execution');
    assert.ok(catalog.getSystemById(first.id), 'first Catalog row must remain');
    assert.ok(catalog.getSystemById(second.id), 'second Catalog row must remain');
    assert.ok(fs.existsSync(firstDb), 'first database must remain');
    assert.ok(fs.existsSync(secondDb), 'second database must remain');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 1) {
test('Issue #780: destructive cleanup rejects a trust manifest that omits planned targets', async () => {
  const dataDir = makeTempDir('entry-delete-incomplete-manifest-');
  fs.mkdirSync(path.join(dataDir, 'apps'), { mode: 0o700 });
  let catalog = null;
  let auditCalls = 0;
  let rejectManifest = false;
  try {
    catalog = createCatalogForDeletionFixture(dataDir, {
      skipAutoSeed: true,
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets) {
          auditCalls += 1;
          if (!rejectManifest) {
            return auditCatalogStorageTargets({
              dataDir,
              targets,
              inspectObject: () => Object.freeze({ verified: true }),
            });
          }
          return Object.freeze({
            dataDir,
            targetCount: targets.length,
            targetPaths: Object.freeze([]),
            optionalTargets: Object.freeze([]),
            missingTargets: Object.freeze([]),
            inspectedObjectCount: 0,
            manifest: Object.freeze([]),
          });
        },
      },
    });
    const sys = catalog.createSystem({ name: 'Manifest Coverage Corp', provisionModulesNow: false }, 'admin');
    const dbPath = path.join(dataDir, 'systems', sys.dbFilename);
    rejectManifest = true;

    applyIdentityMigration(catalog);
    assert.throws(
      () => catalog.deleteSystem(sys.id, 'admin', { actor: catalogAdminActor('admin') }),
      /does not exactly cover the immutable cleanup plan/
    );
    assert.ok(catalog.getSystemById(sys.id), 'Catalog row must remain after incomplete manifest rejection');
    assert.ok(fs.existsSync(dbPath), 'database must remain after incomplete manifest rejection');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 1) {
test('#661: deletion intent preflights required and optional cleanup targets before commit', async () => {
  const dataDir = makeTempDir('entry-cleanup-optional-targets-');
  let catalog = null;
  let auditCalls = 0;
  let capturedOptionalTargets = null;
  let capturedTargets = null;
  try {
    catalog = createCatalogForDeletionFixture(dataDir, {
      skipAutoSeed: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          auditCalls += 1;
          capturedTargets = targets;
          capturedOptionalTargets = optionalTargets;
          return Object.freeze({});
        },
      },
    });
    const sys = catalog.createSystem({ name: 'Optional Target Corp', provisionModulesNow: false }, 'admin');
    const dbPath = path.join(dataDir, 'systems', sys.dbFilename);
    applyIdentityMigration(catalog);
    catalog.deleteSystem(sys.id, 'admin', { actor: catalogAdminActor('admin') });

    assert.equal(auditCalls, 2, 'initial preflight and pre-commit refresh must both run before intent commit');
    assert.ok(capturedTargets.includes(dbPath));
    assert.ok(!capturedOptionalTargets.includes(dbPath), 'primary Books database is required');
    assert.ok(!capturedOptionalTargets.includes(path.join(dataDir, 'systems', sys.slug)), 'system directory is required');
    assert.ok(capturedOptionalTargets.includes(dbPath + '-wal'));
    assert.ok(capturedOptionalTargets.includes(path.join(dataDir, 'apps', 'leasing')));
    assert.ok(capturedOptionalTargets.every((target) => capturedTargets.includes(target)));
    assert.equal(catalog.getSystemById(sys.id), null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 2) {
test('Issue #783: failed pre-delete trust revalidation aborts deletion before Catalog rows or files change', async () => {
  const dataDir = makeTempDir('entry-cleanup-refresh-failure-');
  let catalog = null;
  let calls = 0;
  const unsafe = new Error('trust changed after closing context');
  try {
    catalog = createCatalogForDeletionFixture(dataDir, {
      skipAutoSeed: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets() {
          calls += 1;
          if (calls === 2) throw unsafe;
          return Object.freeze({});
        },
      },
    });
    const sys = catalog.createSystem({ name: 'Refresh Guard Corp', provisionModulesNow: false }, 'admin');
    const dbPath = path.join(dataDir, 'systems', sys.dbFilename);
    applyIdentityMigration(catalog);
    assert.throws(() => catalog.deleteSystem(sys.id, 'admin', { actor: catalogAdminActor('admin') }), (error) => error === unsafe);
    assert.equal(calls, 2);
    assert.ok(catalog.getSystemById(sys.id), 'Catalog row must remain');
    assert.ok(fs.existsSync(dbPath), 'Books database must remain');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 2) {
test('Issue #780: tutorial reset refreshes every target before deleting the first system', async () => {
  const dataDir = makeTempDir('entry-tutorial-refresh-failure-');
  let catalog = null;
  let calls = 0;
  const unsafe = new Error('second tutorial became unsafe during refresh');
  try {
    catalog = createCatalogForDeletionFixture(dataDir, {
      skipAutoSeed: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets() {
          calls += 1;
          if (calls === 4) throw unsafe;
          return Object.freeze({});
        },
      },
    });
    const first = catalog.createSystem({ name: 'Refresh Tutorial One', isTutorial: true, provisionModulesNow: false }, 'admin');
    const second = catalog.createSystem({ name: 'Refresh Tutorial Two', isTutorial: true, provisionModulesNow: false }, 'admin');
    const firstDb = path.join(dataDir, 'systems', first.dbFilename);
    const secondDb = path.join(dataDir, 'systems', second.dbFilename);

    applyIdentityMigration(catalog);
    assert.throws(() => catalog.resetTutorialSystems('admin', { authority: 'catalog-admin', allTutorials: true, actor: catalogAdminActor() }), (error) => error === unsafe);
    assert.equal(calls, 4, 'both initial preflights and both refreshes must complete before deletion');
    assert.ok(catalog.getSystemById(first.id));
    assert.ok(catalog.getSystemById(second.id));
    assert.ok(fs.existsSync(firstDb));
    assert.ok(fs.existsSync(secondDb));
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 2) {
test('Issue #780: successful multi-system tutorial reset completes every preflight and refresh before deletion', async () => {
  const dataDir = makeTempDir('entry-tutorial-reset-success-');
  let catalog = null;
  let auditCalls = 0;
  try {
    catalog = createCatalogForDeletionFixture(dataDir, {
      skipAutoSeed: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets() {
          auditCalls += 1;
          if (auditCalls === 4) {
            assert.ok(catalog.getSystemById(first.id), 'first row must remain through the final refresh');
            assert.ok(catalog.getSystemById(second.id), 'second row must remain through the final refresh');
            assert.ok(fs.existsSync(firstDb), 'first database must remain through the final refresh');
            assert.ok(fs.existsSync(secondDb), 'second database must remain through the final refresh');
          }
          return Object.freeze({});
        },
      },
    });
    const first = catalog.createSystem({ name: 'Successful Tutorial One', isTutorial: true, provisionModulesNow: false }, 'admin');
    const second = catalog.createSystem({ name: 'Successful Tutorial Two', isTutorial: true, provisionModulesNow: false }, 'admin');
    const firstDb = path.join(dataDir, 'systems', first.dbFilename);
    const secondDb = path.join(dataDir, 'systems', second.dbFilename);

    applyIdentityMigration(catalog);
    const result = catalog.resetTutorialSystems('admin', { authority: 'catalog-admin', allTutorials: true, actor: catalogAdminActor() });

    assert.equal(auditCalls, 4, 'both initial preflights and both pre-commit refreshes must finish before the batch intent commits');
    assert.equal(result.deletedCount, 2);
    assert.deepEqual(new Set(result.deletedNames), new Set([first.name, second.name]));
    assert.equal(catalog.getSystemById(first.id), null);
    assert.equal(catalog.getSystemById(second.id), null);
    assert.equal(fs.existsSync(firstDb), true, 'first tenant files remain for the durable cleanup worker');
    assert.equal(fs.existsSync(secondDb), true, 'second tenant files remain for the durable cleanup worker');
    assert.equal(Number(catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_cleanup_jobs WHERE operation_id = (SELECT operation_id FROM catalog_cleanup_jobs WHERE erp_guid = ? LIMIT 1)').get(first.erpGuid).count), 2);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 2) {
test('Issue #780: production-required cleanup accepts only an exact auditor manifest with explicit optional paths', async () => {
  const dataDir = makeTempDir('entry-cleanup-exact-manifest-');
  fs.mkdirSync(path.join(dataDir, 'apps'), { mode: 0o700 });
  let catalog = null;
  const auditTargetSets = new Map();
  try {
    catalog = createCatalogForDeletionFixture(dataDir, {
      skipAutoSeed: true,
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          const targetSetKey = JSON.stringify([...targets].sort());
          auditTargetSets.set(targetSetKey, (auditTargetSets.get(targetSetKey) || 0) + 1);
          return auditCatalogStorageTargets({
            dataDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
    });
    const sys = catalog.createSystem({ name: 'Exact Manifest Corp', provisionModulesNow: false }, 'admin');
    applyIdentityMigration(catalog);
    const result = catalog.deleteSystem(sys.id, 'admin', { actor: catalogAdminActor('admin') });
    assert.equal(result.deletedId, sys.id);
    assert.ok([...auditTargetSets.entries()].some(([key, count]) => JSON.parse(key).length > 1 && count >= 2), 'the same complete cleanup target set must be audited before commit and during pre-commit refresh');
    assert.equal(catalog.getSystemById(sys.id), null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 2) {
test('Issue #780: production-required cleanup rejects a manifest that understates optional targets', async () => {
  const dataDir = makeTempDir('entry-cleanup-optional-manifest-tamper-');
  fs.mkdirSync(path.join(dataDir, 'apps'), { mode: 0o700 });
  let catalog = null;
  try {
    catalog = createCatalogForDeletionFixture(dataDir, {
      skipAutoSeed: true,
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          const valid = auditCatalogStorageTargets({
            dataDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
          return Object.freeze({
            ...valid,
            optionalTargets: Object.freeze([]),
          });
        },
      },
    });
    const sys = catalog.createSystem({ name: 'Optional Manifest Tamper Corp', provisionModulesNow: false }, 'admin');
    const dbPath = path.join(dataDir, 'systems', sys.dbFilename);
    applyIdentityMigration(catalog);
    assert.throws(
      () => catalog.deleteSystem(sys.id, 'admin', { actor: catalogAdminActor('admin') }),
      /does not exactly cover the immutable cleanup plan/
    );
    assert.ok(catalog.getSystemById(sys.id));
    assert.ok(fs.existsSync(dbPath));
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 2) {
test('Issue #780: production createCatalog refuses unguarded factory calls before filesystem creation', () => {
  const previousNodeEnv = process.env.NODE_ENV;
  try {
    for (const environment of ['production', ' Production ', 'PRODUCTION']) {
      const dataDir = path.join(os.tmpdir(), 'entry-production-catalog-trust-' + process.pid + '-' + environment.trim().toLowerCase().replace(/[^a-z]/g, '') + '-' + Date.now());
      process.env.NODE_ENV = environment;
      assert.throws(
        () => createCatalogForDeletionFixture(dataDir),
        /Production Catalog creation requires a storage trust auditor and mandatory trust enforcement/
      );
      assert.equal(fs.existsSync(dataDir), false, 'refusal must precede DATA_DIR creation for ' + environment);
    }
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 3) {
test('Issue #780: mandatory-trust createCatalog cannot recursively create an unverified DATA_DIR', () => {
  const dataDir = path.join(os.tmpdir(), 'entry-mandatory-trust-missing-' + process.pid + '-' + Date.now());
  assert.throws(
    () => createCatalogForDeletionFixture(dataDir, {
      requireStorageTrust: true,
      storageTrustAuditor: { auditTargets: () => Object.freeze({}) },
    }),
    /requires DATA_DIR to be verified and created before createCatalog/
  );
  assert.equal(fs.existsSync(dataDir), false, 'mandatory-trust factory must not create an unverified path');
});



}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 3) {
test('Issue #780: mandatory-trust createCatalog requires an auditor bound to the exact DATA_DIR', (t) => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-auditor-binding-')));
  const dataDir = path.join(parent, 'catalog');
  const otherDataDir = path.join(parent, 'other');
  fs.mkdirSync(dataDir, { mode: 0o700 });
  fs.mkdirSync(otherDataDir, { mode: 0o700 });
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));

  assert.throws(
    () => createCatalogForDeletionFixture(dataDir, {
      requireStorageTrust: true,
      storageTrustAuditor: { dataDir: otherDataDir, auditTargets: () => Object.freeze({}) },
    }),
    /must be bound to the exact canonical DATA_DIR/
  );
  assert.equal(fs.existsSync(path.join(dataDir, 'catalog.db')), false);
});



}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 3) {
test('Issue #780 AC-32: malformed object-inspector attestation aborts cleanup before Catalog mutation', async () => {
  const dataDir = makeTempDir('entry-cleanup-inspector-attestation-');
  fs.mkdirSync(path.join(dataDir, 'apps'), { mode: 0o700 });
  let catalog = null;
  let rejectedTarget = null;
  let listenerCalled = false;
  try {
    catalog = createCatalogForDeletionFixture(dataDir, {
      skipAutoSeed: true,
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          return auditCatalogStorageTargets({
            dataDir,
            targets,
            optionalTargets,
            inspectObject: ({ target }) => target === rejectedTarget
              ? Object.freeze({ verified: false })
              : Object.freeze({ verified: true }),
          });
        },
      },
    });
    const sys = catalog.createSystem({
      name: 'Inspector Attestation Guard Corp',
      provisionModulesNow: false,
    }, 'admin');
    const dbPath = path.join(dataDir, 'systems', sys.dbFilename);
    assert.ok(fs.existsSync(dbPath));
    catalog.onSystemDeleted(() => { listenerCalled = true; });

    rejectedTarget = dbPath;
    applyIdentityMigration(catalog);
    assert.throws(
      () => catalog.deleteSystem(sys.id, 'admin', { actor: catalogAdminActor('admin') }),
      /did not explicitly verify the object/
    );
    assert.ok(catalog.getSystemById(sys.id), 'Catalog row must remain after inspector rejection');
    assert.ok(fs.existsSync(dbPath), 'Books database must remain after inspector rejection');
    assert.equal(listenerCalled, false, 'deletion listeners must not run after failed trust preflight');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 3) {
test('Issue #780 AC-17: deleting one system preserves other systems in shared satellite directories', async () => {
  const dataDir = makeTempDir('entry-delete-shared-satellite-');
  let catalog = null;
  try {
    catalog = createCatalogForDeletionFixture(dataDir, { skipAutoSeed: true });
    const first = catalog.createSystem({ name: 'Disposable Shared Module Corp' }, 'admin');
    const second = catalog.createSystem({ name: 'Retained Shared Module Corp' }, 'admin');
    const sharedDir = path.join(dataDir, 'apps', 'leasing');
    fs.mkdirSync(sharedDir, { recursive: true, mode: 0o700 });
    const firstDb = path.join(sharedDir, `${first.slug}.db`);
    const secondDb = path.join(sharedDir, `${second.slug}.db`);
    fs.writeFileSync(firstDb, 'first-system-module');
    fs.writeFileSync(secondDb, 'second-system-module');
    fs.writeFileSync(`${secondDb}-wal`, 'second-system-wal');

    applyIdentityMigration(catalog);
    catalog.deleteSystem(first.id, 'admin', { actor: catalogAdminActor('admin') });

    assert.equal(fs.existsSync(firstDb), true, 'selected system module DB remains until the cleanup worker runs');
    assert.equal(fs.readFileSync(firstDb, 'utf8'), 'first-system-module');
    assert.equal(fs.readFileSync(secondDb, 'utf8'), 'second-system-module');
    assert.equal(fs.readFileSync(`${secondDb}-wal`, 'utf8'), 'second-system-wal');
    assert.equal(fs.statSync(sharedDir).isDirectory(), true, 'shared satellite directory must remain');
    assert.ok(catalog.getSystemById(second.id), 'the other system row must remain');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});




}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 3) {
test('Issue #783: deleteSystem cannot overtake an active restore-overwrite generation claim', async () => {
  const dataDir = makeTempDir('entry-delete-vs-restore-claim-');
  let catalog = null;
  try {
    catalog = createCatalogForDeletionFixture(dataDir, { skipAutoSeed: true });
    const system = catalog.createSystem({
      name: 'Restore Claim Protected System',
      provisionModulesNow: false,
    }, 'admin');
    const generation = catalog.pathReservations.read({
      generationId: system.pathGenerationId,
      erpGuid: system.erpGuid,
    });
    const dbPath = path.join(dataDir, 'systems', system.dbFilename);
    const originalDb = fs.readFileSync(dbPath);
    const restoreClaim = catalog.pathReservations.acquireMutationClaim({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      ownerId: 'restore-overwrite-integration-owner',
      mutationKind: 'restore_overwrite',
    });

    applyIdentityMigration(catalog);
    assert.throws(
      () => catalog.deleteSystem(system.id, 'admin', { actor: catalogAdminActor('admin') }),
      (error) => error.code === 'MUTATION_CLAIM_BUSY',
    );
    assert.ok(catalog.getSystemById(system.id), 'system row must remain when a restore claim is live');
    assert.deepEqual(fs.readFileSync(dbPath), originalDb, 'Books database must remain unchanged');
    assert.equal(
      catalog.pathReservations.read({ generationId: generation.generationId, erpGuid: generation.erpGuid }).lifecycleState,
      'active',
    );

    catalog.pathReservations.releaseMutationClaim(restoreClaim);
    applyIdentityMigration(catalog);
    catalog.deleteSystem(system.id, 'admin', { actor: catalogAdminActor('admin') });
    assert.equal(catalog.getSystemById(system.id), null);
    assert.equal(fs.existsSync(dbPath), true, 'tenant storage remains reserved for the asynchronous cleanup worker');
    assert.equal(
      catalog.pathReservations.read({ generationId: generation.generationId, erpGuid: generation.erpGuid }).lifecycleState,
      'cleanup_pending',
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 3) {
test('Issue #783: generation-only cleanup completes after operational system and module rows are removed', async () => {
  const dataDir = makeTempDir('entry-generation-only-cleanup-');
  let catalog = null;
  try {
    catalog = createCatalogForDeletionFixture(dataDir, { skipAutoSeed: true });
    const system = catalog.createSystem({
      name: 'Generation Only Cleanup',
      provisionModulesNow: false,
    }, 'admin');
    const generationId = system.pathGenerationId;
    const erpGuid = system.erpGuid;
    const systemDir = path.join(dataDir, 'systems', system.slug);
    const booksDbPath = path.join(dataDir, 'systems', system.dbFilename);
    const erpDir = path.join(dataDir, 'erps', erpGuid);

    catalog.pathReservations.transition({
      generationId,
      erpGuid,
      action: 'cleanup_pending',
    });
    assert.throws(
      () => catalog.cleanupSystemGeneration({
        generationId,
        erpGuid,
        ownerId: 'too-early-cleanup-worker',
      }),
      (error) => error.code === 'CLEANUP_REGISTRATION_PRESENT',
    );
    assert.ok(catalog.getSystemById(system.id), 'worker must wait until the deletion-intent transaction removes the system row');
    assert.equal(fs.existsSync(booksDbPath), true, 'worker must not touch files while registration rows remain');
    catalog.catalogDb.exec('BEGIN IMMEDIATE');
    try {
      catalog.catalogDb.prepare('DELETE FROM erp_modules WHERE erp_guid = ?').run(erpGuid);
      catalog.catalogDb.prepare('DELETE FROM systems WHERE id = ?').run(system.id);
      catalog.catalogDb.exec('COMMIT');
    } catch (error) {
      catalog.catalogDb.exec('ROLLBACK');
      throw error;
    }
    assert.equal(catalog.getSystemById(system.id), null);

    // Simulate a worker that removed the Books file and crashed before its
    // Catalog progress/retirement commit. The next owner must treat it as an
    // idempotently missing target and finish the same generation.
    fs.rmSync(booksDbPath, { force: true });
    assert.equal(fs.existsSync(booksDbPath), false);

    const retired = catalog.cleanupSystemGeneration({
      generationId,
      erpGuid,
      ownerId: 'durable-cleanup-job-worker-1',
    });
    assert.equal(retired.lifecycleState, 'retired');
    assert.ok(retired.claims.every((claim) => claim.state === 'tombstoned'));
    assert.equal(fs.existsSync(systemDir), false);
    assert.equal(fs.existsSync(booksDbPath), false);
    assert.equal(fs.existsSync(erpDir), false);
    const mutationClaim = catalog.pathReservations.readMutationClaim({ generationId });
    assert.equal(mutationClaim.ownerId, null);
    assert.equal(mutationClaim.fencingToken, 1);

    const retried = catalog.cleanupSystemGeneration({
      generationId,
      erpGuid,
      ownerId: 'durable-cleanup-job-worker-retry',
    });
    assert.equal(retried.lifecycleState, 'retired', 'a retry after terminal commit must be idempotent');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 4) {
test('Issue #783: cleanup quarantines an unexpected target object without deleting it', async () => {
  const dataDir = makeTempDir('entry-cleanup-unexpected-object-');
  let catalog = null;
  try {
    catalog = createCatalogForDeletionFixture(dataDir, { skipAutoSeed: true });
    const system = catalog.createSystem({
      name: 'Tutorial: Unsafe Cleanup Target',
      isTutorial: true,
      provisionModulesNow: false,
    }, 'admin');
    const generationId = system.pathGenerationId;
    const dbPath = path.join(dataDir, 'systems', system.dbFilename);
    fs.rmSync(dbPath, { force: true });
    fs.mkdirSync(dbPath, { mode: 0o700 });

    applyIdentityMigration(catalog);
    const reset = catalog.resetTutorialSystems('admin', {
      authority: 'catalog-admin',
      systemId: system.id,
      actor: catalogAdminActor(),
    });
    assert.equal(reset.deletedCount, 1);
    assert.equal(catalog.getSystemById(system.id), null, 'the deletion-intent transaction retires the tutorial registration');
    assert.equal(fs.lstatSync(dbPath).isDirectory(), true, 'the unexpected target is left untouched for worker quarantine');
    assert.equal(catalog.pathReservations.read({ generationId, erpGuid: system.erpGuid }).lifecycleState, 'cleanup_pending');
    assert.throws(
      () => catalog.cleanupSystemGeneration({ generationId, erpGuid: system.erpGuid, ownerId: 'unsafe-target-worker' }),
      /unsafe symlink or unexpected filesystem object/,
    );
    const generation = catalog.pathReservations.read({ generationId, erpGuid: system.erpGuid });
    assert.equal(generation.lifecycleState, 'manual_repair');
    assert.ok(generation.claims.every((claim) => claim.state === 'manual_repair'));
    assert.equal(catalog.pathReservations.readMutationClaim({ generationId }).ownerId, null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 4) {
test('Issue #783: tutorial reset keeps cleanup retryable when registration-row deletion fails', async () => {
  const dataDir = makeTempDir('entry-tutorial-reset-row-delete-retry-');
  let catalog = null;
  try {
    catalog = createCatalogForDeletionFixture(dataDir, { skipAutoSeed: true });
    const system = catalog.createSystem({
      name: 'Tutorial: Retry After Row Delete Failure',
      isTutorial: true,
      provisionModulesNow: false,
    }, 'admin');
    const generationId = system.pathGenerationId;
    const erpGuid = system.erpGuid;
    const booksDbPath = path.join(dataDir, 'systems', system.dbFilename);
    const systemDir = path.join(dataDir, 'systems', system.slug);
    const triggerName = 'fail_tutorial_reset_module_delete_for_783';

    catalog.catalogDb.exec(`
      CREATE TRIGGER ${triggerName}
      BEFORE DELETE ON erp_modules
      WHEN OLD.erp_guid = '${erpGuid}'
      BEGIN
        SELECT RAISE(ABORT, 'simulated tutorial reset registration deletion failure');
      END;
    `);

    applyIdentityMigration(catalog);
    assert.throws(
      () => catalog.resetTutorialSystems('admin', { authority: 'catalog-admin', systemId: system.id, actor: catalogAdminActor() }),
      /simulated tutorial reset registration deletion failure/,
    );
    assert.ok(catalog.getSystemById(system.id), 'system registration must remain after the failed intent transaction');
    assert.equal(fs.existsSync(booksDbPath), true, 'filesystem must remain untouched after transaction rollback');
    assert.equal(fs.existsSync(systemDir), true);
    const rolledBack = catalog.pathReservations.read({ generationId, erpGuid });
    assert.equal(rolledBack.lifecycleState, 'active', 'the #660 transition must roll back with the failed intent');
    assert.ok(rolledBack.claims.every((claim) => claim.state === 'active'));
    assert.equal(Number(catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_cleanup_jobs WHERE erp_guid = ?').get(erpGuid).count), 0);

    catalog.catalogDb.exec(`DROP TRIGGER ${triggerName}`);
    applyIdentityMigration(catalog);
    const retried = catalog.resetTutorialSystems('admin', { authority: 'catalog-admin', systemId: system.id, actor: catalogAdminActor() });
    assert.equal(retried.deletedCount, 1);
    const pending = catalog.pathReservations.read({ generationId, erpGuid });
    assert.equal(pending.lifecycleState, 'cleanup_pending');
    assert.ok(pending.claims.every((claim) => claim.state === 'cleanup_pending'));
    assert.equal(fs.existsSync(booksDbPath), true, 'successful intent leaves physical cleanup pending');
    assert.equal(catalog.getSystemById(system.id), null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 4) {
test('deleteSystem rolls back its path-generation fence when Catalog deletion intent fails', async () => {
  const dataDir = makeTempDir('entry-delete-intent-atomic-fence-');
  let catalog = null;
  let listenerCalled = false;
  const triggerName = 'test_abort_system_delete_before_intent_commit';
  try {
    catalog = createCatalogForDeletionFixture(dataDir, { skipAutoSeed: true });
    const system = catalog.createSystem({ name: 'Atomic Deletion Fence Corp' }, 'admin');
    const generation = catalog.pathReservations.read({
      generationId: system.pathGenerationId,
      erpGuid: system.erpGuid,
    });
    const booksDbPath = path.join(dataDir, 'systems', system.dbFilename);
    assert.ok(fs.existsSync(booksDbPath));
    catalog.onSystemDeleted(() => { listenerCalled = true; });

    catalog.catalogDb.exec(`
      CREATE TRIGGER ${triggerName}
      BEFORE DELETE ON systems
      WHEN OLD.id = ${Number(system.id)}
      BEGIN
        SELECT RAISE(ABORT, 'simulated Catalog deletion-intent failure');
      END;
    `);

    applyIdentityMigration(catalog);
    assert.throws(
      () => catalog.deleteSystem(system.id, 'admin', { actor: catalogAdminActor('admin') }),
      /simulated Catalog deletion-intent failure/,
    );
    assert.ok(catalog.getSystemById(system.id), 'system row must survive the failed intent transaction');
    assert.ok(fs.existsSync(booksDbPath), 'tenant database must remain after the failed intent transaction');
    assert.equal(listenerCalled, false, 'post-delete listeners must not run after rollback');
    const rolledBack = catalog.pathReservations.read({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
    });
    assert.equal(rolledBack.lifecycleState, 'active', 'path generation must roll back with deletion intent');
    assert.ok(rolledBack.claims.every((claim) => claim.state === 'active'));

    catalog.catalogDb.exec(`DROP TRIGGER ${triggerName}`);
    applyIdentityMigration(catalog);
    const deleted = catalog.deleteSystem(system.id, 'admin', {
      actor: catalogAdminActor('admin'),
      idempotencyKey: 'atomic-delete-retry',
    });
    assert.equal(catalog.getSystemById(system.id), null);
    const pending = catalog.pathReservations.read({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
    });
    assert.equal(pending.lifecycleState, 'cleanup_pending');
    assert.equal(fs.existsSync(booksDbPath), true);
    assert.equal(listenerCalled, true);
    assert.equal(catalog.catalogDb.prepare(
      'SELECT status FROM catalog_cleanup_jobs WHERE cleanup_job_id = ?'
    ).get(deleted.cleanupJobId).status, 'PENDING');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 4) {
test('#661: principal-scoped idempotency replays exact deletion intent without duplicate jobs', async () => {
  const dataDir = makeTempDir('entry-deletion-idempotency-');
  let catalog = null;
  try {
    catalog = createCatalogForDeletionFixture(dataDir, { skipAutoSeed: true });
    const first = catalog.createSystem({ name: 'Idempotent Delete One' }, 'admin');
    const second = catalog.createSystem({ name: 'Idempotent Delete Two' }, 'admin');
    const key = 'same-key-for-principal-scope';
    const actor = catalogAdminActor('admin', 1);

    applyIdentityMigration(catalog);
    const initial = catalog.deleteSystem(first.id, 'admin', {
      actor,
      idempotencyKey: key,
    });
    applyIdentityMigration(catalog);
    const replay = catalog.deleteSystem(first.id, 'admin', {
      actor,
      idempotencyKey: key,
    });
    assert.equal(replay.operationAlreadyCommitted, true);
    assert.equal(replay.operationId, initial.operationId);
    assert.equal(replay.deletedId, initial.deletedId);
    assert.equal(replay.deletedSlug, initial.deletedSlug);
    assert.equal(replay.deletedName, initial.deletedName);
    assert.equal(replay.cleanupJobId, initial.cleanupJobId);
    assert.equal(replay.cleanupStatus, 'PENDING');
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_deletion_operations'
    ).get().count), 1);
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_cleanup_jobs'
    ).get().count), 1);

    applyIdentityMigration(catalog);
    assert.throws(
      () => catalog.resetTutorialSystems('admin', {
        authority: 'catalog-admin',
        systemId: first.id,
        actor,
        idempotencyKey: key,
      }),
      (error) => error.code === 'IDEMPOTENCY_KEY_REUSED'
    );

    applyIdentityMigration(catalog);
    assert.throws(
      () => catalog.deleteSystem(second.id, 'admin', { actor, idempotencyKey: key }),
      (error) => error.code === 'IDEMPOTENCY_KEY_REUSED'
    );

    applyIdentityMigration(catalog);
    const otherPrincipal = catalog.deleteSystem(second.id, 'other-admin', {
      actor: catalogAdminActor('other-admin', 2),
      idempotencyKey: key,
    });
    assert.notEqual(otherPrincipal.operationId, initial.operationId);
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_deletion_operations'
    ).get().count), 2);
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_cleanup_jobs'
    ).get().count), 2);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 4) {
test('#661: failure after audit, job and manifest writes rolls back the complete deletion batch', async () => {
  const dataDir = makeTempDir('entry-deletion-manifest-rollback-');
  let catalog = null;
  let listenerCalled = false;
  try {
    catalog = createCatalogForDeletionFixture(dataDir, { skipAutoSeed: true });
    const system = catalog.createSystem({ name: 'Manifest Rollback Corp' }, 'admin');
    const booksDbPath = path.join(dataDir, 'systems', system.dbFilename);
    const generationBefore = catalog.pathReservations.read({
      generationId: system.pathGenerationId,
      erpGuid: system.erpGuid,
    });
    catalog.onSystemDeleted(() => { listenerCalled = true; });
    catalog.catalogDb.exec(`
      CREATE TRIGGER fail_cleanup_manifest_entry_insert
      BEFORE INSERT ON catalog_cleanup_manifest_entries
      BEGIN
        SELECT RAISE(ABORT, 'simulated manifest persistence failure');
      END;
    `);

    applyIdentityMigration(catalog);
    assert.throws(
      () => catalog.deleteSystem(system.id, 'admin', {
        actor: catalogAdminActor('admin'),
        idempotencyKey: 'manifest-rollback-key',
      }),
      /simulated manifest persistence failure/
    );
    assert.ok(catalog.getSystemById(system.id));
    assert.equal(fs.existsSync(booksDbPath), true);
    assert.equal(listenerCalled, false);
    assert.equal(catalog.pathReservations.read({
      generationId: system.pathGenerationId,
      erpGuid: system.erpGuid,
    }).lifecycleState, 'active');
    assert.ok(generationBefore.claims.every((claim) => claim.state === 'active'));
    for (const table of [
      'catalog_deletion_operations',
      'catalog_cleanup_jobs',
      'catalog_cleanup_manifests',
      'catalog_cleanup_manifest_entries',
      'catalog_cleanup_progress',
    ]) {
      assert.equal(Number(catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM ' + table).get().count), 0, table + ' must roll back');
    }
    assert.equal(Number(catalog.catalogDb.prepare(
      "SELECT COUNT(*) AS count FROM catalog_audit_events WHERE action = 'system.delete'"
    ).get().count), 0, 'operation-specific audit event must roll back');
    assert.equal(catalog.catalogDb.prepare(
      'SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(system.erpGuid).lifecycle_state, 'ACTIVE');

    catalog.catalogDb.exec('DROP TRIGGER fail_cleanup_manifest_entry_insert');
    applyIdentityMigration(catalog);
    const committed = catalog.deleteSystem(system.id, 'admin', {
      actor: catalogAdminActor('admin'),
      idempotencyKey: 'manifest-rollback-key-retry',
    });
    assert.equal(committed.cleanupStatus, 'PENDING');
    assert.equal(catalog.getSystemById(system.id), null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 5) {
test('#661: an idempotent replay reauthorizes a Catalog Administrator under the write lock', async () => {
  const dataDir = makeTempDir('entry-delete-replay-reauthorize-');
  let catalog = null;
  try {
    catalog = createCatalogForDeletionFixture(dataDir, {
      initialAdmin: {
        username: 'replay.admin',
        password: 'ReplayAdminPassword#2026!',
      },
    });
    const principal = catalog.catalogDb.prepare(
      'SELECT id, username FROM catalog_users WHERE username = ?'
    ).get('replay.admin');
    assert.ok(principal);
    const actor = catalogAdminActor(principal.username, principal.id);
    const system = catalog.createSystem({ name: 'Replay Reauthorization Corp' }, principal.username);
    applyIdentityMigration(catalog);
    const first = catalog.deleteSystem(system.id, principal.username, {
      actor,
      idempotencyKey: 'replay-reauthorization-key',
    });
    assert.equal(first.operationAlreadyCommitted, false);

    catalog.catalogDb.prepare(
      'UPDATE catalog_users SET is_disabled = 1 WHERE id = ?'
    ).run(principal.id);
    assert.throws(
      () => catalog.deleteSystem(system.id, principal.username, {
        actor,
        idempotencyKey: 'replay-reauthorization-key',
      }),
      (error) => error.code === 'DELETION_ACTOR_REVOKED'
    );
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_deletion_operations'
    ).get().count), 1);
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_cleanup_jobs'
    ).get().count), 1);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 5) {
test('#661: a failure on the second tutorial target rolls back the entire deletion batch', async () => {
  const dataDir = makeTempDir('entry-tutorial-batch-rollback-');
  let catalog = null;
  const triggerName = 'fail_second_tutorial_deletion_intent';
  try {
    catalog = createCatalogForDeletionFixture(dataDir, { skipAutoSeed: true });
    const first = catalog.createSystem({
      name: 'Batch Rollback Tutorial One',
      isTutorial: true,
      provisionModulesNow: false,
    });
    const second = catalog.createSystem({
      name: 'Batch Rollback Tutorial Two',
      isTutorial: true,
      provisionModulesNow: false,
    });
    const generations = [first, second].map((system) => catalog.pathReservations.read({
      generationId: system.pathGenerationId,
      erpGuid: system.erpGuid,
    }));
    const databasePaths = [first, second].map((system) => path.join(dataDir, 'systems', system.dbFilename));
    applyIdentityMigration(catalog);
    catalog.catalogDb.exec(`
      CREATE TRIGGER ${triggerName}
      BEFORE DELETE ON systems
      WHEN OLD.id = ${Number(second.id)}
      BEGIN
        SELECT RAISE(ABORT, 'simulated second tutorial target failure');
      END;
    `);

    assert.throws(
      () => catalog.resetTutorialSystems('admin', {
        authority: 'catalog-admin',
        allTutorials: true,
        actor: catalogAdminActor(),
        idempotencyKey: 'tutorial-batch-rollback-key',
      }),
      /simulated second tutorial target failure/
    );
    for (const system of [first, second]) {
      assert.ok(catalog.getSystemById(system.id), 'every Catalog registration must survive batch rollback');
      const generation = catalog.pathReservations.read({
        generationId: system.pathGenerationId,
        erpGuid: system.erpGuid,
      });
      assert.equal(generation.lifecycleState, 'active');
      assert.ok(generation.claims.every((claim) => claim.state === 'active'));
      assert.equal(catalog.catalogDb.prepare(
        'SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?'
      ).get(system.erpGuid).lifecycle_state, 'ACTIVE');
      assert.ok(fs.existsSync(path.join(dataDir, 'systems', system.dbFilename)));
    }
    for (const table of [
      'catalog_deletion_operations',
      'catalog_cleanup_jobs',
      'catalog_cleanup_manifests',
      'catalog_cleanup_manifest_entries',
      'catalog_cleanup_progress',
    ]) {
      assert.equal(Number(catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM ' + table).get().count), 0, table + ' must roll back across the batch');
    }
    assert.equal(Number(catalog.catalogDb.prepare(
      "SELECT COUNT(*) AS count FROM catalog_audit_events WHERE action = 'tutorial.factory_reset'"
    ).get().count), 0, 'target audit events must roll back with the batch');

    catalog.catalogDb.exec(`DROP TRIGGER ${triggerName}`);
    const committed = catalog.resetTutorialSystems('admin', {
      authority: 'catalog-admin',
      allTutorials: true,
      actor: catalogAdminActor(),
      idempotencyKey: 'tutorial-batch-rollback-key',
    });
    assert.equal(committed.deletedCount, 2);
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_cleanup_jobs'
    ).get().count), 2);
    assert.ok(databasePaths.every((databasePath) => fs.existsSync(databasePath)));
    assert.ok(generations.every((generation) =>
      catalog.pathReservations.read({
        generationId: generation.generationId,
        erpGuid: generation.erpGuid,
      }).lifecycleState === 'cleanup_pending'
    ));
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 5) {
test('#661: concurrent duplicate deletion requests commit one operation and one cleanup job', async (t) => {
  const dataDir = makeTempDir('entry-delete-concurrent-replay-');
  const barrierDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-delete-concurrent-barrier-'));
  let catalog = null;
  const children = [];
  const parentActiveIterators = new Map();
  const redactParentSql = (sql) => String(sql)
    .replace(/'(?:''|[^'])*'/g, "'<redacted>'")
    .replace(/\b\d+(?:\.\d+)?\b/g, '?');
  const restoreParentIteratorTracker = installSqliteIteratorTracker(parentActiveIterators, redactParentSql);
  try {
    catalog = createCatalogForDeletionFixture(dataDir, { skipAutoSeed: true });
    const system = catalog.createSystem({
      name: 'Concurrent Deletion Corp',
      provisionModulesNow: false,
    }, 'admin');
    catalog.getSystemContext(system.slug);
    applyIdentityMigration(catalog);
    const actor = catalogAdminActor();
    const catalogUrl = new URL('../../../src/models/catalog/catalog.js', import.meta.url).href;
    const goPath = path.join(barrierDir, 'go');
    const workerSource = `
      import fs from 'node:fs';
      import path from 'node:path';
      import { DatabaseSync } from 'node:sqlite';
      import diagnosticsChannel from 'node:diagnostics_channel';
      const input = JSON.parse(process.env.ENTRY_DELETION_WORKER_DATA);
      const { createCatalog } = await import(input.catalogUrl);
      let catalog = null;
      let outcome;
      let phase = 'createCatalog';
      const diagnostics = { pid: process.pid, startedAt: Date.now() };
      const sqlTrace = [];
      const transactionEvents = [];
      let tracingDeletion = false;
      let traceStartedAt = 0n;
      let catalogExec = null;
      const walBytes = () => {
        try {
          return fs.statSync(diagnostics.databaseLocation + '-wal').size;
        } catch {
          return null;
        }
      };
      const redactSql = (sql) => sql
        .replace(/'(?:''|[^'])*'/g, "'<redacted>'")
        .replace(/\b\d+(?:\.\d+)?\b/g, '?');
      const activeCatalogIterators = new Map();
      const iteratorProbeDb = new DatabaseSync(':memory:');
      const statementPrototype = Object.getPrototypeOf(iteratorProbeDb.prepare('SELECT 1'));
      const originalStatementIterate = statementPrototype.iterate;
      let nextIteratorId = 0;
      statementPrototype.iterate = function (...args) {
        const iterator = originalStatementIterate.apply(this, args);
        const id = ++nextIteratorId;
        const record = {
          id,
          sql: redactSql(this.sourceSQL || this.expandedSQL || '<unknown SQL>'),
          startedAt: Date.now(),
          steps: 0,
        };
        activeCatalogIterators.set(id, record);
        return {
          next(...nextArgs) {
            let result;
            try {
              result = iterator.next(...nextArgs);
            } catch (error) {
              activeCatalogIterators.delete(id);
              throw error;
            }
            record.steps += 1;
            if (result.done) activeCatalogIterators.delete(id);
            return result;
          },
          return(...returnArgs) {
            try {
              return iterator.return?.(...returnArgs) ?? { done: true };
            } finally {
              activeCatalogIterators.delete(id);
            }
          },
          [Symbol.iterator]() { return this; },
        };
      };
      iteratorProbeDb.close();
      diagnosticsChannel.subscribe('sqlite.db.query', ({ sql, database, duration }) => {
        if (!tracingDeletion || database !== catalog?.catalogDb) return;
        sqlTrace.push({
          elapsedMs: Number(process.hrtime.bigint() - traceStartedAt) / 1e6,
          durationMs: Number(duration) / 1e6,
          sql: redactSql(sql),
        });
      });
      try {
        catalog = createCatalog(input.dataDir, { skipAutoSeed: true });
        diagnostics.busyTimeout = catalog.catalogDb.prepare('PRAGMA busy_timeout').get();
        diagnostics.journalMode = catalog.catalogDb.prepare('PRAGMA journal_mode').get();
        diagnostics.lockingMode = catalog.catalogDb.prepare('PRAGMA locking_mode').get();
        diagnostics.sqliteVersion = catalog.catalogDb.prepare('SELECT sqlite_version() AS version').get();
        diagnostics.sqliteCompileOptions = catalog.catalogDb.prepare("PRAGMA compile_options").all()
          .map((row) => row.compile_options)
          .filter((option) => /THREADSAFE|SETLK|WAL|LOCK|DEBUG/i.test(option));
        diagnostics.databaseLocation = catalog.catalogDb.location();
        diagnostics.walAutoCheckpoint = catalog.catalogDb.prepare('PRAGMA wal_autocheckpoint').get();
        diagnostics.pageSize = catalog.catalogDb.prepare('PRAGMA page_size').get();
        diagnostics.walFileBytesBeforeDelete = walBytes();
        diagnostics.activeCatalogIteratorsBeforeDelete = [...activeCatalogIterators.values()];
        catalogExec = catalog.catalogDb.exec.bind(catalog.catalogDb);
        catalog.catalogDb.exec = (sql) => {
          const normalized = String(sql).trim().replace(/;$/, '').toUpperCase();
          if (normalized !== 'BEGIN IMMEDIATE' && normalized !== 'COMMIT' && normalized !== 'ROLLBACK') {
            return catalogExec(sql);
          }
          const event = {
            sql: normalized,
            elapsedMs: tracingDeletion ? Number(process.hrtime.bigint() - traceStartedAt) / 1e6 : null,
            transactionBefore: catalog.catalogDb.isTransaction,
            activeCatalogIterators: [...activeCatalogIterators.values()],
            startedAt: Date.now(),
          };
          transactionEvents.push(event);
          try {
            const result = catalogExec(sql);
            event.ok = true;
            event.endedAt = Date.now();
            event.durationMs = event.endedAt - event.startedAt;
            event.transactionAfter = catalog.catalogDb.isTransaction;
            return result;
          } catch (error) {
            event.ok = false;
            event.endedAt = Date.now();
            event.durationMs = event.endedAt - event.startedAt;
            event.transactionAfter = catalog.catalogDb.isTransaction;
            event.error = {
              message: String(error?.message || error),
              code: error?.code || null,
              errcode: error?.errcode ?? null,
              errstr: error?.errstr ?? null,
            };
            throw error;
          }
        };
        phase = 'awaiting-release';
        fs.writeFileSync(input.readyPath, 'ready');
        while (!fs.existsSync(input.goPath)) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        phase = 'deleteSystem';
        diagnostics.deleteStartedAt = Date.now();
        diagnostics.transactionBeforeDelete = catalog.catalogDb.isTransaction;
        traceStartedAt = process.hrtime.bigint();
        tracingDeletion = true;
        let value;
        try {
          value = catalog.deleteSystem(input.systemId, 'admin', {
            actor: input.actor,
            idempotencyKey: input.idempotencyKey,
          });
        } finally {
          tracingDeletion = false;
        }
        diagnostics.deleteElapsedMs = Date.now() - diagnostics.deleteStartedAt;
        diagnostics.transactionAfterDelete = catalog.catalogDb.isTransaction;
        diagnostics.walFileBytesAfterDelete = walBytes();
        diagnostics.activeCatalogIteratorsAfterDelete = [...activeCatalogIterators.values()];
        diagnostics.sqlTrace = sqlTrace;
        diagnostics.transactionEvents = transactionEvents;
        outcome = { ok: true, value, diagnostics };
      } catch (error) {
        diagnostics.failedAt = Date.now();
        diagnostics.elapsedMs = diagnostics.failedAt - diagnostics.startedAt;
        if (diagnostics.deleteStartedAt) {
          diagnostics.deleteElapsedMs = diagnostics.failedAt - diagnostics.deleteStartedAt;
        }
        diagnostics.isTransactionAfterFailure = catalog?.catalogDb?.isTransaction ?? null;
        diagnostics.busyTimeoutAfterFailure = catalog?.catalogDb?.prepare('PRAGMA busy_timeout').get() ?? null;
        diagnostics.journalModeAfterFailure = catalog?.catalogDb?.prepare('PRAGMA journal_mode').get() ?? null;
        diagnostics.lockingModeAfterFailure = catalog?.catalogDb?.prepare('PRAGMA locking_mode').get() ?? null;
        diagnostics.sqliteVersionAfterFailure = catalog?.catalogDb?.prepare('SELECT sqlite_version() AS version').get() ?? null;
        diagnostics.walFileBytesAfterFailure = walBytes();
        diagnostics.activeCatalogIteratorsAfterFailure = [...activeCatalogIterators.values()];
        diagnostics.sqlTrace = sqlTrace;
        diagnostics.transactionEvents = transactionEvents;
        outcome = {
          ok: false,
          phase,
          diagnostics,
          error: {
            message: String(error?.message || error),
            code: error?.code || null,
            errcode: error?.errcode ?? null,
            errstr: error?.errstr ?? null,
            errno: error?.errno ?? null,
            ownProperties: Object.getOwnPropertyNames(error),
            stack: error?.stack || null,
          },
        };
      } finally {
        await catalog?.closeAll();
      }
      process.stdout.write(JSON.stringify(outcome));
    `;
    const { spawn } = await import('node:child_process');
    const waitForChild = (child) => new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.once('error', reject);
      child.once('close', (code) => {
        if (code !== 0) {
          reject(new Error('Concurrent deletion child exited ' + code + ': ' + stderr));
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch (error) {
          reject(new Error('Concurrent deletion child returned invalid JSON: ' + stdout + ' ' + stderr, { cause: error }));
        }
      });
    });
    const readyPaths = [0, 1].map((index) => path.join(barrierDir, 'ready-' + index));
    const outcomes = [];
    const readyDeadline = Date.now() + 15000;
    for (let index = 0; index < 2; index += 1) {
      const child = spawn(process.execPath, ['--input-type=module', '-e', workerSource], {
        env: {
          ...process.env,
          ENTRY_DELETION_WORKER_DATA: JSON.stringify({
            catalogUrl,
            dataDir,
            systemId: system.id,
            actor,
            idempotencyKey: 'concurrent-delete-same-key',
            readyPath: readyPaths[index],
            goPath,
          }),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      children.push(child);
      outcomes.push(waitForChild(child));

      // Keep Catalog startup out of the concurrency window. The test is
      // intended to race deleteSystem(), not concurrent schema/connection
      // initialisation. Both independent Catalog connections are ready before
      // the shared release barrier opens.
      while (!fs.existsSync(readyPaths[index])) {
        // A failed createCatalog() exits before the ready marker; surface its
        // captured worker stack now instead of hiding it behind the barrier timeout.
        const earlyOutcome = await Promise.race([
          outcomes[index].then(
            (result) => ({ completed: true, result }),
            (error) => ({ completed: true, error })
          ),
          new Promise((resolve) => setTimeout(() => resolve(null), 10)),
        ]);
        if (earlyOutcome?.error) throw earlyOutcome.error;
        if (earlyOutcome?.result) {
          throw new Error(
            'Concurrent deletion child ' + index +
            ' exited before readiness: ' + JSON.stringify(earlyOutcome.result)
          );
        }
        if (Date.now() > readyDeadline) {
          throw new Error('Concurrent deletion child ' + index + ' did not reach the start barrier.');
        }
      }
    }
    fs.writeFileSync(goPath, 'start');
    const results = await Promise.all(outcomes);
    const compactSql = (sql) => {
      const normalized = String(sql).replace(/\s+/g, ' ').trim();
      const verb = normalized.match(/^(SELECT|INSERT INTO|UPDATE|DELETE FROM|REPLACE INTO|SAVEPOINT|RELEASE SAVEPOINT|BEGIN IMMEDIATE|COMMIT|ROLLBACK)\b/i)?.[1]?.toUpperCase();
      if (verb === 'SELECT') {
        const tables = [...normalized.matchAll(/\b(?:FROM|JOIN)\s+([a-z_][a-z0-9_.]*)/gi)].map((match) => match[1]);
        return 'SELECT ' + [...new Set(tables)].join(',');
      }
      if (verb === 'INSERT INTO') return 'INSERT ' + (normalized.match(/^INSERT INTO\s+([a-z_][a-z0-9_]*)/i)?.[1] || '?');
      if (verb === 'UPDATE') return 'UPDATE ' + (normalized.match(/^UPDATE\s+([a-z_][a-z0-9_]*)/i)?.[1] || '?');
      if (verb === 'DELETE FROM') return 'DELETE ' + (normalized.match(/^DELETE FROM\s+([a-z_][a-z0-9_]*)/i)?.[1] || '?');
      return normalized.slice(0, 80);
    };
    t.diagnostic('Concurrent deletion SQLite diagnostics: ' + JSON.stringify(results.map(({ ok, diagnostics, error }) => ({
      ok,
      parentCatalogLocation: catalog.catalogDb.location(),
      parentCatalogIsTransaction: catalog.catalogDb.isTransaction,
      parentActiveCatalogIterators: [...parentActiveIterators.values()],
      pid: diagnostics.pid,
      startedAt: diagnostics.startedAt,
      deleteStartedAt: diagnostics.deleteStartedAt,
      failedAt: diagnostics.failedAt,
      elapsedMs: diagnostics.elapsedMs,
      deleteElapsedMs: diagnostics.deleteElapsedMs,
      sqliteVersion: diagnostics.sqliteVersion,
      sqliteCompileOptions: diagnostics.sqliteCompileOptions,
      journalMode: diagnostics.journalMode,
      lockingMode: diagnostics.lockingMode,
      busyTimeout: diagnostics.busyTimeout,
      walAutoCheckpoint: diagnostics.walAutoCheckpoint,
      pageSize: diagnostics.pageSize,
      walFileBytesBeforeDelete: diagnostics.walFileBytesBeforeDelete,
      walFileBytesAfterDelete: diagnostics.walFileBytesAfterDelete,
      walFileBytesAfterFailure: diagnostics.walFileBytesAfterFailure,
      activeCatalogIteratorsBeforeDelete: diagnostics.activeCatalogIteratorsBeforeDelete,
      activeCatalogIteratorsAfterDelete: diagnostics.activeCatalogIteratorsAfterDelete,
      activeCatalogIteratorsAfterFailure: diagnostics.activeCatalogIteratorsAfterFailure,
      transactionBeforeDelete: diagnostics.transactionBeforeDelete,
      transactionAfterDelete: diagnostics.transactionAfterDelete,
      isTransactionAfterFailure: diagnostics.isTransactionAfterFailure,
      transactionEvents: diagnostics.transactionEvents,
      error: error ? {
        message: error.message,
        code: error.code,
        errcode: error.errcode,
        errstr: error.errstr,
      } : null,
      sqlTrace: diagnostics.sqlTrace.map((entry) => ({
        elapsedMs: entry.elapsedMs,
        durationMs: entry.durationMs,
        sql: compactSql(entry.sql),
      })),
    }))));
    assert.ok(results.every((result) => result.ok), JSON.stringify(results));
    assert.equal(new Set(results.map((result) => result.value.operationId)).size, 1);
    assert.deepEqual(
      results.map((result) => result.value.operationAlreadyCommitted).sort(),
      [false, true]
    );
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_deletion_operations'
    ).get().count), 1);
    assert.equal(Number(catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_cleanup_jobs'
    ).get().count), 1);
    assert.equal(catalog.getSystemById(system.id), null);
    assert.equal(catalog.pathReservations.read({
      generationId: system.pathGenerationId,
      erpGuid: system.erpGuid,
    }).lifecycleState, 'cleanup_pending');
  } finally {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    }
    await Promise.all(children.map((child) => new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      child.once('close', resolve);
    })));
    try {
      await catalog?.closeAll();
    } finally {
      restoreParentIteratorTracker();
      fs.rmSync(barrierDir, { recursive: true, force: true });
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
});


}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 5) {
test('#661: post-commit listener and worker-wake failures remain observable without losing PENDING work', async () => {
  const dataDir = makeTempDir('entry-delete-post-commit-failures-');
  let catalog = null;
  const warnings = [];
  const originalWarn = console.warn;
  let listenerCalled = false;
  let listenerObservedClosedContext = false;
  let wakeCalled = false;
  try {
    catalog = createCatalogForDeletionFixture(dataDir, {
      skipAutoSeed: true,
      onCleanupJobsAvailable({ operationId, cleanupJobIds }) {
        wakeCalled = true;
        assert.equal(Number(catalog.catalogDb.prepare(
          'SELECT COUNT(*) AS count FROM catalog_deletion_operations WHERE operation_id = ?'
        ).get(operationId).count), 1, 'worker wake must occur after operation commit');
        assert.equal(Number(catalog.catalogDb.prepare(
          "SELECT COUNT(*) AS count FROM catalog_cleanup_jobs WHERE operation_id = ? AND status = 'PENDING'"
        ).get(operationId).count), cleanupJobIds.length, 'worker wake must see durable PENDING jobs');
        throw new Error('simulated cleanup worker wake failure');
      },
    });
    const system = catalog.createSystem({
      name: 'Post Commit Failure Corp',
      provisionModulesNow: false,
    }, 'admin');
    const context = catalog.getSystemContext(system.slug);
    applyIdentityMigration(catalog);
    catalog.onSystemDeleted(() => {
      listenerCalled = true;
      try {
        context.db.prepare('SELECT 1 AS alive').get();
      } catch {
        listenerObservedClosedContext = true;
      }
      throw new Error('simulated compatibility listener failure');
    });
    console.warn = (...args) => warnings.push(args);
    const result = catalog.deleteSystem(system.id, 'admin', {
      actor: catalogAdminActor(),
      idempotencyKey: 'post-commit-failure-key',
    });
    assert.equal(result.operationAlreadyCommitted, false);
    assert.equal(listenerCalled, true);
    assert.equal(listenerObservedClosedContext, true, 'cached tenant context must close before listener notification');
    assert.equal(wakeCalled, true);
    assert.equal(catalog.getSystemById(system.id), null);
    assert.equal(Number(catalog.catalogDb.prepare(
      "SELECT COUNT(*) AS count FROM catalog_cleanup_jobs WHERE status = 'PENDING'"
    ).get().count), 1);
    assert.ok(warnings.some((args) => String(args[0]).includes('post-commit listener failures')));
    assert.ok(warnings.some((args) => String(args[0]).includes('cleanup worker wake-up failed')));
    assert.throws(() => catalog.getSystemContext(system.slug), /not found/i);
  } finally {
    console.warn = originalWarn;
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


}

if (Number(process.env.ENTRY_TEST_GROUP_SYSTEM_CLEANUP || '1') === 5) {
test('#661: every deletion-intent persistence boundary rolls back without notification', async () => {
  const dataDir = makeTempDir('entry-delete-boundary-rollback-');
  let catalog = null;
  let listenerCalls = 0;
  let wakeCalls = 0;
  try {
    catalog = createCatalogForDeletionFixture(dataDir, {
      skipAutoSeed: true,
      onCleanupJobsAvailable() { wakeCalls += 1; },
    });
    const system = catalog.createSystem({
      name: 'Persistence Boundary Rollback Corp',
      provisionModulesNow: false,
    }, 'admin');
    applyIdentityMigration(catalog);
    catalog.onSystemDeleted(() => { listenerCalls += 1; });
    const boundaries = [
      { table: 'catalog_deletion_operations', event: 'INSERT' },
      { table: 'catalog_settings', event: 'UPDATE', when: 'NEW.default_system_id IS NULL' },
      { table: 'catalog_path_generations', event: 'UPDATE', when: "NEW.lifecycle_state = 'cleanup_pending'" },
      { table: 'catalog_path_claims', event: 'UPDATE', when: "NEW.claim_state = 'cleanup_pending'" },
      { table: 'erp_modules', event: 'DELETE' },
      { table: 'systems', event: 'DELETE' },
      { table: 'catalog_module_identities', event: 'UPDATE', when: "NEW.lifecycle_state = 'TOMBSTONED'" },
      { table: 'catalog_erp_identities', event: 'UPDATE', when: "NEW.lifecycle_state = 'TOMBSTONED'" },
      { table: 'catalog_audit_events', event: 'INSERT' },
      { table: 'catalog_cleanup_jobs', event: 'INSERT' },
      { table: 'catalog_cleanup_manifests', event: 'INSERT' },
      { table: 'catalog_cleanup_manifest_entries', event: 'INSERT' },
      { table: 'catalog_cleanup_progress', event: 'INSERT' },
    ];
    for (const [index, boundary] of boundaries.entries()) {
      const trigger = 'fail_deletion_boundary_' + index;
      const message = 'simulated failure at ' + boundary.table;
      catalog.catalogDb.prepare(
        'UPDATE catalog_settings SET default_system_id = ? WHERE id = 1'
      ).run(system.id);
      catalog.catalogDb.exec(`
        CREATE TRIGGER ${trigger}
        BEFORE ${boundary.event} ON ${boundary.table}
        ${boundary.when ? 'WHEN ' + boundary.when : ''}
        BEGIN
          SELECT RAISE(ABORT, '${message}');
        END;
      `);
      assert.throws(
        () => catalog.deleteSystem(system.id, 'admin', {
          actor: catalogAdminActor(),
          idempotencyKey: 'all-persistence-boundaries-key',
        }),
        new RegExp(message)
      );
      catalog.catalogDb.exec(`DROP TRIGGER ${trigger}`);

      assert.ok(catalog.getSystemById(system.id), boundary.table + ': system registration must roll back');
      assert.equal(Number(catalog.catalogDb.prepare(
        'SELECT default_system_id FROM catalog_settings WHERE id = 1'
      ).get().default_system_id), system.id, boundary.table + ': default pointer must roll back');
      assert.equal(Number(catalog.catalogDb.prepare(
        'SELECT COUNT(*) AS count FROM erp_modules WHERE erp_guid = ?'
      ).get(system.erpGuid).count), system.modules.length, boundary.table + ': module registrations must roll back');
      assert.equal(catalog.catalogDb.prepare(
        'SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?'
      ).get(system.erpGuid).lifecycle_state, 'ACTIVE', boundary.table + ': ERP identity must remain ACTIVE');
      assert.equal(Number(catalog.catalogDb.prepare(
        "SELECT COUNT(*) AS count FROM catalog_module_identities WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
      ).get(system.erpGuid).count), system.modules.length, boundary.table + ': module identities must remain ACTIVE');
      const generation = catalog.pathReservations.read({
        generationId: system.pathGenerationId,
        erpGuid: system.erpGuid,
      });
      assert.equal(generation.lifecycleState, 'active', boundary.table + ': generation must roll back');
      assert.ok(generation.claims.every((claim) => claim.state === 'active'), boundary.table + ': every claim must roll back');
      for (const table of [
        'catalog_deletion_operations',
        'catalog_cleanup_jobs',
        'catalog_cleanup_manifests',
        'catalog_cleanup_manifest_entries',
        'catalog_cleanup_progress',
      ]) {
        assert.equal(Number(catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM ' + table).get().count), 0, boundary.table + ': ' + table + ' must roll back');
      }
      assert.equal(Number(catalog.catalogDb.prepare(
        "SELECT COUNT(*) AS count FROM catalog_audit_events WHERE action = 'system.delete'"
      ).get().count), 0, boundary.table + ': operation audit must roll back');
      assert.ok(fs.existsSync(path.join(dataDir, 'systems', system.dbFilename)), boundary.table + ': tenant database must remain');
      assert.equal(listenerCalls, 0, boundary.table + ': no listener may run before commit');
      assert.equal(wakeCalls, 0, boundary.table + ': worker must not be woken before commit');
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

}

