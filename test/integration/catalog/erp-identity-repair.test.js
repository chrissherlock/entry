import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTestCatalog } from '../../helpers/catalog-identity.js';
import { createErpIdentityRepairService } from '../../../src/models/catalog/erp-identity-repair.js';

process.env.NODE_ENV = 'test';

const WRONG_GUID = '22222222-2222-4222-8222-222222222222';
const RACING_GUID = '33333333-3333-4333-8333-333333333333';

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function createEvidenceResolver({ level = 'A', approverId = 202, defect = null } = {}) {
  const attestation = crypto.generateKeyPairSync('ed25519');
  const sources = [
    crypto.generateKeyPairSync('ed25519'),
    crypto.generateKeyPairSync('ed25519'),
  ];
  return (evidenceRef, context) => {
    const payload = {
      packageId: 'synthetic.' + evidenceRef.replace(/[^A-Za-z0-9._-]/g, '.'),
      version: '1',
      catalogSystemId: Number(context.systemId),
      erpGuid: String(context.erpGuid).toLowerCase(),
      generationId: context.generationId,
      contentDigest: defect === 'content-mismatch' ? 'f'.repeat(64) : context.contentDigest,
      assuranceLevel: level,
    };
    if (level === 'A') {
      const signature = crypto.sign(null, Buffer.from(canonical(payload)), attestation.privateKey);
      const attestationVerified = crypto.verify(
        null,
        Buffer.from(canonical(payload)),
        attestation.publicKey,
        signature
      );
      return {
        ...payload,
        verified: true,
        attestationVerified: defect === 'forged' ? false : attestationVerified,
        verified: defect === 'stale' ? false : true,
        packageId: defect === 'incomplete' ? '' : payload.packageId,
        digest: defect === 'incomplete' ? '' : digest(canonical({ payload, signature: signature.toString('base64') })),
        limitations: [],
      };
    }
    if (level === 'B') {
      const corroborations = sources.map((keyPair, index) => {
        const sourceId = 'synthetic-independent-source-' + (index + 1);
        const sourcePayload = { ...payload, sourceId };
        const signature = crypto.sign(null, Buffer.from(canonical(sourcePayload)), keyPair.privateKey);
        return {
          sourceId,
          independent: true,
          signature: signature.toString('base64'),
          verified: crypto.verify(
            null,
            Buffer.from(canonical(sourcePayload)),
            keyPair.publicKey,
            signature
          ),
        };
      });
      return {
        ...payload,
        verified: true,
        independentSourcesVerified: defect === 'conflicting' ? false : corroborations.every((source) => source.verified),
        sources: defect === 'conflicting'
          ? [{ sourceId: 'synthetic-conflicting-source', independent: false }, { sourceId: 'synthetic-conflicting-source', independent: false }]
          : corroborations.map(({ sourceId, independent }) => ({ sourceId, independent })),
        weakerAssuranceAcknowledged: true,
        approval: { approverId, approverVerified: true, approverRole: 'catalog_admin', decision: 'approved' },
        digest: digest(canonical({ payload, corroborations, approverId })),
        limitations: ['Synthetic corroboration only; not real-world provenance.'],
      };
    }
    return {
      ...payload,
      assuranceLevel: 'C',
      verified: false,
      digest: digest(canonical(payload)),
    };
  };
}

