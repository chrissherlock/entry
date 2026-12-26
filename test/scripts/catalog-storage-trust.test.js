import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditCatalogStorageTargets, ensureCatalogDataDirectory } from '../../scripts/catalog-storage-trust.mjs';
import { createTestCatalog as createCatalog } from '../helpers/catalog-identity.js';
import { createCatalogMigrationOpener, openOrMigrateCatalog } from '../../src/models/catalog/migrate-to-catalog.js';

function fixture(t) {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-storage-trust-')));
  const dataDir = path.join(parent, 'data');
  fs.mkdirSync(dataDir, { mode: 0o700 });
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  return dataDir;
}

const accept = ({ target, objectType }) => ({ target, objectType, verified: true });

test('preflights file targets, their directory ancestors and recursive target directories', (t) => {
  const dataDir = fixture(t);
  const systemDir = path.join(dataDir, 'systems', 'alpha');
  fs.mkdirSync(systemDir, { recursive: true, mode: 0o700 });
  const booksDb = path.join(systemDir, 'books.db');
  const attachmentDir = path.join(systemDir, 'attachments');
  fs.mkdirSync(attachmentDir, { mode: 0o700 });
  fs.writeFileSync(booksDb, 'database');
  fs.writeFileSync(path.join(attachmentDir, 'invoice.pdf'), 'attachment');

  const inspected = [];
  const result = auditCatalogStorageTargets({
    dataDir,
    targets: [booksDb, systemDir, path.join(systemDir, 'books.db-wal')],
    optionalTargets: [path.join(systemDir, 'books.db-wal')],
    inspectObject: (entry) => {
      inspected.push([entry.target, entry.objectType]);
      return accept(entry);
    },
  });

  assert.equal(result.targetCount, 3);
  assert.ok(result.manifest.some((entry) => entry.path === booksDb && entry.objectType === 'file'));
  assert.ok(result.manifest.some((entry) => entry.path === attachmentDir && entry.objectType === 'directory'));
  assert.ok(result.manifest.some((entry) => entry.path === path.join(attachmentDir, 'invoice.pdf')));
  assert.ok(!result.manifest.some((entry) => entry.path.endsWith('books.db-wal')), 'missing sidecars are allowed');
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.manifest));
  assert.ok(result.manifest.every(Object.isFrozen));
  assert.deepEqual(result.manifest.map((entry) => entry.path), [...result.manifest.map((entry) => entry.path)].sort());
});

test('a late unsafe target aborts the complete preflight without mutating earlier targets', (t) => {
  const dataDir = fixture(t);
  const systemDir = path.join(dataDir, 'systems', 'alpha');
  fs.mkdirSync(systemDir, { recursive: true, mode: 0o700 });
  const first = path.join(systemDir, 'books.db');
  const late = path.join(systemDir, 'module.db');
  fs.writeFileSync(first, 'original-books');
  fs.writeFileSync(late, 'original-module');
  const before = [first, late].map((target) => {
    const stat = fs.statSync(target);
    return { content: fs.readFileSync(target, 'utf8'), mode: stat.mode, uid: stat.uid, gid: stat.gid };
  });

  assert.throws(() => auditCatalogStorageTargets({
    dataDir,
    targets: [first, late],
    inspectObject: ({ target, objectType }) => {
      if (target === late && objectType === 'file') throw new Error('unsafe late descendant');
      return accept({ target, objectType });
    },
  }), /unsafe late descendant/);

  for (const [index, target] of [first, late].entries()) {
    const stat = fs.statSync(target);
    assert.deepEqual({
      content: fs.readFileSync(target, 'utf8'),
      mode: stat.mode,
      uid: stat.uid,
      gid: stat.gid,
    }, before[index], 'pre-existing operator data and metadata must not be repaired or rewritten');
  }
});

test('rejects targets outside DATA_DIR and symlinked target ancestors', (t) => {
  const dataDir = fixture(t);
  const outside = path.join(path.dirname(dataDir), 'outside');
  fs.mkdirSync(outside, { mode: 0o700 });
  assert.throws(() => auditCatalogStorageTargets({
    dataDir,
    targets: [path.join(outside, 'file.db')],
    inspectObject: accept,
  }), /outside DATA_DIR/);

  const link = path.join(dataDir, 'linked');
  fs.symlinkSync(outside, link, 'dir');
  assert.throws(() => auditCatalogStorageTargets({
    dataDir,
    targets: [path.join(link, 'file.db')],
    inspectObject: accept,
  }), /unsafe directory ancestor/);
});


