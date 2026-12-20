import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resetScript = path.join(repoRoot, 'scripts/reset-alpha-development.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'entry-reset-mode-'));
const resetEnv = (dataDir, overrides = {}) => ({
  ...process.env,
  DATA_DIR: dataDir,
  ENTRY_DEV_RESET_DATA_DIR: dataDir,
  NODE_ENV: 'development',
  ENTRY_RELEASE_CHANNEL: 'alpha',
  ENTRY_ALLOW_DESTRUCTIVE_RESET: '1',
  ...overrides,
});
function runReset(dataDir, args = [], overrides = {}) {
  return spawnSync(process.execPath, [resetScript, ...args], {
    cwd: repoRoot,
    env: resetEnv(dataDir, overrides),
    encoding: 'utf8',
    input: '',
  });
}
function seedProdCatalog(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'catalog.db'));
  try {
    db.exec(`CREATE TABLE systems (id INTEGER PRIMARY KEY, name TEXT, slug TEXT, environment TEXT);
      INSERT INTO systems(name, slug, environment) VALUES ('Laptop PROD', 'laptop-prod', 'prod');`);
  } finally {
    db.close();
  }
}

test('reset refuses unless alpha development runtime and destructive opt-in are all explicit', (t) => {
  for (const [label, overrides] of [
    ['production NODE_ENV', { NODE_ENV: 'production' }],
    ['non-alpha release channel', { ENTRY_RELEASE_CHANNEL: 'stable' }],
    ['missing destructive opt-in', { ENTRY_ALLOW_DESTRUCTIVE_RESET: '0' }],
  ]) {
    const dir = tmp();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, 'keep.txt'), 'must survive');
    const result = runReset(dir, ['--include-prod', '--yes'], overrides);
    assert.notEqual(result.status, 0, label);
    assert.match(result.stderr, /REFUSED/);
    assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'must survive');
  }
});

test('reset rejects unknown options and requires the explicit whole-installation --include-prod flag', (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'safe');
  const unknown = runReset(dir, ['--wipe-everything', '--include-prod', '--yes']);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /Unknown option/);
  const missingInclude = runReset(dir, ['--yes']);
  assert.notEqual(missingInclude.status, 0);
  assert.match(missingInclude.stderr, /requires the explicit --include-prod/);
  assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'safe');
});

test('reset requires --include-prod when a PROD-stage system exists', (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  seedProdCatalog(dir);
  const result = runReset(dir, ['--yes']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Found 1 PROD-stage system/);
  assert.equal(fs.existsSync(path.join(dir, 'catalog.db')), true);
});

test('reset refuses an unapproved custom data directory without touching it', (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'safe');
  const env = resetEnv(dir);
  delete env.ENTRY_DEV_RESET_DATA_DIR;
  const result = spawnSync(process.execPath, [resetScript, '--include-prod', '--yes'], {
    cwd: repoRoot, env, encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /not the default data directory/);
  assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'safe');
});

test('successful reset recreates exactly one blank default DEV system in the approved disposable directory', (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'old-data.txt'), 'discard me');
  const result = runReset(dir, ['--include-prod', '--yes']);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(fs.existsSync(path.join(dir, 'old-data.txt')), false);
  const db = new DatabaseSync(path.join(dir, 'catalog.db'), { readOnly: true });
  try {
    const systems = db.prepare('SELECT id, name, environment, currency, accounting_method FROM systems').all();
    assert.equal(systems.length, 1);
    assert.equal(systems[0].name, 'Development');
    assert.equal(systems[0].environment, 'dev');
    assert.equal(systems[0].currency, 'AUD');
    assert.equal(systems[0].accounting_method, 'accrual');
    const settings = db.prepare('SELECT default_system_id FROM catalog_settings WHERE id = 1').get();
    assert.equal(Number(settings.default_system_id), Number(systems[0].id));
  } finally {
    db.close();
  }
});

function makeScriptFixture(t) {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'scripts');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(scripts, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  return { root, scripts, bin };
}

test('runtime mode switch persists development/production selection and reports it accurately', (t) => {
  const f = makeScriptFixture(t);
  fs.copyFileSync(path.join(repoRoot, 'scripts/set-runtime-mode.sh'), path.join(f.scripts, 'set-runtime-mode.sh'));
  fs.writeFileSync(path.join(f.scripts, 'entry-ctl.sh'), '#!/usr/bin/env bash\necho stop >> "$FIXTURE_LOG"\n');
  fs.chmodSync(path.join(f.scripts, 'entry-ctl.sh'), 0o755);
  const env = { ...process.env, FIXTURE_LOG: path.join(f.root, 'stops.log') };
  const run = (mode) => spawnSync('bash', [path.join(f.scripts, 'set-runtime-mode.sh'), mode], { cwd: f.root, env, encoding: 'utf8' });
  assert.equal(run('development').status, 0);
  assert.equal(fs.readFileSync(path.join(f.root, '.entry-runtime-mode'), 'utf8').trim(), 'development');
  let status = spawnSync('bash', [path.join(f.scripts, 'set-runtime-mode.sh'), 'status'], { cwd: f.root, env, encoding: 'utf8' });
  assert.equal(status.status, 0);
  assert.match(status.stdout, /Entry runtime mode: development/);
  assert.match(status.stdout, /ENTRY_ALLOW_DESTRUCTIVE_RESET=1/);
  assert.equal(run('production').status, 0);
  assert.equal(fs.readFileSync(path.join(f.root, '.entry-runtime-mode'), 'utf8').trim(), 'production');
  status = spawnSync('bash', [path.join(f.scripts, 'set-runtime-mode.sh'), 'status'], { cwd: f.root, env, encoding: 'utf8' });
  assert.equal(status.status, 0);
  assert.match(status.stdout, /Entry runtime mode: production/);
  assert.match(status.stdout, /ENTRY_ALLOW_DESTRUCTIVE_RESET=0/);
  assert.equal(fs.readFileSync(env.FIXTURE_LOG, 'utf8').trim().split('\n').length, 2);
});

