import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';

import { ERP_MODULE_TYPES } from '../../../src/models/erp/erp-db.js';
import { createTestCatalog } from '../../helpers/catalog-identity.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function tempDir(prefix = 'entry-catalog-identity-registration-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function scalar(db, sql, ...params) {
  return Number(db.prepare(sql).get(...params).count);
}

test('new system registration atomically creates canonical ERP/module identities and replays idempotently', async (t) => {
  const dataDir = tempDir();
  let catalog = createTestCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const request = {
    name: 'Issue 649 Identity Registration',
    enabledModules: ['leases', 'payroll'],
    provisionModulesNow: false,
    provisioningOperationKey: 'issue-649-registration-replay',
  };
  const created = catalog.createSystem(request, 'admin');
  const system = catalog.catalogDb.prepare(
    'SELECT id, erp_guid, path_generation_id, db_filename FROM systems WHERE id = ?'
  ).get(created.id);
  assert.ok(system);
  assert.match(system.erp_guid, UUID_PATTERN);
  assert.ok(system.path_generation_id);

  const erpIdentity = catalog.catalogDb.prepare(
    'SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
  ).get(system.erp_guid);
  assert.equal(erpIdentity.erp_guid, system.erp_guid);
  assert.equal(erpIdentity.lifecycle_state, 'ACTIVE');
  assert.equal(erpIdentity.origin_system_id, system.id);

  const identities = catalog.catalogDb.prepare(
    'SELECT module_guid, erp_guid, module_type, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
  ).all(system.erp_guid);
  const modules = catalog.catalogDb.prepare(
    'SELECT module_guid, erp_guid, module_type, status, db_filename, path_generation_id FROM erp_modules WHERE erp_guid = ? ORDER BY module_type'
  ).all(system.erp_guid);

  assert.equal(identities.length, ERP_MODULE_TYPES.length);
  assert.equal(modules.length, ERP_MODULE_TYPES.length);
  assert.deepEqual(identities.map((row) => row.module_type).sort(), [...ERP_MODULE_TYPES].sort());
  assert.deepEqual(modules.map((row) => row.module_type).sort(), [...ERP_MODULE_TYPES].sort());
  assert.equal(new Set(identities.map((row) => row.module_guid.toLowerCase())).size, ERP_MODULE_TYPES.length);

  const identityByType = new Map(identities.map((row) => [row.module_type, row]));
  const moduleByType = new Map(modules.map((row) => [row.module_type, row]));
  for (const moduleType of ERP_MODULE_TYPES) {
    const identity = identityByType.get(moduleType);
    const module = moduleByType.get(moduleType);
    assert.match(identity.module_guid, UUID_PATTERN, `${moduleType} identity must be a canonical UUID`);
    assert.equal(identity.erp_guid, system.erp_guid);
    assert.equal(identity.lifecycle_state, 'ACTIVE');
    assert.equal(module.module_guid, identity.module_guid);
    assert.equal(module.erp_guid, system.erp_guid);
    assert.equal(module.path_generation_id, system.path_generation_id);
    assert.equal(module.status, moduleType === 'books' || ['leases', 'payroll'].includes(moduleType) ? 'active' : 'disabled');
  }
  assert.equal(moduleByType.get('books').status, 'active');
  assert.equal(moduleByType.get('books').db_filename, system.db_filename);

  const replay = catalog.createSystem(request, 'admin');
  assert.equal(replay.id, created.id);
  assert.equal(replay.provisioningOperationReplayed, true);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM systems'), 1);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM catalog_erp_identities'), 1);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM catalog_module_identities'), ERP_MODULE_TYPES.length);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM erp_modules'), ERP_MODULE_TYPES.length);

  await catalog.closeAll();
  catalog = createTestCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM systems'), 1);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM catalog_erp_identities'), 1);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM catalog_module_identities'), ERP_MODULE_TYPES.length);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM erp_modules'), ERP_MODULE_TYPES.length);
});

test('malformed reserved ERP and module GUIDs are rejected before identity publication', async (t) => {
  const dataDir = tempDir();
  const catalog = createTestCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const originalRandomUUID = crypto.randomUUID.bind(crypto);
  let calls = 0;
  t.mock.method(crypto, 'randomUUID', () => {
    calls += 1;
    if (calls === 2) return 'not-a-canonical-erp-guid';
    return originalRandomUUID();
  });
  assert.throws(
    () => catalog.createSystem({ name: 'Issue 649 Malformed ERP GUID', provisionModulesNow: false }, 'admin'),
    (error) => error.code === 'ERP_IDENTITY_INVALID'
  );
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM systems'), 0);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM catalog_erp_identities'), 0);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM catalog_module_identities'), 0);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM erp_modules'), 0);
});

