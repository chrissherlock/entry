#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function pathComponents(directory) {
  const resolved = path.resolve(directory);
  const parsed = path.parse(resolved);
  const parts = resolved.slice(parsed.root.length).split(path.sep).filter(Boolean);
  const result = [parsed.root];
  let current = parsed.root;
  for (const part of parts) {
    current = path.join(current, part);
    result.push(current);
  }
  return result;
}

export function validateSystemInstallPath({
  installDir,
  serviceUser,
  serviceGroup,
  lstatSync = fs.lstatSync,
  canTraverse = (user, group, directory) => {
    execFileSync('runuser', ['-u', user, '-g', group, '--', 'test', '-x', directory], { stdio: 'ignore' });
  },
}) {
  if (!installDir || !path.isAbsolute(installDir)) {
    throw new Error('Installation directory must be an absolute path.');
  }
  if (!serviceUser || !serviceGroup || serviceUser === 'root' || serviceGroup === 'root') {
    throw new Error('A dedicated non-root service user and group are required.');
  }

  const target = path.resolve(installDir);
  const parent = path.dirname(target);
  const existing = pathComponents(parent);
  try {
    const parentStat = lstatSync(parent);
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
      throw new Error(`Installation path contains a symlink or non-directory component: ${parent}`);
    }
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`Installation parent does not exist: ${parent}. Create and secure the parent directory before installing.`);
    }
    throw error;
  }

  let targetExists = false;
  try {
    lstatSync(target);
    targetExists = true;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (targetExists) existing.push(target);

  for (const directory of existing) {
    let stat;
    try {
      stat = lstatSync(directory);
    } catch (error) {
      throw new Error(`Cannot inspect installation path component ${directory}: ${error.message}`);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`Installation path contains a symlink or non-directory component: ${directory}`);
    }
    if (stat.uid !== 0 || (stat.mode & 0o022) !== 0) {
      throw new Error(`Installation path ancestor must be root-owned and not group/other-writable: ${directory}`);
    }
    try {
      canTraverse(serviceUser, serviceGroup, directory);
    } catch {
      throw new Error(`Configured service user '${serviceUser}' cannot traverse installation path ancestor: ${directory}. Choose a root-owned path accessible to the service account; the installer will not change ancestor permissions.`);
    }
  }

  return { installDir: target, checkedDirectories: existing };
}

function parseArgs(argv) {
  const values = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!['--install-dir', '--service-user', '--service-group'].includes(key) || !value) {
      throw new Error('Usage: validate-system-install-path.mjs --install-dir <absolute-path> --service-user <user> --service-group <group>');
    }
    values[key] = value;
  }
  return values;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const result = validateSystemInstallPath({
      installDir: args['--install-dir'],
      serviceUser: args['--service-user'],
      serviceGroup: args['--service-group'],
    });
    process.stdout.write(`Validated system-wide installation path: ${result.installDir}\\n`);
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  }
}
