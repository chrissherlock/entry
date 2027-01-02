import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { openLoanDatabase } from '../../../apps/loans/db.js';
import { createCorporateLoanService } from '../../../apps/loans/corporate-debt-service.js';
import { enqueueLoanOutboxEvent } from '../../../apps/loans/outbox-dispatcher.js';

const OPERATOR_ACTOR = { id: 1, username: 'admin', role: 'admin', permissions: ['journal.create', 'journal.void', 'ledger.view'] };
const SOURCE_GUID = '11111111-1111-4111-8111-111111111111';

function setupBooks(t) {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const ledger = createLedger(db);
  const ledgerId = 1;
  const create = (code, name, type) => ledger.createAccount({ code, name, type }, ledgerId);
  const current = create('2210', 'Loan Borrowings Current Control', 'liability');
  const nonCurrent = create('2211', 'Loan Borrowings Non-Current Control', 'liability');
  const cash = create('1010', 'Operating Cash Account', 'asset');
  const loss = create('5910', 'Loan Modification Loss Expense', 'expense');
  const gain = create('4910', 'Loan Modification Gain Income', 'income');
  for (const acc of [current, nonCurrent]) {
    db.prepare("UPDATE accounts SET is_control_account = 1, owner_module_key = 'entry.loan' WHERE id = ?").run(acc.id);
  }
  const insertAssignment = db.prepare(`
    INSERT INTO control_account_role_assignments (
      assignment_ref, ledger_id, role_id, account_id, scope_key, owner_module_key,
      effective_from, created_at
    ) VALUES (?, ?, ?, ?, ?, 'entry.loan', '2026-01-01', '2026-01-01T00:00:00Z')
  `);
  insertAssignment.run('loan_cur_default', ledgerId, 'loan.borrowings_current', current.id, 'default');
  insertAssignment.run('loan_noncur_default', ledgerId, 'loan.borrowings_non_current', nonCurrent.id, 'default');
  const svc = createLedgerEventsService(db, ledger);
  return { db, ledger, ledgerId, svc, accounts: { current, nonCurrent, cash, loss, gain } };
}

function journalLines(db, entryId) {
  return db.prepare('SELECT account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents FROM journal_lines WHERE entry_id = ? ORDER BY id').all(entryId).map((row) => ({ ...row }));
}

