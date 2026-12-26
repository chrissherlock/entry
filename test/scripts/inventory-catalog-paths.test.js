import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createTestCatalog as createCatalog } from '../helpers/catalog-identity.js';
import { inventoryCatalogPaths } from '../../scripts/inventory-catalog-paths.mjs';

function snapshotTree(root) {
  const entries = [];
  function walk(directory, relativeDirectory = '') {
    for (const name of fs.readdirSync(directory).sort()) {
      const absolutePath = path.join(directory, name);
      const relativePath = relativeDirectory ? relativeDirectory + '/' + name : name;
      const stat = fs.lstatSync(absolutePath);
      const entry = {
        relativePath,
        type: stat.isSymbolicLink() ? 'symlink' : stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other',
        mode: (stat.mode & 0o7777).toString(8),
        size: Number(stat.size),
      };
      if (stat.isFile()) {
        entry.contentHash = Buffer.from(fs.readFileSync(absolutePath)).toString('base64');
      } else if (stat.isSymbolicLink()) {
        entry.linkTarget = fs.readlinkSync(absolutePath);
      }
      entries.push(entry);
      if (stat.isDirectory()) walk(absolutePath, relativePath);
    }
  }
  walk(root);
  return entries;
}

async function createFixture(names = ['Inventory Alpha']) {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-path-inventory-')));
  const catalog = createCatalog(dataDir, { skipAutoSeed: true });
  const systems = names.map((name) => catalog.createSystem({ name, provisionModulesNow: true }));
  const moduleRows = systems.flatMap((system) => catalog.listErpModules(system.erpGuid));
  await catalog.closeAll();
  return { dataDir, systems, moduleRows };
}

