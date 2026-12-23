import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { switchDeploymentStorage, restoreDeploymentStorage } from '../../scripts/switch-deployment-storage.mjs';

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-storage-switch-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const installRoot = path.join(root, 'opt', 'entry');
  const legacyData = path.join(installRoot, 'src', 'data');
  const destination = path.join(root, 'var', 'lib', 'entry');
  const configDirectory = path.join(root, 'etc', 'entry');
  const configFile = path.join(configDirectory, 'entry.json');
  const environmentFile = path.join(configDirectory, 'entry.env');
  fs.mkdirSync(legacyData, { recursive: true, mode: 0o700 });
  fs.mkdirSync(destination, { recursive: true, mode: 0o750 });
  fs.mkdirSync(configDirectory, { recursive: true, mode: 0o700 });
  fs.writeFileSync(configFile, JSON.stringify({
    version: 1,
    installation: { mode: 'system', root: installRoot, releaseStrategy: 'in-place' },
    service: { user: 'entry', group: 'entry', manager: 'systemd' },
    storage: {
      dataDirectory: legacyData,
      environmentFile,
      backupDirectory: path.join(root, 'var', 'lib', 'entry', 'backups'),
    },
    runtime: { host: '127.0.0.1', port: 3000, nodeEnvironment: 'production' },
  }, null, 2) + '\n', { mode: 0o600 });
  const env = [
    '# keep this comment',
    "SECRET='do-not-change'",
    "DATA_DIR='" + legacyData + "'",
    "DB_PATH='" + path.join(legacyData, 'catalog.sqlite') + "'",
    "HOST='127.0.0.1'",
    '',
  ].join('\n');
  fs.writeFileSync(environmentFile, env, { mode: 0o600 });
  return { root, installRoot, legacyData, destination, configDirectory, configFile, environmentFile, env };
}

test('switches deployment and runtime paths together and preserves unrelated environment bytes', (t) => {
  const f = fixture(t);
  const result = switchDeploymentStorage({
    configFile: f.configFile,
    destinationDirectory: f.destination,
    requireRootOwner: false,
  });
  const config = JSON.parse(fs.readFileSync(f.configFile, 'utf8'));
  const env = fs.readFileSync(f.environmentFile, 'utf8');
  assert.equal(result.changed, true);
  assert.equal(config.storage.dataDirectory, f.destination);
  assert.ok(env.includes("DATA_DIR='" + f.destination + "'"));
  assert.doesNotMatch(env, /^DB_PATH=/m);
  assert.ok(env.includes('# keep this comment\nSECRET=\'do-not-change\'\n'));
  assert.ok(fs.existsSync(result.configBackup));
  assert.ok(fs.existsSync(result.environmentBackup));
  assert.equal(fs.statSync(result.configBackup).mode & 0o777, 0o600);
  assert.equal(fs.statSync(result.environmentBackup).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(f.legacyData), true);
});

test('a runtime rename failure restores the already-committed deployment config', (t) => {
  const f = fixture(t);
  const configBefore = fs.readFileSync(f.configFile);
  const envBefore = fs.readFileSync(f.environmentFile);
  let renameCount = 0;
  assert.throws(() => switchDeploymentStorage({
    configFile: f.configFile,
    destinationDirectory: f.destination,
    requireRootOwner: false,
    renameFn(source, target) {
      renameCount += 1;
      if (renameCount === 2) throw new Error('injected runtime rename failure');
      fs.renameSync(source, target);
    },
  }), /original config and runtime environment were restored/);
  assert.deepEqual(fs.readFileSync(f.configFile), configBefore);
  assert.deepEqual(fs.readFileSync(f.environmentFile), envBefore);
  assert.equal(renameCount, 3);
});

test('refuses symlinked runtime environment files before mutation', (t) => {
  const f = fixture(t);
  const configBefore = fs.readFileSync(f.configFile);
  const target = path.join(f.configDirectory, 'real.env');
  fs.renameSync(f.environmentFile, target);
  fs.symlinkSync(target, f.environmentFile);
  assert.throws(() => switchDeploymentStorage({
    configFile: f.configFile,
    destinationDirectory: f.destination,
    requireRootOwner: false,
  }), /protected regular non-symlink file/);
  assert.deepEqual(fs.readFileSync(f.configFile), configBefore);
});