test('a Catalog system row ID cannot be claimed by a second ERP identity', async (t) => {
  const dataDir = tempDir();
  const catalog = createTestCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog.catalogDb.prepare(
    "INSERT INTO catalog_erp_identities (erp_guid, created_at, lifecycle_state, tombstoned_at, origin_system_id) VALUES (?, ?, 'ACTIVE', NULL, 1)"
  ).run('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', new Date().toISOString());

  assert.throws(
    () => catalog.createSystem({ name: 'Issue 649 Reused Origin System ID', provisionModulesNow: false }, 'admin'),
    (error) => error.code === 'ERP_IDENTITY_OWNER_CONFLICT'
  );
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM systems'), 0);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM catalog_erp_identities'), 1);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM catalog_module_identities'), 0);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM erp_modules'), 0);
});

test('ERP and module identity collisions fail closed without reassigning or partially registering identities', async (t) => {
  for (const collision of ['erp', 'module']) {
    await t.test(`${collision} GUID collision`, async (subtest) => {
      const dataDir = tempDir();
      const catalog = createTestCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
      subtest.after(async () => {
        await catalog.closeAll();
        fs.rmSync(dataDir, { recursive: true, force: true });
      });

      const rawKey = `issue-649-${collision}-collision`;
      const collidingErpGuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      const collidingModuleGuid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
      const originalRandomUUID = crypto.randomUUID.bind(crypto);
      let uuidCalls = 0;
      t.mock.method(crypto, 'randomUUID', () => {
        uuidCalls += 1;
        if (collision === 'erp' && uuidCalls === 1) return collidingErpGuid;
        if (collision === 'module' && uuidCalls === 2 + ERP_MODULE_TYPES.indexOf('books')) return collidingModuleGuid;
        return originalRandomUUID();
      });
      const now = new Date().toISOString();
      const seedErpGuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

      if (collision === 'erp') {
        catalog.catalogDb.prepare(
          "INSERT INTO catalog_erp_identities (erp_guid, created_at, lifecycle_state, tombstoned_at, origin_system_id) VALUES (?, ?, 'ACTIVE', NULL, NULL)"
        ).run(collidingErpGuid, now);
      } else {
        catalog.catalogDb.prepare(
          "INSERT INTO catalog_erp_identities (erp_guid, created_at, lifecycle_state, tombstoned_at, origin_system_id) VALUES (?, ?, 'ACTIVE', NULL, NULL)"
        ).run(seedErpGuid, now);
        catalog.catalogDb.prepare(
          "INSERT INTO catalog_module_identities (module_guid, erp_guid, module_type, created_at, lifecycle_state, tombstoned_at) VALUES (?, ?, 'books', ?, 'ACTIVE', NULL)"
        ).run(collidingModuleGuid, seedErpGuid, now);
      }

      assert.throws(
        () => catalog.createSystem({
          name: `Issue 649 ${collision} Collision`,
          enabledModules: ['leases'],
          provisionModulesNow: false,
          provisioningOperationKey: rawKey,
        }, 'admin'),
        collision === 'erp' ? /reserved ERP GUID is already owned|ERP identity must be new|UNIQUE constraint failed/i : /Module identity must be new|UNIQUE constraint failed/i
      );

      assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM systems'), 0);
      assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM erp_modules'), 0);
      if (collision === 'erp') {
        assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM catalog_erp_identities'), 1);
        assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM catalog_module_identities'), 0);
        assert.equal(catalog.catalogDb.prepare('SELECT erp_guid FROM catalog_erp_identities').get().erp_guid, collidingErpGuid);
      } else {
        assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM catalog_erp_identities'), 1);
        assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM catalog_module_identities'), 1);
        assert.equal(catalog.catalogDb.prepare('SELECT erp_guid FROM catalog_erp_identities').get().erp_guid, seedErpGuid);
        assert.equal(catalog.catalogDb.prepare('SELECT module_guid FROM catalog_module_identities').get().module_guid, collidingModuleGuid);
      }
    });
  }
});

