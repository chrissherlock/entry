#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const APPROVED_STICKY_ANCESTORS = new Set(['/private/tmp', '/private/var/tmp']);
const DIRECTORY_WRITE_PERMISSIONS = new Set([
  'write', 'append', 'delete', 'delete_child', 'add_file', 'add_subdirectory',
  'writeattr', 'writeextattr', 'writesecurity', 'chown',
]);
const FILE_WRITE_PERMISSIONS = new Set([
  'write', 'append', 'delete', 'writeattr', 'writeextattr', 'writesecurity', 'chown',
]);
const KNOWN_PERMISSIONS = new Set([
  'list', 'search', 'read', 'write', 'append', 'execute', 'delete',
  'readattr', 'writeattr', 'readextattr', 'writeextattr', 'readsecurity',
  'writesecurity', 'chown', 'add_file', 'add_subdirectory', 'delete_child',
  'file_inherit', 'directory_inherit', 'limit_inherit', 'only_inherit',
]);

function run(runner, command, args) {
  const result = runner(command, args, { encoding: 'utf8' });
  if (result.error || result.status !== 0 || typeof result.stdout !== 'string') {
    throw new Error('Cannot inspect macOS path security with ' + command + ' for ' + args.at(-1)
      + (result.stderr ? ': ' + String(result.stderr).trim() : result.error ? ': ' + result.error.message : '.'));
  }
  return result.stdout;
}

function principalIsTrusted(principal, { uid, username, runner }) {
  if (principal === 'owner') return true;
  if (principal === 'everyone') return false;
  const userMatch = /^user:(.+)$/.exec(principal);
  if (userMatch) {
    const name = userMatch[1];
    if (name === username || name === 'root') return true;
    if (/^\d+$/.test(name)) return Number(name) === uid || Number(name) === 0;
    const result = runner('id', ['-u', name], { encoding: 'utf8' });
    if (result.status !== 0) return false;
    const resolvedUid = Number(String(result.stdout).trim());
    return Number.isSafeInteger(resolvedUid) && (resolvedUid === uid || resolvedUid === 0);
  }
  const groupMatch = /^group:(.+)$/.exec(principal);
  if (groupMatch) {
    // These are privileged macOS groups. Other group ACEs are treated as
    // potentially shared with untrusted local accounts and fail closed.
    return ['admin', 'wheel'].includes(groupMatch[1]);
  }
  return false;
}

function inspectAcl(target, { runner, uid, username, stickyAncestor, objectType }) {
  const output = run(runner, 'ls', ['-lde', target]);
  const lines = output.split('\n');
  const header = lines.shift() || '';
  if (!/^[bcdlps-][rwxStTs-]{9}[+@]*\s/.test(header)) {
    throw new Error('Unrecognised ls -lde output while inspecting ACLs: ' + target);
  }
  const aclPresent = /^[bcdlps-][rwxStTs-]{9}[^\s]*\+/.test(header);
  const entries = lines.filter(line => line.trim().length > 0);
  if (!aclPresent && entries.length === 0) return;
  if (aclPresent && entries.length === 0) {
    throw new Error('macOS reports an ACL but did not provide parseable ACL entries for ' + target + '.');
  }

  let parsedEntries = 0;
  for (const line of entries) {
    const entry = /^\s*\d+:\s+(.+?)\s+(?:inherited\s+)?(allow|deny)\s+(.+?)\s*$/.exec(line);
    if (!entry) {
      if (/^\s*(owner|group):\s+.+$/.test(line)) continue;
      throw new Error('Unrecognised macOS ACL entry for ' + target + ': ' + line.trim());
    }
    parsedEntries += 1;
    const [, principal, disposition, permissionText] = entry;
    const permissions = permissionText.split(',').map(value => value.trim()).filter(Boolean);
    if (permissions.length === 0 || permissions.some(value => !KNOWN_PERMISSIONS.has(value))) {
      throw new Error('Incomplete or unknown macOS ACL permissions for ' + target + ': ' + line.trim());
    }
    if (disposition !== 'allow') continue;
    const policy = objectType === 'directory' ? DIRECTORY_WRITE_PERMISSIONS : FILE_WRITE_PERMISSIONS;
    const dangerous = permissions.filter(value => policy.has(value));
    if (dangerous.length === 0 || principalIsTrusted(principal, { uid, username, runner })) continue;

    const stickySafeAdd = objectType === 'directory' && stickyAncestor
      && dangerous.every(value => value === 'add_file' || value === 'add_subdirectory');
    if (!stickySafeAdd) {
      throw new Error('macOS ACL grants an untrusted principal (' + principal + ') '
        + (objectType === 'directory' ? 'directory-mutation' : 'file-modification')
        + ' rights (' + dangerous.join(', ') + ') on ' + target
        + '. Remove or narrow that ACL explicitly; Entry will not change it.');
    }
  }
  if (aclPresent && parsedEntries === 0) {
    throw new Error('macOS reports an ACL but no access-control entries were parsed for ' + target + '.');
  }
}

