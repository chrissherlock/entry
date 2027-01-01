import test from 'node:test';
import assert from 'node:assert/strict';
import { openInvestmentsDatabase } from '../../../../apps/investments/db.js';
import { createInvestmentsService, InvestmentsError } from '../../../../apps/investments/service.js';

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

    let ctrl = svc.getControlBalances({ asOfDate: '2026-09-01', bookId: 'b1', ledgerId: 1 });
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
    ctrl = svc.getControlBalances({ asOfDate: '2026-10-15', bookId: 'b1', ledgerId: 1 });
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


test('Wave 0.5 investments: FIFO multi-lot partial disposal independently conserves cost basis, proceeds and realized gain', () => {
  const db = openInvestmentsDatabase(':memory:');
  const svc = createInvestmentsService(db);
  try {
    const security = svc.createSecurity({ bookId: 'wave05', ticker: 'FIFO-VEC', name: 'FIFO vector' });
    // Buy lot 1: 3 × $10.01 + $0.02 fee = $30.05 cost basis.
    const firstBuy = svc.recordBuyTrade({
      bookId: 'wave05', securityId: security.id, units: '3', unitPrice: '10.01', feeCents: 2, tradeDate: '2026-01-01',
    });
    // Buy lot 2: 2 × $12.03 + $0.03 fee = $24.09 cost basis.
    const secondBuy = svc.recordBuyTrade({
      bookId: 'wave05', securityId: security.id, units: '2', unitPrice: '12.03', feeCents: 3, tradeDate: '2026-02-01',
    });
    assert.equal(firstBuy.settlement.netSettlementCents, 3005);
    assert.equal(secondBuy.settlement.netSettlementCents, 2409);
    assert.equal(svc.getControlBalances({ asOfDate: '2026-02-28', bookId: 'wave05', ledgerId: 1 }).balances[0].subledgerBalanceCents, 5414);

    // Sell 4 × $15.07 less $0.05 fee = $60.23 net proceeds.
    // FIFO consumes lot 1 in full ($30.05), then half of lot 2:
    // $24.09 × 1/2 = $12.045 -> $12.05 (half-away); $12.04 remains.
    // Proceeds by disposed units (3:1) are $45.17 and $15.06; gains are $15.12 + $3.01.
    const sell = svc.recordSellTrade({
      bookId: 'wave05', securityId: security.id, units: '4', unitPrice: '15.07', feeCents: 5, tradeDate: '2026-03-01',
    });
    assert.equal(sell.settlement.grossCents, 6028);
    assert.equal(sell.settlement.netSettlementCents, 6023);
    assert.deepEqual(sell.disposals.map((d) => d.costBasisCents), [3005, 1205]);
    assert.deepEqual(sell.disposals.map((d) => d.proceedsCents), [4517, 1506]);
    assert.deepEqual(sell.disposals.map((d) => d.realizedGainLossCents), [1512, 301]);
    assert.equal(sell.disposals.reduce((sum, d) => sum + d.proceedsCents, 0), 6023);
    assert.equal(sell.disposals.reduce((sum, d) => sum + d.costBasisCents, 0), 4210);
    assert.equal(sell.realizedGainCents, 1813);

    // One unit remains in lot 2 with the residual $12.04 basis; no cent is lost in partial-lot rounding.
    const remainingLot = db.prepare(
      'SELECT remaining_units_scaled, remaining_cost_cents, status FROM investment_tax_lots WHERE id = ?'
    ).get(secondBuy.taxLotId);
    assert.equal(remainingLot.remaining_units_scaled, '100000000');
    assert.equal(remainingLot.remaining_cost_cents, 1204);
    assert.equal(remainingLot.status, 'OPEN');
    assert.equal(svc.getControlBalances({ asOfDate: '2026-03-31', bookId: 'wave05', ledgerId: 1 }).balances[0].subledgerBalanceCents, 1204);
  } finally {
    db.close();
  }
});

test('Wave 0.5 investments: fractional-unit FX trade vectors retain exact settlement, cost basis and disposal gain', () => {
  const db = openInvestmentsDatabase(':memory:');
  const svc = createInvestmentsService(db);
  try {
    const security = svc.createSecurity({ bookId: 'wave05-fx', ticker: 'FX-VEC', name: 'FX vector', currency: 'USD' });
    // Independent single-boundary conversion: 3.33333333 × USD 100.123456 × 1.525
    // = AUD 508.960900... -> 50,896 cents; add $9.50 fee -> $518.46 cost basis.
    const buy = svc.recordBuyTrade({
      bookId: 'wave05-fx',
      securityId: security.id,
      units: '3.33333333',
      unitPrice: '100.123456',
      fxRate: '1.525000',
      feeCents: 950,
      tradeDate: '2026-04-01',
    });
    assert.equal(buy.settlement.grossCents, 50896);
    assert.equal(buy.settlement.netSettlementCents, 51846);

    // Sell exactly one third of the lot: 1.11111111 × USD 125 × 1.5 = AUD 208.3333...
    // -> $208.33 gross; less $5.00 fee = $203.33. One-third cost basis is $172.82,
    // leaving $345.64; realized gain is $30.51.
    const sell = svc.recordSellTrade({
      bookId: 'wave05-fx',
      securityId: security.id,
      units: '1.11111111',
      unitPrice: '125',
      fxRate: '1.500000',
      feeCents: 500,
      tradeDate: '2026-05-01',
    });
    assert.equal(sell.settlement.grossCents, 20833);
    assert.equal(sell.settlement.netSettlementCents, 20333);
    assert.equal(sell.disposals[0].costBasisCents, 17282);
    assert.equal(sell.disposals[0].proceedsCents, 20333);
    assert.equal(sell.realizedGainCents, 3051);
    assert.equal(svc.getControlBalances({ asOfDate: '2026-05-31', bookId: 'wave05-fx', ledgerId: 1 }).balances[0].subledgerBalanceCents, 34564);
  } finally {
    db.close();
  }
});
