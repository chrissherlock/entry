import test from 'node:test';
import assert from 'node:assert/strict';
import { openLeasingDatabase } from '../../../../apps/leasing/db.js';
import {
  dispatchLeasingOutbox,
  replayRejectedOutboxEvent,
  createCorrectedOutboxEvent,
  getOutboxRecoverySummary,
} from '../../../../apps/leasing/outbox-dispatcher.js';

function insertOutboxRow(db, overrides = {}) {
  const key = overrides.idempotencyKey || `lease_outbox_test_${overrides.eventType || 'default'}`;
  const info = db
    .prepare(`
      INSERT INTO outbox_events (
        idempotency_key, event_type, entity_id, ledger_id,
        effective_date, external_ref, description, payload_json, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      key,
      overrides.eventType || 'lease.payment_due',
      overrides.entityId || 'default',
      overrides.ledgerId || 1,
      overrides.effectiveDate || '2026-07-15',
      overrides.externalRef || 'LEASE-001',
      overrides.description || 'Monthly lease payment',
      JSON.stringify(overrides.payload || { amountCents: 150000 }),
      overrides.status || 'pending'
    );
  return { id: Number(info.lastInsertRowid), idempotencyKey: key };
}

test('#65: Timeout-after-commit and duplicate delivery replay safely with zero duplicate journals', async () => {
  const db = openLeasingDatabase(':memory:');
  try {
    const { id, idempotencyKey } = insertOutboxRow(db);

    // Simulate Books ledger-events store keyed by Idempotency-Key
    const committedJournals = new Map();
    let nextJeId = 500;
    let callCount = 0;

    const fetchTimeoutThenSuccess = async (_url, opts) => {
      callCount += 1;
      const key = opts.headers['Idempotency-Key'];
      if (!committedJournals.has(key)) {
        committedJournals.set(key, ++nextJeId);
      }
      if (callCount === 1) {
        // Simulate network timeout AFTER Books already committed
        throw new Error('ETIMEDOUT: socket hang up after commit');
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          eventId: committedJournals.get(key) + 100000,
          journalEntryId: committedJournals.get(key),
          idempotentReplay: true,
        }),
      };
    };

    // Attempt 1: network timeout -> retryable 'failed' with next_retry_at set
    const r1 = await dispatchLeasingOutbox(db, {
      erpBooksBaseUrl: 'http://books.local',
      fetchImpl: fetchTimeoutThenSuccess,
    });
    assert.equal(r1.failed, 1);
    assert.equal(r1.deadLettered, 0);

    // Force next_retry_at into the past to trigger retry immediately
    db.prepare('UPDATE outbox_events SET next_retry_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', id);

    // Attempt 2: retry sends identical Idempotency-Key -> Books returns idempotentReplay: true, same JE ID
    const r2 = await dispatchLeasingOutbox(db, {
      erpBooksBaseUrl: 'http://books.local',
      fetchImpl: fetchTimeoutThenSuccess,
    });
    assert.equal(r2.posted, 1);
    assert.equal(r2.results[0].idempotentReplay, true);
    assert.equal(r2.results[0].journalEntryId, 501);
    assert.equal(committedJournals.size, 1, 'Must never create duplicate journals on timeout-after-commit');

    // Re-dispatching does nothing (already posted)
    const r3 = await dispatchLeasingOutbox(db, {
      erpBooksBaseUrl: 'http://books.local',
      fetchImpl: fetchTimeoutThenSuccess,
    });
    assert.equal(r3.processed, 0);

    const summary = getOutboxRecoverySummary(db);
    assert.equal(summary.countsByState.posted, 1);
    assert.equal(summary.reconciled[0].journalEntryId, 501);
    assert.equal(summary.reconciled[0].ledgerEventId, 100501);
    assert.equal(summary.reconciled[0].idempotencyKey, idempotencyKey);
  } finally {
    db.close();
  }
});

test('#65: Permanent rejection (missing posting rule), rule fix, and controlled replay preserve original payload & idempotency key', async () => {
  const db = openLeasingDatabase(':memory:');
  try {
    const { id, idempotencyKey } = insertOutboxRow(db, {
      eventType: 'lease.custom_fee',
      payload: { amountCents: 25000, feeType: 'ADMIN' },
    });

    let ruleConfigured = false;
    const seenKeys = [];
    const fetchRuleCheck = async (_url, opts) => {
      seenKeys.push(opts.headers['Idempotency-Key']);
      if (!ruleConfigured) {
        return {
          ok: false,
          status: 422,
          json: async () => ({
            error: 'No active posting rule matches lease.custom_fee',
            code: 'UNMAPPED_EVENT_TYPE',
            details: { nonRetryable: true },
          }),
        };
      }
      return {
        ok: true,
        status: 201,
        json: async () => ({ eventId: 7770, journalEntryId: 777 }),
      };
    };

    // Attempt 1: permanently rejected -> dead_letter with http_status & rejection_code persisted
    const r1 = await dispatchLeasingOutbox(db, { erpBooksBaseUrl: 'http://books.local', fetchImpl: fetchRuleCheck });
    assert.equal(r1.deadLettered, 1);
    const deadRow = db.prepare('SELECT status, http_status, rejection_code, next_retry_at, payload_json FROM outbox_events WHERE id = ?').get(id);
    assert.equal(deadRow.status, 'dead_letter');
    assert.equal(deadRow.http_status, 422);
    assert.equal(deadRow.rejection_code, 'UNMAPPED_EVENT_TYPE');
    assert.equal(deadRow.next_retry_at, null);

    // Authorized user configures the missing posting rule in Books, then triggers controlled replay
    ruleConfigured = true;
    const replayRes = replayRejectedOutboxEvent(db, id, {
      actorId: 'matthew',
      reason: 'Configured posting rule for lease.custom_fee in Entry.Books',
    });
    assert.equal(replayRes.status, 'replayed');
    assert.equal(replayRes.replayCount, 1);

    const r2 = await dispatchLeasingOutbox(db, { erpBooksBaseUrl: 'http://books.local', fetchImpl: fetchRuleCheck });
    assert.equal(r2.posted, 1);
    assert.equal(r2.results[0].journalEntryId, 777);
    assert.deepEqual(seenKeys, [idempotencyKey, idempotencyKey], 'Replay must preserve identical Idempotency-Key');

    const postedRow = db.prepare('SELECT payload_json, journal_entry_id, replay_count FROM outbox_events WHERE id = ?').get(id);
    assert.equal(postedRow.payload_json, deadRow.payload_json, 'Original payload must remain immutable');
    assert.equal(postedRow.journal_entry_id, 777);
    assert.equal(postedRow.replay_count, 1);
  } finally {
    db.close();
  }
});

test('#65: Locked-period rejection blocks silent date mutation and requires authorized linked correction superseding original', async () => {
  const db = openLeasingDatabase(':memory:');
  try {
    const { id } = insertOutboxRow(db, {
      effectiveDate: '2026-06-30',
      payload: { amountCents: 99000 },
    });

    const fetchLocked = async () => ({
      ok: false,
      status: 409,
      json: async () => ({
        error: 'Accounting period 2026-06 is locked.',
        code: 'PERIOD_LOCKED',
      }),
    });

    const r1 = await dispatchLeasingOutbox(db, { erpBooksBaseUrl: 'http://books.local', fetchImpl: fetchLocked });
    assert.equal(r1.deadLettered, 1);

    // Direct replay without confirmPeriodReopened is blocked
    assert.throws(
      () => replayRejectedOutboxEvent(db, id, { actorId: 'matthew' }),
      (err) => err.code === 'LOCKED_PERIOD_REPLAY_REQUIRES_REOPEN'
    );

    // Changing effectiveDate without explicit authorizeLockedPeriodAdjustment is blocked
    assert.throws(
      () =>
        createCorrectedOutboxEvent(db, id, {
          effectiveDate: '2026-07-01',
          reason: 'Moving entry into open July period after June close',
          actorId: 'matthew',
          authorizeLockedPeriodAdjustment: false,
        }),
      (err) => err.code === 'LOCKED_PERIOD_ADJUSTMENT_AUTHORIZATION_REQUIRED'
    );

    // Explicit authorized linked correction supersedes original without erasing it
    const corr = createCorrectedOutboxEvent(db, id, {
      effectiveDate: '2026-07-01',
      reason: 'Controller authorized prior-period catch-up in open July period',
      actorId: 'controller_jane',
      authorizeLockedPeriodAdjustment: true,
    });
    assert.equal(corr.originalStatus, 'corrected');
    assert.ok(corr.correctedEventId > id);

    const origRow = db.prepare('SELECT status, effective_date, superseded_by_event_id, payload_json FROM outbox_events WHERE id = ?').get(id);
    assert.equal(origRow.status, 'corrected');
    assert.equal(origRow.effective_date, '2026-06-30', 'Original effective_date must remain untouched');
    assert.equal(origRow.superseded_by_event_id, corr.correctedEventId);

    const newRow = db.prepare('SELECT status, effective_date, corrects_event_id FROM outbox_events WHERE id = ?').get(corr.correctedEventId);
    assert.equal(newRow.status, 'pending');
    assert.equal(newRow.effective_date, '2026-07-01');
    assert.equal(newRow.corrects_event_id, id);

    // Superseded original can no longer be replayed
    assert.throws(
      () => replayRejectedOutboxEvent(db, id, { actorId: 'controller_jane', confirmPeriodReopened: true }),
      (err) => err.code === 'OUTBOX_EVENT_SUPERSEDED'
    );

    const summary = getOutboxRecoverySummary(db);
    assert.equal(summary.countsByState.corrected, 1);
    assert.equal(summary.countsByState.pending, 1);
    assert.equal(summary.correctedChains.length, 2);
  } finally {
    db.close();
  }
});

test('#65: Expired worker leases are reclaimed cleanly by a subsequent worker', async () => {
  const db = openLeasingDatabase(':memory:');
  try {
    const { id } = insertOutboxRow(db);

    // Simulate crashed worker holding an expired lease
    db.prepare(`
      UPDATE outbox_events
      SET status = 'leased', leased_by = 'dead_worker_1',
          leased_at = '2020-01-01T00:00:00.000Z', lease_expires_at = '2020-01-01T00:01:00.000Z'
      WHERE id = ?
    `).run(id);

    const r = await dispatchLeasingOutbox(db, {
      erpBooksBaseUrl: 'http://books.local',
      workerId: 'healthy_worker_2',
      fetchImpl: async () => ({
        ok: true,
        status: 201,
        json: async () => ({ eventId: 9010, journalEntryId: 901 }),
      }),
    });
    assert.equal(r.posted, 1);
    assert.equal(r.workerId, 'healthy_worker_2');
    assert.equal(r.results[0].journalEntryId, 901);
    assert.equal(r.results[0].ledgerEventId, 9010);
  } finally {
    db.close();
  }
});


test('leasing outbox persists the authoritative Books ledger event ID with its journal acknowledgement', async () => {
  const db = openLeasingDatabase(':memory:');
  try {
    db.prepare(`
      INSERT INTO outbox_events (
        idempotency_key, event_type, entity_id, ledger_id, effective_date, payload_json
      ) VALUES ('lease_books_event_ack_1', 'LEASE_NOVATED_OPENING_RECORDED', 'entity-1', 7, '2026-12-21', '{}')
    `).run();

    const result = await dispatchLeasingOutbox(db, {
      erpBooksBaseUrl: 'http://books.local',
      fetchImpl: async () => ({
        ok: true,
        status: 201,
        json: async () => ({ eventId: 741, journalEntryId: 912, status: 'posted' }),
      }),
    });

    assert.equal(result.posted, 1);
    assert.equal(result.results[0].ledgerEventId, 741);
    const row = db.prepare(`
      SELECT status, ledger_event_id, journal_entry_id
      FROM outbox_events WHERE idempotency_key = 'lease_books_event_ack_1'
    `).get();
    assert.equal(row.status, 'posted');
    assert.equal(row.ledger_event_id, 741);
    assert.equal(row.journal_entry_id, 912);
  } finally {
    db.close();
  }
});

test('Leasing outbox retries mint a fresh per-attempt X-Request-Id while preserving Idempotency-Key', async () => {
  const db = openLeasingDatabase(':memory:');
  try {
    const { id, idempotencyKey } = insertOutboxRow(db, {
      idempotencyKey: 'lease_retry_fresh_req_id',
    });
    const seenRequestIds = [];
    const seenIdempotencyKeys = [];
    let attempt = 0;

    const fetchImpl = async (_url, opts) => {
      attempt += 1;
      seenRequestIds.push(opts.headers['X-Request-Id']);
      seenIdempotencyKeys.push(opts.headers['Idempotency-Key']);
      if (attempt === 1) {
        throw new Error('ETIMEDOUT: transient network error');
      }
      return {
        ok: true,
        status: 201,
        json: async () => ({ eventId: 10999, journalEntryId: 999 }),
      };
    };

    const r1 = await dispatchLeasingOutbox(db, { erpBooksBaseUrl: 'http://books.local', fetchImpl });
    assert.equal(r1.failed, 1);
    db.prepare('UPDATE outbox_events SET next_retry_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', id);
    const r2 = await dispatchLeasingOutbox(db, { erpBooksBaseUrl: 'http://books.local', fetchImpl });
    assert.equal(r2.posted, 1);

    assert.equal(seenIdempotencyKeys.length, 2);
    assert.deepEqual(seenIdempotencyKeys, [idempotencyKey, idempotencyKey]);
    assert.equal(seenRequestIds.length, 2);
    assert.notEqual(seenRequestIds[0], seenRequestIds[1], 'Each delivery attempt must use a distinct X-Request-Id');
  } finally {
    db.close();
  }
});


test('Leasing outbox rejects a successful Books response without its event ID', async () => {
  const db = openLeasingDatabase(':memory:');
  try {
    insertOutboxRow(db, { idempotencyKey: 'lease_missing_books_event_id' });
    const result = await dispatchLeasingOutbox(db, {
      erpBooksBaseUrl: 'http://books.local',
      fetchImpl: async () => ({
        ok: true,
        status: 201,
        json: async () => ({ journalEntryId: 991 }),
      }),
    });
    assert.equal(result.posted, 0);
    assert.equal(result.failed, 1);
    const row = db.prepare(`
      SELECT status, ledger_event_id, journal_entry_id
      FROM outbox_events WHERE idempotency_key = 'lease_missing_books_event_id'
    `).get();
    assert.equal(row.status, 'failed');
    assert.equal(row.ledger_event_id, null);
    assert.equal(row.journal_entry_id, null);
  } finally {
    db.close();
  }
});


test('shared Leasing dispatcher fences a stale worker after an expired lease is reclaimed', async () => {
  const db = openLeasingDatabase(':memory:');
  try {
    const { id } = insertOutboxRow(db, { idempotencyKey: 'lease_shared_fencing_1' });
    let releaseOldWorker;
    let oldWorkerStarted;
    const oldStarted = new Promise((resolve) => { oldWorkerStarted = resolve; });
    const oldGate = new Promise((resolve) => { releaseOldWorker = resolve; });

    const oldDispatch = dispatchLeasingOutbox(db, {
      erpBooksBaseUrl: 'http://books.local',
      workerId: 'old-worker',
      fetchImpl: async () => {
        oldWorkerStarted();
        await oldGate;
        return { ok: true, status: 201, json: async () => ({ eventId: 9101, journalEntryId: 911 }) };
      },
    });

    await oldStarted;
    db.prepare('UPDATE outbox_events SET lease_expires_at = ? WHERE id = ?')
      .run('2000-01-01T00:00:00.000Z', id);

    const reclaimed = await dispatchLeasingOutbox(db, {
      erpBooksBaseUrl: 'http://books.local',
      workerId: 'new-worker',
      fetchImpl: async () => ({
        ok: true,
        status: 201,
        json: async () => ({ eventId: 9202, journalEntryId: 922 }),
      }),
    });
    assert.equal(reclaimed.posted, 1);
    assert.equal(reclaimed.workerId, 'new-worker');

    releaseOldWorker();
    const stale = await oldDispatch;
    assert.equal(stale.results[0].status, 'claim_lost');
    const row = db.prepare('SELECT status, ledger_event_id, journal_entry_id, lease_token FROM outbox_events WHERE id = ?').get(id);
    assert.equal(row.status, 'posted');
    assert.equal(row.ledger_event_id, 9202);
    assert.equal(row.journal_entry_id, 922);
    assert.equal(row.lease_token, null);
  } finally {
    db.close();
  }
});
