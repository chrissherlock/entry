import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../../src/app.js';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { LEGACY_OPERATIONAL_ROUTES } from '../../../src/middleware/legacy-operational-deprecation.js';

const PREFIXES = LEGACY_OPERATIONAL_ROUTES.map((route) => route.legacyPrefix);

async function withConfiguredApp(envOverrides, fn) {
  const previous = {};
  for (const [key, value] of Object.entries(envOverrides)) {
    previous[key] = process.env[key];
    process.env[key] = value;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-legacy-quarantine-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });
  try {
    catalog.createSystem(
      {
        name: 'Legacy Quarantine Corp',
        slug: 'legacy-quarantine',
        environment: 'prod',
        adminUser: {
          username: 'admin.lq',
          givenName: 'Admin',
          familyName: 'Quarantine',
          password: 'AdminPassword123!',
          adminRole: 'admin',
        },
      },
      'sysadmin'
    );
    const app = createApp(catalog, { erpDataDir: tmpDir });
    const server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      await fn({ base, systemSlug: 'legacy-quarantine' });
    } finally {
      server.close();
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('#1395 AC-01.1: HTTP write-freeze blocks all legacy operational prefixes and disable env retires them', async () => {
  await withConfiguredApp(
    { ENTRY_BLOCK_LEGACY_OPERATIONAL_WRITES: '1', ENTRY_DISABLE_LEGACY_OPERATIONAL_ROUTES: '0' },
    async ({ base }) => {
      for (const prefix of PREFIXES) {
        const res = await fetch(`${base}/api/v1${prefix}/probe`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          body: '{}',
        });
        assert.equal(res.status, 410, `Expected 410 write-freeze for ${prefix}, got ${res.status}`);
        const body = await res.json();
        assert.equal(body.code, 'LEGACY_OPERATIONAL_WRITE_RETIRED');
        assert.ok(body.canonicalModuleId, `Expected canonical module for ${prefix}`);
        assert.equal(res.headers.get('x-canonical-module'), body.canonicalModuleId);
      }
      const readRes = await fetch(`${base}/api/v1/bills/probe`, {
        method: 'GET',
        headers: { 'X-Requested-With': 'fetch' },
      });
      assert.notEqual(readRes.status, 410);
      assert.equal(readRes.headers.get('x-canonical-module'), 'entry.books.ap');
    }
  );

  await withConfiguredApp(
    { ENTRY_BLOCK_LEGACY_OPERATIONAL_WRITES: '0', ENTRY_DISABLE_LEGACY_OPERATIONAL_ROUTES: '1' },
    async ({ base }) => {
      for (const prefix of PREFIXES) {
        for (const method of ['GET', 'POST']) {
          const res = await fetch(`${base}/api/v1${prefix}/probe`, {
            method,
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'fetch',
            },
            ...(method === 'POST' ? { body: '{}' } : {}),
          });
          assert.equal(res.status, 410, `Expected disabled route 410 for ${method} ${prefix}`);
          const body = await res.json();
          assert.equal(body.code, 'LEGACY_OPERATIONAL_ROUTE_RETIRED');
        }
      }
    }
  );
});
