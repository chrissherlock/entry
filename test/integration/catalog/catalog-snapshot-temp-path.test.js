import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { snapshotSqliteToBuffer } from '../../../src/models/catalog/catalog.js';

test('SQLite snapshot temporary paths ignore malicious caller labels and stay outside the label target', () => {
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-snapshot-outside-'));
  const dbPath = path.join(os.tmpdir(), 'entry-snapshot-source-' + process.pid + '-' + Date.now() + '.db');
  const before = fs.readdirSync(outsideDir).sort();
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("CREATE TABLE snapshot_probe (value TEXT); INSERT INTO snapshot_probe VALUES ('safe');");
    const maliciousLegacyLabel = '../../' + path.basename(outsideDir) + '/escaped';

    const snapshot = snapshotSqliteToBuffer(db, maliciousLegacyLabel);

    assert.ok(snapshot.subarray(0, 16).equals(Buffer.from('SQLite format 3\0', 'ascii')));
    assert.deepEqual(fs.readdirSync(outsideDir).sort(), before);
  } finally {
    db.close();
    fs.rmSync(dbPath, { force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});
