/**
 * Loan Hedge Linkage, Fixed-vs-Floating Exposure, and Collateral / PPSR Register (#922).
 *
 * Owns `loan_hedge_links` and `loan_collateral_links`.
 */

import { LedgerError } from '../../src/models/ledger/ledger.js';

export function ensureLoanHedgeCollateralSchema(db) {
  db.exec(`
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
  `);
}

export function linkTrancheToHedge(
  db,
  trancheId,
  { hedgeInstrumentRef, notionalCents, fixedSwapRateBps, hedgeType = 'CASH_FLOW_IRS' } = {}
) {
  ensureLoanHedgeCollateralSchema(db);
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
  ensureLoanHedgeCollateralSchema(db);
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

export function registerCollateralLink(
  db,
  facilityId,
  { assetRef, assetDescription = '', ppsrRegistrationNumber = '', ppsrExpiryDate = null, securityType = 'CHATTEL_MORTGAGE', valuationCents = 0 } = {}
) {
  ensureLoanHedgeCollateralSchema(db);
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
  ensureLoanHedgeCollateralSchema(db);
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