function createReceiptSchema(db) {
  db.exec(`
    CREATE TABLE erp_identity_repair_receipts (
      receipt_id TEXT PRIMARY KEY,
      operation_id TEXT NOT NULL UNIQUE,
      schema_version INTEGER NOT NULL,
      catalog_system_id INTEGER NOT NULL,
      generation_id TEXT NOT NULL,
      fencing_token INTEGER NOT NULL,
      actor_id TEXT NOT NULL,
      approver_id INTEGER,
      assurance_level TEXT NOT NULL CHECK (assurance_level IN ('A', 'B')),
      evidence_package_id TEXT NOT NULL,
      evidence_version TEXT NOT NULL,
      evidence_digest TEXT NOT NULL,
      before_identity_json TEXT NOT NULL,
      after_identity_json TEXT NOT NULL,
      before_content_digest TEXT NOT NULL,
      after_content_digest TEXT NOT NULL,
      prepare_event_id INTEGER NOT NULL,
      prepare_event_hash TEXT NOT NULL,
      plan_digest TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TRIGGER erp_identity_repair_receipts_no_update
    BEFORE UPDATE ON erp_identity_repair_receipts
    BEGIN SELECT RAISE(ABORT, 'repair receipts are append-only'); END;
    CREATE TRIGGER erp_identity_repair_receipts_no_delete
    BEFORE DELETE ON erp_identity_repair_receipts
    BEGIN SELECT RAISE(ABORT, 'repair receipts are append-only'); END;
  `);
}

function captureFiles(dbPath) {
  // Stabilise SQLite's WAL shared-memory sidecars before comparing physical
  // bytes. A read-only WAL open may create an empty coordination sidecar even
  // though it cannot change committed database contents.
  const snapshot = new DatabaseSync(dbPath, { readOnly: true });
  try {
    snapshot.exec('PRAGMA query_only = ON; BEGIN;');
    snapshot.prepare('SELECT COUNT(*) AS count FROM sqlite_master').get();
    snapshot.exec('COMMIT;');
  } finally {
    snapshot.close();
  }
  const result = {};
  for (const suffix of ['', '-wal', '-shm']) {
    const file = dbPath + suffix;
    result[suffix || 'database'] = fs.existsSync(file) ? fs.readFileSync(file) : null;
  }
  return result;
}

function assertFilesEqual(actual, expected) {
  assert.deepEqual(Object.keys(actual), Object.keys(expected));
  for (const key of Object.keys(expected)) {
    if (expected[key] === null || actual[key] === null) {
      assert.equal(actual[key], expected[key], key + ' presence changed');
    } else {
      assert.deepEqual(actual[key], expected[key], key + ' bytes changed');
    }
  }
}

async function fixture(t, {
  evidenceLevel = 'A',
  approverId = 202,
  evidenceDefect = null,
  faultInjector = null,
  receiptSchema = true,
  resolverEnabled = true,
} = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-erp-identity-repair-'));
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const evidenceResolver = resolverEnabled
    ? createEvidenceResolver({ level: evidenceLevel, approverId, defect: evidenceDefect })
    : null;
  catalog = createTestCatalog(dataDir, {
    skipAutoSeed: true,
    disableTraceStore: true,
    ...(evidenceResolver ? { testOnlyErpIdentityRepairEvidenceResolver: evidenceResolver } : {}),
    ...(faultInjector ? { testOnlyErpIdentityRepairFaultInjector: faultInjector } : {}),
  });
  const system = catalog.createSystem({
    name: 'Identity Repair Fixture',
    provisionModulesNow: false,
  }, 'fixture-setup');
  catalog.closeSystemContext(system.slug);
  const erpDbPath = catalog.getSystemErpDatabasePath(system.id);
  const db = new DatabaseSync(erpDbPath);
  try {
    db.prepare('UPDATE erp_metadata SET erp_guid = ? WHERE id = 1').run(WRONG_GUID);
    if (receiptSchema) createReceiptSchema(db);
  } finally {
    db.close();
  }
  const generation = catalog.pathReservations.read({
    generationId: system.pathGenerationId,
    erpGuid: system.erpGuid,
  });
  catalog.pathReservations.transition({
    generationId: generation.generationId,
    erpGuid: system.erpGuid,
    action: 'manual_repair',
  });
  catalog.createCatalogAdmin({
    username: 'repair-admin',
    password: 'SyntheticRepairPassword!2026',
  }, 'fixture-setup');
  const session = catalog.loginCatalogAdmin({
    username: 'repair-admin',
    password: 'SyntheticRepairPassword!2026',
  });
  return {
    get catalog() { return catalog; },
    set catalog(value) { catalog = value; },
    dataDir,
    system,
    erpDbPath,
    sessionToken: session.token,
    admin: session.user,
  };
}

