import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'entry-catalog-reservations-'));
}

function openCatalog(dataDir) {
  return createCatalog(dataDir, { skipAutoSeed: true, disableTraceStore: true });
}

function targets(relativePath = 'systems/acme/books.db') {
  return [{ targetRole: 'books-database', relativePath }];
}

function proof(generation, outcome = 'removed') {
  return {
    proofId: 'proof-' + generation.generationId,
    evidenceRef: 'evidence-' + generation.generationId,
    verifiedAt: '2026-12-23T00:00:00.000Z',
    outcome,
    verifiedClaimIds: generation.claims.map((claim) => claim.claimId),
  };
}

function runWorker(workerData) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../../../scripts/test-support/catalog-path-reservation-worker.js', import.meta.url), { workerData });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (code !== 0) reject(new Error('Reservation worker exited with code ' + code));
    });
  });
}

test('Catalog path reservation API atomically acquires complete manifests and retries idempotently', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const api = catalog.pathReservations;
  assert.ok(api);
  const manifest = [
    { targetRole: 'books-directory', relativePath: 'systems/acme' },
    { targetRole: 'books-database', relativePath: 'systems/acme/books.db' },
  ];
  const first = api.acquire({ operationKey: 'create-acme-001', erpGuid: 'erp-acme-001', targets: manifest });
  const retry = api.acquire({ operationKey: 'create-acme-001', erpGuid: 'erp-acme-001', targets: [...manifest].reverse() });
  assert.equal(retry.generationId, first.generationId);
  assert.equal(first.lifecycleState, 'provisioning');
  assert.equal(first.claims.length, 2);
  assert.equal(catalog.catalogDb.prepare('SELECT MAX(version) AS version FROM catalog_path_schema_migrations').get().version, 6);
  assert.ok(first.claims.every((claim) => claim.state === 'reserved'));

  const read = api.read({ generationId: first.generationId, erpGuid: 'erp-acme-001' });
  assert.equal(read.generationId, first.generationId);
  assert.equal(api.read({ generationId: first.generationId, erpGuid: 'another-erp' }), null);
  assert.throws(
    () => api.acquire({ operationKey: 'create-acme-001', erpGuid: 'erp-acme-001', targets: targets('systems/other/books.db') }),
    (error) => error.code === 'IDEMPOTENCY_KEY_REUSED',
  );
  assert.throws(
    () => api.acquire({ operationKey: 'create-acme-001', erpGuid: 'other-erp', targets: manifest }),
    (error) => error.code === 'IDEMPOTENCY_KEY_REUSED',
  );
});


test('operation idempotency binds the key to a canonical keyed request fingerprint', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const api = catalog.pathReservations;
  const request = {
    operation: 'clone',
    cloneMode: 'structure_only',
    sourceErpGuid: 'erp-source',
    selectedUserIds: [2, 7],
    passwordDigest: 'a'.repeat(64),
  };
  const first = api.acquire({
    operationKey: 'request-bound-operation',
    erpGuid: 'erp-request-bound',
    targets: targets('systems/request-bound/books.db'),
    requestFingerprint: request,
  });
  const reorderedRetry = api.acquire({
    operationKey: 'request-bound-operation',
    erpGuid: 'erp-request-bound',
    targets: targets('systems/request-bound/books.db'),
    requestFingerprint: {
      passwordDigest: 'a'.repeat(64),
      selectedUserIds: [2, 7],
      sourceErpGuid: 'erp-source',
      cloneMode: 'structure_only',
      operation: 'clone',
    },
  });
  assert.equal(reorderedRetry.generationId, first.generationId);
  assert.equal(
    api.readByOperationKey({
      operationKey: 'request-bound-operation',
      requestFingerprint: request,
    }).generationId,
    first.generationId,
  );

  assert.throws(
    () => api.acquire({
      operationKey: 'request-bound-operation',
      erpGuid: 'erp-request-bound',
      targets: targets('systems/request-bound/books.db'),
      requestFingerprint: { ...request, cloneMode: 'full_unmasked' },
    }),
    (error) => error.code === 'IDEMPOTENCY_KEY_REUSED',
  );
  assert.throws(
    () => api.readByOperationKey({
      operationKey: 'request-bound-operation',
      requestFingerprint: { ...request, selectedUserIds: [2, 8] },
    }),
    (error) => error.code === 'IDEMPOTENCY_KEY_REUSED',
  );

  const stored = catalog.catalogDb.prepare(
    'SELECT request_hmac FROM catalog_path_operations WHERE erp_guid = ?'
  ).get('erp-request-bound');
  assert.match(stored.request_hmac, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(stored).includes('passwordDigest'), false);
  assert.equal(JSON.stringify(stored).includes('a'.repeat(64)), false);
});

