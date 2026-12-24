import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { inspectMacOSDataPathObject, inspectMacOSDataPathObjects, verifyMacOSDataPathTrust } from '../../scripts/verify-macos-data-path-trust.mjs';

const root = '/Users/chris/Entry Data';
const uid = 501;
const entries = new Map([
  ['/', { uid: 0, gid: 0, mode: 0o040755 }],
  ['/Users', { uid: 0, gid: 80, mode: 0o040755 }],
  ['/Users/chris', { uid, gid: 20, mode: 0o040700 }],
  [root, { uid, gid: 20, mode: 0o040700 }],
]);

function fixture({ overrides = {}, acl = {}, groupNames = {} } = {}) {
  const stats = new Map([...entries, ...Object.entries(overrides)]);
  const fsApi = {
    realpathSync(target) {
      if (!stats.has(target)) {
        const error = new Error('missing');
        error.code = 'ENOENT';
        throw error;
      }
      return target;
    },
    lstatSync(target) {
      const value = stats.get(target);
      if (!value) {
        const error = new Error('missing');
        error.code = 'ENOENT';
        throw error;
      }
      return {
        uid: value.uid,
        gid: value.gid,
        mode: value.mode,
        isSymbolicLink: () => value.symlink === true,
        isDirectory: () => value.directory !== false,
        isFile: () => value.directory === false,
      };
    },
    accessSync() {},
  };
  const runner = (command, args) => {
    if (command === 'ls') {
      const target = args.at(-1);
      const stat = stats.get(target);
      if (!stat) return { status: 1, stdout: '', stderr: 'missing' };
      const mode = (stat.mode & 0o7777).toString(8).padStart(4, '0');
      const aclText = acl[target] || '';
      const marker = aclText ? '+' : '';
      return {
        status: 0,
        stdout: (stat.directory === false ? '-rw-------' : 'drwxr-xr-x') + marker + '  2 user staff 64 Dec 23 00:00 ' + target + '\n' + aclText,
        stderr: '',
      };
    }
    if (command === 'dscacheutil') {
      const gid = args.at(-1);
      const name = groupNames[gid];
      return { status: name ? 0 : 1, stdout: name ? 'name: ' + name + '\ngid: ' + gid + '\n' : '', stderr: '' };
    }
    if (command === 'id' && args[0] === '-u') {
      return { status: 1, stdout: '', stderr: 'unknown user' };
    }
    return { status: 1, stdout: '', stderr: 'unexpected command' };
  };
  return { fsApi, runner };
}

function verify(options = {}) {
  const f = fixture(options);
  return verifyMacOSDataPathTrust({
    target: root,
    fsApi: f.fsApi,
    runner: f.runner,
    platform: 'darwin',
    uid,
    username: 'chris',
  });
}

test('accepts a private user-owned DATA_DIR with spaces in its path', () => {
  const result = verify();
  assert.equal(result.directory, root);
  assert.equal(result.uid, uid);
  assert.equal(result.components, 4);
});

test('rejects group-writable ancestors even when the group name is known', () => {
  assert.throws(() => verify({
    overrides: { '/Users': { uid: 0, gid: 20, mode: 0o040775 } },
    groupNames: { 20: 'staff' },
  }), /group-writable by a potentially shared group/);
});

test('allows a group-writable component only for the explicitly trusted admin group', () => {
  assert.doesNotThrow(() => verify({
    overrides: { '/Users': { uid: 0, gid: 80, mode: 0o040775 } },
    groupNames: { 80: 'admin' },
  }));
});

test('rejects other-writable targets', () => {
  assert.throws(() => verify({
    overrides: { [root]: { uid, gid: 20, mode: 0o040777 } },
  }), /writable by everyone/);
});

test('rejects group-writable targets even when the group name is known', () => {
  assert.throws(() => verify({
    overrides: { [root]: { uid, gid: 20, mode: 0o040770 } },
    groupNames: { 20: 'staff' },
  }), /group-writable by a potentially shared group/);
});

test('rejects other-writable ancestors', () => {
  assert.throws(() => verify({
    overrides: { '/Users/chris': { uid, gid: 20, mode: 0o040707 } },
  }), /writable by everyone/);
});

test('rejects components owned by another untrusted UID', () => {
  assert.throws(() => verify({
    overrides: { '/Users/chris': { uid: 502, gid: 20, mode: 0o040700 } },
  }), /owned by an untrusted UID/);
});

test('rejects symlinked ancestors', () => {
  assert.throws(() => verify({
    overrides: { '/Users/chris': { uid, gid: 20, mode: 0o040700, symlink: true } },
  }), /symlink or non-directory/);
});

