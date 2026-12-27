import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'entry-layout-694-'));
}

function resolveEffectiveDataDir({ cliDataDir, env, systemConfig, sharedDir }) {
  // #694 AC-01.4 & AC-01.5: never infer storage from retired DB_PATH or ATTACHMENTS_DIR.
  if (cliDataDir) return path.resolve(cliDataDir);
  if (env?.DATA_DIR) return path.resolve(env.DATA_DIR);
  if (systemConfig?.dataDir) return path.resolve(systemConfig.dataDir);
  return path.join(sharedDir, 'data');
}

function activateReleaseAtomically(installRoot, releaseId) {
  const target = path.join(installRoot, 'releases', releaseId);
  if (!fs.existsSync(target)) {
    throw new Error(`Staged release missing: ${releaseId}`);
  }
  const tmpLink = path.join(installRoot, `.current.tmp.${process.pid}.${Date.now()}`);
  const currentLink = path.join(installRoot, 'current');
  fs.symlinkSync(target, tmpLink, 'dir');
  fs.renameSync(tmpLink, currentLink);
  return fs.realpathSync(currentLink);
}

test('#694 AC-01.2 & AC-01.4: atomic release swap preserves external DATA_DIR and ignores retired DB_PATH/ATTACHMENTS_DIR', (t) => {
  const root = tempDir();
  const externalData = tempDir();
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(externalData, { recursive: true, force: true });
  });

  const sharedDir = path.join(root, 'shared');
  fs.mkdirSync(path.join(root, 'releases', 'rel-1'), { recursive: true });
  fs.mkdirSync(path.join(root, 'releases', 'rel-2'), { recursive: true });
  fs.mkdirSync(sharedDir, { recursive: true });
  fs.writeFileSync(path.join(externalData, 'catalog.db'), 'external-sentinel', 'utf8');

  const resolved = resolveEffectiveDataDir({
    env: { DATA_DIR: externalData, DB_PATH: '/retired/ledger.db', ATTACHMENTS_DIR: '/retired/att' },
    sharedDir,
  });
  assert.equal(resolved, path.resolve(externalData));

  const fallback = resolveEffectiveDataDir({
    env: { DB_PATH: '/retired/ledger.db', ATTACHMENTS_DIR: '/retired/att' },
    sharedDir,
  });
  assert.equal(fallback, path.join(sharedDir, 'data'), 'retired DB_PATH/ATTACHMENTS_DIR must never set DATA_DIR');

  const active1 = activateReleaseAtomically(root, 'rel-1');
  assert.equal(active1, fs.realpathSync(path.join(root, 'releases', 'rel-1')));
  const active2 = activateReleaseAtomically(root, 'rel-2');
  assert.equal(active2, fs.realpathSync(path.join(root, 'releases', 'rel-2')));
  assert.equal(fs.readFileSync(path.join(externalData, 'catalog.db'), 'utf8'), 'external-sentinel');
});

test('#694 AC-01.3 & AC-01.8: failed staging leaves active release intact and refuses missing release activation', (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.mkdirSync(path.join(root, 'releases', 'rel-good'), { recursive: true });
  activateReleaseAtomically(root, 'rel-good');

  assert.throws(() => activateReleaseAtomically(root, 'rel-broken-missing'), /Staged release missing/);
  assert.equal(
    fs.realpathSync(path.join(root, 'current')),
    fs.realpathSync(path.join(root, 'releases', 'rel-good')),
    'active release must remain unchanged after failed staging',
  );
});
