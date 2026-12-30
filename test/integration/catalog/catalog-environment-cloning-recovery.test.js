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


test('clone-as-new cleans target-allocation and Books-publication failures before identity publication', async (t) => {
  for (const failurePoint of ['target-allocation', 'books-publication']) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `entry-clone-rollback-early-${failurePoint}-`));
    const catalog = createCatalog(tmpDir, { skipAutoSeed: true });
    const targetName = `Clone Early Failure ${failurePoint}`;
    try {
      const source = catalog.createSystem({ name: `Clone Early Source ${failurePoint}`, provisionModulesNow: false });
      const unrelated = catalog.createSystem({ name: `Clone Early Unrelated ${failurePoint}`, provisionModulesNow: false });
      const unrelatedBefore = captureUnrelatedTenantState(catalog, tmpDir, unrelated);
      const sourceBooksDb = catalog.getSystemContext(source.slug).db;
      const sourceBooksBefore = snapshotBooksLogicalState(sourceBooksDb);
      const sourceErpIdentityBefore = { ...catalog.catalogDb.prepare(
        'SELECT * FROM catalog_erp_identities WHERE erp_guid = ?'
      ).get(source.erpGuid) };
      const sourceModuleIdentitiesBefore = catalog.catalogDb.prepare(
        'SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type'
      ).all(source.erpGuid).map((row) => ({ ...row }));
      const beforeSystems = catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort();
      const beforeSystemFiles = fs.readdirSync(catalog.systemsDir).sort();
      const beforeErpDirectories = fs.readdirSync(path.join(tmpDir, 'erps')).sort();
      const beforeIdentityCounts = {
        erp: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
        modules: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
      };
      let injected = false;
      const originalMkdir = fs.mkdirSync;
      const originalCopy = fs.copyFileSync;
      if (failurePoint === 'target-allocation') {
        fs.mkdirSync = function (targetPath, options) {
          if (!injected && path.resolve(String(targetPath)) === reservedGenerationTargetPath(catalog, tmpDir, 'system-directory')) {
            injected = true;
            throw new Error('INJECTED_CLONE_TARGET_ALLOCATION_FAILURE');
          }
          return originalMkdir.call(this, targetPath, options);
        };
      } else {
        fs.copyFileSync = function (sourcePath, targetPath, flags) {
          if (!injected && path.resolve(String(targetPath)) === reservedGenerationTargetPath(catalog, tmpDir, 'books-database')) {
            injected = true;
            throw new Error('INJECTED_CLONE_BOOKS_PUBLICATION_FAILURE');
          }
          return originalCopy.call(this, sourcePath, targetPath, flags);
        };
      }
      try {
        assert.throws(
          () => catalog.cloneSystem(source.id, {
            name: targetName,
            cloneMode: 'deidentified',
            devAdminUsername: 'test-bootstrap-operator',
            devPassword: 'CloneEarlyFailurePassword123',
          }),
          new RegExp(`INJECTED_CLONE_${failurePoint === 'target-allocation' ? 'TARGET_ALLOCATION' : 'BOOKS_PUBLICATION'}_FAILURE`)
        );
      } finally {
        fs.mkdirSync = originalMkdir;
        fs.copyFileSync = originalCopy;
      }
      assert.equal(injected, true);
      assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(), beforeSystems);
      assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeSystemFiles);
      assert.deepEqual(fs.readdirSync(path.join(tmpDir, 'erps')).sort(), beforeErpDirectories);
      assert.deepEqual(snapshotBooksLogicalState(sourceBooksDb), sourceBooksBefore);
      assert.equal(sourceBooksDb.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.deepEqual(
        { ...catalog.catalogDb.prepare('SELECT * FROM catalog_erp_identities WHERE erp_guid = ?').get(source.erpGuid) },
        sourceErpIdentityBefore,
      );
      assert.deepEqual(
        catalog.catalogDb.prepare('SELECT * FROM catalog_module_identities WHERE erp_guid = ? ORDER BY module_type')
          .all(source.erpGuid).map((row) => ({ ...row })),
        sourceModuleIdentitiesBefore,
      );
      assert.deepEqual({
        erp: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_erp_identities').get().count,
        modules: catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_module_identities').get().count,
      }, beforeIdentityCounts);
      assertUnrelatedTenantUnchanged(catalog, tmpDir, unrelated, unrelatedBefore);
    } finally {
      await catalog.closeAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});


