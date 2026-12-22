import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('launchd routes stdout/stderr to the same paths advertised to diagnostics', () => {
  const template = read('deploy/launchd/com.entry.bookkeeping.plist');
  assert.match(template, /<key>ENTRY_LOG_MODE<\/key>\s*<string>file<\/string>/);
  assert.match(template, /<key>ENTRY_LOG_MANAGER<\/key>\s*<string>launchd<\/string>/);
  assert.match(template, /<key>ENTRY_ERR_LOG<\/key>\s*<string>__LOG_DIR__\/entry\.err\.log<\/string>/);
  assert.match(template, /<key>ENTRY_OUT_LOG<\/key>\s*<string>__LOG_DIR__\/entry\.out\.log<\/string>/);
  assert.match(template, /<key>StandardOutPath<\/key>\s*<string>__LOG_DIR__\/entry\.out\.log<\/string>/);
  assert.match(template, /<key>StandardErrorPath<\/key>\s*<string>__LOG_DIR__\/entry\.err\.log<\/string>/);
});

test('both systemd templates explicitly report journal destinations and scope', () => {
  const user = read('deploy/systemd/entry.service');
  const system = read('deploy/systemd/entry-system.service');
  for (const template of [user, system]) {
    assert.match(template, /^CacheDirectory=entry$/m);
    assert.match(template, /^StandardOutput=journal$/m);
    assert.match(template, /^StandardError=journal$/m);
    assert.match(template, /^Environment=ENTRY_LOG_MODE=journald$/m);
    assert.match(template, /^Environment=ENTRY_LOG_MANAGER=systemd$/m);
    assert.match(template, /^Environment=ENTRY_LOG_UNIT=entry\.service$/m);
  }
  assert.match(user, /^Environment=ENTRY_LOG_SCOPE=user$/m);
  assert.match(system, /^Environment=ENTRY_LOG_SCOPE=system$/m);
});

test('entry-ctl uses platform state paths and follows the active service manager', () => {
  const control = read('scripts/entry-ctl.sh');
  assert.match(control, /LOG_DIR="\$\{HOME\}\/Library\/Logs"/);
  assert.match(control, /STATE_HOME="\$XDG_STATE_HOME"/);
  assert.match(control, /STATE_HOME="\$\{HOME\}\/\.local\/state"/);
  assert.match(control, /ENTRY_LOG_MODE=file ENTRY_LOG_MANAGER=entry-ctl/);
  assert.match(control, /journalctl --user -u entry\.service -f/);
  assert.match(control, /journalctl -u entry\.service -f/);
});

test('start-entry does not let .env override service-manager log destinations', () => {
  const launcher = read('scripts/start-entry.sh');
  assert.match(launcher, /SERVICE_LOG_MODE="\$\{ENTRY_LOG_MODE:-\}"/);
  assert.match(launcher, /export ENTRY_LOG_MODE="\$SERVICE_LOG_MODE"/);
  assert.match(launcher, /unset ENTRY_LOG_MODE ENTRY_LOG_MANAGER ENTRY_LOG_SCOPE ENTRY_LOG_UNIT ENTRY_ERR_LOG ENTRY_OUT_LOG/);
});

test('diagnostics UIs never fall back to an unconditional macOS log path', () => {
  const catalogUi = read('public/systems.js');
  const adminUi = read('public/settings.js');
  const catalogHtml = read('public/systems.html');
  const adminHtml = read('public/settings.html');
  assert.match(catalogUi, /data\.logging/);
  assert.match(adminUi, /data\.logging/);
  assert.doesNotMatch(catalogUi, /logLocations\?\.errorLog|~\/Library\/Logs\/entry\.err\.log/);
  assert.doesNotMatch(adminUi, /data\.logPaths/);
  assert.match(catalogHtml, /cat-diag-log-destination/);
  assert.match(adminHtml, /diag-log-destination/);
});

test('logging shell scripts pass bash syntax validation', () => {
  for (const relative of ['scripts/entry-ctl.sh', 'scripts/start-entry.sh']) {
    const result = spawnSync('bash', ['-n', path.join(root, relative)], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || relative + ' failed bash -n');
  }
});