test('rejects non-directory ancestors', () => {
  assert.throws(() => verify({
    overrides: { '/Users/chris': { uid, gid: 20, mode: 0o100600, directory: false } },
  }), /symlink or non-directory/);
});

test('rejects ACL entries granting another group directory mutation rights', () => {
  assert.throws(() => verify({
    acl: { '/Users/chris': ' 0: group:staff allow add_file,add_subdirectory,delete_child\n' },
  }), /ACL grants an untrusted principal/);
});

test('rejects inherited ACL entries granting another user directory mutation rights', () => {
  assert.throws(() => verify({
    acl: { [root]: ' 0: user:other inherited allow add_file,delete_child\n' },
  }), /ACL grants an untrusted principal/);
});

test('does not treat deny-only ACL entries as grants', () => {
  assert.doesNotThrow(() => verify({
    acl: { [root]: ' 0: group:everyone deny delete,delete_child\n' },
  }));
});

test('fails closed when ls reports an ACL but its entries cannot be parsed', () => {
  assert.throws(() => verify({
    acl: { [root]: ' malformed ACL output\n' },
  }), /Unrecognised macOS ACL entry/);
});

test('allows only the approved root-owned sticky shared temporary ancestors', () => {
  const temporaryRoot = '/private/tmp';
  const target = temporaryRoot + '/Entry Data';
  const f = fixture({
    overrides: {
      '/private': { uid: 0, gid: 0, mode: 0o040755 },
      [temporaryRoot]: { uid: 0, gid: 0, mode: 0o041777 },
      [target]: { uid, gid: 20, mode: 0o040700 },
    },
  });
  assert.doesNotThrow(() => verifyMacOSDataPathTrust({
    target,
    fsApi: f.fsApi,
    runner: f.runner,
    platform: 'darwin',
    uid,
    username: 'chris',
  }));
});

test('rejects arbitrary root-owned sticky shared ancestors', () => {
  assert.throws(() => verify({
    overrides: { '/Users': { uid: 0, gid: 0, mode: 0o041777 } },
  }), /Unrecognised sticky shared ancestor/);
});

test('accepts a missing default leaf only when its existing parent is trusted and writable', () => {
  const f = fixture();
  const result = verifyMacOSDataPathTrust({
    target: root + '/new-data',
    allowMissingTarget: true,
    fsApi: f.fsApi,
    runner: f.runner,
    platform: 'darwin',
    uid,
    username: 'chris',
  });
  assert.equal(result.directory, root + '/new-data');
  assert.equal(result.targetExists, false);
  assert.equal(result.components, 4);
});

test('rejects a missing target unless the caller explicitly permits the default leaf', () => {
  const f = fixture();
  assert.throws(() => verifyMacOSDataPathTrust({
    target: root + '/new-data',
    fsApi: f.fsApi,
    runner: f.runner,
    platform: 'darwin',
    uid,
    username: 'chris',
  }), /ENOENT|missing/);
});

test('rejects a missing target when its immediate parent is also missing', () => {
  const f = fixture();
  assert.throws(() => verifyMacOSDataPathTrust({
    target: root + '/missing/new-data',
    allowMissingTarget: true,
    fsApi: f.fsApi,
    runner: f.runner,
    platform: 'darwin',
    uid,
    username: 'chris',
  }), /ENOENT|missing/);
});

test('rejects a missing leaf beneath a shared sticky temporary parent', () => {
  const target = '/private/tmp/new-data';
  const f = fixture({
    overrides: {
      '/private': { uid: 0, gid: 0, mode: 0o040755 },
      '/private/tmp': { uid: 0, gid: 0, mode: 0o041777 },
    },
  });
  assert.throws(() => verifyMacOSDataPathTrust({
    target,
    allowMissingTarget: true,
    fsApi: f.fsApi,
    runner: f.runner,
    platform: 'darwin',
    uid,
    username: 'chris',
  }), /writable by everyone|private, user-owned, non-sticky parent/);
});

test('rejects a missing target when its parent cannot be written by the current UID', () => {
  const f = fixture();
  const originalAccess = f.fsApi.accessSync;
  f.fsApi.accessSync = (target, mode) => {
    if (target === root && (mode & 2) !== 0) {
      const error = new Error('permission denied');
      error.code = 'EACCES';
      throw error;
    }
    originalAccess(target, mode);
  };
  assert.throws(() => verifyMacOSDataPathTrust({
    target: root + '/new-data',
    allowMissingTarget: true,
    fsApi: f.fsApi,
    runner: f.runner,
    platform: 'darwin',
    uid,
    username: 'chris',
  }), /permission denied/);
});

test('rejects use outside macOS', () => {
  const f = fixture();
  assert.throws(() => verifyMacOSDataPathTrust({
    target: root,
    fsApi: f.fsApi,
    runner: f.runner,
    platform: 'linux',
    uid,
    username: 'chris',
  }), /only available on Darwin/);
});


