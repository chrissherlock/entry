/**
 * Regression test for GitHub Issue #30:
 * Tutorial must re-enter Matthew's password in #wiz-admin-password-confirm
 * when creating his Admin Duty account in a new tutorial database.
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
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

test('Issue #30: Tutorial wizard demo re-enters Admin Duty password in #wiz-admin-password-confirm and provisions Matthew Admin Duty end to end', async () => {
  // 1. Static UI contract: tutorial-shell.js demoSteps populate BOTH #wiz-admin-password and #wiz-admin-password-confirm
  const shellSrc = fs.readFileSync(path.resolve('public/tutorial-shell.js'), 'utf8');
  const newSysHtml = fs.readFileSync(path.resolve('public/new-system.html'), 'utf8');
  assert.ok(newSysHtml.includes('id="wiz-admin-password"'), 'new-system.html must have #wiz-admin-password');
  assert.ok(
    newSysHtml.includes('id="wiz-admin-password-confirm"'),
    'new-system.html must have #wiz-admin-password-confirm'
  );
  assert.match(
    shellSrc,
    /selector:\s*'#wiz-admin-password'[\s\S]{0,220}selector:\s*'#wiz-admin-password-confirm'/,
    'tutorial-shell.js must type into #wiz-admin-password-confirm immediately after #wiz-admin-password'
  );

  // 2. End-to-end API verification: Catalog Admin provisions Mazo Resells tutorial DB with Matthew Admin Duty
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tut-30-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'catadmin', password: 'CatalogPassword123!' },
  });
  const app = createApp(catalog, { dataDir: tmpDir, disableRateLimit: true, disableAuthLockout: true });
  const srv = await startServer(app);

  try {
    const catLogin = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ mode: 'catalog', username: 'catadmin', password: 'CatalogPassword123!' }),
    });
    assert.equal(catLogin.status, 200);
    const catCookie = catLogin.headers.get('set-cookie').split(';')[0];

    const provRes = await fetch(`${srv.baseUrl}/api/v1/catalog/tutorial/provision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: catCookie },
      body: JSON.stringify({
        tutorialId: 'mazo_resells_y1',
        adminUsername: 'matthew',
        givenName: 'Matthew',
        familyName: 'Sherlock',
        adminRole: 'admin',
        adminPassword: 'MatthewAdminPass123!',
      }),
    });
    assert.ok(provRes.status === 200 || provRes.status === 201, `Expected 200/201, got ${provRes.status}`);
    const provBody = await provRes.json();
    assert.ok(provBody.system?.slug);

    // Matthew can sign in cleanly under Admin Duty with that password
    const matthewLogin = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({
        username: 'matthew',
        password: 'MatthewAdminPass123!',
        systemSlug: provBody.system.slug,
        duty: 'admin',
      }),
    });
    assert.equal(matthewLogin.status, 200);
    const matthewBody = await matthewLogin.json();
    assert.equal(matthewBody.user.username, 'matthew');
    assert.equal(matthewBody.user.activeDuty, 'admin');
  } finally {
    await srv.close();
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
