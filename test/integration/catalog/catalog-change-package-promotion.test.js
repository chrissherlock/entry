import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { auditCatalogStorageTargets } from '../../../scripts/catalog-storage-trust.mjs';
import { createApp } from '../../../src/app.js';

const RealDate = Date;

test('Signed Change Packages enforce DEV -> TEST -> PROD verification gate, tamper checks, auto-backup, and preserve PROD entries', async () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-pkg-promote-')));
  let catalog = null;
  let app = null;
  let server = null;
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

    // Seed matching department/template keys across stages so promotion diffs include
    // changed tenant descriptions and recurring line memos (not merely added item labels).
    const devCtx = catalog.getSystemContext(devSys.slug);
    const testCtx = catalog.getSystemContext(testSys.slug);
    const departmentDescriptionSentinel = 'TENANT_DEPARTMENT_DESCRIPTION_SENTINEL_736';
    const recurringMemoSentinel = 'TENANT_RECURRING_LINE_MEMO_SENTINEL_736';
    const packageTitleSentinel = 'TENANT_PACKAGE_TITLE_SENTINEL_736';
    const seedSensitiveConfig = (ctx, description, memo) => {
      ctx.db.prepare(
        `INSERT INTO departments (ledger_id, code, name, description, is_active, created_at)
         VALUES (1, 'D736', 'Audit Boundary Department', ?, 1, '2026-12-28T00:00:00.000Z')`
      ).run(description);
      ctx.db.prepare(
        `INSERT INTO recurring_templates (
          ledger_id, code, name, description, entry_type, adjusting_category, template_kind,
          frequency, start_date, next_run_date, auto_reverse, lines_json, formula_json,
          is_active, created_by_username, created_at
        ) VALUES (1, 'RT736', 'Audit Boundary Template', '', 'standard', '', 'fixed',
          'monthly', '2026-12-01', '2027-01-01', 0, ?, '{}', 1, 'admin',
          '2026-12-28T00:00:00.000Z')`
      ).run(JSON.stringify([{ accountCode: '1000', debitCents: 100, creditCents: 0, memo }]));
    };
    seedSensitiveConfig(devCtx, departmentDescriptionSentinel, recurringMemoSentinel);
    seedSensitiveConfig(testCtx, 'TEST baseline department description', 'TEST baseline line memo');
    seedSensitiveConfig(prodCtx, 'PROD baseline department description', 'PROD baseline line memo');

    // Make configuration changes in DEV: add a new account 6120 Cloud Hosting AND rename an existing account
    devCtx.ledger.createAccount({ code: '6120', name: 'Cloud Hosting', type: 'expense' }, 1);
    devCtx.db.prepare("UPDATE accounts SET name = 'Business Operating Bank' WHERE code = '1000'").run();

    // 1. Create Signed Change Package from DEV
    const pkg = catalog.createChangePackage({
      pipelineId: pipeline.id,
      sourceSystemId: devSys.id,
      version: 'v1.1.0',
      title: packageTitleSentinel,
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
    assert.ok(JSON.stringify(migDetails.changes).includes(departmentDescriptionSentinel));
    assert.ok(JSON.stringify(migDetails.changes).includes(recurringMemoSentinel));
    assert.ok(JSON.stringify(migDetails.migration).includes(packageTitleSentinel));

    // Detailed diffs remain in the tenant-local migration audit and returned package diff.
    assert.ok(JSON.stringify(prodPromo.diff.sections).includes(departmentDescriptionSentinel));
    assert.ok(JSON.stringify(prodPromo.diff.sections).includes(recurringMemoSentinel));

    // Catalog-wide promotion events contain counts and fixed field labels, never tenant values.
    const promotionEvents = catalog.listCatalogAuditEvents({ limit: 500 }).events.filter(
      (event) => event.action.startsWith('package.promote_')
    );
    assert.equal(promotionEvents.length, 2);
    const promotionEventJson = JSON.stringify(promotionEvents);
    assert.doesNotMatch(promotionEventJson, new RegExp(departmentDescriptionSentinel));
    assert.doesNotMatch(promotionEventJson, new RegExp(recurringMemoSentinel));
    assert.doesNotMatch(promotionEventJson, new RegExp(packageTitleSentinel));
    for (const event of promotionEvents) {
      assert.equal(event.details.summary.sections.accounts.changed, true);
      assert.ok(event.details.summary.sections.departments.changed);
      assert.ok(event.details.summary.sections.departments.changedFields.includes('Description'));
      assert.ok(event.details.summary.sections.recurringTemplates.changed);
      assert.ok(event.details.summary.sections.recurringTemplates.changedFields.includes('Journal Lines'));
      assert.equal(Object.hasOwn(event.details, 'changes'), false);
    }
    const rawPromotionRows = catalog.catalogDb.prepare(
      `SELECT details_json FROM catalog_audit_events WHERE action LIKE 'package.promote_%'`
    ).all();
    assert.equal(rawPromotionRows.length, 2);
    const rawPromotionJson = JSON.stringify(rawPromotionRows);
    assert.doesNotMatch(rawPromotionJson, new RegExp(departmentDescriptionSentinel));
    assert.doesNotMatch(rawPromotionJson, new RegExp(recurringMemoSentinel));
    assert.doesNotMatch(rawPromotionJson, new RegExp(packageTitleSentinel));

    // Exercise the actual Catalog Administrator NDJSON export endpoint.
    const catalogAdminPassword = 'A-strong-promotion-audit-password-736';
    catalog.createCatalogAdmin({
      username: 'promotion-audit-admin',
      displayName: 'Promotion Audit Admin',
      password: catalogAdminPassword,
    }, 'admin');
    const catalogSession = catalog.loginCatalogAdmin({
      username: 'promotion-audit-admin',
      password: catalogAdminPassword,
    }).token;
    app = createApp(catalog);
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const exportResponse = await fetch(
      `http://127.0.0.1:${server.address().port}/api/v1/catalog/audit-events/export`,
      { headers: { Cookie: `entry_session=${encodeURIComponent(`catalog.${catalogSession}`)}` } }
    );
    assert.equal(exportResponse.status, 200);
    assert.match(exportResponse.headers.get('content-type') || '', /application\/x-ndjson/);
    const exportedNdjson = await exportResponse.text();
    assert.doesNotMatch(exportedNdjson, new RegExp(departmentDescriptionSentinel));
    assert.doesNotMatch(exportedNdjson, new RegExp(recurringMemoSentinel));
    const exportedPromotionEvents = exportedNdjson.trim().split('\\n').filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter((event) => event.action.startsWith('package.promote_'));
    assert.equal(exportedPromotionEvents.length, 2);
    assert.doesNotMatch(JSON.stringify(exportedPromotionEvents), new RegExp(packageTitleSentinel));
    assert.equal(catalog.verifyCatalogAuditChain().valid, true);
  } finally {
    server?.closeAllConnections?.();
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    await app?.closeAll?.();
    await catalog?.closeAll();
    process.umask(previousUmask);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
