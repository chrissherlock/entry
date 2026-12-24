import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLinuxDataPathTrustContext, inspectLinuxDataPathObject, inspectLinuxDataPathObjects, verifyLinuxDataPathTrust } from '../../scripts/verify-linux-data-path-trust.mjs';
const linuxTest = (name, fn) => test(name, { skip: process.platform !== 'linux' }, fn);


function fixture(t, { acl = 'user::rwx\ngroup::---\nother::---\n', outsiderGroups = '' } = {}) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-path-trust-'));
  const target = path.join(parent, 'data');
  fs.mkdirSync(target, { mode: 0o700 });
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const gid = typeof process.getgid === 'function' ? process.getgid() : 1000;
  const runner = (command, args) => {
    if (command === 'id' && args[0] === '-u') return { status: 0, stdout: String(uid) };
    if (command === 'getent' && args[0] === 'group') return { status: 0, stdout: 'entry-test:x:' + gid + ':service' };
    if (command === 'getent' && args[0] === 'passwd') {
      return { status: 0, stdout: 'root:x:0:0:root:/root:/bin/sh\nservice:x:' + uid + ':' + gid + ':service:/home/service:/bin/sh\noutsider:x:2001:2001:outsider:/home/outsider:/bin/sh' };
    }
    if (command === 'id' && args[0] === '-G') {
      return { status: 0, stdout: args[1] === 'outsider' ? (outsiderGroups ? outsiderGroups + ' 2001' : '2001') : String(gid) };
    }
    if (command === 'getfacl') return { status: 0, stdout: acl };
    return { status: 1, stderr: 'unexpected command' };
  };
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const fsApi = { ...fs, readFileSync: (file, encoding) => file === '/etc/nsswitch.conf' ? 'passwd: files\ngroup: files\n' : fs.readFileSync(file, encoding) };
  return { target, uid, gid, runner, fsApi };
}

linuxTest('accepts a private path when ACL inspection succeeds and the service group is not shared', (t) => {
  const f = fixture(t);
  const result = verifyLinuxDataPathTrust({ target: f.target, serviceUser: 'service', serviceGroup: 'entry-test', runner: f.runner });
  assert.equal(result.serviceUid, f.uid);
  assert.equal(result.serviceGid, f.gid);
});

linuxTest('allows a root-owned sticky shared ancestor without granting the same exception to the target', (t) => {
  const f = fixture(t);
  const runner = (command, args, options) => {
    if (command === 'getfacl' && args.at(-1) === '/tmp') {
      return { status: 0, stdout: 'user::rwx\ngroup::rwx\nother::rwx\n' };
    }
    return f.runner(command, args, options);
  };
  const result = verifyLinuxDataPathTrust({ target: f.target, serviceUser: 'service', serviceGroup: 'entry-test', runner });
  assert.equal(result.target, f.target);
  assert.throws(() => verifyLinuxDataPathTrust({ target: '/tmp', serviceUser: 'service', serviceGroup: 'entry-test', runner }), /writable by everyone/);
});

linuxTest('rejects arbitrary root-owned sticky directories as shared ancestors', (t) => {
  const f = fixture(t);
  const sharedDirectory = path.dirname(f.target);
  const fsApi = {
    realpathSync: fs.realpathSync,
    lstatSync: (target) => {
      const stat = fs.lstatSync(target);
      if (target !== sharedDirectory) return stat;
      const changed = Object.create(stat);
      Object.defineProperties(changed, {
        uid: { value: 0 },
        mode: { value: 0o41777 },
      });
      return changed;
    },
  };
  const runner = (command, args, options) => {
    if (command === 'getfacl' && args.at(-1) === sharedDirectory) {
      return { status: 0, stdout: 'user::rwx\ngroup::rwx\nother::rwx\n' };
    }
    return f.runner(command, args, options);
  };
  assert.throws(() => verifyLinuxDataPathTrust({
    target: f.target, serviceUser: 'service', serviceGroup: 'entry-test', runner, fsApi,
  }), /not an approved system temporary directory/);
});

