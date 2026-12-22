import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
import { createApp } from '../../../src/app.js';

const PASSWORD = 'A-strong-test-password-123';

async function createHttpFixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-tutorial-reset-http-'));
  let catalog = null;
  let app = null;
  let server = null;
  t.after(async () => {
    server?.closeAllConnections?.();
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    await app?.closeAll?.();
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true });
  catalog.createCatalogAdmin({
    username: 'catalog-admin',
    displayName: 'Catalog Admin',
    password: PASSWORD,
  }, 'test');
  const catalogToken = catalog.loginCatalogAdmin({
    username: 'catalog-admin',
    password: PASSWORD,
  }).token;

  app = createApp(catalog);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const baseURL = `http://127.0.0.1:${server.address().port}`;

  return {
    catalog,
    request: (route, options = {}) => fetch(new URL(route, baseURL), options),
    catalogCookie: `entry_session=${encodeURIComponent(`catalog.${catalogToken}`)}`,
    async createSystem({ name, isTutorial = false, archive = false }) {
      const system = catalog.createSystem({
        name,
        currency: 'AUD',
        enabledModules: [],
        provisionModulesNow: false,
        isTutorial,
        initialAdmin: {
          username: 'tenant-admin',
          password: PASSWORD,
          adminRole: 'admin',
          givenName: 'Tenant',
          familyName: 'Administrator',
        },
      }, 'catalog-admin');
      const context = catalog.getSystemContext(system.slug);
      const token = context.auth.login({
        username: 'tenant-admin',
        password: PASSWORD,
        duty: 'admin',
      }).token;
      if (archive) catalog.setSystemArchived(system.id, true, 'catalog-admin');
      return {
        system,
        cookie: `entry_session=${encodeURIComponent(`sys.${system.slug}.${token}`)}`,
      };
    },
  };
}

test('tutorial user can reset only the exact active tutorial system when ID is omitted', async (t) => {
  const fixture = await createHttpFixture(t);
  const own = await fixture.createSystem({ name: 'Own Tutorial', isTutorial: true });
  const other = await fixture.createSystem({ name: 'Other Tutorial', isTutorial: true });

  const response = await fixture.request('/api/v1/catalog/tutorial/reset', {
    method: 'POST',
    headers: { Cookie: own.cookie },
  });
  assert.equal(response.status, 200, await response.clone().text());
  const payload = await response.json();
  assert.equal(payload.deletedCount, 1);
  assert.deepEqual(payload.deletedNames, ['Own Tutorial']);
  assert.equal(payload.signedOut, true);
  assert.equal(fixture.catalog.getSystemById(own.system.id), null);
  assert.ok(fixture.catalog.getSystemById(other.system.id), 'another tutorial must remain untouched');
});

test('tutorial user cannot target another tutorial system by caller-supplied ID', async (t) => {
  const fixture = await createHttpFixture(t);
  const own = await fixture.createSystem({ name: 'Own Tutorial', isTutorial: true });
  const other = await fixture.createSystem({ name: 'Other Tutorial', isTutorial: true });

  const response = await fixture.request('/api/v1/catalog/tutorial/reset', {
    method: 'POST',
    headers: { Cookie: own.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ systemId: other.system.id }),
  });
  assert.equal(response.status, 403);
  assert.ok(fixture.catalog.getSystemById(own.system.id));
  assert.ok(fixture.catalog.getSystemById(other.system.id));

  const audit = fixture.catalog.listCatalogAuditEvents({ limit: 100 }).events;
  const deniedEvent = audit.find((event) =>
    event.actor === 'erp-user:tenant-admin' &&
    event.outcome === 'denied' &&
    event.targetId === '/catalog/tutorial/reset'
  );
  assert.ok(deniedEvent, 'denied request must be audited at the route boundary');
  assert.equal(JSON.stringify(deniedEvent.details).includes(String(other.system.id)), false);
});

test('ordinary tenant user cannot invoke tutorial factory reset', async (t) => {
  const fixture = await createHttpFixture(t);
  const business = await fixture.createSystem({ name: 'Ordinary Business' });

  const response = await fixture.request('/api/v1/catalog/tutorial/reset', {
    method: 'POST',
    headers: { Cookie: business.cookie },
  });
  assert.equal(response.status, 403);
  assert.ok(fixture.catalog.getSystemById(business.system.id));
});

test('legacy name-only tutorial match cannot authorise self-service reset', async (t) => {
  const fixture = await createHttpFixture(t);
  const legacy = await fixture.createSystem({ name: 'Mazo Resells Legacy Label', isTutorial: false });

  const response = await fixture.request('/api/v1/catalog/tutorial/reset', {
    method: 'POST',
    headers: { Cookie: legacy.cookie },
  });
  assert.equal(response.status, 403);
  assert.ok(fixture.catalog.getSystemById(legacy.system.id));
});

test('archived tutorial session cannot invoke self-service reset', async (t) => {
  const fixture = await createHttpFixture(t);
  const archived = await fixture.createSystem({
    name: 'Archived Tutorial',
    isTutorial: true,
    archive: true,
  });

  const response = await fixture.request('/api/v1/catalog/tutorial/reset', {
    method: 'POST',
    headers: { Cookie: archived.cookie },
  });
  assert.equal(response.status, 403);
  assert.ok(fixture.catalog.getSystemById(archived.system.id));
});

test('Catalog admin must explicitly confirm batch reset and may then reset eligible tutorials', async (t) => {
  const fixture = await createHttpFixture(t);
  const first = await fixture.createSystem({ name: 'Admin Tutorial One', isTutorial: true });
  const second = await fixture.createSystem({ name: 'Admin Tutorial Two', isTutorial: true });

  const unconfirmed = await fixture.request('/api/v1/catalog/tutorial/reset', {
    method: 'POST',
    headers: { Cookie: fixture.catalogCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(unconfirmed.status, 400);
  assert.ok(fixture.catalog.getSystemById(first.system.id));
  assert.ok(fixture.catalog.getSystemById(second.system.id));

  const confirmed = await fixture.request('/api/v1/catalog/tutorial/reset', {
    method: 'POST',
    headers: { Cookie: fixture.catalogCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ allTutorials: true }),
  });
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const payload = await confirmed.json();
  assert.equal(payload.deletedCount, 2);
  assert.equal(fixture.catalog.getSystemById(first.system.id), null);
  assert.equal(fixture.catalog.getSystemById(second.system.id), null);
});
