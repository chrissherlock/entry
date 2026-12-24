import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditCatalogDescendants } from '../../scripts/audit-catalog-descendant-trust.mjs';

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-descendant-audit-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('audits nested directories and regular files in deterministic order', (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, 'z-dir'));
  fs.mkdirSync(path.join(root, 'a-dir'));
  fs.writeFileSync(path.join(root, 'z-dir', 'ledger.sqlite'), 'db');
  fs.writeFileSync(path.join(root, 'a-dir', 'attachment.bin'), 'attachment');
  const inspected = [];
  const result = auditCatalogDescendants({
    root,
    inspectObject: ({ target, objectType }) => {
      inspected.push([path.relative(root, target) || '.', objectType]);
      return { verified: true };
    },
  });
  assert.deepEqual(inspected, [
    ['.', 'directory'],
    ['a-dir', 'directory'],
    ['z-dir', 'directory'],
    [path.join('a-dir', 'attachment.bin'), 'file'],
    [path.join('z-dir', 'ledger.sqlite'), 'file'],
  ]);
  assert.equal(result.count, 5);
  assert.equal(result.manifest.length, 5);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.manifest));
  assert.ok(result.manifest.every(Object.isFrozen));
});

test('does not enumerate the canonical root unless its own trust inspector explicitly accepts it', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'sentinel'), 'untouched');
  const enumerated = [];
  const fsApi = {
    ...fs,
    readdirSync(target, options) {
      enumerated.push(target);
      return fs.readdirSync(target, options);
    },
  };

  assert.throws(() => auditCatalogDescendants({
    root,
    fsApi,
    inspectObject: ({ target, objectType }) => {
      assert.equal(target, root);
      assert.equal(objectType, 'directory');
      return { verified: false };
    },
  }), /did not explicitly verify the object/);

  assert.deepEqual(enumerated, [], 'the root must be accepted before its entries are enumerated');
  assert.equal(fs.readFileSync(path.join(root, 'sentinel'), 'utf8'), 'untouched');
});

test('does not enumerate an unsafe directory after its inspector rejects it', (t) => {
  const root = fixture(t);
  const unsafe = path.join(root, 'unsafe');
  fs.mkdirSync(unsafe);
  fs.writeFileSync(path.join(unsafe, 'sentinel'), 'untouched');
  const enumerated = [];
  const fsApi = {
    ...fs,
    readdirSync(target, options) {
      enumerated.push(target);
      return fs.readdirSync(target, options);
    },
  };
  assert.throws(() => auditCatalogDescendants({
    root,
    fsApi,
    inspectObject: ({ target, objectType }) => {
      if (target === unsafe && objectType === 'directory') throw new Error('unsafe directory');
      return { verified: true };
    },
  }), /unsafe directory/);
  assert.deepEqual(enumerated, [root]);
  assert.equal(fs.readFileSync(path.join(unsafe, 'sentinel'), 'utf8'), 'untouched');
});

test('rejects symbolic links and does not follow their targets', (t) => {
  const root = fixture(t);
  const outside = fixture(t);
  fs.writeFileSync(path.join(outside, 'sentinel'), 'outside');
  fs.symlinkSync(outside, path.join(root, 'linked'));
  assert.throws(() => auditCatalogDescendants({
    root,
    inspectObject: () => ({ verified: true }),
  }), /symbolic link/);
  assert.equal(fs.readFileSync(path.join(outside, 'sentinel'), 'utf8'), 'outside');
});

test('rejects unsupported filesystem object types', (t) => {
  const root = fixture(t);
  const target = path.join(root, 'special');
  fs.writeFileSync(target, 'placeholder');
  const fsApi = {
    ...fs,
    lstatSync(value) {
      const stat = fs.lstatSync(value);
      if (value !== target) return stat;
      return {
        ...stat,
        isDirectory: () => false,
        isFile: () => false,
        isSymbolicLink: () => false,
      };
    },
  };
  assert.throws(() => auditCatalogDescendants({
    root,
    fsApi,
    inspectObject: () => ({ verified: true }),
  }), /unsupported filesystem object/);
});

test('fails closed when directory enumeration is incomplete', (t) => {
  const root = fixture(t);
  const fsApi = {
    ...fs,
    readdirSync() { throw new Error('permission denied'); },
  };
  assert.throws(() => auditCatalogDescendants({
    root,
    fsApi,
    inspectObject: () => ({ verified: true }),
  }), /permission denied/);
});

