import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { createPostingRulesService } from '../../../src/models/accounting/posting-rules.js';
import {
  SUPPORTED_LEDGER_EVENT_TYPES,
  LEDGER_EVENT_DEPRECATED_ALIASES,
  resolveCanonicalLedgerEventType,
} from '../../../src/models/shared/books-ledger-event-types.js';
import {
  BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY,
  booksLedgerEventSchemaPairKey,
} from '../../../src/models/shared/books-ledger-event-schema-registry.js';
import { INTERACTION_CONTRACT_REGISTRY } from '../../../src/models/shared/interaction-contract-registry.js';
import { openLeasingDatabase } from '../../../apps/leasing/db.js';
import { createLeasingService } from '../../../apps/leasing/service.js';
import { openInvestmentsDatabase } from '../../../apps/investments/db.js';
import { createInvestmentsService } from '../../../apps/investments/service.js';

test('#1208 AC-01.1 & AC-02.2: every dot.lowercase Books event maps to an ACTIVE canonical UPPER_SNAKE_CASE registration with registry deprecation metadata', () => {
  const dotEvents = SUPPORTED_LEDGER_EVENT_TYPES.filter((t) => t.includes('.'));
  assert.equal(dotEvents.length, 16);

  for (const legacy of dotEvents) {
    const canonical = LEDGER_EVENT_DEPRECATED_ALIASES[legacy];
    assert.ok(canonical, `Missing canonical replacement for "${legacy}"`);
    assert.match(canonical, /^[A-Z][A-Z0-9_]+$/, `Canonical replacement "${canonical}" must be UPPER_SNAKE_CASE`);
    assert.equal(resolveCanonicalLedgerEventType(legacy), canonical);
    assert.ok(SUPPORTED_LEDGER_EVENT_TYPES.includes(canonical), `Canonical "${canonical}" missing from SUPPORTED_LEDGER_EVENT_TYPES`);

    const legacyReg = BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY[booksLedgerEventSchemaPairKey(legacy, 1)];
    const canonicalReg = BOOKS_LEDGER_EVENT_SCHEMA_REGISTRY[booksLedgerEventSchemaPairKey(canonical, 1)];
    assert.ok(legacyReg && legacyReg.lifecycleStatus === 'ACTIVE', `Legacy alias "${legacy}" must remain ACTIVE during dual-acceptance`);
    assert.ok(canonicalReg && canonicalReg.lifecycleStatus === 'ACTIVE', `Canonical "${canonical}" must be ACTIVE`);

    const regEntry = INTERACTION_CONTRACT_REGISTRY.find((c) => c.name === legacy);
    assert.ok(regEntry, `Missing interaction-contract-registry entry for "${legacy}"`);
    assert.equal(regEntry.lifecycle.status, 'deprecated');
    assert.equal(regEntry.lifecycle.replacedByEventType, canonical);
    assert.equal(regEntry.lifecycle.replacedByContractId, canonicalReg.contractId);
    assert.ok(regEntry.lifecycle.sunsetCriteria);
  }
});

test('#1208 AC-02.1: Leasing and Investments producers emit canonical UPPER_SNAKE_CASE event names on new outbox rows', () => {
  const leasingDb = openLeasingDatabase(':memory:');
  try {
    const leasingSvc = createLeasingService(leasingDb);
    const contract = leasingSvc.createContract({
      contractNumber: 'L-1208-01',
      title: 'Canonical Naming Test Lease',
      role: 'LESSEE',
      leaseType: 'finance',
      entityId: 'default',
      ledgerId: 1,
      startDate: '2026-07-01',
      endDate: '2027-06-30',
      monthlyAmountCents: 250000,
    });
    // Caller submits deprecated dot.lowercase name -> service canonicalises before enqueuing
    const emitted = leasingSvc.transitionAndEmitEvent(contract.id, {
      nextStatus: 'active',
      eventType: 'lease.commenced',
      effectiveDate: '2026-07-01',
      amountCents: 250000,
      description: 'Commence lease via legacy input',
    });
    const outbox = leasingDb.prepare('SELECT event_type FROM outbox_events WHERE id = ?').get(emitted.outboxEventId);
    assert.equal(outbox.event_type, 'LEASE_COMMENCED');
  } finally {
    leasingDb.close();
  }

  const invDb = openInvestmentsDatabase(':memory:');
  try {
    const invSvc = createInvestmentsService(invDb);
    const sec = invSvc.createSecurity({ ticker: 'VAS', name: 'Vanguard Australian Shares', assetClass: 'ETF', currency: 'AUD' });
    const buy = invSvc.recordBuyTrade({
      bookId: 'default',
      ledgerId: 1,
      securityId: sec.id,
      tradeDate: '2026-07-01',
      settlementDate: '2026-07-03',
      units: '10',
      unitPrice: '100.00',
      feeCents: 0,
      emitOutbox: true,
    });
    const sell = invSvc.recordSellTrade({
      bookId: 'default',
      ledgerId: 1,
      securityId: sec.id,
      tradeDate: '2026-08-01',
      settlementDate: '2026-08-03',
      units: '5',
      unitPrice: '110.00',
      feeCents: 0,
      emitOutbox: true,
    });
    const rows = invDb.prepare('SELECT id, event_type FROM investment_events_outbox ORDER BY id ASC').all();
    assert.equal(rows.find((r) => r.id === buy.outboxEvent.outboxEventId).event_type, 'INVESTMENT_TRADE_BUY');
    assert.equal(rows.find((r) => r.id === sell.outboxEvent.outboxEventId).event_type, 'INVESTMENT_TRADE_SELL');
  } finally {
    invDb.close();
  }
});

