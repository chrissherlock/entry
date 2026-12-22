import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDeploymentConfig, createDefaultDeploymentConfig, validateDeploymentConfig } from './read-deployment-config.mjs';
import { readEnvSettings } from './read-env-file.mjs';

const CONFIG_DIRECTORY_MODE = 0o750;
const CONFIG_FILE_MODE = 0o640;

/**
 * Create or update the authoritative deployment config.
 *
 * Existing configuration is preserved unless a caller explicitly supplies an
 * override. Legacy .env values are imported only when bootstrapping a missing
 * config. This helper never copies secrets from the environment file.
 */
export function writeDeploymentConfig({
  filePath = '/etc/entry/entry.json',
  installRoot = '/opt/entry',
  serviceUser,
  serviceGroup,
  legacyEnvFile,
  overrides = {},
  requireRootOwner = true,
  allowDataDirectoryChange = false,
} = {}) {
  if (!path.isAbsolute(filePath) || /[\r\n\0]/.test(filePath)) {
    throw new Error('Deployment config destination must be a valid absolute path');
  }
  if (!serviceUser || !serviceGroup) {
    throw new Error('Service user and group must be supplied explicitly');
  }

  const directory = path.dirname(filePath);
  ensureConfigDirectory(directory, { requireRootOwner });
  const exists = fs.existsSync(filePath);
  let current;

  if (exists) {
    current = readDeploymentConfig(filePath, { requireRootOwner });
  } else {
    const legacy = legacyEnvFile ? readEnvSettings(legacyEnvFile) : {};
    let dataDirectory = '/var/lib/entry';
    if (Object.hasOwn(legacy, 'DATA_DIR')) {
      dataDirectory = resolveLegacyPath(legacy.DATA_DIR, installRoot);
    } else if (Object.hasOwn(legacy, 'DB_PATH')) {
      dataDirectory = path.dirname(resolveLegacyPath(legacy.DB_PATH, installRoot));
    }
    if (overrides.storage?.dataDirectory !== undefined && (Object.hasOwn(legacy, 'DATA_DIR') || Object.hasOwn(legacy, 'DB_PATH'))) {
      const requested = resolveLegacyPath(overrides.storage.dataDirectory, installRoot);
      if (requested !== dataDirectory) {
        throw new Error('Changing an existing legacy data directory requires the explicit verified migration workflow');
      }
    }
    current = createDefaultDeploymentConfig({
      installRoot,
      serviceUser,
      serviceGroup,
      host: legacy.HOST ?? '127.0.0.1',
      port: legacy.PORT === undefined ? 3000 : parsePort(legacy.PORT),
    });
    current = validateDeploymentConfig({
      ...current,
      storage: { ...current.storage, dataDirectory },
      runtime: {
        ...current.runtime,
        nodeEnvironment: legacy.NODE_ENV ?? 'production',
      },
    });
  }

  if (exists && overrides.storage?.dataDirectory !== undefined && !allowDataDirectoryChange) {
    const requested = resolveLegacyPath(overrides.storage.dataDirectory, installRoot);
    if (requested !== current.storage.dataDirectory) {
      throw new Error('Changing an existing data directory requires the explicit verified migration workflow');
    }
  }

  const proposed = validateDeploymentConfig({
    ...current,
    installation: { ...current.installation, ...overrides.installation },
    service: { ...current.service, ...overrides.service },
    storage: { ...current.storage, ...overrides.storage },
    runtime: { ...current.runtime, ...overrides.runtime },
  });

  validateConfigDestination(filePath, { requireRootOwner });
  ensureRuntimeEnvironmentFile(proposed.storage.environmentFile, legacyEnvFile, { requireRootOwner });
  atomicWriteConfig(filePath, proposed, { requireRootOwner });
  return proposed;
}

function resolveLegacyPath(value, installRoot) {
  if (typeof value !== 'string' || !value.trim() || /[\r\n\0]/.test(value)) {
    throw new Error('Legacy data path is invalid; refusing to bootstrap deployment config');
  }
  const resolved = path.resolve(installRoot, value);
  if (resolved === path.parse(resolved).root) {
    throw new Error('Legacy data path resolves to filesystem root; refusing to bootstrap deployment config');
  }
  return resolved;
}

function parsePort(value) {
  if (!/^[0-9]+$/.test(String(value))) throw new Error('Legacy PORT must be an integer between 1 and 65535');
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Legacy PORT must be an integer between 1 and 65535');
  }
  return port;
}

function ensureConfigDirectory(directory, { requireRootOwner }) {
  try {
    fs.mkdirSync(directory, { recursive: true, mode: CONFIG_DIRECTORY_MODE });
  } catch (error) {
    throw new Error('Unable to create deployment config directory: ' + error.message);
  }
  const stat = fs.lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('Deployment config directory must be a real directory');
  }
  if ((stat.mode & 0o022) !== 0) {
    throw new Error('Deployment config directory must not be group- or other-writable');
  }
  if (requireRootOwner && stat.uid !== 0) {
    throw new Error('System-wide deployment config directory must be owned by root');
  }
  if (requireRootOwner && typeof process.getuid === 'function' && process.getuid() !== 0) {
    throw new Error('Creating or updating system-wide deployment config requires root privileges');
  }
  fs.chmodSync(directory, CONFIG_DIRECTORY_MODE);
}


