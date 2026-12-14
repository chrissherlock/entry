/**
 * Entry.Loan Exact BigInt Micro-Cent Daily Interest, 100% Offset & Statement Audit Engine
 * (`apps/loans/interest-engine.js`).
 *
 * Implements Layer 2 / Wave 2 specifications:
 * - `devdocs/plans/2026-12-10-entry_loan_unified_implementation_architecture_plan.md`
 * - `devdocs/plans/2026-12-12-technical_specification_entry_loan_bank_interest_audit_engine.md`
 *
 * Arithmetic Invariants:
 * - Balances & posted cash flows: exact integer cents (`*_cents`).
 * - Daily interest accruals: exact integer micro-cents (`1 cent = 10,000 micro-cents`).
 * - Rates & offset weights: exact integer basis points (`100 bps = 1.00%`, `10000 bps = 100%`).
 * - Zero IEEE-754 floating-point math in interest calculations.
 */

export const MICROCENTS_PER_CENT = 10000n;
export const BPS_SCALE = 10000n;

export const DAY_COUNT_CONVENTIONS = Object.freeze([
  'ACT_365_FIXED',
  'ACT_365_LEAP',
  'ACT_360',
  '30_360',
]);

export const ROUNDING_MODES = Object.freeze([
  'ROUND_AT_STATEMENT',
  'ROUND_DAILY_SUBCENTS',
  'ROUND_DAILY_CENTS',
]);

function roundHalfUpBigInt(numerator, denominator) {
  const neg = numerator < 0n;
  const abs = neg ? -numerator : numerator;
  const q = abs / denominator;
  const r = abs % denominator;
  const out = r * 2n >= denominator ? q + 1n : q;
  return neg ? -out : out;
}

export function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function getDayCountDivisor(convention, isoDate) {
  const conv = String(convention || 'ACT_365_FIXED').toUpperCase();
  if (conv === 'ACT_360' || conv === '30_360') return 360n;
  if (conv === 'ACT_365_LEAP') {
    const yr = Number(String(isoDate || '2026-01-01').slice(0, 4));
    return isLeapYear(yr) ? 366n : 365n;
  }
  return 365n;
}

function enumerateDatesInclusive(startDate, endDate) {
  const out = [];
  let cursor = new Date(`${String(startDate).slice(0, 10)}T00:00:00Z`).getTime();
  const endMs = new Date(`${String(endDate).slice(0, 10)}T00:00:00Z`).getTime();
  while (cursor <= endMs) {
    out.push(new Date(cursor).toISOString().slice(0, 10));
    cursor += 86400000;
  }
  return out;
}

/**
 * Compute day-by-day exact micro-cent interest accruals over [periodStart, periodEnd]
 * consuming `Entry.Treasury` daily cleared offset balances and effective-dated rates.
 */
