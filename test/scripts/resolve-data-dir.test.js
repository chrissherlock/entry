import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { resolveDataDirectory } from '../../scripts/resolve-data-dir.mjs';

test('explicit --data-dir overrides DATA_DIR and DB_PATH', () => {
  const root = path.join(os.tmpdir(), 'entry install');
  assert.equal(
    resolveDataDirectory({
      installDir: root,
      envSettings: { DATA_DIR: '/configured/data', DB_PATH: '/legacy/catalog.db' },
      dataDirOverride: 'chosen data',
    }),
    path.join(root, 'chosen data'),
  );
});

test('existing DATA_DIR takes precedence over legacy DB_PATH', () => {
  assert.equal(
    resolveDataDirectory({
      installDir: '/opt/entry',
      envSettings: { DATA_DIR: 'operator data', DB_PATH: '/legacy/catalog.db' },
    }),
    '/opt/entry/operator data',
  );
});

test('legacy DB_PATH resolves to its parent directory', () => {
  assert.equal(
    resolveDataDirectory({
      installDir: '/opt/entry',
      envSettings: { DB_PATH: '../shared data/catalog.db' },
    }),
    '/opt/shared data',
  );
});

test('non-system-wide default matches application DEFAULT_DATA_DIR under repository root', () => {
  assert.equal(
    resolveDataDirectory({ installDir: '/opt/entry' }),
    '/opt/entry/src/data',
  );
});


test('system-wide default is /var/lib/entry when no explicit setting is present', () => {
  assert.equal(
    resolveDataDirectory({ installDir: '/opt/entry', systemWide: true }),
    '/var/lib/entry',
  );
});

test('system-wide mode preserves explicit DATA_DIR and legacy DB_PATH precedence', () => {
  assert.equal(
    resolveDataDirectory({ installDir: '/opt/entry', systemWide: true, envSettings: { DATA_DIR: '/srv/entry-data' } }),
    '/srv/entry-data',
  );
  assert.equal(
    resolveDataDirectory({ installDir: '/opt/entry', systemWide: true, envSettings: { DB_PATH: '/srv/entry/catalog.db' } }),
    '/srv/entry',
  );
  assert.equal(
    resolveDataDirectory({ installDir: '/opt/entry', systemWide: true, dataDirOverride: '/mnt/entry-data' }),
    '/mnt/entry-data',
  );
});

test('absolute paths are preserved and relative paths use install directory as base', () => {
  assert.equal(
    resolveDataDirectory({ installDir: '/opt/entry', envSettings: { DATA_DIR: '/var/lib/entry data' } }),
    '/var/lib/entry data',
  );
  assert.equal(
    resolveDataDirectory({ installDir: '/opt/entry', envSettings: { DATA_DIR: 'var/lib/entry data' } }),
    '/opt/entry/var/lib/entry data',
  );
});

test('rejects empty, control-character and filesystem-root path values', () => {
  for (const envSettings of [
    { DATA_DIR: '' },
    { DATA_DIR: '  ' },
    { DATA_DIR: '/var/lib/entry\nunsafe' },
    { DATA_DIR: '/' },
    { DB_PATH: '/' },
  ]) {
    assert.throws(() => resolveDataDirectory({ installDir: '/opt/entry', envSettings }));
  }
  assert.throws(() => resolveDataDirectory({ installDir: '/opt/entry', dataDirOverride: '' }));
});

test('CLI reads .env without executing it and emits one absolute path', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry resolver install '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const envFile = path.join(root, '.env');
  fs.writeFileSync(envFile, "DATA_DIR='relative data'\n");
  const script = fileURLToPath(new URL('../../scripts/resolve-data-dir.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [
    script, '--install-dir', root, '--environment-file', envFile,
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, path.join(root, 'relative data') + '\n');
});


test('CLI treats shell substitutions in quoted .env values as literal path text', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry resolver literal '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const marker = path.join(root, 'executed');
  const envFile = path.join(root, '.env');
  const literal = `$(touch ${marker})`;
  fs.writeFileSync(envFile, `DATA_DIR='${literal}'\n`);
  const script = fileURLToPath(new URL('../../scripts/resolve-data-dir.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [
    script, '--install-dir', root, '--environment-file', envFile,
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, path.join(root, literal) + '\n');
  assert.equal(fs.existsSync(marker), false);
});

test('CLI rejects malformed path assignments without producing a path', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry resolver malformed '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const envFile = path.join(root, '.env');
  fs.writeFileSync(envFile, "DATA_DIR='one'\nDATA_DIR='two'\n");
  const script = fileURLToPath(new URL('../../scripts/resolve-data-dir.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [
    script, '--install-dir', root, '--environment-file', envFile,
  ], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /duplicate DATA_DIR/);
});
