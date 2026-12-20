import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertBalancedLines,
  assertImmutableEntryMutationAllowed,
} from '../../../src/models/ledger/accounting-integrity.js';

test('Phase 11: assertBalancedLines enforces integer-cent and double-entry invariants', () => {
  const ok = assertBalancedLines([
    { accountId: 1, debitCents: 12550, creditCents: 0 },
    { accountId: 2, debitCents: 0, creditCents: 12550 },
  ]);
  assert.equal(ok.totalDebitCents, 12550);
  assert.equal(ok.totalCreditCents, 12550);
  assert.equal(ok.lineCount, 2);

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


test('assertBalancedLines rejects aggregate totals that exceed exact JavaScript integer precision', () => {
  const maxSafeCents = Number.MAX_SAFE_INTEGER;

  // These mathematically unequal totals both round to 2^53 as JavaScript Numbers:
  // maxSafeCents + 1 and maxSafeCents + 2. They must never be accepted as balanced.
  assert.equal(maxSafeCents + 1, maxSafeCents + 2);
  assert.throws(
    () => assertBalancedLines([
      { debitCents: maxSafeCents, creditCents: 0 },
      { debitCents: 1, creditCents: 0 },
      { debitCents: 0, creditCents: maxSafeCents },
      { debitCents: 0, creditCents: 2 },
    ]),
    /debit total exceeds the safe integer range/i,
  );

  assert.throws(
    () => assertBalancedLines([
      { debitCents: maxSafeCents, creditCents: 0 },
      { debitCents: 0, creditCents: maxSafeCents },
      { debitCents: 0, creditCents: 1 },
      { debitCents: 0, creditCents: 1 },
    ]),
    /credit total exceeds the safe integer range/i,
  );
});
