import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';

function stockProvenance(sourceActionRef, movementId, outboxId) {
  return {
    initiatingActorId: '1',
    initiatingActorType: 'human',
    initiatingActorLabel: 'stock.operator',
    initiatedAt: '2026-12-31T00:00:00.000Z',
    sourceActionRef,
    sourceRecordRef: `inventory_movements:${movementId}`,
    sourceAuditRef: `stock_audit:${movementId}`,
    sourceEventRef: `stock_inventory_outbox:${outboxId}`,
  };
}

test('Books posts one balanced profile-scoped Novated opening event for multiple vehicle deeds', () => {
  let db = null;
  try {
    db = createDatabase(':memory:');
    const ledger = createLedger(db);
    const events = createLedgerEventsService(db, ledger);
    const residualOne = ledger.createAccount({
      code: 'NVR-01', name: 'Residual Savings Vehicle One', type: 'asset',
      isControlAccount: true, ownerModuleKey: 'entry.lease',
    }, 1);
    const residualTwo = ledger.createAccount({
      code: 'NVR-02', name: 'Residual Savings Vehicle Two', type: 'asset',
      isControlAccount: true, ownerModuleKey: 'entry.lease',
    }, 1);
    const poolAsset = ledger.createAccount({
      code: 'NVP-ASSET', name: 'Novated Packaging Pool', type: 'asset',
      isControlAccount: true, ownerModuleKey: 'entry.lease',
    }, 1);
    const openingEquity = ledger.createAccount({
      code: 'OBE', name: 'Opening Balance Equity', type: 'equity',
    }, 1);

    const payload = {
      profileId: 700,
      openingVersion: 1,
      openingPoolCents: 300000,
      poolAssetAccountId: poolAsset.id,
      openingBalanceEquityAccountId: openingEquity.id,
      deeds: [
        { deedId: 701, residualSavingsCents: 250000, residualAssetAccountId: residualOne.id },
        { deedId: 702, residualSavingsCents: 100000, residualAssetAccountId: residualTwo.id },
      ],
    };
    const posted = events.processLedgerEvent({
      idempotencyKey: 'novated-profile-700-opening-v1',
      eventType: 'LEASE_NOVATED_OPENING_RECORDED',
      sourceSystem: 'entry.lease',
      sourceModuleGuid: 'lease-module-instance-1',
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-01-01',
      description: 'Novated profile opening balances',
      payload,
      verifiedModuleProducer: true,
      strictPostingRules: true,
    });
    assert.equal(posted.status, 'posted');
    assert.equal(posted.idempotentReplay, false);

    const lines = db.prepare(
      'SELECT account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents FROM journal_lines WHERE entry_id = ? ORDER BY id'
    ).all(posted.journalEntryId);
    assert.equal(lines.length, 4);
    assert.equal(lines.reduce((sum, line) => sum + Number(line.debitCents), 0), 650000);
    assert.equal(lines.reduce((sum, line) => sum + Number(line.creditCents), 0), 650000);
    assert.deepEqual(lines.map((line) => Number(line.accountId)), [
      residualOne.id, residualTwo.id, poolAsset.id, openingEquity.id,
    ]);
    assert.deepEqual(lines.map((line) => [Number(line.debitCents), Number(line.creditCents)]), [
      [250000, 0], [100000, 0], [300000, 0], [0, 650000],
    ]);

    const record = db.prepare(
      'SELECT profile_id AS profileId, opening_version AS openingVersion, source_event_id AS sourceEventId, journal_entry_id AS journalEntryId FROM novated_opening_balance_postings WHERE entity_id = ? AND ledger_id = ?'
    ).get('default', 1);
    assert.equal(record.profileId, 700);
    assert.equal(record.openingVersion, 1);
    assert.equal(record.sourceEventId, posted.eventId);
    assert.equal(record.journalEntryId, posted.journalEntryId);

    const replay = events.processLedgerEvent({
      idempotencyKey: 'novated-profile-700-opening-v1',
      eventType: 'LEASE_NOVATED_OPENING_RECORDED',
      sourceSystem: 'entry.lease',
      sourceModuleGuid: 'lease-module-instance-1',
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-01-01',
      payload,
      verifiedModuleProducer: true,
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.journalEntryId, posted.journalEntryId);

    const journalCountBeforeConflict = Number(db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count);
    assert.throws(() => events.processLedgerEvent({
      idempotencyKey: 'novated-profile-700-opening-v1-different-key',
      eventType: 'LEASE_NOVATED_OPENING_RECORDED',
      sourceSystem: 'entry.lease',
      sourceModuleGuid: 'lease-module-instance-1',
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-01-01',
      payload,
      verifiedModuleProducer: true,
    }), (err) => err.status === 409 && err.code === 'NOVATED_OPENING_VERSION_ALREADY_POSTED');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count), journalCountBeforeConflict);

    const reversal = events.processLedgerEvent({
      idempotencyKey: 'novated-profile-700-opening-v1-reversal',
      eventType: 'LEASE_NOVATED_OPENING_REVERSED',
      sourceSystem: 'entry.lease',
      sourceModuleGuid: 'lease-module-instance-1',
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-02-01',
      description: 'Reverse Novated profile opening balances',
      payload: {
        profileId: 700, openingVersion: 1, originalEventId: posted.eventId,
        reason: 'Correct opening balance evidence',
      },
      verifiedModuleProducer: true,
    });
    assert.equal(reversal.status, 'posted');
    const reversalLines = db.prepare(
      'SELECT account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents FROM journal_lines WHERE entry_id = ? ORDER BY id'
    ).all(reversal.journalEntryId);
    assert.equal(reversalLines.length, 4);
    assert.equal(reversalLines.reduce((sum, line) => sum + Number(line.debitCents), 0), 650000);
    assert.equal(reversalLines.reduce((sum, line) => sum + Number(line.creditCents), 0), 650000);
    assert.deepEqual(reversalLines.map((line) => Number(line.accountId)), [
      residualOne.id, residualTwo.id, poolAsset.id, openingEquity.id,
    ]);
    assert.deepEqual(reversalLines.map((line) => [Number(line.debitCents), Number(line.creditCents)]), [
      [0, 250000], [0, 100000], [0, 300000], [650000, 0],
    ]);
    const reversedRecord = db.prepare(
      'SELECT reversed_by_event_id AS reversedByEventId, reversal_journal_entry_id AS reversalJournalEntryId, reversal_reason AS reversalReason FROM novated_opening_balance_postings WHERE profile_id = ? AND opening_version = ?'
    ).get(700, 1);
    assert.equal(reversedRecord.reversedByEventId, reversal.eventId);
    assert.equal(reversedRecord.reversalJournalEntryId, reversal.journalEntryId);
    assert.equal(reversedRecord.reversalReason, 'Correct opening balance evidence');

    assert.throws(() => events.processLedgerEvent({
      idempotencyKey: 'novated-profile-700-opening-v1-second-reversal',
      eventType: 'LEASE_NOVATED_OPENING_REVERSED',
      sourceSystem: 'entry.lease',
      sourceModuleGuid: 'lease-module-instance-1',
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-02-02',
      payload: {
        profileId: 700, openingVersion: 1, originalEventId: posted.eventId,
        reason: 'Second reversal attempt',
      },
      verifiedModuleProducer: true,
    }), (err) => err.status === 409 && err.code === 'NOVATED_OPENING_ALREADY_REVERSED');

    const versionTwo = events.processLedgerEvent({
      idempotencyKey: 'novated-profile-700-opening-v2',
      eventType: 'LEASE_NOVATED_OPENING_RECORDED',
      sourceSystem: 'entry.lease',
      sourceModuleGuid: 'lease-module-instance-1',
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-02-02',
      payload: { ...payload, openingVersion: 2 },
      verifiedModuleProducer: true,
    });
    assert.equal(versionTwo.status, 'posted');
  } finally {
    db?.close();
  }
});

