/**
 * Entry.Loan Tier 2 & Phase 6 Treasury Remediation Suite
 * (`apps/loans/treasury-remediation-tools.js`).
 *
 * Implements:
 * - §4.1 Automated Covenant Engine & Compliance Certificate Generator
 * - §4.2 Loan-to-Hedge Linkage (Entry.Investments IRS) & Fixed vs. Floating Sensitivity
 * - §4.3 Collateral / PPSR Security Register (Entry.Assets linkage)
 * - §4.4 Foreign-Currency Debt Remeasurement (AASB 121)
 * - §6.1.B Book-to-Tax Borrowing-Cost Workpaper (ITAA 1997 s 25-25) & Intercompany Elimination
 * - §6.2 Refinancing Simulator, Benchmark Rate Curve, Floating-Rate Reset Batch,
 *        Period-End Batch Runner, Critical-Date Alerts & SHA-256 Facility Document Vault
 */

import crypto from 'node:crypto';
import { LedgerError } from '../../src/models/ledger/ledger.js';

export function ensureLoanTier2Schema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS loan_covenant_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      facility_id INTEGER NOT NULL,
      covenant_code TEXT NOT NULL,
      metric_type TEXT NOT NULL CHECK (metric_type IN ('MAX_LEVERAGE', 'MIN_INTEREST_COVERAGE', 'MIN_NET_WORTH')),
      threshold_value REAL NOT NULL,
      test_frequency TEXT NOT NULL DEFAULT 'QUARTERLY',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS loan_covenant_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      facility_id INTEGER NOT NULL,
      rule_id INTEGER NOT NULL,
      as_of_date TEXT NOT NULL,
      actual_value REAL NOT NULL,
      threshold_value REAL NOT NULL,
      headroom REAL NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('COMPLIANT', 'BREACH')),
      certified_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS loan_hedge_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tranche_id INTEGER NOT NULL,
      hedge_instrument_ref TEXT NOT NULL,
      notional_cents INTEGER NOT NULL,
      fixed_swap_rate_bps INTEGER NOT NULL,
      hedge_type TEXT NOT NULL DEFAULT 'CASH_FLOW_IRS',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS loan_collateral_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      facility_id INTEGER NOT NULL,
      asset_ref TEXT NOT NULL,
      asset_description TEXT NOT NULL DEFAULT '',
      ppsr_registration_number TEXT NOT NULL DEFAULT '',
      ppsr_expiry_date TEXT,
      security_type TEXT NOT NULL DEFAULT 'CHATTEL_MORTGAGE',
      valuation_cents INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS loan_benchmark_rates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      benchmark_code TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'AUD',
      tenor_months INTEGER NOT NULL DEFAULT 3,
      effective_date TEXT NOT NULL,
      rate_bps INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(benchmark_code, currency, tenor_months, effective_date)
    );

    CREATE TABLE IF NOT EXISTS loan_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      facility_id INTEGER NOT NULL,
      doc_type TEXT NOT NULL DEFAULT 'FACILITY_DEED',
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'application/pdf',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      sha256_hash TEXT NOT NULL,
      uploaded_by TEXT NOT NULL DEFAULT 'system',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
  `);
}

// ---------- §4.1 Automated Covenant Engine & Compliance Certificate ----------
export function addCovenantRule(db, facilityId, { covenantCode, metricType, thresholdValue, testFrequency = 'QUARTERLY' } = {}) {
  ensureLoanTier2Schema(db);
  const fid = Number(facilityId);
  const metric = String(metricType || '').toUpperCase();
  if (!['MAX_LEVERAGE', 'MIN_INTEREST_COVERAGE', 'MIN_NET_WORTH'].includes(metric)) {
    throw new LedgerError(`Unsupported covenant metricType "${metricType}".`, 400);
  }
  const thresh = Number(thresholdValue);
  if (!Number.isFinite(thresh)) throw new LedgerError('Numeric thresholdValue is required.', 400);
  const now = new Date().toISOString();
  const res = db
    .prepare(
      `INSERT INTO loan_covenant_rules (facility_id, covenant_code, metric_type, threshold_value, test_frequency, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(fid, String(covenantCode || metric), metric, thresh, String(testFrequency || 'QUARTERLY').toUpperCase(), now);

  return {
    id: Number(res.lastInsertRowid),
    facilityId: fid,
    covenantCode: String(covenantCode || metric),
    metricType: metric,
    thresholdValue: thresh,
    testFrequency: String(testFrequency || 'QUARTERLY').toUpperCase(),
  };
}

