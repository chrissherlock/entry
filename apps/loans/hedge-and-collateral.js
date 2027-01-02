/**
 * Loan Hedge Linkage, Fixed-vs-Floating Exposure, and Collateral / PPSR Register (#922).
 *
 * Owns `loan_hedge_links` and `loan_collateral_links`.
 */

import { HttpError, withTransaction, utcNowIso } from '../../packages/shared-runtime/index.js';

export const HEDGE_INSTRUMENT_TYPES = Object.freeze([
  'INTEREST_RATE_SWAP', 'CROSS_CURRENCY_SWAP', 'INTEREST_RATE_CAP', 'INTEREST_RATE_FLOOR', 'OTHER_HEDGE',
]);

export function ensureLoanHedgeCollateralSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS loan_hedge_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tranche_id INTEGER NOT NULL,
      hedge_instrument_ref TEXT NOT NULL,
      investments_instrument_id INTEGER,
      instrument_version INTEGER,
      instrument_snapshot_json TEXT NOT NULL DEFAULT '{}',
      instrument_retrieved_at TEXT,
      instrument_lifecycle_status TEXT NOT NULL DEFAULT 'UNVALIDATED',
      instrument_effective_from TEXT,
      instrument_effective_to TEXT,
      link_status TEXT NOT NULL DEFAULT 'ACTIVE',
      unlinked_at TEXT,
      replacement_hedge_id INTEGER,
      notional_cents INTEGER NOT NULL,
      fixed_swap_rate_bps INTEGER NOT NULL,
      hedge_type TEXT NOT NULL DEFAULT 'CASH_FLOW_IRS',
      created_by TEXT NOT NULL DEFAULT '',
      correlation_id TEXT NOT NULL DEFAULT '',
      operation_key TEXT NOT NULL DEFAULT '',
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
  const columns = new Set(db.prepare('PRAGMA table_info(loan_hedge_links)').all().map((column) => column.name));
  for (const [name, ddl] of [
    ['investments_instrument_id', 'INTEGER'],
    ['instrument_version', 'INTEGER'],
    ['instrument_snapshot_json', "TEXT NOT NULL DEFAULT '{}'"],
    ['instrument_retrieved_at', 'TEXT'],
    ['instrument_lifecycle_status', "TEXT NOT NULL DEFAULT 'UNVALIDATED'"],
    ['instrument_effective_from', 'TEXT'],
    ['instrument_effective_to', 'TEXT'],
    ['link_status', "TEXT NOT NULL DEFAULT 'ACTIVE'"],
    ['unlinked_at', 'TEXT'],
    ['replacement_hedge_id', 'INTEGER'],
    ['created_by', "TEXT NOT NULL DEFAULT ''"],
    ['correlation_id', "TEXT NOT NULL DEFAULT ''"],
    ['operation_key', "TEXT NOT NULL DEFAULT ''"],
  ]) {
    if (!columns.has(name)) db.exec(`ALTER TABLE loan_hedge_links ADD COLUMN ${name} ${ddl}`);
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_loan_hedge_operation_key ON loan_hedge_links(operation_key) WHERE operation_key <> ''");
}

function mapHedgeRow(row) {
  if (!row) return null;
  let snapshot = null;
  try { snapshot = row.instrument_snapshot_json ? JSON.parse(row.instrument_snapshot_json) : null; } catch { snapshot = null; }
  return {
    id: Number(row.id),
    trancheId: Number(row.tranche_id),
    hedgeInstrumentRef: row.hedge_instrument_ref,
    investmentsInstrumentId: row.investments_instrument_id == null ? null : Number(row.investments_instrument_id),
    instrumentVersion: row.instrument_version == null ? null : Number(row.instrument_version),
    instrumentSnapshot: snapshot,
    instrumentRetrievedAt: row.instrument_retrieved_at || null,
    instrumentLifecycleStatus: row.instrument_lifecycle_status || 'UNVALIDATED',
    instrumentEffectiveFrom: row.instrument_effective_from || null,
    instrumentEffectiveTo: row.instrument_effective_to || null,
    linkStatus: row.link_status || 'ACTIVE',
    unlinkedAt: row.unlinked_at || null,
    replacementHedgeId: row.replacement_hedge_id == null ? null : Number(row.replacement_hedge_id),
    notionalCents: Number(row.notional_cents),
    fixedSwapRateBps: Number(row.fixed_swap_rate_bps),
    hedgeType: row.hedge_type,
    createdBy: row.created_by || null,
    correlationId: row.correlation_id || null,
    operationKey: row.operation_key || null,
    createdAt: row.created_at,
  };
}