test('runtime mode status rejects a corrupt mode file rather than silently reporting production', (t) => {
  const f = makeScriptFixture(t);
  fs.copyFileSync(path.join(repoRoot, 'scripts/set-runtime-mode.sh'), path.join(f.scripts, 'set-runtime-mode.sh'));
  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'maybe');
  const result = spawnSync('bash', [path.join(f.scripts, 'set-runtime-mode.sh'), 'status'], { cwd: f.root, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Invalid runtime mode/);
});

test('run-entry applies the saved mode and defaults a missing mode file to non-development', (t) => {
  const f = makeScriptFixture(t);
  fs.copyFileSync(path.join(repoRoot, 'scripts/run-entry.sh'), path.join(f.scripts, 'run-entry.sh'));
  const nodeStub = path.join(f.bin, 'node');
  fs.writeFileSync(nodeStub, '#!/usr/bin/env bash\nprintf "%s|%s|%s" "$NODE_ENV" "$ENTRY_RELEASE_CHANNEL" "$ENTRY_ALLOW_DESTRUCTIVE_RESET" > "$MODE_CAPTURE"\n');
  fs.chmodSync(nodeStub, 0o755);
  const env = { ...process.env, PATH: `${f.bin}:${process.env.PATH}`, MODE_CAPTURE: path.join(f.root, 'capture') };
  let result = spawnSync('bash', [path.join(f.scripts, 'run-entry.sh')], { cwd: f.root, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(env.MODE_CAPTURE, 'utf8'), 'production|alpha|0');
  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'development');
  result = spawnSync('bash', [path.join(f.scripts, 'run-entry.sh')], { cwd: f.root, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(env.MODE_CAPTURE, 'utf8'), 'development|alpha|1');
  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'unknown');
  result = spawnSync('bash', [path.join(f.scripts, 'run-entry.sh')], { cwd: f.root, env, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Invalid .entry-runtime-mode/);
});

test('dev-reset refuses production mode before stopping the managed service', (t) => {
  const f = makeScriptFixture(t);
  fs.copyFileSync(path.join(repoRoot, 'scripts/dev-reset.sh'), path.join(f.scripts, 'dev-reset.sh'));
  fs.writeFileSync(path.join(f.scripts, 'entry-ctl.sh'), '#!/usr/bin/env bash\necho stopped >> "$FIXTURE_LOG"\n');
  fs.chmodSync(path.join(f.scripts, 'entry-ctl.sh'), 0o755);
  const log = path.join(f.root, 'actions.log');
  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'production');
  const env = { ...process.env, FIXTURE_LOG: log };
  const result = spawnSync('bash', [path.join(f.scripts, 'dev-reset.sh'), '--include-prod', '--yes'], {
    cwd: f.root, env, encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /not started in development mode|Invalid runtime mode/);
  assert.equal(fs.existsSync(log), false);
});

test('dev-reset stops the service and passes explicit alpha development guards only in development mode', (t) => {
  const f = makeScriptFixture(t);
  fs.copyFileSync(path.join(repoRoot, 'scripts/dev-reset.sh'), path.join(f.scripts, 'dev-reset.sh'));
  fs.writeFileSync(path.join(f.scripts, 'entry-ctl.sh'), '#!/usr/bin/env bash\necho stopped >> "$FIXTURE_LOG"\n');
  fs.chmodSync(path.join(f.scripts, 'entry-ctl.sh'), 0o755);
  const nodeStub = path.join(f.bin, 'node');
  fs.writeFileSync(nodeStub, '#!/usr/bin/env bash\nprintf "%s|%s|%s|%s" "$NODE_ENV" "$ENTRY_RELEASE_CHANNEL" "$ENTRY_ALLOW_DESTRUCTIVE_RESET" "$*" > "$RESET_CAPTURE"\n');
  fs.chmodSync(nodeStub, 0o755);
  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'development');
  const env = { ...process.env, PATH: `${f.bin}:${process.env.PATH}`, FIXTURE_LOG: path.join(f.root, 'actions.log'), RESET_CAPTURE: path.join(f.root, 'reset-capture') };
  const result = spawnSync('bash', [path.join(f.scripts, 'dev-reset.sh'), '--include-prod', '--yes'], { cwd: f.root, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(env.FIXTURE_LOG, 'utf8').trim(), 'stopped');
  assert.equal(fs.readFileSync(env.RESET_CAPTURE, 'utf8'), 'development|alpha|1|'+path.join(f.scripts, 'reset-alpha-development.js')+' --include-prod --yes');
});
