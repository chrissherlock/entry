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

