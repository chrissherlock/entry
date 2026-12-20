import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';

test('Issues #114 & #116: canonical key-sorted payload hash allows key-reordered replay and unmapped events fail fast', () => {
  let db = null;
  try {
    db = createDatabase(':memory:');
    const ledger = createLedger(db);
    const svc = createLedgerEventsService(db, ledger);
    const res1 = svc.processLedgerEvent({
      idempotencyKey: 'canon-key-1',
      eventType: 'TREASURY_BANK_FEE_POSTED',
      sourceSystem: 'entry.treasury',
      verifiedModuleProducer: true,
      effectiveDate: '2026-12-10',
      payload: { amountCents: 1500, reference: 'FEE-1', meta: { b: 2, a: 1 } },
    });
    assert.equal(res1.status, 'posted');
    assert.equal(res1.idempotentReplay, false);

    // Same payload with keys in different order must replay cleanly (not 409)
    const res2 = svc.processLedgerEvent({
      idempotencyKey: 'canon-key-1',
      eventType: 'TREASURY_BANK_FEE_POSTED',
      sourceSystem: 'entry.treasury',
      verifiedModuleProducer: true,
      effectiveDate: '2026-12-10',
      payload: { meta: { a: 1, b: 2 }, reference: 'FEE-1', amountCents: 1500 },
    });
    assert.equal(res2.idempotentReplay, true);
    assert.equal(res2.journalEntryId, res1.journalEntryId);

    // Unknown event type fails fast with 422 UNMAPPED_EVENT_TYPE
    assert.throws(
      () =>
        svc.processLedgerEvent({
          idempotencyKey: 'unmapped-1',
          eventType: 'MYSTERY_UNMAPPED_EVENT',
          sourceSystem: 'entry.treasury',
          effectiveDate: '2026-12-10',
          payload: { amountCents: 1000 },
        }),
      (err) => err.status === 422 && err.code === 'UNMAPPED_EVENT_TYPE'
    );
  } finally {
    db?.close();
  }
});
