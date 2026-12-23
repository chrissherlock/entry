import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  inspectLegacyDataTree,
  copyAndVerifyLegacyData,
} from '../../scripts/copy-legacy-data.mjs';

function fixture(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-legacy-copy-')));
  const installRoot = path.join(base, 'opt', 'entry');
  const sourceDirectory = path.join(installRoot, 'src', 'data');
  const destinationDirectory = path.join(base, 'var', 'lib', 'entry');
  fs.mkdirSync(sourceDirectory, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(destinationDirectory), { recursive: true, mode: 0o755 });
  fs.writeFileSync(path.join(sourceDirectory, 'catalog.db'), Buffer.from('sqlite database bytes'));
  fs.writeFileSync(path.join(sourceDirectory, 'catalog.db-wal'), Buffer.from('wal sidecar'));
  fs.writeFileSync(path.join(sourceDirectory, 'catalog.db-shm'), Buffer.from('shm sidecar'));
  fs.mkdirSync(path.join(sourceDirectory, 'systems', 'alpha', 'attachments'), { recursive: true });
  fs.writeFileSync(path.join(sourceDirectory, 'systems', 'alpha', 'alpha.db'), 'system database');
  fs.writeFileSync(path.join(sourceDirectory, 'systems', 'alpha', 'attachments', 'receipt.pdf'), 'receipt bytes');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return { base, installRoot, sourceDirectory, destinationDirectory };
}

function runCopy(f) {
  return copyAndVerifyLegacyData({
    installRoot: f.installRoot,
    sourceDirectory: f.sourceDirectory,
    destinationDirectory: f.destinationDirectory,
    uid: process.getuid?.() ?? 0,
    gid: process.getgid?.() ?? 0,
  });
}

test('dry-run builds a deterministic manifest including SQLite sidecars and attachments', (t) => {
  const f = fixture(t);
  const first = inspectLegacyDataTree(f);
  const second = inspectLegacyDataTree(f);
  assert.deepEqual(first.entries, second.entries);
  assert.equal(first.fileCount, 5);
  assert.equal(first.totalBytes, Buffer.byteLength('sqlite database bytes')
    + Buffer.byteLength('wal sidecar') + Buffer.byteLength('shm sidecar')
    + Buffer.byteLength('system database') + Buffer.byteLength('receipt bytes'));
  assert.equal(fs.existsSync(f.destinationDirectory), false);
  assert.ok(first.entries.some((entry) => entry.path === 'catalog.db-wal'));
  assert.ok(first.entries.some((entry) => entry.path === path.join('systems', 'alpha', 'attachments', 'receipt.pdf')));
});

test('copy creates a verified destination and leaves every source byte unchanged', (t) => {
  const f = fixture(t);
  const before = inspectLegacyDataTree(f);
  const result = runCopy(f);
  assert.equal(result.verified, true);
  assert.deepEqual(result.manifest, before.entries);
  for (const entry of before.entries.filter((item) => item.type === 'file')) {
    assert.deepEqual(
      fs.readFileSync(path.join(f.destinationDirectory, entry.path)),
      fs.readFileSync(path.join(f.sourceDirectory, entry.path)),
    );
  }
  assert.deepEqual(inspectLegacyDataTree({
    installRoot: f.installRoot,
    sourceDirectory: f.sourceDirectory,
    destinationDirectory: f.destinationDirectory + '.other',
  }).entries, before.entries);
  assert.equal(fs.statSync(f.destinationDirectory).mode & 0o777, 0o750);
  assert.equal(fs.statSync(path.join(f.destinationDirectory, 'catalog.db')).mode & 0o777, 0o640);
});

test('source must be exactly installation root src/data', (t) => {
  const f = fixture(t);
  const other = path.join(f.installRoot, 'src', 'other');
  fs.mkdirSync(other, { recursive: true });
  assert.throws(() => inspectLegacyDataTree({
    ...f,
    sourceDirectory: other,
  }), /exactly the legacy/);
});

test('symlinks and special filesystem entries are rejected without following them', (t) => {
  const f = fixture(t);
  const outside = path.join(f.base, 'outside-secret');
  fs.writeFileSync(outside, 'must not copy');
  fs.symlinkSync(outside, path.join(f.sourceDirectory, 'escape'));
  assert.throws(() => inspectLegacyDataTree(f), /Symbolic links are not permitted/);
  assert.equal(fs.existsSync(f.destinationDirectory), false);
});