test('#1208 AC-02.1: Books posts identical balanced journals for canonical and deprecated-alias replays and resolves Posting Rules across both', () => {
  const db = createDatabase(':memory:');
  try {
    const ledger = createLedger(db);
    const l = ledger.resolveLedger(1);
    const cash = ledger.createAccount({ ledgerId: l.id, code: '1900', name: 'Operating Bank 1208', type: 'asset' });
    const rou = ledger.createAccount({ ledgerId: l.id, code: '1950', name: 'ROU Lease Asset 1208', type: 'asset' });
    const leaseLiab = ledger.createAccount({ ledgerId: l.id, code: '2950', name: 'Lease Liability 1208', type: 'liability' });
    const inv = ledger.createAccount({ ledgerId: l.id, code: '1945', name: 'Investment Holdings 1208', type: 'asset' });
    const capGain = ledger.createAccount({ ledgerId: l.id, code: '4925', name: 'Realized Capital Gain 1208', type: 'income' });
    const expense = ledger.createAccount({ ledgerId: l.id, code: '5900', name: 'Operating Expense 1208', type: 'expense' });

    const rulesSvc = createPostingRulesService(db, ledger);
    // Legacy-named Posting Rule configured before #1208
    rulesSvc.upsertPostingRule({
      moduleKey: 'entry.lease',
      eventType: 'lease.commenced',
      roleScope: 'LESSEE',
      taxTreatment: 'NONE',
      debitAccountId: rou.id,
      creditAccountId: leaseLiab.id,
      descriptionTemplate: 'Lease commenced {{externalRef}}',
    }, l.id);
    // Canonical-named Posting Rule configured after #1208
    rulesSvc.upsertPostingRule({
      moduleKey: 'entry.investments',
      eventType: 'INVESTMENT_TRADE_SELL',
      roleScope: '*',
      taxTreatment: 'NONE',
      debitAccountId: cash.id,
      creditAccountId: inv.id,
      descriptionTemplate: 'Investment sale {{externalRef}}',
    }, l.id);

    const leSvc = createLedgerEventsService(db, ledger);

    // 1. Canonical LEASE_COMMENCED matches legacy lease.commenced Posting Rule
    const canonicalLease = leSvc.processLedgerEvent({
      idempotencyKey: 'lease:1208:canonical:1',
      eventType: 'LEASE_COMMENCED',
      sourceSystem: 'entry.lease',
      verifiedModuleProducer: true,
      ledgerId: l.id,
      effectiveDate: '2026-07-01',
      externalRef: 'L-1',
      payload: { amountCents: 100000, role: 'LESSEE', contractId: 1 },
    });
    // 2. Legacy lease.commenced replay matches the same rule and produces identical lines
    const legacyLease = leSvc.processLedgerEvent({
      idempotencyKey: 'lease:1208:legacy:1',
      eventType: 'lease.commenced',
      sourceSystem: 'entry.lease',
      verifiedModuleProducer: true,
      ledgerId: l.id,
      effectiveDate: '2026-07-01',
      externalRef: 'L-1',
      payload: { amountCents: 100000, role: 'LESSEE', contractId: 1 },
    });
    const getLines = (entryId) => db.prepare(
      'SELECT account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents FROM journal_lines WHERE entry_id = ? ORDER BY id ASC'
    ).all(entryId);
    const canonicalLeaseLines = getLines(canonicalLease.journalEntryId);
    const legacyLeaseLines = getLines(legacyLease.journalEntryId);
    assert.deepEqual(canonicalLeaseLines, legacyLeaseLines);

    // 3. Canonical INVESTMENT_TRADE_SELL and legacy investment.trade_sell both match canonical Posting Rule and split realized gain identically
    const sellPayload = {
      tradeId: 10,
      securityId: 2,
      side: 'SELL',
      amountCents: 55000,
      netSettlementCents: 55000,
      grossProceedsCents: 55000,
      feeCents: 0,
      costBasisCents: 50000,
      realizedGainCents: 5000,
    };
    const canonicalSell = leSvc.processLedgerEvent({
      idempotencyKey: 'inv:1208:canonical:sell:1',
      eventType: 'INVESTMENT_TRADE_SELL',
      sourceSystem: 'entry.investments',
      verifiedModuleProducer: true,
      ledgerId: l.id,
      effectiveDate: '2026-08-01',
      externalRef: 'SELL-1',
      payload: sellPayload,
    });
    const legacySell = leSvc.processLedgerEvent({
      idempotencyKey: 'inv:1208:legacy:sell:1',
      eventType: 'investment.trade_sell',
      sourceSystem: 'entry.investments',
      verifiedModuleProducer: true,
      ledgerId: l.id,
      effectiveDate: '2026-08-01',
      externalRef: 'SELL-1',
      payload: sellPayload,
    });
    const canonicalSellLines = getLines(canonicalSell.journalEntryId);
    const legacySellLines = getLines(legacySell.journalEntryId);
    assert.deepEqual(canonicalSellLines, legacySellLines);
    assert.ok(canonicalSellLines.some((ln) => Number(ln.accountId) === capGain.id && Number(ln.creditCents) === 5000));

    // 4. Canonical BOOKS_OPERATIONAL_EXPENSE and legacy operational.expense post identical lines
    const operationalPayload = {
      amountCents: 4200,
      debitAccountId: expense.id,
      creditAccountId: cash.id,
    };
    const canonicalOperational = leSvc.processLedgerEvent({
      idempotencyKey: 'books:1208:canonical:expense:1',
      eventType: 'BOOKS_OPERATIONAL_EXPENSE',
      sourceSystem: 'entry.books',
      verifiedModuleProducer: true,
      ledgerId: l.id,
      effectiveDate: '2026-08-02',
      externalRef: 'EXP-1',
      payload: operationalPayload,
    });
    const legacyOperational = leSvc.processLedgerEvent({
      idempotencyKey: 'books:1208:legacy:expense:1',
      eventType: 'operational.expense',
      sourceSystem: 'entry.books',
      verifiedModuleProducer: true,
      ledgerId: l.id,
      effectiveDate: '2026-08-02',
      externalRef: 'EXP-1',
      payload: operationalPayload,
    });
    assert.deepEqual(
      getLines(canonicalOperational.journalEntryId),
      getLines(legacyOperational.journalEntryId)
    );

    // 5. Unregistered case variants are rejected rather than silently folded to an alias
    assert.throws(() => leSvc.processLedgerEvent({
      idempotencyKey: 'lease:1208:negative:case-variant',
      eventType: 'lease.Commenced',
      sourceSystem: 'entry.lease',
      verifiedModuleProducer: true,
      ledgerId: l.id,
      effectiveDate: '2026-08-03',
      externalRef: 'L-BAD',
      payload: { amountCents: 1000, role: 'LESSEE', contractId: 1 },
    }), (error) => error.status === 400 && error.code === 'EVENT_SCHEMA_VALIDATION_FAILED');

    // 6. Idempotent replay of canonical event returns same journal without duplication
    const replay = leSvc.processLedgerEvent({
      idempotencyKey: 'inv:1208:canonical:sell:1',
      eventType: 'INVESTMENT_TRADE_SELL',
      sourceSystem: 'entry.investments',
      verifiedModuleProducer: true,
      ledgerId: l.id,
      effectiveDate: '2026-08-01',
      externalRef: 'SELL-1',
      payload: sellPayload,
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.journalEntryId, canonicalSell.journalEntryId);
  } finally {
    db.close();
  }
});
