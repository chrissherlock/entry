/**
 * Entry.Tax Core Service (`apps/tax/service.js`).
 *
 * Implements Loan Interest Redraw Tainting & Apportionment (ATO purpose-lot
 * deductibility), locked tax period enforcement (`423 TAX_PERIOD_LOCKED`),
 * period workpapers, and SHA-256 immutable accountant review packs.
 */

import crypto from 'node:crypto';
import { utcNowIso } from '../../src/models/ledger/db.js';

export class TaxError extends Error {
  constructor(message, status = 400, code = 'TAX_ERROR', details = null) {
    super(message);
    this.name = 'TaxError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function roundHalfUpBigInt(num, den) {
  const neg = num < 0n;
  const abs = neg ? -num : num;
  const q = abs / den;
  const r = abs % den;
  const out = r * 2n >= den ? q + 1n : q;
  return neg ? -out : out;
}

/**
 * Pure Purpose-Based Loan Interest Redraw Deductibility & Apportionment Calculator.
 * - Redraws are treated as new borrowings governed by purpose tag (`DEDUCTIBLE_INCOME`,
 *   `NON_DEDUCTIBLE_PRIVATE`, `UNCLASSIFIED_NEEDS_RESEARCH`).
 * - Reversed bank erroneous transfers (`isReversedBankError: true`) are excluded from
 *   permanent purpose-lot tainting.
 * - Offset account cash movements do NOT create redraw lots.
 */
export function computeLoanRedrawDeductibility({
  totalAccruedInterestCents = 0,
  purposeLots = [], // [{ amountCents, purposeTag, isReversedBankError }]
} = {}) {
  const totalInt = Math.max(0, Math.round(Number(totalAccruedInterestCents || 0)));
  let deductibleBalanceCents = 0;
  let nonDeductibleBalanceCents = 0;
  let unclassifiedBalanceCents = 0;
  let redrawEventsCount = 0;
  let unverifiedRedrawCents = 0;

  for (const lot of purposeLots || []) {
    if (lot.isReversedBankError) continue; // Bank error reversed -> never permanently taints purpose lots
    const amt = Math.max(0, Math.round(Number(lot.amountCents || 0)));
    if (lot.isRedraw) redrawEventsCount += 1;
    const tag = String(lot.purposeTag || 'UNCLASSIFIED_NEEDS_RESEARCH').toUpperCase();
    if (tag === 'DEDUCTIBLE_INCOME') {
      deductibleBalanceCents += amt;
    } else if (tag === 'NON_DEDUCTIBLE_PRIVATE') {
      nonDeductibleBalanceCents += amt;
    } else {
      unclassifiedBalanceCents += amt;
      if (lot.isRedraw) unverifiedRedrawCents += amt;
    }
  }

  const totalBalance = deductibleBalanceCents + nonDeductibleBalanceCents + unclassifiedBalanceCents;
  if (totalBalance === 0 || totalInt === 0) {
    return {
      totalAccruedInterestCents: totalInt,
      deductibleInterestCents: 0,
      nonDeductibleInterestCents: 0,
      unclassifiedInterestCents: totalInt,
      activeDeductibleRatioBps: 0,
      redrawEventsCount,
      unverifiedRedrawCents,
    };
  }

  const activeDeductibleRatioBps = Number(
    roundHalfUpBigInt(BigInt(deductibleBalanceCents) * 10000n, BigInt(totalBalance))
  );
  const deductibleInterestCents = Number(
    roundHalfUpBigInt(BigInt(totalInt) * BigInt(deductibleBalanceCents), BigInt(totalBalance))
  );
  const nonDeductibleInterestCents = Number(
    roundHalfUpBigInt(BigInt(totalInt) * BigInt(nonDeductibleBalanceCents), BigInt(totalBalance))
  );
  // Exact conservation: remainder goes to unclassified if present, else non-deductible
  const allocated = deductibleInterestCents + nonDeductibleInterestCents;
  const unclassifiedInterestCents =
    unclassifiedBalanceCents > 0 ? Math.max(0, totalInt - allocated) : 0;
  const adjustedNonDeductible =
    unclassifiedBalanceCents === 0 ? totalInt - deductibleInterestCents : nonDeductibleInterestCents;

  return {
    totalAccruedInterestCents: totalInt,
    deductibleInterestCents,
    nonDeductibleInterestCents: adjustedNonDeductible,
    unclassifiedInterestCents,
    activeDeductibleRatioBps,
    redrawEventsCount,
    unverifiedRedrawCents,
  };
}

export function createTaxService(db) {
  function createTaxPeriod({
    taxPeriodId = null,
    bookId = 'default',
    periodType = 'QUARTERLY',
    startDate,
    endDate,
    status = 'OPEN',
  } = {}) {
    const id = taxPeriodId || `tp_${crypto.randomBytes(4).toString('hex')}`;
    const now = utcNowIso();
    db.prepare(`
      INSERT INTO tax_periods (tax_period_id, book_id, period_type, start_date, end_date, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      String(bookId),
      String(periodType).toUpperCase(),
      String(startDate).slice(0, 10),
      String(endDate).slice(0, 10),
      String(status).toUpperCase(),
      now,
      now
    );
    return getTaxPeriod(id);
  }

  function getTaxPeriod(taxPeriodId) {
    return (
      db
        .prepare(`
          SELECT tax_period_id AS taxPeriodId, book_id AS bookId, period_type AS periodType,
                 start_date AS startDate, end_date AS endDate, status,
                 created_at AS createdAt, updated_at AS updatedAt
          FROM tax_periods WHERE tax_period_id = ?
        `)
        .get(String(taxPeriodId)) || null
    );
  }

  function setTaxPeriodStatus(taxPeriodId, status) {
    const period = getTaxPeriod(taxPeriodId);
    if (!period) throw new TaxError(`Tax period "${taxPeriodId}" not found.`, 404, 'TAX_PERIOD_NOT_FOUND');
    const clean = String(status).toUpperCase();
    if (!['OPEN', 'REVIEW', 'LODGED', 'LOCKED'].includes(clean)) {
      throw new TaxError(`Invalid tax period status "${status}".`, 400, 'INVALID_TAX_PERIOD_STATUS');
    }
    db.prepare('UPDATE tax_periods SET status = ?, updated_at = ? WHERE tax_period_id = ?').run(
      clean,
      utcNowIso(),
      String(taxPeriodId)
    );
    return getTaxPeriod(taxPeriodId);
  }

  function ingestLoanInterestSummary({
    bookId = 'default',
    facilityId,
    taxPeriodId,
    idempotencyKey = null,
    totalAccruedInterestCents = 0,
    purposeLots = [],
    requestId = '',
  } = {}) {
    const period = getTaxPeriod(taxPeriodId);
    if (!period) throw new TaxError(`Tax period "${taxPeriodId}" not found.`, 404, 'TAX_PERIOD_NOT_FOUND');
    if (period.status === 'LOCKED') {
      throw new TaxError(
        `Tax period "${taxPeriodId}" is LOCKED and cannot be overwritten. Submit a period-adjustment record instead.`,
        423,
        'TAX_PERIOD_LOCKED'
      );
    }

    if (idempotencyKey) {
      const existing = db
        .prepare('SELECT summary_id AS summaryId FROM loan_interest_tax_summaries WHERE idempotency_key = ?')
        .get(String(idempotencyKey));
      if (existing) {
        return {
          replayed: true,
          summary: getLoanInterestSummary(existing.summaryId),
        };
      }
    }

    const calc = computeLoanRedrawDeductibility({ totalAccruedInterestCents, purposeLots });
    const snapshotHash = crypto
      .createHash('sha256')
      .update(JSON.stringify({ facilityId, taxPeriodId, totalAccruedInterestCents, purposeLots }))
      .digest('hex');

    const summaryId = `tis_${crypto.randomBytes(6).toString('hex')}`;
    db.prepare(`
      INSERT INTO loan_interest_tax_summaries (
        summary_id, book_id, facility_id, tax_period_id, idempotency_key,
        total_accrued_interest_cents, deductible_interest_cents,
        non_deductible_interest_cents, unclassified_interest_cents,
        active_deductible_ratio_bps, redraw_events_count, unverified_redraw_cents,
        source_snapshot_hash, request_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      summaryId,
      String(bookId),
      String(facilityId),
      String(taxPeriodId),
      idempotencyKey ? String(idempotencyKey) : null,
      calc.totalAccruedInterestCents,
      calc.deductibleInterestCents,
      calc.nonDeductibleInterestCents,
      calc.unclassifiedInterestCents,
      calc.activeDeductibleRatioBps,
      calc.redrawEventsCount,
      calc.unverifiedRedrawCents,
      snapshotHash,
      String(requestId || '')
    );

    return {
      replayed: false,
      summary: getLoanInterestSummary(summaryId),
    };
  }

  function getLoanInterestSummary(summaryId) {
    return (
      db
        .prepare(`
          SELECT summary_id AS summaryId, book_id AS bookId, facility_id AS facilityId,
                 tax_period_id AS taxPeriodId, total_accrued_interest_cents AS totalAccruedInterestCents,
                 deductible_interest_cents AS deductibleInterestCents,
                 non_deductible_interest_cents AS nonDeductibleInterestCents,
                 unclassified_interest_cents AS unclassifiedInterestCents,
                 active_deductible_ratio_bps AS activeDeductibleRatioBps,
                 redraw_events_count AS redrawEventsCount,
                 unverified_redraw_cents AS unverifiedRedrawCents,
                 source_snapshot_hash AS sourceSnapshotHash, request_id AS requestId
          FROM loan_interest_tax_summaries WHERE summary_id = ?
        `)
        .get(String(summaryId)) || null
    );
  }

  function getPeriodWorkpaper(taxPeriodId) {
    const period = getTaxPeriod(taxPeriodId);
    if (!period) throw new TaxError(`Tax period "${taxPeriodId}" not found.`, 404, 'TAX_PERIOD_NOT_FOUND');

    const loanSummaries = db
      .prepare(`
        SELECT summary_id AS summaryId, facility_id AS facilityId,
               total_accrued_interest_cents AS totalAccruedInterestCents,
               deductible_interest_cents AS deductibleInterestCents,
               non_deductible_interest_cents AS nonDeductibleInterestCents,
               unclassified_interest_cents AS unclassifiedInterestCents,
               active_deductible_ratio_bps AS activeDeductibleRatioBps,
               unverified_redraw_cents AS unverifiedRedrawCents,
               source_snapshot_hash AS sourceSnapshotHash
        FROM loan_interest_tax_summaries
        WHERE tax_period_id = ?
        ORDER BY created_at ASC
      `)
      .all(String(taxPeriodId));

    const warnings = [];
    for (const s of loanSummaries) {
      if (s.unclassifiedInterestCents > 0 || s.unverifiedRedrawCents > 0) {
        warnings.push({
          code: 'UNCLASSIFIED_NEEDS_RESEARCH',
          facilityId: s.facilityId,
          unclassifiedInterestCents: s.unclassifiedInterestCents,
          unverifiedRedrawCents: s.unverifiedRedrawCents,
        });
      }
    }

    return {
      period,
      totals: {
        totalAccruedInterestCents: loanSummaries.reduce((a, s) => a + s.totalAccruedInterestCents, 0),
        deductibleInterestCents: loanSummaries.reduce((a, s) => a + s.deductibleInterestCents, 0),
        nonDeductibleInterestCents: loanSummaries.reduce((a, s) => a + s.nonDeductibleInterestCents, 0),
        unclassifiedInterestCents: loanSummaries.reduce((a, s) => a + s.unclassifiedInterestCents, 0),
      },
      loanSummaries,
      warnings,
      readyForCleanSignOff: warnings.length === 0,
    };
  }

  function generateReviewPack({ taxPeriodId, evidenceDocIds = [], createdBy = 'system', requestId = '' } = {}) {
    const workpaper = getPeriodWorkpaper(taxPeriodId);
    const serialized = JSON.stringify(workpaper);
    const packSha256 = crypto.createHash('sha256').update(serialized).digest('hex');
    const reviewPackId = `trp_${crypto.randomBytes(6).toString('hex')}`;
    db.prepare(`
      INSERT INTO tax_review_packs (
        review_pack_id, book_id, tax_period_id, workpaper_json,
        pack_sha256, evidence_doc_ids, request_id, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      reviewPackId,
      workpaper.period.bookId,
      workpaper.period.taxPeriodId,
      serialized,
      packSha256,
      JSON.stringify(evidenceDocIds || []),
      String(requestId || ''),
      String(createdBy || 'system')
    );
    return {
      reviewPackId,
      bookId: workpaper.period.bookId,
      taxPeriodId: workpaper.period.taxPeriodId,
      packSha256,
      evidenceDocIds: evidenceDocIds || [],
      requestId: String(requestId || ''),
      workpaper,
    };
  }

  return {
    createTaxPeriod,
    getTaxPeriod,
    setTaxPeriodStatus,
    ingestLoanInterestSummary,
    getPeriodWorkpaper,
    generateReviewPack,
  };
}
