import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('#11: fresh multi-DB catalog enforces first-run setup and supports automated initialAdmin provisioning', () => {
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
    cat1.closeAll();
    cat2.closeAll();
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});
