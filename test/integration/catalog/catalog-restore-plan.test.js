import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { createImmutableRestorePlan } from '../../../src/models/catalog/restore-plan.js';
import { createRestoreStagePlan, verifyRestoreStageInventory, writeRestoreStagePayloads } from '../../../src/models/catalog/restore-stage.js';

function database(id, moduleType, targetRole, targetPath) {
  return {
    id,
    moduleType,
    targetRole,
    targetPath,
    relativePath: targetPath.replace('/data/', ''),
    claimId: id + '-claim',
    sourceEntryName: moduleType === 'books' ? 'books.db' : moduleType === 'erp' ? 'erp/erp.db' : 'apps/loans.db',
    byteLength: 128,
    sha256: 'a'.repeat(64),
    sidecars: ['-wal', '-shm', '-journal'].map((suffix) => ({
      resourceId: id + suffix,
      suffix,
      targetRole: targetRole + suffix,
      targetPath: targetPath + suffix,
      relativePath: targetPath.replace('/data/', '') + suffix,
      claimId: id + suffix + '-claim',
      optional: true,
    })),
  };
}

function fixture(operation = 'overwrite_same_tenant') {
  const books = database('books', 'books', 'books-database', '/data/systems/acme.db');
  const erp = database('erp', 'erp', 'erp-database', '/data/erps/erp-guid/erp.db');
  const loans = database('module-loans', 'loans', 'module-database', '/data/apps/loans/acme.db');
  const databases = [books, erp, loans];
  const attachments = {
    rootPath: '/data/systems/acme/attachments',
    relativeRoot: 'systems/acme/attachments',
    files: [{
      relativePath: 'receipts/receipt.bin',
      targetPath: '/data/systems/acme/attachments/receipts/receipt.bin',
      sourceEntryName: 'attachments/receipts/receipt.bin',
      byteLength: 12,
      sha256: 'b'.repeat(64),
    }],
  };
  const claimInventory = [
    ...databases.flatMap((item) => [
      { claimId: item.claimId, targetRole: item.targetRole, moduleType: item.moduleType === 'erp' ? null : item.moduleType, absolutePath: item.targetPath },
      ...item.sidecars.map((sidecar) => ({
        claimId: sidecar.claimId,
        targetRole: sidecar.targetRole,
        moduleType: item.moduleType === 'erp' ? null : item.moduleType,
        absolutePath: sidecar.targetPath,
      })),
    ]),
    { claimId: 'system-dir-claim', targetRole: 'system-directory', moduleType: null, absolutePath: '/data/systems/acme' },
    { claimId: 'attachments-dir-claim', targetRole: 'attachments-directory', moduleType: null, absolutePath: attachments.rootPath },
    { claimId: 'erp-dir-claim', targetRole: 'erp-directory', moduleType: null, absolutePath: '/data/erps/erp-guid' },
  ];
  const recoveryRoot = operation === 'overwrite_same_tenant' ? '/data/backups/restore-recovery/op-1' : null;
  const recoveryDestinations = operation === 'overwrite_same_tenant'
    ? [
      ...databases.flatMap((item) => [
        { kind: 'file', targetPath: item.targetPath, recoveryPath: recoveryRoot + '/db/' + item.id },
        ...item.sidecars.map((sidecar) => ({ kind: 'file', targetPath: sidecar.targetPath, recoveryPath: recoveryRoot + '/db/' + item.id + sidecar.suffix })),
      ]),
      { kind: 'directory', targetPath: attachments.rootPath, recoveryPath: recoveryRoot + '/attachments' },
      { kind: 'metadata', targetPath: 'catalog-system:7', recoveryPath: recoveryRoot + '/catalog-system-metadata.json' },
    ]
    : [];
  const trustTargets = [
    ...claimInventory.map((claim) => claim.absolutePath),
    ...databases.flatMap((item) => [item.targetPath, ...item.sidecars.map((sidecar) => sidecar.targetPath)]),
    attachments.rootPath,
    ...(recoveryRoot ? [recoveryRoot, ...recoveryDestinations.map((item) => item.recoveryPath)] : []),
  ];
  return {
    operation,
    operationId: 'restore-operation-1',
    source: {
      archiveSha256: 'c'.repeat(64),
      erpGuid: '11111111-1111-4111-8111-111111111111',
      moduleGuidsByType: { books: '22222222-2222-4222-8222-222222222222', loans: '33333333-3333-4333-8333-333333333333' },
      archiveFormat: 'entry-system-backup-v3',
      identitySnapshotVersion: 1,
    },
    target: { systemId: 7, slug: 'acme', erpGuid: '11111111-1111-4111-8111-111111111111', generationId: 'generation-1' },
    targetIdentity: { systemId: 7, slug: 'acme', erpGuid: '11111111-1111-4111-8111-111111111111' },
    databases,
    attachments,
    metadata: {
      sourceLedger: { name: 'Source Ledger', currency: 'AUD' },
      sourceManifestSystem: { name: 'Source System' },
      before: operation === 'overwrite_same_tenant' ? { systemId: 7, name: 'Acme', isArchived: false } : null,
      target: { systemId: 7, name: 'Acme', isArchived: false },
      recoveryPath: recoveryRoot ? recoveryRoot + '/catalog-system-metadata.json' : null,
    },
    recovery: { rootPath: recoveryRoot, destinations: recoveryDestinations },
    recoveryDestinations,
    rollbackTargets: operation === 'restore_as_new' ? claimInventory.map((claim) => claim.absolutePath) : [],
    claimInventory,
    targetClaims: claimInventory,
    directoryTargets: [
      { targetRole: 'system-directory', targetPath: '/data/systems/acme' },
      { targetRole: 'attachments-directory', targetPath: attachments.rootPath },
      { targetRole: 'erp-directory', targetPath: '/data/erps/erp-guid' },
    ],
    booksDbPath: books.targetPath,
    booksSidecars: books.sidecars.map((item) => item.targetPath),
    preRestoreBackupPath: null,
    attachmentsDir: attachments.rootPath,
    attachmentPaths: attachments.files.map((item) => item.targetPath),
    erpDbPath: erp.targetPath,
    erpSidecars: erp.sidecars.map((item) => item.targetPath),
    appTargets: [
      { appDir: 'leasing', moduleType: 'leases', destDir: '/data/apps/leasing', destPath: '/data/apps/leasing/acme.db', sidecars: ['/data/apps/leasing/acme.db-wal', '/data/apps/leasing/acme.db-shm', '/data/apps/leasing/acme.db-journal'] },
      { appDir: 'leases', moduleType: 'leases', destDir: '/data/apps/leases', destPath: '/data/apps/leases/acme.db', sidecars: ['/data/apps/leases/acme.db-wal', '/data/apps/leases/acme.db-shm', '/data/apps/leases/acme.db-journal'] },
    ],
    trustTargets,
    optionalTrustTargets: trustTargets.filter((item) => item !== books.targetPath),
  };
}

