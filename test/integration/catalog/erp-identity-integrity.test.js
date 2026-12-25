import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { inspectCatalogErpIdentityIntegrity } from '../../../src/models/catalog/erp-identity-integrity.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const M1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const M2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE systems (
      id INTEGER PRIMARY KEY, slug TEXT, name TEXT, db_filename TEXT,
      erp_guid TEXT, erp_db_filename TEXT, is_archived INTEGER DEFAULT 0
    );
    CREATE TABLE erp_modules (
      id INTEGER PRIMARY KEY, module_guid TEXT, erp_guid TEXT,
      module_type TEXT, status TEXT, db_filename TEXT
    );
  `);
  return db;
}

function insertSystem(db, id, guid, { archived = 0, erpFile = `erps/${guid}/erp.db` } = {}) {
  db.prepare('INSERT INTO systems (id, slug, name, db_filename, erp_guid, erp_db_filename, is_archived) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, `system-${id}`, `System ${id}`, `system-${id}.db`, guid, erpFile, archived);
}
function insertModule(db, id, moduleGuid, erpGuid, type, file = `${type}.db`) {
  db.prepare('INSERT INTO erp_modules (id, module_guid, erp_guid, module_type, status, db_filename) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, moduleGuid, erpGuid, type, 'active', file);
}

test('valid registry including archived systems is reported healthy and remains unchanged', () => {
  const db = makeDb();
  try {
    insertSystem(db, 1, A);
    insertSystem(db, 2, B, { archived: 1 });
    insertModule(db, 1, M1, A, 'books', 'system-1.db');
    insertModule(db, 2, M2, B, 'books', 'system-2.db');
    const before = JSON.stringify({
      systems: db.prepare('SELECT * FROM systems ORDER BY id').all(),
      modules: db.prepare('SELECT * FROM erp_modules ORDER BY id').all(),
    });
    const report = inspectCatalogErpIdentityIntegrity(db);
    const after = JSON.stringify({
      systems: db.prepare('SELECT * FROM systems ORDER BY id').all(),
      modules: db.prepare('SELECT * FROM erp_modules ORDER BY id').all(),
    });
    assert.equal(report.healthy, true);
    assert.equal(report.summary.systemsChecked, 2);
    assert.equal(report.summary.modulesChecked, 2);
    assert.equal(before, after);
  } finally {
    db.close();
  }
});

test('reports missing, malformed and duplicate system GUIDs including archived rows', () => {
  const db = makeDb();
  try {
    insertSystem(db, 1, '');
    insertSystem(db, 2, 'not-a-guid', { archived: 1 });
    insertSystem(db, 3, A);
    insertSystem(db, 4, A);
    const codes = inspectCatalogErpIdentityIntegrity(db).findings.map((finding) => finding.code);
    assert.ok(codes.includes('SYSTEM_ERP_GUID_MISSING'));
    assert.ok(codes.includes('SYSTEM_ERP_GUID_INVALID'));
    assert.ok(codes.includes('SYSTEM_ERP_GUID_DUPLICATE'));
    assert.ok(codes.includes('SYSTEM_BOOKS_MODULE_MISSING'));
  } finally {
    db.close();
  }
});

test('reports invalid and duplicate module GUIDs, orphan owners and duplicate module types', () => {
  const db = makeDb();
  try {
    insertSystem(db, 1, A);
    insertModule(db, 1, 'bad-guid', A, 'books');
    insertModule(db, 2, M1, A, 'books');
    insertModule(db, 3, M1, '99999999-9999-4999-8999-999999999999', 'payroll');
    const codes = inspectCatalogErpIdentityIntegrity(db).findings.map((finding) => finding.code);
    assert.ok(codes.includes('MODULE_GUID_INVALID'));
    assert.ok(codes.includes('MODULE_GUID_DUPLICATE'));
    assert.ok(codes.includes('MODULE_ERP_GUID_ORPHAN'));
    assert.ok(codes.includes('MODULE_TYPE_DUPLICATE_FOR_ERP'));
  } finally {
    db.close();
  }
});

test('reports missing module identity, missing Books module and path collisions', () => {
  const db = makeDb();
  try {
    insertSystem(db, 1, A, { erpFile: 'shared/erp.db' });
    insertSystem(db, 2, B, { erpFile: 'shared/ERP.db' });
    insertModule(db, 1, '', A, 'payroll', 'shared/payroll.db');
    insertModule(db, 2, M2, B, 'payroll', 'SHARED\\PAYROLL.db');
    const codes = inspectCatalogErpIdentityIntegrity(db).findings.map((finding) => finding.code);
    assert.ok(codes.includes('MODULE_GUID_MISSING'));
    assert.ok(codes.includes('SYSTEM_BOOKS_MODULE_MISSING'));
    assert.ok(codes.includes('MODULE_DATABASE_PATH_COLLISION'));
    assert.ok(codes.includes('ERP_DATABASE_PATH_COLLISION'));
  } finally {
    db.close();
  }
});

test('detects case-insensitive duplicate module GUIDs and module-type identities', () => {
  const db = makeDb();
  try {
    insertSystem(db, 1, A);
    insertModule(db, 1, M1, A, 'books');
    insertModule(db, 2, M1.toUpperCase(), A.toUpperCase(), 'BOOKS');
    const codes = inspectCatalogErpIdentityIntegrity(db).findings.map((finding) => finding.code);
    assert.ok(codes.includes('MODULE_GUID_DUPLICATE'));
    assert.ok(codes.includes('MODULE_TYPE_DUPLICATE_FOR_ERP'));
  } finally {
    db.close();
  }
});

test('reports missing module filenames and unsafe database paths', () => {
  const db = makeDb();
  try {
    insertSystem(db, 1, A, { erpFile: '../outside/erp.db' });
    db.prepare('UPDATE systems SET db_filename = ? WHERE id = 1').run('/tmp/books.db');
    insertModule(db, 1, M1, A, 'books', '');
    const codes = inspectCatalogErpIdentityIntegrity(db).findings.map((finding) => finding.code);
    assert.ok(codes.includes('MODULE_DATABASE_FILENAME_MISSING'));
    assert.ok(codes.includes('SYSTEM_DATABASE_PATH_UNSAFE'));
    assert.ok(codes.includes('ERP_DATABASE_PATH_UNSAFE'));
  } finally {
    db.close();
  }
});


test('existing Catalog startup preflight is read-only and accepts a healthy database', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { inspectExistingCatalogBeforeWritableOpen } = await import('../../../src/models/catalog/erp-identity-integrity.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-identity-preflight-'));
  const dbPath = path.join(dir, 'catalog.db');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE systems (
        id INTEGER PRIMARY KEY, slug TEXT, name TEXT, db_filename TEXT,
        erp_guid TEXT, erp_db_filename TEXT, is_archived INTEGER DEFAULT 0
      );
      CREATE TABLE erp_modules (
        id INTEGER PRIMARY KEY, module_guid TEXT, erp_guid TEXT,
        module_type TEXT, status TEXT, db_filename TEXT
      );
    `);
    insertSystem(db, 1, A);
    insertModule(db, 1, M1, A, 'books');
    const before = fs.readFileSync(dbPath);
    const report = inspectExistingCatalogBeforeWritableOpen(dbPath);
    const after = fs.readFileSync(dbPath);
    assert.equal(report.healthy, true);
    assert.deepEqual(after, before);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('recognized legacy Catalog layouts defer inspection until identity columns are available', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { inspectExistingCatalogBeforeWritableOpen } = await import('../../../src/models/catalog/erp-identity-integrity.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-identity-legacy-preflight-'));
  const dbPath = path.join(dir, 'catalog.db');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE catalog_settings (id INTEGER PRIMARY KEY);
      CREATE TABLE systems (
        id INTEGER PRIMARY KEY, slug TEXT, name TEXT, db_filename TEXT,
        is_archived INTEGER DEFAULT 0
      );
      CREATE TABLE erp_modules (
        id INTEGER PRIMARY KEY, module_guid TEXT, module_type TEXT
      );
    `);
    const before = fs.readFileSync(dbPath);
    assert.equal(inspectExistingCatalogBeforeWritableOpen(dbPath), null);
    assert.deepEqual(fs.readFileSync(dbPath), before, 'legacy-layout detection must not mutate the Catalog');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('existing Catalog with identity conflicts blocks before writable startup', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { inspectExistingCatalogBeforeWritableOpen } = await import('../../../src/models/catalog/erp-identity-integrity.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-identity-preflight-'));
  const dbPath = path.join(dir, 'catalog.db');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE systems (
        id INTEGER PRIMARY KEY, slug TEXT, name TEXT, db_filename TEXT,
        erp_guid TEXT, erp_db_filename TEXT, is_archived INTEGER DEFAULT 0
      );
      CREATE TABLE erp_modules (
        id INTEGER PRIMARY KEY, module_guid TEXT, erp_guid TEXT,
        module_type TEXT, status TEXT, db_filename TEXT
      );
    `);
    insertSystem(db, 1, A);
    insertSystem(db, 2, A);
    const before = fs.readFileSync(dbPath);
    assert.throws(
      () => inspectExistingCatalogBeforeWritableOpen(dbPath),
      /Catalog ERP identity preflight failed; startup mutations are blocked/
    );
    assert.deepEqual(fs.readFileSync(dbPath), before);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an existing but incomplete Catalog fails closed; an absent Catalog is first provisioning', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { inspectExistingCatalogBeforeWritableOpen } = await import('../../../src/models/catalog/erp-identity-integrity.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-identity-preflight-'));
  const dbPath = path.join(dir, 'catalog.db');
  try {
    assert.equal(inspectExistingCatalogBeforeWritableOpen(dbPath), null);
    assert.equal(fs.existsSync(dbPath), true, 'first provisioning must atomically claim the Catalog path');
    assert.equal(fs.statSync(dbPath).size, 0, 'the claimed file remains an empty SQLite target for writable initialization');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE unrelated (id INTEGER PRIMARY KEY)');
    db.close();
    assert.throws(
      () => inspectExistingCatalogBeforeWritableOpen(dbPath),
      /missing required identity-inspection table/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('rejects non-canonical module types and malformed owning ERP GUIDs', () => {
  const db = makeDb();
  try {
    insertSystem(db, 1, A);
    insertModule(db, 1, M1, 'not-a-guid', 'books');
    insertModule(db, 2, M2, A, 'unknown-module');
    insertModule(db, 3, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', A, 'BOOKS');
    const codes = inspectCatalogErpIdentityIntegrity(db).findings.map((finding) => finding.code);
    assert.ok(codes.includes('MODULE_ERP_GUID_INVALID'));
    assert.ok(codes.includes('MODULE_TYPE_INVALID'));
  } finally {
    db.close();
  }
});


test('existing Catalog symlink is rejected rather than followed for preflight', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { inspectExistingCatalogBeforeWritableOpen } = await import('../../../src/models/catalog/erp-identity-integrity.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-identity-preflight-'));
  const target = path.join(dir, 'target.db');
  const link = path.join(dir, 'catalog.db');
  try {
    const db = new DatabaseSync(target);
    db.exec('CREATE TABLE systems (id INTEGER PRIMARY KEY); CREATE TABLE erp_modules (id INTEGER PRIMARY KEY);');
    db.close();
    fs.symlinkSync(target, link);
    assert.throws(
      () => inspectExistingCatalogBeforeWritableOpen(link),
      /not a regular file/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
