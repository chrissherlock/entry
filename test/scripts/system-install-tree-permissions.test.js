import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const installerPath = path.join(repoRoot, 'scripts/install-entry.sh');
const permissionHelperPath = path.join(repoRoot, 'scripts/secure-system-install-tree.sh');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'entry-system-tree-'));

function findFirst(root, expression) {
  // The temporary fixture root belongs to the CI runner; inspect its contents.
  const result = spawnSync('find', [root, '-mindepth', '1', ...expression, '-print', '-quit'], { encoding: 'utf8' });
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
  const npmInstall = source.indexOf('"$NPM_BIN" --prefix "$INSTALL_DIR" ci --omit=dev');
  assert.ok(ownerCheck >= 0 && modeCheck > ownerCheck && linkCheck > modeCheck);
  assert.ok(gitPull > linkCheck, 'Git update must happen after the preflight');
  assert.ok(npmInstall > linkCheck, 'npm install must happen after the preflight');
});

test('fresh system-wide permission helper establishes root-owned service-readable modes', { skip: process.getuid?.() !== 0 }, (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const nested = path.join(root, 'scripts');
  fs.mkdirSync(nested);
  const regular = path.join(nested, 'runtime.js');
  const executable = path.join(nested, 'start-entry.sh');
  fs.writeFileSync(regular, 'runtime');
  fs.writeFileSync(executable, '#!/bin/sh\\n');
  fs.chmodSync(root, 0o777);
  fs.chmodSync(nested, 0o777);
  fs.chmodSync(regular, 0o666);
  fs.chmodSync(executable, 0o777);

  const group = spawnSync('id', ['-gn'], { encoding: 'utf8' });
  assert.equal(group.status, 0, group.stderr);
  const result = spawnSync('bash', [permissionHelperPath, root, group.stdout.trim()], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);

  for (const target of [root, nested, regular, executable]) {
    const stat = fs.statSync(target);
    assert.equal(stat.uid, 0, `${target} must be root-owned`);
    assert.equal(stat.gid, process.getgid(), `${target} must use the service group`);
    assert.equal(stat.mode & 0o022, 0, `${target} must not be group/other writable`);
    assert.equal(stat.mode & 0o007, 0, `${target} must deny all other access`);
  }
  assert.equal(fs.statSync(root).mode & 0o2000, 0o2000, 'install root must retain setgid');
  assert.equal(fs.statSync(nested).mode & 0o2000, 0o2000, 'nested directory must retain setgid');
  assert.equal(fs.statSync(regular).mode & 0o040, 0o040, 'service group must read regular files');
  assert.equal(fs.statSync(executable).mode & 0o050, 0o050, 'service group must read and execute scripts');
});

test('fresh install permission helper refuses a symlink install root', (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, 'target');
  fs.mkdirSync(target);
  const link = path.join(root, 'install-link');
  fs.symlinkSync(target, link);
  const result = spawnSync('bash', [permissionHelperPath, link, 'root'], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.equal(fs.statSync(target).mode & 0o777, 0o755);
});

test('installer invokes permission helper only for a clone created in this run', () => {
  const source = fs.readFileSync(installerPath, 'utf8');
  const clone = source.indexOf('git clone "$REPO_URL" "$INSTALL_DIR"');
  const helper = source.indexOf('secure-system-install-tree.sh');
  const existingTreeCheck = source.indexOf('UNSAFE_OWNER=');
  assert.ok(existingTreeCheck >= 0 && clone > existingTreeCheck);
  assert.ok(helper > clone, 'permission helper must run after the clone');
  const freshMarker = source.indexOf('FRESH_SYSTEM_INSTALL="true"');
  const guardedBlock = source.indexOf('if [[ "$SYSTEM_WIDE" == "true" && "$FRESH_SYSTEM_INSTALL" == "true" ]]');
  assert.ok(freshMarker > 0 && freshMarker < clone, 'fresh-install marker must be set before clone');
  assert.ok(guardedBlock > clone && helper > guardedBlock, 'permission helper must run only after fresh clone');
});


