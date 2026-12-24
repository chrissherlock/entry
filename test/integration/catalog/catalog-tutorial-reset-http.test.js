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

    const malformedAttempt = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { systemId: 'not-a-system-id', signOut: false },
      cookie
    );
    assert.equal(malformedAttempt.status, 403);
    assert.ok(catalog.getSystemById(own.id), 'active tutorial must survive a malformed-ID request');
    assert.ok(catalog.getSystemById(other.id), 'other tutorial must survive a malformed-ID request');

    const emptyIdAttempt = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { systemId: '', signOut: false },
      cookie
    );
    assert.equal(emptyIdAttempt.status, 403);
    assert.ok(catalog.getSystemById(own.id), 'active tutorial must survive an empty-ID request');
    assert.ok(catalog.getSystemById(other.id), 'other tutorial must survive an empty-ID request');

    const reset = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { signOut: false },
      cookie
    );
    const resetBody = await reset.text();
    assert.equal(reset.status, 200, `Reset endpoint response: ${resetBody}`);
    const result = JSON.parse(resetBody);
    assert.equal(result.deletedCount, 1);
    assert.equal(Object.hasOwn(result, 'systems'), false, 'tutorial self-service must not receive the Catalog systems inventory');
    assert.ok(!resetBody.includes(other.slug), 'the response must not disclose another tutorial system identity');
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


async function loginCatalogAdmin(baseUrl) {
  const login = await postJson(baseUrl, '/api/v1/auth/login', {
    mode: 'catalog',
    username: 'catalog.admin',
    password: 'CatalogSetupPassword#2026!',
  });
  assert.equal(login.status, 200);
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie);
  return cookie;
}

function makeCatalogWithAdmin(dir) {
  return createCatalog(dir, {
    skipEnvInitialAdmin: true,
    initialAdmin: {
      username: 'catalog.admin',
      password: 'CatalogSetupPassword#2026!',
    },
  });
}

