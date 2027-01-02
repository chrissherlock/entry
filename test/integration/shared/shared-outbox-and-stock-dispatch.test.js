import test from 'node:test';
import assert from 'node:assert/strict';
import { openStockDatabase } from '../../../apps/stock/db.js';
import { openReceivablesDatabase } from '../../../apps/receivables/db.js';
import { createConsumablesService } from '../../../apps/stock/consumables.js';
import { createBooksOutboxAdapter, createSqliteOutboxPersistenceAdapter, dispatchSharedOutbox } from '../../../packages/shared-outbox/index.js';
import { createRequestTracing } from '../../../src/middleware/request-tracing.js';
import { openLeasingDatabase } from '../../../apps/leasing/db.js';
import { dispatchLeasingOutbox } from '../../../apps/leasing/outbox-dispatcher.js';
import { dispatchStockInventoryOutbox, STOCK_INVENTORY_SUPPORTED_EVENT_TYPES } from '../../../apps/stock/outbox-dispatcher.js';

function waitForOutboxSignal(signal, { label, timeoutMs = 5000, diagnostics }) {
  let timeout;
  return Promise.race([
    signal,
    new Promise((_, reject) => {
      timeout = setTimeout(() => {
        let detail = 'diagnostics unavailable';
        try { detail = JSON.stringify(diagnostics()); } catch (error) { detail = `diagnostics failed: ${error.message}`; }
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${label}. State: ${detail}`));
      }, timeoutMs);
    }),
  ]).finally(() => clearTimeout(timeout));
}

test('#80 & #94: Shared outbox dispatches Entry.Stock events, dead-letters malformed JSON & 4xx, and enforces maxAttempts', async () => {
  const stockDb = openStockDatabase(':memory:');
  try {
    const svc = createConsumablesService(stockDb);
    const item = svc.createConsumableItem({
      sku: 'TONER-BLK',
      name: 'Black Printer Toner',
      baseUnit: 'cartridge',
      packUnit: 'box',
      unitsPerPack: 4,
      reorderPointUnits: 2,
    });
    svc.recordPackPurchase({
      itemId: item.id,
      packs: 1,
      packCostCents: 20000,
      movementDate: '2026-07-10',
    });

    // Inject a malformed JSON row to verify safe JSON.parse -> dead_letter (#94)
    stockDb.prepare(`
      INSERT INTO stock_outbox (idempotency_key, event_type, aggregate_id, effective_date, payload_json)
      VALUES ('stk_bad_json', 'STOCK_CONSUMABLE_PURCHASED', 999, '2026-07-10', '{invalid_json')
    `).run();

    const capturedHeaders = [];
    const tracing = createRequestTracing();
    const fakeFetch = async (_url, opts) => {
      capturedHeaders.push(opts.headers);
      return {
        ok: true,
        status: 201,
        json: async () => ({ eventId: 420, journalEntryId: 42 }),
      };
    };

    const res = await dispatchSharedOutbox(stockDb, {
      tableName: 'stock_outbox',
      sourceSystem: 'entry.stock',
      requestPrefix: 'req_stk',
      erpBooksBaseUrl: 'http://127.0.0.1:3000',
      moduleGuid: '11111111-1111-4111-8111-111111111111',
      fetchImpl: fakeFetch,
      requestTracing: tracing,
      traceContext: { tenantSlug: 'tenant-test', databaseId: 'tenant:tenant-test', ledgerId: '1', actorId: 'worker-1', duty: 'service', module: 'entry.stock' },
    });
    assert.equal(res.processed, 2);
    assert.equal(res.posted, 1);
    assert.equal(res.results.find((item) => item.status === 'posted').eventId, 420);
    assert.equal(stockDb.prepare("SELECT ledger_event_id FROM stock_outbox WHERE idempotency_key = 'stk_bad_json'").get().ledger_event_id, null);
    assert.equal(stockDb.prepare("SELECT ledger_event_id FROM stock_outbox WHERE status = 'posted'").get().ledger_event_id, 420);
    assert.equal(res.deadLettered, 1);
    assert.equal(capturedHeaders[0]['X-Module-Guid'], '11111111-1111-4111-8111-111111111111');
    assert.ok(capturedHeaders[0]['X-Entry-Module-Auth'].startsWith('v1.'));
    assert.match(capturedHeaders[0]['X-Trace-Id'], /^[a-f0-9]{32}$/);
    const traceId = tracing.search()[0]?.traceId;
    const trace = tracing.getTrace(traceId);
    assert.equal(trace.context.tenantSlug, 'tenant-test');
    assert.equal(trace.context.databaseId, 'tenant:tenant-test');
    assert.equal(trace.context.module, 'entry.stock');
    assert.ok(trace.events.some((event) => event.event === 'background.operation.started'));
    const delivery = trace.events.find((event) => event.event === 'outbox.event.dispatch.completed' && event.outcome === 'posted');
    assert.ok(delivery);
    assert.equal(delivery.requestId, null, 'outbound delivery ID must not replace the trace envelope request ID');
    assert.equal(typeof delivery.deliveryRequestId, 'string');
    assert.ok(trace.events.some((event) => event.event === 'span.completed' && event.operation === 'outbox.delivery' && event.outcome === 'error'));
    assert.ok(trace.events.some((event) => event.event === 'outbox.event.dead_lettered' && event.code === 'MALFORMED_OUTBOX_PAYLOAD'));
  } finally {
    stockDb.close();
  }
});

test('shared outbox rejects malformed event-type eligibility before initializing persistence', async () => {
  const db = openStockDatabase(':memory:');
  try {
    let calls = 0;
    await assert.rejects(() => dispatchSharedOutbox(db, {
      tableName: 'stock_inventory_outbox',
      sourceSystem: 'entry.stock',
      erpBooksBaseUrl: 'http://books.local',
      eligibleEventTypes: 'STOCK_INVENTORY_PURCHASED',
      fetchImpl: async () => {
        calls += 1;
        return { ok: true, status: 201, json: async () => ({ eventId: 1, journalEntryId: 1 }) };
      },
    }), /eligibleEventTypes must be an array/i);
    assert.equal(calls, 0);
  } finally {
    db.close();
  }
});

test('shared outbox rejects empty, whitespace and non-string event-type eligibility entries before persistence or delivery', async (t) => {
  const invalidCases = [
    { label: 'empty string', eligibleEventTypes: [''] },
    { label: 'whitespace-only string', eligibleEventTypes: ['   '] },
    { label: 'number entry', eligibleEventTypes: ['STOCK_INVENTORY_PURCHASED', 42] },
    { label: 'null entry', eligibleEventTypes: [null] },
    { label: 'object entry', eligibleEventTypes: [{}] },
  ];

  for (const invalidCase of invalidCases) {
    await t.test(invalidCase.label, async () => {
      let initializeCalls = 0;
      let deliveryCalls = 0;
      const persistenceAdapter = {
        supportsEventTypeEligibility: true,
        initialize() {
          initializeCalls += 1;
          return new Set();
        },
        recoverExhausted() { throw new Error('must not recover before validating options'); },
        listCandidates() { throw new Error('must not list candidates before validating options'); },
        claim() { throw new Error('must not claim before validating options'); },
        updateClaimed() { throw new Error('must not update rows before validating options'); },
      };
      const deliveryAdapter = {
        name: 'eligibility-validation-test',
        async deliver() {
          deliveryCalls += 1;
          return { ok: true, status: 200, body: {} };
        },
        validateAcknowledgement() { return {}; },
      };

      const db = openStockDatabase(':memory:');
      try {
        await assert.rejects(
          () => dispatchSharedOutbox(db, {
            tableName: 'stock_inventory_outbox',
            sourceSystem: 'entry.stock',
            deliveryAdapter,
            persistenceAdapter,
            eligibleEventTypes: invalidCase.eligibleEventTypes,
          }),
          /eligibleEventTypes must contain only non-empty event-type strings/i
        );
        assert.equal(initializeCalls, 0, 'invalid entries must be rejected before persistence initialization');
        assert.equal(deliveryCalls, 0, 'invalid entries must be rejected before delivery');
      } finally {
        db.close();
      }
    });
  }
});

function createEligibilityTestOutbox(tableName, rows) {
  const db = openStockDatabase(':memory:');
  db.exec(`
    CREATE TABLE ${tableName} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL,
      event_type TEXT NOT NULL,
      aggregate_id INTEGER,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      next_retry_at TEXT,
      lease_token TEXT,
      lease_expires_at TEXT,
      last_error TEXT,
      payload_json TEXT NOT NULL
    )
  `);
  const insert = db.prepare(`
    INSERT INTO ${tableName} (
      idempotency_key, event_type, aggregate_id, payload_json,
      status, attempts, next_retry_at, lease_token, lease_expires_at, last_error
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const row of rows) {
    insert.run(
      row.idempotencyKey,
      row.eventType,
      row.aggregateId,
      row.payloadJson || '{}',
      row.status || 'pending',
      row.attempts ?? 0,
      row.nextRetryAt ?? null,
      row.leaseToken ?? null,
      row.leaseExpiresAt ?? null,
      row.lastError ?? null
    );
  }
  const persistence = createSqliteOutboxPersistenceAdapter({ db, tableName });
  persistence.initialize();
  return { db, persistence };
}

test('shared outbox exhausted recovery leaves excluded event types completely unchanged', async () => {
  const { db } = createEligibilityTestOutbox('recovery_filter_outbox', [{
    idempotencyKey: 'staged_revaluation_exhausted',
    eventType: 'STOCK_INVENTORY_COST_REVALUED',
    aggregateId: 830,
    status: 'failed',
    attempts: 5,
    nextRetryAt: '2026-12-31T23:59:00.000Z',
    leaseToken: 'expired-staged-lease',
    leaseExpiresAt: '2026-12-31T23:59:30.000Z',
    lastError: 'Books compensation handler is not enabled.',
  }]);
  let deliveryCalls = 0;
  try {
    const before = db.prepare('SELECT * FROM recovery_filter_outbox').get();
    const result = await dispatchSharedOutbox(db, {
      tableName: 'recovery_filter_outbox',
      sourceSystem: 'entry.stock',
      requestPrefix: 'req_recovery_filter',
      eligibleEventTypes: ['STOCK_INVENTORY_PURCHASED'],
      maxAttempts: 5,
      nowProvider: () => new Date('2027-01-01T00:00:00.000Z'),
      deliveryAdapter: {
        name: 'recovery-eligibility-test',
        async deliver() {
          deliveryCalls += 1;
          return { ok: true, status: 200, body: {} };
        },
        validateAcknowledgement() { return {}; },
      },
    });
    const after = db.prepare('SELECT * FROM recovery_filter_outbox').get();
    assert.deepEqual({ ...after }, { ...before }, 'excluded exhausted row must retain status, attempts, lease, retry and error fields');
    assert.equal(result.recoveredDeadLetters, 0);
    assert.equal(deliveryCalls, 0);
  } finally {
    db.close();
  }
});

test('shared outbox recovery preserves the established transition for eligible exhausted events', () => {
  const { db, persistence } = createEligibilityTestOutbox('eligible_recovery_outbox', [
    {
      idempotencyKey: 'eligible_pending_exhausted',
      eventType: 'STOCK_INVENTORY_PURCHASED',
      aggregateId: 831,
      status: 'pending',
      attempts: 5,
      nextRetryAt: '2026-12-31T23:59:00.000Z',
      leaseToken: 'expired-pending-lease',
      leaseExpiresAt: '2026-12-31T23:59:30.000Z',
      lastError: null,
    },
    {
      idempotencyKey: 'eligible_failed_exhausted',
      eventType: 'STOCK_INVENTORY_PURCHASED',
      aggregateId: 832,
      status: 'failed',
      attempts: 7,
      nextRetryAt: '2026-12-31T23:58:00.000Z',
      leaseToken: 'expired-failed-lease',
      leaseExpiresAt: '2026-12-31T23:58:30.000Z',
      lastError: 'Books returned a permanent rejection.',
    },
  ]);
  try {
    const before = db.prepare(
      'SELECT idempotency_key, status, attempts, lease_token, lease_expires_at, next_retry_at, last_error FROM eligible_recovery_outbox ORDER BY id'
    ).all().map((row) => ({ ...row }));
    const recovered = persistence.recoverExhausted({
      now: '2027-01-01T00:00:00.000Z',
      maxAttempts: 5,
      eligibleEventTypes: ['STOCK_INVENTORY_PURCHASED'],
    });
    const after = db.prepare(
      'SELECT idempotency_key, status, attempts, lease_token, lease_expires_at, next_retry_at, last_error FROM eligible_recovery_outbox ORDER BY id'
    ).all().map((row) => ({ ...row }));

    assert.equal(recovered, 2, 'both eligible exhausted rows must be recovered');
    assert.deepEqual(before, [
      {
        idempotency_key: 'eligible_pending_exhausted',
        status: 'pending',
        attempts: 5,
        lease_token: 'expired-pending-lease',
        lease_expires_at: '2026-12-31T23:59:30.000Z',
        next_retry_at: '2026-12-31T23:59:00.000Z',
        last_error: null,
      },
      {
        idempotency_key: 'eligible_failed_exhausted',
        status: 'failed',
        attempts: 7,
        lease_token: 'expired-failed-lease',
        lease_expires_at: '2026-12-31T23:58:30.000Z',
        next_retry_at: '2026-12-31T23:58:00.000Z',
        last_error: 'Books returned a permanent rejection.',
      },
    ]);
    assert.deepEqual(after, [
      {
        idempotency_key: 'eligible_pending_exhausted',
        status: 'dead_letter',
        attempts: 5,
        lease_token: null,
        lease_expires_at: null,
        next_retry_at: null,
        last_error: 'Maximum delivery attempts exhausted.',
      },
      {
        idempotency_key: 'eligible_failed_exhausted',
        status: 'dead_letter',
        attempts: 7,
        lease_token: null,
        lease_expires_at: null,
        next_retry_at: null,
        last_error: 'Books returned a permanent rejection.',
      },
    ]);
  } finally {
    db.close();
  }
});

test('shared outbox passes event-type eligibility to custom exhausted-recovery adapters', async () => {
  const db = openStockDatabase(':memory:');
  const requestedEligibility = ['STOCK_INVENTORY_PURCHASED'];
  let recoveryOptions = null;
  const persistenceAdapter = {
    supportsEventTypeEligibility: true,
    initialize() { return new Set(); },
    recoverExhausted(options) { recoveryOptions = options; return 0; },
    listCandidates() { return []; },
    claim() { throw new Error('no candidates should be claimed'); },
    updateClaimed() { throw new Error('no candidates should be updated'); },
  };
  try {
    await dispatchSharedOutbox(db, {
      tableName: 'custom_recovery_outbox',
      sourceSystem: 'entry.stock',
      eligibleEventTypes: requestedEligibility,
      persistenceAdapter,
      deliveryAdapter: {
        name: 'custom-recovery-eligibility-test',
        async deliver() { throw new Error('no event should be delivered'); },
        validateAcknowledgement() { return {}; },
      },
      nowProvider: () => new Date('2027-01-01T00:00:00.000Z'),
    });
    assert.deepEqual(recoveryOptions.eligibleEventTypes, requestedEligibility);
    assert.equal(recoveryOptions.maxAttempts, 5);
  } finally {
    db.close();
  }
});

test('shared outbox candidate selection filters eligible event types before applying the batch limit', () => {
  const { db, persistence } = createEligibilityTestOutbox('candidate_filter_outbox', [
    { idempotencyKey: 'staged_revaluation', eventType: 'STOCK_INVENTORY_COST_REVALUED', aggregateId: 810 },
    { idempotencyKey: 'eligible_purchase', eventType: 'STOCK_INVENTORY_PURCHASED', aggregateId: 811 },
  ]);
  try {
    const candidates = persistence.listCandidates({
      now: '2027-01-01T00:00:00.000Z',
      limit: 1,
      eligibleEventTypes: ['STOCK_INVENTORY_PURCHASED'],
    });
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].event_type, 'STOCK_INVENTORY_PURCHASED');
    assert.equal(candidates[0].idempotency_key, 'eligible_purchase');
  } finally {
    db.close();
  }
});

test('shared outbox candidate scanning does not mutate delivery state or consume attempts', () => {
  const { db, persistence } = createEligibilityTestOutbox('candidate_scan_state_outbox', [
    { idempotencyKey: 'scan_only_candidate', eventType: 'STOCK_INVENTORY_PURCHASED', aggregateId: 817 },
  ]);
  try {
    const before = db.prepare('SELECT status, attempts, lease_token, lease_expires_at FROM candidate_scan_state_outbox').get();
    assert.deepEqual({ ...before }, {
      status: 'pending',
      attempts: 0,
      lease_token: null,
      lease_expires_at: null,
    });

    const candidates = persistence.listCandidates({
      now: '2027-01-01T00:00:00.000Z',
      limit: 1,
    });
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].idempotency_key, 'scan_only_candidate');

    const after = db.prepare('SELECT status, attempts, lease_token, lease_expires_at FROM candidate_scan_state_outbox').get();
    assert.deepEqual({ ...after }, { ...before }, 'scanning must not acquire a lease or increment the delivery attempt');
  } finally {
    db.close();
  }
});

test('shared outbox atomic claim rechecks event-type eligibility after candidate selection', () => {
  const { db, persistence } = createEligibilityTestOutbox('claim_eligibility_outbox', [
    { idempotencyKey: 'candidate_becomes_excluded', eventType: 'STOCK_INVENTORY_PURCHASED', aggregateId: 812 },
  ]);
  try {
    const now = '2027-01-01T00:00:00.000Z';
    const eligibleEventTypes = ['STOCK_INVENTORY_PURCHASED'];
    const [candidate] = persistence.listCandidates({ now, limit: 1, eligibleEventTypes });
    assert.ok(candidate, 'the event must be eligible during candidate selection');

    db.prepare('UPDATE claim_eligibility_outbox SET event_type = ? WHERE id = ?')
      .run('STOCK_INVENTORY_COST_REVALUED', candidate.id);
    const claim = persistence.claim({
      candidate,
      now,
      leaseExpiresAt: '2027-01-01T00:02:00.000Z',
      eligibleEventTypes,
    });
    assert.equal(claim, null, 'claim must reject an event that became ineligible after selection');
    const row = db.prepare('SELECT status, attempts, lease_token, lease_expires_at FROM claim_eligibility_outbox WHERE id = ?').get(candidate.id);
    assert.deepEqual({ ...row }, {
      status: 'pending',
      attempts: 0,
      lease_token: null,
      lease_expires_at: null,
    }, 'an ineligible event must not be claimed or mutated');
  } finally {
    db.close();
  }
});

test('shared outbox candidate selection preserves all event types when eligibility is omitted', () => {
  const { db, persistence } = createEligibilityTestOutbox('omitted_eligibility_outbox', [
    { idempotencyKey: 'omitted_revaluation', eventType: 'STOCK_INVENTORY_COST_REVALUED', aggregateId: 813 },
    { idempotencyKey: 'omitted_purchase', eventType: 'STOCK_INVENTORY_PURCHASED', aggregateId: 814 },
  ]);
  try {
    const candidates = persistence.listCandidates({ now: '2027-01-01T00:00:00.000Z', limit: 10 });
    assert.deepEqual(candidates.map((row) => row.event_type), [
      'STOCK_INVENTORY_COST_REVALUED',
      'STOCK_INVENTORY_PURCHASED',
    ]);
  } finally {
    db.close();
  }
});

test('shared outbox candidate selection returns no events for an empty eligibility allow-list', () => {
  const { db, persistence } = createEligibilityTestOutbox('empty_eligibility_outbox', [
    { idempotencyKey: 'empty_revaluation', eventType: 'STOCK_INVENTORY_COST_REVALUED', aggregateId: 815 },
    { idempotencyKey: 'empty_purchase', eventType: 'STOCK_INVENTORY_PURCHASED', aggregateId: 816 },
  ]);
  try {
    const candidates = persistence.listCandidates({
      now: '2027-01-01T00:00:00.000Z',
      limit: 10,
      eligibleEventTypes: [],
    });
    assert.deepEqual(candidates, []);
  } finally {
    db.close();
  }
});

test('shared outbox candidate selection treats explicit null event-type eligibility as unfiltered', () => {
  const db = openStockDatabase(':memory:');
  try {
    db.exec(`
      CREATE TABLE explicit_null_eligibility_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_type TEXT NOT NULL,
        aggregate_id INTEGER,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        next_retry_at TEXT,
        lease_token TEXT,
        lease_expires_at TEXT,
        payload_json TEXT NOT NULL
      )
    `);
    db.prepare(`
      INSERT INTO explicit_null_eligibility_outbox (event_type, aggregate_id, payload_json)
      VALUES
        ('STOCK_INVENTORY_COST_REVALUED', 830, '{}'),
        ('STOCK_INVENTORY_PURCHASED', 831, '{}')
    `).run();

    const persistence = createSqliteOutboxPersistenceAdapter({
      db,
      tableName: 'explicit_null_eligibility_outbox',
    });
    persistence.initialize();

    const now = '2027-01-01T00:00:00.000Z';
    const omittedOptionCandidates = persistence.listCandidates({ now, limit: 10 });
    const explicitNullCandidates = persistence.listCandidates({
      now,
      limit: 10,
      eligibleEventTypes: null,
    });

    const identifyCandidates = (rows) => rows.map(({ id, event_type }) => ({ id, event_type }));
    assert.deepEqual(
      identifyCandidates(explicitNullCandidates),
      identifyCandidates(omittedOptionCandidates),
      'explicit null must preserve the same all-event candidates as an omitted option'
    );
    assert.deepEqual(
      identifyCandidates(explicitNullCandidates).map((row) => row.event_type),
      ['STOCK_INVENTORY_COST_REVALUED', 'STOCK_INVENTORY_PURCHASED'],
      'explicit null must leave every event type eligible'
    );
  } finally {
    db.close();
  }
});

test('Stock production inventory dispatcher skips lower-ID staged revaluation without starving supported events', async () => {
  const db = openStockDatabase(':memory:');
  try {
    db.prepare(`
      INSERT INTO stock_inventory_outbox (
        idempotency_key, request_key, request_payload_hash, event_type, entity_id, ledger_id,
        aggregate_id, effective_date, external_ref, description, payload_json
      ) VALUES
        ('stock_staged_revaluation', 'stock_req_revaluation', 'hash-revaluation', 'STOCK_INVENTORY_COST_REVALUED', 'default', 1, 820, '2026-12-31', 'ref-revaluation', 'Staged revaluation', '{}'),
        ('stock_supported_purchase', 'stock_req_purchase', 'hash-purchase', 'STOCK_INVENTORY_PURCHASED', 'default', 1, 821, '2026-12-31', 'ref-purchase', 'Purchase', '{}')
    `).run();

    const excludedBefore = db.prepare(
      "SELECT * FROM stock_inventory_outbox WHERE idempotency_key = 'stock_staged_revaluation'"
    ).get();
    const supportedId = db.prepare(
      "SELECT id FROM stock_inventory_outbox WHERE idempotency_key = 'stock_supported_purchase'"
    ).get().id;
    assert.ok(excludedBefore.id < supportedId, 'excluded staged row must precede the supported row in ID order');

    const sentEventTypes = [];
    const result = await dispatchStockInventoryOutbox(db, {
      erpBooksBaseUrl: 'http://books.local',
      ledgerId: 1,
      traceContext: { ledgerId: '1' },
      limit: 1,
      fetchImpl: async (_url, options) => {
        sentEventTypes.push(JSON.parse(options.body).eventType);
        return {
          ok: true,
          status: 201,
          json: async () => ({ eventId: 8301, journalEntryId: 9301 }),
        };
      },
    });

    assert.equal(result.processed, 1);
    assert.equal(result.posted, 1);
    assert.deepEqual(sentEventTypes, ['STOCK_INVENTORY_PURCHASED']);

    const excludedAfter = db.prepare(
      "SELECT * FROM stock_inventory_outbox WHERE idempotency_key = 'stock_staged_revaluation'"
    ).get();
    const { trace_context_json: _traceContextAfter, ...excludedComparable } = excludedAfter;
    assert.deepEqual({ ...excludedComparable }, { ...excludedBefore }, 'excluded staged row must remain completely unchanged');
    assert.deepEqual({
      status: excludedAfter.status,
      attempts: excludedAfter.attempts,
      leaseToken: excludedAfter.lease_token,
      leaseExpiresAt: excludedAfter.lease_expires_at,
      nextRetryAt: excludedAfter.next_retry_at,
      lastError: excludedAfter.last_error,
      ledgerEventId: excludedAfter.ledger_event_id,
      journalEntryId: excludedAfter.journal_entry_id,
    }, {
      status: 'pending',
      attempts: 0,
      leaseToken: null,
      leaseExpiresAt: null,
      nextRetryAt: null,
      lastError: null,
      ledgerEventId: null,
      journalEntryId: null,
    });

    const delivered = db.prepare(
      "SELECT event_type, status, attempts, ledger_event_id, journal_entry_id FROM stock_inventory_outbox WHERE idempotency_key = 'stock_supported_purchase'"
    ).get();
    assert.deepEqual({ ...delivered }, {
      event_type: 'STOCK_INVENTORY_PURCHASED',
      status: 'posted',
      attempts: 1,
      ledger_event_id: 8301,
      journal_entry_id: 9301,
    }, 'supported event must be delivered despite the lower-ID excluded row and limit of one');
  } finally {
    db.close();
  }
});

test('Stock production inventory dispatcher delivers every currently supported posting event type', async () => {
  const db = openStockDatabase(':memory:');
  try {
    assert.deepEqual(STOCK_INVENTORY_SUPPORTED_EVENT_TYPES, [
      'STOCK_INVENTORY_PURCHASED',
      'STOCK_INVENTORY_SOLD',
      'STOCK_INVENTORY_COUNT_ADJUSTED',
      'STOCK_INVENTORY_MOVEMENT_REVERSED',
    ]);

    const insert = db.prepare(`
      INSERT INTO stock_inventory_outbox (
        idempotency_key, request_key, request_payload_hash, event_type, entity_id, ledger_id,
        aggregate_id, effective_date, external_ref, description, payload_json
      ) VALUES (?, ?, ?, ?, 'default', 1, ?, '2026-12-31', ?, ?, '{}')
    `);
    STOCK_INVENTORY_SUPPORTED_EVENT_TYPES.forEach((eventType, index) => {
      const suffix = String(index + 1);
      insert.run(
        `stock_supported_${suffix}`,
        `stock_req_supported_${suffix}`,
        `hash-supported-${suffix}`,
        eventType,
        821 + index,
        `ref-supported-${suffix}`,
        `Supported ${eventType}`,
      );
    });

    const sentEventTypes = [];
    let acknowledgementId = 8200;
    const result = await dispatchStockInventoryOutbox(db, {
      erpBooksBaseUrl: 'http://books.local',
      ledgerId: 1,
      traceContext: { ledgerId: '1' },
      limit: STOCK_INVENTORY_SUPPORTED_EVENT_TYPES.length,
      fetchImpl: async (_url, options) => {
        sentEventTypes.push(JSON.parse(options.body).eventType);
        acknowledgementId += 1;
        return {
          ok: true,
          status: 201,
          json: async () => ({ eventId: acknowledgementId, journalEntryId: acknowledgementId + 1000 }),
        };
      },
    });

    assert.equal(result.processed, STOCK_INVENTORY_SUPPORTED_EVENT_TYPES.length);
    assert.equal(result.posted, STOCK_INVENTORY_SUPPORTED_EVENT_TYPES.length);
    assert.deepEqual(sentEventTypes, STOCK_INVENTORY_SUPPORTED_EVENT_TYPES);
    const delivered = db.prepare(
      'SELECT event_type, status, attempts, ledger_event_id, journal_entry_id FROM stock_inventory_outbox ORDER BY id'
    ).all();
    assert.deepEqual(delivered.map((row) => row.event_type), STOCK_INVENTORY_SUPPORTED_EVENT_TYPES);
    assert.ok(delivered.every((row) => row.status === 'posted' && row.attempts === 1));
    assert.ok(delivered.every((row) => Number.isSafeInteger(row.ledger_event_id) && Number.isSafeInteger(row.journal_entry_id)));
  } finally {
    db.close();
  }
});

test('#113: Entry.Lease outbox transitions exhausted retries to dead_letter', async () => {
  const db = openLeasingDatabase(':memory:');
  try {
    db.prepare(`
      INSERT INTO outbox_events (
        idempotency_key, event_type, entity_id, ledger_id, effective_date, payload_json, status, attempts
      ) VALUES ('lsg_exhaust_1', 'lease.commenced', 'default', 1, '2026-07-10', '{"amountCents":1000}', 'pending', 4)
    `).run();

    const failFetch = async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: 'Temporary outage' }),
    });

    const res = await dispatchLeasingOutbox(db, {
      erpBooksBaseUrl: 'http://127.0.0.1:3000',
      fetchImpl: failFetch,
      maxAttempts: 5,
    });
    assert.equal(res.results[0].status, 'dead_letter');
    const row = db.prepare("SELECT status, next_retry_at FROM outbox_events WHERE idempotency_key = 'lsg_exhaust_1'").get();
    assert.equal(row.status, 'dead_letter');
    assert.equal(row.next_retry_at, null);
  } finally {
    db.close();
  }
});