function repairArgs(fixture, evidenceRef = 'synthetic:level-a') {
  return {
    systemId: fixture.system.id,
    catalogSessionToken: fixture.sessionToken,
    reason: 'Restore the verified canonical ERP tenant identity.',
    evidenceRef,
  };
}

test('synthetic evidence resolvers and fault injection cannot be configured outside test mode', () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    assert.throws(() => createErpIdentityRepairService({
      catalogDb: {},
      dataDir: os.tmpdir(),
      getSystemById: () => null,
      getCatalogSessionUser: () => null,
      getSystemErpDatabasePath: () => null,
      pathReservations: {},
      recordAudit: () => null,
      verifyAudit: () => ({ valid: true }),
      evidenceResolver: () => ({ verified: true }),
    }), /test-only/);
    assert.throws(() => createErpIdentityRepairService({
      catalogDb: {},
      dataDir: os.tmpdir(),
      getSystemById: () => null,
      getCatalogSessionUser: () => null,
      getSystemErpDatabasePath: () => null,
      pathReservations: {},
      recordAudit: () => null,
      verifyAudit: () => ({ valid: true }),
      testOnlyFaultInjector: () => null,
    }), /test-only/);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test('Level A synthetic attestation repairs only ERP identity, appends one linked immutable audit event and clears quarantine', async (t) => {
  const f = await fixture(t);
  const before = new DatabaseSync(f.erpDbPath, { readOnly: true });
  let beforeIdentity;
  try {
    beforeIdentity = before.prepare('SELECT * FROM erp_metadata WHERE id = 1').get();
  } finally {
    before.close();
  }

  const result = f.catalog.repairErpIdentity(repairArgs(f));
  assert.equal(result.status, 'completed');
  assert.equal(result.assuranceLevel, 'A');
  assert.equal(result.generationState, 'active');

  const verify = new DatabaseSync(f.erpDbPath);
  try {
    const after = verify.prepare('SELECT * FROM erp_metadata WHERE id = 1').get();
    assert.equal(after.erp_guid, f.system.erpGuid);
    assert.equal(after.slug, beforeIdentity.slug);
    assert.equal(after.name, beforeIdentity.name);
    assert.equal(after.created_at, beforeIdentity.created_at);
    assert.equal(after.updated_at, beforeIdentity.updated_at);
    const receipts = verify.prepare('SELECT * FROM erp_identity_repair_receipts').all();
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].operation_id, result.operationId);
    assert.equal(receipts[0].assurance_level, 'A');
    assert.equal(receipts[0].approver_id, null);
    assert.equal(receipts[0].catalog_system_id, f.system.id);
    assert.equal(receipts[0].generation_id, f.system.pathGenerationId);
    assert.equal(receipts[0].prepare_event_hash.length, 64);
    assert.throws(
      () => verify.prepare('UPDATE erp_identity_repair_receipts SET actor_id = ? WHERE operation_id = ?').run('tamper', result.operationId),
      /append-only/
    );
    assert.throws(
      () => verify.prepare('DELETE FROM erp_identity_repair_receipts WHERE operation_id = ?').run(result.operationId),
      /append-only/
    );
  } finally {
    verify.close();
  }

  const prepared = f.catalog.listCatalogAuditEvents({ action: 'catalog.erp_identity_repair.prepared', limit: 20 }).events;
  assert.equal(prepared.length, 1);
  const receiptFence = Number(verify.prepare('SELECT fencing_token FROM erp_identity_repair_receipts WHERE operation_id = ?').get(result.operationId).fencing_token);
  assert.equal(prepared[0].details.fencingSequence, receiptFence);
  assert.equal(Number.isSafeInteger(prepared[0].details.fencingSequence), true);

  const completed = f.catalog.listCatalogAuditEvents({ action: 'catalog.erp_identity_repair.completed', limit: 20 }).events;
  assert.equal(completed.length, 1);
  assert.equal(completed[0].details.fencingSequence, receiptFence);
  assert.equal(completed[0].details.operationId, result.operationId);
  assert.equal(completed[0].details.receiptId, result.receiptId);
  assert.equal(completed[0].details.receiptDigest, result.receiptDigest);
  assert.throws(
    () => f.catalog.catalogDb.prepare('UPDATE catalog_audit_events SET details_json = ? WHERE id = ?').run('{}', completed[0].id),
    /append-only|immutable/i
  );
  assert.throws(
    () => f.catalog.catalogDb.prepare('DELETE FROM catalog_audit_events WHERE id = ?').run(completed[0].id),
    /append-only|immutable/i
  );
  assert.equal(f.catalog.verifyCatalogAuditChain().valid, true);
  const generation = f.catalog.pathReservations.read({
    generationId: f.system.pathGenerationId,
    erpGuid: f.system.erpGuid,
  });
  assert.equal(generation.lifecycleState, 'active');
  assert.ok(generation.claims.every((claim) => claim.state === 'active'));
  assert.equal(f.catalog.pathReservations.readMutationClaim({ generationId: f.system.pathGenerationId }).ownerId, null);
});

