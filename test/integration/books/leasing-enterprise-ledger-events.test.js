import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';

function createFixture(t) {
  const db = createDatabase(':memory:');
  const ledger = createLedger(db);
  const events = createLedgerEventsService(db, ledger);
  const ledgerId = 1;
  const control = (code, name, type) => ledger.createAccount({
    code,
    name,
    type,
    isControlAccount: true,
    ownerModuleKey: 'entry.lease',
  }, ledgerId);
  const rou = control('1650', 'Right-of-Use Asset', 'asset');
  const liability = control('2450', 'Lease Liability', 'liability');
  const currentLiability = control('2440', 'Lease Liability - Current', 'liability');
  const gain = ledger.createAccount({ code: '4900', name: 'Lease Remeasurement Gain', type: 'income' }, ledgerId);
  const loss = ledger.createAccount({ code: '5900', name: 'Lease Remeasurement Loss', type: 'expense' }, ledgerId);
  const settlement = ledger.createAccount({ code: '1050', name: 'Lease Settlement Clearing', type: 'asset' }, ledgerId);
  t.after(() => db.close());
  return { db, ledger, events, ledgerId, rou, liability, currentLiability, gain, loss, settlement };
}

function journalLines(db, journalEntryId) {
  return db.prepare(
    `SELECT jl.account_id AS accountId, jl.debit_cents AS debitCents, jl.credit_cents AS creditCents
     FROM journal_lines jl WHERE jl.entry_id = ? ORDER BY jl.id`
  ).all(journalEntryId).map((line) => ({
    accountId: Number(line.accountId),
    debitCents: Number(line.debitCents),
    creditCents: Number(line.creditCents),
  }));
}

const baseEvent = {
  entityId: 'default',
  sourceSystem: 'entry.lease',
  effectiveDate: '2026-12-31',
  verifiedModuleProducer: true,
  strictPostingRules: true,
};

test('#1178 AC-03.2: Books derives fixed journals for lease modification, CPI and AASB 121 FX remeasurements', (t) => {
  const { db, events, rou, liability, gain, loss } = createFixture(t);

  const modification = events.processLedgerEvent({
    ...baseEvent,
    idempotencyKey: 'lease-enterprise-mod-1',
    eventType: 'LEASE_MODIFIED_OR_REMEASURED',
    description: 'Term extension remeasurement',
    payload: {
      contractId: 1,
      modificationType: 'PARTIAL_SCOPE_REDUCTION',
      scheduleVersion: 2,
      amountCents: 20000,
      liabilityAdjustmentCents: -20000,
      rouAdjustmentCents: -15000,
      pnlGainLossCents: 5000,
    },
  });
  assert.equal(modification.status, 'posted');
  assert.deepEqual(journalLines(db, modification.journalEntryId), [
    { accountId: liability.id, debitCents: 20000, creditCents: 0 },
    { accountId: rou.id, debitCents: 0, creditCents: 15000 },
    { accountId: gain.id, debitCents: 0, creditCents: 5000 },
  ]);

  const cpi = events.processLedgerEvent({
    ...baseEvent,
    idempotencyKey: 'lease-enterprise-cpi-1',
    eventType: 'LEASE_MODIFIED_OR_REMEASURED',
    description: 'CPI remeasurement',
    payload: {
      accountingStandard: 'AASB16_IFRS16',
      remeasured: true,
      liabilityAdjustmentCents: 25000,
      newLiabilityCents: 125000,
      newRouAssetCents: 125000,
      variableLeaseExpenseDeltaPerPeriodCents: 0,
    },
  });
  assert.equal(cpi.status, 'posted');
  assert.deepEqual(journalLines(db, cpi.journalEntryId), [
    { accountId: liability.id, debitCents: 0, creditCents: 25000 },
    { accountId: rou.id, debitCents: 25000, creditCents: 0 },
  ]);

  const fxLoss = events.processLedgerEvent({
    ...baseEvent,
    idempotencyKey: 'lease-enterprise-fx-loss-1',
    eventType: 'LEASE_MODIFIED_OR_REMEASURED',
    description: 'AASB 121 FX remeasurement loss',
    payload: {
      contractId: 1,
      aasb121FxRemeasurement: true,
      leaseCurrency: 'USD',
      functionalCurrency: 'AUD',
      historicalFxRate: 1.5,
      closingFxRate: 1.6,
      amountCents: 5000,
      unrealizedFxGainLossCents: -5000,
    },
  });
  assert.equal(fxLoss.status, 'posted');
  assert.deepEqual(journalLines(db, fxLoss.journalEntryId), [
    { accountId: liability.id, debitCents: 0, creditCents: 5000 },
    { accountId: loss.id, debitCents: 5000, creditCents: 0 },
  ]);

  const fxGain = events.processLedgerEvent({
    ...baseEvent,
    idempotencyKey: 'lease-enterprise-fx-gain-1',
    eventType: 'LEASE_MODIFIED_OR_REMEASURED',
    description: 'AASB 121 FX remeasurement gain',
    payload: {
      contractId: 1,
      aasb121FxRemeasurement: true,
      leaseCurrency: 'USD',
      functionalCurrency: 'AUD',
      historicalFxRate: 1.5,
      closingFxRate: 1.4,
      amountCents: 5000,
      unrealizedFxGainLossCents: 5000,
    },
  });
  assert.equal(fxGain.status, 'posted');
  assert.deepEqual(journalLines(db, fxGain.journalEntryId), [
    { accountId: liability.id, debitCents: 5000, creditCents: 0 },
    { accountId: gain.id, debitCents: 0, creditCents: 5000 },
  ]);
});

