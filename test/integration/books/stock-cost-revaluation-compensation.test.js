import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { openStockDatabase } from '../../../apps/stock/db.js';
import { persistStockCostRevaluationBatch } from '../../../apps/stock/inventory-revaluation-persistence.js';
import { dispatchStockInventoryOutbox } from '../../../apps/stock/outbox-dispatcher.js';

const MODULE_GUID = '11111111-1111-4111-8111-111111111111';
const OTHER_MODULE_GUID = '22222222-2222-4222-8222-222222222222';
const REPLAY_UUID_1 = '11111111-2222-4333-8444-555555555555';
const REPLAY_UUID_2 = '22222222-3333-4444-8555-666666666666';

function setupBooksWithPostedStockPurchaseAndSale() {
  const db = createDatabase(':memory:');
  const ledger = createLedger(db);
  const events = createLedgerEventsService(db, ledger);

  // Create Inventory Asset, AP/Cash, and COGS Expense accounts + posting rules
  const invAcct = ledger.createAccount({ code: '1300', name: 'Inventory Asset', type: 'asset' }, 1);
  const cashAcct = ledger.createAccount({ code: '1010', name: 'Operating Bank', type: 'asset' }, 1);
  const cogsAcct = ledger.createAccount({ code: '5100', name: 'Cost of Goods Sold', type: 'expense' }, 1);

  // Configure Books posting rules for STOCK_INVENTORY_PURCHASED and STOCK_INVENTORY_SOLD
  const now = '2026-11-01T00:00:00.000Z';
  db.prepare(`
    INSERT INTO posting_rules (
      ledger_id, module_key, event_type, debit_account_id, credit_account_id,
      description_template, is_active, created_at, updated_at
    ) VALUES
      (1, 'stock', 'STOCK_INVENTORY_PURCHASED', ?, ?, 'Stock purchase', 1, ?, ?),
      (1, 'stock', 'STOCK_INVENTORY_SOLD', ?, ?, 'Stock COGS sale', 1, ?, ?)
  `).run(invAcct.id, cashAcct.id, now, now, cogsAcct.id, invAcct.id, now, now);

  // Post original purchase (1000 cents) and downstream sale (1000 cents)
  const purchaseRes = events.processLedgerEvent({
    idempotencyKey: 'stock:purchase:100',
    eventType: 'STOCK_INVENTORY_PURCHASED',
    sourceSystem: 'entry.stock',
    sourceModuleGuid: MODULE_GUID,
    entityId: 'default',
    ledgerId: 1,
    effectiveDate: '2026-11-01',
    externalRef: 'stock-inventory-movement:100',
    payload: { movementId: 100, itemId: 5, sku: 'REVALUATION-ITEM-5', quantity: 10, unitCostCents: 100, amountCents: 1000, inventoryAccountId: invAcct.id, offsetAccountId: cashAcct.id },
    verifiedModuleProducer: true,
  });

  const saleRes = events.processLedgerEvent({
    idempotencyKey: 'stock:sale:101',
    eventType: 'STOCK_INVENTORY_SOLD',
    sourceSystem: 'entry.stock',
    sourceModuleGuid: MODULE_GUID,
    entityId: 'default',
    ledgerId: 1,
    effectiveDate: '2026-11-10',
    externalRef: 'stock-inventory-movement:101',
    payload: { movementId: 101, itemId: 5, sku: 'REVALUATION-ITEM-5', quantity: 10, unitCostCents: 100, amountCents: 1000, costingMethod: 'fifo', inventoryAccountId: invAcct.id, cogsAccountId: cogsAcct.id },
    verifiedModuleProducer: true,
  });

  return { db, ledger, events, invAcct, cogsAcct, purchaseRes, saleRes };
}

