import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getSchemaVersion, listAppliedMigrations, runMigrations } from '../../../src/models/shared/migrations.js';
import { applyPostingRulesMigrationV3 } from '../../../src/models/accounting/posting-rules.js';

test('Posting Rules v2 -> v3 forward migration creates posting_rules table and pre-v3 backup', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-pr-mig-'));
  const dbPath = path.join(tmpDir, 'books.db');
  try {
    const v2Db = new DatabaseSync(dbPath);
    v2Db.exec(`
      CREATE TABLE accounts (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT, name TEXT);
      PRAGMA user_version = 2;
    `);
    v2Db.close();

    const db = new DatabaseSync(dbPath);
    try {
      const res = runMigrations(db, {
        dbName: 'books',
        dbPath,
        appVersion: '1.2.0',
        minSupported: 1,
        migrations: [
          { version: 1, name: 'baseline_books_schema', up: () => {} },
          { version: 2, name: 'add_control_account_enforcement', up: () => {} },
          {
            version: 3,
            name: 'add_posting_rules_engine',
            up: (d) => applyPostingRulesMigrationV3(d),
          },
        ],
      });
      assert.equal(res.migrated, true);
      assert.equal(getSchemaVersion(db), 3);
      assert.ok(res.backupPath && fs.existsSync(res.backupPath));
      const applied = listAppliedMigrations(db);
      assert.ok(applied.some((m) => m.version === 3 && m.name === 'add_posting_rules_engine'));
      const tbl = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'posting_rules'")
        .get();
      assert.ok(tbl);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
