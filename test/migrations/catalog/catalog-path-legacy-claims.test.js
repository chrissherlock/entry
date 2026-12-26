import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { deriveCatalogPathFingerprints } from '../../../src/security/file-hardening.js';

const APP_DIRS = [
  'leasing', 'leases', 'loans', 'stock', 'payroll', 'treasury',
  'payables', 'receivables', 'tax', 'assets', 'projects', 'investments',
];

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-legacy-claims-'));
}

function shaFingerprint(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex').slice(0, 24);
}

function opaqueRef(kind, value) {
  return kind + '-' + shaFingerprint(kind + ':' + value);
}

function addClaim(claims, relativePath, role, ownerRef, moduleRef = null, expectedType = 'file', required = false) {
  claims.push({
    relativePath,
    pathFingerprint: shaFingerprint(relativePath),
    role,
    ownerRef,
    moduleRef,
    expectedType,
    required,
    state: 'present',
    actualType: expectedType,
    metadata: { sizeBytes: 0, mode: '0600', uid: 501, gid: 20 },
  });
}

function addDatabaseClaims(claims, relativePath, role, ownerRef, moduleRef = null, required = false) {
  addClaim(claims, relativePath, role, ownerRef, moduleRef, 'file', required);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    addClaim(claims, relativePath + suffix, role + suffix, ownerRef, moduleRef, 'file', false);
  }
}

function demoteToLegacyFixture(catalog, system) {
  const db = catalog.catalogDb;
  const generationId = system.pathGenerationId;
  db.exec(`
    DROP TRIGGER IF EXISTS trg_catalog_system_path_generation_immutable;
    DROP TRIGGER IF EXISTS trg_catalog_module_path_generation_immutable;
  `);
  db.prepare('UPDATE systems SET path_generation_id = ? WHERE id = ?').run('', system.id);
  db.prepare('UPDATE erp_modules SET path_generation_id = ? WHERE erp_guid = ?').run('', system.erpGuid);
  db.prepare("UPDATE catalog_path_claims SET claim_state = 'released' WHERE generation_id = ?").run(generationId);
  db.prepare('DELETE FROM catalog_path_operations WHERE generation_id = ?').run(generationId);
  db.prepare('DELETE FROM catalog_path_claim_prefixes WHERE claim_id IN (SELECT claim_id FROM catalog_path_claims WHERE generation_id = ?)').run(generationId);
  db.prepare('DELETE FROM catalog_path_claims WHERE generation_id = ?').run(generationId);
  db.prepare('DELETE FROM catalog_path_generations WHERE generation_id = ?').run(generationId);
}