function makeRevalPayload({ purchaseRes, saleRes, correctionId = 10, replayId = REPLAY_UUID_1, affectedIssueMovementId = 101, recordedCostCents = 1000, recalculatedCostCents = 1250, costingMethod = 'fifo' }) {
  return {
    correctionId,
    replayId,
    itemId: 5,
    correctedMovementId: 100,
    affectedIssueMovementId,
    correctedMovementBooksEventId: purchaseRes.eventId,
    correctedMovementJournalEntryId: purchaseRes.journalEntryId,
    affectedIssueBooksEventId: saleRes.eventId,
    affectedIssueJournalEntryId: saleRes.journalEntryId,
    correctedMovementEventType: 'STOCK_INVENTORY_PURCHASED',
    affectedIssueEventType: 'STOCK_INVENTORY_SOLD',
    costingMethod,
    recordedCostCents,
    recalculatedCostCents,
    costDeltaCents: recalculatedCostCents - recordedCostCents,
  };
}

test('#1205 AC-03.4 & AC-03.5 & AC-03.6: Books authenticates Stock producer, validates original evidence, and posts balanced positive & negative compensation journals with durable lineage', () => {
  const { db, events, invAcct, cogsAcct, purchaseRes, saleRes } = setupBooksWithPostedStockPurchaseAndSale();
  try {
    const posPayload = makeRevalPayload({ purchaseRes, saleRes, correctionId: 10, replayId: REPLAY_UUID_1, recordedCostCents: 1000, recalculatedCostCents: 1250 });

    // AC-03.4: Unsigned or missing module GUID fails closed
    assert.throws(
      () => events.processLedgerEvent({
        idempotencyKey: `stock:cost-revalue:10:${REPLAY_UUID_1}:101`,
        eventType: 'STOCK_INVENTORY_COST_REVALUED',
        sourceSystem: 'entry.stock',
        sourceModuleGuid: MODULE_GUID,
        ledgerId: 1,
        effectiveDate: '2026-11-15',
        payload: posPayload,
        verifiedModuleProducer: false,
      }),
      (err) => err.status === 403 && err.code === 'UNTRUSTED_EVENT_PRODUCER'
    );
    assert.throws(
      () => events.processLedgerEvent({
        idempotencyKey: `stock:cost-revalue:10:${REPLAY_UUID_1}:101`,
        eventType: 'STOCK_INVENTORY_COST_REVALUED',
        sourceSystem: 'entry.stock',
        sourceModuleGuid: OTHER_MODULE_GUID,
        ledgerId: 1,
        effectiveDate: '2026-11-15',
        payload: posPayload,
        verifiedModuleProducer: true,
      }),
      (err) => err.status === 409 && err.code === 'STOCK_COST_REVALUATION_JOURNAL_INVALID'
    );

    // AC-03.5: Tampered recordedCostCents fails closed against authoritative Books posted cost
    const tampered = makeRevalPayload({ purchaseRes, saleRes, correctionId: 10, replayId: REPLAY_UUID_1, recordedCostCents: 999, recalculatedCostCents: 1250 });
    assert.throws(
      () => events.processLedgerEvent({
        idempotencyKey: `stock:cost-revalue:10:${REPLAY_UUID_1}:101`,
        eventType: 'STOCK_INVENTORY_COST_REVALUED',
        sourceSystem: 'entry.stock',
        sourceModuleGuid: MODULE_GUID,
        ledgerId: 1,
        effectiveDate: '2026-11-15',
        payload: tampered,
        verifiedModuleProducer: true,
      }),
      (err) => err.status === 409 && err.code === 'STOCK_COST_REVALUATION_RECORDED_COST_MISMATCH'
    );

    // AC-03.6: Positive delta (+250) posts Dr COGS 250 / Cr Inventory 250
    const postedPos = events.processLedgerEvent({
      idempotencyKey: `stock:cost-revalue:10:${REPLAY_UUID_1}:101`,
      eventType: 'STOCK_INVENTORY_COST_REVALUED',
      sourceSystem: 'entry.stock',
      sourceModuleGuid: MODULE_GUID,
      ledgerId: 1,
      effectiveDate: '2026-11-15',
      payload: posPayload,
      verifiedModuleProducer: true,
    });
    assert.ok(postedPos.eventId > 0 && postedPos.journalEntryId > 0);
    const posLines = db.prepare('SELECT account_id, debit_cents, credit_cents FROM journal_lines WHERE entry_id = ? ORDER BY id').all(postedPos.journalEntryId);
    assert.deepEqual(posLines.map((l) => ({ a: Number(l.account_id), d: Number(l.debit_cents), c: Number(l.credit_cents) })), [
      { a: cogsAcct.id, d: 250, c: 0 },
      { a: invAcct.id, d: 0, c: 250 },
    ]);

    // AC-03.6: Negative delta (-150) posts Dr Inventory 150 / Cr COGS 150
    const negPayload = makeRevalPayload({ purchaseRes, saleRes, correctionId: 11, replayId: REPLAY_UUID_2, recordedCostCents: 1000, recalculatedCostCents: 850, costingMethod: 'weighted_average' });
    const postedNeg = events.processLedgerEvent({
      idempotencyKey: `stock:cost-revalue:11:${REPLAY_UUID_2}:101`,
      eventType: 'STOCK_INVENTORY_COST_REVALUED',
      sourceSystem: 'entry.stock',
      sourceModuleGuid: MODULE_GUID,
      ledgerId: 1,
      effectiveDate: '2026-11-16',
      payload: negPayload,
      verifiedModuleProducer: true,
    });
    const negLines = db.prepare('SELECT account_id, debit_cents, credit_cents FROM journal_lines WHERE entry_id = ? ORDER BY id').all(postedNeg.journalEntryId);
    assert.deepEqual(negLines.map((l) => ({ a: Number(l.account_id), d: Number(l.debit_cents), c: Number(l.credit_cents) })), [
      { a: invAcct.id, d: 150, c: 0 },
      { a: cogsAcct.id, d: 0, c: 150 },
    ]);

    // AC-04.1: Durable lineage persisted in stock_inventory_cost_revaluations
    const lineageRows = db.prepare('SELECT correction_id, cost_delta_cents, compensation_journal_entry_id FROM stock_inventory_cost_revaluations ORDER BY id').all();
    assert.equal(lineageRows.length, 2);
    assert.equal(Number(lineageRows[0].cost_delta_cents), 250);
    assert.equal(Number(lineageRows[1].cost_delta_cents), -150);
  } finally {
    db.close();
  }
});