test('Level B synthetic corroboration requires distinct-principal approval and records weaker assurance', async (t) => {
  const f = await fixture(t, { evidenceLevel: 'B', approverId: 202 });
  const result = f.catalog.repairErpIdentity(repairArgs(f, 'synthetic:level-b'));
  assert.equal(result.status, 'completed');
  assert.equal(result.assuranceLevel, 'B');
  const events = f.catalog.listCatalogAuditEvents({ action: 'catalog.erp_identity_repair.prepared', limit: 20 }).events;
  assert.equal(events.length, 1);
  assert.equal(events[0].details.assuranceLevel, 'B');
  const receiptDb = new DatabaseSync(f.erpDbPath, { readOnly: true });
  try {
    assert.equal(receiptDb.prepare('SELECT approver_id FROM erp_identity_repair_receipts').get().approver_id, 202);
  } finally { receiptDb.close(); }
  assert.equal(events[0].details.approverId, 202);
  assert.equal(events[0].details.sourceIds.length, 2);
  assert.notEqual(events[0].details.approverId, f.admin.id);
  assert.equal(f.catalog.verifyCatalogAuditChain().valid, true);
});

test('repair requires a live Catalog Administrator session and does not disclose tenant identity', async (t) => {
  const f = await fixture(t);
  const before = captureFiles(f.erpDbPath);
  const result = f.catalog.repairErpIdentity({
    ...repairArgs(f),
    catalogSessionToken: 'not-a-valid-session-token',
  });
  assert.equal(result.status, 'rejected');
  assert.equal(result.code, 'CATALOG_ADMIN_SESSION_REQUIRED');
  assert.equal(JSON.stringify(result).includes(WRONG_GUID), false);
  assertFilesEqual(captureFiles(f.erpDbPath), before);
});

test('Level B self-approval and Level C evidence are rejected before ERP mutation', async (t) => {
  const selfApproved = await fixture(t, { evidenceLevel: 'B', approverId: 1 });
  const beforeSelf = captureFiles(selfApproved.erpDbPath);
  const selfResult = selfApproved.catalog.repairErpIdentity(repairArgs(selfApproved, 'synthetic:self-approved'));
  assert.equal(selfResult.status, 'rejected');
  assert.equal(selfResult.code, 'ERP_IDENTITY_REPAIR_LEVEL_B_APPROVAL_REQUIRED');
  assertFilesEqual(captureFiles(selfApproved.erpDbPath), beforeSelf);

  const levelC = await fixture(t, { evidenceLevel: 'C' });
  const beforeC = captureFiles(levelC.erpDbPath);
  const resultC = levelC.catalog.repairErpIdentity(repairArgs(levelC, 'synthetic:level-c'));
  assert.equal(resultC.status, 'rejected');
  assert.equal(resultC.code, 'ERP_IDENTITY_REPAIR_EVIDENCE_REJECTED');
  assertFilesEqual(captureFiles(levelC.erpDbPath), beforeC);
});