/**
 * Inspect one already-lstat'ed macOS filesystem object. Directory and regular
 * file ACL permissions are deliberately distinct; callers must verify the
 * parent directory separately because it governs replacement and unlink rights.
 */
export function inspectMacOSDataPathObject({
  target, stat, objectType, uid, username, runner = spawnSync,
  groupNameForGid, stickyAncestor = false,
} = {}) {
  if (typeof target !== 'string' || !stat || !['directory', 'file'].includes(objectType)
    || !Number.isSafeInteger(uid) || uid < 0 || typeof username !== 'string' || !username) {
    throw new Error('A path, filesystem stat, object type and macOS trust context are required.');
  }
  const isDirectory = typeof stat.isDirectory === 'function' && stat.isDirectory();
  const isFile = typeof stat.isFile === 'function' && stat.isFile();
  if (stat.isSymbolicLink?.() || (objectType === 'directory' && !isDirectory)
    || (objectType === 'file' && !isFile)) {
    const reason = objectType === 'directory'
      ? 'DATA_DIR contains a symlink or non-directory component: '
      : 'Catalog path contains a symlink or non-regular object: ';
    throw new Error(reason + target);
  }
  if (stat.uid !== 0 && stat.uid !== uid) {
    throw new Error('DATA_DIR component is owned by an untrusted UID: ' + target);
  }
  if (stickyAncestor && (objectType !== 'directory' || stat.uid !== 0
    || (stat.mode & 0o1000) === 0 || !APPROVED_STICKY_ANCESTORS.has(target))) {
    throw new Error('Sticky shared-ancestor exception is not valid for this filesystem object: ' + target);
  }
  if ((stat.mode & 0o002) !== 0 && !stickyAncestor) {
    throw new Error('DATA_DIR component is writable by everyone: ' + target);
  }
  if ((stat.mode & 0o020) !== 0 && !stickyAncestor) {
    let groupName = groupNameForGid?.(stat.gid);
    if (!groupName) {
      const output = run(runner, 'dscacheutil', ['-q', 'group', '-a', 'gid', String(stat.gid)]);
      groupName = /^name:\s*(.+)$/m.exec(output)?.[1]?.trim();
    }
    if (!['admin', 'wheel'].includes(groupName)) {
      throw new Error('DATA_DIR component is group-writable by a potentially shared group ('
        + (groupName || 'unresolved GID ' + stat.gid) + '): ' + target);
    }
  }
  inspectAcl(target, { runner, uid, username, stickyAncestor, objectType });
  return Object.freeze({ verified: true, target, objectType, uid: stat.uid, gid: stat.gid, mode: stat.mode });
}


const MACOS_ACL_BATCH_SIZE = 1024;
const MACOS_ACL_BATCH_ARGUMENT_BYTES = 128 * 1024;
const MACOS_LS_OBJECT_HEADER = /^[bcdlps-][rwxStTs-]{9}[+@]*\s/;

function createMacOSPathSuffixMatcher(targets) {
  const root = new Map();
  for (const target of targets) {
    let node = root;
    for (let index = target.length - 1; index >= 0; index -= 1) {
      const character = target[index];
      if (!node.has(character)) node.set(character, new Map());
      node = node.get(character);
    }
    node.target = target;
  }
  return (line) => {
    let node = root;
    let match = null;
    for (let index = line.length - 1; index >= 0; index -= 1) {
      node = node.get(line[index]);
      if (!node) break;
      if (node.target && (index === 0 || /\\s/.test(line[index - 1]))) {
        match = node.target;
      }
    }
    return match;
  };
}

