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

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 1) {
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



}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 1) {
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





}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 1) {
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


}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 1) {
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



}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 1) {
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



}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 2) {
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



}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 2) {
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



}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 2) {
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



}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 2) {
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



}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 2) {
test('Issue #780 AC-16.9: restore-overwrite recreates removed attachment and satellite directories component-by-component', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-recreate-dirs-')));
  let cat = null;
  const previousUmask = process.umask();
  try {
    cat = createCatalog(dataDir, {
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          return auditCatalogStorageTargets({
            dataDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
    });

    const target = cat.createSystem({ name: 'Directory Recreation Target', provisionModulesNow: false }, 'admin');
    cat.provisionErpModules(target.id, ['leases'], 'admin');
    const targetAttachmentRoot = path.join(cat.systemsDir, target.attachmentsDirname);
    const nestedAttachment = path.join(targetAttachmentRoot, 'receipts', '2026', 'receipt.bin');
    fs.mkdirSync(path.dirname(nestedAttachment), { recursive: true });
    const attachmentBytes = Buffer.from('nested restore attachment survives directory recreation');
    fs.writeFileSync(nestedAttachment, attachmentBytes);

    const backup = cat.backupSystemDatabase(target.id, 'admin');
    const targetSatelliteRoot = path.join(dataDir, 'apps', 'leasing');

    // Simulate optional restore destinations that disappeared after normal
    // system creation. The source DB is no longer needed after the backup.
    fs.rmSync(targetAttachmentRoot, { recursive: true, force: true });
    fs.rmSync(path.join(targetSatelliteRoot, `${target.slug}.db`), { force: true });
    fs.rmSync(targetSatelliteRoot, { recursive: true, force: true });
    installTestCatalogIdentityRegistry(cat);

    const restored = cat.restoreSystemFromZip(
      backup.buffer,
      { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
      'admin'
    );

    assert.equal(restored.mode, 'overwrite');
    assert.deepEqual(
      fs.readFileSync(path.join(targetAttachmentRoot, 'receipts', '2026', 'receipt.bin')),
      attachmentBytes,
      'nested attachment parents and file must be recreated after the old attachment tree is removed'
    );
    assert.ok(fs.statSync(targetAttachmentRoot).isDirectory());
    assert.ok(fs.statSync(path.join(targetAttachmentRoot, 'receipts')).isDirectory());
    assert.ok(fs.statSync(path.join(targetAttachmentRoot, 'receipts', '2026')).isDirectory());
    assert.ok(fs.statSync(targetSatelliteRoot).isDirectory(), 'missing satellite directory must be recreated');
    assert.ok(fs.statSync(path.join(targetSatelliteRoot, `${target.slug}.db`)).isFile());
    assert.equal(fs.statSync(targetSatelliteRoot).mode & 0o077, 0, 'recreated satellite directory must remain private');
  } finally {
    await cat?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 3) {
test('Catalog backup restore preserves only the explicit tutorial marker, never a name-derived marker', async () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-tutorial-marker-')));
  let cat = null;
  try {
    cat = createCatalog(tmpDir);

    const ordinary = cat.createSystem({
      name: 'Ordinary Restore Source',
      provisionModulesNow: false,
    }, 'admin');
    assert.equal(ordinary.isTutorial, false);
    const ordinaryBackup = cat.backupSystemDatabase(ordinary.id, 'admin');

    const tutorialPrefixRestore = cat.restoreSystemFromZip(
      ordinaryBackup.buffer,
      { operation: 'restore_as_new', bootstrapAdminUsername: 'restored-bootstrap', bootstrapAdminPassword: 'RestoreBootstrapPassword123!', nameOverride: 'Tutorial: Name-Only Restore' },
      'admin'
    );
    assert.equal(tutorialPrefixRestore.system.isTutorial, false,
      'a Tutorial: restore name must not create tutorial authority');

    const mazoNameRestore = cat.restoreSystemFromZip(
      ordinaryBackup.buffer,
      { operation: 'restore_as_new', bootstrapAdminUsername: 'restored-bootstrap', bootstrapAdminPassword: 'RestoreBootstrapPassword123!', nameOverride: 'Mazo Resells Name-Only Restore' },
      'admin'
    );
    assert.equal(mazoNameRestore.system.isTutorial, false,
      'a Mazo Resells restore name must not create tutorial authority');

    const tutorial = cat.createSystem({
      name: 'Explicit Tutorial Source',
      isTutorial: true,
      provisionModulesNow: false,
    }, 'admin');
    const tutorialBackup = cat.backupSystemDatabase(tutorial.id, 'admin');
    installTestCatalogIdentityRegistry(cat);
    const restoredTutorial = cat.restoreSystemFromZip(
      tutorialBackup.buffer,
      { operation: 'restore_as_new', bootstrapAdminUsername: 'restored-bootstrap', bootstrapAdminPassword: 'RestoreBootstrapPassword123!', nameOverride: 'Ordinary-Looking Restored Tutorial' },
      'admin'
    );
    assert.equal(restoredTutorial.system.isTutorial, true,
      'an explicit tutorial marker must survive backup and restore even when the restored name is ordinary');
  } finally {
    await cat?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 3) {
test('AC-06.01/06.02/06.03/06.04: restore-as-new discards copied credentials and same-tenant overwrite never retains sessions', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-session-boundary-')));
  let catalog = null;
  try {
    catalog = createCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({
      name: 'Session Boundary Restore Source',
      provisionModulesNow: false,
      initialAdmin: {
        username: 'session-admin',
        givenName: 'Session',
        familyName: 'Administrator',
        password: 'SessionBoundaryPassword123',
        adminRole: 'admin',
      },
    }, 'admin');
    const sourceContext = catalog.getSystemContext(source.slug);
    const sourceAdmin = sourceContext.auth.listUsers().find((user) => user.username === 'session-admin');
    assert.ok(sourceAdmin, 'the fixture must contain its explicit administrator');

    const archivedSession = sourceContext.auth.createSession(sourceAdmin.id, 'operator');
    assert.ok(sourceContext.auth.getSessionUser(archivedSession.token), 'source session must be valid before backup');
    const archivedServiceToken = sourceContext.auth.createServiceToken(
      { name: 'Archived service token', permissions: ['audit.view'] },
      sourceAdmin,
      source.slug
    );
    assert.ok(
      sourceContext.auth.authenticateServiceToken(archivedServiceToken.token),
      'source service token must be valid before backup',
    );
    const integrationId = Number(sourceContext.db.prepare(
      `INSERT INTO integrations (slug, name, application_name, owner_entity, capability_tier, permissions_json)
       VALUES ('restore-connector', 'Restore Connector', 'External ERP', 'test-entity', 'command', '["ledger.view"]')`
    ).run().lastInsertRowid);
    const ledgerId = Number(sourceContext.db.prepare('SELECT id FROM ledgers ORDER BY id LIMIT 1').get().id);
    const webhookId = Number(sourceContext.db.prepare(
      `INSERT INTO webhook_subscriptions (ledger_id, name, target_url, event_types_json, signing_secret, previous_signing_secret)
       VALUES (?, 'Restore Webhook', 'https://receiver.example.test/events', '["*"]', 'whsec_archived_current', 'whsec_archived_previous')`
    ).run(ledgerId).lastInsertRowid);
    const backup = catalog.backupSystemDatabase(source.id, 'admin');

    const restored = catalog.restoreSystemFromZip(
      backup.buffer,
      { operation: 'restore_as_new', bootstrapAdminUsername: 'restored-bootstrap', bootstrapAdminPassword: 'RestoreBootstrapPassword123!', nameOverride: 'Session Boundary Restored' },
      'admin'
    );
    const restoredContext = catalog.getSystemContext(restored.system.slug);
    const restoredCopiedAdmin = restoredContext.db.prepare(
      "SELECT is_disabled, password_hash, admin_password_hash FROM users WHERE username = 'session-admin'"
    ).get();
    assert.deepEqual({ ...restoredCopiedAdmin }, {
      is_disabled: 1,
      password_hash: '',
      admin_password_hash: '',
    }, 'restore-as-new must disable copied accounts and discard both password hashes');
    assert.throws(
      () => restoredContext.auth.login({ username: 'session-admin', password: 'SessionBoundaryPassword123' }),
      /Invalid|disabled/i,
      'the archived password must not authenticate after restore-as-new',
    );
    assert.equal(
      restoredContext.auth.getSessionUser(archivedSession.token),
      null,
      'restore-as-new must not publish a session copied from the archive',
    );
    assert.equal(
      restoredContext.db.prepare('SELECT COUNT(*) AS count FROM sessions').get().count,
      0,
      'restore-as-new target must start with no copied sessions',
    );
    assert.equal(
      restoredContext.auth.authenticateServiceToken(archivedServiceToken.token),
      null,
      'restore-as-new must not restore an archived service bearer token',
    );
    assert.equal(
      restoredContext.db.prepare('SELECT COUNT(*) AS count FROM api_tokens').get().count,
      0,
      'restore-as-new target must start without archived API tokens',
    );
    assert.equal(
      restoredContext.db.prepare('SELECT is_disabled FROM integrations WHERE id = ?').get(integrationId)?.is_disabled,
      1,
      'restore-as-new must keep archived integration principals disabled',
    );
    const restoredWebhook = restoredContext.db.prepare(
      'SELECT is_active, signing_secret, previous_signing_secret FROM webhook_subscriptions WHERE id = ?'
    ).get(webhookId);
    assert.deepEqual(
      restoredWebhook && { ...restoredWebhook },
      { is_active: 0, signing_secret: '', previous_signing_secret: '' },
      'restore-as-new must deactivate archived webhook subscriptions and discard both signing secrets',
    );


    const restoredBootstrapLogin = restoredContext.auth.login({
      username: 'restored-bootstrap',
      password: 'RestoreBootstrapPassword123!',
    });
    assert.equal(restoredBootstrapLogin.user.username, 'restored-bootstrap');
    const liveTargetSession = sourceContext.auth.createSession(sourceAdmin.id, 'operator');
    assert.ok(sourceContext.auth.getSessionUser(liveTargetSession.token), 'target session must be valid before overwrite');
    const liveTargetServiceToken = sourceContext.auth.createServiceToken(
      { name: 'Target service token', permissions: ['audit.view'] },
      sourceAdmin,
      source.slug
    );
    assert.ok(
      sourceContext.auth.authenticateServiceToken(liveTargetServiceToken.token),
      'target service token must be valid before overwrite',
    );

    const overwritten = catalog.restoreSystemFromZip(
      backup.buffer,
      { operation: 'overwrite_same_tenant', overwriteSystemId: source.id },
      'admin'
    );
    assert.equal(overwritten.mode, 'overwrite');
    const overwrittenContext = catalog.getSystemContext(source.slug);
    assert.equal(
      overwrittenContext.auth.getSessionUser(archivedSession.token),
      null,
      'overwrite must not import an archived session from the backup',
    );
    assert.equal(
      overwrittenContext.auth.getSessionUser(liveTargetSession.token),
      null,
      'overwrite must invalidate sessions that were active on the target before replacement',
    );
    assert.equal(
      overwrittenContext.db.prepare('SELECT COUNT(*) AS count FROM sessions').get().count,
      0,
      'overwritten target must have no surviving sessions',
    );
    assert.equal(
      overwrittenContext.auth.authenticateServiceToken(archivedServiceToken.token),
      null,
      'overwrite must not import an archived service bearer token',
    );
    assert.equal(
      overwrittenContext.auth.authenticateServiceToken(liveTargetServiceToken.token),
      null,
      'overwrite must revoke target-side bearer tokens affected by Books database replacement',
    );
    assert.equal(
      overwrittenContext.db.prepare('SELECT COUNT(*) AS count FROM api_tokens').get().count,
      0,
      'overwritten target must not retain archived or pre-replacement API tokens',
    );
    assert.equal(
      overwrittenContext.db.prepare('SELECT is_disabled FROM integrations WHERE id = ?').get(integrationId)?.is_disabled,
      1,
      'same-tenant overwrite must not activate archived integration authority',
    );
    const overwrittenWebhook = overwrittenContext.db.prepare(
      'SELECT is_active, signing_secret, previous_signing_secret FROM webhook_subscriptions WHERE id = ?'
    ).get(webhookId);
    assert.deepEqual(
      overwrittenWebhook && { ...overwrittenWebhook },
      { is_active: 0, signing_secret: '', previous_signing_secret: '' },
      'same-tenant overwrite must not restore archived webhook signing secrets',
    );
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 3) {
test('restore-as-new rejects a superseded provisioning generation before the first target mutation', async () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-generation-fence-')));
  let cat = null;
  let injected = false;
  let superseded = null;
  try {
    cat = createCatalog(tmpDir, {
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir: tmpDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          if (!injected && targets.some((target) =>
            target.includes(path.join('systems', 'new-restore-target')))) {
            const row = cat.catalogDb.prepare(
              "SELECT generation_id AS generationId, erp_guid AS erpGuid FROM catalog_path_generations WHERE lifecycle_state = 'provisioning' ORDER BY created_at DESC LIMIT 1"
            ).get();
            assert.ok(row, 'restore preflight must already own its provisioning generation');
            cat.pathReservations.transition({
              generationId: row.generationId,
              erpGuid: row.erpGuid,
              action: 'manual_repair',
            });
            superseded = row;
            injected = true;
          }
          return auditCatalogStorageTargets({
            dataDir: tmpDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
    });
    const source = cat.createSystem({ name: 'Restore Fence Source', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(cat);

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, {
        operation: 'restore_as_new',
        nameOverride: 'New Restore Target',
        bootstrapAdminUsername: 'restore-fence-admin',
        bootstrapAdminPassword: 'RestoreFencePassword123!',
        provisioningOperationKey: 'restore-generation-fence-key',
      }, 'admin'),
      /not in the provisioning state|target claims no longer match/i,
    );
    assert.equal(injected, true, 'the fault injector must supersede the reserved generation during preflight');
    const generation = cat.pathReservations.read(superseded);
    assert.equal(generation.lifecycleState, 'manual_repair');
    for (const claim of generation.claims) {
      const target = path.resolve(tmpDir, claim.relativePath);
      assert.equal(fs.existsSync(target), false, 'a stale restore owner must not create or publish any reserved target');
    }
    assert.equal(
      cat.catalogDb.prepare('SELECT COUNT(*) AS count FROM systems WHERE path_generation_id = ?')
        .get(superseded.generationId).count,
      0,
      'a superseded restore must not register or activate a Catalog system',
    );
  } finally {
    await cat?.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 3) {
test('AC-03.01: restore-as-new failure removes only owned targets or retains manual-repair fencing', async () => {
  for (const failurePoint of ['after_books_database_switch', 'after_attachments_switch', 'after_database_switches', 'after_system_registration', 'before_restore_activation']) {
    const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-new-rollback-')));
    let cat = null;
    let failureContext = null;
    const injected = new Error('injected restore-as-new failure: ' + failurePoint);
    try {
      cat = createCatalog(dataDir, {
        requireStorageTrust: true,
        storageTrustAuditor: {
          dataDir,
          auditTargets(targets, { optionalTargets = [] } = {}) {
            return auditCatalogStorageTargets({
              dataDir,
              targets,
              optionalTargets,
              inspectObject: () => Object.freeze({ verified: true }),
            });
          },
        },
        restoreFaultInjector(point, context) {
          if (point === failurePoint) {
            failureContext = context;
            throw injected;
          }
        },
      });
      const source = cat.createSystem({ name: 'Restore New Rollback Source', provisionModulesNow: false }, 'admin');
      const backup = cat.backupSystemDatabase(source.id, 'admin');
      installTestCatalogIdentityRegistry(cat);

      assert.throws(
        () => cat.restoreSystemFromZip(backup.buffer, {
          operation: 'restore_as_new',
          nameOverride: 'Restore New Rollback Target',
          bootstrapAdminUsername: 'restore-rollback-admin',
          bootstrapAdminPassword: 'RestoreRollbackPassword123!',
          provisioningOperationKey: 'restore-new-rollback-' + failurePoint,
        }, 'admin'),
        (error) => error === injected,
        'the requested restore-as-new failure boundary must be reached: ' + failurePoint,
      );
      assert.ok(failureContext?.generationId, 'fault context must identify the reserved generation');
      const generation = cat.pathReservations.read({
        generationId: failureContext.generationId,
        erpGuid: failureContext.erpGuid,
      });
      assert.equal(generation.lifecycleState, 'retired', 'complete owned cleanup must release the failed provisioning generation');
      assert.ok(generation.claims.every((claim) => claim.state === 'released'));
      assert.equal(
        cat.catalogDb.prepare('SELECT COUNT(*) AS count FROM systems WHERE path_generation_id = ?')
          .get(failureContext.generationId).count,
        0,
        'failed restore must not leave an operational Catalog row',
      );
      for (const claim of generation.claims) {
        assert.equal(
          fs.existsSync(path.join(dataDir, claim.relativePath)),
          false,
          'failed restore must remove every operation-owned reserved target',
        );
      }
    } finally {
      await cat?.closeAll();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }

  // If an external/unowned file appears inside an operation-created directory,
  // cleanup must preserve it and keep the generation fenced for manual repair.
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-new-unowned-')));
  let cat = null;
  let failureContext = null;
  const injected = new Error('injected failure with an unowned attachment');
  let sentinelPath = null;
  try {
    cat = createCatalog(dataDir, {
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          return auditCatalogStorageTargets({
            dataDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
      restoreFaultInjector(point, context) {
        if (point === 'after_attachments_switch') {
          failureContext = context;
          sentinelPath = path.join(context.attachmentsDir, 'operator-owned-sentinel.txt');
          fs.writeFileSync(sentinelPath, 'must survive failed restore cleanup');
          throw injected;
        }
      },
    });
    const source = cat.createSystem({ name: 'Restore New Unowned Source', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(source.id, 'admin');
    installTestCatalogIdentityRegistry(cat);

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, {
        operation: 'restore_as_new',
        nameOverride: 'Restore New Unowned Target',
        bootstrapAdminUsername: 'restore-unowned-admin',
        bootstrapAdminPassword: 'RestoreUnownedPassword123!',
        provisioningOperationKey: 'restore-new-unowned-cleanup',
      }, 'admin'),
      (error) => error === injected,
    );
    const generation = cat.pathReservations.read({
      generationId: failureContext.generationId,
      erpGuid: failureContext.erpGuid,
    });
    assert.equal(fs.readFileSync(sentinelPath, 'utf8'), 'must survive failed restore cleanup');
    assert.equal(generation.lifecycleState, 'manual_repair', 'unowned content must prevent release of the generation claims');
    assert.equal(
      cat.catalogDb.prepare('SELECT COUNT(*) AS count FROM systems WHERE path_generation_id = ?')
        .get(failureContext.generationId).count,
      0,
      'failed restore must remove its operational Catalog row even when filesystem cleanup is incomplete',
    );
  } finally {
    await cat?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 3) {
test('AC-03.01: restore-overwrite rolls back a partial switch and verifies the exact prior targets', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-rollback-verified-')));
  let cat = null;
  const previousUmask = process.umask();
  const injected = new Error('injected failure after attachment publication');
  restoreDebug('rollback-test:before-catalog-create');
  try {
    cat = createCatalog(dataDir, {
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          return auditCatalogStorageTargets({
            dataDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
      restoreFaultInjector(point) {
        if (point === 'after_attachments_switch') throw injected;
      },
    });
    restoreDebug('rollback-test:after-catalog-create');
    const target = cat.createSystem({ name: 'Rollback Target', provisionModulesNow: false }, 'admin');
    restoreDebug('rollback-test:after-create-system');
    const attachmentsDir = path.join(cat.systemsDir, target.attachmentsDirname);
    fs.mkdirSync(attachmentsDir, { recursive: true });
    fs.writeFileSync(path.join(attachmentsDir, 'archive.txt'), 'archive attachment');
    fs.chmodSync(attachmentsDir, 0o750);
    fs.chmodSync(path.join(attachmentsDir, 'archive.txt'), 0o640);
    restoreDebug('rollback-test:before-backup');
    const backup = cat.backupSystemDatabase(target.id, 'admin');
    restoreDebug('rollback-test:after-backup', { backupBytes: backup.buffer.length });
    const rollbackSentinel = path.join(attachmentsDir, 'operator-sentinel.txt');
    fs.writeFileSync(rollbackSentinel, 'must survive failed restore');
    const booksPath = path.join(cat.systemsDir, target.dbFilename);
    // Closing the live SQLite context checkpoints its WAL into the main DB.
    // Capture the rollback baseline only after that lifecycle boundary so the
    // expected bytes match the stable on-disk target the restore snapshots.
    cat.closeSystemContext(target.slug);
    fs.chmodSync(booksPath, 0o640);
    fs.chmodSync(rollbackSentinel, 0o604);
    const booksBefore = fs.readFileSync(booksPath);
    const sentinelBefore = fs.readFileSync(rollbackSentinel);
    const booksModeBefore = fs.statSync(booksPath).mode & 0o7777;
    const attachmentsModeBefore = fs.statSync(attachmentsDir).mode & 0o7777;
    const archiveModeBefore = fs.statSync(path.join(attachmentsDir, 'archive.txt')).mode & 0o7777;
    const sentinelModeBefore = fs.statSync(rollbackSentinel).mode & 0o7777;
    installTestCatalogIdentityRegistry(cat);

    restoreDebug('rollback-test:before-restore', { backupBytes: backup.buffer.length });
    assert.throws(
      () => cat.restoreSystemFromZip(
        backup.buffer,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error === injected
    );
    restoreDebug('rollback-test:after-restore');
    const booksAfter = fs.readFileSync(booksPath);
    restoreDebug('rollback-test:books-compared', {
      beforeBytes: booksBefore.length,
      afterBytes: booksAfter.length,
      equal: booksBefore.equals(booksAfter),
    });
    assert.ok(booksAfter.equals(booksBefore), 'Books database bytes must be restored exactly');
    assert.equal(fs.statSync(booksPath).mode & 0o7777, booksModeBefore, 'Books database POSIX mode must be restored');
    restoreDebug('rollback-test:books-asserted');
    const sentinelAfter = fs.readFileSync(rollbackSentinel);
    assert.ok(sentinelAfter.equals(sentinelBefore), 'the pre-existing attachment tree must be restored exactly');
    assert.equal(fs.statSync(attachmentsDir).mode & 0o7777, attachmentsModeBefore, 'attachments root POSIX mode must be restored');
    assert.equal(fs.statSync(path.join(attachmentsDir, 'archive.txt')).mode & 0o7777, archiveModeBefore, 'archive attachment POSIX mode must be restored');
    assert.equal(fs.statSync(rollbackSentinel).mode & 0o7777, sentinelModeBefore, 'operator sentinel POSIX mode must be restored');
    restoreDebug('rollback-test:sentinel-asserted');
    assert.equal(fs.readFileSync(path.join(attachmentsDir, 'archive.txt'), 'utf8'), 'archive attachment');
    restoreDebug('rollback-test:archive-asserted');
    const generation = cat.pathReservations.read({ generationId: target.pathGenerationId, erpGuid: target.erpGuid });
    restoreDebug('rollback-test:generation-read', { lifecycleState: generation.lifecycleState });
    assert.equal(generation.lifecycleState, 'active', 'verified rollback releases the mutation claim without poisoning the generation');
    restoreDebug('rollback-test:generation-asserted');
    assert.ok(cat.getSystemContext(target.slug), 'the prior tenant context must reopen after verified rollback');
    restoreDebug('rollback-test:context-asserted');
  } finally {
    restoreDebug('rollback-test:cleanup-start');
    await cat?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
    restoreDebug('rollback-test:cleanup-end');
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 4) {
test('AC-03.01: overwrite rollback preserves unowned content added after the recovery snapshot', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-unowned-after-snapshot-')));
  let cat = null;
  let externalPath = null;
  let generationId = null;
  let erpGuid = null;
  try {
    cat = createCatalog(dataDir, {
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          return auditCatalogStorageTargets({
            dataDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
      restoreFaultInjector(point, context) {
        if (point === 'after_attachments_switch') {
          externalPath = path.join(context.attachmentsDir, 'external-operator-content.txt');
          generationId = context.generationId;
          erpGuid = context.erpGuid;
          fs.writeFileSync(externalPath, 'must not be removed by rollback');
          throw new Error('injected failure after publication with unowned content present');
        }
      },
    });
    const target = cat.createSystem({ name: 'Unowned Rollback Target', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(cat);

    assert.throws(
      () => cat.restoreSystemFromZip(
        backup.buffer,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error instanceof AggregateError
        && /rollback could not be verified/i.test(error.message),
    );
    assert.equal(fs.readFileSync(externalPath, 'utf8'), 'must not be removed by rollback');
    const generation = cat.pathReservations.read({ generationId, erpGuid });
    assert.equal(generation.lifecycleState, 'manual_repair');
  } finally {
    await cat?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 4) {
test('AC-03.01: restore-overwrite retains manual-repair fencing when rollback itself fails', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-rollback-failed-')));
  let cat = null;
  const previousUmask = process.umask();
  let rollbackFailureInjected = false;
  try {
    cat = createCatalog(dataDir, {
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          return auditCatalogStorageTargets({
            dataDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
      restoreFaultInjector(point) {
        if (point === 'after_attachments_switch') throw new Error('injected publication failure');
        if (point === 'during_rollback_mutation' && !rollbackFailureInjected) {
          rollbackFailureInjected = true;
          throw new Error('injected rollback failure');
        }
      },
    });
    const target = cat.createSystem({ name: 'Rollback Failure Target', provisionModulesNow: false }, 'admin');
    const attachmentsDir = path.join(cat.systemsDir, target.attachmentsDirname);
    fs.mkdirSync(attachmentsDir, { recursive: true });
    fs.writeFileSync(path.join(attachmentsDir, 'operator-sentinel.txt'), 'pre-restore state');
    const backup = cat.backupSystemDatabase(target.id, 'admin');
    installTestCatalogIdentityRegistry(cat);

    assert.throws(
      () => cat.restoreSystemFromZip(
        backup.buffer,
        { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
        'admin'
      ),
      (error) => error instanceof AggregateError
        && /rollback could not be verified/i.test(error.message)
    );
    assert.equal(rollbackFailureInjected, true, 'the rollback fault boundary must be reached');
    const generation = cat.pathReservations.read({ generationId: target.pathGenerationId, erpGuid: target.erpGuid });
    assert.equal(generation.lifecycleState, 'manual_repair', 'unverified rollback must retain the generation manual-repair fence');
    assert.ok(generation.claims.every((claim) => claim.state === 'manual_repair'));
  } finally {
    await cat?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});



}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 4) {
test('AC-03.01: restore-overwrite recovers each publication boundary before acknowledgement', async () => {
  const failurePoints = [
    'after_books_database_switch',
    'after_attachments_switch',
    'after_database_switches',
    'before_restore_acknowledgement',
  ];
  for (const failurePoint of failurePoints) {
    restoreDebug('boundary:start', { failurePoint });
    const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-switch-boundary-')));
    let cat = null;
    const previousUmask = process.umask();
    const injected = new Error('injected restore boundary failure: ' + failurePoint);
    try {
      cat = createCatalog(dataDir, {
        requireStorageTrust: true,
        storageTrustAuditor: {
          dataDir,
          auditTargets(targets, { optionalTargets = [] } = {}) {
            return auditCatalogStorageTargets({
              dataDir,
              targets,
              optionalTargets,
              inspectObject: () => Object.freeze({ verified: true }),
            });
          },
        },
        restoreFaultInjector(point) {
          if (point === failurePoint) throw injected;
        },
      });
      const target = cat.createSystem({ name: 'Boundary Restore Target', provisionModulesNow: false }, 'admin');
      const attachmentsDir = path.join(cat.systemsDir, target.attachmentsDirname);
      fs.mkdirSync(attachmentsDir, { recursive: true });
      fs.writeFileSync(path.join(attachmentsDir, 'archive.txt'), 'archive state');
      restoreDebug('boundary:before-backup', { failurePoint });
      const backup = cat.backupSystemDatabase(target.id, 'admin');
      restoreDebug('boundary:after-backup', { failurePoint, backupBytes: backup.buffer.length });
      const sentinel = path.join(attachmentsDir, 'pre-restore-sentinel.txt');
      fs.writeFileSync(sentinel, 'prior attachment state');
      const booksPath = path.join(cat.systemsDir, target.dbFilename);
      // Match the restore recovery boundary: checkpoint and close SQLite
      // before recording the exact on-disk bytes expected after rollback.
      cat.closeSystemContext(target.slug);
      const booksBefore = fs.readFileSync(booksPath);
      cat.catalogDb.prepare('UPDATE systems SET description = ? WHERE id = ?')
        .run('pre-restore metadata: ' + failurePoint, target.id);
      installTestCatalogIdentityRegistry(cat);

      restoreDebug('boundary:before-restore', { failurePoint, backupBytes: backup.buffer.length });
      assert.throws(
        () => cat.restoreSystemFromZip(
          backup.buffer,
          { operation: 'overwrite_same_tenant', overwriteSystemId: target.id },
          'admin'
        ),
        (error) => error === injected,
        'the requested deterministic publication boundary must be reached: ' + failurePoint
      );
      assert.deepEqual(fs.readFileSync(booksPath), booksBefore, 'Books target must match its pre-restore bytes');
      assert.equal(fs.readFileSync(sentinel, 'utf8'), 'prior attachment state', 'prior attachment tree must be restored');
      assert.equal(
        cat.getSystemById(target.id).description,
        'pre-restore metadata: ' + failurePoint,
        'pre-restore Catalog metadata must be restored'
      );
      const generation = cat.pathReservations.read({ generationId: target.pathGenerationId, erpGuid: target.erpGuid });
      assert.equal(generation.lifecycleState, 'active', 'verified rollback must leave the generation active');
    } finally {
      restoreDebug('boundary:cleanup:start', { failurePoint });
      await cat?.closeAll();
      process.umask(previousUmask);
      fs.rmSync(dataDir, { recursive: true, force: true });
      restoreDebug('boundary:end', { failurePoint });
    }
  }
});


}

if (Number(process.env.ENTRY_TEST_GROUP_BACKUP_RESTORE || '1') === 4) {
test('same-tenant overwrite refuses a backup whose Books currency differs from the active Core/Catalog/Books target', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-currency-guard-')));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true, withCoreCurrencyProvisioner: true });
  t.after(async () => {
    try { await catalog.closeAll(); } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  const target = catalog.createSystem({
    name: 'Currency Guard Target',
    currency: 'AUD',
    provisionModulesNow: false,
  }, 'admin');
  installTestCatalogIdentityRegistry(catalog);
  const backup = catalog.backupSystemDatabase(target.id, 'admin');
  const entries = parseZipBuffer(backup.buffer);
  const booksEntryName = [...entries.keys()].find((name) =>
    name.toLowerCase().endsWith('.db') &&
    !name.startsWith('erp/') &&
    !name.startsWith('apps/')
  );
  assert.ok(booksEntryName, 'backup must contain one Books database');

  const tamperedPath = path.join(dataDir, 'tampered-books.db');
  fs.writeFileSync(tamperedPath, entries.get(booksEntryName));
  const tamperedDb = new DatabaseSync(tamperedPath);
  try {
    tamperedDb.exec(`
      DROP TRIGGER IF EXISTS trg_books_ledger_currency_anchor_update;
      DROP TRIGGER IF EXISTS trg_books_currency_anchor_immutable;
      UPDATE ledgers SET currency = 'USD' WHERE id = 1;
      UPDATE books_system_currency_anchor
      SET functional_currency = 'USD', updated_at = CURRENT_TIMESTAMP
      WHERE id = 1;
      PRAGMA wal_checkpoint(TRUNCATE);
    `);
  } finally {
    tamperedDb.close();
  }
  for (const suffix of ['-wal', '-shm', '-journal']) {
    fs.rmSync(tamperedPath + suffix, { force: true });
  }
  const tamperedBooks = fs.readFileSync(tamperedPath);
  fs.rmSync(tamperedPath, { force: true });
  entries.set(booksEntryName, tamperedBooks);

  const manifest = JSON.parse(entries.get('manifest.json').toString('utf8'));
  manifest.system.currency = 'USD';
  const integrityEntry = manifest.integrity.entries.find((item) => item.name === booksEntryName);
  assert.ok(integrityEntry, 'Books database must be covered by the integrity manifest');
  integrityEntry.byteLength = tamperedBooks.length;
  integrityEntry.sha256 = createHash('sha256').update(tamperedBooks).digest('hex');
  entries.set('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));
  const mismatchedBackup = createZipBuffer([...entries].map(([name, data]) => ({ name, data })));

  assert.throws(
    () => catalog.restoreSystemFromZip(mismatchedBackup, {
      operation: 'overwrite_same_tenant',
      overwriteSystemId: target.id,
    }, 'admin'),
    (error) => error.code === 'RESTORE_FUNCTIONAL_CURRENCY_MISMATCH'
  );

  assert.equal(catalog.getSystemContext(target.slug).ledger.resolveLedger(1).currency, 'AUD');
  assert.equal(catalog.getCoreService().systemCurrency.getSystemCurrency({
    systemSlug: target.slug,
    erpGuid: target.erpGuid,
  }).currency, 'AUD');
  assert.equal(catalog.catalogDb.prepare(
    'SELECT lifecycle_state FROM catalog_path_generations WHERE generation_id = ? AND erp_guid = ?'
  ).get(target.pathGenerationId, target.erpGuid).lifecycle_state, 'active');
});

}