test('records an explicitly optional missing directory ancestor before its planned descendants', (t) => {
  const dataDir = fixture(t);
  const optionalDirectory = path.join(dataDir, 'apps');
  const optionalDatabase = path.join(optionalDirectory, 'module.db');
  const result = auditCatalogStorageTargets({
    dataDir,
    targets: [optionalDatabase, optionalDirectory],
    optionalTargets: [optionalDatabase, optionalDirectory],
    inspectObject: accept,
  });
  assert.deepEqual(result.missingTargets, [optionalDirectory, optionalDatabase].sort());
  assert.deepEqual(result.targetPaths, [optionalDatabase, optionalDirectory].sort());
  assert.ok(Object.isFrozen(result.missingTargets));
});

test('rejects a missing intermediate directory instead of treating it as an absent leaf', (t) => {
  const dataDir = fixture(t);
  const missingParent = path.join(dataDir, 'systems', 'not-created');
  const missingLeaf = path.join(dataDir, 'systems', 'books.db-wal');
  fs.mkdirSync(path.dirname(missingLeaf), { recursive: true, mode: 0o700 });

  assert.throws(() => auditCatalogStorageTargets({
    dataDir,
    targets: [path.join(missingParent, 'books.db-wal')],
    inspectObject: accept,
  }), /missing intermediate directory/);

  const result = auditCatalogStorageTargets({
    dataDir,
    targets: [missingLeaf],
    optionalTargets: [missingLeaf],
    inspectObject: accept,
  });
  assert.deepEqual(result.missingTargets, [missingLeaf]);
  assert.ok(Object.isFrozen(result.missingTargets));
});

test('rejects duplicate target paths after normalization', (t) => {
  const dataDir = fixture(t);
  const target = path.join(dataDir, 'books.db');
  fs.writeFileSync(target, 'db');
  assert.throws(() => auditCatalogStorageTargets({
    dataDir,
    targets: [target, path.join(dataDir, '.', 'books.db')],
    inspectObject: accept,
  }), /duplicate normalized paths/);
});

test('manifest explicitly separates inspected targets from permitted missing leaves', (t) => {
  const dataDir = fixture(t);
  const present = path.join(dataDir, 'present.db');
  const absent = path.join(dataDir, 'absent.db-wal');
  fs.writeFileSync(present, 'db');
  const result = auditCatalogStorageTargets({
    dataDir,
    targets: [present, absent],
    optionalTargets: [absent],
    inspectObject: accept,
  });
  assert.deepEqual(result.targetPaths, [absent, present].sort());
  assert.deepEqual(result.missingTargets, [absent]);
  assert.deepEqual(result.optionalTargets, [absent]);
  assert.ok(Object.isFrozen(result.targetPaths));
  assert.ok(Object.isFrozen(result.missingTargets));
});


test('requires explicit optional-target classification for absent leaves', (t) => {
  const dataDir = fixture(t);
  const required = path.join(dataDir, 'required.db');
  const missingRequired = path.join(dataDir, 'missing-required.db');
  const optional = path.join(dataDir, 'optional.db-wal');
  fs.writeFileSync(required, 'required database');

  // The first assertion must exercise an absent required leaf. Keep the
  // separate required database present for the optional-sidecar case below.
  assert.throws(() => auditCatalogStorageTargets({
    dataDir, targets: [missingRequired], inspectObject: accept,
  }), /required destructive target is missing/);

  const result = auditCatalogStorageTargets({
    dataDir, targets: [required, optional], optionalTargets: [optional], inspectObject: accept,
  });
  assert.deepEqual(result.missingTargets, [optional]);
  assert.deepEqual(result.optionalTargets, [optional]);
  assert.ok(Object.isFrozen(result.optionalTargets));
});

test('rejects optional targets that are not part of the complete operation plan', (t) => {
  const dataDir = fixture(t);
  assert.throws(() => auditCatalogStorageTargets({
    dataDir,
    targets: [path.join(dataDir, 'required.db')],
    optionalTargets: [path.join(dataDir, 'other.db-wal')],
    inspectObject: accept,
  }), /must be included in the complete target list/);
});

