import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';

test('getAccountLedger returns chronological account register with running balance, counterparties, carry-forward, and void links', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);
  const ledger = createLedger(db);
  const admin = auth.listUsers()[0];

  const checking = ledger.listAccounts().find((a) => a.code === '1100');
  const income = ledger.listAccounts().find((a) => a.code === '4000');
  const expense = ledger.listAccounts().find((a) => a.code === '5000');

  // Opening balance $1,000 on Jan 1
  ledger.saveOpeningBalances(
    { entryDate: '2026-01-01', balances: [{ accountId: checking.id, amount: '1000.00' }] },
    undefined,
    admin
  );
  // Income $500 on Feb 10
  ledger.createJournalEntry(
    {
      entryDate: '2026-02-10',
      description: 'Client retainer',
      lines: [
        { accountId: checking.id, debit: '500.00' },
        { accountId: income.id, credit: '500.00' },
      ],
    },
    undefined,
    admin
  );
  // Expense $200 on Mar 15 -> later voided on Mar 16
  const errExp = ledger.createJournalEntry(
    {
      entryDate: '2026-03-15',
      description: 'Wrong charge',
      lines: [
        { accountId: expense.id, debit: '200.00' },
        { accountId: checking.id, credit: '200.00' },
      ],
    },
    undefined,
    admin
  );
  const { reversalEntry } = ledger.voidJournalEntry(
    errExp.id,
    { reason: 'Duplicate charge', reversalDate: '2026-03-16' },
    undefined,
    admin
  );

  // Full register for Checking Account (4 chronological rows)
  const full = ledger.getAccountLedger(checking.id);
  assert.equal(full.account.code, '1100');
  assert.equal(full.entries.length, 4);
  assert.deepEqual(
    full.entries.map((e) => e.runningBalanceCents),
    [100000, 150000, 130000, 150000]
  );
  assert.equal(full.entries[1].counterpartySummary, '4000 Sales / Income');
  assert.equal(full.entries[2].isVoided, true);
  assert.equal(full.entries[2].voidedByEntryId, reversalEntry.id);
  assert.equal(full.entries[3].entryType, 'reversal');
  assert.equal(full.entries[3].reversesEntryId, errExp.id);
  assert.equal(full.closingBalanceCents, 150000);

  // Date-filtered register starting Mar 1 carries forward $1,500 from Jan–Feb
  const marchOnly = ledger.getAccountLedger(checking.id, {
    startDate: '2026-03-01',
    endDate: '2026-03-31',
  });
  assert.equal(marchOnly.openingCarryForwardCents, 150000);
  assert.equal(marchOnly.entries.length, 2);
  assert.deepEqual(
    marchOnly.entries.map((e) => e.runningBalanceCents),
    [130000, 150000]
  );
  assert.equal(marchOnly.closingBalanceCents, 150000);
});