test('request fingerprint migration adds its column and backfills legacy operation rows', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const generation = catalog.pathReservations.acquire({
    operationKey: 'legacy-operation-record',
    erpGuid: 'erp-legacy-operation-record',
    targets: targets('systems/legacy-operation/books.db'),
  });
  await catalog.closeAll();
  catalog = null;

  const legacyDb = new DatabaseSync(path.join(dataDir, 'catalog.db'));
  try {
    legacyDb.exec(`
      DROP INDEX IF EXISTS idx_catalog_path_operations_erp_guid;
      ALTER TABLE catalog_path_operations RENAME TO catalog_path_operations_with_request;
      CREATE TABLE catalog_path_operations (
        operation_key_hmac TEXT PRIMARY KEY,
        generation_id TEXT NOT NULL UNIQUE REFERENCES catalog_path_generations(generation_id) ON DELETE RESTRICT,
        erp_guid TEXT NOT NULL,
        manifest_hmac TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      INSERT INTO catalog_path_operations
        (operation_key_hmac, generation_id, erp_guid, manifest_hmac, created_at)
      SELECT operation_key_hmac, generation_id, erp_guid, manifest_hmac, created_at
      FROM catalog_path_operations_with_request;
      DROP TABLE catalog_path_operations_with_request;
      CREATE INDEX idx_catalog_path_operations_erp_guid ON catalog_path_operations(erp_guid);
      DELETE FROM catalog_path_schema_migrations WHERE version = 5;
    `);
  } finally {
    legacyDb.close();
  }

  catalog = openCatalog(dataDir);
  const columns = new Set(
    catalog.catalogDb.prepare('PRAGMA table_info(catalog_path_operations)').all().map((column) => column.name)
  );
  assert.equal(columns.has('request_hmac'), true);
  const stored = catalog.catalogDb.prepare(
    'SELECT request_hmac FROM catalog_path_operations WHERE erp_guid = ?'
  ).get('erp-legacy-operation-record');
  assert.match(stored.request_hmac, /^[a-f0-9]{64}$/);
  assert.equal(
    catalog.pathReservations.readByOperationKey({ operationKey: 'legacy-operation-record' }).generationId,
    generation.generationId,
  );
  assert.throws(
    () => catalog.pathReservations.readByOperationKey({
      operationKey: 'legacy-operation-record',
      requestFingerprint: { operation: 'different-semantics' },
    }),
    (error) => error.code === 'IDEMPOTENCY_KEY_REUSED',
  );
});

test('an idempotency key can acquire a fresh generation only after a verified provisioning rollback', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const api = catalog.pathReservations;
  const manifest = targets('systems/retry/books.db');
  const first = api.acquire({
    operationKey: 'same-operation-retry',
    erpGuid: 'erp-same-operation-retry',
    targets: manifest,
  });
  assert.equal(api.readByOperationKey({ operationKey: 'same-operation-retry' }).generationId, first.generationId);

  const released = api.releaseProvisioning({
    generationId: first.generationId,
    erpGuid: first.erpGuid,
    cleanupProof: proof(first, 'removed'),
  });
  assert.equal(released.lifecycleState, 'retired');

  const second = api.acquire({
    operationKey: 'same-operation-retry',
    erpGuid: 'erp-same-operation-retry',
    targets: manifest,
  });
  assert.notEqual(second.generationId, first.generationId);
  assert.equal(second.lifecycleState, 'provisioning');
  assert.equal(second.operationReused, false);
  const concurrentRetry = api.acquire({
    operationKey: 'same-operation-retry',
    erpGuid: 'erp-same-operation-retry',
    targets: manifest,
  });
  assert.equal(concurrentRetry.generationId, second.generationId);
  assert.equal(concurrentRetry.operationReused, true);
  assert.equal(api.readByOperationKey({ operationKey: 'same-operation-retry' }).generationId, second.generationId);

  const oldGeneration = api.read({ generationId: first.generationId, erpGuid: first.erpGuid });
  assert.equal(oldGeneration.lifecycleState, 'retired');
  assert.ok(oldGeneration.claims.every((claim) => claim.state === 'released'));
});

test('module claims cannot rebind an immutable module GUID to another ERP or module type', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const api = catalog.pathReservations;
  api.acquire({
    operationKey: 'module-owner',
    erpGuid: 'erp-module-owner',
    targets: [{
      targetRole: 'module-database',
      moduleGuid: 'module-guid-immutable',
      moduleType: 'payroll',
      relativePath: 'apps/payroll/owner.db',
    }],
  });
  assert.throws(
    () => api.acquire({
      operationKey: 'module-rebind-erp',
      erpGuid: 'erp-other-owner',
      targets: [{
        targetRole: 'module-database',
        moduleGuid: 'module-guid-immutable',
        moduleType: 'payroll',
        relativePath: 'apps/payroll/other.db',
      }],
    }),
    (error) => error.code === 'MODULE_IDENTITY_CONFLICT',
  );
  assert.throws(
    () => api.acquire({
      operationKey: 'module-rebind-type',
      erpGuid: 'erp-module-owner',
      targets: [{
        targetRole: 'module-database',
        moduleGuid: 'module-guid-immutable',
        moduleType: 'loans',
        relativePath: 'apps/loans/owner.db',
      }],
    }),
    (error) => error.code === 'MODULE_IDENTITY_CONFLICT',
  );
});

test('Catalog path reservation rejects exact and both directions of ancestor/descendant overlap', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const api = catalog.pathReservations;
  api.acquire({ operationKey: 'parent', erpGuid: 'erp-parent', targets: targets('systems/team') });
  assert.throws(
    () => api.acquire({ operationKey: 'child', erpGuid: 'erp-child', targets: targets('systems/team/books.db') }),
    (error) => error.code === 'PATH_NAMESPACE_CONFLICT',
  );

  api.acquire({ operationKey: 'other-child', erpGuid: 'erp-other-child', targets: targets('systems/other/books.db') });
  assert.throws(
    () => api.acquire({ operationKey: 'other-parent', erpGuid: 'erp-other-parent', targets: targets('systems/other') }),
    (error) => error.code === 'PATH_NAMESPACE_CONFLICT',
  );
});

