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

test('clone preserves a disabled optional module identity without enabling it', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-disabled-module-'));
  const catalog = createCatalog(tmpDir, { skipAutoSeed: true });
  t.after(async () => {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  const source = catalog.createSystem({ name: 'Disabled Module Source', provisionModulesNow: false });
  catalog.catalogDb.prepare('UPDATE systems SET enabled_modules_json = ? WHERE id = ?')
    .run(JSON.stringify(['loans', 'stock', 'payroll']), source.id);
  catalog.catalogDb.prepare("UPDATE erp_modules SET status = 'disabled' WHERE erp_guid = ? AND module_type = 'leases'")
    .run(source.erpGuid);

  const cloned = catalog.cloneSystem(source.id, {
    name: 'Disabled Module Clone',
    cloneMode: 'structure_only',
    devAdminUsername: 'test-bootstrap-operator',
    devPassword: 'DisabledModuleClone123',
  });
  assert.equal(cloned.system.enabledModules.includes('leases'), false);
  const leasesModule = cloned.system.modules.find((module) => module.moduleType === 'leases');
  assert.equal(leasesModule.status, 'disabled');
  assert.equal(
    catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_module_identities WHERE module_guid = ?')
      .get(leasesModule.moduleGuid).lifecycle_state,
    'ACTIVE',
    'disabled optional modules retain an ACTIVE permanent identity'
  );
});


test('clone-as-new rolls back owned targets and tombstones published identities after late failure', async (t) => {
  const diagnosticsEnabled = process.env.ENTRY_CATALOG_CLONE_TEST_TRACE === '1';
  const testStartedAt = process.hrtime.bigint();
  const elapsedMs = () => Number(process.hrtime.bigint() - testStartedAt) / 1e6;
  const trace = (mode, stage, details = {}) => {
    if (!diagnosticsEnabled) return;
    console.log('[catalog-clone-test-trace]', JSON.stringify({
      test: 'clone-as-new-rolls-back-owned-targets',
      mode,
      stage,
      elapsedMs: Number(elapsedMs().toFixed(2)),
      ...details,
    }));
  };

  trace('all', 'test-start', { modes: ['structure_only', 'deidentified'] });
  for (const mode of ['structure_only', 'deidentified']) {
    const modeStartedAt = process.hrtime.bigint();
    const modeElapsedMs = () => Number(process.hrtime.bigint() - modeStartedAt) / 1e6;
    let tmpDir;
    let catalog;
    trace(mode, 'setup-start');
    try {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `entry-clone-rollback-${mode}-`));
      trace(mode, 'temporary-directory-created');
      catalog = createCatalog(tmpDir, { skipAutoSeed: true, disableTraceStore: true });
      trace(mode, 'catalog-created', { traceStoreEnabled: Boolean(catalog.traceStore) });

      const source = catalog.createSystem({ name: `Rollback Source ${mode}`, provisionModulesNow: false });
      const unrelated = catalog.createSystem({ name: `Unrelated Rollback Tenant ${mode}`, provisionModulesNow: false });
      const unrelatedBefore = captureUnrelatedTenantState(catalog, tmpDir, unrelated);
      trace(mode, 'source-system-created', { sourceSystemId: source.id });
      const sourceBooksPath = path.join(tmpDir, 'systems', source.dbFilename);
      const sourceBooksDb = catalog.getSystemContext(source.slug).db;
      const sourceBooksLogicalStateBefore = snapshotBooksLogicalState(sourceBooksDb);
      const sourceErpIdentityBefore = catalog.catalogDb.prepare(
        'SELECT * FROM catalog_erp_identities WHERE erp_guid = ?'
      ).get(source.erpGuid);
      const sourceModuleIdentitiesBefore = catalog.catalogDb.prepare(
        'SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
      ).all(source.erpGuid).map((row) => ({ ...row }));
      const beforeSystemIds = catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort();
      const beforeSystemFiles = fs.readdirSync(catalog.systemsDir).sort();
      const beforeErpDirectories = fs.readdirSync(path.join(tmpDir, 'erps')).sort();
      trace(mode, 'baseline-captured', {
        sourceBooksTableCount: sourceBooksLogicalStateBefore.tableContents.length,
        systemFileCount: beforeSystemFiles.length,
        erpDirectoryCount: beforeErpDirectories.length,
        moduleIdentityCount: sourceModuleIdentitiesBefore.length,
      });

      catalog.catalogDb.exec(`
        CREATE TRIGGER test_inject_clone_activation_failure
        BEFORE UPDATE OF lifecycle_state ON catalog_path_generations
        WHEN NEW.lifecycle_state = 'active'
        BEGIN
          SELECT RAISE(ABORT, 'INJECTED_${mode.toUpperCase()}_ACTIVATION_FAILURE');
        END;
      `);
      trace(mode, 'failure-trigger-installed');

      const cloneStartedAt = process.hrtime.bigint();
      try {
        assert.throws(
          () => catalog.cloneSystem(source.id, {
            name: `Rollback Target ${mode}`,
            cloneMode: mode,
            devAdminUsername: 'test-bootstrap-operator',
            devPassword: 'RollbackTargetPassword123',
          }),
          new RegExp(`INJECTED_${mode.toUpperCase()}_ACTIVATION_FAILURE`)
        );
        trace(mode, 'clone-failed-as-injected', {
          cloneDurationMs: Number((Number(process.hrtime.bigint() - cloneStartedAt) / 1e6).toFixed(2)),
        });
      } catch (error) {
        trace(mode, 'clone-assertion-failed', {
          cloneDurationMs: Number((Number(process.hrtime.bigint() - cloneStartedAt) / 1e6).toFixed(2)),
          errorName: error?.name,
          errorCode: error?.code,
          errorMessage: error?.message,
        });
        throw error;
      }

      trace(mode, 'assert-system-list-start');
      assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(), beforeSystemIds);
      trace(mode, 'assert-source-books-start', { sourceBooksPath });
      const sourceBooksLogicalStateAfter = snapshotBooksLogicalState(sourceBooksDb);
      assert.deepEqual(
        sourceBooksLogicalStateAfter,
        sourceBooksLogicalStateBefore,
        'source Books schema and every user-table row must remain unchanged',
      );
      assert.equal(
        sourceBooksDb.prepare('PRAGMA integrity_check').get().integrity_check,
        'ok',
        'source Books database must remain structurally valid after the clone checkpoint',
      );
      trace(mode, 'assert-source-books-complete');
      trace(mode, 'assert-source-erp-identity-start');
      assert.deepEqual(
        { ...catalog.catalogDb.prepare('SELECT * FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid) },
        { ...sourceErpIdentityBefore }
      );
      trace(mode, 'assert-source-module-identities-start');
      assert.deepEqual(
        catalog.catalogDb.prepare('SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type')
          .all(source.erpGuid).map((row) => ({ ...row })),
        sourceModuleIdentitiesBefore
      );
      trace(mode, 'assert-tombstoned-identities-start');
      const failedIdentity = catalog.catalogDb.prepare(
        "SELECT erp_guid, lifecycle_state FROM catalog_erp_identities WHERE lifecycle_state = 'TOMBSTONED' ORDER BY rowid DESC LIMIT 1"
      ).get();
      assert.equal(failedIdentity?.lifecycle_state, 'TOMBSTONED', 'published failed target identity must remain permanently tombstoned');
      assert.equal(
        catalog.catalogDb.prepare(
          "SELECT COUNT(*) AS count FROM catalog_module_identities WHERE erp_guid = ? AND lifecycle_state = 'ACTIVE'"
        ).get(failedIdentity.erp_guid).count,
        0,
        'all failed target module identities must be tombstoned'
      );
      const failedGenerationRow = catalog.catalogDb.prepare(
        'SELECT generation_id AS generationId, lifecycle_state FROM catalog_path_generations WHERE erp_guid = ?'
      ).get(failedIdentity.erp_guid);
      assert.equal(failedGenerationRow.lifecycle_state, 'retired');
      const failedGeneration = catalog.pathReservations.read({
        generationId: failedGenerationRow.generationId,
        erpGuid: failedIdentity.erp_guid,
      });
      assert.ok(failedGeneration.claims.every((claim) => claim.state === 'released'));
      trace(mode, 'assert-filesystem-rollback-start');
      assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeSystemFiles);
      assert.deepEqual(fs.readdirSync(path.join(tmpDir, 'erps')).sort(), beforeErpDirectories);
      assert.equal(fs.existsSync(path.join(tmpDir, 'erps', failedIdentity.erp_guid)), false);
      assertUnrelatedTenantUnchanged(catalog, tmpDir, unrelated, unrelatedBefore);
      trace(mode, 'assertions-complete', { modeDurationMs: Number(modeElapsedMs().toFixed(2)) });
    } catch (error) {
      trace(mode, 'mode-failed', {
        modeDurationMs: Number(modeElapsedMs().toFixed(2)),
        errorName: error?.name,
        errorCode: error?.code,
        errorMessage: error?.message,
      });
      throw error;
    } finally {
      if (catalog) {
        trace(mode, 'catalog-close-start');
        const closeStartedAt = process.hrtime.bigint();
        const closeHeartbeat = diagnosticsEnabled ? setInterval(() => {
          trace(mode, 'catalog-close-still-pending', {
            closeElapsedMs: Number((Number(process.hrtime.bigint() - closeStartedAt) / 1e6).toFixed(2)),
          });
        }, 5000) : null;
        closeHeartbeat?.unref();
        try {
          await catalog.closeAll();
          trace(mode, 'catalog-close-complete', {
            closeDurationMs: Number((Number(process.hrtime.bigint() - closeStartedAt) / 1e6).toFixed(2)),
          });
        } catch (error) {
          trace(mode, 'catalog-close-failed', {
            errorName: error?.name,
            errorCode: error?.code,
            errorMessage: error?.message,
          });
          throw error;
        } finally {
          if (closeHeartbeat) clearInterval(closeHeartbeat);
        }
      }
      if (tmpDir) {
        trace(mode, 'temporary-directory-cleanup-start');
        fs.rmSync(tmpDir, { recursive: true, force: true });
        trace(mode, 'temporary-directory-cleanup-complete', {
          modeDurationMs: Number(modeElapsedMs().toFixed(2)),
        });
      }
    }
  }
  trace('all', 'test-complete');
});

