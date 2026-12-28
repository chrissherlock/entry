import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger, LedgerError } from '../../../src/models/ledger/ledger.js';
import { postValidatedJournalEntry } from '../../../src/models/ledger/journal-posting.js';

function walkJsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'public') continue;
      walkJsFiles(full, out);
    } else if (entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

test('#927: zero direct INSERT INTO journal_entries statements exist outside journal-posting.js', () => {
  const root = process.cwd();
  const files = [
    ...walkJsFiles(path.join(root, 'src')),
    ...walkJsFiles(path.join(root, 'apps')),
  ];
  const allowed = new Set([
    path.join(root, 'src/models/ledger/journal-posting.js'),
  ]);
  const violations = [];
  for (const file of files) {
    if (allowed.has(file)) continue;
    const content = fs.readFileSync(file, 'utf8');
    if (/INSERT\s+INTO\s+journal_entries\b/i.test(content)) {
      violations.push(path.relative(root, file));
    }
  }
  assert.deepEqual(
    violations,
    [],
    `Found direct INSERT INTO journal_entries outside journal-posting.js: ${violations.join(', ')}`
  );
});

test('#927: postValidatedJournalEntry enforces balance, same-ledger ownership, and explicit system-origin bypass', () => {
  const db = createDatabase(':memory:');
  const ledger = createLedger(db);
  try {
    const ledgerA = ledger.listLedgers()[0];
    const ledgerB = ledger.createLedgerSystem({ name: 'Ledger B', currency: 'AUD', openingDate: '2026-07-01' });
    const ledgerBId = typeof ledgerB === 'object' ? ledgerB.id : ledgerB;
    const accountsA = ledger.listAccounts(ledgerA.id);
    const accountsB = ledger.listAccounts(ledgerBId);
    const cashA = accountsA.find((a) => a.code === '1000');
    const equityA = accountsA.find((a) => a.code === '3000');
    const cashB = accountsB.find((a) => a.code === '1000');

    // Unbalanced rejected
    assert.throws(
      () => postValidatedJournalEntry(db, {
        header: { ledgerId: ledgerA.id, entryDate: '2026-07-02', description: 'Unbalanced', entryType: 'standard', createdAt: new Date().toISOString() },
        lines: [
          { accountId: cashA.id, debitCents: 1000, creditCents: 0, memo: 'dr' },
          { accountId: equityA.id, debitCents: 0, creditCents: 500, memo: 'cr' },
        ],
        ErrorClass: LedgerError,
      }),
      /not balanced/i
    );

    // Cross-ledger account ownership rejected
    assert.throws(
      () => postValidatedJournalEntry(db, {
        header: { ledgerId: ledgerA.id, entryDate: '2026-07-02', description: 'Cross ledger', entryType: 'standard', createdAt: new Date().toISOString() },
        lines: [
          { accountId: cashB.id, debitCents: 1000, creditCents: 0, memo: 'dr' },
          { accountId: equityA.id, debitCents: 0, creditCents: 1000, memo: 'cr' },
        ],
        ErrorClass: LedgerError,
      }),
      /belongs to ledger/i
    );

    // Period-lock bypass without reason rejected
    assert.throws(
      () => postValidatedJournalEntry(db, {
        header: { ledgerId: ledgerA.id, entryDate: '2026-07-02', description: 'Undocumented bypass', entryType: 'opening', createdAt: new Date().toISOString() },
        lines: [
          { accountId: cashA.id, debitCents: 1000, creditCents: 0, memo: 'dr' },
          { accountId: equityA.id, debitCents: 0, creditCents: 1000, memo: 'cr' },
        ],
        allowClosedPeriod: true,
        ErrorClass: LedgerError,
      }),
      /systemOriginReason/i
    );

    // Valid balanced entry succeeds
    const posted = postValidatedJournalEntry(db, {
      header: { ledgerId: ledgerA.id, entryDate: '2026-07-02', description: 'Valid entry', entryType: 'standard', createdAt: new Date().toISOString() },
      lines: [
        { accountId: cashA.id, debitCents: 12500, creditCents: 0, memo: 'dr' },
        { accountId: equityA.id, debitCents: 0, creditCents: 12500, memo: 'cr' },
      ],
      ErrorClass: LedgerError,
    });
    assert.ok(posted.entryId > 0);
    assert.equal(posted.totalDebitCents, 12500);
    assert.equal(posted.totalCreditCents, 12500);
  } finally {
    db.close();
  }
});
