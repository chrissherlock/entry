/**
 * Entry.Loan Corporate Debt & Statutory Compliance Engine (`apps/loans/corporate-debt-service.js`).
 *
 * Implements Entry.Loan Remediation Plan — Tier 1 (SAP TRM / FS-CML & Oracle ERP Parity):
 * - §3.1 Current vs. Non-Current Debt Reclassification (AASB 101 & AASB 101.74 breach rule)
 * - §3.2 Master Facility & Multi-Tranche Revolving Drawdown Engine (headroom, commitment fees, syndicate splits)
 * - §3.3 Early Repayment, Refinancing & AASB 9.3.3.2 10% Modification Test
 * - §3.4 Statutory Disclosure Pack (AASB 7 maturity buckets, AASB 107.44A roll-forward, Net Debt Summary)
 */

import crypto from 'node:crypto';
import {
  withTransaction,
  utcNowIso,
  FIXED_POINT_SCALE,
  roundHalfUpBigInt,
  roundSymmetricCents,
  rateBpsToMonthlyFixed,
  annualRateToMonthlyFixed,
  amortizingPaymentFixed,
  presentValueCashFlowsFixed,
  solvePeriodicRateBisectionFixed,
  fixedPointToNumber,
} from '../../packages/shared-runtime/index.js';
import { enqueueLoanOutboxEvent } from './outbox-dispatcher.js';

export class CorporateLoanError extends Error {
  constructor(message, status = 400, code = 'LOAN_ERROR', details = null) {
    super(message);
    this.name = 'CorporateLoanError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function addMonthsIso(dateIso, months) {
  const clean = String(dateIso || '2026-07-01').slice(0, 10);
  const [y, m, d] = clean.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1 + months, d || 1)).toISOString().slice(0, 10);
}

function addDaysIso(dateIso, days) {
  const clean = String(dateIso || '2026-07-01').slice(0, 10);
  const [y, m, d] = clean.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + days)).toISOString().slice(0, 10);
}