linuxTest('rejects a group-writable component when another account shares its GID', (t) => {
  const f = fixture(t, { outsiderGroups: String(fallbackGid()) });
  fs.chmodSync(f.target, 0o770);
  assert.throws(() => verifyLinuxDataPathTrust({ target: f.target, serviceUser: 'service', serviceGroup: 'entry-test', runner: f.runner, fsApi: f.fsApi }), /shared with untrusted account outsider/);
});

linuxTest('rejects a group-writable component when another account has the service GID as its primary group', (t) => {
  const f = fixture(t);
  fs.chmodSync(f.target, 0o770);
  const runner = (command, args, options) => {
    if (command === 'getent' && args[0] === 'passwd') {
      return {
        status: 0,
        stdout: 'root:x:0:0:root:/root:/bin/sh\nservice:x:' + f.uid + ':' + f.gid
          + ':service:/home/service:/bin/sh\noutsider:x:2001:' + f.gid + ':outsider:/home/outsider:/bin/sh',
      };
    }
    if (command === 'id' && args[0] === '-G' && args[1] === 'outsider') {
      return { status: 0, stdout: String(f.gid) };
    }
    return f.runner(command, args, options);
  };
  assert.throws(() => verifyLinuxDataPathTrust({
    target: f.target, serviceUser: 'service', serviceGroup: 'entry-test', runner, fsApi: f.fsApi,
  }), /shared with untrusted account outsider/);
});

linuxTest('fails closed when the NSS configuration cannot be read', (t) => {
  const f = fixture(t);
  fs.chmodSync(f.target, 0o770);
  const fsApi = {
    ...f.fsApi,
    readFileSync: () => { throw new Error('permission denied'); },
  };
  assert.throws(() => verifyLinuxDataPathTrust({
    target: f.target, serviceUser: 'service', serviceGroup: 'entry-test', runner: f.runner, fsApi,
  }), /Cannot inspect \/etc\/nsswitch.conf/);
});

linuxTest('fails closed for group-writable paths when NSS passwd/group sources are not files-only', (t) => {
  const f = fixture(t);
  fs.chmodSync(f.target, 0o770);
  const fsApi = {
    ...f.fsApi,
    readFileSync: (file, encoding) => file === '/etc/nsswitch.conf'
      ? 'passwd: files sss\ngroup: files sss\n'
      : fs.readFileSync(file, encoding),
  };
  assert.throws(() => verifyLinuxDataPathTrust({
    target: f.target, serviceUser: 'service', serviceGroup: 'entry-test', runner: f.runner, fsApi,
  }), /Cannot prove complete local passwd enumeration/);
});

linuxTest('rejects a path component owned by an untrusted UID even when its mode is private', (t) => {
  const f = fixture(t);
  const fsApi = {
    realpathSync: fs.realpathSync,
    lstatSync: (target) => {
      const stat = fs.lstatSync(target);
      if (target !== f.target) return stat;
      const changed = Object.create(stat);
      Object.defineProperty(changed, 'uid', { value: 2002 });
      return changed;
    },
  };
  assert.throws(() => verifyLinuxDataPathTrust({ target: f.target, serviceUser: 'service', serviceGroup: 'entry-test', runner: f.runner, fsApi }), /owned by an untrusted UID/);
});

linuxTest('rejects named ACL entries that grant write to an untrusted UID', (t) => {
  const f = fixture(t, { acl: 'user::rwx\nuser:2002:rwx\ngroup::---\nmask::rwx\nother::---\n' });
  assert.throws(() => verifyLinuxDataPathTrust({ target: f.target, serviceUser: 'service', serviceGroup: 'entry-test', runner: f.runner }), /untrusted user/);
});

linuxTest('rejects default ACLs that make newly created entries writable by everyone', (t) => {
  const f = fixture(t, { acl: 'user::rwx\ngroup::---\nother::---\ndefault:user::rwx\ndefault:group::---\ndefault:other::rwx\n' });
  assert.throws(() => verifyLinuxDataPathTrust({ target: f.target, serviceUser: 'service', serviceGroup: 'entry-test', runner: f.runner }), /Default ACL grants write access to everyone/);
});