test('leasing outbox traces detached dispatch and dead-letters malformed stored payloads', async () => {
  const db = openLeasingDatabase(':memory:');
  try {
    db.prepare(`
      INSERT INTO outbox_events (
        idempotency_key, event_type, entity_id, ledger_id, effective_date, payload_json, status
      ) VALUES ('lease_bad_json', 'lease.commenced', 'default', 1, '2026-12-18', '{broken', 'pending')
    `).run();
    const tracing = createRequestTracing();
    const result = await dispatchLeasingOutbox(db, {
      erpBooksBaseUrl: 'http://books.local',
      requestTracing: tracing,
      traceContext: { tenantSlug: 'lease-tenant', databaseId: 'tenant:lease-tenant', ledgerId: '1', module: 'erp.leasing' },
      fetchImpl: async () => { throw new Error('Malformed payload must never be sent.'); },
    });
    assert.equal(result.deadLettered, 1);
    const row = db.prepare("SELECT status, rejection_code FROM outbox_events WHERE idempotency_key = 'lease_bad_json'").get();
    assert.equal(row.status, 'dead_letter');
    assert.equal(row.rejection_code, 'MALFORMED_OUTBOX_PAYLOAD');
    const trace = tracing.getTrace(tracing.search()[0].traceId);
    assert.equal(trace.context.tenantSlug, 'lease-tenant');
    assert.ok(trace.events.some((event) => event.event === 'outbox.event.dead_lettered' && event.code === 'MALFORMED_OUTBOX_PAYLOAD'));
  } finally {
    db.close();
  }
});