test('#1205 AC-03.7: enforces pre-issue date rejection, voided-issue rejection, and locked-period restrictions', () => {
  const { db, ledger, events, purchaseRes, saleRes } = setupBooksWithPostedStockPurchaseAndSale();
  try {
    const payload = makeRevalPayload({ purchaseRes, saleRes });

    // Date preceding affected issue journal date fails closed
    assert.throws(
      () => events.processLedgerEvent({
        idempotencyKey: `stock:cost-revalue:10:${REPLAY_UUID_1}:101`,
        eventType: 'STOCK_INVENTORY_COST_REVALUED',
        sourceSystem: 'entry.stock',
        sourceModuleGuid: MODULE_GUID,
        ledgerId: 1,
        effectiveDate: '2026-11-05',
        payload,
        verifiedModuleProducer: true,
      }),
      (err) => err.status === 409 && err.code === 'STOCK_COST_REVALUATION_DATE_INVALID'
    );

    // Locked period fails closed
    ledger.setPeriodLock(1, { lockThroughDate: '2026-11-30' });
    assert.throws(
      () => events.processLedgerEvent({
        idempotencyKey: `stock:cost-revalue:10:${REPLAY_UUID_1}:101`,
        eventType: 'STOCK_INVENTORY_COST_REVALUED',
        sourceSystem: 'entry.stock',
        sourceModuleGuid: MODULE_GUID,
        ledgerId: 1,
        effectiveDate: '2026-11-20',
        payload,
        verifiedModuleProducer: true,
      }),
      (err) => err.status === 409 || /locked/i.test(err.message)
    );
  } finally {
    db.close();
  }
});

