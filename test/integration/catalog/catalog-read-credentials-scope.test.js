import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCatalog } from '../../../src/models/catalog/catalog.js';

test('catalog read credentials are scoped, hashed, expiring and revocable', async (t) => {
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
  const issued = catalog.createCatalogReadToken({
    name: 'Inventory monitor',
    expiresInDays: 30,
  }, admin);

  assert.equal(/^catinv_\d+_[A-Za-z0-9_-]{40,}$/.test(issued.token), true);
  assert.equal(issued.credential.scope, 'catalog.systems.read');
  assert.equal(catalog.authenticateCatalogReadToken(issued.token)?.scope, 'catalog.systems.read');
  assert.equal(catalog.authenticateCatalogReadToken(`${issued.token}x`), null);

  const lastUsedBeforeAuditFailure = catalog.catalogDb.prepare(
    'SELECT last_used_at FROM catalog_read_tokens WHERE id = ?'
  ).get(issued.credential.id).last_used_at;
  catalog.catalogDb.exec(`
    CREATE TRIGGER reject_catalog_inventory_read_audit
    BEFORE INSERT ON catalog_audit_events
    WHEN NEW.action = 'catalog.inventory_read'
    BEGIN SELECT RAISE(ABORT, 'simulated inventory audit failure'); END;
  `);
  assert.throws(
    () => catalog.recordCatalogInventoryAccess({
      allowed: true,
      credentialId: issued.credential.id,
      actor: `catalog-token:${issued.credential.id}`,
    }),
    /simulated inventory audit failure/
  );
  assert.equal(catalog.catalogDb.prepare(
    'SELECT last_used_at FROM catalog_read_tokens WHERE id = ?'
  ).get(issued.credential.id).last_used_at, lastUsedBeforeAuditFailure);
  catalog.catalogDb.exec('DROP TRIGGER reject_catalog_inventory_read_audit');

  const stored = catalog.catalogDb.prepare(
    'SELECT token_hash, scope FROM catalog_read_tokens WHERE id = ?'
  ).get(issued.credential.id);
  assert.equal(stored.token_hash === issued.token, false);
  assert.equal(stored.scope, 'catalog.systems.read');

  catalog.catalogDb.prepare('UPDATE catalog_read_tokens SET expires_at = ? WHERE id = ?')
    .run(new Date(Date.now() - 60_000).toISOString(), issued.credential.id);
  assert.equal(catalog.authenticateCatalogReadToken(issued.token), null);

  const revoked = catalog.revokeCatalogReadToken(issued.credential.id, admin);
  assert.ok(revoked.revokedAt);
  assert.equal(catalog.authenticateCatalogReadToken(issued.token), null);
  assert.equal(catalog.listCatalogReadTokens()[0].revokedAt, revoked.revokedAt);
});
