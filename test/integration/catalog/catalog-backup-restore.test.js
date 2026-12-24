import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
import { auditCatalogStorageTargets } from '../../../scripts/catalog-storage-trust.mjs';
import { openLeasingDatabase } from '../../../apps/leasing/db.js';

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
    assert.ok(backup.filename.endsWith('.zip'));
    assert.ok(backup.buffer.length > 100);

    // 2. Restore as a brand-new system (auto-appends "(Restored)" when name collides)
    const restoreKey = 'restore-idempotency-key';
    const restoredNew = cat.restoreSystemFromZip(backup.buffer, { provisioningOperationKey: restoreKey }, 'admin');
    assert.equal(restoredNew.mode, 'new');
    assert.equal(restoredNew.system.name, 'Coffee Cart (Restored)');
    assert.ok(restoredNew.system.pathGenerationId);
    assert.notEqual(restoredNew.system.pathGenerationId, srcSys.pathGenerationId);
    assert.equal(cat.pathReservations.read({ generationId: restoredNew.system.pathGenerationId, erpGuid: restoredNew.system.erpGuid }).lifecycleState, 'active');
    const restoredGeneration = cat.pathReservations.read({ generationId: restoredNew.system.pathGenerationId, erpGuid: restoredNew.system.erpGuid });
    assert.ok(restoredGeneration.claims.some((claim) => claim.relativePath === `apps/leasing/${restoredNew.system.slug}.db`));
    assert.equal(restoredNew.attachmentsRestored, 1);

    const replayedRestore = cat.restoreSystemFromZip(
      backup.buffer,
      { provisioningOperationKey: restoreKey },
      'admin'
    );
    assert.equal(replayedRestore.system.id, restoredNew.system.id);
    assert.equal(replayedRestore.operationAlreadyCompleted, true);

    const otherSource = cat.createSystem({ name: 'Different Backup Source', provisionModulesNow: false }, 'admin');
    const otherBackup = cat.backupSystemDatabase(otherSource.id, 'admin');
    assert.throws(
      () => cat.restoreSystemFromZip(
        otherBackup.buffer,
        { provisioningOperationKey: restoreKey },
        'admin'
      ),
      (error) => error.code === 'IDEMPOTENCY_KEY_REUSED',
      'the same restore key cannot be reused for a different archive',
    );

    const newCtx = cat.getSystemContext(restoredNew.system.slug);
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
    const targetSys = cat.createSystem({ name: 'Target Slot', currency: 'AUD', provisionModulesNow: false }, 'admin');
    const overwritten = cat.restoreSystemFromZip(
      backup.buffer,
      { overwriteSystemId: targetSys.id },
      'admin'
    );
    assert.equal(overwritten.mode, 'overwrite');
    assert.equal(overwritten.system.id, targetSys.id);
    assert.equal(overwritten.system.pathGenerationId, targetSys.pathGenerationId, 'restore-overwrite must retain the target generation for #783 fencing');
    assert.equal(cat.pathReservations.read({ generationId: targetSys.pathGenerationId, erpGuid: targetSys.erpGuid }).lifecycleState, 'active');
    assert.equal(cat.pathReservations.readMutationClaim({ generationId: targetSys.pathGenerationId }).ownerId, null, 'successful overwrite must release its exclusive mutation claim');
    const targetCtx = cat.getSystemContext(targetSys.slug);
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
          assert.deepEqual(targets, [tmpDir]);
          if (rejectNextAudit) throw unsafe;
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
    const beforeSystems = fs.readdirSync(cat.systemsDir).sort();
    const beforeCount = cat.listSystems({ includeArchived: true }).length;
    const callsBeforeRestore = auditCalls;
    rejectNextAudit = true;

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { nameOverride: 'New Restore Target' }, 'admin'),
      (error) => error === unsafe
    );
    assert.equal(auditCalls, callsBeforeRestore + 1, 'restore-as-new must run its root preflight before mutation');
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
    const staleDir = path.join(cat.systemsDir, 'stale-restore', 'attachments');
    fs.mkdirSync(staleDir, { recursive: true, mode: 0o700 });
    const sentinel = path.join(staleDir, 'operator-data.txt');
    fs.writeFileSync(sentinel, 'must-not-be-deleted');
    const beforeCount = cat.listSystems({ includeArchived: true }).length;

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { nameOverride: 'Stale Restore' }, 'admin'),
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
    const targetDbPath = path.join(tmpDir, 'systems', target.dbFilename);
    const before = fs.readFileSync(targetDbPath);
    let listenerCalled = false;
    cat.onSystemDeleted(() => { listenerCalled = true; });

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { overwriteSystemId: target.id }, 'admin'),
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
    const source = cat.createSystem({ name: 'Exact Restore Source', provisionModulesNow: false }, 'admin');
    const target = cat.createSystem({ name: 'Exact Restore Target', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(source.id, 'admin');
    const restored = cat.restoreSystemFromZip(
      backup.buffer,
      { overwriteSystemId: target.id },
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

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { overwriteSystemId: target.id }, 'admin'),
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

    const source = cat.createSystem({ name: 'Directory Recreation Source', provisionModulesNow: false }, 'admin');
    cat.provisionErpModules(source.id, ['leases'], 'admin');
    const sourceAttachmentRoot = path.join(cat.systemsDir, source.attachmentsDirname);
    const nestedAttachment = path.join(sourceAttachmentRoot, 'receipts', '2026', 'receipt.bin');
    fs.mkdirSync(path.dirname(nestedAttachment), { recursive: true });
    const attachmentBytes = Buffer.from('nested restore attachment survives directory recreation');
    fs.writeFileSync(nestedAttachment, attachmentBytes);

    const backup = cat.backupSystemDatabase(source.id, 'admin');
    const target = cat.createSystem({ name: 'Directory Recreation Target', provisionModulesNow: false }, 'admin');
    const targetAttachmentRoot = path.join(cat.systemsDir, target.attachmentsDirname);
    const targetSatelliteRoot = path.join(dataDir, 'apps', 'leasing');

    // Simulate optional restore destinations that disappeared after normal
    // system creation. The source DB is no longer needed after the backup.
    fs.rmSync(targetAttachmentRoot, { recursive: true, force: true });
    fs.rmSync(path.join(targetSatelliteRoot, `${target.slug}.db`), { force: true });
    fs.rmSync(targetSatelliteRoot, { recursive: true, force: true });

    const restored = cat.restoreSystemFromZip(
      backup.buffer,
      { overwriteSystemId: target.id },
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


test('Issue #783: restore-overwrite cannot acquire a generation already held by another mutation owner', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-overwrite-claim-busy-')));
  let cat = null;
  try {
    cat = createCatalog(dataDir, { skipAutoSeed: true });
    const source = cat.createSystem({ name: 'Claim Busy Source', provisionModulesNow: false }, 'admin');
    const target = cat.createSystem({ name: 'Claim Busy Target', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(source.id, 'admin');
    const targetDbPath = path.join(dataDir, 'systems', target.dbFilename);
    const original = fs.readFileSync(targetDbPath);
    const generation = cat.pathReservations.read({
      generationId: target.pathGenerationId,
      erpGuid: target.erpGuid,
    });
    const otherOwner = cat.pathReservations.acquireMutationClaim({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      ownerId: 'restore-overwrite-existing-owner',
      mutationKind: 'restore_overwrite',
    });

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { overwriteSystemId: target.id }, 'admin'),
      (error) => error.code === 'MUTATION_CLAIM_BUSY',
    );
    assert.deepEqual(fs.readFileSync(targetDbPath), original);
    assert.equal(
      fs.readdirSync(cat.systemsDir).some((name) => name.startsWith(target.dbFilename + '.pre-restore-')),
      false,
      'a competing owner must be rejected before the pre-restore backup is created',
    );
    cat.pathReservations.releaseMutationClaim(otherOwner);
  } finally {
    await cat?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Issue #783: restore-overwrite rejects a cleanup-pending generation before changing files', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-overwrite-cleanup-pending-')));
  let cat = null;
  try {
    cat = createCatalog(dataDir, { skipAutoSeed: true });
    const source = cat.createSystem({ name: 'Pending Cleanup Source', provisionModulesNow: false }, 'admin');
    const target = cat.createSystem({ name: 'Pending Cleanup Target', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(source.id, 'admin');
    const targetDbPath = path.join(dataDir, 'systems', target.dbFilename);
    const original = fs.readFileSync(targetDbPath);

    cat.pathReservations.transition({
      generationId: target.pathGenerationId,
      erpGuid: target.erpGuid,
      action: 'cleanup_pending',
    });
    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { overwriteSystemId: target.id }, 'admin'),
      /not usable for provisioning/,
    );
    assert.deepEqual(fs.readFileSync(targetDbPath), original);
    assert.equal(
      cat.pathReservations.read({ generationId: target.pathGenerationId, erpGuid: target.erpGuid }).lifecycleState,
      'cleanup_pending',
    );
    assert.equal(
      fs.readdirSync(cat.systemsDir).some((name) => name.startsWith(target.dbFilename + '.pre-restore-')),
      false,
    );
  } finally {
    await cat?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Issue #783: restore-overwrite fences a failed post-close trust revalidation for manual repair', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-overwrite-revalidation-fence-')));
  let cat = null;
  let rejectRevalidation = false;
  let restoreAuditCalls = 0;
  const unsafe = new Error('unsafe restore generation revalidation');
  try {
    cat = createCatalog(dataDir, {
      skipAutoSeed: true,
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          if (rejectRevalidation) {
            restoreAuditCalls += 1;
            if (restoreAuditCalls === 2) throw unsafe;
          }
          return auditCatalogStorageTargets({
            dataDir,
            targets,
            optionalTargets,
            inspectObject: () => Object.freeze({ verified: true }),
          });
        },
      },
    });
    const source = cat.createSystem({ name: 'Revalidation Source', provisionModulesNow: false }, 'admin');
    const target = cat.createSystem({ name: 'Revalidation Target', provisionModulesNow: false }, 'admin');
    const backup = cat.backupSystemDatabase(source.id, 'admin');
    const targetDbPath = path.join(dataDir, 'systems', target.dbFilename);
    const original = fs.readFileSync(targetDbPath);
    rejectRevalidation = true;

    assert.throws(
      () => cat.restoreSystemFromZip(backup.buffer, { overwriteSystemId: target.id }, 'admin'),
      (error) => error === unsafe,
    );
    assert.deepEqual(fs.readFileSync(targetDbPath), original);
    const generation = cat.pathReservations.read({
      generationId: target.pathGenerationId,
      erpGuid: target.erpGuid,
    });
    assert.equal(generation.lifecycleState, 'manual_repair');
    assert.ok(generation.claims.every((claim) => claim.state === 'manual_repair'));
    assert.equal(cat.pathReservations.readMutationClaim({ generationId: target.pathGenerationId }).ownerId, null);
  } finally {
    await cat?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