export function evaluateFacilityCovenants(
  db,
  facilityId,
  { asOfDate = new Date().toISOString().slice(0, 10), metrics = {}, actor = 'system' } = {}
) {
  ensureLoanTier2Schema(db);
  const fid = Number(facilityId);
  const rules = db.prepare('SELECT * FROM loan_covenant_rules WHERE facility_id = ? ORDER BY id ASC').all(fid);
  const cleanDate = String(asOfDate).slice(0, 10);
  const now = new Date().toISOString();

  const netDebt = Number(metrics.netDebtCents || 0);
  const ebitda = Number(metrics.ebitdaCents || 0);
  const intExp = Number(metrics.interestExpenseCents || 0);
  const netWorth = Number(metrics.netWorthCents || 0);

  let anyBreach = false;
  const results = rules.map((r) => {
    let actual = 0;
    let headroom = 0;
    let compliant = true;
    if (r.metric_type === 'MAX_LEVERAGE') {
      actual = ebitda > 0 ? Number((netDebt / ebitda).toFixed(4)) : Infinity;
      headroom = Number((Number(r.threshold_value) - actual).toFixed(4));
      compliant = actual <= Number(r.threshold_value);
    } else if (r.metric_type === 'MIN_INTEREST_COVERAGE') {
      actual = intExp > 0 ? Number((ebitda / intExp).toFixed(4)) : Infinity;
      headroom = Number((actual - Number(r.threshold_value)).toFixed(4));
      compliant = actual >= Number(r.threshold_value);
    } else {
      actual = netWorth;
      headroom = actual - Number(r.threshold_value);
      compliant = actual >= Number(r.threshold_value);
    }
    const status = compliant ? 'COMPLIANT' : 'BREACH';
    if (!compliant) anyBreach = true;

    db.prepare(
      `INSERT INTO loan_covenant_checks
        (facility_id, rule_id, as_of_date, actual_value, threshold_value, headroom, status, certified_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(fid, r.id, cleanDate, Number.isFinite(actual) ? actual : 9999, Number(r.threshold_value), Number.isFinite(headroom) ? headroom : -9999, status, String(actor), now);

    return {
      ruleId: Number(r.id),
      covenantCode: r.covenant_code,
      metricType: r.metric_type,
      thresholdValue: Number(r.threshold_value),
      actualValue: actual,
      headroom,
      status,
    };
  });

  // Update master facility covenant breach flag
  try {
    db.prepare('UPDATE loan_master_facilities SET covenant_breach_active = ? WHERE id = ?').run(anyBreach ? 1 : 0, fid);
  } catch {
    // ignore if facility table absent
  }

  return {
    facilityId: fid,
    asOfDate: cleanDate,
    overallStatus: anyBreach ? 'BREACH' : 'COMPLIANT',
    triggersAasb101ReclassificationToCurrent: anyBreach,
    certifiedBy: String(actor),
    certifiedAt: now,
    covenants: results,
  };
}

// ---------- §4.2 Loan-to-Hedge Linkage & Fixed vs. Floating Sensitivity ----------
export function linkTrancheToHedge(
  db,
  trancheId,
  { hedgeInstrumentRef, notionalCents, fixedSwapRateBps, hedgeType = 'CASH_FLOW_IRS' } = {}
) {
  ensureLoanTier2Schema(db);
  const tid = Number(trancheId);
  const notional = Math.round(Number(notionalCents || 0));
  const swapBps = Math.round(Number(fixedSwapRateBps || 0));
  if (!hedgeInstrumentRef || notional <= 0) {
    throw new LedgerError('hedgeInstrumentRef and positive notionalCents are required.', 400);
  }
  const now = new Date().toISOString();
  const res = db
    .prepare(
      `INSERT INTO loan_hedge_links (tranche_id, hedge_instrument_ref, notional_cents, fixed_swap_rate_bps, hedge_type, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(tid, String(hedgeInstrumentRef), notional, swapBps, String(hedgeType || 'CASH_FLOW_IRS').toUpperCase(), now);

  return {
    id: Number(res.lastInsertRowid),
    trancheId: tid,
    hedgeInstrumentRef: String(hedgeInstrumentRef),
    notionalCents: notional,
    fixedSwapRateBps: swapBps,
    hedgeType: String(hedgeType || 'CASH_FLOW_IRS').toUpperCase(),
  };
}

export function getFixedVsFloatingExposure(db) {
  ensureLoanTier2Schema(db);
  const tranches = db
    .prepare("SELECT * FROM loan_tranches WHERE status = 'ACTIVE' AND outstanding_principal_cents > 0")
    .all();
  const hedges = db.prepare('SELECT * FROM loan_hedge_links').all();
  const hedgesByTranche = new Map();
  for (const h of hedges) {
    const arr = hedgesByTranche.get(Number(h.tranche_id)) || [];
    arr.push(h);
    hedgesByTranche.set(Number(h.tranche_id), arr);
  }

  let fixedDebtCents = 0;
  let floatingHedgedCents = 0;
  let floatingUnhedgedCents = 0;
  const trancheDetails = [];

  for (const t of tranches) {
    const prin = Number(t.outstanding_principal_cents || 0);
    const tHedges = hedgesByTranche.get(Number(t.id)) || [];
    const hedged = Math.min(prin, tHedges.reduce((s, h) => s + Number(h.notional_cents || 0), 0));
    const unhedged = prin - hedged;
    floatingHedgedCents += hedged;
    floatingUnhedgedCents += unhedged;
    const weightedSwapBps =
      hedged > 0
        ? Math.round(tHedges.reduce((s, h) => s + Number(h.fixed_swap_rate_bps) * Number(h.notional_cents), 0) / hedged)
        : 0;
    const allInHedgedRateBps = hedged > 0 ? weightedSwapBps : null;
    trancheDetails.push({
      trancheId: Number(t.id),
      trancheCode: t.tranche_code,
      principalCents: prin,
      rateType: hedged >= prin ? 'HEDGED_FIXED' : 'FLOATING',
      hedgedCents: hedged,
      unhedgedFloatingCents: unhedged,
      annualRateBps: Number(t.annual_rate_bps || 0),
      allInHedgedRateBps,
    });
  }

  const totalDebtCents = fixedDebtCents + floatingHedgedCents + floatingUnhedgedCents;
  const shock50BpsAnnualCents = Math.round((floatingUnhedgedCents * 50) / 10_000);
  const shock100BpsAnnualCents = Math.round((floatingUnhedgedCents * 100) / 10_000);

  return {
    totalDebtCents,
    fixedDebtCents,
    floatingHedgedCents,
    floatingUnhedgedCents,
    hedgedOrFixedPct: totalDebtCents > 0 ? Number((((fixedDebtCents + floatingHedgedCents) / totalDebtCents) * 100).toFixed(2)) : 0,
    sensitivity: {
      plus50BpsAnnualInterestCents: shock50BpsAnnualCents,
      plus100BpsAnnualInterestCents: shock100BpsAnnualCents,
    },
    tranches: trancheDetails,
  };
}

// ---------- §4.3 Collateral / PPSR Security Register ----------
export function registerCollateralLink(
  db,
  facilityId,
  { assetRef, assetDescription = '', ppsrRegistrationNumber = '', ppsrExpiryDate = null, securityType = 'CHATTEL_MORTGAGE', valuationCents = 0 } = {}
) {
  ensureLoanTier2Schema(db);
  const fid = Number(facilityId);
  if (!assetRef) throw new LedgerError('assetRef is required.', 400);
  const now = new Date().toISOString();
  const res = db
    .prepare(
      `INSERT INTO loan_collateral_links
        (facility_id, asset_ref, asset_description, ppsr_registration_number, ppsr_expiry_date, security_type, valuation_cents, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      fid,
      String(assetRef),
      String(assetDescription),
      String(ppsrRegistrationNumber),
      ppsrExpiryDate ? String(ppsrExpiryDate).slice(0, 10) : null,
      String(securityType || 'CHATTEL_MORTGAGE').toUpperCase(),
      Math.round(Number(valuationCents || 0)),
      now
    );

  return {
    id: Number(res.lastInsertRowid),
    facilityId: fid,
    assetRef: String(assetRef),
    assetDescription: String(assetDescription),
    ppsrRegistrationNumber: String(ppsrRegistrationNumber),
    ppsrExpiryDate: ppsrExpiryDate ? String(ppsrExpiryDate).slice(0, 10) : null,
    securityType: String(securityType || 'CHATTEL_MORTGAGE').toUpperCase(),
    valuationCents: Math.round(Number(valuationCents || 0)),
  };
}

export function listCollateralLinks(db, facilityId) {
  ensureLoanTier2Schema(db);
  return db
    .prepare('SELECT * FROM loan_collateral_links WHERE facility_id = ? ORDER BY id DESC')
    .all(Number(facilityId))
    .map((r) => ({
      id: Number(r.id),
      facilityId: Number(r.facility_id),
      assetRef: r.asset_ref,
      assetDescription: r.asset_description,
      ppsrRegistrationNumber: r.ppsr_registration_number,
      ppsrExpiryDate: r.ppsr_expiry_date,
      securityType: r.security_type,
      valuationCents: Number(r.valuation_cents),
    }));
}

// ---------- §4.4 Foreign-Currency Debt Remeasurement (AASB 121) ----------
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
  // Liability increases when foreign currency strengthens -> unrealized FX loss (negative)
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

// ---------- §6.1.B Book-to-Tax Borrowing-Cost Workpaper (ITAA 1997 s 25-25) & Intercompany ----------
export function computeBorrowingCostTaxWorkpaper(db, { periodMonths = 12, taxRate = 0.30 } = {}) {
  const tranches = db.prepare('SELECT * FROM loan_tranches WHERE establishment_fee_cents > 0').all();
  const months = Math.max(1, Number(periodMonths || 12));
  const rate = Number(taxRate);

  let totalAccountingFeeAmortCents = 0;
  let totalTaxSection2525DeductionCents = 0;

  const items = tranches.map((t) => {
    const upfront = Number(t.establishment_fee_cents || 0);
    const termMonths = Math.max(1, Number(t.term_months || 60));
    // Accounting EIR fee amortization over actual loan term vs. ITAA 1997 s 25-25 5-year (60-month) statutory spread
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

// ---------- §6.2 Operational Tooling ----------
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

  // Build revised monthly interest + maturity principal cash flows
  const monthlyInt = Math.round((prin * newR) / 12);
  const newCashFlowsCents = [];
  for (let m = 1; m <= rem; m += 1) {
    newCashFlowsCents.push(m === rem ? monthlyInt + prin : monthlyInt);
  }

  // AASB 9.3.3.2 10% modification test: PV of revised cash flows + fees discounted at original EIR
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

export function upsertBenchmarkRate(
  db,
  { benchmarkCode = 'BBSW', currency = 'AUD', tenorMonths = 3, effectiveDate, rateBps } = {}
) {
  ensureLoanTier2Schema(db);
  const code = String(benchmarkCode || 'BBSW').toUpperCase();
  const cur = String(currency || 'AUD').toUpperCase();
  const tenor = Number(tenorMonths || 3);
  const eff = String(effectiveDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const bps = Math.round(Number(rateBps));
  if (!Number.isFinite(bps)) throw new LedgerError('Numeric rateBps is required.', 400);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO loan_benchmark_rates (benchmark_code, currency, tenor_months, effective_date, rate_bps, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(benchmark_code, currency, tenor_months, effective_date)
     DO UPDATE SET rate_bps = excluded.rate_bps`
  ).run(code, cur, tenor, eff, bps, now);
  return { benchmarkCode: code, currency: cur, tenorMonths: tenor, effectiveDate: eff, rateBps: bps };
}

export function lookupBenchmarkRate(db, { benchmarkCode = 'BBSW', currency = 'AUD', tenorMonths = 3, asOfDate = new Date().toISOString().slice(0, 10) } = {}) {
  ensureLoanTier2Schema(db);
  return db
    .prepare(
      `SELECT * FROM loan_benchmark_rates
       WHERE benchmark_code = ? AND currency = ? AND tenor_months = ? AND effective_date <= ?
       ORDER BY effective_date DESC LIMIT 1`
    )
    .get(String(benchmarkCode).toUpperCase(), String(currency).toUpperCase(), Number(tenorMonths || 3), String(asOfDate).slice(0, 10)) || null;
}

export function runFloatingRateResetBatch(db, { benchmarkCode = 'BBSW', currency = 'AUD', tenorMonths = 3, marginBps = 180, resetDate = new Date().toISOString().slice(0, 10), dryRun = true } = {}) {
  ensureLoanTier2Schema(db);
  const cleanDate = String(resetDate).slice(0, 10);
  const rateRow = lookupBenchmarkRate(db, { benchmarkCode, currency, tenorMonths, asOfDate: cleanDate });
  if (!rateRow) {
    throw new LedgerError(`No benchmark rate published for ${benchmarkCode} ${currency} ${tenorMonths}m on or before ${cleanDate}.`, 404);
  }
  const tranches = db
    .prepare("SELECT * FROM loan_tranches WHERE status = 'ACTIVE' AND outstanding_principal_cents > 0")
    .all();

  const updated = tranches.map((t) => {
    const newAllInBps = Number(rateRow.rate_bps) + Number(marginBps || 0);
    const nextMonthlyInterestCents = Math.round((Number(t.outstanding_principal_cents || 0) * newAllInBps) / (10_000 * 12));
    if (!dryRun) {
      db.prepare('UPDATE loan_tranches SET annual_rate_bps = ? WHERE id = ?').run(newAllInBps, t.id);
    }
    return {
      trancheId: Number(t.id),
      trancheCode: t.tranche_code,
      previousAnnualRateBps: Number(t.annual_rate_bps || 0),
      newBaseRateBps: Number(rateRow.rate_bps),
      marginBps: Number(marginBps || 0),
      newAllInRateBps: newAllInBps,
      nextMonthlyInterestCents,
    };
  });

  return {
    benchmarkCode: rateRow.benchmark_code,
    resetDate: cleanDate,
    publishedRateBps: Number(rateRow.rate_bps),
    dryRun: Boolean(dryRun),
    trancheCount: updated.length,
    tranches: updated,
  };
}

export function runLoanPeriodEndBatch(db, corpService, { asOfDate = new Date().toISOString().slice(0, 10), dryRun = true, actor = { userId: 'system' } } = {}) {
  const cleanDate = String(asOfDate).slice(0, 10);
  const tranches = db
    .prepare("SELECT * FROM loan_tranches WHERE status = 'ACTIVE' AND outstanding_principal_cents > 0")
    .all();

  let totalMonthlyInterestCents = 0;
  for (const t of tranches) {
    const allInBps = Number(t.annual_rate_bps || 0);
    totalMonthlyInterestCents += Math.round((Number(t.outstanding_principal_cents) * allInBps) / (10_000 * 12));
  }

  const reclassification = dryRun ? null : corpService.reclassifyLoanLiabilities({ asOfDate: cleanDate }, actor);
  return {
    asOfDate: cleanDate,
    dryRun: Boolean(dryRun),
    activeTrancheCount: tranches.length,
    totalMonthlyInterestCents,
    reclassification,
  };
}

export function getLoanCriticalDateAlerts(db, { asOfDate = new Date().toISOString().slice(0, 10), horizonMonths = 12 } = {}) {
  ensureLoanTier2Schema(db);
  const start = new Date(`${String(asOfDate).slice(0, 10)}T00:00:00Z`);
  const cutoff = new Date(start);
  cutoff.setUTCMonth(cutoff.getUTCMonth() + Number(horizonMonths || 12));
  const cutoffIso = cutoff.toISOString().slice(0, 10);
  const startIso = start.toISOString().slice(0, 10);

  const expiringFacilities = db
    .prepare('SELECT id, facility_code, name, expiry_date FROM loan_master_facilities WHERE expiry_date BETWEEN ? AND ? ORDER BY expiry_date ASC')
    .all(startIso, cutoffIso);
  const expiringPpsr = db
    .prepare('SELECT id, facility_id, asset_ref, ppsr_registration_number, ppsr_expiry_date FROM loan_collateral_links WHERE ppsr_expiry_date IS NOT NULL AND ppsr_expiry_date BETWEEN ? AND ? ORDER BY ppsr_expiry_date ASC')
    .all(startIso, cutoffIso);

  return {
    asOfDate: startIso,
    horizonMonths: Number(horizonMonths || 12),
    expiringFacilities,
    expiringPpsr,
  };
}

export function attachLoanDocument(
  db,
  facilityId,
  { docType = 'FACILITY_DEED', filename, mimeType = 'application/pdf', contentBase64 = '', sha256Hash = null, sizeBytes = 0, uploadedBy = 'system', notes = '' } = {}
) {
  ensureLoanTier2Schema(db);
  const fid = Number(facilityId);
  const cleanName = String(filename || '').trim();
  if (!cleanName) throw new LedgerError('filename is required.', 400);
  const buf = Buffer.from(String(contentBase64 || cleanName), 'utf8');
  const digest = sha256Hash ? String(sha256Hash).trim() : crypto.createHash('sha256').update(buf).digest('hex');
  const now = new Date().toISOString();
  const res = db
    .prepare(
      `INSERT INTO loan_documents (facility_id, doc_type, filename, mime_type, size_bytes, sha256_hash, uploaded_by, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(fid, String(docType).toUpperCase(), cleanName, String(mimeType), Number(sizeBytes || buf.length), digest, String(uploadedBy), String(notes), now);

  return {
    id: Number(res.lastInsertRowid),
    facilityId: fid,
    docType: String(docType).toUpperCase(),
    filename: cleanName,
    sha256Hash: digest,
    uploadedBy: String(uploadedBy),
    createdAt: now,
  };
}

export function listLoanDocuments(db, facilityId) {
  ensureLoanTier2Schema(db);
  return db
    .prepare('SELECT * FROM loan_documents WHERE facility_id = ? ORDER BY id DESC')
    .all(Number(facilityId))
    .map((r) => ({
      id: Number(r.id),
      facilityId: Number(r.facility_id),
      docType: r.doc_type,
      filename: r.filename,
      sha256Hash: r.sha256_hash,
      uploadedBy: r.uploaded_by,
      createdAt: r.created_at,
    }));
}
