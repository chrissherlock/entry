import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, OPENING_EQUITY_CODE } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';

test('opening balances auto-offset to Opening Balance Equity and keep books balanced', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const ledger = createLedger(db);

  const accounts = ledger.listAccounts();
  const checking = accounts.find((a) => a.code === '1100');
  const creditCard = accounts.find((a) => a.code === '2000');

  // Checking $5,000.00 (asset -> DR 500000), Credit Card $1,200.00 (liability -> CR 120000)
  // Expected auto-offset: Opening Balance Equity CR 380000 ($3,800.00)
  const result = ledger.saveOpeningBalances({
    entryDate: '2026-01-01',
    description: 'Initial balances',
    balances: [
      { accountId: checking.id, amount: '5000.00' },
      { accountId: creditCard.id, amount: '1200.00' },
    ],
  });

  assert.equal(result.entry.entryDate, '2026-01-01T00:00:00.000Z');
  assert.equal(result.entry.lines.length, 3);

  const offsetLine = result.entry.lines.find((l) => l.accountCode === OPENING_EQUITY_CODE);
  assert.ok(offsetLine);
  assert.equal(offsetLine.debitCents, 0);
  assert.equal(offsetLine.creditCents, 380000);

  const summary = ledger.getSummary();
  assert.equal(summary.totals.isTrialBalanceBalanced, true);
  assert.equal(summary.totals.isAccountingEquationBalanced, true);
  assert.equal(summary.totals.totalDebitCents, 500000);
  assert.equal(summary.totals.totalCreditCents, 500000);
  assert.equal(summary.totals.assetsCents, 500000);
  assert.equal(summary.totals.liabilitiesCents, 120000);
  assert.equal(summary.totals.equityCents, 380000);
});

test('re-saving opening balances replaces previous opening entry cleanly and handles negative balances', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const ledger = createLedger(db);

  const checking = ledger.listAccounts().find((a) => a.code === '1100');
  const creditCard = ledger.listAccounts().find((a) => a.code === '2000');

  ledger.saveOpeningBalances({
    entryDate: '2026-01-01',
    balances: [{ accountId: checking.id, amount: '1000' }],
  });

  // Now revise: overdrawn checking (-$250) and credit card balance ($500) -> net deficit $750
  // Opening Balance Equity must be debited $750 to balance!
  ledger.saveOpeningBalances({
    entryDate: '2026-01-02',
    balances: [
      { accountId: checking.id, amount: '-250.00' },
      { accountId: creditCard.id, amount: '500.00' },
    ],
  });

  const entries = ledger.listJournalEntries();
  // #77: prior opening entry is immutably reversed (original + reversal + new opening = 3)
  assert.equal(entries.length, 3);
  const activeOpenings = entries.filter((e) => e.entryType === 'opening' && !e.voidedByEntryId);
  assert.equal(activeOpenings.length, 1);
  assert.equal(activeOpenings[0].entryDate, '2026-01-02T00:00:00.000Z');
  assert.equal(activeOpenings[0].totalDebitCents, 75000);
  assert.equal(activeOpenings[0].totalCreditCents, 75000);

  const summary = ledger.getSummary();
  assert.equal(summary.totals.assetsCents, -25000);
  assert.equal(summary.totals.liabilitiesCents, 50000);
  assert.equal(summary.totals.equityCents, -75000);
  assert.equal(summary.totals.isAccountingEquationBalanced, true);

  // Clearing all balances immutably reverses the active opening entry (0 active openings, $0 balances)
  ledger.saveOpeningBalances({ entryDate: '2026-01-02', balances: [] });
  assert.equal(ledger.getOpeningBalances().entry, null);
  assert.equal(ledger.getSummary().totals.assetsCents, 0);
});

test('accounts can be created and deleted only when unused and non-system', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const ledger = createLedger(db);

  const petty = ledger.createAccount({ code: '1050', name: 'Petty Cash', type: 'asset' });
  assert.equal(petty.code, '1050');
  assert.equal(petty.normalSide, 'debit');

  // Duplicate code rejected
  assert.throws(
    () => ledger.createAccount({ code: '1050', name: 'Duplicate', type: 'asset' }),
    (err) => err instanceof LedgerError && err.status === 409
  );

  // System account cannot be deleted
  const openingEquity = ledger.listAccounts().find((a) => a.code === OPENING_EQUITY_CODE);
  assert.throws(
    () => ledger.deleteAccount(openingEquity.id),
    (err) => err instanceof LedgerError && err.status === 400
  );

  // Used account cannot be deleted
  ledger.saveOpeningBalances({
    entryDate: '2026-01-01',
    balances: [{ accountId: petty.id, amount: '100' }],
  });
  assert.throws(
    () => ledger.deleteAccount(petty.id),
    (err) => err instanceof LedgerError && err.status === 409
  );

  // #77: Even after clearing opening balances via reversal, historical journal lines keep petty immutable (cannot delete)
  ledger.saveOpeningBalances({ entryDate: '2026-01-01', balances: [] });
  assert.throws(
    () => ledger.deleteAccount(petty.id),
    (err) => err instanceof LedgerError && err.status === 409
  );

  // A genuinely unused non-system account can be deleted cleanly
  const unusedAcc = ledger.createAccount({ code: '1051', name: 'Unused Cash', type: 'asset' });
  const deleted = ledger.deleteAccount(unusedAcc.id);
  assert.equal(deleted.deletedId, unusedAcc.id);
});

