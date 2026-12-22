import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { decodeEnvValue, parseEnvPathSettings, parseEnvSettings, readEnvPathSettings, readEnvSettings } from '../../scripts/read-env-file.mjs';

test('decodes values emitted by update-env-file, including spaces and escaped single quotes', () => {
  assert.equal(decodeEnvValue("' /var/lib/entry data '", 'DATA_DIR'), ' /var/lib/entry data ');
  const escapedQuote = "'" + '/var/lib/entry' + "'" + String.fromCharCode(92) + "''" + "s data'";
  assert.equal(decodeEnvValue(escapedQuote, 'DATA_DIR'), "/var/lib/entry's data");
});

test('reads DATA_DIR while ignoring retired DB_PATH and unrelated entries', () => {
  const result = parseEnvPathSettings([
    '# operator config',
    "NODE_ENV='production'",
    "DATA_DIR='/var/lib/entry data'",
    "DB_PATH='/mnt/legacy data/catalog.db'",
    '',
  ].join('\n'));
  assert.deepEqual(result, {
    DATA_DIR: '/var/lib/entry data',
  });
});

test('rejects empty, unquoted, malformed and duplicate path assignments', () => {
  for (const content of [
    "DATA_DIR=''",
    'DATA_DIR=/var/lib/entry',
    "DATA_DIR='unterminated",
    "DATA_DIR='/one'\nDATA_DIR='/two'",
  ]) {
    assert.throws(() => parseEnvPathSettings(content));
  }
});

test('does not execute command substitutions or backticks in environment values', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-env-reader-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const marker = path.join(root, 'executed');
  const envFile = path.join(root, '.env');
  const tick = String.fromCharCode(96);
  const commandSubstitution = '$(touch ' + marker + ')';
  const backtickValue = tick + 'touch ' + marker + tick;
  fs.writeFileSync(envFile, "DATA_DIR='" + commandSubstitution + "'\nDB_PATH='" + backtickValue + "'\n");
  const result = readEnvPathSettings(envFile);
  assert.equal(result.DATA_DIR, commandSubstitution);
  assert.equal(Object.hasOwn(result, 'DB_PATH'), false);
  assert.equal(fs.existsSync(marker), false);
});

test('CLI returns JSON and exits nonzero for malformed configuration', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-env-reader-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const envFile = path.join(root, '.env');
  fs.writeFileSync(envFile, "DATA_DIR='/var/lib/entry data'\n");
  const script = new URL('../../scripts/read-env-file.mjs', import.meta.url);
  const ok = spawnSync(process.execPath, [script.pathname, envFile], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout), { DATA_DIR: '/var/lib/entry data' });

  fs.writeFileSync(envFile, 'DATA_DIR=/unsafe\n');
  const bad = spawnSync(process.execPath, [script.pathname, envFile], { encoding: 'utf8' });
  assert.notEqual(bad.status, 0);
});

test('reads legacy runtime values for deployment config import without exposing unrelated secrets', () => {
  const result = parseEnvSettings([
    "NODE_ENV='production'",
    "HOST='127.0.0.1'",
    "PORT='4310'",
    "DATA_DIR='/srv/entry data'",
    "ENTRY_INTERNAL_DISPATCH_SECRET='must-not-be-imported'",
  ].join('\n'));
  assert.deepEqual(result, {
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: '4310',
    DATA_DIR: '/srv/entry data',
  });
  assert.deepEqual(parseEnvPathSettings("HOST='127.0.0.1'\nDATA_DIR='/srv/data'"), { DATA_DIR: '/srv/data' });
});

test('parses NODE_BIN as a quoted runtime executable setting without exposing other keys', () => {
  const result = parseEnvSettings([
    "NODE_BIN='/opt/node versions/current/bin/node'",
    "ENTRY_INTERNAL_DISPATCH_SECRET='not imported'",
  ].join('\\n'), ['NODE_BIN']);
  assert.deepEqual(result, { NODE_BIN: '/opt/node versions/current/bin/node' });
});

test('readEnvSettings returns the selected legacy settings from disk', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-env-settings-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, '.env');
  fs.writeFileSync(file, "HOST='localhost'\nPORT='3200'\n");
  assert.deepEqual(readEnvSettings(file), { HOST: 'localhost', PORT: '3200' });
});
