import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateExternalDataDirectory } from '../../scripts/validate-external-data-dir.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const installer = fs.readFileSync(path.join(root, 'scripts/install-entry.sh'), 'utf8');
const serviceInstaller = fs.readFileSync(path.join(root, 'scripts/install-service.sh'), 'utf8');
function fixture(t) {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-external-data-')));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const directory = path.join(parent, 'Entry External Data With Spaces');
  const calls = [];
  return { parent, directory, calls, validate(overrides = {}) {
    return validateExternalDataDirectory({
      dataDirectory: directory, serviceUser: 'entry-test', serviceGroup: 'entry-test', fsApi: fs, verifyPathTrust: () => {},
      verifyAccess: (args) => { calls.push(args); return { ok: true, detail: '' }; }, ...overrides,
    });
  }};
}
test('accepts accessible existing external directory with spaces without changing metadata', (t) => {
  const f = fixture(t); fs.mkdirSync(f.directory, { mode: 0o700 });
  const before = fs.lstatSync(f.directory), result = f.validate(), after = fs.lstatSync(f.directory);
  assert.equal(result.exists, true); assert.equal(result.directory, f.directory);
  assert.equal(after.uid, before.uid); assert.equal(after.gid, before.gid);
  assert.equal(after.mode & 0o7777, before.mode & 0o7777);
  assert.equal(f.calls[0].mode, 'read-write');
});
test('rejects missing external directory and reports nearest existing parent without creating it', (t) => {
  const f = fixture(t);
  assert.throws(() => f.validate(), (error) => error.message.includes('Nearest existing parent: ' + f.parent));
  assert.equal(fs.existsSync(f.directory), false); assert.equal(f.calls[0].mode, 'create-child');
});
test('reports missing-parent write/traverse failure without creating the path', (t) => {
  const f = fixture(t);
  assert.throws(() => f.validate({ verifyAccess: () => ({ ok: false, detail: 'Permission denied' }) }), /cannot create a child there: Permission denied/);
  assert.equal(fs.existsSync(f.directory), false);
});
test('rejects symlinked external path components', (t) => {
  const f = fixture(t), real = path.join(f.parent, 'real'); fs.mkdirSync(real); fs.symlinkSync(real, f.directory);
  assert.throws(() => f.validate(), /symbolic link/);
});
test('rejects non-directory path components', (t) => {
  const f = fixture(t); fs.writeFileSync(f.directory, 'not a directory');
  assert.throws(() => f.validate(), /not a directory/);
});
test('rejects managed default so external validation cannot bypass provisioning', () => {
  assert.throws(() => validateExternalDataDirectory({
    dataDirectory: '/var/lib/entry', serviceUser: 'entry', serviceGroup: 'entry', verifyAccess: () => ({ ok: true }),
  }), /dedicated provisioning helper/);
});
test('rejects failed service access without changing external directory metadata', (t) => {
  const f = fixture(t); fs.mkdirSync(f.directory, { mode: 0o700 }); const before = fs.lstatSync(f.directory);
  assert.throws(() => f.validate({ verifyAccess: () => ({ ok: false, detail: 'Permission denied' }) }), /cannot traverse the external data path/);
  const after = fs.lstatSync(f.directory);
  assert.equal(after.uid, before.uid); assert.equal(after.gid, before.gid);
  assert.equal(after.mode & 0o7777, before.mode & 0o7777);
});
test('installer validates external paths before dependency installation and service activation', () => {
  const call = installer.indexOf('validate-external-data-dir.mjs');
  const npmInstall = installer.indexOf('"$NPM_BIN" --prefix "$INSTALL_DIR" ci --omit=dev');
  const activation = installer.indexOf('install-service.sh" --system --data-dir "$DATA_DIR"');
  assert.ok(call >= 0 && call < npmInstall && npmInstall < activation);
});
test('direct systemd service installation validates external paths before unit activation', () => {
  const call = serviceInstaller.indexOf('validate-external-data-dir.mjs');
  const daemonReload = serviceInstaller.indexOf('systemctl daemon-reload', call);
  const enableNow = serviceInstaller.indexOf('systemctl enable --now entry.service', call);
  assert.ok(call >= 0 && daemonReload > call && enableNow > daemonReload);
});
