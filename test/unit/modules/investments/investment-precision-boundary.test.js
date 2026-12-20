import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRECISION_SCALES,
  parseScaledDecimal,
  formatScaledDecimal,
  roundHalfAwayFromZero,
  computeTradeSettlementCents,
  allocateDisposalLotsToCents,
  reconcilePortfolioControlBalance,
} from '../../../../src/models/investments/precision-boundary.js';

test('#70: Exact BigInt decimal parsing/formatting and half-away-from-zero rounding', () => {
  const u = parseScaledDecimal('12.34567891', PRECISION_SCALES.UNITS);
  assert.equal(formatScaledDecimal(u, PRECISION_SCALES.UNITS), '12.34567891');

  assert.throws(() => parseScaledDecimal('1.123456789', PRECISION_SCALES.UNITS), /exceeds maximum precision/i);

  // Half-away-from-zero symmetry (+0.5 -> +1, -0.5 -> -1, +0.49 -> 0)
  assert.equal(roundHalfAwayFromZero(5n, 10n), 1n);
  assert.equal(roundHalfAwayFromZero(-5n, 10n), -1n);
  assert.equal(roundHalfAwayFromZero(49n, 100n), 0n);
  assert.equal(roundHalfAwayFromZero(-49n, 100n), 0n);
});

test('#70: Fractional-share multi-currency trade converts to exact integer-cent Books posting', () => {
  // Buy 3.33333333 units @ USD 100.123456 with FX 1.525000 AUD/USD and $9.50 fee
  // Exact gross = 3.33333333 * 100.123456 * 1.525 = 508.96090081648... AUD -> 50896 cents
  const buy = computeTradeSettlementCents({
    side: 'BUY',
    units: '3.33333333',
    unitPrice: '100.123456',
    fxRate: '1.525000',
    feeCents: 950,
    currencyMinorDecimals: 2,
  });
  assert.equal(buy.grossCents, 50896);
  assert.equal(buy.netSettlementCents, 50896 + 950);

  // Zero-decimal currency (JPY): 10 units @ 125.5 JPY -> rounds half-away-from-zero to 1255 JPY
  const jpySell = computeTradeSettlementCents({
    side: 'SELL',
    units: '10',
    unitPrice: '125.5',
    fxRate: '1',
    feeCents: 50,
    currencyMinorDecimals: 0,
  });
  assert.equal(jpySell.grossCents, 1255);
  assert.equal(jpySell.netSettlementCents, 1205);
});

test('#70: Multi-lot disposal conserves exact total proceeds in integer cents with explicit residual', () => {
  // 3 equal lots splitting $10.00 (1000 cents): 333 + 333 + 333 = 999 -> residual +1 cent -> 333, 333, 334
  const res = allocateDisposalLotsToCents({
    totalProceedsCents: 1000,
    lots: [
      { lotId: 'LOT-1', unitsDisposed: '1', costBasisCents: 300 },
      { lotId: 'LOT-2', unitsDisposed: '1', costBasisCents: 310 },
      { lotId: 'LOT-3', unitsDisposed: '1', costBasisCents: 320 },
    ],
  });
  const sumProceeds = res.allocations.reduce((s, a) => s + a.proceedsCents, 0);
  assert.equal(sumProceeds, 1000);
  assert.equal(res.roundingResidualCents, 1);
  assert.deepEqual(
    res.allocations.map((a) => a.proceedsCents),
    [333, 333, 334]
  );
  assert.deepEqual(
    res.allocations.map((a) => a.realizedGainLossCents),
    [33, 23, 14]
  );
});

test('#70: Portfolio control-account reconciliation separates timing differences from true variances', () => {
  const inBal = reconcilePortfolioControlBalance({
    subledgerCostBasisCents: 51846,
    glControlBalanceCents: 51846,
    pendingOutboxNetCents: 0,
  });
  assert.equal(inBal.status, 'IN_BALANCE');
  assert.equal(inBal.unexplainedVarianceCents, 0);

  const pending = reconcilePortfolioControlBalance({
    subledgerCostBasisCents: 51846,
    glControlBalanceCents: 40000,
    pendingOutboxNetCents: 11846,
  });
  assert.equal(pending.status, 'PENDING_OUTBOX');
  assert.equal(pending.unexplainedVarianceCents, 0);

  const outOfBal = reconcilePortfolioControlBalance({
    subledgerCostBasisCents: 51846,
    glControlBalanceCents: 51800,
    pendingOutboxNetCents: 0,
  });
  assert.equal(outOfBal.status, 'OUT_OF_BALANCE');
  assert.equal(outOfBal.unexplainedVarianceCents, -46);
});