test('forged, stale, incomplete, conflicting and content-mismatched evidence is rejected before ERP writes', async (t) => {
  const cases = [
    { name: 'forged Level A signature', evidenceLevel: 'A', evidenceDefect: 'forged' },
    { name: 'stale Level A package', evidenceLevel: 'A', evidenceDefect: 'stale' },
    { name: 'incomplete Level A package', evidenceLevel: 'A', evidenceDefect: 'incomplete' },
    { name: 'conflicting Level B sources', evidenceLevel: 'B', evidenceDefect: 'conflicting' },
    { name: 'content-mismatched Level A package', evidenceLevel: 'A', evidenceDefect: 'content-mismatch' },
  ];
  for (const item of cases) {
    const f = await fixture(t, item);
    const before = captureFiles(f.erpDbPath);
    const result = f.catalog.repairErpIdentity(repairArgs(f, 'synthetic:' + item.evidenceDefect));
    assert.equal(result.status, 'rejected', item.name);
    assert.equal(result.code, item.evidenceDefect === 'conflicting'
      ? 'ERP_IDENTITY_REPAIR_LEVEL_B_APPROVAL_REQUIRED'
      : 'ERP_IDENTITY_REPAIR_EVIDENCE_REJECTED', item.name);
    assertFilesEqual(captureFiles(f.erpDbPath), before);
  }
});

test('pre-commit repair failures roll back identity and receipt completely', async (t) => {
  for (const stage of ['after_prepare_append', 'before_erp_write', 'after_identity_update', 'before_receipt_insert', 'after_receipt_insert', 'before_erp_commit']) {
    const f = await fixture(t, {
      faultInjector: (current) => {
        if (current === stage) throw new Error('synthetic injected failure at ' + stage);
      },
    });
    const before = captureFiles(f.erpDbPath);
    const result = f.catalog.repairErpIdentity(repairArgs(f));
    assert.equal(result.status, 'failed', stage);
    assert.equal(result.code, 'ERP_IDENTITY_REPAIR_FAILED', stage);
    assertFilesEqual(captureFiles(f.erpDbPath), before);
    const verify = new DatabaseSync(f.erpDbPath, { readOnly: true });
    try {
      assert.equal(verify.prepare('SELECT erp_guid FROM erp_metadata WHERE id = 1').get().erp_guid, WRONG_GUID);
      assert.equal(verify.prepare('SELECT COUNT(*) AS count FROM erp_identity_repair_receipts').get().count, 0);
    } finally { verify.close(); }
    assert.equal(f.catalog.pathReservations.read({
      generationId: f.system.pathGenerationId,
      erpGuid: f.system.erpGuid,
    }).lifecycleState, 'manual_repair');
  }
});

test('compare-and-swap rejects a racing identity change and rolls it back', async (t) => {
  const f = await fixture(t, {
    faultInjector: (stage, context) => {
      if (stage === 'before_compare_and_swap') {
        context.database.prepare('UPDATE erp_metadata SET erp_guid = ? WHERE id = 1').run(RACING_GUID);
      }
    },
  });
  const before = captureFiles(f.erpDbPath);
  const result = f.catalog.repairErpIdentity(repairArgs(f));
  assert.equal(result.status, 'failed');
  assert.equal(result.code, 'ERP_IDENTITY_REPAIR_COMPARE_AND_SWAP_FAILED');
  assertFilesEqual(captureFiles(f.erpDbPath), before);
  const db = new DatabaseSync(f.erpDbPath, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT erp_guid FROM erp_metadata WHERE id = 1').get().erp_guid, WRONG_GUID);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM erp_identity_repair_receipts').get().count, 0);
  } finally { db.close(); }
});

