import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { verifyLedgerIntegrity } from '../../../src/models/ledger/accounting-integrity.js';

function createTempLedger(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-p11-'));
  const dbPath = path.join(dir, 'test.sqlite');
  let db = null;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      db?.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  t.after(cleanup);
  db = createDatabase(dbPath);
  const ledger = createLedger(db);
  return { db, ledger, cleanup };
}





test('Phase 11: verifyLedgerIntegrity passes on valid books and detects injected corruption', (t) => {
  const { db, ledger, cleanup } = createTempLedger(t);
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

test('journal creation rolls back when aggregate cents exceed exact integer precision', (t) => {
  const { db, ledger, cleanup } = createTempLedger(t);
  try {
    const accounts = ledger.listAccounts(1);
    const cash = accounts.find((a) => a.code === '1000');
    const expense = accounts.find((a) => a.code === '5000');
    const income = accounts.find((a) => a.code === '4000');
    const liability = accounts.find((a) => a.type === 'liability');
    const beforeCount = Number(
      db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count
    );

    assert.throws(
      () => ledger.createJournalEntry(
        {
          entryDate: '2026-07-16',
          description: 'Reject imprecise aggregate journal totals',
          lines: [
            { accountId: cash.id, debit: '90071992547409.91' },
            { accountId: expense.id, debit: '0.01' },
            { accountId: income.id, credit: '90071992547409.91' },
            { accountId: liability.id, credit: '0.02' },
          ],
        },
        1
      ),
      /debit total exceeds the safe integer range/i,
    );

    const afterCount = Number(
      db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count
    );
    assert.equal(afterCount, beforeCount);
  } finally {
    cleanup();
  }
});
