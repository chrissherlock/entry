import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { computeControlAccountTieOut } from '../../../src/models/ledger/control-accounts.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { openInvestmentsDatabase } from '../../../apps/investments/db.js';
import { createInvestmentsService } from '../../../apps/investments/service.js';

test('#78: computeControlAccountTieOut uses + pendingOutboxNetCents for TIMING_DIFFERENCE', async () => {
  const db = createDatabase(':memory:');
  try {
    const ledger = createLedger(db);
    const l = ledger.listLedgers()[0];
    const invAcc = ledger.createAccount(
      { code: '1450', name: 'Investment Holdings', type: 'asset', subtype: 'long_term_investment' },
      l.id
    );
    db.prepare(
      "UPDATE accounts SET is_control_account = 1, owner_module_key = 'entry.investments' WHERE id = ?"
    ).run(invAcc.id);

    // GL balance = 0, Subledger = 100000 ($1,000), Pending Outbox = +100000 -> TIMING_DIFFERENCE with $0 unexplained
    const report = await computeControlAccountTieOut(db, {
      ledgerId: l.id,
      asOfDate: '2026-12-15',
      fetchSubledgerBalances: async (modKey) => {
        assert.equal(modKey, 'entry.investments');
        return {
          asOfDate: '2026-12-15',
          moduleKey: 'entry.investments',
          balances: [
            {
              controlAccountRole: 'INVESTMENT_PORTFOLIO_COST',
              subledgerBalanceCents: 100000,
              pendingOutboxCount: 1,
              pendingOutboxNetCents: 100000,
            },
          ],
        };
      },
    });
    assert.equal(report.items.length, 1);
    assert.equal(report.items[0].varianceCents, -100000);
    assert.equal(report.items[0].unexplainedVarianceCents, 0);
    assert.equal(report.items[0].status, 'TIMING_DIFFERENCE');
  } finally {
    db.close();
  }
});

test('#78 & #79: Investments reconstructs historical asOfDate cost basis and posts BUY/SELL with realized gain', () => {
  const invDb = openInvestmentsDatabase(':memory:');
  const booksDb = createDatabase(':memory:');
  try {
    const invSvc = createInvestmentsService(invDb);
    const ledger = createLedger(booksDb);
    const l = ledger.listLedgers()[0];
    const invAcc = ledger.createAccount(
      { code: '1450', name: 'Investment Holdings', type: 'asset', subtype: 'long_term_investment' },
      l.id
    );
    const gainAcc = ledger.createAccount(
      { code: '4900', name: 'Realized Capital Gain', type: 'income', subtype: 'non_operating_revenue' },
      l.id
    );
    const cashAcc = ledger.listAccounts(l.id).find((a) => a.type === 'asset' && /cash|bank/i.test(a.name));
    assert.ok(cashAcc);

    const sec = invSvc.createSecurity({ ticker: 'VAS', name: 'Vanguard AU Shares', exchangeCode: 'ASX', currency: 'AUD' });

    // Buy 10 units @ $100 = $1,000 on 2026-07-01
    const buy = invSvc.recordBuyTrade({
      securityId: sec.id,
      units: '10',
      unitPrice: '100',
      tradeDate: '2026-07-01',
      settlementDate: '2026-07-01',
      emitOutbox: true,
    });
    assert.equal(buy.settlement.netSettlementCents, 100000);

    // Sell 4 units @ $125 = $500 proceeds (cost basis $400, realized gain $100) on 2026-08-01
    const sell = invSvc.recordSellTrade({
      securityId: sec.id,
      units: '4',
      unitPrice: '125',
      tradeDate: '2026-08-01',
      settlementDate: '2026-08-01',
      emitOutbox: true,
    });
    assert.equal(sell.realizedGainCents, 10000);

    // #78: Historical asOfDate BEFORE the sell must show full $1,000 cost basis, NOT $600
    const beforeSell = invSvc.getControlBalances({ asOfDate: '2026-07-15', bookId: 'default', ledgerId: 1 });
    assert.equal(beforeSell.balances[0].subledgerBalanceCents, 100000);
    // After the sell must show $600 cost basis
    const afterSell = invSvc.getControlBalances({ asOfDate: '2026-08-15', bookId: 'default', ledgerId: 1 });
    assert.equal(afterSell.balances[0].subledgerBalanceCents, 60000);

    // #79 / #1208: Outbox emits canonical INVESTMENT_TRADE_BUY and INVESTMENT_TRADE_SELL and posts balanced multi-line GL entries
    const outboxRows = invDb.prepare('SELECT * FROM investment_events_outbox ORDER BY id ASC').all();
    assert.equal(outboxRows[0].event_type, 'INVESTMENT_TRADE_BUY');
    assert.equal(outboxRows[1].event_type, 'INVESTMENT_TRADE_SELL');

    const leSvc = createLedgerEventsService(booksDb, ledger);
    const buyPost = leSvc.processLedgerEvent({
      idempotencyKey: outboxRows[0].idempotency_key,
      eventType: outboxRows[0].event_type,
      sourceSystem: 'entry.investments',
      verifiedModuleProducer: true,
      ledgerId: l.id,
      effectiveDate: outboxRows[0].effective_date,
      payload: JSON.parse(outboxRows[0].payload_json),
    });
    assert.ok(buyPost.journalEntryId > 0);

    const sellPost = leSvc.processLedgerEvent({
      idempotencyKey: outboxRows[1].idempotency_key,
      eventType: outboxRows[1].event_type,
      sourceSystem: 'entry.investments',
      verifiedModuleProducer: true,
      ledgerId: l.id,
      effectiveDate: outboxRows[1].effective_date,
      payload: JSON.parse(outboxRows[1].payload_json),
    });
    assert.ok(sellPost.journalEntryId > 0);

    // Verify GL balances: Investment Holdings = $600 ($1000 Dr - $400 Cr), Realized Capital Gain = $100 Cr
    const refreshed = ledger.listAccounts(l.id);
    assert.equal(refreshed.find((a) => a.id === invAcc.id).balanceCents, 60000);
    assert.equal(refreshed.find((a) => a.id === gainAcc.id).balanceCents, 10000);
  } finally {
    invDb.close();
    booksDb.close();
  }
});
