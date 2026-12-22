import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'entry-launch-config-'));

function fixture(t) {
  const root = temp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'scripts');
  fs.mkdirSync(scripts, { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'scripts/load-entry-environment.sh'), path.join(scripts, 'load-entry-environment.sh'));
  return { root, scripts, loader: path.join(scripts, 'load-entry-environment.sh') };
}

function runLoader(f, env = {}) {
  const envPath = env.ENTRY_ENV_FILE || path.join(f.root, '.env');
  try {
    const stat = fs.lstatSync(envPath);
    if (stat.isFile() && !stat.isSymbolicLink()) fs.chmodSync(envPath, 0o600);
  } catch {}
  const script = [
    'set -e',
    'source "$LOADER"',
    'entry_load_environment "$ROOT"',
    'printf "%s\n" "$HOST|$PORT|$NODE_ENV|$OCR_ENGINE|$ENTRY_RELEASE_CHANNEL|$ENTRY_ALLOW_DESTRUCTIVE_RESET|$NODE_BIN|$ENTRY_LOG_MODE"',
  ].join('; ');
  return spawnSync('bash', ['-c', script], {
    cwd: f.root,
    env: { PATH: process.env.PATH, HOME: f.root, ROOT: f.root, LOADER: f.loader, ...env },
    encoding: 'utf8',
  });
}

test('shared loader merges env-file settings without overriding inherited service-manager values', (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, '.env'), [
    'HOST=0.0.0.0',
    'PORT=3100',
    'NODE_ENV=production',
    'OCR_ENGINE=tesseract',
    'NODE_BIN=/env/node',
    'ENTRY_RELEASE_CHANNEL=stable',
    'ENTRY_ALLOW_DESTRUCTIVE_RESET=1',
    'ENTRY_LOG_MODE=file',
    'ENTRY_ENV_FILE=/should/not/be/imported',
  ].join('\n'));
  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'development');

  const result = runLoader(f, { PORT: '3200', OCR_ENGINE: 'vision' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '0.0.0.0|3200|development|vision|alpha|1|/env/node|');
});

test('explicit service-manager NODE_ENV takes precedence over local runtime-mode state', (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, '.env'), 'HOST=127.0.0.1\nPORT=3300\nNODE_ENV=development\nENTRY_RELEASE_CHANNEL=stable');
  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'development');

  const result = runLoader(f, {
    NODE_ENV: 'production',
    PORT: '3400',
    NODE_BIN: '/service/node',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '127.0.0.1|3400|production||stable|0|/service/node|');
});

test('custom ENTRY_ENV_FILE is resolved and loaded without changing inherited precedence', (t) => {
  const f = fixture(t);
  const custom = path.join(f.root, 'operator', 'entry.env');
  fs.mkdirSync(path.dirname(custom), { recursive: true });
  fs.writeFileSync(custom, 'PORT=3500\nOCR_ENGINE=pdftotext');
  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'production');

  const result = runLoader(f, { ENTRY_ENV_FILE: custom });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '127.0.0.1|3500|production|pdftotext|alpha|0||');
});

test('missing environment files use defaults and malformed files fail closed', (t) => {
  const f = fixture(t);
  let result = runLoader(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '127.0.0.1|3000|production||alpha|0||');

  fs.writeFileSync(path.join(f.root, '.env'), "PORT='unterminated");
  result = runLoader(f);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /failed to load runtime environment file/);
});

test('user runtime environment files with group/other permissions are rejected', (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, '.env'), 'PORT=3650', { mode: 0o644 });
  fs.chmodSync(path.join(f.root, '.env'), 0o644);
  const script = 'source "$LOADER"; entry_load_environment "$ROOT"';
  const result = spawnSync('bash', ['-c', script], {
    cwd: f.root,
    env: { PATH: process.env.PATH, HOME: f.root, ROOT: f.root, LOADER: f.loader },
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /must be owned by the service user and private/);
});

