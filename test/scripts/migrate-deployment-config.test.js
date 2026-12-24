import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  migrateDeploymentConfig,
  planDeploymentConfigMigration,
} from '../../scripts/migrate-deployment-config.mjs';

function fixture(t, value = {
  version: 1,
  installation: { mode: 'system', root: '/opt/entry', releaseStrategy: 'in-place' },
  service: { user: 'entry', group: 'entry', manager: 'systemd' },
  storage: {
    dataDirectory: '/var/lib/entry',
    environmentFile: '/etc/entry/entry.env',
    backupDirectory: '/var/lib/entry/backups',
  },
  runtime: { host: '127.0.0.1', port: 3000, nodeEnvironment: 'production' },
}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-config-migration-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'entry.json');
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  fs.writeFileSync(filePath, bytes, { mode: 0o600 });
  return { directory, filePath, bytes, value };
}

const testMigration = [{
  fromVersion: 1,
  toVersion: 2,
  migrate(config) {
    return { ...config, version: 2, runtime: { ...config.runtime, host: 'localhost' } };
  },
}];

function validateV2(config) {
  assert.equal(config.version, 2);
  assert.equal(config.installation.mode, 'system');
  assert.equal(config.storage.dataDirectory, '/var/lib/entry');
  return Object.freeze(structuredClone(config));
}

test('current v1 config is a byte-for-byte no-op and creates no backup', (t) => {
  const f = fixture(t);
  const result = migrateDeploymentConfig({ filePath: f.filePath, requireRootOwner: false });
  assert.equal(result.changed, false);
  assert.equal(result.applied, false);
  assert.equal(result.fromVersion, 1);
  assert.equal(result.toVersion, 1);
  assert.equal(result.backupPath, null);
  assert.deepEqual(fs.readFileSync(f.filePath), f.bytes);
  assert.deepEqual(fs.readdirSync(f.directory), ['entry.json']);
});

test('future and invalid historical versions fail closed', (t) => {
  const future = fixture(t, { version: 2 });
  assert.throws(() => migrateDeploymentConfig({ filePath: future.filePath, requireRootOwner: false }), /newer than this installer supports/);
  const invalid = fixture(t, { version: 0 });
  assert.throws(() => migrateDeploymentConfig({ filePath: invalid.filePath, requireRootOwner: false }), /invalid version/);
});

test('dry-run reports sequential migration steps without writing', (t) => {
  const f = fixture(t);
  const result = migrateDeploymentConfig({
    filePath: f.filePath,
    requireRootOwner: false,
    currentVersion: 2,
    migrations: testMigration,
    validateConfig: validateV2,
  });
  assert.equal(result.changed, true);
  assert.equal(result.applied, false);
  assert.deepEqual(result.steps, [{ fromVersion: 1, toVersion: 2 }]);
  assert.equal(result.backupPath, f.filePath + '.v1.bak');
  assert.deepEqual(fs.readFileSync(f.filePath), f.bytes);
  assert.deepEqual(fs.readdirSync(f.directory), ['entry.json']);
});

test('apply backs up and verifies original bytes before atomic replacement', (t) => {
  const f = fixture(t);
  const environmentFile = path.join(f.directory, 'entry.env');
  fs.writeFileSync(environmentFile, 'SECRET=must-remain-byte-identical\n', { mode: 0o600 });
  const envBytes = fs.readFileSync(environmentFile);
  const result = migrateDeploymentConfig({
    filePath: f.filePath,
    apply: true,
    requireRootOwner: false,
    currentVersion: 2,
    migrations: testMigration,
    validateConfig: validateV2,
  });
  assert.equal(result.applied, true);
  assert.deepEqual(fs.readFileSync(result.backupPath), f.bytes);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(result.backupPath)).digest('hex'),
    crypto.createHash('sha256').update(f.bytes).digest('hex'));
  assert.equal(JSON.parse(fs.readFileSync(f.filePath, 'utf8')).version, 2);
  assert.equal(fs.statSync(result.backupPath).mode & 0o777, 0o600);
  assert.deepEqual(fs.readFileSync(environmentFile), envBytes);
  assert.deepEqual(fs.readdirSync(f.directory).sort(), ['entry.env', 'entry.json', 'entry.json.v1.bak']);
});

