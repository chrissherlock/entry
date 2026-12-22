import test from 'node:test';
import assert from 'node:assert/strict';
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

test('explicit data-dir takes precedence over legacy DATA_DIR during initial bootstrap', () => {
  const calls = [];
  const result = preflightSystemDataDirectory({
    ...common,
    dataDirOverride: '/mnt/accounting data',
    fsApi: missingConfigFs(),
    readEnv: () => ({ DATA_DIR: '/srv/old-data' }),
    validateExternal: (args) => calls.push(args),
  });
  assert.equal(result.directory, '/mnt/accounting data');
  assert.equal(calls[0].dataDirectory, '/mnt/accounting data');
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
