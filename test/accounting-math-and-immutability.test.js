import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../src/models/ledger/db.js';
import { createLedger } from '../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../src/models/accounting/ledger-events.js';
import { buildLinesFromPostingRule } from '../src/models/accounting/posting-rules.js';
import { computeDailyLoanAccruals } from '../apps/loans/interest-engine.js';
import { openInvestmentsDatabase } from '../apps/investments/db.js';
import { createInvestmentsService } from '../apps/investments/service.js';
import { calculateEmployeePayLine } from '../apps/payroll/gross-to-net.js';

test('Issue #109: loan interest carries forward pre-period offset balance and handles 30_360 day 31 as 0 weight', () => {
  // Pre-period offset carry-forward
  const res = computeDailyLoanAccruals({
    openingPrincipalCents: 100_000_00,
    periodStart: '2026-03-01',
    periodEnd: '2026-03-31',
    annualRateBps: 600,
    dayCountConvention: '30_360',
    treasuryDailyBalances: [
      { balanceDate: '2026-02-20', closingClearedCents: 40_000_00 },
    ],
  });
  // Pre-period $40,000 offset must carry into March 1 -> net principal $60,000
  assert.equal(res.dailyRows[0].offsetBalanceCents, 40_000_00);
  assert.equal(res.dailyRows[0].netInterestBaseCents, 60_000_00);
  // Day 31 under 30_360 must accrue 0 microcents, so 31-day March accrues exactly 30/360 of 6% on $60,000 = $300.00
  assert.equal(res.dailyRows[30].dailyInterestMicrocents, 0);
  assert.equal(res.totalCalculatedInterestCents, 300_00);
});

test('Issue #110: investments sell with fee > gross (negative net settlement) posts balanced capital loss journal', () => {
  const invDb = openInvestmentsDatabase(':memory:');
  const invSvc = createInvestmentsService(invDb);
  const booksDb = createDatabase(':memory:');
  const ledger = createLedger(booksDb);
  const eventsSvc = createLedgerEventsService(booksDb, ledger);
  try {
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
    invDb.close();
    booksDb.close();
  }
});

test('Issue #111: buildLinesFromPostingRule uses exact BigInt half-up rounding for tax split', () => {
  const lines = buildLinesFromPostingRule(
    {
      debitAccountId: 1,
      creditAccountId: 2,
      taxAccountId: 3,
      taxTreatment: 'TAX_INCLUSIVE',
      taxRateBps: 1000, // 10% GST
      taxAccountType: 'liability',
      taxAccountIsContra: false,
    },
    11000
  );
  assert.equal(lines.length, 3);
  assert.equal(lines[0].debit, '110.00');
  assert.equal(lines[1].credit, '100.00');
  assert.equal(lines[2].credit, '10.00');
});

test('Issue #112: payroll gross-to-net omits $0.00 GROSS_WAGES_EXPENSE line when grossEarningsCents is 0', () => {
  const res = calculateEmployeePayLine({
    workerId: 'W-ZERO',
    workerName: 'Zero Hours',
    ordinaryEarningsCents: 0,
    overtimeEarningsCents: 0,
    allowancesCents: 0,
  });
  assert.equal(res.grossEarningsCents, 0);
  assert.equal(res.journalSynthesis.lines.some((l) => l.role === 'GROSS_WAGES_EXPENSE'), false);
  assert.equal(res.journalSynthesis.totalDebitsCents, res.journalSynthesis.totalCreditsCents);
});

test('Issue #122: SQLite immutability triggers block out-of-band updates to posted journal core fields', () => {
  const db = createDatabase(':memory:');
  const ledger = createLedger(db);
  try {
    const accounts = ledger.listAccounts(1);
    const cash = accounts.find((a) => a.type === 'asset');
    const rev = accounts.find((a) => a.type === 'income');
    const entry = ledger.createJournalEntry(
      {
        entryDate: '2026-12-10',
        description: 'Immutable Entry',
        lines: [
          { accountId: cash.id, debit: '50.00', credit: '0' },
          { accountId: rev.id, debit: '0', credit: '50.00' },
        ],
      },
      1
    );

    assert.throws(
      () => db.prepare("UPDATE journal_entries SET description = 'Tampered' WHERE id = ?").run(entry.id),
      /immutable/i
    );
    assert.throws(
      () => db.prepare('UPDATE journal_lines SET debit_cents = 9999 WHERE entry_id = ?').run(entry.id),
      /immutable/i
    );
  } finally {
    db.close();
  }
});
