import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const APPROVED_STICKY_SHARED_ANCESTORS = new Set(['/tmp', '/var/tmp', '/dev/shm']);

/**
 * Inspect one already-lstat'ed Linux filesystem object against the Catalog
 * cross-UID trust policy. The caller supplies the per-invocation identity
 * context so recursive audits do not repeat NSS/account enumeration.
 */
export function inspectLinuxDataPathObject({
  target, stat, objectType, serviceUid, serviceGid, assertTrustedGroup,
  runner = spawnSync, approvedStickyAncestor = false,
} = {}) {
  if (typeof target !== 'string' || !stat || !['directory', 'file'].includes(objectType)
    || !Number.isSafeInteger(serviceUid) || !Number.isSafeInteger(serviceGid)
    || typeof assertTrustedGroup !== 'function') {
    throw new Error('A path, filesystem stat, object type and Linux trust context are required.');
  }
  const isDirectory = typeof stat.isDirectory === 'function' && stat.isDirectory();
  const isFile = typeof stat.isFile === 'function' && stat.isFile();
  if (stat.isSymbolicLink?.() || (objectType === 'directory' && !isDirectory)
    || (objectType === 'file' && !isFile)) {
    const reason = objectType === 'directory'
      ? 'Data path contains a symlink or non-directory component: '
      : 'Catalog path contains a symlink or non-regular object: ';
    throw new Error(reason + target);
  }
  if (stat.uid !== 0 && stat.uid !== serviceUid) {
    throw new Error('Data path object is owned by an untrusted UID: ' + target);
  }
  if (approvedStickyAncestor && (objectType !== 'directory' || stat.uid !== 0
    || (stat.mode & 0o1000) === 0 || !APPROVED_STICKY_SHARED_ANCESTORS.has(target))) {
    throw new Error('Sticky shared-ancestor exception is not valid for this filesystem object: ' + target);
  }
  const otherWrite = (stat.mode & 0o002) !== 0;
  const groupWrite = (stat.mode & 0o020) !== 0;
  if (otherWrite && !approvedStickyAncestor) {
    throw new Error('Data path object is writable by everyone: ' + target);
  }
  if (groupWrite && !approvedStickyAncestor) assertTrustedGroup(stat.gid, target);
  if (approvedStickyAncestor && (stat.mode & 0o001) === 0) {
    throw new Error('Sticky shared ancestor lacks world traversal permission: ' + target);
  }

  const acl = runner('getfacl', ['-c', '-p', '-n', '-E', '--', target], { encoding: 'utf8' });
  if (acl.error || acl.status !== 0 || typeof acl.stdout !== 'string') {
    throw new Error('Linux ACL inspection is required; install the getfacl utility and ensure it can inspect ' + target + '.');
  }
  const entries = new Map();
  for (const line of acl.stdout.split('\n')) {
    const entry = line.trim();
    if (!entry || entry.startsWith('#')) continue;
    const match = /^(default:)?(user|group|mask|other):([^:]*):([r-][w-][x-])$/.exec(entry);
    if (!match) throw new Error('Unrecognised ACL entry for ' + target + ': ' + entry);
    const [, defaultPrefix = '', kind, qualifier, permissions] = match;
    if (objectType === 'file' && defaultPrefix) {
      throw new Error('Regular file unexpectedly has a default ACL entry: ' + target);
    }
    if ((kind === 'mask' || kind === 'other') && qualifier !== '') {
      throw new Error('Malformed ACL entry for ' + target + ': ' + entry);
    }
    if ((kind === 'user' || kind === 'group') && qualifier !== '' && !/^\d+$/.test(qualifier)) {
      throw new Error('Non-numeric ACL identity for ' + target + ': ' + entry);
    }
    const key = defaultPrefix + kind + ':' + qualifier;
    if (entries.has(key)) throw new Error('Duplicate ACL entry for ' + target + ': ' + entry);
    entries.set(key, permissions);
  }
  for (const required of ['user:', 'group:', 'other:']) {
    if (!entries.has(required)) throw new Error('Incomplete ACL output for ' + target + ': missing ' + required);
  }
  const defaultEntries = [...entries.keys()].filter((key) => key.startsWith('default:'));
  if (defaultEntries.length) {
    if (objectType !== 'directory') throw new Error('Default ACL entries are valid only on directories: ' + target);
    for (const required of ['default:user:', 'default:group:', 'default:other:']) {
      if (!entries.has(required)) throw new Error('Incomplete default ACL for ' + target + ': missing ' + required);
    }
  }
  const hasNamedAccess = [...entries.keys()].some((key) => /^(user|group):[^:]+$/.test(key));
  const hasNamedDefault = [...entries.keys()].some((key) => /^default:(user|group):[^:]+$/.test(key));
  if ((hasNamedAccess && !entries.has('mask:')) || (hasNamedDefault && !entries.has('default:mask:'))) {
    throw new Error('Incomplete ACL mask for ' + target + '.');
  }

  for (const [key, permissions] of entries) {
    const isDefault = key.startsWith('default:');
    const normalized = isDefault ? key.slice('default:'.length) : key;
    const [, kind, qualifier] = /^(user|group|mask|other):(.*)$/.exec(normalized);
    if (!permissions.includes('w')) continue;
    if (kind === 'other') {
      if (isDefault || !approvedStickyAncestor) {
        throw new Error((isDefault ? 'Default ACL' : 'Access ACL') + ' grants write access to everyone on ' + target + '.');
      }
    } else if (kind === 'user' && qualifier) {
      const uid = Number(qualifier);
      if (uid !== serviceUid && uid !== 0) {
        throw new Error('ACL grants write access to an untrusted user on ' + target + '.');
      }
    } else if (kind === 'group' && qualifier) {
      assertTrustedGroup(Number(qualifier), target);
    } else if (kind === 'group' && !qualifier) {
      if (!approvedStickyAncestor) assertTrustedGroup(stat.gid, target);
    }
  }
  return Object.freeze({ verified: true, target, objectType, uid: stat.uid, gid: stat.gid, mode: stat.mode });
}