test('rejects duplicate optional targets after normalization', (t) => {
  const dataDir = fixture(t);
  const optional = path.join(dataDir, 'sidecar-wal');
  assert.throws(() => auditCatalogStorageTargets({
    dataDir,
    targets: [optional],
    optionalTargets: [optional, path.join(dataDir, '.', 'sidecar-wal')],
    inspectObject: accept,
  }), /duplicate normalized paths/);
});

test('inspects an optional target when it exists instead of treating it as absent', (t) => {
  const dataDir = fixture(t);
  const optional = path.join(dataDir, 'books.db-wal');
  fs.writeFileSync(optional, 'wal');
  const result = auditCatalogStorageTargets({
    dataDir, targets: [optional], optionalTargets: [optional], inspectObject: accept,
  });
  assert.deepEqual(result.missingTargets, []);
  assert.ok(result.manifest.some((entry) => entry.path === optional && entry.objectType === 'file'));
});


test('labels requested roots, recursive descendants and inspected ancestors distinctly', (t) => {
  const dataDir = fixture(t);
  const systemsDir = path.join(dataDir, 'systems');
  const systemDir = path.join(systemsDir, 'alpha');
  fs.mkdirSync(path.join(systemDir, 'attachments'), { recursive: true, mode: 0o700 });
  const nestedFile = path.join(systemDir, 'attachments', 'receipt.pdf');
  const booksDb = path.join(systemsDir, 'alpha.db');
  fs.writeFileSync(nestedFile, 'receipt');
  fs.writeFileSync(booksDb, 'db');

  const result = auditCatalogStorageTargets({
    dataDir,
    targets: [systemDir, booksDb],
    inspectObject: accept,
  });
  const byPath = new Map(result.manifest.map((entry) => [entry.path, entry]));
  assert.equal(byPath.get(systemsDir).scope, 'ancestor');
  assert.equal(byPath.get(systemDir).scope, 'target');
  assert.equal(byPath.get(nestedFile).scope, 'descendant');
  assert.equal(byPath.get(booksDb).scope, 'target');
});


test('enforces one aggregate object limit across separate directory roots', (t) => {
  const dataDir = fixture(t);
  const first = path.join(dataDir, 'first');
  const second = path.join(dataDir, 'second');
  fs.mkdirSync(first, { mode: 0o700 });
  fs.mkdirSync(second, { mode: 0o700 });
  fs.writeFileSync(path.join(first, 'one.db'), 'one');
  fs.writeFileSync(path.join(second, 'two.db'), 'two');

  assert.throws(() => auditCatalogStorageTargets({
    dataDir,
    targets: [first, second],
    inspectObject: accept,
    maxObjects: 3,
  }), /maximum object count/);
});

test('bounds target path depth before filesystem traversal', (t) => {
  const dataDir = fixture(t);
  const deepDir = path.join(dataDir, 'one', 'two');
  fs.mkdirSync(deepDir, { recursive: true, mode: 0o700 });
  const target = path.join(deepDir, 'books.db');
  fs.writeFileSync(target, 'db');

  assert.throws(() => auditCatalogStorageTargets({
    dataDir,
    targets: [target],
    inspectObject: accept,
    maxDepth: 2,
  }), /maximum path depth/);
});

test('rejects an operation target list larger than the configured object budget', (t) => {
  const dataDir = fixture(t);
  assert.throws(() => auditCatalogStorageTargets({
    dataDir,
    targets: [path.join(dataDir, 'one'), path.join(dataDir, 'two')],
    inspectObject: accept,
    maxObjects: 1,
  }), /complete target list/);
});


test('enforces the aggregate object budget before traversing a later target root', (t) => {
  const dataDir = fixture(t);
  const first = path.join(dataDir, 'first');
  const second = path.join(dataDir, 'second');
  fs.mkdirSync(first, { mode: 0o700 });
  fs.mkdirSync(second, { mode: 0o700 });
  fs.writeFileSync(path.join(first, 'one.db'), 'one');
  fs.writeFileSync(path.join(second, 'two.db'), 'two');
  let inspected = 0;

  assert.throws(() => auditCatalogStorageTargets({
    dataDir,
    targets: [first, second],
    inspectObject: () => {
      inspected += 1;
      return { verified: true };
    },
    maxObjects: 3,
  }), /maximum object count/);
  assert.equal(inspected, 3, 'the second root must receive only the remaining aggregate budget');
});


