import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import {
  normalizeProvenanceEnvelope,
  computeProvenanceDigest,
  signModuleDispatchHeader,
  signModuleProvenanceHeader,
  verifyModuleProvenanceHeader,
} from '../../../packages/shared-config/index.js';
import { dispatchSharedOutbox } from '../../../packages/shared-outbox/index.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { ensureLedgerEventsSchema, createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { createLedgerEventsRouter } from '../../../src/controllers/ledger-events.js';

function createTestBooksDb() {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  ensureLedgerEventsSchema(db);
  const ledger = createLedger(db);
  const defaultLedger = ledger.resolveLedger(null);
  const adminRow = db.prepare('SELECT id, username FROM users ORDER BY id ASC LIMIT 1').get();
  return { db, ledger, ledgerId: defaultLedger.id, dispatcherUser: { id: Number(adminRow.id), username: adminRow.username, role: 'operator', principalType: 'human' } };
}

test('#1102 AC-01.2 & AC-03.1: signed provenance envelope validates required fields and rejects tampering', () => {
  const env = normalizeProvenanceEnvelope({
    initiatingActorId: 'user-42',
    initiatingActorType: 'human',
    initiatingActorLabel: 'alice.smith',
    initiatedAt: '2026-12-20T09:15:00Z',
    sourceActionRef: 'receivables.receipt.create',
    sourceRecordRef: 'entry.books.ar:receipt:42',
    sourceAuditRef: 'ar_audit:9001',
    sourceEventRef: 'entry.books.ar:outbox:77',
  });
  assert.ok(env);
  assert.equal(env.initiatedAt, '2026-12-20T09:15:00.000Z');
  assert.ok(computeProvenanceDigest(env));

  // Missing or invalid fields fail normalization
  assert.equal(normalizeProvenanceEnvelope({ initiatingActorId: '', initiatingActorType: 'human', initiatedAt: '2026-12-20T09:15:00Z', sourceActionRef: 'x' }), null);
  assert.equal(normalizeProvenanceEnvelope({ initiatingActorId: 'u1', initiatingActorType: 'anonymous', initiatedAt: '2026-12-20T09:15:00Z', sourceActionRef: 'x' }), null);
  assert.equal(normalizeProvenanceEnvelope({ initiatingActorId: 'u1', initiatingActorType: 'human', initiatedAt: 'not-a-date', sourceActionRef: 'x' }), null);

  const header = signModuleProvenanceHeader({
    moduleKey: 'entry.books.ar',
    moduleGuid: 'mod-ar-1',
    idempotencyKey: 'idem-ar-1',
    provenance: env,
    secret: 'test-secret',
  });
  assert.ok(header.startsWith('v2.'));

  assert.equal(
    verifyModuleProvenanceHeader(header, {
      moduleKey: 'entry.books.ar',
      moduleGuid: 'mod-ar-1',
      idempotencyKey: 'idem-ar-1',
      provenance: env,
      secret: 'test-secret',
    }),
    true
  );

  // Tampering with initiatingActorId, initiatedAt, moduleKey, or idempotencyKey fails verification
  assert.equal(
    verifyModuleProvenanceHeader(header, {
      moduleKey: 'entry.books.ar',
      moduleGuid: 'mod-ar-1',
      idempotencyKey: 'idem-ar-1',
      provenance: { ...env, initiatingActorId: 'user-99' },
      secret: 'test-secret',
    }),
    false
  );
  assert.equal(
    verifyModuleProvenanceHeader(header, {
      moduleKey: 'entry.books.ap',
      moduleGuid: 'mod-ar-1',
      idempotencyKey: 'idem-ar-1',
      provenance: env,
      secret: 'test-secret',
    }),
    false
  );
});