test('Books rejects wrong-type and wrong-role Novated opening accounts without creating a journal', () => {
  let db = null;
  try {
    db = createDatabase(':memory:');
    const ledger = createLedger(db);
    const events = createLedgerEventsService(db, ledger);
    const liability = ledger.createAccount({
      code: 'NVP-LIAB-2', name: 'Novated Packaging Pool Liability', type: 'liability',
      isControlAccount: true, ownerModuleKey: 'entry.lease',
    }, 1);
    const ordinaryAsset = ledger.createAccount({
      code: 'NVR-GEN', name: 'General Vehicle Asset', type: 'asset',
    }, 1);
    const openingEquity = ledger.createAccount({
      code: 'OBE-2', name: 'Opening Balance Equity', type: 'equity',
    }, 1);
    const journalCount = Number(db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count);
    const event = (idempotencyKey, residualAssetAccountId) => events.processLedgerEvent({
      idempotencyKey,
      eventType: 'LEASE_NOVATED_OPENING_RECORDED',
      sourceSystem: 'entry.lease',
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-01-01',
      payload: {
        profileId: 701,
        openingVersion: 1,
        openingPoolCents: 0,
        openingBalanceEquityAccountId: openingEquity.id,
        deeds: [{ deedId: 711, residualSavingsCents: 10000, residualAssetAccountId }],
      },
      verifiedModuleProducer: true,
    });
    assert.throws(() => event('novated-wrong-type', liability.id),
      (err) => err.status === 400 && err.code === 'ACCOUNT_TYPE_MISMATCH');
    assert.throws(() => event('novated-wrong-role', ordinaryAsset.id),
      (err) => err.status === 400 && err.code === 'NOVATED_CONTROL_ACCOUNT_ROLE_MISMATCH');

    const poolEvent = (idempotencyKey, poolAssetAccountId) => events.processLedgerEvent({
      idempotencyKey,
      eventType: 'LEASE_NOVATED_OPENING_RECORDED',
      sourceSystem: 'entry.lease',
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-01-01',
      payload: {
        profileId: 702,
        openingVersion: 1,
        openingPoolCents: 10000,
        poolAssetAccountId,
        openingBalanceEquityAccountId: openingEquity.id,
        deeds: [],
      },
      verifiedModuleProducer: true,
    });
    assert.throws(() => poolEvent('novated-pool-liability-rejected', liability.id),
      (err) => err.status === 400 && err.code === 'ACCOUNT_TYPE_MISMATCH');
    assert.throws(() => poolEvent('novated-pool-wrong-role-rejected', ordinaryAsset.id),
      (err) => err.status === 400 && err.code === 'NOVATED_CONTROL_ACCOUNT_ROLE_MISMATCH');
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count), journalCount);
  } finally {
    db?.close();
  }
});


