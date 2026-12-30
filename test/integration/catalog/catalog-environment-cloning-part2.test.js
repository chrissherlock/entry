import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

function reservedGenerationTargetPath(catalog, dataDir, targetRole) {
  const row = catalog.catalogDb.prepare(
    'SELECT generation_id AS generationId, erp_guid AS erpGuid FROM catalog_path_generations ORDER BY rowid DESC LIMIT 1'
  ).get();
  assert.ok(row, 'clone must reserve a path generation before touching target storage');
  const generation = catalog.pathReservations.read({
    generationId: row.generationId,
    erpGuid: row.erpGuid,
  });
  const claim = generation?.claims.find((entry) => entry.targetRole === targetRole);
  assert.ok(claim, `clone generation must reserve the ${targetRole} path`);
  return path.resolve(fs.realpathSync(dataDir), ...claim.relativePath.split('/'));
}

function assertFreshRegisteredIdentity(catalog, source, target) {
  assert.notEqual(target.erpGuid, source.erpGuid, 'new tenant must receive a fresh ERP GUID');
  const sourceErp = catalog.catalogDb.prepare(
    'SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
  ).get(source.erpGuid);
  const targetErp = catalog.catalogDb.prepare(
    'SELECT erp_guid, lifecycle_state, origin_system_id FROM catalog_erp_identities WHERE erp_guid = ?'
  ).get(target.erpGuid);
  assert.deepEqual({ ...sourceErp }, {
    erp_guid: source.erpGuid,
    lifecycle_state: 'ACTIVE',
    origin_system_id: source.id,
  });
  assert.equal(targetErp?.lifecycle_state, 'ACTIVE');
  assert.equal(targetErp?.origin_system_id, target.id);

  const sourceModules = catalog.catalogDb.prepare(
    'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
  ).all(source.erpGuid);
  const targetModules = catalog.catalogDb.prepare(
    'SELECT module_type, module_guid, lifecycle_state FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
  ).all(target.erpGuid);
  assert.equal(targetModules.length, sourceModules.length, 'target must register every source module type');
  assert.deepEqual(sourceModules.map((row) => row.module_type), targetModules.map((row) => row.module_type));
  for (let index = 0; index < sourceModules.length; index += 1) {
    assert.notEqual(
      targetModules[index].module_guid,
      sourceModules[index].module_guid,
      `target ${targetModules[index].module_type} module GUID must be fresh`,
    );
    assert.equal(targetModules[index].lifecycle_state, 'ACTIVE');
  }
  assert.equal(
    new Set(targetModules.map((row) => row.module_guid)).size,
    targetModules.length,
    'target module GUIDs must be unique',
  );
  assert.equal(
    catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid).count,
    1,
    'clone must not duplicate or replace the source ERP identity row',
  );
}

function assertPersistedErpIdentity(ctx, system) {
  const rows = ctx.erpStore.db.prepare(
    'SELECT id, erp_guid FROM erp_metadata ORDER BY id'
  ).all();
  assert.deepEqual(
    rows.map((row) => ({ id: Number(row.id), erp_guid: row.erp_guid })),
    [{ id: 1, erp_guid: system.erpGuid }],
    'the target ERP metadata row must contain exactly the fresh Catalog GUID',
  );
}

function snapshotBooksLogicalState(db) {
  const schema = db.prepare(
    "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"
  ).all().map((row) => ({ ...row }));
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all();
  const tableContents = tables.map(({ name }) => {
    const quotedName = `"${String(name).replaceAll('"', '""')}"`;
    const rows = db.prepare(`SELECT * FROM ${quotedName}`).all()
      .map((row) => ({ ...row }))
      .sort((left, right) => {
        const leftKey = JSON.stringify(left);
        const rightKey = JSON.stringify(right);
        return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
      });
    return { name, rows };
  });
  return { schema, tableContents };
}