test('late target conflict rolls back the whole generation, claim set and idempotency record', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const api = catalog.pathReservations;
  api.acquire({ operationKey: 'existing-child', erpGuid: 'erp-existing', targets: targets('systems/blocked/child.db') });

  assert.throws(
    () => api.acquire({
      operationKey: 'late-conflict',
      erpGuid: 'erp-late',
      targets: [
        { targetRole: 'a-books', relativePath: 'systems/free/books.db' },
        { targetRole: 'z-directory', relativePath: 'systems/blocked' },
      ],
    }),
    (error) => error.code === 'PATH_NAMESPACE_CONFLICT',
  );
  assert.equal(
    catalog.catalogDb.prepare("SELECT COUNT(*) AS count FROM catalog_path_generations WHERE erp_guid = 'erp-late'").get().count,
    0,
  );
  assert.equal(
    catalog.catalogDb.prepare("SELECT COUNT(*) AS count FROM catalog_path_claims WHERE erp_guid = 'erp-late'").get().count,
    0,
  );
  assert.equal(catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_path_operations').get().count, 1);
});

test('generation transitions enforce identity, state and complete cleanup evidence', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const api = catalog.pathReservations;
  const generation = api.acquire({
    operationKey: 'lifecycle',
    erpGuid: 'erp-lifecycle',
    targets: [
      { targetRole: 'books-database', relativePath: 'systems/lifecycle/books.db' },
      { targetRole: 'erp-database', relativePath: 'erps/lifecycle/erp.db' },
    ],
  });

  assert.throws(
    () => api.transition({ generationId: generation.generationId, erpGuid: 'wrong-erp', action: 'activate' }),
    (error) => error.code === 'GENERATION_NOT_FOUND',
  );
  const active = api.transition({ generationId: generation.generationId, erpGuid: 'erp-lifecycle', action: 'activate' });
  assert.equal(active.lifecycleState, 'active');
  assert.ok(active.claims.every((claim) => claim.state === 'active'));
  assert.equal(api.transition({ generationId: generation.generationId, erpGuid: 'erp-lifecycle', action: 'activate' }).lifecycleState, 'active');
  const pending = api.transition({ generationId: generation.generationId, erpGuid: 'erp-lifecycle', action: 'cleanup_pending' });
  assert.equal(pending.lifecycleState, 'cleanup_pending');
  assert.throws(
    () => api.transition({ generationId: generation.generationId, erpGuid: 'erp-lifecycle', action: 'activate' }),
    (error) => error.code === 'INVALID_GENERATION_TRANSITION',
  );
  const repair = api.transition({ generationId: generation.generationId, erpGuid: 'erp-lifecycle', action: 'manual_repair' });
  assert.equal(repair.lifecycleState, 'manual_repair');

  assert.throws(
    () => api.transition({
      generationId: generation.generationId,
      erpGuid: 'erp-lifecycle',
      action: 'retire',
      cleanupProof: { ...proof(repair, 'terminally_resolved'), verifiedClaimIds: repair.claims.slice(0, 1).map((claim) => claim.claimId) },
    }),
    (error) => error.code === 'CLEANUP_PROOF_INCOMPLETE',
  );
  const retired = api.transition({
    generationId: generation.generationId,
    erpGuid: 'erp-lifecycle',
    action: 'retire',
    cleanupProof: proof(repair, 'terminally_resolved'),
  });
  assert.equal(retired.lifecycleState, 'retired');
  assert.ok(retired.claims.every((claim) => claim.state === 'tombstoned' && claim.relativePath === null));
  assert.equal(api.transition({ generationId: generation.generationId, erpGuid: 'erp-lifecycle', action: 'retire', cleanupProof: proof(repair, 'terminally_resolved') }).lifecycleState, 'retired');
  assert.throws(
    () => api.acquire({ operationKey: 'reuse-tombstone', erpGuid: 'erp-reuse', targets: targets('systems/lifecycle/books.db') }),
    (error) => error.code === 'PATH_NAMESPACE_CONFLICT',
  );
});

test('provisioning release requires complete cleanup evidence and only then frees its own claims', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const api = catalog.pathReservations;
  const generation = api.acquire({ operationKey: 'rollback', erpGuid: 'erp-rollback', targets: targets('systems/rollback/books.db') });
  assert.throws(
    () => api.releaseProvisioning({ generationId: generation.generationId, erpGuid: 'erp-rollback' }),
    (error) => error.code === 'CLEANUP_PROOF_REQUIRED',
  );

  const cleanupProof = proof(generation, 'removed');
  const released = api.releaseProvisioning({
    generationId: generation.generationId,
    erpGuid: 'erp-rollback',
    cleanupProof,
  });
  assert.equal(released.lifecycleState, 'retired');
  assert.equal(api.releaseProvisioning({ generationId: generation.generationId, erpGuid: 'erp-rollback', cleanupProof }).lifecycleState, 'retired');
  assert.equal(released.claims[0].state, 'released');

  const replacement = api.acquire({
    operationKey: 'replacement',
    erpGuid: 'erp-replacement',
    targets: targets('systems/rollback/books.db'),
  });
  assert.equal(replacement.lifecycleState, 'provisioning');
});

