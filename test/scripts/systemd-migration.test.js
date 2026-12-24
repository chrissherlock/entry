import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createSystemdMigrationController,
  verifyGeneratedUnit,
} from '../../scripts/systemd-migration.mjs';

function config(overrides = {}) {
  return {
    version: 1,
    installation: { mode: 'system', root: '/opt/entry', releaseStrategy: 'in-place' },
    service: { user: 'entry', group: 'entry', manager: 'systemd' },
    storage: {
      dataDirectory: '/var/lib/entry-new',
      environmentFile: '/etc/entry/entry.env',
      backupDirectory: '/var/lib/entry/backups',
    },
    runtime: { host: '127.0.0.1', port: 3000, nodeEnvironment: 'production' },
    ...overrides,
  };
}

function unit(values = {}) {
  const c = config();
  const data = values.dataDirectory ?? c.storage.dataDirectory;
  return [
    '[Unit]',
    'Description=Entry',
    '',
    '[Service]',
    'Type=simple',
    'User=' + (values.user ?? c.service.user),
    'Group=' + (values.group ?? c.service.group),
    'Environment=ENTRY_ENV_FILE=' + c.storage.environmentFile,
    'Environment=ENTRY_LOG_MODE=journald',
    'Environment=ENTRY_LOG_MANAGER=systemd',
    'Environment=ENTRY_LOG_SCOPE=system',
    'Environment=ENTRY_LOG_UNIT=entry.service',
    'CacheDirectory=entry',
    'Environment=ENTRY_CONFIG_DATA_DIR=' + data,
    'Environment=DATA_DIR=' + data,
    'ExecStart=/usr/bin/env bash /opt/entry/scripts/start-entry.sh',
    'ProtectSystem=strict',
    'ReadWritePaths=' + (values.readWritePaths ?? data),
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    '',
  ].join('\n');
}

function fixture(t, options = {}) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-systemd-migration-')));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const unitPath = path.join(directory, 'entry.service');
  const previousBytes = Buffer.from('[Service]\nUser=old-entry\n');
  fs.writeFileSync(unitPath, previousBytes, { mode: 0o640 });
  const calls = [];
  const controller = createSystemdMigrationController({
    unitPath,
    deploymentConfigPath: path.join(directory, 'entry.json'),
    requireRootOwner: false,
    renderUnit: options.renderUnit ?? (() => unit()),
    unitWriter: options.unitWriter,
    commandRunner(command, args) {
      calls.push([command, ...args]);
      if (options.commandRunner) return options.commandRunner(command, args, calls);
      if (args[0] === 'show' && args.some((argument) => argument.includes('MainPID'))) return { status: 0, stdout: options.mainPid ?? '0' };
      if (args[0] === 'show') return { status: 0, stdout: options.activeState ?? 'inactive' };
      return { status: 0, stdout: '' };
    },
    readinessProbe: options.readinessProbe ?? (async () => true),
    nowFn: options.nowFn,
    sleepFn: options.sleepFn,
    readinessTimeoutMs: options.readinessTimeoutMs ?? 30,
    readinessIntervalMs: options.readinessIntervalMs ?? 10,
  });
  return { directory, unitPath, previousBytes, calls, controller };
}

test('validates all storage and service identity fields against deployment config', () => {
  const c = config();
  assert.doesNotThrow(() => verifyGeneratedUnit(unit(), c));
  assert.throws(() => verifyGeneratedUnit(unit({ dataDirectory: '/var/lib/wrong' }), c), /ENTRY_CONFIG_DATA_DIR/);
  assert.throws(() => verifyGeneratedUnit(unit({ readWritePaths: '/var/lib/wrong' }), c), /ReadWritePaths/);
  assert.throws(() => verifyGeneratedUnit(unit({ user: 'wrong' }), c), /User/);
  assert.throws(() => verifyGeneratedUnit(unit({ group: 'wrong' }), c), /Group/);
  assert.throws(
    () => verifyGeneratedUnit(unit().replace('Environment=ENTRY_LOG_SCOPE=system', 'Environment=ENTRY_LOG_SCOPE=user'), c),
    /ENTRY_LOG_SCOPE/
  );
});

