import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'entry-mode-test-'));
function fixture(t) {
  const root = tmp(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'scripts'), bin = path.join(root, 'bin');
  fs.mkdirSync(scripts, { recursive: true }); fs.mkdirSync(bin, { recursive: true });
  return { root, scripts, bin };
}

test('mode switch persists development and production and status reports effective safeguards', (t) => {
  const f = fixture(t);
  fs.copyFileSync(path.join(repoRoot, 'scripts/set-runtime-mode.sh'), path.join(f.scripts, 'set-runtime-mode.sh'));
  fs.writeFileSync(path.join(f.scripts, 'entry-ctl.sh'), '#!/usr/bin/env bash\necho stop >> "$FIXTURE_LOG"\n');
  fs.chmodSync(path.join(f.scripts, 'entry-ctl.sh'), 0o755);
  const env = { ...process.env, FIXTURE_LOG: path.join(f.root, 'stops.log') };
  const run = (mode) => spawnSync('bash', [path.join(f.scripts, 'set-runtime-mode.sh'), mode], { cwd: f.root, env, encoding: 'utf8' });
  assert.equal(run('development').status, 0);
  assert.equal(fs.readFileSync(path.join(f.root, '.entry-runtime-mode'), 'utf8').trim(), 'development');
  let status = spawnSync('bash', [path.join(f.scripts, 'set-runtime-mode.sh'), 'status'], { cwd: f.root, env, encoding: 'utf8' });
  assert.equal(status.status, 0); assert.match(status.stdout, /Entry runtime mode: development/);
  assert.match(status.stdout, /ENTRY_ALLOW_DESTRUCTIVE_RESET=1/);
  assert.equal(run('production').status, 0);
  assert.equal(fs.readFileSync(path.join(f.root, '.entry-runtime-mode'), 'utf8').trim(), 'production');
  status = spawnSync('bash', [path.join(f.scripts, 'set-runtime-mode.sh'), 'status'], { cwd: f.root, env, encoding: 'utf8' });
  assert.equal(status.status, 0); assert.match(status.stdout, /Entry runtime mode: production/);
  assert.match(status.stdout, /ENTRY_ALLOW_DESTRUCTIVE_RESET=0/);
  assert.equal(fs.readFileSync(env.FIXTURE_LOG, 'utf8').trim().split('\n').length, 2);
});

test('mode status rejects corrupt saved values', (t) => {
  const f = fixture(t);
  fs.copyFileSync(path.join(repoRoot, 'scripts/set-runtime-mode.sh'), path.join(f.scripts, 'set-runtime-mode.sh'));
  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'maybe');
  const result = spawnSync('bash', [path.join(f.scripts, 'set-runtime-mode.sh'), 'status'], { cwd: f.root, encoding: 'utf8' });
  assert.notEqual(result.status, 0); assert.match(result.stderr, /Invalid runtime mode/);
});

test('run-entry maps saved development/production modes and defaults safely to production', (t) => {
  const f = fixture(t);
  fs.copyFileSync(path.join(repoRoot, 'scripts/run-entry.sh'), path.join(f.scripts, 'run-entry.sh'));
  const stub = path.join(f.bin, 'node');
  fs.writeFileSync(stub, '#!/usr/bin/env bash\nprintf "%s|%s|%s" "$NODE_ENV" "$ENTRY_RELEASE_CHANNEL" "$ENTRY_ALLOW_DESTRUCTIVE_RESET" > "$MODE_CAPTURE"\n');
  fs.chmodSync(stub, 0o755);
  const env = { ...process.env, PATH: `${f.bin}:${process.env.PATH}`, MODE_CAPTURE: path.join(f.root, 'capture') };
  let result = spawnSync('bash', [path.join(f.scripts, 'run-entry.sh')], { cwd: f.root, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr); assert.equal(fs.readFileSync(env.MODE_CAPTURE, 'utf8'), 'production|alpha|0');
  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'development');
  result = spawnSync('bash', [path.join(f.scripts, 'run-entry.sh')], { cwd: f.root, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr); assert.equal(fs.readFileSync(env.MODE_CAPTURE, 'utf8'), 'development|alpha|1');
  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'unknown');
  result = spawnSync('bash', [path.join(f.scripts, 'run-entry.sh')], { cwd: f.root, env, encoding: 'utf8' });
  assert.notEqual(result.status, 0); assert.match(result.stderr, /Invalid .entry-runtime-mode/);
});

test('dev-reset refuses production before stopping the managed service', (t) => {
  const f = fixture(t);
  fs.copyFileSync(path.join(repoRoot, 'scripts/dev-reset.sh'), path.join(f.scripts, 'dev-reset.sh'));
  fs.writeFileSync(path.join(f.scripts, 'entry-ctl.sh'), '#!/usr/bin/env bash\necho stopped >> "$FIXTURE_LOG"\n');
  fs.chmodSync(path.join(f.scripts, 'entry-ctl.sh'), 0o755);
  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'production');
  const log = path.join(f.root, 'actions.log');
  const result = spawnSync('bash', [path.join(f.scripts, 'dev-reset.sh'), '--include-prod', '--yes'], {
    cwd: f.root, env: { ...process.env, FIXTURE_LOG: log }, encoding: 'utf8',
  });
  assert.notEqual(result.status, 0); assert.match(result.stderr, /not in development mode/);
  assert.equal(fs.existsSync(log), false);
});

test('dev-reset stops the service and supplies reset guards only in development mode', (t) => {
  const f = fixture(t);
  fs.copyFileSync(path.join(repoRoot, 'scripts/dev-reset.sh'), path.join(f.scripts, 'dev-reset.sh'));
  fs.writeFileSync(path.join(f.scripts, 'entry-ctl.sh'), '#!/usr/bin/env bash\necho stopped >> "$FIXTURE_LOG"\n');
  fs.chmodSync(path.join(f.scripts, 'entry-ctl.sh'), 0o755);
  const stub = path.join(f.bin, 'node');
  fs.writeFileSync(stub, '#!/usr/bin/env bash\nprintf "%s|%s|%s|%s" "$NODE_ENV" "$ENTRY_RELEASE_CHANNEL" "$ENTRY_ALLOW_DESTRUCTIVE_RESET" "$*" > "$RESET_CAPTURE"\n');
  fs.chmodSync(stub, 0o755);
  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'development');
  const env = { ...process.env, PATH: `${f.bin}:${process.env.PATH}`, FIXTURE_LOG: path.join(f.root, 'actions.log'), RESET_CAPTURE: path.join(f.root, 'reset-capture') };
  const result = spawnSync('bash', [path.join(f.scripts, 'dev-reset.sh'), '--include-prod', '--yes'], { cwd: f.root, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(env.FIXTURE_LOG, 'utf8').trim(), 'stopped');
  assert.equal(fs.readFileSync(env.RESET_CAPTURE, 'utf8'), 'development|alpha|1|' + path.join(f.scripts, 'reset-alpha-development.js') + ' --include-prod --yes');
});


test('npm help prints the command reference without changing runtime mode', (t) => {
  const f = fixture(t);
  const result = spawnSync(process.execPath, [path.join(repoRoot, 'scripts/help.js')], {
    cwd: f.root, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Runtime mode: production \(default; no mode file\)/);
  assert.match(result.stdout, /npm run mode:dev/);
  assert.match(result.stdout, /npm run dev:reset -- --include-prod/);
  assert.match(result.stdout, /permanently deletes the Catalog/);
  assert.equal(fs.existsSync(path.join(f.root, '.entry-runtime-mode')), false);
});