export function validateHedgeInstrumentSnapshot(snapshot, { expectedId = null, bookId = null, asOfDate = null } = {}) {
  if (!snapshot || typeof snapshot !== 'object') {
    throw new HttpError('A validated Investments instrument snapshot is required.', 422, 'INVESTMENTS_INSTRUMENT_SNAPSHOT_REQUIRED');
  }
  const id = Number(snapshot.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new HttpError('Investments instrument identity is invalid.', 422, 'INVESTMENTS_INSTRUMENT_ID_INVALID');
  }
  if (expectedId !== null && id !== Number(expectedId)) {
    throw new HttpError('Investments instrument response identity does not match the requested instrument.', 409, 'INVESTMENTS_INSTRUMENT_ID_MISMATCH');
  }
  const cleanBook = String(snapshot.bookId || '').trim();
  if (!cleanBook) throw new HttpError('Investments instrument book/entity scope is missing.', 422, 'INVESTMENTS_INSTRUMENT_SCOPE_MISSING');
  if (bookId && cleanBook.toLowerCase() !== String(bookId).trim().toLowerCase()) {
    throw new HttpError('Investments instrument belongs to a different book or entity.', 403, 'INVESTMENTS_INSTRUMENT_SCOPE_FORBIDDEN');
  }
  const type = String(snapshot.instrumentType || '').trim().toUpperCase();
  if (!HEDGE_INSTRUMENT_TYPES.includes(type)) {
    throw new HttpError(`Investments instrument type "${type || 'UNKNOWN'}" is not eligible for a Loan hedge link.`, 422, 'INVESTMENTS_INSTRUMENT_TYPE_INELIGIBLE');
  }
  const status = String(snapshot.lifecycleStatus || '').trim().toUpperCase();
  if (status !== 'ACTIVE') {
    throw new HttpError(`Investments instrument lifecycle status "${status || 'UNKNOWN'}" cannot back an active Loan hedge link.`, 409, 'INVESTMENTS_INSTRUMENT_NOT_ACTIVE');
  }
  const version = Number(snapshot.version);
  if (!Number.isSafeInteger(version) || version <= 0) {
    throw new HttpError('Investments instrument version is invalid.', 422, 'INVESTMENTS_INSTRUMENT_VERSION_INVALID');
  }
  const effective = String(asOfDate || utcNowIso()).slice(0, 10);
  const from = snapshot.effectiveFrom ? String(snapshot.effectiveFrom).slice(0, 10) : null;
  const to = snapshot.effectiveTo ? String(snapshot.effectiveTo).slice(0, 10) : null;
  if ((from && effective < from) || (to && effective > to)) {
    throw new HttpError('Investments instrument is not effective for the requested hedge date.', 422, 'INVESTMENTS_INSTRUMENT_NOT_EFFECTIVE');
  }
  return { ...snapshot, id, bookId: cleanBook, instrumentType: type, lifecycleStatus: status, version, effectiveFrom: from, effectiveTo: to };
}

