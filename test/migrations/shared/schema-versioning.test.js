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
} from '../../../src/models/shared/migrations.js';
import {
  evaluateCompatibilityMatrix,
  MODULE_MANIFESTS,
  satisfiesSemverRange,
} from '../../../src/models/shared/compatibility.js';
import { createCatalog, createZipBuffer } from '../../../src/models/catalog/catalog.js';
import { createApp } from '../../../src/app.js';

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
