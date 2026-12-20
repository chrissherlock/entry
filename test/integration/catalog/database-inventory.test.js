import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCatalog } from '../../../src/models/catalog/catalog.js';

test('catalog read credentials are scoped, hashed, expiring and revocable', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-inventory-'));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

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

test('catalog read-token create and revoke operations roll back if their audit record fails', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-inventory-'));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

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

test('catalog inventory exposes enabled state separately from database provisioning state', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-inventory-'));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const admin = catalog.createCatalogAdmin({
    username: 'catalog-admin',
    displayName: 'Catalog Admin',
    password: 'A-strong-test-password-123',
  }, 'test');

  catalog.createSystem({
    name: 'Inventory Module State',
    currency: 'AUD',
    environment: 'test',
    enabledModules: ['receivables'],
    provisionModulesNow: false,
  }, admin.username);

  const inventory = catalog.listCatalogDatabaseInventory({ environment: 'test' });
  const system = inventory.systems[0];
  const receivables = system.databases.find((database) => database.module === 'receivables');
  const stock = system.databases.find((database) => database.module === 'stock');

  assert.deepEqual(system.enabledModules, ['receivables']);
  assert.equal(receivables.enabled, true);
  assert.equal(receivables.status, 'not-provisioned');
  assert.equal(stock.enabled, false);
  assert.equal(stock.status, 'not-provisioned');
  assert.equal(system.databases.find((database) => database.kind === 'books').enabled, true);
  assert.equal(system.databases.find((database) => database.kind === 'erp-governance').enabled, true);
});

test('catalog read credentials enforce bounded expiry and inventory filters', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-inventory-'));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const admin = catalog.createCatalogAdmin({
    username: 'catalog-admin',
    displayName: 'Catalog Admin',
    password: 'A-strong-test-password-123',
  }, 'test');

  assert.throws(() => catalog.createCatalogReadToken({ name: 'Bad expiry', expiresInDays: 0 }, admin), /expiry/);
  assert.throws(() => catalog.createCatalogReadToken({ name: 'Bad expiry', expiresInDays: 366 }, admin), /expiry/);
  assert.throws(() => catalog.createCatalogReadToken({ name: '   ' }, admin), /Token name/);

  const empty = catalog.listCatalogDatabaseInventory();
  assert.equal(empty.totalSystems, 0);
  assert.equal(empty.totalDatabases, 0);
  assert.deepEqual(empty.systems, []);

  catalog.createSystem({
    name: 'Inventory Acceptance System',
    currency: 'AUD',
    environment: 'test',
    provisionModulesNow: false,
  }, admin.username);
  const inventory = catalog.listCatalogDatabaseInventory({ environment: 'test' });
  assert.equal(inventory.totalSystems, 1);
  assert.ok(inventory.totalDatabases >= 2);
  assert.ok(inventory.systems[0].databases.some((database) => database.kind === 'books' && database.status === 'provisioned'));
  assert.ok(inventory.systems[0].databases.some((database) => database.kind === 'erp-governance'));
  assert.doesNotMatch(JSON.stringify(inventory), /dbFilename|attachmentsDirname|erpDbFilename|systemsDir|dataDir/);
  assert.equal(catalog.listCatalogDatabaseInventory({ environment: 'prod' }).totalSystems, 0);
  assert.throws(() => catalog.listCatalogDatabaseInventory({ environment: 'invalid' }), /environment/);
  assert.throws(() => catalog.listCatalogDatabaseInventory({ archived: 'yes' }), /archived/);
});