test('stops the service and verifies ActiveState is inactive before copying', (t) => {
  const f = fixture(t);
  assert.deepEqual(f.controller.stopAndVerifyInactive(), { stopped: true, activeState: 'inactive', mainPid: 0 });
  assert.deepEqual(f.calls, [
    ['systemctl', 'stop', 'entry.service'],
    ['systemctl', 'show', '--property=ActiveState', '--value', 'entry.service'],
    ['systemctl', 'show', '--property=MainPID', '--value', 'entry.service'],
  ]);
});

test('fails closed when stop command fails or service remains active', (t) => {
  const failedStop = fixture(t, {
    commandRunner(command, args) {
      return args[0] === 'stop' ? { status: 1, stderr: 'stop failed' } : { status: 0, stdout: 'inactive' };
    },
  });
  assert.throws(() => failedStop.controller.stopAndVerifyInactive(), /stop failed/);
  assert.equal(failedStop.calls.length, 1);

  const stillActive = fixture(t, { activeState: 'active' });
  assert.throws(() => stillActive.controller.stopAndVerifyInactive(), /did not become fully inactive/);
});

test('installs the rendered unit and reloads systemd without starting or enabling service', (t) => {
  const f = fixture(t);
  const result = f.controller.installGeneratedUnit({ config: config() });
  assert.equal(result.installed, true);
  assert.equal(fs.readFileSync(f.unitPath, 'utf8'), unit());
  assert.ok(result.backup.path);
  assert.deepEqual(fs.readFileSync(result.backup.path), f.previousBytes);
  assert.deepEqual(f.calls, [['systemctl', 'daemon-reload']]);
});

test('rejects a generated unit with mismatched sandbox path before touching the unit', (t) => {
  const f = fixture(t, { renderUnit: () => unit({ readWritePaths: '/srv/other' }) });
  assert.throws(() => f.controller.installGeneratedUnit({ config: config() }), /ReadWritePaths/);
  assert.deepEqual(fs.readFileSync(f.unitPath), f.previousBytes);
  assert.equal(f.calls.length, 0);
});

test('restores original unit bytes and metadata when daemon-reload fails', (t) => {
  let reloads = 0;
  const f = fixture(t, {
    commandRunner(command, args) {
      if (args[0] === 'daemon-reload' && ++reloads === 1) {
        return { status: 1, stderr: 'reload failed' };
      }
      return { status: 0, stdout: '' };
    },
  });
  assert.throws(() => f.controller.installGeneratedUnit({ config: config() }), /previous unit was restored/);
  assert.deepEqual(fs.readFileSync(f.unitPath), f.previousBytes);
  assert.equal(fs.statSync(f.unitPath).mode & 0o777, 0o640);
  assert.equal(reloads, 2);
});

test('does not permit implicit activation during unit installation', (t) => {
  const f = fixture(t);
  assert.throws(() => f.controller.installGeneratedUnit({ config: config(), activate: true }), /never activates implicitly/);
  assert.equal(f.calls.length, 0);
});

test('starts only through explicit activation and waits for /readyz', async (t) => {
  const f = fixture(t);
  const result = await f.controller.activateAndWaitReady({ config: config() });
  assert.deepEqual(result, { started: true, ready: true });
  assert.deepEqual(f.calls, [['systemctl', 'start', 'entry.service']]);
});

test('stops the service after readiness timeout', async (t) => {
  let now = 0;
  const f = fixture(t, {
    readinessProbe: async () => false,
    nowFn: () => now,
    sleepFn: async (ms) => { now += ms; },
    readinessTimeoutMs: 20,
    readinessIntervalMs: 10,
  });
  await assert.rejects(f.controller.activateAndWaitReady({ config: config() }), /readiness check timed out/);
  assert.deepEqual(f.calls, [
    ['systemctl', 'start', 'entry.service'],
    ['systemctl', 'stop', 'entry.service'],
  ]);
});

