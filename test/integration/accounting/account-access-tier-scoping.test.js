import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import {
  VALID_ACCESS_TIERS,
  filterAccountsByAccessTier,
  projectScopedJournalEntry,
  projectScopedTrialBalance,
  setAccountAccessTier,
} from '../../../src/models/ledger/account-scoping.js';

test('UX Stage 4.4: accounts.access_tier schema, validation, and Full / Partially Scoped / Empty CoA invariants', () => {
  const db = createDatabase(':memory:');
  try {
    const accounts = db.prepare('SELECT id, code, name, type, access_tier AS accessTier FROM accounts ORDER BY code').all();
    assert.ok(accounts.length >= 4, 'Fresh books.db should seed default CoA accounts');
    assert.ok(accounts.every((a) => a.accessTier === 'general'), 'All default accounts start at general tier');

    // Assign payroll, banking, and executive tiers to distinct accounts
    const payrollAcc = setAccountAccessTier(db, accounts[0].id, 'payroll');
    const bankingAcc = setAccountAccessTier(db, accounts[1].id, 'banking');
    const execAcc = setAccountAccessTier(db, accounts[2].id, 'executive');
    assert.equal(payrollAcc.accessTier, 'payroll');
    assert.equal(bankingAcc.accessTier, 'banking');
    assert.equal(execAcc.accessTier, 'executive');

    // Invalid tier rejected cleanly
    assert.throws(() => setAccountAccessTier(db, accounts[0].id, 'top_secret'), /INVALID_ACCESS_TIER|Invalid account access_tier/);

    const updated = db.prepare('SELECT id, code, name, type, access_tier AS accessTier FROM accounts').all();

    // 1. Full CoA (all tiers)
    const fullCoA = filterAccountsByAccessTier(updated, VALID_ACCESS_TIERS);
    assert.equal(fullCoA.length, updated.length);

    // 2. Partially Scoped CoA (general only — excludes payroll, banking, executive)
    const generalOnly = filterAccountsByAccessTier(updated, ['general']);
    assert.equal(generalOnly.length, updated.length - 3);
    assert.ok(generalOnly.every((a) => a.accessTier === 'general'));

    // 3. Empty CoA (no tiers granted)
    const emptyCoA = filterAccountsByAccessTier(updated, []);
    assert.equal(emptyCoA.length, 0);
  } finally {
    db.close();
  }
});

test('UX Stage 4.4: Cross-tier Payroll Clearing journal masks restricted lines while preserving exact Dr === Cr balance', () => {
  const payRunJournal = {
    id: 42,
    entryDate: '2026-12-20',
    description: 'Fortnightly Payroll Run #12',
    lines: [
      { id: 1, accountId: 10, accountCode: '6100', accountName: 'Executive Salaries', accessTier: 'payroll', debitCents: 450000, creditCents: 0, memo: 'CEO base pay' },
      { id: 2, accountId: 11, accountCode: '6110', accountName: 'Staff Wages', accessTier: 'payroll', debitCents: 400000, creditCents: 0, memo: 'Engineering wages' },
      { id: 3, accountId: 20, accountCode: '2150', accountName: 'PAYG Withholding Payable', accessTier: 'general', debitCents: 0, creditCents: 210000, memo: 'ATO PAYG' },
      { id: 4, accountId: 21, accountCode: '2160', accountName: 'Payroll Clearing Account', accessTier: 'general', debitCents: 0, creditCents: 640000, memo: 'Net pay batch' },
    ],
  };

  // General-tier accountant cannot see Executive Salaries or Staff Wages breakdown
  const scoped = projectScopedJournalEntry(payRunJournal, ['general']);
  assert.equal(scoped.hasMaskedLines, true);
  assert.equal(scoped.maskedLineCount, 2);

  // Confidential names/memos are completely absent
  const serialized = JSON.stringify(scoped.lines);
  assert.doesNotMatch(serialized, /Executive Salaries|CEO base pay|Staff Wages|Engineering wages/);

  // Exact integer-cent balance invariant: Total Debits === Total Credits
  const totalDr = scoped.lines.reduce((s, l) => s + l.debitCents, 0);
  const totalCr = scoped.lines.reduce((s, l) => s + l.creditCents, 0);
  assert.equal(totalDr, 850000);
  assert.equal(totalCr, 850000);
  assert.equal(totalDr, totalCr);

  // Trial Balance scoping across Full, Partially Scoped, and Empty CoA always stays balanced
  const tbRows = [
    { accountId: 10, code: '6100', name: 'Executive Salaries', type: 'expense', accessTier: 'payroll', debitCents: 450000, creditCents: 0 },
    { accountId: 11, code: '6110', name: 'Staff Wages', type: 'expense', accessTier: 'payroll', debitCents: 400000, creditCents: 0 },
    { accountId: 20, code: '2150', name: 'PAYG Withholding', type: 'liability', accessTier: 'general', debitCents: 0, creditCents: 210000 },
    { accountId: 21, code: '2160', name: 'Payroll Clearing', type: 'liability', accessTier: 'general', debitCents: 0, creditCents: 640000 },
  ];

  for (const tiers of [VALID_ACCESS_TIERS, ['general'], []]) {
    const tb = projectScopedTrialBalance(tbRows, tiers);
    assert.equal(tb.balanced, true);
    assert.equal(tb.totalDebitCents, 850000);
    assert.equal(tb.totalCreditCents, 850000);
  }
});