test('shared outbox claims are exclusive while a worker is delivering', async () => {
  const db = openStockDatabase(':memory:');
  try {
    db.prepare(`
      INSERT INTO stock_outbox (idempotency_key, event_type, aggregate_id, effective_date, payload_json)
      VALUES ('stock_claim_once', 'STOCK_TEST', 1, '2026-12-19', '{"amountCents":100}')
    `).run();

    let releaseFetch;
    let signalFetch;
    const fetchStarted = new Promise((resolve) => { signalFetch = resolve; });
    const heldResponse = new Promise((resolve) => { releaseFetch = resolve; });
    let calls = 0;
    const first = dispatchSharedOutbox(db, {
      tableName: 'stock_outbox',
      sourceSystem: 'entry.stock',
      erpBooksBaseUrl: 'http://books.local',
      traceContext: { ledgerId: '1' },
      fetchImpl: async () => { calls += 1; signalFetch(); return heldResponse; },
    });
    await waitForOutboxSignal(fetchStarted, {
      label: 'Stock worker to enter fetchImpl',
      diagnostics: () => ({ calls, row: db.prepare("SELECT status, lease_token, lease_expires_at FROM stock_outbox WHERE idempotency_key = 'stock_claim_once'").get() }),
    });

    const second = await dispatchSharedOutbox(db, {
      tableName: 'stock_outbox',
      sourceSystem: 'entry.stock',
      erpBooksBaseUrl: 'http://books.local',
      traceContext: { ledgerId: '1' },
      fetchImpl: async () => { calls += 1; return { ok: true, status: 200, json: async () => ({ eventId: 770, journalEntryId: 77 }) }; },
    });
    assert.equal(second.processed, 0, 'a second worker must not acquire an unexpired claim');
    assert.equal(calls, 1, 'only the owner may begin delivery');

    releaseFetch({ ok: true, status: 200, json: async () => ({ eventId: 770, journalEntryId: 77 }) });
    const firstResult = await first;
    assert.equal(firstResult.posted, 1);
    const row = db.prepare("SELECT status, lease_token, lease_expires_at FROM stock_outbox WHERE idempotency_key = 'stock_claim_once'").get();
    assert.equal(row.status, 'posted');
    assert.equal(row.lease_token, null);
    assert.equal(row.lease_expires_at, null);
  } finally {
    db.close();
  }
});

