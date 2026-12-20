import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
import { openOrMigrateCatalog } from '../../../src/models/catalog/migrate-to-catalog.js';

test('Database-Per-System Catalog: separate SQLite DBs, isolated users, catalog admin, backup, archive, delete, and lossless legacy migration', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-test-'));
  try {
    // 1. Test fresh Catalog with 2 separate SQLite databases
    const cat = createCatalog(tmpDir, { seedDefaultAdmin: true });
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

    // Delete closes DB handle and removes .db file from disk
    cat.deleteSystem(cafeSys.id, catLogin.user.username);
    assert.equal(fs.existsSync(path.join(cat.systemsDir, cafeSys.dbFilename)), false);

    cat.closeAll();

    // 2. Test lossless automatic migration from a legacy single ledger.db
    const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-migrate-test-'));
    try {
      const legacyPath = path.join(migDir, 'ledger.db');
      const legacyDb = createDatabase(legacyPath, { seedDefaultAdmin: true });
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

      // Run migration
      const migratedCat = openOrMigrateCatalog(migDir);
      // Backup created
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
      migratedCat.closeAll();
    } finally {
      fs.rmSync(migDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Database-Per-System Catalog backup (.zip) and restoreSystemFromZip round-trip DB + attachments', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-zip-restore-test-'));
  try {
    const cat = createCatalog(tmpDir);
    const srcSys = cat.createSystem({ name: 'Coffee Cart', currency: 'AUD', provisionModulesNow: false }, 'admin');
    const srcCtx = cat.getSystemContext(srcSys.slug);
    const srcAdmin = srcCtx.auth.listUsers()[0];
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
    const bakFiles = fs
      .readdirSync(cat.systemsDir)
      .filter((f) => f.startsWith(`${targetSys.dbFilename}.pre-restore-`));
    assert.equal(bakFiles.length, 1);

    cat.closeAll();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Catalog createSystem configures a Master System Administrator with explicit Admin Duties', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-master-admin-'));
  const catalog = createCatalog(tmpDir);
  try {
    const sys = catalog.createSystem({
      name: 'Sherlock Holdings',
      currency: 'AUD',
      accountingMethod: 'accrual',
      provisionModulesNow: false,
      initialAdmin: {
        username: 'msherlock_admin',
        givenName: 'Matthew',
        familyName: 'Sherlock',
        password: 'MasterAdminPass99!',
        adminRole: 'it_admin',
      },
    });

    const ctx = catalog.getSystemContext(sys.slug);
    const adminLogin = ctx.auth.login({
      username: 'msherlock_admin',
      password: 'MasterAdminPass99!',
      duty: 'admin',
    });
    assert.equal(adminLogin.user.activeDuty, 'admin');
    assert.equal(adminLogin.user.role, 'it_admin');
    assert.equal(adminLogin.user.adminRole, 'it_admin');
    assert.equal(adminLogin.user.givenName, 'Matthew');
    assert.equal(adminLogin.user.familyName, 'Sherlock');
    assert.equal(adminLogin.user.hasDefaultPassword, false);
    assert.equal(adminLogin.user.permissions.includes('users.manage'), true);
    assert.equal(adminLogin.user.permissions.includes('settings.system'), true);
    assert.equal(adminLogin.user.permissions.includes('ledger.view'), false);

    // Strictly segregated IT admin cannot sign in under Operational Duty
    assert.throws(
      () =>
        ctx.auth.login({
          username: 'msherlock_admin',
          password: 'MasterAdminPass99!',
          duty: 'operator',
        }),
      (err) => err instanceof LedgerError && err.status === 403
    );

    // Master Super Admin (role: 'admin') under Admin Duty also has ZERO operational bookkeeping permissions
    const sys2 = catalog.createSystem({
      name: 'Sherlock Super Admin Test',
      currency: 'AUD',
      accountingMethod: 'accrual',
      provisionModulesNow: false,
      initialAdmin: {
        username: 'matthew',
        givenName: 'Matthew',
        familyName: 'Sherlock',
        password: 'SuperAdminPass99!',
        adminRole: 'admin',
      },
    });
    const ctx2 = catalog.getSystemContext(sys2.slug);
    const superAdminLogin = ctx2.auth.login({
      username: 'matthew',
      password: 'SuperAdminPass99!',
      duty: 'admin',
    });
    assert.equal(superAdminLogin.user.activeDuty, 'admin');
    assert.equal(superAdminLogin.user.permissions.includes('users.manage'), true);
    assert.equal(superAdminLogin.user.permissions.includes('roles.manage'), true);
    assert.equal(superAdminLogin.user.permissions.includes('settings.system'), true);
    assert.equal(superAdminLogin.user.permissions.includes('audit.view'), true);
    assert.equal(superAdminLogin.user.permissions.includes('ledger.view'), false);
    assert.equal(superAdminLogin.user.permissions.includes('journal.create'), false);
    assert.equal(superAdminLogin.user.permissions.includes('journal.void'), false);
    assert.equal(superAdminLogin.user.permissions.includes('accounts.manage'), false);
    assert.throws(
      () =>
        ctx2.auth.login({
          username: 'matthew',
          password: 'SuperAdminPass99!',
          duty: 'operator',
        }),
      (err) => err instanceof LedgerError && err.status === 403
    );
  } finally {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Catalog resetTutorialSystems deletes only tutorial databases and preserves real business systems', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tut-reset-'));
  const catalog = createCatalog(tmpDir);
  try {
    const realSys = catalog.createSystem({
      name: 'My Real Business',
      currency: 'AUD',
      accountingMethod: 'accrual',
      provisionModulesNow: false,
    });
    const tutSys = catalog.createSystem({
      name: 'Tutorial: Mazo Resells (Year 1)',
      currency: 'AUD',
      accountingMethod: 'accrual',
      isTutorial: true,
      provisionModulesNow: false,
    });
    assert.ok(catalog.getSystemById(realSys.id));
    assert.ok(catalog.getSystemById(tutSys.id));

    // Toggle tutorial flag on an existing system cleanly
    const marked = catalog.setSystemTutorial(realSys.id, true, 'admin');
    assert.equal(marked.isTutorial, true);
    const unmarked = catalog.setSystemTutorial(realSys.id, false, 'admin');
    assert.equal(unmarked.isTutorial, false);

    const res = catalog.resetTutorialSystems('admin');
    assert.equal(res.ok, true);
    assert.equal(res.deletedCount, 1);
    assert.deepEqual(res.deletedNames, ['Tutorial: Mazo Resells (Year 1)']);

    // Tutorial DB is completely gone; real business DB is untouched
    assert.equal(catalog.getSystemById(tutSys.id), null);
    assert.ok(catalog.getSystemById(realSys.id));
  } finally {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DEV/TEST/PROD environments, default system selection, and De-Identified vs Structure-Only cloning', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-env-clone-'));
  const catalog = createCatalog(tmpDir);
  try {
    const prod = catalog.createSystem({
      name: 'Acme Pty Ltd',
      currency: 'AUD',
      environment: 'prod',
      provisionModulesNow: false,
      initialAdmin: {
        username: 'alice',
        givenName: 'Alice',
        familyName: 'Realname',
        password: 'RealProdPassword123',
        adminRole: 'admin',
      },
    });
    assert.equal(prod.environment, 'prod');

    // Seed PROD with an operational user, sensitive contact PII, a balanced journal entry, and an attachment metadata row
    const prodCtx = catalog.getSystemContext(prod.slug);
    const prodOp = prodCtx.auth.createUser({
      username: 'bob',
      givenName: 'Bob',
      familyName: 'Operator',
      password: 'OperatorPassword123',
      role: 'owner',
    });
    prodCtx.db
      .prepare(
        `INSERT INTO contacts (ledger_id, contact_type, name, email, phone, tax_id, address, notes, created_at)
         VALUES (1, 'vendor', 'Secret Supplier Pty Ltd', 'billing@secretsupplier.com.au', '+61 412 345 678', '51 824 753 556', '123 Real St Sydney', 'VIP', '2026-02-01T00:00:00Z')`
      )
      .run();
    const cash = prodCtx.ledger.listAccounts(1).find((a) => a.code === '1000');
    const equity = prodCtx.ledger.listAccounts(1).find((a) => a.type === 'equity');
    const je = prodCtx.ledger.createJournalEntry(
      {
        entryDate: '2026-02-01',
        description: 'Payment to Secret Supplier Pty Ltd (billing@secretsupplier.com.au)',
        lines: [
          { accountId: cash.id, debit: '2500.00', memo: 'Call +61 412 345 678' },
          { accountId: equity.id, credit: '2500.00' },
        ],
      },
      1,
      prodOp
    );
    prodCtx.db
      .prepare(
        `INSERT INTO entry_attachments (ledger_id, entry_id, filename, mime_type, size_bytes, sha256, storage_key, uploaded_by_username)
         VALUES (1, ?, 'secret-receipt.pdf', 'application/pdf', 1024, 'deadbeef', 'secret.pdf', 'alice')`
      )
      .run(je.id);

    // 1. De-Identified Data Clone into DEV
    const devClone = catalog.cloneSystem(prod.id, {
      name: 'Acme Pty Ltd (DEV)',
      environment: 'dev',
      cloneMode: 'deidentified',
      devPassword: 'SandboxDevPassword1',
    });
    assert.equal(devClone.system.environment, 'dev');
    assert.equal(devClone.deidentifySummary.contactsScrubbed, 1);
    assert.equal(devClone.deidentifySummary.attachmentsStripped, 1);

    const devCtx = catalog.getSystemContext(devClone.system.slug);
    const devContacts = devCtx.db.prepare('SELECT name, email, phone, tax_id FROM contacts').all();
    assert.equal(devContacts[0].name, 'Vendor 001');
    assert.match(devContacts[0].email, /@redacted\.invalid$/);
    assert.equal(devContacts[0].phone, '');
    assert.equal(devContacts[0].tax_id, '');

    // Attachments stripped, sessions wiped, and PII scrubbed from journal entry text
    assert.equal(devCtx.db.prepare('SELECT COUNT(*) AS c FROM entry_attachments').get().c, 0);
    const devJe = devCtx.db.prepare('SELECT description FROM journal_entries WHERE id = ?').get(je.id);
    assert.ok(!devJe.description.includes('Secret Supplier'));
    assert.ok(!devJe.description.includes('billing@secretsupplier.com.au'));
    assert.ok(devJe.description.includes('Vendor 001'));

    // Trial Balance remains 100% balanced in the de-identified clone!
    const devLines = devCtx.db
      .prepare('SELECT SUM(debit_cents) AS dr, SUM(credit_cents) AS cr FROM journal_lines')
      .get();
    assert.equal(devLines.dr, 250000);
    assert.equal(devLines.cr, 250000);

    // 2. Structure-Only Clone into TEST (zero transactions, full CoA)
    const testClone = catalog.cloneSystem(prod.id, {
      name: 'Acme Pty Ltd (TEST)',
      environment: 'test',
      cloneMode: 'structure_only',
      devPassword: 'SandboxTestPassword1',
    });
    assert.equal(testClone.system.environment, 'test');
    const testCtx = catalog.getSystemContext(testClone.system.slug);
    assert.equal(testCtx.db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get().c, 0);
    assert.equal(testCtx.db.prepare('SELECT COUNT(*) AS c FROM contacts').get().c, 0);
    assert.ok(testCtx.ledger.listAccounts(1).length >= prodCtx.ledger.listAccounts(1).length);

    // 3. Default System selection
    catalog.setDefaultSystem(prod.id, 'admin');
    assert.equal(catalog.getDefaultSystemId(), prod.id);
    assert.equal(catalog.getSystemById(prod.id).isDefault, true);
    assert.equal(catalog.getSystemById(devClone.system.id).isDefault, false);
  } finally {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Signed Change Packages enforce DEV -> TEST -> PROD verification gate, tamper checks, auto-backup, and preserve PROD entries', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-pkg-promote-'));
  const catalog = createCatalog(tmpDir);
  try {
    const prod = catalog.createSystem({ name: 'Books PROD', currency: 'AUD', environment: 'prod', provisionModulesNow: false });
    const testSys = catalog.createSystem({ name: 'Books TEST', currency: 'AUD', environment: 'test', provisionModulesNow: false });
    const devSys = catalog.createSystem({ name: 'Books DEV', currency: 'AUD', environment: 'dev', provisionModulesNow: false });

    const pipeline = catalog.createPipeline({
      name: 'Books Pipeline',
      devSystemId: devSys.id,
      testSystemId: testSys.id,
      prodSystemId: prod.id,
    });
    assert.equal(pipeline.stages.dev.id, devSys.id);
    assert.equal(pipeline.stages.test.id, testSys.id);
    assert.equal(pipeline.stages.prod.id, prod.id);

    // Post a real transaction in PROD that must NEVER be touched by promotions
    const prodCtx = catalog.getSystemContext(prod.slug);
    const prodAdmin = prodCtx.auth.listUsers()[0];
    const prodCash = prodCtx.ledger.listAccounts(1).find((a) => a.code === '1000');
    const prodEq = prodCtx.ledger.listAccounts(1).find((a) => a.type === 'equity');
    prodCtx.ledger.createJournalEntry(
      {
        entryDate: '2026-03-01',
        description: 'Live Production Capital Injection',
        lines: [
          { accountId: prodCash.id, debit: '9999.00' },
          { accountId: prodEq.id, credit: '9999.00' },
        ],
      },
      1,
      prodAdmin
    );

    // Make configuration changes in DEV: add a new account 6120 Cloud Hosting AND rename an existing account
    const devCtx = catalog.getSystemContext(devSys.slug);
    devCtx.ledger.createAccount({ code: '6120', name: 'Cloud Hosting', type: 'expense' }, 1);
    devCtx.db.prepare("UPDATE accounts SET name = 'Business Operating Bank' WHERE code = '1000'").run();

    // 1. Create Signed Change Package from DEV
    const pkg = catalog.createChangePackage({
      pipelineId: pipeline.id,
      sourceSystemId: devSys.id,
      version: 'v1.1.0',
      title: 'Add Cloud Hosting expense account',
    });
    assert.equal(pkg.status, 'draft');
    assert.ok(pkg.sha256Checksum.length === 64);
    assert.ok(pkg.signatureHmac.length === 64);

    // 2. Export & Tamper Detection on Import
    const exported = catalog.exportChangePackage(pkg.id);
    const tampered = structuredClone(exported);
    tampered.payload.accounts[0].name = 'HACKED ACCOUNT';
    assert.throws(
      () => catalog.importChangePackage(tampered, { pipelineId: pipeline.id }),
      /checksum mismatch/i
    );
    const imported = catalog.importChangePackage(exported, { pipelineId: pipeline.id });
    assert.equal(imported.version, 'v1.1.0');

    // 3. Dry-Run Diff Preview against TEST
    const preview = catalog.previewChangePackageDiff(pkg.id, testSys.id);
    assert.ok(preview.diff.sections.accounts.added.some((a) => a.includes('6120')));

    // 4. Governance Gate: direct DEV -> PROD must be BLOCKED before TEST verification!
    assert.throws(
      () => catalog.applyChangePackageToStage(pkg.id, prod.id, 'admin'),
      /must first be applied to TEST and signed off/i
    );

    // 5. Promote DEV -> TEST (auto-backup + apply)
    const testPromo = catalog.applyChangePackageToStage(pkg.id, testSys.id, 'admin');
    assert.equal(testPromo.package.status, 'applied_test');
    assert.ok(fs.existsSync(testPromo.backupPath));
    const testCtx = catalog.getSystemContext(testSys.slug);
    assert.ok(testCtx.ledger.listAccounts(1).some((a) => a.code === '6120'));

    // Still blocked from PROD until explicitly verified in TEST
    assert.throws(
      () => catalog.applyChangePackageToStage(pkg.id, prod.id, 'admin'),
      /signed off as Verified in TEST/i
    );

    // 6. Verify & Sign Off in TEST -> Promote to PROD!
    const verified = catalog.verifyChangePackageInTest(pkg.id, 'admin');
    assert.equal(verified.status, 'verified_test');

    const prodPromo = catalog.applyChangePackageToStage(pkg.id, prod.id, 'admin');
    assert.equal(prodPromo.package.status, 'applied_prod');
    assert.ok(fs.existsSync(prodPromo.backupPath));
    assert.ok(prodCtx.ledger.listAccounts(1).some((a) => a.code === '6120'));

    // Verify PROD's live journal entry was 100% preserved!
    const prodEntries = prodCtx.db.prepare('SELECT description FROM journal_entries').all();
    assert.ok(prodEntries.some((e) => e.description === 'Live Production Capital Injection'));

    // Verify a SINGLE consolidated, comprehensive migration audit entry was written in PROD
    const migLogs = prodCtx.db
      .prepare("SELECT action, target_type AS targetType, target_label AS targetLabel, details_json AS detailsJson FROM audit_logs WHERE target_type = 'migration'")
      .all();
    assert.equal(migLogs.length, 1);
    assert.equal(migLogs[0].action, 'migration.promote');
    assert.ok(migLogs[0].targetLabel.includes('TEST → PROD'));
    const migDetails = JSON.parse(migLogs[0].detailsJson);
    assert.equal(migDetails.migration.stageTransition, 'TEST → PROD');
    assert.equal(migDetails.migration.testVerifiedBy, 'admin');
    assert.equal(migDetails.migration.backupFilename, prodPromo.backupFilename);
    assert.ok(migDetails.changes.accounts.added.some((a) => a.includes('6120')));
    assert.ok(
      migDetails.changes.accounts.modifiedDetails.some(
        (m) => m.item.includes('1000') && m.changes.some((c) => c.field === 'Name' && c.to === 'Business Operating Bank')
      )
    );
  } finally {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Catalog provisionPipeline sets up DEV -> TEST -> PROD in one click from existing PROD or from scratch', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-pipe-prov-'));
  const catalog = createCatalog(tmpDir);
  try {
    // 1. From Existing PROD
    const prod = catalog.createSystem({ name: 'Retail Co', currency: 'AUD', environment: 'prod' });
    const res1 = catalog.provisionPipeline({
      mode: 'from_prod',
      prodSystemId: prod.id,
      cloneMode: 'deidentified',
      sandboxPassword: 'SandboxPassword123',
    });
    assert.equal(res1.pipeline.name, 'Retail Co');
    assert.equal(res1.pipeline.stages.prod.id, prod.id);
    assert.equal(res1.pipeline.stages.dev.environment, 'dev');
    assert.equal(res1.pipeline.stages.test.environment, 'test');

    // 2. From Scratch
    const res2 = catalog.provisionPipeline({
      mode: 'from_scratch',
      name: 'New Venture Pty Ltd',
      currency: 'AUD',
      accountingMethod: 'accrual',
      prodAdminUsername: 'owneradmin',
      prodAdminPassword: 'ProdLivePassword123',
      sandboxPassword: 'SandboxPassword123',
    });
    assert.equal(res2.pipeline.name, 'New Venture Pty Ltd');
    assert.equal(res2.pipeline.stages.dev.environment, 'dev');
    assert.equal(res2.pipeline.stages.test.environment, 'test');
    assert.equal(res2.pipeline.stages.prod.environment, 'prod');
    assert.equal(res2.createdSystems.length, 3);
  } finally {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
