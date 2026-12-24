import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderHelp } from '../../../scripts/help.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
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
  fs.copyFileSync(path.join(repoRoot, 'scripts/start-entry.sh'), path.join(f.scripts, 'start-entry.sh'));
  fs.copyFileSync(path.join(repoRoot, 'scripts/load-entry-environment.sh'), path.join(f.scripts, 'load-entry-environment.sh'));
  fs.mkdirSync(path.join(f.root, 'node_modules'));
  fs.mkdirSync(path.join(f.root, 'src'));
  const stub = path.join(f.bin, 'node');
  fs.writeFileSync(stub, '#!/usr/bin/env bash\nprintf "%s|%s|%s" "$NODE_ENV" "$ENTRY_RELEASE_CHANNEL" "$ENTRY_ALLOW_DESTRUCTIVE_RESET" > "$MODE_CAPTURE"\n');
  fs.chmodSync(stub, 0o755);
  const env = { ...process.env, PATH: `${f.bin}:${process.env.PATH}`, MODE_CAPTURE: path.join(f.root, 'capture') };
  delete env.NODE_ENV;
  delete env.ENTRY_RELEASE_CHANNEL;
  delete env.ENTRY_ALLOW_DESTRUCTIVE_RESET;
  delete env.ENTRY_ENV_FILE;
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


test('npm help lists package scripts and reads runtime mode without modifying files', (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
    name: 'entry',
    description: '',
    scripts: {
      start: 'node src/index.js',
      'mode:dev': 'bash scripts/set-runtime-mode.sh development',
      'dev:reset': 'bash scripts/dev-reset.sh',
      'test:sample': 'node --test',
      help: 'node scripts/help.js',
    },
  }));
  const before = fs.readFileSync(path.join(f.root, 'package.json'), 'utf8');
  let output = renderHelp(f.root);
  assert.match(output, /Runtime mode: production \(default; no mode file\)/);
  assert.match(output, /Destructive reset guard: disabled/);
  assert.match(output, /npm start/);
  assert.match(output, /npm run mode:dev/);
  assert.match(output, /npm run dev:reset/);
  assert.match(output, /npm run test:sample/);
  assert.match(output, /permanently deletes the Catalog/);
  assert.equal(fs.existsSync(path.join(f.root, '.entry-runtime-mode')), false);
  assert.equal(fs.readFileSync(path.join(f.root, 'package.json'), 'utf8'), before);

  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'development');
  output = renderHelp(f.root);
  assert.match(output, /Runtime mode: development/);
  assert.match(output, /Destructive reset guard: enabled/);
  assert.equal(fs.readFileSync(path.join(f.root, '.entry-runtime-mode'), 'utf8'), 'development');

  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'corrupt');
  output = renderHelp(f.root);
  assert.match(output, /Runtime mode: INVALID VALUE/);
  assert.match(output, /Destructive reset guard: disabled/);
  assert.equal(fs.readFileSync(path.join(f.root, '.entry-runtime-mode'), 'utf8'), 'corrupt');
});
