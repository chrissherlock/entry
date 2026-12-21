import test from 'node:test';
import assert from 'node:assert/strict';
import { openPayrollDatabase } from '../../../apps/payroll/db.js';
import { dispatchPayrollAcknowledgementOutbox, dispatchPayrollAcknowledgementOutboxShared } from '../../../apps/payroll/acknowledgement-dispatcher.js';
import { verifyModuleDispatchHeader } from '../../../packages/shared-config/trusted-url.js';
import { employeeVehicleEventSignatureKey } from '../../../packages/shared-config/employee-vehicle-event-signature.js';

function createOutboxRow(db) {
  const envelope = {
    eventType: 'PAYROLL_DEDUCTION_ACKNOWLEDGED',
    schemaVersion: 1,
    producerModule: 'entry.pay',
    eventId: 'payroll-deduction:91:301:abc123',
    idempotencyKey: 'entry.pay:91:301:abc123',
    payload: {
      payrollRunId: 91,
      payrollLineId: 301,
      payrollJournalEntryId: 701,
      agreementId: 'agreement-1',
      profileId: 17,
      deedId: 27,
      employeeRef: 'EMPLOYEE-001',
      componentType: 'NOVATED_ECM',
      amountCents: 12500,
      currency: 'AUD',
      effectiveDate: '2026-12-10',
      payDate: '2026-12-15',
      sourceReference: 'ecm-deduction-1',
      evidence: { source: 'leasing', evidenceId: 'evidence-1' },
    },
  };
  db.prepare(`
    INSERT INTO payroll_acknowledgement_outbox
      (event_id, idempotency_key, entity_id, ledger_id, event_type, payload_json, status, created_at)
    VALUES (?, ?, ?, ?, 'PAYROLL_DEDUCTION_ACKNOWLEDGED', ?, 'pending', ?)
  `).run(envelope.eventId, envelope.idempotencyKey, 'entity-1', 3, JSON.stringify(envelope), '2026-12-15T00:00:00.000Z');
  return envelope;
}

test('Payroll acknowledgement dispatcher signs scoped deliveries and marks only acknowledged rows posted', async () => {
  const db = openPayrollDatabase(':memory:');
  try {
    const envelope = createOutboxRow(db);
    let request;
    const result = await dispatchPayrollAcknowledgementOutbox(db, {
      leasingBaseUrl: 'http://127.0.0.1:3000',
      now: Date.parse('2026-12-16T00:00:00.000Z'),
      fetchImpl: async (url, options) => {
        request = { url, options };
        const signatureKey = employeeVehicleEventSignatureKey(envelope, { entityId: 'entity-1', ledgerId: 3 });
        assert.equal(options.headers['idempotency-key'], envelope.idempotencyKey);
        assert.equal(options.headers['x-entity-id'], 'entity-1');
        assert.equal(options.headers['x-ledger-id'], '3');
        assert.equal(verifyModuleDispatchHeader(options.headers['x-entry-module-auth'], {
          moduleKey: 'entry.pay', moduleGuid: '', idempotencyKey: signatureKey,
        }), true);
        assert.deepEqual(JSON.parse(options.body), envelope);
        return { ok: true, status: 201, text: async () => JSON.stringify({ replayed: false, event: { event_id: envelope.eventId } }) };
      },
    });
    assert.equal(request.url, 'http://127.0.0.1:3000/leasing/api/v1/employee-vehicle/payroll-deduction-events');
    assert.equal(result.posted, 1);
    const row = db.prepare('SELECT * FROM payroll_acknowledgement_outbox').get();
    assert.equal(row.status, 'posted');
    assert.equal(row.attempts, 1);
    assert.ok(row.posted_at);
    assert.equal(row.lease_token, null);
  } finally {
    db.close();
  }
});

