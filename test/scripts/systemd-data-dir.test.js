import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const serviceScript = path.join(root, 'scripts/install-service.sh');
const installerScript = fs.readFileSync(path.join(root, 'scripts/install-entry.sh'), 'utf8');
const template = fs.readFileSync(path.join(root, 'deploy/systemd/entry-system.service'), 'utf8');

function fixtureConfig(t, overrides = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-deployment-config-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const group = spawnSync('id', ['-gn'], { encoding: 'utf8' }).stdout.trim();
  const configPath = path.join(directory, 'entry.json');
  const config = {
    version: 1,
    installation: { mode: 'system', root, releaseStrategy: 'in-place' },
    service: { user: os.userInfo().username, group, manager: 'systemd' },
    storage: {
      dataDirectory: '/var/lib/entry',
      environmentFile: '/etc/entry/entry.env',
      backupDirectory: '/var/lib/entry/backups',
    },
    runtime: { host: '127.0.0.1', port: 3000, nodeEnvironment: 'production' },
    ...overrides,
  };
  fs.writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
  return { configPath, config };
}

function fixtureServiceTree(t, prefix = 'Entry Install "Root" 50%-') {
  const installRoot = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(installRoot, { recursive: true, force: true }));
  fs.mkdirSync(path.join(installRoot, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(installRoot, 'deploy', 'systemd'), { recursive: true });
  fs.copyFileSync(serviceScript, path.join(installRoot, 'scripts', 'install-service.sh'));
  fs.copyFileSync(path.join(root, 'scripts/read-deployment-config.mjs'), path.join(installRoot, 'scripts/read-deployment-config.mjs'));
  fs.copyFileSync(path.join(root, 'scripts/verify-system-service-access.mjs'), path.join(installRoot, 'scripts/verify-system-service-access.mjs'));
  fs.copyFileSync(path.join(root, 'deploy/systemd/entry-system.service'), path.join(installRoot, 'deploy/systemd/entry-system.service'));
  const group = spawnSync('id', ['-gn'], { encoding: 'utf8' }).stdout.trim();
  const configPath = path.join(installRoot, 'entry.json');
  fs.writeFileSync(configPath, JSON.stringify({
    version: 1,
    installation: { mode: 'system', root: installRoot, releaseStrategy: 'in-place' },
    service: { user: os.userInfo().username, group, manager: 'systemd' },
    storage: {
      dataDirectory: '/var/lib/entry',
      environmentFile: '/etc/entry/entry.env',
      backupDirectory: '/var/lib/entry/backups',
    },
    runtime: { host: '127.0.0.1', port: 3000, nodeEnvironment: 'production' },
  }), { mode: 0o600 });
  return { installRoot, configPath, servicePath: path.join(installRoot, 'scripts/install-service.sh') };
}

function runSystemDryRun(configPath, args = []) {
  return spawnSync('bash', [serviceScript, '--system', '--dry-run', ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      ENTRY_DEPLOYMENT_CONFIG: configPath,
      SUDO_USER: 'root',
    },
  });
}

test('installer exposes explicit config migration before checkout mutation', () => {
  assert.match(installerScript, /--migrate-config/);
  assert.match(installerScript, /MIGRATE_CONFIG="false"/);
  assert.ok(installerScript.includes('CONFIG_MIGRATOR="$PREFLIGHT_DIR/scripts/migrate-deployment-config.mjs"'));
  assert.match(installerScript, /--apply/);
  assert.match(installerScript, /only valid with --system/);
  assert.ok(installerScript.indexOf('preflight-system-data-dir.mjs')
    < installerScript.indexOf('migrate-deployment-config.mjs'));
  assert.ok(installerScript.indexOf('migrate-deployment-config.mjs')
    < installerScript.indexOf('# 4. Clone or update repository'));
});

