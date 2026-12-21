import test from 'node:test';
import assert from 'node:assert/strict';
import { openTreasuryDatabase } from '../../../../apps/treasury/db.js';
import { dispatchTreasuryProviderRemittanceOutbox } from '../../../../apps/treasury/provider-remittance-dispatcher.js';
import { verifyModuleDispatchHeader } from '../../../../packages/shared-config/trusted-url.js';
import { employeeVehicleEventSignatureKey } from '../../../../packages/shared-config/employee-vehicle-event-signature.js';

function createOutboxEvent(db) {
  const envelope = {
    eventType: 'PROVIDER_REMITTANCE_ACKNOWLEDGED',
    schemaVersion: 1,
    producerModule: 'entry.treasury',
    eventId: 'treasury-remittance-event-001',
    idempotencyKey: 'entry.treasury:payment-41:allocation-51:statement-61',
    payload: {
      paymentId: 41, allocationId: 51, booksLedgerEventId: 941, journalEntryId: 951,
      agreementId: 'agreement-001', profileId: 17, deedId: 27,
      component: 'FINANCIER_REPAYMENT', amountCents: 65000, currency: 'AUD',
      effectiveDate: '2026-12-20', sourceReference: 'BANK-SETTLEMENT-001',
      evidence: { statementImportId: 71, statementLineId: 72, treasuryTransactionId: 73 },
    },
  };
  db.prepare(`
    INSERT INTO treasury_provider_remittance_outbox
      (idempotency_key, event_type, aggregate_id, entity_id, ledger_id, effective_date, payload_json, status, created_at)
    VALUES (?, 'PROVIDER_REMITTANCE_ACKNOWLEDGED', 41, 'entity-1', 3, '2026-12-20', ?, 'pending', '2026-12-20T00:00:00.000Z')
  `).run(envelope.idempotencyKey, JSON.stringify(envelope));
  return envelope;
}

test('Treasury remittance dispatcher signs scoped delivery and requires exact Leasing event acknowledgement', async () => {
  const db = openTreasuryDatabase(':memory:');
  try {
    const envelope = createOutboxEvent(db);
    let request;
    const result = await dispatchTreasuryProviderRemittanceOutbox(db, {
      leasingBaseUrl: 'http://127.0.0.1:3000', entityId: 'entity-1', ledgerId: 3,
      now: Date.parse('2026-12-21T00:00:00.000Z'),
      fetchImpl: async (url, options) => {
        request = { url, options };
        const signatureKey = employeeVehicleEventSignatureKey(envelope, { entityId: 'entity-1', ledgerId: 3 });
        assert.equal(options.headers['idempotency-key'], envelope.idempotencyKey);
        assert.equal(options.headers['x-entity-id'], 'entity-1');
        assert.equal(options.headers['x-ledger-id'], '3');
        assert.equal(verifyModuleDispatchHeader(options.headers['x-entry-module-auth'], {
          moduleKey: 'entry.treasury', moduleGuid: '', idempotencyKey: signatureKey,
        }), true);
        assert.deepEqual(JSON.parse(options.body), envelope);
        return { ok: true, status: 201, text: async () => JSON.stringify({ replayed: false, event: { event_id: envelope.eventId } }) };
      },
    });
    assert.equal(request.url, 'http://127.0.0.1:3000/leasing/api/v1/employee-vehicle/provider-remittance-events');
    assert.equal(result.delivered, 1);
    const row = db.prepare('SELECT * FROM treasury_provider_remittance_outbox').get();
    assert.equal(row.status, 'delivered');
    assert.equal(row.attempts, 1);
    assert.equal(row.leasing_inbox_event_id, envelope.eventId);
    assert.ok(row.delivered_at);
    assert.equal(row.claim_token, null);
  } finally {
    db.close();
  }
});

test('Treasury timeout after Leasing commit replays the exact event and persists one delivery', async () => {
  const db = openTreasuryDatabase(':memory:');
  try {
    const envelope = createOutboxEvent(db);
    const now = Date.parse('2026-12-21T00:00:00.000Z');
    const received = new Set();
    let calls = 0;
    const fetchImpl = async (_url, options) => {
      calls++;
      const body = JSON.parse(options.body);
      received.add(body.eventId);
      if (calls === 1) throw new Error('connection lost after Leasing committed');
      assert.equal(body.idempotencyKey, envelope.idempotencyKey);
      assert.equal(options.headers['idempotency-key'], envelope.idempotencyKey);
      return { ok: true, status: 200, text: async () => JSON.stringify({ replayed: true, event: { event_id: body.eventId } }) };
    };
    const first = await dispatchTreasuryProviderRemittanceOutbox(db, {
      leasingBaseUrl: 'http://127.0.0.1:3000', entityId: 'entity-1', ledgerId: 3, now, fetchImpl,
    });
    assert.equal(first.failed, 1);
    assert.equal(db.prepare('SELECT status FROM treasury_provider_remittance_outbox').get().status, 'failed');
    const second = await dispatchTreasuryProviderRemittanceOutbox(db, {
      leasingBaseUrl: 'http://127.0.0.1:3000', entityId: 'entity-1', ledgerId: 3, now: now + 31000, fetchImpl,
    });
    assert.equal(second.delivered, 1);
    assert.equal(calls, 2);
    assert.equal(received.size, 1);
    const row = db.prepare('SELECT * FROM treasury_provider_remittance_outbox').get();
    assert.equal(row.status, 'delivered');
    assert.equal(row.attempts, 2);
  } finally {
    db.close();
  }
});

test('Treasury remittance dispatcher does not steal live leases and dead-letters permanent rejection', async () => {
  const db = openTreasuryDatabase(':memory:');
  try {
    createOutboxEvent(db);
    const now = Date.parse('2026-12-21T00:00:00.000Z');
    db.prepare("UPDATE treasury_provider_remittance_outbox SET claim_token = 'live-worker', claim_expires_at = ?")
      .run(new Date(now + 60000).toISOString());
    const blocked = await dispatchTreasuryProviderRemittanceOutbox(db, {
      leasingBaseUrl: 'http://127.0.0.1:3000', entityId: 'entity-1', ledgerId: 3, now,
      fetchImpl: async () => { throw new Error('must not dispatch a live lease'); },
    });
    assert.equal(blocked.claimed, 0);
    db.prepare("UPDATE treasury_provider_remittance_outbox SET claim_expires_at = ?")
      .run(new Date(now - 1000).toISOString());
    const rejected = await dispatchTreasuryProviderRemittanceOutbox(db, {
      leasingBaseUrl: 'http://127.0.0.1:3000', entityId: 'entity-1', ledgerId: 3, now,
      fetchImpl: async () => ({ ok: false, status: 422, text: async () => JSON.stringify({ error: 'Invalid remittance event.' }) }),
    });
    assert.equal(rejected.deadLetter, 1);
    const row = db.prepare('SELECT * FROM treasury_provider_remittance_outbox').get();
    assert.equal(row.status, 'dead_letter');
    assert.match(row.last_error, /Invalid remittance event/);
    assert.equal(row.claim_token, null);
  } finally {
    db.close();
  }
});
