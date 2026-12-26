import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { ensureCatalogPathClaimsSchema } from '../../../src/models/catalog/path-claims-schema.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-path-claims-'));
}

function createGeneration(db, id, erpGuid = `erp-${id}`) {
  db.prepare(`
    INSERT INTO catalog_path_generations
      (generation_id, erp_guid, lifecycle_state, schema_version, created_at, updated_at)
    VALUES (?, ?, 'provisioning', 1, '2026-12-23T00:00:00.000Z', '2026-12-23T00:00:00.000Z')
  `).run(id, erpGuid);
}

function createClaim(db, {
  id, generationId, erpGuid = `erp-${generationId}`, path = 'systems/acme.db',
  key, state = 'reserved', depth = 2, role = 'books-database',
}) {
  db.prepare(`
    INSERT INTO catalog_path_claims
      (claim_id, generation_id, erp_guid, target_role, canonical_relative_path,
       comparison_key, component_depth, claim_state, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '2026-12-23T00:00:00.000Z', '2026-12-23T00:00:00.000Z')
  `).run(id, generationId, erpGuid, role, state === 'tombstoned' ? null : path, key, depth, state);
}

function addPrefixes(db, claimId, generationId, values) {
  const insert = db.prepare(`
    INSERT INTO catalog_path_claim_prefixes (claim_id, generation_id, component_depth, prefix_hmac)
    VALUES (?, ?, ?, ?)
  `);
  values.forEach((value, index) => insert.run(claimId, generationId, index + 1, value));
}

test('fresh Catalog creates path-generation schema and a separate persistent HMAC key', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const db = catalog.catalogDb;
  const tables = new Set(db.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table'"
  ).all().map((row) => row.name));

  for (const table of [
    'catalog_path_schema_migrations',
    'catalog_path_generations',
    'catalog_path_claims',
    'catalog_path_claim_prefixes',
  ]) assert.equal(tables.has(table), true, `${table} must exist`);

  const settings = db.prepare(
    'SELECT path_claim_hmac_secret, package_signing_secret FROM catalog_settings WHERE id = 1'
  ).get();
  assert.match(settings.path_claim_hmac_secret, /^[a-f0-9]{64}$/);
  assert.notEqual(settings.path_claim_hmac_secret, settings.package_signing_secret);
  assert.equal(db.prepare('SELECT MAX(version) AS version FROM catalog_path_schema_migrations').get().version, 6);
});

test('Catalog restart preserves the HMAC key, generation, live claim and tombstone fingerprints', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const db = catalog.catalogDb;
  const key = db.prepare('SELECT path_claim_hmac_secret FROM catalog_settings WHERE id = 1').get().path_claim_hmac_secret;
  createGeneration(db, 'generation-one');
  createClaim(db, { id: 'claim-live', generationId: 'generation-one', key: '1111111111111111111111111111111111111111111111111111111111111111' });
  addPrefixes(db, 'claim-live', 'generation-one', ['2222222222222222222222222222222222222222222222222222222222222222', '1111111111111111111111111111111111111111111111111111111111111111']);
  createClaim(db, {
    id: 'claim-tombstone', generationId: 'generation-one', path: null,
    key: '3333333333333333333333333333333333333333333333333333333333333333', state: 'tombstoned',
  });
  addPrefixes(db, 'claim-tombstone', 'generation-one', ['4444444444444444444444444444444444444444444444444444444444444444', '3333333333333333333333333333333333333333333333333333333333333333']);

  await catalog.closeAll();
  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });

  assert.equal(
    catalog.catalogDb.prepare('SELECT path_claim_hmac_secret FROM catalog_settings WHERE id = 1').get().path_claim_hmac_secret,
    key,
  );
  assert.equal(catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_path_generations').get().count, 1);
  assert.equal(catalog.catalogDb.prepare('SELECT canonical_relative_path FROM catalog_path_claims WHERE claim_id = ?').get('claim-tombstone').canonical_relative_path, null);
  assert.equal(catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_path_claim_prefixes WHERE claim_id = ?').get('claim-tombstone').count, 2);
});

