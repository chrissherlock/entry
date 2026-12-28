/**
 * Loan FX Remeasurement (AASB 121), Tax Borrowing-Cost Workpaper (ITAA 1997 s 25-25),
 * Intercompany Elimination, and Refinancing Simulator (#922).
 *
 * Pure and read-only analytics with zero table ownership; preserves existing
 * numerical behavior untouched (#155 and #126 own fixed-point precision changes).
 */

import { LedgerError } from '../../src/models/ledger/ledger.js';

export function remeasureForeignCurrencyTranche(
  db,
  trancheId,
  { asOfDate = new Date().toISOString().slice(0, 10), initialFxRate, closingFxRate, functionalCurrency = 'AUD' } = {}
) {
  const tid = Number(trancheId);
  const tr = db.prepare('SELECT * FROM loan_tranches WHERE id = ?').get(tid);
  if (!tr) throw new LedgerError(`Tranche #${tid} not found.`, 404);
  const initRate = Number(initialFxRate);
  const closeRate = Number(closingFxRate);
  if (!Number.isFinite(initRate) || initRate <= 0 || !Number.isFinite(closeRate) || closeRate <= 0) {
    throw new LedgerError('Positive initialFxRate and closingFxRate are required.', 400);
  }
  const foreignPrincipalCents = Number(tr.outstanding_principal_cents || 0);
  const carryingFunctionalCents = Math.round(foreignPrincipalCents * initRate);
  const remeasuredFunctionalCents = Math.round(foreignPrincipalCents * closeRate);
  const unrealizedFxGainLossCents = carryingFunctionalCents - remeasuredFunctionalCents;

  return {
    trancheId: tid,
    trancheCode: tr.tranche_code,
    asOfDate: String(asOfDate).slice(0, 10),
    functionalCurrency: String(functionalCurrency).toUpperCase(),
    foreignPrincipalCents,
    initialFxRate: initRate,
    closingFxRate: closeRate,
    carryingFunctionalCents,
    remeasuredFunctionalCents,
    unrealizedFxGainLossCents,
  };
}

export function computeBorrowingCostTaxWorkpaper(db, { periodMonths = 12, taxRate = 0.30 } = {}) {
  const tranches = db.prepare('SELECT * FROM loan_tranches WHERE establishment_fee_cents > 0').all();
  const months = Math.max(1, Number(periodMonths || 12));
  const rate = Number(taxRate);

  let totalAccountingFeeAmortCents = 0;
  let totalTaxSection2525DeductionCents = 0;

  const items = tranches.map((t) => {
    const upfront = Number(t.establishment_fee_cents || 0);
    const termMonths = Math.max(1, Number(t.term_months || 60));
    const taxSpreadMonths = Math.min(60, termMonths);
    const accountingFeeAmortCents = Math.round((upfront * months) / termMonths);
    const taxDeductionCents = Math.round((upfront * months) / taxSpreadMonths);
    const temporaryDifferenceCents = accountingFeeAmortCents - taxDeductionCents;
    const dtaCents = temporaryDifferenceCents > 0 ? Math.round(temporaryDifferenceCents * rate) : 0;
    const dtlCents = temporaryDifferenceCents < 0 ? Math.round(Math.abs(temporaryDifferenceCents) * rate) : 0;

    totalAccountingFeeAmortCents += accountingFeeAmortCents;
    totalTaxSection2525DeductionCents += taxDeductionCents;

    return {
      trancheId: Number(t.id),
      trancheCode: t.tranche_code,
      upfrontFeeCents: upfront,
      accountingFeeAmortCents,
      taxSection2525DeductionCents: taxDeductionCents,
      temporaryDifferenceCents,
      dtaCents,
      dtlCents,
    };
  });

  const netTemporaryDifferenceCents = totalAccountingFeeAmortCents - totalTaxSection2525DeductionCents;
  return {
    periodMonths: months,
    taxRate: rate,
    totalAccountingFeeAmortCents,
    totalTaxSection2525DeductionCents,
    netTemporaryDifferenceCents,
    netDtaCents: netTemporaryDifferenceCents > 0 ? Math.round(netTemporaryDifferenceCents * rate) : 0,
    netDtlCents: netTemporaryDifferenceCents < 0 ? Math.round(Math.abs(netTemporaryDifferenceCents) * rate) : 0,
    tranches: items,
  };
}

export function computeIntercompanyLoanElimination({
  lenderPrincipalCents = 0,
  borrowerPrincipalCents = 0,
  lenderInterestIncomeCents = 0,
  borrowerInterestExpenseCents = 0,
} = {}) {
  const prinVarianceCents = Math.round(Number(lenderPrincipalCents)) - Math.round(Number(borrowerPrincipalCents));
  const intVarianceCents = Math.round(Number(lenderInterestIncomeCents)) - Math.round(Number(borrowerInterestExpenseCents));
  return {
    principalEliminatedCents: Math.min(Math.abs(Number(lenderPrincipalCents)), Math.abs(Number(borrowerPrincipalCents))),
    interestEliminatedCents: Math.min(Math.abs(Number(lenderInterestIncomeCents)), Math.abs(Number(borrowerInterestExpenseCents))),
    principalVarianceCents: prinVarianceCents,
    interestVarianceCents: intVarianceCents,
    zeroVarianceEliminated: prinVarianceCents === 0 && intVarianceCents === 0,
  };
}

export function simulateLoanRefinance({
  carryingPrincipalCents,
  originalEirAnnual,
  newRateAnnual,
  remainingMonths,
  breakCostCents = 0,
  newUpfrontFeeCents = 0,
} = {}) {
  const prin = Math.round(Number(carryingPrincipalCents || 0));
  const rem = Math.max(1, Number(remainingMonths || 12));
  const origR = Number(originalEirAnnual || 0.06);
  const newR = Number(newRateAnnual || 0.055);
  const fees = Math.round(Number(breakCostCents || 0)) + Math.round(Number(newUpfrontFeeCents || 0));

  const monthlyInt = Math.round((prin * newR) / 12);
  const newCashFlowsCents = [];
  for (let m = 1; m <= rem; m += 1) {
    newCashFlowsCents.push(m === rem ? monthlyInt + prin : monthlyInt);
  }

  const monthlyEir = origR / 12;
  let pvNewCashFlowsCents = fees;
  for (let m = 1; m <= rem; m += 1) {
    pvNewCashFlowsCents += newCashFlowsCents[m - 1] / Math.pow(1 + monthlyEir, m);
  }
  const pvRoundedCents = Math.round(pvNewCashFlowsCents);
  const pvDeltaCents = pvRoundedCents - prin;
  const pvDeltaPct = prin > 0 ? Number(((Math.abs(pvDeltaCents) / prin) * 100).toFixed(4)) : 0;
  const tenPct = {
    carryingAmountCents: prin,
    discountedNewCashFlowsCents: pvRoundedCents,
    pvDeltaCents,
    pvDeltaPct,
    isSubstantialExtinguishment: pvDeltaPct >= 10,
  };

  const oldTotalInterestCents = Math.round((prin * origR * rem) / 12);
  const newTotalInterestCents = monthlyInt * rem;
  const netInterestSavingsCents = oldTotalInterestCents - newTotalInterestCents - fees;

  return {
    carryingPrincipalCents: prin,
    remainingMonths: rem,
    breakCostCents: Math.round(Number(breakCostCents || 0)),
    newUpfrontFeeCents: Math.round(Number(newUpfrontFeeCents || 0)),
    oldTotalInterestCents,
    newTotalInterestCents,
    netInterestSavingsCents,
    tenPercentTest: tenPct,
  };
}