function captureUnrelatedTenantState(catalog, dataDir, system) {
  const booksPath = path.join(dataDir, 'systems', system.dbFilename);
  const attachmentsDir = path.join(dataDir, 'systems', system.attachmentsDirname);
  fs.mkdirSync(attachmentsDir, { recursive: true });
  const sentinelPath = path.join(attachmentsDir, 'rollback-unrelated-sentinel.bin');
  fs.writeFileSync(sentinelPath, 'UNRELATED_TENANT_MUST_REMAIN_UNCHANGED');
  return {
    booksBytes: fs.readFileSync(booksPath),
    attachmentBytes: fs.readFileSync(sentinelPath),
    erpIdentity: { ...catalog.catalogDb.prepare(
      'SELECT * FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(system.erpGuid) },
    moduleIdentities: catalog.catalogDb.prepare(
      'SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
    ).all(system.erpGuid).map((row) => ({ ...row })),
  };
}

function assertUnrelatedTenantUnchanged(catalog, dataDir, system, before) {
  assert.deepEqual(fs.readFileSync(path.join(dataDir, 'systems', system.dbFilename)), before.booksBytes);
  assert.deepEqual(
    fs.readFileSync(path.join(dataDir, 'systems', system.attachmentsDirname, 'rollback-unrelated-sentinel.bin')),
    before.attachmentBytes,
  );
  assert.deepEqual(
    { ...catalog.catalogDb.prepare('SELECT * FROM catalog_erp_identities WHERE erp_guid = ?').get(system.erpGuid) },
    before.erpIdentity,
  );
  assert.deepEqual(
    catalog.catalogDb.prepare('SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type')
      .all(system.erpGuid).map((row) => ({ ...row })),
    before.moduleIdentities,
  );
}

function assertActivePathGeneration(catalog, system) {
  assert.ok(system.pathGenerationId, 'new systems must expose their immutable path-generation ID');
  const generation = catalog.pathReservations.read({
    generationId: system.pathGenerationId,
    erpGuid: system.erpGuid,
  });
  assert.equal(generation.lifecycleState, 'active');
  assert.ok(generation.claims.length > 0);
  return generation;
}

function snapshotUsernameAttribution(db) {
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all();
  const snapshot = {};
  for (const { name: tableName } of tables) {
    if (tableName === 'audit_logs') continue;
    const quotedTable = `"${String(tableName).replaceAll('"', '""')}"`;
    const columns = db.prepare(`PRAGMA table_info(${quotedTable})`).all();
    for (const column of columns) {
      if (!String(column.name || '').toLowerCase().endsWith('_username')) continue;
      const quotedColumn = `"${String(column.name).replaceAll('"', '""')}"`;
      snapshot[`${tableName}.${column.name}`] = db.prepare(
        `SELECT ${quotedColumn} AS value FROM ${quotedTable}
         WHERE ${quotedColumn} IS NOT NULL AND TRIM(CAST(${quotedColumn} AS TEXT)) <> ''
         ORDER BY ${quotedColumn}`
      ).all().map((row) => String(row.value));
    }
  }
  return snapshot;
}

test('clone modes enforce exact Books, ERP, satellite and attachment data boundaries', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-data-boundary-'));
  const catalog = createCatalog(tmpDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const source = catalog.createSystem({
    name: 'Clone Data Boundary Source',
    provisionModulesNow: false,
  });
  const sourceCtx = catalog.getSystemContext(source.slug);
  sourceCtx.db.exec('CREATE TABLE clone_source_books_marker (value TEXT NOT NULL)');
  sourceCtx.db.prepare('INSERT INTO clone_source_books_marker (value) VALUES (?)').run('BOOKS_SOURCE_SENTINEL');
  sourceCtx.erpStore.db.exec('CREATE TABLE clone_source_erp_marker (value TEXT NOT NULL)');
  sourceCtx.erpStore.db.prepare('INSERT INTO clone_source_erp_marker (value) VALUES (?)').run('ERP_SOURCE_SENTINEL');

  const attachmentName = 'clone-boundary-source.bin';
  const attachmentBytes = Buffer.from('SOURCE_ATTACHMENT_SENTINEL');
  const sourceAttachmentPath = path.join(tmpDir, 'systems', source.attachmentsDirname, attachmentName);
  fs.writeFileSync(sourceAttachmentPath, attachmentBytes);

  const sourceLeases = source.modules.find((module) => module.moduleType === 'leases');
  assert.ok(sourceLeases?.dbFilename, 'source lease module must expose its root-relative database path');
  const sourceSatellitePath = path.join(tmpDir, sourceLeases.dbFilename);
  fs.mkdirSync(path.dirname(sourceSatellitePath), { recursive: true });
  fs.writeFileSync(sourceSatellitePath, 'SOURCE_SATELLITE_SENTINEL');

  const cases = [
    { mode: 'deidentified', environment: 'dev', password: 'BoundaryDevPassword123' },
    { mode: 'full_unmasked', environment: 'prod', password: 'BoundaryProdPassword123', confirmUnmaskedData: true },
    { mode: 'structure_only', environment: 'test', password: 'BoundaryTestPassword123' },
  ];

  for (const entry of cases) {
    const cloned = catalog.cloneSystem(source.id, {
      name: `Clone Boundary ${entry.mode}`,
      environment: entry.environment,
      cloneMode: entry.mode,
      confirmUnmaskedData: entry.confirmUnmaskedData === true,
      devAdminUsername: 'test-bootstrap-operator',
      devPassword: entry.password,
    });
    assertFreshRegisteredIdentity(catalog, source, cloned.system);

    const targetCtx = catalog.getSystemContext(cloned.system.slug);
    assertPersistedErpIdentity(targetCtx, cloned.system);
    const booksMarker = targetCtx.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'clone_source_books_marker'"
    ).get();
    if (entry.mode === 'structure_only') {
      assert.equal(booksMarker, undefined, 'structure-only must not copy source Books database bytes');
      assert.equal(targetCtx.db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count, 0);
    } else {
      assert.ok(booksMarker, `${entry.mode} must start from the source Books database`);
      assert.equal(
        targetCtx.db.prepare('SELECT value FROM clone_source_books_marker').get().value,
        'BOOKS_SOURCE_SENTINEL'
      );
    }

    const targetErpMarker = targetCtx.erpStore.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'clone_source_erp_marker'"
    ).get();
    assert.equal(targetErpMarker, undefined, `${entry.mode} must create a fresh ERP database, not copy source ERP bytes`);

    const targetLeases = cloned.system.modules.find((module) => module.moduleType === 'leases');
    const targetSatellitePath = path.join(tmpDir, targetLeases.dbFilename);
    if (fs.existsSync(targetSatellitePath)) {
      assert.notEqual(
        fs.readFileSync(targetSatellitePath, 'utf8'),
        'SOURCE_SATELLITE_SENTINEL',
        `${entry.mode} must not copy source satellite database bytes`
      );
    }

    const targetAttachmentPath = path.join(tmpDir, 'systems', cloned.system.attachmentsDirname, attachmentName);
    assert.equal(
      fs.existsSync(targetAttachmentPath),
      entry.mode === 'full_unmasked',
      `${entry.mode} attachment disposition must match the approved clone-mode matrix`
    );
    if (entry.mode === 'full_unmasked') {
      assert.deepEqual(fs.readFileSync(targetAttachmentPath), attachmentBytes);
    } else {
      assert.equal(
        targetCtx.db.prepare('SELECT COUNT(*) AS count FROM entry_attachments').get().count,
        0,
        `${entry.mode} must not retain source attachment metadata`
      );
    }

  }

  assert.equal(fs.readFileSync(sourceSatellitePath, 'utf8'), 'SOURCE_SATELLITE_SENTINEL');
  assert.deepEqual(fs.readFileSync(sourceAttachmentPath), attachmentBytes);
});

