import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCatalog } from '../../../src/models/catalog/catalog.js';

test('Catalog read-token mutations roll back when structured audit append fails', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-audit-rollback-'));
  let catalog = null;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  catalog = createCatalog(dataDir, { skipAutoSeed: true });
  const admin = catalog.createCatalogAdmin({
    username: 'catalog-admin', displayName: 'Catalog Admin',
    password: 'A-strong-test-password-123',
  }, 'test');
  const beforeEvents = catalog.listCatalogAuditEvents({ limit: 500 }).events.length;
  const beforeStructured = catalog.listCatalogAuditEvents({ limit: 500 }).events.length;
  catalog.catalogDb.exec(`
    CREATE TRIGGER reject_structured_catalog_token_audit
    BEFORE INSERT ON catalog_audit_events
    WHEN NEW.action = 'catalog.read_token_create'
    BEGIN SELECT RAISE(ABORT, 'simulated structured audit failure'); END;
  `);
  assert.throws(
    () => catalog.createCatalogReadToken({ name: 'Must roll back' }, admin),
    /simulated structured audit failure/
  );
  assert.equal(catalog.listCatalogReadTokens().length, 0);
  assert.equal(catalog.listCatalogAuditEvents({ limit: 500 }).events.length, beforeEvents);
  assert.equal(catalog.listCatalogAuditEvents({ limit: 500 }).events.length, beforeStructured);
});
