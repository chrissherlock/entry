import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const serviceScript = fs.readFileSync(path.join(root, 'scripts/install-service.sh'), 'utf8');
const installerScript = fs.readFileSync(path.join(root, 'scripts/install-entry.sh'), 'utf8');
const template = fs.readFileSync(path.join(root, 'deploy/systemd/entry-system.service'), 'utf8');

test('system-wide installer passes its resolved data directory to service installation', () => {
  assert.match(installerScript, /install-service\\.sh" --system --data-dir "\\$DATA_DIR"/);
});

test('system-wide service installer resolves .env or explicit override before rendering', () => {
  assert.match(serviceScript, /resolve-data-dir\\.mjs/);
  assert.match(serviceScript, /--env-file "\\$REPO_DIR\\/\\.env"/);
  assert.match(serviceScript, /--data-dir "\\$DATA_DIR_OVERRIDE"/);
  assert.match(serviceScript, /SYSTEMD_DATA_DIR=/);
});

test('systemd unit uses the same escaped data-directory placeholder for environment and sandbox', () => {
  assert.match(template, /^Environment=DATA_DIR=__DATA_DIR__$/m);
  assert.match(template, /^ReadWritePaths=__DATA_DIR__$/m);
  assert.doesNotMatch(template, /ReadWritePaths=__REPO_DIR__\\/data/);
});

test('service template renderer escapes sed replacement metacharacters and data-dir placeholder', () => {
  assert.match(serviceScript, /s\\/\[\\\\\\\\&\|\]\\//);
  assert.match(serviceScript, /__DATA_DIR__/);
});
