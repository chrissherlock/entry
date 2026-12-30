import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createTestCatalog as createCatalog, installTestCatalogIdentityRegistry } from '../../helpers/catalog-identity.js';
import { createZipBuffer, parseZipBuffer } from '../../../src/models/catalog/catalog.js';
import { auditCatalogStorageTargets } from '../../../scripts/catalog-storage-trust.mjs';
import { openLeasingDatabase } from '../../../apps/leasing/db.js';

const restoreDebugEnabled = process.env.ENTRY_RESTORE_DEBUG === '1';
const restoreDebug = (phase, details = {}) => {
  if (!restoreDebugEnabled) return;
  const memory = process.memoryUsage();
  console.error('[restore-debug]', JSON.stringify({
    phase,
    at: new Date().toISOString(),
    rssMiB: Math.round(memory.rss / 1024 / 1024),
    heapUsedMiB: Math.round(memory.heapUsed / 1024 / 1024),
    externalMiB: Math.round(memory.external / 1024 / 1024),
    arrayBuffersMiB: Math.round(memory.arrayBuffers / 1024 / 1024),
    ...details,
  }));
};

test.beforeEach((context) => restoreDebug('test:start', { test: context.name }));
test.afterEach((context) => restoreDebug('test:end', { test: context.name }));

test('Database-Per-System Catalog backup (.zip) and restoreSystemFromZip round-trip DB + attachments', async () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-zip-restore-test-')));
  let cat = null;
  const previousUmask = process.umask(0o027);
  try {
    cat = createCatalog(tmpDir, {
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir: tmpDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          return auditCatalogStorageTargets({
            dataDir: tmpDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
    });
    assert.equal(process.umask(), 0o077, 'mandatory-trust Catalog creation must strengthen a permissive inherited umask');
    assert.equal(fs.statSync(cat.systemsDir).mode & 0o077, 0);
    assert.equal(fs.statSync(path.join(tmpDir, 'backups')).mode & 0o077, 0);
    const srcSys = cat.createSystem({ name: 'Coffee Cart', currency: 'AUD', provisionModulesNow: false }, 'admin');
    assert.ok(srcSys.pathGenerationId);
    assert.equal(cat.pathReservations.read({ generationId: srcSys.pathGenerationId, erpGuid: srcSys.erpGuid }).lifecycleState, 'active');
    const srcCtx = cat.getSystemContext(srcSys.slug);
    const srcAdmin = srcCtx.auth.listUsers()[0];
    cat.provisionErpModules(srcSys.id, ['leases'], 'admin');
    const sourceLeasingPath = path.join(tmpDir, 'apps', 'leasing', `${srcSys.slug}.db`);
    const sourceLeasingDb = openLeasingDatabase(sourceLeasingPath);
    sourceLeasingDb.prepare(
      "INSERT INTO novated_packaging_profiles (entity_id, ledger_id, employee_name, employer_name, provider_name, account_reference, pay_frequency) VALUES ('default', 1, 'Backup employee', 'Backup employer', 'FleetCo', 'BACKUP-LEASE-001', 'FORTNIGHTLY')"
    ).run();
    sourceLeasingDb.close();
    const accounts = srcCtx.ledger.listAccounts();
    const cash = accounts.find((a) => a.code === '1000');
    const sales = accounts.find((a) => a.code === '4000');

    srcCtx.ledger.createJournalEntry(
      {
        entryDate: '2026-08-01',
        description: 'Morning espresso sales',
        lines: [
          { accountId: cash.id, debit: '250.00' },
          { accountId: sales.id, credit: '250.00' },
        ],
      },
      1,
      srcAdmin
    );

    // Write a sample receipt attachment into Coffee Cart's isolated attachments folder
    const srcAttDir = path.join(cat.systemsDir, srcSys.attachmentsDirname);
    fs.mkdirSync(srcAttDir, { recursive: true });
    const sampleReceipt = Buffer.from('RECEIPT-BYTES-001-COFFEE-CART', 'utf8');
    fs.writeFileSync(path.join(srcAttDir, 'receipt-001.bin'), sampleReceipt);

    // 1. Create .zip backup
    const backup = cat.backupSystemDatabase(srcSys.id, 'admin');
    const otherSource = cat.createSystem({ name: 'Different Backup Source', provisionModulesNow: false }, 'admin');
    const otherBackup = cat.backupSystemDatabase(otherSource.id, 'admin');
    installTestCatalogIdentityRegistry(cat);
    assert.ok(backup.filename.endsWith('.zip'));
    assert.ok(backup.buffer.length > 100);

    // 2. Restore as a brand-new system (auto-appends "(Restored)" when name collides)
    const restoreKey = 'restore-idempotency-key';
    const restoredNew = cat.restoreSystemFromZip(backup.buffer, { operation: 'restore_as_new', bootstrapAdminUsername: 'restored-bootstrap', bootstrapAdminPassword: 'RestoreBootstrapPassword123!', provisioningOperationKey: restoreKey }, 'admin');
    assert.equal(restoredNew.mode, 'new');
    assert.equal(restoredNew.system.name, 'Coffee Cart (Restored)');
    assert.notEqual(restoredNew.system.erpGuid, srcSys.erpGuid,
      'restore-as-new must allocate a fresh canonical ERP identity');
    const sourceErpIdentityDb = new DatabaseSync(path.join(tmpDir, srcSys.erpDbFilename), { readOnly: true });
    const restoredErpIdentityDb = new DatabaseSync(path.join(tmpDir, restoredNew.system.erpDbFilename), { readOnly: true });
    try {
      assert.equal(sourceErpIdentityDb.prepare('SELECT erp_guid FROM erp_metadata WHERE id = 1').get().erp_guid, srcSys.erpGuid);
      assert.equal(restoredErpIdentityDb.prepare('SELECT erp_guid FROM erp_metadata WHERE id = 1').get().erp_guid, restoredNew.system.erpGuid,
        'the staged restore must rebind embedded ERP metadata before publication');
    } finally {
      sourceErpIdentityDb.close();
      restoredErpIdentityDb.close();
    }
    assert.ok(restoredNew.system.pathGenerationId);
    assert.notEqual(restoredNew.system.pathGenerationId, srcSys.pathGenerationId);
    assert.equal(cat.pathReservations.read({ generationId: restoredNew.system.pathGenerationId, erpGuid: restoredNew.system.erpGuid }).lifecycleState, 'active');
    const restoredGeneration = cat.pathReservations.read({ generationId: restoredNew.system.pathGenerationId, erpGuid: restoredNew.system.erpGuid });
    assert.ok(restoredGeneration.claims.some((claim) => claim.relativePath === `apps/leasing/${restoredNew.system.slug}.db`));
    assert.equal(restoredNew.attachmentsRestored, 1);

    const replayedRestore = cat.restoreSystemFromZip(
      backup.buffer,
      { operation: 'restore_as_new', bootstrapAdminUsername: 'restored-bootstrap', bootstrapAdminPassword: 'RestoreBootstrapPassword123!', provisioningOperationKey: restoreKey },
      'admin'
    );
    assert.equal(replayedRestore.system.id, restoredNew.system.id);
    assert.equal(replayedRestore.operationAlreadyCompleted, true);
    restoreDebug('rollback-test:before-restore', { backupBytes: backup.buffer.length });
    assert.throws(
      () => cat.restoreSystemFromZip(
        backup.buffer,
        { operation: 'restore_as_new', bootstrapAdminUsername: 'restored-bootstrap', bootstrapAdminPassword: 'DifferentRestorePassword123!', provisioningOperationKey: restoreKey },
        'admin'
      ),
      (error) => error.code === 'IDEMPOTENCY_CREDENTIAL_MISMATCH',
      'restore replay must not accept a different bootstrap password',
    );

    assert.throws(
      () => cat.restoreSystemFromZip(
        otherBackup.buffer,
        { operation: 'restore_as_new', bootstrapAdminUsername: 'restored-bootstrap', bootstrapAdminPassword: 'RestoreBootstrapPassword123!', provisioningOperationKey: restoreKey },
        'admin'
      ),
      (error) => error.code === 'IDEMPOTENCY_KEY_REUSED',
      'the same restore key cannot be reused for a different archive',
    );

    const newCtx = cat.getSystemContext(restoredNew.system.slug);
    assert.equal(
      newCtx.erpStore.db.prepare('SELECT erp_guid FROM erp_metadata WHERE id = 1').get().erp_guid,
      restoredNew.system.erpGuid,
      'ordinary final attachment must verify the freshly rebound restore identity without a creation capability',
    );
    const newEntries = newCtx.ledger.listJournalEntries(1);
    assert.equal(newEntries.length, 1);
    assert.equal(newEntries[0].description, 'Morning espresso sales');
    const newCash = newCtx.ledger.getSummary(1).accounts.find((a) => a.code === '1000');
    assert.equal(newCash.balanceCents, 25000);
    const restoredLeasingDb = openLeasingDatabase(
      path.join(tmpDir, 'apps', 'leasing', `${restoredNew.system.slug}.db`)
    );
    try {
      const restoredProfile = restoredLeasingDb.prepare(
        "SELECT employee_name, account_reference FROM novated_packaging_profiles WHERE account_reference = 'BACKUP-LEASE-001'"
      ).get();
      assert.equal(restoredProfile.employee_name, 'Backup employee');
      assert.equal(restoredProfile.account_reference, 'BACKUP-LEASE-001');
    } finally {
      restoredLeasingDb.close();
    }

    // Attachment restored byte-for-byte in isolated folder
    const newAttPath = path.join(
      cat.systemsDir,
      restoredNew.system.attachmentsDirname,
      'receipt-001.bin'
    );
    assert.equal(fs.existsSync(newAttPath), true);
    assert.deepEqual(fs.readFileSync(newAttPath), sampleReceipt);

    // 3. Overwrite an existing system and verify .pre-restore safety backup is created
    // Same-tenant overwrite must use an archive exported from the ACTIVE target.
    const targetSys = srcSys;
    const overwritten = cat.restoreSystemFromZip(
      backup.buffer,
      { operation: 'overwrite_same_tenant', overwriteSystemId: targetSys.id },
      'admin'
    );
    assert.equal(overwritten.mode, 'overwrite');
    assert.equal(overwritten.system.id, targetSys.id);
    assert.equal(overwritten.system.erpGuid, targetSys.erpGuid,
      'same-tenant disaster recovery must preserve the existing canonical ERP identity');
    const overwrittenErpIdentityDb = new DatabaseSync(path.join(tmpDir, targetSys.erpDbFilename), { readOnly: true });
    try {
      assert.equal(overwrittenErpIdentityDb.prepare('SELECT erp_guid FROM erp_metadata WHERE id = 1').get().erp_guid, targetSys.erpGuid);
      assert.equal(
        cat.catalogDb.prepare("SELECT COUNT(*) AS count FROM catalog_erp_identities WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'")
          .get(targetSys.erpGuid).count,
        1,
        'same-tenant overwrite must retain exactly one ACTIVE Catalog owner for the ERP identity',
      );
    } finally {
      overwrittenErpIdentityDb.close();
    }
    assert.equal(overwritten.system.pathGenerationId, targetSys.pathGenerationId, 'restore-overwrite must retain the target generation for #783 fencing');
    assert.equal(cat.pathReservations.read({ generationId: targetSys.pathGenerationId, erpGuid: targetSys.erpGuid }).lifecycleState, 'active');
    assert.equal(cat.pathReservations.readMutationClaim({ generationId: targetSys.pathGenerationId }).ownerId, null, 'successful overwrite must release its exclusive mutation claim');
    const targetCtx = cat.getSystemContext(targetSys.slug);
    assert.equal(
      targetCtx.erpStore.db.prepare('SELECT erp_guid FROM erp_metadata WHERE id = 1').get().erp_guid,
      targetSys.erpGuid,
      'same-tenant overwrite must preserve the exact active Catalog ERP identity on ordinary reopen',
    );
    assert.equal(targetCtx.ledger.listJournalEntries(1).length, 1);
    const overwrittenLeasingDb = openLeasingDatabase(
      path.join(tmpDir, 'apps', 'leasing', `${targetSys.slug}.db`)
    );
    try {
      assert.equal(
        overwrittenLeasingDb.prepare(
          "SELECT COUNT(*) AS c FROM novated_packaging_profiles WHERE account_reference = 'BACKUP-LEASE-001'"
        ).get().c,
        1,
        'overwrite restore must replace the canonical Leasing database too'
      );
    } finally {
      overwrittenLeasingDb.close();
    }
    const bakFiles = fs
      .readdirSync(cat.systemsDir)
      .filter((f) => f.startsWith(`${targetSys.dbFilename}.pre-restore-`));
    assert.equal(bakFiles.length, 1);

  } finally {
    await cat?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('restore-overwrite rejects a different tenant identity before changing target files', async () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-identity-mismatch-')));
  let cat = null;
  try {
    cat = createCatalog(tmpDir, { skipAutoSeed: true });
    const source = cat.createSystem({ name: 'Identity Source', provisionModulesNow: false }, 'admin');
    const target = cat.createSystem({ name: 'Identity Target', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(cat);
    const targetBooksPath = path.join(tmpDir, 'systems', target.dbFilename);
    const targetErpPath = path.join(tmpDir, target.erpDbFilename);
    const beforeBooks = fs.readFileSync(targetBooksPath);
    const beforeErp = fs.readFileSync(targetErpPath);

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { operation: 'overwrite_same_tenant', overwriteSystemId: target.id }, 'admin'),
      (error) => error.code === 'RESTORE_IDENTITY_MISMATCH'
    );
    assert.deepEqual(fs.readFileSync(targetBooksPath), beforeBooks);
    assert.deepEqual(fs.readFileSync(targetErpPath), beforeErp);
    assert.ok(cat.getSystemById(target.id), 'the ACTIVE target Catalog row must remain');
    assert.equal(
      fs.readdirSync(cat.systemsDir).some((name) => name.startsWith(`${target.dbFilename}.pre-restore-`)),
      false,
      'identity mismatch must be rejected before a recovery snapshot or target replacement'
    );
  } finally {
    await cat?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});




test('restore rejects a ZIP entry checksum mismatch before changing the target', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-checksum-')));
  let cat = null;
  try {
    cat = createCatalog(dataDir, { skipAutoSeed: true });
    const target = cat.createSystem({ name: 'Checksum Target', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(cat);
    cat.closeSystemContext(target.slug);
    const booksPath = path.join(dataDir, 'systems', target.dbFilename);
    const booksBefore = fs.readFileSync(booksPath);
    const attachmentsDir = path.join(cat.systemsDir, target.attachmentsDirname);
    fs.mkdirSync(attachmentsDir, { recursive: true });
    const sentinel = path.join(attachmentsDir, 'keep-before-checksum-rejection.txt');
    fs.writeFileSync(sentinel, 'prior attachment state');

    const corrupted = Buffer.from(backup.buffer);
    const eocdMin = Math.max(0, corrupted.length - 65557);
    let eocd = -1;
    for (let offset = corrupted.length - 22; offset >= eocdMin; offset -= 1) {
      if (corrupted.readUInt32LE(offset) === 0x06054b50) { eocd = offset; break; }
    }
    assert.notEqual(eocd, -1, 'backup must contain a ZIP end-of-central-directory record');
    const entryCount = corrupted.readUInt16LE(eocd + 10);
    let cursor = corrupted.readUInt32LE(eocd + 16);
    let changed = false;
    for (let index = 0; index < entryCount; index += 1) {
      assert.equal(corrupted.readUInt32LE(cursor), 0x02014b50, 'central directory entry must be valid');
      const nameLength = corrupted.readUInt16LE(cursor + 28);
      const extraLength = corrupted.readUInt16LE(cursor + 30);
      const commentLength = corrupted.readUInt16LE(cursor + 32);
      const name = corrupted.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
      if (name && !name.endsWith('/') && !name.startsWith('__MACOSX/')) {
        corrupted.writeUInt32LE((corrupted.readUInt32LE(cursor + 16) + 1) >>> 0, cursor + 16);
        changed = true;
        break;
      }
      cursor += 46 + nameLength + extraLength + commentLength;
    }
    assert.equal(changed, true, 'backup must contain a file entry whose checksum can be corrupted');

    assert.throws(
      () => cat.restoreSystemFromZip(corrupted, {
        operation: 'overwrite_same_tenant',
        overwriteSystemId: target.id,
      }, 'admin'),
      (error) => /Checksum mismatch/.test(error.message),
    );
    assert.deepEqual(fs.readFileSync(booksPath), booksBefore);
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'prior attachment state');
    assert.ok(cat.getSystemById(target.id), 'target Catalog identity must remain');
    assert.equal(cat.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_restore_operations').get().count, 0,
      'checksum rejection must happen before a durable restore journal is created');
  } finally {
    await cat?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('partial restore staging failure removes only stage-owned objects and leaves the target untouched', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-partial-stage-')));
  let cat = null;
  let stageRoot = null;
  let injectedCount = 0;
  const injected = new Error('injected failure after the first staged restore file');
  try {
    cat = createCatalog(dataDir, {
      skipAutoSeed: true,
      restoreFaultInjector(point, context) {
        if (point === 'after_stage_file_write' && injectedCount === 0) {
          injectedCount += 1;
          stageRoot = context.stageRoot;
          throw injected;
        }
      },
    });
    const target = cat.createSystem({ name: 'Partial Stage Target', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(cat);
    const attachmentsDir = path.join(cat.systemsDir, target.attachmentsDirname);
    fs.mkdirSync(attachmentsDir, { recursive: true });
    const sentinel = path.join(attachmentsDir, 'keep-during-stage-failure.txt');
    fs.writeFileSync(sentinel, 'prior attachment state');
    cat.closeSystemContext(target.slug);
    const booksPath = path.join(cat.systemsDir, target.dbFilename);
    const booksBefore = fs.readFileSync(booksPath);

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, {
        operation: 'overwrite_same_tenant',
        overwriteSystemId: target.id,
      }, 'admin'),
      (error) => error === injected,
    );
    assert.equal(injectedCount, 1, 'fault injection must interrupt staging after one file was materialised');
    assert.ok(stageRoot, 'the fault must identify the operation-private stage root');
    assert.equal(fs.existsSync(stageRoot), false, 'partial operation-owned staging must be removed');
    assert.deepEqual(fs.readFileSync(booksPath), booksBefore, 'target Books bytes must remain unchanged');
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'prior attachment state');
    assert.ok(cat.getSystemById(target.id), 'target Catalog identity must remain active');
    assert.equal(cat.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_restore_operations').get().count, 0,
      'failure before publication must not create a durable publication journal');
    const generation = cat.pathReservations.read({ generationId: target.pathGenerationId, erpGuid: target.erpGuid });
    assert.equal(generation.lifecycleState, 'active');
    assert.equal(cat.pathReservations.readMutationClaim({ generationId: target.pathGenerationId }), null);
  } finally {
    await cat?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('Issue #780: restore-as-new root preflight failure preserves the Catalog and filesystem', async () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-new-preflight-')));
  let cat = null;
  const unsafe = new Error('untrusted Catalog root before restore-as-new');
  const previousUmask = process.umask();
  let auditCalls = 0;
  let rejectNextAudit = false;
  try {
    cat = createCatalog(tmpDir, {
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir: tmpDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          auditCalls += 1;
          const isRestorePreflight = targets.some((target) =>
            target.includes(path.join('systems', 'new-restore-target')));
          if (isRestorePreflight) {
            assert.ok(targets.length > 1, 'restore-as-new trust preflight must cover the complete planned destination inventory');
            assert.ok(targets.some((target) => target.includes(path.join('erps'))),
              'restore-as-new trust inventory must include ERP storage destinations');
            assert.ok(targets.some((target) => target.includes(path.join('apps'))),
              'restore-as-new trust inventory must include module storage destinations');
            assert.ok(optionalTargets.every((target) => targets.includes(target)),
              'every optional destination must belong to the complete trust inventory');
          }
          if (isRestorePreflight && rejectNextAudit) throw unsafe;
          return auditCatalogStorageTargets({
            dataDir: tmpDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
    });
    const source = cat.createSystem({ name: 'New Restore Source', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(cat);
    const beforeSystems = fs.readdirSync(cat.systemsDir).sort();
    const beforeCount = cat.listSystems({ includeArchived: true }).length;
    const callsBeforeRestore = auditCalls;
    rejectNextAudit = true;

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { operation: 'restore_as_new', bootstrapAdminUsername: 'restored-bootstrap', bootstrapAdminPassword: 'RestoreBootstrapPassword123!', nameOverride: 'New Restore Target' }, 'admin'),
      (error) => error === unsafe
    );
    assert.equal(auditCalls, callsBeforeRestore + 1, 'restore-as-new must run complete destination trust preflight before target mutation');
    assert.equal(cat.listSystems({ includeArchived: true }).length, beforeCount);
    assert.deepEqual(fs.readdirSync(cat.systemsDir).sort(), beforeSystems);
  } finally {
    await cat?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('Issue #780: restore-as-new refuses a stale destination without deleting its contents', async () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-new-collision-')));
  let cat = null;
  const previousUmask = process.umask();
  try {
    cat = createCatalog(tmpDir, {
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir: tmpDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          return auditCatalogStorageTargets({
            dataDir: tmpDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
    });
    const source = cat.createSystem({ name: 'Collision Restore Source', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(cat);
    const staleDir = path.join(cat.systemsDir, 'stale-restore', 'attachments');
    fs.mkdirSync(staleDir, { recursive: true, mode: 0o700 });
    const sentinel = path.join(staleDir, 'operator-data.txt');
    fs.writeFileSync(sentinel, 'must-not-be-deleted');
    const beforeCount = cat.listSystems({ includeArchived: true }).length;

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { operation: 'restore_as_new', bootstrapAdminUsername: 'restored-bootstrap', bootstrapAdminPassword: 'RestoreBootstrapPassword123!', nameOverride: 'Stale Restore' }, 'admin'),
      /Restore-as-new destination already exists; refusing to overwrite Catalog storage/
    );
    assert.equal(cat.listSystems({ includeArchived: true }).length, beforeCount);
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'must-not-be-deleted');
    assert.equal(fs.existsSync(path.join(cat.systemsDir, 'stale-restore', 'stale-restore.db')), false);
  } finally {
    await cat?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('Issue #780: restore-overwrite preflight failure preserves the target system', async () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-preflight-')));
  let cat = null;
  const unsafe = new Error('unsafe restore destination descendant');
  try {
    cat = createCatalog(tmpDir, {
      storageTrustAuditor: {
        auditTargets(targets) {
          assert.ok(targets.length > 4, 'restore preflight must include all destinations and sidecars');
          throw unsafe;
        },
      },
    });
    const source = cat.createSystem({ name: 'Restore Source', provisionModulesNow: false }, 'admin');
    const target = cat.createSystem({ name: 'Restore Target', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(cat);
    const targetDbPath = path.join(tmpDir, 'systems', target.dbFilename);
    const before = fs.readFileSync(targetDbPath);
    let listenerCalled = false;
    cat.onSystemDeleted(() => { listenerCalled = true; });

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { operation: 'overwrite_same_tenant', overwriteSystemId: target.id }, 'admin'),
      (error) => error === unsafe
    );
    assert.ok(cat.getSystemById(target.id), 'target Catalog row must remain');
    assert.deepEqual(fs.readFileSync(targetDbPath), before, 'target database must remain unchanged');
    assert.equal(listenerCalled, false, 'context/listener invalidation must not happen before preflight');
    assert.equal(
      fs.readdirSync(cat.systemsDir).some((name) => name.startsWith(`${target.dbFilename}.pre-restore-`)),
      false,
      'pre-restore backup must not be created before preflight succeeds'
    );
  } finally {
    await cat?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('Issue #780: restore-overwrite validates an exact manifest again after closing the target context', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-exact-revalidation-')));
  let cat = null;
  let auditCalls = 0;
  const auditTargetSets = new Map();
  const previousUmask = process.umask();
  try {
    cat = createCatalog(dataDir, {
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          auditCalls += 1;
          const targetSetKey = JSON.stringify([...targets].sort());
          auditTargetSets.set(targetSetKey, (auditTargetSets.get(targetSetKey) || 0) + 1);
          return auditCatalogStorageTargets({
            dataDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
    });
    const target = cat.createSystem({ name: 'Exact Restore Target', provisionModulesNow: false }, 'admin');
    restoreDebug('rollback-test:before-backup');
    const backup = cat.backupSystemDatabase(target.id, 'admin');
    restoreDebug('rollback-test:after-backup', { backupBytes: backup.buffer.length });
    installTestCatalogIdentityRegistry(cat);
    const restored = cat.restoreSystemFromZip(
      backup.buffer,
      { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
      'admin'
    );
    assert.equal(restored.mode, 'overwrite');
    assert.ok([...auditTargetSets.entries()].some(([key, count]) => JSON.parse(key).length > 1 && count >= 2), 'the same complete restore target set must be audited before and after context closure');
    assert.ok(cat.getSystemById(target.id));
  } finally {
    await cat?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('Issue #780: restore-overwrite refuses an existing pre-restore backup destination without changing target data', async () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-backup-collision-')));
  let cat = null;
  const previousUmask = process.umask();
  const originalNow = Date.now;
  try {
    cat = createCatalog(tmpDir, {
      skipAutoSeed: true,
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir: tmpDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          return auditCatalogStorageTargets({
            dataDir: tmpDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
    });
    const source = cat.createSystem({ name: 'Backup Collision Source', provisionModulesNow: false });
    const backup = cat.backupSystemDatabase(source.id, 'admin');
    const target = cat.createSystem({ name: 'Backup Collision Target', provisionModulesNow: false });
    const targetAttachments = path.join(cat.systemsDir, target.attachmentsDirname);
    const attachmentSentinel = path.join(targetAttachments, 'keep-me.txt');
    fs.writeFileSync(attachmentSentinel, 'target attachment must survive');

    Date.now = () => 123456789;
    const backupCollisionPath = path.join(cat.systemsDir, `${target.dbFilename}.pre-restore-123456789.bak`);
    fs.writeFileSync(backupCollisionPath, 'operator backup must survive');
    installTestCatalogIdentityRegistry(cat);

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { operation: 'overwrite_same_tenant', overwriteSystemId: target.id }, 'admin'),
      /Pre-restore backup destination already exists; refusing to overwrite/
    );
    assert.equal(fs.readFileSync(backupCollisionPath, 'utf8'), 'operator backup must survive');
    assert.equal(fs.readFileSync(attachmentSentinel, 'utf8'), 'target attachment must survive');
  } finally {
    Date.now = originalNow;
    await cat?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

