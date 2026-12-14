import test from 'node:test';
import assert from 'node:assert/strict';
import { openLoanDatabase } from '../apps/loans/db.js';
import {
  enqueueLoanOutboxEvent,
  dispatchLoanOutbox,
  getLoanControlBalances,
} from '../apps/loans/outbox-dispatcher.js';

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
        if (call === 1) return { ok: true, status: 201, json: async () => ({ journalEntryId: 501 }) };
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

    const ctrl = getLoanControlBalances(db, { asOfDate: '2026-11-30' });
    assert.equal(ctrl.moduleKey, 'entry.loan');
    assert.equal(ctrl.balances[0].controlAccountRole, 'LOAN_PRINCIPAL');
    assert.equal(ctrl.balances[0].pendingOutboxCount, 0);
  } finally {
    db.close();
  }
});