export function linkTrancheToHedge(
  db,
  trancheId,
  {
    hedgeInstrumentRef,
    investmentsInstrumentId,
    instrumentSnapshot,
    notionalCents,
    fixedSwapRateBps,
    hedgeType = 'CASH_FLOW_IRS',
    effectiveDate = null,
    replacesHedgeId = null,
    actor = null,
    correlationId = null,
    operationKey = null,
    bookId = null,
  } = {}
) {
  ensureLoanHedgeCollateralSchema(db);
  const tid = Number(trancheId);
  const tranche = db.prepare('SELECT * FROM loan_tranches WHERE id = ?').get(tid);
  if (!tranche) throw new HttpError(`Loan tranche #${tid} not found.`, 404, 'LOAN_TRANCHE_NOT_FOUND');
  if (String(tranche.status).toUpperCase() !== 'ACTIVE') {
    throw new HttpError('Only an active Loan tranche can receive a hedge link.', 409, 'LOAN_TRANCHE_NOT_ACTIVE');
  }
  const snapshot = validateHedgeInstrumentSnapshot(instrumentSnapshot, {
    expectedId: investmentsInstrumentId,
    bookId,
    asOfDate: effectiveDate,
  });
  const notional = Math.round(Number(notionalCents || 0));
  const swapBps = Math.round(Number(fixedSwapRateBps || 0));
  if (notional <= 0) throw new HttpError('Positive notionalCents is required.', 400, 'HEDGE_NOTIONAL_REQUIRED');
  const now = utcNowIso();
  const ref = String(hedgeInstrumentRef || snapshot.ticker || `INV-${snapshot.id}`).trim();
  const opKey = String(operationKey || '').trim();
  return withTransaction(db, () => {
    if (opKey) {
      const existing = db.prepare('SELECT * FROM loan_hedge_links WHERE operation_key = ?').get(opKey);
      if (existing) {
        const same = Number(existing.tranche_id) === tid
          && Number(existing.investments_instrument_id) === snapshot.id
          && Number(existing.instrument_version) === snapshot.version
          && Number(existing.notional_cents) === notional
          && Number(existing.fixed_swap_rate_bps) === swapBps
          && String(existing.hedge_type) === String(hedgeType || 'CASH_FLOW_IRS').toUpperCase();
        if (!same) throw new HttpError('Hedge-link idempotency key was reused with different facts.', 409, 'HEDGE_LINK_IDEMPOTENCY_CONFLICT');
        return { ...mapHedgeRow(existing), idempotentReplay: true };
      }
    }
    const old = replacesHedgeId ? db.prepare('SELECT * FROM loan_hedge_links WHERE id = ?').get(Number(replacesHedgeId)) : null;
    if (replacesHedgeId && (!old || Number(old.tranche_id) !== tid || old.link_status !== 'ACTIVE')) {
      throw new HttpError('Replacement target must be an active hedge link on the same Loan tranche.', 409, 'HEDGE_REPLACEMENT_TARGET_INVALID');
    }
    const info = db.prepare(`
      INSERT INTO loan_hedge_links (
        tranche_id, hedge_instrument_ref, investments_instrument_id, instrument_version,
        instrument_snapshot_json, instrument_retrieved_at, instrument_lifecycle_status,
        instrument_effective_from, instrument_effective_to, link_status, notional_cents,
        fixed_swap_rate_bps, hedge_type, created_by, correlation_id, operation_key, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?, ?, ?)
    `).run(
      tid,
      ref,
      snapshot.id,
      snapshot.version,
      JSON.stringify(snapshot),
      now,
      snapshot.lifecycleStatus,
      snapshot.effectiveFrom,
      snapshot.effectiveTo,
      notional,
      swapBps,
      String(hedgeType || 'CASH_FLOW_IRS').toUpperCase(),
      String(actor || '').slice(0, 120),
      String(correlationId || '').slice(0, 120),
      opKey,
      now
    );
    const newId = Number(info.lastInsertRowid);
    if (old) {
      db.prepare("UPDATE loan_hedge_links SET link_status = 'REPLACED', replacement_hedge_id = ?, unlinked_at = ? WHERE id = ?")
        .run(newId, now, Number(old.id));
    }
    return mapHedgeRow(db.prepare('SELECT * FROM loan_hedge_links WHERE id = ?').get(newId));
  });
}