linuxTest('fails closed when ACL output is empty or missing required base entries', (t) => {
  const f = fixture(t, { acl: '# no ACL data returned\n' });
  assert.throws(() => verifyLinuxDataPathTrust({ target: f.target, serviceUser: 'service', serviceGroup: 'entry-test', runner: f.runner }), /Incomplete ACL output/);
});

linuxTest('fails closed when ACL output contains malformed or duplicate entries', (t) => {
  const f = fixture(t, { acl: 'user::rwx\ngroup::---\nother::---\nuser:abc:rwx\n' });
  assert.throws(() => verifyLinuxDataPathTrust({ target: f.target, serviceUser: 'service', serviceGroup: 'entry-test', runner: f.runner }), /Non-numeric ACL identity/);
});

linuxTest('rejects default group ACL write grants shared with an untrusted account', (t) => {
  const f = fixture(t, { outsiderGroups: String(fallbackGid()), acl: 'user::rwx\ngroup::---\nother::---\ndefault:user::rwx\ndefault:group::rwx\ndefault:other::---\n' });
  assert.throws(() => verifyLinuxDataPathTrust({ target: f.target, serviceUser: 'service', serviceGroup: 'entry-test', runner: f.runner, fsApi: f.fsApi }), /shared with untrusted account outsider/);
});

linuxTest('fails closed when getfacl is unavailable', (t) => {
  const f = fixture(t);
  const runner = (command, args, options) => command === 'getfacl'
    ? { status: 127, error: new Error('not found') } : f.runner(command, args, options);
  assert.throws(() => verifyLinuxDataPathTrust({ target: f.target, serviceUser: 'service', serviceGroup: 'entry-test', runner }), /ACL inspection is required/);
});

linuxTest('fails closed when group membership output is malformed', (t) => {
  const f = fixture(t);
  const runner = (command, args, options) => {
    if (command === 'id' && args[0] === '-G' && args[1] === 'outsider') {
      return { status: 0, stdout: 'not-a-numeric-group-id' };
    }
    return f.runner(command, args, options);
  };
  assert.throws(() => verifyLinuxDataPathTrust({ target: f.target, serviceUser: 'service', serviceGroup: 'entry-test', runner }), /malformed for account outsider/);
});

linuxTest('fails closed when passwd enumeration omits the configured service account', (t) => {
  const f = fixture(t);
  const runner = (command, args, options) => {
    if (command === 'getent' && args[0] === 'passwd') {
      return { status: 0, stdout: 'root:x:0:0:root:/root:/bin/sh\noutsider:x:2001:2001:outsider:/home/outsider:/bin/sh' };
    }
    return f.runner(command, args, options);
  };
  assert.throws(() => verifyLinuxDataPathTrust({ target: f.target, serviceUser: 'service', serviceGroup: 'entry-test', runner }), /does not include the configured service user/);
});


test('does not claim Linux policy verification on another platform', (t) => {
  const f = fixture(t);
  assert.throws(() => verifyLinuxDataPathTrust({ target: f.target, serviceUser: 'service', serviceGroup: 'entry-test', runner: f.runner, platform: 'darwin' }), /only available on Linux/);
});

function fallbackGid() {
  return typeof process.getgid === 'function' ? process.getgid() : 1000;
}


test('inspects a private regular file using file-object policy', (t) => {
  const f = fixture(t);
  const file = path.join(f.target, 'books.sqlite');
  fs.writeFileSync(file, 'accounting data', { mode: 0o600 });
  const result = inspectLinuxDataPathObject({
    target: file,
    stat: fs.lstatSync(file),
    objectType: 'file',
    serviceUid: f.uid,
    serviceGid: f.gid,
    assertTrustedGroup: () => { throw new Error('unexpected group check'); },
    runner: f.runner,
  });
  assert.equal(result.verified, true);
  assert.equal(result.objectType, 'file');
  assert.equal(result.target, file);
});

