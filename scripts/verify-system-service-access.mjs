import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function absolute(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\\r\\n\\0]/.test(value)) {
    throw new Error(label + ' must be a valid absolute path.');
  }
  return path.resolve(value);
}

function inspect(fsApi, target, label, expected) {
  const root = path.parse(target).root;
  let current = root;
  const parts = target.slice(root.length).split(path.sep).filter(Boolean);
  for (let i = 0; i < parts.length; i += 1) {
    current = path.join(current, parts[i]);
    let stat;
    try { stat = fsApi.lstatSync(current); }
    catch { throw new Error(label + ' is missing or cannot be inspected: ' + current + '.'); }
    if (stat.isSymbolicLink()) throw new Error(label + ' contains a symbolic link: ' + current + '.');
    const final = i === parts.length - 1;
    if (!final && !stat.isDirectory()) throw new Error(label + ' has a non-directory parent: ' + current + '.');
    if (final && expected === 'directory' && !stat.isDirectory()) throw new Error(label + ' is not a directory: ' + current + '.');
    if (final && expected === 'file' && !stat.isFile()) throw new Error(label + ' is not a regular file: ' + current + '.');
  }
}

/** Verify runtime filesystem access using the exact systemd user and primary group. */
export function verifySystemServiceAccess({
  installRoot, launcher, packageJson, dependencies, environmentFile, dataDirectory,
  serviceUser, serviceGroup, dryRun = false, fsApi = fs, runAsService = runServiceProbe,
} = {}) {
  const paths = {
    installRoot: absolute(installRoot, 'Installation root'),
    launcher: absolute(launcher, 'Runtime launcher'),
    packageJson: absolute(packageJson, 'Application package manifest'),
    dependencies: absolute(dependencies, 'Dependency directory'),
    environmentFile: absolute(environmentFile, 'Runtime environment file'),
    dataDirectory: absolute(dataDirectory, 'Persistent data directory'),
  };
  if (!serviceUser || !serviceGroup || serviceUser === 'root' || serviceGroup === 'root') {
    throw new Error('A dedicated non-root service user and group are required for access preflight.');
  }
  if (!dryRun) {
    inspect(fsApi, paths.installRoot, 'Installation root', 'directory');
    inspect(fsApi, paths.launcher, 'Runtime launcher', 'file');
    inspect(fsApi, paths.packageJson, 'Application package manifest', 'file');
    inspect(fsApi, paths.dependencies, 'Dependency directory', 'directory');
    inspect(fsApi, paths.environmentFile, 'Runtime environment file', 'file');
    inspect(fsApi, paths.dataDirectory, 'Persistent data directory', 'directory');
  }

  const report = Object.freeze({
    serviceUser, serviceGroup, ...paths,
    checks: [
      'traverse installation and parent directories',
      'read and execute runtime launcher',
      'read package manifest and traverse dependencies',
      'read runtime environment file',
      'write, create and remove files in persistent data directory',
    ],
    verified: !dryRun,
  });
  if (dryRun) return report;
  const result = runAsService({ serviceUser, serviceGroup, paths });
  if (!result || result.status !== 0) {
    throw new Error('Configured service identity ' + serviceUser + ':' + serviceGroup
      + ' cannot access one or more required runtime paths. Verify traversal/read/execute access to the installation, launcher, package manifest, dependencies and environment file, and write access to '
      + paths.dataDirectory + '. No systemd unit was installed or activated.');
  }
  return report;
}

function runServiceProbe({ serviceUser, serviceGroup, paths }) {
  if (process.platform !== 'linux') throw new Error('System-wide service access verification requires Linux.');
  const probe = [
    'const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");',
    'const p=JSON.parse(process.argv[1]);const dirs=new Set();',
    'for(const target of Object.values(p)){let d=path.dirname(target);while(true){dirs.add(d);const parent=path.dirname(d);if(parent===d)break;d=parent;}}',
    'for(const d of dirs)fs.accessSync(d,fs.constants.X_OK);',
    'fs.accessSync(p.installRoot,fs.constants.R_OK|fs.constants.X_OK);',
    'fs.accessSync(p.launcher,fs.constants.R_OK|fs.constants.X_OK);',
    'fs.accessSync(p.packageJson,fs.constants.R_OK);',
    'fs.accessSync(p.dependencies,fs.constants.R_OK|fs.constants.X_OK);',
    'fs.accessSync(p.environmentFile,fs.constants.R_OK);',
    'fs.accessSync(p.dataDirectory,fs.constants.R_OK|fs.constants.W_OK|fs.constants.X_OK);',
    'const file=path.join(p.dataDirectory,".entry-service-access-"+process.pid+"-"+crypto.randomBytes(8).toString("hex"));',
    'const fd=fs.openSync(file,"wx",0o600);fs.closeSync(fd);fs.unlinkSync(file);',
  ].join('');
  const command = [process.execPath, '-e', probe, JSON.stringify(paths)];
  const runuser = spawnSync('runuser', ['--version'], { encoding: 'utf8' });
  if (runuser.status === 0) {
    return spawnSync('runuser', ['-u', serviceUser, '-g', serviceGroup, '--', ...command], { encoding: 'utf8' });
  }
  const sudo = spawnSync('sudo', ['-n', 'true'], { encoding: 'utf8' });
  if (sudo.status !== 0) throw new Error('Cannot verify service-user access: neither runuser nor non-interactive sudo is available.');
  return spawnSync('sudo', ['-n', '-u', serviceUser, '-g', serviceGroup, '--', ...command], { encoding: 'utf8' });
}

function parseArgs(argv) {
  const names = ['install-root','launcher','package-json','dependencies','environment-file','data-directory','service-user','service-group'];
  const values = {}; let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--dry-run') { if (dryRun) throw new Error('Duplicate --dry-run.'); dryRun = true; continue; }
    if (!key.startsWith('--') || !names.includes(key.slice(2)) || !argv[i + 1] || Object.hasOwn(values, key)) {
      throw new Error('Invalid or duplicate option. Required options: ' + names.map((name) => '--' + name).join(' ') + '.');
    }
    values[key.slice(2)] = argv[++i];
  }
  if (Object.keys(values).length !== names.length) throw new Error('Required options: ' + names.map((name) => '--' + name).join(' ') + '.');
  return {
    installRoot: values['install-root'], launcher: values.launcher, packageJson: values['package-json'],
    dependencies: values.dependencies, environmentFile: values['environment-file'],
    dataDirectory: values['data-directory'], serviceUser: values['service-user'],
    serviceGroup: values['service-group'], dryRun,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = verifySystemServiceAccess(parseArgs(process.argv.slice(2)));
    process.stdout.write((result.verified ? 'Verified' : 'Dry-run; not verified') + ' system-wide service access for '
      + result.serviceUser + ':' + result.serviceGroup + '\\n'
      + '  installation: ' + result.installRoot + '\\n'
      + '  launcher: ' + result.launcher + '\\n'
      + '  dependencies: ' + result.dependencies + '\\n'
      + '  environment: ' + result.environmentFile + '\\n'
      + '  writable data: ' + result.dataDirectory + '\\n');
  } catch (error) {
    process.stderr.write('Error: ' + error.message + '\\n');
    process.exit(1);
  }
}
