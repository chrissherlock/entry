import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { validateDeploymentConfig } from './read-deployment-config.mjs';

const UNIT_NAME = 'entry.service';
const DEFAULT_UNIT_PATH = '/etc/systemd/system/entry.service';

/**
 * Create a testable controller for the system-wide Entry systemd migration
 * stage. Unit rendering reuses install-service.sh --system --dry-run, so the
 * migration does not maintain a second systemd template.
 */
export function createSystemdMigrationController({
  unitPath = DEFAULT_UNIT_PATH,
  deploymentConfigPath = '/etc/entry/entry.json',
  serviceName = UNIT_NAME,
  commandRunner = runCommand,
  renderUnit = renderWithSharedInstaller,
  unitWriter = atomicReplace,
  snapshotRestorer = restoreSnapshot,
  readinessProbe = probeReadyz,
  sleepFn = delay,
  nowFn = Date.now,
  requireRootOwner = true,
  readinessTimeoutMs = 30_000,
  readinessIntervalMs = 500,
} = {}) {
  const target = validateAbsolutePath(unitPath, 'systemd unit path');
  const configPath = validateAbsolutePath(deploymentConfigPath, 'deployment config path');

  function run(command, args) {
    const result = commandRunner(command, args);
    if (!result || result.status !== 0) {
      const detail = result?.stderr || result?.stdout || 'command failed';
      throw new Error(command + ' ' + args.join(' ') + ' failed: ' + detail.trim());
    }
    return result.stdout || '';
  }

  function daemonReload() {
    run('systemctl', ['daemon-reload']);
  }

  async function waitUntilReady(config) {
    const deadline = nowFn() + readinessTimeoutMs;
    let lastError;
    while (true) {
      try {
        if (await readinessProbe(config)) return true;
      } catch (error) {
        lastError = error;
      }
      if (nowFn() >= deadline) {
        throw new Error('Entry readiness check timed out after ' + readinessTimeoutMs
          + 'ms' + (lastError ? ': ' + lastError.message : ''));
      }
      await sleepFn(Math.min(readinessIntervalMs, Math.max(0, deadline - nowFn())));
    }
  }

  return Object.freeze({
    inspectCurrentUnit() {
      return captureUnit(target, { requireRootOwner });
    },

    restoreInspectedUnit(snapshot, { expectedCurrentSha256 = [] } = {}) {
      if (!snapshot || typeof snapshot.exists !== 'boolean') {
        throw new Error('A unit snapshot returned by inspectCurrentUnit is required');
      }
      const current = captureUnit(target, { requireRootOwner });
      if (!sameUnitSnapshot(current, snapshot)) {
        const currentDigest = current.exists ? sha256(current.bytes) : null;
        if (!Array.isArray(expectedCurrentSha256) || !expectedCurrentSha256.includes(currentDigest)) {
          throw new Error('Current systemd unit is not a known migration state; refusing to overwrite operator changes');
        }
      }
      restoreSnapshot(target, snapshot, { requireRootOwner });
      daemonReload();
      return Object.freeze({ restored: true });
    },

    stopAndVerifyInactive() {
      run('systemctl', ['stop', serviceName]);
      const activeState = run('systemctl', ['show', '--property=ActiveState', '--value', serviceName]).trim();
      const mainPid = run('systemctl', ['show', '--property=MainPID', '--value', serviceName]).trim();
      if (activeState !== 'inactive' || mainPid !== '0') {
        throw new Error('Entry service did not become fully inactive (ActiveState='
          + (activeState || 'unknown') + ', MainPID=' + (mainPid || 'unknown') + ')');
      }
      return Object.freeze({ stopped: true, activeState, mainPid: 0 });
    },

    installGeneratedUnit({ config: inputConfig, activate = false, expectedPrevious } = {}) {
      if (activate) {
        throw new Error('Unit installation never activates implicitly; call activateAndWaitReady explicitly');
      }
      const config = validateDeploymentConfig(inputConfig);
      let proposed;
      try {
        proposed = renderUnit(config, { deploymentConfigPath: configPath });
        verifyGeneratedUnit(proposed, config);
      } catch (error) {
        error.unitUnchanged = true;
        throw error;
      }
      const previous = captureUnit(target, { requireRootOwner });
      if (expectedPrevious && !sameUnitSnapshot(previous, expectedPrevious)) {
        const error = new Error('Existing systemd unit changed after migration preflight; refusing to overwrite operator changes');
        error.unitUnchanged = true;
        throw error;
      }
      let backup;
      try {
        backup = persistUnitBackup(target, previous, { requireRootOwner });
      } catch (error) {
        error.unitUnchanged = true;
        throw error;
      }
      try {
        unitWriter(target, Buffer.from(proposed, 'utf8'), previous.exists ? previous.stat : null, { requireRootOwner });
        daemonReload();
      } catch (error) {
        try {
          snapshotRestorer(target, previous, { requireRootOwner });
          daemonReload();
        } catch (restoreError) {
          const recoveryError = new Error('Systemd unit installation failed and previous unit recovery was incomplete: '
            + error.message + '; recovery: ' + restoreError.message + '; backup: ' + backup.path);
          recoveryError.previousUnitRestored = false;
          recoveryError.unitExpectedCurrentSha256 = [
            sha256(Buffer.from(proposed, 'utf8')),
            previous.exists ? sha256(previous.bytes) : null,
          ];
          throw recoveryError;
        }
        const recoveryError = new Error('Systemd unit installation failed; previous unit was restored: ' + error.message);
        recoveryError.previousUnitRestored = true;
        throw recoveryError;
      }
      let installedSnapshot;
      try {
        installedSnapshot = captureUnit(target, { requireRootOwner });
        if (!installedSnapshot.exists || !installedSnapshot.bytes.equals(Buffer.from(proposed, 'utf8'))) {
          throw new Error('Installed systemd unit differs from the rendered proposal');
        }
      } catch (error) {
        error.unitExpectedCurrentSha256 = [sha256(Buffer.from(proposed, 'utf8'))];
        throw error;
      }
      return Object.freeze({ installed: true, unitPath: target, backup, previous, installedSnapshot });
    },

    async activateAndWaitReady({ config: inputConfig } = {}) {
      const config = validateDeploymentConfig(inputConfig);
      try {
        run('systemctl', ['start', serviceName]);
        await waitUntilReady(config);
      } catch (error) {
        // A failed start can still leave partial service state; always attempt
        // to stop before returning control to the migration orchestrator.
        try { run('systemctl', ['stop', serviceName]); } catch {}
        throw error;
      }
      return Object.freeze({ started: true, ready: true });
    },

    async restorePreviousUnit({
      snapshot,
      restartPreviousService = false,
      previousConfig,
      configRestored = false,
    } = {}) {
      if (!snapshot || !snapshot.previous || !snapshot.backup) {
        throw new Error('A unit snapshot returned by installGeneratedUnit is required');
      }
      if (restartPreviousService && (!configRestored || !previousConfig)) {
        throw new Error('Rollback restart requires the caller to confirm that the previous deployment config is restored');
      }
      if (!snapshot.installedSnapshot || !sameUnitSnapshot(
        captureUnit(target, { requireRootOwner }),
        snapshot.installedSnapshot,
      )) {
        throw new Error('Systemd unit changed after migration install; refusing to overwrite newer operator changes during rollback');
      }
      restorePersistedSnapshot(target, snapshot.previous, snapshot.backup, { requireRootOwner });
      daemonReload();
      if (restartPreviousService) {
        const config = validateDeploymentConfig(previousConfig);
        try {
          run('systemctl', ['start', serviceName]);
          await waitUntilReady(config);
        } catch (error) {
          try { run('systemctl', ['stop', serviceName]); } catch {}
          throw new Error('Previous unit was restored, but rollback service recovery failed: ' + error.message);
        }
      }
      return Object.freeze({ restored: true, restarted: restartPreviousService });
    },
  });

}