export function computeDailyLoanAccruals({
  openingPrincipalCents = 0,
  contractualScheduledBalanceCents = null,
  periodStart,
  periodEnd,
  annualRateBps = 0,
  rateSchedule = [],
  dayCountConvention = 'ACT_365_FIXED',
  roundingMode = 'ROUND_AT_STATEMENT',
  offsetWeightBps = 10000,
  offsetCapCents = null,
  treasuryDailyBalances = [],
  principalEvents = [],
} = {}) {
  const dates = enumerateDatesInclusive(periodStart, periodEnd);
  if (dates.length === 0) {
    throw new Error('periodEnd must be on or after periodStart.');
  }

  // Map date -> cleared offset balance (cents)
  const offsetByDate = new Map();
  for (const row of treasuryDailyBalances || []) {
    offsetByDate.set(String(row.balanceDate || row.date).slice(0, 10), Math.max(0, Math.round(Number(row.closingClearedCents || 0))));
  }

  // Map date -> net principal delta (cents; + drawdown, - repayment)
  const deltaByDate = new Map();
  for (const ev of principalEvents || []) {
    const d = String(ev.valueDate || ev.date).slice(0, 10);
    deltaByDate.set(d, (deltaByDate.get(d) || 0) + Math.round(Number(ev.amountCents || 0)));
  }

  const sortedRates = [...(rateSchedule || [])].sort((a, b) =>
    String(a.effectiveFrom).localeCompare(String(b.effectiveFrom))
  );

  function resolveRateBps(isoDate) {
    let active = Math.round(Number(annualRateBps || 0));
    for (const r of sortedRates) {
      const from = String(r.effectiveFrom).slice(0, 10);
      const to = r.effectiveTo ? String(r.effectiveTo).slice(0, 10) : null;
      if (isoDate >= from && (!to || isoDate < to)) {
        active = Math.round(Number(r.netAnnualRateBps ?? r.annualRateBps ?? active));
      }
    }
    return active;
  }

  let runningPrincipal = Math.round(Number(openingPrincipalCents || 0));
  // Carry forward the latest cleared offset balance strictly prior to periodStart (#109)
  let lastKnownOffset = 0;
  let priorOffsetDate = '';
  for (const [d, bal] of offsetByDate.entries()) {
    if (d < dates[0] && d >= priorOffsetDate) {
      priorOffsetDate = d;
      lastKnownOffset = bal;
    }
  }
  let cumulativeMicrocents = 0n;
  let roundedDailyCentsTotal = 0n;
  const dailyRows = [];

  const is30360 = String(dayCountConvention || '').toUpperCase() === '30_360';
  const lastPeriodDate = dates[dates.length - 1];

  for (const isoDate of dates) {
    const openingDayPrincipal = runningPrincipal;
    const delta = deltaByDate.get(isoDate) || 0;
    runningPrincipal = Math.max(0, runningPrincipal + delta);

    if (offsetByDate.has(isoDate)) {
      lastKnownOffset = offsetByDate.get(isoDate);
    }
    const cappedOffset =
      offsetCapCents !== null && offsetCapCents !== undefined
        ? Math.min(lastKnownOffset, Math.max(0, Math.round(Number(offsetCapCents))))
        : lastKnownOffset;

    const effectiveOffsetCents = Number(
      roundHalfUpBigInt(BigInt(cappedOffset) * BigInt(Math.round(Number(offsetWeightBps ?? 10000))), BPS_SCALE)
    );
    const netInterestBaseCents = Math.max(0, runningPrincipal - effectiveOffsetCents);
    const effRateBps = resolveRateBps(isoDate);
    const divisor = getDayCountDivisor(dayCountConvention, isoDate);

    let dayWeight = 1n;
    if (is30360) {
      const yr = Number(isoDate.slice(0, 4));
      const mo = Number(isoDate.slice(5, 7));
      const dy = Number(isoDate.slice(8, 10));
      if (dy === 31) {
        dayWeight = 0n;
      } else if (mo === 2) {
        const leap = (yr % 4 === 0 && yr % 100 !== 0) || yr % 400 === 0;
        const lastFebDay = leap ? 29 : 28;
        if (dy === lastFebDay && (dates.length >= lastFebDay || isoDate < lastPeriodDate)) {
          dayWeight = leap ? 2n : 3n;
        }
      }
    }

    // daily_microcents = round(netInterestBaseCents * effRateBps * dayWeight * MICROCENTS_PER_CENT / (BPS_SCALE * divisor))
    const rawDailyMicro =
      dayWeight === 0n
        ? 0n
        : roundHalfUpBigInt(
            BigInt(netInterestBaseCents) * BigInt(effRateBps) * dayWeight * MICROCENTS_PER_CENT,
            BPS_SCALE * divisor
          );

    let appliedDailyMicro = rawDailyMicro;
    if (roundingMode === 'ROUND_DAILY_CENTS') {
      const dayCents = roundHalfUpBigInt(rawDailyMicro, MICROCENTS_PER_CENT);
      roundedDailyCentsTotal += dayCents;
      appliedDailyMicro = dayCents * MICROCENTS_PER_CENT;
    } else if (roundingMode === 'ROUND_DAILY_SUBCENTS') {
      // Round to 0.01 cent (100 micro-cents)
      appliedDailyMicro = roundHalfUpBigInt(rawDailyMicro, 100n) * 100n;
    }

    cumulativeMicrocents += appliedDailyMicro;

    dailyRows.push({
      accrualDate: isoDate,
      openingPrincipalCents: openingDayPrincipal,
      sameDayPrincipalDeltaCents: delta,
      closingPrincipalCents: runningPrincipal,
      offsetBalanceCents: effectiveOffsetCents,
      netInterestBaseCents,
      effectiveRateBps: effRateBps,
      dailyInterestMicrocents: Number(appliedDailyMicro),
      cumulativeUnbilledMicrocents: Number(cumulativeMicrocents),
    });
  }

  const totalCalculatedInterestCents =
    roundingMode === 'ROUND_DAILY_CENTS'
      ? Number(roundedDailyCentsTotal)
      : Number(roundHalfUpBigInt(cumulativeMicrocents, MICROCENTS_PER_CENT));

  const availableRedrawBufferCents =
    contractualScheduledBalanceCents !== null && contractualScheduledBalanceCents !== undefined
      ? Math.max(0, Math.round(Number(contractualScheduledBalanceCents)) - runningPrincipal)
      : 0;

  return {
    periodStart: dates[0],
    periodEnd: dates[dates.length - 1],
    daysCount: dates.length,
    dayCountConvention,
    roundingMode,
    closingPrincipalCents: runningPrincipal,
    availableRedrawBufferCents,
    totalAccruedMicrocents: Number(cumulativeMicrocents),
    totalCalculatedInterestCents,
    dailyRows,
  };
}