test('#1202: Books reverses only the exact original Stock event/journal from the same signed module instance', () => {
  let db = null;
  try {
    db = createDatabase(':memory:', { seedDefaultAdmin: true });
    const ledger = createLedger(db);
    const events = createLedgerEventsService(db, ledger);
    const inventory = ledger.createAccount({ code: 'STK-REV-INV', name: 'Stock Inventory Asset', type: 'asset' }, 1);
    const offset = ledger.createAccount({ code: 'STK-REV-OFF', name: 'Stock Purchase Offset', type: 'liability' }, 1);
    const moduleGuid = 'stock-module-instance-1202';
    const original = events.processLedgerEvent({
      idempotencyKey: 'stock-original-event-1202',
      eventType: 'STOCK_INVENTORY_PURCHASED',
      sourceSystem: 'entry.stock',
      sourceModuleGuid: moduleGuid,
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-12-30',
      externalRef: 'stock-inventory-movement:55',
      description: 'Stock purchase for reversal test',
      payload: {
        movementId: 55, itemId: 9, sku: 'STK-REV-01', quantity: 2,
        unitCostCents: 1250, amountCents: 2500,
        inventoryAccountId: inventory.id, offsetAccountId: offset.id,
      },
      verifiedModuleProducer: true,
      verifiedProvenance: true,
      provenance: stockProvenance('stock.inventory.purchase', 55, 550),
    });
    assert.equal(original.status, 'posted');

    assert.throws(() => events.processLedgerEvent({
      idempotencyKey: 'stock-reversal-wrong-guid-1202',
      eventType: 'STOCK_INVENTORY_MOVEMENT_REVERSED',
      sourceSystem: 'entry.stock',
      sourceModuleGuid: 'different-stock-module-instance',
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-12-31',
      externalRef: 'stock-inventory-movement:56',
      description: 'Reject cross-instance Stock reversal',
      payload: {
        originalMovementId: 55, originalBooksEventId: original.eventId,
        originalJournalEntryId: original.journalEntryId, compensatingMovementId: 56,
        originalEventType: 'STOCK_INVENTORY_PURCHASED',
        reason: 'The wrong Stock module instance must be rejected.',
        reversalDate: '2026-12-31',
      },
      verifiedModuleProducer: true,
      verifiedProvenance: true,
      provenance: stockProvenance('stock.inventory.movement_reverse', 56, 560),
    }), (error) => error.status === 409 && error.code === 'STOCK_MOVEMENT_REVERSAL_JOURNAL_INVALID');

    assert.throws(() => events.processLedgerEvent({
      idempotencyKey: 'stock-reversal-wrong-entity-1202',
      eventType: 'STOCK_INVENTORY_MOVEMENT_REVERSED',
      sourceSystem: 'entry.stock',
      sourceModuleGuid: moduleGuid,
      entityId: 'different-entity',
      ledgerId: 1,
      effectiveDate: '2026-12-31',
      externalRef: 'stock-inventory-movement:56',
      description: 'Reject cross-entity Stock reversal',
      payload: {
        originalMovementId: 55, originalBooksEventId: original.eventId,
        originalJournalEntryId: original.journalEntryId, compensatingMovementId: 56,
        originalEventType: 'STOCK_INVENTORY_PURCHASED',
        reason: 'The wrong entity must be rejected.',
        reversalDate: '2026-12-31',
      },
      verifiedModuleProducer: true,
      verifiedProvenance: true,
      provenance: stockProvenance('stock.inventory.movement_reverse', 56, 560),
    }), (error) => error.status === 409 && error.code === 'STOCK_MOVEMENT_REVERSAL_ORIGIN_MISMATCH');

    assert.throws(() => events.processLedgerEvent({
      idempotencyKey: 'stock-reversal-wrong-type-1202',
      eventType: 'STOCK_INVENTORY_MOVEMENT_REVERSED',
      sourceSystem: 'entry.stock',
      sourceModuleGuid: moduleGuid,
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-12-31',
      externalRef: 'stock-inventory-movement:56',
      description: 'Reject mismatched original Stock event type',
      payload: {
        originalMovementId: 55, originalBooksEventId: original.eventId,
        originalJournalEntryId: original.journalEntryId, compensatingMovementId: 56,
        originalEventType: 'STOCK_INVENTORY_SOLD',
        reason: 'The original event type does not match the purchase.',
        reversalDate: '2026-12-31',
      },
      verifiedModuleProducer: true,
      verifiedProvenance: true,
      provenance: stockProvenance('stock.inventory.movement_reverse', 56, 560),
    }), (error) => error.status === 409 && error.code === 'STOCK_MOVEMENT_REVERSAL_ORIGIN_MISMATCH');

    assert.throws(() => events.processLedgerEvent({
      idempotencyKey: 'stock-reversal-arbitrary-lines-1202',
      eventType: 'STOCK_INVENTORY_MOVEMENT_REVERSED',
      sourceSystem: 'entry.stock',
      sourceModuleGuid: moduleGuid,
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-12-31',
      externalRef: 'stock-inventory-movement:56',
      description: 'Reject caller-supplied journal lines',
      payload: {
        originalMovementId: 55, originalBooksEventId: original.eventId,
        originalJournalEntryId: original.journalEntryId, compensatingMovementId: 56,
        originalEventType: 'STOCK_INVENTORY_PURCHASED',
        reason: 'Caller supplied journal lines must not be accepted.',
        reversalDate: '2026-12-31',
        lines: [{ accountId: inventory.id, debitCents: 1, creditCents: 0 }],
      },
      verifiedModuleProducer: true,
      verifiedProvenance: true,
      provenance: stockProvenance('stock.inventory.movement_reverse', 56, 560),
    }), (error) => error.status === 400 || error.status === 403);

    assert.throws(() => events.processLedgerEvent({
      idempotencyKey: 'stock-reversal-wrong-ledger-1202',
      eventType: 'STOCK_INVENTORY_MOVEMENT_REVERSED',
      sourceSystem: 'entry.stock',
      sourceModuleGuid: moduleGuid,
      entityId: 'default',
      ledgerId: 999,
      effectiveDate: '2026-12-31',
      externalRef: 'stock-inventory-movement:56',
      description: 'Reject a Stock reversal for another ledger',
      payload: {
        originalMovementId: 55, originalBooksEventId: original.eventId,
        originalJournalEntryId: original.journalEntryId, compensatingMovementId: 56,
        originalEventType: 'STOCK_INVENTORY_PURCHASED',
        reason: 'The original event belongs to a different ledger.',
        reversalDate: '2026-12-31',
      },
      verifiedModuleProducer: true,
      verifiedProvenance: true,
      provenance: stockProvenance('stock.inventory.movement_reverse', 56, 560),
    }), (error) => error.status === 404 || error.status === 409);

    const reversal = events.processLedgerEvent({
      idempotencyKey: 'stock-reversal-event-1202',
      eventType: 'STOCK_INVENTORY_MOVEMENT_REVERSED',
      sourceSystem: 'entry.stock',
      sourceModuleGuid: moduleGuid,
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-12-31',
      externalRef: 'stock-inventory-movement:56',
      description: 'Reverse Stock movement #55',
      payload: {
        originalMovementId: 55,
        originalBooksEventId: original.eventId,
        originalJournalEntryId: original.journalEntryId,
        compensatingMovementId: 56,
        originalEventType: 'STOCK_INVENTORY_PURCHASED',
        reason: 'The purchase was recorded against the wrong inventory item.',
        reversalDate: '2026-12-31',
      },
      verifiedModuleProducer: true,
      verifiedProvenance: true,
      provenance: stockProvenance('stock.inventory.movement_reverse', 56, 560),
    });
    assert.equal(reversal.status, 'posted');
    const originalJournal = db.prepare('SELECT voided_by_entry_id AS voidedByEntryId FROM journal_entries WHERE id = ?')
      .get(original.journalEntryId);
    assert.equal(originalJournal.voidedByEntryId, reversal.journalEntryId);
    const originalLines = db.prepare('SELECT account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents FROM journal_lines WHERE entry_id = ? ORDER BY id').all(original.journalEntryId);
    const reversalLines = db.prepare('SELECT account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents FROM journal_lines WHERE entry_id = ? ORDER BY id').all(reversal.journalEntryId);
    assert.deepEqual(reversalLines.map((line) => [Number(line.accountId), Number(line.debitCents), Number(line.creditCents)]),
      originalLines.map((line) => [Number(line.accountId), Number(line.creditCents), Number(line.debitCents)]));
    const relationship = db.prepare(`
      SELECT original_event_id AS originalEventId, original_journal_entry_id AS originalJournalEntryId,
             reversal_event_id AS reversalEventId, reversal_journal_entry_id AS reversalJournalEntryId,
             source_module_guid AS sourceModuleGuid
      FROM stock_inventory_event_reversals WHERE original_event_id = ?
    `).get(original.eventId);
    assert.equal(relationship.originalJournalEntryId, original.journalEntryId);
    assert.equal(relationship.reversalEventId, reversal.eventId);
    assert.equal(relationship.reversalJournalEntryId, reversal.journalEntryId);
    assert.equal(relationship.sourceModuleGuid, moduleGuid);

    const replay = events.processLedgerEvent({
      idempotencyKey: 'stock-reversal-event-1202',
      eventType: 'STOCK_INVENTORY_MOVEMENT_REVERSED',
      sourceSystem: 'entry.stock',
      sourceModuleGuid: moduleGuid,
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-12-31',
      externalRef: 'stock-inventory-movement:56',
      description: 'Reverse Stock movement #55',
      payload: {
        originalMovementId: 55, originalBooksEventId: original.eventId,
        originalJournalEntryId: original.journalEntryId, compensatingMovementId: 56,
        originalEventType: 'STOCK_INVENTORY_PURCHASED',
        reason: 'The purchase was recorded against the wrong inventory item.',
        reversalDate: '2026-12-31',
      },
      verifiedModuleProducer: true,
      verifiedProvenance: true,
      provenance: stockProvenance('stock.inventory.movement_reverse', 56, 560),
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.journalEntryId, reversal.journalEntryId);

    assert.throws(() => events.processLedgerEvent({
      idempotencyKey: 'stock-reversal-event-1202-second',
      eventType: 'STOCK_INVENTORY_MOVEMENT_REVERSED',
      sourceSystem: 'entry.stock',
      sourceModuleGuid: moduleGuid,
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-12-31',
      externalRef: 'stock-inventory-movement:57',
      payload: {
        originalMovementId: 55, originalBooksEventId: original.eventId,
        originalJournalEntryId: original.journalEntryId, compensatingMovementId: 57,
        originalEventType: 'STOCK_INVENTORY_PURCHASED',
        reason: 'A second reversal attempt must be rejected.',
        reversalDate: '2026-12-31',
      },
      verifiedModuleProducer: true,
      verifiedProvenance: true,
      provenance: stockProvenance('stock.inventory.movement_reverse', 57, 570),
    }), (error) => error.status === 409 && error.code === 'STOCK_MOVEMENT_REVERSAL_JOURNAL_INVALID');
  } finally {
    db?.close();
  }
});


test('#1202: Books accepts a same-producer Stock reversal when a single-database deployment has no module GUID', () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  try {
    const ledger = createLedger(db);
    const events = createLedgerEventsService(db, ledger);
    const inventory = ledger.createAccount({ code: 'STK-NOGUID-INV', name: 'Stock Inventory Asset', type: 'asset' }, 1);
    const offset = ledger.createAccount({ code: 'STK-NOGUID-OFF', name: 'Stock Purchase Offset', type: 'liability' }, 1);
    const original = events.processLedgerEvent({
      idempotencyKey: 'stock-original-no-guid-1202',
      eventType: 'STOCK_INVENTORY_PURCHASED',
      sourceSystem: 'entry.stock',
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-12-30',
      externalRef: 'stock-inventory-movement:66',
      payload: {
        movementId: 66, itemId: 10, sku: 'STK-NOGUID', quantity: 1,
        unitCostCents: 990, amountCents: 990,
        inventoryAccountId: inventory.id, offsetAccountId: offset.id,
      },
      verifiedModuleProducer: true,
      verifiedProvenance: true,
      provenance: stockProvenance('stock.inventory.purchase', 66, 660),
    });
    const reversal = events.processLedgerEvent({
      idempotencyKey: 'stock-reversal-no-guid-1202',
      eventType: 'STOCK_INVENTORY_MOVEMENT_REVERSED',
      sourceSystem: 'entry.stock',
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-12-31',
      externalRef: 'stock-inventory-movement:67',
      payload: {
        originalMovementId: 66,
        originalBooksEventId: original.eventId,
        originalJournalEntryId: original.journalEntryId,
        compensatingMovementId: 67,
        originalEventType: 'STOCK_INVENTORY_PURCHASED',
        reason: 'The stock receipt was entered against the wrong SKU.',
        reversalDate: '2026-12-31',
      },
      verifiedModuleProducer: true,
      verifiedProvenance: true,
      provenance: stockProvenance('stock.inventory.movement_reverse', 67, 670),
    });
    assert.equal(reversal.status, 'posted');
    const originalJournal = db.prepare('SELECT voided_by_entry_id AS voidedByEntryId, source_module_guid AS sourceModuleGuid FROM journal_entries WHERE id = ?')
      .get(original.journalEntryId);
    assert.equal(originalJournal.voidedByEntryId, reversal.journalEntryId);
    assert.equal(originalJournal.sourceModuleGuid, null);
  } finally {
    db.close();
  }
});


