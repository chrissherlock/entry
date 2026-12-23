import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
import { auditCatalogStorageTargets } from '../../../scripts/catalog-storage-trust.mjs';
import { openLeasingDatabase } from '../../../apps/leasing/db.js';

test('Database-Per-System Catalog backup (.zip) and restoreSystemFromZip round-trip DB + attachments', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-zip-restore-test-'));
  let cat = null;
  try {
    cat = createCatalog(tmpDir);
    const srcSys = cat.createSystem({ name: 'Coffee Cart', currency: 'AUD', provisionModulesNow: false }, 'admin');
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
    const restoredNew = cat.restoreSystemFromZip(backup.buffer, {}, 'admin');
    assert.equal(restoredNew.mode, 'new');
    assert.equal(restoredNew.system.name, 'Coffee Cart (Restored)');
    assert.equal(restoredNew.attachmentsRestored, 1);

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
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('Issue #780: restore-overwrite preflight failure preserves the target system', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-preflight-'));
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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-exact-revalidation-'));
  let cat = null;
  let auditCalls = 0;
  try {
    cat = createCatalog(dataDir, {
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets, { optionalTargets = [] } = {}) {
          auditCalls += 1;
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
    assert.equal(auditCalls, 2, 'pre-close preflight and post-close revalidation must both execute');
    assert.ok(cat.getSystemById(target.id));
  } finally {
    await cat?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