test('Catalog path inventory is deterministic and strictly read-only for a clean layout', async () => {
  const { dataDir, systems, moduleRows } = await createFixture();
  try {
    for (const module of moduleRows.filter((row) => row.moduleType !== 'books')) {
      const expectedFolder = module.moduleType === 'leases' ? 'leasing' : module.moduleType;
      assert.equal(module.dbFilename, 'apps/' + expectedFolder + '/' + systems[0].slug + '.db');
    }
    const before = snapshotTree(dataDir);
    const first = inventoryCatalogPaths({ dataDir });
    const second = inventoryCatalogPaths({ dataDir });

    assert.deepEqual(first, second);
    assert.equal(first.status, 'clean', JSON.stringify(first.findings));
    assert.equal(first.counts.systems, 1);
    assert.equal(first.systems.length, 1);
    assert.equal(first.systems[0].isArchived, false);
    assert.ok(first.modules.length > 0);
    assert.ok(first.claims.some((claim) => claim.role === 'books-db' && claim.ownerRef));
    assert.ok(first.claims.some((claim) => claim.role === 'attachments-directory' && claim.ownerRef));
    assert.ok(first.claims.some((claim) => claim.role === 'erp-db' && claim.ownerRef));
    assert.deepEqual(snapshotTree(dataDir), before);
    assert.ok(systems[0].slug);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Catalog path inventory reports missing, orphan and symlink paths without following outside targets', async () => {
  const { dataDir, systems } = await createFixture();
  const outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-path-inventory-outside-')));
  try {
    const system = systems[0];
    const booksPath = path.join(dataDir, 'systems', system.dbFilename);
    const attachmentsDir = path.join(dataDir, 'systems', system.attachmentsDirname);
    fs.rmSync(booksPath, { force: true });
    fs.writeFileSync(booksPath + '-wal', 'sidecar');
    fs.writeFileSync(path.join(dataDir, 'systems', 'orphan-books.db'), 'orphan');
    fs.writeFileSync(path.join(dataDir, 'systems', '.migration-working.db'), 'partial-migration-artifact');
    fs.mkdirSync(path.join(dataDir, 'apps', 'loans'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'apps', 'loans', 'orphan-module.db'), 'orphan');
    fs.mkdirSync(path.join(dataDir, 'erps', 'orphan-guid'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'erps', 'orphan-guid', 'erp.db'), 'orphan-erp');
    const outsideFile = path.join(outsideDir, 'sentinel.txt');
    fs.writeFileSync(outsideFile, 'outside-sentinel');
    fs.symlinkSync(outsideFile, path.join(attachmentsDir, 'linked-sentinel.txt'));

    const report = inventoryCatalogPaths({ dataDir });
    const findingTypes = report.findings.map((finding) => finding.type);
    assert.ok(findingTypes.includes('missing-required-path'));
    assert.ok(findingTypes.includes('orphan-path'));
    assert.ok(findingTypes.includes('symlink'));
    assert.ok(report.claims.some((claim) => claim.role === 'books-db-wal' && claim.state === 'present'));
    assert.ok(report.findings.filter((finding) => finding.type === 'orphan-path').length >= 3);
    const symlinkFinding = report.findings.find((finding) => finding.type === 'symlink');
    assert.equal(symlinkFinding.relativePath, undefined, 'attachment descendant names must be withheld');
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'outside-sentinel');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('Catalog path inventory detects duplicate attachment ownership and unsafe persisted paths', async () => {
  const { dataDir, systems } = await createFixture(['Inventory Alpha', 'Inventory Beta']);
  try {
    const db = new DatabaseSync(path.join(dataDir, 'catalog.db'));
    db.exec('PRAGMA foreign_keys = OFF'); // Deliberately create a corrupt persisted fixture for read-only inventory.
    try {
      // This fixture intentionally models a previously persisted/corrupted
      // Catalog whose path identities predate the current immutable guards.
      // Drop only the update guards in this disposable fixture so the
      // read-only inventory can prove it detects unsafe legacy state.
      db.exec(`
        DROP TRIGGER IF EXISTS trg_catalog_system_path_generation_immutable;
        DROP TRIGGER IF EXISTS trg_catalog_module_path_generation_immutable;
        DROP TRIGGER IF EXISTS trg_catalog_module_identity_update;
      `);
      db.prepare('UPDATE systems SET attachments_dirname = ?, db_filename = ? WHERE id = ?')
        .run(systems[0].attachmentsDirname, '../outside-books.db', systems[1].id);
      db.prepare('UPDATE erp_modules SET erp_guid = ? WHERE erp_guid = ? AND module_type = ?')
        .run('orphan-erp-guid', systems[0].erpGuid, 'leases');
      db.prepare('UPDATE erp_modules SET db_filename = ? WHERE erp_guid = ? AND module_type = ?')
        .run('apps/loans/default.db', systems[0].erpGuid, 'loans');
    } finally {
      db.close();
    }

    const report = inventoryCatalogPaths({ dataDir });
    const findingTypes = report.findings.map((finding) => finding.type);
    assert.ok(findingTypes.includes('path-collision'));
    assert.ok(findingTypes.includes('unsafe-path'));
    assert.ok(findingTypes.includes('ambiguous-module-owner'));
    assert.ok(findingTypes.includes('module-path-mismatch'));
    const verifyDb = new DatabaseSync(path.join(dataDir, 'catalog.db'), { readOnly: true });
    try {
      assert.equal(verifyDb.prepare('SELECT db_filename FROM erp_modules WHERE erp_guid = ? AND module_type = ?').get(systems[0].erpGuid, 'loans').db_filename, 'apps/loans/default.db');
    } finally {
      verifyDb.close();
    }
    assert.equal(fs.existsSync(path.join(path.dirname(dataDir), 'outside-books.db')), false);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Catalog path inventory rejects a symlinked DATA_DIR or catalog database', async () => {
  const { dataDir } = await createFixture();
  const outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-path-inventory-root-outside-')));
  const linkedRoot = path.join(path.dirname(dataDir), path.basename(dataDir) + '-linked');
  const linkedCatalog = path.join(outsideDir, 'catalog-link');
  try {
    fs.symlinkSync(dataDir, linkedRoot, 'dir');
    assert.throws(() => inventoryCatalogPaths({ dataDir: linkedRoot }), /non-symlink|symlink|canonical/i);

    fs.symlinkSync(path.join(dataDir, 'catalog.db'), linkedCatalog);
    const dataDirWithLinkedCatalog = path.join(outsideDir, 'data');
    fs.mkdirSync(dataDirWithLinkedCatalog);
    fs.symlinkSync(path.join(dataDir, 'catalog.db'), path.join(dataDirWithLinkedCatalog, 'catalog.db'));
    assert.throws(() => inventoryCatalogPaths({ dataDir: dataDirWithLinkedCatalog }), /regular, non-symlink/i);
  } finally {
    fs.rmSync(linkedRoot, { force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});


test('Catalog path inventory detects case-insensitive collisions before cross-platform reservation', async () => {
  const { dataDir, systems } = await createFixture(['Inventory Alpha', 'Inventory Beta']);
  try {
    const db = new DatabaseSync(path.join(dataDir, 'catalog.db'));
    try {
      // Simulate a legacy/corrupt persisted identity in this disposable test
      // database; normal Catalog writes remain protected by the immutable
      // generation trigger.
      db.exec('DROP TRIGGER IF EXISTS trg_catalog_system_path_generation_immutable');
      db.prepare('UPDATE systems SET db_filename = ? WHERE id = ?')
        .run(systems[0].dbFilename.toUpperCase(), systems[1].id);
    } finally {
      db.close();
    }

    const report = inventoryCatalogPaths({ dataDir });
    assert.ok(report.findings.some((finding) => finding.type === 'case-insensitive-path-collision'));
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('Catalog path inventory refuses WAL/SHM/journal sidecars rather than opening a live or uncheckpointed database', async () => {
  const { dataDir } = await createFixture();
  try {
    const walPath = path.join(dataDir, 'catalog.db-wal');
    fs.writeFileSync(walPath, '');
    const before = snapshotTree(dataDir);

    assert.throws(() => inventoryCatalogPaths({ dataDir }), /sidecar catalog\.db-wal exists/i);
    assert.deepEqual(snapshotTree(dataDir), before);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
