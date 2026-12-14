import test from 'node:test';
import assert from 'node:assert/strict';
import { openInvestmentsDatabase } from '../apps/investments/db.js';
import { createInvestmentsService, InvestmentsError } from '../apps/investments/service.js';

test('Layer 4 Slice 2: Stage 1 MVP buy -> FIFO partial sell conserves exact cents and ties out control balance', () => {
  const db = openInvestmentsDatabase(':memory:');
  const svc = createInvestmentsService(db);
  try {
    const vas = svc.createSecurity({ bookId: 'b1', ticker: 'VAS', name: 'Vanguard AU Shares ETF', assetClass: 'ETF' });

    // Lot 1: Buy 10 units @ $100.00 + $10.00 fee = $1,010.00 (101000 cents)
    svc.recordBuyTrade({
      bookId: 'b1',
      securityId: vas.id,
      units: '10',
      unitPrice: '100',
      feeCents: 1000,
      tradeDate: '2026-07-01',
    });
    // Lot 2: Buy 10 units @ $110.00 + $10.00 fee = $1,110.00 (111000 cents)
    svc.recordBuyTrade({
      bookId: 'b1',
      securityId: vas.id,
      units: '10',
      unitPrice: '110',
      feeCents: 1000,
      tradeDate: '2026-08-01',
    });

    let ctrl = svc.getControlBalances({ asOfDate: '2026-09-01' });
    assert.equal(ctrl.balances[0].subledgerBalanceCents, 212000);

    // Sell 15 units @ $120.00 - $10.00 fee = $1,790.00 net proceeds (179000 cents)
    // FIFO consumes all 10 of Lot 1 ($1,010 cost) + 5 of Lot 2 ($555 cost) = $1,565 total cost -> $225 realized gain!
    const sell = svc.recordSellTrade({
      bookId: 'b1',
      securityId: vas.id,
      units: '15',
      unitPrice: '120',
      feeCents: 1000,
      tradeDate: '2026-10-01',
    });
    assert.equal(sell.disposals.length, 2);
    assert.equal(sell.realizedGainCents, 22500);
    assert.equal(
      sell.disposals.reduce((s, d) => s + d.proceedsCents, 0),
      179000
    );

    // Remaining open portfolio cost basis = 5 units of Lot 2 = $555.00 (55500 cents)
    ctrl = svc.getControlBalances({ asOfDate: '2026-10-15' });
    assert.equal(ctrl.balances[0].subledgerBalanceCents, 55500);
    assert.equal(ctrl.balances[0].openLotCount, 1);

    // Overselling remaining 5 units blocked cleanly
    assert.throws(
      () => svc.recordSellTrade({ bookId: 'b1', securityId: vas.id, units: '6', unitPrice: '120' }),
      (err) => err instanceof InvestmentsError && err.code === 'INSUFFICIENT_UNITS'
    );
  } finally {
    db.close();
  }
});
