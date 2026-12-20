import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { openInvestmentsDatabase } from '../../../apps/investments/db.js';
import { createInvestmentsService } from '../../../apps/investments/service.js';

test('Issue #110: investments sell with fee > gross (negative net settlement) posts balanced capital loss journal', () => {
  let invDb = null;
  let booksDb = null;
  try {
    invDb = openInvestmentsDatabase(':memory:');
    const invSvc = createInvestmentsService(invDb);
    booksDb = createDatabase(':memory:');
    const ledger = createLedger(booksDb);
    const eventsSvc = createLedgerEventsService(booksDb, ledger);
    const sec = invSvc.createSecurity({ ticker: 'TINY', name: 'Tiny Stock' });
    invSvc.recordBuyTrade({
      securityId: sec.id,
      tradeDate: '2026-01-10',
      units: '1',
      unitPrice: '5.00',
      feeCents: 0,
    });
    const sellRes = invSvc.recordSellTrade({
      securityId: sec.id,
      tradeDate: '2026-02-10',
      units: '1',
      unitPrice: '2.00',
      feeCents: 1000, // $10 fee > $2 gross -> netSettlementCents = -800
    });
    assert.equal(sellRes.settlement.netSettlementCents, -800);
    assert.equal(sellRes.realizedGainCents, -1300); // -800 proceeds - 500 cost basis

    const evRow = invDb
      .prepare('SELECT idempotency_key, event_type, payload_json FROM investment_events_outbox ORDER BY id DESC LIMIT 1')
      .get();
    const posted = eventsSvc.processLedgerEvent({
      idempotencyKey: evRow.idempotency_key,
      eventType: evRow.event_type,
      sourceSystem: 'entry.investments',
      verifiedModuleProducer: true,
      effectiveDate: '2026-02-10',
      payload: JSON.parse(evRow.payload_json),
    });
    assert.equal(posted.status, 'posted');
    const lines = booksDb
      .prepare('SELECT debit_cents, credit_cents FROM journal_lines WHERE entry_id = ?')
      .all(posted.journalEntryId);
    const dr = lines.reduce((s, l) => s + l.debit_cents, 0);
    const cr = lines.reduce((s, l) => s + l.credit_cents, 0);
    assert.equal(dr, cr);
    assert.equal(dr, 1300);
  } finally {
    try {
      invDb?.close();
    } finally {
      booksDb?.close();
    }
  }
});
