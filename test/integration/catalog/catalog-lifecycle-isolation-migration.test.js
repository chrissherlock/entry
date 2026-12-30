import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { applyCatalogErpIdentityMigrationV1 } from '../../../src/models/catalog/erp-identity-migration.js';
import { createCatalogMigrationOpener, openOrMigrateCatalog } from '../../../src/models/catalog/migrate-to-catalog.js';

test('Database-Per-System Catalog: separate SQLite DBs, isolated users, catalog admin, backup, archive, delete, and lossless legacy migration', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-test-'));
  let cat = null;
  let legacyDb = null;
  let migratedCat = null;
  try {
    // 1. Test fresh Catalog with 2 separate SQLite databases
    cat = createCatalog(tmpDir, { seedDefaultAdmin: true });
    const catLogin = cat.loginCatalogAdmin({ username: 'admin', password: 'admin' });
    assert.equal(catLogin.user.role, 'catalog_admin');

    const burgerSys = cat.createSystem(
      {
        name: 'Burger Van',
        currency: 'AUD',
        provisionModulesNow: false,
        initialAdmin: { username: 'sam_admin', password: 'sampassword123', displayName: 'Sam Admin' },
      },
      catLogin.user.username
    );
    const cafeSys = cat.createSystem(
      {
        name: 'Corner Cafe',
        currency: 'AUD',
        provisionModulesNow: false,
        initialAdmin: { username: 'mia_admin', password: 'miapassword123', displayName: 'Mia Admin' },
      },
      catLogin.user.username
    );
    applyCatalogErpIdentityMigrationV1(cat.catalogDb);

    // Confirm physically separate .db files exist on disk
    assert.ok(fs.existsSync(path.join(cat.systemsDir, burgerSys.dbFilename)));
    assert.ok(fs.existsSync(path.join(cat.systemsDir, cafeSys.dbFilename)));

    // Confirm complete user isolation between the two SQLite databases
    const burgerCtx = cat.getSystemContext(burgerSys.slug);
    const cafeCtx = cat.getSystemContext(cafeSys.slug);
    assert.ok(burgerCtx.auth.login({ username: 'sam_admin', password: 'sampassword123' }).user);
    assert.throws(
      () => cafeCtx.auth.login({ username: 'sam_admin', password: 'sampassword123' }),
      (err) => err instanceof LedgerError && err.status === 401
    );
    assert.ok(cafeCtx.auth.login({ username: 'mia_admin', password: 'miapassword123' }).user);

    // Backup produces a valid .zip archive bundling the SQLite .db + attachments/ + manifest.json
    fs.writeFileSync(path.join(burgerCtx.db.attachmentsDir, 'receipt-1.txt'), 'sample receipt');
    const backup = cat.backupSystemDatabase(burgerSys.id, catLogin.user.username);
    assert.ok(backup.filename.startsWith('burger-van-'));
    assert.ok(backup.filename.endsWith('.zip'));
    assert.equal(backup.buffer.subarray(0, 4).toString('hex'), '504b0304'); // PK\x03\x04 ZIP header
    const zipStr = backup.buffer.toString('latin1');
    assert.ok(zipStr.includes('burger-van.db'));
    assert.ok(zipStr.includes('attachments/receipt-1.txt'));
    assert.ok(zipStr.includes('manifest.json'));

    // Archive hides from active list; restore brings it back
    cat.setSystemArchived(cafeSys.id, true, catLogin.user.username);
    assert.equal(cat.listSystems({ includeArchived: false }).some((s) => s.id === cafeSys.id), false);
    assert.equal(cat.listSystems({ includeArchived: true }).some((s) => s.id === cafeSys.id), true);
    cat.setSystemArchived(cafeSys.id, false, catLogin.user.username);
    assert.equal(cat.listSystems({ includeArchived: false }).some((s) => s.id === cafeSys.id), true);

    // Deletion commits the Catalog intent and leaves physical cleanup to #656.
    const cafeDeletion = cat.deleteSystem(cafeSys.id, catLogin.user.username, {
      actor: {
        kind: 'catalog_admin',
        principalId: 'catalog-admin:' + catLogin.user.id,
        catalogUserId: catLogin.user.id,
        username: catLogin.user.username,
        authMethod: 'test-catalog-session',
      },
      idempotencyKey: 'catalog-lifecycle-cafe-delete',
    });
    assert.equal(cat.getSystemById(cafeSys.id), null);
    assert.equal(fs.existsSync(path.join(cat.systemsDir, cafeSys.dbFilename)), true);
    assert.equal(cat.catalogDb.prepare(
      'SELECT status FROM catalog_cleanup_jobs WHERE cleanup_job_id = ?'
    ).get(cafeDeletion.cleanupJobId).status, 'PENDING');

    // 2. Test lossless automatic migration from a legacy single ledger.db
    const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-migrate-test-'));
    try {
      const legacyPath = path.join(migDir, 'ledger.db');
      legacyDb = createDatabase(legacyPath, { seedDefaultAdmin: true });
      const legacyAuth = createAuth(legacyDb);
      const legacyLedger = createLedger(legacyDb);
      const legacyAdmin = legacyAuth.listUsers()[0];
      legacyAuth.changeMyPassword(legacyAdmin.id, {
        currentPassword: 'admin',
        newPassword: 'MySecretPassword1!',
      });
      const second = legacyLedger.createLedgerSystem({ name: 'Side Hustle', currency: 'AUD' }, legacyAdmin);
      assert.ok(second.id);
      legacyDb.close();
      legacyDb = null;

      // Make the source journal mode observable: migration must not open it
      // through createDatabase(), which changes the journal mode to WAL.
      const sourceBeforeMigration = new DatabaseSync(legacyPath);
      sourceBeforeMigration.exec('PRAGMA journal_mode = DELETE;');
      sourceBeforeMigration.close();

      // Run migration
      migratedCat = await openOrMigrateCatalog(migDir);
      // The online snapshot is retained as the pre-split backup, and the
      // original legacy database remains in its original journal mode.
      const sourceAfterMigration = new DatabaseSync(legacyPath, { readOnly: true });
      const backupAfterMigration = new DatabaseSync(path.join(migDir, 'ledger.db.pre-split.bak'), { readOnly: true });
      try {
        assert.equal(sourceAfterMigration.prepare('PRAGMA journal_mode').get().journal_mode, 'delete');
        assert.equal(backupAfterMigration.prepare('PRAGMA journal_mode').get().journal_mode, 'delete');
        assert.equal(sourceAfterMigration.prepare('SELECT COUNT(*) AS count FROM ledgers').get().count, 2);
        assert.equal(backupAfterMigration.prepare('SELECT COUNT(*) AS count FROM ledgers').get().count, 2);
      } finally {
        sourceAfterMigration.close();
        backupAfterMigration.close();
      }
      assert.ok(fs.existsSync(path.join(migDir, 'ledger.db.pre-split.bak')));
      // Existing admin password carried over into catalog_users
      const migLogin = migratedCat.loginCatalogAdmin({
        username: 'admin',
        password: 'MySecretPassword1!',
      });
      assert.equal(migLogin.user.username, 'admin');
      // Both systems exist as separate .db files
      const migratedSystems = migratedCat.listSystems({ includeArchived: true });
      assert.equal(migratedSystems.length, 2);
      for (const s of migratedSystems) {
        assert.ok(fs.existsSync(path.join(migratedCat.systemsDir, s.dbFilename)));
      }
    } finally {
      await migratedCat?.closeAll();
      legacyDb?.close();
      fs.rmSync(migDir, { recursive: true, force: true });
    }
  } finally {
    await cat?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

});

