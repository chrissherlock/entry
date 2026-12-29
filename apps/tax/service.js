/**
 * Entry.Tax Core Service (`apps/tax/service.js`).
 *
 * Implements Loan Interest Redraw Tainting & Apportionment (ATO purpose-lot
 * deductibility), locked tax period enforcement (`423 TAX_PERIOD_LOCKED`),
 * period workpapers, and SHA-256 immutable accountant review packs.
 */

import crypto from 'node:crypto';
import { utcNowIso } from '../../packages/shared-runtime/index.js';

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

  const ALLOWED_TAX_PERIOD_TRANSITIONS = Object.freeze({
    OPEN: new Set(['REVIEW']),
    REVIEW: new Set(['OPEN', 'LODGED']),
    LODGED: new Set(['LOCKED']),
    LOCKED: new Set([]),
  });

  function setTaxPeriodStatus(taxPeriodId, status, { actorId = 'system', reason = '' } = {}) {
    const period = getTaxPeriod(taxPeriodId);
    if (!period) throw new TaxError(`Tax period "${taxPeriodId}" not found.`, 404, 'TAX_PERIOD_NOT_FOUND');
    const clean = String(status).toUpperCase();
    if (!['OPEN', 'REVIEW', 'LODGED', 'LOCKED'].includes(clean)) {
      throw new TaxError(`Invalid tax period status "${status}".`, 400, 'INVALID_TAX_PERIOD_STATUS');
    }
    if (period.status === clean) return period;
    const allowed = ALLOWED_TAX_PERIOD_TRANSITIONS[period.status] || new Set();
    if (!allowed.has(clean)) {
      const code = (period.status === 'LOCKED' || period.status === 'LODGED') ? 'TAX_PERIOD_LOCKED' : 'INVALID_TAX_PERIOD_TRANSITION';
      const httpStatus = (period.status === 'LOCKED' || period.status === 'LODGED') ? 423 : 409;
      throw new TaxError(
        `Cannot transition tax period "${taxPeriodId}" from ${period.status} to ${clean}. Use the audited reopen workflow for lodged or locked periods.`,
        httpStatus,
        code
      );
    }
    const now = utcNowIso();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE tax_periods SET status = ?, updated_at = ? WHERE tax_period_id = ?').run(
        clean,
        now,
        String(taxPeriodId)
      );
      db.prepare(
        `INSERT INTO tax_period_status_audit (tax_period_id, from_status, to_status, actor_id, reason, is_exceptional_reopen, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`
      ).run(String(taxPeriodId), period.status, clean, String(actorId || 'system').trim() || 'system', String(reason || '').trim(), now);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return getTaxPeriod(taxPeriodId);
  }

  function reopenTaxPeriod(taxPeriodId, { actorId, reason, hasReopenCapability = false } = {}) {
    if (hasReopenCapability !== true) {
      throw new TaxError('Reopening a lodged or locked tax period requires explicit tax-period reopen capability.', 403, 'TAX_REOPEN_FORBIDDEN');
    }
    const cleanActor = String(actorId || '').trim();
    const cleanReason = String(reason || '').trim();
    if (!cleanActor) throw new TaxError('actorId is required to reopen a tax period.', 400, 'TAX_REOPEN_ACTOR_REQUIRED');
    if (cleanReason.length < 10) throw new TaxError('Reopening a tax period requires a reason of at least 10 characters.', 400, 'TAX_REOPEN_REASON_REQUIRED');
    const period = getTaxPeriod(taxPeriodId);
    if (!period) throw new TaxError(`Tax period "${taxPeriodId}" not found.`, 404, 'TAX_PERIOD_NOT_FOUND');
    if (period.status !== 'LODGED' && period.status !== 'LOCKED') {
      throw new TaxError(`Tax period "${taxPeriodId}" is ${period.status} and does not require exceptional reopening.`, 409, 'INVALID_TAX_PERIOD_TRANSITION');
    }
    const now = utcNowIso();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `INSERT INTO tax_period_status_audit (tax_period_id, from_status, to_status, actor_id, reason, is_exceptional_reopen, created_at)
         VALUES (?, ?, 'OPEN', ?, ?, 1, ?)`
      ).run(String(taxPeriodId), period.status, cleanActor, cleanReason, now);
      db.prepare("UPDATE tax_periods SET status = 'OPEN', updated_at = ? WHERE tax_period_id = ?").run(now, String(taxPeriodId));
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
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
    if (period.status === 'LOCKED' || period.status === 'LODGED') {
      throw new TaxError(
        `Tax period "${taxPeriodId}" is ${period.status} and cannot be overwritten. Submit a period-adjustment record instead.`,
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

    const employeeVehicleGstAssessments = db.prepare(
      'SELECT a.*, d.approver_user_id, d.decision, d.rationale AS approval_rationale, d.decided_at ' +
      'FROM employee_vehicle_gst_component_assessments a LEFT JOIN employee_vehicle_gst_assessment_decisions d USING (assessment_id) WHERE book_id = ? AND tax_period_id = ? ORDER BY effective_date, assessment_id'
    ).all(period.bookId, period.taxPeriodId);
    const employeeVehicleFbtAssessments = db.prepare(
      'SELECT a.*, d.approver_user_id, d.decision, d.rationale AS approval_rationale, d.decided_at ' +
      'FROM employee_vehicle_fbt_assessments a LEFT JOIN employee_vehicle_fbt_assessment_decisions d USING (assessment_id) WHERE book_id = ? AND tax_period_id = ? ORDER BY employee_party_id, agreement_id, assessment_version'
    ).all(period.bookId, period.taxPeriodId);

    const warnings = [];
    for (const a of employeeVehicleGstAssessments) {
      if (a.outcome === 'REVIEW_REQUIRED' || a.decision !== 'APPROVED') warnings.push({ code: 'GST_ASSESSMENT_REVIEW_REQUIRED', assessmentId: a.assessmentId, agreementId: a.agreementId });
    }
    for (const a of employeeVehicleFbtAssessments) {
      if (a.taxTreatment === 'REVIEW_REQUIRED' || a.decision !== 'APPROVED') warnings.push({ code: 'FBT_ASSESSMENT_REVIEW_REQUIRED', assessmentId: a.assessmentId, agreementId: a.agreementId });
    }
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
      employeeVehicleGstAssessments,
      employeeVehicleFbtAssessments,
      warnings,
      readyForCleanSignOff: warnings.length === 0,
    };
  }

  function canonicalTaxValue(value) {
    if (Array.isArray(value)) return value.map(canonicalTaxValue);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalTaxValue(value[key])]));
    }
    return value;
  }

  function hashTaxPayload(input) {
    const payload = { ...input };
    delete payload.assessorUserId;
    return crypto.createHash('sha256').update(JSON.stringify(canonicalTaxValue(payload))).digest('hex');
  }

  function requireTaxText(value, field, max = 200) {
    const clean = String(value ?? '').trim();
    if (!clean || clean.length > max) throw new TaxError(field + ' is required and must be at most ' + max + ' characters.', 400, 'INVALID_EMPLOYEE_VEHICLE_TAX_INPUT');
    return clean;
  }

  function requireTaxInteger(value, field, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < min || number > max) {
      throw new TaxError(field + ' must be a safe integer within the permitted range.', 400, 'INVALID_EMPLOYEE_VEHICLE_TAX_INPUT');
    }
    return number;
  }

  function requireTaxEvidence(value, field) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length === 0) {
      throw new TaxError(field + ' must be a non-empty structured evidence object.', 400, 'EMPLOYEE_VEHICLE_TAX_EVIDENCE_REQUIRED');
    }
    return JSON.stringify(value);
  }

  function requireTaxSourceReferences(evidence, field) {
    const refs = evidence?.sourceReferences;
    if (!Array.isArray(refs) || refs.length === 0 ||
        refs.some((ref) => typeof ref !== 'string' || !ref.trim())) {
      throw new TaxError(field + ' must include one or more exact sourceReferences.', 400, 'TAX_RULE_SOURCE_REQUIRED');
    }
  }

  function assertTaxPeriodWritable(taxPeriodId, bookId, expectedTypes) {
    const period = getTaxPeriod(taxPeriodId);
    if (!period || String(period.bookId) !== String(bookId)) {
      throw new TaxError('Tax period not found in the requested book.', 404, 'TAX_PERIOD_NOT_FOUND');
    }
    if (!expectedTypes.includes(period.periodType)) {
      throw new TaxError('Tax period has an incompatible period type.', 409, 'TAX_PERIOD_TYPE_MISMATCH');
    }
    if (['LOCKED', 'LODGED'].includes(period.status)) {
      throw new TaxError('Tax period is locked or lodged; create a controlled adjustment in an open period.', 423, 'TAX_PERIOD_LOCKED');
    }
    return period;
  }

  function createEmployeeVehicleGstComponentAssessment(input = {}) {
    const bookId = requireTaxText(input.bookId || 'default', 'bookId');
    const period = assertTaxPeriodWritable(input.taxPeriodId, bookId, ['MONTHLY', 'QUARTERLY']);
    const idempotencyKey = requireTaxText(input.idempotencyKey, 'idempotencyKey');
    const payloadHash = hashTaxPayload(input);
    const prior = db.prepare(
      'SELECT assessment_id, payload_hash FROM employee_vehicle_gst_component_assessments WHERE book_id = ? AND idempotency_key = ?'
    ).get(bookId, idempotencyKey);
    if (prior) {
      if (prior.payload_hash !== payloadHash) throw new TaxError('Idempotency-Key was reused with a different GST component assessment.', 409, 'IDEMPOTENCY_CONFLICT');
      return { replayed: true, assessment: getEmployeeVehicleGstComponentAssessment(prior.assessment_id) };
    }

    const agreementId = requireTaxText(input.agreementId, 'agreementId');
    const profileId = requireTaxInteger(input.profileId, 'profileId', { min: 1 });
    const deedId = input.deedId === undefined || input.deedId === null ? null : requireTaxInteger(input.deedId, 'deedId', { min: 1 });
    const invoiceId = requireTaxText(input.invoiceId, 'invoiceId');
    const invoiceComponentId = requireTaxText(input.invoiceComponentId, 'invoiceComponentId');
    const arrangementType = requireTaxText(input.arrangementType, 'arrangementType').toUpperCase();
    const allowedArrangements = ['FULL_NOVATION', 'SPLIT_FULL_NOVATION', 'PARTIAL_NOVATION', 'REIMBURSEMENT'];
    if (!allowedArrangements.includes(arrangementType)) throw new TaxError('Unsupported employee-vehicle arrangement type for GST assessment.', 400, 'INVALID_GST_ARRANGEMENT');
    const componentType = requireTaxText(input.componentType, 'componentType').toUpperCase();
    const supplierGstRegistered = input.supplierGstRegistered;
    const claimantGstRegistered = input.claimantGstRegistered;
    const taxableSupplyToEmployer = input.taxableSupplyToEmployer;
    const purchaseOnBehalfOfEmployer = input.purchaseOnBehalfOfEmployer;
    const carLimitApplies = input.carLimitApplies;
    for (const [value, field] of [
      [supplierGstRegistered, 'supplierGstRegistered'],
      [claimantGstRegistered, 'claimantGstRegistered'],
      [taxableSupplyToEmployer, 'taxableSupplyToEmployer'],
      [purchaseOnBehalfOfEmployer, 'purchaseOnBehalfOfEmployer'],
      [carLimitApplies, 'carLimitApplies'],
    ]) {
      if (typeof value !== 'boolean') throw new TaxError(field + ' must be explicitly true or false.', 400, 'INVALID_EMPLOYEE_VEHICLE_TAX_INPUT');
    }
    const recipientPartyType = requireTaxText(input.recipientPartyType, 'recipientPartyType').toUpperCase();
    if (!['EMPLOYER', 'EMPLOYEE', 'ASSOCIATE', 'OTHER'].includes(recipientPartyType)) {
      throw new TaxError('Unsupported recipientPartyType.', 400, 'INVALID_EMPLOYEE_VEHICLE_TAX_INPUT');
    }
    const supplyTaxStatus = requireTaxText(input.supplyTaxStatus, 'supplyTaxStatus').toUpperCase();
    if (!['TAXABLE', 'GST_FREE', 'INPUT_TAXED', 'MIXED', 'UNKNOWN'].includes(supplyTaxStatus)) {
      throw new TaxError('Unsupported supplyTaxStatus.', 400, 'INVALID_EMPLOYEE_VEHICLE_TAX_INPUT');
    }
    const taxInvoiceStatus = requireTaxText(input.taxInvoiceStatus, 'taxInvoiceStatus').toUpperCase();
    if (!['HELD', 'WAIVER_APPLIES', 'NOT_REQUIRED', 'MISSING', 'DISPUTED'].includes(taxInvoiceStatus)) {
      throw new TaxError('Unsupported taxInvoiceStatus.', 400, 'INVALID_EMPLOYEE_VEHICLE_TAX_INPUT');
    }
    const creditablePurposeBps = requireTaxInteger(input.creditablePurposeBps, 'creditablePurposeBps', { max: 10000 });
    const inputTaxedActivityBps = requireTaxInteger(input.inputTaxedActivityBps, 'inputTaxedActivityBps', { max: 10000 });
    const invoiceGrossCents = requireTaxInteger(input.invoiceGrossCents, 'invoiceGrossCents');
    const invoiceGstCents = requireTaxInteger(input.invoiceGstCents, 'invoiceGstCents', { max: invoiceGrossCents });
    const assessedItcCents = requireTaxInteger(input.assessedItcCents, 'assessedItcCents', { max: invoiceGstCents });
    const assessmentOutcome = requireTaxText(input.assessmentOutcome, 'assessmentOutcome').toUpperCase();
    if (!['ELIGIBLE', 'PARTIAL', 'INELIGIBLE', 'REVIEW_REQUIRED'].includes(assessmentOutcome)) {
      throw new TaxError('Unsupported GST assessment outcome.', 400, 'INVALID_GST_ASSESSMENT_OUTCOME');
    }
    const carLimitGstCapCents = carLimitApplies
      ? requireTaxInteger(input.carLimitGstCapCents, 'carLimitGstCapCents', { max: invoiceGstCents })
      : null;
    const effectiveDate = requireTaxText(input.effectiveDate, 'effectiveDate');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) || Number.isNaN(Date.parse(effectiveDate + 'T00:00:00Z')) || new Date(effectiveDate + 'T00:00:00Z').toISOString().slice(0, 10) !== effectiveDate) {
      throw new TaxError('effectiveDate must be YYYY-MM-DD.', 400, 'INVALID_EMPLOYEE_VEHICLE_TAX_INPUT');
    }
    if (effectiveDate < period.startDate || effectiveDate > period.endDate) {
      throw new TaxError('GST component effectiveDate must fall inside its tax period.', 409, 'TAX_PERIOD_DATE_MISMATCH');
    }
    if (assessedItcCents > 0 && (!String(input.taxInvoiceRecipient || '').trim() || !String(input.taxInvoiceReference || '').trim())) {
      throw new TaxError('A claimed GST credit requires the tax-invoice recipient and invoice/waiver reference to be identified.', 422, 'GST_TAX_INVOICE_IDENTITY_REQUIRED');
    }
    if (assessedItcCents > 0 && ['FULL_NOVATION', 'SPLIT_FULL_NOVATION'].includes(arrangementType) &&
        (!taxableSupplyToEmployer || recipientPartyType !== 'EMPLOYER')) {
      throw new TaxError('Full and split-full novation GST credits require the employer to be evidenced as the supply recipient.', 422, 'GST_RECIPIENT_MISMATCH');
    }
    requireTaxSourceReferences(input.evidence, 'GST component evidence');
    const evidenceJson = requireTaxEvidence(input.evidence, 'GST component evidence');
    const rationale = requireTaxText(input.rationale, 'rationale', 2000);
    const ruleVersion = requireTaxText(input.ruleVersion, 'ruleVersion');
    const assessorUserId = requireTaxText(input.assessorUserId, 'assessorUserId');
    if (taxInvoiceStatus === 'WAIVER_APPLIES' &&
        !['FULL_NOVATION', 'SPLIT_FULL_NOVATION'].includes(arrangementType)) {
      throw new TaxError('The Novated vehicle tax-invoice waiver is limited to qualifying full or split-full novation cases.', 422, 'GST_TAX_INVOICE_WAIVER_SCOPE');
    }
    if (taxInvoiceStatus === 'WAIVER_APPLIES' && recipientPartyType !== 'EMPLOYER') {
      throw new TaxError('A Novated vehicle tax-invoice waiver assessment must identify the employer as recipient.', 422, 'GST_TAX_INVOICE_RECIPIENT_REQUIRED');
    }
    const canSupportCredit = supplierGstRegistered && claimantGstRegistered &&
      ['TAXABLE', 'MIXED'].includes(supplyTaxStatus) &&
      ['HELD', 'WAIVER_APPLIES'].includes(taxInvoiceStatus) &&
      (recipientPartyType === 'EMPLOYER' || purchaseOnBehalfOfEmployer) &&
      (arrangementType !== 'PARTIAL_NOVATION' || taxableSupplyToEmployer) &&
      (arrangementType !== 'REIMBURSEMENT' || purchaseOnBehalfOfEmployer) &&
      creditablePurposeBps > 0 && inputTaxedActivityBps < 10000;
    if (assessedItcCents > 0 && !canSupportCredit) {
      throw new TaxError('The supplied recipient, taxable-supply, tax-invoice and creditable-purpose facts do not support a GST credit.', 422, 'GST_CREDIT_EVIDENCE_INSUFFICIENT');
    }
    if (assessmentOutcome === 'INELIGIBLE' || assessmentOutcome === 'REVIEW_REQUIRED') {
      if (assessedItcCents !== 0) throw new TaxError('Ineligible or review-required GST assessments cannot claim an input tax credit.', 422, 'GST_CREDIT_BLOCKED');
    } else if (assessedItcCents <= 0) {
      throw new TaxError('An eligible or partial GST assessment requires an explicitly assessed positive credit amount.', 422, 'GST_CREDIT_AMOUNT_REQUIRED');
    }
    if (assessmentOutcome === 'ELIGIBLE' && assessedItcCents !== invoiceGstCents && !carLimitApplies && creditablePurposeBps === 10000 && inputTaxedActivityBps === 0) {
      throw new TaxError('A partial credit must be classified PARTIAL, not ELIGIBLE.', 422, 'GST_ASSESSMENT_OUTCOME_MISMATCH');
    }
    if (assessmentOutcome === 'PARTIAL' && assessedItcCents >= invoiceGstCents && invoiceGstCents > 0) {
      throw new TaxError('A PARTIAL assessment must be less than the invoice GST amount.', 422, 'GST_ASSESSMENT_OUTCOME_MISMATCH');
    }
    const assessmentId = 'evgst_' + crypto.randomBytes(8).toString('hex');
    db.prepare(`
      INSERT INTO employee_vehicle_gst_component_assessments (
        assessment_id, idempotency_key, book_id, tax_period_id, agreement_id, profile_id, deed_id,
        invoice_id, invoice_component_id, arrangement_type, component_type, supplier_gst_registered,
        recipient_party_type, claimant_gst_registered, supply_tax_status, tax_invoice_status,
        tax_invoice_recipient, tax_invoice_reference, taxable_supply_to_employer,
        purchase_on_behalf_of_employer, creditable_purpose_bps, input_taxed_activity_bps,
        invoice_gross_cents, invoice_gst_cents, car_limit_applies, car_limit_gst_cap_cents,
        assessment_outcome, assessed_itc_cents, effective_date, rule_version, evidence_json,
        rationale, assessor_user_id, payload_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      assessmentId, idempotencyKey, bookId, period.taxPeriodId, agreementId, profileId, deedId,
      invoiceId, invoiceComponentId, arrangementType, componentType, supplierGstRegistered ? 1 : 0,
      recipientPartyType, claimantGstRegistered ? 1 : 0, supplyTaxStatus, taxInvoiceStatus,
      String(input.taxInvoiceRecipient || ''), String(input.taxInvoiceReference || ''),
      taxableSupplyToEmployer ? 1 : 0, purchaseOnBehalfOfEmployer ? 1 : 0,
      creditablePurposeBps, inputTaxedActivityBps, invoiceGrossCents, invoiceGstCents,
      carLimitApplies ? 1 : 0, carLimitGstCapCents, assessmentOutcome, assessedItcCents,
      effectiveDate, ruleVersion, evidenceJson, rationale, assessorUserId, payloadHash
    );
    return { replayed: false, assessment: getEmployeeVehicleGstComponentAssessment(assessmentId) };
  }

  function getEmployeeVehicleGstComponentAssessment(assessmentId) {
    return db.prepare(
      'SELECT a.*, d.approver_user_id, d.decision, d.rationale AS approval_rationale, d.decided_at ' +
      'FROM employee_vehicle_gst_component_assessments a LEFT JOIN employee_vehicle_gst_assessment_decisions d ' +
      'ON d.assessment_id = a.assessment_id WHERE a.assessment_id = ?'
    ).get(String(assessmentId)) || null;
  }

  function decideEmployeeVehicleGstComponentAssessment(assessmentId, input = {}) {
    const assessment = getEmployeeVehicleGstComponentAssessment(assessmentId);
    if (!assessment) throw new TaxError('GST component assessment not found.', 404, 'GST_ASSESSMENT_NOT_FOUND');
    assertTaxPeriodWritable(assessment.tax_period_id, assessment.book_id, ['MONTHLY', 'QUARTERLY']);
    const approver = requireTaxText(input.approverUserId, 'approverUserId');
    const decision = requireTaxText(input.decision, 'decision').toUpperCase();
    const rationale = requireTaxText(input.rationale, 'rationale', 2000);
    if (approver === assessment.assessor_user_id) throw new TaxError('The assessor cannot approve their own GST assessment.', 403, 'SELF_APPROVAL_FORBIDDEN');
    if (!['APPROVED', 'REJECTED'].includes(decision)) throw new TaxError('Decision must be APPROVED or REJECTED.', 400, 'INVALID_TAX_DECISION');
    if (assessment.assessment_outcome === 'REVIEW_REQUIRED' && decision === 'APPROVED') {
      throw new TaxError('A review-required GST assessment cannot be approved as an eligible credit.', 409, 'GST_ASSESSMENT_REVIEW_REQUIRED');
    }
    try {
      db.prepare('INSERT INTO employee_vehicle_gst_assessment_decisions (assessment_id, approver_user_id, decision, rationale) VALUES (?, ?, ?, ?)')
        .run(assessment.assessment_id, approver, decision, rationale);
    } catch (error) {
      if (/UNIQUE constraint/.test(String(error.message))) throw new TaxError('GST assessment already has an immutable decision.', 409, 'TAX_DECISION_EXISTS');
      throw error;
    }
    return getEmployeeVehicleGstComponentAssessment(assessmentId);
  }

  function createEmployeeVehicleFbtAssessment(input = {}) {
    const bookId = requireTaxText(input.bookId || 'default', 'bookId');
    const period = assertTaxPeriodWritable(input.taxPeriodId, bookId, ['FBT_YEAR']);
    const idempotencyKey = requireTaxText(input.idempotencyKey, 'idempotencyKey');
    const payloadHash = hashTaxPayload(input);
    const prior = db.prepare(
      'SELECT assessment_id, payload_hash FROM employee_vehicle_fbt_assessments WHERE book_id = ? AND idempotency_key = ?'
    ).get(bookId, idempotencyKey);
    if (prior) {
      if (prior.payload_hash !== payloadHash) throw new TaxError('Idempotency-Key was reused with a different FBT assessment.', 409, 'IDEMPOTENCY_CONFLICT');
      return { replayed: true, assessment: getEmployeeVehicleFbtAssessment(prior.assessment_id) };
    }
    if (!/^\d{4}-\d{2}$/.test(String(input.fbtYear || ''))) throw new TaxError('fbtYear must use YYYY-YY format.', 400, 'INVALID_FBT_YEAR');
    const fbtYear = String(input.fbtYear);
    const expectedYear = Number(fbtYear.slice(0, 4));
    if (period.startDate !== expectedYear + '-04-01' || period.endDate !== (expectedYear + 1) + '-03-31') {
      throw new TaxError('The FBT tax period must cover 1 April through 31 March for the stated FBT year.', 409, 'FBT_PERIOD_MISMATCH');
    }
    const agreementId = requireTaxText(input.agreementId, 'agreementId');
    const profileId = requireTaxInteger(input.profileId, 'profileId', { min: 1 });
    const deedId = input.deedId === undefined || input.deedId === null ? null : requireTaxInteger(input.deedId, 'deedId', { min: 1 });
    const employeePartyId = requireTaxText(input.employeePartyId, 'employeePartyId');
    const benefitCategory = requireTaxText(input.benefitCategory, 'benefitCategory').toUpperCase();
    if (!['CAR', 'PROPERTY', 'RESIDUAL', 'EXEMPT_EV', 'OTHER'].includes(benefitCategory)) throw new TaxError('Unsupported FBT benefit category.', 400, 'INVALID_FBT_BENEFIT_CATEGORY');
    const taxTreatment = requireTaxText(input.taxTreatment, 'taxTreatment').toUpperCase();
    if (!['TAXABLE', 'EXEMPT', 'NO_BENEFIT', 'REVIEW_REQUIRED'].includes(taxTreatment)) throw new TaxError('Unsupported FBT tax treatment.', 400, 'INVALID_FBT_TREATMENT');
    const valuationMethod = requireTaxText(input.valuationMethod, 'valuationMethod').toUpperCase();
    if (!['STATUTORY_FORMULA', 'OPERATING_COST', 'EXEMPT', 'OTHER', 'NOT_ASSESSED'].includes(valuationMethod)) throw new TaxError('Unsupported FBT valuation method.', 400, 'INVALID_FBT_METHOD');
    const grossTaxableValueCents = requireTaxInteger(input.grossTaxableValueCents, 'grossTaxableValueCents');
    const taxableValueCents = requireTaxInteger(input.taxableValueCents, 'taxableValueCents');
    const employeeContributionCents = requireTaxInteger(input.employeeContributionCents, 'employeeContributionCents');
    const preTaxSacrificeCents = requireTaxInteger(input.preTaxSacrificeCents, 'preTaxSacrificeCents');
    const postTaxRecipientContributionCents = requireTaxInteger(input.postTaxRecipientContributionCents, 'postTaxRecipientContributionCents');
    const fbtPayableCents = requireTaxInteger(input.fbtPayableCents, 'fbtPayableCents');
    const rfbaTaxableValueCents = requireTaxInteger(input.rfbaTaxableValueCents, 'rfbaTaxableValueCents');
    if (taxableValueCents > grossTaxableValueCents) throw new TaxError('Net taxable value cannot exceed gross taxable value.', 422, 'FBT_VALUE_MISMATCH');
    if (taxTreatment === 'NO_BENEFIT' && (grossTaxableValueCents || taxableValueCents || rfbaTaxableValueCents || fbtPayableCents)) {
      throw new TaxError('NO_BENEFIT must have zero taxable value, RFBA input and FBT payable.', 422, 'FBT_VALUE_MISMATCH');
    }
    if (taxTreatment === 'EXEMPT' && fbtPayableCents !== 0) throw new TaxError('An exempt benefit cannot have FBT payable.', 422, 'FBT_VALUE_MISMATCH');
    if (taxTreatment === 'REVIEW_REQUIRED' && fbtPayableCents !== 0) throw new TaxError('A review-required assessment cannot post FBT payable.', 422, 'FBT_ASSESSMENT_REVIEW_REQUIRED');
    if (taxTreatment === 'TAXABLE' && !['STATUTORY_FORMULA', 'OPERATING_COST'].includes(valuationMethod)) {
      throw new TaxError('A taxable car assessment requires a statutory formula or operating cost valuation method.', 422, 'FBT_METHOD_REQUIRED');
    }
    const fbtRateBps = input.fbtRateBps === undefined || input.fbtRateBps === null ? null : requireTaxInteger(input.fbtRateBps, 'fbtRateBps', { max: 10000 });
    const grossUpType = input.grossUpType === undefined || input.grossUpType === null ? null : requireTaxText(input.grossUpType, 'grossUpType').toUpperCase();
    if (grossUpType !== null && !['TYPE_1', 'TYPE_2', 'NOT_APPLICABLE'].includes(grossUpType)) throw new TaxError('Unsupported gross-up type.', 400, 'INVALID_FBT_GROSS_UP');
    const grossUpRateScaled = input.grossUpRateScaled === undefined || input.grossUpRateScaled === null ? null : requireTaxInteger(input.grossUpRateScaled, 'grossUpRateScaled');
    if (taxTreatment === 'TAXABLE' && (fbtRateBps === null || fbtRateBps <= 0 || !grossUpType || grossUpType === 'NOT_APPLICABLE' || grossUpRateScaled === null || grossUpRateScaled <= 0)) {
      throw new TaxError('Taxable FBT requires explicit effective-dated FBT and gross-up rates.', 400, 'FBT_RULE_EVIDENCE_REQUIRED');
    }
    const heldFrom = input.heldFrom ? requireTaxText(input.heldFrom, 'heldFrom') : null;
    const heldTo = input.heldTo ? requireTaxText(input.heldTo, 'heldTo') : null;
    for (const [date, field] of [[heldFrom, 'heldFrom'], [heldTo, 'heldTo']]) {
      if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date + 'T00:00:00Z')) || new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date)) {
        throw new TaxError(field + ' must be a valid YYYY-MM-DD date.', 400, 'INVALID_FBT_DATES');
      }
    }
    if (heldFrom && heldTo && heldFrom > heldTo) throw new TaxError('heldFrom must not be after heldTo.', 400, 'INVALID_FBT_DATES');
    if ((heldFrom && (heldFrom < period.startDate || heldFrom > period.endDate)) ||
        (heldTo && (heldTo < period.startDate || heldTo > period.endDate))) {
      throw new TaxError('FBT holding dates must fall inside the FBT year.', 409, 'FBT_PERIOD_MISMATCH');
    }
    requireTaxSourceReferences(input.evidence, 'FBT evidence');
    const evidenceJson = requireTaxEvidence(input.evidence, 'FBT evidence');
    const calculationInputsJson = requireTaxEvidence(input.calculationInputs, 'FBT calculationInputs');
    const calculationOutputsJson = requireTaxEvidence(input.calculationOutputs, 'FBT calculationOutputs');
    const rationale = requireTaxText(input.rationale, 'rationale', 2000);
    const calculationVersion = requireTaxText(input.calculationVersion, 'calculationVersion');
    const ruleVersion = requireTaxText(input.ruleVersion, 'ruleVersion');
    const assessorUserId = requireTaxText(input.assessorUserId, 'assessorUserId');
    const assessmentVersion = Number(db.prepare(
      'SELECT COALESCE(MAX(assessment_version), 0) AS version FROM employee_vehicle_fbt_assessments WHERE book_id = ? AND agreement_id = ? AND fbt_year = ?'
    ).get(bookId, agreementId, fbtYear).version) + 1;
    const assessmentId = 'evfbt_' + crypto.randomBytes(8).toString('hex');
    db.prepare(`
      INSERT INTO employee_vehicle_fbt_assessments (
        assessment_id, idempotency_key, book_id, tax_period_id, agreement_id, profile_id, deed_id,
        employee_party_id, fbt_year, assessment_version, benefit_category, tax_treatment, valuation_method,
        held_from, held_to, gross_taxable_value_cents, taxable_value_cents, employee_contribution_cents,
        pre_tax_sacrifice_cents, post_tax_recipient_contribution_cents, fbt_rate_bps, gross_up_type,
        gross_up_rate_scaled, fbt_payable_cents, rfba_taxable_value_cents, calculation_version,
        rule_version, calculation_inputs_json, calculation_outputs_json, evidence_json, rationale, assessor_user_id, payload_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      assessmentId, idempotencyKey, bookId, period.taxPeriodId, agreementId, profileId, deedId,
      employeePartyId, fbtYear, assessmentVersion, benefitCategory, taxTreatment, valuationMethod,
      heldFrom, heldTo, grossTaxableValueCents, taxableValueCents, employeeContributionCents,
      preTaxSacrificeCents, postTaxRecipientContributionCents, fbtRateBps, grossUpType,
      grossUpRateScaled, fbtPayableCents, rfbaTaxableValueCents, calculationVersion,
      ruleVersion, calculationInputsJson, calculationOutputsJson, evidenceJson, rationale, assessorUserId, payloadHash
    );
    return { replayed: false, assessment: getEmployeeVehicleFbtAssessment(assessmentId) };
  }

  function getEmployeeVehicleFbtAssessment(assessmentId) {
    return db.prepare(
      'SELECT a.*, d.approver_user_id, d.decision, d.rationale AS approval_rationale, d.decided_at ' +
      'FROM employee_vehicle_fbt_assessments a LEFT JOIN employee_vehicle_fbt_assessment_decisions d ' +
      'ON d.assessment_id = a.assessment_id WHERE a.assessment_id = ?'
    ).get(String(assessmentId)) || null;
  }

  function decideEmployeeVehicleFbtAssessment(assessmentId, input = {}) {
    const assessment = getEmployeeVehicleFbtAssessment(assessmentId);
    if (!assessment) throw new TaxError('FBT assessment not found.', 404, 'FBT_ASSESSMENT_NOT_FOUND');
    assertTaxPeriodWritable(assessment.tax_period_id, assessment.book_id, ['FBT_YEAR']);
    const approver = requireTaxText(input.approverUserId, 'approverUserId');
    const decision = requireTaxText(input.decision, 'decision').toUpperCase();
    const rationale = requireTaxText(input.rationale, 'rationale', 2000);
    if (approver === assessment.assessor_user_id) throw new TaxError('The assessor cannot approve their own FBT assessment.', 403, 'SELF_APPROVAL_FORBIDDEN');
    if (!['APPROVED', 'REJECTED'].includes(decision)) throw new TaxError('Decision must be APPROVED or REJECTED.', 400, 'INVALID_TAX_DECISION');
    if (assessment.tax_treatment === 'REVIEW_REQUIRED' && decision === 'APPROVED') {
      throw new TaxError('A review-required FBT assessment cannot be approved.', 409, 'FBT_ASSESSMENT_REVIEW_REQUIRED');
    }
    try {
      db.prepare('INSERT INTO employee_vehicle_fbt_assessment_decisions (assessment_id, approver_user_id, decision, rationale) VALUES (?, ?, ?, ?)')
        .run(assessment.assessment_id, approver, decision, rationale);
    } catch (error) {
      if (/UNIQUE constraint/.test(String(error.message))) throw new TaxError('FBT assessment already has an immutable decision.', 409, 'TAX_DECISION_EXISTS');
      throw error;
    }
    return getEmployeeVehicleFbtAssessment(assessmentId);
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
    reopenTaxPeriod,
    ingestLoanInterestSummary,
    createEmployeeVehicleGstComponentAssessment,
    getEmployeeVehicleGstComponentAssessment,
    decideEmployeeVehicleGstComponentAssessment,
    createEmployeeVehicleFbtAssessment,
    getEmployeeVehicleFbtAssessment,
    decideEmployeeVehicleFbtAssessment,
    getPeriodWorkpaper,
    generateReviewPack,
  };
}