test('restore plan is detached, complete and deeply immutable', () => {
  const input = fixture();
  const plan = createImmutableRestorePlan(input);

  assert.equal(plan.version, 1);
  assert.equal(plan.databases.length, 3);
  assert.equal(plan.databases[0].sidecars.length, 3);
  assert.equal(plan.recoveryDestinations.length, 14);
  assert.ok(Object.isFrozen(plan));
  assert.ok(Object.isFrozen(plan.databases));
  assert.ok(Object.isFrozen(plan.databases[0]));
  assert.ok(Object.isFrozen(plan.databases[0].sidecars));
  assert.ok(Object.isFrozen(plan.databases[0].sidecars[0]));
  assert.ok(Object.isFrozen(plan.metadata.target));

  input.metadata.target.name = 'Mutated after plan construction';
  input.databases[0].targetPath = '/untrusted/changed.db';
  assert.equal(plan.metadata.target.name, 'Acme');
  assert.equal(plan.databases[0].targetPath, '/data/systems/acme.db');
});

test('restore plan rejects incomplete database sidecars and duplicate targets', () => {
  const missingSidecar = fixture();
  missingSidecar.databases[0].sidecars.pop();
  assert.throws(() => createImmutableRestorePlan(missingSidecar), /WAL, SHM and journal/);

  const duplicateTarget = fixture();
  duplicateTarget.databases[2].targetPath = duplicateTarget.databases[0].targetPath;
  assert.throws(() => createImmutableRestorePlan(duplicateTarget), /duplicate database and sidecar target paths/);
});

