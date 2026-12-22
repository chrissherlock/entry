import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { updateEnvFile } from '../../scripts/update-env-file.mjs';

function withTempDir(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-env-update-'));
  try { run(directory); } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

test('creates a restrictive environment file with defaults and explicit overrides', () => {
  withTempDir((directory) => {
    const file = path.join(directory, '.env');
    updateEnvFile(file, { PORT: '4310' }, {
      defaults: { NODE_ENV: 'production', PORT: '3000', HOST: '127.0.0.1', NODE_BIN: '/opt/Node 26/bin/node' },
    });
    const content = fs.readFileSync(file, 'utf8');
    assert.match(content, /NODE_ENV='production'/);
    assert.match(content, /PORT='4310'/);
    assert.match(content, /HOST='127\.0\.0\.1'/);
    assert.match(content, /NODE_BIN='\/opt\/Node 26\/bin\/node'/);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  });
});

test('updates only requested keys, retaining secrets, unknown keys, comments and file mode', () => {
  withTempDir((directory) => {
    const file = path.join(directory, '.env');
    fs.writeFileSync(file, [
      '# operator configuration',
      'NODE_ENV=production',
      'PORT=3000',
      'PORT=3001',
      'ENTRY_INTERNAL_DISPATCH_SECRET=keep-this-secret',
      'FUTURE_SETTING="preserve me"',
      '',
    ].join('\n'), { mode: 0o640 });

    updateEnvFile(file, { PORT: '4400', HOST: "local'host" }, {
      defaults: { NODE_ENV: 'ignored-default' },
    });

    const content = fs.readFileSync(file, 'utf8');
    assert.equal((content.match(/PORT='4400'/g) ?? []).length, 2);
    assert.match(content, /NODE_ENV=production/);
    assert.match(content, /ENTRY_INTERNAL_DISPATCH_SECRET=keep-this-secret/);
    assert.match(content, /FUTURE_SETTING="preserve me"/);
    assert.ok(content.includes("HOST='local'\\''host'"));
    assert.equal(fs.statSync(file).mode & 0o777, 0o640);
  });
});

test('a failed atomic rename leaves the previous file intact and removes the temporary file', () => {
  withTempDir((directory) => {
    const file = path.join(directory, '.env');
    fs.writeFileSync(file, 'PORT=3000\n', { mode: 0o600 });
    assert.throws(() => updateEnvFile(file, { PORT: '5000' }, {
      rename() { throw new Error('simulated rename failure'); },
    }), /simulated rename failure/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'PORT=3000\n');
    assert.deepEqual(fs.readdirSync(directory), ['.env']);
  });
});

test('refuses to replace a symlinked environment file', () => {
  withTempDir((directory) => {
    const target = path.join(directory, 'real.env');
    const link = path.join(directory, '.env');
    fs.writeFileSync(target, 'PORT=3000\n');
    fs.symlinkSync(target, link);
    assert.throws(() => updateEnvFile(link, { PORT: '5000' }), /non-regular environment file/);
    assert.equal(fs.readFileSync(target, 'utf8'), 'PORT=3000\n');
  });
});

test('adds new keys on a separate line when the existing file has no trailing newline', () => {
  withTempDir((directory) => {
    const file = path.join(directory, '.env');
    fs.writeFileSync(file, 'KEEP=unchanged');
    updateEnvFile(file, { PORT: '3000' });
    assert.equal(fs.readFileSync(file, 'utf8'), "KEEP=unchanged\nPORT='3000'\n");
  });
});