test('stale shared-outbox failure cannot overwrite a newer Receivables acknowledgement', async () => {
  const db = openReceivablesDatabase(':memory:');
  try {
    db.prepare(`
      INSERT INTO ar_events_outbox (idempotency_key, event_type, aggregate_id, effective_date, payload_json)
      VALUES ('ar_stale_worker', 'AR_TEST_EVENT', 1, '2026-12-19', '{"amountCents":100}')
    `).run();

    const initialTime = new Date('2026-12-19T00:00:00.000Z');
    let releaseOldFetch;
    let signalOldFetch;
    const oldFetchStarted = new Promise((resolve) => { signalOldFetch = resolve; });
    const oldResponse = new Promise((resolve) => { releaseOldFetch = resolve; });
    const first = dispatchSharedOutbox(db, {
      tableName: 'ar_events_outbox',
      sourceSystem: 'entry.receivables',
      erpBooksBaseUrl: 'http://books.local',
      leaseTtlSeconds: 5,
      nowProvider: () => initialTime,
      fetchImpl: async () => { signalOldFetch(); return oldResponse; },
    });
    await waitForOutboxSignal(oldFetchStarted, {
      label: 'Receivables worker to enter fetchImpl',
      diagnostics: () => ({ row: db.prepare("SELECT status, lease_token, lease_expires_at FROM ar_events_outbox WHERE idempotency_key = 'ar_stale_worker'").get() }),
    });

    const second = await dispatchSharedOutbox(db, {
      tableName: 'ar_events_outbox',
      sourceSystem: 'entry.receivables',
      erpBooksBaseUrl: 'http://books.local',
      leaseTtlSeconds: 5,
      nowProvider: () => new Date(initialTime.getTime() + 6000),
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ eventId: 880, journalEntryId: 88 }) }),
    });
    assert.equal(second.posted, 1);

    releaseOldFetch({ ok: false, status: 503, json: async () => ({ error: 'late stale failure' }) });
    const firstResult = await first;
    assert.equal(firstResult.results[0].status, 'claim_lost');
    const row = db.prepare("SELECT status, attempts, journal_entry_id, lease_token FROM ar_events_outbox WHERE idempotency_key = 'ar_stale_worker'").get();
    assert.equal(row.status, 'posted');
    assert.equal(row.attempts, 2, 'both workers durably started delivery, including the stale worker');
    assert.equal(row.journal_entry_id, 88);
    assert.equal(row.lease_token, null);
  } finally {
    db.close();
  }
});