/**
 * Bank Interest Statement Audit: compares independent micro-cent calculation
 * against lender-charged interest and classifies variance cleanly.
 */
export function auditLoanInterestCycle({
  bankChargedCents,
  toleranceCents = 2,
  ...accrualParams
} = {}) {
  const accrual = computeDailyLoanAccruals(accrualParams);
  const bankCents = Math.round(Number(bankChargedCents || 0));
  const varianceCents = bankCents - accrual.totalCalculatedInterestCents;
  const absVar = Math.abs(varianceCents);

  let auditStatus;
  if (varianceCents === 0) {
    auditStatus = 'EXACT_MATCH';
  } else if (absVar <= Math.max(0, Math.round(Number(toleranceCents || 0)))) {
    auditStatus = 'ROUNDING_TOLERANCE';
  } else if (varianceCents > 0) {
    auditStatus = 'UNEXPLAINED_OVERCHARGE';
  } else {
    auditStatus = 'UNEXPLAINED_UNDERCHARGE';
  }

  return {
    ...accrual,
    bankChargedCents: bankCents,
    varianceCents,
    toleranceCents: Math.max(0, Math.round(Number(toleranceCents || 0))),
    auditStatus,
  };
}

/**
 * Counterfactual Without-Error Transfer Impact Calculator:
 * Quantifies exact excess interest caused by an erroneous transfer of
 * `erroneousAmountCents` on T1 (`occurredDate`) reversed on T2 (`correctedDate`)
 * across [T1, T2) on either a LOAN_FACILITY or OFFSET_ACCOUNT.
 */
