/**
 * Loan Benchmark Rate Curves, Floating-Rate Reset Batch, Period-End Batch,
 * and Critical-Date Alerts (#922).
 *
 * Owns `loan_benchmark_rates`.
 */

import { HttpError } from '../../packages/shared-runtime/index.js';

import { ensureLoanHedgeCollateralSchema } from './hedge-and-collateral.js';

export function ensureLoanBenchmarkSchema(db) {
  db.exec(`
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
  `);
}

export function upsertBenchmarkRate(
  db,
  { benchmarkCode = 'BBSW', currency = 'AUD', tenorMonths = 3, effectiveDate, rateBps } = {}
) {
  ensureLoanBenchmarkSchema(db);
  const code = String(benchmarkCode || 'BBSW').toUpperCase();
  const cur = String(currency || 'AUD').toUpperCase();
  const tenor = Number(tenorMonths || 3);
  const eff = String(effectiveDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const bps = Math.round(Number(rateBps));
  if (!Number.isFinite(bps)) throw new HttpError('Numeric rateBps is required.', 400);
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
  ensureLoanBenchmarkSchema(db);
  return db
    .prepare(
      `SELECT * FROM loan_benchmark_rates
       WHERE benchmark_code = ? AND currency = ? AND tenor_months = ? AND effective_date <= ?
       ORDER BY effective_date DESC LIMIT 1`
    )
    .get(String(benchmarkCode).toUpperCase(), String(currency).toUpperCase(), Number(tenorMonths || 3), String(asOfDate).slice(0, 10)) || null;
}

export function runFloatingRateResetBatch(db, { benchmarkCode = 'BBSW', currency = 'AUD', tenorMonths = 3, marginBps = 180, resetDate = new Date().toISOString().slice(0, 10), dryRun = true } = {}) {
  ensureLoanBenchmarkSchema(db);
  const cleanDate = String(resetDate).slice(0, 10);
  const rateRow = lookupBenchmarkRate(db, { benchmarkCode, currency, tenorMonths, asOfDate: cleanDate });
  if (!rateRow) {
    throw new HttpError(`No benchmark rate published for ${benchmarkCode} ${currency} ${tenorMonths}m on or before ${cleanDate}.`, 404);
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
  ensureLoanHedgeCollateralSchema(db);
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
