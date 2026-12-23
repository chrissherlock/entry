import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditCatalogStorageTargets } from '../../scripts/catalog-storage-trust.mjs';

function fixture(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-storage-trust-'));
  const dataDir = path.join(parent, 'data');
  fs.mkdirSync(dataDir, { mode: 0o700 });
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  return dataDir;
}

const accept = ({ target, objectType }) => ({ target, objectType, accepted: true });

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

  assert.throws(() => auditCatalogStorageTargets({
    dataDir,
    targets: [first, late],
    inspectObject: ({ target, objectType }) => {
      if (target === late && objectType === 'file') throw new Error('unsafe late descendant');
      return accept({ target, objectType });
    },
  }), /unsafe late descendant/);

  assert.equal(fs.readFileSync(first, 'utf8'), 'original-books');
  assert.equal(fs.readFileSync(late, 'utf8'), 'original-module');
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
