import test from 'node:test';
import assert from 'node:assert/strict';
import { openAssetsDatabase } from '../../../apps/assets/db.js';
import { createAssetsService } from '../../../apps/assets/service.js';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { openStockDatabase } from '../../../apps/stock/db.js';
import { createWarehouseEngine } from '../../../apps/stock/warehouse-engine.js';

test('#247: monthly depreciation is idempotent per asset and period with zero duplicate outbox rows', () => {
  const db = openAssetsDatabase(':memory:');
  const assets = createAssetsService(db);
  try {
    const { asset } = assets.capitalizeAsset({
      assetCode: 'FA-IDEM-01',
      name: 'CNC Router',
      costCents: 120000,
      residualValueCents: 0,
      usefulLifeMonths: 12,
      depreciationMethod: 'STRAIGHT_LINE',
    });

    const first = assets.runMonthlyDepreciation({ assetId: asset.id, periodDate: '2026-07-31' });
    assert.equal(first.depreciationCents, 10000);
    assert.equal(first.idempotentReplay, false);
    assert.equal(first.asset.accumulatedDepreciationCents, 10000);

    // Exact replay for the same period must NOT double-depreciate
    const replay = assets.runMonthlyDepreciation({ assetId: asset.id, periodDate: '2026-07-31' });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.depreciationCents, 10000);
    assert.equal(replay.asset.accumulatedDepreciationCents, 10000);
    assert.equal(replay.outboxEvent.idempotencyKey, first.outboxEvent.idempotencyKey);

    const runCount = Number(db.prepare('SELECT COUNT(*) AS c FROM asset_depreciation_runs WHERE asset_id = ?').get(asset.id).c);
    const outboxCount = Number(db.prepare("SELECT COUNT(*) AS c FROM asset_events_outbox WHERE asset_id = ? AND event_type = 'ASSET_DEPRECIATION_POSTED'").get(asset.id).c);
    assert.equal(runCount, 1);
    assert.equal(outboxCount, 1);
  } finally {
    db.close();
  }
});

