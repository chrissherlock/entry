import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readDeploymentConfig } from '../../scripts/read-deployment-config.mjs';
import { inspectLegacyDataTree, copyAndVerifyLegacyData } from '../../scripts/copy-legacy-data.mjs';
import { switchDeploymentStorage } from '../../scripts/switch-deployment-storage.mjs';
import { migrateLegacyData, planLegacyDataMigration } from '../../scripts/migrate-legacy-data.mjs';

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-legacy-migration-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const installRoot = path.join(base, 'opt', 'entry');
  const sourceDirectory = path.join(installRoot, 'src', 'data');
  const destinationDirectory = path.join(base, 'var', 'lib', 'entry');
  const configDirectory = path.join(base, 'etc', 'entry');
  const configFile = path.join(configDirectory, 'entry.json');
  const environmentFile = path.join(configDirectory, 'entry.env');
  fs.mkdirSync(sourceDirectory, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(destinationDirectory), { recursive: true, mode: 0o700 });
  fs.mkdirSync(configDirectory, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(sourceDirectory, 'catalog.sqlite'), 'sqlite-data');
  fs.mkdirSync(path.join(sourceDirectory, 'attachments'));
  fs.writeFileSync(path.join(sourceDirectory, 'attachments', 'receipt.pdf'), 'receipt');
  const config = {
    version: 1,
    installation: { mode: 'system', root: installRoot, releaseStrategy: 'in-place' },
    service: { user: 'entry', group: 'entry', manager: 'systemd' },
    storage: {
      dataDirectory: sourceDirectory,
      environmentFile,
      backupDirectory: path.join(base, 'var', 'lib', 'entry-backups'),
    },
    runtime: { host: '127.0.0.1', port: 3000, nodeEnvironment: 'production' },
  };
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  const environmentText = "SECRET='keep-me'\nDATA_DIR='" + sourceDirectory
    + "'\nDB_PATH='" + path.join(sourceDirectory, 'catalog.sqlite') + "'\n";
  fs.writeFileSync(environmentFile, environmentText, { mode: 0o640 });
  fs.chownSync(environmentFile, process.getuid?.() ?? 0, process.getgid?.() ?? 0);
  return { base, installRoot, sourceDirectory, destinationDirectory, configDirectory, configFile, environmentFile, config, environmentText };
}

function dependencies(f, overrides = {}) {
  const calls = [];
  const originalConfig = fs.readFileSync(f.configFile);
  const originalEnvironment = fs.readFileSync(f.environmentFile);
  const identity = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
  const deps = {
    resolveIdentity: () => identity,
    createController() {
      return {
        inspectCurrentUnit() { calls.push('inspect-unit'); return { exists: true, bytes: Buffer.from('old-unit'), stat: { mode: 0o644, uid: 0, gid: 0 } }; },
        stopAndVerifyInactive() { calls.push('stop-and-verify'); },
        installGeneratedUnit({ config }) { calls.push('install-unit:' + config.storage.dataDirectory); return { backup: { path: '/unit.backup' }, previous: { exists: true } }; },
        async activateAndWaitReady({ config }) {
          calls.push('activate:' + config.storage.dataDirectory);
          if (overrides.activationError) throw new Error(overrides.activationError);
        },
        async restorePreviousUnit({ restartPreviousService }) {
          calls.push('restore-unit:' + Boolean(restartPreviousService));
        },
        restoreInspectedUnit() { calls.push('restore-inspected-unit'); },
      };
    },
    copyData(args) {
      calls.push('copy');
      fs.mkdirSync(args.destinationDirectory, { recursive: true, mode: 0o750 });
      const manifest = inspectLegacyDataTree({
        installRoot: args.installRoot,
        sourceDirectory: args.sourceDirectory,
        destinationDirectory: args.destinationDirectory + '.manifest-check',
      });
      return { verified: true, manifest: manifest.entries };
    },
    switchStorage({ configFile, destinationDirectory }) {
      calls.push('switch-config');
      const current = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      current.storage.dataDirectory = destinationDirectory;
      fs.writeFileSync(configFile, JSON.stringify(current, null, 2) + '\n');
      const env = fs.readFileSync(f.environmentFile, 'utf8')
        .replaceAll(f.sourceDirectory, destinationDirectory);
      fs.writeFileSync(f.environmentFile, env);
      return {
        configBackup: configFile + '.bak',
        environmentBackup: f.environmentFile + '.bak',
        configSha256: 'new-config',
        environmentSha256: 'new-env',
        configBackupSha256: 'old-config',
        environmentBackupSha256: 'old-env',
      };
    },
    restoreStorage() {
      calls.push('restore-config');
      fs.writeFileSync(f.configFile, originalConfig);
      fs.writeFileSync(f.environmentFile, originalEnvironment);
    },
    ...overrides.dependencies,
  };
  return { deps, calls, originalConfig, originalEnvironment };
}