test('different generations cannot claim exact, ancestor or descendant paths; same-generation nesting is allowed', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const db = catalog.catalogDb;
  createGeneration(db, 'g1');
  createGeneration(db, 'g2');
  createClaim(db, { id: 'g1-parent', generationId: 'g1', key: '6666666666666666666666666666666666666666666666666666666666666666' });
  addPrefixes(db, 'g1-parent', 'g1', ['5555555555555555555555555555555555555555555555555555555555555555', '6666666666666666666666666666666666666666666666666666666666666666']);

  assert.throws(() => createClaim(db, {
    id: 'g2-exact', generationId: 'g2', key: '6666666666666666666666666666666666666666666666666666666666666666',
  }), /UNIQUE constraint failed|overlaps another generation/i);

  assert.throws(() => {
    db.exec('BEGIN IMMEDIATE');
    try {
      createClaim(db, { id: 'g2-child', generationId: 'g2', key: '9999999999999999999999999999999999999999999999999999999999999999', depth: 3 });
      addPrefixes(db, 'g2-child', 'g2', ['5555555555555555555555555555555555555555555555555555555555555555', '6666666666666666666666666666666666666666666666666666666666666666', '9999999999999999999999999999999999999999999999999999999999999999']);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }, /overlaps another generation/i);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM catalog_path_claims WHERE claim_id = 'g2-child'").get().count,
    0,
    'failed claim plus prefix insertion must roll back atomically',
  );

  createClaim(db, { id: 'g1-child', generationId: 'g1', key: '9999999999999999999999999999999999999999999999999999999999999999', depth: 3 });
  addPrefixes(db, 'g1-child', 'g1', ['5555555555555555555555555555555555555555555555555555555555555555', '6666666666666666666666666666666666666666666666666666666666666666', '9999999999999999999999999999999999999999999999999999999999999999']);

  createGeneration(db, 'g3');
  createClaim(db, { id: 'g3-child-existing', generationId: 'g3', key: '7777777777777777777777777777777777777777777777777777777777777777', depth: 3 });
  addPrefixes(db, 'g3-child-existing', 'g3', ['5555555555555555555555555555555555555555555555555555555555555555', '8888888888888888888888888888888888888888888888888888888888888888', '7777777777777777777777777777777777777777777777777777777777777777']);
  createGeneration(db, 'g4');
  assert.throws(() => createClaim(db, {
    id: 'g4-parent', generationId: 'g4', key: '8888888888888888888888888888888888888888888888888888888888888888', depth: 2,
  }), /overlaps another generation/i);
});

test('tombstones retain blocking fingerprints and claim rows cannot be cascade-deleted', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const db = catalog.catalogDb;
  createGeneration(db, 'old-generation');
  createGeneration(db, 'new-generation');
  createClaim(db, { id: 'old-claim', generationId: 'old-generation', key: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
  addPrefixes(db, 'old-claim', 'old-generation', ['bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa']);
  db.prepare("UPDATE catalog_path_claims SET claim_state = 'tombstoned', canonical_relative_path = NULL WHERE claim_id = 'old-claim'").run();

  createClaim(db, { id: 'new-claim', generationId: 'new-generation', key: 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', depth: 3 });
  assert.throws(() => addPrefixes(db, 'new-claim', 'new-generation', ['bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc']), /overlaps another generation/i);
  assert.throws(
    () => db.prepare('DELETE FROM catalog_path_claim_prefixes WHERE claim_id = ?').run('old-claim'),
    /Non-released Catalog path prefix fingerprints must be retained/i,
  );
  assert.throws(() => db.prepare('DELETE FROM catalog_path_generations WHERE generation_id = ?').run('old-generation'), /FOREIGN KEY constraint failed/i);
});


test('path-claim schema migration rolls back all DDL when interrupted inside the Catalog transaction', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE catalog_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1)
      );
      INSERT INTO catalog_settings (id) VALUES (1);
    `);
    db.exec('BEGIN IMMEDIATE');
    const failingDb = new Proxy(db, {
      get(target, property) {
        if (property === 'exec') {
          return (sql) => {
            if (sql.includes('CREATE TABLE IF NOT EXISTS catalog_path_claims')) {
              return target.exec(`${sql}\nCREATE TABL injected_path_schema_failure;`);
            }
            return target.exec(sql);
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    assert.throws(() => ensureCatalogPathClaimsSchema(failingDb), /syntax error/i);
    db.exec('ROLLBACK');
    const tables = db.prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'catalog_path_%'"
    ).all();
    assert.deepEqual(tables, [], 'all path schema DDL must roll back together');
    assert.equal(db.prepare('PRAGMA table_info(catalog_settings)').all().some((column) => column.name === 'path_claim_hmac_secret'), false, 'the additive settings column must roll back too');
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
  }
});

test('legacy Catalog upgrades additively and repeated startup is idempotent', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const legacy = new DatabaseSync(path.join(dataDir, 'catalog.db'));
  legacy.exec(`
    CREATE TABLE catalog_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      country TEXT NOT NULL DEFAULT 'AU',
      timezone TEXT NOT NULL DEFAULT 'Australia/Sydney',
      locale TEXT NOT NULL DEFAULT 'en-AU',
      date_format TEXT NOT NULL DEFAULT 'DMY',
      time_format TEXT NOT NULL DEFAULT '24h',
      default_currency TEXT NOT NULL DEFAULT 'AUD',
      first_run_setup_token_hash TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO catalog_settings (id, country) VALUES (1, 'NZ');
  `);
  legacy.close();

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  assert.equal(catalog.catalogDb.prepare('SELECT country FROM catalog_settings WHERE id = 1').get().country, 'NZ');
  assert.ok(catalog.catalogDb.prepare('SELECT path_claim_hmac_secret FROM catalog_settings WHERE id = 1').get().path_claim_hmac_secret);

  const schemaVersion = catalog.catalogDb.prepare('SELECT MAX(version) AS version FROM catalog_path_schema_migrations').get().version;
  await catalog.closeAll();
  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  assert.equal(catalog.catalogDb.prepare('SELECT MAX(version) AS version FROM catalog_path_schema_migrations').get().version, schemaVersion);
  assert.equal(catalog.catalogDb.prepare('SELECT country FROM catalog_settings WHERE id = 1').get().country, 'NZ');
});