test('a module-identity insert failure rolls back the entire Catalog registration transaction', async (t) => {
  const dataDir = tempDir();
  const catalog = createTestCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog.catalogDb.exec(`
    CREATE TRIGGER test_issue_649_abort_payroll_identity
    BEFORE INSERT ON catalog_module_identities
    WHEN NEW.module_type = 'payroll'
    BEGIN
      SELECT RAISE(ABORT, 'issue 649 injected module identity failure');
    END;
  `);

  assert.throws(
    () => catalog.createSystem({
      name: 'Issue 649 Atomic Rollback',
      enabledModules: ['leases', 'payroll'],
      provisionModulesNow: false,
    }, 'admin'),
    /issue 649 injected module identity failure/
  );

  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM systems'), 0);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM erp_modules'), 0);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM catalog_erp_identities'), 0);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM catalog_module_identities'), 0);
});

function spawnRegistrationWorker(dataDir) {
  const scriptPath = fileURLToPath(new URL('../../../scripts/test-fixtures/catalog-registration-worker.mjs', import.meta.url));
  const child = fork(scriptPath, [dataDir, 'Issue 649 Concurrent Registration'], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    execArgv: [],
  });
  let readyResolve;
  let readyReject;
  let resultResolve;
  let resultReject;
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  const result = new Promise((resolve, reject) => { resultResolve = resolve; resultReject = reject; });
  child.on('message', (message) => {
    if (message.type === 'ready') readyResolve();
    else if (message.type === 'startup-error') {
      const error = new Error(message.message);
      readyReject(error);
      resultReject(error);
    } else if (message.type === 'result') resultResolve(message);
  });
  child.on('error', (error) => {
    readyReject(error);
    resultReject(error);
  });
  child.on('exit', (code) => {
    if (code !== 0) {
      const error = new Error(`Catalog registration child exited with code ${code}.`);
      readyReject(error);
      resultReject(error);
    }
  });
  return { child, ready, result, start: () => child.send({ type: 'start' }) };
}

test('concurrent attempts to register the same ERP name cannot publish duplicate identities', async (t) => {
  const dataDir = tempDir();
  const bootstrapCatalog = createTestCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  await bootstrapCatalog.closeAll();

  const workers = [];
  let catalog = null;
  t.after(async () => {
    await catalog?.closeAll();
    await Promise.all(workers.map(async ({ child }) => {
      if (child.exitCode === null && child.signalCode === null) {
        await new Promise((resolve) => {
          child.once('exit', resolve);
          child.kill();
        });
      }
    }));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  // Initialize each process's Catalog connection before introducing write
  // contention. The registration operations themselves are still released
  // together below, so this retains the cross-process uniqueness race while
  // avoiding an unrelated race in Catalog startup / PRAGMA initialization.
  const firstWorker = spawnRegistrationWorker(dataDir);
  workers.push(firstWorker);
  await firstWorker.ready;

  const secondWorker = spawnRegistrationWorker(dataDir);
  workers.push(secondWorker);
  await secondWorker.ready;

  workers.forEach((entry) => entry.start());
  const results = await Promise.all(workers.map((entry) => entry.result));
  const successes = results.filter((entry) => entry.ok);
  const failures = results.filter((entry) => !entry.ok);

  assert.equal(successes.length, 1, JSON.stringify(results));
  assert.equal(failures.length, 1, JSON.stringify(results));
  assert.match(failures[0].message, /UNIQUE constraint failed: systems\.name|already exists|PATH_NAMESPACE_CONFLICT/i);

  catalog = createTestCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM systems'), 1);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM catalog_erp_identities'), 1);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM catalog_module_identities'), ERP_MODULE_TYPES.length);
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM erp_modules'), ERP_MODULE_TYPES.length);
});


function registerLegacyFixture(dataDir, catalog) {
  const systemsDir = path.join(dataDir, 'systems');
  fs.mkdirSync(systemsDir, { recursive: true });
  fs.writeFileSync(path.join(systemsDir, 'legacy-safe.db'), 'isolated legacy Books fixture');
  catalog.registerLegacySystemFile({
    slug: 'legacy-safe',
    name: 'Issue 649 Legacy Registration',
    dbFilename: 'legacy-safe.db',
    attachmentsDirname: 'legacy-safe/attachments',
    enabledModules: ['leases'],
  });
  return catalog.catalogDb.prepare(
    'SELECT id, erp_guid FROM systems WHERE slug = ?'
  ).get('legacy-safe');
}

