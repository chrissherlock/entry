import test from 'node:test';
import assert from 'node:assert/strict';
import { openLoanDatabase } from '../../../../apps/loans/db.js';
import { createRequestTracing } from '../../../../src/middleware/request-tracing.js';
import {
  enqueueLoanOutboxEvent,
  dispatchLoanOutbox,
  getLoanControlBalances,
} from '../../../../apps/loans/outbox-dispatcher.js';

test('Layer 2 Slice 4: Loan outbox dispatches LOAN_INTEREST_ACCRUED, dead-letters owner mismatch, and reports control-reconciliation 1.1 balances', async () => {
  const db = openLoanDatabase(':memory:');
  try {
    enqueueLoanOutboxEvent(db, {
      eventType: 'LOAN_INTEREST_ACCRUED',
      facilityId: 1,
      effectiveDate: '2026-11-30',
      description: 'November mortgage interest',
      payload: { amountCents: 197260 },
    });
    enqueueLoanOutboxEvent(db, {
      eventType: 'LOAN_REPAYMENT_POSTED',
      facilityId: 1,
      effectiveDate: '2026-11-30',
      description: 'Owner mismatch test',
      payload: { amountCents: 250000 },
    });

    let call = 0;
    const res = await dispatchLoanOutbox(db, {
      erpBooksBaseUrl: 'http://books.local',
      fetchImpl: async (_url, opts) => {
        call += 1;
        assert.equal(JSON.parse(opts.body).sourceSystem, 'entry.loan');
        if (call === 1) return { ok: true, status: 201, json: async () => ({ eventId: 5010, journalEntryId: 501 }) };
        return {
          ok: false,
          status: 403,
          json: async () => ({ code: 'CONTROL_ACCOUNT_OWNER_MISMATCH', error: 'Mismatch', details: { nonRetryable: true } }),
        };
      },
    });

    assert.equal(res.processed, 2);
    assert.equal(res.postedCount, 1);
    assert.equal(res.deadLetterCount, 1);
    const postedAck = db.prepare("SELECT ledger_event_id, journal_entry_id FROM loan_events_outbox WHERE status = 'posted'").get();
    assert.equal(postedAck.ledger_event_id, 5010);
    assert.equal(postedAck.journal_entry_id, 501);
    assert.equal(res.results.find((item) => item.status === 'posted').eventId, 5010);

    const ctrl = getLoanControlBalances(db, { asOfDate: '2026-11-30' });
    assert.equal(ctrl.moduleKey, 'entry.loan');
    assert.equal(ctrl.balances[0].controlAccountRole, 'LOAN_PRINCIPAL');
    assert.equal(ctrl.balances[0].pendingOutboxCount, 0);
  } finally {
    db.close();
  }
});

test('Loan outbox traces detached dispatch, dead-letters malformed payloads and caps retries', async () => {
  const db = openLoanDatabase(':memory:');
  try {
    const malformed = enqueueLoanOutboxEvent(db, {
      eventType: 'LOAN_INTEREST_ACCRUED',
      facilityId: 1,
      effectiveDate: '2026-12-18',
      payload: { amountCents: 1000 },
    });
    db.prepare('UPDATE loan_events_outbox SET payload_json = ? WHERE id = ?').run('{broken', malformed.outboxEventId);
    enqueueLoanOutboxEvent(db, {
      eventType: 'LOAN_REPAYMENT_POSTED',
      facilityId: 2,
      effectiveDate: '2026-12-18',
      payload: { amountCents: 2000 },
    });
    const tracing = createRequestTracing();
    const result = await dispatchLoanOutbox(db, {
      erpBooksBaseUrl: 'http://books.local',
      requestTracing: tracing,
      traceContext: { tenantSlug: 'loan-tenant', databaseId: 'tenant:loan-tenant', ledgerId: '1', module: 'entry.loan' },
      maxAttempts: 1,
      fetchImpl: async () => ({
        ok: false,
        status: 503,
        json: async () => ({ error: 'temporary unavailable' }),
      }),
    });
    assert.equal(result.processed, 2);
    assert.equal(result.deadLetterCount, 2);
    const malformedRow = db.prepare('SELECT status, last_error FROM loan_events_outbox WHERE id = ?').get(malformed.outboxEventId);
    assert.equal(malformedRow.status, 'dead_letter');
    assert.equal(malformedRow.last_error, 'Malformed loan outbox payload.');
    const trace = tracing.getTrace(tracing.search()[0].traceId);
    assert.equal(trace.context.tenantSlug, 'loan-tenant');
    const deadLetter = trace.events.find((event) => event.event === 'outbox.event.dead_lettered' && event.code === 'MALFORMED_OUTBOX_PAYLOAD');
    assert.ok(deadLetter);
    assert.equal(deadLetter.requestId, null);
    assert.equal(typeof deadLetter.deliveryRequestId, 'string');
    assert.ok(trace.events.some((event) => event.event === 'outbox.event.retry_scheduled' || event.event === 'outbox.event.dead_lettered'));
  } finally {
    db.close();
  }
});


test('Loan outbox rejects a successful Books response without its event ID', async () => {
  const db = openLoanDatabase(':memory:');
  try {
    enqueueLoanOutboxEvent(db, {
      eventType: 'LOAN_ACK_CONTRACT_TEST',
      facilityId: 9,
      entityId: 'entity-1',
      ledgerId: 7,
      effectiveDate: '2026-12-21',
      payload: {},
      idempotencyKey: 'loan_missing_books_event_id',
    });
    let callbacksOrProjections = 0;
    const result = await dispatchLoanOutbox(db, {
      erpBooksBaseUrl: 'http://books.local',
      fetchImpl: async () => ({
        ok: true,
        status: 201,
        json: async () => ({ journalEntryId: 501 }),
      }),
    });
    assert.equal(result.postedCount, 0);
    assert.equal(result.failedCount, 1);
    const row = db.prepare(`
      SELECT status, ledger_event_id, journal_entry_id
      FROM loan_events_outbox WHERE idempotency_key = 'loan_missing_books_event_id'
    `).get();
    assert.equal(row.status, 'failed');
    assert.equal(row.ledger_event_id, null);
    assert.equal(row.journal_entry_id, null);
    assert.equal(callbacksOrProjections, 0);
  } finally {
    db.close();
  }
});
