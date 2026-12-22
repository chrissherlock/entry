import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const serviceScript = path.join(root, 'scripts/install-service.sh');
const installerScript = fs.readFileSync(path.join(root, 'scripts/install-entry.sh'), 'utf8');
const template = fs.readFileSync(path.join(root, 'deploy/systemd/entry-system.service'), 'utf8');

test('system-wide installer passes its resolved data directory to service installation', () => {
  assert.match(installerScript, /install-service\.sh" --system --data-dir "\$DATA_DIR"/);
});

test('systemd unit uses one data-directory placeholder for environment and sandbox', () => {
  assert.match(template, /^Environment=DATA_DIR=__DATA_DIR__$/m);
  assert.match(template, /^ReadWritePaths=__DATA_DIR__$/m);
  assert.doesNotMatch(template, /ReadWritePaths=__REPO_DIR__\/data/);
});

test('system-wide dry-run renders an external data path with spaces identically in environment and sandbox', { skip: process.platform !== 'linux' }, (t) => {
  const dataDir = path.join(os.tmpdir(), 'Entry Data & Attachments');
  const result = spawnSync('bash', [serviceScript, '--system', '--dry-run', '--data-dir', dataDir], {
    encoding: 'utf8',
    env: { ...process.env, SUDO_USER: process.env.USER || 'nobody' },
  });
  assert.equal(result.status, 0, result.stderr);
  const escaped = dataDir.replace(/ /g, '\\x20');
  assert.ok(result.stdout.includes('Environment=DATA_DIR=' + escaped));
  assert.ok(result.stdout.includes('ReadWritePaths=' + escaped));
  assert.doesNotMatch(result.stdout, /__DATA_DIR__/);
});


test('system-wide dry-run renders the application default when no data path is configured', { skip: process.platform !== 'linux' }, (t) => {
  const installDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-system-default-'));
  t.after(() => fs.rmSync(installDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(installDir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(installDir, 'deploy', 'systemd'), { recursive: true });
  fs.copyFileSync(serviceScript, path.join(installDir, 'scripts', 'install-service.sh'));
  fs.copyFileSync(path.join(root, 'scripts/resolve-data-dir.mjs'), path.join(installDir, 'scripts/resolve-data-dir.mjs'));
  fs.copyFileSync(path.join(root, 'scripts/read-env-file.mjs'), path.join(installDir, 'scripts/read-env-file.mjs'));
  fs.copyFileSync(path.join(root, 'deploy/systemd/entry-system.service'), path.join(installDir, 'deploy/systemd/entry-system.service'));

  const result = spawnSync('bash', [path.join(installDir, 'scripts/install-service.sh'), '--system', '--dry-run'], {
    encoding: 'utf8',
    env: { ...process.env, SUDO_USER: process.env.USER || 'nobody' },
  });
  assert.equal(result.status, 0, result.stderr);
  const expected = path.join(installDir, 'src', 'data');
  assert.ok(result.stdout.includes('Environment=DATA_DIR=' + expected));
  assert.ok(result.stdout.includes('ReadWritePaths=' + expected));
  assert.doesNotMatch(result.stdout, /__DATA_DIR__/);
});

test('user service dry-run works without a system-wide data-directory argument', { skip: process.platform !== 'linux' }, () => {
  const result = spawnSync('bash', [serviceScript, '--dry-run'], {
    encoding: 'utf8',
    env: { ...process.env, SUDO_USER: '' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /__[A-Z_]+__/);
});
