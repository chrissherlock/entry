import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import {
  listBankRules,
  createBankRule,
  updateBankRule,
  deleteBankRule,
  matchBankRule,
  categorizeStatementLines,
} from '../../../src/models/ledger/bank-rules.js';

test('Bank Categorization Rules: CRUD, priority ordering, regex/starts_with/amount bounds, and invalid regex rejection', () => {
  const db = createDatabase(':memory:');
  const ledger = createLedger(db);
  try {
    const accounts = ledger.listAccounts(1);
    const expenseAcc = accounts.find((a) => a.type === 'expense');
    assert.ok(expenseAcc);

    // Invalid regex rejected cleanly
    assert.throws(
      () =>
        createBankRule(db, 1, {
          name: 'Bad Regex',
          pattern: '[unclosed(',
          matchType: 'regex',
          targetAccountId: expenseAcc.id,
        }),
      /Invalid regular expression/i
    );

    const lowPrio = createBankRule(db, 1, {
      name: 'Generic Fuel',
      pattern: 'BP',
      matchType: 'contains',
      direction: 'debit',
      targetAccountId: expenseAcc.id,
      merchantName: 'BP Australia',
      priority: 50,
    });
    const highPrio = createBankRule(db, 1, {
      name: 'BP Plus Fleet',
      pattern: '^BP\\s+PLUS',
      matchType: 'regex',
      direction: 'debit',
      minAmountCents: 2000,
      maxAmountCents: 25000,
      targetAccountId: expenseAcc.id,
      merchantName: 'BP Plus Fleet',
      priority: 10,
    });

    const rules = listBankRules(db, 1);
    assert.equal(rules.length, 2);
    assert.equal(rules[0].id, highPrio.id, 'Lower priority number must sort first');

    const hitHigh = matchBankRule(rules, { description: 'BP PLUS SYDNEY 441', amountCents: -8500 });
    assert.equal(hitHigh.id, highPrio.id);
    assert.equal(hitHigh.merchantName, 'BP Plus Fleet');

    // Amount below highPrio minAmountCents falls through to lowPrio
    const hitFallback = matchBankRule(rules, { description: 'BP PLUS COFFEE', amountCents: -650 });
    assert.equal(hitFallback.id, lowPrio.id);

    // Update & delete
    const updated = updateBankRule(db, 1, lowPrio.id, { isActive: false });
    assert.equal(updated.isActive, false);
    const del = deleteBankRule(db, 1, lowPrio.id);
    assert.equal(del.deleted, true);
  } finally {
    db.close();
  }
});

test('Auto-Transfer Pairing: detects equal-and-opposite credit card repayment within ±3 days and takes precedence over rules', () => {
  const db = createDatabase(':memory:');
  const ledger = createLedger(db);
  try {
    const accounts = ledger.listAccounts(1);
    const bankAcc = accounts.find((a) => a.type === 'asset');
    const expenseAcc = accounts.find((a) => a.type === 'expense');
    const ccAcc = ledger.createAccount(
      { code: '2190', name: 'Corporate Visa Card', type: 'liability' },
      1
    );
    const offsetAcc = ledger.createAccount(
      { code: '1190', name: 'Home Loan Offset', type: 'asset' },
      1
    );

    // Create a catch-all rule that would otherwise misclassify a Visa payment as an expense
    createBankRule(db, 1, {
      name: 'Catch-All Visa',
      pattern: 'VISA',
      matchType: 'contains',
      direction: 'debit',
      targetAccountId: expenseAcc.id,
      merchantName: 'Visa Misc',
      priority: 10,
    });
    createBankRule(db, 1, {
      name: 'Woolworths Groceries',
      pattern: 'WOOLWORTHS',
      matchType: 'contains',
      direction: 'debit',
      targetAccountId: expenseAcc.id,
      merchantName: 'Woolworths',
      priority: 20,
    });

    // Post the counterpart entry on Corporate Visa Card (debit $1,250.00 reducing CC liability)
    const clearing = ledger.createAccount({ code: '1199', name: 'Transfer Clearing', type: 'asset' }, 1);
    const ccEntry = ledger.createJournalEntry(
      {
        entryDate: '2026-08-11',
        description: 'Visa card repayment received',
        lines: [
          { accountId: ccAcc.id, debitCents: 125_000, creditCents: 0 },
          { accountId: clearing.id, debitCents: 0, creditCents: 125_000 },
        ],
      },
      1
    );

    // Post an offset sweep inflow counterpart (credit offset $500.00)
    ledger.createJournalEntry(
      {
        entryDate: '2026-08-12',
        description: 'Offset transfer out',
        lines: [
          { accountId: clearing.id, debitCents: 50_000, creditCents: 0 },
          { accountId: offsetAcc.id, debitCents: 0, creditCents: 50_000 },
        ],
      },
      1
    );

    const categorized = categorizeStatementLines(db, 1, bankAcc.id, [
      { date: '2026-08-10', description: 'BPAY VISA REPAYMENT', amountCents: -125_000 },
      { date: '2026-08-12', description: 'OSKO FROM OFFSET', amountCents: 50_000 },
      { date: '2026-08-12', description: 'WOOLWORTHS 1234 PARRAMATTA', amountCents: -9_450 },
      { date: '2026-08-13', description: 'MYSTERY CORNER SHOP', amountCents: -1_200 },
    ]);

    assert.equal(categorized.summary.totalLines, 4);
    assert.equal(categorized.summary.transferCandidateCount, 2);
    assert.equal(categorized.summary.categorizedCount, 1);
    assert.equal(categorized.summary.uncategorizedCount, 1);

    // Line 0: Visa repayment paired as TRANSFER (takes precedence over Catch-All Visa rule!)
    assert.equal(categorized.lines[0].classification, 'TRANSFER');
    assert.equal(categorized.lines[0].isTransferCandidate, true);
    assert.equal(categorized.lines[0].transferMatch.journalEntryId, ccEntry.id);
    assert.equal(categorized.lines[0].transferMatch.counterpartAccountId, ccAcc.id);
    assert.equal(categorized.lines[0].transferMatch.dateDiffDays, 1);

    // Line 1: Offset inflow paired as TRANSFER
    assert.equal(categorized.lines[1].classification, 'TRANSFER');
    assert.equal(categorized.lines[1].transferMatch.counterpartAccountId, offsetAcc.id);

    // Line 2: Woolworths matched by rule
    assert.equal(categorized.lines[2].classification, 'RULE_MATCHED');
    assert.equal(categorized.lines[2].suggestedMerchantName, 'Woolworths');

    // Line 3: Uncategorized
    assert.equal(categorized.lines[3].classification, 'UNCATEGORIZED');
  } finally {
    db.close();
  }
});
