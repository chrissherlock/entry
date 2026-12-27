import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

test('#692/#690: install-entry.sh enforces check-node-runtime.mjs, requires package-lock.json, and uses npm ci --omit=dev', () => {
  const script = fs.readFileSync(path.join(ROOT, 'scripts', 'install-entry.sh'), 'utf8');
  assert.match(script, /scripts\/check-node-runtime\.mjs/, 'installer must run Node runtime preflight');
  assert.match(script, /package-lock\.json/, 'installer must verify package-lock.json exists');
  assert.match(script, /"\$NPM_BIN"\s+--prefix\s+"\$INSTALL_DIR"\s+ci\s+--omit=dev/, 'installer must use npm ci --omit=dev');
  assert.equal(
    /"\$NPM_BIN"\s+--prefix\s+"\$INSTALL_DIR"\s+install\b/.test(script),
    false,
    'installer must not fall back to mutable npm install',
  );
});

test('#692: package.json production dependencies contain only express and zero install lifecycle scripts', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(Object.keys(pkg.dependencies || {}), ['express']);
  assert.equal(pkg.scripts?.preinstall, undefined);
  assert.equal(pkg.scripts?.install, undefined);
  assert.equal(pkg.scripts?.postinstall, undefined);
});

test('#692: start-entry.sh missing-dependencies recovery instructs npm ci --omit=dev, never npm install', () => {
  const startScript = fs.readFileSync(path.join(ROOT, 'scripts', 'start-entry.sh'), 'utf8');
  assert.match(startScript, /npm --prefix \\"\$REPO_DIR\\" ci --omit=dev/);
  assert.equal(/npm --prefix \\"\$REPO_DIR\\" install\b/.test(startScript), false);
});