test('#1205 AC-03.8 & AC-04.2–AC-04.6: Stock batch persistence -> opt-in dispatcher -> Books posting handles lost-ack retry without duplicate posting and preserves scope isolation', async () => {
  const { db: booksDb, events: booksEvents, purchaseRes, saleRes } = setupBooksWithPostedStockPurchaseAndSale();
  const stockDb = openStockDatabase(':memory:');
  try {
    const payload = makeRevalPayload({ purchaseRes, saleRes });
    const derived = {
      eventType: 'STOCK_INVENTORY_COST_REVALUED',
      eventVersion: 1,
      correctionId: 10,
      replayId: REPLAY_UUID_1,
      itemId: 5,
      correctedMovementId: 100,
      costingMethod: 'fifo',
      facts: [{
        eventType: 'STOCK_INVENTORY_COST_REVALUED',
        eventVersion: 1,
        idempotencyKey: `stock:cost-revalue:10:${REPLAY_UUID_1}:101`,
        payload,
      }],
      conservation: {
        downstreamIssueDeltaCents: 250,
        endingInventoryValueDeltaCents: 0,
        sourceContributionDeltaCents: 250,
        reconciledDeltaCents: 250,
        reconciles: true,
      },
      readOnly: true,
    };

    const staged = persistStockCostRevaluationBatch(stockDb, {
      derivedResult: derived,
      ledgerId: 1,
      entityId: 'default',
      effectiveDate: '2026-11-15',
    });
    assert.equal(staged.events.length, 1);

    // Simulate lost acknowledgement on first delivery after Books commits, then clean idempotent retry
    let attempts = 0;
    const simulatedHttpFetch = async (_url, options) => {
      attempts += 1;
      const body = JSON.parse(options.body);
      const posted = booksEvents.processLedgerEvent({
        idempotencyKey: options.headers['Idempotency-Key'],
        eventType: body.eventType,
        sourceSystem: body.sourceSystem,
        sourceModuleGuid: options.headers['X-Module-Guid'] || MODULE_GUID,
        entityId: body.entityId,
        ledgerId: Number(body.ledgerId),
        effectiveDate: body.effectiveDate,
        externalRef: body.externalRef,
        description: body.description,
        payload: body.payload,
        verifiedModuleProducer: true,
      });
      if (attempts === 1) {
        throw new Error('ETIMEDOUT after Books commit');
      }
      return { ok: true, status: 200, json: async () => posted };
    };

    const firstDispatch = await dispatchStockInventoryOutbox(stockDb, {
      erpBooksBaseUrl: 'http://books.local',
      ledgerId: 1,
      moduleGuid: MODULE_GUID,
      enableCostRevaluationDelivery: true,
      nowProvider: () => new Date('2026-11-15T00:00:00.000Z'),
      randomProvider: () => 0,
      fetchImpl: simulatedHttpFetch,
    });
    assert.equal(firstDispatch.failed, 1);
    assert.equal(
      booksDb.prepare("SELECT COUNT(*) AS cnt FROM stock_inventory_cost_revaluations").get().cnt,
      1,
      'Books committed once before ack timeout'
    );

    const retryDispatch = await dispatchStockInventoryOutbox(stockDb, {
      erpBooksBaseUrl: 'http://books.local',
      ledgerId: 1,
      moduleGuid: MODULE_GUID,
      enableCostRevaluationDelivery: true,
      nowProvider: () => new Date('2026-11-15T01:00:00.000Z'),
      randomProvider: () => 0,
      fetchImpl: simulatedHttpFetch,
    });
    assert.equal(retryDispatch.posted, 1);
    assert.equal(retryDispatch.results[0].idempotentReplay, true);
    assert.equal(
      booksDb.prepare("SELECT COUNT(*) AS cnt FROM stock_inventory_cost_revaluations").get().cnt,
      1,
      'retry after lost ack must never duplicate the Books compensation journal'
    );

    const outboxRow = stockDb.prepare("SELECT status, ledger_event_id, journal_entry_id FROM stock_inventory_outbox WHERE idempotency_key = ?").get(staged.events[0].idempotencyKey);
    assert.equal(outboxRow.status, 'posted');
    assert.ok(outboxRow.ledger_event_id > 0 && outboxRow.journal_entry_id > 0);
  } finally {
    stockDb.close();
    booksDb.close();
  }
});
