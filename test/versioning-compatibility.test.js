import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  getSchemaVersion,
  listAppliedMigrations,
  runMigrations,
  SchemaVersionError,
} from '../src/models/shared/migrations.js';
import {
  evaluateCompatibilityMatrix,
  MODULE_MANIFESTS,
  satisfiesSemverRange,
} from '../src/models/shared/compatibility.js';
import { createCatalog, createZipBuffer } from '../src/models/catalog/catalog.js';
import { createApp } from '../src/app.js';

test('Multi-Database Versioning: forward migration v1 -> v2 with pre-migration backup, dryRun, SCHEMA_NEWER_THAN_APP, and SCHEMA_TOO_OLD', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-mig-test-'));
  const dbPath = path.join(tmpDir, 'sample.db');
  const db = new DatabaseSync(dbPath);
  try {
    // 1. Baseline v1
    const r1 = runMigrations(db, {
      dbName: 'sample',
      dbPath,
      appVersion: '1.0.0',
      minSupported: 1,
      migrations: [
        {
          version: 1,
          name: 'init_items',
          up: (d) => d.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);'),
        },
      ],
    });
    assert.equal(r1.migrated, true);
    assert.equal(getSchemaVersion(db), 1);

    // 2. Dry-run preview for v2
    const v2List = [
      { version: 1, name: 'init_items', up: () => {} },
      {
        version: 2,
        name: 'add_notes_col',
        up: (d) => d.exec('ALTER TABLE items ADD COLUMN notes TEXT DEFAULT "";'),
      },
    ];
    const dry = runMigrations(db, {
      dbName: 'sample',
      dbPath,
      appVersion: '1.1.0',
      minSupported: 1,
      migrations: v2List,
      dryRun: true,
    });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.pending.length, 1);
    assert.equal(dry.pending[0].version, 2);
    assert.equal(getSchemaVersion(db), 1);

    // 3. Apply v1 -> v2 and verify automatic pre-migration backup
    const r2 = runMigrations(db, {
      dbName: 'sample',
      dbPath,
      appVersion: '1.1.0',
      minSupported: 1,
      migrations: v2List,
    });
    assert.equal(r2.migrated, true);
    assert.equal(getSchemaVersion(db), 2);
    assert.ok(r2.backupPath && fs.existsSync(r2.backupPath), 'Expected pre-migration .bak file on disk');
    assert.equal(listAppliedMigrations(db).length, 2);

    // 4. Reject SCHEMA_NEWER_THAN_APP (user_version = 999)
    db.exec('PRAGMA user_version = 999;');
    assert.throws(
      () =>
        runMigrations(db, {
          dbName: 'sample',
          dbPath,
          appVersion: '1.1.0',
          minSupported: 1,
          migrations: v2List,
        }),
      (err) => err instanceof SchemaVersionError && err.code === 'SCHEMA_NEWER_THAN_APP'
    );

    // 5. Reject SCHEMA_TOO_OLD (user_version = 1 when minSupported = 2)
    db.exec('PRAGMA user_version = 1;');
    assert.throws(
      () =>
        runMigrations(db, {
          dbName: 'sample',
          dbPath,
          appVersion: '2.0.0',
          minSupported: 2,
          migrations: v2List,
        }),
      (err) => err instanceof SchemaVersionError && err.code === 'SCHEMA_TOO_OLD'
    );
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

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
    assert.ok(diagBody.compatibility.checks.length >= 6);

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