test('independent Catalog connections racing for one namespace produce exactly one winner', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const catalogDbPath = catalog.catalogDbPath;
  await catalog.closeAll();
  catalog = null;

  const barrier = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const results = await Promise.all([
    runWorker({ catalogDbPath, barrier, operationKey: 'race-one', erpGuid: 'erp-race-one' }),
    runWorker({ catalogDbPath, barrier, operationKey: 'race-two', erpGuid: 'erp-race-two' }),
  ]);
  assert.equal(results.filter((result) => result.status === 'success').length, 1);
  assert.equal(results.filter((result) => result.status === 'error' && result.code === 'PATH_NAMESPACE_CONFLICT').length, 1);

  catalog = openCatalog(dataDir);
  assert.equal(catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_path_generations').get().count, 1);
  assert.equal(catalog.catalogDb.prepare('SELECT COUNT(*) AS count FROM catalog_path_claims').get().count, 1);
});

test('operation records, generations and path claims survive Catalog restart', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const generation = catalog.pathReservations.acquire({
    operationKey: 'restart-op',
    erpGuid: 'erp-restart',
    targets: targets('systems/restart/books.db'),
  });
  const secret = catalog.catalogDb.prepare('SELECT path_claim_hmac_secret FROM catalog_settings WHERE id = 1').get().path_claim_hmac_secret;
  await catalog.closeAll();

  catalog = openCatalog(dataDir);
  assert.equal(catalog.catalogDb.prepare('SELECT path_claim_hmac_secret FROM catalog_settings WHERE id = 1').get().path_claim_hmac_secret, secret);
  const read = catalog.pathReservations.read({ generationId: generation.generationId, erpGuid: 'erp-restart' });
  assert.equal(read.generationId, generation.generationId);
  const retry = catalog.pathReservations.acquire({
    operationKey: 'restart-op',
    erpGuid: 'erp-restart',
    targets: targets('systems/restart/books.db'),
  });
  assert.equal(retry.generationId, generation.generationId);
});


test('generation mutation claims serialize cleanup and restore-overwrite with fencing tokens', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const api = catalog.pathReservations;
  const generation = api.acquire({
    operationKey: 'mutation-claim-lifecycle',
    erpGuid: 'erp-mutation-claim-lifecycle',
    targets: [
      { targetRole: 'books-database', relativePath: 'systems/mutation/books.db' },
      { targetRole: 'erp-directory', relativePath: 'erps/mutation' },
    ],
  });

  assert.throws(
    () => api.acquireMutationClaim({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      ownerId: 'cleanup-before-active',
      mutationKind: 'cleanup',
    }),
    (error) => error.code === 'MUTATION_GENERATION_STATE_INVALID',
  );

  api.transition({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    action: 'activate',
  });
  const overwriteClaim = api.acquireMutationClaim({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    ownerId: 'restore-worker-a',
    mutationKind: 'restore_overwrite',
  });
  assert.equal(overwriteClaim.fencingToken, 1);
  assert.equal(overwriteClaim.mutationKind, 'restore_overwrite');
  assert.throws(
    () => api.transition({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      action: 'cleanup_pending',
    }),
    (error) => error.code === 'MUTATION_CLAIM_BUSY',
    'cleanup intent cannot overtake an unexpired restore-overwrite claim',
  );

  assert.throws(
    () => api.acquireMutationClaim({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      ownerId: 'restore-worker-b',
      mutationKind: 'restore_overwrite',
    }),
    (error) => error.code === 'MUTATION_CLAIM_BUSY',
  );

  const mutationResult = api.runFencedMutation(overwriteClaim, ({ generation: current, fencingToken }) => {
    assert.equal(current.generationId, generation.generationId);
    assert.equal(fencingToken, overwriteClaim.fencingToken);
    return 'overwrite-step-complete';
  });
  assert.equal(mutationResult, 'overwrite-step-complete');

  const released = api.releaseMutationClaim(overwriteClaim);
  assert.equal(released.ownerId, null);
  assert.equal(released.fencingToken, overwriteClaim.fencingToken);
  assert.throws(
    () => api.runFencedMutation(overwriteClaim, () => 'must-not-run'),
    (error) => error.code === 'STALE_MUTATION_CLAIM',
  );

  api.transition({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    action: 'cleanup_pending',
  });
  const cleanupClaim = api.acquireMutationClaim({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    ownerId: 'cleanup-worker-a',
    mutationKind: 'cleanup',
  });
  assert.throws(
    () => api.transition({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      action: 'cleanup_pending',
    }),
    (error) => error.code === 'MUTATION_CLAIM_BUSY',
    'an idempotent cleanup-pending transition must not bypass an active cleanup owner',
  );
  assert.equal(cleanupClaim.fencingToken, overwriteClaim.fencingToken + 1);
  assert.throws(
    () => api.acquireMutationClaim({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      ownerId: 'restore-after-delete-intent',
      mutationKind: 'restore_overwrite',
    }),
    (error) => error.code === 'MUTATION_GENERATION_STATE_INVALID',
  );
  assert.equal(
    api.runFencedMutation(cleanupClaim, () => 'cleanup-step-complete'),
    'cleanup-step-complete',
  );
  const terminalGeneration = api.read({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
  });
  assert.throws(
    () => api.transition({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      action: 'retire',
      cleanupProof: proof(terminalGeneration, 'terminally_resolved'),
    }),
    (error) => error.code === 'MUTATION_CLAIM_REQUIRED',
  );
  const retired = api.completeCleanupMutationClaim(
    cleanupClaim,
    proof(terminalGeneration, 'terminally_resolved'),
  );
  assert.equal(retired.lifecycleState, 'retired');
  assert.ok(retired.claims.every((claim) => claim.state === 'tombstoned'));
  assert.equal(api.readMutationClaim({ generationId: generation.generationId }).ownerId, null);
});