test('enforces explicit depth and object-count bounds', (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, 'nested'));
  fs.writeFileSync(path.join(root, 'nested', 'file'), 'data');
  assert.throws(() => auditCatalogDescendants({
    root,
    maxDepth: 0,
    inspectObject: () => ({ verified: true }),
  }), /maximum depth/);
  assert.throws(() => auditCatalogDescendants({
    root,
    maxObjects: 2,
    inspectObject: () => ({ verified: true }),
  }), /maximum object count/);
});

test('rejects a non-canonical root', (t) => {
  const root = fixture(t);
  const fsApi = { ...fs, realpathSync: () => root + '/.' };
  assert.throws(() => auditCatalogDescendants({
    root,
    fsApi,
    inspectObject: () => ({ verified: true }),
  }), /not canonical/);
});


test('uses locale-independent ordering for recursive directory entries', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'Z-file'), 'upper');
  fs.writeFileSync(path.join(root, 'a-file'), 'lower');
  const original = String.prototype.localeCompare;
  String.prototype.localeCompare = function () {
    throw new Error('localeCompare must not be used for security manifest traversal');
  };
  try {
    const result = auditCatalogDescendants({
      root,
      inspectObject: () => ({ verified: true }),
    });
    assert.deepEqual(
      result.manifest.map((entry) => path.basename(entry.path)),
      [path.basename(root), 'Z-file', 'a-file']
    );
  } finally {
    String.prototype.localeCompare = original;
  }
});

test('rejects inspector results without an explicit successful verification attestation', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'books.db'), 'db');

  for (const result of [null, undefined, {}, { accepted: true }, { verified: false }]) {
    assert.throws(() => auditCatalogDescendants({
      root,
      inspectObject: () => result,
    }), /did not explicitly verify the object/);
  }
});

test('does not enumerate a descendant directory whose inspector does not attest verification', (t) => {
  const root = fixture(t);
  const unverified = path.join(root, 'unverified');
  fs.mkdirSync(unverified);
  fs.writeFileSync(path.join(unverified, 'sentinel'), 'untouched');
  const enumerated = [];
  const inspected = [];
  const fsApi = {
    ...fs,
    readdirSync(target, options) {
      enumerated.push(target);
      return fs.readdirSync(target, options);
    },
  };

  assert.throws(() => auditCatalogDescendants({
    root,
    fsApi,
    inspectObject: ({ target, objectType }) => {
      inspected.push({ target, objectType });
      return target === unverified ? { verified: false } : { verified: true };
    },
  }), /did not explicitly verify the object/);

  assert.deepEqual(inspected, [
    { target: root, objectType: 'directory' },
    { target: unverified, objectType: 'directory' },
  ]);
  assert.deepEqual(enumerated, [root],
    'an unverified descendant directory must not be enumerated');
  assert.equal(fs.readFileSync(path.join(unverified, 'sentinel'), 'utf8'), 'untouched');
});


test('batches siblings across already-inspected parent directories without enumerating an untrusted directory', (t) => {
  const root = fixture(t);
  const aDir = path.join(root, 'a-dir');
  const bDir = path.join(root, 'b-dir');
  fs.mkdirSync(aDir);
  fs.mkdirSync(bDir);
  const aFile = path.join(aDir, 'a.txt');
  const bFile = path.join(bDir, 'b.txt');
  fs.writeFileSync(aFile, 'a');
  fs.writeFileSync(bFile, 'b');
  const batches = [];
  const enumerated = [];
  const fsApi = {
    ...fs,
    readdirSync(target, options) {
      enumerated.push(target);
      return fs.readdirSync(target, options);
    },
  };
  const result = auditCatalogDescendants({
    root,
    fsApi,
    inspectObject: () => { throw new Error('single-object inspector should not be used'); },
    inspectObjects: (objects) => {
      batches.push(objects.map((object) => object.target));
      return objects.map(() => ({ verified: true }));
    },
  });
  assert.deepEqual(batches, [
    [root],
    [aDir, bDir],
    [aFile, bFile],
  ]);
  assert.deepEqual(enumerated, [root, aDir, bDir]);
  assert.equal(result.count, 5);
});