test('#1178 AC-03.2: Books reclassifies lease liability current/non-current using its own control accounts', (t) => {
  const { db, events, liability, currentLiability } = createFixture(t);
  const posted = events.processLedgerEvent({
    ...baseEvent,
    idempotencyKey: 'lease-enterprise-reclass-1',
    eventType: 'LEASE_LIABILITY_RECLASSIFIED',
    effectiveDate: '2026-12-31',
    payload: {
      asOfDate: '2026-12-31',
      autoReverseDate: '2027-01-01',
      amountCents: 30000,
      totalCarryingCents: 100000,
      totalCurrentCents: 30000,
      totalNonCurrentCents: 70000,
      contractCount: 1,
      journalLinesSpec: [
        { role: 'LEASE_LIABILITY_NON_CURRENT', side: 'DEBIT', amountCents: 30000 },
        { role: 'LEASE_LIABILITY_CURRENT', side: 'CREDIT', amountCents: 30000 },
      ],
    },
  });
  assert.equal(posted.status, 'posted');
  assert.deepEqual(journalLines(db, posted.journalEntryId), [
    { accountId: liability.id, debitCents: 30000, creditCents: 0 },
    { accountId: currentLiability.id, debitCents: 0, creditCents: 30000 },
  ]);
});

test('#1178 AC-03.2: Books derives the lease termination derecognition, gain and settlement journal', (t) => {
  const { db, events, rou, liability, gain, settlement } = createFixture(t);
  const posted = events.processLedgerEvent({
    ...baseEvent,
    idempotencyKey: 'lease-enterprise-termination-1',
    eventType: 'LEASE_CASUALTY_OR_TERMINATED',
    payload: {
      contractId: 1,
      modificationType: 'EARLY_TERMINATION',
      scheduleVersion: 2,
      amountCents: 100000,
      liabilityAdjustmentCents: -100000,
      rouAdjustmentCents: -80000,
      pnlGainLossCents: 15000,
    },
  });
  assert.equal(posted.status, 'posted');
  assert.deepEqual(journalLines(db, posted.journalEntryId), [
    { accountId: liability.id, debitCents: 100000, creditCents: 0 },
    { accountId: rou.id, debitCents: 0, creditCents: 80000 },
    { accountId: gain.id, debitCents: 0, creditCents: 15000 },
    { accountId: settlement.id, debitCents: 0, creditCents: 5000 },
  ]);
});