test('catalog inventory represents archived and tutorial systems and filters them consistently', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-inventory-'));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const active = catalog.createSystem({
    name: 'Inventory Active System',
    currency: 'AUD',
    environment: 'prod',
    enabledModules: [],
    provisionModulesNow: false,
  }, 'test');
  const archived = catalog.createSystem({
    name: 'Inventory Archived System',
    currency: 'AUD',
    environment: 'test',
    enabledModules: [],
    provisionModulesNow: false,
  }, 'test');
  const tutorial = catalog.createSystem({
    name: 'Inventory Tutorial System',
    currency: 'AUD',
    environment: 'dev',
    isTutorial: true,
    enabledModules: [],
    provisionModulesNow: false,
  }, 'test');
  catalog.setSystemArchived(archived.id, true, 'test');

  const all = catalog.listCatalogDatabaseInventory();
  const archivedEntry = all.systems.find((system) => system.slug === archived.slug);
  const tutorialEntry = all.systems.find((system) => system.slug === tutorial.slug);
  assert.equal(all.totalSystems, 3);
  assert.equal(archivedEntry.isArchived, true);
  assert.equal(tutorialEntry.isTutorial, true);
  assert.equal(all.systems.find((system) => system.slug === active.slug).isArchived, false);

  const archivedOnly = catalog.listCatalogDatabaseInventory({ archived: 'true' });
  assert.deepEqual(archivedOnly.systems.map((system) => system.slug), [archived.slug]);
  const activeOnly = catalog.listCatalogDatabaseInventory({ archived: 'false' });
  assert.equal(activeOnly.systems.some((system) => system.slug === archived.slug), false);
  assert.equal(activeOnly.systems.some((system) => system.slug === tutorial.slug), true);
  const developmentOnly = catalog.listCatalogDatabaseInventory({ environment: 'dev' });
  assert.deepEqual(developmentOnly.systems.map((system) => system.slug), [tutorial.slug]);
});

test('Catalog read-token mutations roll back when structured audit append fails', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-audit-rollback-'));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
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

test('alpha Catalog audit rows migrate into the structured stream and the legacy table is dropped', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-audit-migration-'));
  fs.mkdirSync(dataDir, { recursive: true });
  const legacyDb = new DatabaseSync(path.join(dataDir, 'catalog.db'));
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

  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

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

test('Catalog admin mutations roll back when their structured audit append fails', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-atomic-audit-'));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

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

test('Catalog Admin login failures, successful sessions and logout emit structured events', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-auth-audit-'));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog.createCatalogAdmin({
    username: 'audit-admin', displayName: 'Audit Admin',
    password: 'A-strong-test-password-123',
  }, 'bootstrap');

  assert.throws(() => catalog.loginCatalogAdmin({
    username: 'audit-admin', password: 'incorrect-password',
  }), /Invalid Catalog Administrator/);
  const login = catalog.loginCatalogAdmin({
    username: 'audit-admin', password: 'A-strong-test-password-123',
  });
  assert.ok(catalog.getCatalogSessionUser(login.token));
  catalog.logoutCatalogAdmin(login.token);
  assert.equal(catalog.getCatalogSessionUser(login.token), null);

  const events = catalog.listCatalogAuditEvents({ limit: 100 }).events;
  assert.ok(events.some((event) => event.action === 'catalog.authentication_denied' &&
    event.reasonCode === 'INVALID_CATALOG_CREDENTIALS'));
  assert.ok(events.some((event) => event.action === 'catalog.authentication_succeeded' &&
    event.actor === 'catalog-admin:audit-admin'));
  assert.ok(events.some((event) => event.action === 'catalog.logout' &&
    event.actor === 'catalog-admin:audit-admin'));
  assert.equal(catalog.verifyCatalogAuditChain().valid, true);
});

test('Catalog settings changes roll back when their structured audit append fails', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-settings-audit-'));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const before = catalog.getCatalogSettings();
  catalog.catalogDb.exec(`
    CREATE TRIGGER reject_catalog_settings_audit
    BEFORE INSERT ON catalog_audit_events
    WHEN NEW.action = 'catalog.settings_update'
    BEGIN SELECT RAISE(ABORT, 'simulated audit storage failure'); END;
  `);
  assert.throws(() => catalog.updateCatalogSettings({ country: 'NZ' }, 'operator'),
    /simulated audit storage failure/);
  assert.equal(catalog.getCatalogSettings().country, before.country);
});