function parseMacOSAclBatch(stdout, targets) {
  const matchTarget = createMacOSPathSuffixMatcher(targets);
  const blocks = new Map();
  let currentTarget = null;
  let currentLines = [];
  const finish = () => {
    if (currentTarget === null) return;
    if (blocks.has(currentTarget)) {
      throw new Error('macOS ACL batch returned duplicate object headers for: ' + currentTarget);
    }
    blocks.set(currentTarget, currentLines.join('\n'));
  };

  for (const line of stdout.split(/\r?\n/)) {
    if (MACOS_LS_OBJECT_HEADER.test(line)) {
      finish();
      currentTarget = matchTarget(line);
      if (!currentTarget) {
        throw new Error('macOS ls -lde batch returned an unrecognised object path: ' + line);
      }
      currentLines = [line];
    } else if (currentTarget !== null) {
      currentLines.push(line);
    } else if (line.trim()) {
      throw new Error('macOS ls -lde batch output is missing its object header.');
    }
  }
  finish();

  if (blocks.size !== targets.length) {
    throw new Error('macOS ls -lde batch output did not contain exactly one result for every requested path.');
  }
  for (const target of targets) {
    if (!blocks.has(target)) {
      throw new Error('macOS ls -lde batch output omitted a requested path: ' + target);
    }
  }
  return blocks;
}

/**
 * Inspect a bounded group of already-lstat'ed objects with one ls -lde process.
 * Each stat/ACL block is matched to the exact absolute path. Missing, duplicate,
 * ambiguous or malformed blocks fail closed. Non-ls lookups (for example
 * dscacheutil group resolution) still use the real runner.
 */