test('shared outbox rejects malformed successful Books acknowledgements without running domain callbacks', async () => {
  const db = openStockDatabase(':memory:');
  try {
    db.prepare(`INSERT INTO stock_outbox (idempotency_key, event_type, aggregate_id, effective_date, payload_json)
      VALUES ('ack_invalid_1', 'STOCK_TEST', 91, '2026-12-19', '{}')`).run();
    let callbacks = 0;
    const result = await dispatchSharedOutbox(db, {
      tableName: 'stock_outbox', sourceSystem: 'entry.stock', erpBooksBaseUrl: 'http://books.local',
      traceContext: { ledgerId: '1' },
      fetchImpl: async () => ({ ok: true, status: 201, json: async () => ({ accepted: true }) }),
      onPosted: () => { callbacks += 1; },
      nowProvider: () => new Date('2026-12-19T00:00:00.000Z'),
      randomProvider: () => 0,
    });
    assert.equal(result.failed, 1);
    assert.equal(callbacks, 0);
    const row = db.prepare("SELECT status, attempts, journal_entry_id, ledger_event_id FROM stock_outbox WHERE idempotency_key = 'ack_invalid_1'").get();
    assert.equal(row.status, 'failed');
    assert.equal(row.attempts, 1, 'attempt is counted when delivery starts');
    assert.equal(row.journal_entry_id, null);
    assert.equal(row.ledger_event_id, null, 'invalid Books event ID must never be persisted');
  } finally { db.close(); }
});

test('shared outbox refuses reserved header overrides before dispatch', async () => {
  const db = openStockDatabase(':memory:');
  try {
    db.prepare(`INSERT INTO stock_outbox (idempotency_key, event_type, aggregate_id, effective_date, payload_json)
      VALUES ('reserved_header_1', 'STOCK_TEST', 92, '2026-12-19', '{}')`).run();
    let calls = 0;
    await assert.rejects(() => dispatchSharedOutbox(db, {
      tableName: 'stock_outbox', sourceSystem: 'entry.stock', erpBooksBaseUrl: 'http://books.local',
      authHeaders: { 'iDeMpOtEnCy-Key': 'attacker-value' },
      fetchImpl: async () => { calls += 1; return { ok: true, status: 201, json: async () => ({ eventId: 10, journalEntryId: 1 }) }; },
    }), /cannot override reserved header/i);
    assert.equal(calls, 0);
  } finally { db.close(); }
});

test('shared outbox candidate selection preserves unfiltered aggregate predecessor ordering', () => {
  const { db, persistence } = createEligibilityTestOutbox('unfiltered_aggregate_order_outbox', [
    { idempotencyKey: 'predecessor', eventType: 'STOCK_INVENTORY_PURCHASED', aggregateId: 901, status: 'failed', attempts: 1 },
    { idempotencyKey: 'successor', eventType: 'STOCK_INVENTORY_PURCHASED', aggregateId: 901 },
  ]);
  try {
    const now = '2027-01-01T00:00:00.000Z';
    assert.deepEqual(
      persistence.listCandidates({ now, limit: 2 }).map(row => row.idempotency_key),
      ['predecessor'],
      'an unresolved predecessor must prevent a later event for the same aggregate from entering the candidate set'
    );

    db.prepare("UPDATE unfiltered_aggregate_order_outbox SET status = 'posted' WHERE idempotency_key = 'predecessor'").run();
    const candidates = persistence.listCandidates({ now, limit: 2 });
    assert.deepEqual(candidates.map(row => row.idempotency_key), ['successor']);
    assert.ok(persistence.claim({
      candidate: candidates[0],
      now,
      leaseExpiresAt: '2027-01-01T00:02:00.000Z',
    }), 'the successor becomes claimable after its predecessor reaches a terminal state');
  } finally {
    db.close();
  }
});

test('shared outbox event-type filtering preserves blocking by an excluded unresolved aggregate predecessor', () => {
  const { db, persistence } = createEligibilityTestOutbox('filtered_aggregate_order_outbox', [
    { idempotencyKey: 'excluded_predecessor', eventType: 'STOCK_INVENTORY_COST_REVALUED', aggregateId: 902, status: 'failed', attempts: 2 },
    { idempotencyKey: 'eligible_successor', eventType: 'STOCK_INVENTORY_PURCHASED', aggregateId: 902 },
  ]);
  try {
    const now = '2027-01-01T00:00:00.000Z';
    const eligibleEventTypes = ['STOCK_INVENTORY_PURCHASED'];
    assert.deepEqual(
      persistence.listCandidates({ now, limit: 1, eligibleEventTypes }),
      [],
      'filtering out an unresolved predecessor must not allow its eligible successor to overtake it'
    );

    db.prepare("UPDATE filtered_aggregate_order_outbox SET status = 'posted' WHERE idempotency_key = 'excluded_predecessor'").run();
    const candidates = persistence.listCandidates({ now, limit: 1, eligibleEventTypes });
    assert.deepEqual(candidates.map(row => row.idempotency_key), ['eligible_successor']);
    assert.ok(persistence.claim({
      candidate: candidates[0],
      now,
      leaseExpiresAt: '2027-01-01T00:02:00.000Z',
      eligibleEventTypes,
    }), 'the eligible successor becomes claimable after its excluded predecessor reaches a terminal state');
  } finally {
    db.close();
  }
});

test('shared outbox preserves aggregate order and does not pre-lease later batch rows', async () => {
  const db = openStockDatabase(':memory:');
  try {
    db.prepare(`INSERT INTO stock_outbox (idempotency_key, event_type, aggregate_id, effective_date, payload_json)
      VALUES ('ordered_1', 'STOCK_TEST', 93, '2026-12-19', '{}'),
             ('ordered_2', 'STOCK_TEST', 93, '2026-12-19', '{}'),
             ('independent_1', 'STOCK_TEST', 94, '2026-12-19', '{}')`).run();
    let releaseFirst;
    let signalFirst;
    const started = new Promise(resolve => { signalFirst = resolve; });
    const held = new Promise(resolve => { releaseFirst = resolve; });
    const first = dispatchSharedOutbox(db, {
      tableName: 'stock_outbox', sourceSystem: 'entry.stock', erpBooksBaseUrl: 'http://books.local',
      traceContext: { ledgerId: '1' }, limit: 3,
      fetchImpl: async (_url, options) => {
        signalFirst(options.headers['Idempotency-Key']);
        return held;
      },
    });
    assert.equal(await waitForOutboxSignal(started, {
      label: 'first aggregate event delivery',
      diagnostics: () => db.prepare("SELECT idempotency_key, status, lease_token, lease_expires_at FROM stock_outbox ORDER BY id").all(),
    }), 'ordered_1');
    const rowsWhileFirstHeld = db.prepare("SELECT idempotency_key, lease_token FROM stock_outbox ORDER BY id").all();
    assert.equal(rowsWhileFirstHeld[1].lease_token, null, 'later row must not be leased while waiting');
    const secondWorker = await dispatchSharedOutbox(db, {
      tableName: 'stock_outbox', sourceSystem: 'entry.stock', erpBooksBaseUrl: 'http://books.local',
      traceContext: { ledgerId: '1' }, limit: 3,
      fetchImpl: async (_url, options) => ({ ok: true, status: 201, json: async () => ({ eventId: options.headers['Idempotency-Key'] === 'independent_1' ? 940 : 950, journalEntryId: options.headers['Idempotency-Key'] === 'independent_1' ? 94 : 95 }) }),
    });
    assert.equal(secondWorker.results.some(x => x.status === 'posted'), true, 'independent aggregate may progress');
    assert.equal(db.prepare("SELECT lease_token FROM stock_outbox WHERE idempotency_key = 'ordered_2'").get().lease_token, null);
    releaseFirst({ ok: true, status: 201, json: async () => ({ eventId: 930, journalEntryId: 93 }) });
    const firstResult = await first;
    assert.equal(firstResult.posted, 1);
    assert.equal(db.prepare("SELECT status, attempts FROM stock_outbox WHERE idempotency_key = 'ordered_1'").get().status, 'posted');
  } finally { db.close(); }
});


test('shared outbox preserves both authoritative Books IDs after timeout-after-commit replay', async () => {
  const db = openStockDatabase(':memory:');
  try {
    db.prepare(`
      INSERT INTO stock_outbox (idempotency_key, event_type, aggregate_id, effective_date, payload_json)
      VALUES ('books_ack_replay_pair', 'STOCK_TEST', 501, '2026-12-21', '{}')
    `).run();
    const seenKeys = [];
    let calls = 0;
    const fetchImpl = async (_url, options) => {
      calls += 1;
      seenKeys.push(options.headers['Idempotency-Key']);
      if (calls === 1) {
        // Books committed, but the acknowledgement was lost in transit.
        throw new Error('ETIMEDOUT after Books commit');
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ eventId: 6501, journalEntryId: 7501, idempotentReplay: true }),
      };
    };
    const first = await dispatchSharedOutbox(db, {
      tableName: 'stock_outbox', sourceSystem: 'entry.stock', erpBooksBaseUrl: 'http://books.local',
      traceContext: { ledgerId: '1' }, fetchImpl,
      nowProvider: () => new Date('2026-12-21T00:00:00.000Z'), randomProvider: () => 0,
    });
    assert.equal(first.failed, 1);
    const second = await dispatchSharedOutbox(db, {
      tableName: 'stock_outbox', sourceSystem: 'entry.stock', erpBooksBaseUrl: 'http://books.local',
      traceContext: { ledgerId: '1' }, fetchImpl,
    });
    assert.equal(second.posted, 1);
    assert.deepEqual(seenKeys, ['books_ack_replay_pair', 'books_ack_replay_pair']);
    assert.equal(second.results[0].eventId, 6501);
    assert.equal(second.results[0].journalEntryId, 7501);
    assert.equal(second.results[0].idempotentReplay, true);
    const row = db.prepare("SELECT status, ledger_event_id, journal_entry_id FROM stock_outbox WHERE idempotency_key = 'books_ack_replay_pair'").get();
    assert.equal(row.status, 'posted');
    assert.equal(row.ledger_event_id, 6501);
    assert.equal(row.journal_entry_id, 7501);
  } finally {
    db.close();
  }
});