test('dry-run returns a manifest without stopping service or creating destination', (t) => {
  const f = fixture(t);
  const { deps, calls } = dependencies(f);
  const result = planLegacyDataMigration({
    configFile: f.configFile,
    destinationDirectory: f.destinationDirectory,
    requireRootOwner: false,
    dependencies: deps,
  });
  assert.equal(result.sourceDirectory, f.sourceDirectory);
  assert.equal(result.destinationDirectory, f.destinationDirectory);
  assert.equal(result.fileCount, 2);
  assert.equal(fs.existsSync(f.destinationDirectory), false);
  assert.deepEqual(calls, []);
});

test('refuses an explicitly configured external data directory', (t) => {
  const f = fixture(t);
  const config = { ...f.config, storage: { ...f.config.storage, dataDirectory: '/srv/entry-data' } };
  fs.writeFileSync(f.configFile, JSON.stringify(config), { mode: 0o600 });
  const { deps } = dependencies(f);
  assert.throws(() => planLegacyDataMigration({
    configFile: f.configFile,
    destinationDirectory: f.destinationDirectory,
    requireRootOwner: false,
    dependencies: deps,
  }), /not the legacy/);
});

test('apply requires both the explicit apply switch and exact confirmation phrase', async (t) => {
  const f = fixture(t);
  const { deps, calls } = dependencies(f);
  await assert.rejects(migrateLegacyData({
    configFile: f.configFile,
    destinationDirectory: f.destinationDirectory,
    apply: true,
    confirmation: 'yes',
    requireRootOwner: false,
    dependencies: deps,
  }), /MOVE-ENTRY-DATA/);
  assert.deepEqual(calls, []);
});

test('successful migration orders stop, verified copy, config switch, unit install, and readiness', async (t) => {
  const f = fixture(t);
  const { deps, calls } = dependencies(f);
  const result = await migrateLegacyData({
    configFile: f.configFile,
    destinationDirectory: f.destinationDirectory,
    apply: true,
    confirmation: 'MOVE-ENTRY-DATA',
    requireRootOwner: false,
    dependencies: deps,
  });
  assert.equal(result.applied, true);
  assert.equal(result.verified, true);
  assert.equal(result.sourceRetained, true);
  assert.equal(JSON.parse(fs.readFileSync(f.configFile, 'utf8')).storage.dataDirectory, f.destinationDirectory);
  assert.ok(fs.existsSync(f.sourceDirectory));
  assert.deepEqual(calls, [
    'inspect-unit',
    'stop-and-verify',
    'copy',
    'switch-config',
    'install-unit:' + f.destinationDirectory,
    'activate:' + f.destinationDirectory,
  ]);
});

test('readiness failure restores config and unit before restarting old service', async (t) => {
  const f = fixture(t);
  const { deps, calls, originalConfig, originalEnvironment } = dependencies(f, { activationError: 'not ready' });
  await assert.rejects(migrateLegacyData({
    configFile: f.configFile,
    destinationDirectory: f.destinationDirectory,
    apply: true,
    confirmation: 'MOVE-ENTRY-DATA',
    requireRootOwner: false,
    dependencies: deps,
  }), /migration failed: not ready/);
  assert.deepEqual(fs.readFileSync(f.configFile), originalConfig);
  assert.deepEqual(fs.readFileSync(f.environmentFile), originalEnvironment);
  assert.deepEqual(calls, [
    'inspect-unit',
    'stop-and-verify',
    'copy',
    'switch-config',
    'install-unit:' + f.destinationDirectory,
    'activate:' + f.destinationDirectory,
    'stop-and-verify',
    'restore-config',
    'restore-unit:true',
  ]);
  assert.ok(fs.existsSync(f.sourceDirectory));
  assert.ok(fs.existsSync(f.destinationDirectory));
});