test('installer detects legacy default data before Git or npm mutation', () => {
  const source = fs.readFileSync(installerPath, 'utf8');
  const legacyDetection = source.indexOf('Legacy application data was found');
  const gitPull = source.indexOf('git -C "$INSTALL_DIR" pull');
  const npmInstall = source.indexOf('"$NPM_BIN" --prefix "$INSTALL_DIR" ci --omit=dev');
  assert.ok(legacyDetection >= 0);
  assert.ok(gitPull > legacyDetection, 'legacy data detection must precede Git update');
  assert.ok(npmInstall > legacyDetection, 'legacy data detection must precede npm install');
  assert.match(source, /Object\.hasOwn\(settings, 'DATA_DIR'\)/);
  assert.doesNotMatch(source, /Object\.hasOwn\(settings, 'DB_PATH'\)/);
  assert.match(source, /DATA_DIR:-\$INSTALL_DIR\/src\/data/);
  assert.doesNotMatch(source, /DATA_DIR:-\$INSTALL_DIR\/data/);
  assert.match(source, /process\.exit\(23\)/);
  assert.equal((source.match(/Legacy application data was found/g) ?? []).length, 2, 'legacy data must be checked with and without an explicit --data-dir');
  assert.match(source, /--data-dir does not bypass this safety check/);
  assert.match(source, /Changing it to .* requires the explicit verified migration workflow/);
});

test('installer makes shell scripts executable without granting other-user access', () => {
  const source = fs.readFileSync(installerPath, 'utf8');
  assert.match(source, /chmod ug\+x "\$INSTALL_DIR\/scripts\/"\*\.sh/);
  assert.doesNotMatch(source, /chmod \+x "\$INSTALL_DIR\/scripts\/"\*\.sh/);
});

test('installer validates existing deployment config before Git or npm mutation', () => {
  const source = fs.readFileSync(installerPath, 'utf8');
  const configRead = source.indexOf('read-deployment-config.mjs');
  const gitPull = source.indexOf('git -C "$INSTALL_DIR" pull');
  const npmInstall = source.indexOf('"$NPM_BIN" --prefix "$INSTALL_DIR" ci --omit=dev');
  assert.ok(configRead >= 0);
  assert.ok(gitPull > configRead, 'deployment config validation must precede Git update');
  assert.ok(npmInstall > configRead, 'deployment config validation must precede npm install');
  assert.match(source, /--require-root-owner/);
  const dataPathChangeGuard = source.indexOf('changing the configured data directory requires the explicit verified migration workflow');
  assert.ok(dataPathChangeGuard >= 0 && dataPathChangeGuard < gitPull, 'data directory changes must be rejected before Git update');
  assert.match(source, /CONFIG_PRESENT="true"/);
});

test('installer bootstraps deployment config after clone and before npm install', () => {
  const source = fs.readFileSync(installerPath, 'utf8');
  const clone = source.indexOf('git clone "$REPO_URL" "$INSTALL_DIR"');
  const writer = source.indexOf('write-deployment-config.mjs');
  const npmInstall = source.indexOf('"$NPM_BIN" --prefix "$INSTALL_DIR" ci --omit=dev');
  assert.ok(clone >= 0 && writer > clone);
  assert.ok(npmInstall > writer, 'deployment config must be written before npm lifecycle scripts');
  assert.match(source, /--legacy-env-file "\$INSTALL_DIR\/\.env"/);
  assert.match(source, /storage\.environmentFile/);
  assert.match(source, /CONFIG_SERVICE_USER/);
  assert.match(source, /CONFIG_SERVICE_GROUP/);
});

test('system-wide runtime environment is generated from deployment config values', () => {
  const source = fs.readFileSync(installerPath, 'utf8');
  assert.match(source, /ENV_FILE=.*storage\.environmentFile/);
  assert.ok(source.includes('ENV_ARGS+=(--set "PORT=$PORT" --set "HOST=$HOST" --set "NODE_ENV=$NODE_ENV")'));
  assert.ok(source.includes('ENV_ARGS+=(--set "NODE_BIN=$NODE_BIN")'));
  assert.match(source, /--set "DATA_DIR=\$DATA_DIR"/);
  assert.match(source, /chown "root:\$SVC_GROUP" "\$ENV_FILE"/);
});

