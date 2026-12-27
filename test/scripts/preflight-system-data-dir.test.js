import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { preflightSystemDataDirectory } from '../../scripts/preflight-system-data-dir.mjs';

const common = {
  configFile: '/etc/entry/entry.json',
  installRoot: '/opt/entry',
  legacyEnvFile: '/opt/entry/.env',
  serviceUser: 'entry-operator',
  serviceGroup: 'entry-operators',
  resolveServiceIdentity: () => ({ uid: 1200, gid: 1200 }),
  platform: 'linux',
};

function missingConfigFs(extra = {}) {
  return {
    lstatSync(target) {
      if (target === common.configFile) {
        const error = new Error('missing config');
        error.code = 'ENOENT';
        throw error;
      }
      if (extra.lstatSync) return extra.lstatSync(target);
      const error = new Error('missing path');
      error.code = 'ENOENT';
      throw error;
    },
  };
}

test('preflights the effective external DATA_DIR from legacy environment without mutation', () => {
  const calls = [];
  const result = preflightSystemDataDirectory({
    ...common,
    fsApi: missingConfigFs(),
    readEnv: () => ({ DATA_DIR: '/srv/entry-data' }),
    validateExternal: (args) => calls.push(args),
  });
  assert.equal(result.directory, '/srv/entry-data');
  assert.equal(result.managed, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].dataDirectory, '/srv/entry-data');
  assert.equal(calls[0].serviceUser, 'entry-operator');
});

test('uses explicit data-dir when no legacy DATA_DIR is configured', () => {
  const calls = [];
  const result = preflightSystemDataDirectory({
    ...common,
    dataDirOverride: '/mnt/accounting data',
    fsApi: missingConfigFs(),
    readEnv: () => ({}),
    validateExternal: (args) => calls.push(args),
  });
  assert.equal(result.directory, '/mnt/accounting data');
  assert.equal(calls[0].dataDirectory, '/mnt/accounting data');
});

test('rejects an explicit change to a legacy .env DATA_DIR before path validation', () => {
  let validated = false;
  assert.throws(() => preflightSystemDataDirectory({
    ...common,
    dataDirOverride: '/srv/new-data',
    fsApi: missingConfigFs(),
    readEnv: () => ({ DATA_DIR: '/srv/old-data' }),
    validateExternal: () => { validated = true; },
  }), /Changing an existing legacy DATA_DIR/);
  assert.equal(validated, false);
});

test('rejects an explicit change to an established deployment DATA_DIR before validation', () => {
  const config = {
    installation: { root: '/opt/entry' },
    service: { user: 'entry-operator', group: 'entry-operators' },
    storage: { dataDirectory: '/srv/current-data' },
  };
  const fsApi = {
    lstatSync() { return { isSymbolicLink: () => false, isFile: () => true, isDirectory: () => true }; },
  };
  let validated = false;
  assert.throws(() => preflightSystemDataDirectory({
    ...common,
    dataDirOverride: '/srv/new-data',
    fsApi,
    readConfig: () => config,
    validateExternal: () => { validated = true; },
  }), /Changing an existing data directory/);
  assert.equal(validated, false);
});

test('checks managed parents without creating a missing managed DATA_DIR', () => {
  const calls = [];
  const result = preflightSystemDataDirectory({
    ...common,
    fsApi: missingConfigFs(),
    readEnv: () => ({}),
    validateManagedParents: (_fs, target) => calls.push(['parents', target]),
    verifyPathTrust: (args) => calls.push(['trust', args.target]),
    provisionManaged: () => assert.fail('preflight must not provision a missing directory'),
  });
  assert.equal(result.directory, '/var/lib/entry');
  assert.equal(result.managed, true);
  assert.deepEqual(calls, [['parents', '/var/lib/entry'], ['trust', '/var/lib']]);
});

test('validates an existing managed directory using the provisioning contract without recreating it', () => {
  const calls = [];
  const fsApi = missingConfigFs({
    lstatSync: (target) => {
      if (target === '/var/lib/entry') return { isSymbolicLink: () => false, isDirectory: () => true };
      const error = new Error('missing path');
      error.code = 'ENOENT';
      throw error;
    },
  });
  const result = preflightSystemDataDirectory({
    ...common,
    fsApi,
    readEnv: () => ({}),
    provisionManaged: (args) => calls.push(args),
    validateManagedParents: () => assert.fail('existing target uses the full provisioner validation'),
  });
  assert.equal(result.directory, '/var/lib/entry');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].serviceUid, 1200);
  assert.equal(calls[0].serviceGid, 1200);
});

test('rejects non-Linux system-wide preflight explicitly', () => {
  assert.throws(() => preflightSystemDataDirectory({ ...common, platform: 'darwin' }), /only on Linux/);
});

test('system installer stages and validates the exact release before mutating the real installation', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const installer = fs.readFileSync(path.join(root, 'scripts/install-entry.sh'), 'utf8');
  const preflight = installer.indexOf('preflight-system-data-dir.mjs" "${PREFLIGHT_ARGS[@]}"');
  const installPathCheck = installer.indexOf('validate-system-install-path.mjs"');
  const stagedClone = installer.indexOf('git clone --branch main --single-branch "$PREFLIGHT_REPO_URL" "$PREFLIGHT_DIR"');
  const stagedFreshClone = installer.indexOf('git clone "$PREFLIGHT_REPO_URL" "$PREFLIGHT_DIR"');
  const updateFetch = installer.indexOf('git -C "$INSTALL_DIR" fetch "$PREFLIGHT_DIR" "$PREFLIGHT_REF"');
  const updateMerge = installer.indexOf('git -C "$INSTALL_DIR" merge --ff-only FETCH_HEAD');
  const installClone = installer.indexOf('git clone --no-hardlinks "$PREFLIGHT_DIR" "$INSTALL_DIR"');
  const configWrite = installer.indexOf('write-deployment-config.mjs');
  const entryDirectoryChown = installer.indexOf('chown "root:$SVC_GROUP" /etc/entry');
  const ocrInstall = installer.indexOf('apt-get install -y -qq tesseract-ocr poppler-utils');
  const brewOcrInstall = installer.indexOf('brew install tesseract poppler');
  const npmInstall = installer.indexOf('"$NPM_BIN" --prefix "$INSTALL_DIR" ci --omit=dev');
  const serviceActivation = installer.indexOf('install-service.sh" --system --data-dir "$DATA_DIR"');
  assert.ok(stagedClone >= 0 && stagedFreshClone >= 0 && stagedClone < preflight && stagedFreshClone < preflight);
  assert.ok(installPathCheck >= 0 && installPathCheck < preflight);
  for (const mutation of [updateFetch, updateMerge, installClone, configWrite, entryDirectoryChown, ocrInstall, brewOcrInstall, npmInstall, serviceActivation]) {
    assert.ok(mutation > preflight, 'preflight must precede every installation mutation');
  }
  assert.match(installer, /PREFLIGHT_SHA=.*rev-parse HEAD/);
  assert.match(installer, /FETCHED_SHA.*PREFLIGHT_SHA/);
});

test('system installer applies the explicitly requested config migration only after DATA_DIR preflight', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const installer = fs.readFileSync(path.join(root, 'scripts/install-entry.sh'), 'utf8');
  const preflight = installer.indexOf('preflight-system-data-dir.mjs" "${PREFLIGHT_ARGS[@]}"');
  const migration = installer.indexOf('CONFIG_MIGRATOR="$PREFLIGHT_DIR/scripts/migrate-deployment-config.mjs"');
  assert.ok(preflight >= 0 && migration > preflight);
});