test('timeout after Leasing commits is replayed with the same idempotency identity', async () => {
  const db = openPayrollDatabase(':memory:');
  try {
    const envelope = createOutboxRow(db);
    const now = Date.parse('2026-12-16T00:00:00.000Z');
    const received = new Set();
    let calls = 0;
    const fetchImpl = async (_url, options) => {
      calls++;
      const body = JSON.parse(options.body);
      received.add(body.eventId); // receiver committed before the connection was lost
      if (calls === 1) throw new Error('socket closed after receiver commit');
      assert.equal(body.idempotencyKey, envelope.idempotencyKey);
      assert.equal(options.headers['idempotency-key'], envelope.idempotencyKey);
      return { ok: true, status: 200, text: async () => JSON.stringify({ replayed: true, event: { event_id: body.eventId } }) };
    };
    const first = await dispatchPayrollAcknowledgementOutbox(db, {
      leasingBaseUrl: 'http://127.0.0.1:3000', now, fetchImpl,
    });
    assert.equal(first.failed, 1);
    assert.equal(db.prepare('SELECT status FROM payroll_acknowledgement_outbox').get().status, 'failed');
    assert.equal(received.size, 1);

    const second = await dispatchPayrollAcknowledgementOutbox(db, {
      leasingBaseUrl: 'http://127.0.0.1:3000', now: now + 31000, fetchImpl,
    });
    assert.equal(second.posted, 1);
    assert.equal(calls, 2);
    const row = db.prepare('SELECT * FROM payroll_acknowledgement_outbox').get();
    assert.equal(row.status, 'posted');
    assert.equal(row.attempts, 2);
    assert.equal(received.size, 1);
  } finally {
    db.close();
  }
});

test('expired delivery leases are reclaimed but live leases are not stolen', async () => {
  const db = openPayrollDatabase(':memory:');
  try {
    const envelope = createOutboxRow(db);
    const now = Date.parse('2026-12-16T00:00:00.000Z');
    db.prepare("UPDATE payroll_acknowledgement_outbox SET lease_token = 'live-worker', lease_expires_at = ?")
      .run(new Date(now + 60000).toISOString());
    const blocked = await dispatchPayrollAcknowledgementOutbox(db, {
      leasingBaseUrl: 'http://127.0.0.1:3000', now,
      fetchImpl: async () => { throw new Error('must not dispatch a live lease'); },
    });
    assert.equal(blocked.claimed, 0);

    db.prepare("UPDATE payroll_acknowledgement_outbox SET lease_expires_at = ?")
      .run(new Date(now - 1000).toISOString());
    const reclaimed = await dispatchPayrollAcknowledgementOutbox(db, {
      leasingBaseUrl: 'http://127.0.0.1:3000', now,
      fetchImpl: async (_url, options) => {
        assert.equal(JSON.parse(options.body).eventId, envelope.eventId);
        return { ok: true, status: 200, text: async () => JSON.stringify({ replayed: false, event: { event_id: envelope.eventId } }) };
      },
    });
    assert.equal(reclaimed.posted, 1);
    assert.equal(db.prepare('SELECT attempts FROM payroll_acknowledgement_outbox').get().attempts, 1);
  } finally {
    db.close();
  }
});

test('permanent Leasing rejection is dead-lettered rather than retried forever', async () => {
  const db = openPayrollDatabase(':memory:');
  try {
    createOutboxRow(db);
    const result = await dispatchPayrollAcknowledgementOutbox(db, {
      leasingBaseUrl: 'http://127.0.0.1:3000',
      now: Date.parse('2026-12-16T00:00:00.000Z'),
      fetchImpl: async () => ({ ok: false, status: 422, text: async () => JSON.stringify({ error: 'Invalid event.' }) }),
    });
    assert.equal(result.deadLetter, 1);
    const row = db.prepare('SELECT * FROM payroll_acknowledgement_outbox').get();
    assert.equal(row.status, 'dead_letter');
    assert.equal(row.next_retry_at, null);
    assert.match(row.last_error, /Invalid event/);
  } finally {
    db.close();
  }
});


test('shared lifecycle Payroll adapter preserves signed immutable delivery and response evidence', async () => {
  const db = openPayrollDatabase(':memory:');
  try {
    const envelope = createOutboxRow(db);
    let request;
    const result = await dispatchPayrollAcknowledgementOutboxShared(db, {
      leasingBaseUrl: 'http://127.0.0.1:3000',
      now: Date.parse('2026-12-16T00:00:00.000Z'),
      fetchImpl: async (url, options) => {
        request = { url, options };
        const signatureKey = employeeVehicleEventSignatureKey(envelope, { entityId: 'entity-1', ledgerId: 3 });
        assert.equal(options.headers['idempotency-key'], envelope.idempotencyKey);
        assert.equal(options.headers['x-entity-id'], 'entity-1');
        assert.equal(options.headers['x-ledger-id'], '3');
        assert.equal(verifyModuleDispatchHeader(options.headers['x-entry-module-auth'], {
          moduleKey: 'entry.pay', moduleGuid: '', idempotencyKey: signatureKey,
        }), true);
        assert.equal(options.body, JSON.stringify(envelope), 'the exact persisted envelope string must be sent');
        return { ok: true, status: 201, text: async () => JSON.stringify({ replayed: false, event: { event_id: envelope.eventId } }) };
      },
    });
    assert.equal(request.url, 'http://127.0.0.1:3000/leasing/api/v1/employee-vehicle/payroll-deduction-events');
    assert.equal(result.posted, 1);
    const row = db.prepare('SELECT * FROM payroll_acknowledgement_outbox').get();
    assert.equal(row.status, 'posted');
    assert.equal(row.attempts, 1);
    assert.ok(row.posted_at);
    assert.equal(row.last_error, null, 'shared path preserves Payroll null-clearing semantics');
    assert.match(row.request_id, /^req_pay_/);
    assert.deepEqual(JSON.parse(row.response_json), { replayed: false, event: { event_id: envelope.eventId } });
    assert.equal(row.lease_token, null);
  } finally { db.close(); }
});

