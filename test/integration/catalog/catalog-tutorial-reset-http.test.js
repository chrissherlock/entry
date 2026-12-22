import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
import { createApp } from '../../../src/app.js';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tutorial-reset-http-'));
}

async function startServer(app) {
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

async function postJson(baseUrl, route, body, cookie) {
  return fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}

test('#658: tutorial reset HTTP endpoint rejects unauthenticated requests', async () => {
  const dir = makeTempDir();
  const catalog = createCatalog(dir, { skipEnvInitialAdmin: true });
  const app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
  const { server, baseUrl } = await startServer(app);
  try {
    const response = await postJson(baseUrl, '/api/v1/catalog/tutorial/reset', { signOut: false });
    assert.equal(response.status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await catalog.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#658: authenticated tutorial user can reset only the active tutorial system over HTTP', async () => {
  const dir = makeTempDir();
  const catalog = createCatalog(dir, {
    skipEnvInitialAdmin: true,
    initialAdmin: {
      username: 'catalog.admin',
      password: 'CatalogSetupPassword#2026!',
    },
  });
  const password = 'TutorialResetPassword#2026!';
  const own = catalog.createSystem({
    name: 'Tutorial Own',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
    initialAdmin: {
      username: 'tutorial.owner',
      password,
      givenName: 'Tutorial',
      familyName: 'Owner',
      adminRole: 'admin',
    },
  });
  const other = catalog.createSystem({
    name: 'Tutorial Other',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
  });
  const app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
  const { server, baseUrl } = await startServer(app);
  try {
    const login = await postJson(baseUrl, '/api/v1/auth/login', {
      systemSlug: own.slug,
      username: 'tutorial.owner',
      password,
    });
    assert.equal(login.status, 200);
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie);

    const crossSystemAttempt = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { systemId: other.id, signOut: false },
      cookie
    );
    assert.equal(crossSystemAttempt.status, 403);
    assert.ok(catalog.getSystemById(own.id), 'the active tutorial must survive a denied cross-system request');
    assert.ok(catalog.getSystemById(other.id), 'the other tutorial must survive a denied cross-system request');

    const reset = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { systemId: own.id, signOut: false },
      cookie
    );
    const resetBody = await reset.text();
    assert.equal(reset.status, 200, `Reset endpoint response: ${resetBody}`);
    const result = JSON.parse(resetBody);
    assert.equal(result.deletedCount, 1);
    assert.equal(catalog.getSystemById(own.id), null);
    assert.ok(catalog.getSystemById(other.id), 'the other tutorial system must remain');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await catalog.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('#658: authenticated non-tutorial system user cannot reset a tutorial system over HTTP', async () => {
  const dir = makeTempDir();
  const catalog = createCatalog(dir, {
    skipEnvInitialAdmin: true,
    initialAdmin: {
      username: 'catalog.admin',
      password: 'CatalogSetupPassword#2026!',
    },
  });
  const password = 'BusinessUserPassword#2026!';
  const business = catalog.createSystem({
    name: 'Ordinary Business',
    currency: 'AUD',
    provisionModulesNow: false,
    initialAdmin: {
      username: 'business.owner',
      password,
      givenName: 'Business',
      familyName: 'Owner',
      adminRole: 'admin',
    },
  });
  const tutorial = catalog.createSystem({
    name: 'Marked Tutorial Target',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
  });
  const app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
  const { server, baseUrl } = await startServer(app);
  try {
    const login = await postJson(baseUrl, '/api/v1/auth/login', {
      systemSlug: business.slug,
      username: 'business.owner',
      password,
    });
    assert.equal(login.status, 200);
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie);

    const denied = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { systemId: tutorial.id, signOut: false },
      cookie
    );
    assert.equal(denied.status, 403);
    assert.ok(catalog.getSystemById(business.id), 'the business system must remain');
    assert.ok(catalog.getSystemById(tutorial.id), 'the tutorial target must remain');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await catalog.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