test('#1102 AC-03.1, AC-03.2, AC-04.1: shared outbox preserves initiating principal across different dispatcher session and Books rejects forged/altered provenance', async () => {
  const { db, ledger, ledgerId, dispatcherUser } = createTestBooksDb();
  const auditEvents = [];
  let currentRequestUser = dispatcherUser;

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = currentRequestUser;
    req.requestId = 'req-test-1102';
    next();
  });
  app.use(
    '/api/v1',
    createLedgerEventsRouter({
      resolveDb: () => db,
      ledger,
      audit: { record: (evt) => auditEvents.push(evt) },
      requireAuth: (_req, _res, next) => next(),
      requirePermission: () => (_req, _res, next) => next(),
      getLedgerId: () => ledgerId,
    })
  );

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // Prepare a satellite SQLite outbox containing an event initiated by Alice
    const satDb = new DatabaseSync(':memory:');
    satDb.exec(`
      CREATE TABLE sat_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        idempotency_key TEXT NOT NULL UNIQUE,
        event_type TEXT NOT NULL,
        entity_id TEXT NOT NULL DEFAULT 'default',
        ledger_id INTEGER NOT NULL,
        effective_date TEXT NOT NULL,
        external_ref TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        payload_json TEXT NOT NULL,
        initiating_provenance_json TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        journal_entry_id INTEGER,
        ledger_event_id INTEGER,
        posted_at TEXT,
        last_error TEXT NOT NULL DEFAULT '',
        attempts INTEGER NOT NULL DEFAULT 0
      );
    `);

    const aliceProvenance = {
      contractVersion: 1,
      initiatingActorId: 'user-alice',
      initiatingActorType: 'human',
      initiatingActorLabel: 'alice.smith',
      initiatedAt: '2026-12-20T09:15:00.000Z',
      sourceActionRef: 'lease.schedule.post',
      sourceRecordRef: 'entry.lease:schedule:101',
      sourceAuditRef: 'lease_audit:501',
    };

    satDb.prepare(`
      INSERT INTO sat_outbox (
        idempotency_key, event_type, entity_id, ledger_id, effective_date,
        external_ref, description, payload_json, initiating_provenance_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'idem-lease-1102-1',
      'LEASE_RENT_BILLED',
      'default',
      ledgerId,
      '2026-12-20',
      'LEASE-101',
      'Monthly lease rent',
      JSON.stringify({ amountCents: 125000 }),
      JSON.stringify(aliceProvenance)
    );

    // 1. Dispatch as Bob (different user from initiating principal Alice)
    const dispatchRes = await dispatchSharedOutbox(satDb, {
      tableName: 'sat_outbox',
      sourceSystem: 'entry.lease',
      moduleGuid: 'mod-lease-1',
      erpBooksBaseUrl: baseUrl,
      ledgerId,
    });
    assert.equal(dispatchRes.posted, 1, JSON.stringify(dispatchRes));

    // Verify Books ledger_events_inbox persisted Alice as initiating actor and Bob as dispatcher
    const svc = createLedgerEventsService(db, ledger);
    const listed = svc.listLedgerEvents({ ledgerId });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].initiatingActorId, 'user-alice');
    assert.equal(listed[0].initiatingActorType, 'human');
    assert.equal(listed[0].initiatingActorLabel, 'alice.smith');
    assert.equal(listed[0].initiatedAt, '2026-12-20T09:15:00.000Z');
    assert.equal(listed[0].sourceActionRef, 'lease.schedule.post');
    assert.equal(listed[0].sourceRecordRef, 'entry.lease:schedule:101');
    assert.equal(listed[0].sourceAuditRef, 'lease_audit:501');
    assert.equal(listed[0].sourceEventRef, 'entry.lease:outbox:1');
    assert.equal(listed[0].dispatcherActorId, String(dispatcherUser.id));
    assert.equal(listed[0].provenanceVerified, 1);

    // Verify Books audit event recorded Alice as actor and Bob separately as dispatcherActorId
    assert.equal(auditEvents.length, 1);
    assert.equal(auditEvents[0].actor.id, 'user-alice');
    assert.equal(auditEvents[0].details.initiatingActorId, 'user-alice');
    assert.equal(auditEvents[0].details.dispatcherActorId, String(dispatcherUser.id));
    assert.equal(auditEvents[0].details.provenanceVerified, true);

    // 2. Forged/unsigned provenance from browser or untrusted caller is rejected with 403
    const forgedResp = await fetch(`${baseUrl}/api/v1/ledger-events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'idem-lease-forged-1',
        'X-Entity-Id': 'default',
        'X-Ledger-Id': String(ledgerId),
        'X-Module-Guid': 'mod-lease-1',
        'X-Entry-Module-Auth': signModuleDispatchHeader({
          moduleKey: 'entry.lease',
          moduleGuid: 'mod-lease-1',
          idempotencyKey: 'idem-lease-forged-1',
        }),
      },
      body: JSON.stringify({
        eventType: 'LEASE_RENT_BILLED',
        sourceSystem: 'entry.lease',
        sourceModuleGuid: 'mod-lease-1',
        entityId: 'default',
        ledgerId,
        effectiveDate: '2026-12-20',
        payload: { amountCents: 125000 },
        provenance: aliceProvenance,
      }),
    });
    assert.equal(forgedResp.status, 403);
    const forgedBody = await forgedResp.json();
    assert.equal(forgedBody.code, 'UNTRUSTED_PROVENANCE_ENVELOPE');

    // 3. Replaying same Idempotency-Key with altered provenance fails closed with 409
    const alteredProv = {
      ...aliceProvenance,
      initiatingActorId: 'user-mallory',
      sourceEventRef: 'entry.lease:outbox:1',
    };
    const replayConflictResp = await fetch(`${baseUrl}/api/v1/ledger-events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'idem-lease-1102-1',
        'X-Entity-Id': 'default',
        'X-Ledger-Id': String(ledgerId),
        'X-Module-Guid': 'mod-lease-1',
        'X-Entry-Module-Auth': signModuleDispatchHeader({
          moduleKey: 'entry.lease',
          moduleGuid: 'mod-lease-1',
          idempotencyKey: 'idem-lease-1102-1',
        }),
        'X-Entry-Provenance-Auth': signModuleProvenanceHeader({
          moduleKey: 'entry.lease',
          moduleGuid: 'mod-lease-1',
          idempotencyKey: 'idem-lease-1102-1',
          provenance: alteredProv,
        }),
      },
      body: JSON.stringify({
        eventType: 'LEASE_RENT_BILLED',
        sourceSystem: 'entry.lease',
        sourceModuleGuid: 'mod-lease-1',
        entityId: 'default',
        ledgerId,
        effectiveDate: '2026-12-20',
        externalRef: 'LEASE-101',
        description: 'Monthly lease rent',
        payload: { amountCents: 125000 },
        provenance: alteredProv,
      }),
    });
    assert.equal(replayConflictResp.status, 409);

    // 4. Retrying with identical signed provenance under a third dispatcher preserves Alice
    currentRequestUser = { id: 'dispatcher-charlie', username: 'charlie.retry', role: 'operator', principalType: 'human' };
    const exactProv = { ...aliceProvenance, sourceEventRef: 'entry.lease:outbox:1' };
    const retryResp = await fetch(`${baseUrl}/api/v1/ledger-events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'idem-lease-1102-1',
        'X-Entity-Id': 'default',
        'X-Ledger-Id': String(ledgerId),
        'X-Module-Guid': 'mod-lease-1',
        'X-Entry-Module-Auth': signModuleDispatchHeader({
          moduleKey: 'entry.lease',
          moduleGuid: 'mod-lease-1',
          idempotencyKey: 'idem-lease-1102-1',
        }),
        'X-Entry-Provenance-Auth': signModuleProvenanceHeader({
          moduleKey: 'entry.lease',
          moduleGuid: 'mod-lease-1',
          idempotencyKey: 'idem-lease-1102-1',
          provenance: exactProv,
        }),
      },
      body: JSON.stringify({
        eventType: 'LEASE_RENT_BILLED',
        sourceSystem: 'entry.lease',
        sourceModuleGuid: 'mod-lease-1',
        entityId: 'default',
        ledgerId,
        effectiveDate: '2026-12-20',
        externalRef: 'LEASE-101',
        description: 'Monthly lease rent',
        payload: { amountCents: 125000 },
        provenance: exactProv,
      }),
    });
    assert.equal(retryResp.status, 200);
    const retryBody = await retryResp.json();
    assert.equal(retryBody.idempotentReplay, true);
    assert.equal(retryBody.provenance.initiatingActorId, 'user-alice');
    assert.equal(retryBody.provenance.dispatcherActorId, String(dispatcherUser.id));
    assert.equal(retryBody.provenance.verified, true);
  } finally {
    server.close();
  }
});