test('invalid runtime-mode values and symlinked environment files fail closed', (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, '.env'), 'PORT=3600');
  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'maybe');
  let result = runLoader(f);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /invalid .entry-runtime-mode/);

  fs.writeFileSync(path.join(f.root, 'real.env'), 'PORT=3600');
  fs.symlinkSync(path.join(f.root, 'real.env'), path.join(f.root, 'linked.env'));
  result = runLoader(f, { ENTRY_ENV_FILE: path.join(f.root, 'linked.env') });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /symbolic-link runtime environment file/);
});

test('run-entry delegates to start-entry and loads the same runtime configuration', (t) => {
  const f = fixture(t);
  fs.copyFileSync(path.join(repoRoot, 'scripts/start-entry.sh'), path.join(f.scripts, 'start-entry.sh'));
  fs.copyFileSync(path.join(repoRoot, 'scripts/run-entry.sh'), path.join(f.scripts, 'run-entry.sh'));
  fs.mkdirSync(path.join(f.root, 'node_modules'));
  fs.mkdirSync(path.join(f.root, 'src'));
  const bin = path.join(f.root, 'bin');
  fs.mkdirSync(bin);
  const nodeStub = path.join(bin, 'node');
  fs.writeFileSync(nodeStub, [
    '#!/usr/bin/env bash',
    'if [[ "${1:-}" == "-e" ]]; then exit 0; fi',
    'printf "%s|%s|%s|%s|%s|%s|%s" "$NODE_ENV" "$HOST" "$PORT" "$OCR_ENGINE" "$ENTRY_ALLOW_DESTRUCTIVE_RESET" "$NODE_BIN" "$*" > "$CAPTURE"',
    '',
  ].join('\n'));
  fs.chmodSync(nodeStub, 0o755);
  fs.chmodSync(path.join(f.root, '.env'), 0o600);
  fs.chmodSync(path.join(f.root, '.env'), 0o600);
  fs.writeFileSync(path.join(f.root, '.env'), [
    `NODE_BIN=${nodeStub}`,
    'HOST=127.0.0.1',
    'PORT=3700',
    'NODE_ENV=production',
    'OCR_ENGINE=tesseract',
  ].join('\n'));
  fs.chmodSync(path.join(f.root, '.env'), 0o600);
  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'development');
  const capture = path.join(f.root, 'capture');

  const result = spawnSync('bash', [path.join(f.scripts, 'run-entry.sh'), '--inspect'], {
    cwd: f.root,
    env: { PATH: process.env.PATH, HOME: f.root, CAPTURE: capture },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(capture, 'utf8'), `development|127.0.0.1|3700|tesseract|1|${nodeStub}|${path.join(f.root, 'src/index.js')} --inspect`);
});

test('entry-ctl delegates to an installed systemd user unit instead of starting a duplicate process', { skip: process.platform !== 'linux' }, (t) => {
  const f = fixture(t);
  fs.copyFileSync(path.join(repoRoot, 'scripts/entry-ctl.sh'), path.join(f.scripts, 'entry-ctl.sh'));
  const bin = path.join(f.root, 'bin');
  fs.mkdirSync(bin);
  const systemctl = path.join(bin, 'systemctl');
  fs.writeFileSync(systemctl, [
    '#!/usr/bin/env bash',
    'case "$*" in',
    '  "--user show entry.service --property=LoadState --value") echo loaded ;;',
    '  "--user show-environment") printf "PORT=3900\nNODE_ENV=production\n" ;;',
    '  "--user show entry.service --property=Environment --value") : ;;',
    '  "--user start entry.service") echo start >> "$SYSTEMCTL_CAPTURE" ;;',
    '  *) echo "unexpected systemctl call: $*" >&2; exit 2 ;;',
    'esac',
    '',
  ].join('\n'));
  fs.chmodSync(systemctl, 0o755);
  const curl = path.join(bin, 'curl');
  fs.writeFileSync(curl, '#!/usr/bin/env bash\nexit 0\n');
  fs.chmodSync(curl, 0o755);
  fs.writeFileSync(path.join(f.root, '.env'), 'PORT=3901\nNODE_ENV=development');
  fs.chmodSync(path.join(f.root, '.env'), 0o600);
  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'development');
  const capture = path.join(f.root, 'systemctl-calls');

  const result = spawnSync('bash', [path.join(f.scripts, 'entry-ctl.sh'), 'start'], {
    cwd: f.root,
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: f.root,
      SYSTEMCTL_CAPTURE: capture,
    },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(capture, 'utf8').trim(), 'start');
  assert.match(result.stdout, /http:\/\/localhost:3900/);
  assert.equal(fs.existsSync(path.join(f.root, '.entry.pid')), false);
});