test('system-wide installer shell syntax is valid', () => {
  const result = spawnSync('bash', ['-n', installerPath], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

import { validateSystemInstallPath } from '../../scripts/validate-system-install-path.mjs';

function fakeDirectory(uid = 0, mode = 0o40755) {
  return { uid, mode, isDirectory: () => true, isSymbolicLink: () => false };
}
function fakeLstat(entries) {
  return (target) => {
    if (!Object.hasOwn(entries, target)) {
      const error = new Error('missing');
      error.code = 'ENOENT';
      throw error;
    }
    return entries[target];
  };
}

test('install path preflight accepts accessible root-owned ancestors and a missing leaf with spaces', () => {
  const entries = { '/': fakeDirectory(), '/opt': fakeDirectory(), '/opt/Entry Deployments': fakeDirectory() };
  const traversed = [];
  const result = validateSystemInstallPath({
    installDir: '/opt/Entry Deployments/entry', serviceUser: 'entry', serviceGroup: 'entry',
    lstatSync: fakeLstat(entries), canTraverse: (_user, _group, directory) => traversed.push(directory),
  });
  assert.equal(result.installDir, '/opt/Entry Deployments/entry');
  assert.deepEqual(traversed, ['/', '/opt', '/opt/Entry Deployments']);
});

test('install path preflight rejects a parent the service user cannot traverse', () => {
  const entries = { '/': fakeDirectory(), '/srv': fakeDirectory(), '/srv/private': fakeDirectory() };
  assert.throws(() => validateSystemInstallPath({
    installDir: '/srv/private/entry', serviceUser: 'entry', serviceGroup: 'entry',
    lstatSync: fakeLstat(entries),
    canTraverse: (_user, _group, directory) => { if (directory === '/srv/private') throw new Error('permission denied'); },
  }), /cannot traverse installation path ancestor: \/srv\/private/);
});

test('install path preflight rejects non-root-owned and writable ancestors', () => {
  for (const unsafe of [fakeDirectory(1000), fakeDirectory(0, 0o40775)]) {
    const entries = { '/': fakeDirectory(), '/srv': unsafe };
    assert.throws(() => validateSystemInstallPath({
      installDir: '/srv/entry', serviceUser: 'entry', serviceGroup: 'entry',
      lstatSync: fakeLstat(entries), canTraverse: () => {},
    }), /must be root-owned and not group\/other-writable/);
  }
});

test('install path preflight rejects symlinked and non-directory ancestors', () => {
  const symlink = { uid: 0, mode: 0o120777, isDirectory: () => false, isSymbolicLink: () => true };
  for (const unsafe of [symlink, { uid: 0, mode: 0o100644, isDirectory: () => false, isSymbolicLink: () => false }]) {
    const entries = { '/': fakeDirectory(), '/srv': unsafe };
    assert.throws(() => validateSystemInstallPath({
      installDir: '/srv/entry', serviceUser: 'entry', serviceGroup: 'entry',
      lstatSync: fakeLstat(entries), canTraverse: () => {},
    }), /symlink or non-directory component/);
  }
});

test('install path preflight refuses a missing immediate parent', () => {
  assert.throws(() => validateSystemInstallPath({
    installDir: '/missing/entry', serviceUser: 'entry', serviceGroup: 'entry',
    lstatSync: fakeLstat({ '/': fakeDirectory() }), canTraverse: () => {},
  }), /Installation parent does not exist/);
});

test('installer runs ancestor preflight before mkdir, clone, Git pull and npm install', () => {
  const source = fs.readFileSync(installerPath, 'utf8');
  const preflight = source.indexOf('validate-system-install-path.mjs');
  const mkdir = source.indexOf('mkdir -p "$(dirname "$INSTALL_DIR")"');
  const clone = source.indexOf('git clone "$REPO_URL" "$INSTALL_DIR"');
  const pull = source.indexOf('git -C "$INSTALL_DIR" pull');
  const npm = source.indexOf('"$NPM_BIN" --prefix "$INSTALL_DIR" ci --omit=dev');
  assert.ok(preflight >= 0);
  assert.ok(mkdir > preflight && clone > preflight && pull > preflight && npm > preflight);
});
