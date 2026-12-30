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