test('npm dev launcher uses .env but explicitly selects development watch mode', (t) => {
  const f = fixture(t);
  fs.copyFileSync(path.join(repoRoot, 'scripts/dev-entry.sh'), path.join(f.scripts, 'dev-entry.sh'));
  fs.mkdirSync(path.join(f.root, 'node_modules'));
  fs.mkdirSync(path.join(f.root, 'src'));
  const bin = path.join(f.root, 'bin');
  fs.mkdirSync(bin);
  const nodeStub = path.join(bin, 'node');
  fs.writeFileSync(nodeStub, [
    '#!/usr/bin/env bash',
    'if [[ "${1:-}" == "-e" ]]; then exit 0; fi',
    'printf "%s|%s|%s|%s|%s|%s" "$NODE_ENV" "$HOST" "$PORT" "$ENTRY_RELEASE_CHANNEL" "$ENTRY_ALLOW_DESTRUCTIVE_RESET" "$*" > "$CAPTURE"',
    '',
  ].join('\n'));
  fs.chmodSync(nodeStub, 0o755);
  fs.writeFileSync(path.join(f.root, '.env'), [
    `NODE_BIN=${nodeStub}`,
    'HOST=127.0.0.1',
    'PORT=3800',
    'NODE_ENV=production',
  ].join('\n'));
  fs.chmodSync(path.join(f.root, '.env'), 0o600);
  fs.writeFileSync(path.join(f.root, '.entry-runtime-mode'), 'production');
  const capture = path.join(f.root, 'capture');

  const result = spawnSync('bash', [path.join(f.scripts, 'dev-entry.sh')], {
    cwd: f.root,
    env: { PATH: process.env.PATH, HOME: f.root, CAPTURE: capture },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(capture, 'utf8'), `development|127.0.0.1|3800|alpha|1|--watch ${path.join(f.root, 'src/index.js')}`);
});

test('launcher templates leave user-mode host, port and NODE_ENV to the shared config contract', () => {
  const launchd = fs.readFileSync(path.join(repoRoot, 'deploy/launchd/com.entry.bookkeeping.plist'), 'utf8');
  const systemdUser = fs.readFileSync(path.join(repoRoot, 'deploy/systemd/entry.service'), 'utf8');
  const systemdSystem = fs.readFileSync(path.join(repoRoot, 'deploy/systemd/entry-system.service'), 'utf8');
  for (const source of [launchd, systemdUser]) {
    assert.doesNotMatch(source, /(?:NODE_ENV|HOST|PORT)<\\/key>/);
    assert.doesNotMatch(source, /^Environment=(?:NODE_ENV|HOST|PORT)=/m);
  }
  assert.ok(launchd.includes('<key>ENTRY_ENV_FILE</key>'));
  assert.match(systemdUser, /^Environment=ENTRY_ENV_FILE=__ENV_FILE__$/m);
  assert.match(systemdSystem, /^Environment=ENTRY_CONFIG_HOST=/m);
  assert.match(systemdSystem, /^Environment=ENTRY_CONFIG_PORT=/m);
  assert.match(systemdSystem, /^Environment=ENTRY_CONFIG_NODE_ENV=/m);
  const serviceInstaller = fs.readFileSync(path.join(repoRoot, 'scripts/install-service.sh'), 'utf8');
  const mainInstaller = fs.readFileSync(path.join(repoRoot, 'scripts/install-entry.sh'), 'utf8');
  assert.ok(serviceInstaller.includes('USER_ENV_FILE="$ENTRY_ENV_FILE"'));
  assert.ok(serviceInstaller.includes('"$USER_ENV_FILE"'));
  assert.ok(mainInstaller.includes('ENV_FILE="$ENTRY_ENV_FILE"'));
  assert.ok(mainInstaller.includes('chmod 0600 "$ENV_FILE"'));
  assert.ok(mainInstaller.includes('Copied existing repository .env settings to external runtime file'));
  assert.ok(mainInstaller.includes("parseEnvSettings(fs.readFileSync(envPath, 'utf8'), ['NODE_BIN'])"));
  assert.ok(serviceInstaller.includes('must be service-user-owned and private'));
  const entryCtl = fs.readFileSync(path.join(repoRoot, 'scripts/entry-ctl.sh'), 'utf8');
  assert.ok(entryCtl.includes("Print :EnvironmentVariables:ENTRY_ENV_FILE"));
  assert.ok(entryCtl.includes('systemd_user_unit_loaded'));
});

test('entry-ctl delegates to the system-wide systemd unit and reads its configured port', { skip: process.platform !== 'linux' }, (t) => {
  const f = fixture(t);
  fs.copyFileSync(path.join(repoRoot, 'scripts/entry-ctl.sh'), path.join(f.scripts, 'entry-ctl.sh'));
  const bin = path.join(f.root, 'bin');
  fs.mkdirSync(bin);
  const systemctl = path.join(bin, 'systemctl');
  fs.writeFileSync(systemctl, [
    '#!/usr/bin/env bash',
    'case "$*" in',
    '  "--user show entry.service --property=LoadState --value") echo not-found ;;',
    '  "show entry.service --property=LoadState --value") echo loaded ;;',
    '  "show entry.service --property=Environment --value") printf "ENTRY_CONFIG_PORT=4100 ENTRY_CONFIG_HOST=127.0.0.1 ENTRY_CONFIG_NODE_ENV=production\n" ;;',
    '  "start entry.service") echo start >> "$SYSTEMCTL_CAPTURE" ;;',
    '  *) echo "unexpected systemctl call: $*" >&2; exit 2 ;;',
    'esac',
    '',
  ].join('\n'));
  fs.chmodSync(systemctl, 0o755);
  const curl = path.join(bin, 'curl');
  fs.writeFileSync(curl, '#!/usr/bin/env bash\nexit 0\n');
  fs.chmodSync(curl, 0o755);
  const capture = path.join(f.root, 'systemctl-calls');

  const result = spawnSync('bash', [path.join(f.scripts, 'entry-ctl.sh'), 'start'], {
    cwd: f.root,
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: f.root, SYSTEMCTL_CAPTURE: capture },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(capture, 'utf8').trim(), 'start');
  assert.match(result.stdout, /http:\/\/localhost:4100/);
  assert.equal(fs.existsSync(path.join(f.root, '.entry.pid')), false);
});

test('all runtime launch scripts pass bash syntax validation', () => {
  for (const relative of [
    'scripts/load-entry-environment.sh',
    'scripts/start-entry.sh',
    'scripts/run-entry.sh',
    'scripts/dev-entry.sh',
    'scripts/entry-ctl.sh',
    'scripts/install-entry.sh',
    'scripts/install-service.sh',
  ]) {
    const result = spawnSync('bash', ['-n', path.join(repoRoot, relative)], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || relative + ' failed bash -n');
  }
});

test('installer preserves NODE_BIN and runs npm with the selected Node directory first in PATH', () => {
  const installer = fs.readFileSync(path.join(repoRoot, 'scripts/install-entry.sh'), 'utf8');
  const serviceInstaller = fs.readFileSync(path.join(repoRoot, 'scripts/install-service.sh'), 'utf8');
  assert.match(installer, /NODE_BIN="\\$\\{NODE_BIN:-\\$\\(command -v node\\)\\}"/);
  assert.match(installer, /PATH="\\$NODE_BIN_DIR:\\$PATH"/);
  assert.match(installer, /NPM_BIN="\\$\\{NPM_BIN:-\\$\\(command -v npm \\|\\| true\\)\\}"/);
  assert.match(installer, /"\\$NPM_BIN" --prefix "\\$INSTALL_DIR" install/);
  assert.match(serviceInstaller, /NODE_BIN="\\$\\{NODE_BIN:-\\$\\(command -v node \\|\\| true\\)\\}"/);
});