test('destination-neutral adapter uses shared claims/retries without Books acknowledgement fields', async () => {
  const db = openStockDatabase(':memory:');
  try {
    db.exec(`CREATE TABLE operational_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT, idempotency_key TEXT NOT NULL,
      event_type TEXT NOT NULL, aggregate_id INTEGER, effective_date TEXT,
      payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      next_retry_at TEXT, lease_token TEXT, lease_expires_at TEXT
    )`);
    db.prepare(`INSERT INTO operational_outbox (idempotency_key, event_type, aggregate_id, effective_date, payload_json)
      VALUES ('ops_ack_1', 'REMITTANCE_DELIVERY_REQUESTED', 991, '2026-12-22', '{"remittanceId":"rem-991"}')`).run();
    let delivered = 0;
    let callbackAck = null;
    const adapter = {
      name: 'operational-remittance',
      async deliver({ event, payload, idempotencyKey, signal }) {
        delivered += 1;
        assert.equal(event.event_type, 'REMITTANCE_DELIVERY_REQUESTED');
        assert.equal(payload.remittanceId, 'rem-991');
        assert.equal(idempotencyKey, 'ops_ack_1');
        assert.equal(signal instanceof AbortSignal, true);
        return { ok: true, status: 202, body: { receipt: 'receiver-ack-991' } };
      },
      validateAcknowledgement(body) {
        assert.equal(body.receipt, 'receiver-ack-991');
        return { receiptId: body.receipt };
      },
      isPermanentRejection(status) { return [400, 403, 404, 422].includes(status); },
    };
    const result = await dispatchSharedOutbox(db, {
      tableName: 'operational_outbox',
      sourceSystem: 'entry.stock',
      deliveryAdapter: adapter,
      onPosted(_event, _payload, _body, acknowledgement) { callbackAck = acknowledgement; },
    });
    assert.equal(delivered, 1);
    assert.equal(result.posted, 1);
    assert.deepEqual(result.results[0].acknowledgement, { receiptId: 'receiver-ack-991' });
    assert.deepEqual(callbackAck, { receiptId: 'receiver-ack-991' });
    const row = db.prepare("SELECT status FROM operational_outbox WHERE idempotency_key = 'ops_ack_1'").get();
    assert.equal(row.status, 'posted');
    assert.equal(db.prepare('PRAGMA table_info(operational_outbox)').all().some((column) => column.name === 'ledger_event_id'), false);
  } finally {
    db.close();
  }
});


test('Books adapter owns the strict two-identifier acknowledgement contract', () => {
  const adapter = createBooksOutboxAdapter({ erpBooksBaseUrl: 'http://books.test/' });
  assert.equal(adapter.name, 'books-ledger-events');
  assert.equal(adapter.requiresAccountingContext, true);
  assert.deepEqual(adapter.validateAcknowledgement({ eventId: 17, journalEntryId: 29, idempotentReplay: true }), {
    eventId: 17, journalEntryId: 29, idempotentReplay: true,
  });
  assert.throws(() => adapter.validateAcknowledgement({ eventId: 17 }), { code: 'INVALID_BOOKS_ACKNOWLEDGEMENT' });
  assert.equal(adapter.isPermanentRejection(422, null, null), true);
  assert.equal(adapter.isPermanentRejection(503, null, null), false);
});

test('Books adapter trims its configured base URL and owns the signed ledger-event request', async () => {
  const adapter = createBooksOutboxAdapter({ erpBooksBaseUrl: 'http://books.test///' });
  let capturedUrl;
  let capturedOptions;
  const response = await adapter.deliver({
    fetchImpl: async (url, options) => {
      capturedUrl = url;
      capturedOptions = options;
      return { ok: true, status: 201, json: async () => ({ eventId: 31, journalEntryId: 41 }) };
    },
    authHeaders: {},
    idempotencyKey: 'books-adapter-request-1',
    requestId: 'req_books_adapter_1',
    traceContext: { traceId: 'trace-books-adapter' },
    sourceSystem: 'entry.stock',
    moduleGuid: '11111111-1111-4111-8111-111111111111',
    entityId: 'default',
    ledgerId: 1,
    event: { event_type: 'STOCK_TEST', effective_date: '2026-12-22' },
    payload: { quantity: 2 },
    signal: new AbortController().signal,
  });
  assert.equal(capturedUrl, 'http://books.test/api/v1/ledger-events');
  assert.equal(capturedOptions.method, 'POST');
  assert.equal(capturedOptions.headers['Idempotency-Key'], 'books-adapter-request-1');
  assert.equal(capturedOptions.headers['X-Trace-Id'], 'trace-books-adapter');
  assert.ok(capturedOptions.headers['X-Entry-Module-Auth'].startsWith('v1.'));
  assert.deepEqual(JSON.parse(capturedOptions.body), {
    eventType: 'STOCK_TEST',
    sourceSystem: 'entry.stock',
    sourceModuleGuid: '11111111-1111-4111-8111-111111111111',
    entityId: 'default',
    ledgerId: 1,
    effectiveDate: '2026-12-22',
    payload: { quantity: 2 },
  });
  assert.equal(response.ok, true);
  assert.equal(response.status, 201);
  assert.deepEqual(response.body, { eventId: 31, journalEntryId: 41 });
});


test('shared outbox accepts module retry policy and persists destination response evidence', async () => {
  const db = openStockDatabase(':memory:');
  try {
    db.exec(`CREATE TABLE operational_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT, idempotency_key TEXT NOT NULL,
      event_type TEXT NOT NULL, aggregate_id INTEGER, effective_date TEXT,
      payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0, next_retry_at TEXT,
      lease_token TEXT, lease_expires_at TEXT, request_id TEXT, response_json TEXT
    )`);
    const rawPayload = '{"eventId":"immutable-1","amount":12500}';
    db.prepare(`INSERT INTO operational_outbox
      (idempotency_key, event_type, aggregate_id, effective_date, payload_json)
      VALUES ('ops_retry_1', 'OPERATIONAL_ACK', 991, '2026-12-22', ?)`).run(rawPayload);
    let deliveredRawPayload = null;
    const now = new Date('2026-12-22T00:00:00.000Z');
    const result = await dispatchSharedOutbox(db, {
      tableName: 'operational_outbox',
      sourceSystem: 'entry.pay',
      nowProvider: () => now,
      deliveryAdapter: {
        name: 'operational-ack',
        async deliver({ rawPayloadJson }) {
          deliveredRawPayload = rawPayloadJson;
          return { ok: false, status: 429, body: { code: 'RATE_LIMITED', message: 'Try later' } };
        },
        validateAcknowledgement() { throw new Error('must not validate a rejected response'); },
        isPermanentRejection(status) { return status >= 400 && status < 500 && status !== 408 && status !== 429; },
      },
      retryPolicy: {
        maxAttempts: 8,
        nextRetryAt({ attempt, now: retryNow }) {
          assert.equal(attempt, 1);
          return new Date(retryNow.getTime() + 30000).toISOString();
        },
      },
    });
    assert.equal(result.failed, 1);
    assert.equal(deliveredRawPayload, rawPayload);
    const row = db.prepare('SELECT status, attempts, next_retry_at, request_id, response_json FROM operational_outbox').get();
    assert.equal(row.status, 'failed');
    assert.equal(row.attempts, 1);
    assert.equal(row.next_retry_at, '2026-12-22T00:00:30.000Z');
    assert.match(row.request_id, /^req_out_/);
    assert.deepEqual(JSON.parse(row.response_json), { code: 'RATE_LIMITED', message: 'Try later' });
  } finally {
    db.close();
  }
});


test('a broken module retry policy dead-letters safely and releases its claim', async () => {
  const db = openStockDatabase(':memory:');
  try {
    db.exec(`CREATE TABLE operational_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT, idempotency_key TEXT NOT NULL,
      event_type TEXT NOT NULL, payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
      next_retry_at TEXT, lease_token TEXT, lease_expires_at TEXT
    )`);
    db.prepare(`INSERT INTO operational_outbox (idempotency_key, event_type, payload_json)
      VALUES ('ops_bad_policy_1', 'OPERATIONAL_ACK', '{}')`).run();
    const result = await dispatchSharedOutbox(db, {
      tableName: 'operational_outbox',
      sourceSystem: 'entry.pay',
      deliveryAdapter: {
        name: 'operational-ack',
        async deliver() { return { ok: false, status: 503, body: { message: 'temporary outage' } }; },
        validateAcknowledgement() { throw new Error('not reached'); },
      },
      retryPolicy: { nextRetryAt() { throw new Error('policy unavailable'); } },
    });
    assert.equal(result.deadLettered, 1);
    const row = db.prepare('SELECT status, lease_token, lease_expires_at FROM operational_outbox').get();
    assert.equal(row.status, 'dead_letter');
    assert.equal(row.lease_token, null);
    assert.equal(row.lease_expires_at, null);
  } finally {
    db.close();
  }
});


