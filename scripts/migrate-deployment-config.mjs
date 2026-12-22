import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDeploymentConfig } from './read-deployment-config.mjs';

export const DEPLOYMENT_CONFIG_VERSION = 1;

// Add one pure 1 -> 2, 2 -> 3, ... transform per schema release. Keep this
// registry explicit: an absent step is a hard stop, never an implicit rewrite.
export const DEPLOYMENT_CONFIG_MIGRATIONS = Object.freeze([]);

const PATH_KEYS = ['dataDirectory', 'environmentFile', 'backupDirectory'];

export function planDeploymentConfigMigration(input, {
  currentVersion = DEPLOYMENT_CONFIG_VERSION,
  migrations = DEPLOYMENT_CONFIG_MIGRATIONS,
  validateConfig = validateDeploymentConfig,
  syncDirectoryFn = fsyncDirectory,
} = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Deployment configuration must be a JSON object');
  }
  if (!Number.isSafeInteger(input.version) || input.version < 1) {
    throw new Error('Deployment configuration has an invalid version');
  }
  if (input.version > currentVersion) {
    throw new Error('Deployment configuration version ' + input.version
      + ' is newer than this installer supports (version ' + currentVersion + ')');
  }

  let config = structuredClone(input);
  const fromVersion = config.version;
  const steps = [];
  while (config.version < currentVersion) {
    const step = migrations.find((candidate) => candidate.fromVersion === config.version
      && candidate.toVersion === config.version + 1);
    if (!step || typeof step.migrate !== 'function') {
      throw new Error('No registered deployment configuration migration from version '
        + config.version + ' to ' + (config.version + 1));
    }
    const beforePaths = Object.fromEntries(PATH_KEYS.map((key) => [key, config.storage?.[key]]));
    const next = step.migrate(structuredClone(config));
    if (!next || typeof next !== 'object' || Array.isArray(next)
        || next.version !== step.toVersion) {
      throw new Error('Deployment config migration ' + step.fromVersion + ' -> '
        + step.toVersion + ' returned an invalid versioned object');
    }
    for (const key of PATH_KEYS) {
      if (next.storage?.[key] !== beforePaths[key]) {
        throw new Error('Schema migration must not change storage.' + key);
      }
    }
    config = next;
    steps.push({ fromVersion: step.fromVersion, toVersion: step.toVersion });
  }

  const validated = validateConfig(config);
  return Object.freeze({
    changed: steps.length > 0,
    fromVersion,
    toVersion: config.version,
    steps: Object.freeze(steps),
    config: validated,
  });
}

function readConfigSafely(filePath, { requireRootOwner }) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || /[\r\n\0]/.test(filePath)) {
    throw new Error('Deployment config path must be an absolute path without control characters');
  }
  const directory = path.dirname(filePath);
  const dirStat = fs.lstatSync(directory);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()
      || (dirStat.mode & 0o022) !== 0 || (requireRootOwner && dirStat.uid !== 0)) {
    throw new Error('Deployment config directory must be a protected, root-owned real directory');
  }
  const before = fs.lstatSync(filePath);
  if (before.isSymbolicLink() || !before.isFile()
      || (before.mode & 0o022) !== 0 || (requireRootOwner && before.uid !== 0)) {
    throw new Error('Deployment config must be a protected, root-owned regular non-symlink file');
  }
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(filePath, flags);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino
        || (stat.mode & 0o022) !== 0 || (requireRootOwner && stat.uid !== 0)) {
      throw new Error('Deployment config changed during safe open or has unsafe ownership/mode');
    }
    const bytes = fs.readFileSync(fd);
    let parsed;
    try {
      parsed = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new Error('Deployment config contains invalid JSON');
    }
    return { bytes, parsed, stat };
  } finally {
    fs.closeSync(fd);
  }
}

function fsyncDirectory(directory) {
  const fd = fs.openSync(directory, fs.constants.O_RDONLY);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function writeExclusiveAndSync(filePath, bytes, { mode, uid, gid, requireRootOwner }) {
  const fd = fs.openSync(filePath, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, bytes);
    if (requireRootOwner) fs.fchownSync(fd, 0, gid);
    else if (typeof uid === 'number' && typeof gid === 'number') fs.fchownSync(fd, uid, gid);
    fs.fchmodSync(fd, mode & 0o777);
    fs.fsyncSync(fd);
  } catch (error) {
    try { fs.unlinkSync(filePath); } catch {}
    throw error;
  } finally {
    fs.closeSync(fd);
  }
}

function atomicRestore(filePath, backupBytes, stat, requireRootOwner, syncDirectoryFn) {
  const directory = path.dirname(filePath);
  const temp = path.join(directory, '.' + path.basename(filePath) + '.' + process.pid + '.restore.tmp');
  try {
    writeExclusiveAndSync(temp, backupBytes, {
      mode: stat.mode,
      uid: stat.uid,
      gid: stat.gid,
      requireRootOwner,
    });
    fs.renameSync(temp, filePath);
    syncDirectoryFn(directory);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch {}
    throw error;
  }
}

