import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as sharedMoney from '../../../packages/shared-runtime/money.js';
import * as booksMoney from '../../../src/models/ledger/money.js';
import { formatCentsToDecimal } from '../../../src/models/ledger/accounting-helpers.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

// Deterministic PRNG for repeatable property-based tests
function makePrng(seed = 0x126cafe) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}

test('#126 AC-03.1: property-based round-trip parse/format and reversal invariants hold across 0-, 2-, and 3-decimal currencies', () => {
  const next = makePrng(126001);
  const currencies = [
    { code: 'JPY', minorUnits: 0 },
    { code: 'AUD', minorUnits: 2 },
    { code: 'USD', minorUnits: 2 },
    { code: 'KWD', minorUnits: 3 },
    { code: 'BHD', minorUnits: 3 },
  ];

  for (const { code, minorUnits } of currencies) {
    assert.equal(sharedMoney.resolveMinorUnits(code), minorUnits);
    for (let i = 0; i < 120; i += 1) {
      const sign = i % 3 === 0 ? -1 : 1;
      const minor = sign * (next() % 1_000_000_000);
      const formatted = sharedMoney.formatMinorUnits(minor, code);
      const reparsed = sharedMoney.parseAmountToMinorUnits(formatted, code);
      assert.equal(reparsed, minor, `Round-trip failed for ${code} minor=${minor} formatted=${formatted}`);

      // Reversal invariant: add(x, negate(x)) === 0
      const m = sharedMoney.createMoney(minor, code);
      const zero = sharedMoney.addMoney(m, sharedMoney.negateMoney(m));
      assert.equal(zero.minor, 0);
      assert.equal(zero.currency, code);
    }
  }
});

test('#126 AC-03.1: BigInt safe-integer guards reject unsafe Number overflow while preserving exact BigInt decimal formatting', () => {
  const hugeDecimal = '99999999999999999.99'; // > Number.MAX_SAFE_INTEGER minor units
  const hugeBig = sharedMoney.parseDecimalToMinorBigInt(hugeDecimal, 'AUD');
  assert.equal(hugeBig, 9999999999999999999n);
  assert.equal(sharedMoney.formatMinorUnits(hugeBig, 'AUD'), hugeDecimal);

  assert.throws(
    () => sharedMoney.toSafeMinorNumber(hugeBig, 'Huge total'),
    (err) => err instanceof sharedMoney.MonetaryPrecisionError && err.code === 'SAFE_INTEGER_OVERFLOW'
  );

  // Overflow protection in addMoney and sumMoney (PR #295 invariant generalized)
  const nearMax = sharedMoney.createMoney(Number.MAX_SAFE_INTEGER - 5, 'AUD');
  const ten = sharedMoney.createMoney(10, 'AUD');
  assert.throws(() => sharedMoney.addMoney(nearMax, ten), /exceeds safe integer bounds/);
  assert.throws(() => sharedMoney.sumMoney([nearMax, ten], 'AUD'), /exceeds safe integer bounds/);
});

