import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { applyCatalogErpIdentityMigrationV1 } from '../../../src/models/catalog/erp-identity-migration.js';
import { createApp } from '../../../src/app.js';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tutorial-reset-http-'));
}

function createCatalogForDeletionFixture(dir, options = {}) {
  return createCatalog(dir, options);
}

function applyIdentityMigration(catalog) {
  return applyCatalogErpIdentityMigrationV1(catalog.catalogDb);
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
  const catalog = createCatalogForDeletionFixture(dir, { skipEnvInitialAdmin: true });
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
  const catalog = createCatalogForDeletionFixture(dir, {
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
  const business = catalog.createSystem({
    name: 'Ordinary Business Target',
    currency: 'AUD',
    provisionModulesNow: false,
  });
  const app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
  const { server, baseUrl } = await startServer(app);
  try {
    applyIdentityMigration(catalog);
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

    const businessTargetAttempt = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { systemId: business.id, signOut: false },
      cookie
    );
    assert.equal(businessTargetAttempt.status, 403);
    assert.ok(catalog.getSystemById(own.id), 'active tutorial must survive a business-target request');
    assert.ok(catalog.getSystemById(business.id), 'business target must survive a tutorial-user request');

    const spoofedAuthorityAttempt = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      {
        systemId: other.id,
        activeSystemId: other.id,
        authority: 'catalog-admin',
        allTutorials: true,
        username: 'attacker',
        actor: 'attacker',
        actorUsername: 'attacker',
        signOut: false,
      },
      cookie
    );
    assert.equal(spoofedAuthorityAttempt.status, 403);
    assert.ok(catalog.getSystemById(own.id), 'body-supplied authority and active ID must not retarget the session');
    assert.ok(catalog.getSystemById(other.id), 'body-supplied Catalog-admin authority must not reset another tutorial');

    const reset = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      {
        systemId: own.id,
        activeSystemId: other.id,
        authority: 'catalog-admin',
        allTutorials: true,
        username: 'spoofed.username',
        actor: 'spoofed.actor',
        actorUsername: 'spoofed.actorUsername',
        signOut: false,
      },
      cookie
    );
    const resetBody = await reset.text();
    assert.equal(reset.status, 200, `Reset endpoint response: ${resetBody}`);
    const result = JSON.parse(resetBody);
    assert.equal(result.deletedCount, 1);
    assert.equal(result.signedOut, true, 'successful self-service reset must invalidate the tutorial session');
    assert.match(reset.headers.get('set-cookie') || '', /Max-Age=0/i, 'successful self-service reset must clear the session cookie');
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
  const catalog = createCatalogForDeletionFixture(dir, {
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
    applyIdentityMigration(catalog);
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

    const unmarkedSelfTarget = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { systemId: business.id, signOut: false },
      cookie
    );
    assert.equal(unmarkedSelfTarget.status, 403, 'an unmarked active system cannot use tutorial self-service');
    assert.ok(catalog.getSystemById(business.id), 'unmarked active system must remain after self-service denial');
    assert.ok(catalog.getSystemById(tutorial.id), 'tutorial target must remain after unmarked-session denial');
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
  return createCatalogForDeletionFixture(dir, {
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
  const archived = catalog.createSystem({
    name: 'Admin Archived Single Target',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
  });
  catalog.setSystemArchived(archived.id, true, 'catalog.admin');
  const app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
  const { server, baseUrl } = await startServer(app);
  try {
    const cookie = await loginCatalogAdmin(baseUrl);
    for (const invalidId of ['not-a-system-id', '0', '-1', '1.5', 999999999, business.id]) {
      applyIdentityMigration(catalog);
    const denied = await postJson(
        baseUrl,
        '/api/v1/catalog/tutorial/reset',
        { systemId: invalidId, signOut: false },
        cookie
      );
      assert.equal(denied.status, 400, `invalid/non-tutorial admin target ${invalidId} must be rejected`);
      assert.ok(catalog.getSystemById(selected.id), 'selected tutorial must survive invalid admin target');
      assert.ok(catalog.getSystemById(business.id), 'business system must survive invalid admin target');
    }

    const archivedWithoutOptIn = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { systemId: archived.id, signOut: false },
      cookie
    );
    assert.equal(archivedWithoutOptIn.status, 400, 'single archived target requires explicit opt-in');
    assert.ok(catalog.getSystemById(archived.id), 'archived tutorial must survive a request without opt-in');

    const archivedWithOptIn = await postJson(
      baseUrl,
      '/api/v1/catalog/tutorial/reset',
      { systemId: archived.id, includeArchived: true, signOut: false },
      cookie
    );
    assert.equal(archivedWithOptIn.status, 200);
    assert.equal((await archivedWithOptIn.json()).deletedCount, 1);
    assert.equal(catalog.getSystemById(archived.id), null, 'explicit single-target archived opt-in permits reset');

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
    for (const confirmation of ['true', 1, {}, []]) {
      applyIdentityMigration(catalog);
    const denied = await postJson(
        baseUrl,
        '/api/v1/catalog/tutorial/reset',
        { allTutorials: confirmation, signOut: false },
        cookie
      );
      assert.equal(denied.status, 400, `non-boolean batch confirmation ${JSON.stringify(confirmation)} must be rejected`);
      assert.ok(catalog.getSystemById(first.id), 'first tutorial must survive non-boolean batch confirmation');
      assert.ok(catalog.getSystemById(second.id), 'second tutorial must survive non-boolean batch confirmation');
      assert.ok(catalog.getSystemById(business.id), 'business system must survive non-boolean batch confirmation');
    }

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
    applyIdentityMigration(catalog);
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

    applyIdentityMigration(catalog);
    catalog.deleteSystem(stale.id, 'catalog.admin', {
      actor: {
        kind: 'catalog_admin',
        principalId: 'catalog-admin:1',
        catalogUserId: 1,
        username: 'catalog.admin',
        authMethod: 'test-catalog-session',
      },
      idempotencyKey: 'tutorial-http-stale-delete',
    });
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
    applyIdentityMigration(catalog);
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
  const catalog = createCatalogForDeletionFixture(dir, {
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
    applyIdentityMigration(catalog);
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
      {
        systemId: other.id,
        username: 'spoofed.denial.username',
        actor: 'spoofed.denial.actor',
        actorUsername: 'spoofed.denial.actorUsername',
        signOut: false,
      },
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
      action: 'catalog.tutorial_factory_reset_attempt',
      outcome: 'denied',
      limit: 500,
    }).events;
    const deniedEvent = deniedEvents.find((event) =>
      event.actor === 'erp-user:tutorial.audit.owner' &&
      event.targetId === String(own.id)
    );
    assert.ok(deniedEvent, 'denied request must create an actor-bound tutorial-reset audit event');
    assert.equal(deniedEvent.targetType, 'catalog-tutorial-reset');
    assert.equal(deniedEvent.details.authority, 'tutorial-self-service');
    assert.equal(deniedEvent.details.operationType, 'self-service');
    assert.equal(deniedEvent.details.targetScope, 'authenticated-active-system');
    assert.deepEqual(deniedEvent.details.targetIds, []);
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
      event.actor === 'tutorial.audit.owner' && event.targetId === String(own.id)
    );
    assert.ok(successEvent, 'successful reset must retain the distinct operation audit event');
    assert.equal(successEvent.details.authority, 'tutorial-self-service');
    assert.equal(successEvent.details.selectorType, 'tutorial-self-service');
    assert.equal(successEvent.details.targetScope, 'authenticated-active-system');
    assert.ok(!JSON.stringify(successEvent.details).includes(other.slug));
    const requestSuccess = catalog.listCatalogAuditEvents({
      action: 'catalog.tutorial_factory_reset_attempt',
      outcome: 'success',
      limit: 500,
    }).events.find((event) => event.actor === 'erp-user:tutorial.audit.owner');
    assert.ok(requestSuccess, 'successful self-service request must record its request-level operation');
    assert.equal(requestSuccess.details.operationType, 'self-service');
    assert.deepEqual(requestSuccess.details.targetIds, [String(own.id)]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await catalog.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('#667: Catalog Administrator reset audit distinguishes single-target and batch attempts', async () => {
  const dir = makeTempDir();
  const catalog = makeCatalogWithAdmin(dir);
  const single = catalog.createSystem({
    name: 'Audit Admin Single Tutorial',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
  });
  const batchOne = catalog.createSystem({
    name: 'Audit Admin Batch One',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
  });
  const batchTwo = catalog.createSystem({
    name: 'Audit Admin Batch Two',
    currency: 'AUD',
    isTutorial: true,
    provisionModulesNow: false,
  });
  const app = createApp(catalog, { disableRateLimit: true, disableAuthLockout: true });
  const { server, baseUrl } = await startServer(app);
  try {
    const cookie = await loginCatalogAdmin(baseUrl);
    applyIdentityMigration(catalog);
    const deniedAdminResponse = await postJson(
      baseUrl, '/api/v1/catalog/tutorial/reset',
      { systemId: 999999, signOut: false }, cookie
    );
    assert.equal(deniedAdminResponse.status, 400);
    const deniedAdminEvent = catalog.listCatalogAuditEvents({
      action: 'catalog.tutorial_factory_reset_attempt', outcome: 'failure', limit: 500,
    }).events.find((event) => event.actor === 'catalog-admin:catalog.admin');
    assert.ok(deniedAdminEvent, 'invalid administrator target must produce a request-level failure audit event');
    assert.equal(deniedAdminEvent.reasonCode, 'HTTP_CLIENT_ERROR');
    assert.equal(deniedAdminEvent.details.operationType, 'administrator-single');
    assert.equal(deniedAdminEvent.details.targetScope, 'explicit-single-target');
    assert.deepEqual(deniedAdminEvent.details.targetIds, []);
    assert.equal(deniedAdminEvent.targetId, '/catalog/tutorial/reset');
    assert.ok(deniedAdminEvent.requestId, 'denied reset audit must preserve request correlation');

    const singleResponse = await postJson(
      baseUrl, '/api/v1/catalog/tutorial/reset',
      { systemId: single.id, signOut: false }, cookie
    );
    assert.equal(singleResponse.status, 200);
    const singleEvent = catalog.listCatalogAuditEvents({
      action: 'catalog.tutorial_factory_reset_attempt', outcome: 'success', limit: 500,
    }).events.find((event) => event.details.operationType === 'administrator-single');
    assert.ok(singleEvent, 'administrator single-target reset must have a request-level audit event');
    assert.equal(singleEvent.actor, 'catalog-admin:catalog.admin');
    assert.equal(singleEvent.details.authority, 'catalog-admin');
    assert.equal(singleEvent.details.targetScope, 'explicit-single-target');
    assert.deepEqual(singleEvent.details.targetIds, [String(single.id)]);

    const batchResponse = await postJson(
      baseUrl, '/api/v1/catalog/tutorial/reset',
      { allTutorials: true, signOut: false }, cookie
    );
    assert.equal(batchResponse.status, 200);
    const batchEvent = catalog.listCatalogAuditEvents({
      action: 'catalog.tutorial_factory_reset_attempt', outcome: 'success', limit: 500,
    }).events.find((event) => event.details.operationType === 'administrator-batch');
    assert.ok(batchEvent, 'administrator batch reset must have a request-level audit event');
    assert.equal(batchEvent.details.authority, 'catalog-admin');
    assert.equal(batchEvent.details.targetScope, 'all-tutorial-systems');
    assert.deepEqual(batchEvent.details.targetIds.sort(), [String(batchOne.id), String(batchTwo.id)].sort());
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await catalog.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
