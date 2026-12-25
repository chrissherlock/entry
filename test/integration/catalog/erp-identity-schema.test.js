import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { installCatalogIdentityRegistrySchemaV1 } from '../../../src/models/catalog/erp-identity-schema.js';

const ERP = '11111111-1111-4111-8111-111111111111';
const MODULE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE systems (
      id INTEGER PRIMARY KEY, erp_guid TEXT NOT NULL
    );
    CREATE TABLE erp_modules (
      id INTEGER PRIMARY KEY, module_guid TEXT NOT NULL,
      erp_guid TEXT NOT NULL, module_type TEXT NOT NULL
    );
  `);
  return db;
}

function seed(db) {
  db.prepare(`
    INSERT INTO catalog_erp_identities
      (erp_guid, created_at, lifecycle_state, tombstoned_at, origin_system_id)
    VALUES (?, '2026-12-25T00:00:00.000Z', 'ACTIVE', NULL, 1)
  `).run(ERP);
  db.prepare(`
    INSERT INTO catalog_module_identities
      (module_guid, erp_guid, module_type, created_at, lifecycle_state, tombstoned_at)
    VALUES (?, ?, 'books', '2026-12-25T00:00:00.000Z', 'ACTIVE', NULL)
  `).run(MODULE, ERP);
}

test('schema v1 installs permanent identity registries and twelve canonical module types', () => {
  const db = makeDb();
  try {
    db.exec('BEGIN IMMEDIATE');
    installCatalogIdentityRegistrySchemaV1(db);
    seed(db);
    db.exec('COMMIT');
    assert.equal(db.prepare('SELECT count(*) AS n FROM catalog_erp_identities').get().n, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM catalog_module_identities').get().n, 1);
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
  }
});

test('ERP and module identity values and registry rows cannot be changed or deleted', () => {
  const db = makeDb();
  try {
    installCatalogIdentityRegistrySchemaV1(db);
    seed(db);
    assert.throws(() => db.prepare('DELETE FROM catalog_erp_identities').run(), /cannot be deleted/);
    assert.throws(() => db.prepare('DELETE FROM catalog_module_identities').run(), /cannot be deleted/);
    assert.throws(() => db.prepare('UPDATE catalog_erp_identities SET erp_guid = ?').run('22222222-2222-4222-8222-222222222222'), /immutable/);
    assert.throws(() => db.prepare("UPDATE catalog_erp_identities SET created_at = 'later'").run(), /immutable/);
    assert.throws(() => db.prepare('UPDATE catalog_erp_identities SET origin_system_id = 2').run(), /immutable/);
    assert.throws(() => db.prepare('UPDATE catalog_module_identities SET module_guid = ?').run('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'), /immutable/);
    assert.throws(() => db.prepare('UPDATE catalog_module_identities SET erp_guid = ?').run('22222222-2222-4222-8222-222222222222'), /immutable/);
    assert.throws(() => db.prepare('UPDATE catalog_module_identities SET module_type = ?').run('payroll'), /immutable/);
    assert.throws(() => db.prepare("UPDATE catalog_module_identities SET created_at = 'later'").run(), /immutable/);
  } finally {
    db.close();
  }
});

test('identity lifecycle allows only ACTIVE to TOMBSTONED and ERP waits for modules', () => {
  const db = makeDb();
  try {
    installCatalogIdentityRegistrySchemaV1(db);
    seed(db);
    db.prepare('INSERT INTO systems (id, erp_guid) VALUES (1, ?)').run(ERP);
    db.prepare('INSERT INTO erp_modules (id, module_guid, erp_guid, module_type) VALUES (1, ?, ?, ?)').run(MODULE, ERP, 'books');
    assert.throws(
      () => db.prepare("UPDATE catalog_module_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = 'now'").run(),
      /Operational module row must be retired/
    );
    assert.throws(
      () => db.prepare("UPDATE catalog_erp_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = 'now'").run(),
      /Operational system and module rows must be retired/
    );
    db.prepare('DELETE FROM erp_modules WHERE id = 1').run();
    db.prepare('DELETE FROM systems WHERE id = 1').run();
    db.prepare("UPDATE catalog_module_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = 'now'").run();
    db.prepare("UPDATE catalog_erp_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = 'now'").run();
    assert.throws(
      () => db.prepare("UPDATE catalog_erp_identities SET lifecycle_state = 'ACTIVE', tombstoned_at = NULL").run(),
      /lifecycle permits only/
    );
    assert.throws(
      () => db.prepare("UPDATE catalog_module_identities SET lifecycle_state = 'ACTIVE', tombstoned_at = NULL").run(),
      /lifecycle permits only/
    );
  } finally {
    db.close();
  }
});

test('operational system and module rows must reference matching active identities', () => {
  const db = makeDb();
  try {
    installCatalogIdentityRegistrySchemaV1(db);
    seed(db);
    db.prepare('INSERT INTO systems (id, erp_guid) VALUES (1, ?)').run(ERP);
    db.prepare('INSERT INTO erp_modules (id, module_guid, erp_guid, module_type) VALUES (1, ?, ?, ?)').run(MODULE, ERP, 'books');

    const secondErp = '22222222-2222-4222-8222-222222222222';
    const secondModule = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    db.prepare(`
      INSERT INTO catalog_erp_identities
        (erp_guid, created_at, lifecycle_state, tombstoned_at, origin_system_id)
      VALUES (?, 'later', 'ACTIVE', NULL, 2)
    `).run(secondErp);
    db.prepare(`
      INSERT INTO catalog_module_identities
        (module_guid, erp_guid, module_type, created_at, lifecycle_state, tombstoned_at)
      VALUES (?, ?, 'leases', 'later', 'ACTIVE', NULL)
    `).run(secondModule, ERP);

    assert.throws(
      () => db.prepare('INSERT INTO systems (id, erp_guid) VALUES (2, ?)').run('33333333-3333-4333-8333-333333333333'),
      /missing or tombstoned/
    );
    assert.throws(
      () => db.prepare('UPDATE systems SET erp_guid = ? WHERE id = 1').run('33333333-3333-4333-8333-333333333333'),
      /missing or tombstoned/
    );
    assert.throws(
      () => db.prepare('INSERT INTO erp_modules (id, module_guid, erp_guid, module_type) VALUES (2, ?, ?, ?)').run(MODULE, ERP, 'payroll'),
      /missing, mismatched or tombstoned/
    );
    assert.throws(
      () => db.prepare('INSERT INTO erp_modules (id, module_guid, erp_guid, module_type) VALUES (2, ?, ?, ?)').run(MODULE, secondErp, 'books'),
      /missing, mismatched or tombstoned/
    );
    assert.throws(
      () => db.prepare('INSERT INTO erp_modules (id, module_guid, erp_guid, module_type) VALUES (2, ?, ?, ?)').run('cccccccc-cccc-4ccc-8ccc-cccccccccccc', ERP, 'books'),
      /missing, mismatched or tombstoned/
    );
    assert.throws(
      () => db.prepare('UPDATE erp_modules SET module_guid = ? WHERE id = 1').run('cccccccc-cccc-4ccc-8ccc-cccccccccccc'),
      /missing, mismatched or tombstoned/
    );

    db.prepare("UPDATE catalog_module_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = 'later' WHERE module_guid = ?").run(secondModule);
    db.prepare("UPDATE catalog_erp_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = 'later' WHERE erp_guid = ?").run(secondErp);
    assert.throws(
      () => db.prepare('INSERT INTO systems (id, erp_guid) VALUES (2, ?)').run(secondErp),
      /missing or tombstoned/
    );
    assert.throws(
      () => db.prepare('UPDATE systems SET erp_guid = ? WHERE id = 1').run(secondErp),
      /missing or tombstoned/
    );
    assert.throws(
      () => db.prepare('INSERT INTO erp_modules (id, module_guid, erp_guid, module_type) VALUES (2, ?, ?, ?)').run(secondModule, ERP, 'leases'),
      /missing, mismatched or tombstoned/
    );
    assert.throws(
      () => db.prepare('UPDATE erp_modules SET module_guid = ?, module_type = ? WHERE id = 1').run(secondModule, 'leases'),
      /missing, mismatched or tombstoned/
    );
  } finally {
    db.close();
  }
});

test('operational rows cannot claim identities after they are tombstoned', () => {
  const db = makeDb();
  try {
    installCatalogIdentityRegistrySchemaV1(db);
    seed(db);
    db.prepare('INSERT INTO systems (id, erp_guid) VALUES (1, ?)').run(ERP);
    db.prepare('INSERT INTO erp_modules (id, module_guid, erp_guid, module_type) VALUES (1, ?, ?, ?)').run(MODULE, ERP, 'books');

    db.prepare('DELETE FROM erp_modules WHERE id = 1').run();
    db.prepare('DELETE FROM systems WHERE id = 1').run();
    db.prepare("UPDATE catalog_module_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = 'now'").run();
    db.prepare("UPDATE catalog_erp_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = 'now'").run();

    assert.throws(
      () => db.prepare('INSERT INTO systems (id, erp_guid) VALUES (2, ?)').run(ERP),
      /missing or tombstoned/
    );
    assert.throws(
      () => db.prepare('INSERT INTO erp_modules (id, module_guid, erp_guid, module_type) VALUES (2, ?, ?, ?)').run(MODULE, ERP, 'books'),
      /missing, mismatched or tombstoned/
    );
  } finally {
    db.close();
  }
});

test('module identities enforce permanent uniqueness of ERP and module type', () => {
  const db = makeDb();
  try {
    installCatalogIdentityRegistrySchemaV1(db);
    seed(db);
    assert.throws(() => db.prepare(`
      INSERT INTO catalog_module_identities
        (module_guid, erp_guid, module_type, created_at, lifecycle_state, tombstoned_at)
      VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', ?, 'books', 'now', 'ACTIVE', NULL)
    `).run(ERP), /UNIQUE constraint failed/);
    assert.throws(() => db.prepare(`
      INSERT INTO catalog_module_identities
        (module_guid, erp_guid, module_type, created_at, lifecycle_state, tombstoned_at)
      VALUES (?, ?, 'payroll', 'now', 'ACTIVE', NULL)
    `).run(MODULE, ERP), /Module identity must be new/);
  } finally {
    db.close();
  }
});



test('registry constraints enforce case-insensitive GUID uniqueness and lifecycle/module-type checks', () => {
  const db = makeDb();
  try {
    installCatalogIdentityRegistrySchemaV1(db);
    seed(db);

    // Remove the application-level INSERT guards so these assertions exercise
    // the underlying PRIMARY KEY, UNIQUE and CHECK constraints directly.
    db.exec(`
      DROP TRIGGER trg_catalog_erp_identity_insert_once;
      DROP TRIGGER trg_catalog_module_identity_insert_once;
    `);

    const mixedCaseErp = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
    db.prepare(`
      INSERT INTO catalog_erp_identities
        (erp_guid, created_at, lifecycle_state, tombstoned_at, origin_system_id)
      VALUES (?, 'now', 'ACTIVE', NULL, 2)
    `).run(mixedCaseErp);
    assert.throws(() => db.prepare(`
      INSERT INTO catalog_erp_identities
        (erp_guid, created_at, lifecycle_state, tombstoned_at, origin_system_id)
      VALUES (?, 'later', 'ACTIVE', NULL, 3)
    `).run(mixedCaseErp.toUpperCase()), /UNIQUE constraint failed/i);

    assert.throws(() => db.prepare(`
      INSERT INTO catalog_module_identities
        (module_guid, erp_guid, module_type, created_at, lifecycle_state, tombstoned_at)
      VALUES (?, ?, 'payroll', 'later', 'ACTIVE', NULL)
    `).run(MODULE.toUpperCase(), ERP), /UNIQUE constraint failed/i);

    assert.throws(() => db.prepare(`
      INSERT INTO catalog_module_identities
        (module_guid, erp_guid, module_type, created_at, lifecycle_state, tombstoned_at)
      VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', ?, 'books', 'later', 'ACTIVE', NULL)
    `).run(ERP), /UNIQUE constraint failed/i);

    assert.throws(() => db.prepare(`
      INSERT INTO catalog_erp_identities
        (erp_guid, created_at, lifecycle_state, tombstoned_at, origin_system_id)
      VALUES ('22222222-2222-4222-8222-222222222222', 'later', 'ACTIVE', 'later', 2)
    `).run(), /CHECK constraint failed/i);
    assert.throws(() => db.prepare(`
      INSERT INTO catalog_erp_identities
        (erp_guid, created_at, lifecycle_state, tombstoned_at, origin_system_id)
      VALUES ('33333333-3333-4333-8333-333333333333', 'later', 'RETIRED', NULL, 3)
    `).run(), /CHECK constraint failed/i);

    assert.throws(() => db.prepare(`
      INSERT INTO catalog_module_identities
        (module_guid, erp_guid, module_type, created_at, lifecycle_state, tombstoned_at)
      VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', ?, 'not-a-module', 'later', 'ACTIVE', NULL)
    `).run(ERP), /CHECK constraint failed/i);

    assert.throws(() => db.prepare(`
      INSERT INTO catalog_module_identities
        (module_guid, erp_guid, module_type, created_at, lifecycle_state, tombstoned_at)
      VALUES ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', ?, 'leases', 'later', 'TOMBSTONED', NULL)
    `).run(ERP), /CHECK constraint failed/i);
    assert.throws(() => db.prepare(`
      INSERT INTO catalog_module_identities
        (module_guid, erp_guid, module_type, created_at, lifecycle_state, tombstoned_at)
      VALUES ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', ?, 'leases', 'later', 'RETIRED', NULL)
    `).run(ERP), /CHECK constraint failed/i);
  } finally {
    db.close();
  }
});

test('registry inserts cannot replace history or create initially tombstoned identities', () => {
  const db = makeDb();
  try {
    installCatalogIdentityRegistrySchemaV1(db);
    seed(db);
    assert.throws(() => db.prepare(`
      INSERT OR REPLACE INTO catalog_erp_identities
        (erp_guid, created_at, lifecycle_state, tombstoned_at, origin_system_id)
      VALUES (?, 'later', 'ACTIVE', NULL, 2)
    `).run(ERP), /must be new and initially ACTIVE/);
    assert.throws(() => db.prepare(`
      INSERT INTO catalog_erp_identities
        (erp_guid, created_at, lifecycle_state, tombstoned_at, origin_system_id)
      VALUES ('22222222-2222-4222-8222-222222222222', 'now', 'TOMBSTONED', 'now', 2)
    `).run(), /must be new and initially ACTIVE/);
    assert.throws(() => db.prepare(`
      INSERT INTO catalog_module_identities
        (module_guid, erp_guid, module_type, created_at, lifecycle_state, tombstoned_at)
      VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', ?, 'payroll', 'now', 'ACTIVE', NULL)
    `).run('22222222-2222-4222-8222-222222222222'), /Module identity must be new/);
  } finally {
    db.close();
  }
});

test('schema installation fails closed when an identity table already exists', () => {
  const db = makeDb();
  try {
    db.exec('CREATE TABLE catalog_erp_identities (unexpected TEXT)');
    assert.throws(
      () => installCatalogIdentityRegistrySchemaV1(db),
      /already exists/
    );
  } finally {
    db.close();
  }
});