test('shared dispatcher rejects a custom persistence adapter without event-type eligibility capability before initialization', async () => {
  const db = openStockDatabase(':memory:');
  try {
    let initializeCalls = 0;
    const persistenceAdapter = {
      initialize() {
        initializeCalls += 1;
        throw new Error('must reject capability before initialization');
      },
      recoverExhausted() { throw new Error('must reject capability before recovery'); },
      listCandidates() { throw new Error('must reject capability before candidate selection'); },
      claim() { throw new Error('must reject capability before claim'); },
      updateClaimed() { throw new Error('must reject capability before updates'); },
    };

    await assert.rejects(
      () => dispatchSharedOutbox(db, {
        tableName: 'stock_outbox',
        sourceSystem: 'entry.stock',
        persistenceAdapter,
        deliveryAdapter: {
          name: 'capability-guard-test',
          async deliver() {
            throw new Error('must reject capability before delivery');
          },
          validateAcknowledgement() { return {}; },
        },
        eligibleEventTypes: ['STOCK_INVENTORY_PURCHASED'],
      }),
      /persistenceAdapter must declare supportsEventTypeEligibility/i
    );
    assert.equal(initializeCalls, 0, 'an undeclared adapter must be rejected before initialization');
  } finally {
    db.close();
  }
});

test('shared dispatcher passes the normalized eligibility allow-list to custom adapter candidate selection and atomic claim', async () => {
  const db = openStockDatabase(':memory:');
  try {
    db.prepare(`INSERT INTO stock_outbox (idempotency_key, event_type, aggregate_id, effective_date, payload_json)
      VALUES
        ('custom_adapter_excluded', 'STOCK_INVENTORY_COST_REVALUED', 996, '2026-12-22', '{}'),
        ('custom_adapter_eligible', 'STOCK_INVENTORY_PURCHASED', 997, '2026-12-22', '{}')`).run();

    const sqlite = createSqliteOutboxPersistenceAdapter({
      db, tableName: 'stock_outbox', includeBooksColumns: true,
    });
    const candidateFilters = [];
    const claimFilters = [];
    const persistenceAdapter = {
      supportsEventTypeEligibility: true,
      initialize() { return sqlite.initialize(); },
      recoverExhausted(args) { return sqlite.recoverExhausted(args); },
      listCandidates(args) {
        candidateFilters.push(args.eligibleEventTypes);
        return sqlite.listCandidates(args);
      },
      claim(args) {
        claimFilters.push(args.eligibleEventTypes);
        return sqlite.claim(args);
      },
      updateClaimed(args) { return sqlite.updateClaimed(args); },
    };
    const deliveredEventTypes = [];
    const result = await dispatchSharedOutbox(db, {
      tableName: 'stock_outbox',
      sourceSystem: 'entry.stock',
      erpBooksBaseUrl: 'http://books.local',
      traceContext: { ledgerId: '1' },
      persistenceAdapter,
      eligibleEventTypes: ['STOCK_INVENTORY_PURCHASED', 'STOCK_INVENTORY_PURCHASED'],
      fetchImpl: async (_url, options) => {
        deliveredEventTypes.push(JSON.parse(options.body).eventType);
        return { ok: true, status: 201, json: async () => ({ eventId: 9970, journalEntryId: 997 }) };
      },
    });

    assert.equal(result.posted, 1);
    assert.deepEqual(candidateFilters, [['STOCK_INVENTORY_PURCHASED']]);
    assert.deepEqual(claimFilters, [['STOCK_INVENTORY_PURCHASED']]);
    assert.deepEqual(deliveredEventTypes, ['STOCK_INVENTORY_PURCHASED']);
    const excluded = db.prepare("SELECT status, attempts, lease_token, lease_expires_at FROM stock_outbox WHERE idempotency_key = 'custom_adapter_excluded'").get();
    assert.deepEqual({ ...excluded }, {
      status: 'pending',
      attempts: 0,
      lease_token: null,
      lease_expires_at: null,
    }, 'the custom adapter must not select or claim the excluded event');
  } finally {
    db.close();
  }
});

test('shared dispatcher delegates schema, candidate, claim and fenced writes to persistence adapter', async () => {
  const db = openStockDatabase(':memory:');
  try {
    db.prepare(`INSERT INTO stock_outbox (idempotency_key, event_type, aggregate_id, effective_date, payload_json)
      VALUES ('persistence_contract_1', 'STOCK_TEST', 995, '2026-12-22', '{}')`).run();
    const sqlite = createSqliteOutboxPersistenceAdapter({
      db, tableName: 'stock_outbox', includeBooksColumns: true,
    });
    const calls = [];
    let committedMetadata = null;
    const persistence = {
      initialize() { calls.push('initialize'); return sqlite.initialize(); },
      recoverExhausted(args) { calls.push('recoverExhausted'); return sqlite.recoverExhausted(args); },
      listCandidates(args) { calls.push('listCandidates'); return sqlite.listCandidates(args); },
      claim(args) { calls.push('claim'); return sqlite.claim(args); },
      updateClaimed(args) { calls.push('updateClaimed'); committedMetadata = args.metadata; return sqlite.updateClaimed(args); },
    };
    const result = await dispatchSharedOutbox(db, {
      tableName: 'stock_outbox',
      sourceSystem: 'entry.stock',
      erpBooksBaseUrl: 'http://books.local',
      traceContext: { ledgerId: '1' },
      persistenceAdapter: persistence,
      fetchImpl: async () => ({ ok: true, status: 201, json: async () => ({ eventId: 9950, journalEntryId: 995 }) }),
    });
    assert.equal(result.posted, 1);
    assert.deepEqual(committedMetadata, {
      kind: 'posted', responseBody: { eventId: 9950, journalEntryId: 995 },
      acknowledgement: { eventId: 9950, journalEntryId: 995, idempotentReplay: false },
      httpStatus: 201, requestId: result.results[0].requestId,
    });
    assert.deepEqual(calls, ['initialize', 'recoverExhausted', 'listCandidates', 'claim', 'updateClaimed']);
    const row = db.prepare("SELECT status, ledger_event_id, journal_entry_id, lease_token FROM stock_outbox WHERE idempotency_key = 'persistence_contract_1'").get();
    assert.equal(row.status, 'posted');
    assert.equal(row.ledger_event_id, 9950);
    assert.equal(row.journal_entry_id, 995);
    assert.equal(row.lease_token, null);
  } finally {
    db.close();
  }
});

test('shared outbox atomic claim rechecks aggregate predecessors before claiming a scanned successor (#1234 AC-04.2.3)', () => {
  const { db, persistence } = createEligibilityTestOutbox('claim_recheck_predecessor_outbox', [
    { idempotencyKey: 'pred_1', eventType: 'STOCK_INVENTORY_PURCHASED', aggregateId: 910, status: 'posted', attempts: 1 },
    { idempotencyKey: 'succ_1', eventType: 'STOCK_INVENTORY_PURCHASED', aggregateId: 910, status: 'pending', attempts: 0 },
  ]);
  try {
    const now = '2027-01-01T00:00:00.000Z';
    const leaseExpiresAt = '2027-01-01T00:02:00.000Z';
    const eligibleEventTypes = ['STOCK_INVENTORY_PURCHASED'];

    const candidates = persistence.listCandidates({ now, limit: 2, eligibleEventTypes });
    assert.deepEqual(candidates.map((row) => row.idempotency_key), ['succ_1']);

    // Mutate predecessor back to unresolved after candidate scan and before atomic claim
    db.prepare("UPDATE claim_recheck_predecessor_outbox SET status = 'failed' WHERE idempotency_key = 'pred_1'").run();

    const blockedClaim = persistence.claim({
      candidate: candidates[0],
      now,
      leaseExpiresAt,
      eligibleEventTypes,
    });
    assert.equal(blockedClaim, null, 'atomic claim must fail closed when a same-aggregate predecessor becomes unresolved');

    const unchanged = db.prepare(
      "SELECT status, attempts, lease_token, lease_expires_at FROM claim_recheck_predecessor_outbox WHERE idempotency_key = 'succ_1'"
    ).get();
    assert.deepEqual({ ...unchanged }, {
      status: 'pending',
      attempts: 0,
      lease_token: null,
      lease_expires_at: null,
    });

    // Once the predecessor returns to a terminal state, claiming the successor succeeds
    db.prepare("UPDATE claim_recheck_predecessor_outbox SET status = 'posted' WHERE idempotency_key = 'pred_1'").run();
    const claimed = persistence.claim({
      candidate: candidates[0],
      now,
      leaseExpiresAt,
      eligibleEventTypes,
    });
    assert.ok(claimed, 'successor must become claimable once predecessor is terminal again');
    assert.equal(claimed.attempts, 1);
  } finally {
    db.close();
  }
});