function buildLegacyReport(catalog, { mutateModulePaths = true } = {}) {
  const system = catalog.catalogDb.prepare('SELECT * FROM systems ORDER BY id LIMIT 1').get();
  const initialModules = catalog.catalogDb.prepare('SELECT module_guid, erp_guid, module_type FROM erp_modules WHERE erp_guid = ? ORDER BY module_type')
    .all(system.erp_guid);
  if (mutateModulePaths) {
    for (const module of initialModules) {
      if (module.module_type !== 'books') {
        catalog.catalogDb.prepare('UPDATE erp_modules SET db_filename = ? WHERE module_guid = ?')
          .run('apps/' + module.module_type + '/default.db', module.module_guid);
      }
    }
  }
  const modules = catalog.catalogDb.prepare('SELECT module_guid, erp_guid, module_type, status, db_filename FROM erp_modules WHERE erp_guid = ? ORDER BY module_type')
    .all(system.erp_guid);
  const ownerRef = opaqueRef('system', system.id);
  const moduleRefByType = new Map(modules.map((module) => [module.module_type, opaqueRef('module', module.module_guid)]));
  const reportClaims = [];

  addClaim(reportClaims, 'systems/' + system.slug, 'system-directory', ownerRef, null, 'directory', true);
  addDatabaseClaims(reportClaims, 'systems/' + system.db_filename, 'books-db', ownerRef, null, true);
  addClaim(reportClaims, 'systems/' + system.attachments_dirname, 'attachments-directory', ownerRef, null, 'directory', true);
  addClaim(reportClaims, 'erps/' + system.erp_guid, 'erp-directory', ownerRef, null, 'directory', false);
  addDatabaseClaims(reportClaims, String(system.erp_db_filename || ('erps/' + system.erp_guid + '/erp.db')), 'erp-db', ownerRef, null, true);

  for (const appDir of APP_DIRS) {
    const moduleType = appDir === 'leasing' ? 'leases' : appDir;
    const moduleRef = moduleRefByType.get(moduleType);
    assert.ok(moduleRef, 'inventory app directory must map to a Catalog module');
    addDatabaseClaims(
      reportClaims,
      'apps/' + appDir + '/' + system.slug + '.db',
      'module-cleanup-candidate:' + moduleType,
      ownerRef,
      moduleRef,
      false,
    );
  }

  const mismatchModules = modules.filter((module) => {
    if (module.module_type === 'books') return false;
    const expectedFolder = module.module_type === 'leases' ? 'leasing' : module.module_type;
    return module.db_filename !== 'apps/' + expectedFolder + '/' + system.slug + '.db';
  });
  for (const module of mismatchModules) {
    addDatabaseClaims(
      reportClaims,
      'apps/' + module.module_type + '/default.db',
      'module-db:' + module.module_type,
      ownerRef,
      moduleRefByType.get(module.module_type),
      false,
    );
  }

  const moduleInventory = modules.map((module) => ({
    moduleRef: opaqueRef('module', module.module_guid),
    ownerRef,
    moduleType: module.module_type,
    status: String(module.status || ''),
    pathFingerprint: shaFingerprint(module.db_filename || ''),
  }));
  const uniqueClaimPaths = [...new Map(reportClaims.map((claim) => [claim.relativePath, claim])).values()];
  const objects = uniqueClaimPaths.slice(0, 33).map((claim) => ({
    relativePath: claim.relativePath,
    pathFingerprint: claim.pathFingerprint,
    type: claim.expectedType,
    sizeBytes: 0,
    mode: '0600',
    uid: 501,
    gid: 20,
    ownerRef,
    role: claim.role,
  }));
  const findings = mismatchModules.map((module) => {
    const expectedFolder = module.module_type === 'leases' ? 'leasing' : module.module_type;
    const storedPath = 'apps/' + module.module_type + '/default.db';
    const expectedPath = 'apps/' + expectedFolder + '/' + system.slug + '.db';
    return {
      type: 'module-path-mismatch',
      moduleRef: opaqueRef('module', module.module_guid),
      ownerRef,
      moduleType: module.module_type,
      storedPathFingerprint: shaFingerprint(storedPath),
      expectedPathFingerprint: shaFingerprint(expectedPath),
    };
  });

  assert.equal(reportClaims.length, mutateModulePaths ? 103 : 59,
    'legacy fixture includes all canonical targets plus any stored-path mismatch targets');
  assert.equal(moduleInventory.length, 12, 'fixture must include Books plus eleven active modules');
  assert.equal(findings.length, mutateModulePaths ? 11 : 0,
    'stored-path mismatch findings must reflect the Catalog snapshot');

  return {
    formatVersion: 1,
    status: 'conflicts',
    counts: {
      systems: 1,
      modules: moduleInventory.length,
      pathClaims: reportClaims.length,
      filesystemObjects: objects.length,
      findings: findings.length,
    },
    systems: [{
      systemRef: ownerRef,
      isArchived: Boolean(system.is_archived),
      slugFingerprint: shaFingerprint(system.slug),
      erpGuidFingerprint: shaFingerprint(system.erp_guid),
    }],
    modules: moduleInventory,
    claims: reportClaims,
    objects,
    findings,
  };
}

function snapshotTenantTree(root) {
  const entries = [];
  function visit(directory, prefix = '') {
    for (const name of fs.readdirSync(directory).sort()) {
      const absolute = path.join(directory, name);
      const relative = prefix ? prefix + '/' + name : name;
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) {
        entries.push({ path: relative, type: 'symlink', target: fs.readlinkSync(absolute) });
      } else if (stat.isDirectory()) {
        entries.push({ path: relative, type: 'directory' });
        visit(absolute, relative);
      } else {
        entries.push({
          path: relative,
          type: 'file',
          size: stat.size,
          sha256: crypto.createHash('sha256').update(fs.readFileSync(absolute)).digest('hex'),
        });
      }
    }
  }
  for (const rootName of ['systems', 'erps', 'apps']) {
    const absolute = path.join(root, rootName);
    if (fs.existsSync(absolute)) {
      const stat = fs.lstatSync(absolute);
      entries.push({ path: rootName, type: stat.isDirectory() ? 'directory' : 'other' });
      if (stat.isDirectory() && !stat.isSymbolicLink()) visit(absolute, rootName);
    }
  }
  return entries;
}