test('verifies the existing Linux DATA_DIR parent before creating a missing leaf', (t) => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-data-dir-parent-')));
  const dataDir = path.join(parent, 'catalog');
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const calls = [];

  const result = ensureCatalogDataDirectory({
    dataDir,
    platform: 'linux',
    serviceUser: 'entry',
    serviceGroup: 'entry',
    verifyLinux(args) {
      calls.push(args.target);
      assert.equal(args.target, parent);
      assert.equal(fs.existsSync(dataDir), false, 'DATA_DIR must not exist before parent verification');
    },
  });

  assert.deepEqual(calls, [parent]);
  assert.deepEqual(result, { path: dataDir, created: true });
  assert.equal(fs.statSync(dataDir).isDirectory(), true);
  assert.equal(fs.statSync(dataDir).mode & 0o077, 0, 'new DATA_DIR must be owner-only');
});

test('a failed parent trust check leaves a missing DATA_DIR uncreated', (t) => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-data-dir-reject-')));
  const dataDir = path.join(parent, 'catalog');
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const unsafe = new Error('untrusted DATA_DIR parent');

  assert.throws(() => ensureCatalogDataDirectory({
    dataDir,
    platform: 'linux',
    serviceUser: 'entry',
    serviceGroup: 'entry',
    verifyLinux() {
      assert.equal(fs.existsSync(dataDir), false);
      throw unsafe;
    },
  }), (error) => error === unsafe);
  assert.equal(fs.existsSync(dataDir), false);
});

test('macOS missing-leaf verification is delegated with allowMissingTarget before creation', (t) => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-data-dir-macos-')));
  const dataDir = path.join(parent, 'catalog');
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  let verified = null;

  ensureCatalogDataDirectory({
    dataDir,
    platform: 'darwin',
    uid: 501,
    username: 'entry',
    verifyMacOS(args) {
      verified = args;
      assert.equal(fs.existsSync(dataDir), false);
    },
  });

  assert.equal(verified.target, dataDir);
  assert.equal(verified.allowMissingTarget, true);
  assert.equal(fs.statSync(dataDir).mode & 0o077, 0);
});


test('production Catalog migration refuses a missing DATA_DIR before recursive creation', async (t) => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-migration-trust-missing-')));
  const dataDir = path.join(parent, 'not-created', 'catalog');
  const previousNodeEnv = process.env.NODE_ENV;
  t.after(() => {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    fs.rmSync(parent, { recursive: true, force: true });
  });
  process.env.NODE_ENV = ' Production ';

  await assert.rejects(
    () => openOrMigrateCatalog(dataDir),
    /Production Catalog migration requires a storage trust auditor and mandatory trust enforcement/
  );
  assert.equal(fs.existsSync(dataDir), false);
  assert.equal(fs.existsSync(path.dirname(dataDir)), false, 'unverified intermediate parents must not be created');
});

test('production Catalog migration audits the existing DATA_DIR before creating migration state or backups', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-migration-trust-existing-')));
  const legacyDbPath = path.join(dataDir, 'ledger.db');
  fs.writeFileSync(legacyDbPath, 'legacy-db-bytes');
  const previousNodeEnv = process.env.NODE_ENV;
  t.after(() => {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  process.env.NODE_ENV = 'production';
  const unsafe = new Error('DATA_DIR contains an untrusted legacy database');
  let auditCalls = 0;

  await assert.rejects(
    () => openOrMigrateCatalog(dataDir, {
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets) {
          auditCalls += 1;
          assert.deepEqual(targets, [dataDir]);
          throw unsafe;
        },
      },
    }),
    (error) => error === unsafe
  );

  assert.equal(auditCalls, 1);
  assert.equal(fs.readFileSync(legacyDbPath, 'utf8'), 'legacy-db-bytes');
  assert.deepEqual(fs.readdirSync(dataDir), ['ledger.db'], 'migration marker, snapshot and backup must not be created');
});


