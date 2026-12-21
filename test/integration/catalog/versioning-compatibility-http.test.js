import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateCompatibilityMatrix, MODULE_MANIFESTS, satisfiesSemverRange } from '../../../src/models/shared/compatibility.js';
import { createCatalog, createZipBuffer } from '../../../src/models/catalog/catalog.js';
import { createApp } from '../../../src/app.js';

test('Compatibility Matrix, Catalog Diagnostics API, and Backup Restore Version Guards', async () => {
  // 1. Semver range & default module manifests compatibility
  assert.equal(satisfiesSemverRange('1.2.0', '^1.0'), true);
  assert.equal(satisfiesSemverRange('2.0.0', '^1.0'), false);
  const okMatrix = evaluateCompatibilityMatrix();
  assert.equal(okMatrix.compatible, true);
  assert.ok(okMatrix.checks.length >= 6);

  // 2. Detect incompatible requires/provides contract mismatch
  const badMatrix = evaluateCompatibilityMatrix([
    MODULE_MANIFESTS.erp,
    MODULE_MANIFESTS.books,
    {
      ...MODULE_MANIFESTS.leases,
      requires: { 'books-api': '^2.0' },
    },
  ]);
  assert.equal(badMatrix.compatible, false);
  const leaseCheck = badMatrix.checks.find((c) => c.moduleType === 'leases');
  assert.equal(leaseCheck.status, 'incompatible');
  assert.ok(leaseCheck.issues.length > 0);

  // 3. Verify Catalog Diagnostics exposes compatibility matrix & restore rejects newer backup manifest
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-compat-http-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
  });
  const sys = catalog.createSystem(
    { name: 'Compat Test ERP', currency: 'AUD', provisionModulesNow: false },
    'sysadmin'
  );
  const app = createApp(catalog, { erpDataDir: tmpDir });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const catLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'catalog', username: 'sysadmin', password: 'CatalogPassword123!' }),
    });
    assert.equal(catLogin.status, 200);
    const catCookie = catLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    const diagRes = await fetch(`${base}/api/v1/catalog/diagnostics`, { headers: { Cookie: catCookie } });
    assert.equal(diagRes.status, 200);
    const diagBody = await diagRes.json();
    assert.equal(diagBody.compatibility.compatible, true);
    assert.equal(diagBody.compatibility.uiVersion, '2.0');
    assert.equal(diagBody.compatibility.uiCodename, 'Daintree');
    assert.ok(Array.isArray(diagBody.compatibility.uiReleases) && diagBody.compatibility.uiReleases.length >= 2);
    assert.ok(diagBody.compatibility.checks.length >= 6);
    assert.equal(
      diagBody.compatibility.checks.find((c) => c.moduleType === 'erp')?.uiCodename,
      'Daintree'
    );
    assert.equal(
      diagBody.compatibility.checks.find((c) => c.moduleType === 'books')?.uiCodename,
      'Daintree'
    );
    assert.equal(
      diagBody.compatibility.checks.find((c) => c.moduleType === 'treasury')?.uiCodename,
      'Daintree'
    );
    assert.equal(
      diagBody.compatibility.checks.find((c) => c.moduleType === 'leases')?.uiCodename,
      'Kosciuszko'
    );
    assert.equal(
      diagBody.compatibility.checks.find((c) => c.moduleType === 'core')?.uiVersion,
      null
    );

    // Build a backup .zip stamped with a future books schemaVersion = 99 and verify restore rejects it
    const dbBytes = fs.readFileSync(path.join(tmpDir, 'systems', sys.dbFilename));
    const futureManifest = {
      archiveFormatVersion: 2,
      databases: { books: { schemaVersion: 99 } },
    };
    const futureZip = createZipBuffer([
      { name: sys.dbFilename, data: dbBytes },
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(futureManifest), 'utf8') },
    ]);
    assert.throws(
      () => catalog.restoreSystemFromZip(futureZip, { nameOverride: 'Future Restore' }, 'sysadmin'),
      /newer version of Entry\.ERP/i
    );
  } finally {
    server.close();
    app.erpApps?.leaseApp?.closeAll?.();
    app.erpApps?.loanApp?.closeAll?.();
    app.erpApps?.stockApp?.closeAll?.();
    app.erpApps?.payrollApp?.closeAll?.();
    app.erpApps?.closeIdentityDb?.();
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