function countLegacyRows(db) {
  return {
    imports: db.prepare('SELECT COUNT(*) AS count FROM catalog_path_legacy_imports').get().count,
    owners: db.prepare('SELECT COUNT(*) AS count FROM catalog_path_legacy_owners').get().count,
    claims: db.prepare('SELECT COUNT(*) AS count FROM catalog_path_legacy_claims').get().count,
    prefixes: db.prepare('SELECT COUNT(*) AS count FROM catalog_path_legacy_claim_prefixes').get().count,
  };
}

test('legacy inventory planner preserves all 103 claims and 11 mismatches without writing Catalog data', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const legacySystem = catalog.createSystem({ name: 'Legacy Development System', provisionModulesNow: true });
  demoteToLegacyFixture(catalog, legacySystem);
  const report = buildLegacyReport(catalog);
  const before = countLegacyRows(catalog.catalogDb);
  const beforeTotalChanges = catalog.catalogDb.prepare('SELECT total_changes() AS count').get().count;
  const beforeTree = snapshotTenantTree(dataDir);
  const first = catalog.pathReservations.planLegacyImport({ inventoryId: 'maintainer-data-dir-2026-12-23', report });
  const second = catalog.pathReservations.planLegacyImport({
    inventoryId: 'maintainer-data-dir-2026-12-23',
    report,
    expectedReportHmac: first.reportHmac,
  });

  assert.deepEqual(countLegacyRows(catalog.catalogDb), before, 'dry-run planning must not write import/owner/claim rows');
  assert.equal(catalog.catalogDb.prepare('SELECT total_changes() AS count').get().count, beforeTotalChanges,
    'dry-run planning must not write any Catalog rows');
  assert.deepEqual(snapshotTenantTree(dataDir), beforeTree, 'dry-run planning must not change tenant filesystem objects');
  assert.equal(first.importEnabled, false);
  assert.equal(first.requiresOperatorDisposition, true);
  assert.equal(first.counts.claims, 103);
  assert.equal(first.counts.reportFindings, 11);
  assert.equal(first.counts.manualRepairClaims, 92);
  assert.equal(first.counts.unresolvedOwners, 0);
  assert.equal(first.owners.length, 1);
  assert.equal(first.owners[0].ownerKind, 'erp');
  assert.ok(first.owners[0].erpGuid);
  assert.equal(first.planIdHmac, second.planIdHmac);
  assert.equal(first.reportHmac, second.reportHmac);

  const mismatchClaims = first.claims.filter((claim) => claim.moduleType && claim.claimState === 'manual_repair');
  assert.equal(mismatchClaims.length, 92);
  assert.ok(mismatchClaims.every((claim) => claim.moduleGuid && claim.erpGuid === first.owners[0].erpGuid));
  assert.ok(mismatchClaims.every((claim) => claim.comparisonKey.length === 64));
  assert.ok(mismatchClaims.every((claim) => claim.comparisonKey !== claim.evidence.pathFingerprint));

  const leasesStored = first.claims.some((claim) => claim.canonicalRelativePath === 'apps/leases/default.db');
  const leasesCandidate = first.claims.some((claim) => claim.canonicalRelativePath.startsWith('apps/leasing/'));
  const leasesAliasCandidate = first.claims.some((claim) => claim.canonicalRelativePath.startsWith('apps/leases/') && claim.canonicalRelativePath.endsWith('/' + catalog.catalogDb.prepare('SELECT slug FROM systems LIMIT 1').get().slug + '.db'));
  assert.equal(leasesStored, true);
  assert.equal(leasesCandidate, true);
  assert.equal(leasesAliasCandidate, true);
});

