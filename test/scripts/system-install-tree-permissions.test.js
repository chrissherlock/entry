import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const installerPath = path.join(repoRoot, 'scripts/install-entry.sh');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'entry-system-tree-'));

function findFirst(root, expression) {
  const result = spawnSync('find', [root, ...expression, '-print', '-quit'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test('system-wide tree checks accept a root-owned, non-writable tree', { skip: process.getuid?.() !== 0 }, (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.writeFileSync(path.join(root, 'scripts', 'start entry.sh'), '#!/bin/sh\n');
  fs.chmodSync(root, 0o755);
  fs.chmodSync(path.join(root, 'scripts'), 0o755);
  fs.chmodSync(path.join(root, 'scripts', 'start entry.sh'), 0o644);

  assert.equal(findFirst(root, ['!', '-user', 'root']), '');
  assert.equal(findFirst(root, ['-perm', '-0022']), '');
  assert.equal(findFirst(root, ['-type', 'l']), '');
  assert.equal(findFirst(root, ['!', '-type', 'f', '!', '-type', 'd', '!', '-type', 'l']), '');
});

test('system-wide tree check detects non-root-owned entries', (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'operator file');
  fs.writeFileSync(file, 'not a secret');
  if (process.getuid?.() === 0) {
    try {
      fs.chownSync(file, 65534, 65534);
    } catch {
      t.skip('test runner cannot change fixture ownership');
      return;
    }
  }
  assert.equal(findFirst(root, ['!', '-user', 'root']), file);
});

test('system-wide tree check detects group- or other-writable entries', (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'writable file');
  fs.writeFileSync(file, 'content');
  fs.chmodSync(file, 0o662);
  assert.equal(findFirst(root, ['-perm', '-0022']), file);
});

test('system-wide tree check detects symbolic links and unsupported filesystem entries', (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, 'target');
  fs.writeFileSync(target, 'content');
  const link = path.join(root, 'link');
  fs.symlinkSync(target, link);
  assert.equal(findFirst(root, ['-type', 'l']), link);
  assert.equal(findFirst(root, ['!', '-type', 'f', '!', '-type', 'd', '!', '-type', 'l']), '');

  const fifo = path.join(root, 'named pipe');
  const created = spawnSync('mkfifo', [fifo], { encoding: 'utf8' });
  if (created.status === 0) {
    assert.equal(findFirst(root, ['!', '-type', 'f', '!', '-type', 'd', '!', '-type', 'l']), fifo);
  } else {
    t.diagnostic('mkfifo unavailable; special-entry assertion skipped');
  }
});

test('installer performs existing-tree checks before Git and npm mutation', () => {
  const source = fs.readFileSync(installerPath, 'utf8');
  const ownerCheck = source.indexOf('UNSAFE_OWNER=');
  const modeCheck = source.indexOf('UNSAFE_MODE=');
  const linkCheck = source.indexOf('UNSAFE_LINK=');
  const gitPull = source.indexOf('git -C "$INSTALL_DIR" pull');
  const npmInstall = source.indexOf('npm --prefix "$INSTALL_DIR" install');
  assert.ok(ownerCheck >= 0 && modeCheck > ownerCheck && linkCheck > modeCheck);
  assert.ok(gitPull > linkCheck, 'Git update must happen after the preflight');
  assert.ok(npmInstall > linkCheck, 'npm install must happen after the preflight');
});