export function computeTransferCorrectionImpact({
  accountScope = 'OFFSET_ACCOUNT',
  erroneousAmountCents,
  occurredDate,
  correctedDate,
  annualRateBps,
  dayCountConvention = 'ACT_365_FIXED',
} = {}) {
  const t1 = new Date(`${String(occurredDate).slice(0, 10)}T00:00:00Z`).getTime();
  const t2 = new Date(`${String(correctedDate).slice(0, 10)}T00:00:00Z`).getTime();
  const affectedDays = Math.max(0, Math.round((t2 - t1) / 86400000));
  if (affectedDays === 0) {
    return {
      accountScope,
      occurredDate,
      correctedDate,
      affectedDays: 0,
      excessInterestMicrocents: 0,
      excessInterestCents: 0,
    };
  }
  const absAmt = BigInt(Math.abs(Math.round(Number(erroneousAmountCents || 0))));
  const rateBps = BigInt(Math.round(Number(annualRateBps || 0)));
  let totalMicro = 0n;
  for (let i = 0; i < affectedDays; i += 1) {
    const iso = new Date(t1 + i * 86400000).toISOString().slice(0, 10);
    const divisor = getDayCountDivisor(dayCountConvention, iso);
    totalMicro += roundHalfUpBigInt(absAmt * rateBps * MICROCENTS_PER_CENT, BPS_SCALE * divisor);
  }
  return {
    accountScope,
    occurredDate: String(occurredDate).slice(0, 10),
    correctedDate: String(correctedDate).slice(0, 10),
    affectedDays,
    excessInterestMicrocents: Number(totalMicro),
    excessInterestCents: Number(roundHalfUpBigInt(totalMicro, MICROCENTS_PER_CENT)),
  };
}

/**
 * Personal Debt Payoff Simulator: compares Debt Avalanche (highest APR first)
 * vs. Debt Snowball (smallest balance first) in exact integer cents.
 */
export function simulateDebtPayoffStrategies({ debts = [], monthlyBudgetCents = 0, maxMonths = 360 } = {}) {
  function runStrategy(mode) {
    const state = debts.map((d) => ({
      id: d.id || d.name,
      name: d.name,
      balanceCents: Math.max(0, Math.round(Number(d.balanceCents || 0))),
      annualRateBps: Math.max(0, Math.round(Number(d.annualRateBps || 0))),
      minPaymentCents: Math.max(0, Math.round(Number(d.minPaymentCents || 0))),
    }));

    let months = 0;
    let totalInterestCents = 0;

    while (months < maxMonths && state.some((d) => d.balanceCents > 0)) {
      months += 1;
      // 1. Accrue monthly interest
      for (const d of state) {
        if (d.balanceCents <= 0) continue;
        const mInt = Number(
          roundHalfUpBigInt(BigInt(d.balanceCents) * BigInt(d.annualRateBps), BPS_SCALE * 12n)
        );
        d.balanceCents += mInt;
        totalInterestCents += mInt;
      }

      // 2. Pay contractual minimums
      let remainingBudget = Math.max(0, Math.round(Number(monthlyBudgetCents || 0)));
      for (const d of state) {
        if (d.balanceCents <= 0) continue;
        const pay = Math.min(d.balanceCents, d.minPaymentCents, remainingBudget);
        d.balanceCents -= pay;
        remainingBudget -= pay;
      }

      // 3. Allocate surplus according to strategy
      const active = state.filter((d) => d.balanceCents > 0);
      active.sort((a, b) =>
        mode === 'AVALANCHE'
          ? b.annualRateBps - a.annualRateBps || a.balanceCents - b.balanceCents
          : a.balanceCents - b.balanceCents || b.annualRateBps - a.annualRateBps
      );
      for (const d of active) {
        if (remainingBudget <= 0) break;
        const extra = Math.min(d.balanceCents, remainingBudget);
        d.balanceCents -= extra;
        remainingBudget -= extra;
      }
    }

    const paidOff = state.every((d) => d.balanceCents === 0);
    return {
      strategy: mode,
      paidOff,
      monthsToPayoff: months,
      totalInterestCents,
      remainingBalanceCents: state.reduce((s, d) => s + d.balanceCents, 0),
    };
  }

  const avalanche = runStrategy('AVALANCHE');
  const snowball = runStrategy('SNOWBALL');
  return {
    avalanche,
    snowball,
    interestSavedByAvalancheCents: snowball.totalInterestCents - avalanche.totalInterestCents,
  };
}
