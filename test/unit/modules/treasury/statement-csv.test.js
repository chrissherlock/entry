import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTreasuryStatementCsv } from '../../../../apps/treasury/statement-csv.js';

function csv(rows) {
  return [
    'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description',
    ...rows,
  ].join('\n');
}

test('Treasury CSV parser handles quoted commas and escaped quotes', () => {
  const parsed = parseTreasuryStatementCsv(csv([
    'bank-001,2026-12-01,2026-12-01,12500,AUD,RECEIPT,"ACME, Pty Ltd","Customer said ""paid in full"""',
  ]));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].counterpartyName, 'ACME, Pty Ltd');
  assert.equal(parsed[0].description, 'Customer said "paid in full"');
});
