import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDeploymentConfig } from './read-deployment-config.mjs';
import { parseEnvPathSettings } from './read-env-file.mjs';

const BACKUP_MODE = 0o600;

/**
 * Switch the authoritative deployment data path and runtime DATA_DIR together.
 *
 * Both originals are captured and backed up before either replacement is
 * committed. Replacements use same-directory temporary files and atomic
 * renames. If either replacement fails, every already-replaced file is
 * restored from its exact original bytes and metadata. Backups are retained
 * after success for operator recovery; the legacy data tree is never touched.
 */
export function switchDeploymentStorage({
  configFile,
  destinationDirectory,
  expectedCurrentConfigSha256,
  expectedCurrentEnvironmentSha256,
  requireRootOwner = true,
  renameFn = fs.renameSync,
  syncDirectoryFn = fsyncDirectory,
} = {}) {
  if (requireRootOwner && typeof process.getuid === 'function' && process.getuid() !== 0) {
    throw new Error('Switching system-wide deployment storage requires root privileges');
  }
  const destination = validateAbsolutePath(destinationDirectory, 'Destination data directory');
  const configPath = validateAbsolutePath(configFile, 'Deployment config file');
  const configOriginal = readProtectedFile(configPath, { requireRootOwner, label: 'Deployment config' });
  const parsedConfig = parseJson(configOriginal.bytes, 'Deployment config');
  const currentConfig = validateDeploymentConfig(parsedConfig);
  const environmentPath = currentConfig.storage.environmentFile;
  const environmentOriginal = readProtectedFile(environmentPath, { requireRootOwner, label: 'Runtime environment file' });
  if ((expectedCurrentConfigSha256 && sha256(configOriginal.bytes) !== expectedCurrentConfigSha256)
      || (expectedCurrentEnvironmentSha256 && sha256(environmentOriginal.bytes) !== expectedCurrentEnvironmentSha256)) {
    throw new Error('Deployment config or runtime environment changed after migration preflight; refusing to overwrite operator changes');
  }

  if (destination === currentConfig.storage.dataDirectory) {
    throw new Error('Destination already matches the configured data directory; refusing an ambiguous repeat migration');
  }
  if (isWithin(currentConfig.installation.root, destination)
      || isWithin(destination, currentConfig.installation.root)) {
    throw new Error('Destination data directory must be outside the installation tree');
  }
  const destinationStat = fs.lstatSync(destination);
  if (destinationStat.isSymbolicLink() || !destinationStat.isDirectory()
      || fs.realpathSync(destination) !== destination) {
    throw new Error('Verified destination must be an existing real directory, not a symlink');
  }
  if (path.resolve(environmentPath) === configPath) {
    throw new Error('Deployment config and runtime environment file must be separate files');
  }

  const environmentText = environmentOriginal.bytes.toString('utf8');
  const existingPaths = parseEnvPathSettings(environmentText);
  assertRuntimePathsMatchConfig(existingPaths, currentConfig);
  const updatedEnvironment = updateStorageAssignments(
    environmentText,
    destination,
    existingPaths,
    currentConfig.installation.root,
  );
  const proposedConfig = validateDeploymentConfig({
    ...currentConfig,
    storage: { ...currentConfig.storage, dataDirectory: destination },
  });
  const proposedConfigBytes = Buffer.from(JSON.stringify(proposedConfig, null, 2) + '\n');
  const proposedEnvironmentBytes = Buffer.from(updatedEnvironment, 'utf8');

  const transactionId = process.pid + '.' + Date.now();
  const configBackup = configPath + '.storage-migration.' + transactionId + '.bak';
  const environmentBackup = environmentPath + '.storage-migration.' + transactionId + '.bak';
  createVerifiedBackup(configBackup, configOriginal, requireRootOwner);
  try {
    createVerifiedBackup(environmentBackup, environmentOriginal, requireRootOwner);
  } catch (error) {
    throw new Error('Runtime environment backup failed; deployment config backup retained at '
      + configBackup + ': ' + error.message);
  }

  const configTemp = configPath + '.storage-migration.' + transactionId + '.tmp';
  const environmentTemp = environmentPath + '.storage-migration.' + transactionId + '.tmp';
  let configCommitted = false;
  let environmentCommitted = false;
  try {
    writeStagedFile(configTemp, proposedConfigBytes, configOriginal.stat, requireRootOwner);
    writeStagedFile(environmentTemp, proposedEnvironmentBytes, environmentOriginal.stat, requireRootOwner);
    renameFn(configTemp, configPath);
    configCommitted = true;
    syncDirectoryFn(path.dirname(configPath));
    renameFn(environmentTemp, environmentPath);
    environmentCommitted = true;
    syncDirectoryFn(path.dirname(environmentPath));
  } catch (error) {
    try { fs.unlinkSync(configTemp); } catch {}
    try { fs.unlinkSync(environmentTemp); } catch {}
    const rollbackErrors = [];
    if (environmentCommitted) {
      try {
        restoreOriginal(environmentPath, environmentOriginal, transactionId, requireRootOwner, renameFn, syncDirectoryFn);
      } catch (restoreError) { rollbackErrors.push('runtime environment: ' + restoreError.message); }
    }
    if (configCommitted) {
      try {
        restoreOriginal(configPath, configOriginal, transactionId, requireRootOwner, renameFn, syncDirectoryFn);
      } catch (restoreError) { rollbackErrors.push('deployment config: ' + restoreError.message); }
    }
    if (rollbackErrors.length) {
      throw new Error('Storage config switch failed and rollback was incomplete. Restore from verified backups '
        + configBackup + ' and ' + environmentBackup + '. Original error: ' + error.message
        + '. Rollback errors: ' + rollbackErrors.join('; '));
    }
    throw new Error('Storage config switch failed; original config and runtime environment were restored. '
      + 'Verified backups retained at ' + configBackup + ' and ' + environmentBackup + '. ' + error.message);
  }

  return Object.freeze({
    changed: true,
    dataDirectory: destination,
    configBackup,
    environmentBackup,
    configSha256: sha256(proposedConfigBytes),
    environmentSha256: sha256(proposedEnvironmentBytes),
    configBackupSha256: sha256(configOriginal.bytes),
    environmentBackupSha256: sha256(environmentOriginal.bytes),
  });
}