test('clone-as-new preserves an unowned file and marks manual repair when attachment rollback is unsafe', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-rollback-unowned-'));
  // This fixture verifies filesystem rollback only; keep the unrelated diagnostics worker out of teardown.
  const catalog = createCatalog(tmpDir, { skipAutoSeed: true, disableTraceStore: true });
  try {
    const source = catalog.createSystem({ name: 'Rollback Unowned Source', provisionModulesNow: false });
    const unrelated = catalog.createSystem({ name: 'Unrelated Rollback Unowned Tenant', provisionModulesNow: false });
    const unrelatedBefore = captureUnrelatedTenantState(catalog, tmpDir, unrelated);
    const sourceAttachments = path.join(tmpDir, 'systems', source.attachmentsDirname);
    fs.mkdirSync(sourceAttachments, { recursive: true });
    fs.writeFileSync(path.join(sourceAttachments, 'source-attachment.bin'), 'SOURCE_ATTACHMENT');
    const sourceBooksDb = catalog.getSystemContext(source.slug).db;
    const sourceBooksLogicalStateBefore = snapshotBooksLogicalState(sourceBooksDb);
    const sourceIdentityBefore = catalog.catalogDb.prepare(
      'SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?'
    ).get(source.erpGuid);
    const originalCopy = fs.copyFileSync;
    let injected = false;
    let unownedPath = '';
    fs.copyFileSync = function (sourcePath, targetPath, flags) {
      if (!injected && String(targetPath).endsWith('source-attachment.bin')) {
        injected = true;
        unownedPath = path.join(path.dirname(targetPath), 'unowned-after-preflight.txt');
        fs.writeFileSync(unownedPath, 'DO_NOT_DELETE');
        throw new Error('INJECTED_ATTACHMENT_PUBLICATION_FAILURE');
      }
      return originalCopy.call(this, sourcePath, targetPath, flags);
    };
    try {
      assert.throws(
        () => catalog.cloneSystem(source.id, {
          name: 'Rollback Unowned Target',
          cloneMode: 'full_unmasked',
          confirmUnmaskedData: true,
          devAdminUsername: 'test-bootstrap-operator',
          devPassword: 'RollbackUnownedPassword123',
        }),
        /INJECTED_ATTACHMENT_PUBLICATION_FAILURE/
      );
    } finally {
      fs.copyFileSync = originalCopy;
    }
    assert.equal(injected, true);
    assert.equal(fs.readFileSync(unownedPath, 'utf8'), 'DO_NOT_DELETE');
    assert.equal(fs.readFileSync(path.join(sourceAttachments, 'source-attachment.bin'), 'utf8'), 'SOURCE_ATTACHMENT');
    assert.deepEqual(
      snapshotBooksLogicalState(sourceBooksDb),
      sourceBooksLogicalStateBefore,
      'source Books schema and table row counts must remain unchanged',
    );
    assert.equal(
      sourceBooksDb.prepare('PRAGMA integrity_check').get().integrity_check,
      'ok',
      'source Books database must remain structurally valid after the clone checkpoint',
    );
    assert.deepEqual(
      { ...catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid) },
      { ...sourceIdentityBefore }
    );
    assert.deepEqual(
      catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(),
      [source.id, unrelated.id].sort(),
      'failed clone target must be removed while source and unrelated tenant remain registered',
    );
    const repairGeneration = catalog.catalogDb.prepare(
      "SELECT generation_id AS generationId, erp_guid AS erpGuid, lifecycle_state FROM catalog_path_generations WHERE lifecycle_state = 'manual_repair' ORDER BY rowid DESC LIMIT 1"
    ).get();
    assert.equal(repairGeneration?.lifecycle_state, 'manual_repair');
    const repairGenerationState = catalog.pathReservations.read({
      generationId: repairGeneration.generationId,
      erpGuid: repairGeneration.erpGuid,
    });
    assert.ok(repairGenerationState.claims.every((claim) => claim.state === 'manual_repair'));
    assert.equal(
      catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities WHERE erp_guid = ?').get(repairGeneration.erpGuid).count,
      0,
      'clone attachment failure occurs before identity publication, so no permanent ERP identity may be left behind',
    );
    assert.equal(
      catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities WHERE erp_guid = ?').get(repairGeneration.erpGuid).count,
      0,
      'clone attachment failure occurs before identity publication, so no permanent module identities may be left behind',
    );
    assertUnrelatedTenantUnchanged(catalog, tmpDir, unrelated, unrelatedBefore);
  } finally {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