function legacyIdentitySnapshot(db, erpGuid) {
  return {
    system: db.prepare('SELECT id, slug, erp_guid, erp_db_filename, db_filename, path_generation_id FROM systems WHERE erp_guid = ?').get(erpGuid),
    erpIdentity: db.prepare('SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?').get(erpGuid),
    moduleIdentities: db.prepare('SELECT module_guid, erp_guid, module_type, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type').all(erpGuid),
    modules: db.prepare('SELECT module_guid, erp_guid, module_type, status, db_filename, path_generation_id FROM erp_modules WHERE erp_guid = ? ORDER BY module_type').all(erpGuid),
  };
}

test('legacy startup validates existing ERP/module identities without generating or changing identity data', async (t) => {
  const dataDir = tempDir();
  let catalog = createTestCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const system = registerLegacyFixture(dataDir, catalog);
  const before = legacyIdentitySnapshot(catalog.catalogDb, system.erp_guid);
  assert.equal(before.moduleIdentities.length, ERP_MODULE_TYPES.length);
  assert.equal(before.modules.length, ERP_MODULE_TYPES.length);
  assert.equal(before.system.path_generation_id, '');

  await catalog.closeAll();
  catalog = createTestCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const after = legacyIdentitySnapshot(catalog.catalogDb, system.erp_guid);
  assert.deepEqual(after, before);
  assert.ok(after.modules.every((row) => !row.db_filename.includes('/default.db')));
  assert.equal(after.modules.find((row) => row.module_type === 'leases').db_filename, 'apps/leasing/legacy-safe.db');
  assert.equal(after.modules.find((row) => row.module_type === 'books').db_filename, 'legacy-safe.db');
});

test('legacy startup fails closed when an existing module row is missing instead of generating a replacement identity', async (t) => {
  const dataDir = tempDir();
  let catalog = createTestCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const system = registerLegacyFixture(dataDir, catalog);
  catalog.catalogDb.prepare(
    "DELETE FROM erp_modules WHERE erp_guid = ? AND module_type = 'leases'"
  ).run(system.erp_guid);
  const before = legacyIdentitySnapshot(catalog.catalogDb, system.erp_guid);
  assert.equal(before.moduleIdentities.length, ERP_MODULE_TYPES.length);
  assert.equal(before.modules.length, ERP_MODULE_TYPES.length - 1);

  await catalog.closeAll();
  assert.throws(
    () => createTestCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true }),
    (error) => error.code === 'LEGACY_MODULE_IDENTITY_INCOMPLETE'
  );

  const verify = new DatabaseSync(path.join(dataDir, 'catalog.db'), { readOnly: true });
  try {
    const after = legacyIdentitySnapshot(verify, system.erp_guid);
    assert.deepEqual(after, before, 'failed startup must not repair or generate identity rows');
  } finally {
    verify.close();
  }
});

test('legacy registration rejects missing or blank slugs and derives module filenames only from a valid registered slug', async (t) => {
  const dataDir = tempDir();
  const catalog = createTestCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const systemsDir = path.join(dataDir, 'systems');
  fs.mkdirSync(systemsDir, { recursive: true });
  fs.writeFileSync(path.join(systemsDir, 'legacy-safe.db'), 'isolated legacy Books fixture');

  for (const slug of [undefined, '']) {
    assert.throws(
      () => catalog.registerLegacySystemFile({
        slug,
        name: `Issue 649 Invalid Legacy Slug ${slug === undefined ? 'missing' : 'blank'}`,
        dbFilename: 'legacy-safe.db',
        attachmentsDirname: 'legacy-safe/attachments',
      }),
      /Legacy system registration paths must match the generated system slug/
    );
  }
  assert.equal(scalar(catalog.catalogDb, 'SELECT COUNT(*) AS count FROM systems'), 0);

  const system = catalog.registerLegacySystemFile({
    slug: 'legacy-safe',
    name: 'Issue 649 Safe Legacy Slug',
    dbFilename: 'legacy-safe.db',
    attachmentsDirname: 'legacy-safe/attachments',
  });
  const row = catalog.catalogDb.prepare(
    'SELECT erp_guid FROM systems WHERE id = ?'
  ).get(system.id);
  const modules = catalog.catalogDb.prepare(
    'SELECT module_type, db_filename FROM erp_modules WHERE erp_guid = ?'
  ).all(row.erp_guid);
  assert.equal(modules.length, ERP_MODULE_TYPES.length);
  assert.equal(modules.find((module) => module.module_type === 'books').db_filename, 'legacy-safe.db');
  assert.equal(modules.find((module) => module.module_type === 'leases').db_filename, 'apps/leasing/legacy-safe.db');
  assert.ok(modules.every((module) => !module.db_filename.includes('default')));
});