test('#126 AC-03.1: rounding modes (HALF_EVEN, HALF_UP, TRUNCATE), tax basis points, FX cross-scale conversion, and allocations', () => {
  // HALF_EVEN vs HALF_UP vs TRUNCATE on exact halves
  assert.equal(sharedMoney.roundBigIntRatio(5n, 2n, sharedMoney.ROUNDING_MODES.HALF_EVEN), 2n);
  assert.equal(sharedMoney.roundBigIntRatio(7n, 2n, sharedMoney.ROUNDING_MODES.HALF_EVEN), 4n);
  assert.equal(sharedMoney.roundBigIntRatio(5n, 2n, sharedMoney.ROUNDING_MODES.HALF_UP), 3n);
  assert.equal(sharedMoney.roundBigIntRatio(-5n, 2n, sharedMoney.ROUNDING_MODES.HALF_UP), -3n);
  assert.equal(sharedMoney.roundBigIntRatio(7n, 2n, sharedMoney.ROUNDING_MODES.TRUNCATE), 3n);

  // Tax calculation (10.00% = 1000 bps, 8.25% = 825 bps)
  assert.equal(sharedMoney.calculateTaxMinor(10000, 1000), 1000);
  assert.equal(sharedMoney.calculateTaxMinor(10005, 1000), 1000); // 1000.5 -> HALF_EVEN 1000
  assert.equal(sharedMoney.calculateTaxMinor(10005, 1000, { roundingMode: 'HALF_UP' }), 1001);

  // FX cross-scale conversion: 100.00 AUD (2dp) -> JPY (0dp) at 98.456789123 JPY/AUD
  const jpy = sharedMoney.convertMoneyWithFxRate({
    amountMinor: 10000,
    fromCurrency: 'AUD',
    toCurrency: 'JPY',
    rateNano: 98_456_789_123n,
  });
  assert.deepEqual(jpy, { minor: 9846, currency: 'JPY' });

  // FX cross-scale conversion: 10,000 JPY (0dp) -> KWD (3dp) at 0.002050000 KWD/JPY
  const kwd = sharedMoney.convertMoneyWithFxRate({
    amountMinor: 10000,
    fromCurrency: 'JPY',
    toCurrency: 'KWD',
    rateNano: 2_050_000n,
  });
  assert.deepEqual(kwd, { minor: 20500, currency: 'KWD' });
  assert.equal(sharedMoney.formatMinorUnits(kwd.minor, 'KWD'), '20.500');

  // Property-based allocation conservation invariant: sum(parts) === total across 200 trials
  const next = makePrng(126002);
  for (let i = 0; i < 200; i += 1) {
    const sign = i % 4 === 0 ? -1 : 1;
    const total = sign * (next() % 1_000_000);
    const count = 2 + (next() % 6);
    const weights = Array.from({ length: count }, () => 1 + (next() % 100));
    const parts = sharedMoney.allocateMoney(total, weights, 'AUD');
    assert.equal(parts.length, count);
    const summed = sharedMoney.sumMoney(parts, 'AUD');
    assert.equal(summed.minor, total, `Allocation conservation failed for total=${total}`);
  }
});

test('#126 AC-03.1: round-trip SQLite persistence and JSON API serialization preserve exact precision', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE ledger_amounts (id INTEGER PRIMARY KEY, currency TEXT NOT NULL, amount_minor INTEGER NOT NULL, amount_decimal TEXT NOT NULL)');

  const vectors = [
    { currency: 'JPY', decimal: '125000' },
    { currency: 'AUD', decimal: '9876543210.45' },
    { currency: 'KWD', decimal: '43210.875' },
    { currency: 'USD', decimal: '-0.01' },
  ];

  const insert = db.prepare('INSERT INTO ledger_amounts (currency, amount_minor, amount_decimal) VALUES (?, ?, ?)');
  for (const v of vectors) {
    const minor = sharedMoney.parseAmountToMinorUnits(v.decimal, v.currency);
    insert.run(v.currency, minor, sharedMoney.formatMinorUnits(minor, v.currency));
  }

  const rows = db.prepare('SELECT currency, amount_minor AS amountMinor, amount_decimal AS amountDecimal FROM ledger_amounts ORDER BY id ASC').all();
  const wire = JSON.parse(JSON.stringify(rows));

  for (let i = 0; i < vectors.length; i += 1) {
    assert.equal(wire[i].currency, vectors[i].currency);
    assert.equal(wire[i].amountDecimal, vectors[i].decimal);
    assert.equal(sharedMoney.formatMinorUnits(wire[i].amountMinor, wire[i].currency), vectors[i].decimal);
  }
  db.close();
});

test('#126 AC-02.2 & AC-03.1: Books money adapter matches shared engine identically and accounting-helpers avoids float division', () => {
  assert.equal(
    booksMoney.calculateTaxMinor(12345, 1000),
    sharedMoney.calculateTaxMinor(12345, 1000)
  );
  assert.deepEqual(
    booksMoney.convertMoneyWithFxRate({
      amountMinor: 50000,
      fromCurrency: 'AUD',
      toCurrency: 'KWD',
      rateNano: 201_500_000n,
    }),
    sharedMoney.convertMoneyWithFxRate({
      amountMinor: 50000,
      fromCurrency: 'AUD',
      toCurrency: 'KWD',
      rateNano: 201_500_000n,
    })
  );
  assert.equal(formatCentsToDecimal(12345), '123.45');
  assert.equal(formatCentsToDecimal(-5), '-0.05');

  const helpersSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/models/ledger/accounting-helpers.js'), 'utf8');
  assert.doesNotMatch(helpersSrc, /\(\s*cents\s*\/\s*100\s*\)\.toFixed/, 'accounting-helpers.js must not use float division for formatting');
});