function renderWithSharedInstaller(config, { deploymentConfigPath: configFile }) {
  const installScript = path.join(config.installation.root, 'scripts', 'install-service.sh');
  const result = spawnSync('bash', [installScript, '--system', '--dry-run'], {
    encoding: 'utf8',
    env: { ...process.env, ENTRY_DEPLOYMENT_CONFIG: configFile },
    maxBuffer: 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error('Shared service installer could not render the systemd unit: '
      + (result.stderr || result.stdout || 'unknown error').trim());
  }
  return result.stdout;
}

/** Ensure service stop is verified before any migration copy begins. */
export function stopEntryService(options = {}) {
  const controller = createSystemdMigrationController(options);
  return controller.stopAndVerifyInactive();
}


function sameUnitSnapshot(left, right) {
  if (!left || typeof left.exists !== 'boolean' || left.exists !== right.exists) return false;
  if (!left.exists) return true;
  return left.stat.mode === right.stat.mode
    && left.stat.uid === right.stat.uid
    && left.stat.gid === right.stat.gid
    && left.bytes.equals(right.bytes);
}

function verifyGeneratedUnit(unitText, config) {
  if (typeof unitText !== 'string' || !unitText.trim()) {
    throw new Error('Shared service installer returned an empty systemd unit');
  }
  const get = (key) => {
    const match = unitText.match(new RegExp('^' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=(.*)$', 'm'));
    return match ? unescapeSystemdValue(match[1].trim()) : undefined;
  };
  const expected = [
    ['User', config.service.user],
    ['Group', config.service.group],
    ['Environment=ENTRY_ENV_FILE', config.storage.environmentFile],
    ['Environment=ENTRY_LOG_MODE', 'journald'],
    ['Environment=ENTRY_LOG_MANAGER', 'systemd'],
    ['Environment=ENTRY_LOG_SCOPE', 'system'],
    ['Environment=ENTRY_LOG_UNIT', 'entry.service'],
    ['CacheDirectory', 'entry'],
    ['Environment=ENTRY_CONFIG_DATA_DIR', config.storage.dataDirectory],
    ['Environment=DATA_DIR', config.storage.dataDirectory],
    ['ReadWritePaths', config.storage.dataDirectory],
  ];
  for (const [key, value] of expected) {
    const actual = get(key);
    if (actual !== value) {
      throw new Error('Generated systemd unit ' + key + ' does not match validated deployment config');
    }
  }
  if (!/^\[Service\]$/m.test(unitText) || !/^ExecStart=/m.test(unitText)) {
    throw new Error('Generated systemd unit is missing its Service section or ExecStart');
  }
}

function unescapeSystemdValue(value) {
  return value.replace(/%%/g, '%')
    .replace(/\\x([0-9a-fA-F]{2})/g, (_match, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function captureUnit(unitPath, { requireRootOwner }) {
  const directory = path.dirname(unitPath);
  const directoryStat = fs.lstatSync(directory);
  if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()
      || fs.realpathSync(directory) !== directory
      || (directoryStat.mode & 0o022) !== 0
      || (requireRootOwner && directoryStat.uid !== 0)) {
    throw new Error('systemd unit directory must be a protected, root-owned real directory');
  }
  let stat;
  try { stat = fs.lstatSync(unitPath); } catch (error) {
    if (error.code === 'ENOENT') return Object.freeze({ exists: false, bytes: null, stat: null });
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isFile() || (stat.mode & 0o022) !== 0
      || (requireRootOwner && stat.uid !== 0)) {
    throw new Error('Existing systemd unit must be a protected regular non-symlink file');
  }
  const fd = fs.openSync(unitPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev) {
      throw new Error('Systemd unit changed while it was being inspected');
    }
    return Object.freeze({
      exists: true,
      bytes: fs.readFileSync(fd),
      stat: Object.freeze({ mode: stat.mode & 0o777, uid: stat.uid, gid: stat.gid }),
    });
  } finally {
    fs.closeSync(fd);
  }
}

function persistUnitBackup(unitPath, snapshot, { requireRootOwner }) {
  const backupPath = unitPath + '.migration-backup.' + process.pid + '.' + crypto.randomUUID();
  if (!snapshot.exists) return Object.freeze({ path: null, sha256: null });
  let fd;
  try {
    fd = fs.openSync(backupPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    if (requireRootOwner) fs.fchownSync(fd, 0, 0);
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, snapshot.bytes);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fsyncDirectory(path.dirname(unitPath));
    return Object.freeze({ path: backupPath, sha256: sha256(snapshot.bytes) });
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.unlinkSync(backupPath); } catch {}
    throw error;
  }
}

function restorePersistedSnapshot(unitPath, previous, backup, { requireRootOwner }) {
  if (!previous.exists) {
    try { fs.unlinkSync(unitPath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    fsyncDirectory(path.dirname(unitPath));
    return;
  }
  const backupStat = fs.lstatSync(backup.path);
  if (backupStat.isSymbolicLink() || !backupStat.isFile()
      || (backupStat.mode & 0o077) !== 0
      || (requireRootOwner && backupStat.uid !== 0)) {
    throw new Error('Saved systemd unit backup is unsafe');
  }
  const backupFd = fs.openSync(backup.path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let bytes;
  try {
    const opened = fs.fstatSync(backupFd);
    if (!opened.isFile() || opened.dev !== backupStat.dev || opened.ino !== backupStat.ino) {
      throw new Error('Saved systemd unit backup changed during safe open');
    }
    bytes = fs.readFileSync(backupFd);
  } finally {
    fs.closeSync(backupFd);
  }
  if (sha256(bytes) !== backup.sha256) throw new Error('Saved systemd unit backup digest mismatch');
  atomicReplace(unitPath, bytes, previous.stat, { requireRootOwner });
}

function restoreSnapshot(unitPath, previous, { requireRootOwner }) {
  if (previous.exists) atomicReplace(unitPath, previous.bytes, previous.stat, { requireRootOwner });
  else {
    try { fs.unlinkSync(unitPath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    fsyncDirectory(path.dirname(unitPath));
  }
}

function atomicReplace(filePath, bytes, originalStat, { requireRootOwner }) {
  const directory = path.dirname(filePath);
  const tempPath = filePath + '.migration-tmp.' + process.pid + '.' + crypto.randomUUID();
  const mode = originalStat?.mode ?? 0o644;
  const fd = fs.openSync(tempPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, mode);
  let renamed = false;
  try {
    if (requireRootOwner) fs.fchownSync(fd, 0, originalStat?.gid ?? 0);
    else if (originalStat && typeof process.getuid === 'function'
        && (process.getuid() !== originalStat.uid || process.getgid() !== originalStat.gid)) {
      fs.fchownSync(fd, originalStat.uid, originalStat.gid);
    }
    fs.fchmodSync(fd, mode);
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fs.renameSync(tempPath, filePath);
    renamed = true;
    fsyncDirectory(directory);
  } catch (error) {
    try { fs.closeSync(fd); } catch {}
    if (!renamed) {
      try { fs.unlinkSync(tempPath); } catch {}
    }
    throw error;
  }
}

function fsyncDirectory(directory) {
  const fd = fs.openSync(directory, fs.constants.O_RDONLY);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function validateAbsolutePath(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\r\n\0]/.test(value)) {
    throw new Error(label + ' must be an absolute path');
  }
  return path.resolve(value);
}

function runCommand(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1024 * 1024 });
  return { status: result.status ?? 1, stdout: result.stdout || '', stderr: result.stderr || '' };
}

async function probeReadyz(config) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2_000);
  try {
    let host = config.runtime.host;
    if (host === '0.0.0.0') host = '127.0.0.1';
    if (host === '::') host = '::1';
    if (host.includes(':') && !host.startsWith('[')) host = '[' + host + ']';
    const response = await fetch('http://' + host + ':' + config.runtime.port + '/readyz', {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) return false;
    const body = await response.json();
    return body?.ok === true && ['ready', 'degraded'].includes(body.status);
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

export { verifyGeneratedUnit };
