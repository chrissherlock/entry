import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createZipBuffer, parseZipBuffer } from '../../../src/models/catalog/catalog.js';
import {
  createTestCatalog,
  installTestCatalogIdentityRegistry,
} from '../../helpers/catalog-identity.js';

function rewriteDatabaseEntry(archiveBuffer, entryName, mutate) {
  const entries = [...parseZipBuffer(archiveBuffer).entries()];
  const entry = entries.find(([name]) => name === entryName);
  assert.ok(entry, `backup must contain ${entryName}`);
  const manifestEntry = entries.find(([name]) => name === 'manifest.json');
  assert.ok(manifestEntry, 'backup must contain manifest.json');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-identity-fixture-'));
  const databasePath = path.join(tempDir, 'payload.db');
  let db = null;
  try {
    fs.writeFileSync(databasePath, entry[1]);
    db = new DatabaseSync(databasePath);
    mutate(db);
    db.close();
    db = null;

    const rewrittenBytes = fs.readFileSync(databasePath);
    entry[1] = rewrittenBytes;
    const manifest = JSON.parse(manifestEntry[1].toString('utf8'));
    const integrity = manifest.integrity.entries.find((item) => item.name === entryName);
    assert.ok(integrity, `integrity manifest must cover ${entryName}`);
    integrity.byteLength = rewrittenBytes.length;
    integrity.sha256 = crypto.createHash('sha256').update(rewrittenBytes).digest('hex');
    manifestEntry[1] = Buffer.from(JSON.stringify(manifest), 'utf8');

    return createZipBuffer(entries.map(([name, data]) => ({ name, data })));
  } finally {
    try { db?.close(); } catch {}
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}


function createLegacyV2Archive(archiveBuffer) {
  const entries = [...parseZipBuffer(archiveBuffer).entries()];
  const manifestEntry = entries.find(([name]) => name === 'manifest.json');
  assert.ok(manifestEntry, 'backup must contain manifest.json');
  const manifest = JSON.parse(manifestEntry[1].toString('utf8'));
  manifest.format = 'entry-system-backup-v2';
  manifest.archiveFormatVersion = 2;
  delete manifest.identityOperation;
  delete manifest.identitySnapshotVersion;
  delete manifest.identity;
  delete manifest.integrity;
  manifestEntry[1] = Buffer.from(JSON.stringify(manifest), 'utf8');
  return createZipBuffer(entries.map(([name, data]) => ({ name, data })));
}

function rewriteManifest(archiveBuffer, mutate) {
  const entries = [...parseZipBuffer(archiveBuffer).entries()];
  const manifestEntry = entries.find(([name]) => name === 'manifest.json');
  assert.ok(manifestEntry, 'backup must contain manifest.json');
  const manifest = JSON.parse(manifestEntry[1].toString('utf8'));
  mutate(manifest);
  manifestEntry[1] = Buffer.from(JSON.stringify(manifest), 'utf8');
  return createZipBuffer(entries.map(([name, data]) => ({ name, data })));
}

function captureUnrelatedTenantState(catalog, dataDir, system) {
  const booksPath = path.join(dataDir, 'systems', system.dbFilename);
  const attachmentsDir = path.join(dataDir, 'systems', system.attachmentsDirname);
  fs.mkdirSync(attachmentsDir, { recursive: true });
  const sentinelPath = path.join(attachmentsDir, 'rollback-unrelated-sentinel.bin');
  fs.writeFileSync(sentinelPath, 'UNRELATED_TENANT_MUST_REMAIN_UNCHANGED');
  return {
    booksBytes: fs.readFileSync(booksPath),
    attachmentBytes: fs.readFileSync(sentinelPath),
    erpIdentity: { ...catalog.catalogDb.prepare(
      'SELECT * FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(system.erpGuid) },
    moduleIdentities: catalog.catalogDb.prepare(
      'SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
    ).all(system.erpGuid).map((row) => ({ ...row })),
  };
}

function assertUnrelatedTenantUnchanged(catalog, dataDir, system, before) {
  assert.deepEqual(fs.readFileSync(path.join(dataDir, 'systems', system.dbFilename)), before.booksBytes);
  assert.deepEqual(
    fs.readFileSync(path.join(dataDir, 'systems', system.attachmentsDirname, 'rollback-unrelated-sentinel.bin')),
    before.attachmentBytes,
  );
  assert.deepEqual(
    { ...catalog.catalogDb.prepare('SELECT * FROM catalog_erp_identities WHERE erp_guid = ?').get(system.erpGuid) },
    before.erpIdentity,
  );
  assert.deepEqual(
    catalog.catalogDb.prepare('SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type')
      .all(system.erpGuid).map((row) => ({ ...row })),
    before.moduleIdentities,
  );
}

function createBooksIdentityProbe(db, erpGuid, moduleGuid) {
  db.exec(`
    CREATE TABLE restore_identity_probe (
      id INTEGER PRIMARY KEY,
      erp_guid TEXT NOT NULL,
      module_guid TEXT NOT NULL,
      owner_module_guid TEXT NOT NULL
    )
  `);
  db.prepare(
    'INSERT INTO restore_identity_probe (erp_guid, module_guid, owner_module_guid) VALUES (?, ?, ?)'
  ).run(erpGuid, moduleGuid, moduleGuid);
}

test('restore-as-new verifies and rebinds Books ERP and owner-module identity references', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-books-identity-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Books Identity Source', provisionModulesNow: false }, 'admin');
    const sourceBooksModule = source.modules.find((module) => module.moduleType === 'books');
    const sourceLeasesModule = source.modules.find((module) => module.moduleType === 'leases');
    assert.ok(sourceBooksModule?.moduleGuid);
    assert.ok(sourceLeasesModule?.moduleGuid);
    const sourceErpRegistration = catalog.catalogDb.prepare(
      'SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(source.erpGuid);
    const sourceModuleRegistrations = catalog.catalogDb.prepare(
      'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
    ).all(source.erpGuid);
    const erpRegistryCountBefore = catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_erp_identities'
    ).get().count;
    const moduleRegistryCountBefore = catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_module_identities'
    ).get().count;
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archiveWithBooksProbe = rewriteDatabaseEntry(backup.buffer, source.dbFilename, (db) => {
      createBooksIdentityProbe(db, source.erpGuid, sourceBooksModule.moduleGuid);
      const ownerUpdate = db.prepare(
        `UPDATE accounts
         SET is_control_account = 1, owner_module_key = 'entry.lease', owner_module_guid = ?
         WHERE id = (SELECT MIN(id) FROM accounts)`
      ).run(sourceLeasesModule.moduleGuid);
      assert.equal(ownerUpdate.changes, 1, 'Books fixture must contain an account for cross-module owner identity');
    });
    const archive = rewriteDatabaseEntry(archiveWithBooksProbe, 'erp/erp.db', (db) => {
      db.prepare(
        `INSERT OR REPLACE INTO user_module_grants
          (user_id, module_type, module_guid, operational_role, is_module_admin)
         VALUES (1, 'books', ?, 'owner', 1)`
      ).run(sourceBooksModule.moduleGuid);
    });
    const restored = catalog.restoreSystemFromZip(
      archive,
      { operation: 'restore_as_new', nameOverride: 'Books Identity Restored' },
      'admin'
    );

    const restoredBooksPath = path.join(dataDir, 'systems', restored.system.dbFilename);
    const restoredBooks = new DatabaseSync(restoredBooksPath);
    try {
      const identity = restoredBooks.prepare(
        'SELECT erp_guid, module_guid, owner_module_guid FROM restore_identity_probe WHERE id = 1'
      ).get();
      const restoredBooksModule = restored.system.modules.find((module) => module.moduleType === 'books');
      const restoredErpPath = path.join(dataDir, 'erps', restored.system.erpGuid, 'erp.db');
      assert.equal(fs.existsSync(restoredErpPath), true, 'restore-as-new must publish the verified ERP database');
      const restoredErp = new DatabaseSync(restoredErpPath);
      try {
        const metadata = restoredErp.prepare(
          'SELECT erp_guid FROM erp_metadata WHERE id = 1'
        ).get();
        assert.equal(metadata.erp_guid, restored.system.erpGuid);
        const grantRows = restoredErp.prepare(
          'SELECT DISTINCT module_type, module_guid FROM user_module_grants ORDER BY module_type'
        ).all();
        const targetModuleGuidByType = new Map(
          restored.system.modules.map((module) => [module.moduleType, module.moduleGuid])
        );
        assert.ok(grantRows.length > 0, 'restored ERP must retain its module grants');
        assert.ok(grantRows.every((row) =>
          targetModuleGuidByType.has(row.module_type) &&
          row.module_guid === targetModuleGuidByType.get(row.module_type)
        ), 'every restored ERP grant must use its allocated target module GUID');
      } finally {
        restoredErp.close();
      }
      assert.equal(identity.erp_guid, restored.system.erpGuid);
      assert.equal(identity.module_guid, restoredBooksModule.moduleGuid);
      assert.equal(identity.owner_module_guid, restoredBooksModule.moduleGuid);
      const restoredLeasesModule = restored.system.modules.find((module) => module.moduleType === 'leases');
      const restoredOwner = restoredBooks.prepare(
        `SELECT owner_module_key, owner_module_guid FROM accounts WHERE id = (SELECT MIN(id) FROM accounts)`
      ).get();
      assert.equal(restoredOwner.owner_module_key, 'entry.lease');
      assert.equal(restoredOwner.owner_module_guid, restoredLeasesModule.moduleGuid);
      assert.notEqual(restoredOwner.owner_module_guid, sourceLeasesModule.moduleGuid);
      assert.notEqual(restored.system.erpGuid, source.erpGuid);
      assert.notEqual(restoredBooksModule.moduleGuid, sourceBooksModule.moduleGuid);
      assert.deepEqual(
        catalog.catalogDb.prepare(
          'SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
        ).get(source.erpGuid),
        sourceErpRegistration,
        'restore-as-new must leave the source ERP registry row unchanged',
      );
      assert.deepEqual(
        catalog.catalogDb.prepare(
          'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
        ).all(source.erpGuid),
        sourceModuleRegistrations,
        'restore-as-new must leave source module registry rows unchanged',
      );
      const restoredErpRegistration = catalog.catalogDb.prepare(
        'SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
      ).get(restored.system.erpGuid);
      assert.equal(restoredErpRegistration.lifecycle_state, 'ACTIVE');
      assert.equal(restoredErpRegistration.origin_system_id, restored.system.id);
      const restoredModuleRegistrations = catalog.catalogDb.prepare(
        'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
      ).all(restored.system.erpGuid);
      assert.equal(restoredModuleRegistrations.length, sourceModuleRegistrations.length);
      assert.deepEqual(
        restoredModuleRegistrations.map((row) => row.module_type),
        sourceModuleRegistrations.map((row) => row.module_type),
      );
      assert.ok(restoredModuleRegistrations.every((row) => row.lifecycle_state === 'ACTIVE'));
      assert.ok(restoredModuleRegistrations.every(
        (row) => !sourceModuleRegistrations.some((sourceRow) => sourceRow.module_guid === row.module_guid)
      ), 'restore-as-new must not import source/archive module GUIDs');
      assert.equal(
        catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
        erpRegistryCountBefore + 1,
        'restore-as-new must add one target ERP identity without importing archive registry rows',
      );
      assert.equal(
        catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
        moduleRegistryCountBefore + sourceModuleRegistrations.length,
        'restore-as-new must add only the target module identities',
      );
    } finally {
      restoredBooks.close();
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



test('restore-as-new rejects an incomplete module identity map before target publication', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-grant-unknown-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Unknown Grant Identity Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteManifest(backup.buffer, (manifest) => {
      manifest.identity.modules = manifest.identity.modules.filter(
        (module) => module.moduleType !== 'books'
      );
    });
    const beforeSystems = catalog.listSystems({ includeArchived: true });
    const beforeSystemIds = beforeSystems.map((system) => system.id);
    const beforeErpRegistryCount = catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_erp_identities'
    ).get().count;
    const beforeModuleRegistryCount = catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_module_identities'
    ).get().count;

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Unknown Grant Identity Rejected' },
        'admin'
      ),
      (error) => error.code === 'BACKUP_MODULE_IDENTITY_MAP_INVALID'
    );
    assert.deepEqual(
      catalog.listSystems({ includeArchived: true }).map((system) => system.id),
      beforeSystemIds,
      'incomplete identity map must not publish a Catalog system row',
    );
    assert.equal(catalog.getSystemBySlug('unknown-grant-identity-rejected'), null);
    assert.equal(
      catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
      beforeErpRegistryCount,
      'incomplete identity map must not publish an ERP identity row',
    );
    assert.equal(
      catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
      beforeModuleRegistryCount,
      'unknown ERP grant must not publish module identity rows',
    );
    assert.equal(
      fs.existsSync(path.join(dataDir, 'systems', 'unknown-grant-identity-rejected')),
      false,
      'unknown ERP grant must not publish a target system directory',
    );
    assert.equal(
      fs.existsSync(path.join(dataDir, 'erps')),
      true,
      'source ERP storage remains present',
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rejects an ERP user-module grant with a mismatched module GUID', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-grant-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Grant Identity Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteDatabaseEntry(backup.buffer, 'erp/erp.db', (db) => {
      db.prepare(
        `INSERT OR REPLACE INTO user_module_grants
          (user_id, module_type, module_guid, operational_role, is_module_admin)
         VALUES (1, 'books', ?, 'owner', 1)`
      ).run('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    });
    const beforeCount = catalog.listSystems({ includeArchived: true }).length;

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Grant Identity Rejected' },
        'admin'
      ),
      (error) => error.code === 'RESTORE_MODULE_IDENTITY_MISMATCH'
    );
    assert.equal(catalog.listSystems({ includeArchived: true }).length, beforeCount);
    assert.equal(catalog.getSystemBySlug('grant-identity-rejected'), null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rebinds ERP and module references in a satellite database', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-satellite-positive-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Satellite Identity Positive Source', provisionModulesNow: false }, 'admin');
    catalog.provisionErpModules(source.id, ['leases'], 'admin');
    const sourceLeasesModule = source.modules.find((module) => module.moduleType === 'leases');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteDatabaseEntry(backup.buffer, 'apps/leasing.db', (db) => {
      db.exec(`
        CREATE TABLE restore_identity_probe (
          id INTEGER PRIMARY KEY,
          erp_guid TEXT NOT NULL,
          module_guid TEXT NOT NULL,
          owner_module_guid TEXT NOT NULL
        )
      `);
      db.prepare(
        'INSERT INTO restore_identity_probe (erp_guid, module_guid, owner_module_guid) VALUES (?, ?, ?)'
      ).run(source.erpGuid, sourceLeasesModule.moduleGuid, sourceLeasesModule.moduleGuid);
    });
    const restored = catalog.restoreSystemFromZip(
      archive,
      { operation: 'restore_as_new', nameOverride: 'Satellite Identity Restored' },
      'admin'
    );
    const restoredLeasesModule = restored.system.modules.find((module) => module.moduleType === 'leases');
    const restoredPath = path.join(dataDir, restoredLeasesModule.dbFilename);
    assert.equal(fs.existsSync(restoredPath), true, 'restored satellite database must be published');
    const restoredDb = new DatabaseSync(restoredPath);
    try {
      const identity = restoredDb.prepare(
        'SELECT erp_guid, module_guid, owner_module_guid FROM restore_identity_probe WHERE id = 1'
      ).get();
      assert.equal(identity.erp_guid, restored.system.erpGuid);
      assert.equal(identity.module_guid, restoredLeasesModule.moduleGuid);
      assert.equal(identity.owner_module_guid, restoredLeasesModule.moduleGuid);
      assert.notEqual(identity.erp_guid, source.erpGuid);
      assert.notEqual(identity.module_guid, sourceLeasesModule.moduleGuid);
    } finally {
      restoredDb.close();
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rejects a satellite database module GUID that disagrees with the manifest', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-module-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Satellite Identity Source', provisionModulesNow: false }, 'admin');
    catalog.provisionErpModules(source.id, ['leases'], 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteDatabaseEntry(backup.buffer, 'apps/leasing.db', (db) => {
      db.exec(`
        CREATE TABLE restore_identity_probe (
          id INTEGER PRIMARY KEY,
          erp_guid TEXT NOT NULL,
          module_guid TEXT NOT NULL
        )
      `);
      db.prepare(
        'INSERT INTO restore_identity_probe (erp_guid, module_guid) VALUES (?, ?)'
      ).run(source.erpGuid, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    });
    const beforeCount = catalog.listSystems({ includeArchived: true }).length;

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Satellite Identity Rejected' },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_REFERENCE_MISMATCH'
    );
    assert.equal(catalog.listSystems({ includeArchived: true }).length, beforeCount);
    assert.equal(catalog.getSystemBySlug('satellite-identity-rejected'), null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rejects a mismatched Books ERP reference before target publication', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-books-erp-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Books ERP Mismatch Source', provisionModulesNow: false }, 'admin');
    const sourceBooksModule = source.modules.find((module) => module.moduleType === 'books');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);
    const archive = rewriteDatabaseEntry(backup.buffer, source.dbFilename, (db) => {
      createBooksIdentityProbe(db, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', sourceBooksModule.moduleGuid);
    });
    const beforeSystems = catalog.listSystems({ includeArchived: true }).map((system) => system.id);
    const beforeFiles = fs.readdirSync(catalog.systemsDir).sort();
    const beforeErpDirectories = fs.readdirSync(path.join(dataDir, 'erps')).sort();

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Books ERP Mismatch Rejected' },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_REFERENCE_MISMATCH'
    );
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id), beforeSystems);
    assert.equal(catalog.getSystemBySlug('books-erp-mismatch-rejected'), null);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeFiles);
    assert.deepEqual(
      fs.readdirSync(path.join(dataDir, 'erps')).sort(),
      beforeErpDirectories,
      'identity rejection must remove the reserved target ERP directory',
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rejects a Books owner GUID that disagrees with its owner module key', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-owner-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Books Owner Mismatch Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);
    const archive = rewriteDatabaseEntry(backup.buffer, source.dbFilename, (db) => {
      const ownerUpdate = db.prepare(
        `UPDATE accounts
         SET is_control_account = 1, owner_module_key = 'entry.lease',
             owner_module_guid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
         WHERE id = (SELECT MIN(id) FROM accounts)`
      ).run();
      assert.equal(ownerUpdate.changes, 1, 'Books fixture must contain an account for owner identity validation');
    });
    const beforeSystems = catalog.listSystems({ includeArchived: true }).map((system) => system.id);
    const beforeFiles = fs.readdirSync(catalog.systemsDir).sort();
    const beforeErpDirectories = fs.readdirSync(path.join(dataDir, 'erps')).sort();

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Books Owner Mismatch Rejected' },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_REFERENCE_MISMATCH'
    );
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id), beforeSystems);
    assert.equal(catalog.getSystemBySlug('books-owner-mismatch-rejected'), null);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeFiles);
    assert.deepEqual(
      fs.readdirSync(path.join(dataDir, 'erps')).sort(),
      beforeErpDirectories,
      'identity rejection must remove the reserved target ERP directory',
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-overwrite rejects mismatched Books identity references before target mutation', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-books-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const target = catalog.createSystem({ name: 'Books Identity Target', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteDatabaseEntry(backup.buffer, target.dbFilename, (db) => {
      createBooksIdentityProbe(
        db,
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        target.modules.find((module) => module.moduleType === 'books').moduleGuid
      );
    });
    const targetBooksPath = path.join(dataDir, 'systems', target.dbFilename);
    const originalTargetBytes = fs.readFileSync(targetBooksPath);

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_REFERENCE_MISMATCH'
    );
    assert.deepEqual(fs.readFileSync(targetBooksPath), originalTargetBytes);
    assert.equal(
      fs.readdirSync(catalog.systemsDir).some((name) => name.startsWith(`${target.dbFilename}.pre-restore-`)),
      false,
      'identity rejection must precede creation of the pre-restore backup'
    );
    assert.ok(catalog.getSystemById(target.id));
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('legacy v2 archives without an identity map are rejected before restore or overwrite mutation', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-v2-rejected-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Legacy V2 Source', provisionModulesNow: false }, 'admin');
    const target = catalog.createSystem({ name: 'Legacy V2 Overwrite Target', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const legacyV2Archive = createLegacyV2Archive(backup.buffer);
    installTestCatalogIdentityRegistry(catalog);

    const beforeCount = catalog.listSystems({ includeArchived: true }).length;
    assert.throws(
      () => catalog.restoreSystemFromZip(
        legacyV2Archive,
        { operation: 'restore_as_new', nameOverride: 'Legacy V2 Restore Rejected' },
        'admin'
      ),
      (error) => error.code === 'BACKUP_IDENTITY_MANIFEST_REQUIRED'
    );
    assert.equal(catalog.listSystems({ includeArchived: true }).length, beforeCount);
    assert.equal(catalog.getSystemBySlug('legacy-v2-restore-rejected'), null);

    const targetBooksPath = path.join(dataDir, 'systems', target.dbFilename);
    const originalTargetBytes = fs.readFileSync(targetBooksPath);
    assert.throws(
      () => catalog.restoreSystemFromZip(
        legacyV2Archive,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error.code === 'BACKUP_IDENTITY_MANIFEST_REQUIRED'
    );
    assert.deepEqual(fs.readFileSync(targetBooksPath), originalTargetBytes);
    assert.equal(catalog.getSystemById(target.id)?.erpGuid, target.erpGuid);
    assert.equal(
      fs.readdirSync(catalog.systemsDir).some((name) => name.startsWith(target.dbFilename + '.pre-restore-')),
      false,
      'legacy v2 rejection must precede creation of the pre-restore backup'
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('restore-overwrite rejects a mismatched source module identity map before target mutation', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-module-map-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const target = catalog.createSystem({ name: 'Module Map Target', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteManifest(backup.buffer, (manifest) => {
      manifest.identity.modules[0].sourceModuleGuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    });
    const targetBooksPath = path.join(dataDir, 'systems', target.dbFilename);
    const targetErpPath = path.join(dataDir, target.erpDbFilename);
    const beforeBooks = fs.readFileSync(targetBooksPath);
    const beforeErp = fs.readFileSync(targetErpPath);

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_MISMATCH'
    );
    assert.deepEqual(fs.readFileSync(targetBooksPath), beforeBooks);
    assert.deepEqual(fs.readFileSync(targetErpPath), beforeErp);
    assert.equal(catalog.getSystemById(target.id)?.erpGuid, target.erpGuid);
    assert.equal(
      fs.readdirSync(catalog.systemsDir).some((name) => name.startsWith(target.dbFilename + '.pre-restore-')),
      false,
      'module identity mismatch must be rejected before a pre-restore snapshot is created'
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-overwrite rejects an archived target before changing target files', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-archived-target-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const target = catalog.createSystem({ name: 'Archived Restore Target', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);
    catalog.catalogDb.prepare('UPDATE systems SET is_archived = 1 WHERE id = ?').run(target.id);

    const targetBooksPath = path.join(dataDir, 'systems', target.dbFilename);
    const beforeBooks = fs.readFileSync(targetBooksPath);
    assert.throws(
      () => catalog.restoreSystemFromZip(
        backup.buffer,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error.code === 'RESTORE_TARGET_NOT_ACTIVE'
    );
    assert.deepEqual(fs.readFileSync(targetBooksPath), beforeBooks);
    assert.equal(
      fs.readdirSync(catalog.systemsDir).some((name) => name.startsWith(target.dbFilename + '.pre-restore-')),
      false
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('an archive from a tombstoned identity can only restore as a new identity', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-tombstoned-source-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Tombstoned Archive Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const sourceModuleGuids = new Map(source.modules.map((module) => [module.moduleType, module.moduleGuid]));
    const tombstonedAt = new Date().toISOString();

    // Model the completed one-way deletion transition: operational rows are
    // retired first, then permanent identity records become TOMBSTONED.
    catalog.catalogDb.exec('BEGIN IMMEDIATE');
    try {
      catalog.catalogDb.prepare('DELETE FROM erp_modules WHERE erp_guid = ?').run(source.erpGuid);
      catalog.catalogDb.prepare('DELETE FROM systems WHERE id = ? AND erp_guid = ?').run(source.id, source.erpGuid);
      catalog.catalogDb.prepare(
        "UPDATE catalog_module_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = ? WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
      ).run(tombstonedAt, source.erpGuid);
      catalog.catalogDb.prepare(
        "UPDATE catalog_erp_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = ? WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
      ).run(tombstonedAt, source.erpGuid);
      catalog.catalogDb.exec('COMMIT');
    } catch (error) {
      if (catalog.catalogDb.isTransaction) catalog.catalogDb.exec('ROLLBACK');
      throw error;
    }

    assert.equal(catalog.getSystemById(source.id), null);
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid).lifecycle_state,
      'TOMBSTONED'
    );
    assert.throws(
      () => catalog.restoreSystemFromZip(
        backup.buffer,
        { operation: 'overwrite_same_tenant', overwriteSystemId: source.id },
        'admin'
      ),
      (error) => error.status === 404
    );

    const restored = catalog.restoreSystemFromZip(
      backup.buffer,
      { operation: 'restore_as_new', nameOverride: 'Fresh Identity After Tombstone' },
      'admin'
    );
    assert.notEqual(restored.system.erpGuid, source.erpGuid);
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid).lifecycle_state,
      'TOMBSTONED'
    );
    const restoredModuleGuids = new Map(restored.system.modules.map((module) => [module.moduleType, module.moduleGuid]));
    for (const [moduleType, sourceModuleGuid] of sourceModuleGuids) {
      assert.notEqual(restoredModuleGuids.get(moduleType), sourceModuleGuid, `restore-as-new must allocate a fresh ${moduleType} identity`);
      assert.equal(
        catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_module_identities WHERE module_guid = ?').get(sourceModuleGuid).lifecycle_state,
        'TOMBSTONED'
      );
    }
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(restored.system.erpGuid).lifecycle_state,
      'ACTIVE'
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('restore requires an explicit operation with a compatible target binding', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-operation-binding-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Explicit Operation Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const beforeCount = catalog.listSystems({ includeArchived: true }).length;

    const invalidRequests = [
      {},
      { operation: 'restore_as_new', overwriteSystemId: source.id },
      { operation: 'overwrite_same_tenant' },
      { operation: 'unknown_operation' },
    ];
    for (const request of invalidRequests) {
      assert.throws(
        () => catalog.restoreSystemFromZip(backup.buffer, request, 'admin'),
        (error) => error.code === 'RESTORE_OPERATION_INVALID',
        `request ${JSON.stringify(request)} must fail closed`
      );
    }
    assert.equal(catalog.listSystems({ includeArchived: true }).length, beforeCount);
    assert.ok(catalog.getSystemById(source.id), 'source Catalog system must remain unchanged');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('restore-as-new rejects unknown, duplicate and incompatible module manifest states before target reservation', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-module-state-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Restore Module State Source', provisionModulesNow: false }, 'admin');
    const satellitePath = path.join(dataDir, 'apps', 'leasing', `${source.slug}.db`);
    fs.mkdirSync(path.dirname(satellitePath), { recursive: true });
    const satellite = new DatabaseSync(satellitePath);
    satellite.exec('CREATE TABLE restore_module_state_probe (value TEXT NOT NULL)');
    satellite.prepare('INSERT INTO restore_module_state_probe (value) VALUES (?)').run('LEASES_PAYLOAD_SENTINEL');
    satellite.close();
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const cases = [
      {
        label: 'unknown enabled module',
        code: 'RESTORE_MODULE_STATE_INVALID',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.system.enabledModules.push('ghost-module');
        }),
      },
      {
        label: 'duplicate enabled module',
        code: 'RESTORE_MODULE_STATE_INVALID',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.system.enabledModules.push(manifest.system.enabledModules[0]);
        }),
      },
      {
        label: 'missing satellite payload declaration',
        code: 'RESTORE_MODULE_PAYLOAD_INVALID',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.includedAppDbs = [];
        }),
      },
      {
        label: 'unknown satellite payload declaration',
        code: 'RESTORE_MODULE_PAYLOAD_INVALID',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.includedAppDbs.push('ghost-module');
        }),
      },
      {
        label: 'missing satellite schema metadata',
        code: 'RESTORE_MODULE_SCHEMA_UNSUPPORTED',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          delete manifest.databases.leases;
        }),
      },
      {
        label: 'newer unsupported satellite schema',
        code: 'RESTORE_MODULE_SCHEMA_UNSUPPORTED',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.databases.leases.schemaVersion = 999999;
        }),
      },
    ];
    const unknownPayloadEntries = [...parseZipBuffer(backup.buffer).entries()];
    unknownPayloadEntries.push(['apps/ghost-module.db', Buffer.from('unknown payload')]);
    cases.push({
      label: 'unknown satellite database payload',
      code: 'RESTORE_MODULE_PAYLOAD_INVALID',
      archive: createZipBuffer(unknownPayloadEntries.map(([name, data]) => ({ name, data }))),
    });

    const snapshot = () => ({
      systems: catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(),
      erpIdentities: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
      moduleIdentities: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
      generations: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_path_generations').get().count,
      systemFiles: fs.readdirSync(catalog.systemsDir).sort(),
      erpDirectories: fs.readdirSync(path.join(dataDir, 'erps')).sort(),
    });
    const before = snapshot();
    for (const [index, entry] of cases.entries()) {
      assert.throws(
        () => catalog.restoreSystemFromZip(
          entry.archive,
          { operation: 'restore_as_new', nameOverride: `Rejected Module State ${index}` },
          'admin'
        ),
        (error) => error?.code === entry.code,
        entry.label
      );
      assert.deepEqual(snapshot(), before, `${entry.label}: rejection must precede target reservation/publication`);
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new retains a disabled module payload without enabling the module', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-disabled-module-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Disabled Restore Module Source', provisionModulesNow: false }, 'admin');
    const satellitePath = path.join(dataDir, 'apps', 'leasing', `${source.slug}.db`);
    fs.mkdirSync(path.dirname(satellitePath), { recursive: true });
    const satellite = new DatabaseSync(satellitePath);
    satellite.exec('CREATE TABLE restore_disabled_module_probe (value TEXT NOT NULL)');
    satellite.prepare('INSERT INTO restore_disabled_module_probe (value) VALUES (?)').run('DISABLED_LEASES_SENTINEL');
    satellite.close();
    catalog.catalogDb.prepare('UPDATE systems SET enabled_modules_json = ? WHERE id = ?')
      .run(JSON.stringify(['loans', 'stock', 'payroll']), source.id);
    catalog.catalogDb.prepare("UPDATE erp_modules SET status = 'disabled' WHERE erp_guid = ? AND module_type = 'leases'")
      .run(source.erpGuid);
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const restored = catalog.restoreSystemFromZip(
      backup.buffer,
      { operation: 'restore_as_new', nameOverride: 'Disabled Module Restored' },
      'admin'
    );
    assert.equal(restored.system.enabledModules.includes('leases'), false);
    const restoredLeases = restored.system.modules.find((module) => module.moduleType === 'leases');
    assert.equal(restoredLeases.status, 'disabled');
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_module_identities WHERE module_guid = ?')
        .get(restoredLeases.moduleGuid).lifecycle_state,
      'ACTIVE'
    );
    const restoredSatellitePath = path.join(dataDir, restoredLeases.dbFilename);
    const restoredSatellite = new DatabaseSync(restoredSatellitePath);
    try {
      assert.equal(
        restoredSatellite.prepare('SELECT value FROM restore_disabled_module_probe').get().value,
        'DISABLED_LEASES_SENTINEL',
        'a disabled but present satellite payload is retained as data without changing enablement'
      );
    } finally {
      restoredSatellite.close();
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('restore-as-new rolls back published target and tombstones its fresh identities after late failure', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-rollback-late-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Restore Rollback Source', provisionModulesNow: false }, 'admin');
    const unrelated = catalog.createSystem({ name: 'Unrelated Restore Rollback Tenant', provisionModulesNow: false }, 'admin');
    const unrelatedBefore = captureUnrelatedTenantState(catalog, dataDir, unrelated);
    installTestCatalogIdentityRegistry(catalog);
    const sourceAttachments = path.join(dataDir, 'systems', source.attachmentsDirname);
    fs.mkdirSync(sourceAttachments, { recursive: true });
    fs.writeFileSync(path.join(sourceAttachments, 'restore-rollback-attachment.bin'), 'SOURCE_ATTACHMENT');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const sourceBooksPath = path.join(dataDir, 'systems', source.dbFilename);
    const sourceBooksBefore = fs.readFileSync(sourceBooksPath);
    const sourceErpIdentityBefore = { ...catalog.catalogDb.prepare(
      'SELECT * FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(source.erpGuid) };
    const sourceModuleIdentitiesBefore = catalog.catalogDb.prepare(
      'SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
    ).all(source.erpGuid).map((row) => ({ ...row }));
    const beforeSystemIds = catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort();
    const beforeSystemFiles = fs.readdirSync(catalog.systemsDir).sort();
    const beforeErpDirectories = fs.readdirSync(path.join(dataDir, 'erps')).sort();
    catalog.catalogDb.exec(`
      CREATE TRIGGER test_inject_restore_activation_failure
      BEFORE UPDATE OF lifecycle_state ON catalog_path_generations
      WHEN NEW.lifecycle_state = 'active'
      BEGIN
        SELECT RAISE(ABORT, 'INJECTED_RESTORE_ACTIVATION_FAILURE');
      END;
    `);
    assert.throws(
      () => catalog.restoreSystemFromZip(
        backup.buffer,
        { operation: 'restore_as_new', nameOverride: 'Restore Rollback Target' },
        'admin'
      ),
      /INJECTED_RESTORE_ACTIVATION_FAILURE/
    );
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(), beforeSystemIds);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeSystemFiles);
    assert.deepEqual(fs.readdirSync(path.join(dataDir, 'erps')).sort(), beforeErpDirectories);
    import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createZipBuffer, parseZipBuffer } from '../../../src/models/catalog/catalog.js';
import {
  createTestCatalog,
  installTestCatalogIdentityRegistry,
} from '../../helpers/catalog-identity.js';

function rewriteDatabaseEntry(archiveBuffer, entryName, mutate) {
  const entries = [...parseZipBuffer(archiveBuffer).entries()];
  const entry = entries.find(([name]) => name === entryName);
  assert.ok(entry, `backup must contain ${entryName}`);
  const manifestEntry = entries.find(([name]) => name === 'manifest.json');
  assert.ok(manifestEntry, 'backup must contain manifest.json');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-identity-fixture-'));
  const databasePath = path.join(tempDir, 'payload.db');
  let db = null;
  try {
    fs.writeFileSync(databasePath, entry[1]);
    db = new DatabaseSync(databasePath);
    mutate(db);
    db.close();
    db = null;

    const rewrittenBytes = fs.readFileSync(databasePath);
    entry[1] = rewrittenBytes;
    const manifest = JSON.parse(manifestEntry[1].toString('utf8'));
    const integrity = manifest.integrity.entries.find((item) => item.name === entryName);
    assert.ok(integrity, `integrity manifest must cover ${entryName}`);
    integrity.byteLength = rewrittenBytes.length;
    integrity.sha256 = crypto.createHash('sha256').update(rewrittenBytes).digest('hex');
    manifestEntry[1] = Buffer.from(JSON.stringify(manifest), 'utf8');

    return createZipBuffer(entries.map(([name, data]) => ({ name, data })));
  } finally {
    try { db?.close(); } catch {}
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}


function createLegacyV2Archive(archiveBuffer) {
  const entries = [...parseZipBuffer(archiveBuffer).entries()];
  const manifestEntry = entries.find(([name]) => name === 'manifest.json');
  assert.ok(manifestEntry, 'backup must contain manifest.json');
  const manifest = JSON.parse(manifestEntry[1].toString('utf8'));
  manifest.format = 'entry-system-backup-v2';
  manifest.archiveFormatVersion = 2;
  delete manifest.identityOperation;
  delete manifest.identitySnapshotVersion;
  delete manifest.identity;
  delete manifest.integrity;
  manifestEntry[1] = Buffer.from(JSON.stringify(manifest), 'utf8');
  return createZipBuffer(entries.map(([name, data]) => ({ name, data })));
}

function rewriteManifest(archiveBuffer, mutate) {
  const entries = [...parseZipBuffer(archiveBuffer).entries()];
  const manifestEntry = entries.find(([name]) => name === 'manifest.json');
  assert.ok(manifestEntry, 'backup must contain manifest.json');
  const manifest = JSON.parse(manifestEntry[1].toString('utf8'));
  mutate(manifest);
  manifestEntry[1] = Buffer.from(JSON.stringify(manifest), 'utf8');
  return createZipBuffer(entries.map(([name, data]) => ({ name, data })));
}

function captureUnrelatedTenantState(catalog, dataDir, system) {
  const booksPath = path.join(dataDir, 'systems', system.dbFilename);
  const attachmentsDir = path.join(dataDir, 'systems', system.attachmentsDirname);
  fs.mkdirSync(attachmentsDir, { recursive: true });
  const sentinelPath = path.join(attachmentsDir, 'rollback-unrelated-sentinel.bin');
  fs.writeFileSync(sentinelPath, 'UNRELATED_TENANT_MUST_REMAIN_UNCHANGED');
  return {
    booksBytes: fs.readFileSync(booksPath),
    attachmentBytes: fs.readFileSync(sentinelPath),
    erpIdentity: { ...catalog.catalogDb.prepare(
      'SELECT * FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(system.erpGuid) },
    moduleIdentities: catalog.catalogDb.prepare(
      'SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
    ).all(system.erpGuid).map((row) => ({ ...row })),
  };
}

function assertUnrelatedTenantUnchanged(catalog, dataDir, system, before) {
  assert.deepEqual(fs.readFileSync(path.join(dataDir, 'systems', system.dbFilename)), before.booksBytes);
  assert.deepEqual(
    fs.readFileSync(path.join(dataDir, 'systems', system.attachmentsDirname, 'rollback-unrelated-sentinel.bin')),
    before.attachmentBytes,
  );
  assert.deepEqual(
    { ...catalog.catalogDb.prepare('SELECT * FROM catalog_erp_identities WHERE erp_guid = ?').get(system.erpGuid) },
    before.erpIdentity,
  );
  assert.deepEqual(
    catalog.catalogDb.prepare('SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type')
      .all(system.erpGuid).map((row) => ({ ...row })),
    before.moduleIdentities,
  );
}

function createBooksIdentityProbe(db, erpGuid, moduleGuid) {
  db.exec(`
    CREATE TABLE restore_identity_probe (
      id INTEGER PRIMARY KEY,
      erp_guid TEXT NOT NULL,
      module_guid TEXT NOT NULL,
      owner_module_guid TEXT NOT NULL
    )
  `);
  db.prepare(
    'INSERT INTO restore_identity_probe (erp_guid, module_guid, owner_module_guid) VALUES (?, ?, ?)'
  ).run(erpGuid, moduleGuid, moduleGuid);
}

test('restore-as-new verifies and rebinds Books ERP and owner-module identity references', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-books-identity-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Books Identity Source', provisionModulesNow: false }, 'admin');
    const sourceBooksModule = source.modules.find((module) => module.moduleType === 'books');
    const sourceLeasesModule = source.modules.find((module) => module.moduleType === 'leases');
    assert.ok(sourceBooksModule?.moduleGuid);
    assert.ok(sourceLeasesModule?.moduleGuid);
    const sourceErpRegistration = catalog.catalogDb.prepare(
      'SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(source.erpGuid);
    const sourceModuleRegistrations = catalog.catalogDb.prepare(
      'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
    ).all(source.erpGuid);
    const erpRegistryCountBefore = catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_erp_identities'
    ).get().count;
    const moduleRegistryCountBefore = catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_module_identities'
    ).get().count;
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archiveWithBooksProbe = rewriteDatabaseEntry(backup.buffer, source.dbFilename, (db) => {
      createBooksIdentityProbe(db, source.erpGuid, sourceBooksModule.moduleGuid);
      const ownerUpdate = db.prepare(
        `UPDATE accounts
         SET is_control_account = 1, owner_module_key = 'entry.lease', owner_module_guid = ?
         WHERE id = (SELECT MIN(id) FROM accounts)`
      ).run(sourceLeasesModule.moduleGuid);
      assert.equal(ownerUpdate.changes, 1, 'Books fixture must contain an account for cross-module owner identity');
    });
    const archive = rewriteDatabaseEntry(archiveWithBooksProbe, 'erp/erp.db', (db) => {
      db.prepare(
        `INSERT OR REPLACE INTO user_module_grants
          (user_id, module_type, module_guid, operational_role, is_module_admin)
         VALUES (1, 'books', ?, 'owner', 1)`
      ).run(sourceBooksModule.moduleGuid);
    });
    const restored = catalog.restoreSystemFromZip(
      archive,
      { operation: 'restore_as_new', nameOverride: 'Books Identity Restored' },
      'admin'
    );

    const restoredBooksPath = path.join(dataDir, 'systems', restored.system.dbFilename);
    const restoredBooks = new DatabaseSync(restoredBooksPath);
    try {
      const identity = restoredBooks.prepare(
        'SELECT erp_guid, module_guid, owner_module_guid FROM restore_identity_probe WHERE id = 1'
      ).get();
      const restoredBooksModule = restored.system.modules.find((module) => module.moduleType === 'books');
      const restoredErpPath = path.join(dataDir, 'erps', restored.system.erpGuid, 'erp.db');
      assert.equal(fs.existsSync(restoredErpPath), true, 'restore-as-new must publish the verified ERP database');
      const restoredErp = new DatabaseSync(restoredErpPath);
      try {
        const metadata = restoredErp.prepare(
          'SELECT erp_guid FROM erp_metadata WHERE id = 1'
        ).get();
        assert.equal(metadata.erp_guid, restored.system.erpGuid);
        const grantRows = restoredErp.prepare(
          'SELECT DISTINCT module_type, module_guid FROM user_module_grants ORDER BY module_type'
        ).all();
        const targetModuleGuidByType = new Map(
          restored.system.modules.map((module) => [module.moduleType, module.moduleGuid])
        );
        assert.ok(grantRows.length > 0, 'restored ERP must retain its module grants');
        assert.ok(grantRows.every((row) =>
          targetModuleGuidByType.has(row.module_type) &&
          row.module_guid === targetModuleGuidByType.get(row.module_type)
        ), 'every restored ERP grant must use its allocated target module GUID');
      } finally {
        restoredErp.close();
      }
      assert.equal(identity.erp_guid, restored.system.erpGuid);
      assert.equal(identity.module_guid, restoredBooksModule.moduleGuid);
      assert.equal(identity.owner_module_guid, restoredBooksModule.moduleGuid);
      const restoredLeasesModule = restored.system.modules.find((module) => module.moduleType === 'leases');
      const restoredOwner = restoredBooks.prepare(
        `SELECT owner_module_key, owner_module_guid FROM accounts WHERE id = (SELECT MIN(id) FROM accounts)`
      ).get();
      assert.equal(restoredOwner.owner_module_key, 'entry.lease');
      assert.equal(restoredOwner.owner_module_guid, restoredLeasesModule.moduleGuid);
      assert.notEqual(restoredOwner.owner_module_guid, sourceLeasesModule.moduleGuid);
      assert.notEqual(restored.system.erpGuid, source.erpGuid);
      assert.notEqual(restoredBooksModule.moduleGuid, sourceBooksModule.moduleGuid);
      assert.deepEqual(
        catalog.catalogDb.prepare(
          'SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
        ).get(source.erpGuid),
        sourceErpRegistration,
        'restore-as-new must leave the source ERP registry row unchanged',
      );
      assert.deepEqual(
        catalog.catalogDb.prepare(
          'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
        ).all(source.erpGuid),
        sourceModuleRegistrations,
        'restore-as-new must leave source module registry rows unchanged',
      );
      const restoredErpRegistration = catalog.catalogDb.prepare(
        'SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
      ).get(restored.system.erpGuid);
      assert.equal(restoredErpRegistration.lifecycle_state, 'ACTIVE');
      assert.equal(restoredErpRegistration.origin_system_id, restored.system.id);
      const restoredModuleRegistrations = catalog.catalogDb.prepare(
        'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
      ).all(restored.system.erpGuid);
      assert.equal(restoredModuleRegistrations.length, sourceModuleRegistrations.length);
      assert.deepEqual(
        restoredModuleRegistrations.map((row) => row.module_type),
        sourceModuleRegistrations.map((row) => row.module_type),
      );
      assert.ok(restoredModuleRegistrations.every((row) => row.lifecycle_state === 'ACTIVE'));
      assert.ok(restoredModuleRegistrations.every(
        (row) => !sourceModuleRegistrations.some((sourceRow) => sourceRow.module_guid === row.module_guid)
      ), 'restore-as-new must not import source/archive module GUIDs');
      assert.equal(
        catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
        erpRegistryCountBefore + 1,
        'restore-as-new must add one target ERP identity without importing archive registry rows',
      );
      assert.equal(
        catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
        moduleRegistryCountBefore + sourceModuleRegistrations.length,
        'restore-as-new must add only the target module identities',
      );
    } finally {
      restoredBooks.close();
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



test('restore-as-new rejects an incomplete module identity map before target publication', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-grant-unknown-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Unknown Grant Identity Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteManifest(backup.buffer, (manifest) => {
      manifest.identity.modules = manifest.identity.modules.filter(
        (module) => module.moduleType !== 'books'
      );
    });
    const beforeSystems = catalog.listSystems({ includeArchived: true });
    const beforeSystemIds = beforeSystems.map((system) => system.id);
    const beforeErpRegistryCount = catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_erp_identities'
    ).get().count;
    const beforeModuleRegistryCount = catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_module_identities'
    ).get().count;

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Unknown Grant Identity Rejected' },
        'admin'
      ),
      (error) => error.code === 'BACKUP_MODULE_IDENTITY_MAP_INVALID'
    );
    assert.deepEqual(
      catalog.listSystems({ includeArchived: true }).map((system) => system.id),
      beforeSystemIds,
      'incomplete identity map must not publish a Catalog system row',
    );
    assert.equal(catalog.getSystemBySlug('unknown-grant-identity-rejected'), null);
    assert.equal(
      catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
      beforeErpRegistryCount,
      'incomplete identity map must not publish an ERP identity row',
    );
    assert.equal(
      catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
      beforeModuleRegistryCount,
      'unknown ERP grant must not publish module identity rows',
    );
    assert.equal(
      fs.existsSync(path.join(dataDir, 'systems', 'unknown-grant-identity-rejected')),
      false,
      'unknown ERP grant must not publish a target system directory',
    );
    assert.equal(
      fs.existsSync(path.join(dataDir, 'erps')),
      true,
      'source ERP storage remains present',
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rejects an ERP user-module grant with a mismatched module GUID', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-grant-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Grant Identity Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteDatabaseEntry(backup.buffer, 'erp/erp.db', (db) => {
      db.prepare(
        `INSERT OR REPLACE INTO user_module_grants
          (user_id, module_type, module_guid, operational_role, is_module_admin)
         VALUES (1, 'books', ?, 'owner', 1)`
      ).run('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    });
    const beforeCount = catalog.listSystems({ includeArchived: true }).length;

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Grant Identity Rejected' },
        'admin'
      ),
      (error) => error.code === 'RESTORE_MODULE_IDENTITY_MISMATCH'
    );
    assert.equal(catalog.listSystems({ includeArchived: true }).length, beforeCount);
    assert.equal(catalog.getSystemBySlug('grant-identity-rejected'), null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rebinds ERP and module references in a satellite database', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-satellite-positive-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Satellite Identity Positive Source', provisionModulesNow: false }, 'admin');
    catalog.provisionErpModules(source.id, ['leases'], 'admin');
    const sourceLeasesModule = source.modules.find((module) => module.moduleType === 'leases');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteDatabaseEntry(backup.buffer, 'apps/leasing.db', (db) => {
      db.exec(`
        CREATE TABLE restore_identity_probe (
          id INTEGER PRIMARY KEY,
          erp_guid TEXT NOT NULL,
          module_guid TEXT NOT NULL,
          owner_module_guid TEXT NOT NULL
        )
      `);
      db.prepare(
        'INSERT INTO restore_identity_probe (erp_guid, module_guid, owner_module_guid) VALUES (?, ?, ?)'
      ).run(source.erpGuid, sourceLeasesModule.moduleGuid, sourceLeasesModule.moduleGuid);
    });
    const restored = catalog.restoreSystemFromZip(
      archive,
      { operation: 'restore_as_new', nameOverride: 'Satellite Identity Restored' },
      'admin'
    );
    const restoredLeasesModule = restored.system.modules.find((module) => module.moduleType === 'leases');
    const restoredPath = path.join(dataDir, restoredLeasesModule.dbFilename);
    assert.equal(fs.existsSync(restoredPath), true, 'restored satellite database must be published');
    const restoredDb = new DatabaseSync(restoredPath);
    try {
      const identity = restoredDb.prepare(
        'SELECT erp_guid, module_guid, owner_module_guid FROM restore_identity_probe WHERE id = 1'
      ).get();
      assert.equal(identity.erp_guid, restored.system.erpGuid);
      assert.equal(identity.module_guid, restoredLeasesModule.moduleGuid);
      assert.equal(identity.owner_module_guid, restoredLeasesModule.moduleGuid);
      assert.notEqual(identity.erp_guid, source.erpGuid);
      assert.notEqual(identity.module_guid, sourceLeasesModule.moduleGuid);
    } finally {
      restoredDb.close();
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rejects a satellite database module GUID that disagrees with the manifest', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-module-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Satellite Identity Source', provisionModulesNow: false }, 'admin');
    catalog.provisionErpModules(source.id, ['leases'], 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteDatabaseEntry(backup.buffer, 'apps/leasing.db', (db) => {
      db.exec(`
        CREATE TABLE restore_identity_probe (
          id INTEGER PRIMARY KEY,
          erp_guid TEXT NOT NULL,
          module_guid TEXT NOT NULL
        )
      `);
      db.prepare(
        'INSERT INTO restore_identity_probe (erp_guid, module_guid) VALUES (?, ?)'
      ).run(source.erpGuid, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    });
    const beforeCount = catalog.listSystems({ includeArchived: true }).length;

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Satellite Identity Rejected' },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_REFERENCE_MISMATCH'
    );
    assert.equal(catalog.listSystems({ includeArchived: true }).length, beforeCount);
    assert.equal(catalog.getSystemBySlug('satellite-identity-rejected'), null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rejects a mismatched Books ERP reference before target publication', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-books-erp-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Books ERP Mismatch Source', provisionModulesNow: false }, 'admin');
    const sourceBooksModule = source.modules.find((module) => module.moduleType === 'books');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);
    const archive = rewriteDatabaseEntry(backup.buffer, source.dbFilename, (db) => {
      createBooksIdentityProbe(db, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', sourceBooksModule.moduleGuid);
    });
    const beforeSystems = catalog.listSystems({ includeArchived: true }).map((system) => system.id);
    const beforeFiles = fs.readdirSync(catalog.systemsDir).sort();
    const beforeErpDirectories = fs.readdirSync(path.join(dataDir, 'erps')).sort();

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Books ERP Mismatch Rejected' },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_REFERENCE_MISMATCH'
    );
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id), beforeSystems);
    assert.equal(catalog.getSystemBySlug('books-erp-mismatch-rejected'), null);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeFiles);
    assert.deepEqual(
      fs.readdirSync(path.join(dataDir, 'erps')).sort(),
      beforeErpDirectories,
      'identity rejection must remove the reserved target ERP directory',
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rejects a Books owner GUID that disagrees with its owner module key', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-owner-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Books Owner Mismatch Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);
    const archive = rewriteDatabaseEntry(backup.buffer, source.dbFilename, (db) => {
      const ownerUpdate = db.prepare(
        `UPDATE accounts
         SET is_control_account = 1, owner_module_key = 'entry.lease',
             owner_module_guid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
         WHERE id = (SELECT MIN(id) FROM accounts)`
      ).run();
      assert.equal(ownerUpdate.changes, 1, 'Books fixture must contain an account for owner identity validation');
    });
    const beforeSystems = catalog.listSystems({ includeArchived: true }).map((system) => system.id);
    const beforeFiles = fs.readdirSync(catalog.systemsDir).sort();
    const beforeErpDirectories = fs.readdirSync(path.join(dataDir, 'erps')).sort();

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Books Owner Mismatch Rejected' },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_REFERENCE_MISMATCH'
    );
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id), beforeSystems);
    assert.equal(catalog.getSystemBySlug('books-owner-mismatch-rejected'), null);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeFiles);
    assert.deepEqual(
      fs.readdirSync(path.join(dataDir, 'erps')).sort(),
      beforeErpDirectories,
      'identity rejection must remove the reserved target ERP directory',
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-overwrite rejects mismatched Books identity references before target mutation', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-books-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const target = catalog.createSystem({ name: 'Books Identity Target', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteDatabaseEntry(backup.buffer, target.dbFilename, (db) => {
      createBooksIdentityProbe(
        db,
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        target.modules.find((module) => module.moduleType === 'books').moduleGuid
      );
    });
    const targetBooksPath = path.join(dataDir, 'systems', target.dbFilename);
    const originalTargetBytes = fs.readFileSync(targetBooksPath);

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_REFERENCE_MISMATCH'
    );
    assert.deepEqual(fs.readFileSync(targetBooksPath), originalTargetBytes);
    assert.equal(
      fs.readdirSync(catalog.systemsDir).some((name) => name.startsWith(`${target.dbFilename}.pre-restore-`)),
      false,
      'identity rejection must precede creation of the pre-restore backup'
    );
    assert.ok(catalog.getSystemById(target.id));
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('legacy v2 archives without an identity map are rejected before restore or overwrite mutation', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-v2-rejected-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Legacy V2 Source', provisionModulesNow: false }, 'admin');
    const target = catalog.createSystem({ name: 'Legacy V2 Overwrite Target', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const legacyV2Archive = createLegacyV2Archive(backup.buffer);
    installTestCatalogIdentityRegistry(catalog);

    const beforeCount = catalog.listSystems({ includeArchived: true }).length;
    assert.throws(
      () => catalog.restoreSystemFromZip(
        legacyV2Archive,
        { operation: 'restore_as_new', nameOverride: 'Legacy V2 Restore Rejected' },
        'admin'
      ),
      (error) => error.code === 'BACKUP_IDENTITY_MANIFEST_REQUIRED'
    );
    assert.equal(catalog.listSystems({ includeArchived: true }).length, beforeCount);
    assert.equal(catalog.getSystemBySlug('legacy-v2-restore-rejected'), null);

    const targetBooksPath = path.join(dataDir, 'systems', target.dbFilename);
    const originalTargetBytes = fs.readFileSync(targetBooksPath);
    assert.throws(
      () => catalog.restoreSystemFromZip(
        legacyV2Archive,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error.code === 'BACKUP_IDENTITY_MANIFEST_REQUIRED'
    );
    assert.deepEqual(fs.readFileSync(targetBooksPath), originalTargetBytes);
    assert.equal(catalog.getSystemById(target.id)?.erpGuid, target.erpGuid);
    assert.equal(
      fs.readdirSync(catalog.systemsDir).some((name) => name.startsWith(target.dbFilename + '.pre-restore-')),
      false,
      'legacy v2 rejection must precede creation of the pre-restore backup'
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('restore-overwrite rejects a mismatched source module identity map before target mutation', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-module-map-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const target = catalog.createSystem({ name: 'Module Map Target', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteManifest(backup.buffer, (manifest) => {
      manifest.identity.modules[0].sourceModuleGuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    });
    const targetBooksPath = path.join(dataDir, 'systems', target.dbFilename);
    const targetErpPath = path.join(dataDir, target.erpDbFilename);
    const beforeBooks = fs.readFileSync(targetBooksPath);
    const beforeErp = fs.readFileSync(targetErpPath);

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_MISMATCH'
    );
    assert.deepEqual(fs.readFileSync(targetBooksPath), beforeBooks);
    assert.deepEqual(fs.readFileSync(targetErpPath), beforeErp);
    assert.equal(catalog.getSystemById(target.id)?.erpGuid, target.erpGuid);
    assert.equal(
      fs.readdirSync(catalog.systemsDir).some((name) => name.startsWith(target.dbFilename + '.pre-restore-')),
      false,
      'module identity mismatch must be rejected before a pre-restore snapshot is created'
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-overwrite rejects an archived target before changing target files', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-archived-target-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const target = catalog.createSystem({ name: 'Archived Restore Target', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);
    catalog.catalogDb.prepare('UPDATE systems SET is_archived = 1 WHERE id = ?').run(target.id);

    const targetBooksPath = path.join(dataDir, 'systems', target.dbFilename);
    const beforeBooks = fs.readFileSync(targetBooksPath);
    assert.throws(
      () => catalog.restoreSystemFromZip(
        backup.buffer,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error.code === 'RESTORE_TARGET_NOT_ACTIVE'
    );
    assert.deepEqual(fs.readFileSync(targetBooksPath), beforeBooks);
    assert.equal(
      fs.readdirSync(catalog.systemsDir).some((name) => name.startsWith(target.dbFilename + '.pre-restore-')),
      false
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('an archive from a tombstoned identity can only restore as a new identity', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-tombstoned-source-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Tombstoned Archive Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const sourceModuleGuids = new Map(source.modules.map((module) => [module.moduleType, module.moduleGuid]));
    const tombstonedAt = new Date().toISOString();

    // Model the completed one-way deletion transition: operational rows are
    // retired first, then permanent identity records become TOMBSTONED.
    catalog.catalogDb.exec('BEGIN IMMEDIATE');
    try {
      catalog.catalogDb.prepare('DELETE FROM erp_modules WHERE erp_guid = ?').run(source.erpGuid);
      catalog.catalogDb.prepare('DELETE FROM systems WHERE id = ? AND erp_guid = ?').run(source.id, source.erpGuid);
      catalog.catalogDb.prepare(
        "UPDATE catalog_module_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = ? WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
      ).run(tombstonedAt, source.erpGuid);
      catalog.catalogDb.prepare(
        "UPDATE catalog_erp_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = ? WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
      ).run(tombstonedAt, source.erpGuid);
      catalog.catalogDb.exec('COMMIT');
    } catch (error) {
      if (catalog.catalogDb.isTransaction) catalog.catalogDb.exec('ROLLBACK');
      throw error;
    }

    assert.equal(catalog.getSystemById(source.id), null);
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid).lifecycle_state,
      'TOMBSTONED'
    );
    assert.throws(
      () => catalog.restoreSystemFromZip(
        backup.buffer,
        { operation: 'overwrite_same_tenant', overwriteSystemId: source.id },
        'admin'
      ),
      (error) => error.status === 404
    );

    const restored = catalog.restoreSystemFromZip(
      backup.buffer,
      { operation: 'restore_as_new', nameOverride: 'Fresh Identity After Tombstone' },
      'admin'
    );
    assert.notEqual(restored.system.erpGuid, source.erpGuid);
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid).lifecycle_state,
      'TOMBSTONED'
    );
    const restoredModuleGuids = new Map(restored.system.modules.map((module) => [module.moduleType, module.moduleGuid]));
    for (const [moduleType, sourceModuleGuid] of sourceModuleGuids) {
      assert.notEqual(restoredModuleGuids.get(moduleType), sourceModuleGuid, `restore-as-new must allocate a fresh ${moduleType} identity`);
      assert.equal(
        catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_module_identities WHERE module_guid = ?').get(sourceModuleGuid).lifecycle_state,
        'TOMBSTONED'
      );
    }
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(restored.system.erpGuid).lifecycle_state,
      'ACTIVE'
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('restore requires an explicit operation with a compatible target binding', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-operation-binding-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Explicit Operation Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const beforeCount = catalog.listSystems({ includeArchived: true }).length;

    const invalidRequests = [
      {},
      { operation: 'restore_as_new', overwriteSystemId: source.id },
      { operation: 'overwrite_same_tenant' },
      { operation: 'unknown_operation' },
    ];
    for (const request of invalidRequests) {
      assert.throws(
        () => catalog.restoreSystemFromZip(backup.buffer, request, 'admin'),
        (error) => error.code === 'RESTORE_OPERATION_INVALID',
        `request ${JSON.stringify(request)} must fail closed`
      );
    }
    assert.equal(catalog.listSystems({ includeArchived: true }).length, beforeCount);
    assert.ok(catalog.getSystemById(source.id), 'source Catalog system must remain unchanged');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('restore-as-new rejects unknown, duplicate and incompatible module manifest states before target reservation', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-module-state-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Restore Module State Source', provisionModulesNow: false }, 'admin');
    const satellitePath = path.join(dataDir, 'apps', 'leasing', `${source.slug}.db`);
    fs.mkdirSync(path.dirname(satellitePath), { recursive: true });
    const satellite = new DatabaseSync(satellitePath);
    satellite.exec('CREATE TABLE restore_module_state_probe (value TEXT NOT NULL)');
    satellite.prepare('INSERT INTO restore_module_state_probe (value) VALUES (?)').run('LEASES_PAYLOAD_SENTINEL');
    satellite.close();
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const cases = [
      {
        label: 'unknown enabled module',
        code: 'RESTORE_MODULE_STATE_INVALID',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.system.enabledModules.push('ghost-module');
        }),
      },
      {
        label: 'duplicate enabled module',
        code: 'RESTORE_MODULE_STATE_INVALID',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.system.enabledModules.push(manifest.system.enabledModules[0]);
        }),
      },
      {
        label: 'missing satellite payload declaration',
        code: 'RESTORE_MODULE_PAYLOAD_INVALID',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.includedAppDbs = [];
        }),
      },
      {
        label: 'unknown satellite payload declaration',
        code: 'RESTORE_MODULE_PAYLOAD_INVALID',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.includedAppDbs.push('ghost-module');
        }),
      },
      {
        label: 'missing satellite schema metadata',
        code: 'RESTORE_MODULE_SCHEMA_UNSUPPORTED',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          delete manifest.databases.leases;
        }),
      },
      {
        label: 'newer unsupported satellite schema',
        code: 'RESTORE_MODULE_SCHEMA_UNSUPPORTED',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.databases.leases.schemaVersion = 999999;
        }),
      },
    ];
    const unknownPayloadEntries = [...parseZipBuffer(backup.buffer).entries()];
    unknownPayloadEntries.push(['apps/ghost-module.db', Buffer.from('unknown payload')]);
    cases.push({
      label: 'unknown satellite database payload',
      code: 'RESTORE_MODULE_PAYLOAD_INVALID',
      archive: createZipBuffer(unknownPayloadEntries.map(([name, data]) => ({ name, data }))),
    });

    const snapshot = () => ({
      systems: catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(),
      erpIdentities: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
      moduleIdentities: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
      generations: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_path_generations').get().count,
      systemFiles: fs.readdirSync(catalog.systemsDir).sort(),
      erpDirectories: fs.readdirSync(path.join(dataDir, 'erps')).sort(),
    });
    const before = snapshot();
    for (const [index, entry] of cases.entries()) {
      assert.throws(
        () => catalog.restoreSystemFromZip(
          entry.archive,
          { operation: 'restore_as_new', nameOverride: `Rejected Module State ${index}` },
          'admin'
        ),
        (error) => error?.code === entry.code,
        entry.label
      );
      assert.deepEqual(snapshot(), before, `${entry.label}: rejection must precede target reservation/publication`);
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new retains a disabled module payload without enabling the module', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-disabled-module-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Disabled Restore Module Source', provisionModulesNow: false }, 'admin');
    const satellitePath = path.join(dataDir, 'apps', 'leasing', `${source.slug}.db`);
    fs.mkdirSync(path.dirname(satellitePath), { recursive: true });
    const satellite = new DatabaseSync(satellitePath);
    satellite.exec('CREATE TABLE restore_disabled_module_probe (value TEXT NOT NULL)');
    satellite.prepare('INSERT INTO restore_disabled_module_probe (value) VALUES (?)').run('DISABLED_LEASES_SENTINEL');
    satellite.close();
    catalog.catalogDb.prepare('UPDATE systems SET enabled_modules_json = ? WHERE id = ?')
      .run(JSON.stringify(['loans', 'stock', 'payroll']), source.id);
    catalog.catalogDb.prepare("UPDATE erp_modules SET status = 'disabled' WHERE erp_guid = ? AND module_type = 'leases'")
      .run(source.erpGuid);
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const restored = catalog.restoreSystemFromZip(
      backup.buffer,
      { operation: 'restore_as_new', nameOverride: 'Disabled Module Restored' },
      'admin'
    );
    assert.equal(restored.system.enabledModules.includes('leases'), false);
    const restoredLeases = restored.system.modules.find((module) => module.moduleType === 'leases');
    assert.equal(restoredLeases.status, 'disabled');
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_module_identities WHERE module_guid = ?')
        .get(restoredLeases.moduleGuid).lifecycle_state,
      'ACTIVE'
    );
    const restoredSatellitePath = path.join(dataDir, restoredLeases.dbFilename);
    const restoredSatellite = new DatabaseSync(restoredSatellitePath);
    try {
      assert.equal(
        restoredSatellite.prepare('SELECT value FROM restore_disabled_module_probe').get().value,
        'DISABLED_LEASES_SENTINEL',
        'a disabled but present satellite payload is retained as data without changing enablement'
      );
    } finally {
      restoredSatellite.close();
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('restore-as-new rolls back published target and tombstones its fresh identities after late failure', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-rollback-late-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Restore Rollback Source', provisionModulesNow: false }, 'admin');
    const unrelated = catalog.createSystem({ name: 'Unrelated Restore Rollback Tenant', provisionModulesNow: false }, 'admin');
    const unrelatedBefore = captureUnrelatedTenantState(catalog, dataDir, unrelated);
    installTestCatalogIdentityRegistry(catalog);
    const sourceAttachments = path.join(dataDir, 'systems', source.attachmentsDirname);
    fs.mkdirSync(sourceAttachments, { recursive: true });
    fs.writeFileSync(path.join(sourceAttachments, 'restore-rollback-attachment.bin'), 'SOURCE_ATTACHMENT');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const sourceBooksPath = path.join(dataDir, 'systems', source.dbFilename);
    const sourceBooksBefore = fs.readFileSync(sourceBooksPath);
    const sourceErpIdentityBefore = { ...catalog.catalogDb.prepare(
      'SELECT * FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(source.erpGuid) };
    const sourceModuleIdentitiesBefore = catalog.catalogDb.prepare(
      'SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
    ).all(source.erpGuid).map((row) => ({ ...row }));
    const beforeSystemIds = catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort();
    const beforeSystemFiles = fs.readdirSync(catalog.systemsDir).sort();
    const beforeErpDirectories = fs.readdirSync(path.join(dataDir, 'erps')).sort();
    catalog.catalogDb.exec(`
      CREATE TRIGGER test_inject_restore_activation_failure
      BEFORE UPDATE OF lifecycle_state ON catalog_path_generations
      WHEN NEW.lifecycle_state = 'active'
      BEGIN
        SELECT RAISE(ABORT, 'INJECTED_RESTORE_ACTIVATION_FAILURE');
      END;
    `);
    assert.throws(
      () => catalog.restoreSystemFromZip(
        backup.buffer,
        { operation: 'restore_as_new', nameOverride: 'Restore Rollback Target' },
        'admin'
      ),
      /INJECTED_RESTORE_ACTIVATION_FAILURE/
    );
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(), beforeSystemIds);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeSystemFiles);
    assert.deepEqual(fs.readdirSync(path.join(dataDir, 'erps')).sort(), beforeErpDirectories);
    
    assert.deepEqual(
      { ...catalog.catalogDb.prepare('SELECT * FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid) },
      sourceErpIdentityBefore
    );
    assert.deepEqual(
      catalog.catalogDb.prepare('SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type')
        .all(source.erpGuid).map((row) => ({ ...row })),
      sourceModuleIdentitiesBefore
    );
    const failedIdentity = catalog.catalogDb.prepare(
      "SELECT erp_guid, lifecycle_state FROM catalog_erp_identities WHERE lifecycle_state = 'TOMBSTONED' ORDER BY rowid DESC LIMIT 1"
    ).get();
    assert.equal(failedIdentity?.lifecycle_state, 'TOMBSTONED');
    assertUnrelatedTenantUnchanged(catalog, dataDir, unrelated, unrelatedBefore);
    assert.equal(
      catalog.catalogDb.prepare(
        "SELECT COUNT(*) AS count FROM catalog_module_identities WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
      ).get(failedIdentity.erp_guid).count,
      0
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new preserves unowned attachment content and requires manual repair after unsafe rollback', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-rollback-unowned-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Restore Unowned Source', provisionModulesNow: false }, 'admin');
    const unrelated = catalog.createSystem({ name: 'Unrelated Restore Unowned Tenant', provisionModulesNow: false }, 'admin');
    const unrelatedBefore = captureUnrelatedTenantState(catalog, dataDir, unrelated);
    installTestCatalogIdentityRegistry(catalog);
    const sourceAttachments = path.join(dataDir, 'systems', source.attachmentsDirname);
    fs.mkdirSync(sourceAttachments, { recursive: true });
    fs.writeFileSync(path.join(sourceAttachments, 'restore-unowned-attachment.bin'), 'SOURCE_ATTACHMENT');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const sourceBooksPath = path.join(dataDir, 'systems', source.dbFilename);
    const sourceBooksBefore = fs.readFileSync(sourceBooksPath);
    const beforeSystemIds = catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort();
    const originalWrite = fs.writeFileSync;
    let injected = false;
    let unownedPath = '';
    fs.writeFileSync = function (targetPath, data, options) {
      if (!injected && String(targetPath).endsWith('restore-unowned-attachment.bin')) {
        injected = true;
        unownedPath = path.join(path.dirname(targetPath), 'unowned-after-preflight.txt');
        originalWrite.call(this, unownedPath, 'DO_NOT_DELETE');
        throw new Error('INJECTED_RESTORE_ATTACHMENT_PUBLICATION_FAILURE');
      }
      return originalWrite.call(this, targetPath, data, options);
    };
    try {
      assert.throws(
        () => catalog.restoreSystemFromZip(
          backup.buffer,
          { operation: 'restore_as_new', nameOverride: 'Restore Unowned Target' },
          'admin'
        ),
        /INJECTED_RESTORE_ATTACHMENT_PUBLICATION_FAILURE/
      );
    } finally {
      fs.writeFileSync = originalWrite;
    }
    assert.equal(injected, true);
    assert.equal(fs.readFileSync(unownedPath, 'utf8'), 'DO_NOT_DELETE');
    import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createZipBuffer, parseZipBuffer } from '../../../src/models/catalog/catalog.js';
import {
  createTestCatalog,
  installTestCatalogIdentityRegistry,
} from '../../helpers/catalog-identity.js';

function rewriteDatabaseEntry(archiveBuffer, entryName, mutate) {
  const entries = [...parseZipBuffer(archiveBuffer).entries()];
  const entry = entries.find(([name]) => name === entryName);
  assert.ok(entry, `backup must contain ${entryName}`);
  const manifestEntry = entries.find(([name]) => name === 'manifest.json');
  assert.ok(manifestEntry, 'backup must contain manifest.json');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-identity-fixture-'));
  const databasePath = path.join(tempDir, 'payload.db');
  let db = null;
  try {
    fs.writeFileSync(databasePath, entry[1]);
    db = new DatabaseSync(databasePath);
    mutate(db);
    db.close();
    db = null;

    const rewrittenBytes = fs.readFileSync(databasePath);
    entry[1] = rewrittenBytes;
    const manifest = JSON.parse(manifestEntry[1].toString('utf8'));
    const integrity = manifest.integrity.entries.find((item) => item.name === entryName);
    assert.ok(integrity, `integrity manifest must cover ${entryName}`);
    integrity.byteLength = rewrittenBytes.length;
    integrity.sha256 = crypto.createHash('sha256').update(rewrittenBytes).digest('hex');
    manifestEntry[1] = Buffer.from(JSON.stringify(manifest), 'utf8');

    return createZipBuffer(entries.map(([name, data]) => ({ name, data })));
  } finally {
    try { db?.close(); } catch {}
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}


function createLegacyV2Archive(archiveBuffer) {
  const entries = [...parseZipBuffer(archiveBuffer).entries()];
  const manifestEntry = entries.find(([name]) => name === 'manifest.json');
  assert.ok(manifestEntry, 'backup must contain manifest.json');
  const manifest = JSON.parse(manifestEntry[1].toString('utf8'));
  manifest.format = 'entry-system-backup-v2';
  manifest.archiveFormatVersion = 2;
  delete manifest.identityOperation;
  delete manifest.identitySnapshotVersion;
  delete manifest.identity;
  delete manifest.integrity;
  manifestEntry[1] = Buffer.from(JSON.stringify(manifest), 'utf8');
  return createZipBuffer(entries.map(([name, data]) => ({ name, data })));
}

function rewriteManifest(archiveBuffer, mutate) {
  const entries = [...parseZipBuffer(archiveBuffer).entries()];
  const manifestEntry = entries.find(([name]) => name === 'manifest.json');
  assert.ok(manifestEntry, 'backup must contain manifest.json');
  const manifest = JSON.parse(manifestEntry[1].toString('utf8'));
  mutate(manifest);
  manifestEntry[1] = Buffer.from(JSON.stringify(manifest), 'utf8');
  return createZipBuffer(entries.map(([name, data]) => ({ name, data })));
}

function captureUnrelatedTenantState(catalog, dataDir, system) {
  const booksPath = path.join(dataDir, 'systems', system.dbFilename);
  const attachmentsDir = path.join(dataDir, 'systems', system.attachmentsDirname);
  fs.mkdirSync(attachmentsDir, { recursive: true });
  const sentinelPath = path.join(attachmentsDir, 'rollback-unrelated-sentinel.bin');
  fs.writeFileSync(sentinelPath, 'UNRELATED_TENANT_MUST_REMAIN_UNCHANGED');
  return {
    booksBytes: fs.readFileSync(booksPath),
    attachmentBytes: fs.readFileSync(sentinelPath),
    erpIdentity: { ...catalog.catalogDb.prepare(
      'SELECT * FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(system.erpGuid) },
    moduleIdentities: catalog.catalogDb.prepare(
      'SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
    ).all(system.erpGuid).map((row) => ({ ...row })),
  };
}

function assertUnrelatedTenantUnchanged(catalog, dataDir, system, before) {
  assert.deepEqual(fs.readFileSync(path.join(dataDir, 'systems', system.dbFilename)), before.booksBytes);
  assert.deepEqual(
    fs.readFileSync(path.join(dataDir, 'systems', system.attachmentsDirname, 'rollback-unrelated-sentinel.bin')),
    before.attachmentBytes,
  );
  assert.deepEqual(
    { ...catalog.catalogDb.prepare('SELECT * FROM catalog_erp_identities WHERE erp_guid = ?').get(system.erpGuid) },
    before.erpIdentity,
  );
  assert.deepEqual(
    catalog.catalogDb.prepare('SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type')
      .all(system.erpGuid).map((row) => ({ ...row })),
    before.moduleIdentities,
  );
}

function createBooksIdentityProbe(db, erpGuid, moduleGuid) {
  db.exec(`
    CREATE TABLE restore_identity_probe (
      id INTEGER PRIMARY KEY,
      erp_guid TEXT NOT NULL,
      module_guid TEXT NOT NULL,
      owner_module_guid TEXT NOT NULL
    )
  `);
  db.prepare(
    'INSERT INTO restore_identity_probe (erp_guid, module_guid, owner_module_guid) VALUES (?, ?, ?)'
  ).run(erpGuid, moduleGuid, moduleGuid);
}

test('restore-as-new verifies and rebinds Books ERP and owner-module identity references', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-books-identity-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Books Identity Source', provisionModulesNow: false }, 'admin');
    const sourceBooksModule = source.modules.find((module) => module.moduleType === 'books');
    const sourceLeasesModule = source.modules.find((module) => module.moduleType === 'leases');
    assert.ok(sourceBooksModule?.moduleGuid);
    assert.ok(sourceLeasesModule?.moduleGuid);
    const sourceErpRegistration = catalog.catalogDb.prepare(
      'SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(source.erpGuid);
    const sourceModuleRegistrations = catalog.catalogDb.prepare(
      'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
    ).all(source.erpGuid);
    const erpRegistryCountBefore = catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_erp_identities'
    ).get().count;
    const moduleRegistryCountBefore = catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_module_identities'
    ).get().count;
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archiveWithBooksProbe = rewriteDatabaseEntry(backup.buffer, source.dbFilename, (db) => {
      createBooksIdentityProbe(db, source.erpGuid, sourceBooksModule.moduleGuid);
      const ownerUpdate = db.prepare(
        `UPDATE accounts
         SET is_control_account = 1, owner_module_key = 'entry.lease', owner_module_guid = ?
         WHERE id = (SELECT MIN(id) FROM accounts)`
      ).run(sourceLeasesModule.moduleGuid);
      assert.equal(ownerUpdate.changes, 1, 'Books fixture must contain an account for cross-module owner identity');
    });
    const archive = rewriteDatabaseEntry(archiveWithBooksProbe, 'erp/erp.db', (db) => {
      db.prepare(
        `INSERT OR REPLACE INTO user_module_grants
          (user_id, module_type, module_guid, operational_role, is_module_admin)
         VALUES (1, 'books', ?, 'owner', 1)`
      ).run(sourceBooksModule.moduleGuid);
    });
    const restored = catalog.restoreSystemFromZip(
      archive,
      { operation: 'restore_as_new', nameOverride: 'Books Identity Restored' },
      'admin'
    );

    const restoredBooksPath = path.join(dataDir, 'systems', restored.system.dbFilename);
    const restoredBooks = new DatabaseSync(restoredBooksPath);
    try {
      const identity = restoredBooks.prepare(
        'SELECT erp_guid, module_guid, owner_module_guid FROM restore_identity_probe WHERE id = 1'
      ).get();
      const restoredBooksModule = restored.system.modules.find((module) => module.moduleType === 'books');
      const restoredErpPath = path.join(dataDir, 'erps', restored.system.erpGuid, 'erp.db');
      assert.equal(fs.existsSync(restoredErpPath), true, 'restore-as-new must publish the verified ERP database');
      const restoredErp = new DatabaseSync(restoredErpPath);
      try {
        const metadata = restoredErp.prepare(
          'SELECT erp_guid FROM erp_metadata WHERE id = 1'
        ).get();
        assert.equal(metadata.erp_guid, restored.system.erpGuid);
        const grantRows = restoredErp.prepare(
          'SELECT DISTINCT module_type, module_guid FROM user_module_grants ORDER BY module_type'
        ).all();
        const targetModuleGuidByType = new Map(
          restored.system.modules.map((module) => [module.moduleType, module.moduleGuid])
        );
        assert.ok(grantRows.length > 0, 'restored ERP must retain its module grants');
        assert.ok(grantRows.every((row) =>
          targetModuleGuidByType.has(row.module_type) &&
          row.module_guid === targetModuleGuidByType.get(row.module_type)
        ), 'every restored ERP grant must use its allocated target module GUID');
      } finally {
        restoredErp.close();
      }
      assert.equal(identity.erp_guid, restored.system.erpGuid);
      assert.equal(identity.module_guid, restoredBooksModule.moduleGuid);
      assert.equal(identity.owner_module_guid, restoredBooksModule.moduleGuid);
      const restoredLeasesModule = restored.system.modules.find((module) => module.moduleType === 'leases');
      const restoredOwner = restoredBooks.prepare(
        `SELECT owner_module_key, owner_module_guid FROM accounts WHERE id = (SELECT MIN(id) FROM accounts)`
      ).get();
      assert.equal(restoredOwner.owner_module_key, 'entry.lease');
      assert.equal(restoredOwner.owner_module_guid, restoredLeasesModule.moduleGuid);
      assert.notEqual(restoredOwner.owner_module_guid, sourceLeasesModule.moduleGuid);
      assert.notEqual(restored.system.erpGuid, source.erpGuid);
      assert.notEqual(restoredBooksModule.moduleGuid, sourceBooksModule.moduleGuid);
      assert.deepEqual(
        catalog.catalogDb.prepare(
          'SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
        ).get(source.erpGuid),
        sourceErpRegistration,
        'restore-as-new must leave the source ERP registry row unchanged',
      );
      assert.deepEqual(
        catalog.catalogDb.prepare(
          'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
        ).all(source.erpGuid),
        sourceModuleRegistrations,
        'restore-as-new must leave source module registry rows unchanged',
      );
      const restoredErpRegistration = catalog.catalogDb.prepare(
        'SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
      ).get(restored.system.erpGuid);
      assert.equal(restoredErpRegistration.lifecycle_state, 'ACTIVE');
      assert.equal(restoredErpRegistration.origin_system_id, restored.system.id);
      const restoredModuleRegistrations = catalog.catalogDb.prepare(
        'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
      ).all(restored.system.erpGuid);
      assert.equal(restoredModuleRegistrations.length, sourceModuleRegistrations.length);
      assert.deepEqual(
        restoredModuleRegistrations.map((row) => row.module_type),
        sourceModuleRegistrations.map((row) => row.module_type),
      );
      assert.ok(restoredModuleRegistrations.every((row) => row.lifecycle_state === 'ACTIVE'));
      assert.ok(restoredModuleRegistrations.every(
        (row) => !sourceModuleRegistrations.some((sourceRow) => sourceRow.module_guid === row.module_guid)
      ), 'restore-as-new must not import source/archive module GUIDs');
      assert.equal(
        catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
        erpRegistryCountBefore + 1,
        'restore-as-new must add one target ERP identity without importing archive registry rows',
      );
      assert.equal(
        catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
        moduleRegistryCountBefore + sourceModuleRegistrations.length,
        'restore-as-new must add only the target module identities',
      );
    } finally {
      restoredBooks.close();
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



test('restore-as-new rejects an incomplete module identity map before target publication', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-grant-unknown-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Unknown Grant Identity Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteManifest(backup.buffer, (manifest) => {
      manifest.identity.modules = manifest.identity.modules.filter(
        (module) => module.moduleType !== 'books'
      );
    });
    const beforeSystems = catalog.listSystems({ includeArchived: true });
    const beforeSystemIds = beforeSystems.map((system) => system.id);
    const beforeErpRegistryCount = catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_erp_identities'
    ).get().count;
    const beforeModuleRegistryCount = catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_module_identities'
    ).get().count;

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Unknown Grant Identity Rejected' },
        'admin'
      ),
      (error) => error.code === 'BACKUP_MODULE_IDENTITY_MAP_INVALID'
    );
    assert.deepEqual(
      catalog.listSystems({ includeArchived: true }).map((system) => system.id),
      beforeSystemIds,
      'incomplete identity map must not publish a Catalog system row',
    );
    assert.equal(catalog.getSystemBySlug('unknown-grant-identity-rejected'), null);
    assert.equal(
      catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
      beforeErpRegistryCount,
      'incomplete identity map must not publish an ERP identity row',
    );
    assert.equal(
      catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
      beforeModuleRegistryCount,
      'unknown ERP grant must not publish module identity rows',
    );
    assert.equal(
      fs.existsSync(path.join(dataDir, 'systems', 'unknown-grant-identity-rejected')),
      false,
      'unknown ERP grant must not publish a target system directory',
    );
    assert.equal(
      fs.existsSync(path.join(dataDir, 'erps')),
      true,
      'source ERP storage remains present',
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rejects an ERP user-module grant with a mismatched module GUID', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-grant-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Grant Identity Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteDatabaseEntry(backup.buffer, 'erp/erp.db', (db) => {
      db.prepare(
        `INSERT OR REPLACE INTO user_module_grants
          (user_id, module_type, module_guid, operational_role, is_module_admin)
         VALUES (1, 'books', ?, 'owner', 1)`
      ).run('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    });
    const beforeCount = catalog.listSystems({ includeArchived: true }).length;

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Grant Identity Rejected' },
        'admin'
      ),
      (error) => error.code === 'RESTORE_MODULE_IDENTITY_MISMATCH'
    );
    assert.equal(catalog.listSystems({ includeArchived: true }).length, beforeCount);
    assert.equal(catalog.getSystemBySlug('grant-identity-rejected'), null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rebinds ERP and module references in a satellite database', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-satellite-positive-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Satellite Identity Positive Source', provisionModulesNow: false }, 'admin');
    catalog.provisionErpModules(source.id, ['leases'], 'admin');
    const sourceLeasesModule = source.modules.find((module) => module.moduleType === 'leases');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteDatabaseEntry(backup.buffer, 'apps/leasing.db', (db) => {
      db.exec(`
        CREATE TABLE restore_identity_probe (
          id INTEGER PRIMARY KEY,
          erp_guid TEXT NOT NULL,
          module_guid TEXT NOT NULL,
          owner_module_guid TEXT NOT NULL
        )
      `);
      db.prepare(
        'INSERT INTO restore_identity_probe (erp_guid, module_guid, owner_module_guid) VALUES (?, ?, ?)'
      ).run(source.erpGuid, sourceLeasesModule.moduleGuid, sourceLeasesModule.moduleGuid);
    });
    const restored = catalog.restoreSystemFromZip(
      archive,
      { operation: 'restore_as_new', nameOverride: 'Satellite Identity Restored' },
      'admin'
    );
    const restoredLeasesModule = restored.system.modules.find((module) => module.moduleType === 'leases');
    const restoredPath = path.join(dataDir, restoredLeasesModule.dbFilename);
    assert.equal(fs.existsSync(restoredPath), true, 'restored satellite database must be published');
    const restoredDb = new DatabaseSync(restoredPath);
    try {
      const identity = restoredDb.prepare(
        'SELECT erp_guid, module_guid, owner_module_guid FROM restore_identity_probe WHERE id = 1'
      ).get();
      assert.equal(identity.erp_guid, restored.system.erpGuid);
      assert.equal(identity.module_guid, restoredLeasesModule.moduleGuid);
      assert.equal(identity.owner_module_guid, restoredLeasesModule.moduleGuid);
      assert.notEqual(identity.erp_guid, source.erpGuid);
      assert.notEqual(identity.module_guid, sourceLeasesModule.moduleGuid);
    } finally {
      restoredDb.close();
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rejects a satellite database module GUID that disagrees with the manifest', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-module-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Satellite Identity Source', provisionModulesNow: false }, 'admin');
    catalog.provisionErpModules(source.id, ['leases'], 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteDatabaseEntry(backup.buffer, 'apps/leasing.db', (db) => {
      db.exec(`
        CREATE TABLE restore_identity_probe (
          id INTEGER PRIMARY KEY,
          erp_guid TEXT NOT NULL,
          module_guid TEXT NOT NULL
        )
      `);
      db.prepare(
        'INSERT INTO restore_identity_probe (erp_guid, module_guid) VALUES (?, ?)'
      ).run(source.erpGuid, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    });
    const beforeCount = catalog.listSystems({ includeArchived: true }).length;

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Satellite Identity Rejected' },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_REFERENCE_MISMATCH'
    );
    assert.equal(catalog.listSystems({ includeArchived: true }).length, beforeCount);
    assert.equal(catalog.getSystemBySlug('satellite-identity-rejected'), null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rejects a mismatched Books ERP reference before target publication', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-books-erp-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Books ERP Mismatch Source', provisionModulesNow: false }, 'admin');
    const sourceBooksModule = source.modules.find((module) => module.moduleType === 'books');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);
    const archive = rewriteDatabaseEntry(backup.buffer, source.dbFilename, (db) => {
      createBooksIdentityProbe(db, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', sourceBooksModule.moduleGuid);
    });
    const beforeSystems = catalog.listSystems({ includeArchived: true }).map((system) => system.id);
    const beforeFiles = fs.readdirSync(catalog.systemsDir).sort();
    const beforeErpDirectories = fs.readdirSync(path.join(dataDir, 'erps')).sort();

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Books ERP Mismatch Rejected' },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_REFERENCE_MISMATCH'
    );
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id), beforeSystems);
    assert.equal(catalog.getSystemBySlug('books-erp-mismatch-rejected'), null);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeFiles);
    assert.deepEqual(
      fs.readdirSync(path.join(dataDir, 'erps')).sort(),
      beforeErpDirectories,
      'identity rejection must remove the reserved target ERP directory',
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rejects a Books owner GUID that disagrees with its owner module key', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-owner-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Books Owner Mismatch Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);
    const archive = rewriteDatabaseEntry(backup.buffer, source.dbFilename, (db) => {
      const ownerUpdate = db.prepare(
        `UPDATE accounts
         SET is_control_account = 1, owner_module_key = 'entry.lease',
             owner_module_guid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
         WHERE id = (SELECT MIN(id) FROM accounts)`
      ).run();
      assert.equal(ownerUpdate.changes, 1, 'Books fixture must contain an account for owner identity validation');
    });
    const beforeSystems = catalog.listSystems({ includeArchived: true }).map((system) => system.id);
    const beforeFiles = fs.readdirSync(catalog.systemsDir).sort();
    const beforeErpDirectories = fs.readdirSync(path.join(dataDir, 'erps')).sort();

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Books Owner Mismatch Rejected' },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_REFERENCE_MISMATCH'
    );
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id), beforeSystems);
    assert.equal(catalog.getSystemBySlug('books-owner-mismatch-rejected'), null);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeFiles);
    assert.deepEqual(
      fs.readdirSync(path.join(dataDir, 'erps')).sort(),
      beforeErpDirectories,
      'identity rejection must remove the reserved target ERP directory',
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-overwrite rejects mismatched Books identity references before target mutation', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-books-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const target = catalog.createSystem({ name: 'Books Identity Target', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteDatabaseEntry(backup.buffer, target.dbFilename, (db) => {
      createBooksIdentityProbe(
        db,
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        target.modules.find((module) => module.moduleType === 'books').moduleGuid
      );
    });
    const targetBooksPath = path.join(dataDir, 'systems', target.dbFilename);
    const originalTargetBytes = fs.readFileSync(targetBooksPath);

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_REFERENCE_MISMATCH'
    );
    assert.deepEqual(fs.readFileSync(targetBooksPath), originalTargetBytes);
    assert.equal(
      fs.readdirSync(catalog.systemsDir).some((name) => name.startsWith(`${target.dbFilename}.pre-restore-`)),
      false,
      'identity rejection must precede creation of the pre-restore backup'
    );
    assert.ok(catalog.getSystemById(target.id));
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('legacy v2 archives without an identity map are rejected before restore or overwrite mutation', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-v2-rejected-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Legacy V2 Source', provisionModulesNow: false }, 'admin');
    const target = catalog.createSystem({ name: 'Legacy V2 Overwrite Target', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const legacyV2Archive = createLegacyV2Archive(backup.buffer);
    installTestCatalogIdentityRegistry(catalog);

    const beforeCount = catalog.listSystems({ includeArchived: true }).length;
    assert.throws(
      () => catalog.restoreSystemFromZip(
        legacyV2Archive,
        { operation: 'restore_as_new', nameOverride: 'Legacy V2 Restore Rejected' },
        'admin'
      ),
      (error) => error.code === 'BACKUP_IDENTITY_MANIFEST_REQUIRED'
    );
    assert.equal(catalog.listSystems({ includeArchived: true }).length, beforeCount);
    assert.equal(catalog.getSystemBySlug('legacy-v2-restore-rejected'), null);

    const targetBooksPath = path.join(dataDir, 'systems', target.dbFilename);
    const originalTargetBytes = fs.readFileSync(targetBooksPath);
    assert.throws(
      () => catalog.restoreSystemFromZip(
        legacyV2Archive,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error.code === 'BACKUP_IDENTITY_MANIFEST_REQUIRED'
    );
    assert.deepEqual(fs.readFileSync(targetBooksPath), originalTargetBytes);
    assert.equal(catalog.getSystemById(target.id)?.erpGuid, target.erpGuid);
    assert.equal(
      fs.readdirSync(catalog.systemsDir).some((name) => name.startsWith(target.dbFilename + '.pre-restore-')),
      false,
      'legacy v2 rejection must precede creation of the pre-restore backup'
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('restore-overwrite rejects a mismatched source module identity map before target mutation', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-module-map-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const target = catalog.createSystem({ name: 'Module Map Target', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteManifest(backup.buffer, (manifest) => {
      manifest.identity.modules[0].sourceModuleGuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    });
    const targetBooksPath = path.join(dataDir, 'systems', target.dbFilename);
    const targetErpPath = path.join(dataDir, target.erpDbFilename);
    const beforeBooks = fs.readFileSync(targetBooksPath);
    const beforeErp = fs.readFileSync(targetErpPath);

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_MISMATCH'
    );
    assert.deepEqual(fs.readFileSync(targetBooksPath), beforeBooks);
    assert.deepEqual(fs.readFileSync(targetErpPath), beforeErp);
    assert.equal(catalog.getSystemById(target.id)?.erpGuid, target.erpGuid);
    assert.equal(
      fs.readdirSync(catalog.systemsDir).some((name) => name.startsWith(target.dbFilename + '.pre-restore-')),
      false,
      'module identity mismatch must be rejected before a pre-restore snapshot is created'
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-overwrite rejects an archived target before changing target files', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-archived-target-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const target = catalog.createSystem({ name: 'Archived Restore Target', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);
    catalog.catalogDb.prepare('UPDATE systems SET is_archived = 1 WHERE id = ?').run(target.id);

    const targetBooksPath = path.join(dataDir, 'systems', target.dbFilename);
    const beforeBooks = fs.readFileSync(targetBooksPath);
    assert.throws(
      () => catalog.restoreSystemFromZip(
        backup.buffer,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error.code === 'RESTORE_TARGET_NOT_ACTIVE'
    );
    assert.deepEqual(fs.readFileSync(targetBooksPath), beforeBooks);
    assert.equal(
      fs.readdirSync(catalog.systemsDir).some((name) => name.startsWith(target.dbFilename + '.pre-restore-')),
      false
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('an archive from a tombstoned identity can only restore as a new identity', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-tombstoned-source-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Tombstoned Archive Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const sourceModuleGuids = new Map(source.modules.map((module) => [module.moduleType, module.moduleGuid]));
    const tombstonedAt = new Date().toISOString();

    // Model the completed one-way deletion transition: operational rows are
    // retired first, then permanent identity records become TOMBSTONED.
    catalog.catalogDb.exec('BEGIN IMMEDIATE');
    try {
      catalog.catalogDb.prepare('DELETE FROM erp_modules WHERE erp_guid = ?').run(source.erpGuid);
      catalog.catalogDb.prepare('DELETE FROM systems WHERE id = ? AND erp_guid = ?').run(source.id, source.erpGuid);
      catalog.catalogDb.prepare(
        "UPDATE catalog_module_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = ? WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
      ).run(tombstonedAt, source.erpGuid);
      catalog.catalogDb.prepare(
        "UPDATE catalog_erp_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = ? WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
      ).run(tombstonedAt, source.erpGuid);
      catalog.catalogDb.exec('COMMIT');
    } catch (error) {
      if (catalog.catalogDb.isTransaction) catalog.catalogDb.exec('ROLLBACK');
      throw error;
    }

    assert.equal(catalog.getSystemById(source.id), null);
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid).lifecycle_state,
      'TOMBSTONED'
    );
    assert.throws(
      () => catalog.restoreSystemFromZip(
        backup.buffer,
        { operation: 'overwrite_same_tenant', overwriteSystemId: source.id },
        'admin'
      ),
      (error) => error.status === 404
    );

    const restored = catalog.restoreSystemFromZip(
      backup.buffer,
      { operation: 'restore_as_new', nameOverride: 'Fresh Identity After Tombstone' },
      'admin'
    );
    assert.notEqual(restored.system.erpGuid, source.erpGuid);
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid).lifecycle_state,
      'TOMBSTONED'
    );
    const restoredModuleGuids = new Map(restored.system.modules.map((module) => [module.moduleType, module.moduleGuid]));
    for (const [moduleType, sourceModuleGuid] of sourceModuleGuids) {
      assert.notEqual(restoredModuleGuids.get(moduleType), sourceModuleGuid, `restore-as-new must allocate a fresh ${moduleType} identity`);
      assert.equal(
        catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_module_identities WHERE module_guid = ?').get(sourceModuleGuid).lifecycle_state,
        'TOMBSTONED'
      );
    }
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(restored.system.erpGuid).lifecycle_state,
      'ACTIVE'
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('restore requires an explicit operation with a compatible target binding', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-operation-binding-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Explicit Operation Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const beforeCount = catalog.listSystems({ includeArchived: true }).length;

    const invalidRequests = [
      {},
      { operation: 'restore_as_new', overwriteSystemId: source.id },
      { operation: 'overwrite_same_tenant' },
      { operation: 'unknown_operation' },
    ];
    for (const request of invalidRequests) {
      assert.throws(
        () => catalog.restoreSystemFromZip(backup.buffer, request, 'admin'),
        (error) => error.code === 'RESTORE_OPERATION_INVALID',
        `request ${JSON.stringify(request)} must fail closed`
      );
    }
    assert.equal(catalog.listSystems({ includeArchived: true }).length, beforeCount);
    assert.ok(catalog.getSystemById(source.id), 'source Catalog system must remain unchanged');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('restore-as-new rejects unknown, duplicate and incompatible module manifest states before target reservation', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-module-state-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Restore Module State Source', provisionModulesNow: false }, 'admin');
    const satellitePath = path.join(dataDir, 'apps', 'leasing', `${source.slug}.db`);
    fs.mkdirSync(path.dirname(satellitePath), { recursive: true });
    const satellite = new DatabaseSync(satellitePath);
    satellite.exec('CREATE TABLE restore_module_state_probe (value TEXT NOT NULL)');
    satellite.prepare('INSERT INTO restore_module_state_probe (value) VALUES (?)').run('LEASES_PAYLOAD_SENTINEL');
    satellite.close();
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const cases = [
      {
        label: 'unknown enabled module',
        code: 'RESTORE_MODULE_STATE_INVALID',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.system.enabledModules.push('ghost-module');
        }),
      },
      {
        label: 'duplicate enabled module',
        code: 'RESTORE_MODULE_STATE_INVALID',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.system.enabledModules.push(manifest.system.enabledModules[0]);
        }),
      },
      {
        label: 'missing satellite payload declaration',
        code: 'RESTORE_MODULE_PAYLOAD_INVALID',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.includedAppDbs = [];
        }),
      },
      {
        label: 'unknown satellite payload declaration',
        code: 'RESTORE_MODULE_PAYLOAD_INVALID',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.includedAppDbs.push('ghost-module');
        }),
      },
      {
        label: 'missing satellite schema metadata',
        code: 'RESTORE_MODULE_SCHEMA_UNSUPPORTED',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          delete manifest.databases.leases;
        }),
      },
      {
        label: 'newer unsupported satellite schema',
        code: 'RESTORE_MODULE_SCHEMA_UNSUPPORTED',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.databases.leases.schemaVersion = 999999;
        }),
      },
    ];
    const unknownPayloadEntries = [...parseZipBuffer(backup.buffer).entries()];
    unknownPayloadEntries.push(['apps/ghost-module.db', Buffer.from('unknown payload')]);
    cases.push({
      label: 'unknown satellite database payload',
      code: 'RESTORE_MODULE_PAYLOAD_INVALID',
      archive: createZipBuffer(unknownPayloadEntries.map(([name, data]) => ({ name, data }))),
    });

    const snapshot = () => ({
      systems: catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(),
      erpIdentities: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
      moduleIdentities: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
      generations: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_path_generations').get().count,
      systemFiles: fs.readdirSync(catalog.systemsDir).sort(),
      erpDirectories: fs.readdirSync(path.join(dataDir, 'erps')).sort(),
    });
    const before = snapshot();
    for (const [index, entry] of cases.entries()) {
      assert.throws(
        () => catalog.restoreSystemFromZip(
          entry.archive,
          { operation: 'restore_as_new', nameOverride: `Rejected Module State ${index}` },
          'admin'
        ),
        (error) => error?.code === entry.code,
        entry.label
      );
      assert.deepEqual(snapshot(), before, `${entry.label}: rejection must precede target reservation/publication`);
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new retains a disabled module payload without enabling the module', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-disabled-module-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Disabled Restore Module Source', provisionModulesNow: false }, 'admin');
    const satellitePath = path.join(dataDir, 'apps', 'leasing', `${source.slug}.db`);
    fs.mkdirSync(path.dirname(satellitePath), { recursive: true });
    const satellite = new DatabaseSync(satellitePath);
    satellite.exec('CREATE TABLE restore_disabled_module_probe (value TEXT NOT NULL)');
    satellite.prepare('INSERT INTO restore_disabled_module_probe (value) VALUES (?)').run('DISABLED_LEASES_SENTINEL');
    satellite.close();
    catalog.catalogDb.prepare('UPDATE systems SET enabled_modules_json = ? WHERE id = ?')
      .run(JSON.stringify(['loans', 'stock', 'payroll']), source.id);
    catalog.catalogDb.prepare("UPDATE erp_modules SET status = 'disabled' WHERE erp_guid = ? AND module_type = 'leases'")
      .run(source.erpGuid);
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const restored = catalog.restoreSystemFromZip(
      backup.buffer,
      { operation: 'restore_as_new', nameOverride: 'Disabled Module Restored' },
      'admin'
    );
    assert.equal(restored.system.enabledModules.includes('leases'), false);
    const restoredLeases = restored.system.modules.find((module) => module.moduleType === 'leases');
    assert.equal(restoredLeases.status, 'disabled');
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_module_identities WHERE module_guid = ?')
        .get(restoredLeases.moduleGuid).lifecycle_state,
      'ACTIVE'
    );
    const restoredSatellitePath = path.join(dataDir, restoredLeases.dbFilename);
    const restoredSatellite = new DatabaseSync(restoredSatellitePath);
    try {
      assert.equal(
        restoredSatellite.prepare('SELECT value FROM restore_disabled_module_probe').get().value,
        'DISABLED_LEASES_SENTINEL',
        'a disabled but present satellite payload is retained as data without changing enablement'
      );
    } finally {
      restoredSatellite.close();
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('restore-as-new rolls back published target and tombstones its fresh identities after late failure', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-rollback-late-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Restore Rollback Source', provisionModulesNow: false }, 'admin');
    const unrelated = catalog.createSystem({ name: 'Unrelated Restore Rollback Tenant', provisionModulesNow: false }, 'admin');
    const unrelatedBefore = captureUnrelatedTenantState(catalog, dataDir, unrelated);
    installTestCatalogIdentityRegistry(catalog);
    const sourceAttachments = path.join(dataDir, 'systems', source.attachmentsDirname);
    fs.mkdirSync(sourceAttachments, { recursive: true });
    fs.writeFileSync(path.join(sourceAttachments, 'restore-rollback-attachment.bin'), 'SOURCE_ATTACHMENT');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const sourceBooksPath = path.join(dataDir, 'systems', source.dbFilename);
    const sourceBooksBefore = fs.readFileSync(sourceBooksPath);
    const sourceErpIdentityBefore = { ...catalog.catalogDb.prepare(
      'SELECT * FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(source.erpGuid) };
    const sourceModuleIdentitiesBefore = catalog.catalogDb.prepare(
      'SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
    ).all(source.erpGuid).map((row) => ({ ...row }));
    const beforeSystemIds = catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort();
    const beforeSystemFiles = fs.readdirSync(catalog.systemsDir).sort();
    const beforeErpDirectories = fs.readdirSync(path.join(dataDir, 'erps')).sort();
    catalog.catalogDb.exec(`
      CREATE TRIGGER test_inject_restore_activation_failure
      BEFORE UPDATE OF lifecycle_state ON catalog_path_generations
      WHEN NEW.lifecycle_state = 'active'
      BEGIN
        SELECT RAISE(ABORT, 'INJECTED_RESTORE_ACTIVATION_FAILURE');
      END;
    `);
    assert.throws(
      () => catalog.restoreSystemFromZip(
        backup.buffer,
        { operation: 'restore_as_new', nameOverride: 'Restore Rollback Target' },
        'admin'
      ),
      /INJECTED_RESTORE_ACTIVATION_FAILURE/
    );
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(), beforeSystemIds);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeSystemFiles);
    assert.deepEqual(fs.readdirSync(path.join(dataDir, 'erps')).sort(), beforeErpDirectories);
    import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createZipBuffer, parseZipBuffer } from '../../../src/models/catalog/catalog.js';
import {
  createTestCatalog,
  installTestCatalogIdentityRegistry,
} from '../../helpers/catalog-identity.js';

function rewriteDatabaseEntry(archiveBuffer, entryName, mutate) {
  const entries = [...parseZipBuffer(archiveBuffer).entries()];
  const entry = entries.find(([name]) => name === entryName);
  assert.ok(entry, `backup must contain ${entryName}`);
  const manifestEntry = entries.find(([name]) => name === 'manifest.json');
  assert.ok(manifestEntry, 'backup must contain manifest.json');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-identity-fixture-'));
  const databasePath = path.join(tempDir, 'payload.db');
  let db = null;
  try {
    fs.writeFileSync(databasePath, entry[1]);
    db = new DatabaseSync(databasePath);
    mutate(db);
    db.close();
    db = null;

    const rewrittenBytes = fs.readFileSync(databasePath);
    entry[1] = rewrittenBytes;
    const manifest = JSON.parse(manifestEntry[1].toString('utf8'));
    const integrity = manifest.integrity.entries.find((item) => item.name === entryName);
    assert.ok(integrity, `integrity manifest must cover ${entryName}`);
    integrity.byteLength = rewrittenBytes.length;
    integrity.sha256 = crypto.createHash('sha256').update(rewrittenBytes).digest('hex');
    manifestEntry[1] = Buffer.from(JSON.stringify(manifest), 'utf8');

    return createZipBuffer(entries.map(([name, data]) => ({ name, data })));
  } finally {
    try { db?.close(); } catch {}
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}


function createLegacyV2Archive(archiveBuffer) {
  const entries = [...parseZipBuffer(archiveBuffer).entries()];
  const manifestEntry = entries.find(([name]) => name === 'manifest.json');
  assert.ok(manifestEntry, 'backup must contain manifest.json');
  const manifest = JSON.parse(manifestEntry[1].toString('utf8'));
  manifest.format = 'entry-system-backup-v2';
  manifest.archiveFormatVersion = 2;
  delete manifest.identityOperation;
  delete manifest.identitySnapshotVersion;
  delete manifest.identity;
  delete manifest.integrity;
  manifestEntry[1] = Buffer.from(JSON.stringify(manifest), 'utf8');
  return createZipBuffer(entries.map(([name, data]) => ({ name, data })));
}

function rewriteManifest(archiveBuffer, mutate) {
  const entries = [...parseZipBuffer(archiveBuffer).entries()];
  const manifestEntry = entries.find(([name]) => name === 'manifest.json');
  assert.ok(manifestEntry, 'backup must contain manifest.json');
  const manifest = JSON.parse(manifestEntry[1].toString('utf8'));
  mutate(manifest);
  manifestEntry[1] = Buffer.from(JSON.stringify(manifest), 'utf8');
  return createZipBuffer(entries.map(([name, data]) => ({ name, data })));
}

function captureUnrelatedTenantState(catalog, dataDir, system) {
  const booksPath = path.join(dataDir, 'systems', system.dbFilename);
  const attachmentsDir = path.join(dataDir, 'systems', system.attachmentsDirname);
  fs.mkdirSync(attachmentsDir, { recursive: true });
  const sentinelPath = path.join(attachmentsDir, 'rollback-unrelated-sentinel.bin');
  fs.writeFileSync(sentinelPath, 'UNRELATED_TENANT_MUST_REMAIN_UNCHANGED');
  return {
    booksBytes: fs.readFileSync(booksPath),
    attachmentBytes: fs.readFileSync(sentinelPath),
    erpIdentity: { ...catalog.catalogDb.prepare(
      'SELECT * FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(system.erpGuid) },
    moduleIdentities: catalog.catalogDb.prepare(
      'SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
    ).all(system.erpGuid).map((row) => ({ ...row })),
  };
}

function assertUnrelatedTenantUnchanged(catalog, dataDir, system, before) {
  assert.deepEqual(fs.readFileSync(path.join(dataDir, 'systems', system.dbFilename)), before.booksBytes);
  assert.deepEqual(
    fs.readFileSync(path.join(dataDir, 'systems', system.attachmentsDirname, 'rollback-unrelated-sentinel.bin')),
    before.attachmentBytes,
  );
  assert.deepEqual(
    { ...catalog.catalogDb.prepare('SELECT * FROM catalog_erp_identities WHERE erp_guid = ?').get(system.erpGuid) },
    before.erpIdentity,
  );
  assert.deepEqual(
    catalog.catalogDb.prepare('SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type')
      .all(system.erpGuid).map((row) => ({ ...row })),
    before.moduleIdentities,
  );
}

function createBooksIdentityProbe(db, erpGuid, moduleGuid) {
  db.exec(`
    CREATE TABLE restore_identity_probe (
      id INTEGER PRIMARY KEY,
      erp_guid TEXT NOT NULL,
      module_guid TEXT NOT NULL,
      owner_module_guid TEXT NOT NULL
    )
  `);
  db.prepare(
    'INSERT INTO restore_identity_probe (erp_guid, module_guid, owner_module_guid) VALUES (?, ?, ?)'
  ).run(erpGuid, moduleGuid, moduleGuid);
}

test('restore-as-new verifies and rebinds Books ERP and owner-module identity references', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-books-identity-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Books Identity Source', provisionModulesNow: false }, 'admin');
    const sourceBooksModule = source.modules.find((module) => module.moduleType === 'books');
    const sourceLeasesModule = source.modules.find((module) => module.moduleType === 'leases');
    assert.ok(sourceBooksModule?.moduleGuid);
    assert.ok(sourceLeasesModule?.moduleGuid);
    const sourceErpRegistration = catalog.catalogDb.prepare(
      'SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(source.erpGuid);
    const sourceModuleRegistrations = catalog.catalogDb.prepare(
      'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
    ).all(source.erpGuid);
    const erpRegistryCountBefore = catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_erp_identities'
    ).get().count;
    const moduleRegistryCountBefore = catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_module_identities'
    ).get().count;
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archiveWithBooksProbe = rewriteDatabaseEntry(backup.buffer, source.dbFilename, (db) => {
      createBooksIdentityProbe(db, source.erpGuid, sourceBooksModule.moduleGuid);
      const ownerUpdate = db.prepare(
        `UPDATE accounts
         SET is_control_account = 1, owner_module_key = 'entry.lease', owner_module_guid = ?
         WHERE id = (SELECT MIN(id) FROM accounts)`
      ).run(sourceLeasesModule.moduleGuid);
      assert.equal(ownerUpdate.changes, 1, 'Books fixture must contain an account for cross-module owner identity');
    });
    const archive = rewriteDatabaseEntry(archiveWithBooksProbe, 'erp/erp.db', (db) => {
      db.prepare(
        `INSERT OR REPLACE INTO user_module_grants
          (user_id, module_type, module_guid, operational_role, is_module_admin)
         VALUES (1, 'books', ?, 'owner', 1)`
      ).run(sourceBooksModule.moduleGuid);
    });
    const restored = catalog.restoreSystemFromZip(
      archive,
      { operation: 'restore_as_new', nameOverride: 'Books Identity Restored' },
      'admin'
    );

    const restoredBooksPath = path.join(dataDir, 'systems', restored.system.dbFilename);
    const restoredBooks = new DatabaseSync(restoredBooksPath);
    try {
      const identity = restoredBooks.prepare(
        'SELECT erp_guid, module_guid, owner_module_guid FROM restore_identity_probe WHERE id = 1'
      ).get();
      const restoredBooksModule = restored.system.modules.find((module) => module.moduleType === 'books');
      const restoredErpPath = path.join(dataDir, 'erps', restored.system.erpGuid, 'erp.db');
      assert.equal(fs.existsSync(restoredErpPath), true, 'restore-as-new must publish the verified ERP database');
      const restoredErp = new DatabaseSync(restoredErpPath);
      try {
        const metadata = restoredErp.prepare(
          'SELECT erp_guid FROM erp_metadata WHERE id = 1'
        ).get();
        assert.equal(metadata.erp_guid, restored.system.erpGuid);
        const grantRows = restoredErp.prepare(
          'SELECT DISTINCT module_type, module_guid FROM user_module_grants ORDER BY module_type'
        ).all();
        const targetModuleGuidByType = new Map(
          restored.system.modules.map((module) => [module.moduleType, module.moduleGuid])
        );
        assert.ok(grantRows.length > 0, 'restored ERP must retain its module grants');
        assert.ok(grantRows.every((row) =>
          targetModuleGuidByType.has(row.module_type) &&
          row.module_guid === targetModuleGuidByType.get(row.module_type)
        ), 'every restored ERP grant must use its allocated target module GUID');
      } finally {
        restoredErp.close();
      }
      assert.equal(identity.erp_guid, restored.system.erpGuid);
      assert.equal(identity.module_guid, restoredBooksModule.moduleGuid);
      assert.equal(identity.owner_module_guid, restoredBooksModule.moduleGuid);
      const restoredLeasesModule = restored.system.modules.find((module) => module.moduleType === 'leases');
      const restoredOwner = restoredBooks.prepare(
        `SELECT owner_module_key, owner_module_guid FROM accounts WHERE id = (SELECT MIN(id) FROM accounts)`
      ).get();
      assert.equal(restoredOwner.owner_module_key, 'entry.lease');
      assert.equal(restoredOwner.owner_module_guid, restoredLeasesModule.moduleGuid);
      assert.notEqual(restoredOwner.owner_module_guid, sourceLeasesModule.moduleGuid);
      assert.notEqual(restored.system.erpGuid, source.erpGuid);
      assert.notEqual(restoredBooksModule.moduleGuid, sourceBooksModule.moduleGuid);
      assert.deepEqual(
        catalog.catalogDb.prepare(
          'SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
        ).get(source.erpGuid),
        sourceErpRegistration,
        'restore-as-new must leave the source ERP registry row unchanged',
      );
      assert.deepEqual(
        catalog.catalogDb.prepare(
          'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
        ).all(source.erpGuid),
        sourceModuleRegistrations,
        'restore-as-new must leave source module registry rows unchanged',
      );
      const restoredErpRegistration = catalog.catalogDb.prepare(
        'SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
      ).get(restored.system.erpGuid);
      assert.equal(restoredErpRegistration.lifecycle_state, 'ACTIVE');
      assert.equal(restoredErpRegistration.origin_system_id, restored.system.id);
      const restoredModuleRegistrations = catalog.catalogDb.prepare(
        'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
      ).all(restored.system.erpGuid);
      assert.equal(restoredModuleRegistrations.length, sourceModuleRegistrations.length);
      assert.deepEqual(
        restoredModuleRegistrations.map((row) => row.module_type),
        sourceModuleRegistrations.map((row) => row.module_type),
      );
      assert.ok(restoredModuleRegistrations.every((row) => row.lifecycle_state === 'ACTIVE'));
      assert.ok(restoredModuleRegistrations.every(
        (row) => !sourceModuleRegistrations.some((sourceRow) => sourceRow.module_guid === row.module_guid)
      ), 'restore-as-new must not import source/archive module GUIDs');
      assert.equal(
        catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
        erpRegistryCountBefore + 1,
        'restore-as-new must add one target ERP identity without importing archive registry rows',
      );
      assert.equal(
        catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
        moduleRegistryCountBefore + sourceModuleRegistrations.length,
        'restore-as-new must add only the target module identities',
      );
    } finally {
      restoredBooks.close();
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



test('restore-as-new rejects an incomplete module identity map before target publication', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-grant-unknown-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Unknown Grant Identity Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteManifest(backup.buffer, (manifest) => {
      manifest.identity.modules = manifest.identity.modules.filter(
        (module) => module.moduleType !== 'books'
      );
    });
    const beforeSystems = catalog.listSystems({ includeArchived: true });
    const beforeSystemIds = beforeSystems.map((system) => system.id);
    const beforeErpRegistryCount = catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_erp_identities'
    ).get().count;
    const beforeModuleRegistryCount = catalog.catalogDb.prepare(
      'SELECT COUNT(*) AS count FROM catalog_module_identities'
    ).get().count;

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Unknown Grant Identity Rejected' },
        'admin'
      ),
      (error) => error.code === 'BACKUP_MODULE_IDENTITY_MAP_INVALID'
    );
    assert.deepEqual(
      catalog.listSystems({ includeArchived: true }).map((system) => system.id),
      beforeSystemIds,
      'incomplete identity map must not publish a Catalog system row',
    );
    assert.equal(catalog.getSystemBySlug('unknown-grant-identity-rejected'), null);
    assert.equal(
      catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
      beforeErpRegistryCount,
      'incomplete identity map must not publish an ERP identity row',
    );
    assert.equal(
      catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
      beforeModuleRegistryCount,
      'unknown ERP grant must not publish module identity rows',
    );
    assert.equal(
      fs.existsSync(path.join(dataDir, 'systems', 'unknown-grant-identity-rejected')),
      false,
      'unknown ERP grant must not publish a target system directory',
    );
    assert.equal(
      fs.existsSync(path.join(dataDir, 'erps')),
      true,
      'source ERP storage remains present',
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rejects an ERP user-module grant with a mismatched module GUID', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-grant-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Grant Identity Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteDatabaseEntry(backup.buffer, 'erp/erp.db', (db) => {
      db.prepare(
        `INSERT OR REPLACE INTO user_module_grants
          (user_id, module_type, module_guid, operational_role, is_module_admin)
         VALUES (1, 'books', ?, 'owner', 1)`
      ).run('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    });
    const beforeCount = catalog.listSystems({ includeArchived: true }).length;

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Grant Identity Rejected' },
        'admin'
      ),
      (error) => error.code === 'RESTORE_MODULE_IDENTITY_MISMATCH'
    );
    assert.equal(catalog.listSystems({ includeArchived: true }).length, beforeCount);
    assert.equal(catalog.getSystemBySlug('grant-identity-rejected'), null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rebinds ERP and module references in a satellite database', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-satellite-positive-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Satellite Identity Positive Source', provisionModulesNow: false }, 'admin');
    catalog.provisionErpModules(source.id, ['leases'], 'admin');
    const sourceLeasesModule = source.modules.find((module) => module.moduleType === 'leases');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteDatabaseEntry(backup.buffer, 'apps/leasing.db', (db) => {
      db.exec(`
        CREATE TABLE restore_identity_probe (
          id INTEGER PRIMARY KEY,
          erp_guid TEXT NOT NULL,
          module_guid TEXT NOT NULL,
          owner_module_guid TEXT NOT NULL
        )
      `);
      db.prepare(
        'INSERT INTO restore_identity_probe (erp_guid, module_guid, owner_module_guid) VALUES (?, ?, ?)'
      ).run(source.erpGuid, sourceLeasesModule.moduleGuid, sourceLeasesModule.moduleGuid);
    });
    const restored = catalog.restoreSystemFromZip(
      archive,
      { operation: 'restore_as_new', nameOverride: 'Satellite Identity Restored' },
      'admin'
    );
    const restoredLeasesModule = restored.system.modules.find((module) => module.moduleType === 'leases');
    const restoredPath = path.join(dataDir, restoredLeasesModule.dbFilename);
    assert.equal(fs.existsSync(restoredPath), true, 'restored satellite database must be published');
    const restoredDb = new DatabaseSync(restoredPath);
    try {
      const identity = restoredDb.prepare(
        'SELECT erp_guid, module_guid, owner_module_guid FROM restore_identity_probe WHERE id = 1'
      ).get();
      assert.equal(identity.erp_guid, restored.system.erpGuid);
      assert.equal(identity.module_guid, restoredLeasesModule.moduleGuid);
      assert.equal(identity.owner_module_guid, restoredLeasesModule.moduleGuid);
      assert.notEqual(identity.erp_guid, source.erpGuid);
      assert.notEqual(identity.module_guid, sourceLeasesModule.moduleGuid);
    } finally {
      restoredDb.close();
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rejects a satellite database module GUID that disagrees with the manifest', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-module-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Satellite Identity Source', provisionModulesNow: false }, 'admin');
    catalog.provisionErpModules(source.id, ['leases'], 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteDatabaseEntry(backup.buffer, 'apps/leasing.db', (db) => {
      db.exec(`
        CREATE TABLE restore_identity_probe (
          id INTEGER PRIMARY KEY,
          erp_guid TEXT NOT NULL,
          module_guid TEXT NOT NULL
        )
      `);
      db.prepare(
        'INSERT INTO restore_identity_probe (erp_guid, module_guid) VALUES (?, ?)'
      ).run(source.erpGuid, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    });
    const beforeCount = catalog.listSystems({ includeArchived: true }).length;

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Satellite Identity Rejected' },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_REFERENCE_MISMATCH'
    );
    assert.equal(catalog.listSystems({ includeArchived: true }).length, beforeCount);
    assert.equal(catalog.getSystemBySlug('satellite-identity-rejected'), null);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rejects a mismatched Books ERP reference before target publication', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-books-erp-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Books ERP Mismatch Source', provisionModulesNow: false }, 'admin');
    const sourceBooksModule = source.modules.find((module) => module.moduleType === 'books');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);
    const archive = rewriteDatabaseEntry(backup.buffer, source.dbFilename, (db) => {
      createBooksIdentityProbe(db, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', sourceBooksModule.moduleGuid);
    });
    const beforeSystems = catalog.listSystems({ includeArchived: true }).map((system) => system.id);
    const beforeFiles = fs.readdirSync(catalog.systemsDir).sort();
    const beforeErpDirectories = fs.readdirSync(path.join(dataDir, 'erps')).sort();

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Books ERP Mismatch Rejected' },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_REFERENCE_MISMATCH'
    );
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id), beforeSystems);
    assert.equal(catalog.getSystemBySlug('books-erp-mismatch-rejected'), null);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeFiles);
    assert.deepEqual(
      fs.readdirSync(path.join(dataDir, 'erps')).sort(),
      beforeErpDirectories,
      'identity rejection must remove the reserved target ERP directory',
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new rejects a Books owner GUID that disagrees with its owner module key', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-owner-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Books Owner Mismatch Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);
    const archive = rewriteDatabaseEntry(backup.buffer, source.dbFilename, (db) => {
      const ownerUpdate = db.prepare(
        `UPDATE accounts
         SET is_control_account = 1, owner_module_key = 'entry.lease',
             owner_module_guid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
         WHERE id = (SELECT MIN(id) FROM accounts)`
      ).run();
      assert.equal(ownerUpdate.changes, 1, 'Books fixture must contain an account for owner identity validation');
    });
    const beforeSystems = catalog.listSystems({ includeArchived: true }).map((system) => system.id);
    const beforeFiles = fs.readdirSync(catalog.systemsDir).sort();
    const beforeErpDirectories = fs.readdirSync(path.join(dataDir, 'erps')).sort();

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'restore_as_new', nameOverride: 'Books Owner Mismatch Rejected' },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_REFERENCE_MISMATCH'
    );
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id), beforeSystems);
    assert.equal(catalog.getSystemBySlug('books-owner-mismatch-rejected'), null);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeFiles);
    assert.deepEqual(
      fs.readdirSync(path.join(dataDir, 'erps')).sort(),
      beforeErpDirectories,
      'identity rejection must remove the reserved target ERP directory',
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-overwrite rejects mismatched Books identity references before target mutation', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-books-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const target = catalog.createSystem({ name: 'Books Identity Target', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteDatabaseEntry(backup.buffer, target.dbFilename, (db) => {
      createBooksIdentityProbe(
        db,
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        target.modules.find((module) => module.moduleType === 'books').moduleGuid
      );
    });
    const targetBooksPath = path.join(dataDir, 'systems', target.dbFilename);
    const originalTargetBytes = fs.readFileSync(targetBooksPath);

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_REFERENCE_MISMATCH'
    );
    assert.deepEqual(fs.readFileSync(targetBooksPath), originalTargetBytes);
    assert.equal(
      fs.readdirSync(catalog.systemsDir).some((name) => name.startsWith(`${target.dbFilename}.pre-restore-`)),
      false,
      'identity rejection must precede creation of the pre-restore backup'
    );
    assert.ok(catalog.getSystemById(target.id));
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('legacy v2 archives without an identity map are rejected before restore or overwrite mutation', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-v2-rejected-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Legacy V2 Source', provisionModulesNow: false }, 'admin');
    const target = catalog.createSystem({ name: 'Legacy V2 Overwrite Target', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const legacyV2Archive = createLegacyV2Archive(backup.buffer);
    installTestCatalogIdentityRegistry(catalog);

    const beforeCount = catalog.listSystems({ includeArchived: true }).length;
    assert.throws(
      () => catalog.restoreSystemFromZip(
        legacyV2Archive,
        { operation: 'restore_as_new', nameOverride: 'Legacy V2 Restore Rejected' },
        'admin'
      ),
      (error) => error.code === 'BACKUP_IDENTITY_MANIFEST_REQUIRED'
    );
    assert.equal(catalog.listSystems({ includeArchived: true }).length, beforeCount);
    assert.equal(catalog.getSystemBySlug('legacy-v2-restore-rejected'), null);

    const targetBooksPath = path.join(dataDir, 'systems', target.dbFilename);
    const originalTargetBytes = fs.readFileSync(targetBooksPath);
    assert.throws(
      () => catalog.restoreSystemFromZip(
        legacyV2Archive,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error.code === 'BACKUP_IDENTITY_MANIFEST_REQUIRED'
    );
    assert.deepEqual(fs.readFileSync(targetBooksPath), originalTargetBytes);
    assert.equal(catalog.getSystemById(target.id)?.erpGuid, target.erpGuid);
    assert.equal(
      fs.readdirSync(catalog.systemsDir).some((name) => name.startsWith(target.dbFilename + '.pre-restore-')),
      false,
      'legacy v2 rejection must precede creation of the pre-restore backup'
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('restore-overwrite rejects a mismatched source module identity map before target mutation', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-module-map-mismatch-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const target = catalog.createSystem({ name: 'Module Map Target', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const archive = rewriteManifest(backup.buffer, (manifest) => {
      manifest.identity.modules[0].sourceModuleGuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    });
    const targetBooksPath = path.join(dataDir, 'systems', target.dbFilename);
    const targetErpPath = path.join(dataDir, target.erpDbFilename);
    const beforeBooks = fs.readFileSync(targetBooksPath);
    const beforeErp = fs.readFileSync(targetErpPath);

    assert.throws(
      () => catalog.restoreSystemFromZip(
        archive,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error.code === 'RESTORE_IDENTITY_MISMATCH'
    );
    assert.deepEqual(fs.readFileSync(targetBooksPath), beforeBooks);
    assert.deepEqual(fs.readFileSync(targetErpPath), beforeErp);
    assert.equal(catalog.getSystemById(target.id)?.erpGuid, target.erpGuid);
    assert.equal(
      fs.readdirSync(catalog.systemsDir).some((name) => name.startsWith(target.dbFilename + '.pre-restore-')),
      false,
      'module identity mismatch must be rejected before a pre-restore snapshot is created'
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-overwrite rejects an archived target before changing target files', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-archived-target-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const target = catalog.createSystem({ name: 'Archived Restore Target', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);
    catalog.catalogDb.prepare('UPDATE systems SET is_archived = 1 WHERE id = ?').run(target.id);

    const targetBooksPath = path.join(dataDir, 'systems', target.dbFilename);
    const beforeBooks = fs.readFileSync(targetBooksPath);
    assert.throws(
      () => catalog.restoreSystemFromZip(
        backup.buffer,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error.code === 'RESTORE_TARGET_NOT_ACTIVE'
    );
    assert.deepEqual(fs.readFileSync(targetBooksPath), beforeBooks);
    assert.equal(
      fs.readdirSync(catalog.systemsDir).some((name) => name.startsWith(target.dbFilename + '.pre-restore-')),
      false
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('an archive from a tombstoned identity can only restore as a new identity', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-tombstoned-source-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Tombstoned Archive Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const sourceModuleGuids = new Map(source.modules.map((module) => [module.moduleType, module.moduleGuid]));
    const tombstonedAt = new Date().toISOString();

    // Model the completed one-way deletion transition: operational rows are
    // retired first, then permanent identity records become TOMBSTONED.
    catalog.catalogDb.exec('BEGIN IMMEDIATE');
    try {
      catalog.catalogDb.prepare('DELETE FROM erp_modules WHERE erp_guid = ?').run(source.erpGuid);
      catalog.catalogDb.prepare('DELETE FROM systems WHERE id = ? AND erp_guid = ?').run(source.id, source.erpGuid);
      catalog.catalogDb.prepare(
        "UPDATE catalog_module_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = ? WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
      ).run(tombstonedAt, source.erpGuid);
      catalog.catalogDb.prepare(
        "UPDATE catalog_erp_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = ? WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
      ).run(tombstonedAt, source.erpGuid);
      catalog.catalogDb.exec('COMMIT');
    } catch (error) {
      if (catalog.catalogDb.isTransaction) catalog.catalogDb.exec('ROLLBACK');
      throw error;
    }

    assert.equal(catalog.getSystemById(source.id), null);
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid).lifecycle_state,
      'TOMBSTONED'
    );
    assert.throws(
      () => catalog.restoreSystemFromZip(
        backup.buffer,
        { operation: 'overwrite_same_tenant', overwriteSystemId: source.id },
        'admin'
      ),
      (error) => error.status === 404
    );

    const restored = catalog.restoreSystemFromZip(
      backup.buffer,
      { operation: 'restore_as_new', nameOverride: 'Fresh Identity After Tombstone' },
      'admin'
    );
    assert.notEqual(restored.system.erpGuid, source.erpGuid);
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid).lifecycle_state,
      'TOMBSTONED'
    );
    const restoredModuleGuids = new Map(restored.system.modules.map((module) => [module.moduleType, module.moduleGuid]));
    for (const [moduleType, sourceModuleGuid] of sourceModuleGuids) {
      assert.notEqual(restoredModuleGuids.get(moduleType), sourceModuleGuid, `restore-as-new must allocate a fresh ${moduleType} identity`);
      assert.equal(
        catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_module_identities WHERE module_guid = ?').get(sourceModuleGuid).lifecycle_state,
        'TOMBSTONED'
      );
    }
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(restored.system.erpGuid).lifecycle_state,
      'ACTIVE'
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('restore requires an explicit operation with a compatible target binding', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-operation-binding-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Explicit Operation Source', provisionModulesNow: false }, 'admin');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const beforeCount = catalog.listSystems({ includeArchived: true }).length;

    const invalidRequests = [
      {},
      { operation: 'restore_as_new', overwriteSystemId: source.id },
      { operation: 'overwrite_same_tenant' },
      { operation: 'unknown_operation' },
    ];
    for (const request of invalidRequests) {
      assert.throws(
        () => catalog.restoreSystemFromZip(backup.buffer, request, 'admin'),
        (error) => error.code === 'RESTORE_OPERATION_INVALID',
        `request ${JSON.stringify(request)} must fail closed`
      );
    }
    assert.equal(catalog.listSystems({ includeArchived: true }).length, beforeCount);
    assert.ok(catalog.getSystemById(source.id), 'source Catalog system must remain unchanged');
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('restore-as-new rejects unknown, duplicate and incompatible module manifest states before target reservation', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-module-state-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Restore Module State Source', provisionModulesNow: false }, 'admin');
    const satellitePath = path.join(dataDir, 'apps', 'leasing', `${source.slug}.db`);
    fs.mkdirSync(path.dirname(satellitePath), { recursive: true });
    const satellite = new DatabaseSync(satellitePath);
    satellite.exec('CREATE TABLE restore_module_state_probe (value TEXT NOT NULL)');
    satellite.prepare('INSERT INTO restore_module_state_probe (value) VALUES (?)').run('LEASES_PAYLOAD_SENTINEL');
    satellite.close();
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const cases = [
      {
        label: 'unknown enabled module',
        code: 'RESTORE_MODULE_STATE_INVALID',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.system.enabledModules.push('ghost-module');
        }),
      },
      {
        label: 'duplicate enabled module',
        code: 'RESTORE_MODULE_STATE_INVALID',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.system.enabledModules.push(manifest.system.enabledModules[0]);
        }),
      },
      {
        label: 'missing satellite payload declaration',
        code: 'RESTORE_MODULE_PAYLOAD_INVALID',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.includedAppDbs = [];
        }),
      },
      {
        label: 'unknown satellite payload declaration',
        code: 'RESTORE_MODULE_PAYLOAD_INVALID',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.includedAppDbs.push('ghost-module');
        }),
      },
      {
        label: 'missing satellite schema metadata',
        code: 'RESTORE_MODULE_SCHEMA_UNSUPPORTED',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          delete manifest.databases.leases;
        }),
      },
      {
        label: 'newer unsupported satellite schema',
        code: 'RESTORE_MODULE_SCHEMA_UNSUPPORTED',
        archive: rewriteManifest(backup.buffer, (manifest) => {
          manifest.databases.leases.schemaVersion = 999999;
        }),
      },
    ];
    const unknownPayloadEntries = [...parseZipBuffer(backup.buffer).entries()];
    unknownPayloadEntries.push(['apps/ghost-module.db', Buffer.from('unknown payload')]);
    cases.push({
      label: 'unknown satellite database payload',
      code: 'RESTORE_MODULE_PAYLOAD_INVALID',
      archive: createZipBuffer(unknownPayloadEntries.map(([name, data]) => ({ name, data }))),
    });

    const snapshot = () => ({
      systems: catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(),
      erpIdentities: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
      moduleIdentities: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
      generations: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_path_generations').get().count,
      systemFiles: fs.readdirSync(catalog.systemsDir).sort(),
      erpDirectories: fs.readdirSync(path.join(dataDir, 'erps')).sort(),
    });
    const before = snapshot();
    for (const [index, entry] of cases.entries()) {
      assert.throws(
        () => catalog.restoreSystemFromZip(
          entry.archive,
          { operation: 'restore_as_new', nameOverride: `Rejected Module State ${index}` },
          'admin'
        ),
        (error) => error?.code === entry.code,
        entry.label
      );
      assert.deepEqual(snapshot(), before, `${entry.label}: rejection must precede target reservation/publication`);
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new retains a disabled module payload without enabling the module', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-disabled-module-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Disabled Restore Module Source', provisionModulesNow: false }, 'admin');
    const satellitePath = path.join(dataDir, 'apps', 'leasing', `${source.slug}.db`);
    fs.mkdirSync(path.dirname(satellitePath), { recursive: true });
    const satellite = new DatabaseSync(satellitePath);
    satellite.exec('CREATE TABLE restore_disabled_module_probe (value TEXT NOT NULL)');
    satellite.prepare('INSERT INTO restore_disabled_module_probe (value) VALUES (?)').run('DISABLED_LEASES_SENTINEL');
    satellite.close();
    catalog.catalogDb.prepare('UPDATE systems SET enabled_modules_json = ? WHERE id = ?')
      .run(JSON.stringify(['loans', 'stock', 'payroll']), source.id);
    catalog.catalogDb.prepare("UPDATE erp_modules SET status = 'disabled' WHERE erp_guid = ? AND module_type = 'leases'")
      .run(source.erpGuid);
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(catalog);

    const restored = catalog.restoreSystemFromZip(
      backup.buffer,
      { operation: 'restore_as_new', nameOverride: 'Disabled Module Restored' },
      'admin'
    );
    assert.equal(restored.system.enabledModules.includes('leases'), false);
    const restoredLeases = restored.system.modules.find((module) => module.moduleType === 'leases');
    assert.equal(restoredLeases.status, 'disabled');
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_module_identities WHERE module_guid = ?')
        .get(restoredLeases.moduleGuid).lifecycle_state,
      'ACTIVE'
    );
    const restoredSatellitePath = path.join(dataDir, restoredLeases.dbFilename);
    const restoredSatellite = new DatabaseSync(restoredSatellitePath);
    try {
      assert.equal(
        restoredSatellite.prepare('SELECT value FROM restore_disabled_module_probe').get().value,
        'DISABLED_LEASES_SENTINEL',
        'a disabled but present satellite payload is retained as data without changing enablement'
      );
    } finally {
      restoredSatellite.close();
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('restore-as-new rolls back published target and tombstones its fresh identities after late failure', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-rollback-late-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Restore Rollback Source', provisionModulesNow: false }, 'admin');
    const unrelated = catalog.createSystem({ name: 'Unrelated Restore Rollback Tenant', provisionModulesNow: false }, 'admin');
    const unrelatedBefore = captureUnrelatedTenantState(catalog, dataDir, unrelated);
    installTestCatalogIdentityRegistry(catalog);
    const sourceAttachments = path.join(dataDir, 'systems', source.attachmentsDirname);
    fs.mkdirSync(sourceAttachments, { recursive: true });
    fs.writeFileSync(path.join(sourceAttachments, 'restore-rollback-attachment.bin'), 'SOURCE_ATTACHMENT');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const sourceBooksPath = path.join(dataDir, 'systems', source.dbFilename);
    const sourceBooksBefore = fs.readFileSync(sourceBooksPath);
    const sourceErpIdentityBefore = { ...catalog.catalogDb.prepare(
      'SELECT * FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(source.erpGuid) };
    const sourceModuleIdentitiesBefore = catalog.catalogDb.prepare(
      'SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
    ).all(source.erpGuid).map((row) => ({ ...row }));
    const beforeSystemIds = catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort();
    const beforeSystemFiles = fs.readdirSync(catalog.systemsDir).sort();
    const beforeErpDirectories = fs.readdirSync(path.join(dataDir, 'erps')).sort();
    catalog.catalogDb.exec(`
      CREATE TRIGGER test_inject_restore_activation_failure
      BEFORE UPDATE OF lifecycle_state ON catalog_path_generations
      WHEN NEW.lifecycle_state = 'active'
      BEGIN
        SELECT RAISE(ABORT, 'INJECTED_RESTORE_ACTIVATION_FAILURE');
      END;
    `);
    assert.throws(
      () => catalog.restoreSystemFromZip(
        backup.buffer,
        { operation: 'restore_as_new', nameOverride: 'Restore Rollback Target' },
        'admin'
      ),
      /INJECTED_RESTORE_ACTIVATION_FAILURE/
    );
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(), beforeSystemIds);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeSystemFiles);
    assert.deepEqual(fs.readdirSync(path.join(dataDir, 'erps')).sort(), beforeErpDirectories);
    
    assert.deepEqual(
      { ...catalog.catalogDb.prepare('SELECT * FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid) },
      sourceErpIdentityBefore
    );
    assert.deepEqual(
      catalog.catalogDb.prepare('SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type')
        .all(source.erpGuid).map((row) => ({ ...row })),
      sourceModuleIdentitiesBefore
    );
    const failedIdentity = catalog.catalogDb.prepare(
      "SELECT erp_guid, lifecycle_state FROM catalog_erp_identities WHERE lifecycle_state = 'TOMBSTONED' ORDER BY rowid DESC LIMIT 1"
    ).get();
    assert.equal(failedIdentity?.lifecycle_state, 'TOMBSTONED');
    assertUnrelatedTenantUnchanged(catalog, dataDir, unrelated, unrelatedBefore);
    assert.equal(
      catalog.catalogDb.prepare(
        "SELECT COUNT(*) AS count FROM catalog_module_identities WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
      ).get(failedIdentity.erp_guid).count,
      0
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('restore-as-new preserves unowned attachment content and requires manual repair after unsafe rollback', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-rollback-unowned-')));
  let catalog = null;
  try {
    catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({ name: 'Restore Unowned Source', provisionModulesNow: false }, 'admin');
    const unrelated = catalog.createSystem({ name: 'Unrelated Restore Unowned Tenant', provisionModulesNow: false }, 'admin');
    const unrelatedBefore = captureUnrelatedTenantState(catalog, dataDir, unrelated);
    installTestCatalogIdentityRegistry(catalog);
    const sourceAttachments = path.join(dataDir, 'systems', source.attachmentsDirname);
    fs.mkdirSync(sourceAttachments, { recursive: true });
    fs.writeFileSync(path.join(sourceAttachments, 'restore-unowned-attachment.bin'), 'SOURCE_ATTACHMENT');
    const backup = catalog.backupSystemDatabase(source.id, 'admin');
    const sourceBooksPath = path.join(dataDir, 'systems', source.dbFilename);
    const sourceBooksBefore = fs.readFileSync(sourceBooksPath);
    const beforeSystemIds = catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort();
    const originalWrite = fs.writeFileSync;
    let injected = false;
    let unownedPath = '';
    fs.writeFileSync = function (targetPath, data, options) {
      if (!injected && String(targetPath).endsWith('restore-unowned-attachment.bin')) {
        injected = true;
        unownedPath = path.join(path.dirname(targetPath), 'unowned-after-preflight.txt');
        originalWrite.call(this, unownedPath, 'DO_NOT_DELETE');
        throw new Error('INJECTED_RESTORE_ATTACHMENT_PUBLICATION_FAILURE');
      }
      return originalWrite.call(this, targetPath, data, options);
    };
    try {
      assert.throws(
        () => catalog.restoreSystemFromZip(
          backup.buffer,
          { operation: 'restore_as_new', nameOverride: 'Restore Unowned Target' },
          'admin'
        ),
        /INJECTED_RESTORE_ATTACHMENT_PUBLICATION_FAILURE/
      );
    } finally {
      fs.writeFileSync = originalWrite;
    }
    assert.equal(injected, true);
    assert.equal(fs.readFileSync(unownedPath, 'utf8'), 'DO_NOT_DELETE');
    
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(), beforeSystemIds);
    const repairGeneration = catalog.catalogDb.prepare(
      "SELECT lifecycle_state FROM catalog_path_generations WHERE lifecycle_state = 'manual_repair' ORDER BY rowid DESC LIMIT 1"
    ).get();
    assert.equal(repairGeneration?.lifecycle_state, 'manual_repair');
    assertUnrelatedTenantUnchanged(catalog, dataDir, unrelated, unrelatedBefore);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('restore-as-new cleans target-allocation and Books-publication failures before identity publication', async (t) => {
  for (const failurePoint of ['target-allocation', 'books-publication']) {
    const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `entry-restore-rollback-early-${failurePoint}-`)));
    let catalog = null;
    try {
      catalog = createTestCatalog(dataDir, { skipAutoSeed: true });
      const source = catalog.createSystem({ name: `Restore Early Source ${failurePoint}`, provisionModulesNow: false }, 'admin');
      const unrelated = catalog.createSystem({ name: `Restore Early Unrelated ${failurePoint}`, provisionModulesNow: false }, 'admin');
      const unrelatedBefore = captureUnrelatedTenantState(catalog, dataDir, unrelated);
      installTestCatalogIdentityRegistry(catalog);
      const backup = catalog.backupSystemDatabase(source.id, 'admin');
      const targetName = `Restore Early Failure ${failurePoint}`;
      const targetSlug = targetName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const beforeSystems = catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort();
      const beforeSystemFiles = fs.readdirSync(catalog.systemsDir).sort();
      const beforeErpDirectories = fs.readdirSync(path.join(dataDir, 'erps')).sort();
      const beforeIdentityCounts = {
        erp: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
        modules: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
      };
      let injected = false;
      const originalMkdir = fs.mkdirSync;
      const originalWrite = fs.writeFileSync;
      if (failurePoint === 'target-allocation') {
        fs.mkdirSync = function (targetPath, options) {
          if (!injected && path.resolve(String(targetPath)) === path.join(dataDir, 'systems', targetSlug)) {
            injected = true;
            throw new Error('INJECTED_RESTORE_TARGET_ALLOCATION_FAILURE');
          }
          return originalMkdir.call(this, targetPath, options);
        };
      } else {
        fs.writeFileSync = function (targetPath, data, options) {
          if (!injected && path.resolve(String(targetPath)) === path.join(dataDir, 'systems', `${targetSlug}.db`)) {
            injected = true;
            throw new Error('INJECTED_RESTORE_BOOKS_PUBLICATION_FAILURE');
          }
          return originalWrite.call(this, targetPath, data, options);
        };
      }
      try {
        assert.throws(
          () => catalog.restoreSystemFromZip(
            backup.buffer,
            { operation: 'restore_as_new', nameOverride: targetName },
            'admin'
          ),
          new RegExp(`INJECTED_RESTORE_${failurePoint === 'target-allocation' ? 'TARGET_ALLOCATION' : 'BOOKS_PUBLICATION'}_FAILURE`)
        );
      } finally {
        fs.mkdirSync = originalMkdir;
        fs.writeFileSync = originalWrite;
      }
      assert.equal(injected, true);
      assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(), beforeSystems);
      assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeSystemFiles);
      assert.deepEqual(fs.readdirSync(path.join(dataDir, 'erps')).sort(), beforeErpDirectories);
      assert.deepEqual({
        erp: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
        modules: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
      }, beforeIdentityCounts);
      assertUnrelatedTenantUnchanged(catalog, dataDir, unrelated, unrelatedBefore);
    } finally {
      await catalog?.closeAll();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
});
