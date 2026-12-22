import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SYSTEM_DATA_DIRECTORY } from './provision-system-data-dir.mjs';
import { verifyLinuxDataPathTrust } from './verify-linux-data-path-trust.mjs';

function inspectPath(fsApi, target) {
  const components = [];
  let current = path.parse(target).root;
  for (const part of target.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    components.push(current);
  }
  let nearestExisting = path.parse(target).root;
  for (const component of components) {
    let stat;
    try { stat = fsApi.lstatSync(component); }
    catch (error) {
      if (error.code === 'ENOENT') return { exists: false, nearestExisting, components };
      throw error;
    }
    if (stat.isSymbolicLink()) throw new Error('External data path contains a symbolic link; symlinks are not permitted: ' + component);
    if (!stat.isDirectory()) throw new Error('External data path component is not a directory: ' + component);
    nearestExisting = component;
  }
  return { exists: true, nearestExisting, components };
}

function runAsService({ serviceUser, serviceGroup, target, ancestors, mode, runner = spawnSync, nodeBinary = process.execPath }) {
  const probe = [
    'const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");',
    'const mode=process.argv[1],target=process.argv[2],ancestors=JSON.parse(process.argv[3]);',
    'for(const p of ancestors)fs.accessSync(p,fs.constants.X_OK);',
    'if(mode==="create-child"){fs.accessSync(target,fs.constants.W_OK|fs.constants.X_OK);process.exit(0);}',
    'fs.accessSync(target,fs.constants.R_OK|fs.constants.W_OK|fs.constants.X_OK);',
    'const probe=path.join(target,".entry-access-check-"+process.pid+"-"+crypto.randomBytes(8).toString("hex"));',
    'const fd=fs.openSync(probe,"wx",0o600);fs.closeSync(fd);fs.unlinkSync(probe);',
  ].join('');
  const command = [nodeBinary, '-e', probe, mode, target, JSON.stringify(ancestors)];
  let result;
  if (runner === spawnSync) {
    if (process.platform !== 'linux') throw new Error('External data access verification requires Linux runuser or sudo.');
    if (spawnSync('runuser', ['--version'], { encoding: 'utf8' }).status === 0) {
      result = runner('runuser', ['-u', serviceUser, '-g', serviceGroup, '--', ...command], { encoding: 'utf8' });
    } else if (spawnSync('sudo', ['-n', 'true'], { encoding: 'utf8' }).status === 0) {
      result = runner('sudo', ['-n', '-u', serviceUser, '-g', serviceGroup, '--', ...command], { encoding: 'utf8' });
    } else throw new Error('Cannot verify external data access: install runuser or configure non-interactive sudo.');
  } else result = runner('runuser', ['-u', serviceUser, '-g', serviceGroup, '--', ...command], { encoding: 'utf8' });
  return { ok: result.status === 0, detail: String(result.stderr || result.error?.message || '').trim() };
}

/** Validate an operator-managed external path without changing filesystem state. */
export function validateExternalDataDirectory({ dataDirectory, serviceUser, serviceGroup, fsApi = fs, verifyAccess = runAsService, verifyPathTrust = verifyLinuxDataPathTrust } = {}) {
  if (typeof dataDirectory !== 'string' || !path.isAbsolute(dataDirectory) || /[\r\n\0]/.test(dataDirectory)) {
    throw new Error('External data directory must be a valid absolute path.');
  }
  const target = path.resolve(dataDirectory);
  const root = path.parse(target).root;
  if (target === root) throw new Error('External data directory must not be a filesystem root.');
  if (target === DEFAULT_SYSTEM_DATA_DIRECTORY) throw new Error('The managed default /var/lib/entry must use the dedicated provisioning helper.');
  if (!serviceUser || !serviceGroup || serviceUser === 'root' || serviceGroup === 'root') {
    throw new Error('A non-root service user and configured group are required.');
  }
  const inspection = inspectPath(fsApi, target);
  if (inspection.exists) {
    verifyPathTrust({ target, serviceUser, serviceGroup, fsApi });
    const ancestors = [root, ...inspection.components.slice(0, -1)];
    const result = verifyAccess({ serviceUser, serviceGroup, target, ancestors, mode: 'read-write' });
    if (!result.ok) throw new Error('Service user ' + serviceUser + ':' + serviceGroup
      + ' cannot traverse the external data path or read, create and remove files in ' + target
      + (result.detail ? ': ' + result.detail : '')
      + '. Grant execute/traverse permission on every parent and read/write/execute permission on the data directory; no ownership changes were made.');
    return Object.freeze({ directory: target, exists: true });
  }
  verifyPathTrust({ target: inspection.nearestExisting, serviceUser, serviceGroup, fsApi });
  const parentIndex = inspection.components.indexOf(inspection.nearestExisting);
  const ancestors = [root, ...inspection.components.slice(0, parentIndex)];
  const result = verifyAccess({ serviceUser, serviceGroup, target: inspection.nearestExisting, ancestors, mode: 'create-child' });
  const access = result.ok ? 'the service identity can create a child there'
    : 'the service identity cannot create a child there' + (result.detail ? ': ' + result.detail : '');
  throw new Error('External data directory does not exist: ' + target + '. Nearest existing parent: '
    + inspection.nearestExisting + '; ' + access + '. Create the directory explicitly as an operator, grant '
    + serviceUser + ':' + serviceGroup + ' execute/traverse on every parent and read/write/execute on the directory, '
    + 'then rerun installation. The installer will not create or modify an external path.');
}

function parseArgs(args) {
  const values = {};
  for (let i = 0; i < args.length; i += 1) {
    const key = args[i];
    if (!['--data-dir', '--service-user', '--service-group'].includes(key) || !args[i + 1]) {
      throw new Error('Usage: node validate-external-data-dir.mjs --data-dir <absolute-path> --service-user <user> --service-group <group>');
    }
    const name = key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    if (Object.hasOwn(values, name)) throw new Error('Duplicate option: ' + key);
    values[name] = args[++i];
  }
  if (Object.keys(values).length !== 3) throw new Error('Usage: node validate-external-data-dir.mjs --data-dir <absolute-path> --service-user <user> --service-group <group>');
  return values;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = validateExternalDataDirectory(parseArgs(process.argv.slice(2)));
    process.stdout.write('Verified external data directory access: ' + result.directory + ' (ownership and permissions unchanged).\n');
  } catch (error) {
    process.stderr.write('Error: ' + error.message + '\n');
    process.exit(1);
  }
}