test('clone-as-new completes generation cleanup when an owned-file unlink initially fails', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-rollback-unlink-'));
  const catalog = createCatalog(tmpDir, { skipAutoSeed: true });
  try {
    const source = catalog.createSystem({ name: 'Unlink Failure Source', provisionModulesNow: false });
    const unrelated = catalog.createSystem({ name: 'Unlink Failure Unrelated', provisionModulesNow: false });
    const unrelatedBefore = captureUnrelatedTenantState(catalog, tmpDir, unrelated);
    const beforeSystemIds = catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort();
    const beforeSystemFiles = fs.readdirSync(catalog.systemsDir).sort();
    const beforeErpDirectories = fs.readdirSync(path.join(tmpDir, 'erps')).sort();
    const targetName = 'Unlink Failure Clone Target';

    catalog.catalogDb.exec(`
      CREATE TRIGGER test_inject_clone_unlink_activation_failure
      BEFORE UPDATE OF lifecycle_state ON catalog_path_generations
      WHEN NEW.lifecycle_state = 'active'
      BEGIN
        SELECT RAISE(ABORT, 'INJECTED_CLONE_UNLINK_ACTIVATION_FAILURE');
      END;
    `);

    const originalRm = fs.rmSync;
    let unlinkInjected = false;
    fs.rmSync = function (targetPath, options) {
      if (!unlinkInjected && path.resolve(String(targetPath)) === reservedGenerationTargetPath(catalog, tmpDir, 'books-database')) {
        unlinkInjected = true;
        throw new Error('INJECTED_OWNED_FILE_UNLINK_FAILURE');
      }
      return originalRm.call(this, targetPath, options);
    };
    try {
      assert.throws(
        () => catalog.cloneSystem(source.id, {
          name: targetName,
          cloneMode: 'deidentified',
          devAdminUsername: 'test-bootstrap-operator',
          devPassword: 'CloneUnlinkFailurePassword123',
        }),
        /INJECTED_CLONE_UNLINK_ACTIVATION_FAILURE/
      );
    } finally {
      fs.rmSync = originalRm;
    }

    assert.equal(unlinkInjected, true);
    assert.deepEqual(catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(), beforeSystemIds);
    assert.deepEqual(fs.readdirSync(catalog.systemsDir).sort(), beforeSystemFiles);
    assert.deepEqual(fs.readdirSync(path.join(tmpDir, 'erps')).sort(), beforeErpDirectories);
    assertUnrelatedTenantUnchanged(catalog, tmpDir, unrelated, unrelatedBefore);

    const generationRow = catalog.catalogDb.prepare(
      'SELECT generation_id AS generationId, erp_guid AS erpGuid, lifecycle_state AS lifecycleState FROM catalog_path_generations ORDER BY rowid DESC LIMIT 1'
    ).get();
    assert.equal(generationRow.lifecycleState, 'retired');
    const generation = catalog.pathReservations.read({
      generationId: generationRow.generationId,
      erpGuid: generationRow.erpGuid,
    });
    assert.ok(generation.claims.every((claim) => claim.state === 'released'));
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(generationRow.erpGuid).lifecycle_state,
      'TOMBSTONED',
    );
    assert.equal(
      catalog.catalogDb.prepare("SELECT COUNT(*) AS count FROM catalog_module_identities WHERE erp_guid = ? AND lifecycle_state != 'TOMBSTONED'").get(generationRow.erpGuid).count,
      0,
    );
  } finally {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('structure-only clone retains manual repair when an owned system directory gains unowned content', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-rollback-owned-dir-'));
  const catalog = createCatalog(tmpDir, { skipAutoSeed: true });
  try {
    const source = catalog.createSystem({
      name: 'Module Directory Rollback Source',
      enabledModules: ['leases'],
      provisionModulesNow: false,
    });
    const unrelated = catalog.createSystem({ name: 'Module Directory Rollback Unrelated', provisionModulesNow: false });
    const unrelatedBefore = captureUnrelatedTenantState(catalog, tmpDir, unrelated);
    const beforeSystemIds = catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort();
    const targetName = 'Module Directory Rollback Target';
    let unownedPath = null;

    catalog.catalogDb.exec(`
      CREATE TRIGGER test_inject_structure_clone_activation_failure
      BEFORE UPDATE OF lifecycle_state ON catalog_path_generations
      WHEN NEW.lifecycle_state = 'active'
      BEGIN
        SELECT RAISE(ABORT, 'INJECTED_STRUCTURE_CLONE_ACTIVATION_FAILURE');
      END;
    `);

    const originalRmdir = fs.rmdirSync;
    let unownedContentInjected = false;
    fs.rmdirSync = function (targetPath) {
      if (!unownedContentInjected && path.resolve(String(targetPath)) === reservedGenerationTargetPath(catalog, tmpDir, 'system-directory')) {
        unownedContentInjected = true;
        unownedPath = path.join(String(targetPath), 'unowned-after-preflight.txt');
        fs.writeFileSync(unownedPath, 'DO_NOT_DELETE');
      }
      return originalRmdir.call(this, targetPath);
    };
    try {
      assert.throws(
        () => catalog.cloneSystem(source.id, {
          name: targetName,
          cloneMode: 'structure_only',
          devAdminUsername: 'clone-bootstrap',
          devPassword: 'StructureCloneBootstrapPassword123',
        }),
        /INJECTED_STRUCTURE_CLONE_ACTIVATION_FAILURE/
      );
    } finally {
      fs.rmdirSync = originalRmdir;
    }

    assert.equal(unownedContentInjected, true);
    assert.equal(fs.readFileSync(unownedPath, 'utf8'), 'DO_NOT_DELETE');
    assert.deepEqual(
      catalog.listSystems({ includeArchived: true }).map((system) => system.id).sort(),
      beforeSystemIds,
    );
    assertUnrelatedTenantUnchanged(catalog, tmpDir, unrelated, unrelatedBefore);

    const generationRow = catalog.catalogDb.prepare(
      'SELECT generation_id AS generationId, erp_guid AS erpGuid, lifecycle_state AS lifecycleState FROM catalog_path_generations ORDER BY rowid DESC LIMIT 1'
    ).get();
    assert.equal(generationRow.lifecycleState, 'manual_repair');
    const generation = catalog.pathReservations.read({
      generationId: generationRow.generationId,
      erpGuid: generationRow.erpGuid,
    });
    assert.ok(generation.claims.every((claim) => claim.state === 'manual_repair'));
    assert.equal(
      catalog.catalogDb.prepare('SELECT lifecycle_state FROM catalog_erp_identities WHERE erp_guid = ?').get(generationRow.erpGuid).lifecycle_state,
      'TOMBSTONED',
    );
    assert.equal(
      catalog.catalogDb.prepare("SELECT COUNT(*) AS count FROM catalog_module_identities WHERE erp_guid = ? AND lifecycle_state != 'TOMBSTONED'").get(generationRow.erpGuid).count,
      0,
    );
  } finally {
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('AC-06.01/06.02/06.03/06.04: every clone mode starts with fresh bootstrap credentials', async () => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'entry-clone-session-boundary-')));
  let catalog = null;
  try {
    catalog = createCatalog(dataDir, { skipAutoSeed: true });
    const source = catalog.createSystem({
      name: 'Session Boundary Clone Source',
      provisionModulesNow: false,
      initialAdmin: {
        username: 'session-admin',
        givenName: 'Session',
        familyName: 'Administrator',
        password: 'SessionBoundaryPassword123',
        adminRole: 'admin',
      },
    }, 'admin');
    const sourceContext = catalog.getSystemContext(source.slug);
    const sourceAdmin = sourceContext.auth.listUsers().find((user) => user.username === 'session-admin');
    assert.ok(sourceAdmin, 'the fixture must contain its explicit administrator');
    const sourceSession = sourceContext.auth.createSession(sourceAdmin.id, 'operator');
    assert.ok(sourceContext.auth.getSessionUser(sourceSession.token), 'source session must be valid before cloning');
    const sourceServiceToken = sourceContext.auth.createServiceToken(
      { name: 'Clone source service token', permissions: ['audit.view'] },
      sourceAdmin,
      source.slug
    );
    assert.ok(
      sourceContext.auth.authenticateServiceToken(sourceServiceToken.token),
      'source service token must be valid before cloning',
    );
    const integrationId = Number(sourceContext.db.prepare(
      `INSERT INTO integrations (slug, name, application_name, owner_entity, capability_tier, permissions_json)
       VALUES ('clone-connector', 'Clone Connector', 'External ERP', 'test-entity', 'command', '["ledger.view"]')`
    ).run().lastInsertRowid);
    const ledgerId = Number(sourceContext.db.prepare('SELECT id FROM ledgers ORDER BY id LIMIT 1').get().id);
    const webhookId = Number(sourceContext.db.prepare(
      `INSERT INTO webhook_subscriptions (ledger_id, name, target_url, event_types_json, signing_secret, previous_signing_secret)
       VALUES (?, 'Clone Webhook', 'https://receiver.example.test/events', '["*"]', 'whsec_clone_current', 'whsec_clone_previous')`
    ).run(ledgerId).lastInsertRowid);

    const cloneCases = [
      {
        name: 'Session Boundary Deidentified Clone',
        environment: 'dev',
        cloneMode: 'deidentified',
        devAdminUsername: 'clone-bootstrap',
        devPassword: 'FreshCloneBootstrapPassword123!',
      },
      {
        name: 'Session Boundary Full Clone',
        environment: 'test',
        cloneMode: 'full_unmasked',
        confirmUnmaskedData: true,
        devAdminUsername: 'clone-bootstrap',
        devPassword: 'FreshCloneBootstrapPassword123!',
      },
      {
        name: 'Session Boundary Structure Clone',
        environment: 'prod',
        cloneMode: 'structure_only',
        selectedUserIds: [sourceAdmin.id],
        devAdminUsername: 'clone-bootstrap',
        devPassword: 'FreshCloneBootstrapPassword123!',
      },
    ];

    for (const cloneCase of cloneCases) {
      const cloned = catalog.cloneSystem(source.id, cloneCase, 'admin');
      const targetContext = catalog.getSystemContext(cloned.system.slug);
      const copiedUsername = cloneCase.cloneMode === 'deidentified'
        ? `sandbox-user-${String(sourceAdmin.id).padStart(6, '0')}`
        : 'session-admin';
      const copiedAdmin = cloneCase.cloneMode === 'deidentified'
        ? targetContext.db.prepare(
            'SELECT username, is_disabled, password_hash, admin_password_hash FROM users WHERE id = ?'
          ).get(sourceAdmin.id)
        : targetContext.db.prepare(
            'SELECT username, is_disabled, password_hash, admin_password_hash FROM users WHERE username = ?'
          ).get(copiedUsername);
      assert.ok(copiedAdmin, `${cloneCase.cloneMode} clone must retain the selected copied account`);
      assert.equal(copiedAdmin.username, copiedUsername);
      assert.deepEqual({
        is_disabled: copiedAdmin.is_disabled,
        password_hash: copiedAdmin.password_hash,
        admin_password_hash: copiedAdmin.admin_password_hash,
      }, {
        is_disabled: 1,
        password_hash: '',
        admin_password_hash: '',
      }, `${cloneCase.cloneMode} clone must disable copied accounts and discard both password hashes`);
      assert.throws(
        () => targetContext.auth.login({ username: copiedUsername, password: 'SessionBoundaryPassword123' }),
        /Invalid|disabled/i,
        `${cloneCase.cloneMode} clone must reject the copied password`,
      );
      assert.equal(
        targetContext.auth.getSessionUser(sourceSession.token),
        null,
        `${cloneCase.cloneMode} clone must not copy a source session`,
      );
      assert.equal(
        targetContext.db.prepare('SELECT COUNT(*) AS count FROM sessions').get().count,
        0,
        `${cloneCase.cloneMode} clone must start with an empty sessions table`,
      );
      assert.equal(
        targetContext.auth.authenticateServiceToken(sourceServiceToken.token),
        null,
        `${cloneCase.cloneMode} clone must not copy a source service bearer token`,
      );
      assert.equal(
        targetContext.db.prepare('SELECT COUNT(*) AS count FROM api_tokens').get().count,
        0,
        `${cloneCase.cloneMode} clone must start without copied API tokens`,
      );
      if (cloneCase.cloneMode === 'deidentified') {
        assert.equal(
          cloned.deidentifySummary?.revokedApiTokens, 1,
          '#737: de-identification summary must report the count of revoked API tokens',
        );
        assert.doesNotMatch(
          JSON.stringify(cloned.deidentifySummary || {}),
          new RegExp(sourceServiceToken.token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
          '#737: de-identification summary must never expose raw token material',
        );
      }
      const copiedIntegration = targetContext.db.prepare(
        'SELECT is_disabled FROM integrations WHERE id = ?'
      ).get(integrationId);
      if (cloneCase.cloneMode === 'structure_only') {
        assert.equal(
          copiedIntegration,
          undefined,
          'structure_only clone must not copy external integration principals',
        );
      } else {
        assert.equal(
          copiedIntegration?.is_disabled,
          1,
          `${cloneCase.cloneMode} clone must keep copied integration principals disabled`,
        );
      }
      const clonedWebhook = targetContext.db.prepare(
        'SELECT is_active, signing_secret, previous_signing_secret FROM webhook_subscriptions WHERE id = ?'
      ).get(webhookId);
      if (cloneCase.cloneMode === 'structure_only') {
        assert.equal(
          clonedWebhook,
          undefined,
          'structure_only clone must not copy external webhook subscriptions',
        );
      } else {
        assert.deepEqual(
          clonedWebhook && { ...clonedWebhook },
          { is_active: 0, signing_secret: '', previous_signing_secret: '' },
          `${cloneCase.cloneMode} clone must deactivate webhook subscriptions and discard signing secrets`,
        );
      }
      const bootstrapLogin = targetContext.auth.login({
        username: 'clone-bootstrap',
        password: 'FreshCloneBootstrapPassword123!',
      });
      assert.equal(bootstrapLogin.user.username, 'clone-bootstrap');
      const reopenedSourceContext = catalog.getSystemContext(source.slug);
      assert.ok(
        reopenedSourceContext.auth.getSessionUser(sourceSession.token),
        'cloning must not invalidate the source tenant session',
      );
      assert.ok(
        reopenedSourceContext.auth.authenticateServiceToken(sourceServiceToken.token),
        'cloning must not invalidate the source tenant service token',
      );
    }
  } finally {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
