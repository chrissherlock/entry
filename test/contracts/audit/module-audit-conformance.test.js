import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  MODULE_AUDIT_COVERAGE_MANIFEST,
  AuditAttributionError,
  ensureModuleAuditTable,
  deriveAuthenticatedActorContext,
  recordModuleAuditEvent,
  recordIntegrationLifecycleEvent,
  listModuleAuditEvents,
  validateModuleAuditConformance,
} from '../../../src/models/shared/module-audit-adapter.js';
import { createCrossStoreAuditTraverser } from '../../../src/models/shared/cross-module-audit-contract.js';
import { SUPPORTED_PROVENANCE_ACTOR_TYPES } from '../../../packages/shared-config/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../..');

test('#1128 AC-01.1 & AC-04.1: all 12 business modules pass audit conformance and negative control fails closed', () => {
  const report = validateModuleAuditConformance({ rootDir });
  assert.deepEqual(report.errors, [], `Conformance errors:\n${report.errors.join('\n')}`);
  assert.equal(report.ok, true);
  assert.equal(report.moduleCount, 12);

  // Negative control 1: omitting a module must fail closed
  const missingOne = validateModuleAuditConformance({
    rootDir,
    manifest: MODULE_AUDIT_COVERAGE_MANIFEST.filter((m) => m.moduleKey !== 'entry.assets'),
  });
  assert.equal(missingOne.ok, false);
  assert.ok(missingOne.errors.some((e) => e.includes('entry.assets')));

  // Negative control 2: pointing a module at an unaudited source file must fail closed
  const unaudited = validateModuleAuditConformance({
    rootDir,
    manifest: MODULE_AUDIT_COVERAGE_MANIFEST.map((m) =>
      m.moduleKey === 'entry.tax' ? { ...m, appPaths: ['package.json'] } : m,
    ),
  });
  assert.equal(unaudited.ok, false);
  assert.ok(unaudited.errors.some((e) => e.includes('entry.tax')));
});

test('#1128 AC-02.2: actor attribution supports all actor types and rejects missing or forged actor context', () => {
  for (const actorType of SUPPORTED_PROVENANCE_ACTOR_TYPES) {
    const ctx = deriveAuthenticatedActorContext(
      { user: { id: `actor-${actorType}`, username: `user_${actorType}`, actorType } },
      { moduleKey: 'entry.books.ap' },
    );
    assert.equal(ctx.initiatingPrincipal.type, actorType);
    assert.equal(ctx.initiatingPrincipal.id, `actor-${actorType}`);
    assert.equal(ctx.technicalProducer, 'entry.books.ap');
  }

  // Missing actor fails closed when allowSystem is false
  assert.throws(
    () => deriveAuthenticatedActorContext({}, { moduleKey: 'entry.books.ap', allowSystem: false }),
    (err) => err instanceof AuditAttributionError && err.code === 'MISSING_ACTOR_PROVENANCE' && err.status === 401,
  );

  // Autonomous system work never invents a human initiator
  const sysCtx = deriveAuthenticatedActorContext({}, { moduleKey: 'entry.loan', allowSystem: true });
  assert.equal(sysCtx.initiatingPrincipal.type, 'system');
  assert.equal(sysCtx.initiatingPrincipal.id, 'system:entry.loan');

  // Forged header or body actor claim conflicts with authenticated user and fails closed
  assert.throws(
    () =>
      deriveAuthenticatedActorContext(
        {
          user: { id: '42', username: 'alice' },
          headers: { 'x-actor-id': '999' },
        },
        { moduleKey: 'entry.books.ap', strictSpoofCheck: true },
      ),
    (err) => err instanceof AuditAttributionError && err.code === 'FORGED_ACTOR_PROVENANCE' && err.status === 403,
  );
  assert.throws(
    () =>
      deriveAuthenticatedActorContext(
        {
          user: { id: '42', username: 'alice' },
          body: { initiatingActorId: 'spoofed-user' },
        },
        { moduleKey: 'entry.books.ap', strictSpoofCheck: true },
      ),
    (err) => err instanceof AuditAttributionError && err.code === 'FORGED_ACTOR_PROVENANCE' && err.status === 403,
  );
});