test('clone rejects unknown modes and unconfirmed unmasked clones before target reservation', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-invalid-mode-'));
  const catalog = createCatalog(tmpDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const source = catalog.createSystem({
    name: 'Invalid Clone Mode Source',
    provisionModulesNow: false,
  });
  const snapshot = () => ({
    systems: catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(),
    systemFiles: fs.readdirSync(catalog.systemsDir).sort(),
    erpDirectories: fs.readdirSync(path.join(tmpDir, 'erps')).sort(),
    generations: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_path_generations').get().count,
  });
  const before = snapshot();

  for (const invalidMode of ['future_mode', null, 'DEIDENTIFIED']) {
    assert.throws(
      () => catalog.cloneSystem(source.id, {
        name: `Invalid Clone ${String(invalidMode)}`,
        cloneMode: invalidMode,
        devAdminUsername: 'test-bootstrap-operator',
        devPassword: 'InvalidModePassword123',
      }),
      (error) => error?.code === 'CLONE_MODE_INVALID',
    );
    assert.deepEqual(snapshot(), before, 'invalid clone mode must leave no Catalog or filesystem target residue');
  }

  assert.throws(
    () => catalog.cloneSystem(source.id, {
      name: 'Unconfirmed Unmasked Clone',
      cloneMode: 'full_unmasked',
      devAdminUsername: 'test-bootstrap-operator',
      devPassword: 'UnconfirmedClonePassword123',
    }),
    /Explicit confirmation is required/,
  );
  assert.deepEqual(snapshot(), before, 'unconfirmed unmasked clone must leave no target reservation or files');
});


