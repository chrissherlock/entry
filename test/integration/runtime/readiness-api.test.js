import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { evaluateReadiness } from '../../../src/runtime.js';
import { createApp } from '../../../src/app.js';

test('#13 Readiness: multi-DB readiness distinguishes ready, per-system degraded, system-targeted unready, and catalog unavailable without leaking file paths', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-readyz-'));
  const cat = createCatalog(tmpDir, { seedDefaultAdmin: true, disableTraceStore: true });
  try {
    const s1 = cat.createSystem({ name: 'Alpha Entity', currency: 'AUD' }, 'admin');
    const s2 = cat.createSystem({ name: 'Beta Entity', currency: 'AUD' }, 'admin');

    // 1. Normal multi-system operation -> ready (200)
    const rNormal = evaluateReadiness({ catalog: cat });
    assert.equal(rNormal.ok, true);
    assert.equal(rNormal.status, 'ready');
    assert.equal(rNormal.checks.catalog, 'ok');
    assert.equal(rNormal.checks.systems.healthy, 2);
    assert.equal(rNormal.checks.systems.degraded, 0);

    // 2. Corrupt/break one isolated system DB -> global /readyz reports degraded (200) without taking healthy systems down,
    //    while targeted ?system=beta-entity reports unready (503) and NEVER leaks filesystem paths!
    cat.closeSystemContext(s2.slug);
    const s2DbPath = path.join(cat.systemsDir, s2.dbFilename);
    fs.writeFileSync(s2DbPath, 'not-a-valid-sqlite-database');

    const rGlobalDegraded = evaluateReadiness({ catalog: cat });
    assert.equal(rGlobalDegraded.ok, true);
    assert.equal(rGlobalDegraded.status, 'degraded');
    assert.equal(rGlobalDegraded.checks.systems.healthy, 1);
    assert.equal(rGlobalDegraded.checks.systems.degraded, 1);
    assert.deepEqual(rGlobalDegraded.checks.systems.degradedSlugs, [s2.slug]);
    assert.equal(JSON.stringify(rGlobalDegraded).includes(tmpDir), false);

    const rTargetedBad = evaluateReadiness({ catalog: cat, systemSlug: s2.slug });
    assert.equal(rTargetedBad.ok, false);
    assert.equal(rTargetedBad.status, 'unready');
    assert.equal(rTargetedBad.checks.system.status, 'unavailable');

    const rTargetedGood = evaluateReadiness({ catalog: cat, systemSlug: s1.slug });
    assert.equal(rTargetedGood.ok, true);
    assert.equal(rTargetedGood.status, 'ready');

    // 3. HTTP /livez & /readyz endpoints
    const app = createApp(cat, { disableRateLimit: true, disableAuthLockout: true });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    try {
      const liveRes = await fetch(`${baseUrl}/livez`);
      assert.equal(liveRes.status, 200);
      assert.equal((await liveRes.json()).status, 'live');

      const badSysRes = await fetch(`${baseUrl}/readyz?system=${encodeURIComponent(s2.slug)}`);
      assert.equal(badSysRes.status, 503);
      const badSysText = await badSysRes.text();
      assert.equal(badSysText.includes(tmpDir), false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    // 4. Catalog unavailable -> unready (503)
    await cat.closeAll();
    const rCatDown = evaluateReadiness({ catalog: cat });
    assert.equal(rCatDown.ok, false);
    assert.equal(rCatDown.status, 'unready');
    assert.equal(rCatDown.checks.catalog, 'unavailable');
  } finally {
    await cat.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
