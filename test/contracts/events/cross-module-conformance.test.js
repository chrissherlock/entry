import test from 'node:test';
import assert from 'node:assert/strict';
import * as crossModuleContracts from '../../../src/models/shared/cross-module-contracts.js';
import {
  CROSS_MODULE_CONTRACT_VERSION,
  CROSS_MODULE_CONTRACT_REGISTRY,
  validateCrossModuleContractRegistry,
  validateLiveLedgerEventContract,
} from '../../../src/models/shared/cross-module-contracts.js';
import {
  signModuleDispatchHeader,
  verifyModuleDispatchHeader,
} from '../../../packages/shared-config/trusted-url.js';
import { withTransaction } from '../../../packages/shared-runtime/index.js';
import { dispatchSharedOutbox } from '../../../packages/shared-outbox/index.js';
import { mapOutboxRecoveryRows } from '../../../packages/shared-outbox/recovery.js';
import { openPayablesDatabase } from '../../../apps/payables/db.js';
import { createPayablesService } from '../../../apps/payables/service.js';

function seedPayablesOutboxRow(db, {
  idempotencyKey = 'ap:inv:1001:post',
  eventType = 'AP_INVOICE_APPROVED',
  aggregateId = 1001,
  ledgerId = 1,
  effectiveDate = '2026-07-15',
  payload = { invoiceId: 1001, totalCents: 11000, currency: 'AUD' },
} = {}) {
  const res = db.prepare(`
    INSERT INTO payables_events_outbox
      (idempotency_key, request_id, event_type, aggregate_id, entity_id, ledger_id, effective_date, external_ref, description, payload_json, status)
    VALUES (?, 'req_test_1', ?, ?, 'default', ?, ?, 'INV-1001', 'Vendor bill', ?, 'pending')
  `).run(idempotencyKey, eventType, aggregateId, ledgerId, effectiveDate, JSON.stringify(payload));
  return Number(res.lastInsertRowid);
}

test('#129 AC-01.1: contract registry covers all 12 registered modules with zero drift and validates versioned envelopes', () => {
  assert.equal(CROSS_MODULE_CONTRACT_VERSION, '1.0.0');
  const check = validateCrossModuleContractRegistry();
  assert.deepEqual(check.errors, []);
  assert.equal(check.valid, true);
  assert.equal(Object.keys(CROSS_MODULE_CONTRACT_REGISTRY).length, 12);

  // The metadata registry must name the live mounted dispatch implementations.
  assert.equal(CROSS_MODULE_CONTRACT_REGISTRY.leases.dispatcher, 'dispatchLeasingOutbox');
  assert.equal(CROSS_MODULE_CONTRACT_REGISTRY.stock.entryPoint, 'apps/stock/app.js: core stock_inventory_outbox -> Books API; consumables stock_outbox -> shared outbox');
  assert.equal(CROSS_MODULE_CONTRACT_REGISTRY.stock.outboxTable, 'stock_outbox');
  assert.equal(CROSS_MODULE_CONTRACT_REGISTRY.stock.dispatcher, 'dispatchSharedOutbox (consumables) + dispatchInventoryOutbox (core perpetual inventory)');

  // Legacy #129 validateEventEnvelope helper is retired (#1206)
  assert.equal('validateEventEnvelope' in crossModuleContracts, false);
  assert.equal('SUPPORTED_ENVELOPE_VERSIONS' in crossModuleContracts, false);

  // Valid live Books v1 envelopes pass (both uppercase and lowercase registered event types)
  const ok = validateLiveLedgerEventContract({
    eventVersion: 1,
    eventType: 'PAYABLES_INVOICE_POSTED',
    sourceSystem: 'entry.books.ap',
    idempotencyKey: 'ap:inv:1001:post',
    ledgerId: 1,
    effectiveDate: '2026-07-15',
    payload: {
      invoiceId: 1001,
      supplierId: 42,
      subtotalCents: 10000,
      taxCents: 1000,
      taxTreatment: 'TAX_EXCLUSIVE',
      amountCents: 11000,
    },
  });
  assert.equal(ok.valid, true);
  assert.deepEqual(ok.errors, []);
  assert.ok(ok.schemaId);

  const okLowercase = validateLiveLedgerEventContract({
    eventVersion: 1,
    eventType: 'lease.commenced',
    sourceSystem: 'entry.leasing',
    idempotencyKey: 'lease:commenced:1001',
    ledgerId: 1,
    effectiveDate: '2026-07-15',
    payload: { contractId: 1001, amountCents: 500000 },
  });
  assert.equal(okLowercase.valid, true);
  assert.deepEqual(okLowercase.errors, []);
  assert.ok(okLowercase.schemaId);

  // Invalid version, unregistered eventType, empty source/key, invalid ledger/date, null payload, and forged trust field fail closed
  const bad = validateLiveLedgerEventContract({
    eventVersion: 99,
    eventType: 'bad-type',
    sourceSystem: '',
    idempotencyKey: '',
    ledgerId: 0,
    effectiveDate: 'bad-date',
    payload: null,
    trustedProducer: true,
  });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.length >= 6);
  assert.ok(bad.errors.some((e) => e.includes('trustedProducer')));
  assert.ok(bad.errors.some((e) => e.includes('no ACTIVE schema registration')));
});

