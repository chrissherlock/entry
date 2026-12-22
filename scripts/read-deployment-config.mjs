import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TOP_LEVEL_KEYS = ['version', 'installation', 'service', 'storage', 'runtime'];
const SECTION_KEYS = {
  installation: ['mode', 'root', 'releaseStrategy'],
  service: ['user', 'group', 'manager'],
  storage: ['dataDirectory', 'environmentFile', 'backupDirectory'],
  runtime: ['host', 'port', 'nodeEnvironment'],
};
const USER_OR_GROUP = /^[A-Za-z_][A-Za-z0-9_.-]*[$]?$/;

/**
 * Return a fresh default configuration for a new system-wide installation.
 * The caller must supply the actual service identity; this module never
 * guesses which account should own or run the service.
 */
export function createDefaultDeploymentConfig({
  installRoot = '/opt/entry',
  serviceUser,
  serviceGroup,
  host = '127.0.0.1',
  port = 3000,
} = {}) {
  if (!serviceUser || !serviceGroup) {
    throw new Error('The service user and group must be supplied explicitly');
  }
  return validateDeploymentConfig({
    version: 1,
    installation: {
      mode: 'system',
      root: installRoot,
      releaseStrategy: 'in-place',
    },
    service: {
      user: serviceUser,
      group: serviceGroup,
      manager: 'systemd',
    },
    storage: {
      dataDirectory: '/var/lib/entry',
      environmentFile: '/etc/entry/entry.env',
      backupDirectory: '/var/lib/entry/backups',
    },
    runtime: {
      host,
      port,
      nodeEnvironment: 'production',
    },
  });
}

/** Validate and normalize the version-1 deployment configuration. */
export function validateDeploymentConfig(input) {
  assertObject(input, 'configuration');
  assertExactKeys(input, TOP_LEVEL_KEYS, 'configuration');
  if (input.version !== 1) {
    throw new Error('Unsupported deployment configuration version: ' + String(input.version));
  }

  for (const [section, keys] of Object.entries(SECTION_KEYS)) {
    assertObject(input[section], section);
    assertExactKeys(input[section], keys, section);
  }

  if (input.installation.mode !== 'system') {
    throw new Error('installation.mode must be "system"');
  }
  if (input.installation.releaseStrategy !== 'in-place') {
    throw new Error('installation.releaseStrategy must be "in-place" until versioned releases are implemented');
  }

  const installationRoot = validateAbsolutePath(input.installation.root, 'installation.root');
  const dataDirectory = validateAbsolutePath(input.storage.dataDirectory, 'storage.dataDirectory');
  const environmentFile = validateAbsolutePath(input.storage.environmentFile, 'storage.environmentFile');
  const backupDirectory = validateAbsolutePath(input.storage.backupDirectory, 'storage.backupDirectory');

  if (typeof input.service.user !== 'string' || input.service.user.length > 32
      || /\s/.test(input.service.user) || !USER_OR_GROUP.test(input.service.user)) {
    throw new Error('service.user must be a valid system account name');
  }
  if (typeof input.service.group !== 'string' || input.service.group.length > 32
      || /\s/.test(input.service.group) || !USER_OR_GROUP.test(input.service.group)) {
    throw new Error('service.group must be a valid system group name');
  }
  if (input.service.manager !== 'systemd') {
    throw new Error('service.manager must be "systemd"');
  }

  if (typeof input.runtime.host !== 'string' || !input.runtime.host.trim()
      || input.runtime.host.length > 255 || /\s/.test(input.runtime.host)) {
    throw new Error('runtime.host must be a non-empty address without whitespace or control characters');
  }
  if (!Number.isInteger(input.runtime.port) || input.runtime.port < 1 || input.runtime.port > 65535) {
    throw new Error('runtime.port must be an integer between 1 and 65535');
  }
  if (!['production', 'development', 'test'].includes(input.runtime.nodeEnvironment)) {
    throw new Error('runtime.nodeEnvironment must be production, development, or test');
  }

  return Object.freeze({
    version: 1,
    installation: Object.freeze({
      mode: 'system',
      root: installationRoot,
      releaseStrategy: input.installation.releaseStrategy,
    }),
    service: Object.freeze({
      user: input.service.user,
      group: input.service.group,
      manager: 'systemd',
    }),
    storage: Object.freeze({
      dataDirectory,
      environmentFile,
      backupDirectory,
    }),
    runtime: Object.freeze({
      host: input.runtime.host,
      port: input.runtime.port,
      nodeEnvironment: input.runtime.nodeEnvironment,
    }),
  });
}