test('clone rejects inconsistent source module registry and enablement state before target reservation', async (t) => {
  const cases = [
    {
      label: 'malformed enabled-module JSON',
      mutate: (catalog, source) => catalog.catalogDb.prepare(
        'UPDATE systems SET enabled_modules_json = ? WHERE id = ?'
      ).run('{broken', source.id),
    },
    {
      label: 'unknown enabled module',
      mutate: (catalog, source) => catalog.catalogDb.prepare(
        'UPDATE systems SET enabled_modules_json = ? WHERE id = ?'
      ).run(JSON.stringify(['leases', 'ghost-module']), source.id),
    },
    {
      label: 'duplicate enabled module',
      mutate: (catalog, source) => catalog.catalogDb.prepare(
        'UPDATE systems SET enabled_modules_json = ? WHERE id = ?'
      ).run(JSON.stringify(['leases', 'leases']), source.id),
    },
    {
      label: 'enabled module marked disabled in Catalog',
      mutate: (catalog, source) => catalog.catalogDb.prepare(
        "UPDATE erp_modules SET status = 'disabled' WHERE erp_guid = ? AND module_type = 'leases'"
      ).run(source.erpGuid),
    },
    {
      label: 'missing Catalog module row',
      mutate: (catalog, source) => catalog.catalogDb.prepare(
        'DELETE FROM erp_modules WHERE erp_guid = ? AND module_type = ?'
      ).run(source.erpGuid, 'leases'),
    },
    {
      label: 'non-ACTIVE permanent module identity',
      mutate: (catalog, source) => {
        catalog.catalogDb.prepare(
          'DELETE FROM erp_modules WHERE erp_guid = ? AND module_type = ?'
        ).run(source.erpGuid, 'leases');
        catalog.catalogDb.prepare(
          "UPDATE catalog_module_identities SET lifecycle_state = 'TOMBSTONED', tombstoned_at = ? WHERE erp_guid = ? AND module_type = ?"
        ).run(new Date().toISOString(), source.erpGuid, 'leases');
      },
    },
  ];

  for (const [index, entry] of cases.entries()) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `entry-clone-module-state-${index}-`));
    const catalog = createCatalog(tmpDir, { skipAutoSeed: true });
    try {
      const source = catalog.createSystem({
        name: `Clone Module State Source ${index}`,
        provisionModulesNow: false,
      });
      entry.mutate(catalog, source);
      const snapshot = () => ({
        systems: catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(),
        generations: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_path_generations').get().count,
        systemFiles: fs.readdirSync(catalog.systemsDir).sort(),
        erpDirectories: fs.readdirSync(path.join(tmpDir, 'erps')).sort(),
      });
      const before = snapshot();
      assert.throws(
        () => catalog.cloneSystem(source.id, {
          name: `Rejected Clone ${index}`,
          cloneMode: 'structure_only',
          devAdminUsername: 'test-bootstrap-operator',
          devPassword: 'RejectedClonePassword123',
        }),
        (error) => error?.code === 'CLONE_SOURCE_MODULE_STATE_INVALID',
        entry.label
      );
      assert.deepEqual(snapshot(), before, `${entry.label}: rejection must precede target reservation`);
    } finally {
      await catalog.closeAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});
