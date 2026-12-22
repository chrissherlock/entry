import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

/**
 * Fail-closed Linux path trust check. The only trusted non-root UID is the
 * configured service/operator UID. ACLs are deliberately conservative: named
 * ACL entries are rejected rather than trying to infer trust from names.
 */
export function verifyLinuxDataPathTrust({
  target, serviceUser, serviceGroup, fsApi = fs, runner = spawnSync,
  platform = process.platform,
} = {}) {
  if (platform !== 'linux') throw new Error('Linux data-path trust verification is only available on Linux.');
  if (!target || !serviceUser || !serviceGroup) throw new Error('A target path, service user and service group are required.');
  const uidResult = runner('id', ['-u', serviceUser], { encoding: 'utf8' });
  const gidResult = runner('getent', ['group', serviceGroup], { encoding: 'utf8' });
  if (uidResult.status !== 0 || gidResult.status !== 0) throw new Error('Cannot resolve the configured service UID and GID.');
  const serviceUid = Number(String(uidResult.stdout).trim());
  const groupFields = String(gidResult.stdout).trim().split(':');
  const serviceGid = Number(groupFields[2]);
  if (!Number.isSafeInteger(serviceUid) || serviceUid <= 0 || !Number.isSafeInteger(serviceGid) || serviceGid <= 0) {
    throw new Error('Configured service UID/GID is invalid.');
  }

  const passwd = runner('getent', ['passwd'], { encoding: 'utf8' });
  if (passwd.status !== 0 || typeof passwd.stdout !== 'string') throw new Error('Cannot enumerate local accounts; refusing to trust writable groups.');
  const accounts = passwd.stdout.split('\n').filter(Boolean).map((line) => {
    const fields = line.split(':');
    if (fields.length < 4 || !/^\\d+$/.test(fields[2]) || !/^\\d+$/.test(fields[3])) {
      throw new Error('Account database returned an incomplete passwd entry; refusing writable path.');
    }
    return { name: fields[0], uid: Number(fields[2]), gid: Number(fields[3]) };
  });
  const memberships = new Map();
  for (const account of accounts) {
    if (account.uid === 0 || account.uid === serviceUid) continue;
    const groups = runner('id', ['-G', account.name], { encoding: 'utf8' });
    if (groups.status !== 0 || typeof groups.stdout !== 'string') {
      throw new Error('Cannot enumerate group membership for account ' + account.name + '; refusing writable groups.');
    }
    memberships.set(account.name, new Set(groups.stdout.trim().split(/\\s+/).map(Number)));
  }
  const groupIsTrusted = (gid) => {
    for (const [name, gids] of memberships) {
      if (gids.has(gid)) throw new Error('Group GID ' + gid + ' is shared with untrusted account ' + name + '; refusing group-writable path component.');
    }
    return gid === serviceGid;
  };

  const root = fsApi.realpathSync('/');
  const absoluteTarget = fsApi.realpathSync(target);
  if (absoluteTarget !== target) throw new Error('Data path is not canonical; symbolic links or path aliases are not permitted: ' + target);
  const components = [];
  let current = root;
  for (const part of target.slice(root.length).split('/').filter(Boolean)) {
    current = current === '/' ? '/' + part : current + '/' + part;
    components.push(current);
  }
  const getfacl = runner('getfacl', ['-cpn', '--', '/'], { encoding: 'utf8' });
  if (getfacl.error || getfacl.status !== 0) throw new Error('Linux ACL inspection is required; install the getfacl utility and ensure it can inspect the data path.');
  for (let index = 0; index < components.length; index += 1) {
    const component = components[index];
    const stat = fsApi.lstatSync(component);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Data path contains a symlink or non-directory component: ' + component);
    const isTarget = index === components.length - 1;
    const ownerWrite = (stat.mode & 0o200) !== 0;
    const groupWrite = (stat.mode & 0o020) !== 0;
    const otherWrite = (stat.mode & 0o002) !== 0;
    const stickyRootAncestor = !isTarget && stat.uid === 0 && (stat.mode & 0o1000) !== 0;
    if (ownerWrite && stat.uid !== 0 && stat.uid !== serviceUid) throw new Error('Data path component is writable by an untrusted owner: ' + component);\n    if (groupWrite) groupIsTrusted(stat.gid);
    if (otherWrite && !stickyRootAncestor) throw new Error('Data path component is writable by everyone: ' + component);
    if (stickyRootAncestor && (stat.mode & 0o010) === 0) throw new Error('Sticky shared ancestor lacks directory traversal permission: ' + component);

    const acl = runner('getfacl', ['-cpn', '--', component], { encoding: 'utf8' });
    if (acl.error || acl.status !== 0 || typeof acl.stdout !== 'string') {
      throw new Error('Cannot inspect ACLs for ' + component + '; refusing the data path.');
    }
    for (const line of acl.stdout.split('\n')) {
      const entry = line.trim();
      if (!entry || entry.startsWith('#')) continue;
      const match = /^(default:)?(user|group):([^:]*):([r-][w-][x-])$/.exec(entry);
      if (!match) {
        if (/^(default:)?(mask|other):/.test(entry) || /^(default:)?(user|group)::/.test(entry)) continue;
        throw new Error('Unrecognised ACL entry for ' + component + ': ' + entry);
      }
      const [, defaultEntry, kind, qualifier, permissions] = match;
      if (!permissions.includes('w')) continue;
      if (kind === 'user' && qualifier) {
        if (!/^\\d+$/.test(qualifier) || (Number(qualifier) !== serviceUid && Number(qualifier) !== 0)) {
          throw new Error('ACL grants write access to an untrusted user on ' + component + '.');
        }
      } else if (kind === 'group' && qualifier) {
        if (!/^\\d+$/.test(qualifier)) throw new Error('Cannot identify ACL group on ' + component + '.');
        groupIsTrusted(Number(qualifier));
      } else if (kind === 'group' && !qualifier) {
        groupIsTrusted(stat.gid);
      } else if (kind === 'user' && !qualifier && Number(stat.uid) !== serviceUid && Number(stat.uid) !== 0) {
        throw new Error('Directory owner has write access but is not a trusted UID: ' + component);
      }
      if (defaultEntry && kind === 'user' && qualifier && Number(qualifier) !== serviceUid && Number(qualifier) !== 0) {
        throw new Error('Default ACL grants write access to an untrusted user on ' + component + '.');
      }
    }
  }
  return Object.freeze({ target, serviceUid, serviceGid, components: components.length });
}