test('legacy Catalog migration snapshots committed WAL content without changing the source database', async () => {
  const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-migrate-wal-test-'));
  const legacyPath = path.join(migDir, 'ledger.db');
  let legacyDb = null;
  let migratedCat = null;
  let sourceAfterMigration = null;
  let backupAfterMigration = null;
  try {
    // Keep the writer open so committed changes remain visible through a live WAL
    // while the migration takes its online SQLite backup.
    legacyDb = createDatabase(legacyPath, { seedDefaultAdmin: true });
    const legacyAuth = createAuth(legacyDb);
    const legacyLedger = createLedger(legacyDb);
    const legacyAdmin = legacyAuth.listUsers()[0];
    legacyLedger.createLedgerSystem({ name: 'WAL Side Ledger', currency: 'AUD' }, legacyAdmin);

    const walPath = `${legacyPath}-wal`;
    assert.ok(fs.existsSync(walPath), 'expected the open legacy database to have a WAL file');
    assert.ok(fs.statSync(walPath).size > 32, 'expected committed WAL frames before migration');

    migratedCat = await openOrMigrateCatalog(migDir);
    legacyDb.close();
    legacyDb = null;

    sourceAfterMigration = new DatabaseSync(legacyPath, { readOnly: true });
    backupAfterMigration = new DatabaseSync(path.join(migDir, 'ledger.db.pre-split.bak'), {
      readOnly: true,
    });
    assert.equal(sourceAfterMigration.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(sourceAfterMigration.prepare('SELECT COUNT(*) AS count FROM ledgers').get().count, 2);
    assert.equal(backupAfterMigration.prepare('SELECT COUNT(*) AS count FROM ledgers').get().count, 2);
  } finally {
    sourceAfterMigration?.close();
    backupAfterMigration?.close();
    await migratedCat?.closeAll();
    legacyDb?.close();
    fs.rmSync(migDir, { recursive: true, force: true });
  }
});

test('legacy pre-v6 Catalog migration removes its private schema-upgrade backup artifact', async () => {
  const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-migrate-pre-v6-test-'));
  const legacyPath = path.join(migDir, 'ledger.db');
  let legacyDb = null;
  let migratedCat = null;
  try {
    legacyDb = createDatabase(legacyPath, { seedDefaultAdmin: true });
    createLedger(legacyDb).createLedgerSystem(
      { name: 'Pre-v6 Side Ledger', currency: 'AUD' },
      createAuth(legacyDb).listUsers()[0]
    );
    legacyDb.close();
    legacyDb = null;

    // Simulate a legacy schema marker while retaining a complete alpha schema.
    const legacyMarker = new DatabaseSync(legacyPath);
    try {
      legacyMarker.exec('PRAGMA user_version = 5;');
    } finally {
      legacyMarker.close();
    }

    migratedCat = await openOrMigrateCatalog(migDir);
    const migrationArtifactPattern =
      /^\.[0-9a-f-]+\.(?:legacy-snapshot\.db|migration-work\.db(?:-(?:wal|shm|journal)|\.pre-v7\.bak)?|migration-work-attachments)$/;
    const expectedArtifactNames = [
      '.01234567-89ab-4def-8123-456789abcdef.legacy-snapshot.db',
      '.01234567-89ab-4def-8123-456789abcdef.migration-work.db',
      '.01234567-89ab-4def-8123-456789abcdef.migration-work.db-wal',
      '.01234567-89ab-4def-8123-456789abcdef.migration-work.db-shm',
      '.01234567-89ab-4def-8123-456789abcdef.migration-work.db-journal',
      '.01234567-89ab-4def-8123-456789abcdef.migration-work.db.pre-v7.bak',
      '.01234567-89ab-4def-8123-456789abcdef.migration-work-attachments',
    ];
    assert.ok(expectedArtifactNames.every((name) => migrationArtifactPattern.test(name)));
    assert.equal(migrationArtifactPattern.test('unrelated-file.db'), false);

    const leakedArtifacts = fs.readdirSync(migDir).filter((name) => migrationArtifactPattern.test(name));
    assert.deepEqual(leakedArtifacts, [], 'all private migration working artifacts must be removed');
    assert.equal(migratedCat.listSystems({ includeArchived: true }).length, 2);
    assert.ok(fs.existsSync(path.join(migDir, 'ledger.db.pre-split.bak')));
  } finally {
    await migratedCat?.closeAll();
    legacyDb?.close();
    fs.rmSync(migDir, { recursive: true, force: true });
  }
});


test('legacy Catalog migration rejects a dangling symlink at a private working artifact path', async () => {
  const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-migrate-dangling-symlink-test-'));
  const legacyPath = path.join(migDir, 'ledger.db');
  const migrationId = '01234567-89ab-4def-8123-456789abcdef';
  const danglingSymlinkPath = path.join(
    migDir,
    `.${migrationId}.migration-work.db.pre-v7.bak`
  );
  let legacyDb = null;
  try {
    legacyDb = createDatabase(legacyPath, { seedDefaultAdmin: true });
    createLedger(legacyDb).createLedgerSystem(
      { name: 'Symlink Guard Side Ledger', currency: 'AUD' },
      createAuth(legacyDb).listUsers()[0]
    );
    legacyDb.close();
    legacyDb = null;

    fs.symlinkSync(path.join(migDir, 'missing-migration-artifact-target'), danglingSymlinkPath);
    const originalRandomUUID = crypto.randomUUID;
    try {
      crypto.randomUUID = () => migrationId;
      await assert.rejects(
        openOrMigrateCatalog(migDir),
        /symbolic link|working path already exists/i
      );
    } finally {
      crypto.randomUUID = originalRandomUUID;
    }

    assert.equal(fs.lstatSync(danglingSymlinkPath).isSymbolicLink(), true);
    assert.equal(fs.existsSync(path.join(migDir, 'catalog.db')), false);
    assert.equal(fs.existsSync(path.join(migDir, 'ledger.db.pre-split.bak')), false);
    assert.equal(
      fs.existsSync(path.join(migDir, '.legacy-catalog-migration.json')),
      false,
      'preflight rejection must not leave a migration-in-progress marker'
    );
    const sourceCheck = new DatabaseSync(legacyPath, { readOnly: true });
    try {
      assert.equal(sourceCheck.prepare('SELECT COUNT(*) AS count FROM ledgers').get().count, 2);
    } finally {
      sourceCheck.close();
    }
  } finally {
    legacyDb?.close();
    fs.rmSync(migDir, { recursive: true, force: true });
  }
});


test('Catalog migration failures at injected checkpoints remain incomplete after restart', async () => {
  const failureCases = [
    { checkpoint: 'after-backup-publication' },
    { checkpoint: 'after-catalog-creation' },
    { checkpoint: 'after-tenant-database-copy', firstLedgerOnly: true },
    { checkpoint: 'after-tenant-attachment-copy', firstLedgerOnly: true },
    { checkpoint: 'after-tenant-pruning', firstLedgerOnly: true },
    { checkpoint: 'after-tenant-registration', firstLedgerOnly: true },
    { checkpoint: 'after-working-artifact-cleanup' },
    { checkpoint: 'before-completion-publication' },
  ];

  // Construct the expensive legacy Books fixture once. Each failure case gets
  // an isolated byte-for-byte copy after SQLite has closed and checkpointed it,
  // so migration mutations from one injected failure cannot affect another.
  const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-migrate-failure-fixture-'));
  const fixturePath = path.join(fixtureDir, 'ledger.db');
  let fixtureDb = null;
  let firstLedgerId;
  try {
    fixtureDb = createDatabase(fixturePath, { seedDefaultAdmin: true });
    const ledgerApi = createLedger(fixtureDb);
    const admin = createAuth(fixtureDb).listUsers()[0];
    ledgerApi.createLedgerSystem({ name: 'Failure Restart Side Ledger', currency: 'AUD' }, admin);
    firstLedgerId = Number(
      fixtureDb.prepare('SELECT id FROM ledgers ORDER BY id ASC LIMIT 1').get().id
    );
    fixtureDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    fixtureDb.close();
    fixtureDb = null;

    for (const failureCase of failureCases) {
      const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-migrate-failure-restart-test-'));
      const legacyPath = path.join(migDir, 'ledger.db');
      try {
        fs.copyFileSync(fixturePath, legacyPath, fs.constants.COPYFILE_EXCL);

        let injected = false;
        let catalogCloseCount = 0;
        const openWithInjectedFailure = createCatalogMigrationOpener({
          createCatalogInstance(...args) {
            const catalog = createCatalog(...args);
            const closeAll = catalog.closeAll.bind(catalog);
            catalog.closeAll = async () => {
              catalogCloseCount += 1;
              await closeAll();
            };
            return catalog;
          },
          onCheckpoint(name, details) {
            if (
              name === failureCase.checkpoint &&
              (!failureCase.firstLedgerOnly || Number(details.ledgerId) === firstLedgerId)
            ) {
              injected = true;
              throw new Error(`injected migration failure at ${name}`);
            }
          },
        });
  
        await assert.rejects(
          openWithInjectedFailure(migDir),
          new RegExp(`injected migration failure at ${failureCase.checkpoint}`)
        );
        assert.equal(injected, true, `expected checkpoint ${failureCase.checkpoint} to be reached`);
        assert.equal(
          catalogCloseCount,
          failureCase.checkpoint === 'after-backup-publication' ? 0 : 1,
          'a Catalog created by a failed migration must be closed exactly once'
        );
  
        const statePath = path.join(migDir, '.legacy-catalog-migration.json');
        const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        assert.equal(state.version, 1);
        assert.equal(state.status, 'in_progress');
        assert.equal(typeof state.migrationId, 'string');
        assert.ok(state.migrationId.length > 0);
  
        await assert.rejects(
          openOrMigrateCatalog(migDir),
          /Legacy Catalog migration is incomplete or invalid; recovery is required before startup/
        );
  
      } finally {
        fs.rmSync(migDir, { recursive: true, force: true });
      }
    }
  } finally {
    fixtureDb?.close();
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  }
});