const LINUX_ACL_BATCH_SIZE = 32;
const LINUX_ACL_BATCH_ARGUMENT_BYTES = 24 * 1024;

function parseLinuxAclBatch(stdout, targets) {
  const blocks = new Map();
  let currentTarget = null;
  let currentLines = [];
  const finish = () => {
    if (currentTarget === null) return;
    if (blocks.has(currentTarget)) {
      throw new Error('Linux ACL batch returned duplicate file headers for: ' + currentTarget);
    }
    blocks.set(currentTarget, currentLines.join('\\n'));
  };

  for (const line of stdout.split(/\\r?\\n/)) {
    const header = /^# file: (.*)$/.exec(line);
    if (header) {
      finish();
      currentTarget = header[1];
      currentLines = [];
    } else if (currentTarget !== null) {
      currentLines.push(line);
    } else if (line.trim()) {
      throw new Error('Linux ACL batch output is missing its file header.');
    }
  }
  finish();

  if (blocks.size !== targets.length) {
    throw new Error('Linux ACL batch output did not contain exactly one result for every requested path.');
  }
  for (const target of targets) {
    if (!blocks.has(target)) {
      throw new Error('Linux ACL batch output omitted a requested path: ' + target);
    }
  }
  return blocks;
}

/**
 * Inspect a bounded group of already-lstat'ed sibling objects with one getfacl
 * process. File headers bind each ACL block to its exact requested path; missing,
 * duplicate, malformed or extra blocks fail closed. The ordinary single-object
 * inspector remains available for root/ancestor checks.
 */
