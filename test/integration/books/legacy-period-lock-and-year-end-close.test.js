import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';
import { createAuth } from '../../../src/models/auth/auth.js';

test('period locking blocks backdated mutations and year-end close rolls net income/loss into Retained Earnings', (t) => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  t.after(() => db.close());
  const auth = createAuth(db);
  const ledger = createLedger(db);

  const admin = auth.listUsers()[0];
  const member = auth.createUser({
    username: 'staff',
    givenName: 'Jordan',
    familyName: 'Lee',
    password: 'Ledger-Pass-91!',
    role: 'user',
  });

  // Create an AUD system with explicit FY 2025-07-01 .. 2026-06-30
  const sys = ledger.createLedgerSystem(
    {
      name: 'AU Business',
      currency: 'AUD',
      fiscalYearStart: '2025-07-01',
      fiscalYearEnd: '2026-06-30',
      openingDate: '2025-07-01',
      openingBalances: [{ accountCode: '1100', balanceCents: 500000 }], // $5,000 checking
    },
    admin
  );

  const checking = ledger.listAccounts(sys.id).find((a) => a.code === '1100');
  const income = ledger.listAccounts(sys.id).find((a) => a.code === '4000');
  const expense = ledger.listAccounts(sys.id).find((a) => a.code === '5000');

  // Post FY1 income ($10,000) and expense ($3,500) -> Net Income = +$6,500
  const incEntry = ledger.createJournalEntry(
    {
      entryDate: '2026-02-15',
      description: 'Consulting invoice',
      lines: [
        { accountId: checking.id, debit: '10000.00' },
        { accountId: income.id, credit: '10000.00' },
      ],
    },
    sys.id,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-04-10',
      description: 'Cloud hosting',
      lines: [
        { accountId: expense.id, debit: '3500.00' },
        { accountId: checking.id, credit: '3500.00' },
      ],
    },
    sys.id,
    admin
  );

  // Non-admin blocked from locking period or closing year
  assert.throws(
    () => ledger.setPeriodLock(sys.id, { lockThroughDate: '2026-03-31' }, member),
    (err) => err instanceof LedgerError && err.status === 403
  );
  assert.throws(
    () => ledger.closeFiscalYear(sys.id, { periodEnd: '2026-06-30' }, member),
    (err) => err instanceof LedgerError && err.status === 403
  );

  // Admin locks through 2026-03-31
  const lockRes = ledger.setPeriodLock(sys.id, { lockThroughDate: '2026-03-31' }, admin);
  assert.equal(lockRes.lockThroughDate, '2026-03-31T00:00:00.000Z');

  // Backdated posting, opening balance edit, and in-period void are blocked with 423 Locked
  assert.throws(
    () =>
      ledger.createJournalEntry(
        {
          entryDate: '2026-03-31',
          description: 'Backdated expense',
          lines: [
            { accountId: expense.id, debit: '10.00' },
            { accountId: checking.id, credit: '10.00' },
          ],
        },
        sys.id,
        admin
      ),
    (err) => err instanceof LedgerError && err.status === 423
  );
  assert.throws(
    () =>
      ledger.voidJournalEntry(
        incEntry.id,
        { reversalDate: '2026-03-01', reason: 'Locked date test' },
        sys.id,
        admin
      ),
    (err) => err instanceof LedgerError && err.status === 423
  );
  assert.throws(
    () =>
      ledger.saveOpeningBalances(
        { entryDate: '2025-07-01', balances: [{ accountId: checking.id, amount: '6000' }] },
        sys.id,
        admin
      ),
    (err) => err instanceof LedgerError && err.status === 423
  );

  // Unlock works before any fiscal year is closed
  const unlocked = ledger.setPeriodLock(sys.id, { lockThroughDate: '' }, admin);
  assert.equal(unlocked.lockThroughDate, null);

  // Preview Year-End Close for FY1
  const preview = ledger.previewYearEndClose(sys.id);
  assert.equal(preview.alreadyClosed, false);
  assert.equal(preview.totalIncomeCents, 1000000);
  assert.equal(preview.totalExpensesCents, 350000);
  assert.equal(preview.netIncomeCents, 650000);
  assert.equal(preview.totalDebitCents, 1000000);
  assert.equal(preview.totalCreditCents, 1000000);

  // Execute Year-End Close for FY1
  const close1 = ledger.closeFiscalYear(sys.id, {}, admin);
  assert.equal(close1.closeRecord.netIncomeCents, 650000);
  assert.equal(close1.closingEntry.entryType, 'closing');
  assert.equal(close1.activeLedger.lockThroughDate, '2026-06-30T00:00:00.000Z');
  assert.equal(close1.activeLedger.fiscalYearStart, '2026-07-01T00:00:00.000Z');
  assert.equal(close1.activeLedger.fiscalYearEnd, '2027-06-30T00:00:00.000Z');

  // Verify temporary accounts zeroed, Retained Earnings credited $6,500, books balanced
  const summary1 = ledger.getSummary(sys.id);
  assert.equal(summary1.totals.incomeCents, 0);
  assert.equal(summary1.totals.expensesCents, 0);
  assert.equal(summary1.totals.netIncomeCents, 0);
  assert.equal(summary1.totals.isTrialBalanceBalanced, true);
  assert.equal(summary1.totals.isAccountingEquationBalanced, true);
  const retained1 = summary1.accounts.find((a) => a.code === '3200');
  assert.equal(retained1.balanceCents, 650000);

  // Closing entry cannot be voided; FY1 cannot be closed twice or unlocked before 2026-06-30
  assert.throws(
    () => ledger.voidJournalEntry(close1.closingEntry.id, {}, sys.id, admin),
    (err) => err instanceof LedgerError && err.status === 400
  );
  assert.throws(
    () => ledger.closeFiscalYear(sys.id, { periodEnd: '2026-06-30' }, admin),
    (err) => err instanceof LedgerError && err.status === 409
  );
  assert.throws(
    () => ledger.setPeriodLock(sys.id, { lockThroughDate: '' }, admin),
    (err) => err instanceof LedgerError && err.status === 409
  );
  assert.throws(
    () => ledger.setPeriodLock(sys.id, { lockThroughDate: '2026-05-31' }, admin),
    (err) => err instanceof LedgerError && err.status === 409
  );

  // FY2 Net Loss test: $1,000 income vs $2,500 expense -> -$1,500 reduces Retained Earnings to $5,000
  ledger.createJournalEntry(
    {
      entryDate: '2026-09-01',
      description: 'FY2 invoice',
      lines: [
        { accountId: checking.id, debit: '1000.00' },
        { accountId: income.id, credit: '1000.00' },
      ],
    },
    sys.id,
    admin
  );
  ledger.createJournalEntry(
    {
      entryDate: '2026-10-01',
      description: 'FY2 equipment',
      lines: [
        { accountId: expense.id, debit: '2500.00' },
        { accountId: checking.id, credit: '2500.00' },
      ],
    },
    sys.id,
    admin
  );

  const close2 = ledger.closeFiscalYear(sys.id, {}, admin);
  assert.equal(close2.closeRecord.netIncomeCents, -150000);
  const summary2 = ledger.getSummary(sys.id);
  assert.equal(summary2.totals.incomeCents, 0);
  assert.equal(summary2.totals.expensesCents, 0);
  assert.equal(summary2.totals.isTrialBalanceBalanced, true);
  assert.equal(summary2.totals.isAccountingEquationBalanced, true);
  const retained2 = summary2.accounts.find((a) => a.code === '3200');
  assert.equal(retained2.balanceCents, 500000);
  assert.equal(ledger.listFiscalCloses(sys.id).length, 2);
});
