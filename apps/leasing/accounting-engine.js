/**
 * Multi-Standard Lease Accounting Engine (`AASB16_IFRS16`, `ASC842`, `FAS13`),
 * Pricing & Valuation Calculators (Lease-vs.-Borrow-to-Buy NPV, Lessor IRR/SSFM/MISF,
 * SLV/TV tables), and US True-Lease Tax Guardrails (Rev. Proc. 75-21 & IRC §467).
 */

import {
  FIXED_POINT_SCALE,
  roundSymmetricCents,
  decimalToFixedPoint,
  annualRateToMonthlyFixed,
  discountAmountFixed,
  presentValueAnnuityFixed,
  presentValueCashFlowsScaled,
  solvePeriodicRateBisectionFixed,
  fixedPointToNumber,
  roundHalfUpBigInt,
} from '../../packages/shared-runtime/index.js';

function roundCents(val) {
  return roundSymmetricCents(val);
}

function addMonthsIso(dateIso, months) {
  const clean = String(dateIso || '2026-07-01').slice(0, 10);
  const [y, m, d] = clean.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1 + months, d || 1));
  return dt.toISOString().slice(0, 10);
}

function addDaysIso(dateIso, days) {
  const clean = String(dateIso || '2026-07-01').slice(0, 10);
  const [y, m, d] = clean.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + days));
  return dt.toISOString().slice(0, 10);
}

/**
 * Splits a lease's carrying liability as of `asOfDate` into Current (<= 12 months
 * scheduled principal reduction) and Non-Current (> 12 months) per AASB 16 / AASB 101.
 */