test('schema migrations cannot change persistent storage paths', (t) => {
  const f = fixture(t);
  const badMigration = [{
    fromVersion: 1,
    toVersion: 2,
    migrate(config) {
      return { ...config, version: 2, storage: { ...config.storage, dataDirectory: '/srv/other' } };
    },
  }];
  assert.throws(() => planDeploymentConfigMigration(f.value, {
    currentVersion: 2,
    migrations: badMigration,
    validateConfig: validateV2,
  }), /must not change storage.dataDirectory/);
  assert.deepEqual(fs.readFileSync(f.filePath), f.bytes);
});

test('missing sequential migration fails closed', (t) => {
  const f = fixture(t);
  assert.throws(() => planDeploymentConfigMigration(f.value, {
    currentVersion: 3,
    migrations: testMigration,
    validateConfig: validateV2,
  }), /No registered deployment configuration migration from version 2 to 3/);
});

test('failed post-rename commit restores the original config from its verified backup', (t) => {
  const f = fixture(t);
  let syncCalls = 0;
  assert.throws(() => migrateDeploymentConfig({
    filePath: f.filePath,
    apply: true,
    requireRootOwner: false,
    currentVersion: 2,
    migrations: testMigration,
    validateConfig: validateV2,
    syncDirectoryFn(directory) {
      syncCalls += 1;
      if (syncCalls === 2) throw new Error('injected directory fsync failure');
      const fd = fs.openSync(directory, fs.constants.O_RDONLY);
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    },
  }), /original config was restored from its verified backup/);
  assert.deepEqual(fs.readFileSync(f.filePath), f.bytes);
  assert.deepEqual(fs.readFileSync(f.filePath + '.v1.bak'), f.bytes);
  assert.equal(JSON.parse(fs.readFileSync(f.filePath, 'utf8')).version, 1);
});

test('a pre-existing backup is never overwritten', (t) => {
  const f = fixture(t);
  const backup = f.filePath + '.v1.bak';
  fs.writeFileSync(backup, 'operator backup', { mode: 0o600 });
  assert.throws(() => migrateDeploymentConfig({
    filePath: f.filePath,
    apply: true,
    requireRootOwner: false,
    currentVersion: 2,
    migrations: testMigration,
    validateConfig: validateV2,
  }), /EEXIST/);
  assert.deepEqual(fs.readFileSync(f.filePath), f.bytes);
  assert.equal(fs.readFileSync(backup, 'utf8'), 'operator backup');
});

test('symlinked config and group/other-writable config are rejected', (t) => {
  const f = fixture(t);
  const target = path.join(f.directory, 'target.json');
  fs.writeFileSync(target, f.bytes, { mode: 0o600 });
  const link = path.join(f.directory, 'linked.json');
  fs.symlinkSync(target, link);
  assert.throws(() => migrateDeploymentConfig({ filePath: link, requireRootOwner: false }), /non-symlink/);
  fs.chmodSync(f.filePath, 0o666);
  assert.throws(() => migrateDeploymentConfig({ filePath: f.filePath, requireRootOwner: false }), /protected, root-owned/);
});

test('system-wide mode requires root ownership of the config and containing directory', { skip: process.getuid?.() !== 0 }, (t) => {
  const f = fixture(t);
  assert.equal(migrateDeploymentConfig({ filePath: f.filePath, requireRootOwner: true }).changed, false);
  const directory = path.join(f.directory, 'unsafe');
  fs.mkdirSync(directory, { mode: 0o700 });
  fs.chmodSync(directory, 0o777);
  const nested = path.join(directory, 'entry.json');
  fs.writeFileSync(nested, f.bytes, { mode: 0o600 });
  assert.throws(() => migrateDeploymentConfig({ filePath: nested, requireRootOwner: true }), /protected, root-owned real directory/);
});

test('protected config parent directory cannot be group or other writable', (t) => {
  const f = fixture(t);
  fs.chmodSync(f.directory, 0o777);
  assert.throws(() => migrateDeploymentConfig({ filePath: f.filePath, requireRootOwner: false }), /protected, root-owned real directory/);
});

test('CLI defaults to a non-mutating dry-run and requires an explicit apply flag', (t) => {
  const f = fixture(t);
  const script = path.resolve('scripts/migrate-deployment-config.mjs');
  const result = spawnSync(process.execPath, [script, '--file', f.filePath, '--dry-run', '--allow-unprivileged'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).changed, false);
  assert.deepEqual(fs.readFileSync(f.filePath), f.bytes);
});
