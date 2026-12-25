import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  applyCatalogErpIdentityMigrationV1,
  assertCatalogIdentitySchemaV1,
  ensureCatalogErpModulesCompatibilityV1,
  planCatalogErpIdentityMigrationV1,
} from '../../../src/models/catalog/erp-identity-migration.js';

const ERP = '11111111-1111-4111-8111-111111111111';
const ERP_UNUSED = '22222222-2222-4222-8222-222222222222';
const BOOKS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOOKS_UNUSED = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const LEASES = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CREATED = '2026-12-20T00:00:00.000Z';

function makeDb(databasePath = ':memory:') {
  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE systems (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      db_filename TEXT NOT NULL UNIQUE,
      attachments_dirname TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'AUD',
      accounting_method TEXT NOT NULL DEFAULT 'accrual',
      fiscal_year_start TEXT NOT NULL DEFAULT '',
      fiscal_year_end TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      is_archived INTEGER NOT NULL DEFAULT 0,
      is_tutorial INTEGER NOT NULL DEFAULT 0,
      environment TEXT NOT NULL DEFAULT 'prod',
      pipeline_id INTEGER DEFAULT NULL,
      enabled_modules_json TEXT NOT NULL DEFAULT '[]',
      erp_guid TEXT NOT NULL,
      erp_db_filename TEXT NOT NULL,
      erp_migrated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      path_generation_id TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE erp_modules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      module_guid TEXT NOT NULL UNIQUE,
      erp_guid TEXT NOT NULL,
      module_type TEXT NOT NULL CHECK (module_type IN (
        'books', 'leases', 'loans', 'stock', 'payroll', 'treasury',
        'payables', 'receivables', 'tax', 'assets', 'projects', 'investments'
      )),
      display_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      db_filename TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      path_generation_id TEXT NOT NULL DEFAULT ''
    );

    CREATE INDEX idx_erp_modules_erp_guid ON erp_modules(erp_guid);
    CREATE INDEX idx_test_system_slug ON systems(slug);
    CREATE INDEX idx_test_module_type ON erp_modules(module_type);

    CREATE TABLE trigger_events (kind TEXT NOT NULL);
    CREATE TRIGGER trg_test_systems_update
      AFTER UPDATE OF name ON systems
      BEGIN INSERT INTO trigger_events(kind) VALUES ('system'); END;
    CREATE TRIGGER trg_test_modules_update
      AFTER UPDATE OF status ON erp_modules
      BEGIN INSERT INTO trigger_events(kind) VALUES ('module'); END;

    CREATE TABLE change_packages (
      id INTEGER PRIMARY KEY,
      source_system_id INTEGER REFERENCES systems(id) ON DELETE SET NULL,
      payload TEXT NOT NULL
    );
    CREATE TABLE promotion_history (
      id INTEGER PRIMARY KEY,
      target_system_id INTEGER REFERENCES systems(id) ON DELETE SET NULL,
      detail TEXT NOT NULL
    );
  `);

  db.prepare(`
    INSERT INTO systems
      (id, slug, name, db_filename, attachments_dirname, is_archived,
       erp_guid, erp_db_filename, created_at)
    VALUES (1, 'archived-a', 'Archived A', 'archived-a.db', 'archived-a',
            1, ?, ?, ?)
  `).run(ERP, `erps/${ERP}/erp.db`, CREATED);
  db.prepare(`
    INSERT INTO erp_modules
      (id, module_guid, erp_guid, module_type, display_name, status,
       db_filename, created_at, updated_at)
    VALUES (1, ?, ?, 'books', 'Books', 'active', 'archived-a.db', ?, ?)
  `).run(BOOKS, ERP, CREATED, CREATED);
  db.prepare(`
    INSERT INTO erp_modules
      (id, module_guid, erp_guid, module_type, display_name, status,
       db_filename, created_at, updated_at)
    VALUES (2, ?, ?, 'leases', 'Leases', 'disabled', 'apps/leasing/archived-a.db', ?, ?)
  `).run(LEASES, ERP, CREATED, CREATED);
  db.prepare('INSERT INTO change_packages (id, source_system_id, payload) VALUES (1, 1, ?)').run('package');
  db.prepare('INSERT INTO promotion_history (id, target_system_id, detail) VALUES (1, 1, ?)').run('promotion');

  // Retain AUTOINCREMENT high-water marks even when the highest rows were deleted.
  db.prepare(`
    INSERT INTO systems
      (id, slug, name, db_filename, attachments_dirname, erp_guid, erp_db_filename, created_at)
    VALUES (40, 'removed-system', 'Removed System', 'removed.db', 'removed',
            ?, ?, ?)
  `).run(ERP_UNUSED, `erps/${ERP_UNUSED}/erp.db`, CREATED);
  db.prepare(`
    INSERT INTO erp_modules
      (id, module_guid, erp_guid, module_type, display_name, status, db_filename, created_at, updated_at)
    VALUES (55, ?, ?, 'books', 'Removed Books', 'active', 'removed.db', ?, ?)
  `).run(BOOKS_UNUSED, ERP_UNUSED, CREATED, CREATED);
  db.exec('DELETE FROM erp_modules WHERE id = 55; DELETE FROM systems WHERE id = 40;');
  return db;
}

function downgradeModuleTypeCheck(db, legacyTypes = ['books', 'leases', 'loans', 'stock', 'payroll']) {
  const table = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'erp_modules'"
  ).get();
  const columns = db.prepare('PRAGMA table_xinfo("erp_modules")').all()
    .filter((column) => Number(column.hidden || 0) === 0)
    .map((column) => column.name);
  const objects = db.prepare(
    "SELECT sql FROM sqlite_master WHERE tbl_name = 'erp_modules' AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY CASE type WHEN 'index' THEN 0 ELSE 1 END, name"
  ).all();
  const sequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'erp_modules'").get()?.seq || 0;
  const dependentRegistryGuard = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_catalog_module_identity_retire_operational_first'"
  ).get();
  const legacyCheck = `CHECK (module_type IN (${legacyTypes.map((value) => `'${value}'`).join(', ')}))`;
  const createAt = table.sql.indexOf('CREATE TABLE');
  const openParen = table.sql.indexOf('(', createAt);
  if (createAt < 0 || openParen < 0) throw new Error('Test fixture cannot rename the erp_modules table.');
  const renamedSql = table.sql.slice(0, createAt)
    + 'CREATE TABLE erp_modules_legacy '
    + table.sql.slice(openParen);
  const checkStart = renamedSql.indexOf('CHECK (module_type IN (');
  const checkEnd = renamedSql.indexOf('))', checkStart);
  if (checkStart < 0 || checkEnd < 0) {
    throw new Error('Test fixture cannot rewrite the erp_modules module_type CHECK.');
  }
  const legacySql = renamedSql.slice(0, checkStart) + legacyCheck + renamedSql.slice(checkEnd + 2);

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec(legacySql);
    const columnList = columns.map((column) => '"' + column.replaceAll('"', '""') + '"').join(', ');
    db.exec(`INSERT INTO erp_modules_legacy (${columnList}) SELECT ${columnList} FROM erp_modules`);
    if (dependentRegistryGuard?.sql) {
      db.exec('DROP TRIGGER trg_catalog_module_identity_retire_operational_first');
    }
    db.exec('DROP TABLE erp_modules');
    db.exec('ALTER TABLE erp_modules_legacy RENAME TO erp_modules');
    for (const object of objects) db.exec(object.sql);
    if (dependentRegistryGuard?.sql) db.exec(dependentRegistryGuard.sql);
    const currentSequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'erp_modules'").get()?.seq || 0;
    const nextSequence = Math.max(Number(sequence), Number(currentSequence));
    if (nextSequence > 0) {
      db.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'erp_modules'").run(nextSequence);
    }
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

function snapshot(db) {
  const tables = ['systems', 'erp_modules', 'change_packages', 'promotion_history', 'trigger_events'];
  const rows = Object.fromEntries(tables.map((table) => [
    table,
    db.prepare(`SELECT * FROM "${table}" ORDER BY 1`).all(),
  ]));
  const objects = db.prepare(`
    SELECT type, name, tbl_name, sql
    FROM sqlite_master
    WHERE type IN ('table', 'index', 'trigger')
      AND name NOT LIKE 'sqlite_%'
    ORDER BY type, name
  `).all();
  const sequences = db.prepare('SELECT name, seq FROM sqlite_sequence ORDER BY name').all();
  return { rows, objects, sequences };
}

test('dry-run identity migration is read-only and reports archived records and FK dependants', () => {
  const db = makeDb();
  try {
    const before = snapshot(db);
    const plan = planCatalogErpIdentityMigrationV1(db);
    const after = snapshot(db);
    assert.equal(plan.healthy, true);
    assert.deepEqual(plan.counts, {
      systems: 1,
      archivedSystems: 1,
      modules: 2,
      erpIdentitiesToInsert: 1,
      moduleIdentitiesToInsert: 2,
    });
    assert.deepEqual(plan.beforeRowCounts, {
      change_packages: 1,
      erp_modules: 2,
      promotion_history: 1,
      systems: 1,
      trigger_events: 0,
    });
    assert.deepEqual(plan.expectedAfterRowCounts, {
      ...plan.beforeRowCounts,
      catalog_erp_identities: 1,
      catalog_module_identities: 2,
      catalog_identity_schema_migrations: 1,
    });
    assert.deepEqual(plan.plannedSchemaChanges.rebuildTables, ['systems', 'erp_modules']);
    assert.deepEqual(plan.plannedSchemaChanges.createIndexes, [
      'idx_catalog_module_identities_erp',
      'idx_systems_erp_guid_unique',
    ]);
    assert.deepEqual(plan.plannedForeignKeys, [
      { table: 'systems', from: ['erp_guid'], parent: 'catalog_erp_identities', to: ['erp_guid'], onDelete: 'RESTRICT', onUpdate: 'RESTRICT' },
      { table: 'erp_modules', from: ['module_guid', 'erp_guid', 'module_type'], parent: 'catalog_module_identities', to: ['module_guid', 'erp_guid', 'module_type'], onDelete: 'RESTRICT', onUpdate: 'RESTRICT' },
    ]);

    assert.ok(plan.plannedSchemaChanges.createTriggers.includes('trg_catalog_module_identity_retire_operational_first'));
    assert.deepEqual(
      plan.dependencies.map((item) => [item.childTable, item.parentTable, item.from, item.to, item.onDelete]),
      [
        ['change_packages', 'systems', 'source_system_id', 'id', 'SET NULL'],
        ['promotion_history', 'systems', 'target_system_id', 'id', 'SET NULL'],
      ],
    );
    assert.deepEqual(after, before);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'catalog_erp_identities'").get(), undefined);
  } finally {
    db.close();
  }
});

test('identity migration preserves all operational rows, child references, indexes, triggers and AUTOINCREMENT state', () => {
  const db = makeDb();
  try {
    const before = snapshot(db);
    const result = applyCatalogErpIdentityMigrationV1(db, { now: '2026-12-25T12:00:00.000Z' });
    const after = snapshot(db);

    assert.equal(result.applied, true);
    assert.equal(result.verification.integrity, 'ok');
    assert.equal(result.verification.systems, 1);
    assert.equal(result.verification.modules, 2);
    assert.equal(Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys), 1);
    for (const table of ['systems', 'erp_modules', 'change_packages', 'promotion_history']) {
      assert.deepEqual(after.rows[table], before.rows[table], `${table} rows must be byte-value equivalent`);
    }
    for (const name of ['idx_test_system_slug', 'idx_erp_modules_erp_guid', 'idx_test_module_type']) {
      assert.ok(after.objects.some((item) => item.type === 'index' && item.name === name), `preserve ${name}`);
    }
    for (const name of ['trg_test_systems_update', 'trg_test_modules_update']) {
      assert.ok(after.objects.some((item) => item.type === 'trigger' && item.name === name), `preserve ${name}`);
    }
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS count FROM pragma_foreign_key_list('systems') WHERE [table] = 'catalog_erp_identities'").get().count,
      1,
    );
    assert.equal(
      db.prepare("SELECT COUNT(*) AS count FROM pragma_foreign_key_list('erp_modules') WHERE [table] = 'catalog_module_identities'").get().count,
      3,
    );
    assert.equal(
      db.prepare("SELECT COUNT(*) AS count FROM pragma_foreign_key_list('change_packages') WHERE [table] = 'systems'").get().count,
      1,
    );
    assert.equal(
      db.prepare("SELECT COUNT(*) AS count FROM pragma_foreign_key_list('promotion_history') WHERE [table] = 'systems'").get().count,
      1,
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count, 2);
    assert.deepEqual(
      db.prepare('SELECT erp_guid FROM catalog_erp_identities ORDER BY erp_guid').all().map((row) => row.erp_guid),
      [ERP],
      'the existing ERP GUID is copied exactly without replacement',
    );
    assert.deepEqual(
      db.prepare('SELECT module_guid, erp_guid, module_type FROM catalog_module_identities ORDER BY module_type').all()
        .map((row) => ({ module_guid: row.module_guid, erp_guid: row.erp_guid, module_type: row.module_type })),
      [
        { module_guid: BOOKS, erp_guid: ERP, module_type: 'books' },
        { module_guid: LEASES, erp_guid: ERP, module_type: 'leases' },
      ],
      'existing module GUIDs and their independently verified ownership are copied exactly',
    );
    assert.equal(db.prepare('SELECT origin_system_id FROM catalog_erp_identities').get().origin_system_id, 1);
    assert.equal(
      db.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(ERP).lifecycle_state,
      'ACTIVE',
      'an archived system retains its ACTIVE ERP identity',
    );

    assert.equal(db.prepare('SELECT erp_guid FROM catalog_erp_identities').get().erp_guid, ERP);
    assert.deepEqual(
      db.prepare('SELECT module_guid, erp_guid, module_type, lifecycle_state FROM catalog_module_identities ORDER BY module_type').all()
        .map((row) => ({
          module_guid: row.module_guid,
          erp_guid: row.erp_guid,
          module_type: row.module_type,
          lifecycle_state: row.lifecycle_state,
        })),
      [
        { module_guid: BOOKS, erp_guid: ERP, module_type: 'books', lifecycle_state: 'ACTIVE' },
        { module_guid: LEASES, erp_guid: ERP, module_type: 'leases', lifecycle_state: 'ACTIVE' },
      ],
    );
    assert.equal(
      db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'index' AND name = 'idx_catalog_module_identities_erp'").get().count,
      1,
    );
    const migrationMarker = db.prepare('SELECT version, name FROM catalog_identity_schema_migrations').get();
    assert.deepEqual(
      { version: migrationMarker.version, name: migrationMarker.name },
      { version: 1, name: 'catalog-erp-module-identity-registry-v1' },
    );

    assert.equal(db.prepare('SELECT lifecycle_state FROM catalog_erp_identities').get().lifecycle_state, 'ACTIVE');
    assert.equal(
      db.prepare('SELECT lifecycle_state FROM catalog_module_identities WHERE module_guid = ?').get(LEASES).lifecycle_state,
      'ACTIVE',
      'a disabled operational module remains an active permanent identity',
    );
    db.prepare('UPDATE systems SET name = ? WHERE id = 1').run('Archived A updated');
    db.prepare("UPDATE erp_modules SET status = 'disabled' WHERE id = 1").run();
    assert.deepEqual(db.prepare('SELECT kind FROM trigger_events ORDER BY rowid').all().map((row) => row.kind), ['system', 'module']);

    assert.throws(() => db.prepare(`
      INSERT INTO systems (slug, name, db_filename, attachments_dirname, erp_guid, erp_db_filename, created_at)
      VALUES ('duplicate-erp', 'Duplicate ERP', 'duplicate.db', 'duplicate', ?, 'erps/duplicate/erp.db', ?)
    `).run(ERP, CREATED), /UNIQUE constraint failed/);

    db.prepare('DELETE FROM erp_modules WHERE erp_guid = ?').run(ERP);
    db.prepare('DELETE FROM systems WHERE erp_guid = ?').run(ERP);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count, 2);
    assert.equal(db.prepare('SELECT source_system_id FROM change_packages WHERE id = 1').get().source_system_id, null);
    assert.equal(db.prepare('SELECT target_system_id FROM promotion_history WHERE id = 1').get().target_system_id, null);

    assert.equal(Number(db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'systems'").get().seq), 40);
    assert.equal(Number(db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'erp_modules'").get().seq), 55);
    const nextSystem = db.prepare(`
      INSERT INTO systems (slug, name, db_filename, attachments_dirname, erp_guid, erp_db_filename, created_at)
      VALUES ('next-system', 'Next System', 'next.db', 'next', ?, 'erps/next/erp.db', ?)
    `).run(ERP, CREATED);
    assert.equal(Number(nextSystem.lastInsertRowid), 41);
  } finally {
    db.close();
  }
});

test('module compatibility rebuild expands legacy CHECK without losing path columns, indexes or triggers', () => {
  const db = makeDb();
  try {
    db.prepare('UPDATE erp_modules SET path_generation_id = ? WHERE id = 1').run('legacy-module-generation');
    const beforeRows = db.prepare('SELECT * FROM erp_modules ORDER BY id').all();
    downgradeModuleTypeCheck(db);
    db.exec('BEGIN IMMEDIATE');
    const compatibilityRebuilt = ensureCatalogErpModulesCompatibilityV1(db);
    db.exec('COMMIT');
    assert.equal(compatibilityRebuilt, true);
    const afterRows = db.prepare('SELECT * FROM erp_modules ORDER BY id').all();
    assert.deepEqual(afterRows, beforeRows);
    assert.ok(db.prepare('PRAGMA table_info("erp_modules")').all().some((column) => column.name === 'path_generation_id'));
    assert.equal(db.prepare('SELECT path_generation_id FROM erp_modules WHERE id = 1').get().path_generation_id, 'legacy-module-generation');
    const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'erp_modules'").get().sql;
    for (const moduleType of ['treasury', 'payables', 'receivables', 'tax', 'assets', 'projects', 'investments']) {
      assert.ok(sql.includes(`'${moduleType}'`), `expanded CHECK includes ${moduleType}`);
    }
    for (const name of ['idx_erp_modules_erp_guid', 'idx_test_module_type']) {
      assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(name));
    }
    for (const name of ['trg_test_modules_update']) {
      assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(name));
    }
    db.prepare(`
      INSERT INTO erp_modules
        (module_guid, erp_guid, module_type, display_name, status, db_filename, created_at, updated_at)
      VALUES ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', ?, 'treasury', 'Treasury', 'active', 'treasury.db', ?, ?)
    `).run(ERP, CREATED, CREATED);
    assert.equal(db.prepare("SELECT module_type FROM erp_modules WHERE module_type = 'treasury'").get().module_type, 'treasury');
  } finally {
    db.close();
  }
});

test('module compatibility rebuild preserves installed identity FK and operational guards', () => {
  const db = makeDb();
  try {
    applyCatalogErpIdentityMigrationV1(db, { now: '2026-12-25T12:00:00.000Z' });
    db.prepare('UPDATE erp_modules SET path_generation_id = ? WHERE id = 1').run('identity-module-generation');
    downgradeModuleTypeCheck(db);
    db.exec('BEGIN IMMEDIATE');
    const compatibilityRebuilt = ensureCatalogErpModulesCompatibilityV1(db);
    const verification = assertCatalogIdentitySchemaV1(db);
    db.exec('COMMIT');
    assert.equal(compatibilityRebuilt, true);
    assert.equal(verification.modules, 2);
    assert.equal(db.prepare('SELECT path_generation_id FROM erp_modules WHERE id = 1').get().path_generation_id, 'identity-module-generation');
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS count FROM pragma_foreign_key_list('erp_modules') WHERE [table] = 'catalog_module_identities'").get().count,
      3,
    );
    db.prepare(`
      INSERT INTO catalog_module_identities
        (module_guid, erp_guid, module_type, created_at, lifecycle_state, tombstoned_at)
      VALUES ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', ?, 'treasury', ?, 'ACTIVE', NULL)
    `).run(ERP, CREATED);
    db.prepare(`
      INSERT INTO erp_modules
        (module_guid, erp_guid, module_type, display_name, status, db_filename, created_at, updated_at)
      VALUES ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', ?, 'treasury', 'Treasury', 'active', 'treasury.db', ?, ?)
    `).run(ERP, CREATED, CREATED);
    assert.equal(assertCatalogIdentitySchemaV1(db).modules, 3);
  } finally {
    db.close();
  }
});

test('migration rollback restores source schema and rows when guard installation fails', () => {
  const db = makeDb();
  try {
    db.exec(`
      CREATE TABLE guard_conflict (id INTEGER PRIMARY KEY);
      CREATE TRIGGER trg_catalog_system_identity_insert
        BEFORE INSERT ON guard_conflict BEGIN SELECT 1; END;
    `);
    const before = snapshot(db);
    assert.throws(
      () => applyCatalogErpIdentityMigrationV1(db, { now: '2026-12-25T12:00:00.000Z' }),
      /already exists/
    );
    assert.equal(Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys), 1);
    assert.deepEqual(snapshot(db), before);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'catalog_erp_identities'").get(), undefined);
  } finally {
    db.close();
  }
});


test('migration failure at each schema, backfill, rebuild, guard, marker and verification boundary rolls back', () => {
  const failurePoints = [
    { name: 'registry DDL', match: ({ kind, sql }) => kind === 'exec' && sql.includes('CREATE TABLE catalog_erp_identities') },
    { name: 'ERP backfill', match: ({ kind, sql }) => kind === 'run' && sql.includes('INSERT INTO catalog_erp_identities') },
    { name: 'systems rebuild copy', match: ({ kind, sql }) => kind === 'exec' && sql.includes('INSERT INTO "__entry_identity_v1_systems"') },
    { name: 'module rebuild copy', match: ({ kind, sql }) => kind === 'exec' && sql.includes('INSERT INTO "__entry_identity_v1_erp_modules"') },
    { name: 'guard installation', match: ({ kind, sql }) => kind === 'exec' && sql.includes('CREATE TRIGGER trg_catalog_erp_identity_insert_once') },
    { name: 'migration marker', match: ({ kind, sql }) => kind === 'run' && sql.includes('INSERT INTO catalog_identity_schema_migrations') },
    { name: 'post-migration integrity verification', match: ({ kind, sql }) => kind === 'all' && sql.trim() === 'PRAGMA integrity_check' },
  ];

  for (const point of failurePoints) {
    const db = makeDb();
    try {
      const before = snapshot(db);
      let injected = false;
      const failingDb = new Proxy(db, {
        get(target, property) {
          if (property === 'exec') {
            return (sql) => {
              if (!injected && point.match({ kind: 'exec', sql })) {
                injected = true;
                throw new Error(`injected failure at ${point.name}`);
              }
              return target.exec(sql);
            };
          }
          if (property === 'prepare') {
            return (sql) => {
              const statement = target.prepare(sql);
              return new Proxy(statement, {
                get(statementTarget, statementProperty) {
                  if (['run', 'get', 'all'].includes(statementProperty)) {
                    return (...args) => {
                      if (!injected && point.match({ kind: statementProperty, sql, args })) {
                        injected = true;
                        throw new Error(`injected failure at ${point.name}`);
                      }
                      return statementTarget[statementProperty](...args);
                    };
                  }
                  const value = Reflect.get(statementTarget, statementProperty, statementTarget);
                  return typeof value === 'function' ? value.bind(statementTarget) : value;
                },
              });
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });

      assert.throws(
        () => applyCatalogErpIdentityMigrationV1(failingDb, { now: '2026-12-25T12:00:00.000Z' }),
        new RegExp(`injected failure at ${point.name}`),
        point.name,
      );
      assert.equal(injected, true, `fault injector reached ${point.name}`);
      assert.equal(Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys), 1);
      assert.deepEqual(snapshot(db), before, `${point.name} must leave the source schema and rows unchanged`);
    } finally {
      db.close();
    }
  }
});

test('identity migration refuses a Catalog changed after its backup snapshot', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-identity-backup-race-'));
  const databasePath = path.join(directory, 'catalog.db');
  const db = makeDb(databasePath);
  const concurrentWriter = new DatabaseSync(databasePath);
  try {
    const backupDataVersion = Number(db.prepare('PRAGMA data_version').get().data_version);
    concurrentWriter.prepare('UPDATE systems SET name = ? WHERE id = 1').run('Concurrent change');
    const beforeApply = snapshot(db);

    assert.throws(
      () => applyCatalogErpIdentityMigrationV1(db, { expectedDataVersion: backupDataVersion }),
      /changed after the verified backup was created/
    );
    assert.deepEqual(snapshot(db), beforeApply);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'catalog_erp_identities'").get(), undefined);
    assert.equal(Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys), 1);
  } finally {
    concurrentWriter.close();
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('identity migration aborts on ambiguous legacy ownership without mutating source tables', () => {
  const db = makeDb();
  try {
    db.prepare(`
      INSERT INTO systems
        (slug, name, db_filename, attachments_dirname, erp_guid, erp_db_filename, created_at)
      VALUES ('duplicate', 'Duplicate', 'duplicate.db', 'duplicate', ?, 'erps/duplicate/erp.db', ?)
    `).run(ERP, CREATED);
    const before = snapshot(db);
    assert.throws(
      () => applyCatalogErpIdentityMigrationV1(db),
      /preflight has conflicts; no changes were applied/
    );
    assert.deepEqual(snapshot(db), before);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'catalog_erp_identities'").get(), undefined);
  } finally {
    db.close();
  }
});

test('migration conflict classes abort before any Catalog mutation', () => {
  const cases = [
    {
      name: 'missing ERP GUID',
      mutate(db) { db.prepare("UPDATE systems SET erp_guid = '' WHERE id = 1").run(); },
    },
    {
      name: 'malformed ERP GUID',
      mutate(db) { db.prepare("UPDATE systems SET erp_guid = 'not-a-guid' WHERE id = 1").run(); },
    },
    {
      name: 'duplicate ERP GUID',
      mutate(db) {
        db.prepare(`
          INSERT INTO systems
            (slug, name, db_filename, attachments_dirname, erp_guid, erp_db_filename, created_at)
          VALUES ('duplicate', 'Duplicate', 'duplicate.db', 'duplicate', ?, 'erps/duplicate/erp.db', ?)
        `).run(ERP, CREATED);
      },
    },
    {
      name: 'missing module GUID',
      mutate(db) { db.prepare("UPDATE erp_modules SET module_guid = '' WHERE id = 1").run(); },
    },
    {
      name: 'malformed module GUID',
      mutate(db) { db.prepare("UPDATE erp_modules SET module_guid = 'not-a-guid' WHERE id = 1").run(); },
    },
    {
      name: 'case-insensitive duplicate module GUID',
      mutate(db) { db.prepare('UPDATE erp_modules SET module_guid = ? WHERE id = 2').run(BOOKS.toUpperCase()); },
    },
    {
      name: 'orphan module owner',
      mutate(db) { db.prepare('UPDATE erp_modules SET erp_guid = ? WHERE id = 2').run(ERP_UNUSED); },
    },
    {
      name: 'duplicate module type',
      mutate(db) {
        db.prepare(`
          INSERT INTO erp_modules
            (id, module_guid, erp_guid, module_type, display_name, status, db_filename, created_at, updated_at)
          VALUES (3, ?, ?, 'books', 'Duplicate Books', 'active', 'duplicate-books.db', ?, ?)
        `).run('dddddddd-dddd-4ddd-8ddd-dddddddddddd', ERP, CREATED, CREATED);
      },
    },
    {
      name: 'missing Books module',
      mutate(db) { db.prepare("DELETE FROM erp_modules WHERE id = 1").run(); },
    },
  ];

  for (const item of cases) {
    const db = makeDb();
    try {
      item.mutate(db);
      const before = snapshot(db);
      assert.throws(
        () => applyCatalogErpIdentityMigrationV1(db),
        /preflight has conflicts|identity backfill cannot preserve/,
        item.name,
      );
      assert.deepEqual(snapshot(db), before, `${item.name} must leave the Catalog unchanged`);
      assert.equal(
        db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'catalog_erp_identities'").get(),
        undefined,
        `${item.name} must not create identity registry tables`,
      );
    } finally {
      db.close();
    }
  }
});

test('migration CLI defaults to read-only dry-run and apply requires a verified external backup', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-identity-cli-'));
  const catalogDirectory = path.join(root, 'catalog');
  const catalogPath = path.join(catalogDirectory, 'catalog.db');
  const backupPath = path.join(root, 'backups', 'catalog-before-identity.db');
  const scriptPath = fileURLToPath(new URL('../../../scripts/migrate-catalog-erp-identities.mjs', import.meta.url));
  fs.mkdirSync(catalogDirectory, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(backupPath), { recursive: true, mode: 0o700 });
  const fixture = makeDb(catalogPath);
  fixture.close();

  try {
    const originalBytes = fs.readFileSync(catalogPath);
    const dryRun = spawnSync(process.execPath, [scriptPath, '--catalog', catalogPath], {
      encoding: 'utf8',
      timeout: 30000,
    });
    assert.equal(dryRun.status, 0, dryRun.stderr);
    const dryRunResult = JSON.parse(dryRun.stdout);
    assert.equal(dryRunResult.mode, 'dry-run');
    assert.equal(dryRunResult.plan.healthy, true);
    assert.equal(dryRunResult.plan.counts.systems, 1);
    assert.deepEqual(fs.readFileSync(catalogPath), originalBytes, 'dry-run must not change the Catalog file');

    const unconfirmed = spawnSync(process.execPath, [
      scriptPath, '--catalog', catalogPath, '--apply', '--backup', backupPath,
    ], { encoding: 'utf8', timeout: 30000 });
    assert.equal(unconfirmed.status, 1);
    assert.match(unconfirmed.stderr, /requires --confirm-catalog-identity-migration/);
    assert.equal(fs.existsSync(backupPath), false);
    assert.deepEqual(fs.readFileSync(catalogPath), originalBytes, 'unconfirmed apply must not change the Catalog file');

    const applied = spawnSync(process.execPath, [
      scriptPath,
      '--catalog', catalogPath,
      '--apply',
      '--confirm-catalog-identity-migration',
      '--backup', backupPath,
    ], { encoding: 'utf8', timeout: 30000 });
    assert.equal(applied.status, 0, applied.stderr);
    const appliedResult = JSON.parse(applied.stdout);
    assert.equal(appliedResult.mode, 'apply');
    assert.equal(appliedResult.migration.applied, true);
    assert.equal(appliedResult.backup.integrity, 'ok');
    assert.equal(appliedResult.backup.foreignKeyViolations, 0);
    assert.match(appliedResult.backup.sha256, /^[a-f0-9]{64}$/);
    assert.equal(fs.statSync(backupPath).mode & 0o777, 0o600);

    const backupDb = new DatabaseSync(backupPath, { readOnly: true });
    const migratedDb = new DatabaseSync(catalogPath, { readOnly: true });
    try {
      assert.equal(backupDb.prepare("SELECT 1 FROM sqlite_master WHERE name = 'catalog_erp_identities'").get(), undefined);
      assert.ok(migratedDb.prepare("SELECT 1 FROM sqlite_master WHERE name = 'catalog_erp_identities'").get());
      assert.equal(migratedDb.prepare('PRAGMA foreign_key_check').all().length, 0);
    } finally {
      backupDb.close();
      migratedDb.close();
    }

    // Exercise the documented operator restore: quarantine the failed/current
    // Catalog, copy the verified external snapshot back, then validate it
    // before reopening the application.
    const quarantinedPath = catalogPath + '.failed';
    fs.renameSync(catalogPath, quarantinedPath);
    fs.copyFileSync(backupPath, catalogPath, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(catalogPath, 0o600);
    const restoredDb = new DatabaseSync(catalogPath, { readOnly: true });
    try {
      assert.equal(restoredDb.prepare('PRAGMA integrity_check').get()['integrity_check'], 'ok');
      assert.equal(restoredDb.prepare('PRAGMA foreign_key_check').all().length, 0);
      assert.equal(restoredDb.prepare('SELECT COUNT(*) AS count FROM systems').get().count, 1);
      assert.equal(restoredDb.prepare("SELECT 1 FROM sqlite_master WHERE name = 'catalog_erp_identities'").get(), undefined);
    } finally {
      restoredDb.close();
    }
    assert.equal(fs.existsSync(quarantinedPath), true, 'the failed Catalog remains quarantined until recovery review');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('migration refuses partial or inconsistent registry markers without mutation', () => {
  const partial = makeDb();
  try {
    partial.exec('CREATE TABLE catalog_erp_identities (unexpected TEXT)');
    const before = snapshot(partial);
    assert.throws(
      () => planCatalogErpIdentityMigrationV1(partial),
      /partial registry state without a complete schema marker/
    );
    assert.deepEqual(snapshot(partial), before);
  } finally {
    partial.close();
  }

  const inconsistent = makeDb();
  try {
    applyCatalogErpIdentityMigrationV1(inconsistent, { now: '2026-12-25T12:00:00.000Z' });
    inconsistent.prepare("UPDATE catalog_identity_schema_migrations SET name = 'wrong' WHERE version = 1").run();
    assert.throws(
      () => planCatalogErpIdentityMigrationV1(inconsistent),
      /marker is missing or incompatible/
    );
  } finally {
    inconsistent.close();
  }
});

test('migration is idempotent after success and retains tombstones after operational deletion', () => {
  const db = makeDb();
  try {
    applyCatalogErpIdentityMigrationV1(db, { now: '2026-12-25T12:00:00.000Z' });
    db.prepare('DELETE FROM erp_modules WHERE erp_guid = ?').run(ERP);
    db.prepare('DELETE FROM systems WHERE erp_guid = ?').run(ERP);
    db.prepare("UPDATE catalog_module_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = ? WHERE erp_guid = ?").run(CREATED, ERP);
    db.prepare("UPDATE catalog_erp_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = ? WHERE erp_guid = ?").run(CREATED, ERP);
    const result = applyCatalogErpIdentityMigrationV1(db);
    assert.equal(result.alreadyApplied, true);
    assert.equal(result.verification.systems, 0);
    assert.equal(result.verification.modules, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count, 2);
    assert.throws(() => db.prepare(`
      INSERT OR REPLACE INTO catalog_erp_identities
        (erp_guid, created_at, lifecycle_state, tombstoned_at, origin_system_id)
      VALUES (?, 'later', 'ACTIVE', NULL, 2)
    `).run(ERP), /must be new and initially ACTIVE/);
    assert.throws(() => db.prepare(`
      INSERT OR REPLACE INTO catalog_module_identities
        (module_guid, erp_guid, module_type, created_at, lifecycle_state, tombstoned_at)
      VALUES (?, ?, 'books', 'later', 'ACTIVE', NULL)
    `).run(BOOKS, ERP), /must be new under an ACTIVE ERP identity/);
  } finally {
    db.close();
  }
});