test('createJournalEntry enforces balance, multi-line splits, and voidJournalEntry posts immutable reversing entries', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);
  const ledger = createLedger(db);

  const admin = auth.listUsers()[0];
  auth.updateUserRegionalSettings(admin.id, {
    useSystemRegional: false,
    country: 'AU',
    timezone: 'Australia/Sydney',
  });
  const sydneyAdmin = auth.listUsers()[0];

  const checking = ledger.listAccounts().find((a) => a.code === '1100');
  const cash = ledger.listAccounts().find((a) => a.code === '1000');
  const expense = ledger.listAccounts().find((a) => a.code === '5000');

  // Unbalanced entry rejected
  assert.throws(
    () =>
      ledger.createJournalEntry({
        entryDate: '2026-11-29',
        description: 'Bad entry',
        lines: [
          { accountId: expense.id, debit: '100.00', credit: '' },
          { accountId: checking.id, debit: '', credit: '90.00' },
        ],
      }),
    (err) => err instanceof LedgerError && err.status === 400
  );

  // Split 3-line transaction succeeds (paid $100 expense with $60 checking + $40 cash)
  const split = ledger.createJournalEntry(
    {
      entryDate: '2026-11-29',
      description: 'Split payment',
      lines: [
        { accountId: expense.id, debit: '100.00', memo: 'Hardware' },
        { accountId: checking.id, credit: '60.00' },
        { accountId: cash.id, credit: '40.00' },
      ],
    },
    undefined,
    sydneyAdmin
  );
  assert.equal(split.lines.length, 3);
  assert.equal(split.totalDebitCents, 10000);
  assert.equal(split.totalCreditCents, 10000);
  assert.equal(split.isVoided, false);

  // Voiding the split entry creates a balanced 3-line reversing entry and nets all accounts back to 0
  const { originalEntry, reversalEntry } = ledger.voidJournalEntry(
    split.id,
    { reason: 'Duplicate payment', reversalDate: '2026-11-30' },
    undefined,
    sydneyAdmin
  );
  assert.equal(originalEntry.isVoided, true);
  assert.equal(originalEntry.voidedByEntryId, reversalEntry.id);
  assert.equal(originalEntry.voidReason, 'Duplicate payment');

  assert.equal(reversalEntry.entryType, 'reversal');
  assert.equal(reversalEntry.reversesEntryId, originalEntry.id);
  assert.equal(reversalEntry.voidReason, 'Duplicate payment');
  assert.equal(reversalEntry.description, 'Void: Split payment');
  assert.equal(reversalEntry.lines.length, 3);
  assert.equal(reversalEntry.totalDebitCents, 10000);
  assert.equal(reversalEntry.totalCreditCents, 10000);
  assert.equal(reversalEntry.createdByTimezone, 'Australia/Sydney');
  assert.match(reversalEntry.createdAt, /Z$/);

  // Net balances return to zero while both immutable entries remain in the journal
  const summaryAfterVoid = ledger.getSummary();
  assert.equal(summaryAfterVoid.totals.expensesCents, 0);
  assert.equal(summaryAfterVoid.totals.assetsCents, 0);
  assert.equal(summaryAfterVoid.totals.isTrialBalanceBalanced, true);
  assert.equal(summaryAfterVoid.totals.isAccountingEquationBalanced, true);
  assert.equal(ledger.listJournalEntries().length, 2);

  // Double-voiding rejected (409)
  assert.throws(
    () => ledger.voidJournalEntry(split.id, {}, undefined, sydneyAdmin),
    (err) => err instanceof LedgerError && err.status === 409
  );

  // Voiding a reversing entry rejected (400)
  assert.throws(
    () => ledger.voidJournalEntry(reversalEntry.id, {}, undefined, sydneyAdmin),
    (err) => err instanceof LedgerError && err.status === 400
  );

  // Opening entry cannot be voided via voidJournalEntry (400)
  const opening = ledger.saveOpeningBalances({
    entryDate: '2026-01-01',
    balances: [{ accountId: checking.id, amount: '500' }],
  });
  assert.throws(
    () => ledger.voidJournalEntry(opening.entry.id),
    (err) => err instanceof LedgerError && err.status === 400
  );

  // Posted history, including a voided/reversing pair, remains immutable when a ledger is deleted.
  const tempSys = ledger.createLedgerSystem({ name: 'Temp Reversal Sys' }, sydneyAdmin);
  const tempCheck = ledger.listAccounts(tempSys.id).find((a) => a.code === '1100');
  const tempExp = ledger.listAccounts(tempSys.id).find((a) => a.code === '5000');
  const tempEntry = ledger.createJournalEntry(
    {
      entryDate: '2026-11-29',
      description: 'Test temp',
      lines: [
        { accountId: tempExp.id, debit: '25.00' },
        { accountId: tempCheck.id, credit: '25.00' },
      ],
    },
    tempSys.id,
    sydneyAdmin
  );
  ledger.voidJournalEntry(tempEntry.id, { reason: 'Cleanup' }, tempSys.id, sydneyAdmin);
  assert.throws(
    () => ledger.deleteLedgerSystem(tempSys.id),
    (err) => err instanceof LedgerError && err.status === 409 && err.code === 'LEDGER_HAS_POSTED_HISTORY'
  );
  assert.equal(ledger.listJournalEntries(tempSys.id).length, 2);
  const emptyTempSys = ledger.createLedgerSystem({ name: 'Empty Temp Sys' }, sydneyAdmin);
  assert.equal(ledger.deleteLedgerSystem(emptyTempSys.id).deletedId, emptyTempSys.id);
});