export function inspectLinuxDataPathObjects({
  objects, serviceUid, serviceGid, assertTrustedGroup,
  runner = spawnSync,
} = {}) {
  if (!Array.isArray(objects) || objects.length === 0
    || !Number.isSafeInteger(serviceUid) || !Number.isSafeInteger(serviceGid)
    || typeof assertTrustedGroup !== 'function') {
    throw new Error('A non-empty Linux object batch and trust context are required.');
  }
  const seen = new Set();
  for (const object of objects) {
    const { target, stat, objectType } = object || {};
    if (typeof target !== 'string' || !target.startsWith('/') || /[\\r\\n\\0]/.test(target)
      || !stat || !['directory', 'file'].includes(objectType)) {
      throw new Error('A Linux ACL batch contains an invalid target object.');
    }
    if (seen.has(target)) throw new Error('A Linux ACL batch contains a duplicate target path: ' + target);
    seen.add(target);
    const isDirectory = typeof stat.isDirectory === 'function' && stat.isDirectory();
    const isFile = typeof stat.isFile === 'function' && stat.isFile();
    if (stat.isSymbolicLink?.() || (objectType === 'directory' && !isDirectory)
      || (objectType === 'file' && !isFile)) {
      throw new Error('Linux ACL batch contains a symlink or unsupported object: ' + target);
    }
  }

  const results = [];
  let batch = [];
  let argumentBytes = 0;
  const inspectBatch = (items) => {
    const targets = items.map((item) => item.target);
    const acl = runner('getfacl', ['-p', '-n', '-E', '--', ...targets], {
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
    });
    if (acl.error || acl.status !== 0 || typeof acl.stdout !== 'string') {
      throw new Error('Linux ACL inspection is required; getfacl failed for a batch containing: '
        + targets[0] + (targets.length > 1 ? ' and ' + (targets.length - 1) + ' other path(s).' : '.'));
    }
    const blocks = parseLinuxAclBatch(acl.stdout, targets);
    for (const item of items) {
      const cachedRunner = () => ({ status: 0, stdout: blocks.get(item.target) });
      results.push(inspectLinuxDataPathObject({
        ...item,
        serviceUid,
        serviceGid,
        assertTrustedGroup,
        runner: cachedRunner,
      }));
    }
  };

  for (const object of objects) {
    const bytes = Buffer.byteLength(object.target) + 1;
    if (bytes > LINUX_ACL_BATCH_ARGUMENT_BYTES) {
      throw new Error('Linux ACL batch path exceeds the safe argument budget: ' + object.target);
    }
    if (batch.length > 0 && (batch.length >= LINUX_ACL_BATCH_SIZE
      || argumentBytes + bytes > LINUX_ACL_BATCH_ARGUMENT_BYTES)) {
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
 * Fail-closed Linux path trust check. Root and the configured service/operator
 * UID are trusted. The caller must supply an existing canonical absolute path.
 */
/**
 * Build the Linux identity/group trust context once per audit invocation.
 * The returned inspector can then be reused for every descendant without
 * repeating passwd, supplementary-group and NSS enumeration.
 */
export function createLinuxDataPathTrustContext({
  serviceUser, serviceGroup, fsApi = fs, runner = spawnSync, platform = process.platform,
} = {}) {
  if (platform !== 'linux') throw new Error('Linux data-path trust verification is only available on Linux.');
  if (!serviceUser || !serviceGroup) {
    throw new Error('A configured service user and service group are required.');
  }
  const uidResult = runner('id', ['-u', serviceUser], { encoding: 'utf8' });
  const gidResult = runner('getent', ['group', serviceGroup], { encoding: 'utf8' });
  if (uidResult.status !== 0 || gidResult.status !== 0) throw new Error('Cannot resolve the configured service UID and GID.');
  const serviceUid = Number(String(uidResult.stdout).trim());
  const groupOutput = String(gidResult.stdout).trim();
  const groupFields = groupOutput.split(':');
  const serviceGid = Number(groupFields[2]);
  if (groupFields[0] !== serviceGroup || groupFields.length < 4
    || !Number.isSafeInteger(serviceUid) || serviceUid <= 0 || !Number.isSafeInteger(serviceGid) || serviceGid <= 0) {
    throw new Error('Configured service UID/GID is invalid.');
  }

  const passwd = runner('getent', ['passwd'], { encoding: 'utf8' });
  if (passwd.status !== 0 || typeof passwd.stdout !== 'string') {
    throw new Error('Cannot enumerate local accounts; refusing to trust writable groups.');
  }
  const accounts = passwd.stdout.split('\n').filter(Boolean).map((line) => {
    const fields = line.split(':');
    if (fields.length < 4 || !fields[0] || !/^\d+$/.test(fields[2]) || !/^\d+$/.test(fields[3])) {
      throw new Error('Account database returned an incomplete passwd entry; refusing writable path.');
    }
    const uid = Number(fields[2]);
    const gid = Number(fields[3]);
    if (!Number.isSafeInteger(uid) || !Number.isSafeInteger(gid)) {
      throw new Error('Account database returned an out-of-range UID/GID; refusing writable path.');
    }
    return { name: fields[0], uid, gid };
  });
  if (accounts.length === 0 || !accounts.some((account) => account.name === serviceUser && account.uid === serviceUid)) {
    throw new Error('Account enumeration is empty or does not include the configured service user; refusing writable groups.');
  }
  if (new Set(accounts.map((account) => account.name)).size !== accounts.length) {
    throw new Error('Account enumeration contains duplicate account names; refusing writable groups.');
  }

  const memberships = new Map();
  for (const account of accounts) {
    if (account.uid === 0 || account.uid === serviceUid) continue;
    const groups = runner('id', ['-G', account.name], { encoding: 'utf8' });
    if (groups.status !== 0 || typeof groups.stdout !== 'string') {
      throw new Error('Cannot enumerate group membership for account ' + account.name + '; refusing writable groups.');
    }
    const groupIds = groups.stdout.trim().split(/\s+/).filter(Boolean);
    if (groupIds.length === 0 || groupIds.some((gid) => !/^\d+$/.test(gid) || !Number.isSafeInteger(Number(gid)))) {
      throw new Error('Group membership output is incomplete or malformed for account ' + account.name + '; refusing writable groups.');
    }
    const gids = new Set(groupIds.map(Number));
    if (!gids.has(account.gid)) {
      throw new Error('Group membership output omitted the primary GID for account ' + account.name + '; refusing writable groups.');
    }
    memberships.set(account.name, gids);
  }
  let nsswitchChecked = false;
  const assertNssEnumerationIsComplete = (component) => {
    if (nsswitchChecked) return;
    let configuration;
    try {
      configuration = fsApi.readFileSync('/etc/nsswitch.conf', 'utf8');
    } catch {
      throw new Error('Cannot inspect /etc/nsswitch.conf; refusing to trust group-writable path component: ' + component);
    }
    const sources = new Map();
    for (const line of String(configuration).split('\n')) {
      const content = line.replace(/#.*/, '').trim();
      const match = /^(passwd|group):\s*(.*)$/.exec(content);
      if (!match) continue;
      const entries = match[2].replace(/\[[^\]]*\]/g, ' ').trim().split(/\s+/).filter(Boolean);
      sources.set(match[1], entries);
    }
    for (const database of ['passwd', 'group']) {
      const entries = sources.get(database);
      if (!entries || entries.length !== 1 || entries[0] !== 'files') {
        throw new Error('Cannot prove complete local ' + database + ' enumeration from /etc/nsswitch.conf; group-writable path components require files-only NSS sources: ' + component);
      }
    }
    nsswitchChecked = true;
  };
  const assertTrustedGroup = (gid, component) => {
    assertNssEnumerationIsComplete(component);
    for (const [name, gids] of memberships) {
      if (gids.has(gid)) {
        throw new Error('Group GID ' + gid + ' is shared with untrusted account ' + name
          + '; refusing group-writable path component: ' + component);
      }
    }
  };
  return Object.freeze({
    serviceUid,
    serviceGid,
    inspectObject({ target, stat, objectType, approvedStickyAncestor = false } = {}) {
      return inspectLinuxDataPathObject({
        target, stat, objectType, serviceUid, serviceGid, assertTrustedGroup,
        runner, approvedStickyAncestor,
      });
    },
    inspectObjects(objects) {
      return inspectLinuxDataPathObjects({
        objects, serviceUid, serviceGid, assertTrustedGroup, runner,
      });
    },
  });
}

export function verifyLinuxDataPathTrust({
  target, serviceUser, serviceGroup, fsApi = fs, runner = spawnSync,
  platform = process.platform, trustContext: suppliedTrustContext = null,
} = {}) {
  if (platform !== 'linux') throw new Error('Linux data-path trust verification is only available on Linux.');
  if (typeof target !== 'string' || !target.startsWith('/')
    || (!suppliedTrustContext && (!serviceUser || !serviceGroup))) {
    throw new Error('A canonical absolute target path and service identity are required.');
  }

  const trustContext = suppliedTrustContext || createLinuxDataPathTrustContext({
    serviceUser, serviceGroup, fsApi, runner, platform,
  });
  const { serviceUid, serviceGid } = trustContext;


  const root = fsApi.realpathSync('/');
  const absoluteTarget = fsApi.realpathSync(target);
  if (absoluteTarget !== target) {
    throw new Error('Data path is not canonical; symbolic links or path aliases are not permitted: ' + target);
  }
  const components = [root];
  let current = root;
  for (const part of target.slice(root.length).split('/').filter(Boolean)) {
    current = current === '/' ? '/' + part : current + '/' + part;
    components.push(current);
  }

  for (let index = 0; index < components.length; index += 1) {
    const component = components[index];
    const stat = fsApi.lstatSync(component);
    const isTarget = index === components.length - 1;
    const stickyRootAncestor = !isTarget && stat.uid === 0 && (stat.mode & 0o1000) !== 0;
    const approvedStickyAncestor = stickyRootAncestor && APPROVED_STICKY_SHARED_ANCESTORS.has(component);
    if (stickyRootAncestor && !approvedStickyAncestor) {
      throw new Error('Sticky shared ancestor is not an approved system temporary directory: ' + component);
    }
    trustContext.inspectObject({
      target: component,
      stat,
      objectType: 'directory',
      approvedStickyAncestor,
    });
  }
  return Object.freeze({ target, serviceUid, serviceGid, components: components.length });
}
