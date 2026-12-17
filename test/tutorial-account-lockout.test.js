/**
 * Tutorial Account Lockout Toggle Test Suite
 * (`test/tutorial-account-lockout.test.js`).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

import { createCatalog } from '../src/models/catalog/catalog.js';
import { createApp } from '../src/app.js';

function startServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function attemptLogin(baseUrl, body) {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

test('Tutorial account locking can be disabled via Catalog Settings or per-tutorial System Settings without weakening production lockout', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tut-lockout-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'catadmin', password: 'CatPassword123!' },
  });
  const tutSys = catalog.createSystem({
    name: 'Tutorial: Mazo Sandbox',
    isTutorial: true,
    initialAdmin: { username: 'matthew', password: 'AdminPassword123!' },
  });
  const prodSys = catalog.createSystem({
    name: 'Production Books',
    isTutorial: false,
    initialAdmin: { username: 'chris', password: 'ProdPassword123!' },
  });

  const app = createApp(catalog, {
    dataDir: tmpDir,
    disableRateLimit: true,
    authLockout: { maxAttempts: 3, lockoutMs: 60_000 },
  });
  const srv = await startServer(app);

  try {
    // 1. Catalog-wide disableTutorialAccountLockout = true skips lockout on tutorial systems
    catalog.updateCatalogSettings({ disableTutorialAccountLockout: true }, 'catadmin');
    for (let i = 0; i < 5; i += 1) {
      const r = await attemptLogin(srv.baseUrl, {
        username: 'matthew',
        password: 'WrongPassword!',
        systemSlug: tutSys.slug,
        duty: 'admin',
      });
      assert.equal(r.status, 401, `Expected 401 (not locked) on tutorial attempt ${i + 1}`);
    }

    // 2. Non-tutorial production system STILL locks out after 3 failed attempts
    for (let i = 0; i < 3; i += 1) {
      const r = await attemptLogin(srv.baseUrl, {
        username: 'chris',
        password: 'WrongPassword!',
        systemSlug: prodSys.slug,
        duty: 'admin',
      });
      assert.equal(r.status, 401);
    }
    const prodLocked = await attemptLogin(srv.baseUrl, {
      username: 'chris',
      password: 'ProdPassword123!',
      systemSlug: prodSys.slug,
      duty: 'admin',
    });
    assert.equal(prodLocked.status, 429);
    assert.match(prodLocked.data.error, /temporarily locked/i);

    // 3. Per-tutorial system setting disableLoginLockout = true works when catalog flag is false
    catalog.updateCatalogSettings({ disableTutorialAccountLockout: false }, 'catadmin');
    const tutCtx = catalog.getSystemContext(tutSys.slug);
    tutCtx.auth.updateSystemSettingsWithDiff({ disableLoginLockout: true });
    for (let i = 0; i < 5; i += 1) {
      const r = await attemptLogin(srv.baseUrl, {
        username: 'matthew',
        password: 'WrongPassword!',
        systemSlug: tutSys.slug,
        duty: 'admin',
      });
      assert.equal(r.status, 401, `Expected 401 (per-tutorial toggle) on attempt ${i + 1}`);
    }

    // 4. When both flags are false on tutorial, lockout activates normally
    tutCtx.auth.updateSystemSettingsWithDiff({ disableLoginLockout: false });
    for (let i = 0; i < 3; i += 1) {
      const r = await attemptLogin(srv.baseUrl, {
        username: 'matthew',
        password: 'WrongPassword!',
        systemSlug: tutSys.slug,
        duty: 'admin',
      });
      assert.equal(r.status, 401);
    }
    const tutLocked = await attemptLogin(srv.baseUrl, {
      username: 'matthew',
      password: 'AdminPassword123!',
      systemSlug: tutSys.slug,
      duty: 'admin',
    });
    assert.equal(tutLocked.status, 429);
  } finally {
    await srv.close();
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