export function listHedgeLinks(db, trancheId = null) {
  ensureLoanHedgeCollateralSchema(db);
  const rows = trancheId == null
    ? db.prepare('SELECT * FROM loan_hedge_links ORDER BY id ASC').all()
    : db.prepare('SELECT * FROM loan_hedge_links WHERE tranche_id = ? ORDER BY id ASC').all(Number(trancheId));
  return rows.map(mapHedgeRow);
}

export function unlinkHedgeLink(db, hedgeId, { actor = null } = {}) {
  ensureLoanHedgeCollateralSchema(db);
  const row = db.prepare('SELECT * FROM loan_hedge_links WHERE id = ?').get(Number(hedgeId));
  if (!row) throw new HttpError(`Loan hedge link #${hedgeId} not found.`, 404, 'HEDGE_LINK_NOT_FOUND');
  if (row.link_status === 'UNLINKED' || row.link_status === 'REPLACED') return mapHedgeRow(row);
  db.prepare("UPDATE loan_hedge_links SET link_status = 'UNLINKED', unlinked_at = ? WHERE id = ?")
    .run(utcNowIso(), Number(hedgeId));
  return mapHedgeRow(db.prepare('SELECT * FROM loan_hedge_links WHERE id = ?').get(Number(hedgeId)));
}

export function refreshHedgeInstrumentLink(db, hedgeId, instrumentSnapshot, { asOfDate = null } = {}) {
  ensureLoanHedgeCollateralSchema(db);
  const row = db.prepare('SELECT * FROM loan_hedge_links WHERE id = ?').get(Number(hedgeId));
  if (!row) throw new HttpError(`Loan hedge link #${hedgeId} not found.`, 404, 'HEDGE_LINK_NOT_FOUND');
  if (row.link_status !== 'ACTIVE') throw new HttpError('Only an active hedge link can be refreshed.', 409, 'HEDGE_LINK_NOT_ACTIVE');
  const snapshot = validateHedgeInstrumentSnapshot(instrumentSnapshot, {
    expectedId: row.investments_instrument_id,
    asOfDate,
  });
  const now = utcNowIso();
  db.prepare(`
    UPDATE loan_hedge_links
    SET instrument_version = ?, instrument_snapshot_json = ?, instrument_retrieved_at = ?,
        instrument_lifecycle_status = ?, instrument_effective_from = ?, instrument_effective_to = ?
    WHERE id = ?
  `).run(snapshot.version, JSON.stringify(snapshot), now, snapshot.lifecycleStatus, snapshot.effectiveFrom, snapshot.effectiveTo, Number(hedgeId));
  return mapHedgeRow(db.prepare('SELECT * FROM loan_hedge_links WHERE id = ?').get(Number(hedgeId)));
}

function linkIsEffective(row, asOfDate) {
  if ((row.link_status || 'ACTIVE') !== 'ACTIVE') return false;
  if ((row.instrument_lifecycle_status || '') !== 'ACTIVE') return false;
  const from = row.instrument_effective_from ? String(row.instrument_effective_from).slice(0, 10) : null;
  const to = row.instrument_effective_to ? String(row.instrument_effective_to).slice(0, 10) : null;
  if (from && asOfDate < from) return false;
  if (to && asOfDate > to) return false;
  return true;
}