/**
 * Restore the original deployment/runtime files after a later migration stage
 * (for example systemd unit installation or readiness) fails.
 *
 * The caller must supply the expected current data directory and backup
 * digests returned by switchDeploymentStorage. This prevents accidentally
 * applying stale or substituted backups to a different installation state.
 */
export function restoreDeploymentStorage({
  configFile,
  configBackup,
  environmentBackup,
  expectedCurrentDataDirectory,
  expectedCurrentConfigSha256,
  expectedCurrentEnvironmentSha256,
  expectedConfigBackupSha256,
  expectedEnvironmentBackupSha256,
  requireRootOwner = true,
  renameFn = fs.renameSync,
  syncDirectoryFn = fsyncDirectory,
} = {}) {
  if (requireRootOwner && typeof process.getuid === 'function' && process.getuid() !== 0) {
    throw new Error('Restoring system-wide deployment storage requires root privileges');
  }
  const configPath = validateAbsolutePath(configFile, 'Deployment config file');
  const configBackupPath = validateAbsolutePath(configBackup, 'Deployment config backup');
  const environmentBackupPath = validateAbsolutePath(environmentBackup, 'Runtime environment backup');
  const currentConfig = readProtectedFile(configPath, { requireRootOwner, label: 'Deployment config' });
  const currentConfigValue = validateDeploymentConfig(parseJson(currentConfig.bytes, 'Deployment config'));
  if (currentConfigValue.storage.dataDirectory !== expectedCurrentDataDirectory) {
    throw new Error('Current deployment data directory does not match the expected migration target; refusing stale rollback');
  }
  const environmentPath = currentConfigValue.storage.environmentFile;
  if (path.dirname(configPath) !== path.dirname(configBackupPath)
      || path.dirname(environmentPath) !== path.dirname(environmentBackupPath)) {
    throw new Error('Rollback backups must be beside their corresponding configuration files');
  }
  const currentEnvironment = readProtectedFile(environmentPath, { requireRootOwner, label: 'Runtime environment file' });
  if (sha256(currentConfig.bytes) !== expectedCurrentConfigSha256
      || sha256(currentEnvironment.bytes) !== expectedCurrentEnvironmentSha256) {
    throw new Error('Current configuration changed after migration; refusing to overwrite newer operator changes');
  }
  const savedConfig = readProtectedFile(configBackupPath, { requireRootOwner, label: 'Deployment config backup' });
  const savedEnvironment = readProtectedFile(environmentBackupPath, { requireRootOwner, label: 'Runtime environment backup' });
  if (sha256(savedConfig.bytes) !== expectedConfigBackupSha256
      || sha256(savedEnvironment.bytes) !== expectedEnvironmentBackupSha256) {
    throw new Error('Rollback backup digest mismatch; refusing to restore unverified configuration');
  }
  const restoredConfig = validateDeploymentConfig(parseJson(savedConfig.bytes, 'Deployment config backup'));
  const savedEnvironmentText = savedEnvironment.bytes.toString('utf8');
  assertRuntimePathsMatchConfig(parseEnvPathSettings(savedEnvironmentText), restoredConfig);

  const transactionId = process.pid + '.' + Date.now() + '.rollback';
  const configTemp = configPath + '.storage-migration.' + transactionId + '.tmp';
  const environmentTemp = environmentPath + '.storage-migration.' + transactionId + '.tmp';
  let configCommitted = false;
  let environmentCommitted = false;
  try {
    writeStagedFile(configTemp, savedConfig.bytes, currentConfig.stat, requireRootOwner);
    writeStagedFile(environmentTemp, savedEnvironment.bytes, currentEnvironment.stat, requireRootOwner);
    renameFn(configTemp, configPath);
    configCommitted = true;
    syncDirectoryFn(path.dirname(configPath));
    renameFn(environmentTemp, environmentPath);
    environmentCommitted = true;
    syncDirectoryFn(path.dirname(environmentPath));
  } catch (error) {
    try { fs.unlinkSync(configTemp); } catch {}
    try { fs.unlinkSync(environmentTemp); } catch {}
    const rollbackErrors = [];
    if (environmentCommitted) {
      try {
        restoreOriginal(environmentPath, currentEnvironment, transactionId, requireRootOwner, renameFn, syncDirectoryFn);
      } catch (restoreError) { rollbackErrors.push('runtime environment: ' + restoreError.message); }
    }
    if (configCommitted) {
      try {
        restoreOriginal(configPath, currentConfig, transactionId, requireRootOwner, renameFn, syncDirectoryFn);
      } catch (restoreError) { rollbackErrors.push('deployment config: ' + restoreError.message); }
    }
    if (rollbackErrors.length) {
      throw new Error('Configuration rollback failed and restoration of the pre-rollback state was incomplete: '
        + rollbackErrors.join('; ') + '. Original migration backups remain at '
        + configBackupPath + ' and ' + environmentBackupPath + '.');
    }
    throw new Error('Configuration rollback failed; the post-migration configuration was restored: ' + error.message);
  }
  return Object.freeze({ restored: true, dataDirectory: restoredConfig.storage.dataDirectory });
}

