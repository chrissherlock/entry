import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureCatalogPathProvisioningSchema } from '../../../src/models/catalog/path-provisioning.js';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-path-provisioning-'));
}

function assertDatabaseClaim(generation, role, relativePath, moduleGuid = null, moduleType = null) {
  for (const [suffix, suffixRole] of [
    ['', role],
    ['-wal', role + '-wal'],
    ['-shm', role + '-shm'],
    ['-journal', role + '-journal'],
  ]) {
    assert.ok(
      generation.claims.some((claim) =>
        claim.targetRole === suffixRole &&
        claim.relativePath === relativePath + suffix &&
        (claim.moduleGuid || null) === moduleGuid &&
        (claim.moduleType || null) === moduleType
      ),
      `missing ${suffixRole} claim for ${relativePath + suffix}`,
    );
  }
}


function legacyProvisioningSchemaDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE systems (
      id INTEGER PRIMARY KEY,
      slug TEXT NOT NULL,
      db_filename TEXT NOT NULL,
      attachments_dirname TEXT NOT NULL,
      erp_guid TEXT NOT NULL,
      erp_db_filename TEXT NOT NULL
    );
    CREATE TABLE erp_modules (
      id INTEGER PRIMARY KEY,
      module_guid TEXT NOT NULL,
      erp_guid TEXT NOT NULL,
      module_type TEXT NOT NULL,
      db_filename TEXT NOT NULL
    );
    CREATE TABLE catalog_path_schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
    CREATE TABLE catalog_path_generations (
      generation_id TEXT PRIMARY KEY,
      erp_guid TEXT NOT NULL,
      lifecycle_state TEXT NOT NULL
    );
    CREATE TABLE catalog_path_claims (
      claim_id TEXT PRIMARY KEY,
      generation_id TEXT NOT NULL,
      erp_guid TEXT NOT NULL,
      module_guid TEXT,
      module_type TEXT,
      target_role TEXT NOT NULL,
      canonical_relative_path TEXT,
      claim_state TEXT NOT NULL
    );
  `);
  return db;
}

test('Catalog provisioning schema migration is additive, idempotent and transactionally rollbackable', () => {
  const db = legacyProvisioningSchemaDb();
  try {
    db.exec('BEGIN;');
    ensureCatalogPathProvisioningSchema(db);
    assert.equal(db.isTransaction, true, 'migration must participate in the caller transaction');
    db.exec('COMMIT;');
    assert.equal(db.prepare('PRAGMA table_info(systems)').all().some((column) => column.name === 'path_generation_id'), true);
    assert.equal(db.prepare('PRAGMA table_info(erp_modules)').all().some((column) => column.name === 'path_generation_id'), true);
    assert.equal(db.prepare('SELECT MAX(version) AS version FROM catalog_path_schema_migrations').get().version, 4);

    db.exec('BEGIN;');
    ensureCatalogPathProvisioningSchema(db);
    db.exec('COMMIT;');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM catalog_path_schema_migrations WHERE version = 4').get().count, 1);

    const rollbackDb = legacyProvisioningSchemaDb();
    try {
      rollbackDb.exec('BEGIN;');
      const failingDb = new Proxy(rollbackDb, {
        get(target, property) {
          if (property === 'exec') {
            return (sql) => {
              if (sql.includes('trg_catalog_module_path_generation_immutable')) {
                return target.exec(`${sql}\nCREATE TABL injected_path_provisioning_failure;`);
              }
              return target.exec(sql);
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      assert.throws(() => ensureCatalogPathProvisioningSchema(failingDb), /syntax error/i);
      rollbackDb.exec('ROLLBACK;');
      assert.equal(rollbackDb.prepare('PRAGMA table_info(systems)').all().some((column) => column.name === 'path_generation_id'), false);
      assert.equal(rollbackDb.prepare('PRAGMA table_info(erp_modules)').all().some((column) => column.name === 'path_generation_id'), false);
      assert.equal(rollbackDb.prepare('SELECT COUNT(*) AS count FROM catalog_path_schema_migrations').get().count, 0);
    } finally {
      rollbackDb.close();
    }
  } finally {
    db.close();
  }
});

test('Catalog path-provisioning migration adds generation bindings to systems and modules', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const systemsColumns = new Set(catalog.catalogDb.prepare('PRAGMA table_info(systems)').all().map((row) => row.name));
  const moduleColumns = new Set(catalog.catalogDb.prepare('PRAGMA table_info(erp_modules)').all().map((row) => row.name));
  assert.equal(systemsColumns.has('path_generation_id'), true);
  assert.equal(moduleColumns.has('path_generation_id'), true);
  assert.equal(
    catalog.catalogDb.prepare('SELECT MAX(version) AS version FROM catalog_path_schema_migrations').get().version,
    6,
  );
});

test('create Idempotency-Key replays only the same canonical request', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const request = {
    name: 'Idempotent Create',
    description: 'Original description',
    enabledModules: ['leases'],
    provisionModulesNow: false,
    provisioningOperationKey: 'create-request-key',
  };
  const first = catalog.createSystem(request, 'admin');
  const replay = catalog.createSystem({ ...request, enabledModules: ['leases'] }, 'admin');
  assert.equal(replay.id, first.id);
  assert.equal(replay.provisioningOperationReplayed, true);

  assert.throws(
    () => catalog.createSystem({ ...request, name: 'Changed Name' }, 'admin'),
    (error) => error.code === 'IDEMPOTENCY_KEY_REUSED',
  );
  assert.throws(
    () => catalog.createSystem({ ...request, description: 'Changed description' }, 'admin'),
    (error) => error.code === 'IDEMPOTENCY_KEY_REUSED',
  );
  assert.equal(catalog.listSystems().filter((system) => system.name === 'Idempotent Create').length, 1);
});

test('clone Idempotency-Key binds source, mode and selected-user policy', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const source = catalog.createSystem({
    name: 'Clone Idempotency Source',
    initialAdmin: {
      username: 'source-admin',
      password: 'SourceAdminPass123!',
      givenName: 'Source',
      familyName: 'Admin',
    },
  }, 'admin');
  const sourceUser = catalog.getSystemContext(source.slug).auth.listUsers()[0];
  const request = {
    name: 'Idempotent Clone',
    cloneMode: 'structure_only',
    selectedUserIds: [sourceUser.id],
    devAdminUsername: 'path-provisioning-operator',
    devPassword: 'StructureClonePass123!',
    provisioningOperationKey: 'clone-request-key',
  };
  const first = catalog.cloneSystem(source.id, request, 'admin');
  const replay = catalog.cloneSystem(source.id, { ...request, selectedUserIds: [sourceUser.id] }, 'admin');
  assert.equal(replay.system.id, first.system.id);
  assert.equal(replay.operationAlreadyCompleted, true);

  assert.throws(
    () => catalog.cloneSystem(source.id, { ...request, devPassword: 'DifferentClonePassword123!' }, 'admin'),
    (error) => error.code === 'IDEMPOTENCY_CREDENTIAL_MISMATCH',
  );

  assert.throws(
    () => catalog.cloneSystem(source.id, { ...request, cloneMode: 'deidentified' }, 'admin'),
    (error) => error.code === 'IDEMPOTENCY_KEY_REUSED',
  );
  assert.throws(
    () => catalog.cloneSystem(source.id, { ...request, selectedUserIds: [] }, 'admin'),
    (error) => error.code === 'IDEMPOTENCY_KEY_REUSED',
  );
});

test('new system reserves the complete namespace and binds Books, ERP and every module identity before activation', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const system = catalog.createSystem({
    name: 'Reservation Bound Company',
    enabledModules: ['leases'],
    provisionModulesNow: false,
  }, 'admin');

  assert.ok(system.pathGenerationId);
  const generation = catalog.pathReservations.read({
    generationId: system.pathGenerationId,
    erpGuid: system.erpGuid,
  });
  assert.equal(generation.lifecycleState, 'active');
  assert.equal(generation.claims.length, 59, 'all directories, databases, aliases and SQLite sidecars are reserved');

  assert.ok(generation.claims.some((claim) =>
    claim.targetRole === 'system-directory' && claim.relativePath === `systems/${system.slug}`
  ));
  assert.ok(generation.claims.some((claim) =>
    claim.targetRole === 'attachments-directory' && claim.relativePath === `systems/${system.attachmentsDirname}`
  ));
  assertDatabaseClaim(generation, 'books-database', `systems/${system.dbFilename}`,
    catalog.listErpModules(system.erpGuid).find((module) => module.moduleType === 'books').moduleGuid, 'books');
  assertDatabaseClaim(generation, 'erp-database', system.erpDbFilename);

  const modules = catalog.listErpModules(system.erpGuid);
  assert.equal(modules.length, 12);
  assert.ok(modules.every((module) => module.pathGenerationId === system.pathGenerationId));
  for (const module of modules) {
    assert.ok(!module.dbFilename.includes('/default.db'), `${module.moduleType} must use the reserved system slug`);
    if (module.moduleType === 'books') continue;
    assertDatabaseClaim(generation, 'module-database', module.dbFilename, module.moduleGuid, module.moduleType);
  }
  assertDatabaseClaim(
    generation,
    'module-database-legacy-alias',
    `apps/leases/${system.slug}.db`,
    modules.find((module) => module.moduleType === 'leases').moduleGuid,
    'leases',
  );

  const systemRow = catalog.catalogDb.prepare(
    'SELECT path_generation_id FROM systems WHERE id = ?'
  ).get(system.id);
  assert.equal(systemRow.path_generation_id, system.pathGenerationId);
  assert.equal(fs.existsSync(path.join(dataDir, 'systems', system.dbFilename)), true);
  assert.equal(fs.existsSync(path.join(dataDir, system.erpDbFilename)), true);
});

test('lazy satellite provisioning uses the bound module claim and blocks unbound legacy systems', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const system = catalog.createSystem({
    name: 'Lazy Module Company',
    enabledModules: ['leases'],
    provisionModulesNow: false,
  }, 'admin');

  const result = catalog.provisionErpModules(system.id, ['leases'], 'admin');
  assert.ok(result.modules.some((module) => module.moduleType === 'leases' && module.provisioned));
  const canonicalLeasesDb = path.join(dataDir, 'apps', 'leasing', `${system.slug}.db`);
  const legacyAliasDb = path.join(dataDir, 'apps', 'leases', `${system.slug}.db`);
  assert.equal(fs.existsSync(canonicalLeasesDb), true);
  assert.equal(fs.existsSync(legacyAliasDb), false, "the legacy alias is reserved but is not the module's canonical database");

  // Simulate a pre-migration operational row. Production legacy import is
  // deliberately disabled; unbound rows must not provision or allocate paths.
  catalog.catalogDb.exec(`
    DROP TRIGGER trg_catalog_system_path_generation_immutable;
    DROP TRIGGER trg_catalog_module_path_generation_immutable;
  `);
  catalog.catalogDb.prepare('UPDATE systems SET path_generation_id = ? WHERE id = ?').run('', system.id);
  assert.throws(
    () => catalog.catalogDb.prepare('UPDATE systems SET path_generation_id = ? WHERE id = ?').run('missing-generation', system.id),
    /path generation does not match its ERP identity/i,
    'legacy binding updates must validate generation and claims',
  );
  catalog.catalogDb.prepare('UPDATE erp_modules SET path_generation_id = ? WHERE erp_guid = ?').run('', system.erpGuid);

  assert.throws(
    () => catalog.provisionErpModules(system.id, ['loans'], 'admin'),
    /no path-generation reservation/i,
  );
  const systemCount = Number(catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM systems').get().count);
  assert.throws(
    () => catalog.createSystem({ name: 'Must Wait For Legacy Disposition' }, 'admin'),
    (error) => error.code === 'LEGACY_PATH_DISPOSITION_REQUIRED',
  );
  assert.equal(Number(catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM systems').get().count), systemCount);
  assert.equal(fs.existsSync(path.join(dataDir, 'systems', 'must-wait-for-legacy-disposition.db')), false);
});

test('failed registration removes every target and releases only after complete cleanup verification', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const stableSystem = catalog.createSystem({ name: 'Stable Generation', provisionModulesNow: false }, 'admin');
  const stableGenerationId = stableSystem.pathGenerationId;
  catalog.catalogDb.exec(`
    CREATE TRIGGER force_test_registration_failure
    BEFORE INSERT ON systems
    WHEN NEW.path_generation_id <> ''
    BEGIN
      SELECT RAISE(ABORT, 'forced provisioning registration failure');
    END;
  `);

  assert.throws(
    () => catalog.createSystem({ name: 'Rollback Candidate', provisionModulesNow: false }, 'admin'),
    /forced provisioning registration failure/i,
  );
  catalog.catalogDb.exec('DROP TRIGGER force_test_registration_failure');

  const row = catalog.catalogDb.prepare(
    'SELECT generation_id AS generationId, erp_guid AS erpGuid, lifecycle_state AS lifecycleState FROM catalog_path_generations ORDER BY rowid DESC LIMIT 1'
  ).get();
  assert.ok(row);
  assert.equal(row.lifecycleState, 'retired');
  const generation = catalog.pathReservations.read({ generationId: row.generationId, erpGuid: row.erpGuid });
  assert.ok(generation.claims.every((claim) => claim.state === 'released'));
  assert.equal(
    catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM systems WHERE path_generation_id = ?').get(row.generationId).count,
    0,
  );
  assert.equal(
    catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM erp_modules WHERE path_generation_id = ?').get(row.generationId).count,
    0,
  );
  for (const claim of generation.claims) {
    assert.equal(
      fs.existsSync(path.join(dataDir, ...claim.relativePath.split('/'))),
      false,
      `rollback must remove ${claim.relativePath}`,
    );
  }

  const stableGeneration = catalog.pathReservations.read({
    generationId: stableGenerationId,
    erpGuid: stableSystem.erpGuid,
  });
  assert.equal(stableGeneration.lifecycleState, 'active');
  assert.ok(stableGeneration.claims.every((claim) => claim.state === 'active'),
    'rollback must not release or alter another generation’s claims');

  const retry = catalog.createSystem({ name: 'Rollback Candidate', provisionModulesNow: false }, 'admin');
  assert.equal(retry.slug, 'rollback-candidate', 'a fully cleaned reservation may be retried with the same slug');
  assert.notEqual(retry.pathGenerationId, row.generationId);
  assert.equal(catalog.pathReservations.read({
    generationId: retry.pathGenerationId,
    erpGuid: retry.erpGuid,
  }).lifecycleState, 'active');
});


test('failure after satellite provisioning releases the generation only after all target files are removed', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  catalog.catalogDb.exec(`
    CREATE TRIGGER force_catalog_create_audit_failure
    BEFORE INSERT ON catalog_audit_events
    WHEN NEW.action = 'system.create'
    BEGIN
      SELECT RAISE(ABORT, 'forced final provisioning audit failure');
    END;
  `);

  assert.throws(
    () => catalog.createSystem({ name: 'Late Rollback Candidate' }, 'admin'),
    /forced final provisioning audit failure/i,
  );
  catalog.catalogDb.exec('DROP TRIGGER force_catalog_create_audit_failure');

  const row = catalog.catalogDb.prepare(
    'SELECT generation_id AS generationId, erp_guid AS erpGuid, lifecycle_state AS lifecycleState FROM catalog_path_generations ORDER BY rowid DESC LIMIT 1'
  ).get();
  assert.equal(row.lifecycleState, 'retired');
  const generation = catalog.pathReservations.read({ generationId: row.generationId, erpGuid: row.erpGuid });
  assert.ok(generation.claims.every((claim) => claim.state === 'released'));
  for (const claim of generation.claims) {
    assert.equal(
      fs.existsSync(path.join(dataDir, ...claim.relativePath.split('/'))),
      false,
      `late rollback must remove ${claim.relativePath}`,
    );
  }
  assert.equal(catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM systems WHERE path_generation_id = ?').get(row.generationId).count, 0);
});

test('lazy module provisioning failure fences the active generation for manual repair', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const system = catalog.createSystem({
    name: 'Lazy Failure Candidate',
    enabledModules: ['leases'],
    provisionModulesNow: false,
  }, 'admin');
  const modulePath = path.join(dataDir, 'apps', 'leasing', `${system.slug}.db`);
  fs.mkdirSync(path.dirname(modulePath), { recursive: true });
  fs.mkdirSync(modulePath);

  assert.throws(
    () => catalog.provisionErpModules(system.id, ['leases'], 'admin'),
  );
  const generation = catalog.pathReservations.read({
    generationId: system.pathGenerationId,
    erpGuid: system.erpGuid,
  });
  assert.equal(generation.lifecycleState, 'manual_repair');
  assert.ok(generation.claims.every((claim) => claim.state === 'manual_repair'));
  assert.equal(fs.lstatSync(modulePath).isDirectory(), true, 'failed target remains visible for operator repair');
});

test('operational system and module rows cannot be assigned a fabricated generation', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const now = new Date().toISOString();
  const erpGuid = '11111111-1111-4111-8111-111111111111';
  const moduleGuid = '22222222-2222-4222-8222-222222222222';

  catalog.catalogDb.prepare(`
    INSERT INTO catalog_erp_identities (
      erp_guid, created_at, lifecycle_state, tombstoned_at, origin_system_id
    ) VALUES (?, ?, 'ACTIVE', NULL, NULL)
  `).run(erpGuid, now);

  assert.throws(() => catalog.catalogDb.prepare(`
    INSERT INTO systems (slug, name, db_filename, attachments_dirname, erp_guid, erp_db_filename, path_generation_id)
    VALUES ('forged-generation', 'Forged Generation', 'forged-generation.db',
      'forged-generation/attachments', ?, ?, 'missing-generation')
  `).run(erpGuid, `erps/${erpGuid}/erp.db`), /path generation does not match its ERP identity/i);

  // A blank generation is the supported legacy/unbound state. Register a
  // matching system and module identity, then prove the module row cannot be
  // bound to a fabricated generation either.
  catalog.catalogDb.prepare(`
    INSERT INTO systems (slug, name, db_filename, attachments_dirname, erp_guid, erp_db_filename, path_generation_id)
    VALUES ('module-generation-owner', 'Module Generation Owner', 'module-generation-owner.db',
      'module-generation-owner/attachments', ?, ?, '')
  `).run(erpGuid, `erps/${erpGuid}/erp.db`);
  catalog.catalogDb.prepare(`
    INSERT INTO catalog_module_identities (
      module_guid, erp_guid, module_type, created_at, lifecycle_state, tombstoned_at
    ) VALUES (?, ?, 'leases', ?, 'ACTIVE', NULL)
  `).run(moduleGuid, erpGuid, now);

  assert.throws(() => catalog.catalogDb.prepare(`
    INSERT INTO erp_modules (
      module_guid, erp_guid, module_type, display_name, status, db_filename, path_generation_id
    ) VALUES (?, ?, 'leases', 'Leases', 'active', 'apps/leasing/module-generation-owner.db', 'missing-generation')
  `).run(moduleGuid, erpGuid), /path generation does not match its ERP identity/i);

});