function assertObject(value, name) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(name + ' must be an object');
  }
}

function assertExactKeys(value, expected, name) {
  const actual = Object.keys(value).sort();
  const allowed = [...expected].sort();
  const unknown = actual.filter((key) => !allowed.includes(key));
  const missing = allowed.filter((key) => !actual.includes(key));
  if (unknown.length) throw new Error(name + ' contains unknown key(s): ' + unknown.join(', '));
  if (missing.length) throw new Error(name + ' is missing required key(s): ' + missing.join(', '));
}

function validateAbsolutePath(value, name) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\r\n\0]/.test(value)) {
    throw new Error(name + ' must be an absolute path without control characters');
  }
  const normalized = path.resolve(value);
  if (normalized === path.parse(normalized).root) {
    throw new Error(name + ' must not be a filesystem root');
  }
  return normalized;
}

/**
 * Read and validate a deployment config without following a final-component
 * symlink. System-wide callers should set requireRootOwner=true.
 */
export function readDeploymentConfig(filePath, { requireRootOwner = false } = {}) {
  if (typeof filePath !== 'string' || !filePath.trim() || /[\r\n\0]/.test(filePath)) {
    throw new Error('A valid deployment configuration file path is required');
  }

  const noFollow = fs.constants.O_NOFOLLOW || 0;
  let fd;
  try {
    const directoryStat = fs.lstatSync(path.dirname(filePath));
    if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
      throw new Error('Deployment configuration directory must be a real directory');
    }
    if ((directoryStat.mode & 0o022) !== 0) {
      throw new Error('Deployment configuration directory must not be group- or other-writable');
    }
    if (requireRootOwner && directoryStat.uid !== 0) {
      throw new Error('System-wide deployment configuration directory must be owned by root');
    }
    const pathStat = fs.lstatSync(filePath);
    if (pathStat.isSymbolicLink() || !pathStat.isFile()) {
      throw new Error('Deployment configuration must be a regular, non-symlink file');
    }
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | noFollow);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error('Deployment configuration must be a regular file');
    if ((stat.mode & 0o022) !== 0) {
      throw new Error('Deployment configuration must not be group- or other-writable');
    }
    if (requireRootOwner && stat.uid !== 0) {
      throw new Error('System-wide deployment configuration must be owned by root');
    }
    const source = fs.readFileSync(fd, 'utf8');
    let parsed;
    try {
      parsed = JSON.parse(source);
    } catch {
      throw new Error('Deployment configuration contains invalid JSON');
    }
    return validateDeploymentConfig(parsed);
  } catch (error) {
    if (error.code === 'ELOOP') {
      throw new Error('Deployment configuration must not be a symbolic link');
    }
    throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let filePath;
  let requireRootOwner = false;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--file' && args[index + 1]) {
      if (filePath !== undefined) {
        process.stderr.write('Error: duplicate --file option\n');
        process.exit(2);
      }
      filePath = args[++index];
    } else if (args[index] === '--require-root-owner') {
      requireRootOwner = true;
    } else {
      process.stderr.write('Usage: node read-deployment-config.mjs --file <path> [--require-root-owner]\n');
      process.exit(2);
    }
  }
  if (!filePath) {
    process.stderr.write('Usage: node read-deployment-config.mjs --file <path> [--require-root-owner]\n');
    process.exit(2);
  }
  try {
    process.stdout.write(JSON.stringify(readDeploymentConfig(filePath, { requireRootOwner })) + '\n');
  } catch (error) {
    process.stderr.write('Error: ' + error.message + '\n');
    process.exit(1);
  }
}
