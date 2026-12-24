import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifySystemServiceAccess } from '../../scripts/verify-system-service-access.mjs';

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-service-access-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.mkdirSync(path.join(root, 'data'));
  const launcher = path.join(root, 'scripts/start-entry.sh');
  const packageJson = path.join(root, 'package.json');
  const environmentFile = path.join(root, 'entry.env');
  fs.writeFileSync(launcher, '#!/bin/sh\n', { mode: 0o750 });
  fs.writeFileSync(packageJson, '{}\n', { mode: 0o640 });
  fs.writeFileSync(environmentFile, 'PORT=3000\n', { mode: 0o640 });
  return {
    installRoot: root, launcher, packageJson, dependencies: path.join(root, 'node_modules'),
    environmentFile, dataDirectory: path.join(root, 'data'),
    serviceUser: os.userInfo().username,
    serviceGroup: spawnSync('id', ['-gn'], { encoding: 'utf8' }).stdout.trim(),
  };
}

test('dry-run reports service identity and all paths without probing or mutating', (t) => {
  const args = fixture(t); let called = false;
  const report = verifySystemServiceAccess({ ...args, dryRun: true, runAsService: () => { called = true; } });
  assert.equal(called, false); assert.equal(report.verified, false);
  assert.equal(report.serviceUser, args.serviceUser); assert.equal(report.serviceGroup, args.serviceGroup);
  assert.equal(report.installRoot, args.installRoot); assert.equal(report.environmentFile, args.environmentFile);
  assert.equal(report.dataDirectory, args.dataDirectory); assert.equal(fs.readdirSync(args.dataDirectory).length, 0);
});

test('successful identity probe covers launcher, dependencies, environment and writable state', (t) => {
  const args = fixture(t); let received;
  const report = verifySystemServiceAccess({ ...args, runAsService: (input) => { received = input; return { status: 0 }; } });
  assert.equal(report.verified, true);
  assert.equal(received.serviceUser, args.serviceUser); assert.deepEqual(received.paths, {
    installRoot: args.installRoot, launcher: args.launcher, packageJson: args.packageJson,
    dependencies: args.dependencies, environmentFile: args.environmentFile, dataDirectory: args.dataDirectory,
  });
});

test('failed access probe refuses installation without exposing command output or secrets', (t) => {
  const args = fixture(t);
  assert.throws(() => verifySystemServiceAccess({
    ...args, runAsService: () => ({ status: 1, stderr: 'private environment contents' }),
  }), (error) => {
    assert.match(error.message, /cannot access one or more required runtime paths/);
    assert.doesNotMatch(error.message, /private environment contents/); return true;
  });
});

test('missing launcher, unreadable runtime file and invalid dependency path fail closed', (t) => {
  const args = fixture(t); fs.unlinkSync(args.launcher);
  assert.throws(() => verifySystemServiceAccess({ ...args, runAsService: () => ({ status: 0 }) }), /Runtime launcher is missing/);
  const second = fixture(t); let probedEnvironment;
  assert.throws(() => verifySystemServiceAccess({
    ...second,
    runAsService: ({ paths }) => { probedEnvironment = paths.environmentFile; return { status: 1 }; },
  }), /cannot access one or more required runtime paths/);
  assert.equal(probedEnvironment, second.environmentFile);
  const third = fixture(t); fs.rmSync(third.dependencies, { recursive: true }); fs.writeFileSync(third.dependencies, 'not a directory');
  assert.throws(() => verifySystemServiceAccess({ ...third, runAsService: () => ({ status: 0 }) }), /Dependency directory is not a directory/);
});

test('service installer runs access preflight before unit write, daemon-reload and enable', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const source = fs.readFileSync(path.join(root, 'scripts/install-service.sh'), 'utf8');
  const preflight = source.indexOf('verify-system-service-access.mjs');
  const unitWrite = source.indexOf('> "$UNIT_DEST"', preflight);
  const daemonReload = source.indexOf('systemctl daemon-reload', preflight);
  const enable = source.indexOf('systemctl enable --now entry.service', preflight);
  assert.ok(preflight >= 0 && unitWrite > preflight && daemonReload > preflight && enable > preflight);
  assert.ok(source.includes('--service-user "$SVC_USER"'));
  assert.ok(source.includes('--service-group "$SVC_GROUP"'));
  assert.ok(source.includes('verify-system-service-access.mjs'));
  assert.ok(source.includes('--dry-run'));
});