test('#1112 AC-03/AC-04: reclassification resolves canonical Loan roles, ignores producer lines, and auto-reverses', (t) => {
  const { db, svc, ledgerId, accounts } = setupBooks(t);
  const payload = {
    asOfDate: '2026-12-01',
    autoReverseDate: '2026-12-02',
    amountCents: 50000,
    totalCarryingCents: 200000,
    totalCurrentCents: 50000,
    totalNonCurrentCents: 150000,
    covenantBreachReclassifiedCount: 0,
    journalLinesSpec: [
      { role: 'BORROWINGS_CURRENT', side: 'DEBIT', amountCents: 999999 },
      { role: 'BORROWINGS_NON_CURRENT', side: 'CREDIT', amountCents: 999999 },
    ],
  };
  const posted = svc.processLedgerEvent({
    idempotencyKey: 'loan:test:reclass:1',
    eventType: 'LOAN_LIABILITY_RECLASSIFIED',
    sourceSystem: 'entry.loan',
    sourceModuleGuid: SOURCE_GUID,
    entityId: 'default',
    ledgerId,
    effectiveDate: '2026-12-01',
    externalRef: 'reclass-2026-12-01',
    payload,
    verifiedModuleProducer: true,
    actor: OPERATOR_ACTOR,
  });
  assert.equal(posted.status, 'posted');
  const lines = journalLines(db, posted.journalEntryId);
  assert.deepEqual(lines, [
    { accountId: accounts.nonCurrent.id, debitCents: 50000, creditCents: 0 },
    { accountId: accounts.current.id, debitCents: 0, creditCents: 50000 },
  ]);
  const entry = db.prepare('SELECT auto_reverse AS autoReverse, reverse_date AS reverseDate FROM journal_entries WHERE id = ?').get(posted.journalEntryId);
  assert.equal(Number(entry.autoReverse), 1);
  assert.equal(String(entry.reverseDate).slice(0, 10), '2026-12-02');

  const replay = svc.processLedgerEvent({
    idempotencyKey: 'loan:test:reclass:1',
    eventType: 'LOAN_LIABILITY_RECLASSIFIED',
    sourceSystem: 'entry.loan',
    sourceModuleGuid: SOURCE_GUID,
    entityId: 'default',
    ledgerId,
    effectiveDate: '2026-12-01',
    externalRef: 'reclass-2026-12-01',
    payload,
    verifiedModuleProducer: true,
    actor: OPERATOR_ACTOR,
  });
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.journalEntryId, posted.journalEntryId);

  assert.throws(() => svc.processLedgerEvent({
    idempotencyKey: 'loan:test:reclass:1',
    eventType: 'LOAN_LIABILITY_RECLASSIFIED',
    sourceSystem: 'entry.loan',
    sourceModuleGuid: SOURCE_GUID,
    entityId: 'default',
    ledgerId,
    effectiveDate: '2026-12-01',
    externalRef: 'reclass-2026-12-01',
    payload: { ...payload, totalCurrentCents: 50001, totalNonCurrentCents: 149999, amountCents: 50001 },
    verifiedModuleProducer: true,
    actor: OPERATOR_ACTOR,
  }), (err) => err.status === 409);

  assert.throws(() => svc.processLedgerEvent({
    idempotencyKey: 'loan:test:reclass:2',
    eventType: 'LOAN_LIABILITY_RECLASSIFIED',
    sourceSystem: 'entry.loan',
    sourceModuleGuid: SOURCE_GUID,
    entityId: 'missing-entity',
    ledgerId,
    effectiveDate: '2026-12-01',
    externalRef: 'reclass-2026-12-02',
    payload: { ...payload, asOfDate: '2026-12-01' },
    verifiedModuleProducer: true,
    actor: OPERATOR_ACTOR,
  }), (err) => err.status === 422 && err.code === 'CONTROL_ACCOUNT_ROLE_UNASSIGNED');

  assert.throws(() => svc.processLedgerEvent({
    idempotencyKey: 'loan:test:reclass:3',
    eventType: 'LOAN_LIABILITY_RECLASSIFIED',
    sourceSystem: 'entry.loan',
    sourceModuleGuid: SOURCE_GUID,
    entityId: 'default',
    ledgerId,
    effectiveDate: '2026-12-01',
    externalRef: 'reclass-2026-12-03',
    payload: { ...payload, totalNonCurrentCents: 149000 },
    verifiedModuleProducer: true,
    actor: OPERATOR_ACTOR,
  }), (err) => err.status === 422 && err.code === 'LOAN_RECLASSIFICATION_TOTAL_MISMATCH');
});