/**
 * Inspect or explicitly upgrade a deployment config.
 *
 * Dry-run is the default. Apply creates a restrictive, exclusive backup,
 * verifies its digest, validates the complete result, then atomically replaces
 * the config. The runtime environment file and all storage paths are outside
 * the scope of this operation.
 */
export function migrateDeploymentConfig({
  filePath = '/etc/entry/entry.json',
  apply = false,
  requireRootOwner = true,
  currentVersion = DEPLOYMENT_CONFIG_VERSION,
  migrations = DEPLOYMENT_CONFIG_MIGRATIONS,
  validateConfig = validateDeploymentConfig,
  syncDirectoryFn = fsyncDirectory,
} = {}) {
  if (apply && requireRootOwner && typeof process.getuid === 'function' && process.getuid() !== 0) {
    throw new Error('Applying a system-wide deployment config migration requires root privileges');
  }
  const source = readConfigSafely(filePath, { requireRootOwner });
  const plan = planDeploymentConfigMigration(source.parsed, {
    currentVersion,
    migrations,
    validateConfig,
  });
  if (!plan.changed) {
    return { ...plan, applied: false, backupPath: null };
  }

  const backupPath = filePath + '.v' + plan.fromVersion + '.bak';
  if (!apply) return { ...plan, applied: false, backupPath };

  const directory = path.dirname(filePath);
  const backupDigest = crypto.createHash('sha256').update(source.bytes).digest('hex');
  writeExclusiveAndSync(backupPath, source.bytes, {
    mode: source.stat.mode,
    uid: source.stat.uid,
    gid: source.stat.gid,
    requireRootOwner,
  });
  const savedBytes = fs.readFileSync(backupPath);
  if (crypto.createHash('sha256').update(savedBytes).digest('hex') !== backupDigest) {
    throw new Error('Deployment config backup verification failed; original config was not changed');
  }
  syncDirectoryFn(directory);

  const replacement = Buffer.from(JSON.stringify(plan.config, null, 2) + '\n');
  const tempPath = path.join(directory, '.' + path.basename(filePath) + '.' + process.pid + '.migration.tmp');
  let committed = false;
  try {
    writeExclusiveAndSync(tempPath, replacement, {
      mode: source.stat.mode,
      uid: source.stat.uid,
      gid: source.stat.gid,
      requireRootOwner,
    });
    fs.renameSync(tempPath, filePath);
    committed = true;
    syncDirectoryFn(directory);
  } catch (error) {
    try { fs.unlinkSync(tempPath); } catch {}
    if (committed) {
      try {
        atomicRestore(filePath, source.bytes, source.stat, requireRootOwner, syncDirectoryFn);
      } catch (restoreError) {
        throw new Error('Config migration failed and automatic rollback also failed. '
          + 'Restore from ' + backupPath + '. Migration error: ' + error.message
          + '. Rollback error: ' + restoreError.message);
      }
    }
    throw new Error('Config migration failed; original config was restored from its verified backup '
      + backupPath + ': ' + error.message);
  }

  return { ...plan, applied: true, backupPath };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let filePath;
  let apply = false;
  let modeSet = false;
  let requireRootOwner = true;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--file' && args[index + 1]) {
      if (filePath !== undefined) {
        process.stderr.write('Error: duplicate --file option\n');
        process.exit(2);
      }
      filePath = args[++index];
    } else if (args[index] === '--dry-run' || args[index] === '--apply') {
      if (modeSet) {
        process.stderr.write('Error: choose only one of --dry-run or --apply\n');
        process.exit(2);
      }
      modeSet = true;
      apply = args[index] === '--apply';
    } else if (args[index] === '--allow-unprivileged') {
      requireRootOwner = false;
    } else {
      process.stderr.write('Usage: node migrate-deployment-config.mjs --file <path> [--dry-run|--apply] [--allow-unprivileged]\n');
      process.exit(2);
    }
  }
  if (!filePath) {
    process.stderr.write('Usage: node migrate-deployment-config.mjs --file <path> [--dry-run|--apply] [--allow-unprivileged]\n');
    process.exit(2);
  }
  try {
    const result = migrateDeploymentConfig({ filePath, apply, requireRootOwner });
    process.stdout.write(JSON.stringify({
      changed: result.changed,
      applied: result.applied,
      fromVersion: result.fromVersion,
      toVersion: result.toVersion,
      steps: result.steps,
      backupPath: result.backupPath,
    }, null, 2) + '\n');
  } catch (error) {
    process.stderr.write('Error: ' + error.message + '\n');
    process.exit(1);
  }
}