test('#658: Catalog Administrator can reset one explicitly selected tutorial system over HTTP', async () => {
  const dir = makeTempDir();
  const catalog = makeCatalogWithAdmin(dir);
  const selected = catalog.createSystem({
    name: 'Admin Selected Tutorial',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
  });
  const other = catalog.createSystem({
    name: 'Admin Other Tutorial',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
  });
  const business = catalog.createSystem({
    name: 'Admin Business',
    currency: 'AUD',
    provisionModulesNow: false,
  });
  const app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
  const { server, baseUrl } = await startServer(app);
  try {
    const cookie = await loginCatalogAdmin(baseUrl);
    const response = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { systemId: selected.id, signOut: false },
      cookie
    );
    const responseBody = await response.text();
    assert.equal(response.status, 200, responseBody);
    assert.equal(JSON.parse(responseBody).deletedCount, 1);
    assert.equal(catalog.getSystemById(selected.id), null);
    assert.ok(catalog.getSystemById(other.id), 'unselected tutorial must remain');
    assert.ok(catalog.getSystemById(business.id), 'business system must remain');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await catalog.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#658: Catalog Administrator batch reset requires explicit allTutorials confirmation over HTTP', async () => {
  const dir = makeTempDir();
  const catalog = makeCatalogWithAdmin(dir);
  const first = catalog.createSystem({
    name: 'Admin Batch Tutorial One',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
  });
  const second = catalog.createSystem({
    name: 'Admin Batch Tutorial Two',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
  });
  const business = catalog.createSystem({
    name: 'Admin Batch Business',
    currency: 'AUD',
    provisionModulesNow: false,
  });
  const app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
  const { server, baseUrl } = await startServer(app);
  try {
    const cookie = await loginCatalogAdmin(baseUrl);
    for (const body of [{ signOut: false }, { allTutorials: false, signOut: false }]) {
      const denied = await postJson(baseUrl, '/api/v1/catalog/tutorial/reset', body, cookie);
      assert.equal(denied.status, 400);
      assert.ok(catalog.getSystemById(first.id), 'first tutorial must survive an unconfirmed batch request');
      assert.ok(catalog.getSystemById(second.id), 'second tutorial must survive an unconfirmed batch request');
      assert.ok(catalog.getSystemById(business.id), 'business system must survive an unconfirmed batch request');
    }

    const confirmed = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { allTutorials: true, signOut: false },
      cookie
    );
    const responseBody = await confirmed.text();
    assert.equal(confirmed.status, 200, responseBody);
    assert.equal(JSON.parse(responseBody).deletedCount, 2);
    assert.equal(catalog.getSystemById(first.id), null);
    assert.equal(catalog.getSystemById(second.id), null);
    assert.ok(catalog.getSystemById(business.id), 'batch reset must preserve business systems');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await catalog.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#658: archived and legacy-name-only system sessions cannot self-service reset over HTTP', async () => {
  const dir = makeTempDir();
  const catalog = makeCatalogWithAdmin(dir);
  catalog.createSystem({
    name: 'Active Business Anchor',
    currency: 'AUD',
    provisionModulesNow: false,
  });
  const password = 'LegacyTutorialPassword#2026!';
  const archived = catalog.createSystem({
    name: 'Archived Tutorial Session',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
    initialAdmin: {
      username: 'archived.owner',
      password,
      givenName: 'Archived',
      familyName: 'Owner',
      adminRole: 'admin',
    },
  });
  const legacy = catalog.createSystem({
    name: 'Mazo Resells legacy label',
    currency: 'AUD',
    provisionModulesNow: false,
    initialAdmin: {
      username: 'legacy.owner',
      password,
      givenName: 'Legacy',
      familyName: 'Owner',
      adminRole: 'admin',
    },
  });
  assert.equal(legacy.isTutorial, false, 'legacy name must not grant tutorial authority at creation');
  const app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
  const { server, baseUrl } = await startServer(app);
  try {
    const archivedLogin = await postJson(baseUrl, '/api/v1/auth/login', {
      systemSlug: archived.slug,
      username: 'archived.owner',
      password,
    });
    assert.equal(archivedLogin.status, 200);
    const archivedCookie = (archivedLogin.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(archivedCookie);
    catalog.setSystemArchived(archived.id, true, 'catalog.admin');
    const archivedDenied = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { signOut: false },
      archivedCookie
    );
    assert.equal(archivedDenied.status, 403);
    assert.ok(catalog.getSystemById(archived.id), 'archived tutorial must remain');

    const legacyLogin = await postJson(baseUrl, '/api/v1/auth/login', {
      systemSlug: legacy.slug,
      username: 'legacy.owner',
      password,
    });
    assert.equal(legacyLogin.status, 200);
    const legacyCookie = (legacyLogin.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(legacyCookie);
    // The legacy-name match is present from creation, but the persisted
    // tutorial marker remains false. Do not rewrite the immutable slug/path identity.
    const legacyDenied = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { signOut: false },
      legacyCookie
    );
    assert.equal(legacyDenied.status, 403);
    assert.ok(catalog.getSystemById(legacy.id), 'legacy-name/slug-only system must remain');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await catalog.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('#658: stale system session cannot reset another tutorial over HTTP', async () => {
  const dir = makeTempDir();
  const catalog = makeCatalogWithAdmin(dir);
  const password = 'StaleTutorialPassword#2026!';
  const stale = catalog.createSystem({
    name: 'Stale Tutorial Session',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
    initialAdmin: {
      username: 'stale.owner',
      password,
      givenName: 'Stale',
      familyName: 'Owner',
      adminRole: 'admin',
    },
  });
  const survivor = catalog.createSystem({
    name: 'Surviving Tutorial',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
  });
  const app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
  const { server, baseUrl } = await startServer(app);
  try {
    const login = await postJson(baseUrl, '/api/v1/auth/login', {
      systemSlug: stale.slug,
      username: 'stale.owner',
      password,
    });
    assert.equal(login.status, 200);
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie);

    catalog.deleteSystem(stale.id, 'catalog.admin');
    const denied = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { systemId: survivor.id, signOut: false },
      cookie
    );
    assert.ok([401, 403].includes(denied.status), `stale session should be denied, got ${denied.status}`);
    assert.ok(catalog.getSystemById(survivor.id), 'surviving tutorial must remain');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await catalog.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('#658: Catalog Administrator must explicitly opt in to archived tutorial batch reset over HTTP', async () => {
  const dir = makeTempDir();
  const catalog = makeCatalogWithAdmin(dir);
  const active = catalog.createSystem({
    name: 'Active Admin Tutorial',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
  });
  const archived = catalog.createSystem({
    name: 'Archived Admin Tutorial',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
  });
  catalog.setSystemArchived(archived.id, true, 'catalog.admin');
  const business = catalog.createSystem({
    name: 'Admin Archived Batch Business',
    currency: 'AUD',
    provisionModulesNow: false,
  });
  const app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
  const { server, baseUrl } = await startServer(app);
  try {
    const cookie = await loginCatalogAdmin(baseUrl);
    const defaultBatch = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { allTutorials: true, signOut: false },
      cookie
    );
    assert.equal(defaultBatch.status, 200);
    assert.equal((await defaultBatch.json()).deletedCount, 1);
    assert.equal(catalog.getSystemById(active.id), null);
    assert.ok(catalog.getSystemById(archived.id), 'archived tutorial must remain unless explicitly opted in');
    assert.ok(catalog.getSystemById(business.id), 'ordinary business system must remain');

    const optedInBatch = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { allTutorials: true, includeArchived: true, signOut: false },
      cookie
    );
    assert.equal(optedInBatch.status, 200);
    assert.equal((await optedInBatch.json()).deletedCount, 1);
    assert.equal(catalog.getSystemById(archived.id), null);
    assert.ok(catalog.getSystemById(business.id), 'ordinary business system must remain');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await catalog.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#658: denied reset audit is actor-bound and does not disclose the requested target', async () => {
  const dir = makeTempDir();
  const catalog = createCatalog(dir, {
    skipEnvInitialAdmin: true,
    initialAdmin: {
      username: 'catalog.admin',
      password: 'CatalogSetupPassword#2026!',
    },
  });
  const password = 'TutorialAuditPassword#2026!';
  const own = catalog.createSystem({
    name: 'Audit Own Tutorial',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
    initialAdmin: {
      username: 'tutorial.audit.owner',
      password,
      givenName: 'Tutorial',
      familyName: 'Audit Owner',
      adminRole: 'admin',
    },
  });
  const other = catalog.createSystem({
    name: 'Private Other Tutorial',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
  });
  const app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
  const { server, baseUrl } = await startServer(app);
  try {
    const login = await postJson(baseUrl, '/api/v1/auth/login', {
      systemSlug: own.slug,
      username: 'tutorial.audit.owner',
      password,
    });
    assert.equal(login.status, 200);
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie);

    const denied = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { systemId: other.id, signOut: false },
      cookie
    );
    const deniedBody = await denied.text();
    assert.equal(denied.status, 403);
    const deniedPayload = JSON.parse(deniedBody);
    // Correlation IDs are opaque metadata and may coincidentally contain the
    // same digits as a Catalog ID. Inspect only disclosure-bearing fields.
    const denialDisclosure = JSON.stringify({
      error: deniedPayload.error,
      details: deniedPayload.details,
      message: deniedPayload.errorDetails?.message,
      errorDetails: deniedPayload.errorDetails?.details,
    });
    assert.ok(!denialDisclosure.includes(other.slug));
    assert.ok(!new RegExp('\\b' + other.id + '\\b').test(denialDisclosure));
    assert.ok(catalog.getSystemById(own.id));
    assert.ok(catalog.getSystemById(other.id));

    const deniedEvents = catalog.listCatalogAuditEvents({
      action: 'catalog.resource_mutation',
      outcome: 'denied',
      limit: 500,
    }).events;
    const deniedEvent = deniedEvents.find((event) =>
      event.actor === 'erp-user:tutorial.audit.owner' &&
      event.targetId === '/catalog/tutorial/reset'
    );
    assert.ok(deniedEvent, 'denied request must create an actor-bound route audit event');
    const deniedDetails = JSON.stringify(deniedEvent.details);
    assert.ok(!deniedDetails.includes(other.slug));
    assert.ok(!deniedDetails.includes(String(other.id)));
    assert.equal(deniedEvent.outcome, 'denied');

    const ownReset = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { signOut: false },
      cookie
    );
    assert.equal(ownReset.status, 200);
    assert.equal(catalog.getSystemById(own.id), null);
    assert.ok(catalog.getSystemById(other.id), 'the other tutorial must survive the omitted-ID self-service reset');

    const successEvents = catalog.listCatalogAuditEvents({
      action: 'tutorial.factory_reset',
      outcome: 'success',
      limit: 500,
    }).events;
    const successEvent = successEvents.find((event) =>
      event.actor === 'tutorial.audit.owner' && event.targetId === own.slug
    );
    assert.ok(successEvent, 'successful reset must retain the distinct operation audit event');
    assert.ok(!JSON.stringify(successEvent.details).includes(other.slug));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await catalog.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
