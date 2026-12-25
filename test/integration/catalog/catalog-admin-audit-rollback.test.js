import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

test('Catalog admin mutations roll back when their structured audit append fails', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-atomic-audit-'));
  let catalog = null;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  catalog = createCatalog(dataDir, { skipAutoSeed: true });

  catalog.catalogDb.exec(`
    CREATE TRIGGER reject_catalog_admin_create_audit
    BEFORE INSERT ON catalog_audit_events
    WHEN NEW.action = 'catalog.admin_create'
    BEGIN SELECT RAISE(ABORT, 'simulated audit storage failure'); END;
  `);
  assert.throws(() => catalog.createCatalogAdmin({
    username: 'must-rollback', displayName: 'Must Roll Back',
    password: 'A-strong-test-password-123',
  }, 'bootstrap'), /simulated audit storage failure/);
  assert.equal(catalog.catalogDb.prepare(
    'SELECT COUNT(*) AS count FROM catalog_users WHERE username = ?'
  ).get('must-rollback').count, 0);
  assert.equal(catalog.listCatalogAuditEvents({ limit: 20 }).events.length, 0);
});
