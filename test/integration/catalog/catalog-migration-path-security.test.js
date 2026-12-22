import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createDatabase } from '../../../src/models/ledger/db.js';
import { openOrMigrateCatalog } from '../../../src/models/catalog/migrate-to-catalog.js';

test('legacy Catalog migration refuses a symlinked systems root before copying tenant files', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-migration-path-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-migration-outside-'));
  try {
    const legacyDbPath = path.join(dataDir, 'ledger.db');
    const legacyDb = createDatabase(legacyDbPath, {
      attachmentsDir: path.join(dataDir, 'attachments'),
    });
    legacyDb.close();

    fs.writeFileSync(path.join(outsideDir, 'sentinel'), 'outside-migration-sentinel');
    fs.symlinkSync(outsideDir, path.join(dataDir, 'systems'), 'dir');

    await assert.rejects(openOrMigrateCatalog(dataDir), /symbolic link/i);
    assert.deepEqual(fs.readdirSync(outsideDir), ['sentinel']);
    assert.equal(
      fs.readFileSync(path.join(outsideDir, 'sentinel'), 'utf8'),
      'outside-migration-sentinel'
    );
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('legacy Catalog migration preflights existing tenant destinations before backup or Catalog creation', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-migration-preflight-'));
  try {
    const legacyDbPath = path.join(dataDir, 'ledger.db');
    const legacyDb = createDatabase(legacyDbPath, {
      attachmentsDir: path.join(dataDir, 'attachments'),
    });
    legacyDb.prepare("INSERT INTO ledgers (name) VALUES ('Later Conflict')").run();
    legacyDb.close();

    const systemsDir = path.join(dataDir, 'systems');
    fs.mkdirSync(systemsDir);
    const conflictingTarget = path.join(systemsDir, 'later-conflict.db');
    fs.writeFileSync(conflictingTarget, 'pre-existing tenant file');

    await assert.rejects(openOrMigrateCatalog(dataDir), /destination already exists/i);
    assert.equal(fs.existsSync(path.join(dataDir, 'catalog.db')), false);
    assert.equal(fs.existsSync(path.join(dataDir, 'ledger.db.pre-split.bak')), false);
    assert.equal(fs.existsSync(path.join(systemsDir, 'default.db')), false);
    assert.equal(fs.readFileSync(conflictingTarget, 'utf8'), 'pre-existing tenant file');
    assert.deepEqual(fs.readdirSync(systemsDir), ['later-conflict.db']);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

