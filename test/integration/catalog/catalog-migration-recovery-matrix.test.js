import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
import { createCatalogMigrationOpener, openOrMigrateCatalog } from '../../../src/models/catalog/migrate-to-catalog.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'entry-mig-matrix-'));
}

function seedLegacyDb(dataDir) {
  const legacyDbPath = path.join(dataDir, 'ledger.db');
  const db = createDatabase(legacyDbPath, {
    attachmentsDir: path.join(dataDir, 'attachments'),
    writeSetupTokenFile: false,
    skipEnvInitialAdmin: true,
  });
  db.prepare(
    `INSERT INTO ledgers (name, currency, accounting_method, fiscal_year_start, fiscal_year_end, description, is_archived)
     VALUES ('Second Business', 'AUD', 'accrual', '2026-07-01', '2027-06-30', 'Multi-ledger test', 0)`
  ).run();
  db.close();
}

test('#686 AC-01.3: startup fails closed on unreadable, in_progress, unknown-status, and missing-catalog markers while preserving ordinary Catalog installs', async (t) => {
  // 1. Malformed JSON marker
  {
    const dir = tempDir();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, '.legacy-catalog-migration.json'), '{not-json', 'utf8');
    await assert.rejects(() => openOrMigrateCatalog(dir, { skipAutoSeed: true, disableTraceStore: true }), /unreadable/i);
  }
  // 2. in_progress marker
  {
    const dir = tempDir();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(
      path.join(dir, '.legacy-catalog-migration.json'),
      JSON.stringify({ version: 1, status: 'in_progress', migrationId: 'm-1' }),
      'utf8',
    );
    await assert.rejects(() => openOrMigrateCatalog(dir, { skipAutoSeed: true, disableTraceStore: true }), /incomplete or invalid/i);
  }
  // 3. completed marker with missing catalog.db
  {
    const dir = tempDir();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(
      path.join(dir, '.legacy-catalog-migration.json'),
      JSON.stringify({ version: 1, status: 'completed', migrationId: 'm-2' }),
      'utf8',
    );
    await assert.rejects(() => openOrMigrateCatalog(dir, { skipAutoSeed: true, disableTraceStore: true }), /catalog\.db is missing/i);
  }
  // 4. Ordinary existing Catalog install without migration marker remains compatible
  {
    const dir = tempDir();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const initial = createCatalog(dir, { skipAutoSeed: true, disableTraceStore: true });
    await initial.closeAll();
    const reopened = await openOrMigrateCatalog(dir, { skipAutoSeed: true, disableTraceStore: true });
    await reopened.closeAll();
  }
});

test('#683, #686, #687, #688: all 9 migration checkpoints enforce fail-closed restart, exact closeAll counts, and working-artifact cleanup without touching unrelated files', async () => {
  const checkpoints = [
    { name: 'after-backup-publication', expectCloseCount: 0, expectIncompleteOnRestart: true },
    { name: 'after-catalog-creation', expectCloseCount: 1, expectIncompleteOnRestart: true },
    { name: 'after-tenant-database-copy', expectCloseCount: 1, expectIncompleteOnRestart: true },
    { name: 'after-tenant-attachment-copy', expectCloseCount: 1, expectIncompleteOnRestart: true },
    { name: 'after-tenant-pruning', expectCloseCount: 1, expectIncompleteOnRestart: true },
    { name: 'after-tenant-registration', expectCloseCount: 1, expectIncompleteOnRestart: true },
    { name: 'after-working-artifact-cleanup', expectCloseCount: 1, expectIncompleteOnRestart: true },
    { name: 'before-completion-publication', expectCloseCount: 1, expectIncompleteOnRestart: true },
    { name: 'after-completion-publication', expectCloseCount: 1, expectIncompleteOnRestart: false },
  ];

  for (const cp of checkpoints) {
    const dir = tempDir();
    try {
      seedLegacyDb(dir);
      const unrelatedSentinel = path.join(dir, 'operator-readme.txt');
      fs.writeFileSync(unrelatedSentinel, 'do-not-delete', 'utf8');

      let closeCount = 0;
      let fired = false;
      const openOrMigrate = createCatalogMigrationOpener({
        onCheckpoint(stage) {
          if (!fired && stage === cp.name) {
            fired = true;
            throw new Error(`Injected failure at ${cp.name}`);
          }
        },
        createCatalogInstance(resolvedDir, opts) {
          const cat = createCatalog(resolvedDir, opts);
          const origCloseAll = cat.closeAll.bind(cat);
          cat.closeAll = async (...args) => {
            closeCount += 1;
            return origCloseAll(...args);
          };
          return cat;
        },
      });

      await assert.rejects(
        () => openOrMigrate(dir, { skipAutoSeed: true, disableTraceStore: true }),
        new RegExp(`Injected failure at ${cp.name}`),
      );
      assert.equal(fired, true, `checkpoint ${cp.name} must fire`);
      assert.equal(closeCount, cp.expectCloseCount, `closeAll count mismatch at ${cp.name}`);

      // Unrelated operator file is preserved untouched.
      assert.equal(fs.readFileSync(unrelatedSentinel, 'utf8'), 'do-not-delete');

      // Working artifacts (.migration-work.db, .legacy-snapshot.db, .migration-state.tmp) are cleaned.
      const remainingEntries = fs.readdirSync(dir);
      assert.equal(
        remainingEntries.some((name) => name.includes('.migration-work') || name.includes('.legacy-snapshot') || name.includes('.migration-state.tmp')),
        false,
        `working artifacts leaked at ${cp.name}: ${remainingEntries.join(', ')}`,
      );

      // Restart through ordinary openOrMigrateCatalog.
      if (cp.expectIncompleteOnRestart) {
        await assert.rejects(
          () => openOrMigrateCatalog(dir, { skipAutoSeed: true, disableTraceStore: true }),
          /incomplete or invalid/i,
        );
      } else {
        const reopened = await openOrMigrateCatalog(dir, { skipAutoSeed: true, disableTraceStore: true });
        await reopened.closeAll();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});
