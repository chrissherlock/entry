import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMoney,
  assertNonNegativeMinorInt,
  assertPositiveMinorInt,
  createMoney,
  formatMinorUnits,
  negateMoney,
  parseAmountToMinorUnits,
  parseNonNegativeMinor,
  parsePositiveMinor,
  subtractMoney,
  sumMoney,
} from '../../../src/models/ledger/accounting-helpers.js';
import {
  convertBaseToForeignMinor,
  convertForeignToBaseMinor,
  formatFxRateFromNanos,
  invertFxRateNanos,
  parseFxRateToNanos,
  roundHalfEvenBigInt,
} from '../../../src/models/finance/fx.js';

test('Money helpers parse and format 0-, 2-, and 3-decimal currencies strictly', () => {
  assert.equal(parseAmountToMinorUnits('100.50', 'AUD'), 10050);
  assert.equal(parseAmountToMinorUnits('-0.05', 'AUD'), -5);
  assert.equal(parseAmountToMinorUnits('10000', 'JPY'), 10000);
  assert.equal(parseAmountToMinorUnits('12.345', 'KWD'), 12345);

  assert.throws(() => parseAmountToMinorUnits('10.50', 'JPY'), /0 decimal places/);
  assert.throws(() => parseAmountToMinorUnits('12.3456', 'KWD'), /3 decimal places/);
  assert.throws(() => parsePositiveMinor('0.00', 'AUD'), /greater than zero/);
  assert.equal(parseNonNegativeMinor('', 'AUD'), 0);

  assert.equal(formatMinorUnits(10050, 'AUD'), '100.50');
  assert.equal(formatMinorUnits(-5, 'AUD'), '-0.05');
  assert.equal(formatMinorUnits(10000, 'JPY'), '10000');
  assert.equal(formatMinorUnits(5, 'KWD'), '0.005');

  const a = createMoney(500, 'AUD');
  const b = createMoney(250, 'AUD');
  const u = createMoney(100, 'USD');
  assert.deepEqual(addMoney(a, b), { minor: 750, currency: 'AUD' });
  assert.deepEqual(subtractMoney(a, b), { minor: 250, currency: 'AUD' });
  assert.deepEqual(negateMoney(a), { minor: -500, currency: 'AUD' });
  assert.deepEqual(sumMoney([a, b], 'AUD'), { minor: 750, currency: 'AUD' });
  assert.throws(() => addMoney(a, u), /currency mismatch/i);
});

test('BigInt FX engine enforces exact half-to-even rounding across decimal precisions', () => {
  assert.equal(roundHalfEvenBigInt(5n, 2n), 2n);
  assert.equal(roundHalfEvenBigInt(7n, 2n), 4n);
  assert.equal(roundHalfEvenBigInt(-5n, 2n), -2n);
  assert.equal(roundHalfEvenBigInt(-7n, 2n), -4n);

  assert.equal(parseFxRateToNanos('1.54321'), 1_543_210_000);
  assert.equal(parseFxRateToNanos('0.0105'), 10_500_000);
  assert.equal(formatFxRateFromNanos(1_543_210_000), '1.54321');
  assert.equal(invertFxRateNanos(1_500_000_000), 666_666_667);

  // 10,000 JPY (0 dec) * 0.0105 AUD/JPY = 105.00 AUD (2 dec)
  assert.equal(convertForeignToBaseMinor(10_000, 10_500_000, 0, 2), 10_500);
  assert.equal(convertBaseToForeignMinor(10_500, 10_500_000, 0, 2), 10_000);

  // 100.000 KWD (3 dec) * 5.00 AUD/KWD = 500.00 AUD (2 dec)
  assert.equal(convertForeignToBaseMinor(100_000, 5_000_000_000, 3, 2), 50_000);

  // Half-to-even tie: 100.00 USD * 1.00005 -> 10000.5 -> 10000 (even)
  assert.equal(convertForeignToBaseMinor(10_000, 1_000_050_000, 2, 2), 10_000);
  // Half-to-even tie: 100.01 USD * 1.00005 -> 10001.50005 -> 10002
  assert.equal(convertForeignToBaseMinor(10_001, 1_000_050_000, 2, 2), 10_002);
});

test('assertPositiveMinorInt and parsePositiveMinor separate integers from decimal amounts', () => {
  assert.equal(parsePositiveMinor('100', 'AUD'), 10000);
  assert.equal(parsePositiveMinor(100, 'AUD'), 10000);
  assert.equal(parsePositiveMinor('100', 'JPY'), 100);
  assert.equal(assertPositiveMinorInt(100, 'Line amount'), 100);
  assert.equal(assertNonNegativeMinorInt(0, 'Tax amount'), 0);
  assert.equal(assertNonNegativeMinorInt(250, 'Tax amount'), 250);

  assert.throws(() => assertPositiveMinorInt(0, 'Line amount'), /positive integer/i);
  assert.throws(() => assertPositiveMinorInt(-5, 'Line amount'), /positive integer/i);
  assert.throws(() => assertPositiveMinorInt(12.5, 'Line amount'), /positive integer/i);
  assert.throws(() => assertPositiveMinorInt('100', 'Line amount'), /positive integer/i);
  assert.throws(() => assertNonNegativeMinorInt(-1, 'Tax amount'), /non-negative integer/i);
  assert.throws(() => assertNonNegativeMinorInt('0', 'Tax amount'), /non-negative integer/i);
});