test('Catalog prepare-audit append failure prevents ERP writes', async (t) => {
  const f = await fixture(t);
  f.catalog.catalogDb.exec(`
    CREATE TRIGGER reject_repair_prepare
    BEFORE INSERT ON catalog_audit_events
    WHEN NEW.action = 'catalog.erp_identity_repair.prepared'
    BEGIN SELECT RAISE(ABORT, 'synthetic prepare audit failure'); END;
  `);
  const before = captureFiles(f.erpDbPath);
  const result = f.catalog.repairErpIdentity(repairArgs(f));
  assert.equal(result.status, 'rejected');
  assertFilesEqual(captureFiles(f.erpDbPath), before);
  const db = new DatabaseSync(f.erpDbPath, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT erp_guid FROM erp_metadata WHERE id = 1').get().erp_guid, WRONG_GUID);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM erp_identity_repair_receipts').get().count, 0);
  } finally { db.close(); }
});

test('Catalog completion-audit append failure leaves a committed receipt pending until reconciliation', async (t) => {
  const f = await fixture(t);
  f.catalog.catalogDb.exec(`
    CREATE TRIGGER reject_repair_completion
    BEFORE INSERT ON catalog_audit_events
    WHEN NEW.action = 'catalog.erp_identity_repair.completed'
    BEGIN SELECT RAISE(ABORT, 'synthetic completion audit failure'); END;
  `);
  const pending = f.catalog.repairErpIdentity(repairArgs(f));
  assert.equal(pending.status, 'committed_audit_pending');
  assert.equal(f.catalog.listCatalogAuditEvents({ action: 'catalog.erp_identity_repair.completed', limit: 20 }).events.length, 0);
  assert.equal(f.catalog.pathReservations.read({
    generationId: f.system.pathGenerationId,
    erpGuid: f.system.erpGuid,
  }).lifecycleState, 'manual_repair');

  f.catalog.catalogDb.exec('DROP TRIGGER reject_repair_completion;');
  const recovered = f.catalog.reconcileErpIdentityRepair({
    systemId: f.system.id,
    operationId: pending.operationId,
    catalogSessionToken: f.sessionToken,
  });
  assert.equal(recovered.status, 'completed', JSON.stringify(recovered));
  assert.equal(f.catalog.listCatalogAuditEvents({ action: 'catalog.erp_identity_repair.completed', limit: 20 }).events.length, 1);
  assert.equal(f.catalog.pathReservations.read({
    generationId: f.system.pathGenerationId,
    erpGuid: f.system.erpGuid,
  }).lifecycleState, 'active');
  assert.equal(f.catalog.verifyCatalogAuditChain().valid, true);
});

test('post-commit interruption is non-successful and reconciles from the immutable receipt exactly once', async (t) => {
  const f = await fixture(t, {
    faultInjector: (stage) => {
      if (stage === 'after_erp_commit') throw new Error('synthetic process interruption after ERP commit');
    },
  });
  const pending = f.catalog.repairErpIdentity(repairArgs(f));
  assert.equal(pending.status, 'committed_audit_pending');
  assert.equal(pending.code, 'ERP_IDENTITY_REPAIR_AUDIT_PENDING');
  const retry = f.catalog.repairErpIdentity(repairArgs(f));
  assert.equal(retry.status, 'rejected');
  assert.equal(retry.code, 'ERP_IDENTITY_REPAIR_RECONCILIATION_REQUIRED');
  const generationBefore = f.catalog.pathReservations.read({
    generationId: f.system.pathGenerationId,
    erpGuid: f.system.erpGuid,
  });
  assert.equal(generationBefore.lifecycleState, 'manual_repair');
  assert.equal(f.catalog.listCatalogAuditEvents({ action: 'catalog.erp_identity_repair.completed', limit: 20 }).events.length, 0);

  const reconciled = f.catalog.reconcileErpIdentityRepair({
    systemId: f.system.id,
    operationId: pending.operationId,
    catalogSessionToken: f.sessionToken,
  });
  assert.equal(reconciled.status, 'completed');
  assert.equal(f.catalog.listCatalogAuditEvents({ action: 'catalog.erp_identity_repair.completed', limit: 20 }).events.length, 1);
  assert.equal(f.catalog.verifyCatalogAuditChain().valid, true);
  assert.equal(f.catalog.pathReservations.read({
    generationId: f.system.pathGenerationId,
    erpGuid: f.system.erpGuid,
  }).lifecycleState, 'active');
  const repeated = f.catalog.reconcileErpIdentityRepair({
    systemId: f.system.id,
    operationId: pending.operationId,
    catalogSessionToken: f.sessionToken,
  });
  assert.equal(repeated.status, 'completed');
  assert.equal(f.catalog.listCatalogAuditEvents({ action: 'catalog.erp_identity_repair.completed', limit: 20 }).events.length, 1);
});