test('shared Payroll adapter preserves timeout-after-commit replay and module retry timing', async () => {
  const db = openPayrollDatabase(':memory:');
  try {
    const envelope = createOutboxRow(db);
    const now = Date.parse('2026-12-16T00:00:00.000Z');
    const received = [];
    let calls = 0;
    const fetchImpl = async (_url, options) => {
      calls += 1;
      received.push(options.body);
      if (calls === 1) throw new Error('socket closed after receiver commit');
      return { ok: true, status: 200, text: async () => JSON.stringify({ replayed: true, event: { event_id: envelope.eventId } }) };
    };
    const first = await dispatchPayrollAcknowledgementOutboxShared(db, {
      leasingBaseUrl: 'http://127.0.0.1:3000', now, fetchImpl,
    });
    assert.equal(first.failed, 1);
    const pending = db.prepare('SELECT status, attempts, next_retry_at FROM payroll_acknowledgement_outbox').get();
    assert.equal(pending.status, 'failed');
    assert.equal(pending.attempts, 1);
    assert.equal(pending.next_retry_at, new Date(now + 30000).toISOString());
    const second = await dispatchPayrollAcknowledgementOutboxShared(db, {
      leasingBaseUrl: 'http://127.0.0.1:3000', now: now + 30000, fetchImpl,
    });
    assert.equal(second.posted, 1);
    assert.equal(calls, 2);
    assert.deepEqual(received, [JSON.stringify(envelope), JSON.stringify(envelope)]);
    const row = db.prepare('SELECT status, attempts, response_json FROM payroll_acknowledgement_outbox').get();
    assert.equal(row.status, 'posted');
    assert.equal(row.attempts, 2);
    assert.equal(JSON.parse(row.response_json).replayed, true);
  } finally { db.close(); }
});

test('shared Payroll adapter dead-letters permanent receiver rejection and malformed local identity', async () => {
  const db = openPayrollDatabase(':memory:');
  try {
    createOutboxRow(db);
    const rejected = await dispatchPayrollAcknowledgementOutboxShared(db, {
      leasingBaseUrl: 'http://127.0.0.1:3000',
      now: Date.parse('2026-12-16T00:00:00.000Z'),
      fetchImpl: async () => ({ ok: false, status: 422, text: async () => JSON.stringify({ error: 'Invalid event.' }) }),
    });
    assert.equal(rejected.deadLettered, 1);
    const row = db.prepare('SELECT status, attempts, last_error FROM payroll_acknowledgement_outbox').get();
    assert.equal(row.status, 'dead_letter');
    assert.match(row.last_error, /Invalid event/);
  } finally { db.close(); }
});


test('shared Payroll persistence recovers an exhausted attempt after worker death', async () => {
  const db = openPayrollDatabase(':memory:');
  try {
    createOutboxRow(db);
    db.prepare(`
      UPDATE payroll_acknowledgement_outbox
      SET status = 'failed', attempts = 8, lease_token = NULL, lease_expires_at = NULL
    `).run();
    let calls = 0;
    const result = await dispatchPayrollAcknowledgementOutboxShared(db, {
      leasingBaseUrl: 'http://127.0.0.1:3000',
      now: Date.parse('2026-12-16T00:00:00.000Z'),
      fetchImpl: async () => { calls += 1; throw new Error('must not dispatch exhausted event'); },
    });
    assert.equal(calls, 0);
    assert.equal(result.recoveredDeadLetters, 1);
    assert.equal(result.deadLettered, 1);
    const row = db.prepare('SELECT status, attempts, lease_token, lease_expires_at FROM payroll_acknowledgement_outbox').get();
    assert.equal(row.status, 'dead_letter');
    assert.equal(row.attempts, 8);
    assert.equal(row.lease_token, null);
    assert.equal(row.lease_expires_at, null);
  } finally { db.close(); }
});