test('createItemizedExpense rolls items up into balanced category journal lines while keeping full item traceability and one-click void', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);
  const ledger = createLedger(db);
  const admin = auth.listUsers()[0];
  const viewer = auth.createUser({
    username: 'readonly_v',
    givenName: 'Pat',
    familyName: 'Viewer',
    password: 'Ledger-Pass-91!',
    role: 'viewer',
  });

  const checking = ledger.listAccounts().find((a) => a.code === '1100');
  const groceries = ledger.createAccount({ code: '5100', name: 'Groceries', type: 'expense' });
  const household = ledger.createAccount({ code: '5200', name: 'Household', type: 'expense' });

  // Viewer blocked (403)
  assert.throws(
    () =>
      ledger.createItemizedExpense(
        {
          entryDate: '2026-11-29',
          merchant: 'Woolworths',
          paidFromAccountId: checking.id,
          items: [{ itemName: 'Milk', accountId: groceries.id, quantity: 1, unitPrice: '4.50' }],
        },
        undefined,
        viewer
      ),
    (err) => err instanceof LedgerError && err.status === 403
  );

  // Item targeting same account as Paid From rejected (400)
  assert.throws(
    () =>
      ledger.createItemizedExpense(
        {
          entryDate: '2026-11-29',
          merchant: 'Woolworths',
          paidFromAccountId: checking.id,
          items: [{ itemName: 'Self', accountId: checking.id, quantity: 1, unitPrice: '10.00' }],
        },
        undefined,
        admin
      ),
    (err) => err instanceof LedgerError && err.status === 400
  );

  // Post 5-item Woolworths receipt (2 groceries + 1 coupon discount on groceries + 1 multi-qty household)
  // Groceries: Milk $4.50 + Bread $5.00 - Member Discount $1.50 = $8.00
  // Household: 2 x Lightbulbs @ $9.00 = $18.00
  // Total paid from Checking = $26.00 (2600 cents)
  const receipt = ledger.createItemizedExpense(
    {
      entryDate: '2026-11-29',
      merchant: 'Woolworths',
      receiptNumber: 'WW-9012',
      description: 'Weekly shop',
      paidFromAccountId: checking.id,
      items: [
        { itemName: 'Milk', accountId: groceries.id, quantity: 1, unitPrice: '4.50' },
        { itemName: 'Bread', accountId: groceries.id, quantity: 1, unitPrice: '5.00' },
        { itemName: 'Everyday Rewards Discount', accountId: groceries.id, quantity: 1, unitPrice: '-1.50' },
        { itemName: 'LED Lightbulbs', accountId: household.id, quantity: 2, unitPrice: '9.00' },
      ],
    },
    undefined,
    admin
  );

  assert.equal(receipt.merchant, 'Woolworths');
  assert.equal(receipt.receiptNumber, 'WW-9012');
  assert.equal(receipt.receiptItems.length, 4);
  assert.equal(receipt.totalDebitCents, 2600);
  assert.equal(receipt.totalCreditCents, 2600);
  // Rolled up into exactly 3 journal lines: DR Groceries $8.00, DR Household $18.00, CR Checking $26.00
  assert.equal(receipt.lines.length, 3);
  assert.equal(receipt.lines.find((l) => l.accountId === groceries.id).debitCents, 800);
  assert.equal(receipt.lines.find((l) => l.accountId === household.id).debitCents, 1800);
  assert.equal(receipt.lines.find((l) => l.accountId === checking.id).creditCents, 2600);

  // Two-way traceability from both Groceries register and Checking register
  const grocLedger = ledger.getAccountLedger(groceries.id);
  assert.equal(grocLedger.entries.length, 1);
  assert.equal(grocLedger.entries[0].entryId, receipt.id);
  assert.equal(grocLedger.entries[0].debitCents, 800);
  assert.equal(grocLedger.entries[0].merchant, 'Woolworths');
  assert.equal(grocLedger.entries[0].receiptItems.length, 4);

  const checkLedger = ledger.getAccountLedger(checking.id);
  assert.equal(checkLedger.entries[0].creditCents, 2600);
  assert.equal(checkLedger.entries[0].receiptItems.length, 4);

  // Trial balance & accounting equation balanced
  const sum = ledger.getSummary();
  assert.equal(sum.totals.isTrialBalanceBalanced, true);
  assert.equal(sum.totals.isAccountingEquationBalanced, true);
  assert.equal(sum.totals.expensesCents, 2600);

  // One-click void reverses all rolled-up accounts back to $0.00
  const voided = ledger.voidJournalEntry(receipt.id, { reason: 'Returned all items' }, undefined, admin);
  assert.equal(voided.originalEntry.isVoided, true);
  assert.equal(ledger.getSummary().totals.expensesCents, 0);
  assert.equal(ledger.getSummary().totals.assetsCents, 0);
});