function ensureRuntimeEnvironmentFile(environmentFile, legacyEnvFile, { requireRootOwner }) {
  const directory = path.dirname(environmentFile);
  fs.mkdirSync(directory, { recursive: true, mode: CONFIG_DIRECTORY_MODE });
  const directoryStat = fs.lstatSync(directory);
  if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()
      || (directoryStat.mode & 0o022) !== 0
      || (requireRootOwner && directoryStat.uid !== 0)) {
    throw new Error('Runtime environment directory must be a protected, real directory');
  }

  try {
    const existing = fs.lstatSync(environmentFile);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error('Runtime environment file must be a regular, non-symlink file');
    }
    if ((existing.mode & 0o022) !== 0 || (requireRootOwner && existing.uid !== 0)) {
      throw new Error('Existing runtime environment file has unsafe ownership or permissions');
    }
    fs.chmodSync(environmentFile, requireRootOwner ? CONFIG_FILE_MODE : 0o600);
    return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  let content = '';
  if (legacyEnvFile && path.resolve(legacyEnvFile) !== path.resolve(environmentFile)) {
    try {
      const sourceStat = fs.lstatSync(legacyEnvFile);
      if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
        throw new Error('Legacy environment file must be a regular, non-symlink file');
      }
      content = fs.readFileSync(legacyEnvFile, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  const tempPath = path.join(directory, '.' + path.basename(environmentFile) + '.' + process.pid + '.' + Date.now() + '.tmp');
  let fd;
  try {
    fd = fs.openSync(tempPath, 'wx', 0o600);
    fs.writeFileSync(fd, content, 'utf8');
    if (requireRootOwner) fs.fchownSync(fd, 0, 0);
    fs.fchmodSync(fd, requireRootOwner ? CONFIG_FILE_MODE : 0o600);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tempPath, environmentFile);
  } catch (error) {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(tempPath); } catch {}
    throw error;
  }
}


function validateConfigDestination(filePath, { requireRootOwner }) {
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error('Refusing to replace a non-regular deployment config file');
    }
    if ((stat.mode & 0o022) !== 0) {
      throw new Error('Existing deployment config must not be group- or other-writable');
    }
    if (requireRootOwner && stat.uid !== 0) {
      throw new Error('Existing system-wide deployment config must be owned by root');
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function atomicWriteConfig(filePath, config, { requireRootOwner }) {
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error('Refusing to replace a non-regular deployment config file');
    }
    if ((stat.mode & 0o022) !== 0) {
      throw new Error('Existing deployment config must not be group- or other-writable');
    }
    if (requireRootOwner && stat.uid !== 0) {
      throw new Error('Existing system-wide deployment config must be owned by root');
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const directory = path.dirname(filePath);
  const tempPath = path.join(directory, '.' + path.basename(filePath) + '.' + process.pid + '.' + Date.now() + '.tmp');
  let fd;
  try {
    fd = fs.openSync(tempPath, 'wx', 0o600);
    fs.writeFileSync(fd, JSON.stringify(config, null, 2) + '\n', 'utf8');
    if (requireRootOwner) fs.fchownSync(fd, 0, 0);
    fs.fchmodSync(fd, requireRootOwner ? CONFIG_FILE_MODE : 0o600);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tempPath, filePath);
    const dirFd = fs.openSync(directory, fs.constants.O_RDONLY);
    try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
  } catch (error) {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(tempPath); } catch {}
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const option = args[index];
    if (!['--file', '--install-root', '--service-user', '--service-group', '--legacy-env-file',
      '--data-dir', '--host', '--port', '--node-environment'].includes(option)) {
      process.stderr.write('Unknown option: ' + option + '\n');
      process.exit(2);
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) {
      process.stderr.write('Missing value for ' + option + '\n');
      process.exit(2);
    }
    const key = {
      '--file': 'filePath',
      '--install-root': 'installRoot',
      '--service-user': 'serviceUser',
      '--service-group': 'serviceGroup',
      '--legacy-env-file': 'legacyEnvFile',
    }[option];
    if (key) options[key] = value;
    else {
      const section = option === '--data-dir' ? 'storage' : 'runtime';
      const property = { '--data-dir': 'dataDirectory', '--host': 'host', '--port': 'port', '--node-environment': 'nodeEnvironment' }[option];
      if (!options.overrides) options.overrides = {};
      if (!options.overrides[section]) options.overrides[section] = {};
      options.overrides[section][property] = property === 'port' ? parsePort(value) : value;
    }
    index += 1;
  }

  try {
    const config = writeDeploymentConfig(options);
    process.stdout.write(JSON.stringify(config) + '\n');
  } catch (error) {
    process.stderr.write('Error: ' + error.message + '\n');
    process.exit(1);
  }
}