test('production Catalog migration rejects an auditor bound to a different DATA_DIR before migration writes', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-migration-wrong-auditor-')));
  const legacyDbPath = path.join(dataDir, 'ledger.db');
  fs.writeFileSync(legacyDbPath, 'legacy-db-bytes');
  const previousNodeEnv = process.env.NODE_ENV;
  t.after(() => {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  process.env.NODE_ENV = 'production';
  let auditCalls = 0;

  await assert.rejects(
    () => openOrMigrateCatalog(dataDir, {
      requireStorageTrust: true,
      storageTrustAuditor: {
        dataDir: path.join(dataDir, 'other'),
        auditTargets() {
          auditCalls += 1;
          return Object.freeze({});
        },
      },
    }),
    /must be bound to the exact canonical DATA_DIR/
  );

  assert.equal(auditCalls, 0);
  assert.deepEqual(fs.readdirSync(dataDir), ['ledger.db']);
});

test('production Catalog migration validates the root manifest and applies owner-only umask before opening', async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-migration-root-manifest-')));
  fs.writeFileSync(path.join(dataDir, 'catalog.db'), 'catalog');
  fs.writeFileSync(path.join(dataDir, '.legacy-catalog-migration.json'), JSON.stringify({
    version: 1, status: 'completed', migrationId: 'test-migration',
  }));
  const previousNodeEnv = process.env.NODE_ENV;
  const previousUmask = process.umask(0o027);
  t.after(() => {
    process.umask(previousUmask);
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  process.env.NODE_ENV = 'production';
  const rootEntry = Object.freeze({ path: dataDir, objectType: 'directory', scope: 'target' });
  const rootManifest = Object.freeze({
    dataDir,
    targetCount: 1,
    targetPaths: Object.freeze([dataDir]),
    optionalTargets: Object.freeze([]),
    missingTargets: Object.freeze([]),
    inspectedObjectCount: 1,
    manifest: Object.freeze([rootEntry]),
  });
  let auditCalls = 0;
  const open = createCatalogMigrationOpener({
    createCatalogInstance: () => 'opened',
  });

  const result = await open(dataDir, {
    requireStorageTrust: true,
    storageTrustAuditor: {
      dataDir,
      auditTargets(targets) {
        auditCalls += 1;
        assert.deepEqual(targets, [dataDir]);
        return rootManifest;
      },
    },
  });

  assert.equal(result, 'opened');
  assert.equal(auditCalls, 1);
  assert.equal(process.umask(), 0o077, 'migration must preserve or strengthen the owner-only mask');
});


test('mandatory-trust createCatalog audits DATA_DIR before creating any Catalog storage', (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-root-audit-')));
  const unsafe = new Error('untrusted pre-existing Catalog storage');
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  assert.throws(
    () => createCatalog(dataDir, {
      requireStorageTrust: true,
      disableTraceStore: true,
      storageTrustAuditor: {
        dataDir,
        auditTargets(targets) {
          assert.deepEqual(targets, [dataDir]);
          throw unsafe;
        },
      },
    }),
    (error) => error === unsafe
  );

  for (const entry of ['catalog.db', 'systems', 'backups', 'traces.db']) {
    assert.equal(fs.existsSync(path.join(dataDir, entry)), false, entry + ' must not be created before root trust passes');
  }
});

test('rejects inspector results that do not explicitly attest successful verification', (t) => {
  const dataDir = fixture(t);
  const target = path.join(dataDir, 'books.db');
  fs.writeFileSync(target, 'db');

  for (const result of [null, undefined, {}, { accepted: true }, { verified: false }]) {
    assert.throws(() => auditCatalogStorageTargets({
      dataDir,
      targets: [target],
      inspectObject: () => result,
    }), /did not explicitly verify the object/);
  }
});

test('rejects a directory-ancestor inspector result without explicit verification attestation', (t) => {
  const dataDir = fixture(t);
  const systemsDir = path.join(dataDir, 'systems');
  const tenantDir = path.join(systemsDir, 'alpha');
  fs.mkdirSync(tenantDir, { recursive: true, mode: 0o700 });
  const booksDb = path.join(tenantDir, 'books.db');
  fs.writeFileSync(booksDb, 'db');

  const inspected = [];
  assert.throws(() => auditCatalogStorageTargets({
    dataDir,
    targets: [booksDb],
    inspectObject: ({ target, objectType }) => {
      inspected.push({ target, objectType });
      return target === systemsDir ? { verified: false } : { verified: true };
    },
  }), /did not explicitly verify the object/);

  assert.deepEqual(inspected, [{ target: systemsDir, objectType: 'directory' }],
    'preflight must reject the first unverified ancestor before inspecting descendants or the target');
});

