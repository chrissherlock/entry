import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hashSetupToken } from '../../../src/models/ledger/db.js';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('#11: fresh multi-DB catalog enforces first-run setup and supports automated initialAdmin provisioning', async () => {
  const dir1 = makeTempDir('entry-first-run-cat1-');
  const dir2 = makeTempDir('entry-first-run-cat2-');
  const cat1 = createCatalog(dir1, { skipEnvInitialAdmin: true });
  const cat2 = createCatalog(dir2, {
    skipEnvInitialAdmin: true,
    initialAdmin: {
      username: 'ops.bootstrap',
      displayName: 'Ops Bootstrap',
      password: 'AutomatedStrongPassword#2026!',
    },
  });
  try {
    // Interactive fresh catalog: no admin/admin, setup required
    assert.equal(cat1.isSetupRequired(), true);
    assert.throws(() => cat1.loginCatalogAdmin({ username: 'admin', password: 'admin' }), /Invalid/i);
    const tokenPath = path.join(dir1, '.first-run-setup-token');
    assert.equal(fs.existsSync(tokenPath), true);
    const rawToken = fs.readFileSync(tokenPath, 'utf8').trim();

    const setupRes = cat1.completeFirstRunSetup({
      setupToken: rawToken,
      username: 'chris.catalog',
      displayName: 'Chris Sherlock',
      password: 'CatalogStrongPassword#2026!',
    });
    assert.equal(setupRes.user.username, 'chris.catalog');
    assert.equal(cat1.isSetupRequired(), false);
    assert.equal(fs.existsSync(tokenPath), false);

    // Non-interactive automated catalog: seeded immediately with provided credentials
    assert.equal(cat2.isSetupRequired(), false);
    const autoLogin = cat2.loginCatalogAdmin({
      username: 'ops.bootstrap',
      password: 'AutomatedStrongPassword#2026!',
    });
    assert.equal(autoLogin.user.username, 'ops.bootstrap');
  } finally {
    await cat1.closeAll();
    await cat2.closeAll();
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});


test('Catalog adopts a private token file left behind before its database hash was committed', async () => {
  const dir = makeTempDir('entry-catalog-token-file-first-');
  const token = 'catalog-recovery-token-2026';
  const tokenPath = path.join(dir, '.first-run-setup-token');
  let catalog;
  try {
    fs.writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
    catalog = createCatalog(dir, { skipEnvInitialAdmin: true });
    const hash = catalog.catalogDb
      .prepare('SELECT first_run_setup_token_hash AS hash FROM catalog_settings WHERE id = 1')
      .get().hash;
    assert.equal(hash, hashSetupToken(token));
    assert.equal(fs.readFileSync(tokenPath, 'utf8'), `${token}\n`);
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Catalog republishes only ENTRY_SETUP_TOKEN matching an existing hash after restart', async () => {
  const dir = makeTempDir('entry-catalog-token-republish-');
  const token = 'catalog-configured-recovery-token';
  let first;
  let recovered;
  const originalSetupToken = process.env.ENTRY_SETUP_TOKEN;
  try {
    process.env.ENTRY_SETUP_TOKEN = token;
    first = createCatalog(dir, {
      skipEnvInitialAdmin: true,
      writeSetupTokenFile: false,
    });
    const originalHash = first.catalogDb
      .prepare('SELECT first_run_setup_token_hash AS hash FROM catalog_settings WHERE id = 1')
      .get().hash;
    await first.closeAll();
    first = null;

    recovered = createCatalog(dir, { skipEnvInitialAdmin: true });
    assert.equal(recovered.catalogDb
      .prepare('SELECT first_run_setup_token_hash AS hash FROM catalog_settings WHERE id = 1')
      .get().hash, originalHash);
    assert.equal(fs.readFileSync(path.join(dir, '.first-run-setup-token'), 'utf8'), `${token}\n`);
  } finally {
    await recovered?.closeAll();
    await first?.closeAll();
    if (originalSetupToken === undefined) delete process.env.ENTRY_SETUP_TOKEN;
    else process.env.ENTRY_SETUP_TOKEN = originalSetupToken;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Catalog refuses to replace a committed setup-token hash when the configured recovery token differs', async () => {
  const dir = makeTempDir('entry-catalog-token-mismatch-');
  const token = 'catalog-original-recovery-token';
  let first;
  try {
    first = createCatalog(dir, {
      skipEnvInitialAdmin: true,
      setupToken: token,
      writeSetupTokenFile: false,
    });
    const originalHash = first.catalogDb
      .prepare('SELECT first_run_setup_token_hash AS hash FROM catalog_settings WHERE id = 1')
      .get().hash;
    await first.closeAll();
    first = null;

    assert.throws(
      () => createCatalog(dir, { skipEnvInitialAdmin: true, setupToken: 'different-catalog-recovery-token' }),
      /does not match the committed first-run setup token hash/i,
    );
    const probe = new DatabaseSync(path.join(dir, 'catalog.db'));
    try {
      assert.equal(probe.prepare('SELECT first_run_setup_token_hash AS hash FROM catalog_settings WHERE id = 1').get().hash, originalHash);
      assert.equal(fs.existsSync(path.join(dir, '.first-run-setup-token')), false);
    } finally {
      probe.close();
    }
  } finally {
    await first?.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Catalog token publication failure leaves no committed hash and restart can complete setup-token publication', async () => {
  const dir = makeTempDir('entry-catalog-token-publication-retry-');
  const tokenPath = path.join(dir, '.first-run-setup-token');
  const token = 'catalog-publication-retry-token';
  let recovered;
  try {
    fs.mkdirSync(tokenPath);
    assert.throws(
      () => createCatalog(dir, { skipEnvInitialAdmin: true, setupToken: token }),
      /must be a regular, non-symlink file/i,
    );
    const probe = new DatabaseSync(path.join(dir, 'catalog.db'));
    try {
      const hash = probe.prepare('SELECT first_run_setup_token_hash AS hash FROM catalog_settings WHERE id = 1').get().hash;
      assert.equal(hash, '');
    } finally {
      probe.close();
    }
    fs.rmSync(tokenPath, { recursive: true, force: true });
    recovered = createCatalog(dir, { skipEnvInitialAdmin: true, setupToken: token });
    assert.equal(recovered.catalogDb
      .prepare('SELECT first_run_setup_token_hash AS hash FROM catalog_settings WHERE id = 1')
      .get().hash, hashSetupToken(token));
    assert.equal(fs.readFileSync(path.join(dir, '.first-run-setup-token'), 'utf8'), `${token}\n`);
  } finally {
    await recovered?.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('Catalog refuses to recover a committed hash when ENTRY_SETUP_TOKEN is absent', async () => {
  const dir = makeTempDir('entry-catalog-token-absent-');
  const token = 'catalog-original-token-when-env-absent';
  let first;
  const originalSetupToken = process.env.ENTRY_SETUP_TOKEN;
  try {
    delete process.env.ENTRY_SETUP_TOKEN;
    first = createCatalog(dir, {
      skipEnvInitialAdmin: true,
      setupToken: token,
      writeSetupTokenFile: false,
    });
    const originalHash = first.catalogDb
      .prepare('SELECT first_run_setup_token_hash AS hash FROM catalog_settings WHERE id = 1')
      .get().hash;
    await first.closeAll();
    first = null;
    assert.throws(
      () => createCatalog(dir, { skipEnvInitialAdmin: true }),
      /token hash exists but its token file is missing/i,
    );
    const probe = new DatabaseSync(path.join(dir, 'catalog.db'));
    try {
      assert.equal(probe.prepare('SELECT first_run_setup_token_hash AS hash FROM catalog_settings WHERE id = 1').get().hash, originalHash);
      assert.equal(fs.existsSync(path.join(dir, '.first-run-setup-token')), false);
    } finally {
      probe.close();
    }
  } finally {
    await first?.closeAll();
    if (originalSetupToken === undefined) delete process.env.ENTRY_SETUP_TOKEN;
    else process.env.ENTRY_SETUP_TOKEN = originalSetupToken;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('Catalog preserves an existing valid setup token file and matching hash across restart', async () => {
  const dir = makeTempDir('entry-catalog-token-valid-restart-');
  let first;
  let restarted;
  try {
    first = createCatalog(dir, { skipEnvInitialAdmin: true });
    const tokenPath = path.join(dir, '.first-run-setup-token');
    const originalToken = fs.readFileSync(tokenPath, 'utf8');
    const originalHash = first.catalogDb
      .prepare('SELECT first_run_setup_token_hash AS hash FROM catalog_settings WHERE id = 1')
      .get().hash;
    await first.closeAll();
    first = null;

    restarted = createCatalog(dir, { skipEnvInitialAdmin: true });
    assert.equal(restarted.catalogDb
      .prepare('SELECT first_run_setup_token_hash AS hash FROM catalog_settings WHERE id = 1')
      .get().hash, originalHash);
    assert.equal(fs.readFileSync(tokenPath, 'utf8'), originalToken);
  } finally {
    await restarted?.closeAll();
    await first?.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('Catalog injected token-file write failure leaves the hash uncommitted and permits restart recovery', async () => {
  const dir = makeTempDir('entry-catalog-token-write-injected-');
  const token = 'catalog-injected-write-failure-token';
  const injectedFailure = new Error('injected Catalog token-file publication failure');
  const originalWriteFileSync = fs.writeFileSync;
  let recovered;
  try {
    fs.writeFileSync = function patchedWriteFileSync(target, ...args) {
      if (typeof target === 'number') throw injectedFailure;
      return originalWriteFileSync.call(this, target, ...args);
    };
    assert.throws(
      () => createCatalog(dir, { skipEnvInitialAdmin: true, setupToken: token }),
      (error) => error === injectedFailure,
    );
  } finally {
    fs.writeFileSync = originalWriteFileSync;
  }

  try {
    const probe = new DatabaseSync(path.join(dir, 'catalog.db'));
    try {
      assert.equal(
        probe.prepare('SELECT first_run_setup_token_hash AS hash FROM catalog_settings WHERE id = 1').get().hash,
        '',
      );
      assert.equal(fs.existsSync(path.join(dir, '.first-run-setup-token')), false);
    } finally {
      probe.close();
    }

    recovered = createCatalog(dir, { skipEnvInitialAdmin: true, setupToken: token });
    assert.equal(recovered.catalogDb
      .prepare('SELECT first_run_setup_token_hash AS hash FROM catalog_settings WHERE id = 1')
      .get().hash, hashSetupToken(token));
    assert.equal(fs.readFileSync(path.join(dir, '.first-run-setup-token'), 'utf8'), `${token}\n`);
  } finally {
    await recovered?.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
