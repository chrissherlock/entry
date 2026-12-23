import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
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


test('mandatory-trust Catalog factory enforces private effective modes under inherited umask 000', () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-runtime-umask-')));
  const script = `
    import fs from 'node:fs';
    import path from 'node:path';
    import { pathToFileURL } from 'node:url';

    const repoRoot = ${JSON.stringify(repoRoot)};
    const dataDir = ${JSON.stringify(dataDir)};
    const { createCatalog } = await import(pathToFileURL(path.join(repoRoot, 'src/models/catalog/catalog.js')));
    const { auditCatalogStorageTargets } = await import(pathToFileURL(path.join(repoRoot, 'scripts/catalog-storage-trust.mjs')));

    const inheritedUmask = process.umask();
    const storageTrustAuditor = {
      dataDir,
      auditTargets(targets, { optionalTargets = [] } = {}) {
        return auditCatalogStorageTargets({
          dataDir,
          targets,
          optionalTargets,
          inspectObject: () => Object.freeze({ verified: true }),
        });
      },
    };

    let catalog;
    try {
      catalog = createCatalog(dataDir, {
        skipAutoSeed: true,
        disableTraceStore: true,
        requireStorageTrust: true,
        storageTrustAuditor,
      });
      const modes = Object.fromEntries(['systems', 'backups', 'catalog.db'].map((name) => [
        name,
        fs.statSync(path.join(dataDir, name)).mode & 0o777,
      ]));
      process.stdout.write(JSON.stringify({ inheritedUmask, effectiveUmask: process.umask(), modes }));
      if (Object.values(modes).some((mode) => (mode & 0o077) !== 0)) process.exitCode = 1;
    } finally {
      await catalog?.closeAll();
    }
  `;

  try {
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 30_000,
      umask: 0o000,
    });
    assert.equal(
      result.status,
      0,
      `child process must create private Catalog paths under umask 000; stderr: ${result.stderr}; stdout: ${result.stdout}`
    );
    const evidence = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
    assert.equal(evidence.inheritedUmask, 0o000);
    assert.equal(evidence.effectiveUmask, 0o077);
    assert.deepEqual(evidence.modes, {
      systems: 0o700,
      backups: 0o700,
      'catalog.db': 0o600,
    });
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('non-mandatory direct factory and migration opener protect storage under inherited umask 000', () => {
  const tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-runtime-umask-development-')));
  const factoryDir = path.join(tempRoot, 'factory-data');
  const openerDir = path.join(tempRoot, 'opener-data');
  const script = `
    import fs from 'node:fs';
    import path from 'node:path';
    import { pathToFileURL } from 'node:url';

    const repoRoot = ${JSON.stringify(repoRoot)};
    const factoryDir = ${JSON.stringify(factoryDir)};
    const openerDir = ${JSON.stringify(openerDir)};
    const { createCatalog } = await import(pathToFileURL(path.join(repoRoot, 'src/models/catalog/catalog.js')));
    const { openOrMigrateCatalog } = await import(pathToFileURL(path.join(repoRoot, 'src/models/catalog/migrate-to-catalog.js')));
    const inheritedUmask = process.umask();
    const inspect = (root) => Object.fromEntries(['.', 'systems', 'backups', 'catalog.db'].map((name) => [
      name,
      fs.statSync(name === '.' ? root : path.join(root, name)).mode & 0o777,
    ]));

    let factoryCatalog;
    let openerCatalog;
    try {
      factoryCatalog = createCatalog(factoryDir, { skipAutoSeed: true, disableTraceStore: true });
      const factoryModes = inspect(factoryDir);
      await factoryCatalog.closeAll();
      factoryCatalog = null;

      openerCatalog = await openOrMigrateCatalog(openerDir, { skipAutoSeed: true, disableTraceStore: true });
      const openerModes = inspect(openerDir);
      await openerCatalog.closeAll();
      openerCatalog = null;

      process.stdout.write(JSON.stringify({
        inheritedUmask,
        effectiveUmask: process.umask(),
        factoryModes,
        openerModes,
      }));
    } finally {
      await factoryCatalog?.closeAll();
      await openerCatalog?.closeAll();
    }
  `;

  try {
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 30_000,
      umask: 0o000,
      env: { ...process.env, NODE_ENV: 'test' },
    });
    assert.equal(
      result.status,
      0,
      `non-mandatory Catalog creation must remain private under umask 000; stderr: ${result.stderr}; stdout: ${result.stdout}`
    );
    const evidence = JSON.parse(result.stdout.trim().split(/\\r?\\n/).at(-1));
    assert.equal(evidence.inheritedUmask, 0o000);
    assert.equal(evidence.effectiveUmask, 0o077);
    const expectedModes = {
      '.': 0o700,
      systems: 0o700,
      backups: 0o700,
      'catalog.db': 0o600,
    };
    assert.deepEqual(evidence.factoryModes, expectedModes);
    assert.deepEqual(evidence.openerModes, expectedModes);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
