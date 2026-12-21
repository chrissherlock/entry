import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const resetScript = path.join(repoRoot, 'scripts/reset-alpha-development.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'entry-reset-test-'));
const envFor = (dataDir, overrides = {}) => ({
  ...process.env, DATA_DIR: dataDir, ENTRY_DEV_RESET_DATA_DIR: dataDir,
  NODE_ENV: 'development', ENTRY_RELEASE_CHANNEL: 'alpha',
  ENTRY_ALLOW_DESTRUCTIVE_RESET: '1', ...overrides,
});
function runReset(dataDir, args = [], overrides = {}) {
  return spawnSync(process.execPath, [resetScript, ...args], {
    cwd: repoRoot, env: envFor(dataDir, overrides), encoding: 'utf8', input: '',
  });
}
function seedProdCatalog(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'catalog.db'));
  try {
    db.exec(`CREATE TABLE systems (id INTEGER PRIMARY KEY, name TEXT, slug TEXT, environment TEXT);
      INSERT INTO systems(name, slug, environment) VALUES ('Laptop PROD', 'laptop-prod', 'prod');`);
  } finally { db.close(); }
}

test('reset requires explicit alpha development mode and destructive opt-in', (t) => {
  for (const [label, overrides] of [
    ['production NODE_ENV', { NODE_ENV: 'production' }],
    ['non-alpha release channel', { ENTRY_RELEASE_CHANNEL: 'stable' }],
    ['missing destructive opt-in', { ENTRY_ALLOW_DESTRUCTIVE_RESET: '0' }],
  ]) {
    const dir = tmp(); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, 'keep.txt'), 'safe');
    const result = runReset(dir, ['--include-prod', '--yes'], overrides);
    assert.notEqual(result.status, 0, label);
    assert.match(result.stderr, /REFUSED/);
    assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'safe');
  }
});

test('reset rejects unknown options and requires --include-prod', (t) => {
  const dir = tmp(); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'safe');
  const unknown = runReset(dir, ['--wipe-everything', '--include-prod', '--yes']);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /Unknown option/);
  const missing = runReset(dir, ['--yes']);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /requires the explicit --include-prod/);
  assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'safe');
});

test('reset requires explicit --include-prod when a PROD-stage system exists', (t) => {
  const dir = tmp(); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  seedProdCatalog(dir);
  const result = runReset(dir, ['--yes']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Found 1 PROD-stage system/);
  assert.equal(fs.existsSync(path.join(dir, 'catalog.db')), true);
});

test('reset rejects unapproved custom data directories without touching them', (t) => {
  const dir = tmp(); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'safe');
  const env = envFor(dir); delete env.ENTRY_DEV_RESET_DATA_DIR;
  const result = spawnSync(process.execPath, [resetScript, '--include-prod', '--yes'], {
    cwd: repoRoot, env, encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /not the default data directory/);
  assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'safe');
});

test('approved reset recreates a blank default DEV system in the disposable data directory', (t) => {
  const dir = tmp(); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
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
  } finally { db.close(); }
});


test('reset refuses a symbolic-link data directory without deleting its target', (t) => {
  const target = tmp();
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  fs.writeFileSync(path.join(target, 'keep.txt'), 'safe');
  const linkParent = tmp();
  t.after(() => fs.rmSync(linkParent, { recursive: true, force: true }));
  const link = path.join(linkParent, 'data-link');
  fs.symlinkSync(target, link, 'dir');
  const result = runReset(link, ['--include-prod', '--yes']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /must not be a symbolic link/);
  assert.equal(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'safe');
});