test('#1202: Books accepts linked compensation for Stock sale and physical-count event types', () => {
  const cases = [
    {
      name: 'sale',
      eventType: 'STOCK_INVENTORY_SOLD',
      sourceActionRef: 'stock.inventory.sale',
      payload: (movementId, accounts) => ({
        movementId, itemId: 20, sku: 'STK-SALE-20', quantity: 2,
        costingMethod: 'fifo', amountCents: 2000,
        cogsAccountId: accounts.expense.id, inventoryAccountId: accounts.inventory.id,
      }),
    },
    {
      name: 'count shrinkage',
      eventType: 'STOCK_INVENTORY_COUNT_ADJUSTED',
      sourceActionRef: 'stock.inventory.count_adjustment',
      payload: (movementId, accounts) => ({
        movementId, itemId: 21, sku: 'STK-COUNT-21', quantityDelta: -2,
        adjustmentDirection: 'decrease', amountCents: 2000,
        shrinkageAccountId: accounts.expense.id, inventoryAccountId: accounts.inventory.id,
      }),
    },
    {
      name: 'count overage',
      eventType: 'STOCK_INVENTORY_COUNT_ADJUSTED',
      sourceActionRef: 'stock.inventory.count_adjustment',
      payload: (movementId, accounts) => ({
        movementId, itemId: 22, sku: 'STK-COUNT-22', quantityDelta: 2,
        adjustmentDirection: 'increase', amountCents: 2000,
        shrinkageAccountId: accounts.expense.id, inventoryAccountId: accounts.inventory.id,
      }),
    },
  ];

  for (const scenario of cases) {
    const db = createDatabase(':memory:', { seedDefaultAdmin: true });
    try {
      const ledger = createLedger(db);
      const events = createLedgerEventsService(db, ledger);
      const accounts = {
        inventory: ledger.createAccount({ code: `STK-${scenario.name.length}-INV`, name: 'Stock Inventory', type: 'asset' }, 1),
        expense: ledger.createAccount({ code: `STK-${scenario.name.length}-EXP`, name: 'Stock COGS and Shrinkage', type: 'expense' }, 1),
      };
      const moduleGuid = `stock-module-${scenario.name.replaceAll(' ', '-')}-1202`;
      const originalMovementId = scenario.name === 'sale' ? 80 : scenario.name === 'count shrinkage' ? 81 : 82;
      const compensatingMovementId = originalMovementId + 1;
      const original = events.processLedgerEvent({
        idempotencyKey: `stock-${scenario.name}-original-1202`,
        eventType: scenario.eventType,
        sourceSystem: 'entry.stock',
        sourceModuleGuid: moduleGuid,
        entityId: 'default',
        ledgerId: 1,
        effectiveDate: '2026-12-30',
        externalRef: `stock-inventory-movement:${originalMovementId}`,
        description: `Original Stock ${scenario.name}`,
        payload: scenario.payload(originalMovementId, accounts),
        verifiedModuleProducer: true,
        verifiedProvenance: true,
        provenance: stockProvenance(scenario.sourceActionRef, originalMovementId, originalMovementId + 1000),
      });
      const reversal = events.processLedgerEvent({
        idempotencyKey: `stock-${scenario.name}-reversal-1202`,
        eventType: 'STOCK_INVENTORY_MOVEMENT_REVERSED',
        sourceSystem: 'entry.stock',
        sourceModuleGuid: moduleGuid,
        entityId: 'default',
        ledgerId: 1,
        effectiveDate: '2026-12-31',
        externalRef: `stock-inventory-movement:${compensatingMovementId}`,
        description: `Reverse Stock ${scenario.name}`,
        payload: {
          originalMovementId,
          originalBooksEventId: original.eventId,
          originalJournalEntryId: original.journalEntryId,
          compensatingMovementId,
          originalEventType: scenario.eventType,
          reason: `Reverse the posted Stock ${scenario.name} movement.`,
          reversalDate: '2026-12-31',
        },
        verifiedModuleProducer: true,
        verifiedProvenance: true,
        provenance: stockProvenance('stock.inventory.movement_reverse', compensatingMovementId, compensatingMovementId + 1000),
      });
      assert.equal(reversal.status, 'posted', scenario.name);
      const originalJournal = db.prepare('SELECT voided_by_entry_id AS voidedByEntryId FROM journal_entries WHERE id = ?')
        .get(original.journalEntryId);
      assert.equal(originalJournal.voidedByEntryId, reversal.journalEntryId, scenario.name);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_inventory_event_reversals WHERE original_event_id = ?').get(original.eventId).count, 1);
    } finally {
      db.close();
    }
  }
});