test('legacy planner fails closed on changed, malformed and unsafe inventory reports', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const legacySystem = catalog.createSystem({ name: 'Legacy Report Validation', provisionModulesNow: true });
  demoteToLegacyFixture(catalog, legacySystem);
  const report = buildLegacyReport(catalog);
  const first = catalog.pathReservations.planLegacyImport({ inventoryId: 'validation-report', report });

  const changed = structuredClone(report);
  changed.findings[0].moduleType = 'forged-module';
  assert.throws(
    () => catalog.pathReservations.planLegacyImport({
      inventoryId: 'validation-report',
      report: changed,
      expectedReportHmac: first.reportHmac,
    }),
    (error) => error.code === 'INVENTORY_REPORT_CHANGED',
  );

  const malformed = structuredClone(report);
  malformed.counts.pathClaims -= 1;
  assert.throws(
    () => catalog.pathReservations.planLegacyImport({ inventoryId: 'malformed-report', report: malformed }),
    (error) => error.code === 'INVENTORY_REPORT_INVALID',
  );

  const unsafe = structuredClone(report);
  unsafe.claims[0].relativePath = '../outside.db';
  unsafe.claims[0].pathFingerprint = shaFingerprint('../outside.db');
  assert.throws(
    () => catalog.pathReservations.planLegacyImport({ inventoryId: 'unsafe-report', report: unsafe }),
    (error) => error.code === 'INVENTORY_REPORT_UNSAFE_PATH',
  );

  const payables = catalog.catalogDb.prepare("SELECT module_guid FROM erp_modules WHERE module_type = 'payables' LIMIT 1").get();
  catalog.catalogDb.prepare('UPDATE erp_modules SET db_filename = ? WHERE module_guid = ?')
    .run('apps/payables/changed-after-inventory.db', payables.module_guid);
  assert.throws(
    () => catalog.pathReservations.planLegacyImport({ inventoryId: 'stale-report', report }),
    (error) => error.code === 'INVENTORY_CATALOG_SNAPSHOT_MISMATCH',
  );
});

test('legacy planner represents unresolved owners explicitly and adds orphan filesystem objects as blocking claims', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const legacySystem = catalog.createSystem({ name: 'Legacy Ambiguous Owner', provisionModulesNow: true });
  demoteToLegacyFixture(catalog, legacySystem);
  const report = buildLegacyReport(catalog);
  report.claims[0].ownerRef = 'orphan-erp-' + 'a'.repeat(24);
  const systemId = catalog.catalogDb.prepare('SELECT id FROM systems LIMIT 1').get().id;
  const unresolvedModuleRef = opaqueRef('module-derived', String(systemId) + ':payables');
  const ambiguousCandidate = report.claims.find((claim) => claim.role === 'module-cleanup-candidate:payables');
  ambiguousCandidate.moduleRef = unresolvedModuleRef;
  report.objects.push({
    relativePath: 'apps/payables/unclaimed.db',
    pathFingerprint: shaFingerprint('apps/payables/unclaimed.db'),
    type: 'file',
    sizeBytes: 20,
    mode: '0600',
    uid: 501,
    gid: 20,
    ownerRef: null,
    role: 'orphan-path',
  });
  report.counts.filesystemObjects = report.objects.length;

  const plan = catalog.pathReservations.planLegacyImport({ inventoryId: 'ambiguous-legacy-report', report });
  const unresolvedOwners = plan.owners.filter((owner) => owner.ownerKind === 'unresolved');
  assert.ok(unresolvedOwners.some((owner) => owner.ownerRef === 'orphan-erp-' + 'a'.repeat(24) && owner.erpGuid === null));
  const orphanObjectClaim = plan.claims.find((claim) => claim.targetRole === 'legacy-orphan-object' &&
    claim.canonicalRelativePath === 'apps/payables/unclaimed.db' && claim.claimState === 'manual_repair');
  assert.ok(orphanObjectClaim);
  assert.ok(unresolvedOwners.some((owner) => owner.ownerId === orphanObjectClaim.ownerId));
  assert.equal(plan.counts.unresolvedOwners, unresolvedOwners.length);
  const ambiguousPlannedClaim = plan.claims.find((claim) => claim.evidence.reportedRelativePath === ambiguousCandidate.relativePath);
  assert.equal(ambiguousPlannedClaim.ownerKind, 'erp', 'known ERP identity is retained without inventing a module identity');
  assert.equal(ambiguousPlannedClaim.moduleGuid, null);
  assert.equal(ambiguousPlannedClaim.claimState, 'manual_repair');
});