export function inspectMacOSDataPathObjects({
  objects, uid, username, runner = spawnSync, groupNameForGid,
} = {}) {
  if (!Array.isArray(objects) || objects.length === 0
    || !Number.isSafeInteger(uid) || uid < 0 || typeof username !== 'string' || !username) {
    throw new Error('A non-empty macOS object batch and trust context are required.');
  }
  const seen = new Set();
  for (const object of objects) {
    const { target, stat, objectType } = object || {};
    if (typeof target !== 'string' || !path.isAbsolute(target) || /[\r\n\0]/.test(target)
      || !stat || !['directory', 'file'].includes(objectType)) {
      throw new Error('A macOS ACL batch contains an invalid target object.');
    }
    if (seen.has(target)) throw new Error('A macOS ACL batch contains a duplicate target path: ' + target);
    seen.add(target);
    const isDirectory = typeof stat.isDirectory === 'function' && stat.isDirectory();
    const isFile = typeof stat.isFile === 'function' && stat.isFile();
    if (stat.isSymbolicLink?.() || (objectType === 'directory' && !isDirectory)
      || (objectType === 'file' && !isFile)) {
      throw new Error('macOS ACL batch contains a symlink or unsupported object: ' + target);
    }
  }

  const results = [];
  let batch = [];
  let argumentBytes = 0;
  const inspectBatch = (items) => {
    const targets = items.map((item) => item.target);
    const output = runner('ls', ['-lde', ...targets], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
    if (output.error || output.status !== 0 || typeof output.stdout !== 'string') {
      throw new Error('Cannot inspect macOS path security with ls -lde for a batch containing: '
        + targets[0] + (targets.length > 1 ? ' and ' + (targets.length - 1) + ' other path(s).' : '.'));
    }
    const blocks = parseMacOSAclBatch(output.stdout, targets);
    for (const item of items) {
      const cachedRunner = (command, args, options) => command === 'ls'
        ? { status: 0, stdout: blocks.get(item.target) }
        : runner(command, args, options);
      results.push(inspectMacOSDataPathObject({
        ...item,
        uid,
        username,
        runner: cachedRunner,
        groupNameForGid,
      }));
    }
  };

  for (const object of objects) {
    const bytes = Buffer.byteLength(object.target) + 1;
    if (bytes > MACOS_ACL_BATCH_ARGUMENT_BYTES) {
      throw new Error('macOS ACL batch path exceeds the safe argument budget: ' + object.target);
    }
    if (batch.length > 0 && (batch.length >= MACOS_ACL_BATCH_SIZE
      || argumentBytes + bytes > MACOS_ACL_BATCH_ARGUMENT_BYTES)) {
      inspectBatch(batch);
      batch = [];
      argumentBytes = 0;
    }
    batch.push(object);
    argumentBytes += bytes;
  }
  if (batch.length > 0) inspectBatch(batch);
  return Object.freeze(results);
}

/**
 * Verify the macOS user-mode cross-UID trust boundary. Every existing component
 * must be root- or current-user-owned, and must not grant untrusted users/groups
 * directory mutation rights through POSIX mode bits or macOS ACLs.
 *
 * This does not protect against another process running as the same UID or a
 * privileged actor. It never changes ownership, modes, ACLs, or directory contents.
 */
export function verifyMacOSDataPathTrust({
  target,
  allowMissingTarget = false,
  fsApi = fs,
  runner = spawnSync,
  platform = process.platform,
  uid = typeof process.getuid === 'function' ? process.getuid() : null,
  username = os.userInfo().username,
  groupNameForGid,
} = {}) {
  if (platform !== 'darwin') throw new Error('macOS user-mode data-path trust verification is only available on Darwin.');
  if (!Number.isSafeInteger(uid) || uid < 0) throw new Error('Cannot determine the current macOS user UID.');
  if (typeof target !== 'string' || !path.isAbsolute(target) || /[\r\n\0]/.test(target)) {
    throw new Error('DATA_DIR must be an absolute path without control characters.');
  }
  const absolute = path.resolve(target);
  if (absolute === path.parse(absolute).root) throw new Error('DATA_DIR must not be a filesystem root.');

  let targetExists = true;
  try {
    const canonical = fsApi.realpathSync(absolute);
    if (canonical !== absolute) {
      throw new Error('DATA_DIR is not canonical; symlinked path components are not permitted: ' + absolute);
    }
  } catch (error) {
    if (error.code !== 'ENOENT' || !allowMissingTarget) throw error;
    targetExists = false;
    const parent = path.dirname(absolute);
    const canonicalParent = fsApi.realpathSync(parent);
    if (canonicalParent !== parent) {
      throw new Error('DATA_DIR parent is not canonical; symlinked path components are not permitted: ' + parent);
    }
  }

  const inspectedPath = targetExists ? absolute : path.dirname(absolute);
  const components = ['/'];
  let current = '/';
  for (const part of inspectedPath.slice(1).split('/').filter(Boolean)) {
    current = path.join(current, part);
    components.push(current);
  }

  for (let index = 0; index < components.length; index += 1) {
    const component = components[index];
    const stat = fsApi.lstatSync(component);
    const isTarget = index === components.length - 1;
    const stickyAncestor = !isTarget && stat.uid === 0
      && (stat.mode & 0o1000) !== 0 && APPROVED_STICKY_ANCESTORS.has(component);
    if (!isTarget && stat.uid === 0 && (stat.mode & 0o1000) !== 0 && !stickyAncestor) {
      throw new Error('Unrecognised sticky shared ancestor in DATA_DIR: ' + component);
    }
    inspectMacOSDataPathObject({
      target: component,
      stat,
      objectType: 'directory',
      uid,
      username,
      runner,
      groupNameForGid,
      stickyAncestor,
    });
    if (!isTarget) {
      fsApi.accessSync(component, fs.constants.X_OK);
    } else {
      fsApi.accessSync(component, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
    }
  }

  if (!targetExists) {
    const parent = components.at(-1);
    const parentStat = fsApi.lstatSync(parent);
    if (parentStat.uid !== uid || (parentStat.mode & 0o1000) !== 0) {
      throw new Error('A missing DATA_DIR leaf is permitted only beneath a private, user-owned, non-sticky parent: ' + parent);
    }
    fsApi.accessSync(parent, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
  }

  return Object.freeze({ directory: absolute, uid, components: components.length, targetExists });
}

function parseArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const option = args[index];
    if (option === '--allow-missing-target') {
      if (Object.hasOwn(options, 'allowMissingTarget')) throw new Error('Duplicate option: ' + option);
      options.allowMissingTarget = true;
      continue;
    }
    if (option !== '--data-dir' || !args[index + 1] || args[index + 1].startsWith('--')) {
      throw new Error('Usage: node verify-macos-data-path-trust.mjs --data-dir <absolute-path> [--allow-missing-target]');
    }
    if (Object.hasOwn(options, 'target')) throw new Error('Duplicate option: ' + option);
    options.target = args[++index];
  }
  if (!options.target) throw new Error('Usage: node verify-macos-data-path-trust.mjs --data-dir <absolute-path> [--allow-missing-target]');
  return options;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const result = verifyMacOSDataPathTrust(options);
    process.stdout.write('Verified macOS user-mode DATA_DIR trust: ' + result.directory
      + ' (uid ' + result.uid + '; target ' + (result.targetExists ? 'exists' : 'default leaf absent; parent verified')
      + '; no persistent filesystem changes made).\n');
  } catch (error) {
    process.stderr.write('Error: ' + error.message + '\n');
    process.exit(1);
  }
}