function readProtectedFile(filePath, { requireRootOwner, label }) {
  const directory = path.dirname(filePath);
  const directoryStat = fs.lstatSync(directory);
  if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()
      || fs.realpathSync(directory) !== directory
      || (directoryStat.mode & 0o022) !== 0
      || (requireRootOwner && directoryStat.uid !== 0)) {
    throw new Error(label + ' parent must be a protected real directory');
  }
  const before = fs.lstatSync(filePath);
  if (before.isSymbolicLink() || !before.isFile()
      || (before.mode & 0o022) !== 0
      || (requireRootOwner && before.uid !== 0)) {
    throw new Error(label + ' must be a protected regular non-symlink file');
  }
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino
        || (stat.mode & 0o022) !== 0 || (requireRootOwner && stat.uid !== 0)) {
      throw new Error(label + ' changed during safe open or has unsafe ownership/mode');
    }
    return { bytes: fs.readFileSync(fd), stat };
  } finally {
    fs.closeSync(fd);
  }
}

function parseJson(bytes, label) {
  try { return JSON.parse(bytes.toString('utf8')); } catch {
    throw new Error(label + ' contains invalid JSON');
  }
}

function assertRuntimePathsMatchConfig(settings, config) {
  const configuredDirectory = config.storage.dataDirectory;
  if (Object.hasOwn(settings, 'DATA_DIR')) {
    const runtimeDirectory = path.resolve(config.installation.root, settings.DATA_DIR);
    if (runtimeDirectory !== configuredDirectory) {
      throw new Error('Runtime DATA_DIR does not match the authoritative deployment config; refusing ambiguous migration state');
    }
  }
  if (Object.hasOwn(settings, 'DB_PATH')) {
    const runtimeDbPath = path.resolve(config.installation.root, settings.DB_PATH);
    if (path.dirname(runtimeDbPath) !== configuredDirectory) {
      throw new Error('Legacy runtime DB_PATH does not match the authoritative deployment config; refusing ambiguous migration state');
    }
  }
}