test('rejects a regular file with group or other write permission', (t) => {
  const f = fixture(t);
  const file = path.join(f.target, 'books.sqlite');
  fs.writeFileSync(file, 'accounting data', { mode: 0o600 });
  fs.chmodSync(file, 0o666);
  assert.throws(() => inspectLinuxDataPathObject({
    target: file,
    stat: fs.lstatSync(file),
    objectType: 'file',
    serviceUid: f.uid,
    serviceGid: f.gid,
    assertTrustedGroup: () => {},
    runner: f.runner,
  }), /writable by everyone/);
});

test('rejects a regular file owned by an untrusted UID', (t) => {
  const f = fixture(t);
  const file = path.join(f.target, 'books.sqlite');
  fs.writeFileSync(file, 'accounting data', { mode: 0o600 });
  const stat = fs.lstatSync(file);
  const untrusted = Object.create(stat);
  Object.defineProperty(untrusted, 'uid', { value: f.uid + 1000 });
  assert.throws(() => inspectLinuxDataPathObject({
    target: file,
    stat: untrusted,
    objectType: 'file',
    serviceUid: f.uid,
    serviceGid: f.gid,
    assertTrustedGroup: () => {},
    runner: f.runner,
  }), /owned by an untrusted UID/);
});

test('rejects a regular-file ACL granting write access to an untrusted UID', (t) => {
  const f = fixture(t, {
    acl: 'user::rw-\nuser:2002:rw-\ngroup::---\nmask::rw-\nother::---\n',
  });
  const file = path.join(f.target, 'books.sqlite');
  fs.writeFileSync(file, 'accounting data', { mode: 0o600 });
  assert.throws(() => inspectLinuxDataPathObject({
    target: file,
    stat: fs.lstatSync(file),
    objectType: 'file',
    serviceUid: f.uid,
    serviceGid: f.gid,
    assertTrustedGroup: () => {},
    runner: f.runner,
  }), /untrusted user/);
});

test('rejects default ACL entries on regular files', (t) => {
  const f = fixture(t, {
    acl: 'user::rw-\ngroup::---\nother::---\ndefault:user::rw-\ndefault:group::---\ndefault:other::---\n',
  });
  const file = path.join(f.target, 'books.sqlite');
  fs.writeFileSync(file, 'accounting data', { mode: 0o600 });
  assert.throws(() => inspectLinuxDataPathObject({
    target: file,
    stat: fs.lstatSync(file),
    objectType: 'file',
    serviceUid: f.uid,
    serviceGid: f.gid,
    assertTrustedGroup: () => {},
    runner: f.runner,
  }), /default ACL entry/);
});


test('reuses one Linux trust context to inspect regular-file descendants', (t) => {
  const f = fixture(t);
  const file = path.join(f.target, 'module.sqlite');
  fs.writeFileSync(file, 'module data', { mode: 0o600 });
  const context = createLinuxDataPathTrustContext({
    serviceUser: 'service',
    serviceGroup: 'entry-test',
    fsApi: f.fsApi,
    runner: f.runner,
    platform: 'linux',
  });
  assert.equal(context.serviceUid, f.uid);
  const result = context.inspectObject({
    target: file,
    stat: fs.lstatSync(file),
    objectType: 'file',
  });
  assert.equal(result.objectType, 'file');
  assert.equal(result.target, file);
});


test('does not allow callers to apply sticky exceptions to arbitrary Linux directories', (t) => {
  const f = fixture(t);
  const stat = {
    uid: 0, gid: f.gid, mode: 0o041777,
    isDirectory: () => true,
    isFile: () => false,
    isSymbolicLink: () => false,
  };
  assert.throws(() => inspectLinuxDataPathObject({
    target: '/var/lib/entry',
    stat,
    objectType: 'directory',
    serviceUid: f.uid,
    serviceGid: f.gid,
    assertTrustedGroup: () => {},
    runner: f.runner,
    approvedStickyAncestor: true,
  }), /Sticky shared-ancestor exception is not valid/);
});


