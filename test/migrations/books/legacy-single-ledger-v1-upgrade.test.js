import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../../../src/models/ledger/db.js';

test('legacy single-ledger database is rejected with an actionable reset message', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-legacy-books-'));
  const dbFile = path.join(tmpDir, 'legacy.db');
  const legacyDb = new DatabaseSync(dbFile);
  legacyDb.exec(`
    CREATE TABLE accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      type TEXT NOT NULL
    );
  `);
  legacyDb.close();

  try {
    assert.throws(
      () => createDatabase(dbFile),
      (error) => error.code === 'BOOKS_LEGACY_SINGLE_LEDGER_UNSUPPORTED'
        && /recreate it using the current Entry version/.test(error.message)
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