test('#1202: Books Stock compensation remains subject to the original journal period lock', () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  try {
    const ledger = createLedger(db);
    const events = createLedgerEventsService(db, ledger);
    const inventory = ledger.createAccount({ code: 'STK-PERIOD-INV', name: 'Stock Inventory', type: 'asset' }, 1);
    const offset = ledger.createAccount({ code: 'STK-PERIOD-OFF', name: 'Stock Offset', type: 'liability' }, 1);
    const moduleGuid = 'stock-module-period-lock-1202';
    const original = events.processLedgerEvent({
      idempotencyKey: 'stock-period-original-1202',
      eventType: 'STOCK_INVENTORY_PURCHASED',
      sourceSystem: 'entry.stock',
      sourceModuleGuid: moduleGuid,
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-12-30',
      externalRef: 'stock-inventory-movement:90',
      description: 'Stock purchase before period lock',
      payload: {
        movementId: 90, itemId: 90, sku: 'STK-PERIOD-90', quantity: 1,
        unitCostCents: 1000, amountCents: 1000,
        inventoryAccountId: inventory.id, offsetAccountId: offset.id,
      },
      verifiedModuleProducer: true,
      verifiedProvenance: true,
      provenance: stockProvenance('stock.inventory.purchase', 90, 1090),
    });
    db.prepare('UPDATE ledgers SET lock_through_date = ? WHERE id = ?').run('2026-12-31', 1);
    assert.throws(() => events.processLedgerEvent({
      idempotencyKey: 'stock-period-reversal-1202',
      eventType: 'STOCK_INVENTORY_MOVEMENT_REVERSED',
      sourceSystem: 'entry.stock',
      sourceModuleGuid: moduleGuid,
      entityId: 'default',
      ledgerId: 1,
      effectiveDate: '2026-12-31',
      externalRef: 'stock-inventory-movement:91',
      description: 'Stock reversal blocked by period lock',
      payload: {
        originalMovementId: 90, originalBooksEventId: original.eventId,
        originalJournalEntryId: original.journalEntryId, compensatingMovementId: 91,
        originalEventType: 'STOCK_INVENTORY_PURCHASED',
        reason: 'The reversal must respect the locked accounting period.',
        reversalDate: '2026-12-31',
      },
      verifiedModuleProducer: true,
      verifiedProvenance: true,
      provenance: stockProvenance('stock.inventory.movement_reverse', 91, 1091),
    }), (error) => error.status === 423 && error.code === 'PERIOD_LOCKED');
    const journal = db.prepare('SELECT voided_by_entry_id AS voidedByEntryId FROM journal_entries WHERE id = ?')
      .get(original.journalEntryId);
    assert.equal(journal.voidedByEntryId, null);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_inventory_event_reversals').get().count, 0);
  } finally {
    db.close();
  }
});
