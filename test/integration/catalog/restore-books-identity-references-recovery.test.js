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

const RESTORE_BOOTSTRAP_CREDENTIALS = Object.freeze({
  bootstrapAdminUsername: 'restore-test-admin',
  bootstrapAdminPassword: 'RestoreBootstrapPassword123!',
});

function restoreSystemFromZip(catalog, archive, options, actorUsername = 'admin') {
  const restoreOptions = options?.operation === 'restore_as_new'
    ? { ...RESTORE_BOOTSTRAP_CREDENTIALS, ...options }
    : options;
  return catalog.restoreSystemFromZip(archive, restoreOptions, actorUsername);
}

function reservedGenerationTargetPath(catalog, dataDir, targetRole) {
  const row = catalog.catalogDb.prepare(
    'SELECT generation_id AS generationId, erp_guid AS erpGuid FROM catalog_path_generations ORDER BY rowid DESC LIMIT 1'
  ).get();
  assert.ok(row, 'restore must reserve a path generation before touching target storage');
  const generation = catalog.pathReservations.read({
    generationId: row.generationId,
    erpGuid: row.erpGuid,
  });
  const claim = generation?.claims.find((entry) => entry.targetRole === targetRole);
  assert.ok(claim, `restore generation must reserve the ${targetRole} path`);
  return path.resolve(fs.realpathSync(dataDir), ...claim.relativePath.split('/'));
}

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
      () => restoreSystemFromZip(catalog, 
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
      () => restoreSystemFromZip(catalog, 
        backup.buffer,
        { operation: 'overwrite_same_tenant', overwriteSystemId: source.id },
        'admin'
      ),
      (error) => error.status === 404
    );

    const restored = restoreSystemFromZip(catalog, 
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
      // Archive provenance and clone intent are not restore operations.
      { operation: 'backup_snapshot' },
      { operation: 'clone_as_new' },
      { operation: 'unknown_operation' },
    ];
    for (const request of invalidRequests) {
      assert.throws(
        () => restoreSystemFromZip(catalog, backup.buffer, request, 'admin'),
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
        () => restoreSystemFromZip(catalog, 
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

    const restored = restoreSystemFromZip(catalog, 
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
    installTestCatalogIdentityRegistry(catalog);
    const unrelated = catalog.createSystem({ name: 'Unrelated Restore Rollback Tenant', provisionModulesNow: false }, 'admin');
    const unrelatedBefore = captureUnrelatedTenantState(catalog, dataDir, unrelated);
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
      () => restoreSystemFromZip(catalog, 
        backup.buffer,
        { operation: 'restore_as_new', nameOverride: 'Restore Rollback Target' },
        'admin'
      ),
      /INJECTED_RESTORE_ACTIVATION_FAILURE/
    );
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(), beforeSystemIds);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeSystemFiles);
    assert.deepEqual(fs.readdirSync(path.join(dataDir, 'erps')).sort(), beforeErpDirectories);
    assert.deepEqual(fs.readFileSync(sourceBooksPath), sourceBooksBefore);
    assert.equal(fs.readFileSync(path.join(sourceAttachments, 'restore-rollback-attachment.bin'), 'utf8'), 'SOURCE_ATTACHMENT');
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
    const failedGenerationRow = catalog.catalogDb.prepare(
      'SELECT generation_id AS generationId, lifecycle_state FROM catalog_path_generations WHERE erp_guid = ?'
    ).get(failedIdentity.erp_guid);
    assert.equal(failedGenerationRow.lifecycle_state, 'retired');
    const failedGeneration = catalog.pathReservations.read({
      generationId: failedGenerationRow.generationId,
      erpGuid: failedIdentity.erp_guid,
    });
    assert.ok(failedGeneration.claims.every((claim) => claim.state === 'released'));
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