export function computeCurrentNonCurrentSplit(scheduleRows = [], asOfDate) {
  const cleanDate = String(asOfDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const horizonDate = addMonthsIso(cleanDate, 12);
  const sorted = [...(scheduleRows || [])].sort((a, b) => {
    const da = String(a.periodDate || a.period_date || '');
    const db = String(b.periodDate || b.period_date || '');
    return da.localeCompare(db) || Number(a.periodNo ?? a.period_no ?? 0) - Number(b.periodNo ?? b.period_no ?? 0);
  });

  if (sorted.length === 0) {
    return {
      asOfDate: cleanDate,
      horizonDate,
      carryingLiabilityCents: 0,
      currentLiabilityCents: 0,
      nonCurrentLiabilityCents: 0,
    };
  }

  let carryingLiabilityCents = 0;
  let lastPastRow = null;
  for (const row of sorted) {
    const pd = String(row.periodDate || row.period_date || '').slice(0, 10);
    if (pd <= cleanDate) {
      lastPastRow = row;
    } else {
      break;
    }
  }
  if (lastPastRow) {
    carryingLiabilityCents = Math.max(
      0,
      roundCents(lastPastRow.closingLiabilityCents ?? lastPastRow.closing_liability_cents ?? 0)
    );
  } else {
    carryingLiabilityCents = Math.max(
      0,
      roundCents(sorted[0].openingLiabilityCents ?? sorted[0].opening_liability_cents ?? 0)
    );
  }

  let next12mPrincipal = 0;
  for (const row of sorted) {
    const pd = String(row.periodDate || row.period_date || '').slice(0, 10);
    if (pd > cleanDate && pd <= horizonDate) {
      const open = roundCents(row.openingLiabilityCents ?? row.opening_liability_cents ?? 0);
      const close = roundCents(row.closingLiabilityCents ?? row.closing_liability_cents ?? 0);
      next12mPrincipal += Math.max(0, open - close);
    }
  }

  const currentLiabilityCents = Math.min(carryingLiabilityCents, Math.max(0, next12mPrincipal));
  const nonCurrentLiabilityCents = carryingLiabilityCents - currentLiabilityCents;

  return {
    asOfDate: cleanDate,
    horizonDate,
    autoReverseDate: addDaysIso(cleanDate, 1),
    carryingLiabilityCents,
    currentLiabilityCents,
    nonCurrentLiabilityCents,
  };
}

/**
 * Pure AASB 16.44-46 versioned lease modification & remeasurement engine.
 * Supports:
 *   1. EARLY_TERMINATION
 *   2. PARTIAL_SCOPE_REDUCTION
 *   3. TERM_EXTENSION_REASSESSMENT
 *   4. CPI_INDEX_ESCALATION (retains original discount rate per AASB 16.42(b))
 */
export function computeLeaseModification({
  modificationType,
  effectiveDate,
  existingSchedule = [],
  originalDiscountRateAnnual = 0.06,
  revisedIbrAnnual = null,
  revisedMonthlyPaymentCents = null,
  revisedRemainingMonths = null,
  scopeReductionPct = 0,
  cpiPct = 0,
  terminationPenaltyCents = 0,
  revisedPurchaseOptionCents = 0,
  paymentTiming = 'ARREARS',
} = {}) {
  const modType = String(modificationType || '').toUpperCase();
  const allowedTypes = [
    'EARLY_TERMINATION',
    'PARTIAL_SCOPE_REDUCTION',
    'TERM_EXTENSION_REASSESSMENT',
    'CPI_INDEX_ESCALATION',
  ];
  if (!allowedTypes.includes(modType)) {
    throw new Error(`Invalid modificationType "${modificationType}". Expected: ${allowedTypes.join(', ')}.`);
  }
  const cleanEff = String(effectiveDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const sorted = [...(existingSchedule || [])].sort((a, b) => {
    const da = String(a.periodDate || a.period_date || '');
    const db = String(b.periodDate || b.period_date || '');
    return da.localeCompare(db) || Number(a.periodNo ?? a.period_no ?? 0) - Number(b.periodNo ?? b.period_no ?? 0);
  });

  const historicalRows = sorted.filter((r) => String(r.periodDate || r.period_date || '').slice(0, 10) < cleanEff);
  const futureRows = sorted.filter((r) => String(r.periodDate || r.period_date || '').slice(0, 10) >= cleanEff);

  const lastHist = historicalRows[historicalRows.length - 1] || null;
  const firstFut = futureRows[0] || null;
  const priorLiabilityCents = lastHist
    ? roundCents(lastHist.closingLiabilityCents ?? lastHist.closing_liability_cents ?? 0)
    : firstFut
      ? roundCents(firstFut.openingLiabilityCents ?? firstFut.opening_liability_cents ?? 0)
      : 0;
  const priorRouAssetCents = lastHist
    ? roundCents(lastHist.closingRouAssetCents ?? lastHist.closing_rou_asset_cents ?? 0)
    : firstFut
      ? roundCents(firstFut.openingRouAssetCents ?? firstFut.opening_rou_asset_cents ?? 0)
      : 0;

  const lastPeriodNo = lastHist ? Number(lastHist.periodNo ?? lastHist.period_no ?? 0) : 0;
  const currentMonthlyPmt = firstFut
    ? roundCents(firstFut.leasePaymentCents ?? firstFut.lease_payment_cents ?? 0)
    : lastHist
      ? roundCents(lastHist.leasePaymentCents ?? lastHist.lease_payment_cents ?? 0)
      : 0;
  const inAdvance = String(paymentTiming || 'ARREARS').toUpperCase() === 'ADVANCE';

  if (modType === 'EARLY_TERMINATION') {
    const penalty = Math.max(0, roundCents(terminationPenaltyCents));
    const pnlGainLossCents = priorLiabilityCents - priorRouAssetCents - penalty;
    return {
      modificationType: modType,
      effectiveDate: cleanEff,
      appliedDiscountRateAnnual: Number(originalDiscountRateAnnual || 0.06),
      priorLiabilityCents,
      newLiabilityCents: 0,
      liabilityAdjustmentCents: -priorLiabilityCents,
      priorRouAssetCents,
      newRouAssetCents: 0,
      rouAdjustmentCents: -priorRouAssetCents,
      pnlGainLossCents,
      terminationPenaltyCents: penalty,
      scopeReductionPct: 1,
      revisedMonthlyPaymentCents: 0,
      revisedRemainingMonths: 0,
      historicalRowCount: historicalRows.length,
      prospectiveSchedule: [],
    };
  }

  const remainingMonths = Math.max(1, Number(revisedRemainingMonths || futureRows.length || 1));
  // AASB 16.42(b): CPI index escalation retains the ORIGINAL discount rate
  const appliedRateAnnual =
    modType === 'CPI_INDEX_ESCALATION'
      ? Number(originalDiscountRateAnnual || 0.06)
      : Number(revisedIbrAnnual ?? originalDiscountRateAnnual ?? 0.06);
  const r = appliedRateAnnual / 12;

  let nextMonthlyPmt;
  if (revisedMonthlyPaymentCents !== null && revisedMonthlyPaymentCents !== undefined) {
    nextMonthlyPmt = Math.max(0, roundCents(revisedMonthlyPaymentCents));
  } else if (modType === 'CPI_INDEX_ESCALATION') {
    nextMonthlyPmt = roundCents(currentMonthlyPmt * (1 + Number(cpiPct || 0)));
  } else if (modType === 'PARTIAL_SCOPE_REDUCTION') {
    const pct = Math.min(0.99, Math.max(0, Number(scopeReductionPct || 0)));
    nextMonthlyPmt = roundCents(currentMonthlyPmt * (1 - pct));
  } else {
    nextMonthlyPmt = currentMonthlyPmt;
  }

  const pvPayments = presentValueOfAnnuity(nextMonthlyPmt, r, remainingMonths, inAdvance);
  const terminal = Math.max(0, roundCents(revisedPurchaseOptionCents));
  const rFixed = decimalToFixedPoint(r);
  const pvTerminal = terminal > 0 ? discountAmountFixed(terminal, rFixed, remainingMonths) : 0;
  const newLiabilityCents = pvPayments + pvTerminal;

  let newRouAssetCents;
  let pnlGainLossCents = 0;
  let pctUsed = 0;

  if (modType === 'PARTIAL_SCOPE_REDUCTION') {
    pctUsed = Math.min(0.99, Math.max(0.01, Number(scopeReductionPct || 0)));
    const derecLiab = roundCents(priorLiabilityCents * pctUsed);
    const derecRou = roundCents(priorRouAssetCents * pctUsed);
    pnlGainLossCents = derecLiab - derecRou;
    const remLiab = priorLiabilityCents - derecLiab;
    const remRou = priorRouAssetCents - derecRou;
    const remeasureDelta = newLiabilityCents - remLiab;
    const rawNewRou = remRou + remeasureDelta;
    if (rawNewRou < 0) {
      pnlGainLossCents += -rawNewRou;
      newRouAssetCents = 0;
    } else {
      newRouAssetCents = rawNewRou;
    }
  } else {
    const liabDelta = newLiabilityCents - priorLiabilityCents;
    const rawNewRou = priorRouAssetCents + liabDelta;
    if (rawNewRou < 0) {
      pnlGainLossCents = -rawNewRou;
      newRouAssetCents = 0;
    } else {
      newRouAssetCents = rawNewRou;
    }
  }

  // Build prospective amortization schedule starting at effectiveDate
  const prospectiveSchedule = [];
  let liab = newLiabilityCents;
  let rou = newRouAssetCents;
  const slDepr = roundCents(newRouAssetCents / remainingMonths);

  for (let i = 1; i <= remainingMonths; i++) {
    const pmt = nextMonthlyPmt + (i === remainingMonths ? terminal : 0);
    const interest = inAdvance && i === 1 ? 0 : roundCents(liab * r);
    let nextLiab = liab + interest - pmt;
    if (i === remainingMonths) nextLiab = 0;
    const rouAmort = i === remainingMonths ? rou : Math.min(rou, slDepr);
    const nextRou = Math.max(0, rou - rouAmort);

    prospectiveSchedule.push({
      periodNo: lastPeriodNo + i,
      periodDate: addMonthsIso(cleanEff, i - 1),
      openingLiabilityCents: liab,
      interestExpenseCents: interest,
      leasePaymentCents: pmt,
      closingLiabilityCents: nextLiab,
      openingRouAssetCents: rou,
      rouAmortizationCents: rouAmort,
      closingRouAssetCents: nextRou,
      straightLineExpenseCents: interest + rouAmort,
      lessorUnearnedIncomeAmortCents: 0,
    });
    liab = nextLiab;
    rou = nextRou;
  }

  return {
    modificationType: modType,
    effectiveDate: cleanEff,
    appliedDiscountRateAnnual: appliedRateAnnual,
    priorLiabilityCents,
    newLiabilityCents,
    liabilityAdjustmentCents: newLiabilityCents - priorLiabilityCents,
    priorRouAssetCents,
    newRouAssetCents,
    rouAdjustmentCents: newRouAssetCents - priorRouAssetCents,
    pnlGainLossCents,
    scopeReductionPct: pctUsed,
    revisedMonthlyPaymentCents: nextMonthlyPmt,
    revisedRemainingMonths: remainingMonths,
    historicalRowCount: historicalRows.length,
    prospectiveSchedule,
  };
}

export function presentValueOfAnnuity(paymentCents, periodicRate, periods, inAdvance = false) {
  const n = Math.max(0, Number(periods) || 0);
  const pmt = roundCents(paymentCents);
  if (n === 0 || pmt === 0) return 0;
  const rateFixed = typeof periodicRate === 'bigint' ? periodicRate : decimalToFixedPoint(periodicRate);
  return presentValueAnnuityFixed(pmt, rateFixed, n, inAdvance);
}

/**
 * Complete AASB 16.24 Initial RoU Asset Valuation Formula:
 * RoU_initial = PV(Lease Payments) + Initial Direct Costs + Prepayments
 *               - Lease Incentives + PV(Restoration / Make-Good)
 * Also synthesizes the balanced Day-1 capitalization journal lines.
 */
export function computeInitialRouValuation({
  pvLeasePaymentsCents = 0,
  conditions = [],
  prepaymentsCents = 0,
  initialDirectCostsCents = 0,
  restorationProvisionCents = 0,
  leaseIncentivesCents = 0,
  discountRateAnnual = 0.06,
  termMonths = 36,
} = {}) {
  const pvLiab = Math.max(0, roundCents(pvLeasePaymentsCents));
  const r = (Number(discountRateAnnual) || 0) / 12;
  const n = Math.max(1, Number(termMonths) || 12);

  let idc = Math.max(0, roundCents(initialDirectCostsCents));
  let prepaid = Math.max(0, roundCents(prepaymentsCents));
  let incentives = Math.max(0, roundCents(leaseIncentivesCents));
  let restorationPv = Math.max(0, roundCents(restorationProvisionCents));

  const normalizedConditions = [];
  for (const cond of conditions || []) {
    const type = String(cond.conditionType || cond.condition_type || '').toUpperCase();
    const rawAmt = Math.max(0, roundCents(cond.amountCents ?? cond.amount_cents ?? 0));
    const isFv = Boolean(cond.isFutureValue ?? cond.is_future_value);
    const rateAnnual = cond.discountRateAnnual ?? cond.discount_rate_annual ?? discountRateAnnual;
    const condR = (Number(rateAnnual) || 0) / 12;
    let pvAmt = rawAmt;
    if (type === 'RESTORATION_PROVISION' && isFv && rawAmt > 0) {
      const condRFixed = annualRateToMonthlyFixed(rateAnnual);
      pvAmt = condRFixed > 0n ? discountAmountFixed(rawAmt, condRFixed, n) : rawAmt;
    }
    if (type === 'INITIAL_DIRECT_COST') idc += pvAmt;
    else if (type === 'PREPAID_RENT') prepaid += pvAmt;
    else if (type === 'LEASE_INCENTIVE') incentives += pvAmt;
    else if (type === 'RESTORATION_PROVISION') restorationPv += pvAmt;

    normalizedConditions.push({
      conditionType: type,
      amountCents: rawAmt,
      isFutureValue: isFv,
      pvCents: pvAmt,
      sourceModule: String(cond.sourceModule || cond.source_module || 'MANUAL').toUpperCase(),
      sourceRef: String(cond.sourceRef || cond.source_ref || ''),
    });
  }

  const initialRouAssetCents = Math.max(0, pvLiab + idc + prepaid - incentives + restorationPv);

  // Balanced Day-1 capitalization journal lines
  const journalLines = [];
  if (initialRouAssetCents > 0) {
    journalLines.push({ role: 'ROU_ASSET', side: 'DEBIT', amountCents: initialRouAssetCents });
  }
  if (incentives > 0) {
    journalLines.push({ role: 'LEASE_INCENTIVE_RECEIVABLE_OR_CASH', side: 'DEBIT', amountCents: incentives });
  }
  if (pvLiab > 0) {
    journalLines.push({ role: 'LEASE_LIABILITY', side: 'CREDIT', amountCents: pvLiab });
  }
  if (idc > 0) {
    journalLines.push({ role: 'INITIAL_DIRECT_COSTS_PAYABLE_OR_CASH', side: 'CREDIT', amountCents: idc });
  }
  if (prepaid > 0) {
    journalLines.push({ role: 'PREPAID_RENT_OR_CASH', side: 'CREDIT', amountCents: prepaid });
  }
  if (restorationPv > 0) {
    journalLines.push({ role: 'RESTORATION_PROVISION_LIABILITY', side: 'CREDIT', amountCents: restorationPv });
  }
  const totalDebitsCents = journalLines.filter((l) => l.side === 'DEBIT').reduce((s, l) => s + l.amountCents, 0);
  const totalCreditsCents = journalLines.filter((l) => l.side === 'CREDIT').reduce((s, l) => s + l.amountCents, 0);

  return {
    pvLeasePaymentsCents: pvLiab,
    initialDirectCostsCents: idc,
    prepaymentsCents: prepaid,
    leaseIncentivesCents: incentives,
    restorationProvisionPvCents: restorationPv,
    initialRouAssetCents,
    conditions: normalizedConditions,
    initialJournal: {
      balanced: totalDebitsCents === totalCreditsCents,
      totalDebitsCents,
      totalCreditsCents,
      lines: journalLines,
    },
  };
}

/**
 * Classifies a lease and builds its full period-by-period accounting schedule
 * under AASB 16 / IFRS 16 or ASC 842 (or legacy FAS 13).
 */
export function classifyAndMeasureLease({
  accountingStandard = 'AASB16_IFRS16',
  role = 'LESSEE',
  termMonths = 36,
  economicLifeMonths = 60,
  fairMarketValueCents = 0,
  monthlyPaymentCents = 100000,
  discountRateAnnual = 0.06,
  paymentTiming = 'ARREARS',
  startDate = '2026-07-01',
  prepaymentsCents = 0,
  initialDirectCostsCents = 0,
  restorationProvisionCents = 0,
  leaseIncentivesCents = 0,
  initialConditions = [],
  purchaseOptionCents = 0,
  purchaseOptionReasonablyCertain = false,
  residualGuaranteeCents = 0,
  electShortTermExemption = false,
  electLowValueExemption = false,
  newAssetValueUsdCents = 5000000,
} = {}) {
  const std = String(accountingStandard || 'AASB16_IFRS16').toUpperCase();
  const n = Math.max(1, Number(termMonths) || 12);
  const r = (Number(discountRateAnnual) || 0) / 12;
  const inAdvance = String(paymentTiming || 'ARREARS').toUpperCase() === 'ADVANCE';

  // Recognition exemptions
  if (role === 'LESSEE') {
    if (electShortTermExemption && n <= 12 && !purchaseOptionReasonablyCertain) {
      return {
        accountingStandard: std,
        classification: 'EXEMPT_SHORT_TERM',
        exempt: true,
        pvMlpCents: 0,
        initialLiabilityCents: 0,
        initialRouAssetCents: 0,
        schedule: Array.from({ length: n }, (_, idx) => ({
          periodNo: idx + 1,
          periodDate: addMonthsIso(startDate, idx),
          openingLiabilityCents: 0,
          interestExpenseCents: 0,
          leasePaymentCents: roundCents(monthlyPaymentCents),
          closingLiabilityCents: 0,
          openingRouAssetCents: 0,
          rouAmortizationCents: 0,
          closingRouAssetCents: 0,
          straightLineExpenseCents: roundCents(monthlyPaymentCents),
          lessorUnearnedIncomeAmortCents: 0,
        })),
      };
    }
    if (std === 'AASB16_IFRS16' && electLowValueExemption && Number(newAssetValueUsdCents) <= 500000) {
      return {
        accountingStandard: std,
        classification: 'EXEMPT_LOW_VALUE',
        exempt: true,
        pvMlpCents: 0,
        initialLiabilityCents: 0,
        initialRouAssetCents: 0,
        schedule: Array.from({ length: n }, (_, idx) => ({
          periodNo: idx + 1,
          periodDate: addMonthsIso(startDate, idx),
          openingLiabilityCents: 0,
          interestExpenseCents: 0,
          leasePaymentCents: roundCents(monthlyPaymentCents),
          closingLiabilityCents: 0,
          openingRouAssetCents: 0,
          rouAmortizationCents: 0,
          closingRouAssetCents: 0,
          straightLineExpenseCents: roundCents(monthlyPaymentCents),
          lessorUnearnedIncomeAmortCents: 0,
        })),
      };
    }
  }

  const pvPayments = presentValueOfAnnuity(monthlyPaymentCents, r, n, inAdvance);
  const terminalCents =
    (purchaseOptionReasonablyCertain ? Number(purchaseOptionCents || 0) : 0) +
    Number(residualGuaranteeCents || 0);
  const pvTerminal = terminalCents > 0 ? discountAmountFixed(roundCents(terminalCents), decimalToFixedPoint(r), n) : 0;
  const initialLiabilityCents = pvPayments + pvTerminal;
  const rouValuation = computeInitialRouValuation({
    pvLeasePaymentsCents: initialLiabilityCents,
    conditions: initialConditions,
    prepaymentsCents,
    initialDirectCostsCents,
    restorationProvisionCents,
    leaseIncentivesCents,
    discountRateAnnual,
    termMonths: n,
  });
  const initialRouAssetCents = rouValuation.initialRouAssetCents;

  // Determine classification
  const termRatio = economicLifeMonths > 0 ? n / economicLifeMonths : 0;
  const pvRatio = fairMarketValueCents > 0 ? initialLiabilityCents / fairMarketValueCents : 0;
  const meetsFinanceCriteria =
    purchaseOptionReasonablyCertain || termRatio >= 0.75 || pvRatio >= 0.9;

  let classification;
  if (role === 'LESSOR') {
    if (std === 'ASC842') {
      classification = meetsFinanceCriteria
        ? fairMarketValueCents > 0 && initialLiabilityCents >= fairMarketValueCents
          ? 'SALES_TYPE'
          : 'DIRECT_FINANCING'
        : 'OPERATING';
    } else {
      classification = meetsFinanceCriteria ? 'FINANCE' : 'OPERATING';
    }
  } else {
    if (std === 'AASB16_IFRS16') {
      classification = 'ROU_SINGLE';
    } else {
      classification = meetsFinanceCriteria ? 'FINANCE' : 'OPERATING';
    }
  }

  const totalCashOut =
    roundCents(monthlyPaymentCents) * n +
    rouValuation.prepaymentsCents -
    rouValuation.leaseIncentivesCents +
    rouValuation.initialDirectCostsCents;
  const straightLinePerPeriod = roundCents(totalCashOut / n);
  const straightLineRouDepr = roundCents(initialRouAssetCents / n);

  const schedule = [];
  let liab = initialLiabilityCents;
  let rou = initialRouAssetCents;

  for (let t = 1; t <= n; t++) {
    const pmt = roundCents(monthlyPaymentCents) + (t === n ? roundCents(terminalCents) : 0);
    const interest = inAdvance && t === 1 ? 0 : roundCents(liab * r);
    let nextLiab = liab + interest - pmt;
    if (t === n) nextLiab = 0;
    const principalReduction = liab - nextLiab;

    let rouAmort;
    let slExpense;
    if (std === 'ASC842' && classification === 'OPERATING' && role === 'LESSEE') {
      // ASC 842 Operating Lease: single straight-line expense; ROU amortization = SL expense - interest
      slExpense = t === n ? rou + interest : straightLinePerPeriod;
      rouAmort = t === n ? rou : Math.max(0, slExpense - interest);
    } else {
      // AASB 16 Single Model OR ASC 842 Finance Lease: straight-line ROU depreciation + front-loaded interest
      rouAmort = t === n ? rou : straightLineRouDepr;
      slExpense = interest + rouAmort;
    }

    const nextRou = Math.max(0, rou - rouAmort);
    schedule.push({
      periodNo: t,
      periodDate: addMonthsIso(startDate, t - 1),
      openingLiabilityCents: liab,
      interestExpenseCents: interest,
      leasePaymentCents: pmt,
      closingLiabilityCents: Math.max(0, nextLiab),
      openingRouAssetCents: rou,
      rouAmortizationCents: rouAmort,
      closingRouAssetCents: nextRou,
      straightLineExpenseCents: slExpense,
      lessorUnearnedIncomeAmortCents: role === 'LESSOR' ? interest : 0,
      principalReductionCents: principalReduction,
    });
    liab = Math.max(0, nextLiab);
    rou = nextRou;
  }

  return {
    accountingStandard: std,
    classification,
    exempt: false,
    pvMlpCents: initialLiabilityCents,
    initialLiabilityCents,
    initialRouAssetCents,
    rouValuation,
    schedule,
  };
}

/**
 * Handles CPI / Index-linked rent resets differently per standard:
 * - AASB 16 / IFRS 16: remeasures Lease Liability & ROU Asset for remaining periods.
 * - ASC 842: does NOT remeasure; incremental delta posts as variable lease expense.
 */
export function applyCpiRentReset({
  accountingStandard = 'AASB16_IFRS16',
  currentLiabilityCents,
  currentRouAssetCents,
  remainingPeriods,
  oldMonthlyPaymentCents,
  newMonthlyPaymentCents,
  discountRateAnnual = 0.06,
}) {
  const std = String(accountingStandard || 'AASB16_IFRS16').toUpperCase();
  const deltaPerPeriod = roundCents(newMonthlyPaymentCents) - roundCents(oldMonthlyPaymentCents);
  if (std === 'ASC842') {
    return {
      accountingStandard: std,
      remeasured: false,
      liabilityAdjustmentCents: 0,
      newLiabilityCents: roundCents(currentLiabilityCents),
      newRouAssetCents: roundCents(currentRouAssetCents),
      variableLeaseExpenseDeltaPerPeriodCents: deltaPerPeriod,
    };
  }
  const r = (Number(discountRateAnnual) || 0) / 12;
  const newLiab = presentValueOfAnnuity(newMonthlyPaymentCents, r, remainingPeriods, false);
  const adj = newLiab - roundCents(currentLiabilityCents);
  return {
    accountingStandard: std,
    remeasured: true,
    liabilityAdjustmentCents: adj,
    newLiabilityCents: newLiab,
    newRouAssetCents: Math.max(0, roundCents(currentRouAssetCents) + adj),
    variableLeaseExpenseDeltaPerPeriodCents: 0,
  };
}

/**
 * Lessee Lease-vs.-Borrow-to-Buy NPV & Adjusted Discount Rate (ADR) Engine
 * (Nevitt Ch. 6, Contino Ch. 9).
 */
export function calculateLeaseVsBorrowToBuy({
  equipmentCostCents,
  monthlyLeasePaymentCents,
  termMonths = 36,
  residualValueCents = 0,
  borrowingRateAnnual = 0.08,
  marginalTaxRate = 0.3,
  debtDisplacementRate = 1.0,
  taxHolidayPeriods = 0,
} = {}) {
  const cost = Number(equipmentCostCents) || 0;
  const pmt = Number(monthlyLeasePaymentCents) || 0;
  const n = Math.max(1, Number(termMonths) || 36);
  const mtr = Math.max(0, Math.min(0.6, Number(marginalTaxRate) || 0));
  const ddr = Math.max(0, Math.min(1, Number(debtDisplacementRate) || 1));
  const br = Math.max(0, Number(borrowingRateAnnual) || 0);

  const adrAnnualFixed = decimalToFixedPoint((1 - mtr * ddr) * br);
  const adrMonthlyFixed = roundHalfUpBigInt(adrAnnualFixed, 12n);

  const buildNalCashFlows = () => {
    const flows = [];
    const monthlyDepr = cost / n;
    const afterTaxResidual = roundCents((Number(residualValueCents) || 0) * (1 - mtr));
    for (let t = 1; t <= n; t++) {
      const effTaxRate = t <= Number(taxHolidayPeriods || 0) ? 0 : mtr;
      const cf = -roundCents(pmt * (1 - effTaxRate) + monthlyDepr * effTaxRate);
      flows.push(t === n ? cf - afterTaxResidual : cf);
    }
    return flows;
  };

  const nalFlows = buildNalCashFlows();
  const pvNalScaled = presentValueCashFlowsScaled(nalFlows, adrMonthlyFixed);
  const npvCents = cost + Number(roundHalfUpBigInt(pvNalScaled, FIXED_POINT_SCALE));

  return {
    adjustedDiscountRateAnnual: fixedPointToNumber(adrAnnualFixed, 6),
    netAdvantageToLeasingCents: npvCents,
    recommendation: npvCents >= 0 ? 'LEASE' : 'BORROW_TO_BUY',
    sensitivity: [-0.02, 0, 0.02].map((shift) => {
      const shiftedAnnualFixed = decimalToFixedPoint(Math.max(0.001, ((1 - mtr * ddr) * br) + shift));
      const shiftedMonthlyFixed = roundHalfUpBigInt(shiftedAnnualFixed, 12n);
      const val = cost + Number(roundHalfUpBigInt(presentValueCashFlowsScaled(nalFlows, shiftedMonthlyFixed), FIXED_POINT_SCALE));
      return {
        discountRateAnnual: fixedPointToNumber(shiftedAnnualFixed, 4),
        netAdvantageToLeasingCents: val,
      };
    }),
  };
}

/**
 * Lessor Yield (IRR / SSFM) and Stipulated Loss Value (SLV) / Termination Value (TV)
 * Table Generator (Nevitt Ch. 18).
 */
export function calculateLessorYieldAndSlv({
  equipmentCostCents,
  monthlyLeasePaymentCents,
  termMonths = 36,
  residualValueCents = 0,
  taxRate = 0.3,
} = {}) {
  const cost = Math.max(1, Number(equipmentCostCents) || 1);
  const pmt = Number(monthlyLeasePaymentCents) || 0;
  const n = Math.max(1, Number(termMonths) || 36);
  const res = Number(residualValueCents) || 0;

  // Pure BigInt bisection solver for monthly pre-tax IRR
  const irrFlows = Array.from({ length: n }, (_v, idx) => (idx === n - 1 ? roundCents(pmt) + roundCents(res) : roundCents(pmt)));
  const monthlyIrrFixed = solvePeriodicRateBisectionFixed(roundCents(cost), irrFlows, {
    loFixed: -(FIXED_POINT_SCALE / 20n), // -5% monthly
    hiFixed: FIXED_POINT_SCALE / 4n,     // +25% monthly
    iterations: 72,
  });
  const monthlyIrr = fixedPointToNumber(monthlyIrrFixed, 10);
  const preTaxIrrAnnual = fixedPointToNumber(monthlyIrrFixed * 12n, 8);
  const afterTaxIrrAnnual = preTaxIrrAnnual * (1 - Math.max(0, Math.min(0.6, Number(taxRate) || 0)));

  // Build SLV % and Termination Value % schedule by period
  const slvTable = [];
  let unrecovered = cost;
  for (let t = 1; t <= n; t++) {
    const interest = unrecovered * monthlyIrr;
    const principal = pmt - interest;
    unrecovered = Math.max(res, unrecovered - principal);
    const slvCents = roundCents(unrecovered * 1.04); // 4% tax-recapture/casualty buffer
    const tvCents = roundCents(unrecovered * 1.015); // 1.5% early-termination buffer
    slvTable.push({
      periodNo: t,
      unrecoveredInvestmentCents: roundCents(unrecovered),
      slvCents,
      slvPct: Number(((slvCents / cost) * 100).toFixed(2)),
      terminationValueCents: tvCents,
      terminationValuePct: Number(((tvCents / cost) * 100).toFixed(2)),
    });
  }

  return {
    preTaxIrrAnnual: Number(preTaxIrrAnnual.toFixed(6)),
    afterTaxIrrAnnual: Number(afterTaxIrrAnnual.toFixed(6)),
    slvTable,
  };
}

/**
 * US True-Lease Tax Guardrails (Rev. Proc. 75-21 / 75-28 / 76-30 / 79-48) &
 * IRC §467 Uneven Rent (90%–110%) Check.
 */
export function evaluateUsTrueLeaseGuardrails({
  lessorEquityPct = 20,
  projectedResidualPct = 20,
  remainingUsefulLifePct = 20,
  remainingUsefulLifeYears = 1,
  bargainPurchaseOption = false,
  lessorPutOption = false,
  lesseeInvestmentOrDebtGuarantee = false,
  limitedUseProperty = false,
  annualRents = [],
} = {}) {
  const failures = [];
  if (Number(lessorEquityPct) < 20) failures.push('Lessor at-risk equity must be >= 20% (Rev. Proc. 75-21).');
  if (Number(projectedResidualPct) < 20) failures.push('Projected residual value must be >= 20% of original cost.');
  if (Number(remainingUsefulLifePct) < 20 || Number(remainingUsefulLifeYears) < 1) {
    failures.push('Remaining useful life at end of term must be >= 20% and >= 1 year.');
  }
  if (bargainPurchaseOption) failures.push('Bargain purchase option disqualifies true-lease treatment.');
  if (lessorPutOption) failures.push('Lessor put option disqualifies true-lease treatment.');
  if (lesseeInvestmentOrDebtGuarantee) failures.push('Lessee investment or debt guarantee disqualifies true-lease treatment.');
  if (limitedUseProperty) failures.push('Limited-use property fails Rev. Proc. 76-30.');

  let irc467UnevenRentFlag = false;
  if (Array.isArray(annualRents) && annualRents.length >= 2) {
    const avg = annualRents.reduce((s, v) => s + Number(v || 0), 0) / annualRents.length;
    if (avg > 0) {
      const low = avg * 0.9;
      const high = avg * 1.1;
      irc467UnevenRentFlag = annualRents.some((v) => Number(v) < low || Number(v) > high);
    }
  }

  return {
    trueLeasePass: failures.length === 0,
    irc467UnevenRentFlag,
    failures,
  };
}
