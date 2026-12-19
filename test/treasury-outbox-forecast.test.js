import test from 'node:test';
import assert from 'node:assert/strict';
import { openTreasuryDatabase } from '../apps/treasury/db.js';
import { createTreasuryService } from '../apps/treasury/service.js';
import { dispatchTreasuryOutbox } from '../apps/treasury/outbox-dispatcher.js';

test('Layer 2 Slice 2: Receipts & Payments cash forecast, variance tracking, and control-reconciliation 1.1 balances', () => {
  const db = openTreasuryDatabase(':memory:');
  const svc = createTreasuryService(db);
  try {
    svc.createAccount({
      bookId: 'book_f',
      name: 'Operating Cash',
      accountType: 'OPERATING_TRANSACTION',
      openingBalanceCents: 2000000, // $20,000
      openingDate: '2026-11-01',
    });
    // Restricted escrow is excluded from liquid cash forecast opening
    svc.createAccount({
      bookId: 'book_f',
      name: 'Statutory Escrow',
      accountType: 'ESCROW_TRUST',
      openingBalanceCents: 5000000,
      openingDate: '2026-11-01',
    });

    const fc = svc.computeCashForecast({
      bookId: 'book_f',
      asOfDate: '2026-11-15',
      scheduledInflowsCents: 800000,
      scheduledOutflowsCents: 650000,
      actualClosingCents: 2140000,
    });
    assert.equal(fc.openingClearedCents, 2000000);
    assert.equal(fc.forecastClosingCents, 2150000);
    assert.equal(fc.varianceCents, -10000);

    const ctrl = svc.getControlBalances({ asOfDate: '2026-11-15' });
    assert.equal(ctrl.moduleKey, 'entry.treasury');
    assert.equal(ctrl.balances.find((b) => b.controlAccountRole === 'CASH_AT_BANK_CLEARED').subledgerBalanceCents, 7000000);
  } finally {
    db.close();
  }
});

test('Layer 2 Slice 2: Treasury outbox dispatches posted events and dead-letters non-retryable rejections', async () => {
  const db = openTreasuryDatabase(':memory:');
  const svc = createTreasuryService(db);
  try {
    const acct = svc.createAccount({
      bookId: 'book_out',
      name: 'Main Bank',
      openingBalanceCents: 1000000,
      openingDate: '2026-11-01',
    });
    svc.recordTransaction({
      accountId: acct.id,
      txnType: 'FEE',
      amountCents: -1500,
      postedDate: '2026-11-02',
      clearingStatus: 'CLEARED',
      allowCleared: true,
      emitOutboxEvent: true,
      description: 'Monthly bank fee',
    });
    svc.recordTransaction({
      accountId: acct.id,
      txnType: 'INTEREST_CREDIT',
      amountCents: 4200,
      postedDate: '2026-11-03',
      clearingStatus: 'CLEARED',
      allowCleared: true,
      emitOutboxEvent: true,
      description: 'Savings interest',
    });

    let callIdx = 0;
    const fakeFetch = async (_url, opts) => {
      callIdx += 1;
      const body = JSON.parse(opts.body);
      assert.equal(body.sourceSystem, 'entry.treasury');
      if (callIdx === 1) {
        return { ok: true, status: 201, json: async () => ({ journalEntryId: 777 }) };
      }
      return {
        ok: false,
        status: 423,
        json: async () => ({ code: 'PERIOD_LOCKED', error: 'Period locked', details: { nonRetryable: true } }),
      };
    };

    const res = await dispatchTreasuryOutbox(db, {
      erpBooksBaseUrl: 'http://books.local',
      fetchImpl: fakeFetch,
    });
    assert.equal(res.processed, 2);
    assert.equal(res.postedCount, 1);
    assert.equal(res.deadLetterCount, 1);

    const txPosted = db.prepare('SELECT reconciliation_status AS s, journal_entry_id AS je FROM treasury_transactions WHERE txn_type = ?').get('FEE');
    assert.equal(txPosted.s, 'POSTED');
    assert.equal(txPosted.je, 777);
  } finally {
    db.close();
  }
});
