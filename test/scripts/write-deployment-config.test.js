import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeDeploymentConfig } from '../../scripts/write-deployment-config.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-deployment-write-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    root,
    configDir: path.join(root, 'etc', 'entry'),
    configFile: path.join(root, 'etc', 'entry', 'entry.json'),
    envFile: path.join(root, 'legacy.env'),
  };
}

test('bootstraps config from legacy DATA_DIR and runtime settings without importing secrets', (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.envFile, [
    "DATA_DIR='/srv/Entry Data'",
    "DB_PATH='/legacy/catalog.db'",
    "HOST='10.0.0.5'",
    "PORT='4310'",
    "NODE_ENV='production'",
    "ENTRY_INTERNAL_DISPATCH_SECRET='do-not-copy'",
  ].join('\n') + '\n');

  const config = writeDeploymentConfig({
    filePath: f.configFile,
    installRoot: '/opt/entry',
    serviceUser: 'entrysvc',
    serviceGroup: 'entry',
    legacyEnvFile: f.envFile,
    overrides: { storage: { environmentFile: path.join(f.root, 'runtime.env') } },
    requireRootOwner: false,
  });

  assert.equal(config.installation.root, '/opt/entry');
  assert.equal(config.service.user, 'entrysvc');
  assert.equal(config.storage.dataDirectory, '/srv/Entry Data');
  assert.equal(config.storage.environmentFile, path.join(f.root, 'runtime.env'));
  assert.equal(fs.readFileSync(config.storage.environmentFile, 'utf8'), fs.readFileSync(f.envFile, 'utf8'));
  assert.equal(config.runtime.host, '10.0.0.5');
  assert.equal(config.runtime.port, 4310);
  assert.equal(config.runtime.nodeEnvironment, 'production');
  assert.equal(fs.statSync(f.configDir).mode & 0o777, 0o750);
  assert.equal(fs.statSync(f.configFile).mode & 0o777, 0o600);
  const written = fs.readFileSync(f.configFile, 'utf8');
  assert.doesNotMatch(written, /do-not-copy/);
});

test('refuses a first-install override that would abandon existing legacy DATA_DIR', (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.envFile, "DATA_DIR='/srv/old-entry-data'\n");
  assert.throws(() => writeDeploymentConfig({
    filePath: f.configFile,
    installRoot: '/opt/entry',
    serviceUser: 'entrysvc',
    serviceGroup: 'entry',
    legacyEnvFile: f.envFile,
    overrides: {
      storage: {
        dataDirectory: '/srv/new-entry-data',
        environmentFile: path.join(f.root, 'runtime.env'),
      },
    },
    requireRootOwner: false,
  }), /existing legacy data directory requires the explicit verified migration workflow/);
  assert.equal(fs.existsSync(f.configFile), false);
  assert.equal(fs.existsSync(path.join(f.root, 'runtime.env')), false);
});

test('imports legacy DB_PATH parent only when DATA_DIR is absent', (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.envFile, "DB_PATH='../shared/catalog.db'\n");
  const config = writeDeploymentConfig({
    filePath: f.configFile,
    installRoot: '/opt/entry',
    serviceUser: 'entrysvc',
    serviceGroup: 'entry',
    legacyEnvFile: f.envFile,
    overrides: { storage: { environmentFile: path.join(f.root, 'runtime.env') } },
    requireRootOwner: false,
  });
  assert.equal(config.storage.dataDirectory, '/opt/shared');
});

test('existing deployment config is preserved and only explicit overrides change it', (t) => {
  const f = fixture(t);
  const first = writeDeploymentConfig({
    filePath: f.configFile,
    installRoot: '/opt/entry',
    serviceUser: 'entrysvc',
    serviceGroup: 'entry',
    overrides: {
      storage: { dataDirectory: '/srv/custom-data', environmentFile: path.join(f.root, 'runtime.env') },
      runtime: { host: '10.0.0.8', port: 4400 },
    },
    requireRootOwner: false,
  });
  assert.throws(() => writeDeploymentConfig({
    filePath: f.configFile,
    installRoot: '/opt/entry',
    serviceUser: 'entrysvc',
    serviceGroup: 'entry',
    overrides: { storage: { dataDirectory: '/srv/other-data' } },
    requireRootOwner: false,
  }), /explicit verified migration workflow/);

  const second = writeDeploymentConfig({
    filePath: f.configFile,
    installRoot: '/ignored/new-root',
    serviceUser: 'different-user',
    serviceGroup: 'different-group',
    overrides: { runtime: { port: 4500 } },
    requireRootOwner: false,
  });

  assert.equal(second.installation.root, '/opt/entry');
  assert.equal(second.service.user, 'entrysvc');
  assert.equal(second.service.group, 'entry');
  assert.equal(second.storage.dataDirectory, '/srv/custom-data');
  assert.equal(second.runtime.host, '10.0.0.8');
  assert.equal(second.runtime.port, 4500);
  assert.equal(first.runtime.port, 4400);
});

test('malformed existing config fails closed and is not overwritten', (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.configDir, { recursive: true, mode: 0o750 });
  fs.writeFileSync(f.configFile, '{broken', { mode: 0o600 });
  assert.throws(() => writeDeploymentConfig({
    filePath: f.configFile,
    serviceUser: 'entrysvc',
    serviceGroup: 'entry',
    requireRootOwner: false,
  }), /invalid JSON/);
  assert.equal(fs.readFileSync(f.configFile, 'utf8'), '{broken');
});

