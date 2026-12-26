import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

test('catalog read-token create and revoke operations roll back if their audit record fails', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-inventory-'));
  let catalog = null;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  catalog = createCatalog(dataDir, { skipAutoSeed: true });

  const admin = catalog.createCatalogAdmin({
    username: 'catalog-admin',
    displayName: 'Catalog Admin',
    password: 'A-strong-test-password-123',
  }, 'test');

  catalog.catalogDb.exec(`
    CREATE TRIGGER reject_catalog_token_create_audit
    BEFORE INSERT ON catalog_audit_events
    WHEN NEW.action = 'catalog.read_token_create'
    BEGIN SELECT RAISE(ABORT, 'simulated audit write failure'); END;
  `);
  assert.throws(
    () => catalog.createCatalogReadToken({ name: 'Must roll back' }, admin),
    /simulated audit write failure/
  );
  assert.equal(catalog.listCatalogReadTokens().length, 0);
  catalog.catalogDb.exec('DROP TRIGGER reject_catalog_token_create_audit');

  const issued = catalog.createCatalogReadToken({ name: 'Revoke rollback' }, admin);
  catalog.catalogDb.exec(`
    CREATE TRIGGER reject_catalog_token_revoke_audit
    BEFORE INSERT ON catalog_audit_events
    WHEN NEW.action = 'catalog.read_token_revoke'
    BEGIN SELECT RAISE(ABORT, 'simulated audit write failure'); END;
  `);
  assert.throws(
    () => catalog.revokeCatalogReadToken(issued.credential.id, admin),
    /simulated audit write failure/
  );
  assert.equal(catalog.authenticateCatalogReadToken(issued.token)?.scope, 'catalog.systems.read');
});