test('repair remains disabled without a configured evidence verifier', async (t) => {
  const f = await fixture(t, { resolverEnabled: false });
  const before = captureFiles(f.erpDbPath);
  const result = f.catalog.repairErpIdentity(repairArgs(f));
  assert.equal(result.status, 'rejected');
  assert.equal(result.code, 'ERP_IDENTITY_REPAIR_EVIDENCE_UNAVAILABLE');
  assertFilesEqual(captureFiles(f.erpDbPath), before);
});

test('committed repair reconciliation survives Catalog process restart and expired-fence takeover', async (t) => {
  const f = await fixture(t, {
    faultInjector: (stage) => {
      if (stage === 'after_erp_commit') throw new Error('synthetic interruption after durable ERP commit');
    },
  });
  const pending = f.catalog.repairErpIdentity(repairArgs(f));
  assert.equal(pending.status, 'committed_audit_pending');

  await f.catalog.closeAll();
  f.catalog = createTestCatalog(f.dataDir, {
    skipAutoSeed: true,
    disableTraceStore: true,
  });
  const oldClaim = f.catalog.pathReservations.readMutationClaim({
    generationId: f.system.pathGenerationId,
  });
  assert.ok(oldClaim.ownerId);
  f.catalog.catalogDb.prepare(
    'UPDATE catalog_path_mutation_claims SET lease_expires_at = ? WHERE generation_id = ?'
  ).run(new Date(Date.now() - 60_000).toISOString(), f.system.pathGenerationId);

  const recovered = f.catalog.reconcileErpIdentityRepair({
    systemId: f.system.id,
    operationId: pending.operationId,
    catalogSessionToken: f.sessionToken,
  });
  assert.equal(recovered.status, 'completed');
  assert.equal(f.catalog.listCatalogAuditEvents({
    action: 'catalog.erp_identity_repair.completed',
    limit: 20,
  }).events.length, 1);
  assert.equal(f.catalog.verifyCatalogAuditChain().valid, true);
  assert.equal(f.catalog.pathReservations.read({
    generationId: f.system.pathGenerationId,
    erpGuid: f.system.erpGuid,
  }).lifecycleState, 'active');
  const db = new DatabaseSync(f.erpDbPath, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT erp_guid FROM erp_metadata WHERE id = 1').get().erp_guid, f.system.erpGuid);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM erp_identity_repair_receipts').get().count, 1);
  } finally { db.close(); }
});

test('repair requires a separately provisioned receipt schema and never creates it', async (t) => {
  const f = await fixture(t, { receiptSchema: false });
  const before = captureFiles(f.erpDbPath);
  const result = f.catalog.repairErpIdentity(repairArgs(f));
  assert.equal(result.status, 'rejected');
  assert.equal(result.code, 'ERP_IDENTITY_REPAIR_RECEIPT_SCHEMA_UNAVAILABLE');
  assertFilesEqual(captureFiles(f.erpDbPath), before);
  const db = new DatabaseSync(f.erpDbPath, { readOnly: true });
  try {
    assert.equal(db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'erp_identity_repair_receipts'"
    ).get(), undefined);
  } finally { db.close(); }
});