test('expired mutation claims can be taken over after Catalog restart and fence the previous owner', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const generation = catalog.pathReservations.acquire({
    operationKey: 'mutation-claim-restart',
    erpGuid: 'erp-mutation-claim-restart',
    targets: targets('systems/mutation-restart/books.db'),
  });
  catalog.pathReservations.transition({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    action: 'activate',
  });
  catalog.pathReservations.transition({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    action: 'cleanup_pending',
  });
  const previousOwner = catalog.pathReservations.acquireMutationClaim({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    ownerId: 'cleanup-worker-before-restart',
    mutationKind: 'cleanup',
    leaseMs: 1_000,
  });
  assert.equal(previousOwner.fencingToken, 1);
  await catalog.closeAll();
  catalog = null;

  await new Promise((resolve) => setTimeout(resolve, 1_100));
  catalog = openCatalog(dataDir);
  const api = catalog.pathReservations;
  assert.throws(
    () => api.acquireMutationClaim({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      ownerId: previousOwner.ownerId,
      mutationKind: 'cleanup',
      leaseMs: 1_000,
    }),
    (error) => error.code === 'MUTATION_CLAIM_EXPIRED',
    'an expired owner identity must not resurrect its old claim',
  );
  const recovered = api.acquireMutationClaim({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    ownerId: 'cleanup-worker-after-restart',
    mutationKind: 'cleanup',
    leaseMs: 1_000,
  });
  assert.equal(recovered.fencingToken, previousOwner.fencingToken + 1);
  assert.equal(api.readMutationClaim({ generationId: generation.generationId }).ownerId, 'cleanup-worker-after-restart');

  let staleCallbackRan = false;
  assert.throws(
    () => api.runFencedMutation(previousOwner, () => { staleCallbackRan = true; }),
    (error) => error.code === 'STALE_MUTATION_CLAIM',
  );
  assert.equal(staleCallbackRan, false, 'a stale owner must be rejected before its mutation callback runs');

  assert.equal(
    api.runFencedMutation(recovered, () => 'recovered-owner-may-mutate'),
    'recovered-owner-may-mutate',
  );
  api.releaseMutationClaim(recovered);
});

test('fenced mutation API rejects asynchronous callbacks before they execute', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const api = catalog.pathReservations;
  const generation = api.acquire({
    operationKey: 'mutation-claim-sync-only',
    erpGuid: 'erp-mutation-claim-sync-only',
    targets: targets('systems/mutation-sync/books.db'),
  });
  api.transition({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    action: 'activate',
  });
  const claim = api.acquireMutationClaim({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    ownerId: 'sync-only-worker',
    mutationKind: 'restore_overwrite',
  });

  let callbackStarted = false;
  assert.throws(
    () => api.runFencedMutation(claim, async () => { callbackStarted = true; }),
    (error) => error.code === 'INVALID_ARGUMENT',
  );
  assert.equal(callbackStarted, false);
  api.releaseMutationClaim(claim);
});

test('a current mutation owner can fence an ambiguous generation for manual repair', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const api = catalog.pathReservations;
  const generation = api.acquire({
    operationKey: 'mutation-manual-repair',
    erpGuid: 'erp-mutation-manual-repair',
    targets: targets('systems/mutation-repair/books.db'),
  });
  api.transition({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    action: 'activate',
  });
  const claim = api.acquireMutationClaim({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    ownerId: 'restore-worker-partial',
    mutationKind: 'restore_overwrite',
  });
  const repaired = api.markMutationManualRepair(claim, 'RESTORE_PARTIAL_WRITE');
  assert.equal(repaired.lifecycleState, 'manual_repair');
  assert.ok(repaired.claims.every((item) => item.state === 'manual_repair'));
  assert.equal(api.readMutationClaim({ generationId: generation.generationId }).ownerId, null);
  assert.throws(
    () => api.acquireMutationClaim({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      ownerId: 'restore-worker-retry',
      mutationKind: 'restore_overwrite',
    }),
    (error) => error.code === 'MUTATION_GENERATION_STATE_INVALID',
  );
});


