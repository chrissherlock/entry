import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

test('alpha Catalog audit rows migrate into the structured stream and the legacy table is dropped', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-audit-migration-'));
  let legacyDb = null;
  let catalog = null;
  t.after(async () => {
    try { legacyDb?.close(); } catch { /* already closed */ }
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  fs.mkdirSync(dataDir, { recursive: true });
  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  await catalog.closeAll();
  catalog = null;

  legacyDb = new DatabaseSync(path.join(dataDir, 'catalog.db'));
  legacyDb.exec(`
    CREATE TABLE catalog_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_username TEXT NOT NULL,
      action TEXT NOT NULL,
      target_slug TEXT NOT NULL DEFAULT '',
      target_label TEXT NOT NULL DEFAULT '',
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    INSERT INTO catalog_audit_logs
      (actor_username, action, target_slug, target_label, details_json, created_at)
    VALUES
      ('alice', 'system.create', 'northwind', 'Northwind', '{"source":"alpha"}', '2026-12-19T12:34:56.000Z'),
      ('bob', 'catalog.authentication_denied', '', '', '{"reason":"bad-password"}', '2026-12-19T12:35:56.000Z');
  `);
  legacyDb.close();
  legacyDb = null;

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });

  const legacyTable = catalog.catalogDb.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'catalog_audit_logs'"
  ).get();
  assert.equal(legacyTable, undefined);

  const migrated = catalog.listCatalogAuditEvents({ limit: 20 }).events.reverse();
  assert.equal(migrated.length, 2);
  assert.equal(migrated[0].actor, 'alice');
  assert.equal(migrated[0].action, 'system.create');
  assert.equal(migrated[0].targetId, 'northwind');
  assert.equal(migrated[0].occurredAt, '2026-12-19T12:34:56.000Z');
  assert.equal(migrated[0].details.source, 'alpha');
  assert.equal(migrated[1].actor, 'bob');
  assert.equal(migrated[1].outcome, 'denied');
  assert.equal(migrated[1].details.migratedFromLegacyAuditId, 2);
  assert.equal(catalog.verifyCatalogAuditChain().valid, true);
});