test('#1128 AC-03.1: module audit writes commit atomically, rollback on failure, deduplicate replay, and detect tampering', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE sample_records (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)');
  ensureModuleAuditTable(db);

  // Failure injection: rollback reverts BOTH business state and audit event
  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO sample_records (name) VALUES (?)').run('Should Roll Back');
    recordModuleAuditEvent(db, {
      moduleKey: 'entry.assets',
      category: 'operational.mutation',
      action: 'entry.assets.asset.acquire',
      outcome: 'success',
      tenantScope: { entityId: 'tenant-1', ledgerId: 1 },
      identities: deriveAuthenticatedActorContext({ user: { id: '7', username: 'alice' } }, { moduleKey: 'entry.assets' }),
      links: { sourceRecordRef: 'asset:1', idempotencyKey: 'asset-acq-rollback' },
    });
    throw new Error('Simulated crash before commit');
  } catch {
    db.exec('ROLLBACK');
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sample_records').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM module_audit_events').get().n, 0);

  // Committed transaction persists both atomically
  db.exec('BEGIN');
  db.prepare('INSERT INTO sample_records (name) VALUES (?)').run('Committed Asset');
  const first = recordModuleAuditEvent(db, {
    moduleKey: 'entry.assets',
    category: 'operational.mutation',
    action: 'entry.assets.asset.acquire',
    outcome: 'success',
    tenantScope: { entityId: 'tenant-1', ledgerId: 1 },
    identities: deriveAuthenticatedActorContext({ user: { id: '7', username: 'alice' } }, { moduleKey: 'entry.assets' }),
    links: { sourceRecordRef: 'asset:2', idempotencyKey: 'asset-acq-1' },
  });
  db.exec('COMMIT');
  assert.equal(first.deduplicated, false);

  // Replay with same idempotencyKey does not duplicate or erase prior record
  const replay = recordModuleAuditEvent(db, {
    moduleKey: 'entry.assets',
    category: 'operational.mutation',
    action: 'entry.assets.asset.acquire',
    outcome: 'success',
    tenantScope: { entityId: 'tenant-1', ledgerId: 1 },
    identities: deriveAuthenticatedActorContext({ user: { id: '7', username: 'alice' } }, { moduleKey: 'entry.assets' }),
    links: { sourceRecordRef: 'asset:2', idempotencyKey: 'asset-acq-1' },
  });
  assert.equal(replay.deduplicated, true);
  assert.equal(replay.event.auditRecordId, first.event.auditRecordId);

  const listed = listModuleAuditEvents(db);
  assert.equal(listed.events.length, 1);
  assert.equal(listed.integrity.valid, true);

  // Tampering with persisted action is detected by SHA-256 chain check
  db.prepare("UPDATE module_audit_events SET action = 'tampered.action' WHERE id = 1").run();
  const afterTamper = listModuleAuditEvents(db);
  assert.equal(afterTamper.integrity.valid, false);
  assert.equal(afterTamper.integrity.failures[0].reason, 'DIGEST_MISMATCH');
  db.close();
});

test('#1128 AC-03.2: integration lifecycle events preserve initiating principal alongside operator recovery and traverse cleanly', () => {
  const db = new DatabaseSync(':memory:');
  ensureModuleAuditTable(db);

  const humanInitiator = { id: '12', type: 'human', label: 'Pat Booker', initiatedAt: '2026-12-31T01:00:00.000Z' };

  recordIntegrationLifecycleEvent(db, {
    moduleKey: 'entry.treasury',
    lifecycleStage: 'enqueue',
    outcome: 'pending',
    entityId: 'acme',
    ledgerId: 1,
    initiatingPrincipal: humanInitiator,
    sourceEventRef: 'treasury_events_outbox:55',
    idempotencyKey: 'tr-evt-55-enqueue',
  });

  recordIntegrationLifecycleEvent(db, {
    moduleKey: 'entry.treasury',
    lifecycleStage: 'attempt',
    outcome: 'failed',
    entityId: 'acme',
    ledgerId: 1,
    initiatingPrincipal: humanInitiator,
    dispatcherActorId: 'worker:outbox-dispatcher',
    sourceEventRef: 'treasury_events_outbox:55',
    idempotencyKey: 'tr-evt-55-attempt-1',
  });

  recordIntegrationLifecycleEvent(db, {
    moduleKey: 'entry.treasury',
    lifecycleStage: 'operator_recovery',
    outcome: 'success',
    entityId: 'acme',
    ledgerId: 1,
    initiatingPrincipal: humanInitiator,
    dispatcherActorId: 'operator:99',
    postingAuthority: 'entry.books.trusted_ledger_event',
    sourceEventRef: 'treasury_events_outbox:55',
    booksEventId: 801,
    booksJournalEntryId: 901,
    idempotencyKey: 'tr-evt-55-recovery',
  });

  // Autonomous scheduled job with no human initiator records system principal
  const sched = recordIntegrationLifecycleEvent(db, {
    moduleKey: 'entry.loan',
    lifecycleStage: 'scheduled_run',
    outcome: 'success',
    entityId: 'acme',
    ledgerId: 1,
    sourceEventRef: 'loan_schedule:2026-12',
    idempotencyKey: 'loan-sched-2026-12',
  });
  assert.equal(sched.event.identities.initiatingPrincipal.type, 'system');
  assert.equal(sched.event.identities.initiatingPrincipal.id, 'system:entry.loan');

  const traverser = createCrossStoreAuditTraverser({
    booksDb: null,
    satelliteStores: [
      { db, moduleKey: 'entry.treasury', operationalAuditTable: 'module_audit_events' },
    ],
  });
  const lineage = traverser.traverse({ sourceEventRef: 'treasury_events_outbox:55' });
  assert.equal(lineage.events.length, 3);
  assert.equal(lineage.integrity.valid, true);
  assert.equal(lineage.events[2].identities.initiatingPrincipal.id, '12');
  assert.equal(lineage.events[2].identities.dispatcherActorId, 'operator:99');
  assert.equal(lineage.events[2].links.booksJournalEntryId, 901);
  db.close();
});