test('an expired mutation owner cannot commit manual-repair lifecycle state', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const api = catalog.pathReservations;
  const generation = api.acquire({
    operationKey: 'expired-mutation-manual-repair',
    erpGuid: 'erp-expired-mutation-manual-repair',
    targets: targets('systems/expired-mutation-repair/books.db'),
  });
  api.transition({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    action: 'activate',
  });
  const claim = api.acquireMutationClaim({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    ownerId: 'expired-restore-worker',
    mutationKind: 'restore_overwrite',
    leaseMs: 1_000,
  });
  await new Promise((resolve) => setTimeout(resolve, 1_050));

  assert.throws(
    () => api.markMutationManualRepair(claim, 'RESTORE_PARTIAL_WRITE'),
    (error) => error.code === 'STALE_MUTATION_CLAIM',
    'an expired owner must not commit manual-repair state before takeover',
  );
  assert.equal(
    api.read({ generationId: generation.generationId, erpGuid: generation.erpGuid }).lifecycleState,
    'active',
  );

  const recoveryClaim = api.acquireMutationClaim({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    ownerId: 'manual-repair-recovery-worker',
    mutationKind: 'restore_overwrite',
  });
  assert.equal(recoveryClaim.fencingToken, claim.fencingToken + 1);
  assert.throws(
    () => api.markMutationManualRepair(claim, 'RESTORE_PARTIAL_WRITE'),
    (error) => error.code === 'STALE_MUTATION_CLAIM',
    'the expired owner must remain fenced after a recovery owner takes over',
  );
  api.markMutationManualRepair(recoveryClaim, 'RESTORE_PARTIAL_WRITE');
  assert.equal(
    api.read({ generationId: generation.generationId, erpGuid: generation.erpGuid }).lifecycleState,
    'manual_repair',
  );
});

test('an overwrite mutation fences a concurrent deletion-intent transition', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const generation = catalog.pathReservations.acquire({
    operationKey: 'overwrite-vs-delete-intent-race',
    erpGuid: 'erp-overwrite-vs-delete-intent-race',
    targets: targets('systems/overwrite-vs-delete/books.db'),
  });
  catalog.pathReservations.transition({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    action: 'activate',
  });
  const overwriteClaim = catalog.pathReservations.acquireMutationClaim({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    ownerId: 'restore-overwrite-race-owner',
    mutationKind: 'restore_overwrite',
  });

  const catalogDbPath = catalog.catalogDbPath;
  const barrier = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const barrierState = new Int32Array(barrier);
  const competingDelete = runWorker({
    catalogDbPath,
    barrier,
    action: 'transition_cleanup',
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
  });
  // Wait until the worker is at the barrier, then release it from inside the
  // fenced mutation transaction. Its deletion-intent transition therefore
  // contends with an in-flight overwrite critical section.
  while (Atomics.load(barrierState, 0) === 0) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  catalog.pathReservations.runFencedMutation(overwriteClaim, () => {
    Atomics.add(barrierState, 0, 1);
    Atomics.notify(barrierState, 0);
  });

  const result = await competingDelete;
  assert.equal(result.status, 'error');
  assert.equal(result.code, 'MUTATION_CLAIM_BUSY');
  assert.equal(
    catalog.pathReservations.read({ generationId: generation.generationId, erpGuid: generation.erpGuid }).lifecycleState,
    'active',
    'the competing deletion intent must not move the generation while overwrite owns it',
  );
  catalog.pathReservations.releaseMutationClaim(overwriteClaim);
});


test('a cleanup mutation fences a concurrent provisioning attempt against its claimed namespace', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const api = catalog.pathReservations;
  const generation = api.acquire({
    operationKey: 'cleanup-vs-provisioning-race',
    erpGuid: 'erp-cleanup-vs-provisioning-race',
    targets: targets('systems/race/books.db'),
  });
  api.transition({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    action: 'activate',
  });
  api.transition({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    action: 'cleanup_pending',
  });
  const cleanupClaim = api.acquireMutationClaim({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    ownerId: 'cleanup-race-owner',
    mutationKind: 'cleanup',
  });

  const barrier = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const barrierState = new Int32Array(barrier);
  const competingProvision = runWorker({
    catalogDbPath: catalog.catalogDbPath,
    barrier,
    operationKey: 'provision-during-cleanup',
    erpGuid: 'erp-provision-during-cleanup',
  });
  while (Atomics.load(barrierState, 0) === 0) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  api.runFencedMutation(cleanupClaim, () => {
    Atomics.add(barrierState, 0, 1);
    Atomics.notify(barrierState, 0);
  });

  const result = await competingProvision;
  assert.equal(result.status, 'error');
  assert.equal(result.code, 'PATH_NAMESPACE_CONFLICT');
  assert.equal(
    api.read({ generationId: generation.generationId, erpGuid: generation.erpGuid }).lifecycleState,
    'cleanup_pending',
  );
  api.releaseMutationClaim(cleanupClaim);
});


test('transaction-aware generation transition participates in caller commit and rollback', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const api = catalog.pathReservations;
  const generation = api.acquire({
    operationKey: 'caller-owned-transition',
    erpGuid: 'erp-caller-owned-transition',
    targets: targets('systems/caller-owned/books.db'),
  });
  api.transition({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    action: 'activate',
  });

  assert.throws(
    () => api.transitionInTransaction({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      action: 'cleanup_pending',
    }),
    (error) => error.code === 'TRANSACTION_REQUIRED',
  );

  catalog.catalogDb.exec('BEGIN IMMEDIATE');
  try {
    const pending = api.transitionInTransaction({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      action: 'cleanup_pending',
    });
    assert.equal(pending.lifecycleState, 'cleanup_pending');
    assert.equal(catalog.catalogDb.isTransaction, true);
    catalog.catalogDb.exec('ROLLBACK');
  } finally {
    if (catalog.catalogDb.isTransaction) catalog.catalogDb.exec('ROLLBACK');
  }
  assert.equal(
    api.read({ generationId: generation.generationId, erpGuid: generation.erpGuid }).lifecycleState,
    'active',
    'caller rollback must roll back both generation and claim state',
  );

  catalog.catalogDb.exec('BEGIN IMMEDIATE');
  try {
    const pending = api.transitionInTransaction({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      action: 'cleanup_pending',
    });
    assert.equal(pending.lifecycleState, 'cleanup_pending');
    catalog.catalogDb.exec('COMMIT');
  } finally {
    if (catalog.catalogDb.isTransaction) catalog.catalogDb.exec('ROLLBACK');
  }
  const committed = api.read({ generationId: generation.generationId, erpGuid: generation.erpGuid });
  assert.equal(committed.lifecycleState, 'cleanup_pending');
  assert.ok(committed.claims.every((claim) => claim.state === 'cleanup_pending'));
});