linuxTest('batches Linux ACL inspection and binds every ACL block to its exact path', (t) => {
  const f = fixture(t);
  const targets = [path.join(f.target, 'first file.db'), path.join(f.target, 'second.db')];
  for (const target of targets) fs.writeFileSync(target, 'db', { mode: 0o600 });
  const objects = targets.map((target) => ({
    target,
    stat: fs.lstatSync(target),
    objectType: 'file',
  }));
  const calls = [];
  const runner = (command, args, options) => {
    calls.push({ command, args, options });
    const requested = args.slice(args.indexOf('--') + 1);
    return {
      status: 0,
      stdout: requested.map((target) => '# file: ' + target
        + '\\n# owner: ' + f.uid + '\\n# group: ' + f.gid
        + '\\nuser::rw-\\ngroup::---\\nother::---\\n').join('\\n'),
    };
  };
  const result = inspectLinuxDataPathObjects({
    objects,
    serviceUid: f.uid,
    serviceGid: f.gid,
    assertTrustedGroup: () => {},
    runner,
  });
  assert.equal(result.length, 2);
  assert.deepEqual(result.map((item) => item.target), targets);
  assert.ok(result.every((item) => item.verified === true));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'getfacl');
  assert.deepEqual(calls[0].args.slice(0, 4), ['-p', '-n', '-E', '--']);
});

linuxTest('chunks large Linux ACL batches within the bounded path and argument budget', (t) => {
  const f = fixture(t);
  const objects = [];
  for (let index = 0; index < 70; index += 1) {
    const target = path.join(f.target, 'file-' + String(index).padStart(3, '0'));
    fs.writeFileSync(target, 'db', { mode: 0o600 });
    objects.push({ target, stat: fs.lstatSync(target), objectType: 'file' });
  }
  let calls = 0;
  const runner = (command, args) => {
    calls += 1;
    const requested = args.slice(args.indexOf('--') + 1);
    return {
      status: 0,
      stdout: requested.map((target) => '# file: ' + target
        + '\\nuser::rw-\\ngroup::---\\nother::---\\n').join('\\n'),
    };
  };
  const result = inspectLinuxDataPathObjects({
    objects, serviceUid: f.uid, serviceGid: f.gid,
    assertTrustedGroup: () => {}, runner,
  });
  assert.equal(result.length, 70);
  assert.equal(calls, 3, '70 objects should be split into 32/32/6 bounded subprocess batches');
});

linuxTest('fails closed when a Linux ACL batch omits a requested file header', (t) => {
  const f = fixture(t);
  const targets = [path.join(f.target, 'first.db'), path.join(f.target, 'second.db')];
  for (const target of targets) fs.writeFileSync(target, 'db', { mode: 0o600 });
  const objects = targets.map((target) => ({ target, stat: fs.lstatSync(target), objectType: 'file' }));
  const runner = () => ({
    status: 0,
    stdout: '# file: ' + targets[0] + '\\nuser::rw-\\ngroup::---\\nother::---\\n',
  });
  assert.throws(() => inspectLinuxDataPathObjects({
    objects, serviceUid: f.uid, serviceGid: f.gid,
    assertTrustedGroup: () => {}, runner,
  }), /did not contain exactly one result for every requested path/);
});

linuxTest('fails closed when a batched Linux ACL grants write to an untrusted UID', (t) => {
  const f = fixture(t);
  const target = path.join(f.target, 'untrusted.db');
  fs.writeFileSync(target, 'db', { mode: 0o600 });
  const runner = () => ({
    status: 0,
    stdout: '# file: ' + target + '\\nuser::rw-\\nuser:2002:rw-\\ngroup::---\\nmask::rw-\\nother::---\\n',
  });
  assert.throws(() => inspectLinuxDataPathObjects({
    objects: [{ target, stat: fs.lstatSync(target), objectType: 'file' }],
    serviceUid: f.uid,
    serviceGid: f.gid,
    assertTrustedGroup: () => {},
    runner,
  }), /untrusted user/);
});