test('#1112 AC-03/AC-04: modification v2 events post balanced journals and reject incomplete v1', (t) => {
  const { db, svc, ledgerId, accounts } = setupBooks(t);
  const base = {
    trancheId: 1,
    modificationType: 'EARLY_REPAYMENT_PARTIAL',
    isSubstantialModification: false,
    pvDeltaPct: 0,
    scheduleVersion: 2,
    oldCarryingValueCents: 95000,
    carryingPrincipalCents: 100000,
    newPvAtOrigEirCents: 0,
    liabilityDerecognisedCents: 19000,
    liabilityRecognisedCents: 0,
    settlementConsiderationCents: 20500,
    pnlGainLossCents: -1500,
    breakCostCents: 500,
    feeWriteoffCents: 1000,
    modificationFeeCents: 0,
  };
  const post = (key, payload, eventVersion = 2) => svc.processLedgerEvent({
    idempotencyKey: key,
    eventType: 'LOAN_MODIFIED_OR_EXTINGUISHED',
    eventVersion,
    sourceSystem: 'entry.loan',
    sourceModuleGuid: SOURCE_GUID,
    entityId: 'default',
    ledgerId,
    effectiveDate: '2026-12-05',
    externalRef: key,
    payload,
    verifiedModuleProducer: true,
    actor: OPERATOR_ACTOR,
  });

  const partial = post('loan:test:mod:partial', base);
  assert.equal(partial.status, 'posted');
  assert.deepEqual(journalLines(db, partial.journalEntryId), [
    { accountId: accounts.current.id, debitCents: 19000, creditCents: 0 },
    { accountId: accounts.cash.id, debitCents: 0, creditCents: 20500 },
    { accountId: accounts.loss.id, debitCents: 1500, creditCents: 0 },
  ]);

  const substantial = post('loan:test:mod:substantial', {
    ...base,
    modificationType: 'REFINANCING_MODIFICATION',
    isSubstantialModification: true,
    pvDeltaPct: 0.12,
    liabilityDerecognisedCents: 95000,
    liabilityRecognisedCents: 100000,
    settlementConsiderationCents: 1000,
    pnlGainLossCents: -6000,
    feeWriteoffCents: 5000,
    modificationFeeCents: 1000,
  });
  assert.deepEqual(journalLines(db, substantial.journalEntryId), [
    { accountId: accounts.current.id, debitCents: 95000, creditCents: 0 },
    { accountId: accounts.current.id, debitCents: 0, creditCents: 100000 },
    { accountId: accounts.cash.id, debitCents: 0, creditCents: 1000 },
    { accountId: accounts.loss.id, debitCents: 6000, creditCents: 0 },
  ]);

  const nonSub = post('loan:test:mod:nonsub', {
    ...base,
    modificationType: 'REFINANCING_MODIFICATION',
    isSubstantialModification: false,
    pvDeltaPct: 0.035,
    newPvAtOrigEirCents: 98000,
    liabilityDerecognisedCents: 95000,
    liabilityRecognisedCents: 98000,
    settlementConsiderationCents: 0,
    pnlGainLossCents: -3000,
    feeWriteoffCents: 0,
  });
  assert.deepEqual(journalLines(db, nonSub.journalEntryId), [
    { accountId: accounts.current.id, debitCents: 95000, creditCents: 0 },
    { accountId: accounts.current.id, debitCents: 0, creditCents: 98000 },
    { accountId: accounts.loss.id, debitCents: 3000, creditCents: 0 },
  ]);

  const split = post('loan:test:mod:v3split', {
    ...base,
    isSubstantialModification: true,
    modificationType: 'REFINANCING_MODIFICATION',
    liabilityDerecognisedCents: 95000,
    liabilityRecognisedCents: 100000,
    settlementConsiderationCents: 1000,
    pnlGainLossCents: -6000,
    feeWriteoffCents: 5000,
    modificationFeeCents: 1000,
    derecognisedCurrentCents: 50000,
    derecognisedNonCurrentCents: 45000,
    recognisedCurrentCents: 60000,
    recognisedNonCurrentCents: 40000,
  }, 3);
  assert.deepEqual(journalLines(db, split.journalEntryId), [
    { accountId: accounts.current.id, debitCents: 50000, creditCents: 0 },
    { accountId: accounts.nonCurrent.id, debitCents: 45000, creditCents: 0 },
    { accountId: accounts.current.id, debitCents: 0, creditCents: 60000 },
    { accountId: accounts.nonCurrent.id, debitCents: 0, creditCents: 40000 },
    { accountId: accounts.cash.id, debitCents: 0, creditCents: 1000 },
    { accountId: accounts.loss.id, debitCents: 6000, creditCents: 0 },
  ]);

  assert.throws(() => post('loan:test:mod:v1', {
    trancheId: 1,
    modificationType: 'REFINANCING_MODIFICATION',
    isSubstantialModification: false,
    pvDeltaPct: 0.035,
    amountCents: 1250,
    pnlGainLossCents: -1250,
    breakCostCents: 500,
    feeWriteoffCents: 750,
  }, 1), (err) => err.status === 422 && err.code === 'LOAN_MODIFICATION_V2_REQUIRED');

  assert.throws(() => post('loan:test:mod:mismatch', {
    ...base,
    pnlGainLossCents: -1400,
  }), (err) => err.status === 422 && err.code === 'LOAN_MODIFICATION_ACCOUNTING_MISMATCH');
});