function updateStorageAssignments(content, destination, existing, installRoot) {
  const updates = { DATA_DIR: destination };
  if (Object.hasOwn(existing, 'DB_PATH')) {
    const oldDbPath = path.resolve(installRoot, existing.DB_PATH);
    const filename = path.basename(oldDbPath);
    if (!filename || filename === '.' || filename === path.sep) {
      throw new Error('Legacy DB_PATH does not identify a safe database filename');
    }
    updates.DB_PATH = path.join(destination, filename);
  }
  const lines = content.match(/[^\n]*\n|[^\n]+$/g) || [];
  const present = new Set();
  const output = lines.map((line) => {
    const newline = line.endsWith('\r\n') ? '\r\n' : (line.endsWith('\n') ? '\n' : '');
    const body = newline ? line.slice(0, -newline.length) : line;
    const match = body.match(/^(\s*(?:export\s+)?)(DATA_DIR|DB_PATH)(\s*=\s*)(.*)$/);
    if (!match || !Object.hasOwn(updates, match[2])) return line;
    const key = match[2];
    present.add(key);
    return match[1] + key + match[3] + "'" + updates[key].replace(/'/g, "'\\''") + "'" + newline;
  });
  if (output.length && !output[output.length - 1].endsWith('\n')) output[output.length - 1] += '\n';
  for (const [key, value] of Object.entries(updates)) {
    if (!present.has(key)) output.push(key + "='" + value.replace(/'/g, "'\\''") + "'\n");
  }
  return output.join('');
}

function createVerifiedBackup(filePath, original, requireRootOwner) {
  const fd = fs.openSync(filePath, 'wx', BACKUP_MODE);
  try {
    fs.writeFileSync(fd, original.bytes);
    if (requireRootOwner) fs.fchownSync(fd, 0, 0);
    fs.fchmodSync(fd, BACKUP_MODE);
    fs.fsyncSync(fd);
  } catch (error) {
    try { fs.unlinkSync(filePath); } catch {}
    throw error;
  } finally {
    fs.closeSync(fd);
  }
  const backup = fs.readFileSync(filePath);
  if (sha256(backup) !== sha256(original.bytes)) {
    throw new Error('Backup digest verification failed for ' + filePath);
  }
  fsyncDirectory(path.dirname(filePath));
}

function writeStagedFile(filePath, bytes, originalStat, requireRootOwner) {
  const fd = fs.openSync(filePath, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, bytes);
    if (requireRootOwner) fs.fchownSync(fd, 0, 0);
    else if (typeof process.getuid === 'function'
        && (process.getuid() !== originalStat.uid || process.getgid() !== originalStat.gid)) {
      fs.fchownSync(fd, originalStat.uid, originalStat.gid);
    }
    fs.fchmodSync(fd, originalStat.mode & 0o777);
    fs.fsyncSync(fd);
  } catch (error) {
    try { fs.unlinkSync(filePath); } catch {}
    throw error;
  } finally {
    fs.closeSync(fd);
  }
}

function restoreOriginal(filePath, original, transactionId, requireRootOwner, renameFn, syncDirectoryFn) {
  const tempPath = filePath + '.storage-migration.' + transactionId + '.restore.tmp';
  writeStagedFile(tempPath, original.bytes, original.stat, requireRootOwner);
  renameFn(tempPath, filePath);
  syncDirectoryFn(path.dirname(filePath));
}

function fsyncDirectory(directory) {
  const fd = fs.openSync(directory, fs.constants.O_RDONLY);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function validateAbsolutePath(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\r\n\0]/.test(value)) {
    throw new Error(label + ' must be an absolute path without control characters');
  }
  const normalized = path.resolve(value);
  if (normalized === path.parse(normalized).root) throw new Error(label + ' must not be a filesystem root');
  return normalized;
}

function isWithin(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stderr.write('This module is an internal migration helper; invoke the operator workflow instead.\n');
  process.exit(2);
}
