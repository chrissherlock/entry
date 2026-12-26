import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

test('Catalog Admin login failures, successful sessions and logout emit structured events', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-auth-audit-'));
  let catalog = null;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  catalog = createCatalog(dataDir, { skipAutoSeed: true });

  catalog.createCatalogAdmin({
    username: 'audit-admin', displayName: 'Audit Admin',
    password: 'A-strong-test-password-123',
  }, 'bootstrap');

  assert.throws(() => catalog.loginCatalogAdmin({
    username: 'audit-admin', password: 'incorrect-password',
  }), /Invalid Catalog Administrator/);
  const login = catalog.loginCatalogAdmin({
    username: 'audit-admin', password: 'A-strong-test-password-123',
  });
  assert.ok(catalog.getCatalogSessionUser(login.token));
  catalog.logoutCatalogAdmin(login.token);
  assert.equal(catalog.getCatalogSessionUser(login.token), null);

  const events = catalog.listCatalogAuditEvents({ limit: 100 }).events;
  assert.ok(events.some((event) => event.action === 'catalog.authentication_denied' &&
    event.reasonCode === 'INVALID_CATALOG_CREDENTIALS'));
  assert.ok(events.some((event) => event.action === 'catalog.authentication_succeeded' &&
    event.actor === 'catalog-admin:audit-admin'));
  assert.ok(events.some((event) => event.action === 'catalog.logout' &&
    event.actor === 'catalog-admin:audit-admin'));
  assert.equal(catalog.verifyCatalogAuditChain().valid, true);
});