test('inspects a private regular file using file-specific ACL policy', () => {
  const f = fixture({
    overrides: { [root + '/books.sqlite']: { uid, gid: 20, mode: 0o100600, directory: false } },
  });
  const file = root + '/books.sqlite';
  const result = inspectMacOSDataPathObject({
    target: file,
    stat: f.fsApi.lstatSync(file),
    objectType: 'file',
    uid,
    username: 'chris',
    runner: f.runner,
  });
  assert.equal(result.verified, true);
  assert.equal(result.objectType, 'file');
  assert.equal(result.target, file);
});

test('rejects a regular file with untrusted POSIX write permissions', () => {
  const file = root + '/books.sqlite';
  const f = fixture({
    overrides: { [file]: { uid, gid: 20, mode: 0o100606, directory: false } },
  });
  assert.throws(() => inspectMacOSDataPathObject({
    target: file,
    stat: f.fsApi.lstatSync(file),
    objectType: 'file',
    uid,
    username: 'chris',
    runner: f.runner,
  }), /writable by everyone/);
});

test('rejects a regular-file ACL granting an untrusted user write or append access', () => {
  const file = root + '/books.sqlite';
  const f = fixture({
    overrides: { [file]: { uid, gid: 20, mode: 0o100600, directory: false } },
    acl: { [file]: ' 0: user:other inherited allow append,write\n' },
  });
  assert.throws(() => inspectMacOSDataPathObject({
    target: file,
    stat: f.fsApi.lstatSync(file),
    objectType: 'file',
    uid,
    username: 'chris',
    runner: f.runner,
  }), /file-modification rights/);
});

test('does not apply directory-child ACL permissions as regular-file write grants', () => {
  const file = root + '/books.sqlite';
  const f = fixture({
    overrides: { [file]: { uid, gid: 20, mode: 0o100600, directory: false } },
    acl: { [file]: ' 0: group:staff allow add_file,add_subdirectory,delete_child\n' },
  });
  assert.doesNotThrow(() => inspectMacOSDataPathObject({
    target: file,
    stat: f.fsApi.lstatSync(file),
    objectType: 'file',
    uid,
    username: 'chris',
    runner: f.runner,
  }));
});

test('rejects regular files owned by an untrusted UID', () => {
  const file = root + '/books.sqlite';
  const f = fixture({
    overrides: { [file]: { uid: 502, gid: 20, mode: 0o100600, directory: false } },
  });
  assert.throws(() => inspectMacOSDataPathObject({
    target: file,
    stat: f.fsApi.lstatSync(file),
    objectType: 'file',
    uid,
    username: 'chris',
    runner: f.runner,
  }), /owned by an untrusted UID/);
});


test('does not allow callers to apply sticky exceptions to arbitrary macOS directories', () => {
  const target = '/Users/chris/unsafe';
  const f = fixture({
    overrides: { [target]: { uid: 0, gid: 20, mode: 0o041777 } },
  });
  assert.throws(() => inspectMacOSDataPathObject({
    target,
    stat: f.fsApi.lstatSync(target),
    objectType: 'directory',
    uid,
    username: 'chris',
    runner: f.runner,
    stickyAncestor: true,
  }), /Sticky shared-ancestor exception is not valid/);
});


// These tests exercise the real macOS ACL representation emitted by `ls -lde`
// and ACLs installed by `chmod +a`. The policy-unit tests above use injected
// filesystem/command adapters; these tests ensure the parser also matches the
// host OS rather than only its mocked fixtures.