test('multiple bookkeeping systems stay isolated and can be created and deleted', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const ledger = createLedger(db);

  const [defaultSystem] = ledger.listLedgers();
  assert.equal(defaultSystem.name, 'Default');

  // Cannot delete the only remaining system
  assert.throws(
    () => ledger.deleteLedgerSystem(defaultSystem.id),
    (err) => err instanceof LedgerError && err.status === 400
  );

  // Create a second system seeded with starter accounts
  const business = ledger.createLedgerSystem({ name: 'Business 2026' });
  assert.equal(business.name, 'Business 2026');

  // Duplicate name (case-insensitive) rejected
  assert.throws(
    () => ledger.createLedgerSystem({ name: 'business 2026' }),
    (err) => err instanceof LedgerError && err.status === 409
  );

  const defaultChecking = ledger.listAccounts(defaultSystem.id).find((a) => a.code === '1100');
  const businessChecking = ledger.listAccounts(business.id).find((a) => a.code === '1100');
  assert.notEqual(defaultChecking.id, businessChecking.id);

  // Save opening balance only in Business 2026
  ledger.saveOpeningBalances(
    { entryDate: '2026-01-01', balances: [{ accountId: businessChecking.id, amount: '7500.00' }] },
    business.id
  );

  // Default system remains completely untouched
  assert.equal(ledger.getSummary(defaultSystem.id).totals.assetsCents, 0);
  assert.equal(ledger.getSummary(business.id).totals.assetsCents, 750000);

  // Cross-system account posting is blocked
  const defaultExpense = ledger.listAccounts(defaultSystem.id).find((a) => a.code === '5000');
  assert.throws(
    () =>
      ledger.createJournalEntry(
        {
          entryDate: '2026-01-02',
          description: 'Cross-system leak attempt',
          lines: [
            { accountId: defaultExpense.id, debitCents: 1000, creditCents: 0 },
            { accountId: businessChecking.id, debitCents: 0, creditCents: 1000 },
          ],
        },
        business.id
      ),
    (err) => err instanceof LedgerError && err.status === 400
  );

  // A ledger with posted opening balances cannot be deleted; an empty ledger can.
  assert.throws(
    () => ledger.deleteLedgerSystem(business.id),
    (err) => err instanceof LedgerError && err.status === 409 && err.code === 'LEDGER_HAS_POSTED_HISTORY'
  );
  assert.equal(ledger.getSummary(business.id).totals.assetsCents, 750000);
  const disposable = ledger.createLedgerSystem({ name: 'Disposable 2026' });
  assert.equal(ledger.deleteLedgerSystem(disposable.id).deletedId, disposable.id);
  const remaining = ledger.listLedgers();
  assert.equal(remaining.length, 2);
  assert.ok(remaining.some((system) => system.id === defaultSystem.id));
  assert.ok(remaining.some((system) => system.id === business.id));
});