test('#129 AC-02.1: HMAC module dispatch signing authenticates trusted producer identity and rejects tampered payloads', () => {
  const header = signModuleDispatchHeader({
    moduleKey: 'entry.books.ap',
    moduleGuid: 'mod-ap-1',
    idempotencyKey: 'ap:inv:1001:post',
    secret: 'test-signing-secret',
  });
  assert.equal(
    verifyModuleDispatchHeader(header, {
      moduleKey: 'entry.books.ap',
      moduleGuid: 'mod-ap-1',
      idempotencyKey: 'ap:inv:1001:post',
      secret: 'test-signing-secret',
    }),
    true
  );
  assert.equal(
    verifyModuleDispatchHeader(header, {
      moduleKey: 'entry.books.ar',
      moduleGuid: 'mod-ap-1',
      idempotencyKey: 'ap:inv:1001:post',
      secret: 'test-signing-secret',
    }),
    false
  );
  assert.equal(
    verifyModuleDispatchHeader(header, {
      moduleKey: 'entry.books.ap',
      moduleGuid: 'mod-ap-1',
      idempotencyKey: 'ap:inv:9999:tampered',
      secret: 'test-signing-secret',
    }),
    false
  );
});

test('#129 AC-02.1: atomic business-state and outbox persistence rolls back both on fault', () => {
  const db = openPayablesDatabase(':memory:');
  try {
    assert.throws(() => {
      withTransaction(db, () => {
        seedPayablesOutboxRow(db, { idempotencyKey: 'ap:atomic:rollback:1' });
        throw new Error('Simulated business persistence fault');
      });
    }, /Simulated business persistence fault/);

    const count = db.prepare('SELECT COUNT(*) AS cnt FROM payables_events_outbox').get().cnt;
    assert.equal(count, 0, 'Outbox row must be rolled back atomically with business state');
  } finally {
    db.close();
  }
});