test('destination collision is refused and existing contents are unchanged', (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.destinationDirectory, { recursive: true });
  fs.writeFileSync(path.join(f.destinationDirectory, 'operator.txt'), 'keep');
  assert.throws(() => inspectLegacyDataTree(f), /already exists/);
  assert.equal(fs.readFileSync(path.join(f.destinationDirectory, 'operator.txt'), 'utf8'), 'keep');
});

test('source/destination overlap and symlinked destination parents are refused', (t) => {
  const f = fixture(t);
  assert.throws(() => inspectLegacyDataTree({
    ...f,
    destinationDirectory: path.join(f.sourceDirectory, 'nested'),
  }), /must not contain one another/);
  const realParent = path.join(f.base, 'real-parent');
  fs.mkdirSync(realParent);
  const linkParent = path.join(f.base, 'linked-parent');
  fs.symlinkSync(realParent, linkParent);
  assert.throws(() => inspectLegacyDataTree({
    ...f,
    destinationDirectory: path.join(linkParent, 'entry'),
  }), /real directories/);
});

test('interrupted copy reports incomplete destination and never removes or mutates source', (t) => {
  const f = fixture(t);
  const before = inspectLegacyDataTree(f);
  assert.throws(() => copyAndVerifyLegacyData({
    installRoot: f.installRoot,
    sourceDirectory: f.sourceDirectory,
    destinationDirectory: f.destinationDirectory,
    uid: process.getuid?.() ?? 0,
    gid: process.getgid?.() ?? 0,
    onAfterCopyFile(relativePath) {
      if (relativePath === 'catalog.db') throw new Error('simulated interruption');
    },
  }), /source remains untouched and destination may be incomplete/);
  assert.deepEqual(inspectLegacyDataTree({
    installRoot: f.installRoot,
    sourceDirectory: f.sourceDirectory,
    destinationDirectory: f.destinationDirectory + '.check',
  }).entries, before.entries);
  assert.equal(fs.existsSync(path.join(f.sourceDirectory, 'catalog.db')), true);
  assert.equal(fs.existsSync(f.destinationDirectory), true);
});

test('explicit numeric service uid and gid are required', (t) => {
  const f = fixture(t);
  assert.throws(() => copyAndVerifyLegacyData({
    installRoot: f.installRoot,
    sourceDirectory: f.sourceDirectory,
    destinationDirectory: f.destinationDirectory,
  }), /Explicit numeric service uid and gid/);
});

test('FIFO and other special entries are rejected', (t) => {
  if (process.platform === 'win32') return t.skip('FIFO creation is not supported on Windows');
  const f = fixture(t);
  const fifo = path.join(f.sourceDirectory, 'named-pipe');
  const result = spawnSync('mkfifo', [fifo]);
  if (result.status !== 0) return t.skip('mkfifo is unavailable');
  assert.throws(() => inspectLegacyDataTree(f), /Unsupported special filesystem entry/);
  assert.equal(fs.existsSync(f.destinationDirectory), false);
});

test('destination digest mismatch is detected after copy', (t) => {
  const f = fixture(t);
  assert.throws(() => copyAndVerifyLegacyData({
    installRoot: f.installRoot,
    sourceDirectory: f.sourceDirectory,
    destinationDirectory: f.destinationDirectory,
    uid: process.getuid?.() ?? 0,
    gid: process.getgid?.() ?? 0,
    onAfterCopyFile(relativePath) {
      if (relativePath === 'catalog.db') {
        fs.writeFileSync(path.join(f.destinationDirectory, relativePath), 'tampered');
      }
    },
  }), /Destination manifest differs/);
  assert.equal(fs.readFileSync(path.join(f.sourceDirectory, 'catalog.db'), 'utf8'), 'sqlite database bytes');
});

test('source mutation during copy is detected and original source is retained', (t) => {
  const f = fixture(t);
  assert.throws(() => copyAndVerifyLegacyData({
    installRoot: f.installRoot,
    sourceDirectory: f.sourceDirectory,
    destinationDirectory: f.destinationDirectory,
    uid: process.getuid?.() ?? 0,
    gid: process.getgid?.() ?? 0,
    onAfterCopyFile(relativePath) {
      if (relativePath === 'catalog.db') {
        fs.appendFileSync(path.join(f.sourceDirectory, relativePath), 'changed');
      }
    },
  }), /Legacy source changed/);
  assert.equal(fs.readFileSync(path.join(f.sourceDirectory, 'catalog.db'), 'utf8'), 'sqlite database byteschanged');
});
