import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, OPENING_EQUITY_CODE } from '../src/db.js';
import { createLedger, LedgerError, parseAmountToCents } from '../src/ledger.js';
import { createApp } from '../src/app.js';

test('parseAmountToCents handles currency strings accurately without float drift', () => {
  assert.equal(parseAmountToCents(''), 0);
  assert.equal(parseAmountToCents('0'), 0);
  assert.equal(parseAmountToCents('19.99'), 1999);
  assert.equal(parseAmountToCents('$1,250.50'), 125050);
  assert.equal(parseAmountToCents('-42.05'), -4205);
  assert.equal(parseAmountToCents('.5'), 50);
  assert.throws(() => parseAmountToCents('1.005'), LedgerError);
  assert.throws(() => parseAmountToCents('abc'), LedgerError);
});

test('opening balances auto-offset to Opening Balance Equity and keep books balanced', () => {
  const db = createDatabase(':memory:');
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

  assert.equal(result.entry.entryDate, '2026-01-01');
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

  db.close();
});

test('re-saving opening balances replaces previous opening entry cleanly and handles negative balances', () => {
  const db = createDatabase(':memory:');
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
  assert.equal(entries.length, 1);
  assert.equal(entries[0].entryDate, '2026-01-02');
  assert.equal(entries[0].totalDebitCents, 75000);
  assert.equal(entries[0].totalCreditCents, 75000);

  const summary = ledger.getSummary();
  assert.equal(summary.totals.assetsCents, -25000);
  assert.equal(summary.totals.liabilitiesCents, 50000);
  assert.equal(summary.totals.equityCents, -75000);
  assert.equal(summary.totals.isAccountingEquationBalanced, true);

  // Clearing all balances removes the opening entry
  ledger.saveOpeningBalances({ entryDate: '2026-01-02', balances: [] });
  assert.equal(ledger.listJournalEntries().length, 0);

  db.close();
});

test('accounts can be created and deleted only when unused and non-system', () => {
  const db = createDatabase(':memory:');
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

  // Clear opening balance, then deletion succeeds
  ledger.saveOpeningBalances({ entryDate: '2026-01-01', balances: [] });
  const deleted = ledger.deleteAccount(petty.id);
  assert.equal(deleted.deletedId, petty.id);

  db.close();
});

test('Express API serves state, accounts, and opening balances end-to-end', async () => {
  const db = createDatabase(':memory:');
  const app = createApp(db);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Opening Balances/);

    const createRes = await fetch(`${base}/api/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '1300', name: 'Investment Account', type: 'asset' }),
    });
    assert.equal(createRes.status, 201);
    const { account } = await createRes.json();

    const saveRes = await fetch(`${base}/api/opening-balances`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entryDate: '2026-11-29',
        description: 'Opening Balances',
        balances: [{ accountId: account.id, amount: '2500.75' }],
      }),
    });
    assert.equal(saveRes.status, 200);
    const updated = await saveRes.json();
    assert.equal(updated.totals.assetsCents, 250075);
    assert.equal(updated.totals.equityCents, 250075);
    assert.equal(updated.totals.isTrialBalanceBalanced, true);
    assert.equal(updated.journalEntries.length, 1);

    // Post an income entry via API
    const allAccounts = updated.accounts;
    const checking = allAccounts.find((a) => a.code === '1100');
    const income = allAccounts.find((a) => a.code === '4000');
    const expense = allAccounts.find((a) => a.code === '5000');

    const incRes = await fetch(`${base}/api/journal-entries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entryDate: '2026-11-29',
        description: 'Client Invoice #101',
        lines: [
          { accountId: checking.id, debitCents: 100000, creditCents: 0 },
          { accountId: income.id, debitCents: 0, creditCents: 100000 },
        ],
      }),
    });
    assert.equal(incRes.status, 201);
    const afterIncome = await incRes.json();
    assert.equal(afterIncome.totals.netIncomeCents, 100000);
    assert.equal(afterIncome.totals.isAccountingEquationBalanced, true);

    // Post an expense entry via API
    const expRes = await fetch(`${base}/api/journal-entries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entryDate: '2026-11-29',
        description: 'Office Supplies',
        lines: [
          { accountId: expense.id, debitCents: 15025, creditCents: 0 },
          { accountId: checking.id, debitCents: 0, creditCents: 15025 },
        ],
      }),
    });
    assert.equal(expRes.status, 201);
    const afterExpense = await expRes.json();
    assert.equal(afterExpense.totals.incomeCents, 100000);
    assert.equal(afterExpense.totals.expensesCents, 15025);
    assert.equal(afterExpense.totals.netIncomeCents, 84975);
    assert.equal(afterExpense.totals.isAccountingEquationBalanced, true);

    // Delete the expense entry via API
    const delRes = await fetch(`${base}/api/journal-entries/${afterExpense.entry.id}`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
    const afterDelete = await delRes.json();
    assert.equal(afterDelete.totals.expensesCents, 0);
    assert.equal(afterDelete.totals.netIncomeCents, 100000);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test('createJournalEntry enforces balance, multi-line splits, and protects opening entries from deletion', () => {
  const db = createDatabase(':memory:');
  const ledger = createLedger(db);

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
  const split = ledger.createJournalEntry({
    entryDate: '2026-11-29',
    description: 'Split payment',
    lines: [
      { accountId: expense.id, debit: '100.00', memo: 'Hardware' },
      { accountId: checking.id, credit: '60.00' },
      { accountId: cash.id, credit: '40.00' },
    ],
  });
  assert.equal(split.lines.length, 3);
  assert.equal(split.totalDebitCents, 10000);
  assert.equal(split.totalCreditCents, 10000);

  // Opening entry cannot be deleted via deleteJournalEntry
  const opening = ledger.saveOpeningBalances({
    entryDate: '2026-01-01',
    balances: [{ accountId: checking.id, amount: '500' }],
  });
  assert.throws(
    () => ledger.deleteJournalEntry(opening.entry.id),
    (err) => err instanceof LedgerError && err.status === 400
  );

  db.close();
});
