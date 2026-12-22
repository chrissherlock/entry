import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('canonical service launcher sets a private umask before data-directory creation and Node exec', () => {
  const source = fs.readFileSync(path.join(repoRoot, 'scripts/start-entry.sh'), 'utf8');
  const umask = source.indexOf('umask 077');
  const dataDirectoryCreation = source.indexOf('mkdir -p "$DATA_DIR"');
  const nodeExec = source.indexOf('exec "$NODE_BIN" "$REPO_DIR/src/index.js"');

  assert.notEqual(umask, -1, 'launcher must explicitly set umask 077');
  assert.ok(dataDirectoryCreation > umask, 'DATA_DIR must be created under the restrictive umask');
  assert.ok(nodeExec > umask, 'Node must inherit the restrictive umask');
});

test('direct server entrypoint resets umask before opening or migrating the Catalog', () => {
  const source = fs.readFileSync(path.join(repoRoot, 'src/index.js'), 'utf8');
  const umask = source.indexOf('process.umask(0o077)');
  const catalogOpen = source.indexOf('await openOrMigrateCatalog(');

  assert.notEqual(umask, -1, 'server entrypoint must explicitly set process umask');
  assert.ok(catalogOpen > umask, 'Catalog initialization must run under the restrictive umask');
});
