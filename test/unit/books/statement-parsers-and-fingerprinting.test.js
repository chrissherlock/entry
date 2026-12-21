import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBankStatement } from '../../../src/models/ledger/reconciliation.js';
import { deduplicateStatementLines } from '../../../src/models/ledger/statement-parsers.js';

test('Extended statement parsers: QIF and SWIFT MT940 auto-detection and exact cent parsing', () => {
  const qif = [
    '!Type:Bank',
    'D15/08/2026',
    'T-125.50',
    'PWoolworths Sydney',
    'MGroceries',
    '^',
    'D16/08/2026',
    'T2,500.00',
    'PClient Invoice #42',
    '^',
  ].join('\n');

  const qifRes = parseBankStatement(qif, { dateFormat: 'DMY', accountId: 10 });
  assert.equal(qifRes.format, 'qif');
  assert.equal(qifRes.transactions.length, 2);
  assert.equal(qifRes.transactions[0].date, '2026-08-15');
  assert.equal(qifRes.transactions[0].amountCents, -12_550);
  assert.match(qifRes.transactions[0].description, /Woolworths Sydney/);
  assert.equal(qifRes.transactions[1].amountCents, 250_000);
  assert.equal(qifRes.transactions[0].fingerprint.length, 64);

  const mt940 = [
    ':20:STMT202608',
    ':25:AU123456789',
    ':61:2608150815D85,25NTRFNONREF',
    ':86:BP FUEL PARRAMATTA',
    ':61:2608160816C1200,00NTRFINV99',
    ':86:ACME PTY LTD REMITTANCE',
    '-',
  ].join('\n');

  const mtRes = parseBankStatement(mt940, { accountId: 10 });
  assert.equal(mtRes.format, 'mt940');
  assert.equal(mtRes.transactions.length, 2);
  assert.equal(mtRes.transactions[0].date, '2026-08-15');
  assert.equal(mtRes.transactions[0].amountCents, -8_525);
  assert.equal(mtRes.transactions[0].description, 'BP FUEL PARRAMATTA');
  assert.equal(mtRes.transactions[1].amountCents, 120_000);
});

test('Deterministic overlap fingerprinting deduplicates re-imported date ranges while preserving identical same-day purchases', () => {
  const batch1 = [
    { date: '2026-08-15', amountCents: -500, description: 'Coffee Shop' },
    { date: '2026-08-15', amountCents: -500, description: 'Coffee Shop' }, // second coffee same day -> sequence 2
  ];
  const r1 = deduplicateStatementLines(10, batch1);
  assert.equal(r1.importedCount, 2);
  assert.notEqual(r1.unique[0].fingerprint, r1.unique[1].fingerprint);

  // Overlapping import containing the same 2 coffees plus 1 new lunch
  const existing = new Set(r1.unique.map((u) => u.fingerprint));
  const batch2 = [
    ...batch1,
    { date: '2026-08-16', amountCents: -1850, description: 'Sushi Bar' },
  ];
  const r2 = deduplicateStatementLines(10, batch2, existing);
  assert.equal(r2.duplicateCount, 2);
  assert.equal(r2.importedCount, 1);
  assert.equal(r2.unique[0].description, 'Sushi Bar');
});

test('Books reconciliation CSV keeps quoted multiline narration in one transaction', () => {
  const csv = [
    'Date,Description,Amount',
    '15/08/2026,"Cafe payment',
    'reference: INV-42",-12.50',
  ].join('\n');

  const parsed = parseBankStatement(csv, { dateFormat: 'DMY', accountId: 10 });
  assert.equal(parsed.format, 'csv');
  assert.equal(parsed.transactions.length, 1);
  assert.equal(parsed.transactions[0].date, '2026-08-15');
  assert.equal(parsed.transactions[0].amountCents, -1250);
  assert.equal(parsed.transactions[0].description, 'Cafe payment\nreference: INV-42');
});

