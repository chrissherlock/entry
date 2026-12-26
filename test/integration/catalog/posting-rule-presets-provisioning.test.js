import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';
import { startHttpServer } from '../../helpers/http.js';

describe('Posting Rule Presets — Auto-Seeding & HTTP Integration Tests', () => {
  it('auto-seeds default Posting Rules on createSystem, on enabling a new module, and via POST /api/v1/posting-rules/seed-defaults', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-pr-http-'));
    let catalog = null;
    let app = null;
    let server = null;
    try {
      catalog = createCatalog(tmpDir, {
        initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
      });

      const sys = catalog.createSystem(
        {
          name: 'Preset ERP',
          currency: 'AUD',
          environment: 'prod',
          initialAdmin: {
            username: 'erp.admin',
            givenName: 'Alex',
            familyName: 'Admin',
            password: 'ErpAdminPassword123!',
            adminRole: 'admin',
          },
        },
        'sysadmin'
      );

      const ctx = catalog.getSystemContext(sys.slug);
      // 1. Enabling/provisioning Entry.Investments automatically creates standard accounts & seeds 4 investment.* rules
      catalog.provisionErpModules(sys.id, ['investments'], 'sysadmin');
      const invRules = ctx.db.prepare("SELECT COUNT(*) AS c FROM posting_rules WHERE module_key = 'entry.investments'").get().c;
      assert.equal(invRules, 4);

      // 2. HTTP POST /api/v1/posting-rules/seed-defaults under Admin Duty seeds all enabled modules non-destructively
      app = createApp(catalog, { erpDataDir: tmpDir });
      server = await startHttpServer(app);
      const base = server.baseUrl;
      const loginRes = await fetch(`${base}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'erp.admin',
          password: 'ErpAdminPassword123!',
          duty: 'admin',
          systemSlug: sys.slug,
        }),
      });
      assert.equal(loginRes.status, 200);
      const cookie = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

      const seedRes = await fetch(`${base}/api/v1/posting-rules/seed-defaults`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: cookie },
        body: JSON.stringify({ modules: ['treasury'] }),
      });
      assert.equal(seedRes.status, 200);
      const seedBody = await seedRes.json();
      assert.equal(seedBody.rulesCreated, 3);
      assert.deepEqual(seedBody.modulesProcessed, ['treasury']);
    } finally {
      try {
        await server?.close();
      } finally {
        try {
          await app?.closeAll?.();
        } finally {
          try {
            await catalog?.closeAll?.();
          } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          }
        }
      }
    }
  });
});
