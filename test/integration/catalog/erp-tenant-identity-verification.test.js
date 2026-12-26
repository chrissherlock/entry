import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createErpStore,
  openErpDatabase,
  reserveNewErpDatabase,
} from '../../../src/models/erp/erp-db.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

function makeDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'entry-erp-identity-'));
}

function createMetadataDatabase(dbPath, guid, { includeRow = true, malformed = false, legacyGrantSchema = false } = {}) {
  const db = new DatabaseSync(dbPath);
  try {
    if (malformed) {
      db.exec('CREATE TABLE erp_metadata (id INTEGER PRIMARY KEY, tenant_key TEXT NOT NULL);');
      if (includeRow) db.prepare('INSERT INTO erp_metadata (id, tenant_key) VALUES (1, ?)').run(guid);
      return;
    }
    db.exec(`
      CREATE TABLE erp_metadata (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        erp_guid TEXT NOT NULL,
        slug TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    if (includeRow) {
      db.prepare(
        'INSERT INTO erp_metadata (id, erp_guid, slug, name, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)'
      ).run(guid, 'old-slug', 'Old Name', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    }
    if (legacyGrantSchema) {
      db.exec(`
        CREATE TABLE user_module_grants (
          user_id INTEGER NOT NULL,
          module_type TEXT NOT NULL CHECK (module_type IN ('books', 'leases', 'loans', 'stock', 'payroll', 'treasury', 'payables')),
          module_guid TEXT NOT NULL DEFAULT '',
          operational_role TEXT NOT NULL DEFAULT 'none',
          is_module_admin INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL DEFAULT '',
          PRIMARY KEY (user_id, module_type)
        );
      `);
    }
  } finally {
    db.close();
  }
}

function assertIdentityError(fn, expectedCode) {
  assert.throws(fn, (error) => {
    assert.equal(error.code, expectedCode);
    assert.equal(error.message.includes(B), false, 'the conflicting tenant GUID must not be disclosed');
    return true;
  });
}

test('exclusive creation capability initialises a new ERP identity exactly once', () => {
  const dir = makeDirectory();
  const dbPath = path.join(dir, 'erp.db');
  const createdFiles = [];
  let db;
  try {
    const capability = reserveNewErpDatabase(dbPath, createdFiles);
    assert.deepEqual(createdFiles, [dbPath]);
    db = openErpDatabase(dbPath, {
      erpGuid: A,
      systemSlug: 'new-system',
      systemName: 'New System',
      creationCapability: capability,
    });
    const store = createErpStore(db, { erpGuid: A, systemSlug: 'new-system', systemName: 'New System' });
    const first = store.getErpMetadata();
    assert.equal(first.erpGuid, A);
    assert.equal(first.slug, 'new-system');
    assert.equal(first.name, 'New System');
    store.close();
    db = null;

    db = openErpDatabase(dbPath, { erpGuid: A, systemSlug: 'renamed-system', systemName: 'Renamed System' });
    const reopened = createErpStore(db, {
      erpGuid: A,
      systemSlug: 'renamed-system',
      systemName: 'Renamed System',
    });
    const second = reopened.getErpMetadata();
    assert.equal(second.erpGuid, A);
    assert.equal(second.slug, 'renamed-system');
    assert.equal(second.name, 'Renamed System');
    reopened.close();
    db = null;

    assertIdentityError(
      () => openErpDatabase(dbPath, {
        erpGuid: A,
        systemSlug: 'third-open',
        systemName: 'Third Open',
        creationCapability: capability,
      }),
      'ERP_NEW_STORE_PROVENANCE_INVALID'
    );
  } finally {
    try { db?.close(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mismatched identity is rejected before WAL, schema migration or metadata mutation', () => {
  const dir = makeDirectory();
  const dbPath = path.join(dir, 'erp.db');
  try {
    createMetadataDatabase(dbPath, B, { legacyGrantSchema: true });
    const before = fs.readFileSync(dbPath);
    assertIdentityError(() => openErpDatabase(dbPath, { erpGuid: A }), 'ERP_IDENTITY_MISMATCH');
    assert.deepEqual(fs.readFileSync(dbPath), before);
    const verify = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const grantSql = verify.prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'user_module_grants'"
      ).get().sql;
      assert.equal(grantSql.includes("'receivables'"), false, 'legacy schema migration must not run');
      const metadata = verify.prepare('SELECT erp_guid, slug, name FROM erp_metadata WHERE id = 1').get();
      assert.deepEqual({ ...metadata }, { erp_guid: B, slug: 'old-slug', name: 'Old Name' });
    } finally {
      verify.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('matching identity permits schema migration and descriptive metadata refresh only', () => {
  const dir = makeDirectory();
  const dbPath = path.join(dir, 'erp.db');
  let db;
  try {
    createMetadataDatabase(dbPath, A, { legacyGrantSchema: true });
    db = openErpDatabase(dbPath, { erpGuid: A, systemSlug: 'fresh-slug', systemName: 'Fresh Name' });
    const beforeStore = db.prepare('SELECT erp_guid, slug, name FROM erp_metadata WHERE id = 1').get();
    assert.deepEqual({ ...beforeStore }, { erp_guid: A, slug: 'old-slug', name: 'Old Name' });
    const grantSql = db.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'user_module_grants'"
    ).get().sql;
    assert.equal(grantSql.includes("'receivables'"), true);
    const store = createErpStore(db, { erpGuid: A, systemSlug: 'fresh-slug', systemName: 'Fresh Name' });
    const metadata = store.getErpMetadata();
    assert.equal(metadata.erpGuid, A);
    assert.equal(metadata.slug, 'fresh-slug');
    assert.equal(metadata.name, 'Fresh Name');
    store.close();
    db = null;
  } finally {
    try { db?.close(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('missing metadata table, missing row and malformed identity fail without changing database bytes', () => {
  const dir = makeDirectory();
  const cases = [
    { name: 'no metadata table', setup: (p) => { const db = new DatabaseSync(p); db.exec('CREATE TABLE unrelated (id INTEGER PRIMARY KEY)'); db.close(); }, code: 'ERP_IDENTITY_MISSING' },
    { name: 'missing metadata row', setup: (p) => createMetadataDatabase(p, A, { includeRow: false }), code: 'ERP_IDENTITY_MISSING' },
    { name: 'malformed metadata schema', setup: (p) => createMetadataDatabase(p, A, { malformed: true }), code: 'ERP_IDENTITY_MALFORMED' },
    { name: 'empty identity', setup: (p) => createMetadataDatabase(p, ''), code: 'ERP_IDENTITY_MALFORMED' },
    { name: 'malformed identity', setup: (p) => createMetadataDatabase(p, 'not-a-guid'), code: 'ERP_IDENTITY_MALFORMED' },
  ];
  try {
    for (const item of cases) {
      const dbPath = path.join(dir, item.name.replaceAll(' ', '-') + '.db');
      item.setup(dbPath);
      const before = fs.readFileSync(dbPath);
      assertIdentityError(() => openErpDatabase(dbPath, { erpGuid: A }), item.code);
      assert.deepEqual(fs.readFileSync(dbPath), before, item.name + ' must remain byte-for-byte unchanged');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an absent path cannot be opened as a new ERP database without creation provenance', () => {
  const dir = makeDirectory();
  const dbPath = path.join(dir, 'missing.db');
  try {
    assertIdentityError(() => openErpDatabase(dbPath, { erpGuid: A }), 'ERP_IDENTITY_MISSING');
    assert.equal(fs.existsSync(dbPath), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createErpStore cannot overwrite an established tenant GUID', () => {
  const dir = makeDirectory();
  const dbPath = path.join(dir, 'erp.db');
  let db;
  try {
    const capability = reserveNewErpDatabase(dbPath);
    db = openErpDatabase(dbPath, { erpGuid: A, creationCapability: capability });
    assertIdentityError(
      () => createErpStore(db, { erpGuid: B, systemSlug: 'attacker', systemName: 'Other Tenant' }),
      'ERP_IDENTITY_MISMATCH'
    );
    const metadata = db.prepare('SELECT erp_guid, slug, name FROM erp_metadata WHERE id = 1').get();
    assert.deepEqual({ ...metadata }, { erp_guid: A, slug: '', name: '' });
  } finally {
    try { db?.close(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('reserved creation capability cannot initialise a file modified before first open', () => {
  const dir = makeDirectory();
  const dbPath = path.join(dir, 'erp.db');
  try {
    const capability = reserveNewErpDatabase(dbPath);
    const intruder = new DatabaseSync(dbPath);
    try {
      intruder.exec('CREATE TABLE unexpected (value TEXT NOT NULL);');
      intruder.prepare('INSERT INTO unexpected (value) VALUES (?)').run('pre-existing content');
    } finally {
      intruder.close();
    }

    const before = fs.readFileSync(dbPath);
    assertIdentityError(
      () => openErpDatabase(dbPath, {
        erpGuid: A,
        systemSlug: 'must-not-adopt',
        systemName: 'Must Not Adopt',
        creationCapability: capability,
      }),
      'ERP_NEW_STORE_PROVENANCE_INVALID'
    );
    assert.deepEqual(
      fs.readFileSync(dbPath),
      before,
      'a reserved file modified before initialisation must remain byte-for-byte unchanged'
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
