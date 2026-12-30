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
