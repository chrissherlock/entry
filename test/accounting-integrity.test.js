import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../src/db.js';
import { createLedger } from '../src/ledger.js';
import {
  assertBalancedLines,
  assertImmutableEntryMutationAllowed,
  verifyLedgerIntegrity,
} from '../src/security/accounting-integrity.js';

function createTempLedger() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-p11-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const db = createDatabase(dbPath);
  const ledger = createLedger(db);
  return {
    db,
    ledger,
    cleanup() {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('Phase 11: assertBalancedLines enforces integer-cent and double-entry invariants', () => {
  const ok = assertBalancedLines([
    { accountId: 1, debitCents: 12550, creditCents: 0 },
    { accountId: 2, debitCents: 0, creditCents: 12550 },
  ]);
  assert.equal(ok.totalDebitCents, 12550);
  assert.equal(ok.totalCreditCents, 12550);

  // Rejects floats, negative amounts, single-line entries, and imbalances
  assert.throws(
    () => assertBalancedLines([{ debitCents: 10.5, creditCents: 0 }, { debitCents: 0, creditCents: 10.5 }]),
    /non-negative integer/i
  );
  assert.throws(
    () => assertBalancedLines([{ debitCents: -100, creditCents: 0 }, { debitCents: 0, creditCents: 100 }]),
    /non-negative integer/i
  );
  assert.throws(
    () => assertBalancedLines([{ debitCents: 100, creditCents: 0 }]),
    /at least two lines/i
  );
  assert.throws(
    () => assertBalancedLines([{ debitCents: 100, creditCents: 0 }, { debitCents: 0, creditCents: 99 }]),
    /out of balance/i
  );
});

test('Phase 11: assertImmutableEntryMutationAllowed blocks edits and double-voiding', () => {
  const posted = { id: 10, entryType: 'standard', voidedByEntryId: null };
  assert.equal(assertImmutableEntryMutationAllowed(posted, 'void'), true);
  assert.throws(() => assertImmutableEntryMutationAllowed(posted, 'edit'), /immutable/i);
  assert.throws(
    () => assertImmutableEntryMutationAllowed({ id: 10, voidedByEntryId: 11 }, 'void'),
    /already been voided/i
  );
  assert.throws(
    () => assertImmutableEntryMutationAllowed({ id: 11, entryType: 'reversal' }, 'void'),
    /Reversing entries/i
  );
});

test('Phase 11: verifyLedgerIntegrity passes on valid books and detects injected corruption', () => {
  const { db, ledger, cleanup } = createTempLedger();
  try {
    const accounts = ledger.listAccounts(1);
    const cash = accounts.find((a) => a.code === '1000');
    const income = accounts.find((a) => a.code === '4000');
    const expense = accounts.find((a) => a.code === '5000');

    const sale = ledger.createJournalEntry(
      {
        entryDate: '2026-07-10',
        description: 'Client invoice payment',
        lines: [
          { accountId: cash.id, debit: '500.00' },
          { accountId: income.id, credit: '500.00' },
        ],
      },
      1
    );

    ledger.createJournalEntry(
      {
        entryDate: '2026-07-11',
        description: 'Office supplies',
        lines: [
          { accountId: expense.id, debit: '120.00' },
          { accountId: cash.id, credit: '120.00' },
        ],
      },
      1
    );

    ledger.voidJournalEntry(sale.id, { reversalDate: '2026-07-12', reason: 'Duplicate' }, 1);

    const cleanReport = verifyLedgerIntegrity(db, 1);
    assert.equal(cleanReport.ok, true);
    assert.equal(cleanReport.trialBalance.balanced, true);
    assert.equal(cleanReport.accountingEquation.balanced, true);
    assert.equal(cleanReport.violations.length, 0);

    // Inject an unbalanced journal entry directly into SQLite to verify detection
    const badEntryInfo = db
      .prepare(
        "INSERT INTO journal_entries (ledger_id, entry_date, description, entry_type) VALUES (1, '2026-07-15', 'Corrupt entry', 'standard')"
      )
      .run();
    const badEntryId = Number(badEntryInfo.lastInsertRowid);
    db.prepare(
      'INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents) VALUES (?, ?, 999, 0)'
    ).run(badEntryId, cash.id);

    const corruptReport = verifyLedgerIntegrity(db, 1);
    assert.equal(corruptReport.ok, false);
    assert.ok(corruptReport.violations.some((v) => v.code === 'UNBALANCED_ENTRY'));
    assert.ok(corruptReport.violations.some((v) => v.code === 'TRIAL_BALANCE_MISMATCH'));
    assert.ok(corruptReport.violations.some((v) => v.code === 'ACCOUNTING_EQUATION_IMBALANCE'));
  } finally {
    cleanup();
  }
});
