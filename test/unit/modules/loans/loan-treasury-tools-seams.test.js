import test from 'node:test';
import assert from 'node:assert/strict';
import * as facade from '../../../../apps/loans/treasury-remediation-tools.js';
import { computeIntercompanyLoanElimination, simulateLoanRefinance } from '../../../../apps/loans/valuation-and-tax-tools.js';

test('#922 AC-02.1: pure valuation-and-tax-tools calculations run with zero SQLite dependency and match facade exports', () => {
  assert.equal(facade.computeIntercompanyLoanElimination, computeIntercompanyLoanElimination);
  assert.equal(facade.simulateLoanRefinance, simulateLoanRefinance);

  const elim = computeIntercompanyLoanElimination({
    lenderPrincipalCents: 1_000_000,
    borrowerPrincipalCents: 1_000_000,
    lenderInterestIncomeCents: 50_000,
    borrowerInterestExpenseCents: 50_000,
  });
  assert.equal(elim.zeroVarianceEliminated, true);
  assert.equal(elim.principalEliminatedCents, 1_000_000);

  const refi = simulateLoanRefinance({
    carryingPrincipalCents: 10_000_000,
    originalEirAnnual: 0.06,
    newRateAnnual: 0.05,
    remainingMonths: 24,
    breakCostCents: 50_000,
  });
  assert.equal(refi.carryingPrincipalCents, 10_000_000);
  assert.equal(typeof refi.tenPercentTest.isSubstantialExtinguishment, 'boolean');
});

test('#922 AC-02.1: treasury-remediation-tools facade preserves complete exported API surface', () => {
  const expectedExports = [
    'addCovenantRule',
    'attachLoanDocument',
    'computeBorrowingCostTaxWorkpaper',
    'computeIntercompanyLoanElimination',
    'ensureLoanTier2Schema',
    'evaluateFacilityCovenants',
    'getFixedVsFloatingExposure',
    'getLoanCriticalDateAlerts',
    'linkTrancheToHedge',
    'listCollateralLinks',
    'listLoanDocuments',
    'lookupBenchmarkRate',
    'registerCollateralLink',
    'remeasureForeignCurrencyTranche',
    'runFloatingRateResetBatch',
    'runLoanPeriodEndBatch',
    'simulateLoanRefinance',
    'upsertBenchmarkRate',
  ];
  assert.deepEqual(Object.keys(facade).sort(), expectedExports);
});