test('#1178 AC-03.2: Books fails closed on inconsistent lease facts, missing split accounts, ambiguous control accounts and untrusted producers', (t) => {
  const { db, ledger, events, rou } = createFixture(t);

  assert.throws(() => events.processLedgerEvent({
    ...baseEvent,
    idempotencyKey: 'lease-enterprise-bad-pnl',
    eventType: 'LEASE_MODIFIED_OR_REMEASURED',
    payload: {
      contractId: 1,
      modificationType: 'TERM_EXTENSION_REASSESSMENT',
      scheduleVersion: 2,
      amountCents: 15000,
      liabilityAdjustmentCents: 15000,
      rouAdjustmentCents: 15000,
      pnlGainLossCents: 1000,
    },
  }), (err) => err.code === 'LEASE_REMEASUREMENT_PAYLOAD_INVALID' && err.status === 422);

  assert.throws(() => events.processLedgerEvent({
    ...baseEvent,
    idempotencyKey: 'lease-enterprise-bad-reclass',
    eventType: 'LEASE_LIABILITY_RECLASSIFIED',
    payload: {
      asOfDate: '2026-12-31',
      autoReverseDate: '2027-01-01',
      amountCents: 30000,
      totalCarryingCents: 100000,
      totalCurrentCents: 30000,
      totalNonCurrentCents: 60000,
      contractCount: 1,
      journalLinesSpec: [
        { role: 'LEASE_LIABILITY_NON_CURRENT', side: 'DEBIT', amountCents: 30000 },
        { role: 'LEASE_LIABILITY_CURRENT', side: 'CREDIT', amountCents: 30000 },
      ],
    },
  }), (err) => err.code === 'LEASE_RECLASSIFICATION_PAYLOAD_INVALID' && err.status === 422);

  assert.throws(() => events.processLedgerEvent({
    ...baseEvent,
    idempotencyKey: 'lease-enterprise-bad-termination',
    eventType: 'LEASE_CASUALTY_OR_TERMINATED',
    payload: {
      contractId: 1,
      modificationType: 'EARLY_TERMINATION',
      scheduleVersion: 2,
      amountCents: 80000,
      liabilityAdjustmentCents: -80000,
      rouAdjustmentCents: -80000,
      pnlGainLossCents: 10000,
    },
  }), (err) => err.code === 'LEASE_TERMINATION_PAYLOAD_INVALID' && err.status === 422);

  assert.throws(() => events.processLedgerEvent({
    ...baseEvent,
    idempotencyKey: 'lease-enterprise-caller-lines',
    eventType: 'LEASE_LIABILITY_RECLASSIFIED',
    payload: {
      asOfDate: '2026-12-31',
      autoReverseDate: '2027-01-01',
      amountCents: 30000,
      totalCarryingCents: 100000,
      totalCurrentCents: 30000,
      totalNonCurrentCents: 70000,
      contractCount: 1,
      journalLinesSpec: [
        { role: 'LEASE_LIABILITY_NON_CURRENT', side: 'DEBIT', amountCents: 30000 },
        { role: 'LEASE_LIABILITY_CURRENT', side: 'CREDIT', amountCents: 30000 },
      ],
      journalLines: [{ accountId: 1, debit: '300.00', credit: '0' }],
    },
  }), (err) => /journalLines|arbitrary posting lines|schema/i.test(`${err.code} ${err.message}`));

  assert.throws(() => events.processLedgerEvent({
    ...baseEvent,
    idempotencyKey: 'lease-enterprise-untrusted',
    verifiedModuleProducer: false,
    eventType: 'LEASE_CASUALTY_OR_TERMINATED',
    payload: {
      contractId: 1,
      modificationType: 'EARLY_TERMINATION',
      scheduleVersion: 2,
      amountCents: 100000,
      liabilityAdjustmentCents: -100000,
      rouAdjustmentCents: -80000,
      pnlGainLossCents: 15000,
    },
  }), (err) => err.status === 403);

  // Ambiguous ROU asset control mapping fails closed before any journal is created.
  ledger.createAccount({
    code: '1651',
    name: 'Right-of-Use Asset - Second Class',
    type: 'asset',
    isControlAccount: true,
    ownerModuleKey: 'entry.lease',
  }, 1);
  const journalCountBefore = Number(db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count);
  assert.throws(() => events.processLedgerEvent({
    ...baseEvent,
    idempotencyKey: 'lease-enterprise-ambiguous-rou',
    eventType: 'LEASE_MODIFIED_OR_REMEASURED',
    payload: {
      contractId: 1,
      modificationType: 'TERM_EXTENSION_REASSESSMENT',
      scheduleVersion: 2,
      amountCents: 15000,
      liabilityAdjustmentCents: 15000,
      rouAdjustmentCents: 15000,
      pnlGainLossCents: 0,
    },
  }), (err) => err.code === 'LEASE_ROU_CONTROL_ACCOUNT_AMBIGUOUS' && err.status === 422);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count), journalCountBefore);
  assert.ok(rou.id > 0);
});