test('hierarchical sub-accounts roll up parent balances without double-counting and provide diet/category breakdowns', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);
  const ledger = createLedger(db);
  const admin = auth.listUsers()[0];

  const checking = ledger.listAccounts().find((a) => a.code === '1100');

  // Create hierarchy: 5100 Groceries -> 5110 Fruit & Veg -> 5111 Fresh Fruit, 5120 Dairy, 5130 Sweets & Snacks
  const groceries = ledger.createAccount({ code: '5100', name: 'Groceries', type: 'expense' });
  const produce = ledger.createAccount({
    code: '5110',
    name: 'Fruit & Veg',
    type: 'expense',
    parentAccountId: groceries.id,
  });
  const freshFruit = ledger.createAccount({
    code: '5111',
    name: 'Fresh Fruit',
    type: 'expense',
    parentAccountId: produce.id,
  });
  const dairy = ledger.createAccount({
    code: '5120',
    name: 'Dairy',
    type: 'expense',
    parentAccountId: groceries.id,
  });
  const sweets = ledger.createAccount({
    code: '5130',
    name: 'Sweets & Snacks',
    type: 'expense',
    parentAccountId: groceries.id,
  });

  // Type mismatch rejected (asset under expense parent)
  assert.throws(
    () =>
      ledger.createAccount({
        code: '1500',
        name: 'Wrong Type',
        type: 'asset',
        parentAccountId: groceries.id,
      }),
    (err) => err instanceof LedgerError && err.status === 400
  );

  // Circular move rejected (moving Groceries under its own grandchild Fresh Fruit)
  assert.throws(
    () => ledger.updateAccount(groceries.id, { parentAccountId: freshFruit.id }),
    (err) => err instanceof LedgerError && err.status === 400
  );

  // Cannot delete parent while sub-accounts exist (409)
  assert.throws(
    () => ledger.deleteAccount(groceries.id),
    (err) => err instanceof LedgerError && err.status === 409
  );

  // Post a single itemized Woolworths receipt spanning 3 grocery sub-accounts ($15 + $10 + $5 = $30)
  ledger.createItemizedExpense(
    {
      entryDate: '2026-11-29',
      merchant: 'Woolworths',
      description: 'Weekly groceries',
      paidFromAccountId: checking.id,
      items: [
        { itemName: 'Apples & Bananas', accountId: freshFruit.id, quantity: 1, unitPrice: '15.00' },
        { itemName: 'Milk & Yoghurt', accountId: dairy.id, quantity: 1, unitPrice: '10.00' },
        { itemName: 'Dark Chocolate', accountId: sweets.id, quantity: 1, unitPrice: '5.00' },
      ],
    },
    undefined,
    admin
  );

  // Check tree metadata & roll-up balances (with ZERO double-counting in Trial Balance totals!)
  const accounts = ledger.listAccounts();
  const grocNode = accounts.find((a) => a.id === groceries.id);
  const produceNode = accounts.find((a) => a.id === produce.id);
  const fruitNode = accounts.find((a) => a.id === freshFruit.id);

  assert.equal(grocNode.depth, 0);
  assert.equal(grocNode.hasChildren, true);
  assert.equal(grocNode.balanceCents, 0); // direct
  assert.equal(grocNode.rollupBalanceCents, 3000); // rolled-up $30.00

  assert.equal(produceNode.depth, 1);
  assert.equal(produceNode.rollupBalanceCents, 1500); // rolled-up $15.00 from Fresh Fruit

  assert.equal(fruitNode.depth, 2);
  assert.equal(fruitNode.fullPath, 'Groceries › Fruit & Veg › Fresh Fruit');

  const summary = ledger.getSummary();
  assert.equal(summary.totals.expensesCents, 3000); // NOT double-counted!
  assert.equal(summary.totals.isTrialBalanceBalanced, true);
  assert.equal(summary.totals.isAccountingEquationBalanced, true);

  // Parent Account Ledger includes all sub-accounts + percentage breakdown (50% / 33.3% / 16.7%)
  const grocRegister = ledger.getAccountLedger(groceries.id, { includeSubaccounts: true });
  assert.equal(grocRegister.entries.length, 3);
  assert.equal(grocRegister.closingBalanceCents, 3000);
  assert.equal(grocRegister.subaccountBreakdown.length, 4); // produce (0), freshFruit (50%), dairy (33.3%), sweets (16.7%)
  const fruitShare = grocRegister.subaccountBreakdown.find((b) => b.accountId === freshFruit.id);
  const dairyShare = grocRegister.subaccountBreakdown.find((b) => b.accountId === dairy.id);
  const sweetsShare = grocRegister.subaccountBreakdown.find((b) => b.accountId === sweets.id);
  assert.equal(fruitShare.percent, 50);
  assert.equal(dairyShare.percent, 33.3);
  assert.equal(sweetsShare.percent, 16.7);

  // Direct-only register on Groceries parent returns 0 entries
  const grocDirect = ledger.getAccountLedger(groceries.id, { includeSubaccounts: false });
  assert.equal(grocDirect.entries.length, 0);

  // Promote Sweets & Snacks to top-level via updateAccount
  const promoted = ledger.updateAccount(sweets.id, { parentAccountId: null });
  assert.equal(promoted.parentAccountId, null);
  assert.equal(promoted.depth, 0);
  assert.equal(ledger.listAccounts().find((a) => a.id === groceries.id).rollupBalanceCents, 2500);
});
