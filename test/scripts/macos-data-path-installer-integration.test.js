import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '../..');
const installer = fs.readFileSync(path.join(root, 'scripts/install-entry.sh'), 'utf8');
const serviceInstaller = fs.readFileSync(path.join(root, 'scripts/install-service.sh'), 'utf8');

test('main macOS user installer verifies the resolved DATA_DIR before runtime mutations', () => {
  const platformGate = installer.indexOf('if [[ "$OS_NAME" == "Darwin" && "$SYSTEM_WIDE" != "true" ]]; then');
  const resolver = installer.indexOf('scripts/resolve-data-dir.mjs', platformGate);
  const verifier = installer.indexOf('scripts/verify-macos-data-path-trust.mjs', platformGate);
  const runtimeDirectoryMutation = installer.indexOf('mkdir -p "$(dirname "$ENV_FILE")"', platformGate);
  const dependencyInstall = installer.indexOf('"$NPM_BIN" --prefix "$INSTALL_DIR" ci --omit=dev', platformGate);

  assert.notEqual(platformGate, -1, 'macOS user-mode installer gate exists');
  assert.ok(resolver > platformGate, 'effective DATA_DIR is resolved inside the gate');
  assert.ok(verifier > resolver, 'trust verifier runs after path resolution');
  const missingDefaultLeafGuard = installer.indexOf(
    'if [[ "$DATA_DIR" == "$DEFAULT_DATA_DIR" && ! -e "$DATA_DIR" && ! -L "$DATA_DIR" ]]; then',
    resolver
  );
  const allowMissingTarget = installer.indexOf(
    'VERIFY_DATA_DIR_ARGS+=(--allow-missing-target)',
    missingDefaultLeafGuard
  );

  assert.ok(missingDefaultLeafGuard > resolver,
    'missing-target exception is guarded by exact default-path equality and absence');
  assert.ok(allowMissingTarget > missingDefaultLeafGuard && verifier > allowMissingTarget,
    'the explicit missing-target option is added only inside that guard before verification');
  assert.ok(runtimeDirectoryMutation > verifier, 'runtime environment directory is not created before verification');
  assert.ok(dependencyInstall > verifier, 'npm lifecycle scripts do not run before verification');
});

test('direct macOS LaunchAgent install verifies DATA_DIR before app or launchd mutations', () => {
  const platformGate = serviceInstaller.indexOf('if [[ "$OS_NAME" == "Darwin" ]]; then');
  const verifier = serviceInstaller.indexOf('scripts/verify-macos-data-path-trust.mjs', platformGate);
  const appMutation = serviceInstaller.indexOf('mkdir -p "$HOME/Library/LaunchAgents" "$LOG_DIR"', platformGate);
  const bootstrap = serviceInstaller.indexOf('launchctl bootstrap "$DOMAIN" "$PLIST_DEST"', platformGate);

  assert.notEqual(platformGate, -1, 'macOS service branch exists');
  assert.ok(verifier > platformGate, 'direct service installer invokes the verifier');
  assert.ok(serviceInstaller.indexOf('--allow-missing-target', verifier) > verifier,
    'direct service installer has the same narrow default-leaf exception');
  assert.ok(appMutation > verifier, 'LaunchAgent directories are not created before verification');
  assert.ok(bootstrap > verifier, 'launchd is not activated before verification');
  assert.match(serviceInstaller, /DATA_DIR_OVERRIDE_SET.*OS_NAME.*Darwin/s,
    'macOS user-mode supports an explicit --data-dir override');
});