test('restore plan requires complete module generation claims and pre-restore metadata', () => {
  const missingModuleClaim = fixture();
  missingModuleClaim.claimInventory = missingModuleClaim.claimInventory.filter(
    (claim) => claim.targetRole !== 'module-database-wal'
  );
  missingModuleClaim.targetClaims = missingModuleClaim.claimInventory;
  assert.throws(() => createImmutableRestorePlan(missingModuleClaim), /missing a generation claim/);

  const missingMetadata = fixture();
  missingMetadata.metadata.before = null;
  assert.throws(() => createImmutableRestorePlan(missingMetadata), /pre-restore Catalog metadata/);
});

test('overwrite restore plan requires recovery destinations for every database, sidecar, attachments and metadata target', () => {
  const incomplete = fixture();
  incomplete.recoveryDestinations = incomplete.recoveryDestinations.filter((item) => item.targetPath !== '/data/apps/loans/acme.db-wal');
  incomplete.recovery.destinations = incomplete.recoveryDestinations;
  assert.throws(() => createImmutableRestorePlan(incomplete), /recovery inventory is incomplete/);
});

test('restore-as-new plan requires an explicit rollback inventory and rejects unsafe attachment paths', () => {
  const missingRollback = fixture('restore_as_new');
  missingRollback.rollbackTargets = [];
  assert.throws(() => createImmutableRestorePlan(missingRollback), /operation-owned rollback inventory/);

  const unsafeAttachment = fixture('restore_as_new');
  unsafeAttachment.attachments.files[0].relativePath = '../outside.bin';
  assert.throws(() => createImmutableRestorePlan(unsafeAttachment), /unsafe attachment relative path/);
});

test('restore plan cannot retain mutable binary payloads', () => {
  const input = fixture();
  input.metadata.target.secretBytes = Buffer.from('not plan metadata');
  assert.throws(() => createImmutableRestorePlan(input), /must describe payloads/);
});


test('restore stage plan remaps the complete file inventory without changing target claims', () => {
  const targetPlan = createImmutableRestorePlan(fixture());
  assert.throws(() => createRestoreStagePlan({ ...targetPlan }, {
    dataDir: '/data',
    stageRoot: '/data/.restore-staging/restore-operation-1',
  }), /validated immutable restore plan/);
  const stage = createRestoreStagePlan(targetPlan, {
    dataDir: '/data',
    stageRoot: '/data/.restore-staging/restore-operation-1',
  });

  assert.equal(stage.booksDbPath, '/data/.restore-staging/restore-operation-1/systems/acme.db');
  assert.equal(stage.finalBooksDbPath, targetPlan.booksDbPath);
  assert.equal(stage.attachmentsDir, '/data/.restore-staging/restore-operation-1/systems/acme/attachments');
  assert.equal(stage.attachments.rootPath, stage.attachmentsDir);
  assert.equal(stage.directoryTargets[0].targetPath, '/data/.restore-staging/restore-operation-1/systems/acme');
  assert.equal(stage.attachmentPaths[0], '/data/.restore-staging/restore-operation-1/systems/acme/attachments/receipts/receipt.bin');
  assert.equal(stage.erpDbPath, '/data/.restore-staging/restore-operation-1/erps/erp-guid/erp.db');
  assert.equal(stage.databases[0].sidecars[0].targetPath, stage.booksSidecars[0]);
  assert.equal(stage.databases[0].sidecars[0].finalTargetPath, targetPlan.databases[0].sidecars[0].targetPath);
  assert.equal(stage.appTargets[0].destPath, '/data/.restore-staging/restore-operation-1/apps/leasing/acme.db');
  assert.equal(stage.appTargets[1].destPath, '/data/.restore-staging/restore-operation-1/apps/leases/acme.db');
  assert.ok(stage.trustTargets.includes(path.dirname(stage.stageRoot)));
  assert.ok(stage.trustTargets.includes(stage.stageRoot));
  assert.ok(stage.trustTargets.includes(stage.appTargets[1].sidecars[0]));
  assert.ok(!stage.trustTargets.some((target) => target.includes('/backups/')));
  assert.deepEqual(stage.claimInventory, []);
  assert.deepEqual(stage.targetClaims, []);
  assert.deepEqual(stage.rollbackTargets, []);
  assert.ok(Object.isFrozen(stage));
  assert.ok(Object.isFrozen(stage.databases[0].sidecars));
  assert.equal(targetPlan.booksDbPath, '/data/systems/acme.db');
  assert.equal(targetPlan.claimInventory.length > 0, true);
});