test('Catalog mutation-claim schema migration preserves existing claim state without losing existing claim state', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const generation = catalog.pathReservations.acquire({
    operationKey: 'repair-fence-migration-migration',
    erpGuid: 'erp-repair-fence-migration-migration',
    targets: targets('systems/repair-fence-migration/books.db'),
  });
  catalog.pathReservations.transition({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    action: 'activate',
  });
  const legacyClaim = catalog.pathReservations.acquireMutationClaim({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    ownerId: 'existing-restore-owner',
    mutationKind: 'restore_overwrite',
    leaseMs: 60_000,
  });
  const catalogDbPath = catalog.catalogDbPath;
  const before = catalog.pathReservations.readMutationClaim({ generationId: generation.generationId });
  await catalog.closeAll();
  catalog = null;

  // Recreate the legacy CHECK constraint in this disposable fixture, retaining
  // the in-flight row exactly as it would exist in a pre-migration Catalog.
  const legacyDb = new DatabaseSync(catalogDbPath);
  try {
    legacyDb.exec('PRAGMA foreign_keys = ON; BEGIN IMMEDIATE;');
    legacyDb.exec(`
      DROP INDEX IF EXISTS idx_catalog_path_mutation_claims_lease;
      CREATE TABLE catalog_path_mutation_claims_legacy (
        generation_id TEXT PRIMARY KEY
          REFERENCES catalog_path_generations(generation_id) ON DELETE RESTRICT,
        erp_guid TEXT NOT NULL,
        owner_id TEXT,
        mutation_kind TEXT CHECK (mutation_kind IS NULL OR mutation_kind IN ('cleanup', 'restore_overwrite')),
        fencing_token INTEGER NOT NULL DEFAULT 0 CHECK (fencing_token >= 0),
        lease_expires_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (
          (owner_id IS NULL AND mutation_kind IS NULL AND lease_expires_at IS NULL)
          OR
          (owner_id IS NOT NULL AND mutation_kind IS NOT NULL AND lease_expires_at IS NOT NULL)
        )
      );
      INSERT INTO catalog_path_mutation_claims_legacy
        (generation_id, erp_guid, owner_id, mutation_kind, fencing_token, lease_expires_at, created_at, updated_at)
      SELECT generation_id, erp_guid, owner_id, mutation_kind, fencing_token, lease_expires_at, created_at, updated_at
      FROM catalog_path_mutation_claims;
      DROP TABLE catalog_path_mutation_claims;
      ALTER TABLE catalog_path_mutation_claims_legacy RENAME TO catalog_path_mutation_claims;
      CREATE INDEX idx_catalog_path_mutation_claims_lease
        ON catalog_path_mutation_claims(lease_expires_at);
      DELETE FROM catalog_path_mutation_claim_schema_migrations WHERE version = 1;
    `);
    legacyDb.exec('COMMIT;');
  } catch (error) {
    try { legacyDb.exec('ROLLBACK;'); } catch { /* preserve migration-fixture failure */ }
    throw error;
  } finally {
    legacyDb.close();
  }

  catalog = openCatalog(dataDir);
  const migrated = catalog.pathReservations.readMutationClaim({ generationId: generation.generationId });
  assert.deepEqual({ ...migrated }, { ...before });
  assert.equal(
    catalog.catalogDb.prepare('SELECT MAX(version) AS version FROM catalog_path_schema_migrations').get().version,
    6,
  );
  assert.equal(
    catalog.catalogDb.prepare('SELECT MAX(version) AS version FROM catalog_path_mutation_claim_schema_migrations').get().version,
    1,
  );
  const schemaSql = catalog.catalogDb.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'catalog_path_mutation_claims'"
  ).get().sql;
  assert.match(schemaSql, /erp_identity_repair/);

  catalog.pathReservations.releaseMutationClaim(legacyClaim);
  const repairClaim = catalog.pathReservations.acquireMutationClaim({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    ownerId: 'identity-repair-owner',
    mutationKind: 'erp_identity_repair',
  });
  assert.equal(repairClaim.mutationKind, 'erp_identity_repair');
  assert.equal(repairClaim.fencingToken, before.fencingToken + 1);
  assert.equal(
    catalog.pathReservations.runFencedMutation(repairClaim, ({ generation: current, fencingToken }) => ({
      generationId: current.generationId,
      fencingToken,
    })).fencingToken,
    repairClaim.fencingToken,
  );
  assert.throws(
    () => catalog.pathReservations.acquireMutationClaim({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      ownerId: 'competing-restore-owner',
      mutationKind: 'restore_overwrite',
    }),
    (error) => error.code === 'MUTATION_CLAIM_BUSY',
  );
  catalog.pathReservations.releaseMutationClaim(repairClaim);
});

