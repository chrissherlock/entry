#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

export function validateSystemInstall(rootPath, expectedUid = 0) {
  if (!Number.isInteger(expectedUid) || expectedUid < 0) {
    throw new TypeError('expectedUid must be a non-negative integer');
  }

  const root = path.resolve(rootPath);
  const rootStat = fs.lstatSync(root);
  if (rootStat.isSymbolicLink()) {
    throw new Error('install root must not be a symbolic link');
  }
  if (!rootStat.isDirectory()) {
    throw new Error('install root must be a directory');
  }

  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop();
    const stat = fs.lstatSync(current);
    const relative = path.relative(root, current) || '.';

    if (stat.isSymbolicLink()) {
      throw new Error(`symbolic link is not permitted in system install: ${relative}`);
    }
    if (stat.uid !== expectedUid) {
      throw new Error(`system install path is not owned by uid ${expectedUid}: ${relative}`);
    }
    if ((stat.mode & 0o022) !== 0) {
      throw new Error(`system install path is group- or other-writable: ${relative}`);
    }

    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(current)) {
        pending.push(path.join(current, entry));
      }
    } else if (!stat.isFile()) {
      throw new Error(`unsupported filesystem entry in system install: ${relative}`);
    }
  }

  return { root, expectedUid };
}

function main() {
  const args = process.argv.slice(2);
  if (args.length !== 1 || !args[0]) {
    process.stderr.write('Usage: validate-system-install.mjs <install-directory>\n');
    process.exitCode = 2;
    return;
  }

  try {
    validateSystemInstall(args[0], 0);
    process.stdout.write('System-wide install ownership and write permissions are safe.\n');
  } catch (error) {
    process.stderr.write(`REFUSED: ${error.message}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main();
}