function daysBetweenInclusive(fromIso, toIso) {
  const a = Date.parse(`${String(fromIso).slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(toIso).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return 0;
  return Math.round((b - a) / 86_400_000) + 1;
}

/**
 * Splits an integer-cent total across syndicate lenders by share_bps using
 * BigInt largest-remainder allocation (guaranteed $0.00 rounding drift).
 */
export function allocateSyndicateSharesCents(totalCents, lenders = []) {
  const total = Math.round(Number(totalCents || 0));
  if (!Array.isArray(lenders) || lenders.length === 0) return [];
  const totalBps = lenders.reduce((s, l) => s + BigInt(Math.round(Number(l.shareBps ?? l.share_bps ?? 0))), 0n);
  if (totalBps <= 0n) return [];
  const totalBig = BigInt(total);
  const parts = lenders.map((l, idx) => {
    const bps = BigInt(Math.round(Number(l.shareBps ?? l.share_bps ?? 0)));
    const num = totalBig * bps;
    const floorShare = Number(num / totalBps);
    const remainder = num % totalBps;
    return { l, idx, floorShare, remainder };
  });
  let rem = total - parts.reduce((s, p) => s + p.floorShare, 0);
  const sorted = [...parts].sort((a, b) => (b.remainder > a.remainder ? 1 : b.remainder < a.remainder ? -1 : a.idx - b.idx));
  for (let i = 0; i < rem; i += 1) {
    sorted[i % sorted.length].floorShare += 1;
  }
  return parts.map((p) => ({
    lenderName: p.l.lenderName ?? p.l.lender_name,
    shareBps: Number(p.l.shareBps ?? p.l.share_bps),
    isAgent: Boolean(p.l.isAgent ?? p.l.is_agent),
    amountCents: p.floorShare,
  }));
}

/**
 * Builds an amortization schedule (AMORTIZING, BULLET, or INTEREST_ONLY) for a tranche.
 */
export function buildTrancheSchedule({
  startDate,
  principalCents,
  establishmentFeeCents = 0,
  annualRateBps = 600,
  termMonths = 36,
  repaymentType = 'AMORTIZING',
  startPeriodNo = 1,
} = {}) {
  const n = Math.max(1, roundSymmetricCents(termMonths || 12));
  const principal = Math.max(0, roundSymmetricCents(principalCents || 0));
  const fee = Math.max(0, roundSymmetricCents(establishmentFeeCents || 0));
  const rFixed = rateBpsToMonthlyFixed(annualRateBps || 0);
  const mode = String(repaymentType || 'AMORTIZING').toUpperCase();

  let monthlyPmt = 0;
  if (mode === 'AMORTIZING' && principal > 0) {
    monthlyPmt = amortizingPaymentFixed(principal, rFixed, n);
  }

  const rows = [];
  let bal = principal;
  let remFee = fee;
  const baseFeeAmort = Math.floor(fee / n);

  for (let i = 1; i <= n; i += 1) {
    const interest = Number(roundHalfUpBigInt(BigInt(bal) * rFixed, FIXED_POINT_SCALE));
    let prinRepay = 0;
    if (mode === 'AMORTIZING') {
      prinRepay = i === n ? bal : Math.max(0, Math.min(bal, monthlyPmt - interest));
    } else {
      // BULLET or INTEREST_ONLY: full principal repaid at maturity
      prinRepay = i === n ? bal : 0;
    }
    const nextBal = bal - prinRepay;
    const feeAmort = i === n ? remFee : Math.min(remFee, baseFeeAmort);
    remFee -= feeAmort;

    rows.push({
      periodNo: startPeriodNo + i - 1,
      periodDate: addMonthsIso(startDate, i),
      openingPrincipalCents: bal,
      interestCents: interest,
      principalRepaymentCents: prinRepay,
      closingPrincipalCents: nextBal,
      feeAmortizationCents: feeAmort,
    });
    bal = nextBal;
  }
  return rows;
}

/**
 * Solves for the Effective Interest Rate (annualized) equating net initial carrying
 * value (principal - establishmentFee) to the present value of contractual cash flows.
 */
export function computeEffectiveInterestRateAnnual(netCarryingCents, scheduleRows = []) {
  const target = roundSymmetricCents(netCarryingCents || 0);
  if (target <= 0 || !scheduleRows.length) return 0;
  const flows = scheduleRows.map((r) => roundSymmetricCents(r.interestCents || 0) + roundSymmetricCents(r.principalRepaymentCents || 0));
  const monthlyEirFixed = solvePeriodicRateBisectionFixed(target, flows, {
    loFixed: 0n,
    hiFixed: FIXED_POINT_SCALE / 2n,
    iterations: 72,
  });
  return fixedPointToNumber(monthlyEirFixed * 12n, 6);
}

function addTwelveMonthsDate(dateStr) {
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + 12, d));
  return dt.toISOString().slice(0, 10);
}

export function createCorporateLoanService(db) {
  function getMasterFacility(facilityId) {
    const f = db.prepare('SELECT * FROM loan_master_facilities WHERE id = ?').get(Number(facilityId));
    if (!f) throw new CorporateLoanError(`Master facility #${facilityId} not found.`, 404, 'FACILITY_NOT_FOUND');
    const lenders = db
      .prepare('SELECT id, lender_name AS lenderName, share_bps AS shareBps, is_agent AS isAgent, settlement_account_ref AS settlementAccountRef FROM loan_syndicate_lenders WHERE facility_id = ? ORDER BY is_agent DESC, id ASC')
      .all(f.id);
    const drawnRow = db
      .prepare("SELECT COALESCE(SUM(outstanding_principal_cents), 0) AS drawn, COUNT(*) AS cnt FROM loan_tranches WHERE facility_id = ? AND status = 'ACTIVE'")
      .get(f.id);
    const drawnPrincipalCents = Number(drawnRow?.drawn || 0);
    const availableLimitCents = Math.max(0, Number(f.total_commitment_cents) - drawnPrincipalCents);
    return {
      id: f.id,
      entityId: f.entity_id,
      ledgerId: f.ledger_id,
      facilityCode: f.facility_code,
      name: f.name,
      facilityType: f.facility_type,
      currency: f.currency,
      totalCommitmentCents: f.total_commitment_cents,
      drawnPrincipalCents,
      availableLimitCents,
      utilizationPct: f.total_commitment_cents > 0 ? Number(((drawnPrincipalCents / f.total_commitment_cents) * 100).toFixed(2)) : 0,
      activeTrancheCount: Number(drawnRow?.cnt || 0),
      expiryDate: f.expiry_date,
      undrawnCommitmentFeeBps: f.undrawn_commitment_fee_bps,
      dayCountBasis: f.day_count_basis,
      covenantBreachActive: Boolean(f.covenant_breach_active),
      covenantWaiverDate: f.covenant_waiver_date,
      status: f.status,
      syndicateLenders: lenders,
    };
  }

  function createMasterFacility(
    {
      entityId = 'default',
      ledgerId = 1,
      facilityCode,
      name,
      facilityType = 'REVOLVING',
      currency = 'AUD',
      totalCommitmentCents,
      expiryDate,
      undrawnCommitmentFeeBps = 0,
      dayCountBasis = 'ACT_365',
      syndicateLenders = [],
    } = {},
    { userId = 'system' } = {}
  ) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new CorporateLoanError('Facility name is required.', 400);
    const commitment = Math.round(Number(totalCommitmentCents || 0));
    if (commitment <= 0) throw new CorporateLoanError('totalCommitmentCents must be positive.', 400);
    const cleanExpiry = String(expiryDate || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanExpiry)) {
      throw new CorporateLoanError('Valid expiryDate (YYYY-MM-DD) is required.', 400);
    }
    const cleanCode = String(facilityCode || `FAC-${crypto.randomBytes(3).toString('hex').toUpperCase()}`).trim();

    if (Array.isArray(syndicateLenders) && syndicateLenders.length > 0) {
      const sumBps = syndicateLenders.reduce((s, l) => s + Math.round(Number(l.shareBps || 0)), 0);
      if (sumBps !== 10000) {
        throw new CorporateLoanError(`Syndicate lender shares must sum to 10000 bps (100%), got ${sumBps}.`, 400, 'INVALID_SYNDICATE_SPLIT');
      }
    }

    return withTransaction(db, () => {
      const info = db
        .prepare(
          `INSERT INTO loan_master_facilities (
             entity_id, ledger_id, facility_code, name, facility_type, currency,
             total_commitment_cents, expiry_date, undrawn_commitment_fee_bps, day_count_basis, created_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          String(entityId),
          Number(ledgerId),
          cleanCode,
          cleanName,
          String(facilityType).toUpperCase(),
          String(currency).toUpperCase(),
          commitment,
          cleanExpiry,
          Math.max(0, Math.round(Number(undrawnCommitmentFeeBps || 0))),
          String(dayCountBasis).toUpperCase(),
          String(userId)
        );
      const fid = Number(info.lastInsertRowid);
      if (Array.isArray(syndicateLenders) && syndicateLenders.length > 0) {
        const insLender = db.prepare(
          'INSERT INTO loan_syndicate_lenders (facility_id, lender_name, share_bps, is_agent, settlement_account_ref) VALUES (?, ?, ?, ?, ?)'
        );
        for (const l of syndicateLenders) {
          insLender.run(fid, String(l.lenderName).trim(), Math.round(Number(l.shareBps)), l.isAgent ? 1 : 0, String(l.settlementAccountRef || ''));
        }
      }
      return getMasterFacility(fid);
    });
  }

  function setFacilityCovenantStatus(facilityId, { breachActive = false, waiverDate = null } = {}) {
    getMasterFacility(facilityId);
    db.prepare('UPDATE loan_master_facilities SET covenant_breach_active = ?, covenant_waiver_date = ? WHERE id = ?').run(
      breachActive ? 1 : 0,
      waiverDate ? String(waiverDate).slice(0, 10) : null,
      Number(facilityId)
    );
    return getMasterFacility(facilityId);
  }

  function drawTranche(
    facilityId,
    {
      trancheCode,
      drawdownDate = utcNowIso().slice(0, 10),
      principalCents,
      establishmentFeeCents = 0,
      annualRateBps = 600,
      termMonths = 36,
      repaymentType = 'AMORTIZING',
      emitOutbox = true,
    } = {},
    { userId = 'system' } = {}
  ) {
    const prin = Math.round(Number(principalCents || 0));
    if (prin <= 0) throw new CorporateLoanError('Drawdown principalCents must be positive.', 400);
    const fee = Math.max(0, Math.round(Number(establishmentFeeCents || 0)));
    if (fee >= prin) throw new CorporateLoanError('establishmentFeeCents must be less than principalCents.', 400);

    return withTransaction(db, () => {
      const fac = getMasterFacility(facilityId);
      if (fac.status !== 'ACTIVE') throw new CorporateLoanError('Facility is not active.', 409, 'FACILITY_NOT_ACTIVE');
      if (prin > fac.availableLimitCents) {
        throw new CorporateLoanError(
          `Drawdown (${prin} cents) exceeds available facility limit (${fac.availableLimitCents} cents).`,
          409,
          'FACILITY_LIMIT_EXCEEDED'
        );
      }
      const cleanDrawDate = String(drawdownDate).slice(0, 10);
      const months = Math.max(1, Math.round(Number(termMonths || 36)));
      const matDate = addMonthsIso(cleanDrawDate, months);
      const code = String(trancheCode || `${fac.facilityCode}-T${crypto.randomBytes(2).toString('hex').toUpperCase()}`).trim();

      const schedule = buildTrancheSchedule({
        startDate: cleanDrawDate,
        principalCents: prin,
        establishmentFeeCents: fee,
        annualRateBps,
        termMonths: months,
        repaymentType,
      });
      const eirAnnual = computeEffectiveInterestRateAnnual(prin - fee, schedule);

      const tInfo = db
        .prepare(
          `INSERT INTO loan_tranches (
             facility_id, tranche_code, drawdown_date, maturity_date,
             original_principal_cents, outstanding_principal_cents,
             establishment_fee_cents, unamortized_fee_cents,
             annual_rate_bps, original_eir_annual, term_months, repayment_type, created_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          fac.id,
          code,
          cleanDrawDate,
          matDate,
          prin,
          prin,
          fee,
          fee,
          Math.round(Number(annualRateBps)),
          eirAnnual,
          months,
          String(repaymentType).toUpperCase(),
          String(userId)
        );
      const trancheId = Number(tInfo.lastInsertRowid);

      const nowIso = utcNowIso();
      const insSched = db.prepare(
        `INSERT INTO loan_tranche_schedules (
           tranche_id, schedule_version, is_active, effective_from, recorded_at,
           period_no, period_date, opening_principal_cents, interest_cents,
           principal_repayment_cents, closing_principal_cents, fee_amortization_cents
         ) VALUES (?, 1, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const row of schedule) {
        insSched.run(
          trancheId,
          cleanDrawDate,
          nowIso,
          row.periodNo,
          row.periodDate,
          row.openingPrincipalCents,
          row.interestCents,
          row.principalRepaymentCents,
          row.closingPrincipalCents,
          row.feeAmortizationCents
        );
      }

      const syndicateAdvices = allocateSyndicateSharesCents(prin, fac.syndicateLenders);
      let outboxEvent = null;
      if (emitOutbox) {
        outboxEvent = enqueueLoanOutboxEvent(db, {
          eventType: 'LOAN_OPENING_RECORDED',
          facilityId: fac.id,
          entityId: fac.entityId,
          ledgerId: fac.ledgerId,
          effectiveDate: cleanDrawDate,
          externalRef: code,
          description: `Drawdown tranche ${code} under ${fac.name}`,
          idempotencyKey: `loan:drawdown:${fac.id}:${code}`,
          payload: {
            facilityId: fac.id,
            trancheId,
            trancheCode: code,
            amountCents: prin,
            establishmentFeeCents: fee,
            originalEirAnnual: eirAnnual,
          },
        });
      }

      return {
        tranche: db.prepare('SELECT * FROM loan_tranches WHERE id = ?').get(trancheId),
        facility: getMasterFacility(fac.id),
        originalEirAnnual: eirAnnual,
        scheduleCount: schedule.length,
        syndicateAdvices,
        outboxEvent,
      };
    });
  }

  function repayTranchePrincipal(
    trancheId,
    { repaymentDate = utcNowIso().slice(0, 10), principalCents, interestCents = 0, emitOutbox = true } = {}
  ) {
    const prin = Math.round(Number(principalCents || 0));
    const intr = Math.max(0, Math.round(Number(interestCents || 0)));
    if (prin <= 0) throw new CorporateLoanError('Repayment principalCents must be positive.', 400);

    return withTransaction(db, () => {
      const tr = db.prepare('SELECT * FROM loan_tranches WHERE id = ?').get(Number(trancheId));
      if (!tr) throw new CorporateLoanError(`Tranche #${trancheId} not found.`, 404, 'TRANCHE_NOT_FOUND');
      if (tr.status !== 'ACTIVE') throw new CorporateLoanError('Tranche is not active.', 409);
      if (prin > tr.outstanding_principal_cents) {
        throw new CorporateLoanError('Repayment exceeds outstanding principal.', 409, 'OVERPAYMENT_FORBIDDEN');
      }
      const nextPrin = tr.outstanding_principal_cents - prin;
      const nextStatus = nextPrin === 0 ? 'REPAID' : 'ACTIVE';
      db.prepare('UPDATE loan_tranches SET outstanding_principal_cents = ?, status = ? WHERE id = ?').run(
        nextPrin,
        nextStatus,
        tr.id
      );
      const fac = getMasterFacility(tr.facility_id);
      const totalCash = prin + intr;
      const syndicateAdvices = allocateSyndicateSharesCents(totalCash, fac.syndicateLenders);
      let outboxEvent = null;
      if (emitOutbox) {
        outboxEvent = enqueueLoanOutboxEvent(db, {
          eventType: 'LOAN_REPAYMENT_POSTED',
          facilityId: fac.id,
          entityId: fac.entityId,
          ledgerId: fac.ledgerId,
          effectiveDate: String(repaymentDate).slice(0, 10),
          externalRef: `${tr.tranche_code}-REP`,
          description: `Principal repayment on tranche ${tr.tranche_code}`,
          idempotencyKey: `loan:repay:${tr.id}:${String(repaymentDate).slice(0, 10)}:${prin}:${nextPrin}`,
          payload: {
            facilityId: fac.id,
            trancheId: tr.id,
            amountCents: totalCash,
            principalCents: prin,
            interestCents: intr,
          },
        });
      }
      return {
        tranche: db.prepare('SELECT * FROM loan_tranches WHERE id = ?').get(tr.id),
        facility: fac,
        syndicateAdvices,
        outboxEvent,
      };
    });
  }

  function accrueUndrawnCommitmentFee(facilityId, { fromDate, toDate, emitOutbox = false } = {}) {
    const fac = getMasterFacility(facilityId);
    const days = daysBetweenInclusive(fromDate, toDate);
    if (days <= 0) throw new CorporateLoanError('toDate must be on or after fromDate.', 400);
    const divisor = fac.dayCountBasis === 'ACT_360' || fac.dayCountBasis === '30_360' ? 360n : 365n;
    const feeCents = Number(
      roundHalfUpBigInt(
        BigInt(fac.availableLimitCents) * BigInt(fac.undrawnCommitmentFeeBps) * BigInt(days),
        10000n * divisor
      )
    );
    const syndicateAdvices = allocateSyndicateSharesCents(feeCents, fac.syndicateLenders);
    let outboxEvent = null;
    if (emitOutbox && feeCents > 0) {
      outboxEvent = enqueueLoanOutboxEvent(db, {
        eventType: 'LOAN_INTEREST_ACCRUED',
        facilityId: fac.id,
        entityId: fac.entityId,
        ledgerId: fac.ledgerId,
        effectiveDate: String(toDate).slice(0, 10),
        externalRef: `${fac.facilityCode}-COMMFEE-${String(toDate).slice(0, 10)}`,
        description: `Undrawn commitment fee accrual (${days}d at ${fac.undrawnCommitmentFeeBps} bps) for ${fac.name}`,
        idempotencyKey: `loan:commfee:${fac.id}:${fromDate}:${toDate}:${feeCents}`,
        payload: { facilityId: fac.id, amountCents: feeCents, days, undrawnLimitCents: fac.availableLimitCents },
      });
    }
    return {
      facilityId: fac.id,
      fromDate: String(fromDate).slice(0, 10),
      toDate: String(toDate).slice(0, 10),
      days,
      availableLimitCents: fac.availableLimitCents,
      undrawnCommitmentFeeBps: fac.undrawnCommitmentFeeBps,
      commitmentFeeCents: feeCents,
      syndicateAdvices,
      outboxEvent,
    };
  }

  // --- §3.1 Current vs. Non-Current Debt Reclassification (AASB 101 & AASB 101.74) ---
  function reclassifyLoanLiabilities(
    { asOfDate = utcNowIso().slice(0, 10), entityId = 'default', ledgerId = 1, emitOutbox = true, operationKey = null } = {},
    { userId = 'system' } = {}
  ) {
    const cleanDate = String(asOfDate).slice(0, 10);
    const horizonDate = addMonthsIso(cleanDate, 12);
    const autoReverseDate = addDaysIso(cleanDate, 1);

    const tranches = db
      .prepare(
        `SELECT t.*, f.facility_code AS facilityCode, f.name AS facilityName,
                f.covenant_breach_active AS covenantBreachActive,
                f.covenant_waiver_date AS covenantWaiverDate
         FROM loan_tranches t
         JOIN loan_master_facilities f ON f.id = t.facility_id
         WHERE t.status = 'ACTIVE' AND f.entity_id = ? AND f.ledger_id = ?
         ORDER BY t.id ASC`
      )
      .all(String(entityId), Number(ledgerId));

    let totalCarryingCents = 0;
    let totalCurrentCents = 0;
    let totalNonCurrentCents = 0;
    let covenantBreachCount = 0;
    const breakdown = [];

    for (const tr of tranches) {
      const sched = db
        .prepare(
          `SELECT * FROM loan_tranche_schedules
           WHERE tranche_id = ? AND is_active = 1
           ORDER BY period_date ASC, period_no ASC`
        )
        .all(tr.id);

      let carryingPrincipal = tr.outstanding_principal_cents;
      let remainingUnamortFee = tr.unamortized_fee_cents;
      if (sched.length > 0) {
        let lastPast = null;
        let pastFeeAmort = 0;
        for (const r of sched) {
          if (String(r.period_date).slice(0, 10) <= cleanDate) {
            lastPast = r;
            pastFeeAmort += Number(r.fee_amortization_cents || 0);
          } else break;
        }
        if (lastPast) {
          carryingPrincipal = Number(lastPast.closing_principal_cents);
          remainingUnamortFee = Math.max(0, tr.establishment_fee_cents - pastFeeAmort);
        } else {
          carryingPrincipal = Number(sched[0].opening_principal_cents);
          remainingUnamortFee = tr.establishment_fee_cents;
        }
      }
      const carryingCents = Math.max(0, carryingPrincipal - remainingUnamortFee);
      if (carryingCents === 0) continue;

      // AASB 101.74: Unresolved covenant breach without pre-balance-date waiver forces 100% Current
      const hasPreBalanceWaiver =
        tr.covenantWaiverDate && String(tr.covenantWaiverDate).slice(0, 10) <= cleanDate;
      const forcedCurrentByBreach = Boolean(tr.covenantBreachActive) && !hasPreBalanceWaiver;

      let currentCents = 0;
      if (forcedCurrentByBreach) {
        currentCents = carryingCents;
        covenantBreachCount += 1;
      } else {
        let next12mPrincipal = 0;
        let next12mFeeAmort = 0;
        for (const r of sched) {
          const pd = String(r.period_date).slice(0, 10);
          if (pd > cleanDate && pd <= horizonDate) {
            next12mPrincipal += Number(r.principal_repayment_cents || 0);
            next12mFeeAmort += Number(r.fee_amortization_cents || 0);
          }
        }
        currentCents = Math.min(carryingCents, Math.max(0, next12mPrincipal - next12mFeeAmort));
      }
      const nonCurrentCents = carryingCents - currentCents;

      totalCarryingCents += carryingCents;
      totalCurrentCents += currentCents;
      totalNonCurrentCents += nonCurrentCents;
      breakdown.push({
        trancheId: tr.id,
        trancheCode: tr.tranche_code,
        facilityCode: tr.facilityCode,
        carryingCents,
        currentCents,
        nonCurrentCents,
        forcedCurrentByBreach,
      });
    }

    const derivedOperationKey = `loan:reclass:${entityId}:${ledgerId}:${cleanDate}:${totalCarryingCents}:${totalCurrentCents}:${totalNonCurrentCents}:${covenantBreachCount}:${autoReverseDate}`;
    const opKey = String(operationKey || derivedOperationKey).trim();
    if (opKey.length < 6) {
      throw new CorporateLoanError('A stable operation key of at least 6 characters is required.', 400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    return withTransaction(db, () => {
      const existingReclass = db
        .prepare('SELECT * FROM loan_reclassifications WHERE operation_key = ?')
        .get(opKey);
      if (existingReclass) {
        let outboxEvent = null;
        if (existingReclass.outbox_event_id) {
          const row = db.prepare(`SELECT id, idempotency_key AS idempotencyKey, event_type AS eventType, status FROM loan_events_outbox WHERE id = ?`).get(existingReclass.outbox_event_id);
          if (row) outboxEvent = { outboxEventId: Number(row.id), idempotencyKey: row.idempotencyKey, eventType: row.eventType, status: row.status, idempotentReplay: true };
        }
        return {
          reclassificationId: Number(existingReclass.id),
          asOfDate: existingReclass.as_of_date,
          autoReverseDate: existingReclass.auto_reverse_date,
          totalCarryingCents: Number(existingReclass.total_carrying_cents),
          totalCurrentCents: Number(existingReclass.total_current_cents),
          totalNonCurrentCents: Number(existingReclass.total_non_current_cents),
          netImpactCents: Number(existingReclass.total_carrying_cents) - (Number(existingReclass.total_current_cents) + Number(existingReclass.total_non_current_cents)),
          covenantBreachReclassifiedCount: Number(existingReclass.covenant_breach_reclassified_count),
          breakdown: JSON.parse(existingReclass.breakdown_json || '[]'),
          outboxEvent,
          idempotentReplay: true,
        };
      }
      let outboxEvent = null;
      if (emitOutbox && totalCurrentCents > 0) {
        outboxEvent = enqueueLoanOutboxEvent(db, {
          eventType: 'LOAN_LIABILITY_RECLASSIFIED',
          facilityId: tranches[0]?.facility_id || 0,
          entityId: String(entityId),
          ledgerId: Number(ledgerId),
          effectiveDate: cleanDate,
          externalRef: `LOAN-RECLASS-${cleanDate}`,
          description: `Period-end Current vs. Non-Current debt reclassification as at ${cleanDate} (auto-reverses ${autoReverseDate})`,
          idempotencyKey: opKey,
          requireExplicitIdempotencyKey: true,
          payload: {
            asOfDate: cleanDate,
            autoReverseDate,
            amountCents: totalCurrentCents,
            totalCarryingCents,
            totalCurrentCents,
            totalNonCurrentCents,
            covenantBreachReclassifiedCount: covenantBreachCount,
            journalLinesSpec: [
              { role: 'BORROWINGS_NON_CURRENT', side: 'DEBIT', amountCents: totalCurrentCents },
              { role: 'BORROWINGS_CURRENT', side: 'CREDIT', amountCents: totalCurrentCents },
            ],
          },
        });
      }

      const info = db
        .prepare(
          `INSERT INTO loan_reclassifications (
             as_of_date, entity_id, ledger_id, total_carrying_cents, total_current_cents,
             total_non_current_cents, covenant_breach_reclassified_count, auto_reverse_date,
             breakdown_json, operation_key, outbox_event_id, created_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          cleanDate,
          String(entityId),
          Number(ledgerId),
          totalCarryingCents,
          totalCurrentCents,
          totalNonCurrentCents,
          covenantBreachCount,
          autoReverseDate,
          JSON.stringify(breakdown),
          opKey,
          outboxEvent?.outboxEventId || outboxEvent?.id || null,
          String(userId)
        );

      return {
        reclassificationId: Number(info.lastInsertRowid),
        asOfDate: cleanDate,
        autoReverseDate,
        totalCarryingCents,
        totalCurrentCents,
        totalNonCurrentCents,
        netImpactCents: totalCarryingCents - (totalCurrentCents + totalNonCurrentCents),
        covenantBreachReclassifiedCount: covenantBreachCount,
        breakdown,
        outboxEvent,
      };
    });
  }

  // --- §3.3 Early Repayment, Refinancing & AASB 9.3.3.2 10% Modification Test ---
  function applyLoanModification(
    trancheId,
    {
      modificationType,
      effectiveDate = utcNowIso().slice(0, 10),
      payoffPrincipalCents = 0,
      breakCostCents = 0,
      modificationFeeCents = 0,
      revisedAnnualRateBps = null,
      revisedTermMonths = null,
      revisedRepaymentType = null,
      reason = '',
      emitOutbox = true,
      operationKey = null,
    } = {},
    { userId = 'system', approvedBy = null } = {}
  ) {
    const modType = String(modificationType || '').toUpperCase();
    const cleanApprovedBy = String(approvedBy || '').trim();
    if (!cleanApprovedBy) {
      throw new CorporateLoanError('A distinct checker approval is required for Loan modifications and early repayments.', 403, 'LOAN_MODIFICATION_APPROVAL_REQUIRED');
    }
    if (cleanApprovedBy === String(userId || 'system').trim()) {
      throw new CorporateLoanError('Self-approval is forbidden for Loan modifications and early repayments.', 403, 'LOAN_SELF_APPROVAL_FORBIDDEN');
    }
    const allowed = ['EARLY_REPAYMENT_PARTIAL', 'EARLY_REPAYMENT_FULL', 'REFINANCING_MODIFICATION'];
    if (!allowed.includes(modType)) {
      throw new CorporateLoanError(`Invalid modificationType "${modificationType}".`, 400);
    }
    const cleanEff = String(effectiveDate).slice(0, 10);
    const cleanBreakInput = Math.max(0, Math.round(Number(breakCostCents || 0)));
    const cleanModFeeInput = Math.max(0, Math.round(Number(modificationFeeCents || 0)));
    const derivedOperationKey = crypto.createHash('sha256').update(JSON.stringify({
      trancheId: Number(trancheId),
      modType,
      effectiveDate: cleanEff,
      payoffPrincipalCents: Number(payoffPrincipalCents || 0),
      breakCostCents: cleanBreakInput,
      modificationFeeCents: cleanModFeeInput,
      revisedAnnualRateBps: revisedAnnualRateBps ?? null,
      revisedTermMonths: revisedTermMonths ?? null,
      revisedRepaymentType: revisedRepaymentType ? String(revisedRepaymentType).toUpperCase() : null,
      reason: String(reason || ''),
    })).digest('hex');
    const opKey = String(operationKey || derivedOperationKey).trim();
    if (opKey.length < 6) {
      throw new CorporateLoanError('A stable operation key of at least 6 characters is required.', 400, 'IDEMPOTENCY_KEY_REQUIRED');
    }

    return withTransaction(db, () => {
      const tr = db.prepare('SELECT * FROM loan_tranches WHERE id = ?').get(Number(trancheId));
      if (!tr) throw new CorporateLoanError(`Tranche #${trancheId} not found.`, 404, 'TRANCHE_NOT_FOUND');
      if (tr.status !== 'ACTIVE') throw new CorporateLoanError('Tranche is not active.', 409);
      const existingModification = db
        .prepare('SELECT * FROM loan_modifications WHERE operation_key = ?')
        .get(opKey);
      if (existingModification) {
        let outboxEvent = null;
        if (existingModification.outbox_event_id) {
          const row = db.prepare(`SELECT id, idempotency_key AS idempotencyKey, event_type AS eventType, status FROM loan_events_outbox WHERE id = ?`).get(existingModification.outbox_event_id);
          if (row) outboxEvent = { outboxEventId: Number(row.id), idempotencyKey: row.idempotencyKey, eventType: row.eventType, status: row.status, idempotentReplay: true };
        }
        return {
          modificationId: Number(existingModification.id),
          trancheId: Number(existingModification.tranche_id),
          modificationType: existingModification.modification_type,
          scheduleVersion: Number(existingModification.schedule_version),
          oldCarryingValueCents: Number(existingModification.old_carrying_value_cents),
          newPvAtOrigEirCents: Number(existingModification.new_pv_at_orig_eir_cents),
          pvDeltaPct: Number(existingModification.pv_delta_pct),
          isSubstantialModification: Boolean(existingModification.is_substantial_modification),
          accountingTreatment: existingModification.is_substantial_modification ? 'EXTINGUISHMENT' : 'NON_SUBSTANTIAL_MODIFICATION',
          breakCostCents: Number(existingModification.break_cost_cents),
          feeWriteoffCents: Number(existingModification.fee_writeoff_cents),
          pnlGainLossCents: Number(existingModification.pnl_gain_loss_cents),
          historicalRowCount: 0,
          prospectiveRowCount: 0,
          outboxEvent,
          idempotentReplay: true,
        };
      }


      const fac = getMasterFacility(tr.facility_id);
      const activeSched = db
        .prepare('SELECT * FROM loan_tranche_schedules WHERE tranche_id = ? AND is_active = 1 ORDER BY period_date ASC, period_no ASC')
        .all(tr.id);
      const histRows = activeSched.filter((r) => String(r.period_date).slice(0, 10) < cleanEff);
      const futRows = activeSched.filter((r) => String(r.period_date).slice(0, 10) >= cleanEff);
      const lastHist = histRows[histRows.length - 1] || null;
      const pastFeeAmort = histRows.reduce((s, r) => s + Number(r.fee_amortization_cents || 0), 0);

      const carryingPrincipal = lastHist ? Number(lastHist.closing_principal_cents) : tr.outstanding_principal_cents;
      const remainingUnamortFee = Math.max(0, tr.establishment_fee_cents - pastFeeAmort);
      const oldCarryingValueCents = Math.max(0, carryingPrincipal - remainingUnamortFee);
      const nextPeriodNo = lastHist ? Number(lastHist.period_no) + 1 : 1;
      const horizonDate = addTwelveMonthsDate(cleanEff);
      const hasPreWaiver = fac.covenantWaiverDate && String(fac.covenantWaiverDate).slice(0, 10) <= cleanEff;
      const forcedCurrentByBreach = Boolean(fac.covenantBreachActive) && !hasPreWaiver;
      let oldCurrentCents = 0;
      if (forcedCurrentByBreach) {
        oldCurrentCents = oldCarryingValueCents;
      } else {
        let next12Prin = 0;
        let next12Fee = 0;
        for (const r of activeSched) {
          const pd = String(r.period_date).slice(0, 10);
          if (pd > cleanEff && pd <= horizonDate) {
            next12Prin += Number(r.principal_repayment_cents || 0);
            next12Fee += Number(r.fee_amortization_cents || 0);
          }
        }
        oldCurrentCents = Math.min(oldCarryingValueCents, Math.max(0, next12Prin - next12Fee));
      }
      const oldNonCurrentCents = oldCarryingValueCents - oldCurrentCents;

      const maxVer = Number(
        db.prepare('SELECT COALESCE(MAX(schedule_version), 0) AS mv FROM loan_tranche_schedules WHERE tranche_id = ?').get(tr.id)?.mv || 0
      );
      const nextVersion = maxVer + 1;
      const nowIso = utcNowIso();

      // Bi-temporal immutability: deactivate only future rows >= cleanEff
      db.prepare('UPDATE loan_tranche_schedules SET is_active = 0 WHERE tranche_id = ? AND is_active = 1 AND period_date >= ?').run(
        tr.id,
        cleanEff
      );

      let newPvAtOrigEirCents = 0;
      let pvDeltaPct = 0;
      let isSubstantial = false;
      let feeWriteoffCents = 0;
      let pnlGainLossCents = 0;
      let prospective = [];
      const cleanBreak = cleanBreakInput;
      const cleanModFee = cleanModFeeInput;

      if (modType === 'EARLY_REPAYMENT_FULL') {
        feeWriteoffCents = remainingUnamortFee;
        pnlGainLossCents = -(cleanBreak + feeWriteoffCents);
        db.prepare("UPDATE loan_tranches SET outstanding_principal_cents = 0, unamortized_fee_cents = 0, status = 'REPAID' WHERE id = ?").run(tr.id);
      } else if (modType === 'EARLY_REPAYMENT_PARTIAL') {
        const payoff = Math.round(Number(payoffPrincipalCents || 0));
        if (payoff <= 0 || payoff >= carryingPrincipal) {
          throw new CorporateLoanError('Partial payoffPrincipalCents must be > 0 and < carrying principal.', 400);
        }
        feeWriteoffCents = Math.round((remainingUnamortFee * payoff) / carryingPrincipal);
        const remPrin = carryingPrincipal - payoff;
        const remFee = remainingUnamortFee - feeWriteoffCents;
        pnlGainLossCents = -(cleanBreak + feeWriteoffCents);

        const remMonths = Math.max(1, Number(revisedTermMonths || futRows.length || 1));
        prospective = buildTrancheSchedule({
          startDate: cleanEff,
          principalCents: remPrin,
          establishmentFeeCents: remFee,
          annualRateBps: revisedAnnualRateBps ?? tr.annual_rate_bps,
          termMonths: remMonths,
          repaymentType: revisedRepaymentType || tr.repayment_type,
          startPeriodNo: nextPeriodNo,
        });
        db.prepare('UPDATE loan_tranches SET outstanding_principal_cents = ?, unamortized_fee_cents = ? WHERE id = ?').run(
          remPrin,
          remFee,
          tr.id
        );
      } else {
        // REFINANCING_MODIFICATION: AASB 9.3.3.2 10% Present Value Test at ORIGINAL EIR
        const nextRateBps = revisedAnnualRateBps !== null && revisedAnnualRateBps !== undefined
          ? Math.round(Number(revisedAnnualRateBps))
          : tr.annual_rate_bps;
        const nextMonths = Math.max(1, Number(revisedTermMonths || futRows.length || tr.term_months));
        const nextRepayType = String(revisedRepaymentType || tr.repayment_type).toUpperCase();

        prospective = buildTrancheSchedule({
          startDate: cleanEff,
          principalCents: carryingPrincipal,
          establishmentFeeCents: remainingUnamortFee + cleanModFee,
          annualRateBps: nextRateBps,
          termMonths: nextMonths,
          repaymentType: nextRepayType,
          startPeriodNo: nextPeriodNo,
        });

        const origMonthlyEirFixed = tr.original_eir_annual
          ? annualRateToMonthlyFixed(tr.original_eir_annual)
          : rateBpsToMonthlyFixed(tr.annual_rate_bps);
        const prospectiveFlows = prospective.map((r) => r.interestCents + r.principalRepaymentCents);
        newPvAtOrigEirCents = cleanModFee + presentValueCashFlowsFixed(prospectiveFlows, origMonthlyEirFixed);
        pvDeltaPct = oldCarryingValueCents > 0
          ? fixedPointToNumber(
              roundHalfUpBigInt(BigInt(Math.abs(newPvAtOrigEirCents - oldCarryingValueCents)) * FIXED_POINT_SCALE, BigInt(oldCarryingValueCents)),
              6
            )
          : 0;
        isSubstantial = pvDeltaPct >= 0.10;

        if (isSubstantial) {
          // Extinguishment: derecognize old liability, write off unamortized fee, recognize new at FV with new EIR
          feeWriteoffCents = remainingUnamortFee;
          pnlGainLossCents = oldCarryingValueCents - carryingPrincipal - cleanModFee;
          const newEir = computeEffectiveInterestRateAnnual(carryingPrincipal, prospective);
          db.prepare(
            'UPDATE loan_tranches SET annual_rate_bps = ?, original_eir_annual = ?, unamortized_fee_cents = 0, term_months = ?, repayment_type = ? WHERE id = ?'
          ).run(nextRateBps, newEir, nextMonths, nextRepayType, tr.id);
        } else {
          // Non-substantial modification: retain original EIR, adjust carrying value to PV_new, book delta to P&L
          pnlGainLossCents = oldCarryingValueCents - newPvAtOrigEirCents;
          db.prepare(
            'UPDATE loan_tranches SET annual_rate_bps = ?, unamortized_fee_cents = ?, term_months = ?, repayment_type = ? WHERE id = ?'
          ).run(nextRateBps, remainingUnamortFee + cleanModFee, nextMonths, nextRepayType, tr.id);
        }
      }

      if (prospective.length > 0) {
        const insSched = db.prepare(
          `INSERT INTO loan_tranche_schedules (
             tranche_id, schedule_version, is_active, effective_from, recorded_at,
             period_no, period_date, opening_principal_cents, interest_cents,
             principal_repayment_cents, closing_principal_cents, fee_amortization_cents
           ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const r of prospective) {
          insSched.run(
            tr.id,
            nextVersion,
            cleanEff,
            nowIso,
            r.periodNo,
            r.periodDate,
            r.openingPrincipalCents,
            r.interestCents,
            r.principalRepaymentCents,
            r.closingPrincipalCents,
            r.feeAmortizationCents
          );
        }
      }

      let liabilityDerecognisedCents = 0;
      let liabilityRecognisedCents = 0;
      let settlementConsiderationCents = 0;
      let derecognisedCurrentCents = 0;
      let derecognisedNonCurrentCents = 0;
      let recognisedCurrentCents = 0;
      let recognisedNonCurrentCents = 0;
      let next12Principal = 0;
      let next12FeeAmort = 0;
      for (const r of prospective) {
        const pd = String(r.periodDate).slice(0, 10);
        if (pd > cleanEff && pd <= horizonDate) {
          next12Principal += Number(r.principalRepaymentCents || 0);
          next12FeeAmort += Number(r.feeAmortizationCents || 0);
        }
      }
      if (modType === 'EARLY_REPAYMENT_FULL') {
        liabilityDerecognisedCents = oldCarryingValueCents;
        derecognisedCurrentCents = oldCurrentCents;
        derecognisedNonCurrentCents = oldNonCurrentCents;
        settlementConsiderationCents = carryingPrincipal + cleanBreak;
      } else if (modType === 'EARLY_REPAYMENT_PARTIAL') {
        const payoff = Math.round(Number(payoffPrincipalCents || 0));
        liabilityDerecognisedCents = payoff - feeWriteoffCents;
        derecognisedCurrentCents = Math.min(liabilityDerecognisedCents, oldCurrentCents);
        derecognisedNonCurrentCents = liabilityDerecognisedCents - derecognisedCurrentCents;
        settlementConsiderationCents = payoff + cleanBreak;
        const newCarrying = Math.max(0, (carryingPrincipal - payoff) - (remainingUnamortFee - feeWriteoffCents));
        const currentFromRows = Math.min(newCarrying, Math.max(0, next12Principal - next12FeeAmort));
        liabilityRecognisedCents = newCarrying;
        recognisedCurrentCents = currentFromRows;
        recognisedNonCurrentCents = newCarrying - currentFromRows;
      } else if (isSubstantial) {
        liabilityDerecognisedCents = oldCarryingValueCents;
        derecognisedCurrentCents = oldCurrentCents;
        derecognisedNonCurrentCents = oldNonCurrentCents;
        liabilityRecognisedCents = carryingPrincipal;
        const currentFromRows = Math.min(carryingPrincipal, Math.max(0, next12Principal - next12FeeAmort));
        recognisedCurrentCents = currentFromRows;
        recognisedNonCurrentCents = carryingPrincipal - currentFromRows;
        settlementConsiderationCents = cleanModFee;
      } else {
        liabilityDerecognisedCents = oldCarryingValueCents;
        derecognisedCurrentCents = oldCurrentCents;
        derecognisedNonCurrentCents = oldNonCurrentCents;
        liabilityRecognisedCents = newPvAtOrigEirCents;
        const currentFromRows = Math.min(newPvAtOrigEirCents, Math.max(0, next12Principal - next12FeeAmort));
        recognisedCurrentCents = currentFromRows;
        recognisedNonCurrentCents = newPvAtOrigEirCents - currentFromRows;
      }

      let outboxEvent = null;
      if (emitOutbox) {
        outboxEvent = enqueueLoanOutboxEvent(db, {
          eventType: 'LOAN_MODIFIED_OR_EXTINGUISHED',
          eventVersion: 3,
          facilityId: fac.id,
          entityId: fac.entityId,
          ledgerId: fac.ledgerId,
          effectiveDate: cleanEff,
          externalRef: `${tr.tranche_code}-MOD-V${nextVersion}`,
          description: `${modType} on tranche ${tr.tranche_code} (${isSubstantial ? 'Extinguishment' : 'Modification'})`,
          idempotencyKey: opKey,
          requireExplicitIdempotencyKey: true,
          payload: {
            trancheId: tr.id,
            modificationType: modType,
            isSubstantialModification: isSubstantial,
            pvDeltaPct,
            scheduleVersion: nextVersion,
            oldCarryingValueCents,
            carryingPrincipalCents: carryingPrincipal,
            newPvAtOrigEirCents,
            liabilityDerecognisedCents,
            liabilityRecognisedCents,
            settlementConsiderationCents,
            pnlGainLossCents,
            breakCostCents: cleanBreak,
            feeWriteoffCents,
            modificationFeeCents: cleanModFee,
            derecognisedCurrentCents,
            derecognisedNonCurrentCents,
            recognisedCurrentCents,
            recognisedNonCurrentCents,
          },
        });
      }

      const modInfo = db
        .prepare(
          `INSERT INTO loan_modifications (
             tranche_id, modification_type, effective_date, recorded_at, schedule_version,
             old_carrying_value_cents, new_pv_at_orig_eir_cents, pv_delta_pct,
             is_substantial_modification, break_cost_cents, fee_writeoff_cents,
             pnl_gain_loss_cents, reason, approved_by, operation_key, outbox_event_id
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          tr.id,
          modType,
          cleanEff,
          nowIso,
          nextVersion,
          oldCarryingValueCents,
          newPvAtOrigEirCents,
          pvDeltaPct,
          isSubstantial ? 1 : 0,
          cleanBreak,
          feeWriteoffCents,
          pnlGainLossCents,
          String(reason || ''),
          cleanApprovedBy,
          opKey,
          outboxEvent?.outboxEventId || outboxEvent?.id || null
        );

      return {
        modificationId: Number(modInfo.lastInsertRowid),
        trancheId: tr.id,
        modificationType: modType,
        scheduleVersion: nextVersion,
        oldCarryingValueCents,
        newPvAtOrigEirCents,
        pvDeltaPct,
        isSubstantialModification: isSubstantial,
        accountingTreatment: isSubstantial ? 'EXTINGUISHMENT' : 'NON_SUBSTANTIAL_MODIFICATION',
        breakCostCents: cleanBreak,
        feeWriteoffCents,
        pnlGainLossCents,
        historicalRowCount: histRows.length,
        prospectiveRowCount: prospective.length,
        outboxEvent,
      };
    });
  }

  // --- §3.4 Statutory Disclosure Pack (AASB 7, AASB 107.44A & Net Debt Summary) ---
  function getStatutoryDisclosurePack({
    fromDate = `${new Date().getUTCFullYear()}-07-01`,
    toDate = utcNowIso().slice(0, 10),
    entityId = 'default',
    ledgerId = 1,
    leaseLiabilitiesCents = 0,
    unrestrictedCashCents = 0,
  } = {}) {
    const cleanFrom = String(fromDate).slice(0, 10);
    const cleanTo = String(toDate).slice(0, 10);
    const dayBeforeFrom = addDaysIso(cleanFrom, -1);
    const h1 = addMonthsIso(cleanTo, 12);
    const h2 = addMonthsIso(cleanTo, 24);
    const h5 = addMonthsIso(cleanTo, 60);

    const tranches = db
      .prepare(
        `SELECT t.*, f.facility_code AS facilityCode, f.name AS facilityName,
                f.total_commitment_cents AS totalCommitmentCents, f.expiry_date AS expiryDate
         FROM loan_tranches t
         JOIN loan_master_facilities f ON f.id = t.facility_id
         WHERE f.entity_id = ? AND f.ledger_id = ?
         ORDER BY t.id ASC`
      )
      .all(String(entityId), Number(ledgerId));

    let lessThan1YearCents = 0;
    let oneToTwoYearsCents = 0;
    let twoToFiveYearsCents = 0;
    let overFiveYearsCents = 0;
    let totalCarryingValueCents = 0;

    let openingBorrowingsCents = 0;
    let cashDrawdownsCents = 0;
    let cashRepaymentsCents = 0;
    let nonCashFeeAmortCents = 0;
    let nonCashModPnlCents = 0;

    for (const tr of tranches) {
      const sched = db
        .prepare('SELECT * FROM loan_tranche_schedules WHERE tranche_id = ? AND is_active = 1 ORDER BY period_date ASC, period_no ASC')
        .all(tr.id);

      // Opening carrying balance as at dayBeforeFrom
      if (String(tr.drawdown_date).slice(0, 10) <= dayBeforeFrom) {
        let lastBefore = null;
        let pastFee = 0;
        for (const r of sched) {
          if (String(r.period_date).slice(0, 10) <= dayBeforeFrom) {
            lastBefore = r;
            pastFee += Number(r.fee_amortization_cents || 0);
          } else break;
        }
        const openPrin = lastBefore ? Number(lastBefore.closing_principal_cents) : tr.original_principal_cents;
        openingBorrowingsCents += Math.max(0, openPrin - Math.max(0, tr.establishment_fee_cents - pastFee));
      } else if (String(tr.drawdown_date).slice(0, 10) >= cleanFrom && String(tr.drawdown_date).slice(0, 10) <= cleanTo) {
        cashDrawdownsCents += Number(tr.original_principal_cents) - Number(tr.establishment_fee_cents);
      }

      // Period cash repayments & non-cash EIR fee amortization in [cleanFrom, cleanTo]
      for (const r of sched) {
        const pd = String(r.period_date).slice(0, 10);
        if (pd >= cleanFrom && pd <= cleanTo) {
          cashRepaymentsCents += Number(r.principal_repayment_cents || 0);
          nonCashFeeAmortCents += Number(r.fee_amortization_cents || 0);
        }
      }

      // Closing carrying value & AASB 7 undiscounted maturity buckets as of cleanTo
      if (tr.status === 'ACTIVE') {
        let lastTo = null;
        let toFee = 0;
        for (const r of sched) {
          if (String(r.period_date).slice(0, 10) <= cleanTo) {
            lastTo = r;
            toFee += Number(r.fee_amortization_cents || 0);
          } else break;
        }
        const closePrin = lastTo ? Number(lastTo.closing_principal_cents) : tr.outstanding_principal_cents;
        const closeUnamort = Math.max(0, tr.establishment_fee_cents - toFee);
        totalCarryingValueCents += Math.max(0, closePrin - closeUnamort);

        for (const r of sched) {
          const pd = String(r.period_date).slice(0, 10);
          if (pd <= cleanTo) continue;
          const cf = Number(r.principal_repayment_cents || 0) + Number(r.interest_cents || 0);
          if (pd <= h1) lessThan1YearCents += cf;
          else if (pd <= h2) oneToTwoYearsCents += cf;
          else if (pd <= h5) twoToFiveYearsCents += cf;
          else overFiveYearsCents += cf;
        }
      }
    }

    const modRows = db
      .prepare(
        `SELECT m.pnl_gain_loss_cents AS pnl, m.fee_writeoff_cents AS feeWo
         FROM loan_modifications m
         JOIN loan_tranches t ON t.id = m.tranche_id
         JOIN loan_master_facilities f ON f.id = t.facility_id
         WHERE f.entity_id = ? AND f.ledger_id = ?
           AND m.effective_date >= ? AND m.effective_date <= ?`
      )
      .all(String(entityId), Number(ledgerId), cleanFrom, cleanTo);
    for (const m of modRows) {
      nonCashModPnlCents += Number(m.feeWo || 0) - Number(m.pnl || 0);
    }

    const totalUndiscountedCashFlowsCents =
      lessThan1YearCents + oneToTwoYearsCents + twoToFiveYearsCents + overFiveYearsCents;

    const facilities = db
      .prepare("SELECT id FROM loan_master_facilities WHERE entity_id = ? AND ledger_id = ? AND status = 'ACTIVE'")
      .all(String(entityId), Number(ledgerId))
      .map((r) => getMasterFacility(r.id));

    const leaseLiab = Math.max(0, Math.round(Number(leaseLiabilitiesCents || 0)));
    const cash = Math.max(0, Math.round(Number(unrestrictedCashCents || 0)));
    const grossDebtCents = totalCarryingValueCents + leaseLiab;
    const netDebtCents = grossDebtCents - cash;

    return {
      standards: ['AASB 7', 'AASB 107.44A', 'AASB 101'],
      fromDate: cleanFrom,
      toDate: cleanTo,
      entityId: String(entityId),
      ledgerId: Number(ledgerId),
      maturityAnalysisAasb7: {
        lessThan1YearCents,
        oneToTwoYearsCents,
        twoToFiveYearsCents,
        overFiveYearsCents,
        totalUndiscountedCashFlowsCents,
        totalCarryingValueCents,
        impliedFutureInterestAndFeesCents: totalUndiscountedCashFlowsCents - totalCarryingValueCents,
      },
      financingRollForwardAasb107: {
        openingBorrowingsCents,
        cashChanges: {
          drawdownsNetOfFeesCents: cashDrawdownsCents,
          principalRepaymentsCents: -cashRepaymentsCents,
          netCashFinancingCents: cashDrawdownsCents - cashRepaymentsCents,
        },
        nonCashChanges: {
          eirFeeAmortizationCents: nonCashFeeAmortCents,
          modificationAndExtinguishmentCents: nonCashModPnlCents,
          totalNonCashCents: nonCashFeeAmortCents + nonCashModPnlCents,
        },
        closingBorrowingsCents: totalCarryingValueCents,
      },
      facilityUtilizationSchedule: facilities.map((f) => ({
        facilityId: f.id,
        facilityCode: f.facilityCode,
        name: f.name,
        facilityType: f.facilityType,
        expiryDate: f.expiryDate,
        totalCommitmentCents: f.totalCommitmentCents,
        drawnPrincipalCents: f.drawnPrincipalCents,
        availableLimitCents: f.availableLimitCents,
        utilizationPct: f.utilizationPct,
      })),
      netDebtSummary: {
        borrowingsCarryingValueCents: totalCarryingValueCents,
        leaseLiabilitiesCents: leaseLiab,
        grossDebtCents,
        lessUnrestrictedCashCents: cash,
        netDebtCents,
      },
    };
  }

  return {
    getMasterFacility,
    createMasterFacility,
    setFacilityCovenantStatus,
    drawTranche,
    repayTranchePrincipal,
    accrueUndrawnCommitmentFee,
    reclassifyLoanLiabilities,
    applyLoanModification,
    getStatutoryDisclosurePack,
  };
}