test('copy failure leaves config unchanged and verifies old service recovery', async (t) => {
  const f = fixture(t);
  const { deps, calls, originalConfig } = dependencies(f, {
    dependencies: { copyData() { calls.push('copy-failed'); throw new Error('copy interrupted'); } },
  });
  await assert.rejects(migrateLegacyData({
    configFile: f.configFile,
    destinationDirectory: f.destinationDirectory,
    apply: true,
    confirmation: 'MOVE-ENTRY-DATA',
    requireRootOwner: false,
    dependencies: deps,
  }), /copy interrupted/);
  assert.deepEqual(fs.readFileSync(f.configFile), originalConfig);
  assert.deepEqual(calls, ['inspect-unit', 'stop-and-verify', 'copy-failed', 'stop-and-verify', 'activate:' + f.sourceDirectory]);
});

test('a failed service stop prevents copy and does not issue a restart', async (t) => {
  const f = fixture(t);
  const { deps, calls } = dependencies(f, {
    dependencies: {
      createController() {
        return {
          inspectCurrentUnit() { calls.push('inspect-unit'); return { exists: true }; },
          stopAndVerifyInactive() { calls.push('stop-failed'); throw new Error('still active'); },
        };
      },
    },
  });
  await assert.rejects(migrateLegacyData({
    configFile: f.configFile,
    destinationDirectory: f.destinationDirectory,
    apply: true,
    confirmation: 'MOVE-ENTRY-DATA',
    requireRootOwner: false,
    dependencies: deps,
  }), /still active/);
  assert.deepEqual(calls, ['inspect-unit', 'stop-failed']);
  assert.equal(fs.existsSync(f.destinationDirectory), false);
});

test('config rollback failure leaves service stopped', async (t) => {
  const f = fixture(t);
  const { deps, calls } = dependencies(f, {
    activationError: 'not ready',
    dependencies: {
      restoreStorage() { calls.push('restore-config-failed'); throw new Error('restore failed'); },
    },
  });
  await assert.rejects(migrateLegacyData({
    configFile: f.configFile,
    destinationDirectory: f.destinationDirectory,
    apply: true,
    confirmation: 'MOVE-ENTRY-DATA',
    requireRootOwner: false,
    dependencies: deps,
  }), /configuration rollback: restore failed/);
  assert.equal(calls.at(-1), 'restore-unit:false');
  assert.equal(calls.filter(call => call.startsWith('activate:')).length, 1);
});

test('preserves a unit changed by an operator after preflight and leaves service stopped', async (t) => {
  const f = fixture(t);
  const { deps, calls } = dependencies(f, {
    dependencies: {
      createController() {
        let inspections = 0;
        return {
          inspectCurrentUnit() {
            calls.push('inspect-unit');
            inspections += 1;
            return {
              exists: true,
              bytes: Buffer.from(inspections === 1 ? 'preflight-unit' : 'operator-unit'),
              stat: { mode: 0o644, uid: 0, gid: 0 },
            };
          },
          stopAndVerifyInactive() { calls.push('stop-and-verify'); },
          installGeneratedUnit() {
            calls.push('unit-change-detected');
            const error = new Error('operator changed unit');
            error.unitUnchanged = true;
            throw error;
          },
          restoreInspectedUnit() { calls.push('restore-inspected-unit'); },
          async activateAndWaitReady() { calls.push('unexpected-restart'); },
        };
      },
    },
  });
  await assert.rejects(migrateLegacyData({
    configFile: f.configFile,
    destinationDirectory: f.destinationDirectory,
    apply: true,
    confirmation: 'MOVE-ENTRY-DATA',
    requireRootOwner: false,
    dependencies: deps,
  }), /preserved the newer operator-managed unit/);
  assert.equal(calls.includes('unexpected-restart'), false);
  assert.equal(calls.includes('restore-inspected-unit'), false);
});