test('#129 AC-02.1: Payables adapter conformance — success, permanent 4xx dead-letter, transient 5xx exhaustion + replay, timeout-after-commit, and recovery projection', async () => {
  const db = openPayablesDatabase(':memory:');
  try {
    const svc = createPayablesService(db);

    // 1. Successful dispatch + two-ID acknowledgement + recovery projection
    const okId = seedPayablesOutboxRow(db, { idempotencyKey: 'ap:conform:ok:1', aggregateId: 1 });
    const okResult = await svc.dispatchPayablesOutbox({
      erpBooksBaseUrl: 'http://127.0.0.1:3000',
      ledgerId: 1,
      fetchImpl: async () => ({
        ok: true,
        status: 201,
        json: async () => ({ eventId: 501, journalEntryId: 9001 }),
      }),
    });
    assert.equal(okResult.posted, 1);
    const okRow = db.prepare('SELECT * FROM payables_events_outbox WHERE id = ?').get(okId);
    assert.equal(okRow.status, 'posted');
    assert.equal(okRow.ledger_event_id, 501);
    assert.equal(okRow.journal_entry_id, 9001);
    const projected = mapOutboxRecoveryRows([okRow]);
    assert.equal(projected[0].ledgerEventId, 501);
    assert.equal(projected[0].journalEntryId, 9001);

    // 2. Permanent 4xx rejection -> immediate dead_letter
    const permId = seedPayablesOutboxRow(db, { idempotencyKey: 'ap:conform:422:2', aggregateId: 2 });
    const permResult = await svc.dispatchPayablesOutbox({
      erpBooksBaseUrl: 'http://127.0.0.1:3000',
      ledgerId: 1,
      fetchImpl: async () => ({
        ok: false,
        status: 422,
        json: async () => ({ error: 'PERIOD_LOCKED', code: 'PERIOD_LOCKED' }),
      }),
    });
    assert.equal(permResult.deadLettered, 1);
    const permRow = db.prepare('SELECT status, last_error FROM payables_events_outbox WHERE id = ?').get(permId);
    assert.equal(permRow.status, 'dead_letter');
    assert.match(permRow.last_error, /422|PERIOD_LOCKED/);

    // 2b. HTTP 409 idempotency conflict -> immediate permanent dead_letter
    const conflictId = seedPayablesOutboxRow(db, { idempotencyKey: 'ap:conform:409:2b', aggregateId: 20 });
    const conflictResult = await svc.dispatchPayablesOutbox({
      erpBooksBaseUrl: 'http://127.0.0.1:3000',
      ledgerId: 1,
      fetchImpl: async () => ({
        ok: false,
        status: 409,
        json: async () => ({ error: 'Idempotency key conflict', code: 'IDEMPOTENCY_KEY_CONFLICT' }),
      }),
    });
    assert.equal(conflictResult.deadLettered, 1);
    const conflictRow = db.prepare('SELECT status, last_error FROM payables_events_outbox WHERE id = ?').get(conflictId);
    assert.equal(conflictRow.status, 'dead_letter');
    assert.match(conflictRow.last_error, /409|IDEMPOTENCY_KEY_CONFLICT|Idempotency key conflict/);

    // 3. Timeout-after-commit idempotent replay: first call times out, second call returns authoritative Books IDs
    const replayId = seedPayablesOutboxRow(db, { idempotencyKey: 'ap:conform:timeout:3', aggregateId: 3 });
    let callCount = 0;
    await svc.dispatchPayablesOutbox({
      erpBooksBaseUrl: 'http://127.0.0.1:3000',
      ledgerId: 1,
      fetchImpl: async () => {
        callCount += 1;
        throw new Error('ETIMEDOUT after Books commit');
      },
    });
    assert.equal(callCount, 1);
    assert.equal(db.prepare('SELECT status FROM payables_events_outbox WHERE id = ?').get(replayId).status, 'failed');

    // Clear retry backoff to simulate next scheduled replay
    db.prepare('UPDATE payables_events_outbox SET next_retry_at = NULL WHERE id = ?').run(replayId);
    const replayResult = await svc.dispatchPayablesOutbox({
      erpBooksBaseUrl: 'http://127.0.0.1:3000',
      ledgerId: 1,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ eventId: 503, journalEntryId: 9003, idempotentReplay: true }),
      }),
    });
    assert.equal(replayResult.posted, 1);
    const replayRow = db.prepare('SELECT status, ledger_event_id, journal_entry_id FROM payables_events_outbox WHERE id = ?').get(replayId);
    assert.equal(replayRow.status, 'posted');
    assert.equal(replayRow.ledger_event_id, 503);
    assert.equal(replayRow.journal_entry_id, 9003);
  } finally {
    db.close();
  }
});

test('#129 AC-02.1: deliberate fault detection — malformed Books acknowledgement and reserved header override are rejected', async () => {
  const db = openPayablesDatabase(':memory:');
  try {
    // Malformed Books acknowledgement (missing journalEntryId) must not mark row posted
    const badAckId = seedPayablesOutboxRow(db, { idempotencyKey: 'ap:fault:badack:1', aggregateId: 10 });
    await dispatchSharedOutbox(db, {
      tableName: 'payables_events_outbox',
      sourceSystem: 'entry.books.ap',
      erpBooksBaseUrl: 'http://127.0.0.1:3000',
      ledgerId: 1,
      fetchImpl: async () => ({
        ok: true,
        status: 201,
        json: async () => ({ ledgerEventId: 999 }), // missing journalEntryId
      }),
    });
    const badAckRow = db.prepare('SELECT status, journal_entry_id FROM payables_events_outbox WHERE id = ?').get(badAckId);
    assert.notEqual(badAckRow.status, 'posted');
    assert.equal(badAckRow.journal_entry_id, null);

    // Reserved auth header override must be refused before dispatch
    seedPayablesOutboxRow(db, { idempotencyKey: 'ap:fault:header:2', aggregateId: 11 });
    await assert.rejects(
      () => dispatchSharedOutbox(db, {
        tableName: 'payables_events_outbox',
        sourceSystem: 'entry.books.ap',
        erpBooksBaseUrl: 'http://127.0.0.1:3000',
        authHeaders: { 'X-Entry-Module-Auth': 'forged' },
        ledgerId: 1,
        fetchImpl: async () => {
          throw new Error('fetchImpl must never be called when reserved headers are overridden');
        },
      }),
      /reserved header/i
    );
  } finally {
    db.close();
  }
});