test('legacy preflight reports conflicts with existing generation reservations', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const legacySystem = catalog.createSystem({ name: 'Legacy Existing Reservation', provisionModulesNow: true });
  demoteToLegacyFixture(catalog, legacySystem);
  const report = buildLegacyReport(catalog);
  const systemDirectory = report.claims.find((claim) => claim.role === 'system-directory');
  catalog.pathReservations.acquire({
    operationKey: 'pre-existing-generation',
    erpGuid: 'erp-pre-existing',
    targets: [{ targetRole: 'system-directory', relativePath: systemDirectory.relativePath }],
  });

  const plan = catalog.pathReservations.planLegacyImport({ inventoryId: 'report-with-existing-reservation', report });
  assert.ok(plan.existingReservationConflicts.some((conflict) => conflict.existingKind === 'generation'));
  assert.equal(plan.importEnabled, false);
  assert.equal(plan.requiresOperatorDisposition, true);
});

test('legacy claim tables fence new reservations across exact and ancestor/descendant paths', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
  const db = catalog.catalogDb;
  const secret = db.prepare('SELECT path_claim_hmac_secret FROM catalog_settings WHERE id = 1').get().path_claim_hmac_secret;
  const importId = 'a'.repeat(64);
  const inventoryId = 'b'.repeat(64);
  const reportHmac = 'c'.repeat(64);
  const ownerId = 'd'.repeat(64);
  const claimId = 'e'.repeat(64);
  db.prepare("INSERT INTO catalog_path_legacy_imports (report_id_hmac, inventory_id_hmac, report_hmac, report_version, import_state, created_at) VALUES (?, ?, ?, 1, 'applied', ?)")
    .run(importId, inventoryId, reportHmac, '2026-12-23T00:00:00.000Z');
  db.prepare("INSERT INTO catalog_path_legacy_owners (owner_id, report_id_hmac, owner_ref, owner_kind, erp_guid, owner_state, evidence_json) VALUES (?, ?, ?, 'unresolved', NULL, 'manual_repair', '{}')")
    .run(ownerId, importId, 'unresolved-owner-' + 'f'.repeat(24));
  const fingerprints = deriveCatalogPathFingerprints('systems/legacy-root/child.db', secret);
  db.prepare("INSERT INTO catalog_path_legacy_claims (claim_id, report_id_hmac, owner_id, owner_ref, target_role, canonical_relative_path, comparison_key, component_depth, claim_state, evidence_json, created_at) VALUES (?, ?, ?, ?, 'legacy-test', ?, ?, ?, 'manual_repair', '{}', ?)")
    .run(claimId, importId, ownerId, 'unresolved-owner-' + 'f'.repeat(24), fingerprints.canonicalRelativePath,
      fingerprints.comparisonKey, fingerprints.componentDepth, '2026-12-23T00:00:00.000Z');
  const insertPrefix = db.prepare('INSERT INTO catalog_path_legacy_claim_prefixes (claim_id, component_depth, prefix_hmac) VALUES (?, ?, ?)');
  fingerprints.prefixFingerprints.forEach((value, index) => insertPrefix.run(claimId, index + 1, value));

  assert.throws(
    () => catalog.pathReservations.acquire({ operationKey: 'legacy-exact', erpGuid: 'erp-exact', targets: [{ targetRole: 'books-db', relativePath: 'systems/legacy-root/child.db' }] }),
    (error) => error.code === 'PATH_NAMESPACE_CONFLICT',
  );
  assert.throws(
    () => catalog.pathReservations.acquire({ operationKey: 'legacy-ancestor', erpGuid: 'erp-ancestor', targets: [{ targetRole: 'books-db', relativePath: 'systems/legacy-root' }] }),
    (error) => error.code === 'PATH_NAMESPACE_CONFLICT',
  );
  assert.throws(
    () => catalog.pathReservations.acquire({ operationKey: 'legacy-descendant', erpGuid: 'erp-descendant', targets: [{ targetRole: 'books-db', relativePath: 'systems/legacy-root/child.db/sidecar' }] }),
    (error) => error.code === 'PATH_NAMESPACE_CONFLICT',
  );
});