test('refuses symlinked config and config-directory paths', (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.configDir, { recursive: true, mode: 0o750 });
  const target = path.join(f.root, 'target.json');
  fs.writeFileSync(target, '{}');
  fs.symlinkSync(target, f.configFile);
  assert.throws(() => writeDeploymentConfig({
    filePath: f.configFile,
    serviceUser: 'entrysvc',
    serviceGroup: 'entry',
    requireRootOwner: false,
  }), /symbolic link|symlink/);

  const linkDir = path.join(f.root, 'linked-dir');
  fs.symlinkSync(f.configDir, linkDir);
  assert.throws(() => writeDeploymentConfig({
    filePath: path.join(linkDir, 'entry.json'),
    serviceUser: 'entrysvc',
    serviceGroup: 'entry',
    requireRootOwner: false,
  }), /real directory/);
});

test('rejects unsafe legacy values and invalid explicit overrides without changing config', (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.envFile, "PORT='70000'\n");
  assert.throws(() => writeDeploymentConfig({
    filePath: f.configFile,
    installRoot: '/opt/entry',
    serviceUser: 'entrysvc',
    serviceGroup: 'entry',
    legacyEnvFile: f.envFile,
    requireRootOwner: false,
  }), /PORT/);
  assert.equal(fs.existsSync(f.configFile), false);

  assert.throws(() => writeDeploymentConfig({
    filePath: f.configFile,
    serviceUser: 'entrysvc',
    serviceGroup: 'entry',
    overrides: { storage: { dataDirectory: '/', environmentFile: path.join(f.root, 'runtime.env') } },
    requireRootOwner: false,
  }), /filesystem root/);
  assert.equal(fs.existsSync(f.configFile), false);
});

test('writes no temporary file after successful atomic replacement', (t) => {
  const f = fixture(t);
  writeDeploymentConfig({
    filePath: f.configFile,
    serviceUser: 'entrysvc',
    serviceGroup: 'entry',
    overrides: { storage: { environmentFile: path.join(f.root, 'runtime.env') } },
    requireRootOwner: false,
  });
  assert.deepEqual(fs.readdirSync(f.configDir), ['entry.json']);
});

test('refuses a symlinked runtime environment destination before committing config', (t) => {
  const f = fixture(t);
  const target = path.join(f.root, 'target.env');
  const link = path.join(f.root, 'runtime.env');
  fs.writeFileSync(target, "SECRET='keep'\n", { mode: 0o600 });
  fs.symlinkSync(target, link);
  assert.throws(() => writeDeploymentConfig({
    filePath: f.configFile,
    serviceUser: 'entrysvc',
    serviceGroup: 'entry',
    overrides: { storage: { environmentFile: link } },
    requireRootOwner: false,
  }), /regular, non-symlink file/);
  assert.equal(fs.existsSync(f.configFile), false);
  assert.equal(fs.readFileSync(target, 'utf8'), "SECRET='keep'\n");
});

test('system-wide writer creates root-owned protected config and environment files', { skip: process.getuid?.() !== 0 }, (t) => {
  const f = fixture(t);
  const environmentFile = path.join(f.root, 'runtime.env');
  const config = writeDeploymentConfig({
    filePath: f.configFile,
    installRoot: '/opt/entry',
    serviceUser: 'entrysvc',
    serviceGroup: 'entry',
    overrides: { storage: { environmentFile } },
    requireRootOwner: true,
  });
  const configStat = fs.statSync(f.configFile);
  const directoryStat = fs.statSync(f.configDir);
  const environmentStat = fs.statSync(config.storage.environmentFile);
  assert.equal(configStat.uid, 0);
  assert.equal(configStat.mode & 0o777, 0o640);
  assert.equal(directoryStat.uid, 0);
  assert.equal(directoryStat.mode & 0o777, 0o750);
  assert.equal(environmentStat.uid, 0);
  assert.equal(environmentStat.mode & 0o777, 0o640);
});

test('refuses an existing group-writable deployment config directory', (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.configDir, { recursive: true, mode: 0o770 });
  fs.chmodSync(f.configDir, 0o770);
  assert.throws(() => writeDeploymentConfig({
    filePath: f.configFile,
    serviceUser: 'entrysvc',
    serviceGroup: 'entry',
    overrides: { storage: { environmentFile: path.join(f.root, 'runtime.env') } },
    requireRootOwner: false,
  }), /group- or other-writable/);
  assert.equal(fs.existsSync(f.configFile), false);
});

test('tightens permissions on an existing runtime environment file', (t) => {
  const f = fixture(t);
  const environmentFile = path.join(f.root, 'runtime.env');
  fs.writeFileSync(environmentFile, "SECRET='preserve'\n", { mode: 0o644 });
  fs.chmodSync(environmentFile, 0o644);
  const config = writeDeploymentConfig({
    filePath: f.configFile,
    serviceUser: 'entrysvc',
    serviceGroup: 'entry',
    overrides: { storage: { environmentFile } },
    requireRootOwner: false,
  });
  assert.equal(config.storage.environmentFile, environmentFile);
  assert.equal(fs.statSync(environmentFile).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(environmentFile, 'utf8'), "SECRET='preserve'\n");
});
