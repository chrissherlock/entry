import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createCatalogMigrationOpener } from '../../../src/models/catalog/migrate-to-catalog.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'entry-mig-682-'));
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function seedLegacyWalDatabase(dataDir) {
  const legacyDbPath = path.join(dataDir, 'ledger.db');
  const db = createDatabase(legacyDbPath, {
    attachmentsDir: path.join(dataDir, 'attachments'),
    writeSetupTokenFile: false,
    skipEnvInitialAdmin: true,
  });
  db.exec('PRAGMA journal_mode = WAL;');
  // Insert a second ledger and a journal entry that may remain in WAL until checkpointed.
  db.prepare(
    `INSERT INTO ledgers (name, currency, accounting_method, fiscal_year_start, fiscal_year_end, description, is_archived)
     VALUES ('WAL Preservation Ledger', 'AUD', 'accrual', '2026-07-01', '2027-06-30', 'WAL test', 0)`
  ).run();
  db.close();
  return legacyDbPath;
}

test('#682 AC-01.1 & AC-01.2 & AC-01.4: snapshot runs before schema mutation, preserves WAL contents, and passes integrity_check', async (t) => {
  const dataDir = tempDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const legacyDbPath = seedLegacyWalDatabase(dataDir);
  const originalBytesHash = sha256File(legacyDbPath);

  const openOrMigrate = createCatalogMigrationOpener();
  const catalog = await openOrMigrate(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  t.after(async () => catalog.closeAll());

  const backupPath = path.join(dataDir, 'ledger.db.pre-split.bak');
  assert.equal(fs.existsSync(backupPath), true, 'pre-split backup must be published');
  assert.equal(fs.lstatSync(backupPath).isSymbolicLink(), false, 'backup must not be a symlink');
  assert.equal(sha256File(legacyDbPath), originalBytesHash, 'original legacy ledger.db bytes must remain unmodified');

  const backupDb = new DatabaseSync(backupPath, { readOnly: true });
  try {
    const check = backupDb.prepare('PRAGMA integrity_check').get();
    assert.equal(check.integrity_check, 'ok');
    const names = backupDb.prepare('SELECT name FROM ledgers ORDER BY id ASC').all().map((r) => r.name);
    assert.ok(names.includes('WAL Preservation Ledger'), 'committed WAL ledger must be present in snapshot');
  } finally {
    backupDb.close();
  }
});

test('#682 AC-01.3: refuses migration without overwriting an existing operator-owned ledger.db.pre-split.bak', async (t) => {
  const dataDir = tempDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const legacyDbPath = seedLegacyWalDatabase(dataDir);
  const originalHash = sha256File(legacyDbPath);
  const existingBackup = path.join(dataDir, 'ledger.db.pre-split.bak');
  fs.writeFileSync(existingBackup, 'operator-owned-backup-sentinel', 'utf8');

  const openOrMigrate = createCatalogMigrationOpener();
  await assert.rejects(
    () => openOrMigrate(dataDir, { skipAutoSeed: true, disableTraceStore: true }),
    /backup destination already exists/i,
  );

  assert.equal(fs.readFileSync(existingBackup, 'utf8'), 'operator-owned-backup-sentinel');
  assert.equal(sha256File(legacyDbPath), originalHash);
  assert.equal(fs.existsSync(path.join(dataDir, 'catalog.db')), false);
});

test('#682 AC-01.5: injected downstream failures leave original source and published backup intact and recoverable', async (t) => {
  for (const failPoint of ['after-backup-publication', 'after-catalog-creation', 'after-tenant-database-copy']) {
    const dataDir = tempDir();
    try {
      const legacyDbPath = seedLegacyWalDatabase(dataDir);
      const originalHash = sha256File(legacyDbPath);

      const openOrMigrate = createCatalogMigrationOpener({
        onCheckpoint(stage) {
          if (stage === failPoint) {
            throw new Error(`Injected failure at ${failPoint}`);
          }
        },
      });

      await assert.rejects(
        () => openOrMigrate(dataDir, { skipAutoSeed: true, disableTraceStore: true }),
        new RegExp(`Injected failure at ${failPoint}`),
      );

      // Original source and published backup are both intact and pass integrity_check.
      assert.equal(sha256File(legacyDbPath), originalHash);
      const backupPath = path.join(dataDir, 'ledger.db.pre-split.bak');
      assert.equal(fs.existsSync(backupPath), true);
      const backupDb = new DatabaseSync(backupPath, { readOnly: true });
      try {
        assert.equal(backupDb.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
        const names = backupDb.prepare('SELECT name FROM ledgers').all().map((r) => r.name);
        assert.ok(names.includes('WAL Preservation Ledger'));
      } finally {
        backupDb.close();
      }
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
});
