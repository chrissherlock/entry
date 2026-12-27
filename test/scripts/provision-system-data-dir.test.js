import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SYSTEM_DATA_DIRECTORY, provisionSystemDataDirectory } from '../../scripts/provision-system-data-dir.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const installer = fs.readFileSync(path.join(root, 'scripts/install-entry.sh'), 'utf8');
const serviceInstaller = fs.readFileSync(path.join(root, 'scripts/install-service.sh'), 'utf8');

function fixture(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-data-provision-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const directory = path.join(parent, 'entry-data');
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const gid = os.userInfo().gid;
  const map = (target) => target === DEFAULT_SYSTEM_DATA_DIRECTORY ? directory : target;
  const api = {
    ...fs,
    lstatSync: (target) => fs.lstatSync(map(target)),
    mkdirSync: (target, options) => fs.mkdirSync(map(target), options),
    chownSync: (target, owner, group) => fs.chownSync(map(target), owner, group),
    chmodSync: (target, mode) => fs.chmodSync(map(target), mode),
  };
  const verified = [];
  return {
    directory, uid, gid, api, verified,
    provision(overrides = {}) {
      return provisionSystemDataDirectory({
        dataDirectory: DEFAULT_SYSTEM_DATA_DIRECTORY, serviceUser: 'entry-test', serviceGroup: 'entry-test',
        serviceUid: uid, serviceGid: gid, fsApi: api, ownerUid: uid,
        requireRoot: false, requireProtectedParents: false, verifyPathTrust: () => {},
        verifyWriteAccess: (...args) => verified.push(args), ...overrides,
      });
    },
  };
}

test('provisions only the managed default with setgid service-group write access', (t) => {
  const f = fixture(t);
  const result = f.provision();
  assert.equal(result.created, true);
  const stat = fs.lstatSync(f.directory);
  assert.equal(stat.uid, f.uid);
  assert.equal(stat.gid, f.gid);
  assert.equal(stat.mode & 0o7777, 0o2770);
  assert.equal(f.verified.length, 1);
});

test('validates an existing directory without changing ownership or mode', (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.directory, { mode: 0o2770 });
  fs.chmodSync(f.directory, 0o2770);
  const before = fs.lstatSync(f.directory);
  const result = f.provision();
  const after = fs.lstatSync(f.directory);
  assert.equal(result.created, false);
  assert.equal(after.uid, before.uid);
  assert.equal(after.gid, before.gid);
  assert.equal(after.mode & 0o7777, before.mode & 0o7777);
});

test('refuses an existing directory with unsafe mode and does not repair it', (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.directory, { mode: 0o755 });
  assert.throws(() => f.provision(), /must have mode 2770/);
  assert.equal(fs.lstatSync(f.directory).mode & 0o7777, 0o755);
});

test('refuses a symlink at the managed data-directory path', (t) => {
  const f = fixture(t);
  const target = path.join(path.dirname(f.directory), 'target');
  fs.mkdirSync(target);
  fs.symlinkSync(target, f.directory);
  assert.throws(() => f.provision(), /real directory/);
});

test('refuses automatic provisioning of an external operator data directory', (t) => {
  const f = fixture(t);
  assert.throws(() => f.provision({
    dataDirectory: '/srv/entry-data', managedDefaultDirectory: '/srv/entry-data',
  }), /limited to the installer-managed default/);
});

test('refuses success when service-user write verification fails', (t) => {
  const f = fixture(t);
  assert.throws(() => f.provision({
    verifyWriteAccess: () => { throw new Error('permission denied'); },
  }), /permission denied/);
});

test('installer provisions the managed default before dependency install and service activation', () => {
  const call = installer.indexOf('provision-system-data-dir.mjs');
  const npmInstall = installer.indexOf('"$NPM_BIN" --prefix "$INSTALL_DIR" ci --omit=dev');
  const serviceActivation = installer.indexOf('install-service.sh" --system --data-dir "$DATA_DIR"');
  assert.ok(call >= 0 && call < npmInstall && npmInstall < serviceActivation);
  assert.match(installer, /if \[\[ "\$DATA_DIR" == "\/var\/lib\/entry" \]\]; then/);
  assert.match(installer, /--service-user "\$SVC_USER" --service-group "\$SVC_GROUP"/);
});

test('direct systemd service installation also provisions the managed default before activation', () => {
  const call = serviceInstaller.indexOf('provision-system-data-dir.mjs');
  const daemonReload = serviceInstaller.indexOf('systemctl daemon-reload', call);
  const enableNow = serviceInstaller.indexOf('systemctl enable --now entry.service', call);
  assert.ok(call >= 0 && daemonReload > call && enableNow > daemonReload);
  assert.match(serviceInstaller, /if \[\[ "\$MODE" == "install" && "\$DRY_RUN" != "true" \]\]; then/);
  assert.match(serviceInstaller, /if \[\[ "\$SYSTEMD_DATA_DIR" == "\/var\/lib\/entry" \]\]; then/);
});