test('ERP identity repair mutation claims require an active generation and a current exclusive fence', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const api = catalog.pathReservations;
  const generation = api.acquire({
    operationKey: 'repair-fence-state',
    erpGuid: 'erp-repair-fence-state',
    targets: targets('systems/repair-fence-state/books.db'),
  });
  assert.throws(
    () => api.acquireMutationClaim({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      ownerId: 'repair-before-activation',
      mutationKind: 'erp_identity_repair',
    }),
    (error) => error.code === 'MUTATION_GENERATION_STATE_INVALID',
  );

  api.transition({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    action: 'activate',
  });
  const claim = api.acquireMutationClaim({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    ownerId: 'identity-repair-owner',
    mutationKind: 'erp_identity_repair',
  });
  assert.equal(claim.mutationKind, 'erp_identity_repair');
  assert.equal(
    api.runFencedMutation(claim, ({ generation: current, fencingToken }) => ({
      generationId: current.generationId,
      fencingToken,
    })).generationId,
    generation.generationId,
  );
  assert.throws(
    () => api.acquireMutationClaim({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      ownerId: 'second-repair-owner',
      mutationKind: 'erp_identity_repair',
    }),
    (error) => error.code === 'MUTATION_CLAIM_BUSY',
  );
  api.releaseMutationClaim(claim);
  assert.throws(
    () => api.runFencedMutation(claim, () => 'stale-owner-ran'),
    (error) => error.code === 'STALE_MUTATION_CLAIM',
  );
  assert.throws(
    () => api.acquireMutationClaim({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      ownerId: 'unknown-kind',
      mutationKind: 'identity_repair',
    }),
    (error) => error.code === 'INVALID_ARGUMENT',
  );
});


test('ERP identity repair can exclusively clear only the manual-repair quarantine after durable receipt and audit proof', async (t) => {
  const dataDir = tempDir();
  let catalog;
  t.after(async () => {
    await catalog?.closeAll();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  catalog = openCatalog(dataDir);
  const api = catalog.pathReservations;
  const generation = api.acquire({
    operationKey: 'repair-quarantine-completion',
    erpGuid: 'erp-repair-quarantine-completion',
    targets: targets('systems/repair-quarantine-completion/books.db'),
  });
  api.transition({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    action: 'activate',
  });
  const quarantined = api.transition({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    action: 'manual_repair',
  });
  assert.equal(quarantined.lifecycleState, 'manual_repair');
  assert.ok(quarantined.claims.every((claim) => claim.state === 'manual_repair'));

  const claim = api.acquireMutationClaim({
    generationId: generation.generationId,
    erpGuid: generation.erpGuid,
    ownerId: 'identity-repair-quarantine-owner',
    mutationKind: 'erp_identity_repair',
  });
  assert.equal(claim.mutationKind, 'erp_identity_repair');
  assert.equal(
    api.runFencedMutation(claim, ({ generation: current }) => current.lifecycleState),
    'manual_repair',
  );
  assert.throws(
    () => api.acquireMutationClaim({
      generationId: generation.generationId,
      erpGuid: generation.erpGuid,
      ownerId: 'competing-repair-owner',
      mutationKind: 'erp_identity_repair',
    }),
    (error) => error.code === 'MUTATION_CLAIM_BUSY',
  );
  assert.throws(
    () => api.completeErpIdentityRepairMutationClaim(claim, {
      operationId: 'not-an-operation-id',
      receiptId: '223e4567-e89b-42d3-a456-426614174000',
      receiptDigest: 'a'.repeat(64),
      auditEventId: 1,
      auditEventHash: 'b'.repeat(64),
    }),
    (error) => error.code === 'REPAIR_COMPLETION_PROOF_INVALID',
  );

  assert.throws(
    () => api.completeErpIdentityRepairMutationClaim(claim, {
      operationId: '123e4567-e89b-42d3-a456-426614174000',
      receiptId: '223e4567-e89b-42d3-a456-426614174000',
      receiptDigest: 'a'.repeat(64),
      auditEventId: 999999,
      auditEventHash: 'b'.repeat(64),
    }),
    (error) => error.code === 'REPAIR_COMPLETION_AUDIT_PROOF_INVALID',
  );

  const operationId = '123e4567-e89b-42d3-a456-426614174000';
  const receiptId = '223e4567-e89b-42d3-a456-426614174000';
  const receiptDigest = 'a'.repeat(64);
  const auditEvent = catalog.recordCatalogAuditEvent({
    actorId: 'catalog-admin:17',
    actor: 'catalog-admin:17',
    authMethod: 'catalog-session',
    action: 'catalog.erp_identity_repair.completed',
    targetType: 'erp-identity-repair',
    targetId: '17',
    outcome: 'success',
    details: { operationId, receiptId, receiptDigest },
  });
  const completed = api.completeErpIdentityRepairMutationClaim(claim, {
    operationId,
    receiptId,
    receiptDigest,
    auditEventId: auditEvent.id,
    auditEventHash: auditEvent.eventHash,
  });
  assert.equal(completed.lifecycleState, 'active');
  assert.ok(completed.claims.every((item) => item.state === 'active'));
  assert.equal(api.readMutationClaim({ generationId: generation.generationId }).ownerId, null);
  assert.throws(
    () => api.runFencedMutation(claim, () => 'stale-owner-ran'),
    (error) => error.code === 'STALE_MUTATION_CLAIM',
  );
});
