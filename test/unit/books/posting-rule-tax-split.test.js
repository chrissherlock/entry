import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLinesFromPostingRule } from '../../../src/models/accounting/posting-rules.js';

test('Issue #111: buildLinesFromPostingRule uses exact BigInt half-up rounding for tax split', () => {
  const lines = buildLinesFromPostingRule(
    {
      debitAccountId: 1,
      creditAccountId: 2,
      taxAccountId: 3,
      taxTreatment: 'TAX_INCLUSIVE',
      taxRateBps: 1000, // 10% GST
      taxAccountType: 'liability',
      taxAccountIsContra: false,
    },
    11000
  );
  assert.equal(lines.length, 3);
  assert.equal(lines[0].debit, '110.00');
  assert.equal(lines[1].credit, '100.00');
  assert.equal(lines[2].credit, '10.00');
});