test('restores the previous unit and reloads without restarting unless explicitly authorized', async (t) => {
  const f = fixture(t);
  const snapshot = f.controller.installGeneratedUnit({ config: config() });
  const restored = await f.controller.restorePreviousUnit({ snapshot });
  assert.deepEqual(restored, { restored: true, restarted: false });
  assert.deepEqual(fs.readFileSync(f.unitPath), f.previousBytes);
  assert.deepEqual(f.calls, [
    ['systemctl', 'daemon-reload'],
    ['systemctl', 'daemon-reload'],
  ]);
});

test('rollback restart requires restored config and then verifies readiness', async (t) => {
  const f = fixture(t);
  const snapshot = f.controller.installGeneratedUnit({ config: config() });
  await assert.rejects(
    f.controller.restorePreviousUnit({ snapshot, restartPreviousService: true, previousConfig: config() }),
    /requires the caller to confirm/,
  );
  const result = await f.controller.restorePreviousUnit({
    snapshot,
    restartPreviousService: true,
    previousConfig: config(),
    configRestored: true,
  });
  assert.deepEqual(result, { restored: true, restarted: true });
  assert.deepEqual(f.calls.slice(-2), [
    ['systemctl', 'daemon-reload'],
    ['systemctl', 'start', 'entry.service'],
  ]);
});

test('restores the previous unit when atomic unit replacement fails', (t) => {
  let writeAttempts = 0;
  const f = fixture(t, {
    unitWriter() {
      writeAttempts += 1;
      throw new Error('injected unit write failure');
    },
  });
  assert.throws(() => f.controller.installGeneratedUnit({ config: config() }), /previous unit was restored/);
  assert.deepEqual(fs.readFileSync(f.unitPath), f.previousBytes);
  assert.equal(f.calls.filter(call => call[1] === 'daemon-reload').length, 1);
  assert.equal(writeAttempts, 1);
});

test('start command failure is returned without readiness polling', async (t) => {
  let probes = 0;
  const f = fixture(t, {
    readinessProbe: async () => { probes += 1; return true; },
    commandRunner(command, args) {
      if (args[0] === 'start') return { status: 1, stderr: 'start failed' };
      return { status: 0, stdout: 'inactive' };
    },
  });
  await assert.rejects(f.controller.activateAndWaitReady({ config: config() }), /start failed/);
  assert.equal(probes, 0);
});

test('rollback refuses to overwrite a unit changed by an operator after migration install', async (t) => {
  const f = fixture(t);
  const snapshot = f.controller.installGeneratedUnit({ config: config() });
  fs.writeFileSync(f.unitPath, '[Service]\nUser=operator-updated-after-install\n');
  await assert.rejects(
    f.controller.restorePreviousUnit({ snapshot }),
    /changed after migration install/,
  );
  assert.equal(fs.readFileSync(f.unitPath, 'utf8'), '[Service]\nUser=operator-updated-after-install\n');
});

test('inspected-unit recovery accepts only the known installed digest', (t) => {
  const f = fixture(t);
  const snapshot = f.controller.inspectCurrentUnit();
  f.controller.installGeneratedUnit({ config: config(), expectedPrevious: snapshot });
  const installedBytes = fs.readFileSync(f.unitPath);
  const digest = crypto.createHash('sha256').update(installedBytes).digest('hex');
  assert.throws(
    () => f.controller.restoreInspectedUnit(snapshot),
    /not a known migration state/,
  );
  f.controller.restoreInspectedUnit(snapshot, { expectedCurrentSha256: [digest] });
  assert.deepEqual(fs.readFileSync(f.unitPath), f.previousBytes);
});

test('refuses to copy when systemd is inactive but still reports a live main PID', (t) => {
  const f = fixture(t, { activeState: 'inactive', mainPid: '1234' });
  assert.throws(() => f.controller.stopAndVerifyInactive(), /MainPID=1234/);
});