test('#1112 AC-03: Loan producer deduplicates reclassification and modification operations and rejects changed outbox payloads', () => {
  const db = openLoanDatabase(':memory:');
  const svc = createCorporateLoanService(db);
  try {
    const fac = svc.createMasterFacility({
      facilityCode: 'CONTRIB-1112',
      name: 'Posting Contract Facility',
      facilityType: 'TERM',
      totalCommitmentCents: 5_000_000_00,
      expiryDate: '2030-06-30',
    });
    const draw = svc.drawTranche(fac.id, {
      trancheCode: 'CONTRIB-T1',
      drawdownDate: '2026-07-01',
      principalCents: 3_600_000_00,
      establishmentFeeCents: 10_000_00,
      annualRateBps: 600,
      termMonths: 36,
      repaymentType: 'AMORTIZING',
    });
    const firstReclass = svc.reclassifyLoanLiabilities({ asOfDate: '2027-06-30', operationKey: 'op-reclass-001' });
    const secondReclass = svc.reclassifyLoanLiabilities({ asOfDate: '2027-06-30', operationKey: 'op-reclass-001' });
    assert.equal(secondReclass.idempotentReplay, true);
    assert.equal(secondReclass.reclassificationId, firstReclass.reclassificationId);
    assert.equal(secondReclass.outboxEvent.outboxEventId, firstReclass.outboxEvent.outboxEventId);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM loan_reclassifications').get().c, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM loan_events_outbox').get().c, 2);

    const modArgs = {
      modificationType: 'REFINANCING_MODIFICATION',
      effectiveDate: '2027-07-01',
      revisedAnnualRateBps: 625,
      revisedTermMonths: 36,
      reason: 'contribution test',
      operationKey: 'op-mod-001',
    };
    const firstMod = svc.applyLoanModification(draw.tranche.id, modArgs, { userId: 'loan-maker', approvedBy: 'loan-checker' });
    const secondMod = svc.applyLoanModification(draw.tranche.id, modArgs, { userId: 'loan-maker', approvedBy: 'loan-checker' });
    assert.equal(secondMod.idempotentReplay, true);
    assert.equal(secondMod.modificationId, firstMod.modificationId);
    assert.equal(secondMod.scheduleVersion, firstMod.scheduleVersion);
    assert.equal(secondMod.outboxEvent.outboxEventId, firstMod.outboxEvent.outboxEventId);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM loan_modifications').get().c, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM loan_events_outbox').get().c, 3);
    const modRow = db.prepare("SELECT event_version AS eventVersion, payload_json AS payloadJson FROM loan_events_outbox WHERE event_type = 'LOAN_MODIFIED_OR_EXTINGUISHED'").get();
    assert.equal(Number(modRow.eventVersion), 3);
    const modPayload = JSON.parse(modRow.payloadJson);
    assert.equal(modPayload.derecognisedCurrentCents + modPayload.derecognisedNonCurrentCents, modPayload.liabilityDerecognisedCents);
    assert.equal(modPayload.recognisedCurrentCents + modPayload.recognisedNonCurrentCents, modPayload.liabilityRecognisedCents);

    assert.throws(() => enqueueLoanOutboxEvent(db, {
      eventType: 'LOAN_LIABILITY_RECLASSIFIED',
      facilityId: fac.id,
      idempotencyKey: 'op-reclass-001',
      payload: { changed: true },
    }), (err) => err.status === 409 && err.code === 'IDEMPOTENCY_KEY_CONFLICT');
  } finally {
    db.close();
  }
});