test('restore stage plan rejects roots and target paths outside canonical DATA_DIR', () => {
  const targetPlan = createImmutableRestorePlan(fixture());
  assert.throws(() => createRestoreStagePlan(targetPlan, {
    dataDir: '/data',
    stageRoot: '/tmp/restore-stage',
  }), /staging root must be a child/);

  assert.throws(() => createRestoreStagePlan(targetPlan, {
    dataDir: '/data/systems/acme',
    stageRoot: '/data/systems/acme/.restore-staging/op',
  }), /outside the canonical Catalog DATA_DIR/);
});


test('restore stage materialiser writes payloads exclusively and preserves alias files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-stage-test-'));
  const stageRoot = path.join(tmpDir, 'stage');
  fs.mkdirSync(stageRoot, { mode: 0o700 });
  try {
    const targetPlan = createImmutableRestorePlan(fixture());
    const stage = createRestoreStagePlan(targetPlan, { dataDir: '/', stageRoot });
    const payloads = {
      booksDbBytes: Buffer.from('books-db'),
      erpDbBytes: Buffer.from('erp-db'),
      appDbEntries: [
        { appDir: 'leasing', data: Buffer.from('canonical-leases-db') },
        { appDir: 'leases', data: Buffer.from('legacy-leases-db') },
      ],
      attachmentFiles: [{ relPath: 'receipts/receipt.bin', data: Buffer.from('receipt') }],
    };
    const result = writeRestoreStagePayloads(stage, payloads);
    assert.equal(result.createdFiles.length, 5);
    assert.equal(fs.readFileSync(stage.booksDbPath, 'utf8'), 'books-db');
    assert.equal(fs.readFileSync(stage.erpDbPath, 'utf8'), 'erp-db');
    assert.equal(fs.readFileSync(stage.appTargets[0].destPath, 'utf8'), 'canonical-leases-db');
    assert.equal(fs.readFileSync(stage.appTargets[1].destPath, 'utf8'), 'legacy-leases-db');
    assert.equal(fs.readFileSync(stage.attachmentPaths[0], 'utf8'), 'receipt');
    assert.equal(fs.statSync(stage.booksDbPath).mode & 0o777, 0o600);
    let verifiedDatabases = 0;
    const manifest = verifyRestoreStageInventory(stage, {
      verifyDatabase: () => { verifiedDatabases += 1; return true; },
    });
    assert.equal(manifest.files.length, 5);
    assert.equal(verifiedDatabases, 4);
    assert.ok(manifest.files.every((file) => /^[a-f0-9]{64}$/.test(file.sha256)));
    fs.chmodSync(stage.booksDbPath, 0o644);
    assert.throws(() => verifyRestoreStageInventory(stage, { verifyDatabase: () => true }), /unsafe type, owner or private mode/);
    fs.chmodSync(stage.booksDbPath, 0o600);
    fs.chmodSync(stage.attachmentsDir, 0o755);
    assert.throws(() => verifyRestoreStageInventory(stage, { verifyDatabase: () => true }), /unsafe type, owner or private mode/);
    fs.chmodSync(stage.attachmentsDir, 0o700);
    fs.writeFileSync(stage.booksDbPath + '-wal', 'unexpected-sidecar', { flag: 'wx' });
    assert.throws(() => verifyRestoreStageInventory(stage, { verifyDatabase: () => true }), /unaccounted SQLite sidecar/);
    fs.unlinkSync(stage.booksDbPath + '-wal');
    assert.throws(() => verifyRestoreStageInventory(stage, {
      verifyDatabase: ({ path: databasePath }) => {
        if (databasePath === stage.booksDbPath) {
          fs.writeFileSync(databasePath + '-wal', 'late-sidecar', { flag: 'wx' });
        }
        return true;
      },
    }), /retained a SQLite sidecar after database verification/);
    fs.unlinkSync(stage.booksDbPath + '-wal');
    assert.throws(() => writeRestoreStagePayloads(stage, payloads), /pre-existing, unowned/);
    assert.equal(fs.readFileSync(stage.booksDbPath, 'utf8'), 'books-db');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('restore stage verifier rejects symlinks, special files, missing objects and unexpected descendants', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-restore-stage-inventory-test-'));
  const stageRoot = path.join(tmpDir, 'stage');
  let socketServer = null;
  try {
    fs.mkdirSync(stageRoot, { mode: 0o700 });
    const targetPlan = createImmutableRestorePlan(fixture());
    const stage = createRestoreStagePlan(targetPlan, { dataDir: '/', stageRoot });
    writeRestoreStagePayloads(stage, {
      booksDbBytes: Buffer.from('books-db'),
      erpDbBytes: Buffer.from('erp-db'),
      appDbEntries: [
        { appDir: 'leasing', data: Buffer.from('canonical-leases-db') },
        { appDir: 'leases', data: Buffer.from('legacy-leases-db') },
      ],
      attachmentFiles: [{ relPath: 'receipts/receipt.bin', data: Buffer.from('receipt') }],
    });
    const verify = () => verifyRestoreStageInventory(stage, { verifyDatabase: () => true });

    const symlinkPath = path.join(stageRoot, 'unexpected-link');
    fs.symlinkSync(stage.booksDbPath, symlinkPath);
    assert.throws(verify, /symbolic link/);
    fs.unlinkSync(symlinkPath);

    const unexpectedFile = path.join(stageRoot, 'unexpected.bin');
    fs.writeFileSync(unexpectedFile, 'unplanned', { mode: 0o600 });
    assert.throws(verify, /file inventory does not match/);
    fs.unlinkSync(unexpectedFile);

    const unexpectedDirectory = path.join(stageRoot, 'unexpected-directory');
    fs.mkdirSync(unexpectedDirectory, { mode: 0o700 });
    assert.throws(verify, /directory inventory does not match/);
    fs.rmdirSync(unexpectedDirectory);

    const missingAttachment = stage.attachmentPaths[0];
    fs.unlinkSync(missingAttachment);
    assert.throws(verify, /file inventory does not match/);
    fs.writeFileSync(missingAttachment, 'receipt', { mode: 0o600 });

    // A Unix-domain socket is a special filesystem object, not a publishable
    // regular file or directory. Node's server creates one without shell tools.
    const socketPath = path.join(stageRoot, 'unexpected.sock');
    socketServer = net.createServer();
    await new Promise((resolve, reject) => {
      socketServer.once('error', reject);
      socketServer.listen(socketPath, resolve);
    });
    assert.throws(verify, /non-regular filesystem object/);
    await new Promise((resolve) => socketServer.close(resolve));
    socketServer = null;
    if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
  } finally {
    if (socketServer) {
      await new Promise((resolve) => socketServer.close(resolve));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