test('rejects a destination inside the installation tree and ambiguous repeat migration', (t) => {
  const f = fixture(t);
  assert.throws(() => switchDeploymentStorage({
    configFile: f.configFile,
    destinationDirectory: path.join(f.installRoot, 'new-data'),
    requireRootOwner: false,
  }), /outside the installation tree/);
  switchDeploymentStorage({
    configFile: f.configFile,
    destinationDirectory: f.destination,
    requireRootOwner: false,
  });
  assert.throws(() => switchDeploymentStorage({
    configFile: f.configFile,
    destinationDirectory: f.destination,
    requireRootOwner: false,
  }), /already matches/);
});

test('refuses runtime storage settings that disagree with the deployment config', (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.environmentFile, "DATA_DIR='/srv/different-data'\nDB_PATH='/legacy/catalog.db'\nSECRET='keep'\n", { mode: 0o600 });
  const before = fs.readFileSync(f.configFile);
  assert.throws(() => switchDeploymentStorage({
    configFile: f.configFile,
    destinationDirectory: f.destination,
    requireRootOwner: false,
  }), /does not match the authoritative deployment config/);
  assert.deepEqual(fs.readFileSync(f.configFile), before);
  assert.equal(fs.readFileSync(f.environmentFile, 'utf8'), "DATA_DIR='/srv/different-data'\nDB_PATH='/legacy/catalog.db'\nSECRET='keep'\n");
});

test('restores both original files after a later migration stage fails', (t) => {
  const f = fixture(t);
  const configBefore = fs.readFileSync(f.configFile);
  const envBefore = fs.readFileSync(f.environmentFile);
  const switched = switchDeploymentStorage({
    configFile: f.configFile,
    destinationDirectory: f.destination,
    requireRootOwner: false,
  });
  const restored = restoreDeploymentStorage({
    configFile: f.configFile,
    configBackup: switched.configBackup,
    environmentBackup: switched.environmentBackup,
    expectedCurrentDataDirectory: f.destination,
    expectedCurrentConfigSha256: switched.configSha256,
    expectedCurrentEnvironmentSha256: switched.environmentSha256,
    expectedConfigBackupSha256: switched.configBackupSha256,
    expectedEnvironmentBackupSha256: switched.environmentBackupSha256,
    requireRootOwner: false,
  });
  assert.equal(restored.restored, true);
  assert.deepEqual(fs.readFileSync(f.configFile), configBefore);
  assert.deepEqual(fs.readFileSync(f.environmentFile), envBefore);
});

test('refuses a tampered rollback backup', (t) => {
  const f = fixture(t);
  const switched = switchDeploymentStorage({
    configFile: f.configFile,
    destinationDirectory: f.destination,
    requireRootOwner: false,
  });
  fs.writeFileSync(switched.environmentBackup, 'tampered', { mode: 0o600 });
  assert.throws(() => restoreDeploymentStorage({
    configFile: f.configFile,
    configBackup: switched.configBackup,
    environmentBackup: switched.environmentBackup,
    expectedCurrentDataDirectory: f.destination,
    expectedCurrentConfigSha256: switched.configSha256,
    expectedCurrentEnvironmentSha256: switched.environmentSha256,
    expectedConfigBackupSha256: switched.configBackupSha256,
    expectedEnvironmentBackupSha256: switched.environmentBackupSha256,
    requireRootOwner: false,
  }), /backup digest mismatch/);
  assert.equal(JSON.parse(fs.readFileSync(f.configFile, 'utf8')).storage.dataDirectory, f.destination);
});

test('refuses a stale preflight digest before changing either configuration file', (t) => {
  const f = fixture(t);
  const configBefore = fs.readFileSync(f.configFile);
  const environmentBefore = fs.readFileSync(f.environmentFile);
  assert.throws(() => switchDeploymentStorage({
    configFile: f.configFile,
    destinationDirectory: f.destination,
    expectedCurrentConfigSha256: 'stale-config-digest',
    expectedCurrentEnvironmentSha256: 'stale-environment-digest',
    requireRootOwner: false,
  }), /changed after migration preflight/);
  assert.deepEqual(fs.readFileSync(f.configFile), configBefore);
  assert.deepEqual(fs.readFileSync(f.environmentFile), environmentBefore);
});