function nativeAclFixture(t) {
  const created = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-macos-acl-policy-'));
  const directory = fs.realpathSync(created);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function addNativeAcl(target, ace) {
  const result = spawnSync('chmod', ['+a', ace, target], { encoding: 'utf8' });
  assert.equal(result.status, 0, 'chmod +a failed: ' + (result.stderr || result.error?.message || 'unknown error'));
}

function inspectNativeMacOSObject(target, objectType) {
  return inspectMacOSDataPathObject({
    target,
    stat: fs.lstatSync(target),
    objectType,
    uid: process.getuid(),
    username: os.userInfo().username,
    runner: spawnSync,
  });
}

test('native macOS ACL inspection rejects a real untrusted directory-mutation ACE', {
  skip: process.platform !== 'darwin',
}, (t) => {
  const directory = nativeAclFixture(t);
  addNativeAcl(directory, 'everyone allow add_file,add_subdirectory,delete_child');
  assert.throws(
    () => inspectNativeMacOSObject(directory, 'directory'),
    /ACL grants an untrusted principal/,
  );
});

test('native macOS ACL inspection rejects a real untrusted regular-file write ACE', {
  skip: process.platform !== 'darwin',
}, (t) => {
  const directory = nativeAclFixture(t);
  const file = path.join(directory, 'books.sqlite');
  fs.writeFileSync(file, 'test database', { mode: 0o600 });
  addNativeAcl(file, 'everyone allow write,append');
  assert.throws(
    () => inspectNativeMacOSObject(file, 'file'),
    /ACL grants an untrusted principal/,
  );
});

test('native macOS ACL inspection rejects a real inherited regular-file write ACE', {
  skip: process.platform !== 'darwin',
}, (t) => {
  const directory = nativeAclFixture(t);
  addNativeAcl(directory, 'everyone allow write,file_inherit');
  const file = path.join(directory, 'inherited.sqlite');
  fs.writeFileSync(file, 'test database', { mode: 0o600 });
  const acl = spawnSync('ls', ['-le', file], { encoding: 'utf8' });
  assert.equal(acl.status, 0, 'ls -le failed: ' + (acl.stderr || acl.error?.message || 'unknown error'));
  assert.match(acl.stdout, /inherited\s+allow\s+write/);
  assert.throws(
    () => inspectNativeMacOSObject(file, 'file'),
    /ACL grants an untrusted principal/,
  );
});


test('batches native macOS ls -lde ACL blocks and binds them to exact paths', (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-macos-acl-batch-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const targets = [path.join(dataDir, 'first file.db'), path.join(dataDir, 'second.db')];
  for (const target of targets) fs.writeFileSync(target, 'db', { mode: 0o600 });
  const objects = targets.map((target) => ({
    target, stat: fs.lstatSync(target), objectType: 'file',
  }));
  const calls = [];
  const runner = (command, args) => {
    calls.push({ command, args });
    const requested = args.slice(1);
    return {
      status: 0,
      stdout: requested.map((target) => '-rw-------  1 user staff 2 Dec 24 00:00 ' + target + '\n').join(''),
      stderr: '',
    };
  };
  const result = inspectMacOSDataPathObjects({
    objects, uid: process.getuid(), username: os.userInfo().username, runner,
  });
  assert.equal(result.length, 2);
  assert.deepEqual(result.map((item) => item.target), targets);
  assert.ok(result.every((item) => item.verified === true));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args[0], '-lde');
});

test('fails closed when native macOS ls -lde batch output omits an object', (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-macos-acl-incomplete-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const targets = [path.join(dataDir, 'first.db'), path.join(dataDir, 'second.db')];
  for (const target of targets) fs.writeFileSync(target, 'db', { mode: 0o600 });
  const objects = targets.map((target) => ({ target, stat: fs.lstatSync(target), objectType: 'file' }));
  const runner = () => ({
    status: 0,
    stdout: '-rw-------  1 user staff 2 Dec 24 00:00 ' + targets[0] + '\n',
    stderr: '',
  });
  assert.throws(() => inspectMacOSDataPathObjects({
    objects, uid: process.getuid(), username: os.userInfo().username, runner,
  }), /did not contain exactly one result for every requested path/);
});

test('rejects an untrusted macOS ACL ACE returned in a batched block', (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-macos-acl-bad-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const target = path.join(dataDir, 'unsafe.db');
  fs.writeFileSync(target, 'db', { mode: 0o600 });
  const runner = () => ({
    status: 0,
    stdout: '-rw-------+  1 user staff 2 Dec 24 00:00 ' + target
      + '\n 0: user:everyone allow write\n',
    stderr: '',
  });
  assert.throws(() => inspectMacOSDataPathObjects({
    objects: [{ target, stat: fs.lstatSync(target), objectType: 'file' }],
    uid: process.getuid(), username: os.userInfo().username, runner,
  }), /ACL grants an untrusted principal/);
});


test('chunks large native macOS ACL batches within the bounded argument budget', (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-macos-acl-batch-large-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const objects = [];
  for (let index = 0; index < 2100; index += 1) {
    const target = path.join(dataDir, 'file-' + String(index).padStart(4, '0'));
    fs.writeFileSync(target, 'db', { mode: 0o600 });
    objects.push({ target, stat: fs.lstatSync(target), objectType: 'file' });
  }
  let calls = 0;
  const runner = (command, args) => {
    calls += 1;
    const requested = args.slice(1);
    return {
      status: 0,
      stdout: requested.map((target) => '-rw-------  1 user staff 2 Dec 24 00:00 ' + target + '\\n').join(''),
      stderr: '',
    };
  };
  const result = inspectMacOSDataPathObjects({
    objects, uid: process.getuid(), username: os.userInfo().username, runner,
  });
  assert.equal(result.length, 2100);
  assert.equal(calls, 3, '2,100 objects should be split into 1,024/1,024/52 bounded subprocess batches');
});