test('#228: Books posts balanced multi-line ASSET_DISPOSED journals for gain, loss, disposal costs, and zero-proceeds', () => {
  const booksDb = createDatabase(':memory:');
  const ledger = createLedger(booksDb);
  const events = createLedgerEventsService(booksDb, ledger);
  try {
    const ledgerId = ledger.listLedgers()[0].id;
    const accounts = ledger.listAccounts(ledgerId);
    const cash = accounts.find((a) => a.code === '1000');
    const equip = ledger.createAccount({ code: '1510', name: 'Plant & Equipment', type: 'asset' }, ledgerId);
    const accum = ledger.createAccount({ code: '1519', name: 'Accumulated Depreciation - Plant', type: 'asset', isContra: true }, ledgerId);
    const gain = ledger.createAccount({ code: '4910', name: 'Gain on Asset Disposal', type: 'income' }, ledgerId);
    const loss = ledger.createAccount({ code: '5910', name: 'Loss on Asset Disposal', type: 'expense' }, ledgerId);

    // Case 1: Disposal at a GAIN (cost 100,000, accum 40,000 => NBV 60,000; proceeds 75,000; costs 2,000 => gain 13,000)
    const gainRes = events.processLedgerEvent({
      idempotencyKey: 'fa_disp_gain_1',
      sourceSystem: 'entry.assets',
      verifiedModuleProducer: true,
      eventType: 'ASSET_DISPOSED',
      ledgerId,
      effectiveDate: '2026-07-15',
      description: 'Dispose CNC at gain',
      payload: {
        costCents: 100000,
        accumulatedDepreciationCents: 40000,
        proceedsCents: 75000,
        disposalCostsCents: 2000,
        amountCents: 100000,
        assetAccountId: equip.id,
        accumulatedDepreciationAccountId: accum.id,
        proceedsAccountId: cash.id,
        disposalCostsAccountId: cash.id,
        gainAccountId: gain.id,
      },
    });
    assert.ok(gainRes.journalEntryId > 0);
    const gainLines = booksDb.prepare('SELECT account_id, debit_cents, credit_cents FROM journal_lines WHERE entry_id = ?').all(gainRes.journalEntryId);
    assert.equal(gainLines.reduce((s, l) => s + l.debit_cents, 0), 115000);
    assert.equal(gainLines.reduce((s, l) => s + l.credit_cents, 0), 115000);
    assert.equal(gainLines.find((l) => l.account_id === gain.id).credit_cents, 13000);

    // Case 2: Disposal at a LOSS (cost 100,000, accum 20,000 => NBV 80,000; proceeds 50,000 => loss 30,000)
    const lossRes = events.processLedgerEvent({
      idempotencyKey: 'fa_disp_loss_1',
      sourceSystem: 'entry.assets',
      verifiedModuleProducer: true,
      eventType: 'ASSET_DISPOSED',
      ledgerId,
      effectiveDate: '2026-07-16',
      description: 'Dispose van at loss',
      payload: {
        costCents: 100000,
        accumulatedDepreciationCents: 20000,
        proceedsCents: 50000,
        amountCents: 100000,
        assetAccountId: equip.id,
        accumulatedDepreciationAccountId: accum.id,
        proceedsAccountId: cash.id,
        lossAccountId: loss.id,
      },
    });
    const lossLines = booksDb.prepare('SELECT account_id, debit_cents, credit_cents FROM journal_lines WHERE entry_id = ?').all(lossRes.journalEntryId);
    assert.equal(lossLines.reduce((s, l) => s + l.debit_cents, 0), 100000);
    assert.equal(lossLines.find((l) => l.account_id === loss.id).debit_cents, 30000);

    // Case 3: Zero-proceeds fully depreciated write-off (cost 50,000, accum 50,000, proceeds 0)
    const zeroRes = events.processLedgerEvent({
      idempotencyKey: 'fa_disp_zero_1',
      sourceSystem: 'entry.assets',
      verifiedModuleProducer: true,
      eventType: 'ASSET_DISPOSED',
      ledgerId,
      effectiveDate: '2026-07-17',
      description: 'Scrap fully depreciated laptop',
      payload: {
        costCents: 50000,
        accumulatedDepreciationCents: 50000,
        proceedsCents: 0,
        amountCents: 50000,
        assetAccountId: equip.id,
        accumulatedDepreciationAccountId: accum.id,
      },
    });
    const zeroLines = booksDb.prepare('SELECT account_id, debit_cents, credit_cents FROM journal_lines WHERE entry_id = ?').all(zeroRes.journalEntryId);
    assert.equal(zeroLines.length, 2);
    assert.equal(zeroLines.find((l) => l.account_id === accum.id).debit_cents, 50000);
    assert.equal(zeroLines.find((l) => l.account_id === equip.id).credit_cents, 50000);

    // Case 4: Exact replay is idempotent (same journalEntryId)
    const replayRes = events.processLedgerEvent({
      idempotencyKey: 'fa_disp_zero_1',
      sourceSystem: 'entry.assets',
      verifiedModuleProducer: true,
      eventType: 'ASSET_DISPOSED',
      ledgerId,
      effectiveDate: '2026-07-17',
      description: 'Scrap fully depreciated laptop',
      payload: {
        costCents: 50000,
        accumulatedDepreciationCents: 50000,
        proceedsCents: 0,
        amountCents: 50000,
        assetAccountId: equip.id,
        accumulatedDepreciationAccountId: accum.id,
      },
    });
    assert.equal(replayRes.journalEntryId, zeroRes.journalEntryId);
  } finally {
    booksDb.close();
  }
});

test('#141: Stock warehouse dispatchTransfer enforces conditional transactional decrement and blocks overdraw', () => {
  const db = openStockDatabase(':memory:');
  const wh = createWarehouseEngine(db);
  try {
    const locA = wh.createLocation({ code: 'WH-A', name: 'Warehouse A' });
    const locB = wh.createLocation({ code: 'WH-B', name: 'Warehouse B' });
    wh.receiveAtLocation({ sku: 'WIDGET-01', locationId: locA.id, qty: 10, uomCode: 'EA', totalCostCents: 50000 });

    const tr1 = wh.dispatchTransfer({ sku: 'WIDGET-01', fromLocationId: locA.id, toLocationId: locB.id, qty: 7, uomCode: 'EA' });
    assert.equal(tr1.qty_base, 7);

    assert.throws(
      () => wh.dispatchTransfer({ sku: 'WIDGET-01', fromLocationId: locA.id, toLocationId: locB.id, qty: 5, uomCode: 'EA' }),
      (err) => err.code === 'INSUFFICIENT_STOCK'
    );

    const remaining = db.prepare("SELECT qty_base FROM stock_location_balances WHERE sku = 'WIDGET-01' AND location_id = ?").get(locA.id);
    assert.equal(remaining.qty_base, 3);
  } finally {
    db.close();
  }
});
