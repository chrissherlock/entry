import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const APPROVED_STICKY_SHARED_ANCESTORS = new Set(['/tmp', '/var/tmp', '/dev/shm']);

/**
 * Fail-closed Linux path trust check. Root and the configured service/operator
 * UID are trusted. The caller must supply an existing canonical absolute path.
 */
export function verifyLinuxDataPathTrust({
  target, serviceUser, serviceGroup, fsApi = fs, runner = spawnSync,
  platform = process.platform,
} = {}) {
  if (platform !== 'linux') throw new Error('Linux data-path trust verification is only available on Linux.');
  if (typeof target !== 'string' || !target.startsWith('/') || !serviceUser || !serviceGroup) {
    throw new Error('A canonical absolute target path, service user and service group are required.');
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
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error('Data path contains a symlink or non-directory component: ' + component);
    }
    const isTarget = index === components.length - 1;
    const otherWrite = (stat.mode & 0o002) !== 0;
    const groupWrite = (stat.mode & 0o020) !== 0;
    const stickyRootAncestor = !isTarget && stat.uid === 0 && (stat.mode & 0o1000) !== 0;
    const approvedStickyAncestor = stickyRootAncestor && APPROVED_STICKY_SHARED_ANCESTORS.has(component);

    if (stat.uid !== 0 && stat.uid !== serviceUid) {
      throw new Error('Data path component is owned by an untrusted UID: ' + component);
    }
    if (stickyRootAncestor && !approvedStickyAncestor) {
      throw new Error('Sticky shared ancestor is not an approved system temporary directory: ' + component);
    }
    if (otherWrite && !approvedStickyAncestor) {
      throw new Error('Data path component is writable by everyone: ' + component);
    }
    if (groupWrite && !approvedStickyAncestor) assertTrustedGroup(stat.gid, component);
    if (approvedStickyAncestor && (stat.mode & 0o001) === 0) {
      throw new Error('Sticky shared ancestor lacks world traversal permission: ' + component);
    }

    const acl = runner('getfacl', ['-c', '-p', '-n', '-E', '--', component], { encoding: 'utf8' });
    if (acl.error || acl.status !== 0 || typeof acl.stdout !== 'string') {
      throw new Error('Linux ACL inspection is required; install the getfacl utility and ensure it can inspect ' + component + '.');
    }
    const entries = new Map();
    for (const line of acl.stdout.split('\n')) {
      const entry = line.trim();
      if (!entry || entry.startsWith('#')) continue;
      const match = /^(default:)?(user|group|mask|other):([^:]*):([r-][w-][x-])$/.exec(entry);
      if (!match) throw new Error('Unrecognised ACL entry for ' + component + ': ' + entry);
      const [, defaultPrefix = '', kind, qualifier, permissions] = match;
      if ((kind === 'mask' || kind === 'other') && qualifier !== '') {
        throw new Error('Malformed ACL entry for ' + component + ': ' + entry);
      }
      if ((kind === 'user' || kind === 'group') && qualifier !== '' && !/^\d+$/.test(qualifier)) {
        throw new Error('Non-numeric ACL identity for ' + component + ': ' + entry);
      }
      const key = defaultPrefix + kind + ':' + qualifier;
      if (entries.has(key)) throw new Error('Duplicate ACL entry for ' + component + ': ' + entry);
      entries.set(key, permissions);
    }
    for (const required of ['user:', 'group:', 'other:']) {
      if (!entries.has(required)) throw new Error('Incomplete ACL output for ' + component + ': missing ' + required);
    }
    const defaultEntries = [...entries.keys()].filter((key) => key.startsWith('default:'));
    if (defaultEntries.length) {
      for (const required of ['default:user:', 'default:group:', 'default:other:']) {
        if (!entries.has(required)) throw new Error('Incomplete default ACL for ' + component + ': missing ' + required);
      }
    }
    const hasNamedAccess = [...entries.keys()].some((key) => /^(user|group):[^:]+$/.test(key));
    const hasNamedDefault = [...entries.keys()].some((key) => /^default:(user|group):[^:]+$/.test(key));
    if ((hasNamedAccess && !entries.has('mask:')) || (hasNamedDefault && !entries.has('default:mask:'))) {
      throw new Error('Incomplete ACL mask for ' + component + '.');
    }

    for (const [key, permissions] of entries) {
      const isDefault = key.startsWith('default:');
      const normalized = isDefault ? key.slice('default:'.length) : key;
      const [, kind, qualifier] = /^(user|group|mask|other):(.*)$/.exec(normalized);
      if (!permissions.includes('w')) continue;
      if (kind === 'other') {
        if (isDefault || !approvedStickyAncestor) {
          throw new Error((isDefault ? 'Default ACL' : 'Access ACL') + ' grants write access to everyone on ' + component + '.');
        }
      } else if (kind === 'user' && qualifier) {
        const uid = Number(qualifier);
        if (uid !== serviceUid && uid !== 0) {
          throw new Error('ACL grants write access to an untrusted user on ' + component + '.');
        }
      } else if (kind === 'group' && qualifier) {
        assertTrustedGroup(Number(qualifier), component);
      } else if (kind === 'group' && !qualifier) {
        if (!approvedStickyAncestor) assertTrustedGroup(stat.gid, component);
      }
    }
  }
  return Object.freeze({ target, serviceUid, serviceGid, components: components.length });
}
