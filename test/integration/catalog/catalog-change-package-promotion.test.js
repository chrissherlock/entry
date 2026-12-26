import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { auditCatalogStorageTargets } from '../../../scripts/catalog-storage-trust.mjs';

const RealDate = Date;

test('Signed Change Packages enforce DEV -> TEST -> PROD verification gate, tamper checks, auto-backup, and preserve PROD entries', async () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-pkg-promote-')));
  let catalog = null;
  const previousUmask = process.umask();
  try {
    catalog = createCatalog(tmpDir, {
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

    // 5. Promotion backup creation must reject an existing destination without overwriting it.
    const fixedTimestamp = new RealDate('2026-12-24T12:34:56.789Z').getTime();
    const originalDate = globalThis.Date;
    const backupStamp = '2026-12-24T12-34-56-789Z';
    const collisionBackupPath = path.join(
      path.join(tmpDir, 'backups'),
      `pre-promote-${testSys.slug}-${pkg.version}-${backupStamp}.zip`
    );
    fs.writeFileSync(collisionBackupPath, 'operator backup must survive');
    globalThis.Date = class FixedDate extends originalDate {
      constructor(...args) {
        super(...(args.length ? args : [fixedTimestamp]));
      }
      static now() {
        return fixedTimestamp;
      }
    };
    try {
      assert.throws(
        () => catalog.applyChangePackageToStage(pkg.id, testSys.id, 'admin'),
        /Promotion backup destination already exists; refusing to overwrite/
      );
    } finally {
      globalThis.Date = originalDate;
    }
    assert.equal(fs.readFileSync(collisionBackupPath, 'utf8'), 'operator backup must survive');
    fs.rmSync(collisionBackupPath, { force: true });

    // 6. Promote DEV -> TEST (auto-backup + apply)
    const testPromo = catalog.applyChangePackageToStage(pkg.id, testSys.id, 'admin');
    assert.equal(testPromo.package.status, 'applied_test');
    assert.ok(fs.existsSync(testPromo.backupPath));
    assert.equal(fs.statSync(testPromo.backupPath).mode & 0o777, 0o600);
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
    assert.equal(fs.statSync(prodPromo.backupPath).mode & 0o777, 0o600);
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
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