test('system-wide installer passes its persisted data directory to service installation', () => {
  assert.match(installerScript, /install-service\.sh" --system --data-dir "\$DATA_DIR"/);
  const serviceSource = fs.readFileSync(serviceScript, 'utf8');
  assert.match(serviceSource, /render_template "\$UNIT_TPL" "" "\$SVC_USER" "\$SVC_GROUP" "" "\$SYSTEMD_DATA_DIR" "\$SYSTEMD_ENV_FILE" "\$SYSTEMD_HOST" "\$SYSTEMD_PORT" "\$SYSTEMD_NODE_ENV" > "\$UNIT_DEST"/);
});

test('systemd template receives the same configured data path for runtime and sandbox', () => {
  assert.match(template, /^Environment=ENTRY_CONFIG_DATA_DIR=__DATA_DIR__$/m);
  assert.match(template, /^Environment=DATA_DIR=__DATA_DIR__$/m);
  assert.match(template, /^ReadWritePaths=__DATA_DIR__$/m);
  assert.match(template, /^Environment=ENTRY_ENV_FILE=__ENV_FILE__$/m);
  assert.doesNotMatch(template, /ReadWritePaths=__REPO_DIR__\/data/);
});

test('system-wide dry-run renders validated config values and identical data paths', { skip: process.platform !== 'linux' }, (t) => {
  const dataDir = path.join(os.tmpdir(), 'Entry Data & Attachments');
  const envFile = path.join(os.tmpdir(), 'Entry Runtime Settings.env');
  const { configPath } = fixtureConfig(t, {
    storage: {
      dataDirectory: dataDir,
      environmentFile: envFile,
      backupDirectory: '/var/lib/entry/backups',
    },
    runtime: { host: '127.0.0.2', port: 3456, nodeEnvironment: 'development' },
  });
  const result = runSystemDryRun(configPath, ['--data-dir', dataDir]);
  assert.equal(result.status, 0, result.stderr);
  const escapedData = dataDir.replace(/ /g, '\\x20');
  const escapedEnv = envFile.replace(/ /g, '\\x20');
  assert.ok(result.stdout.includes('Environment=ENTRY_CONFIG_DATA_DIR=' + escapedData));
  assert.ok(result.stdout.includes('ReadWritePaths=' + escapedData));
  assert.ok(result.stdout.includes('Environment=ENTRY_ENV_FILE=' + escapedEnv));
  assert.ok(result.stdout.includes('Environment=ENTRY_CONFIG_HOST=127.0.0.2'));
  assert.ok(result.stdout.includes('Environment=ENTRY_CONFIG_PORT=3456'));
  assert.ok(result.stdout.includes('Environment=ENTRY_CONFIG_NODE_ENV=development'));
  assert.ok(result.stdout.includes('User=' + os.userInfo().username));
  assert.ok(result.stdout.includes('Group=' + spawnSync('id', ['-gn'], { encoding: 'utf8' }).stdout.trim()));
  assert.doesNotMatch(result.stdout, /__[A-Z_]+__/);
});

test('systemd path escaping covers quotes, backslashes, spaces and percent specifiers', { skip: process.platform !== 'linux' }, (t) => {
  const dataDir = path.join(os.tmpdir(), 'Entry Data "quoted" \\\\backslash 100%');
  const envFile = path.join(os.tmpdir(), 'Entry Runtime "secret" \\\\settings 50%.env');
  const { configPath } = fixtureConfig(t, {
    storage: { dataDirectory: dataDir, environmentFile: envFile, backupDirectory: '/var/lib/entry/backups' },
  });
  const result = runSystemDryRun(configPath);
  assert.equal(result.status, 0, result.stderr);
  const escape = (value) => value.replace(/\\/g, '\\x5c').replace(/ /g, '\\x20').replace(/"/g, '\\x22').replace(/%/g, '%%');
  assert.ok(result.stdout.includes('Environment=ENTRY_CONFIG_DATA_DIR=' + escape(dataDir)));
  assert.ok(result.stdout.includes('ReadWritePaths=' + escape(dataDir)));
  assert.ok(result.stdout.includes('Environment=ENTRY_ENV_FILE=' + escape(envFile)));
});

test('system-wide launcher gives deployment config precedence over runtime file values', () => {
  const source = fs.readFileSync(path.join(root, 'scripts/start-entry.sh'), 'utf8');
  const sourceEnvironment = source.indexOf('entry_load_environment "$REPO_DIR" "$ENV_FILE"');
  const configOverrides = source.indexOf('export DATA_DIR="$ENTRY_CONFIG_DATA_DIR"');
  const loader = fs.readFileSync(path.join(root, 'scripts/load-entry-environment.sh'), 'utf8');
  assert.ok(sourceEnvironment >= 0 && configOverrides > sourceEnvironment);
  assert.ok(loader.includes('if [[ "${ENTRY_SYSTEM_WIDE:-}" != "1" ]]'));
  assert.match(loader, /refusing to load a symbolic-link runtime environment file/);
  assert.match(source, /readonly ENTRY_SYSTEM_WIDE ENTRY_ENV_FILE ENTRY_CONFIG_DATA_DIR ENTRY_CONFIG_HOST ENTRY_CONFIG_PORT ENTRY_CONFIG_NODE_ENV/);
  assert.match(source, /export ENTRY_ALLOW_DESTRUCTIVE_RESET=0/);
});

test('service and launcher shell syntax is valid', () => {
  for (const script of [serviceScript, path.join(root, 'scripts/start-entry.sh')]) {
    const result = spawnSync('bash', ['-n', script], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
});

test('systemd install-root and ExecStart paths are escaped when the checkout path contains special characters', { skip: process.platform !== 'linux' }, (t) => {
  const { installRoot, configPath, servicePath } = fixtureServiceTree(t);
  const result = spawnSync('bash', [servicePath, '--system', '--dry-run'], {
    encoding: 'utf8',
    env: { ...process.env, ENTRY_DEPLOYMENT_CONFIG: configPath, SUDO_USER: 'root' },
  });
  assert.equal(result.status, 0, result.stderr);
  const escapedRoot = installRoot.replace(/\\/g, '\\x5c').replace(/ /g, '\\x20').replace(/"/g, '\\x22').replace(/%/g, '%%');
  assert.ok(result.stdout.includes('WorkingDirectory=' + escapedRoot));
  assert.ok(result.stdout.includes('ExecStart=/usr/bin/env bash ' + escapedRoot + '/scripts/start-entry.sh'));
});

test('system-wide dry-run uses configured defaults rather than a second service-side default', { skip: process.platform !== 'linux' }, (t) => {
  const { configPath } = fixtureConfig(t);
  const result = runSystemDryRun(configPath);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes('Environment=ENTRY_CONFIG_DATA_DIR=/var/lib/entry'));
  assert.ok(result.stdout.includes('ReadWritePaths=/var/lib/entry'));
});

test('system-wide dry-run rejects install roots containing backslashes before invoking Node ESM', { skip: process.platform !== 'linux' }, (t) => {
  const { configPath, servicePath } = fixtureServiceTree(t, 'Entry\\Install-');
  const result = spawnSync('bash', [servicePath, '--system', '--dry-run'], {
    encoding: 'utf8',
    env: { ...process.env, ENTRY_DEPLOYMENT_CONFIG: configPath, SUDO_USER: 'root' },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /installation root cannot contain backslashes/);
});

test('system-wide dry-run rejects a deployment config for a different install root', { skip: process.platform !== 'linux' }, (t) => {
  const { configPath } = fixtureConfig(t, {
    installation: { mode: 'system', root: '/tmp', releaseStrategy: 'in-place' },
  });
  const result = runSystemDryRun(configPath);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /installation.root does not match this checkout/);
});

test('system-wide dry-run rejects a data-directory override that differs from persisted config', { skip: process.platform !== 'linux' }, (t) => {
  const { configPath } = fixtureConfig(t);
  const result = runSystemDryRun(configPath, ['--data-dir', '/tmp/other-entry-data']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /must match the persisted deployment config/);
});

test('system-wide dry-run rejects malformed deployment config before rendering a unit', { skip: process.platform !== 'linux' }, (t) => {
  const { configPath } = fixtureConfig(t);
  fs.writeFileSync(configPath, '{not json');
  const result = runSystemDryRun(configPath);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /invalid or unsafe deployment configuration/);
  assert.doesNotMatch(result.stdout, /\\[Service\\]/);
});

test('service installer preflights runtime environment access before activation', () => {
  const source = fs.readFileSync(serviceScript, 'utf8');
  const accessCheck = source.indexOf('runuser -u "$SVC_USER" -g "$SVC_GROUP" -- test -r "$SYSTEMD_ENV_FILE"');
  const daemonReload = source.indexOf('systemctl daemon-reload', accessCheck);
  assert.ok(accessCheck >= 0 && accessCheck < daemonReload);
  assert.match(source, /configured runtime environment file is missing or is not a regular file/);
  assert.match(source, /configured service user cannot read runtime environment file/);
  assert.match(source, /Runtime environment file must be a root-owned, service-group-readable/);
  assert.match(source, /system-wide Entry must run under the configured non-root service user and group/);
  assert.match(source, /system-wide service installation requires root privileges/);
  assert.match(source, /--require-root-owner/);
});

test('installer no longer substitutes the invoking sudo user for persisted service identity', () => {
  assert.doesNotMatch(installerScript, /can only activate the sudo user's primary service identity/);
  assert.match(installerScript, /CONFIG_SERVICE_USER/);
  assert.match(installerScript, /CONFIG_SERVICE_GROUP/);
  assert.ok(installerScript.includes('configured installation.root cannot contain backslashes'));
  assert.ok(installerScript.includes('system-wide installation root cannot contain backslashes'));
  assert.match(installerScript, /system-wide Entry must run under the configured non-root service user and group/);
});

test('user service dry-run remains independent of system-wide deployment config', { skip: process.platform !== 'linux' }, () => {
  const result = spawnSync('bash', [serviceScript, '--dry-run'], {
    encoding: 'utf8',
    env: { ...process.env, SUDO_USER: '', ENTRY_DEPLOYMENT_CONFIG: '' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /__[A-Z_]+__/);
});
