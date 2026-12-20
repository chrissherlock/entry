import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAmountToCents, LedgerError } from '../../../src/models/ledger/ledger.js';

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
