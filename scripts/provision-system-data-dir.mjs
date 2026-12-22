#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyLinuxDataPathTrust } from './verify-linux-data-path-trust.mjs';

export const DEFAULT_SYSTEM_DATA_DIRECTORY = '/var/lib/entry';
const DIRECTORY_MODE = 0o2770;

function lstatOrNull(fsApi, target) {
  try { return fsApi.lstatSync(target); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export function validateProtectedParents(fsApi, target) {
  const components = [];
  let current = path.dirname(target);
  while (true) {
    components.unshift(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  for (const directory of components) {
    const stat = fsApi.lstatSync(directory);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Data-directory parent must be a real directory: ' + directory);
    if (stat.uid !== 0) throw new Error('Data-directory parent must be owned by root: ' + directory);
    if ((stat.mode & 0o022) !== 0) throw new Error('Data-directory parent must not be group- or other-writable: ' + directory);
  }
}

function validateExistingDirectory(fsApi, directory, { uid, gid }) {
  const stat = fsApi.lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('System data directory must be a real directory, not a symlink or other file: ' + directory);
  if (stat.uid !== uid || stat.gid !== gid) {
    throw new Error('System data directory has unexpected ownership. Expected uid ' + uid + ' and gid ' + gid
      + '; found uid ' + stat.uid + ' and gid ' + stat.gid + '.');
  }
  const actualMode = stat.mode & 0o7777;
  if (actualMode !== DIRECTORY_MODE) {
    throw new Error('System data directory must have mode 2770; found ' + actualMode.toString(8)
      + '. Refusing to change an existing directory automatically.');
  }
}

function verifyAsServiceUser(directory, serviceUser, serviceGroup, { runner = spawnSync, nodeBinary = process.execPath } = {}) {
  const probe = [
    'const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");',
    'const target=path.join(process.argv[1],".entry-write-check-"+process.pid+"-"+crypto.randomBytes(8).toString("hex"));',
    'const fd=fs.openSync(target,"wx",0o600);fs.closeSync(fd);fs.unlinkSync(target);',
  ].join('');
  const nodeArgs = [nodeBinary, '-e', probe, directory];
  let result;
  if (runner === spawnSync) {
    if (process.platform !== 'linux') throw new Error('Service-user write verification requires Linux runuser or sudo.');
    if (spawnSync('runuser', ['--version'], { encoding: 'utf8' }).status === 0) {
      result = runner('runuser', ['-u', serviceUser, '-g', serviceGroup, '--', ...nodeArgs], { encoding: 'utf8' });
    } else if (spawnSync('sudo', ['-n', 'true'], { encoding: 'utf8' }).status === 0) {
      result = runner('sudo', ['-n', '-u', serviceUser, '-g', serviceGroup, '--', ...nodeArgs], { encoding: 'utf8' });
    } else {
      throw new Error('Cannot verify data-directory write access: install runuser or configure non-interactive sudo.');
    }
  } else {
    result = runner('runuser', ['-u', serviceUser, '-g', serviceGroup, '--', ...nodeArgs], { encoding: 'utf8' });
  }
  if (result.status !== 0) {
    const detail = String(result.stderr || result.error?.message || '').trim();
    throw new Error('Configured service user cannot create and remove files in ' + directory + (detail ? ': ' + detail : '.'));
  }
}

/** Provision only the managed system-wide default. Existing directories are validated, never repaired. */
export function provisionSystemDataDirectory({
  dataDirectory, serviceUser, serviceGroup, serviceUid, serviceGid,
  managedDefaultDirectory = DEFAULT_SYSTEM_DATA_DIRECTORY,
  fsApi = fs, verifyWriteAccess = verifyAsServiceUser,
  requireRoot = true, requireProtectedParents = true, ownerUid = 0, verifyPathTrust = verifyLinuxDataPathTrust,
} = {}) {
  if (dataDirectory !== managedDefaultDirectory || dataDirectory !== DEFAULT_SYSTEM_DATA_DIRECTORY) {
    throw new Error('Automatic provisioning is limited to the installer-managed default ' + DEFAULT_SYSTEM_DATA_DIRECTORY
      + '; external data directories must be validated without changing operator ownership.');
  }
  if (!serviceUser || !serviceGroup || serviceUser === 'root' || serviceGroup === 'root') {
    throw new Error('A non-root service user and configured group are required.');
  }
  if (!Number.isInteger(serviceUid) || serviceUid <= 0 || !Number.isInteger(serviceGid) || serviceGid <= 0) {
    throw new Error('Valid non-root service UID and GID are required.');
  }
  if (requireRoot && (typeof process.getuid !== 'function' || process.getuid() !== 0)) {
    throw new Error('System data-directory provisioning must run as root.');
  }
  if (requireProtectedParents) validateProtectedParents(fsApi, dataDirectory);
  verifyPathTrust({ target: path.dirname(dataDirectory), serviceUser, serviceGroup, fsApi });

  let created = false;
  if (!lstatOrNull(fsApi, dataDirectory)) {
    try {
      fsApi.mkdirSync(dataDirectory, { mode: DIRECTORY_MODE });
      fsApi.chownSync(dataDirectory, ownerUid, serviceGid);
      fsApi.chmodSync(dataDirectory, DIRECTORY_MODE);
      created = true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // Concurrent creator wins; validate without changing it.
    }
  }
  validateExistingDirectory(fsApi, dataDirectory, { uid: ownerUid, gid: serviceGid });
  verifyPathTrust({ target: dataDirectory, serviceUser, serviceGroup, fsApi });
  verifyWriteAccess(dataDirectory, serviceUser, serviceGroup);
  return Object.freeze({ directory: dataDirectory, created, uid: ownerUid, gid: serviceGid, mode: DIRECTORY_MODE });
}

function parseArgs(args) {
  const values = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (!['--data-dir', '--service-user', '--service-group'].includes(key) || !args[index + 1]) {
      throw new Error('Usage: node provision-system-data-dir.mjs --data-dir /var/lib/entry --service-user <user> --service-group <group>');
    }
    const name = key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    if (Object.hasOwn(values, name)) throw new Error('Duplicate option: ' + key);
    values[name] = args[++index];
  }
  if (Object.keys(values).length !== 3) {
    throw new Error('Usage: node provision-system-data-dir.mjs --data-dir /var/lib/entry --service-user <user> --service-group <group>');
  }
  return values;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (process.getuid?.() !== 0) throw new Error('Run this command as root.');
    const userResult = spawnSync('id', ['-u', options.serviceUser], { encoding: 'utf8' });
    const groupResult = spawnSync('getent', ['group', options.serviceGroup], { encoding: 'utf8' });
    if (userResult.status !== 0 || groupResult.status !== 0) throw new Error('Configured service user/group do not exist.');
    const serviceUid = Number(userResult.stdout.trim());
    const serviceGid = Number(groupResult.stdout.trim().split(':')[2]);
    const result = provisionSystemDataDirectory({ ...options, serviceUid, serviceGid });
    process.stdout.write((result.created ? 'Created and verified ' : 'Verified existing ')
      + result.directory + ' (root:' + options.serviceGroup + ', mode 2770).\n');
  } catch (error) {
    process.stderr.write('Error: ' + error.message + '\n');
    process.exit(1);
  }
}