test('integrates the real verified copy engine and transactional config switch', async (t) => {
  const f = fixture(t);
  const { deps, calls } = dependencies(f);
  deps.copyData = (args) => {
    calls.push('copy-real');
    return copyAndVerifyLegacyData(args);
  };
  deps.switchStorage = (args) => {
    calls.push('switch-real');
    return switchDeploymentStorage(args);
  };
  const result = await migrateLegacyData({
    configFile: f.configFile,
    destinationDirectory: f.destinationDirectory,
    apply: true,
    confirmation: 'MOVE-ENTRY-DATA',
    requireRootOwner: false,
    dependencies: deps,
  });
  const migratedConfig = readDeploymentConfig(f.configFile, { requireRootOwner: false });
  const migratedEnvironment = fs.readFileSync(f.environmentFile, 'utf8');
  assert.equal(result.verified, true);
  assert.equal(migratedConfig.storage.dataDirectory, f.destinationDirectory);
  assert.ok(migratedEnvironment.includes("DATA_DIR='" + f.destinationDirectory + "'"));
  assert.ok(migratedEnvironment.includes("DB_PATH='" + path.join(f.destinationDirectory, 'catalog.sqlite') + "'"));
  assert.equal(fs.readFileSync(path.join(f.destinationDirectory, 'catalog.sqlite'), 'utf8'), 'sqlite-data');
  assert.equal(fs.readFileSync(path.join(f.destinationDirectory, 'attachments', 'receipt.pdf'), 'utf8'), 'receipt');
  assert.equal(fs.existsSync(path.join(f.sourceDirectory, 'catalog.sqlite')), true);
  assert.ok(fs.existsSync(result.configBackup));
  assert.ok(fs.existsSync(result.environmentBackup));
  assert.deepEqual(calls, [
    'inspect-unit',
    'stop-and-verify',
    'copy-real',
    'switch-real',
    'install-unit:' + f.destinationDirectory,
    'activate:' + f.destinationDirectory,
  ]);
});

test('does not change config or unit when service inactivity cannot be reverified for rollback', async (t) => {
  const f = fixture(t);
  const { deps, calls } = dependencies(f, {
    dependencies: {
      createController() {
        let stopCalls = 0;
        return {
          inspectCurrentUnit() { calls.push('inspect-unit'); return { exists: true, bytes: Buffer.from('old'), stat: { mode: 0o644, uid: 0, gid: 0 } }; },
          stopAndVerifyInactive() {
            stopCalls += 1;
            calls.push('stop-' + stopCalls);
            if (stopCalls === 2) throw new Error('still active');
          },
          installGeneratedUnit() { calls.push('install-unit'); return { backup: { path: '/unit.bak' }, previous: { exists: true } }; },
          async activateAndWaitReady() { calls.push('activate-new'); throw new Error('readiness failed'); },
          async restorePreviousUnit() { calls.push('restore-unit'); },
          restoreInspectedUnit() { calls.push('restore-inspected-unit'); },
        };
      },
    },
  });
  await assert.rejects(migrateLegacyData({
    configFile: f.configFile,
    destinationDirectory: f.destinationDirectory,
    apply: true,
    confirmation: 'MOVE-ENTRY-DATA',
    requireRootOwner: false,
    dependencies: deps,
  }), /no further config or unit changes were attempted/);
  assert.equal(JSON.parse(fs.readFileSync(f.configFile, 'utf8')).storage.dataDirectory, f.destinationDirectory);
  assert.equal(calls.includes('restore-config'), false);
  assert.equal(calls.includes('restore-unit'), false);
  assert.deepEqual(calls, [
    'inspect-unit',
    'stop-1',
    'copy',
    'switch-config',
    'install-unit',
    'activate-new',
    'stop-2',
  ]);
});