export function getFixedVsFloatingExposure(db, { asOfDate = utcNowIso().slice(0, 10) } = {}) {
  ensureLoanHedgeCollateralSchema(db);
  const tranches = db
    .prepare("SELECT * FROM loan_tranches WHERE status = 'ACTIVE' AND outstanding_principal_cents > 0")
    .all();
  const hedges = db.prepare('SELECT * FROM loan_hedge_links').all().filter((row) => linkIsEffective(row, String(asOfDate).slice(0, 10)));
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
    const weightedSwapBps = hedged > 0
      ? Math.round(tHedges.reduce((s, h) => s + Number(h.fixed_swap_rate_bps) * Number(h.notional_cents), 0) / hedged)
      : 0;
    const allInHedgedRateBps = hedged > 0 ? weightedSwapBps : null;
    trancheDetails.push({
      trancheId: Number(t.id), trancheCode: t.tranche_code, principalCents: prin,
      rateType: hedged >= prin ? 'HEDGED_FIXED' : 'FLOATING',
      hedgedCents: hedged, unhedgedFloatingCents: unhedged,
      annualRateBps: Number(t.annual_rate_bps || 0), allInHedgedRateBps,
    });
  }
  const totalDebtCents = fixedDebtCents + floatingHedgedCents + floatingUnhedgedCents;
  const shock50BpsAnnualCents = Math.round((floatingUnhedgedCents * 50) / 10_000);
  const shock100BpsAnnualCents = Math.round((floatingUnhedgedCents * 100) / 10_000);
  return {
    totalDebtCents, fixedDebtCents, floatingHedgedCents, floatingUnhedgedCents,
    hedgedOrFixedPct: totalDebtCents > 0 ? Number((((fixedDebtCents + floatingHedgedCents) / totalDebtCents) * 100).toFixed(2)) : 0,
    sensitivity: { plus50BpsAnnualInterestCents: shock50BpsAnnualCents, plus100BpsAnnualInterestCents: shock100BpsAnnualCents },
    tranches: trancheDetails,
  };
}

export function reconcileHedgeInstrumentLinks(db, { asOfDate = utcNowIso().slice(0, 10), currentInstruments = new Map() } = {}) {
  ensureLoanHedgeCollateralSchema(db);
  const date = String(asOfDate).slice(0, 10);
  const rows = db.prepare('SELECT * FROM loan_hedge_links ORDER BY id ASC').all();
  const results = [];
  for (const row of rows) {
    const link = mapHedgeRow(row);
    let outcome = 'OK';
    if (link.linkStatus === 'UNLINKED') outcome = 'UNLINKED';
    else if (link.linkStatus === 'REPLACED') outcome = 'REPLACED';
    else if (!link.investmentsInstrumentId || !link.instrumentSnapshot) outcome = 'UNVALIDATED';
    else if (link.instrumentLifecycleStatus !== 'ACTIVE') outcome = 'INSTRUMENT_NOT_ACTIVE';
    else if (!linkIsEffective(row, date)) outcome = 'EFFECTIVE_DATE_STALE';
    else {
      const current = currentInstruments.get(link.investmentsInstrumentId);
      if (current === undefined) outcome = 'CURRENT_INSTRUMENT_UNCHECKED';
      else if (current === null) outcome = 'INSTRUMENT_MISSING';
      else if (String(current.lifecycleStatus || '').toUpperCase() !== 'ACTIVE') outcome = 'INSTRUMENT_NOT_ACTIVE';
      else if (String(current.bookId || '') !== String(link.instrumentSnapshot.bookId || '')) outcome = 'SCOPE_MISMATCH';
      else if (Number(current.version) !== Number(link.instrumentVersion)) outcome = 'VERSION_CHANGED';
      else if ((current.effectiveFrom && date < String(current.effectiveFrom).slice(0, 10))
        || (current.effectiveTo && date > String(current.effectiveTo).slice(0, 10))) outcome = 'EFFECTIVE_DATE_STALE';
    }
    results.push({ hedgeLinkId: link.id, trancheId: link.trancheId, investmentsInstrumentId: link.investmentsInstrumentId, instrumentVersion: link.instrumentVersion, outcome });
  }
  return {
    asOfDate: date,
    total: results.length,
    activeValid: results.filter((r) => r.outcome === 'OK').length,
    issues: results.filter((r) => !['OK', 'UNLINKED', 'REPLACED'].includes(r.outcome)),
    links: results,
  };
}

export function registerCollateralLink(
  db,
  facilityId,
  { assetRef, assetDescription = '', ppsrRegistrationNumber = '', ppsrExpiryDate = null, securityType = 'CHATTEL_MORTGAGE', valuationCents = 0 } = {}
) {
  ensureLoanHedgeCollateralSchema(db);
  const fid = Number(facilityId);
  if (!assetRef) throw new HttpError('assetRef is required.', 400);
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
