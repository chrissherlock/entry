/**
 * Pure, deterministic calculation engine for the Home Loan & Offset Daily
 * Interest Audit module. Reconstructs daily loan/offset balance timelines from
 * ledger journal entries, computes expected daily interest with full formula
 * transparency, and reconciles statement periods against bank charges.
 */

export const VALID_INTEREST_METHODS = new Set(['daily_reducing', 'interest_only_daily']);
export const VALID_CAPITALIZATION_MODES = new Set(['monthly_statement', 'daily_accrual']);
export const VALID_DAY_COUNT_BASES = new Set(['365', '366', 'actual_365_366']);
export const VALID_OFFSET_CAP_MODES = new Set(['cap_at_loan', 'allow_negative_net']);
export const VALID_CUTOFF_MODES = new Set(['same_day', 'next_business_day']);
export const VALID_ROUNDING_MODES = new Set(['half_up_cent', 'unrounded_sum']);
export const VALID_RATE_TYPES = new Set(['variable', 'fixed', 'split']);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeIsoDate(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().slice(0, 10);
  if (!ISO_DATE_RE.test(trimmed)) return '';
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() + 1 !== m ||
    dt.getUTCDate() !== d
  ) {
    return '';
  }
  return trimmed;
}

export function isLeapYear(year) {
  const y = Number(year);
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function addDaysIso(dateIso, days) {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function nextBusinessDayIso(dateIso) {
  let next = addDaysIso(dateIso, 1);
  // Advance past Saturday (6) and Sunday (0)
  for (let i = 0; i < 3; i++) {
    const [y, m, d] = next.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    if (dow !== 0 && dow !== 6) break;
    next = addDaysIso(next, 1);
  }
  return next;
}

export function enumerateDatesInclusive(startDate, endDate) {
  const s = normalizeIsoDate(startDate);
  const e = normalizeIsoDate(endDate);
  if (!s || !e || s > e) {
    throw new Error(`Invalid date range: ${startDate} .. ${endDate}`);
  }
  const dates = [];
  let cur = s;
  let guard = 0;
  while (cur <= e) {
    dates.push(cur);
    cur = addDaysIso(cur, 1);
    guard++;
    if (guard > 4000) {
      throw new Error('Schedule date range cannot exceed 4,000 days (~10.9 years).');
    }
  }
  return dates;
}

export function roundHalfUpCent(value) {
  const num = Number(value || 0);
  if (!Number.isFinite(num)) return 0;
  const sign = num < 0 ? -1 : 1;
  return (sign * Math.floor(Math.abs(num) * 100 + 0.5 + 1e-12)) / 100;
}

export function round6(value) {
  const num = Number(value || 0);
  return Number.isFinite(num) ? Math.round(num * 1e6) / 1e6 : 0;
}

export function resolveDayDivisor(dateIso, dayCountBasis = '365') {
  if (dayCountBasis === '366') return 366;
  if (dayCountBasis === 'actual_365_366') {
    const year = Number(String(dateIso).slice(0, 4));
    return isLeapYear(year) ? 366 : 365;
  }
  return 365;
}

export function resolveRatePeriod(ratePeriods = [], dateIso) {
  if (!Array.isArray(ratePeriods) || ratePeriods.length === 0) return null;
  const sorted = [...ratePeriods]
    .filter((r) => normalizeIsoDate(r.effectiveDate || r.effective_date))
    .sort((a, b) => {
      const da = normalizeIsoDate(a.effectiveDate || a.effective_date);
      const db = normalizeIsoDate(b.effectiveDate || b.effective_date);
      if (da !== db) return da < db ? -1 : 1;
      return Number(a.id || 0) - Number(b.id || 0);
    });

  let active = null;
  for (const r of sorted) {
    const eff = normalizeIsoDate(r.effectiveDate || r.effective_date);
    if (eff <= dateIso) {
      active = r;
    } else {
      break;
    }
  }
  if (!active) return null;
  return {
    id: active.id ?? null,
    effectiveDate: normalizeIsoDate(active.effectiveDate || active.effective_date),
    annualRatePct: Number(active.annualRatePct ?? active.annual_rate_pct ?? 0),
    rateType: active.rateType || active.rate_type || 'variable',
    notes: active.notes || '',
  };
}

export function isOffsetLinkActive(link, dateIso) {
  const from = normalizeIsoDate(link.activeFrom || link.active_from || '');
  const to = normalizeIsoDate(link.activeTo || link.active_to || '');
  if (from && dateIso < from) return false;
  if (to && dateIso > to) return false;
  return true;
}

/**
 * Reconstructs daily loan and offset balances from posted ledger entries.
 *
 * Each entry in `entries` has:
 *   { id, entryDate, entryType?, description?, lines: [{ accountId, debitCents, creditCents }] }
 *   OR pre-flattened line records:
 *   { entryId, entryDate, entryType?, accountId, debitCents, creditCents }
 *
 * Balance sign conventions:
 * - Loan liability account (credit-normal): movement = (creditCents - debitCents) / 100
 * - Offset asset account (debit-normal):    movement = (debitCents - creditCents) / 100
 */
export function buildDailyBalanceTimeline({
  entries = [],
  startDate,
  endDate,
  cutoffMode = 'same_day',
  loanAccountId,
  offsetLinks = [],
}) {
  const s = normalizeIsoDate(startDate);
  const e = normalizeIsoDate(endDate);
  const dates = enumerateDatesInclusive(s, e);

  const loanAccId = Number(loanAccountId);
  const offsetAccIds = [
    ...new Set(
      (offsetLinks || [])
        .map((l) => Number(l.offsetAccountId ?? l.offset_account_id))
        .filter((id) => Number.isInteger(id) && id > 0)
    ),
  ];
  const offsetAccSet = new Set(offsetAccIds);

  // Flatten entries into normalized line movements
  const movements = [];
  for (const raw of entries || []) {
    const rawDate = normalizeIsoDate(raw.entryDate || raw.entry_date);
    if (!rawDate) continue;
    const entryType = String(raw.entryType || raw.entry_type || 'standard').toLowerCase();
    // Opening balances always apply on their stated date; regular movements shift when next_business_day is enabled
    const effectiveDate =
      cutoffMode === 'next_business_day' && entryType !== 'opening'
        ? nextBusinessDayIso(rawDate)
        : rawDate;

    if (Array.isArray(raw.lines)) {
      for (const line of raw.lines) {
        movements.push({
          entryId: raw.id ?? raw.entryId ?? null,
          originalDate: rawDate,
          effectiveDate,
          accountId: Number(line.accountId ?? line.account_id),
          debitCents: Number(line.debitCents ?? line.debit_cents ?? 0),
          creditCents: Number(line.creditCents ?? line.credit_cents ?? 0),
        });
      }
    } else if (raw.accountId !== undefined || raw.account_id !== undefined) {
      movements.push({
        entryId: raw.entryId ?? raw.id ?? null,
        originalDate: rawDate,
        effectiveDate,
        accountId: Number(raw.accountId ?? raw.account_id),
        debitCents: Number(raw.debitCents ?? raw.debit_cents ?? 0),
        creditCents: Number(raw.creditCents ?? raw.credit_cents ?? 0),
      });
    }
  }

  let runningLoanCents = 0;
  const runningOffsetCentsByAcc = new Map(offsetAccIds.map((id) => [id, 0]));

  // Bucket movements by effectiveDate within [s, e], and pre-accumulate anything strictly before s
  const byDate = new Map();
  for (const mv of movements) {
    if (mv.effectiveDate > e) continue;
    const isLoan = mv.accountId === loanAccId;
    const isOffset = offsetAccSet.has(mv.accountId);
    if (!isLoan && !isOffset) continue;

    if (mv.effectiveDate < s) {
      if (isLoan) {
        runningLoanCents += mv.creditCents - mv.debitCents;
      }
      if (isOffset) {
        runningOffsetCentsByAcc.set(
          mv.accountId,
          (runningOffsetCentsByAcc.get(mv.accountId) || 0) + (mv.debitCents - mv.creditCents)
        );
      }
      continue;
    }

    if (!byDate.has(mv.effectiveDate)) {
      byDate.set(mv.effectiveDate, {
        loanDeltaCents: 0,
        offsetDeltaCentsByAcc: new Map(),
        entryIds: new Set(),
      });
    }
    const bucket = byDate.get(mv.effectiveDate);
    if (isLoan) {
      bucket.loanDeltaCents += mv.creditCents - mv.debitCents;
    }
    if (isOffset) {
      bucket.offsetDeltaCentsByAcc.set(
        mv.accountId,
        (bucket.offsetDeltaCentsByAcc.get(mv.accountId) || 0) + (mv.debitCents - mv.creditCents)
      );
    }
    if (mv.entryId !== null && mv.entryId !== undefined) {
      bucket.entryIds.add(Number(mv.entryId));
    }
  }

  const timeline = [];
  for (const dateIso of dates) {
    const openingLoanCents = runningLoanCents;
    const openingOffsetByAcc = new Map(runningOffsetCentsByAcc);
    let openingOffsetTotalCents = 0;
    for (const val of openingOffsetByAcc.values()) openingOffsetTotalCents += val;

    const bucket = byDate.get(dateIso);
    const loanDeltaCents = bucket ? bucket.loanDeltaCents : 0;
    let offsetDeltaTotalCents = 0;

    runningLoanCents += loanDeltaCents;
    if (bucket) {
      for (const [accId, delta] of bucket.offsetDeltaCentsByAcc.entries()) {
        runningOffsetCentsByAcc.set(accId, (runningOffsetCentsByAcc.get(accId) || 0) + delta);
        offsetDeltaTotalCents += delta;
      }
    }

    let closingOffsetTotalCents = 0;
    const closingOffsetByAccount = {};
    for (const [accId, val] of runningOffsetCentsByAcc.entries()) {
      closingOffsetTotalCents += val;
      closingOffsetByAccount[accId] = val / 100;
    }

    timeline.push({
      scheduleDate: dateIso,
      openingLoanBalance: openingLoanCents / 100,
      loanMovements: loanDeltaCents / 100,
      closingLoanBalance: runningLoanCents / 100,
      openingOffsetBalance: openingOffsetTotalCents / 100,
      offsetMovements: offsetDeltaTotalCents / 100,
      closingOffsetBalance: closingOffsetTotalCents / 100,
      closingOffsetByAccount,
      sourceEntryIds: bucket ? [...bucket.entryIds].sort((a, b) => a - b) : [],
    });
  }

  return timeline;
}

/**
 * Computes expected daily interest for a single timeline row with complete
 * intermediate visibility and formula breakdown.
 */
export function computeExpectedDailyInterest({
  timelineRow,
  ratePeriod,
  offsetLinks = [],
  dayCountBasis = '365',
  offsetCapMode = 'cap_at_loan',
}) {
  const dateIso = timelineRow.scheduleDate;
  const closingLoanBalance = Number(timelineRow.closingLoanBalance || 0);
  const byAcc = timelineRow.closingOffsetByAccount || {};

  let qualifyingOffsetBalance = 0;
  const activeOffsetDetails = [];

  for (const link of offsetLinks || []) {
    const accId = Number(link.offsetAccountId ?? link.offset_account_id);
    const ratio = Number(link.offsetRatio ?? link.offset_ratio ?? 1.0);
    if (!isOffsetLinkActive(link, dateIso)) continue;
    const rawBalance = Number(byAcc[accId] ?? 0);
    // Standard offset accounts only offset positive balances
    const effectiveBalance = Math.max(0, rawBalance);
    const contribution = effectiveBalance * ratio;
    qualifyingOffsetBalance += contribution;
    activeOffsetDetails.push({
      offsetAccountId: accId,
      offsetAccountName: link.offsetAccountName || link.offset_account_name || `Account #${accId}`,
      balance: roundHalfUpCent(rawBalance),
      offsetRatio: ratio,
      qualifyingContribution: round6(contribution),
    });
  }

  const netPrincipal =
    offsetCapMode === 'allow_negative_net'
      ? closingLoanBalance - qualifyingOffsetBalance
      : Math.max(0, closingLoanBalance - qualifyingOffsetBalance);

  const annualRatePct = ratePeriod ? Number(ratePeriod.annualRatePct ?? ratePeriod.annual_rate_pct ?? 0) : 0;
  const dayDivisor = resolveDayDivisor(dateIso, dayCountBasis);
  const dailyFactor = annualRatePct / 100 / dayDivisor;
  const expectedInterest = netPrincipal * dailyFactor;
  const expectedInterestCentRounded = roundHalfUpCent(expectedInterest);

  return {
    scheduleDate: dateIso,
    ratePeriodId: ratePeriod?.id ?? null,
    annualRatePct,
    rateType: ratePeriod?.rateType || ratePeriod?.rate_type || 'variable',
    openingLoanBalance: roundHalfUpCent(timelineRow.openingLoanBalance),
    loanMovements: roundHalfUpCent(timelineRow.loanMovements),
    closingLoanBalance: roundHalfUpCent(closingLoanBalance),
    openingOffsetBalance: roundHalfUpCent(timelineRow.openingOffsetBalance),
    offsetMovements: roundHalfUpCent(timelineRow.offsetMovements),
    closingOffsetBalance: roundHalfUpCent(timelineRow.closingOffsetBalance),
    qualifyingOffsetBalance: round6(qualifyingOffsetBalance),
    netPrincipal: round6(netPrincipal),
    dayDivisor,
    dailyFactor,
    expectedInterest,
    expectedInterestCentRounded,
    activeOffsetDetails,
    sourceEntryIds: timelineRow.sourceEntryIds || [],
    formulaText: `$${netPrincipal.toFixed(2)} × (${annualRatePct.toFixed(4)}% ÷ ${dayDivisor}) = $${expectedInterest.toFixed(6)}`,
  };
}

/**
 * Generates a full day-by-day loan & offset interest schedule for [startDate, endDate].
 */
export function generateLoanSchedule({
  facilityConfig = {},
  ratePeriods = [],
  offsetLinks = [],
  entries = [],
  startDate,
  endDate,
}) {
  const dayCountBasis = facilityConfig.dayCountBasis || facilityConfig.day_count_basis || '365';
  const offsetCapMode = facilityConfig.offsetCapMode || facilityConfig.offset_cap_mode || 'cap_at_loan';
  const cutoffMode = facilityConfig.cutoffMode || facilityConfig.cutoff_mode || 'same_day';
  const roundingMode = facilityConfig.roundingMode || facilityConfig.rounding_mode || 'half_up_cent';
  const loanAccountId = Number(facilityConfig.loanAccountId ?? facilityConfig.loan_account_id);

  const timeline = buildDailyBalanceTimeline({
    entries,
    startDate,
    endDate,
    cutoffMode,
    loanAccountId,
    offsetLinks,
  });

  const rows = [];
  let cumulativeUnrounded = 0;
  let cumulativeCentRounded = 0;
  let sumLoan = 0;
  let sumOffset = 0;
  let sumQualifyingOffset = 0;
  let sumNetPrincipal = 0;
  let prevRatePct = null;

  for (let i = 0; i < timeline.length; i++) {
    const tRow = timeline[i];
    const ratePeriod = resolveRatePeriod(ratePeriods, tRow.scheduleDate);
    const computed = computeExpectedDailyInterest({
      timelineRow: tRow,
      ratePeriod,
      offsetLinks,
      dayCountBasis,
      offsetCapMode,
    });

    cumulativeUnrounded += computed.expectedInterest;
    cumulativeCentRounded += computed.expectedInterestCentRounded;
    sumLoan += computed.closingLoanBalance;
    sumOffset += computed.closingOffsetBalance;
    sumQualifyingOffset += computed.qualifyingOffsetBalance;
    sumNetPrincipal += computed.netPrincipal;

    const rateChanged = prevRatePct !== null && prevRatePct !== computed.annualRatePct;
    prevRatePct = computed.annualRatePct;

    const isChangeDay =
      i === 0 ||
      Math.abs(computed.loanMovements) > 0.0001 ||
      Math.abs(computed.offsetMovements) > 0.0001 ||
      rateChanged;

    rows.push({
      ...computed,
      rateChanged,
      isChangeDay,
      cumulativePeriodInterest: cumulativeUnrounded,
      cumulativePeriodInterestCentRounded: roundHalfUpCent(cumulativeCentRounded),
    });
  }

  const dayCount = rows.length;
  const unroundedSum = cumulativeUnrounded;
  const unroundedSumHalfUpCent = roundHalfUpCent(unroundedSum);
  const dailyCentRoundedSum = roundHalfUpCent(cumulativeCentRounded);
  const expectedInterestTotal =
    roundingMode === 'unrounded_sum' ? unroundedSumHalfUpCent : dailyCentRoundedSum;

  return {
    rows,
    summary: {
      startDate: normalizeIsoDate(startDate),
      endDate: normalizeIsoDate(endDate),
      dayCount,
      dayCountBasis,
      offsetCapMode,
      cutoffMode,
      roundingMode,
      expectedInterestUnrounded: unroundedSum,
      expectedInterestUnroundedHalfUpCent: unroundedSumHalfUpCent,
      expectedInterestDailyCentRoundedSum: dailyCentRoundedSum,
      expectedInterestTotal,
      roundingDifference: round6(dailyCentRoundedSum - unroundedSumHalfUpCent),
      averageDailyLoanBalance: dayCount > 0 ? roundHalfUpCent(sumLoan / dayCount) : 0,
      averageDailyOffsetBalance: dayCount > 0 ? roundHalfUpCent(sumOffset / dayCount) : 0,
      averageQualifyingOffset: dayCount > 0 ? roundHalfUpCent(sumQualifyingOffset / dayCount) : 0,
      averageNetPrincipal: dayCount > 0 ? roundHalfUpCent(sumNetPrincipal / dayCount) : 0,
      openingLoanBalance: dayCount > 0 ? rows[0].openingLoanBalance : 0,
      closingLoanBalance: dayCount > 0 ? rows[dayCount - 1].closingLoanBalance : 0,
      openingOffsetBalance: dayCount > 0 ? rows[0].openingOffsetBalance : 0,
      closingOffsetBalance: dayCount > 0 ? rows[dayCount - 1].closingOffsetBalance : 0,
    },
  };
}

/**
 * Reconciles computed daily schedule rows against actual bank statement interest.
 * Exposes both unrounded-sum and daily-cent-rounded totals so rounding
 * differences remain transparent.
 */
export function reconcileStatementPeriod({
  scheduleRows = [],
  actualInterestCharged,
  toleranceCents = 2,
  roundingMode = 'half_up_cent',
}) {
  const actual = Number(actualInterestCharged);
  if (!Number.isFinite(actual)) {
    throw new Error('actualInterestCharged must be a finite number.');
  }

  const unroundedSum = (scheduleRows || []).reduce(
    (sum, r) => sum + Number(r.expectedInterest ?? r.expected_interest ?? 0),
    0
  );
  const dailyCentRoundedSum = roundHalfUpCent(
    (scheduleRows || []).reduce((sum, r) => {
      const val =
        r.expectedInterestCentRounded !== undefined
          ? Number(r.expectedInterestCentRounded)
          : roundHalfUpCent(Number(r.expectedInterest ?? r.expected_interest ?? 0));
      return sum + val;
    }, 0)
  );
  const unroundedSumHalfUpCent = roundHalfUpCent(unroundedSum);

  // Use unrounded sum rounded to cents for standard bank accrual ('unrounded_sum' or 'half_up_cent' period total),
  // while exposing dailyCentRoundedSum alongside it for full visibility.
  const expectedInterestTotal =
    roundingMode === 'daily_cent' ? dailyCentRoundedSum : unroundedSumHalfUpCent;

  const actualCents = Math.round(roundHalfUpCent(actual) * 100);
  const expectedCents = Math.round(expectedInterestTotal * 100);
  const varianceCents = actualCents - expectedCents;
  const varianceAmount = varianceCents / 100;
  const variancePct =
    expectedInterestTotal !== 0
      ? round6((varianceAmount / expectedInterestTotal) * 100)
      : varianceAmount === 0
        ? 0
        : 100;

  const tol = Math.max(0, Number(toleranceCents ?? 2));
  const status = Math.abs(varianceCents) <= tol ? 'matched' : 'variance_flagged';

  return {
    actualInterestCharged: roundHalfUpCent(actual),
    expectedInterestTotal,
    expectedInterestUnrounded: unroundedSum,
    expectedInterestUnroundedHalfUpCent: unroundedSumHalfUpCent,
    expectedInterestDailyCentRoundedSum: dailyCentRoundedSum,
    roundingDifference: round6(dailyCentRoundedSum - unroundedSumHalfUpCent),
    varianceCents,
    varianceAmount,
    variancePct,
    toleranceCents: tol,
    status,
  };
}