test('shared outbox atomic claim acquires exactly one lease and attempt and rejects duplicate active claims (#1234 AC-04.2.4)', () => {
  const { db, persistence } = createEligibilityTestOutbox('claim_single_lease_outbox', [
    { idempotencyKey: 'lease_once_1', eventType: 'STOCK_INVENTORY_PURCHASED', aggregateId: 911, status: 'pending', attempts: 0 },
  ]);
  try {
    const now = '2027-01-01T00:00:00.000Z';
    const leaseExpiresAt = '2027-01-01T00:02:00.000Z';
    const eligibleEventTypes = ['STOCK_INVENTORY_PURCHASED'];

    const [candidate] = persistence.listCandidates({ now, limit: 1, eligibleEventTypes });
    assert.ok(candidate);

    const firstClaim = persistence.claim({
      candidate,
      now,
      leaseExpiresAt,
      eligibleEventTypes,
    });
    assert.ok(firstClaim);
    assert.equal(firstClaim.attempts, 1);
    assert.ok(typeof firstClaim._leaseToken === 'string' && firstClaim._leaseToken.length > 0);
    assert.equal(firstClaim.lease_token, firstClaim._leaseToken);
    assert.equal(firstClaim.lease_expires_at, leaseExpiresAt);

    const duplicateClaim = persistence.claim({
      candidate,
      now: '2027-01-01T00:00:30.000Z',
      leaseExpiresAt: '2027-01-01T00:03:00.000Z',
      eligibleEventTypes,
    });
    assert.equal(duplicateClaim, null, 'a second claim while the lease is active must return null');

    const row = db.prepare(
      "SELECT status, attempts, lease_token, lease_expires_at FROM claim_single_lease_outbox WHERE idempotency_key = 'lease_once_1'"
    ).get();
    assert.deepEqual({ ...row }, {
      status: 'pending',
      attempts: 1,
      lease_token: firstClaim._leaseToken,
      lease_expires_at: leaseExpiresAt,
    });
  } finally {
    db.close();
  }
});

test('shared outbox preserves deterministic retry backoff, exhaustion, and permanent rejection for eligible events under filtering (#1234 AC-04.3)', async () => {
  const { db } = createEligibilityTestOutbox('retry_filtered_outbox', [
    { idempotencyKey: 'retry_excl_1', eventType: 'STOCK_INVENTORY_COST_REVALUED', aggregateId: 920 },
    { idempotencyKey: 'retry_transient_1', eventType: 'STOCK_TEST_TRANSIENT', aggregateId: 921 },
    { idempotencyKey: 'retry_perm_1', eventType: 'STOCK_TEST_PERM', aggregateId: 922 },
  ]);
  db.exec("ALTER TABLE retry_filtered_outbox ADD COLUMN effective_date TEXT NOT NULL DEFAULT '2027-01-01'");
  try {
    const t0 = new Date('2027-01-01T00:00:00.000Z');
    const eligibleEventTypes = ['STOCK_TEST_TRANSIENT', 'STOCK_TEST_PERM'];
    const firstRun = await dispatchSharedOutbox(db, {
      tableName: 'retry_filtered_outbox',
      sourceSystem: 'entry.stock',
      erpBooksBaseUrl: 'http://books.local',
      traceContext: { ledgerId: '1' },
      eligibleEventTypes,
      maxAttempts: 2,
      nowProvider: () => t0,
      randomProvider: () => 0,
      fetchImpl: async (_url, options) => {
        const key = options.headers['Idempotency-Key'];
        if (key === 'retry_perm_1') {
          return { ok: false, status: 422, json: async () => ({ code: 'VALIDATION_FAILED', error: 'Permanent rejection' }) };
        }
        return { ok: false, status: 503, json: async () => ({ error: 'Transient failure' }) };
      },
    });
    assert.equal(firstRun.failed, 1);
    assert.equal(firstRun.deadLettered, 1);

    const transientAfterFirst = db.prepare("SELECT status, attempts, next_retry_at FROM retry_filtered_outbox WHERE idempotency_key = 'retry_transient_1'").get();
    assert.equal(transientAfterFirst.status, 'failed');
    assert.equal(transientAfterFirst.attempts, 1);
    assert.ok(transientAfterFirst.next_retry_at > t0.toISOString(), 'transient failure must schedule deterministic backoff');

    const permAfterFirst = db.prepare("SELECT status, attempts FROM retry_filtered_outbox WHERE idempotency_key = 'retry_perm_1'").get();
    assert.equal(permAfterFirst.status, 'dead_letter');
    assert.equal(permAfterFirst.attempts, 1);

    // Second attempt after backoff hits maxAttempts (2) and dead-letters the eligible transient row
    const t1 = new Date(Date.parse(transientAfterFirst.next_retry_at) + 1000);
    const secondRun = await dispatchSharedOutbox(db, {
      tableName: 'retry_filtered_outbox',
      sourceSystem: 'entry.stock',
      erpBooksBaseUrl: 'http://books.local',
      traceContext: { ledgerId: '1' },
      eligibleEventTypes,
      maxAttempts: 2,
      nowProvider: () => t1,
      randomProvider: () => 0,
      fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({ error: 'Still unavailable' }) }),
    });
    assert.equal(secondRun.deadLettered, 1);
    const transientExhausted = db.prepare("SELECT status, attempts FROM retry_filtered_outbox WHERE idempotency_key = 'retry_transient_1'").get();
    assert.equal(transientExhausted.status, 'dead_letter');
    assert.equal(transientExhausted.attempts, 2);

    // Excluded row remained completely untouched across both runs
    const excluded = db.prepare("SELECT status, attempts, next_retry_at, lease_token FROM retry_filtered_outbox WHERE idempotency_key = 'retry_excl_1'").get();
    assert.deepEqual({ ...excluded }, { status: 'pending', attempts: 0, next_retry_at: null, lease_token: null });
  } finally {
    db.close();
  }
});

test('shared outbox preserves acknowledgement fencing and Stock domain callbacks under event-type filtering (#1234 AC-04.4)', async () => {
  const db = openStockDatabase(':memory:');
  try {
    db.prepare(`
      INSERT INTO stock_outbox (idempotency_key, event_type, aggregate_id, effective_date, payload_json)
      VALUES
        ('fence_excl_1', 'STOCK_INVENTORY_COST_REVALUED', 930, '2027-01-01', '{}'),
        ('fence_ok_1', 'STOCK_INVENTORY_PURCHASED', 931, '2027-01-01', '{}')
    `).run();

    const postedEvents = [];
    const t0 = new Date('2027-01-01T00:00:00.000Z');
    const eligibleEventTypes = ['STOCK_INVENTORY_PURCHASED'];

    let releaseStale;
    let signalStale;
    const staleStarted = new Promise((resolve) => { signalStale = resolve; });
    const staleHeld = new Promise((resolve) => { releaseStale = resolve; });

    const staleWorker = dispatchSharedOutbox(db, {
      tableName: 'stock_outbox',
      sourceSystem: 'entry.stock',
      erpBooksBaseUrl: 'http://books.local',
      traceContext: { ledgerId: '1' },
      eligibleEventTypes,
      leaseTtlSeconds: 5,
      nowProvider: () => t0,
      fetchImpl: async () => { signalStale(); return staleHeld; },
      onPosted: (ev, _payload, _body, ack) => { postedEvents.push({ worker: 'stale', key: ev.idempotency_key, ack }); },
    });

    await waitForOutboxSignal(staleStarted, {
      label: 'stale worker entering fetchImpl under filtering',
      diagnostics: () => db.prepare("SELECT status, attempts, lease_token FROM stock_outbox WHERE idempotency_key = 'fence_ok_1'").get(),
    });

    const freshWorker = await dispatchSharedOutbox(db, {
      tableName: 'stock_outbox',
      sourceSystem: 'entry.stock',
      erpBooksBaseUrl: 'http://books.local',
      traceContext: { ledgerId: '1' },
      eligibleEventTypes,
      leaseTtlSeconds: 5,
      nowProvider: () => new Date(t0.getTime() + 6000),
      fetchImpl: async () => ({ ok: true, status: 201, json: async () => ({ eventId: 4401, journalEntryId: 8801 }) }),
      onPosted: (ev, _payload, _body, ack) => { postedEvents.push({ worker: 'fresh', key: ev.idempotency_key, ack }); },
    });
    assert.equal(freshWorker.posted, 1);

    releaseStale({ ok: true, status: 201, json: async () => ({ eventId: 9999, journalEntryId: 9999 }) });
    const staleResult = await staleWorker;
    assert.equal(staleResult.results[0].status, 'claim_lost');

    assert.equal(postedEvents.length, 1, 'stale worker must not invoke onPosted callback');
    assert.equal(postedEvents[0].worker, 'fresh');
    assert.deepEqual(postedEvents[0].ack, { eventId: 4401, journalEntryId: 8801, idempotentReplay: false });

    const okRow = db.prepare("SELECT status, ledger_event_id, journal_entry_id, lease_token FROM stock_outbox WHERE idempotency_key = 'fence_ok_1'").get();
    assert.deepEqual({ ...okRow }, { status: 'posted', ledger_event_id: 4401, journal_entry_id: 8801, lease_token: null });

    const exclRow = db.prepare("SELECT status, attempts, ledger_event_id, journal_entry_id FROM stock_outbox WHERE idempotency_key = 'fence_excl_1'").get();
    assert.deepEqual({ ...exclRow }, { status: 'pending', attempts: 0, ledger_event_id: null, journal_entry_id: null });
  } finally {
    db.close();
  }
});
