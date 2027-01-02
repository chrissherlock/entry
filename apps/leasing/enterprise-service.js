/**
 * Enterprise Leasing Domain Service (`apps/leasing/enterprise-service.js`):
 * - RBAC & SoD role assignments & approval logs
 * - Credit underwriting & watch-list reviews
 * - AASB 16 / IFRS 16 & ASC 842 classification, schedule persistence & CPI resets
 * - Compliance documents (UCC-1, PPSR, Insurance 30-day suspense alerts)
 * - Delinquency aging (`0-30`, `31-60`, `61-90`, `90+`, `180+`) & Securitization pools
 * - Novated Lease Extension (`NOVATED_PACKAGING`): Deeds of Novation, pre-tax/post-tax ECM
 *   schedules, running-cost packaging pool ledger, and Deed Reversion (`LEASE_NOVATION_REVERTED`).
 */

import crypto from 'node:crypto';
import { HttpError,
  withTransaction,
  annualRateToMonthlyFixed,
  discountAmountFixed,
 } from '../../packages/shared-runtime/index.js';
import { validateEmployeeVehicleEvent } from './employee-vehicle-event-contracts.js';
import { attachOutboxProvenance } from '../../packages/shared-outbox/index.js';
import { assertValidLeasingProducerEvent } from './event-contract.js';
import {
  calculateLeaseTaxAndGstSavings,
  normalizeIsoDate,
  resolvePeriodWindow,
  VALID_COMPONENT_TYPES,
  VALID_TAX_TYPES,
} from './novated-lease-engine.js';

import { createLeasingRbac } from './rbac.js';
import { createNovatedOpeningService } from './novated-opening.js';
import {
  applyCpiRentReset,
  calculateLeaseVsBorrowToBuy,
  calculateLessorYieldAndSlv,
  classifyAndMeasureLease,
  computeCurrentNonCurrentSplit,
  computeInitialRouValuation,
  computeLeaseModification,
  evaluateUsTrueLeaseGuardrails,
  presentValueOfAnnuity,
} from './accounting-engine.js';

function getContractOrThrow(db, contractId) {
  const row = db.prepare('SELECT * FROM lease_contracts WHERE id = ?').get(Number(contractId));
  if (!row) throw new HttpError(`Lease contract #${contractId} not found.`, 404);
  return row;
}

function enqueueOutbox(db, {
  contractId,
  eventType,
  entityId = 'default',
  ledgerId = 1,
  effectiveDate,
  externalRef = '',
  description = '',
  payload = {},
  idempotencyKey = '',
  requestId = '',
  actor = null,
  parentEventRef = '',
  reason = '',
}) {
  const eff = String(effectiveDate || new Date().toISOString().slice(0, 10));
  assertValidLeasingProducerEvent({ eventType, payload: payload || {}, effectiveDate: eff });
  const deterministicDigest = crypto
    .createHash('sha256')
    .update(`${eventType}|${contractId || ''}|${eff}|${externalRef}|${JSON.stringify(payload || {})}`)
    .digest('hex')
    .slice(0, 16);
  const key = String(idempotencyKey || '').trim() || `leasing:${eventType}:${contractId || 'na'}:${deterministicDigest}`;
  const info = db
    .prepare(
      `INSERT INTO outbox_events (
         idempotency_key, contract_id, event_type, entity_id, ledger_id,
         effective_date, external_ref, description, payload_json, status, request_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    )
    .run(
      key,
      contractId ? Number(contractId) : null,
      String(eventType),
      String(entityId || 'default'),
      Number(ledgerId || 1),
      String(effectiveDate || new Date().toISOString().slice(0, 10)),
      String(externalRef || `LEASE-${contractId || 0}`),
      String(description || eventType),
      JSON.stringify(payload || {}),
      String(requestId || '')
    );
  const outboxId = Number(info.lastInsertRowid);
  attachOutboxProvenance(db, 'outbox_events', outboxId, actor, {
    sourceActionRef: `leasing.enterprise.${String(eventType || 'event').toLowerCase()}`,
    sourceRecordRef: contractId ? `lease_contracts:${Number(contractId)}` : `outbox_events:${outboxId}`,
    sourceEventRef: `outbox_events:${outboxId}`,
    parentEventRef,
    reason,
    fallbackSystemActorId: 'system:leasing.enterprise',
  });
  return db.prepare('SELECT * FROM outbox_events WHERE id = ?').get(outboxId);
}

export function createLeasingEnterpriseService(db) {
  const rbac = createLeasingRbac(db);
  const novatedOpening = createNovatedOpeningService(db, {
    rbac,
    enqueueOutbox: (targetDb, event) => enqueueOutbox(targetDb, event),
    getPackagingProfileOrThrow: (profileId) => getPackagingProfileOrThrow(profileId),
    getProfileContract: (profileId) => getProfileContract(profileId),
    assertProfileScope: (profile, context) => assertProfileScope(profile, context),
  });

  function updateContractMetadata(contractId, updates = {}, { userId = 'system', bookId = 'default' } = {}) {
    const c = getContractOrThrow(db, contractId);
    rbac.assertAuthorized({
      userId,
      bookId,
      allowedRoles: ['LEASING_ADMIN', 'LEASING_ORIGINATOR', 'LEASE_ADMINISTRATOR', 'NOVATED_PACKAGING_ADMIN'],
      contract: c,
      action: 'CONTRACT_UPDATE',
    });
    const nextArrangement = updates.arrangementType || c.arrangement_type || 'STANDARD';
    const nextStructure = updates.structureType || c.structure_type || 'TRUE_DIRECT';
    const nextStd = updates.accountingStandard || c.accounting_standard || 'AASB16_IFRS16';
    const nextCreatedBy = updates.createdBy || c.created_by || userId;
    db.prepare(
      `UPDATE lease_contracts
       SET arrangement_type = ?, structure_type = ?, accounting_standard = ?, created_by = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
       WHERE id = ?`
    ).run(nextArrangement, nextStructure, nextStd, nextCreatedBy, c.id);
    return getContractOrThrow(db, c.id);
  }

  // --- Credit Reviews & Approval (SoD Guardrails #1 & #2) ---
  function submitCreditReview(contractId, input = {}, { userId = 'system', bookId = 'default' } = {}) {
    const c = getContractOrThrow(db, contractId);
    rbac.assertAuthorized({
      userId,
      bookId,
      allowedRoles: ['CREDIT_UNDERWRITER', 'CREDIT_COMMITTEE_APPROVER', 'LEASING_ADMIN'],
      contract: c,
      action: 'CREDIT_SUBMIT',
    });
    const grade = String(input.creditGrade || 'GOOD').toUpperCase();
    const watchList = ['SPECIAL_MENTION', 'SUBSTANDARD', 'DOUBTFUL'].includes(grade) ? 1 : Number(Boolean(input.watchListFlag));
    const info = db
      .prepare(
        `INSERT INTO lease_credit_reviews (
           contract_id, lessee_entity_id, review_date, credit_grade, watch_list_flag,
           requested_amount_cents, notes
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        c.id,
        String(input.lesseeEntityId || c.entity_id || 'default'),
        String(input.reviewDate || new Date().toISOString().slice(0, 10)),
        grade,
        watchList,
        Math.max(0, Math.round(Number(input.requestedAmountCents || 0))),
        String(input.notes || '')
      );
    return db.prepare('SELECT * FROM lease_credit_reviews WHERE id = ?').get(Number(info.lastInsertRowid));
  }

  function approveCreditReview(reviewId, { decision = 'APPROVED', reason = '' } = {}, { userId = 'system', bookId = 'default' } = {}) {
    const review = db.prepare('SELECT * FROM lease_credit_reviews WHERE id = ?').get(Number(reviewId));
    if (!review) throw new HttpError(`Credit review #${reviewId} not found.`, 404);
    const c = getContractOrThrow(db, review.contract_id);
    const authInfo = rbac.assertAuthorized({
      userId,
      bookId,
      allowedRoles: ['CREDIT_COMMITTEE_APPROVER'],
      contract: c,
      action: 'CREDIT_APPROVE',
      amountCents: review.requested_amount_cents,
    });
    const cleanDecision = String(decision || 'APPROVED').toUpperCase() === 'REJECTED' ? 'REJECTED' : 'APPROVED';
    db.prepare(
      `UPDATE lease_credit_reviews
       SET decision = ?, committee_approved_by = ?, committee_approved_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
       WHERE id = ?`
    ).run(cleanDecision, String(userId), review.id);

    rbac.recordApprovalLog({
      aggregateType: 'lease_credit_review',
      aggregateId: review.id,
      action: 'CREDIT_APPROVE',
      actorUserId: userId,
      actorRole: authInfo.roleKey,
      approvalAmountCents: review.requested_amount_cents,
      decision: cleanDecision,
      reason,
    });
    return db.prepare('SELECT * FROM lease_credit_reviews WHERE id = ?').get(review.id);
  }

  // --- Independent Audit Review (SoD Guardrail #4) ---
  function recordAuditReview(contractId, { auditGrade = 'SATISFACTORY', notes = '' } = {}, { userId = 'system', bookId = 'default' } = {}) {
    const c = getContractOrThrow(db, contractId);
    const authInfo = rbac.assertAuthorized({
      userId,
      bookId,
      allowedRoles: ['LEASING_AUDITOR'],
      contract: c,
      action: 'AUDIT_REVIEW',
    });
    return rbac.recordApprovalLog({
      aggregateType: 'lease_contract',
      aggregateId: c.id,
      action: 'AUDIT_REVIEW',
      actorUserId: userId,
      actorRole: authInfo.roleKey,
      decision: 'RECORDED',
      reason: `[${auditGrade}] ${notes}`.trim(),
    });
  }

  // --- AASB 16.24 Structured Initial RoU Condition Lines ---
  function addInitialCondition(contractId, input = {}, { userId = 'system', bookId = 'default' } = {}) {
    const c = getContractOrThrow(db, contractId);
    rbac.assertAuthorized({
      userId,
      bookId,
      allowedRoles: ['LEASE_ACCOUNTANT', 'LEASE_ADMINISTRATOR', 'LEASING_ADMIN'],
      contract: c,
      action: 'INITIAL_CONDITION_ADD',
    });
    const conditionType = String(input.conditionType || '').toUpperCase();
    const allowed = ['INITIAL_DIRECT_COST', 'PREPAID_RENT', 'LEASE_INCENTIVE', 'RESTORATION_PROVISION'];
    if (!allowed.includes(conditionType)) {
      throw new HttpError(`Invalid conditionType "${input.conditionType}". Expected: ${allowed.join(', ')}.`, 400);
    }
    const amountCents = Math.round(Number(input.amountCents || 0));
    if (amountCents < 0) {
      throw new HttpError('amountCents must be non-negative.', 400);
    }
    const isFv = input.isFutureValue ? 1 : 0;
    const rate = input.discountRateAnnual !== undefined && input.discountRateAnnual !== null
      ? Number(input.discountRateAnnual)
      : (Number(c.annual_rate_bps || 600) / 10000);
    const termMonths = Math.max(1, Number(input.termMonths || 36));
    const pvCents =
      conditionType === 'RESTORATION_PROVISION' && isFv && amountCents > 0 && rate > 0
        ? discountAmountFixed(amountCents, annualRateToMonthlyFixed(rate), termMonths)
        : amountCents;
    const sourceModule = String(input.sourceModule || 'MANUAL').toUpperCase();
    const info = db
      .prepare(
        `INSERT INTO lease_initial_conditions (
           contract_id, condition_type, description, amount_cents, is_future_value,
           discount_rate_annual, pv_cents, source_module, source_ref
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        c.id,
        conditionType,
        String(input.description || '').trim(),
        amountCents,
        isFv,
        rate,
        pvCents,
        ['MANUAL', 'PAYABLES', 'TREASURY'].includes(sourceModule) ? sourceModule : 'MANUAL',
        String(input.sourceRef || '').trim()
      );
    return db.prepare('SELECT * FROM lease_initial_conditions WHERE id = ?').get(Number(info.lastInsertRowid));
  }

  function listInitialConditions(contractId) {
    getContractOrThrow(db, contractId);
    return db
      .prepare('SELECT * FROM lease_initial_conditions WHERE contract_id = ? ORDER BY id ASC')
      .all(Number(contractId));
  }

  // --- AASB 16 / ASC 842 Classification, Schedule Persistence & CPI Resets (SoD Guardrail #3) ---
  function assertNovatedContractAccountingEligible(contract) {
    if (String(contract.arrangement_type || '').toUpperCase() !== 'NOVATED' &&
        String(contract.lease_type || '').toLowerCase() !== 'novated') return;
    const assessment = db.prepare(
      'SELECT x.classification, ap.decision FROM novated_deeds d ' +
      'JOIN employee_vehicle_agreements a ON a.deed_id = d.id ' +
      'JOIN employee_vehicle_accounting_assessments x ON x.agreement_id = a.agreement_id ' +
      'JOIN employee_vehicle_assessment_approvals ap ON ap.assessment_id = x.id ' +
      'WHERE d.contract_id = ? ORDER BY x.version DESC LIMIT 1'
    ).get(contract.id);
    if (!assessment || assessment.decision !== 'APPROVED') {
      throw new HttpError('Novated contract accounting is blocked until its employee-vehicle agreement has an independently approved accounting assessment.', 409);
    }
    if (assessment.classification === 'CONDUIT_PAYROLL_ONLY') {
      throw new HttpError('A CONDUIT_PAYROLL_ONLY agreement cannot create an employer ROU asset or lease liability.', 409);
    }
    if (assessment.classification === 'HEAD_LEASE_AND_SUBLEASE') {
      throw new HttpError('Head-lease/sublease accounting requires the linked agreement pair and #230 posting contract; this single-contract path is blocked.', 409);
    }
    if (assessment.classification !== 'EMPLOYER_LESSEE') {
      throw new HttpError('The employee-vehicle accounting assessment does not authorize employer-lessee accounting.', 409);
    }
  }

  function classifyContract(contractId, input = {}, { userId = 'system', bookId = 'default' } = {}) {
    const c = getContractOrThrow(db, contractId);
    assertNovatedContractAccountingEligible(c);
    const authInfo = rbac.assertAuthorized({
      userId,
      bookId,
      allowedRoles: ['LEASE_ACCOUNTANT', 'LEASING_ADMIN'],
      contract: c,
      action: 'CLASSIFICATION_APPROVE',
    });
    const storedConditions = db
      .prepare('SELECT * FROM lease_initial_conditions WHERE contract_id = ? ORDER BY id ASC')
      .all(c.id);
    const mergedConditions = [
      ...storedConditions,
      ...(Array.isArray(input.initialConditions) ? input.initialConditions : []),
    ];
    const measured = classifyAndMeasureLease({
      ...input,
      initialConditions: mergedConditions,
      accountingStandard: input.accountingStandard || c.accounting_standard || 'AASB16_IFRS16',
      role: input.role || c.role || 'LESSEE',
    });

    const val = measured.rouValuation || {
      initialDirectCostsCents: Math.round(Number(input.initialDirectCostsCents || 0)),
      prepaymentsCents: Math.round(Number(input.prepaymentsCents || 0)),
      leaseIncentivesCents: Math.round(Number(input.leaseIncentivesCents || 0)),
      restorationProvisionPvCents: Math.round(Number(input.restorationProvisionCents || 0)),
    };

    return withTransaction(db, () => {
      const info = db
        .prepare(
          `INSERT INTO lease_classifications (
             contract_id, accounting_standard, classification, economic_life_months,
             fair_market_value_cents, discount_rate_annual, discount_rate_type,
             pv_mlp_cents, initial_rou_asset_cents, initial_direct_costs_cents,
             lease_incentives_cents, prepayments_cents, restoration_provision_cents,
             approved_by, approved_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))`
        )
        .run(
          c.id,
          measured.accountingStandard,
          measured.classification,
          Number(input.economicLifeMonths || 60),
          Math.round(Number(input.fairMarketValueCents || 0)),
          Number(input.discountRateAnnual || 0.06),
          String(input.discountRateType || 'IBR').toUpperCase(),
          measured.pvMlpCents,
          measured.initialRouAssetCents,
          val.initialDirectCostsCents,
          val.leaseIncentivesCents,
          val.prepaymentsCents,
          val.restorationProvisionPvCents,
          String(userId)
        );
      const classId = Number(info.lastInsertRowid);

      // Bi-temporal immutability: deactivate prior active slices instead of deleting history
      const maxVerRow = db
        .prepare('SELECT COALESCE(MAX(schedule_version), 0) AS mv FROM lease_accounting_schedules WHERE contract_id = ?')
        .get(c.id);
      const nextVersion = Number(maxVerRow?.mv || 0) + 1;
      db.prepare('UPDATE lease_accounting_schedules SET is_active = 0 WHERE contract_id = ? AND is_active = 1').run(c.id);

      const nowIso = new Date().toISOString();
      const effFrom = measured.schedule[0]?.periodDate || String(input.startDate || nowIso.slice(0, 10)).slice(0, 10);
      const insRow = db.prepare(
        `INSERT INTO lease_accounting_schedules (
           contract_id, classification_id, accounting_standard, period_no, period_date,
           opening_liability_cents, interest_expense_cents, lease_payment_cents,
           closing_liability_cents, opening_rou_asset_cents, rou_amortization_cents,
           closing_rou_asset_cents, straight_line_expense_cents, lessor_unearned_income_amort_cents,
           schedule_version, is_active, effective_from, recorded_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      );
      for (const row of measured.schedule) {
        insRow.run(
          c.id,
          classId,
          measured.accountingStandard,
          row.periodNo,
          row.periodDate,
          row.openingLiabilityCents,
          row.interestExpenseCents,
          row.leasePaymentCents,
          row.closingLiabilityCents,
          row.openingRouAssetCents,
          row.rouAmortizationCents,
          row.closingRouAssetCents,
          row.straightLineExpenseCents,
          row.lessorUnearnedIncomeAmortCents,
          nextVersion,
          effFrom,
          nowIso
        );
      }

      rbac.recordApprovalLog({
        aggregateType: 'lease_classification',
        aggregateId: classId,
        action: 'CLASSIFICATION_APPROVE',
        actorUserId: userId,
        actorRole: authInfo.roleKey,
        approvalAmountCents: measured.initialLiabilityCents,
        decision: 'APPROVED',
        reason: `${measured.accountingStandard} -> ${measured.classification}`,
      });

      // §4.1 Automated Assets Router Sync: publish lease.activated event for ROU_ASSET capitalization
      if (measured.initialRouAssetCents > 0 && !measured.exempt) {
        db.prepare(
          `INSERT INTO lease_asset_sync_events (
             contract_id, event_type, effective_date, rou_asset_cents, useful_life_months,
             payload_json, book_id, ledger_id, source_version
           ) VALUES (?, 'lease.activated', ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          c.id,
          effFrom,
          measured.initialRouAssetCents,
          measured.schedule.length || Number(input.termMonths || 36),
          JSON.stringify({ contractNumber: c.contract_number, title: c.title, classificationId: classId, scheduleVersion: nextVersion }),
          c.entity_id || 'default',
          Number(c.ledger_id || 1),
          nextVersion
        );
      }

      return {
        classificationId: classId,
        scheduleVersion: nextVersion,
        ...measured,
      };
    });
  }

  function applyContractCpiReset(contractId, input = {}, { userId = 'system', bookId = 'default' } = {}) {
    const c = getContractOrThrow(db, contractId);
    assertNovatedContractAccountingEligible(c);
    rbac.assertAuthorized({
      userId,
      bookId,
      allowedRoles: ['LEASE_ACCOUNTANT', 'LEASING_ADMIN'],
      contract: c,
      action: 'CLASSIFICATION_APPROVE',
    });
    const res = applyCpiRentReset({
      ...input,
      accountingStandard: input.accountingStandard || c.accounting_standard || 'AASB16_IFRS16',
    });
    if (res.remeasured && Number(res.liabilityAdjustmentCents || 0) !== 0) {
      enqueueOutbox(db, {
        contractId: c.id,
        eventType: 'LEASE_MODIFIED_OR_REMEASURED',
        entityId: c.entity_id,
        ledgerId: c.ledger_id,
        effectiveDate: input.effectiveDate || new Date().toISOString().slice(0, 10),
        description: `CPI remeasurement for ${c.title}`,
        payload: res,
      });
    }
    return res;
  }

  // --- Compliance Docs & 30-Day Insurance Suspense Alerts ---
  function addComplianceDoc(contractId, input = {}, { userId = 'system', bookId = 'default' } = {}) {
    const c = getContractOrThrow(db, contractId);
    rbac.assertAuthorized({
      userId,
      bookId,
      allowedRoles: ['LEASE_ADMINISTRATOR', 'LEASING_ADMIN', 'NOVATED_PACKAGING_ADMIN'],
      contract: c,
      action: 'COMPLIANCE_DOC_ADD',
    });
    const info = db
      .prepare(
        `INSERT INTO lease_compliance_docs (
           contract_id, doc_type, reference_no, jurisdiction, effective_date, expiry_date, status, notes
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        c.id,
        String(input.docType || 'INSURANCE_PD').toUpperCase(),
        String(input.referenceNo || ''),
        String(input.jurisdiction || 'AU'),
        input.effectiveDate || null,
        input.expiryDate || null,
        String(input.status || 'VERIFIED').toUpperCase(),
        String(input.notes || '')
      );
    return db.prepare('SELECT * FROM lease_compliance_docs WHERE id = ?').get(Number(info.lastInsertRowid));
  }

  function listExpiringComplianceDocs({ withinDays = 30, asOfDate = new Date().toISOString().slice(0, 10) } = {}) {
    const baseMs = Date.parse(`${String(asOfDate).slice(0, 10)}T00:00:00Z`);
    const cutoffIso = new Date(baseMs + Number(withinDays || 30) * 86400000).toISOString().slice(0, 10);
    return db
      .prepare(
        `SELECT d.*, c.title AS contractTitle, c.contract_number AS contractNumber
         FROM lease_compliance_docs d
         JOIN lease_contracts c ON c.id = d.contract_id
         WHERE d.expiry_date IS NOT NULL AND d.expiry_date <= ?
         ORDER BY d.expiry_date ASC`
      )
      .all(cutoffIso);
  }

  // --- Delinquency Aging & Securitization Pools ---
  function addPaymentLine(contractId, input = {}) {
    const c = getContractOrThrow(db, contractId);
    const info = db
      .prepare(
        `INSERT INTO lease_payment_lines (
           contract_id, period_no, rent_type, due_date, amount_due_cents, executory_cost_cents, tax_cents, status, paid_date
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        c.id,
        Number(input.periodNo || 1),
        String(input.rentType || 'BASE').toUpperCase(),
        String(input.dueDate),
        Math.max(0, Math.round(Number(input.amountDueCents || 0))),
        Math.max(0, Math.round(Number(input.executoryCostCents || 0))),
        Math.max(0, Math.round(Number(input.taxCents || 0))),
        String(input.status || 'BILLED').toUpperCase(),
        input.paidDate || null
      );
    return db.prepare('SELECT * FROM lease_payment_lines WHERE id = ?').get(Number(info.lastInsertRowid));
  }

  function getDelinquencyAging({ asOfDate = new Date().toISOString().slice(0, 10) } = {}) {
    const asOfMs = Date.parse(`${String(asOfDate).slice(0, 10)}T00:00:00Z`);
    const rows = db
      .prepare(
        `SELECT l.*, c.title AS contractTitle
         FROM lease_payment_lines l
         JOIN lease_contracts c ON c.id = l.contract_id
         WHERE l.status IN ('BILLED', 'OVERDUE') AND l.paid_date IS NULL`
      )
      .all();
    const buckets = { '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0, '180+': 0 };
    const nonAccrualContractIds = new Set();
    for (const r of rows) {
      const dueMs = Date.parse(`${String(r.due_date).slice(0, 10)}T00:00:00Z`);
      const daysPastDue = Math.floor((asOfMs - dueMs) / 86400000);
      if (daysPastDue <= 0) continue;
      const amt = Number(r.amount_due_cents || 0);
      if (daysPastDue <= 30) buckets['0-30'] += amt;
      else if (daysPastDue <= 60) buckets['31-60'] += amt;
      else if (daysPastDue <= 90) buckets['61-90'] += amt;
      else if (daysPastDue < 180) {
        buckets['90+'] += amt;
        nonAccrualContractIds.add(Number(r.contract_id));
      } else {
        buckets['180+'] += amt;
        nonAccrualContractIds.add(Number(r.contract_id));
      }
    }
    return {
      asOfDate,
      buckets,
      nonAccrualContractIds: [...nonAccrualContractIds],
    };
  }

  function createSecuritizationPool(input = {}) {
    const info = db
      .prepare(
        `INSERT INTO lease_securitization_pools (pool_code, spc_entity_id, pool_type, cutoff_date, subordination_pct, status)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        String(input.poolCode || `POOL-${Date.now()}`),
        String(input.spcEntityId || 'SPC-1'),
        String(input.poolType || 'TERM').toUpperCase(),
        String(input.cutoffDate || new Date().toISOString().slice(0, 10)),
        Number(input.subordinationPct ?? 10),
        String(input.status || 'OPEN').toUpperCase()
      );
    return db.prepare('SELECT * FROM lease_securitization_pools WHERE id = ?').get(Number(info.lastInsertRowid));
  }


  // --- Canonical Novated Packaging Profiles ---
  function getPackagingProfileOrThrow(profileId) {
    const profile = db.prepare('SELECT * FROM novated_packaging_profiles WHERE id = ?').get(Number(profileId));
    if (!profile) throw new HttpError('Novated packaging profile #' + profileId + ' not found.', 404);
    return profile;
  }

  function getProfileContract(profileId) {
    return db.prepare(
      'SELECT c.* FROM novated_deeds d JOIN lease_contracts c ON c.id = d.contract_id ' +
      'WHERE d.profile_id = ? ORDER BY d.id LIMIT 1'
    ).get(Number(profileId)) || null;
  }

  function assertProfileScope(profile, context = {}) {
    if (context.entityId !== undefined && context.entityId !== null &&
        String(profile.entity_id) !== String(context.entityId)) {
      throw new HttpError('Packaging profile is outside the active entity scope.', 404);
    }
    if (context.ledgerId !== undefined && context.ledgerId !== null && context.ledgerId !== '' &&
        Number(profile.ledger_id) !== Number(context.ledgerId)) {
      throw new HttpError('Packaging profile is outside the active ledger scope.', 404);
    }
    return profile;
  }

  function assertProfileAuthorized(profile, context, action, contract = null) {
    return rbac.assertAuthorized({
      userId: context.userId || 'system',
      bookId: context.bookId || 'default',
      allowedRoles: ['NOVATED_PACKAGING_ADMIN', 'LEASING_ADMIN', 'LEASE_ADMINISTRATOR'],
      contract,
      action,
    });
  }

  function createPackagingProfile(input = {}, context = {}) {
    const entityId = String(input.entityId || context.entityId || 'default');
    const ledgerId = Number(input.ledgerId || context.ledgerId || 1);
    if (context.entityId && entityId !== String(context.entityId)) {
      throw new HttpError('Packaging profile must belong to the active entity.', 403);
    }
    if (context.ledgerId && ledgerId !== Number(context.ledgerId)) {
      throw new HttpError('Packaging profile must belong to the active ledger.', 403);
    }
    assertProfileAuthorized({ entity_id: entityId, ledger_id: ledgerId }, context, 'NOVATED_PROFILE_CREATE');
    const frequency = String(input.payFrequency || 'FORTNIGHTLY').toUpperCase();
    if (!['WEEKLY', 'FORTNIGHTLY', 'MONTHLY'].includes(frequency)) {
      throw new HttpError('Invalid packaging pay frequency.', 400);
    }
    const fee = Number(input.preTaxAdminFeeCents || 0);
    if (!Number.isSafeInteger(fee) || fee < 0) throw new HttpError('Invalid pre-tax administration fee.', 400);
    const openingPoolCents = Number(input.openingPackagingPoolCents || 0);
    if (!Number.isSafeInteger(openingPoolCents) || openingPoolCents < 0) {
      throw new HttpError('openingPackagingPoolCents must be a non-negative integer number of cents.', 400);
    }
    const openingPoolDate = input.openingPoolAsOfDate ? normalizeIsoDate(input.openingPoolAsOfDate) : null;
    if (input.openingPoolAsOfDate && !openingPoolDate) {
      throw new HttpError('openingPoolAsOfDate must be a valid YYYY-MM-DD date.', 400);
    }
    const poolAccountId = input.poolAssetAccountId === undefined || input.poolAssetAccountId === null || input.poolAssetAccountId === ''
      ? null : Number(input.poolAssetAccountId);
    const equityAccountId = input.openingBalanceEquityAccountId === undefined || input.openingBalanceEquityAccountId === null || input.openingBalanceEquityAccountId === ''
      ? null : Number(input.openingBalanceEquityAccountId);
    for (const [field, id] of [['poolAssetAccountId', poolAccountId], ['openingBalanceEquityAccountId', equityAccountId]]) {
      if (id !== null && (!Number.isSafeInteger(id) || id <= 0)) throw new HttpError(field + ' must be a positive account ID.', 400);
    }
    const poolAccountMigrationStatus = poolAccountId === null ? 'NO_LEGACY_DATA' : 'REVIEWED';
    const info = db.prepare(
      'INSERT INTO novated_packaging_profiles ' +
      '(entity_id, ledger_id, employee_name, employer_name, provider_name, account_reference, pay_frequency, pre_tax_admin_fee_cents, ' +
      'opening_packaging_pool_cents, opening_pool_as_of_date, pool_asset_account_id, opening_balance_equity_account_id, pool_account_migration_status, notes) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(entityId, ledgerId, String(input.employeeName || ''), String(input.employerName || ''),
      String(input.providerName || ''), String(input.accountReference || ''), frequency, fee,
      openingPoolCents, openingPoolDate, poolAccountId, equityAccountId, poolAccountMigrationStatus, String(input.notes || ''));
    return getPackagingProfile(Number(info.lastInsertRowid));
  }

  function listPackagingProfiles({ entityId = null, ledgerId = null } = {}) {
    const where = [];
    const params = [];
    if (entityId !== null && entityId !== '') { where.push('p.entity_id = ?'); params.push(String(entityId)); }
    if (ledgerId !== null && ledgerId !== '') { where.push('p.ledger_id = ?'); params.push(Number(ledgerId)); }
    return db.prepare(
      'SELECT p.*, COUNT(DISTINCT d.id) AS deed_count, ' +
      "COALESCE(SUM(CASE WHEN d.status = 'ACTIVE' THEN 1 ELSE 0 END), 0) AS active_deed_count " +
      'FROM novated_packaging_profiles p LEFT JOIN novated_deeds d ON d.profile_id = p.id ' +
      (where.length ? 'WHERE ' + where.join(' AND ') + ' ' : '') +
      'GROUP BY p.id ORDER BY p.id'
    ).all(...params);
  }

  function getPackagingProfile(profileId, context = {}) {
    const profile = assertProfileScope(getPackagingProfileOrThrow(profileId), context);
    return {
      ...profile,
      deeds: db.prepare(
        'SELECT d.*, c.contract_number, c.title, c.status AS contract_status, ' +
        'o.status AS settlement_outbox_status, ' +
        'o.ledger_event_id AS settlement_ledger_event_id, ' +
        'o.journal_entry_id AS settlement_journal_entry_id ' +
        'FROM novated_deeds d JOIN lease_contracts c ON c.id = d.contract_id ' +
        'LEFT JOIN outbox_events o ON o.id = d.settlement_outbox_event_id ' +
        'WHERE d.profile_id = ? ORDER BY d.id'
      ).all(profile.id),
      schedules: listPackagingSchedules(profile.id),
      transactions: listPackagingPoolTransactions(profile.id),
    };
  }

  function updatePackagingProfile(profileId, updates = {}, context = {}) {
    const profile = assertProfileScope(getPackagingProfileOrThrow(profileId), context);
    const auth = assertProfileAuthorized(profile, context, 'NOVATED_PROFILE_UPDATE', getProfileContract(profile.id));
    const frequency = String(updates.payFrequency ?? profile.pay_frequency).toUpperCase();
    if (!['WEEKLY', 'FORTNIGHTLY', 'MONTHLY'].includes(frequency)) {
      throw new HttpError('Invalid packaging pay frequency.', 400);
    }
    const fee = Number(updates.preTaxAdminFeeCents ?? profile.pre_tax_admin_fee_cents);
    if (!Number.isSafeInteger(fee) || fee < 0) throw new HttpError('Invalid pre-tax administration fee.', 400);
    const openingPoolCents = Number(updates.openingPackagingPoolCents ?? profile.opening_packaging_pool_cents ?? 0);
    if (!Number.isSafeInteger(openingPoolCents) || openingPoolCents < 0) {
      throw new HttpError('openingPackagingPoolCents must be a non-negative integer number of cents.', 400);
    }
    const rawOpeningPoolDate = updates.openingPoolAsOfDate === undefined ? profile.opening_pool_as_of_date : updates.openingPoolAsOfDate;
    const openingPoolDate = rawOpeningPoolDate ? normalizeIsoDate(rawOpeningPoolDate) : null;
    if (rawOpeningPoolDate && !openingPoolDate) {
      throw new HttpError('openingPoolAsOfDate must be a valid YYYY-MM-DD date.', 400);
    }
    const rawPoolAccountId = updates.poolAssetAccountId === undefined ? profile.pool_asset_account_id : updates.poolAssetAccountId;
    const poolAccountId = rawPoolAccountId === null || rawPoolAccountId === '' ? null : Number(rawPoolAccountId);
    const rawEquityAccountId = updates.openingBalanceEquityAccountId === undefined ? profile.opening_balance_equity_account_id : updates.openingBalanceEquityAccountId;
    const equityAccountId = rawEquityAccountId === null || rawEquityAccountId === '' ? null : Number(rawEquityAccountId);
    for (const [field, id] of [['poolAssetAccountId', poolAccountId], ['openingBalanceEquityAccountId', equityAccountId]]) {
      if (id !== null && (!Number.isSafeInteger(id) || id <= 0)) throw new HttpError(field + ' must be a positive account ID.', 400);
    }
    const before = {
      employeeName: profile.employee_name,
      employerName: profile.employer_name,
      providerName: profile.provider_name,
      accountReference: profile.account_reference,
      payFrequency: profile.pay_frequency,
      preTaxAdminFeeCents: Number(profile.pre_tax_admin_fee_cents || 0),
      openingPackagingPoolCents: Number(profile.opening_packaging_pool_cents || 0),
      openingPoolAsOfDate: profile.opening_pool_as_of_date || null,
      poolAssetAccountId: profile.pool_asset_account_id ?? null,
      openingBalanceEquityAccountId: profile.opening_balance_equity_account_id ?? null,
      notes: profile.notes,
    };
    const after = {
      employeeName: String(updates.employeeName ?? profile.employee_name),
      employerName: String(updates.employerName ?? profile.employer_name),
      providerName: String(updates.providerName ?? profile.provider_name),
      accountReference: String(updates.accountReference ?? profile.account_reference),
      payFrequency: frequency,
      preTaxAdminFeeCents: fee,
      openingPackagingPoolCents: openingPoolCents,
      openingPoolAsOfDate: openingPoolDate,
      poolAssetAccountId: poolAccountId,
      openingBalanceEquityAccountId: equityAccountId,
      notes: String(updates.notes ?? profile.notes),
    };
    const changes = {};
    for (const key of Object.keys(after)) {
      if (before[key] !== after[key]) changes[key] = { from: before[key], to: after[key] };
    }
    if (['openingPackagingPoolCents', 'openingPoolAsOfDate', 'poolAssetAccountId', 'openingBalanceEquityAccountId'].some((key) => Object.hasOwn(changes, key))) {
      novatedOpening.assertProfileOpeningFieldsMutable(profile);
    }
    const openingPoolReviewed = updates.confirmOpeningPoolMigrationReview === true;
    if (!Object.keys(changes).length && !openingPoolReviewed) return getPackagingProfile(profile.id);
    return withTransaction(db, () => {
      db.prepare(
        'UPDATE novated_packaging_profiles SET employee_name = ?, employer_name = ?, provider_name = ?, ' +
        'account_reference = ?, pay_frequency = ?, pre_tax_admin_fee_cents = ?, opening_packaging_pool_cents = ?, ' +
        'opening_pool_as_of_date = ?, pool_asset_account_id = ?, opening_balance_equity_account_id = ?, ' +
        "opening_pool_migration_status = CASE WHEN ? = 1 THEN 'REVIEWED' ELSE opening_pool_migration_status END, " +
        "pool_account_migration_status = CASE WHEN ? IS NOT NULL THEN 'REVIEWED' WHEN pool_liability_account_id IS NOT NULL THEN 'REVIEW_REQUIRED' ELSE 'NO_LEGACY_DATA' END, notes = ?, " +
        "updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?"
      ).run(after.employeeName, after.employerName, after.providerName, after.accountReference,
        after.payFrequency, after.preTaxAdminFeeCents, after.openingPackagingPoolCents, after.openingPoolAsOfDate,
        after.poolAssetAccountId, after.openingBalanceEquityAccountId, openingPoolReviewed ? 1 : 0, after.poolAssetAccountId, after.notes, profile.id);
      rbac.recordApprovalLog({
        aggregateType: 'novated_packaging_profile',
        aggregateId: profile.id,
        action: 'NOVATED_PROFILE_UPDATE',
        actorUserId: context.userId || 'system',
        actorRole: auth.roleKey,
        decision: 'RECORDED',
        reason: JSON.stringify({ before, after, changes }),
      });
      return getPackagingProfile(profile.id);
    });
  }

  function resolveNovatedDeedValues(input = {}, existing = {}) {
    const centsFields = [
      'fbtBaseCostCents', 'annualEcmTargetCents', 'monthlyLeaseNetCents',
      'monthlyLeaseGstCents', 'residualValueIncGstCents', 'residualValueExGstCents',
      'latestPayoutQuoteCents', 'openingResidualSavingsCents',
      'atoMinimumResidualExGstCents', 'atoMinimumResidualIncGstCents',
      'settlementInsurerPayoutCents', 'settlementContractPayoutCents', 'settlementPoolRefundCents',
    ];
    const values = {};
    for (const [key, column] of [
      ['vehicleLabel', 'vehicle_label'], ['financierName', 'financier_name'],
      ['financierReference', 'financier_reference'],
      ['legacyContractRef', 'legacy_contract_ref'], ['fbtTreatment', 'fbt_treatment'],
      ['deedStartDate', 'deed_start_date'], ['deedEndDate', 'deed_end_date'],
      ['midtermAsOfDate', 'midterm_as_of_date'], ['latestPayoutQuoteDate', 'latest_payout_quote_date'],
      ['settlementNotes', 'settlement_notes'],
    ]) {
      const current = existing[column] ?? (key === 'deedStartDate' ? new Date().toISOString().slice(0, 10) : '');
      if (input[key] !== undefined || existing[column] !== undefined) {
        values[column] = input[key] === undefined ? current : input[key];
      }
    }
    for (const key of centsFields) {
      const column = key.replace(/[A-Z]/g, (m) => '_' + m.toLowerCase());
      const raw = input[key] === undefined ? (existing[column] ?? (key === 'latestPayoutQuoteCents' ? null : 0)) : input[key];
      if (raw === null && ['latestPayoutQuoteCents', 'atoMinimumResidualExGstCents', 'atoMinimumResidualIncGstCents'].includes(key)) { values[column] = null; continue; }
      const amount = Number(raw ?? 0);
      if (!Number.isSafeInteger(amount) || amount < 0) throw new HttpError(key + ' must be a non-negative integer number of cents.', 400);
      values[column] = amount;
    }
    for (const [key, column] of [
      ['statutoryRateBps', 'statutory_rate_bps'], ['atoMinimumResidualBps', 'ato_minimum_residual_bps'],
    ]) {
      const raw = input[key] === undefined ? (existing[column] ?? null) : input[key];
      if (raw === null && key === 'atoMinimumResidualBps') { values[column] = null; continue; }
      const amount = Number(raw ?? 0);
      if (!Number.isSafeInteger(amount) || amount < 0 || amount > 10000) {
        throw new HttpError(key + ' must be an integer between 0 and 10000 basis points.', 400);
      }
      values[column] = amount;
    }
    for (const [key, column] of [
      ['residualAssetAccountId', 'residual_asset_account_id'],
    ]) {
      const raw = input[key] === undefined ? (existing[column] ?? null) : input[key];
      if (raw === null || raw === '') { values[column] = null; continue; }
      const id = Number(raw);
      if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(key + ' must be a positive account ID.', 400);
      values[column] = id;
    }
    if (input.residualIsEstimated !== undefined && typeof input.residualIsEstimated !== 'boolean') {
      throw new HttpError('residualIsEstimated must be a boolean.', 400);
    }
    const estimated = input.residualIsEstimated === undefined
      ? Number(existing.residual_is_estimated || 0) === 1
      : input.residualIsEstimated;
    values.residual_is_estimated = estimated ? 1 : 0;
    const treatment = String(input.fbtTreatment ?? existing.fbt_treatment ?? 'statutory_fraction');
    if (!['statutory_fraction', 'ev_exempt', 'operating_cost'].includes(treatment)) {
      throw new HttpError('Invalid FBT treatment.', 400);
    }
    values.fbt_treatment = treatment;
    for (const column of ['deed_start_date', 'deed_end_date', 'midterm_as_of_date', 'latest_payout_quote_date']) {
      if (values[column] === undefined) continue;
      if (values[column] === null || values[column] === '') { values[column] = null; continue; }
      const date = normalizeIsoDate(values[column]);
      if (!date) throw new HttpError(column + ' must be a valid YYYY-MM-DD date.', 400);
      values[column] = date;
    }
    if (!values.deed_start_date) throw new HttpError('deedStartDate (YYYY-MM-DD) is required.', 400);
    if (values.deed_end_date && values.deed_end_date < values.deed_start_date) {
      throw new HttpError('deedEndDate must be on or after deedStartDate.', 400);
    }
    for (const column of ['vehicle_label', 'financier_name', 'financier_reference', 'legacy_contract_ref', 'settlement_notes']) {
      if (values[column] !== undefined) values[column] = String(values[column] ?? '');
    }
    return values;
  }

  function getEmployeeVehicleAgreementOrThrow(agreementId) {
    const agreement = db.prepare('SELECT * FROM employee_vehicle_agreements WHERE agreement_id = ?').get(String(agreementId));
    if (!agreement) throw new HttpError('Employee-vehicle agreement not found.', 404);
    return agreement;
  }

  function getEmployeeVehicleAgreementForDeed(deedId, context = {}) {
    const row = db.prepare(
      'SELECT a.* FROM employee_vehicle_agreements a JOIN novated_packaging_profiles p ON p.id = a.profile_id WHERE a.deed_id = ?'
    ).get(Number(deedId));
    if (!row) throw new HttpError('Employee-vehicle agreement not found for this deed.', 404);
    assertProfileScope(getPackagingProfileOrThrow(row.profile_id), context);
    return {
      ...row,
      assessments: db.prepare(
        'SELECT x.*, ap.approver_user_id, ap.decision, ap.rationale AS approval_rationale, ap.decided_at ' +
        'FROM employee_vehicle_accounting_assessments x LEFT JOIN employee_vehicle_assessment_approvals ap ON ap.assessment_id = x.id ' +
        'WHERE x.agreement_id = ? ORDER BY x.version'
      ).all(row.agreement_id),
      successions: db.prepare(
        'SELECT s.*, d.approver_user_id, d.decision, d.rationale AS decision_rationale, d.decided_at ' +
        'FROM employee_vehicle_agreement_successions s LEFT JOIN employee_vehicle_agreement_succession_decisions d ON d.succession_id = s.id ' +
        'WHERE s.predecessor_agreement_id = ? OR s.successor_agreement_id = ? ORDER BY s.id'
      ).all(row.agreement_id, row.agreement_id),
    };
  }

  function recordEmployeeVehiclePayrollDeductionEvent(envelope, context = {}) {
    let event;
    try {
      event = validateEmployeeVehicleEvent(envelope);
    } catch (error) {
      if (error instanceof TypeError) throw new HttpError(error.message, 400, 'INVALID_EMPLOYEE_VEHICLE_EVENT');
      throw error;
    }
    if (event.eventType !== 'PAYROLL_DEDUCTION_ACKNOWLEDGED') {
      throw new HttpError('Only Payroll deduction acknowledgement events are accepted by this inbox.', 400, 'UNSUPPORTED_EMPLOYEE_VEHICLE_EVENT');
    }
    const entityId = String(context.entityId || '').trim();
    const ledgerId = Number(context.ledgerId);
    if (!entityId || !Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
      throw new HttpError('Authenticated entity and ledger scope are required for Payroll acknowledgements.', 400, 'EVENT_SCOPE_REQUIRED');
    }

    const agreement = getEmployeeVehicleAgreementOrThrow(event.payload.agreementId);
    const profile = assertProfileScope(getPackagingProfileOrThrow(event.payload.profileId), { entityId, ledgerId });
    if (Number(agreement.profile_id) !== Number(profile.id)) {
      throw new HttpError('Payroll acknowledgement profile does not match the employee-vehicle agreement.', 409, 'EMPLOYEE_VEHICLE_PROFILE_MISMATCH');
    }
    const deed = db.prepare('SELECT * FROM novated_deeds WHERE id = ? AND profile_id = ?')
      .get(Number(agreement.deed_id), Number(profile.id));
    if (!deed) throw new HttpError('Employee-vehicle agreement deed is missing or outside the profile.', 409, 'EMPLOYEE_VEHICLE_DEED_MISMATCH');
    if (event.payload.deedId !== undefined && Number(event.payload.deedId) !== Number(deed.id)) {
      throw new HttpError('Payroll acknowledgement deed attribution does not match the agreement.', 409, 'EMPLOYEE_VEHICLE_DEED_MISMATCH');
    }
    if (!String(deed.employee_ref || '').trim() ||
        String(deed.employee_ref).trim() !== String(event.payload.employeeRef).trim()) {
      throw new HttpError('Payroll acknowledgement employee reference does not match the agreement deed.', 409, 'EMPLOYEE_VEHICLE_EMPLOYEE_MISMATCH');
    }
    if (event.payload.effectiveDate < String(agreement.effective_from) ||
        (agreement.effective_to && event.payload.effectiveDate > String(agreement.effective_to))) {
      throw new HttpError('Payroll deduction effective date falls outside the employee-vehicle agreement term.', 409, 'EMPLOYEE_VEHICLE_AGREEMENT_DATE_MISMATCH');
    }

    const canonicalize = (value) => {
      if (Array.isArray(value)) return value.map(canonicalize);
      if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
      }
      return value;
    };
    const payloadHash = crypto.createHash('sha256').update(JSON.stringify(canonicalize(event))).digest('hex');
    const prior = db.prepare(
      'SELECT event_id, payload_hash FROM employee_vehicle_payroll_deduction_events WHERE idempotency_key = ?'
    ).get(event.idempotencyKey);
    if (prior) {
      if (prior.payload_hash !== payloadHash) {
        throw new HttpError('Payroll acknowledgement idempotency key was reused with a different payload.', 409, 'IDEMPOTENCY_CONFLICT');
      }
      return {
        replayed: true,
        event: db.prepare('SELECT * FROM employee_vehicle_payroll_deduction_events WHERE event_id = ?').get(prior.event_id),
      };
    }
    const eventIdPrior = db.prepare(
      'SELECT event_id, payload_hash FROM employee_vehicle_payroll_deduction_events WHERE event_id = ?'
    ).get(event.eventId);
    if (eventIdPrior) throw new HttpError('Payroll acknowledgement event ID already exists under another idempotency key.', 409, 'EVENT_ID_CONFLICT');

    try {
      db.prepare(`
        INSERT INTO employee_vehicle_payroll_deduction_events (
          event_id, idempotency_key, payload_hash, schema_version, source_module,
          entity_id, ledger_id, agreement_id, profile_id, deed_id, employee_ref,
          component_type, amount_cents, currency, effective_date, pay_date,
          payroll_run_id, payroll_line_id, payroll_journal_entry_id, source_reference,
          evidence_json, payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        event.eventId, event.idempotencyKey, payloadHash, event.schemaVersion, event.producerModule,
        entityId, ledgerId, agreement.agreement_id, profile.id, deed.id, event.payload.employeeRef,
        event.payload.componentType, event.payload.amountCents, event.payload.currency,
        event.payload.effectiveDate, event.payload.payDate, event.payload.payrollRunId,
        event.payload.payrollLineId, event.payload.payrollJournalEntryId, event.payload.sourceReference,
        JSON.stringify(event.payload.evidence), JSON.stringify(event)
      );
    } catch (error) {
      if (/UNIQUE constraint/.test(String(error.message))) {
        throw new HttpError('A Payroll deduction acknowledgement already exists for this run, line, agreement and component.', 409, 'PAYROLL_ACKNOWLEDGEMENT_EXISTS');
      }
      throw error;
    }
    return {
      replayed: false,
      event: db.prepare('SELECT * FROM employee_vehicle_payroll_deduction_events WHERE event_id = ?').get(event.eventId),
    };
  }

  function recordEmployeeVehicleProviderRemittanceEvent(envelope, context = {}) {
    let event;
    try {
      event = validateEmployeeVehicleEvent(envelope);
    } catch (error) {
      if (error instanceof TypeError) throw new HttpError(error.message, 400, 'INVALID_EMPLOYEE_VEHICLE_EVENT');
      throw error;
    }
    if (event.eventType !== 'PROVIDER_REMITTANCE_ACKNOWLEDGED') {
      throw new HttpError('Only Treasury provider remittance acknowledgement events are accepted by this inbox.', 400, 'UNSUPPORTED_EMPLOYEE_VEHICLE_EVENT');
    }
    const entityId = String(context.entityId || '').trim();
    const ledgerId = Number(context.ledgerId);
    if (!entityId || !Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
      throw new HttpError('Authenticated entity and ledger scope are required for Treasury remittance acknowledgements.', 400, 'EVENT_SCOPE_REQUIRED');
    }
    if (event.entityId !== entityId || Number(event.ledgerId) !== ledgerId) throw new HttpError('Signed Treasury remittance envelope scope does not match the authenticated entity/ledger.', 403, 'EVENT_SCOPE_MISMATCH');

    const agreement = getEmployeeVehicleAgreementOrThrow(event.payload.agreementId);
    const profile = assertProfileScope(getPackagingProfileOrThrow(event.payload.profileId), { entityId, ledgerId });
    if (Number(agreement.profile_id) !== Number(profile.id)) {
      throw new HttpError('Provider remittance profile does not match the employee-vehicle agreement.', 409, 'EMPLOYEE_VEHICLE_PROFILE_MISMATCH');
    }
    const deed = db.prepare('SELECT * FROM novated_deeds WHERE id = ? AND profile_id = ?')
      .get(Number(agreement.deed_id), Number(profile.id));
    if (!deed || Number(event.payload.deedId) !== Number(deed.id)) {
      throw new HttpError('Provider remittance deed attribution does not match the agreement.', 409, 'EMPLOYEE_VEHICLE_DEED_MISMATCH');
    }
    if (event.payload.effectiveDate < String(agreement.effective_from) ||
        (agreement.effective_to && event.payload.effectiveDate > String(agreement.effective_to))) {
      throw new HttpError('Provider remittance effective date falls outside the employee-vehicle agreement term.', 409, 'EMPLOYEE_VEHICLE_AGREEMENT_DATE_MISMATCH');
    }
    const expectedProvider = String(deed.financier_name || profile.provider_name || '').trim();
    const actualProvider = String(event.payload.providerName || '').trim();
    const expectedProviderReference = String(deed.financier_reference || '').trim();
    if (!expectedProviderReference || expectedProviderReference.toLocaleLowerCase() !== String(event.payload.providerReference || '').trim().toLocaleLowerCase()) {
      throw new HttpError('Provider remittance beneficiary reference does not match the deed financier reference.', 409, 'EMPLOYEE_VEHICLE_PROVIDER_REFERENCE_MISMATCH', {
        agreementId: agreement.agreement_id,
      });
    }
    if (!expectedProvider || expectedProvider.toLocaleLowerCase() !== actualProvider.toLocaleLowerCase()) {
      throw new HttpError('Provider remittance beneficiary does not match the agreement financier/provider.', 409, 'EMPLOYEE_VEHICLE_PROVIDER_MISMATCH', {
        agreementId: agreement.agreement_id,
      });
    }

    const canonicalize = (value) => {
      if (Array.isArray(value)) return value.map(canonicalize);
      if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
      }
      return value;
    };
    const payloadHash = crypto.createHash('sha256').update(JSON.stringify(canonicalize(event))).digest('hex');

    return withTransaction(db, () => {
      const prior = db.prepare(
        'SELECT event_id, payload_hash FROM employee_vehicle_provider_remittance_events WHERE idempotency_key = ?'
      ).get(event.idempotencyKey);
      if (prior) {
        if (prior.payload_hash !== payloadHash) {
          throw new HttpError('Provider remittance idempotency key was reused with a different payload.', 409, 'IDEMPOTENCY_CONFLICT');
        }
        return {
          replayed: true,
          event: db.prepare('SELECT * FROM employee_vehicle_provider_remittance_events WHERE event_id = ?').get(prior.event_id),
        };
      }
      const eventIdPrior = db.prepare(
        'SELECT event_id FROM employee_vehicle_provider_remittance_events WHERE event_id = ?'
      ).get(event.eventId);
      if (eventIdPrior) {
        throw new HttpError('Provider remittance event ID already exists under another idempotency key.', 409, 'EVENT_ID_CONFLICT');
      }
      const allocationPrior = db.prepare(
        'SELECT event_id FROM employee_vehicle_provider_remittance_events WHERE allocation_id = ?'
      ).get(event.payload.allocationId);
      if (allocationPrior) {
        throw new HttpError('This Treasury allocation has already been acknowledged.', 409, 'PROVIDER_REMITTANCE_ALLOCATION_ALREADY_ACKNOWLEDGED');
      }
      try {
        db.prepare(`
          INSERT INTO employee_vehicle_provider_remittance_events (
            event_id, idempotency_key, allocation_id, payload_hash, schema_version, source_module,
            entity_id, ledger_id, payment_id, books_ledger_event_id, journal_entry_id,
            agreement_id, profile_id, deed_id, component_type, amount_cents, currency,
            effective_date, provider_name, provider_reference, invoice_reference, source_reference,
            bank_statement_import_id, bank_statement_line_id, treasury_transaction_id,
            bank_evidence_digest, evidence_json, payload_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          event.eventId, event.idempotencyKey, event.payload.allocationId, payloadHash,
          event.schemaVersion, event.producerModule, entityId, ledgerId,
          event.payload.paymentId, event.payload.booksLedgerEventId, event.payload.journalEntryId,
          agreement.agreement_id, profile.id, deed.id, event.payload.componentType,
          event.payload.amountCents, event.payload.currency, event.payload.effectiveDate,
          event.payload.providerName, event.payload.providerReference, event.payload.invoiceReference,
          event.payload.sourceReference, event.payload.bankStatementImportId,
          event.payload.bankStatementLineId, event.payload.treasuryTransactionId,
          event.payload.bankEvidenceDigest, JSON.stringify(event.payload.evidence), JSON.stringify(event)
        );
      } catch (error) {
        if (/UNIQUE constraint/.test(String(error.message))) {
          throw new HttpError('This Treasury allocation or acknowledgement already exists.', 409, 'PROVIDER_REMITTANCE_EXISTS');
        }
        throw error;
      }
      return {
        replayed: false,
        event: db.prepare('SELECT * FROM employee_vehicle_provider_remittance_events WHERE event_id = ?').get(event.eventId),
      };
    });
  }

  function recordEmployeeVehicleProviderRemittanceReversalEvent(envelope, context = {}) {
    let event;
    try {
      event = validateEmployeeVehicleEvent(envelope);
    } catch (error) {
      if (error instanceof TypeError) throw new HttpError(error.message, 400, 'INVALID_EMPLOYEE_VEHICLE_EVENT');
      throw error;
    }
    if (event.eventType !== 'PROVIDER_REMITTANCE_REVERSED') {
      throw new HttpError('Only Treasury provider remittance reversal events are accepted by this inbox.', 400, 'UNSUPPORTED_EMPLOYEE_VEHICLE_EVENT');
    }
    const entityId = String(context.entityId || '').trim();
    const ledgerId = Number(context.ledgerId);
    if (!entityId || !Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
      throw new HttpError('Authenticated entity and ledger scope are required for Treasury remittance reversals.', 400, 'EVENT_SCOPE_REQUIRED');
    }
    if (event.entityId !== entityId || Number(event.ledgerId) !== ledgerId) throw new HttpError('Signed Treasury reversal envelope scope does not match the authenticated entity/ledger.', 403, 'EVENT_SCOPE_MISMATCH');

    return withTransaction(db, () => {
      const original = db.prepare(
        'SELECT * FROM employee_vehicle_provider_remittance_events WHERE event_id = ? AND allocation_id = ?'
      ).get(event.payload.originalEventId, event.payload.originalAllocationId);
      if (!original) throw new HttpError('Original acknowledged provider remittance was not found.', 404, 'ORIGINAL_REMITTANCE_NOT_FOUND');
      if (String(original.entity_id) !== entityId || Number(original.ledger_id) !== ledgerId) {
        throw new HttpError('Original provider remittance is outside the authenticated entity or ledger.', 404, 'ORIGINAL_REMITTANCE_SCOPE_MISMATCH');
      }
      const profile = assertProfileScope(getPackagingProfileOrThrow(original.profile_id), { entityId, ledgerId });
      const agreement = getEmployeeVehicleAgreementOrThrow(original.agreement_id);
      const deed = db.prepare('SELECT * FROM novated_deeds WHERE id = ? AND profile_id = ?').get(Number(original.deed_id), Number(profile.id));
      if (!deed || String(event.payload.agreementId) !== String(agreement.agreement_id) ||
          Number(event.payload.profileId) !== Number(profile.id) || Number(event.payload.deedId) !== Number(deed.id) ||
          Number(event.payload.paymentId) !== Number(original.payment_id) ||
          String(event.payload.componentType) !== String(original.component_type) ||
          String(event.payload.currency) !== String(original.currency) ||
          String(event.payload.providerName).toLocaleLowerCase() !== String(original.provider_name).toLocaleLowerCase() ||
          String(event.payload.providerReference).toLocaleLowerCase() !== String(original.provider_reference).toLocaleLowerCase() ||
          String(event.payload.invoiceReference) !== String(original.invoice_reference)) {
        throw new HttpError('Provider remittance reversal does not match its original agreement, component, provider or payment.', 409, 'REMITTANCE_REVERSAL_ORIGINAL_MISMATCH');
      }

      const canonicalize = (value) => {
        if (Array.isArray(value)) return value.map(canonicalize);
        if (value && typeof value === 'object') {
          return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
        }
        return value;
      };
      const payloadHash = crypto.createHash('sha256').update(JSON.stringify(canonicalize(event))).digest('hex');
      const prior = db.prepare(
        'SELECT event_id, payload_hash FROM employee_vehicle_provider_remittance_reversals WHERE idempotency_key = ?'
      ).get(event.idempotencyKey);
      if (prior) {
        if (prior.payload_hash !== payloadHash) throw new HttpError('Provider remittance reversal idempotency key was reused with different data.', 409, 'IDEMPOTENCY_CONFLICT');
        return {
          replayed: true,
          event: db.prepare('SELECT * FROM employee_vehicle_provider_remittance_reversals WHERE event_id = ?').get(prior.event_id),
        };
      }
      if (db.prepare('SELECT event_id FROM employee_vehicle_provider_remittance_reversals WHERE event_id = ? OR reversal_id = ?').get(event.eventId, event.payload.reversalId)) {
        throw new HttpError('Provider remittance reversal event or reversal ID already exists.', 409, 'REMITTANCE_REVERSAL_ID_CONFLICT');
      }
      const priorReversed = Number(db.prepare(
        'SELECT COALESCE(SUM(amount_cents),0) AS total FROM employee_vehicle_provider_remittance_reversals WHERE original_allocation_id = ?'
      ).get(event.payload.originalAllocationId).total);
      const remaining = Number(original.amount_cents) - priorReversed;
      if (event.payload.amountCents > remaining) {
        throw new HttpError('Provider remittance reversal exceeds the un-reversed acknowledged amount.', 409, 'REMITTANCE_REVERSAL_OVER_ALLOCATED', {
          originalAmountCents: Number(original.amount_cents), alreadyReversedCents: priorReversed,
          requestedReversalCents: Number(event.payload.amountCents),
        });
      }
      db.prepare(`
        INSERT INTO employee_vehicle_provider_remittance_reversals (
          event_id, idempotency_key, reversal_id, original_event_id, original_allocation_id,
          payload_hash, schema_version, source_module, entity_id, ledger_id, payment_id,
          books_ledger_event_id, journal_entry_id, agreement_id, profile_id, deed_id,
          component_type, amount_cents, currency, effective_date, provider_name,
          provider_reference, invoice_reference, source_reference, bank_statement_import_id,
          bank_statement_line_id, treasury_transaction_id, bank_evidence_digest, reason,
          evidence_json, payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        event.eventId, event.idempotencyKey, event.payload.reversalId, event.payload.originalEventId,
        event.payload.originalAllocationId, payloadHash, event.schemaVersion, event.producerModule,
        entityId, ledgerId, event.payload.paymentId, event.payload.booksLedgerEventId,
        event.payload.journalEntryId, agreement.agreement_id, profile.id, deed.id,
        event.payload.componentType, event.payload.amountCents, event.payload.currency,
        event.payload.effectiveDate, event.payload.providerName, event.payload.providerReference,
        event.payload.invoiceReference, event.payload.sourceReference, event.payload.bankStatementImportId,
        event.payload.bankStatementLineId, event.payload.treasuryTransactionId,
        event.payload.bankEvidenceDigest, event.payload.reason, JSON.stringify(event.payload.evidence),
        JSON.stringify(event)
      );
      return {
        replayed: false,
        event: db.prepare('SELECT * FROM employee_vehicle_provider_remittance_reversals WHERE event_id = ?').get(event.eventId),
      };
    });
  }

  function listEmployeeVehicleProviderRemittanceReversals(agreementId, context = {}) {
    const agreement = getEmployeeVehicleAgreementOrThrow(agreementId);
    assertProfileScope(getPackagingProfileOrThrow(agreement.profile_id), context);
    return db.prepare(
      'SELECT * FROM employee_vehicle_provider_remittance_reversals WHERE agreement_id = ? ORDER BY effective_date, event_id'
    ).all(String(agreementId));
  }

  function listEmployeeVehicleProviderRemittanceEvents(agreementId, context = {}) {
    const agreement = getEmployeeVehicleAgreementOrThrow(agreementId);
    assertProfileScope(getPackagingProfileOrThrow(agreement.profile_id), context);
    return db.prepare(
      'SELECT * FROM employee_vehicle_provider_remittance_events WHERE agreement_id = ? ORDER BY effective_date, event_id'
    ).all(String(agreementId));
  }

  function listEmployeeVehiclePayrollDeductionEvents(agreementId, context = {}) {
    const agreement = getEmployeeVehicleAgreementOrThrow(agreementId);
    assertProfileScope(getPackagingProfileOrThrow(agreement.profile_id), context);
    return db.prepare(
      'SELECT * FROM employee_vehicle_payroll_deduction_events WHERE agreement_id = ? ORDER BY effective_date, pay_date, event_id'
    ).all(String(agreementId));
  }

  function createEmployeeVehicleAccountingAssessment(agreementId, input = {}, context = {}) {
    const agreement = getEmployeeVehicleAgreementOrThrow(agreementId);
    const profile = assertProfileScope(getPackagingProfileOrThrow(agreement.profile_id), context);
    const deed = db.prepare('SELECT * FROM novated_deeds WHERE id = ?').get(agreement.deed_id);
    const contract = deed ? getContractOrThrow(db, deed.contract_id) : null;
    assertProfileAuthorized(profile, context, 'EMPLOYEE_VEHICLE_ASSESSMENT_CREATE', contract);
    const classification = String(input.classification || '').toUpperCase();
    const allowed = ['CONDUIT_PAYROLL_ONLY', 'EMPLOYER_LESSEE', 'HEAD_LEASE_AND_SUBLEASE'];
    if (!allowed.includes(classification)) throw new HttpError('A supported employee-vehicle accounting classification is required.', 400);
    const required = ['framework', 'jurisdiction', 'directsUseParty', 'economicBenefitsParty',
      'residualRiskBearer', 'terminationRiskBearer', 'exitObligations', 'rationale', 'effectiveFrom'];
    for (const key of required) {
      if (!String(input[key] || '').trim()) throw new HttpError(key + ' is required for an accounting assessment.', 400);
    }
    const evidence = input.evidence;
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) || Object.keys(evidence).length === 0) {
      throw new HttpError('Assessment evidence must be a non-empty structured object.', 400);
    }
    const effectiveFrom = normalizeIsoDate(input.effectiveFrom);
    if (!effectiveFrom) throw new HttpError('effectiveFrom must be a valid YYYY-MM-DD date.', 400);
    const assessor = String(context.userId || '').trim();
    if (!assessor) throw new HttpError('An authenticated assessor is required.', 403);
    const latest = db.prepare(
      'SELECT x.id, x.version, ap.decision FROM employee_vehicle_accounting_assessments x ' +
      'LEFT JOIN employee_vehicle_assessment_approvals ap ON ap.assessment_id = x.id ' +
      'WHERE x.agreement_id = ? ORDER BY x.version DESC LIMIT 1'
    ).get(agreement.agreement_id);
    if (latest && !latest.decision) {
      throw new HttpError('The prior accounting assessment is awaiting an independent decision.', 409);
    }
    if (latest?.decision === 'APPROVED') {
      throw new HttpError('An approved active agreement classification cannot be changed in place; create an approved successor agreement.', 409);
    }
    const version = Number(latest?.version || 0) + 1;
    const info = db.prepare(
      'INSERT INTO employee_vehicle_accounting_assessments (agreement_id, version, classification, framework, jurisdiction, ' +
      'directs_use_party, economic_benefits_party, residual_risk_bearer, termination_risk_bearer, exit_obligations, rationale, ' +
      'evidence_json, assessor_user_id, effective_from, supersedes_assessment_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      agreement.agreement_id, version, classification, String(input.framework).trim(), String(input.jurisdiction).trim(),
      String(input.directsUseParty).trim(), String(input.economicBenefitsParty).trim(), String(input.residualRiskBearer).trim(),
      String(input.terminationRiskBearer).trim(), String(input.exitObligations).trim(), String(input.rationale).trim(),
      JSON.stringify(evidence), assessor, effectiveFrom, latest?.id || null
    );
    return db.prepare('SELECT * FROM employee_vehicle_accounting_assessments WHERE id = ?').get(Number(info.lastInsertRowid));
  }

  function decideEmployeeVehicleAccountingAssessment(assessmentId, input = {}, context = {}) {
    const assessment = db.prepare('SELECT * FROM employee_vehicle_accounting_assessments WHERE id = ?').get(Number(assessmentId));
    if (!assessment) throw new HttpError('Employee-vehicle accounting assessment not found.', 404);
    const agreement = getEmployeeVehicleAgreementOrThrow(assessment.agreement_id);
    const profile = assertProfileScope(getPackagingProfileOrThrow(agreement.profile_id), context);
    assertProfileAuthorized(profile, context, 'EMPLOYEE_VEHICLE_ASSESSMENT_APPROVE');
    const approver = String(context.userId || '').trim();
    const decision = String(input.decision || '').toUpperCase();
    if (!approver) throw new HttpError('An authenticated independent approver is required.', 403);
    if (approver === assessment.assessor_user_id) throw new HttpError('The assessor cannot approve their own accounting assessment.', 403);
    if (!['APPROVED', 'REJECTED'].includes(decision)) throw new HttpError('Decision must be APPROVED or REJECTED.', 400);
    if (!String(input.rationale || '').trim()) throw new HttpError('Approval rationale is required.', 400);
    try {
      db.prepare(
        'INSERT INTO employee_vehicle_assessment_approvals (assessment_id, approver_user_id, decision, rationale) VALUES (?, ?, ?, ?)'
      ).run(assessment.id, approver, decision, String(input.rationale).trim());
    } catch (error) {
      if (/UNIQUE constraint/.test(String(error.message))) throw new HttpError('This assessment already has an immutable decision.', 409);
      throw error;
    }
    return db.prepare(
      'SELECT x.*, ap.approver_user_id, ap.decision, ap.rationale AS approval_rationale, ap.decided_at ' +
      'FROM employee_vehicle_accounting_assessments x JOIN employee_vehicle_assessment_approvals ap ON ap.assessment_id = x.id WHERE x.id = ?'
    ).get(assessment.id);
  }

  function getLatestApprovedEmployeeVehicleAssessment(agreementId) {
    return db.prepare(
      'SELECT x.*, ap.approver_user_id, ap.decision, ap.rationale AS approval_rationale ' +
      'FROM employee_vehicle_accounting_assessments x ' +
      'JOIN employee_vehicle_assessment_approvals ap ON ap.assessment_id = x.id ' +
      'WHERE x.agreement_id = ? AND x.version = (' +
      'SELECT MAX(x2.version) FROM employee_vehicle_accounting_assessments x2 WHERE x2.agreement_id = x.agreement_id' +
      ')'
    ).get(String(agreementId)) || null;
  }

  function getEmployeeVehicleAgreementSuccessionOrThrow(successionId) {
    const succession = db.prepare(
      'SELECT s.*, d.approver_user_id, d.decision, d.rationale AS decision_rationale, d.decided_at ' +
      'FROM employee_vehicle_agreement_successions s ' +
      'LEFT JOIN employee_vehicle_agreement_succession_decisions d ON d.succession_id = s.id WHERE s.id = ?'
    ).get(Number(successionId));
    if (!succession) throw new HttpError('Employee-vehicle agreement succession not found.', 404);
    return succession;
  }

  function createEmployeeVehicleAgreementSuccession(predecessorAgreementId, input = {}, context = {}) {
    return withTransaction(db, () => {
    const predecessor = getEmployeeVehicleAgreementOrThrow(predecessorAgreementId);
    const predecessorProfile = assertProfileScope(getPackagingProfileOrThrow(predecessor.profile_id), context);
    const successorDeedId = Number(input.successorDeedId);
    if (!Number.isSafeInteger(successorDeedId) || successorDeedId <= 0) {
      throw new HttpError('successorDeedId must identify the successor vehicle deed.', 400);
    }
    const successor = db.prepare(
      'SELECT a.* FROM employee_vehicle_agreements a JOIN novated_deeds d ON d.id = a.deed_id WHERE d.id = ?'
    ).get(successorDeedId);
    if (!successor) throw new HttpError('Successor deed must already have a canonical employee-vehicle agreement.', 404);
    if (successor.agreement_id === predecessor.agreement_id) {
      throw new HttpError('An agreement cannot succeed itself.', 409);
    }
    const successorProfile = assertProfileScope(getPackagingProfileOrThrow(successor.profile_id), context);
    if (String(successorProfile.entity_id) !== String(predecessorProfile.entity_id) ||
        Number(successorProfile.ledger_id) !== Number(predecessorProfile.ledger_id)) {
      throw new HttpError('Predecessor and successor agreements must belong to the same entity and ledger.', 409);
    }
    const predecessorDeed = db.prepare('SELECT * FROM novated_deeds WHERE id = ?').get(predecessor.deed_id);
    const successorDeed = db.prepare('SELECT * FROM novated_deeds WHERE id = ?').get(successor.deed_id);
    if (!predecessorDeed || !successorDeed || predecessorDeed.status !== 'ACTIVE' || successorDeed.status !== 'ACTIVE') {
      throw new HttpError('Only active predecessor and successor deeds can participate in an agreement transition.', 409);
    }
    if (Number(predecessor.profile_id) !== Number(successor.profile_id) &&
        (!String(predecessorDeed.employee_ref || '').trim() ||
         String(predecessorDeed.employee_ref) !== String(successorDeed.employee_ref))) {
      throw new HttpError('Cross-profile successor deeds require the same explicit employee reference.', 409);
    }
    const proposedBy = String(context.userId || '').trim();
    if (!proposedBy) throw new HttpError('An authenticated proposer is required.', 403);
    assertProfileAuthorized(predecessorProfile, context, 'EMPLOYEE_VEHICLE_SUCCESSION_PROPOSE');
    const predecessorAssessment = getLatestApprovedEmployeeVehicleAssessment(predecessor.agreement_id);
    if (!predecessorAssessment || predecessorAssessment.decision !== 'APPROVED') {
      throw new HttpError('The predecessor agreement must have a current independently approved accounting assessment.', 409);
    }
    const effectiveDate = normalizeIsoDate(input.effectiveDate);
    if (!effectiveDate) throw new HttpError('effectiveDate must be a valid YYYY-MM-DD date.', 400);
    if (effectiveDate < String(predecessor.effective_from) || effectiveDate < String(predecessorAssessment.effective_from)) {
      throw new HttpError('A successor transition cannot take effect before the predecessor agreement and its approved assessment.', 409);
    }
    if (effectiveDate !== String(successor.effective_from)) {
      throw new HttpError('The successor agreement effective date must equal the approved transition date to prevent overlap or a coverage gap.', 409);
    }
    const transitionType = String(input.transitionType || '').toUpperCase();
    const transitionTypes = [
      'LEGAL_WRAPPER_CHANGE', 'ACCOUNTING_RECLASSIFICATION', 'CONTRACTUAL_VARIATION',
      'EMPLOYER_CHANGE', 'TERMINATION', 'OTHER',
    ];
    if (!transitionTypes.includes(transitionType)) throw new HttpError('Unsupported agreement transition type.', 400);
    const accountingConsequence = String(input.accountingConsequence || '').toUpperCase();
    const consequences = ['COMMENCEMENT', 'MODIFICATION', 'TERMINATION', 'CONTINUATION', 'NO_GL_ENTRY'];
    if (!consequences.includes(accountingConsequence)) throw new HttpError('An explicit supported accounting consequence is required.', 400);
    const rationale = String(input.rationale || '').trim();
    const evidence = input.evidence;
    if (rationale.length < 10) throw new HttpError('A transition rationale of at least ten characters is required.', 400);
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) || !Object.keys(evidence).length) {
      throw new HttpError('Successor transition requires non-empty supporting evidence.', 400);
    }
    const prior = db.prepare(
      'SELECT s.id, d.decision FROM employee_vehicle_agreement_successions s ' +
      'LEFT JOIN employee_vehicle_agreement_succession_decisions d ON d.succession_id = s.id ' +
      'WHERE s.predecessor_agreement_id = ? ORDER BY s.id DESC LIMIT 1'
    ).get(predecessor.agreement_id);
    const existingSuccessorLink = db.prepare(
      'SELECT id FROM employee_vehicle_agreement_successions WHERE successor_agreement_id = ?'
    ).get(successor.agreement_id);
    if (existingSuccessorLink) {
      throw new HttpError('The proposed successor agreement already participates in a predecessor transition.', 409);
    }
    if (prior && (!prior.decision || prior.decision === 'APPROVED')) {
      throw new HttpError('The predecessor already has a pending or approved successor transition.', 409);
    }
    const transitionId = 'EVS-' + crypto.randomUUID();
    const info = db.prepare(
      'INSERT INTO employee_vehicle_agreement_successions (transition_id, predecessor_agreement_id, successor_agreement_id, ' +
      'transition_type, accounting_consequence, effective_date, rationale, evidence_json, proposed_by) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      transitionId, predecessor.agreement_id, successor.agreement_id, transitionType,
      accountingConsequence, effectiveDate, rationale, JSON.stringify(evidence), proposedBy
    );
    return getEmployeeVehicleAgreementSuccessionOrThrow(Number(info.lastInsertRowid));
    });
  }

  function decideEmployeeVehicleAgreementSuccession(successionId, input = {}, context = {}) {
    return withTransaction(db, () => {
    const succession = getEmployeeVehicleAgreementSuccessionOrThrow(successionId);
    if (succession.decision) throw new HttpError('This successor transition already has an immutable decision.', 409);
    const predecessor = getEmployeeVehicleAgreementOrThrow(succession.predecessor_agreement_id);
    const successor = getEmployeeVehicleAgreementOrThrow(succession.successor_agreement_id);
    const predecessorProfile = assertProfileScope(getPackagingProfileOrThrow(predecessor.profile_id), context);
    const successorProfile = getPackagingProfileOrThrow(successor.profile_id);
    if (String(successorProfile.entity_id) !== String(predecessorProfile.entity_id) ||
        Number(successorProfile.ledger_id) !== Number(predecessorProfile.ledger_id)) {
      throw new HttpError('Predecessor and successor agreements must remain in the same entity and ledger.', 409);
    }
    assertProfileAuthorized(predecessorProfile, context, 'EMPLOYEE_VEHICLE_SUCCESSION_APPROVE');
    const approver = String(context.userId || '').trim();
    if (!approver) throw new HttpError('An authenticated independent approver is required.', 403);
    if (approver === succession.proposed_by) throw new HttpError('The proposer cannot approve their own successor transition.', 403);
    const decision = String(input.decision || '').toUpperCase();
    if (!['APPROVED', 'REJECTED'].includes(decision)) throw new HttpError('Decision must be APPROVED or REJECTED.', 400);
    const rationale = String(input.rationale || '').trim();
    if (rationale.length < 10) throw new HttpError('Decision rationale of at least ten characters is required.', 400);
    if (decision === 'APPROVED') {
      const successorAssessment = getLatestApprovedEmployeeVehicleAssessment(successor.agreement_id);
      if (!successorAssessment || successorAssessment.decision !== 'APPROVED') {
        throw new HttpError('The successor agreement requires its own current independently approved accounting assessment before transition approval.', 409);
      }
      if (String(successorAssessment.effective_from) > String(succession.effective_date)) {
        throw new HttpError('The successor accounting assessment cannot take effect after the successor agreement transition.', 409);
      }
      const predecessorAssessment = getLatestApprovedEmployeeVehicleAssessment(predecessor.agreement_id);
      if (!predecessorAssessment || predecessorAssessment.decision !== 'APPROVED') {
        throw new HttpError('The predecessor agreement no longer has a current approved assessment.', 409);
      }
      const approvedPrior = db.prepare(
        "SELECT 1 FROM employee_vehicle_agreement_successions s JOIN employee_vehicle_agreement_succession_decisions d ON d.succession_id = s.id WHERE s.predecessor_agreement_id = ? AND d.decision = 'APPROVED' LIMIT 1"
      ).get(predecessor.agreement_id);
      if (approvedPrior) throw new HttpError('The predecessor already has an approved successor transition.', 409);
    }
    try {
      db.prepare(
        'INSERT INTO employee_vehicle_agreement_succession_decisions (succession_id, approver_user_id, decision, rationale) VALUES (?, ?, ?, ?)'
      ).run(succession.id, approver, decision, rationale);
    } catch (error) {
      if (/UNIQUE constraint/.test(String(error.message))) throw new HttpError('This successor transition already has an immutable decision.', 409);
      throw error;
    }
    return getEmployeeVehicleAgreementSuccessionOrThrow(succession.id);
    });
  }

  function createNovatedDeed(contractId, input = {}, context = {}) {
    const contract = getContractOrThrow(db, contractId);
    if (context.entityId && String(contract.entity_id) !== String(context.entityId)) {
      throw new HttpError('Lease contract is outside the active entity scope.', 404);
    }
    if (context.ledgerId && Number(contract.ledger_id) !== Number(context.ledgerId)) {
      throw new HttpError('Lease contract is outside the active ledger scope.', 404);
    }
    // The route creates the underlying contract with lease_type='novated',
    // while arrangement_type is still at its schema default until the deed
    // exists. Evaluate the Novated role against that explicit lease type;
    // otherwise NOVATED_PACKAGING_ADMIN is incorrectly rejected as a
    // non-Novated commercial-lease grant before this function can classify it.
    if (String(contract.lease_type || '').toLowerCase() !== 'novated') {
      throw new HttpError('A Novated deed can only be created for a contract whose lease type is novated.', 409, 'NOVATED_LEASE_TYPE_REQUIRED');
    }
    const auth = rbac.assertAuthorized({
      userId: context.userId || 'system', bookId: context.bookId || 'default',
      allowedRoles: ['NOVATED_PACKAGING_ADMIN', 'LEASING_ADMIN', 'LEASE_ADMINISTRATOR'],
      contract: { ...contract, arrangement_type: 'NOVATED' },
      action: 'NOVATED_DEED_CREATE',
    });
    if (String(contract.arrangement_type || '').toUpperCase() !== 'NOVATED') {
      db.prepare("UPDATE lease_contracts SET arrangement_type = 'NOVATED' WHERE id = ?").run(contract.id);
    }
    return withTransaction(db, () => {
      let profile;
      if (input.profileId !== undefined && input.profileId !== null) {
        profile = assertProfileScope(getPackagingProfileOrThrow(input.profileId), {
          entityId: contract.entity_id, ledgerId: contract.ledger_id,
        });
      } else {
        const info = db.prepare(
          'INSERT INTO novated_packaging_profiles (entity_id, ledger_id, employee_name, employer_name, provider_name, account_reference, pay_frequency, notes) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(contract.entity_id, contract.ledger_id, String(input.employeeName || input.employeeRef || ''),
          String(input.employerName || input.employerEntityId || ''), String(input.providerName || input.packagingProviderEntityId || ''),
          String(input.accountReference || ''), String(input.payFrequency || 'FORTNIGHTLY').toUpperCase(), String(input.notes || ''));
        profile = getPackagingProfileOrThrow(Number(info.lastInsertRowid));
      }
      const values = resolveNovatedDeedValues(input);
      const columns = Object.keys(values);
      const info = db.prepare(
        'INSERT INTO novated_deeds (contract_id, profile_id, employer_entity_id, packaging_provider_entity_id, employee_ref, ' +
        columns.join(', ') + ', status) VALUES (?, ?, ?, ?, ?, ' + columns.map(() => '?').join(', ') + ", 'ACTIVE')"
      ).run(contract.id, profile.id, String(input.employerEntityId || profile.employer_name || ''),
        String(input.packagingProviderEntityId || profile.provider_name || ''), String(input.employeeRef || profile.employee_name || ''),
        ...columns.map((column) => values[column]));
      const deedId = Number(info.lastInsertRowid);
      const legalWrapperType = String(input.legalWrapperType || 'NOVATED_DEED').toUpperCase();
      const legalWrapperTypes = [
        'NOVATED_DEED', 'FULL_NOVATION', 'SPLIT_FULL_NOVATION',
        'PARTIAL_NOVATION', 'REIMBURSEMENT', 'HEAD_LEASE_SUBLEASE', 'OTHER',
      ];
      if (!legalWrapperTypes.includes(legalWrapperType)) {
        throw new HttpError('Unsupported employee-vehicle legal wrapper type.', 400);
      }
      db.prepare(
        'INSERT INTO employee_vehicle_agreements (agreement_id, profile_id, deed_id, legal_wrapper_type, jurisdiction, effective_from, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(
        'EMP-VEH-' + crypto.randomUUID(), profile.id, deedId,
        legalWrapperType,
        String(input.jurisdiction || 'AU').toUpperCase(),
        String(values.deed_start_date), String(context.userId || 'system')
      );
      rbac.recordApprovalLog({
        aggregateType: 'novated_deed', aggregateId: deedId, action: 'NOVATED_DEED_CREATE',
        actorUserId: context.userId || 'system', actorRole: auth.roleKey, decision: 'RECORDED',
        reason: JSON.stringify({ profileId: profile.id, contractId: contract.id, deed: values }),
      });
      return db.prepare('SELECT * FROM novated_deeds WHERE id = ?').get(deedId);
    });
  }

  function updateNovatedDeed(deedId, updates = {}, context = {}) {
    const deed = db.prepare('SELECT * FROM novated_deeds WHERE id = ?').get(Number(deedId));
    if (!deed) throw new HttpError('Novated deed #' + deedId + ' not found.', 404);
    const profile = assertProfileScope(getPackagingProfileOrThrow(deed.profile_id), context);
    if (deed.status !== 'ACTIVE') throw new HttpError('A settled or reverted deed cannot be edited.', 409);
    const contract = getContractOrThrow(db, deed.contract_id);
    const auth = rbac.assertAuthorized({
      userId: context.userId || 'system', bookId: context.bookId || 'default',
      allowedRoles: ['NOVATED_PACKAGING_ADMIN', 'LEASING_ADMIN', 'LEASE_ADMINISTRATOR'],
      contract, action: 'NOVATED_DEED_UPDATE',
    });
    if (deed.lifecycle_reconciliation_status === 'REVIEW_REQUIRED') {
      throw new HttpError('Legacy Novated lifecycle state must be reconciled before editing this deed.', 409);
    }
    const values = resolveNovatedDeedValues(updates, deed);
    const changes = {};
    for (const [column, after] of Object.entries(values)) {
      const before = deed[column] ?? null;
      if (before !== after) changes[column] = { from: before, to: after };
    }
    if (['opening_residual_savings_cents', 'residual_asset_account_id', 'midterm_as_of_date'].some((key) => Object.hasOwn(changes, key))) {
      novatedOpening.assertProfileOpeningFieldsMutable(profile);
    }
    if (!Object.keys(changes).length) return { deed, changes };
    return withTransaction(db, () => {
      const assignments = Object.keys(values).map((column) => column + ' = ?').join(', ');
      db.prepare('UPDATE novated_deeds SET ' + assignments + ' WHERE id = ?')
        .run(...Object.keys(values).map((column) => values[column]), deed.id);

      // The deed is the Novated-specific detail record, but its linked lease contract
      // remains the canonical contract used by the rest of Entry.Lease. Keep the
      // shared contract projection in sync in this same transaction.
      const contractFieldMap = {
        vehicle_label: 'title',
        financier_name: 'counterparty_name',
        legacy_contract_ref: 'contract_number',
        deed_start_date: 'primary_start_date',
        deed_end_date: 'maturity_date',
        monthly_lease_net_cents: 'periodic_payment_cents',
        fbt_base_cost_cents: 'principal_cents',
      };
      const contractChanges = Object.entries(contractFieldMap)
        .filter(([deedColumn]) => Object.hasOwn(changes, deedColumn))
        .map(([deedColumn, contractColumn]) => [contractColumn, values[deedColumn]]);
      if (contractChanges.length) {
        const contractAssignments = contractChanges.map(([column]) => column + ' = ?').join(', ');
        db.prepare('UPDATE lease_contracts SET ' + contractAssignments +
          ", updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?")
          .run(...contractChanges.map(([, value]) => value), contract.id);
      }
      rbac.recordApprovalLog({
        aggregateType: 'novated_deed', aggregateId: deed.id, action: 'NOVATED_DEED_UPDATE',
        actorUserId: context.userId || 'system', actorRole: auth.roleKey, decision: 'RECORDED',
        reason: JSON.stringify({ profileId: profile.id, contractId: contract.id, changes, contractChanges }),
      });
      return { deed: db.prepare('SELECT * FROM novated_deeds WHERE id = ?').get(deed.id), changes };
    });
  }

  function resolveProfileDeed(profileId, deedId) {
    if (deedId === undefined || deedId === null || deedId === '') return null;
    const deed = db.prepare('SELECT * FROM novated_deeds WHERE id = ? AND profile_id = ?').get(Number(deedId), Number(profileId));
    if (!deed) throw new HttpError('Deed attribution must belong to the packaging profile.', 409);
    return deed;
  }


  function resolvePackagingScheduleValues(profile, input = {}, existing = null) {
    const deedId = input.deedId !== undefined
      ? (input.deedId === null || input.deedId === '' ? null : Number(input.deedId))
      : (existing ? (existing.deed_id === null ? null : Number(existing.deed_id)) : null);
    if (deedId !== null) {
      const attributedDeed = resolveProfileDeed(profile.id, deedId);
      if (attributedDeed.status !== 'ACTIVE') {
        throw new HttpError('Schedules cannot be created or changed for a settled or reverted deed.', 409);
      }
    }
    const componentType = String(input.componentType ?? existing?.component_type ?? 'other').toLowerCase();
    if (!VALID_COMPONENT_TYPES.has(componentType)) throw new HttpError('Invalid packaging schedule component type.', 400);
    const defaultTaxType = input.preTaxAmountCents !== undefined && input.postTaxEcmAmountCents !== undefined
      ? (Number(input.preTaxAmountCents) > 0 && Number(input.postTaxEcmAmountCents) > 0 ? 'mixed'
        : (Number(input.postTaxEcmAmountCents) > 0 ? 'post_tax' : 'pre_tax'))
      : (existing?.tax_type || 'pre_tax');
    const taxType = String(input.taxType ?? defaultTaxType).toLowerCase();
    if (!VALID_TAX_TYPES.has(taxType) && taxType !== 'mixed') {
      throw new HttpError('taxType must be pre_tax or post_tax.', 400);
    }
    const rawAmount = input.amountPerPayCents !== undefined
      ? Number(input.amountPerPayCents)
      : input.amountPerPay !== undefined
        ? Math.round(Number(input.amountPerPay) * 100)
        : existing
          ? Number(existing.amount_per_pay_cents)
          : Number(input.preTaxAmountCents || 0) + Number(input.postTaxEcmAmountCents || 0);
    if (!Number.isSafeInteger(rawAmount) || rawAmount <= 0) {
      throw new HttpError('Amount per pay must be a positive integer number of cents.', 400);
    }
    const effectiveFrom = normalizeIsoDate(input.effectiveFrom ?? existing?.effective_from ?? '');
    if (!effectiveFrom) throw new HttpError('effectiveFrom (YYYY-MM-DD) is required.', 400);
    const rawTo = input.effectiveTo !== undefined ? input.effectiveTo : (existing?.effective_to || null);
    const effectiveTo = rawTo ? normalizeIsoDate(rawTo) : null;
    if (rawTo && !effectiveTo) throw new HttpError('effectiveTo must be a valid YYYY-MM-DD date.', 400);
    if (effectiveTo && effectiveTo < effectiveFrom) {
      throw new HttpError('effectiveTo must be on or after effectiveFrom.', 400);
    }
    const payFrequency = String(input.payFrequency ?? existing?.pay_frequency ?? profile.pay_frequency).toUpperCase();
    if (!['WEEKLY', 'FORTNIGHTLY', 'MONTHLY'].includes(payFrequency)) {
      throw new HttpError('Invalid schedule pay frequency.', 400);
    }
    let preTax = input.preTaxAmountCents !== undefined
      ? Number(input.preTaxAmountCents)
      : (taxType === 'post_tax' ? 0 : rawAmount);
    let postTax = input.postTaxEcmAmountCents !== undefined
      ? Number(input.postTaxEcmAmountCents)
      : (taxType === 'post_tax' ? rawAmount : 0);
    if (taxType === 'mixed' && input.preTaxAmountCents === undefined && input.postTaxEcmAmountCents === undefined) {
      preTax = Number(existing?.pre_tax_amount_cents || 0);
      postTax = Number(existing?.post_tax_ecm_amount_cents || 0);
    }
    if (![preTax, postTax].every((value) => Number.isSafeInteger(value) && value >= 0)) {
      throw new HttpError('Schedule tax amounts must be non-negative integer cents.', 400);
    }
    const fbtMethod = String(input.fbtMethod ?? existing?.fbt_method ?? 'ECM_STATUTORY').toUpperCase();
    if (!['ECM_STATUTORY', 'EV_FBT_EXEMPT', 'OPERATING_COST'].includes(fbtMethod)) {
      throw new HttpError('Invalid FBT method.', 400);
    }
    const gstCreditEligible = input.gstCreditEligible === undefined
      ? Number(existing?.gst_credit_eligible ?? 1)
      : (input.gstCreditEligible === false ? 0 : 1);
    return { deedId, componentType, taxType, amountPerPayCents: rawAmount, effectiveFrom, effectiveTo,
      payFrequency, preTaxAmountCents: preTax, postTaxEcmAmountCents: postTax, fbtMethod, gstCreditEligible };
  }

  function createPackagingSchedule(profileId, input = {}, context = {}) {
    const profile = assertProfileScope(getPackagingProfileOrThrow(profileId), context);
    const values = resolvePackagingScheduleValues(profile, input);
    const deed = resolveProfileDeed(profile.id, values.deedId);
    const contract = deed ? getContractOrThrow(db, deed.contract_id) : getProfileContract(profile.id);
    const auth = assertProfileAuthorized(profile, context, 'NOVATED_SCHEDULE_ADD', contract);
    return withTransaction(db, () => {
      const info = db.prepare(
        'INSERT INTO packaging_deduction_schedules (profile_id, deed_id, component_type, tax_type, amount_per_pay_cents, ' +
        'effective_from, effective_to, pay_frequency, pre_tax_amount_cents, post_tax_ecm_amount_cents, fbt_method, gst_credit_eligible) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(profile.id, deed ? deed.id : null, values.componentType, values.taxType, values.amountPerPayCents,
        values.effectiveFrom, values.effectiveTo, values.payFrequency, values.preTaxAmountCents,
        values.postTaxEcmAmountCents, values.fbtMethod, values.gstCreditEligible);
      const scheduleId = Number(info.lastInsertRowid);
      rbac.recordApprovalLog({
        aggregateType: 'novated_packaging_schedule',
        aggregateId: scheduleId,
        action: 'NOVATED_SCHEDULE_CREATE',
        actorUserId: context.userId || 'system',
        actorRole: auth.roleKey,
        decision: 'RECORDED',
        reason: JSON.stringify({ profileId: profile.id, deedId: deed ? deed.id : null, after: values }),
      });
      return db.prepare('SELECT * FROM packaging_deduction_schedules WHERE id = ?').get(scheduleId);
    });
  }

  function updatePackagingSchedule(profileId, scheduleId, updates = {}, context = {}) {
    const profile = assertProfileScope(getPackagingProfileOrThrow(profileId), context);
    const existing = db.prepare(
      'SELECT * FROM packaging_deduction_schedules WHERE id = ? AND profile_id = ?'
    ).get(Number(scheduleId), profile.id);
    if (!existing) throw new HttpError('Packaging schedule #' + scheduleId + ' not found.', 404);
    const values = resolvePackagingScheduleValues(profile, updates, existing);
    const deed = resolveProfileDeed(profile.id, values.deedId);
    const contract = deed ? getContractOrThrow(db, deed.contract_id) : getProfileContract(profile.id);
    const auth = assertProfileAuthorized(profile, context, 'NOVATED_SCHEDULE_UPDATE', contract);
    const before = {
      deedId: existing.deed_id === null ? null : Number(existing.deed_id),
      componentType: existing.component_type,
      taxType: existing.tax_type,
      amountPerPayCents: Number(existing.amount_per_pay_cents),
      effectiveFrom: existing.effective_from,
      effectiveTo: existing.effective_to,
      payFrequency: existing.pay_frequency,
      preTaxAmountCents: Number(existing.pre_tax_amount_cents),
      postTaxEcmAmountCents: Number(existing.post_tax_ecm_amount_cents),
      fbtMethod: existing.fbt_method,
      gstCreditEligible: Number(existing.gst_credit_eligible),
    };
    const after = values;
    const changes = {};
    for (const key of Object.keys(after)) {
      if (before[key] !== after[key]) changes[key] = { from: before[key], to: after[key] };
    }
    if (!Object.keys(changes).length) {
      return { schedule: existing, before, after, changes };
    }
    return withTransaction(db, () => {
      db.prepare(
        'UPDATE packaging_deduction_schedules SET deed_id = ?, component_type = ?, tax_type = ?, amount_per_pay_cents = ?, ' +
        'effective_from = ?, effective_to = ?, pay_frequency = ?, pre_tax_amount_cents = ?, post_tax_ecm_amount_cents = ?, ' +
        'fbt_method = ?, gst_credit_eligible = ? WHERE id = ? AND profile_id = ?'
      ).run(deed ? deed.id : null, values.componentType, values.taxType, values.amountPerPayCents,
        values.effectiveFrom, values.effectiveTo, values.payFrequency, values.preTaxAmountCents,
        values.postTaxEcmAmountCents, values.fbtMethod, values.gstCreditEligible, Number(scheduleId), profile.id);
      rbac.recordApprovalLog({
        aggregateType: 'novated_packaging_schedule',
        aggregateId: Number(scheduleId),
        action: 'NOVATED_SCHEDULE_UPDATE',
        actorUserId: context.userId || 'system',
        actorRole: auth.roleKey,
        decision: 'RECORDED',
        reason: JSON.stringify({ profileId: profile.id, before, after, changes }),
      });
      return { schedule: db.prepare('SELECT * FROM packaging_deduction_schedules WHERE id = ?').get(Number(scheduleId)),
        before, after, changes };
    });
  }

  function deletePackagingSchedule(profileId, scheduleId, context = {}) {
    const profile = assertProfileScope(getPackagingProfileOrThrow(profileId), context);
    const existing = db.prepare(
      'SELECT * FROM packaging_deduction_schedules WHERE id = ? AND profile_id = ?'
    ).get(Number(scheduleId), profile.id);
    if (!existing) throw new HttpError('Packaging schedule #' + scheduleId + ' not found.', 404);
    const deed = resolveProfileDeed(profile.id, existing.deed_id);
    const contract = deed ? getContractOrThrow(db, deed.contract_id) : getProfileContract(profile.id);
    const auth = assertProfileAuthorized(profile, context, 'NOVATED_SCHEDULE_DELETE', contract);
    return withTransaction(db, () => {
      db.prepare('DELETE FROM packaging_deduction_schedules WHERE id = ? AND profile_id = ?')
        .run(Number(scheduleId), profile.id);
      const before = {
        deedId: existing.deed_id === null ? null : Number(existing.deed_id),
        componentType: existing.component_type,
        taxType: existing.tax_type,
        amountPerPayCents: Number(existing.amount_per_pay_cents),
        effectiveFrom: existing.effective_from,
        effectiveTo: existing.effective_to,
        payFrequency: existing.pay_frequency,
        preTaxAmountCents: Number(existing.pre_tax_amount_cents),
        postTaxEcmAmountCents: Number(existing.post_tax_ecm_amount_cents),
        fbtMethod: existing.fbt_method,
        gstCreditEligible: Number(existing.gst_credit_eligible),
      };
      rbac.recordApprovalLog({
        aggregateType: 'novated_packaging_schedule',
        aggregateId: Number(scheduleId),
        action: 'NOVATED_SCHEDULE_DELETE',
        actorUserId: context.userId || 'system',
        actorRole: auth.roleKey,
        decision: 'RECORDED',
        reason: JSON.stringify({ profileId: profile.id, before }),
      });
      return { deletedId: Number(scheduleId), deletedItem: before };
    });
  }

  function addPackagingSchedule(deedId, input = {}, context = {}) {
    const deed = db.prepare('SELECT * FROM novated_deeds WHERE id = ?').get(Number(deedId));
    if (!deed) throw new HttpError('Novated deed #' + deedId + ' not found.', 404);
    return createPackagingSchedule(deed.profile_id, { ...input, deedId: deed.id }, context);
  }

  function listPackagingSchedules(profileId, { asOfDate = null, entityId = null, ledgerId = null } = {}) {
    assertProfileScope(getPackagingProfileOrThrow(profileId), { entityId, ledgerId });
    const clauses = ['profile_id = ?'];
    const params = [Number(profileId)];
    if (asOfDate) { clauses.push('effective_from <= ?'); params.push(String(asOfDate).slice(0, 10)); clauses.push('(effective_to IS NULL OR effective_to >= ?)'); params.push(String(asOfDate).slice(0, 10)); }
    return db.prepare('SELECT * FROM packaging_deduction_schedules WHERE ' + clauses.join(' AND ') + ' ORDER BY effective_from, id').all(...params);
  }

  function recomputePackagingPoolBalances(profileId) {
    const rows = db.prepare(
      'SELECT id, tx_type, gross_amount_cents FROM packaging_pool_transactions WHERE profile_id = ? ORDER BY tx_date, id'
    ).all(Number(profileId));
    let balance = 0;
    const update = db.prepare('UPDATE packaging_pool_transactions SET running_pool_balance_cents = ? WHERE id = ?');
    for (const row of rows) {
      const inflow = row.tx_type === 'DEDUCTION_INFLOW' || row.tx_type === 'REFUND';
      balance += (inflow ? 1 : -1) * Number(row.gross_amount_cents || 0);
      update.run(balance, row.id);
    }
    return balance;
  }

  function createPackagingPoolTransaction(profileId, input = {}, context = {}) {
    const profile = assertProfileScope(getPackagingProfileOrThrow(profileId), context);
    const deed = resolveProfileDeed(profile.id, input.deedId);
    if (deed && deed.status !== 'ACTIVE') {
      throw new HttpError('Pool transactions cannot be posted against a settled or reverted deed.', 409);
    }
    const contract = deed ? getContractOrThrow(db, deed.contract_id) : getProfileContract(profile.id);
    assertProfileAuthorized(profile, context, 'NOVATED_POOL_POST', contract);
    const type = String(input.txType || 'DEDUCTION_INFLOW').toUpperCase();
    const allowed = ['DEDUCTION_INFLOW', 'FINANCE_PAYMENT', 'FUEL', 'REGO', 'INSURANCE', 'SERVICING', 'TYRES', 'ADMIN_FEE', 'REFUND'];
    if (!allowed.includes(type)) throw new HttpError('Unsupported packaging pool transaction type.', 400);
    const gross = Math.max(0, Math.round(Number(input.grossAmountCents || 0)));
    const gst = Math.max(0, Math.round(Number(input.gstAmountCents || 0)));
    const net = input.netAmountCents === undefined ? gross - gst : Math.round(Number(input.netAmountCents));
    const txDate = String(input.txDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    return withTransaction(db, () => {
      const info = db.prepare(
        'INSERT INTO packaging_pool_transactions (profile_id, deed_id, tx_date, tx_type, source_event_type, gross_amount_cents, ' +
        'gst_amount_cents, net_amount_cents, pre_tax_amount_cents, post_tax_amount_cents, journal_entry_id, memo, external_ref) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(profile.id, deed ? deed.id : null, txDate, type, String(input.sourceEventType || ''), gross, gst, net,
        Math.max(0, Math.round(Number(input.preTaxAmountCents || 0))), Math.max(0, Math.round(Number(input.postTaxAmountCents || 0))),
        input.journalEntryId === undefined ? null : Number(input.journalEntryId), String(input.memo || ''), String(input.externalRef || ''));
      const balance = recomputePackagingPoolBalances(profile.id);
      const tx = db.prepare('SELECT * FROM packaging_pool_transactions WHERE id = ?').get(Number(info.lastInsertRowid));
      const transactionBalance = Number(tx.running_pool_balance_cents || 0);
      // A profile-pool row is an operational subledger fact, not proof of an
      // employer-owned GL asset or a complete Books posting instruction. Keep
      // it local until #524 defines the versioned producer/consumer contract.
      return { transaction: tx, runningPoolBalanceCents: transactionBalance,
        currentPoolBalanceCents: balance, outboxEvent: null };
    });
  }

  function postPackagingPoolTransaction(deedId, input = {}, context = {}) {
    const deed = db.prepare('SELECT * FROM novated_deeds WHERE id = ?').get(Number(deedId));
    if (!deed) throw new HttpError('Novated deed #' + deedId + ' not found.', 404);
    return createPackagingPoolTransaction(deed.profile_id, { ...input, deedId: deed.id }, context);
  }

  function listPackagingPoolTransactions(profileId, { asOfDate = null, entityId = null, ledgerId = null } = {}) {
    assertProfileScope(getPackagingProfileOrThrow(profileId), { entityId, ledgerId });
    return db.prepare(
      'SELECT * FROM packaging_pool_transactions WHERE profile_id = ?' +
      (asOfDate ? ' AND tx_date <= ?' : '') + ' ORDER BY tx_date, id'
    ).all(...(asOfDate ? [Number(profileId), String(asOfDate).slice(0, 10)] : [Number(profileId)]));
  }


  function reversePackagingPoolTransaction(profileId, transactionId, input = {}, context = {}) {
    const profile = assertProfileScope(getPackagingProfileOrThrow(profileId), context);
    const original = db.prepare(
      'SELECT * FROM packaging_pool_transactions WHERE id = ? AND profile_id = ?'
    ).get(Number(transactionId), profile.id);
    if (!original) throw new HttpError('Packaging pool transaction #' + transactionId + ' not found.', 404);
    if (original.correction_of_transaction_id !== null) {
      throw new HttpError('A correction reversal cannot itself be reversed; post a new compensating event.', 409);
    }
    const priorCorrection = db.prepare(
      'SELECT id FROM packaging_pool_transactions WHERE correction_of_transaction_id = ?'
    ).get(original.id);
    if (priorCorrection) throw new HttpError('This pool transaction has already been reversed.', 409);
    const reason = String(input.reason || '').trim();
    if (reason.length < 5) throw new HttpError('A correction reason of at least five characters is required.', 400);
    const correctionDate = normalizeIsoDate(input.correctionDate || new Date().toISOString().slice(0, 10));
    if (!correctionDate) throw new HttpError('correctionDate must be a valid YYYY-MM-DD date.', 400);
    const deed = resolveProfileDeed(profile.id, original.deed_id);
    const contract = deed ? getContractOrThrow(db, deed.contract_id) : getProfileContract(profile.id);
    const auth = assertProfileAuthorized(profile, context, 'NOVATED_POOL_REVERSE', contract);
    const wasInflow = original.tx_type === 'DEDUCTION_INFLOW' || original.tx_type === 'REFUND';
    const reversalType = wasInflow ? 'ADMIN_FEE' : 'REFUND';
    const sourceEventType = original.source_event_type || (
      original.tx_type === 'DEDUCTION_INFLOW' ? 'payroll_deduction' :
      original.tx_type === 'FINANCE_PAYMENT' ? 'financier_payment' :
      original.tx_type === 'REFUND' ? 'employee_reimbursement' : 'running_cost_disbursement'
    );
    return withTransaction(db, () => {
      const info = db.prepare(
        'INSERT INTO packaging_pool_transactions (profile_id, deed_id, tx_date, tx_type, source_event_type, ' +
        'gross_amount_cents, gst_amount_cents, net_amount_cents, pre_tax_amount_cents, post_tax_amount_cents, ' +
        'journal_entry_id, memo, external_ref, correction_of_transaction_id, correction_reason, corrected_by) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        profile.id, original.deed_id, correctionDate, reversalType, sourceEventType,
        Number(original.gross_amount_cents), -Number(original.gst_amount_cents),
        -Number(original.net_amount_cents), -Number(original.pre_tax_amount_cents),
        -Number(original.post_tax_amount_cents), original.journal_entry_id,
        'Correction reversal for transaction #' + original.id + ': ' + reason,
        'REVERSAL-' + original.id, original.id, reason, String(context.userId || 'system')
      );
      const reversalId = Number(info.lastInsertRowid);
      const currentBalance = recomputePackagingPoolBalances(profile.id);
      const reversal = db.prepare('SELECT * FROM packaging_pool_transactions WHERE id = ?').get(reversalId);
      // Corrections remain immutable operational subledger facts. They do not
      // create Books journals until a separately specified event contract exists.
      rbac.recordApprovalLog({
        aggregateType: 'novated_packaging_pool_transaction',
        aggregateId: original.id,
        action: 'NOVATED_POOL_REVERSE',
        actorUserId: context.userId || 'system',
        actorRole: auth.roleKey,
        decision: 'RECORDED',
        reason: JSON.stringify({ profileId: profile.id, reversalId, correctionReason: reason }),
      });
      return { original, reversal, runningPoolBalanceCents: reversal.running_pool_balance_cents,
        currentPoolBalanceCents: currentBalance, outboxEvent: null };
    });
  }

  function getTaxSavingsReport(profileId, query = {}, context = {}) {
    const profile = assertProfileScope(getPackagingProfileOrThrow(profileId), context);
    const window = resolvePeriodWindow({
      periodType: query.periodType || 'au_fy',
      year: query.year ?? query.periodYear ?? null,
      startDate: query.startDate || '',
      endDate: query.endDate || '',
    });
    const deeds = db.prepare(
      'SELECT * FROM novated_deeds WHERE profile_id = ? ORDER BY id'
    ).all(profile.id);
    const schedules = db.prepare(
      'SELECT * FROM packaging_deduction_schedules WHERE profile_id = ? ORDER BY effective_from, id'
    ).all(profile.id).map((row) => ({
      novatedLeaseId: row.deed_id === null ? null : Number(row.deed_id),
      componentType: row.component_type,
      taxType: row.tax_type,
      amountPerPay: Number(row.amount_per_pay_cents || 0) / 100,
      effectiveFrom: row.effective_from,
      effectiveTo: row.effective_to,
    }));
    if (Number(profile.pre_tax_admin_fee_cents || 0) > 0) {
      schedules.push({
        novatedLeaseId: null,
        componentType: 'admin_fee',
        taxType: 'pre_tax',
        amountPerPay: Number(profile.pre_tax_admin_fee_cents) / 100,
        effectiveFrom: String(profile.created_at || window.startDate).slice(0, 10),
        effectiveTo: null,
      });
    }
    const eventRows = db.prepare(
      'SELECT * FROM packaging_pool_transactions WHERE profile_id = ? ORDER BY tx_date, id'
    ).all(profile.id);
    const events = eventRows.map((row) => {
      let eventType = row.source_event_type;
      if (!eventType) {
        if (row.tx_type === 'DEDUCTION_INFLOW') eventType = 'payroll_deduction';
        else if (row.tx_type === 'FINANCE_PAYMENT') eventType = 'financier_payment';
        else if (row.tx_type === 'REFUND') eventType = 'employee_reimbursement';
        else eventType = 'running_cost_disbursement';
      }
      return {
        eventType,
        eventDate: row.tx_date,
        preTaxAmount: Number(row.pre_tax_amount_cents || 0) / 100,
        postTaxAmount: Number(row.post_tax_amount_cents || 0) / 100,
        gstCreditAmount: Number(row.gst_amount_cents || 0) / 100,
      };
    });
    const leases = deeds.map((deed) => ({
      id: Number(deed.id),
      novatedLeaseId: Number(deed.id),
      vehicleLabel: deed.vehicle_label,
      status: deed.status === 'ACTIVE' ? 'active' : 'closed',
      leaseStartDate: deed.deed_start_date,
      leaseEndDate: deed.deed_end_date,
      terminationDate: deed.termination_date || deed.reversion_date,
      fbtTreatment: deed.fbt_treatment,
      monthlyLeaseGst: Number(deed.monthly_lease_gst_cents || 0) / 100,
      settlementContractPayout: Number(deed.settlement_contract_payout_cents || 0) / 100,
      settlementInsurerPayout: Number(deed.settlement_insurer_payout_cents || 0) / 100,
      settlementPoolRefund: Number(deed.settlement_pool_refund_cents || 0) / 100,
    }));
    const grossAnnualIncome = query.grossAnnualIncome === undefined || query.grossAnnualIncome === ''
      ? 110000 : Number(query.grossAnnualIncome);
    if (!Number.isFinite(grossAnnualIncome) || grossAnnualIncome < 0) {
      throw new HttpError('grossAnnualIncome must be a non-negative number.', 400);
    }
    const marginalRateOverride = query.marginalRateOverride === undefined || query.marginalRateOverride === ''
      ? null : Number(query.marginalRateOverride);
    if (marginalRateOverride !== null && (!Number.isFinite(marginalRateOverride) || marginalRateOverride < 0 || marginalRateOverride > 1)) {
      throw new HttpError('marginalRateOverride must be between 0 and 1.', 400);
    }
    const report = calculateLeaseTaxAndGstSavings({
      events,
      leases,
      schedules,
      payFrequency: String(profile.pay_frequency || 'FORTNIGHTLY').toLowerCase(),
      periodStart: window.startDate,
      periodEnd: window.endDate,
      grossAnnualIncome,
      includeMedicareLevy: query.includeMedicareLevy !== false && query.includeMedicareLevy !== 'false' && query.includeMedicareLevy !== '0',
      marginalRateOverride,
    });
    return {
      period: window,
      profile: {
        id: profile.id,
        employeeName: profile.employee_name,
        employerName: profile.employer_name,
        providerName: profile.provider_name,
        payFrequency: profile.pay_frequency,
      },
      report,
    };
  }

  function reconcilePackagingPool(profileId, { asOfDate = null, entityId = null, ledgerId = null } = {}) {
    const rows = listPackagingPoolTransactions(profileId, { asOfDate, entityId, ledgerId });
    let balance = 0;
    for (const row of rows) {
      balance += ((row.tx_type === 'DEDUCTION_INFLOW' || row.tx_type === 'REFUND') ? 1 : -1) * Number(row.gross_amount_cents || 0);
    }
    const stored = rows.length ? Number(rows[rows.length - 1].running_pool_balance_cents || 0) : 0;
    return { profileId: Number(profileId), asOfDate: asOfDate || null, transactionCount: rows.length,
      calculatedBalanceCents: balance, storedBalanceCents: stored, reconciled: balance === stored };
  }

  function reconcileNovatedDeedLifecycle(deedId, input = {}, context = {}) {
    const deed = db.prepare('SELECT * FROM novated_deeds WHERE id = ?').get(Number(deedId));
    if (!deed) throw new HttpError('Novated deed #' + deedId + ' not found.', 404);
    assertProfileScope(getPackagingProfileOrThrow(deed.profile_id), context);
    const contract = getContractOrThrow(db, deed.contract_id);
    if (context.entityId && String(contract.entity_id) !== String(context.entityId)) {
      throw new HttpError('Lease contract is outside the active entity scope.', 404);
    }
    if (context.ledgerId && Number(contract.ledger_id) !== Number(context.ledgerId)) {
      throw new HttpError('Lease contract is outside the active ledger scope.', 404);
    }
    const auth = rbac.assertAuthorized({
      userId: context.userId || 'system',
      bookId: context.bookId || 'default',
      allowedRoles: ['NOVATED_PACKAGING_ADMIN', 'LEASING_ADMIN', 'LEASE_ADMINISTRATOR'],
      contract,
      action: 'NOVATED_DEED_LIFECYCLE_RECONCILE',
    });
    if (deed.lifecycle_reconciliation_status !== 'REVIEW_REQUIRED') {
      throw new HttpError('This deed has no unresolved legacy lifecycle state.', 409);
    }
    const resolution = String(input.resolution || '').trim().toLowerCase();
    const reason = String(input.reason || '').trim();
    if (resolution !== 'confirm_active') {
      throw new HttpError('Only confirm_active can be reconciled automatically. Historical terminal states require settlement evidence review.', 400);
    }
    if (!['quoted', 'terminating'].includes(String(deed.legacy_lifecycle_status || '').toLowerCase())) {
      throw new HttpError('This legacy lifecycle state cannot be confirmed active through this workflow.', 409);
    }
    if (!reason || reason.length > 2000) {
      throw new HttpError('A reconciliation reason between 1 and 2000 characters is required.', 400);
    }
    if (!['draft', 'active'].includes(String(contract.status || '').toLowerCase())) {
      throw new HttpError('The linked lease contract is not in a state that can be confirmed active.', 409);
    }
    const priorAssetStates = db.prepare(
      'SELECT id, status FROM lease_assets WHERE contract_id = ? ORDER BY id'
    ).all(contract.id);
    return withTransaction(db, () => {
      db.prepare(
        "UPDATE lease_contracts SET status = 'active', updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?"
      ).run(contract.id);
      db.prepare("UPDATE lease_assets SET status = 'active' WHERE contract_id = ?").run(contract.id);
      db.prepare(
        "UPDATE novated_deeds SET lifecycle_reconciliation_status = 'RECONCILED', " +
        "lifecycle_reconciled_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), lifecycle_reconciliation_reason = ? WHERE id = ?"
      ).run(reason, deed.id);
      rbac.recordApprovalLog({
        aggregateType: 'novated_deed',
        aggregateId: deed.id,
        action: 'NOVATED_DEED_LIFECYCLE_RECONCILE',
        actorUserId: context.userId || 'system',
        actorRole: auth.roleKey,
        decision: 'APPROVED',
        reason: JSON.stringify({
          legacyLifecycleStatus: deed.legacy_lifecycle_status,
          resolution,
          reconciliationReason: reason,
          contractStatus: { from: contract.status, to: 'active' },
          assetStatuses: priorAssetStates.map((asset) => ({ id: Number(asset.id), from: asset.status, to: 'active' })),
        }),
      });
      return {
        deed: db.prepare('SELECT * FROM novated_deeds WHERE id = ?').get(deed.id),
        contract: getContractOrThrow(db, contract.id),
      };
    });
  }

  function revertNovatedDeed(deedId, { reversionDate = new Date().toISOString().slice(0, 10), reason = 'Employment ended' } = {}, context = {}) {
    const deed = db.prepare('SELECT * FROM novated_deeds WHERE id = ?').get(Number(deedId));
    if (!deed) throw new HttpError(`Novated deed #${deedId} not found.`, 404);
    if (deed.status !== 'ACTIVE') throw new HttpError('Only an active Novated deed can be reverted.', 409);
    const profile = assertProfileScope(getPackagingProfileOrThrow(deed.profile_id), context);
    const c = getContractOrThrow(db, deed.contract_id);
    if (context.entityId && String(c.entity_id) !== String(context.entityId)) {
      throw new HttpError('Lease contract is outside the active entity scope.', 404);
    }
    if (context.ledgerId && Number(c.ledger_id) !== Number(context.ledgerId)) {
      throw new HttpError('Lease contract is outside the active ledger scope.', 404);
    }
    const authInfo = rbac.assertAuthorized({
      userId: context.userId || 'system',
      bookId: context.bookId || 'default',
      allowedRoles: ['NOVATED_PACKAGING_ADMIN', 'LEASING_ADMIN', 'LEASE_ADMINISTRATOR'],
      contract: c,
      action: 'DEED_REVERT',
    });
    if (deed.lifecycle_reconciliation_status === 'REVIEW_REQUIRED') {
      throw new HttpError('Legacy Novated lifecycle state must be reconciled before reversion.', 409);
    }
    const effectiveReversionDate = normalizeIsoDate(reversionDate);
    if (!effectiveReversionDate || effectiveReversionDate < String(deed.deed_start_date).slice(0, 10)) {
      throw new HttpError('A valid reversionDate on or after the deed start date is required.', 400);
    }
    const reversionReason = String(reason || '').trim().slice(0, 500);
    if (!reversionReason) throw new HttpError('A reversion reason is required.', 400);

    return withTransaction(db, () => {
      const futureSchedules = db.prepare(
        'SELECT * FROM packaging_deduction_schedules ' +
        'WHERE profile_id = ? AND deed_id = ? AND effective_from > ? ORDER BY id'
      ).all(profile.id, deed.id, effectiveReversionDate);
      for (const schedule of futureSchedules) {
        db.prepare(
          'DELETE FROM packaging_deduction_schedules WHERE id = ? AND profile_id = ?'
        ).run(Number(schedule.id), profile.id);
        rbac.recordApprovalLog({
          aggregateType: 'novated_packaging_schedule',
          aggregateId: Number(schedule.id),
          action: 'NOVATED_SCHEDULE_DELETE',
          actorUserId: context.userId || 'system',
          actorRole: authInfo.roleKey,
          decision: 'RECORDED',
          reason: JSON.stringify({
            profileId: profile.id,
            deedId: deed.id,
            reversionDate: effectiveReversionDate,
            reason: 'Future-effective schedule cancelled by deed reversion',
            before: {
              componentType: schedule.component_type,
              taxType: schedule.tax_type,
              amountPerPayCents: Number(schedule.amount_per_pay_cents),
              effectiveFrom: schedule.effective_from,
              effectiveTo: schedule.effective_to,
            },
          }),
        });
      }
      const closedSchedules = db.prepare(
        'SELECT id, effective_to FROM packaging_deduction_schedules ' +
        'WHERE profile_id = ? AND deed_id = ? AND effective_from <= ? ' +
        'AND (effective_to IS NULL OR effective_to = ? OR effective_to > ?) ORDER BY id'
      ).all(profile.id, deed.id, effectiveReversionDate, '', effectiveReversionDate);
      db.prepare(
        'UPDATE packaging_deduction_schedules SET effective_to = ? ' +
        'WHERE profile_id = ? AND deed_id = ? AND effective_from <= ? ' +
        'AND (effective_to IS NULL OR effective_to = ? OR effective_to > ?)'
      ).run(effectiveReversionDate, profile.id, deed.id, effectiveReversionDate, '', effectiveReversionDate);

      db.prepare(
        "UPDATE novated_deeds SET status = 'REVERTED', reversion_date = ? WHERE id = ?"
      ).run(effectiveReversionDate, deed.id);

      // Reversion ends the packaging deed; it does not prove who holds the
      // successor vehicle-finance obligations or the employer's accounting role.
      // Keep the technical contract unchanged and do not emit an uncontracted
      // Books ledger event. A separate event contract must define any employer
      // clearing, GST or successor-accounting consequences before dispatch.
      rbac.recordApprovalLog({
        aggregateType: 'novated_deed',
        aggregateId: deed.id,
        action: 'DEED_REVERT',
        actorUserId: context.userId || 'system',
        actorRole: authInfo.roleKey,
        decision: 'APPROVED',
        reason: JSON.stringify({
          reason: reversionReason,
          reversionDate: effectiveReversionDate,
          deedStatus: { from: deed.status, to: 'REVERTED' },
          contractRole: { unchanged: c.role },
          successorAgreement: 'NOT_ASSESSED',
          accountingClassification: 'NOT_ASSESSED',
          booksPosting: 'DEFERRED_PENDING_EVENT_CONTRACT',
          closedScheduleIds: closedSchedules.map((row) => Number(row.id)),
          cancelledFutureScheduleIds: futureSchedules.map((row) => Number(row.id)),
        }),
      });

      return {
        deed: db.prepare('SELECT * FROM novated_deeds WHERE id = ?').get(deed.id),
        contract: getContractOrThrow(db, c.id),
        outboxEvent: null,
        booksPostingDeferred: true,
      };
    });
  }

  function settleNovatedDeed(deedId, input = {}, context = {}) {
    const deed = db.prepare('SELECT * FROM novated_deeds WHERE id = ?').get(Number(deedId));
    if (!deed) throw new HttpError('Novated deed #' + deedId + ' not found.', 404);
    const profile = assertProfileScope(getPackagingProfileOrThrow(deed.profile_id), context);
    const contract = getContractOrThrow(db, deed.contract_id);
    if (context.entityId && String(contract.entity_id) !== String(context.entityId)) {
      throw new HttpError('Lease contract is outside the active entity scope.', 404);
    }
    if (context.ledgerId && Number(contract.ledger_id) !== Number(context.ledgerId)) {
      throw new HttpError('Lease contract is outside the active ledger scope.', 404);
    }
    if (String(contract.entity_id) !== String(profile.entity_id) ||
        Number(contract.ledger_id) !== Number(profile.ledger_id)) {
      throw new HttpError('Novated deed and packaging profile ownership do not match.', 409);
    }
    const auth = rbac.assertAuthorized({
      userId: context.userId || 'system',
      bookId: context.bookId || 'default',
      allowedRoles: ['NOVATED_PACKAGING_ADMIN', 'LEASING_ADMIN', 'LEASE_ADMINISTRATOR'],
      contract,
      action: 'NOVATED_DEED_SETTLE',
    });
    if (deed.lifecycle_reconciliation_status === 'REVIEW_REQUIRED') {
      throw new HttpError('Legacy Novated lifecycle state must be reconciled before settlement.', 409);
    }

    const settlementStatus = String(input.status || '').trim().toLowerCase();
    if (!['closed', 'written_off'].includes(settlementStatus)) {
      throw new HttpError('Settlement status must be closed or written_off.', 400);
    }
    const terminationDate = normalizeIsoDate(input.terminationDate);
    if (!terminationDate) throw new HttpError('Valid terminationDate (YYYY-MM-DD) is required.', 400);
    if (terminationDate < String(deed.deed_start_date).slice(0, 10)) {
      throw new HttpError('terminationDate cannot precede the deed start date.', 400);
    }
    const idempotencyKey = String(input.idempotencyKey || '').trim();
    if (!idempotencyKey || idempotencyKey.length > 200) {
      throw new HttpError('A settlement idempotencyKey between 1 and 200 characters is required.', 400);
    }
    const amounts = {
      insurerPayoutCents: Number(input.insurerPayoutCents ?? 0),
      contractPayoutCents: Number(input.contractPayoutCents ?? 0),
      poolRefundCents: Number(input.poolRefundCents ?? 0),
    };
    for (const [field, value] of Object.entries(amounts)) {
      if (!Number.isSafeInteger(value) || value < 0) {
        throw new HttpError(field + ' must be a non-negative integer number of cents.', 400);
      }
    }
    const settlementReconciliationDifferenceCents =
      amounts.insurerPayoutCents + amounts.poolRefundCents - amounts.contractPayoutCents;
    if (!Number.isSafeInteger(settlementReconciliationDifferenceCents)) {
      throw new HttpError('Settlement net amount exceeds the safe integer range.', 400);
    }
    const notes = String(input.notes || '').trim().slice(0, 500);
    const keyOwner = db.prepare(
      'SELECT id FROM novated_deeds WHERE profile_id = ? AND settlement_idempotency_key = ? AND id <> ?'
    ).get(profile.id, idempotencyKey, deed.id);
    if (keyOwner) throw new HttpError('Settlement idempotencyKey is already used by another deed in this profile.', 409);
    const requested = { settlementStatus, terminationDate, ...amounts, notes };

    if (deed.settlement_idempotency_key) {
      const existing = {
        settlementStatus: deed.settlement_status,
        terminationDate: deed.termination_date,
        insurerPayoutCents: Number(deed.settlement_insurer_payout_cents || 0),
        contractPayoutCents: Number(deed.settlement_contract_payout_cents || 0),
        poolRefundCents: Number(deed.settlement_pool_refund_cents || 0),
        notes: deed.settlement_notes || '',
      };
      if (deed.settlement_idempotency_key !== idempotencyKey ||
          JSON.stringify(existing) !== JSON.stringify(requested)) {
        throw new HttpError('This deed already has a different recorded settlement.', 409);
      }
      const transaction = deed.settlement_pool_transaction_id
        ? db.prepare('SELECT * FROM packaging_pool_transactions WHERE id = ?').get(deed.settlement_pool_transaction_id)
        : null;
      const outboxEvent = deed.settlement_outbox_event_id
        ? db.prepare('SELECT * FROM outbox_events WHERE id = ?').get(deed.settlement_outbox_event_id)
        : null;
      if (deed.settlement_outbox_event_id && !outboxEvent) {
        throw new HttpError(
          'The recorded Novated settlement references a missing source outbox event; refusing to report a complete replay.',
          500,
          'NOVATED_SETTLEMENT_OUTBOX_REFERENCE_MISSING'
        );
      }
      const currentPoolBalance = Number(db.prepare(
        'SELECT COALESCE(SUM(CASE WHEN tx_type IN (\'DEDUCTION_INFLOW\', \'REFUND\') ' +
        'THEN gross_amount_cents ELSE -gross_amount_cents END), 0) AS balance ' +
        'FROM packaging_pool_transactions WHERE profile_id = ?'
      ).get(profile.id).balance || 0);
      return {
        deed,
        contract,
        assets: db.prepare('SELECT id, status FROM lease_assets WHERE contract_id = ? ORDER BY id').all(contract.id),
        transaction,
        runningPoolBalanceCents: transaction ? Number(transaction.running_pool_balance_cents || 0) : currentPoolBalance,
        currentPoolBalanceCents: currentPoolBalance,
        outboxEvent,
        settlementReconciliationDifferenceCents:
          Number(deed.settlement_insurer_payout_cents || 0) +
          Number(deed.settlement_pool_refund_cents || 0) -
          Number(deed.settlement_contract_payout_cents || 0),
        idempotentReplay: true,
      };
    }
    if (deed.status !== 'ACTIVE') {
      throw new HttpError('Only an active Novated deed can be settled.', 409);
    }

    return withTransaction(db, () => {
      // Insurer proceeds, financier payout and the reported pool refund are
      // settlement facts, not a cash movement through the profile pool.
      // Their arithmetic difference is reconciliation only. A real pool
      // movement must be recorded independently from its own evidence.
      // Future-effective components must not be given an end date before their
      // start date. Cancel them explicitly with durable audit evidence; close
      // only schedules that had already become effective by termination.
      const futureSchedules = db.prepare(
        'SELECT * FROM packaging_deduction_schedules ' +
        'WHERE profile_id = ? AND deed_id = ? AND effective_from > ? ORDER BY id'
      ).all(profile.id, deed.id, terminationDate);
      for (const schedule of futureSchedules) {
        db.prepare(
          'DELETE FROM packaging_deduction_schedules WHERE id = ? AND profile_id = ?'
        ).run(Number(schedule.id), profile.id);
        rbac.recordApprovalLog({
          aggregateType: 'novated_packaging_schedule',
          aggregateId: Number(schedule.id),
          action: 'NOVATED_SCHEDULE_DELETE',
          actorUserId: context.userId || 'system',
          actorRole: auth.roleKey,
          decision: 'RECORDED',
          reason: JSON.stringify({
            profileId: profile.id,
            deedId: deed.id,
            terminationDate,
            reason: 'Future-effective schedule cancelled by deed settlement',
            before: {
              deedId: schedule.deed_id === null ? null : Number(schedule.deed_id),
              componentType: schedule.component_type,
              taxType: schedule.tax_type,
              amountPerPayCents: Number(schedule.amount_per_pay_cents),
              effectiveFrom: schedule.effective_from,
              effectiveTo: schedule.effective_to,
              payFrequency: schedule.pay_frequency,
              preTaxAmountCents: Number(schedule.pre_tax_amount_cents),
              postTaxEcmAmountCents: Number(schedule.post_tax_ecm_amount_cents),
              fbtMethod: schedule.fbt_method,
              gstCreditEligible: Number(schedule.gst_credit_eligible),
            },
          }),
        });
      }

      db.prepare(
        'UPDATE packaging_deduction_schedules SET effective_to = ? ' +
        'WHERE profile_id = ? AND deed_id = ? AND effective_from <= ? ' +
        'AND (effective_to IS NULL OR effective_to = ? OR effective_to > ?)'
      ).run(terminationDate, profile.id, deed.id, terminationDate, '', terminationDate);

      db.prepare(
        "UPDATE novated_deeds SET status = 'TERMINATED', termination_date = ?, " +
        'settlement_status = ?, settlement_insurer_payout_cents = ?, ' +
        'settlement_contract_payout_cents = ?, settlement_pool_refund_cents = ?, ' +
        'settlement_notes = ?, settlement_idempotency_key = ?, settlement_pool_transaction_id = ?, ' +
        'settlement_outbox_event_id = ? WHERE id = ?'
      ).run(terminationDate, settlementStatus, amounts.insurerPayoutCents,
        amounts.contractPayoutCents, amounts.poolRefundCents, notes, idempotencyKey,
        null, null, deed.id);

      const terminalContractStatus = settlementStatus === 'written_off' ? 'casualty_settled' : 'expired';
      const terminalAssetStatus = settlementStatus === 'written_off' ? 'casualty' : 'disposed';
      const priorAssetStates = db.prepare(
        'SELECT id, status FROM lease_assets WHERE contract_id = ? ORDER BY id'
      ).all(contract.id);
      db.prepare(
        "UPDATE lease_contracts SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?"
      ).run(terminalContractStatus, contract.id);
      db.prepare('UPDATE lease_assets SET status = ? WHERE contract_id = ?')
        .run(terminalAssetStatus, contract.id);

      rbac.recordApprovalLog({
        aggregateType: 'novated_deed',
        aggregateId: deed.id,
        action: 'NOVATED_DEED_SETTLE',
        actorUserId: context.userId || 'system',
        actorRole: auth.roleKey,
        decision: 'APPROVED',
        reason: JSON.stringify({ ...requested, settlementReconciliationDifferenceCents,
          contractStatus: { from: contract.status, to: terminalContractStatus },
          assetStatuses: priorAssetStates.map((asset) => ({
            id: Number(asset.id), from: asset.status, to: terminalAssetStatus,
          })),
          poolTransactionCreated: false,
          booksOutboxEventCreated: false,
          settlementNetIsReconciliationOnly: true }),
      });

      const currentPoolBalanceCents = recomputePackagingPoolBalances(profile.id);
      return {
        deed: db.prepare('SELECT * FROM novated_deeds WHERE id = ?').get(deed.id),
        contract: getContractOrThrow(db, contract.id),
        assets: db.prepare('SELECT id, status FROM lease_assets WHERE contract_id = ? ORDER BY id').all(contract.id),
        transaction: null,
        runningPoolBalanceCents: currentPoolBalanceCents,
        currentPoolBalanceCents,
        outboxEvent: null,
        settlementReconciliationDifferenceCents,
        idempotentReplay: false,
      };
    });
  }

  function getControlBalances({
    asOfDate = new Date().toISOString().slice(0, 10),
    entityId = null,
    ledgerId = null,
    moduleGuid = null,
  } = {}) {
    const cleanDate = String(asOfDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const clauses = ["status IN ('active', 'accepted', 'modified')"];
    const params = [];
    if (entityId) {
      clauses.push('entity_id = ?');
      params.push(String(entityId));
    }
    if (ledgerId !== null && ledgerId !== undefined && ledgerId !== '') {
      clauses.push('ledger_id = ?');
      params.push(Number(ledgerId));
    }

    const activeContracts = db
      .prepare(
        `SELECT id, role, entity_id, ledger_id, currency, functional_currency, initial_fx_rate
         FROM lease_contracts WHERE ${clauses.join(' AND ')}`
      )
      .all(...params);

    let leaseLiabilityCents = 0;
    let leaseLiabilityCurrentCents = 0;
    let leaseLiabilityNonCurrentCents = 0;
    let rouAssetCents = 0;

    for (const c of activeContracts) {
      const scheduleRows = db
        .prepare(
          `SELECT * FROM lease_accounting_schedules
           WHERE contract_id = ? AND is_active = 1
           ORDER BY period_date ASC, period_no ASC`
        )
        .all(c.id);
      const pastRows = scheduleRows.filter(
        (row) => String(row.period_date || '').slice(0, 10) <= cleanDate
      );
      const latestSched = pastRows[pastRows.length - 1] || null;
      const histRate = Number(c.initial_fx_rate || 1) > 0 ? Number(c.initial_fx_rate || 1) : 1;
      const latestFx = db
        .prepare(
          `SELECT closing_fx_rate AS closingFxRate
           FROM lease_fx_remeasurements
           WHERE contract_id = ? AND as_of_date <= ?
           ORDER BY as_of_date DESC, id DESC LIMIT 1`
        )
        .get(c.id, cleanDate);
      const closingRate = latestFx ? Number(latestFx.closingFxRate || histRate) : histRate;

      let liabilityForeignCents = 0;
      let currentForeignCents = 0;
      let nonCurrentForeignCents = 0;
      let rouForeignCents = 0;

      if (latestSched) {
        liabilityForeignCents = Number(latestSched.closing_liability_cents || 0);
        rouForeignCents = Number(latestSched.closing_rou_asset_cents || 0);
        const split = computeCurrentNonCurrentSplit(scheduleRows, cleanDate);
        currentForeignCents = Math.max(0, Number(split.currentLiabilityCents || 0));
        nonCurrentForeignCents = Math.max(0, Number(split.nonCurrentLiabilityCents || 0));
        liabilityForeignCents = currentForeignCents + nonCurrentForeignCents;
      } else {
        // Fallback: latest classification initial values or posted/pending commencement outbox events
        const latestClass = db
          .prepare(
            `SELECT pv_mlp_cents AS pvMlpCents, initial_rou_asset_cents AS initialRouAssetCents
             FROM lease_classifications
             WHERE contract_id = ?
             ORDER BY id DESC LIMIT 1`
          )
          .get(c.id);
        if (latestClass) {
          liabilityForeignCents = Number(latestClass.pvMlpCents || 0);
          rouForeignCents = Number(latestClass.initialRouAssetCents || 0);
          currentForeignCents = 0;
          nonCurrentForeignCents = liabilityForeignCents;
        } else if (String(c.role || 'LESSEE').toUpperCase() === 'LESSEE') {
          const commEvents = db
            .prepare(
              `SELECT event_type, payload_json
               FROM outbox_events
               WHERE contract_id = ? AND effective_date <= ?
                 AND LOWER(event_type) IN ('lease.commenced', 'lease_commenced', 'lease.accepted', 'lease_accepted')`
            )
            .all(c.id, cleanDate);
          for (const ev of commEvents) {
            try {
              const p = JSON.parse(ev.payload_json || '{}');
              const amt = Number(p.amountCents || Math.round(Number(p.amount || 0) * 100) || 0);
              if (amt > 0) {
                liabilityForeignCents += amt;
                rouForeignCents += amt;
                nonCurrentForeignCents += amt;
              }
            } catch {
              // ignore malformed payload
            }
          }
        }
      }

      const totalLiabilityCents = Math.round(liabilityForeignCents * closingRate);
      const currentLiabilityCents = Math.round(currentForeignCents * closingRate);
      const nonCurrentLiabilityCents = totalLiabilityCents - currentLiabilityCents;
      const rouFunctionalCents = Math.round(rouForeignCents * histRate);

      leaseLiabilityCents += totalLiabilityCents;
      leaseLiabilityCurrentCents += currentLiabilityCents;
      leaseLiabilityNonCurrentCents += nonCurrentLiabilityCents;
      rouAssetCents += rouFunctionalCents;
    }

    // Novated packaging pool is an account/profile aggregate, not a deed balance.
    const profileClauses = ['1=1'];
    const profileParams = [cleanDate];
    if (entityId) { profileClauses.push('p.entity_id = ?'); profileParams.push(String(entityId)); }
    if (ledgerId !== null && ledgerId !== undefined && ledgerId !== '') {
      profileClauses.push('p.ledger_id = ?'); profileParams.push(Number(ledgerId));
    }
    const profileRows = db.prepare(
      'SELECT p.id, ' +
      '(SELECT COUNT(*) FROM novated_deeds d WHERE d.profile_id = p.id AND d.status = \'ACTIVE\') AS active_deed_count, ' +
      'COALESCE((SELECT t.running_pool_balance_cents FROM packaging_pool_transactions t ' +
      'WHERE t.profile_id = p.id AND t.tx_date <= ? ORDER BY t.tx_date DESC, t.id DESC LIMIT 1), 0) AS bal ' +
      'FROM novated_packaging_profiles p WHERE ' + profileClauses.join(' AND ')
    ).all(...profileParams);
    let novatedPoolCents = 0;
    let novatedActiveDeedCount = 0;
    for (const profile of profileRows) {
      novatedPoolCents += Number(profile.bal || 0);
      novatedActiveDeedCount += Number(profile.active_deed_count || 0);
    }

    // Pending outbox events as of cleanDate
    const outboxClauses = ["status IN ('pending', 'failed')", 'effective_date <= ?'];
    const outboxParams = [cleanDate];
    if (entityId) {
      outboxClauses.push('entity_id = ?');
      outboxParams.push(String(entityId));
    }
    if (ledgerId !== null && ledgerId !== undefined && ledgerId !== '') {
      outboxClauses.push('ledger_id = ?');
      outboxParams.push(Number(ledgerId));
    }
    const pendingEvents = db
      .prepare(
        `SELECT id, event_type AS eventType, payload_json AS payloadJson
         FROM outbox_events
         WHERE ${outboxClauses.join(' AND ')}`
      )
      .all(...outboxParams);

    const pendingRoleTotals = {
      LEASE_LIABILITY: { count: 0, netCents: 0 },
      LEASE_LIABILITY_CURRENT: { count: 0, netCents: 0 },
      LEASE_LIABILITY_NON_CURRENT: { count: 0, netCents: 0 },
      ROU_ASSET: { count: 0, netCents: 0 },
    };
    let pendingNovatedCount = 0;
    const pendingNovatedNetCents = 0;
    const addPendingRole = (role, netCents = 0) => {
      const entry = pendingRoleTotals[role];
      if (!entry) return;
      entry.count += 1;
      entry.netCents += Number(netCents || 0);
    };

    for (const ev of pendingEvents) {
      let p = {};
      try {
        p = JSON.parse(ev.payloadJson || '{}');
      } catch {
        p = {};
      }
      const et = String(ev.eventType || '').toUpperCase();
      if (et.includes('NOVATED') || et.includes('PACKAGING')) {
        // Novated profile-pool movements remain outside this reconciliation contract;
        // track the pending count without attributing a net delay to the pool role.
        pendingNovatedCount += 1;
        continue;
      }
      if (et === 'LEASE_MODIFIED_OR_REMEASURED') {
        let liabilityDelta = 0;
        let rouDelta = 0;
        if (p.aasb121FxRemeasurement === true) {
          liabilityDelta = -Number(p.unrealizedFxGainLossCents || 0);
        } else if (p.remeasured === true && p.liabilityAdjustmentCents !== undefined) {
          liabilityDelta = Number(p.liabilityAdjustmentCents || 0);
          rouDelta = liabilityDelta;
        } else {
          liabilityDelta = Number(p.liabilityAdjustmentCents || 0);
          rouDelta = Number(p.rouAdjustmentCents || 0);
        }
        addPendingRole('LEASE_LIABILITY', liabilityDelta);
        addPendingRole('LEASE_LIABILITY_NON_CURRENT', liabilityDelta);
        addPendingRole('ROU_ASSET', rouDelta);
      } else if (et === 'LEASE_CASUALTY_OR_TERMINATED') {
        const liabilityDelta = Number(p.liabilityAdjustmentCents || 0);
        const rouDelta = Number(p.rouAdjustmentCents || 0);
        addPendingRole('LEASE_LIABILITY', liabilityDelta);
        addPendingRole('LEASE_LIABILITY_NON_CURRENT', liabilityDelta);
        addPendingRole('ROU_ASSET', rouDelta);
      } else if (et === 'LEASE_LIABILITY_RECLASSIFIED') {
        const amount = Number(p.amountCents || 0);
        addPendingRole('LEASE_LIABILITY', 0);
        addPendingRole('LEASE_LIABILITY_CURRENT', amount);
        addPendingRole('LEASE_LIABILITY_NON_CURRENT', -amount);
      } else if (['LEASE.COMMENCED', 'LEASE_COMMENCED', 'LEASE.ACCEPTED'].includes(et)) {
        if (String(p.role || 'LESSEE').toUpperCase() === 'LESSEE') {
          const amt = Number(p.amountCents || Math.round(Number(p.amount || 0) * 100) || 0);
          addPendingRole('LEASE_LIABILITY', amt);
          addPendingRole('LEASE_LIABILITY_NON_CURRENT', amt);
          addPendingRole('ROU_ASSET', amt);
        }
      }
    }

    const formatBalanceEntry = (role, subledgerBalanceCents, activeCount, pendingCount, pendingNetCents) => ({
      controlAccountRole: role,
      subledgerBalanceCents,
      subledgerBalance: Number((subledgerBalanceCents / 100).toFixed(2)),
      activeContractCount: activeCount,
      pendingOutboxCount: pendingCount,
      pendingOutboxNetCents: pendingNetCents,
      pendingOutboxNetAmount: Number((pendingNetCents / 100).toFixed(2)),
    });

    return {
      asOfDate: cleanDate,
      moduleKey: 'entry.lease',
      moduleGuid: moduleGuid || null,
      ledgerId: ledgerId !== null && ledgerId !== undefined && ledgerId !== '' ? Number(ledgerId) : null,
      entityId: entityId || null,
      balances: [
        formatBalanceEntry(
          'LEASE_LIABILITY',
          leaseLiabilityCents,
          activeContracts.length,
          pendingRoleTotals.LEASE_LIABILITY.count,
          pendingRoleTotals.LEASE_LIABILITY.netCents
        ),
        formatBalanceEntry(
          'LEASE_LIABILITY_CURRENT',
          leaseLiabilityCurrentCents,
          activeContracts.length,
          pendingRoleTotals.LEASE_LIABILITY_CURRENT.count,
          pendingRoleTotals.LEASE_LIABILITY_CURRENT.netCents
        ),
        formatBalanceEntry(
          'LEASE_LIABILITY_NON_CURRENT',
          leaseLiabilityNonCurrentCents,
          activeContracts.length,
          pendingRoleTotals.LEASE_LIABILITY_NON_CURRENT.count,
          pendingRoleTotals.LEASE_LIABILITY_NON_CURRENT.netCents
        ),
        formatBalanceEntry(
          'ROU_ASSET',
          rouAssetCents,
          activeContracts.length,
          pendingRoleTotals.ROU_ASSET.count,
          pendingRoleTotals.ROU_ASSET.netCents
        ),
        formatBalanceEntry(
          'NOVATED_PACKAGING_POOL',
          novatedPoolCents,
          novatedActiveDeedCount,
          pendingNovatedCount,
          pendingNovatedNetCents
        ),
      ],
    };
  }

  // --- §3.1 Period-End Current vs. Non-Current Lease Liability Reclassification ---
  function reclassifyLeaseLiabilities(
    { asOfDate = new Date().toISOString().slice(0, 10), entityId = 'default', ledgerId = 1, emitOutbox = true } = {},
    { userId = 'system', bookId = 'default' } = {}
  ) {
    rbac.assertAuthorized({
      userId,
      bookId,
      allowedRoles: ['LEASE_ACCOUNTANT', 'LEASING_ADMIN'],
      action: 'LIABILITY_RECLASSIFY',
    });
    const cleanDate = String(asOfDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const contracts = db
      .prepare(
        `SELECT id, contract_number AS contractNumber, title, entity_id AS entityId, ledger_id AS ledgerId
         FROM lease_contracts
         WHERE role = 'LESSEE' AND status IN ('active', 'accepted', 'modified')
           AND entity_id = ? AND ledger_id = ?
           AND (
             (lower(COALESCE(lease_type, '')) != 'novated' AND upper(COALESCE(arrangement_type, '')) != 'NOVATED')
             OR EXISTS (
               SELECT 1 FROM novated_deeds d
               JOIN employee_vehicle_agreements a ON a.deed_id = d.id
               JOIN employee_vehicle_accounting_assessments x ON x.agreement_id = a.agreement_id
               JOIN employee_vehicle_assessment_approvals ap ON ap.assessment_id = x.id
               WHERE d.contract_id = lease_contracts.id
                 AND ap.decision = 'APPROVED'
                 AND x.classification = 'EMPLOYER_LESSEE'
                 AND x.version = (
                   SELECT MAX(x2.version) FROM employee_vehicle_accounting_assessments x2
                   WHERE x2.agreement_id = x.agreement_id
                 )
             )
           )`
      )
      .all(String(entityId), Number(ledgerId));

    let totalCarryingCents = 0;
    let totalCurrentCents = 0;
    let totalNonCurrentCents = 0;
    let autoReverseDate = null;
    const breakdown = [];

    for (const c of contracts) {
      const schedRows = db
        .prepare(
          `SELECT period_no, period_date, opening_liability_cents, closing_liability_cents
           FROM lease_accounting_schedules
           WHERE contract_id = ? AND is_active = 1
           ORDER BY period_date ASC, period_no ASC`
        )
        .all(c.id);
      const split = computeCurrentNonCurrentSplit(schedRows, cleanDate);
      if (!autoReverseDate) autoReverseDate = split.autoReverseDate;
      if (split.carryingLiabilityCents === 0) continue;
      totalCarryingCents += split.carryingLiabilityCents;
      totalCurrentCents += split.currentLiabilityCents;
      totalNonCurrentCents += split.nonCurrentLiabilityCents;
      breakdown.push({
        contractId: c.id,
        contractNumber: c.contractNumber,
        title: c.title,
        carryingLiabilityCents: split.carryingLiabilityCents,
        currentLiabilityCents: split.currentLiabilityCents,
        nonCurrentLiabilityCents: split.nonCurrentLiabilityCents,
      });
    }

    if (!autoReverseDate) {
      const [y, m, d] = cleanDate.split('-').map(Number);
      autoReverseDate = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + 1)).toISOString().slice(0, 10);
    }

    return withTransaction(db, () => {
      let outboxEvent = null;
      if (emitOutbox && totalCurrentCents > 0) {
        outboxEvent = enqueueOutbox(db, {
          contractId: breakdown[0]?.contractId || null,
          eventType: 'LEASE_LIABILITY_RECLASSIFIED',
          entityId: String(entityId),
          ledgerId: Number(ledgerId),
          effectiveDate: cleanDate,
          externalRef: `RECLASS-${cleanDate}`,
          description: `Period-end Current vs. Non-Current lease liability reclassification as at ${cleanDate} (auto-reverses ${autoReverseDate})`,
          idempotencyKey: `leasing:reclass:${entityId}:${ledgerId}:${cleanDate}:${totalCurrentCents}`,
          payload: {
            asOfDate: cleanDate,
            autoReverseDate,
            amountCents: totalCurrentCents,
            totalCarryingCents,
            totalCurrentCents,
            totalNonCurrentCents,
            contractCount: breakdown.length,
            journalLinesSpec: [
              { role: 'LEASE_LIABILITY_NON_CURRENT', side: 'DEBIT', amountCents: totalCurrentCents },
              { role: 'LEASE_LIABILITY_CURRENT', side: 'CREDIT', amountCents: totalCurrentCents },
            ],
          },
        });
      }

      const info = db
        .prepare(
          `INSERT INTO lease_reclassifications (
             as_of_date, entity_id, ledger_id, total_current_cents, total_non_current_cents,
             contract_count, auto_reverse_date, breakdown_json, outbox_event_id, created_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          cleanDate,
          String(entityId),
          Number(ledgerId),
          totalCurrentCents,
          totalNonCurrentCents,
          breakdown.length,
          autoReverseDate,
          JSON.stringify(breakdown),
          outboxEvent?.id || null,
          String(userId)
        );

      return {
        reclassificationId: Number(info.lastInsertRowid),
        asOfDate: cleanDate,
        autoReverseDate,
        totalCarryingCents,
        totalCurrentCents,
        totalNonCurrentCents,
        netLiabilityImpactCents: totalCarryingCents - (totalCurrentCents + totalNonCurrentCents),
        contractCount: breakdown.length,
        breakdown,
        outboxEvent,
      };
    });
  }

  // --- §3.2 Full 4-Type Bi-Temporal Lease Modification Engine ---
  function applyLeaseModification(contractId, input = {}, { userId = 'system', bookId = 'default' } = {}) {
    const c = getContractOrThrow(db, contractId);
    assertNovatedContractAccountingEligible(c);
    const authInfo = rbac.assertAuthorized({
      userId,
      bookId,
      allowedRoles: ['LEASE_ACCOUNTANT', 'LEASING_ADMIN', 'LEASE_ADMINISTRATOR'],
      contract: c,
      action: 'LEASE_MODIFICATION_APPROVE',
    });

    const latestClass = db
      .prepare('SELECT id, accounting_standard AS accountingStandard, discount_rate_annual AS discountRateAnnual FROM lease_classifications WHERE contract_id = ? ORDER BY id DESC LIMIT 1')
      .get(c.id);
    const activeSchedule = db
      .prepare(
        `SELECT * FROM lease_accounting_schedules
         WHERE contract_id = ? AND is_active = 1
         ORDER BY period_date ASC, period_no ASC`
      )
      .all(c.id);

    const mod = computeLeaseModification({
      ...input,
      existingSchedule: activeSchedule,
      originalDiscountRateAnnual: latestClass?.discountRateAnnual ?? (Number(c.annual_rate_bps || 600) / 10000),
    });

    return withTransaction(db, () => {
      const maxVerRow = db
        .prepare('SELECT COALESCE(MAX(schedule_version), 0) AS mv FROM lease_accounting_schedules WHERE contract_id = ?')
        .get(c.id);
      const nextVersion = Number(maxVerRow?.mv || 0) + 1;
      const nowIso = new Date().toISOString();

      // Bi-temporal immutability: leave historical periods (< effectiveDate) completely untouched;
      // deactivate only future rows (>= effectiveDate) and append the new prospective version.
      db.prepare(
        'UPDATE lease_accounting_schedules SET is_active = 0 WHERE contract_id = ? AND is_active = 1 AND period_date >= ?'
      ).run(c.id, mod.effectiveDate);

      const insRow = db.prepare(
        `INSERT INTO lease_accounting_schedules (
           contract_id, classification_id, accounting_standard, period_no, period_date,
           opening_liability_cents, interest_expense_cents, lease_payment_cents,
           closing_liability_cents, opening_rou_asset_cents, rou_amortization_cents,
           closing_rou_asset_cents, straight_line_expense_cents, lessor_unearned_income_amort_cents,
           schedule_version, is_active, effective_from, recorded_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      );
      for (const row of mod.prospectiveSchedule) {
        insRow.run(
          c.id,
          latestClass?.id || null,
          latestClass?.accountingStandard || c.accounting_standard || 'AASB16_IFRS16',
          row.periodNo,
          row.periodDate,
          row.openingLiabilityCents,
          row.interestExpenseCents,
          row.leasePaymentCents,
          row.closingLiabilityCents,
          row.openingRouAssetCents,
          row.rouAmortizationCents,
          row.closingRouAssetCents,
          row.straightLineExpenseCents,
          row.lessorUnearnedIncomeAmortCents,
          nextVersion,
          mod.effectiveDate,
          nowIso
        );
      }

      const nextStatus = mod.modificationType === 'EARLY_TERMINATION' ? 'terminated_early' : 'modified';
      db.prepare("UPDATE lease_contracts SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?").run(
        nextStatus,
        c.id
      );

      const eventType =
        mod.modificationType === 'EARLY_TERMINATION'
          ? 'LEASE_CASUALTY_OR_TERMINATED'
          : 'LEASE_MODIFIED_OR_REMEASURED';
      const absDelta = Math.max(
        1,
        Math.abs(mod.liabilityAdjustmentCents) || Math.abs(mod.rouAdjustmentCents) || Math.abs(mod.pnlGainLossCents)
      );
      const outboxEvent = enqueueOutbox(db, {
        contractId: c.id,
        eventType,
        entityId: c.entity_id,
        ledgerId: c.ledger_id,
        effectiveDate: mod.effectiveDate,
        externalRef: `MOD-${c.contract_number}-V${nextVersion}`,
        description: `${mod.modificationType} on ${c.contract_number} effective ${mod.effectiveDate}`,
        idempotencyKey: `leasing:mod:${c.id}:${mod.modificationType}:${mod.effectiveDate}:v${nextVersion}`,
        payload: {
          contractId: c.id,
          modificationType: mod.modificationType,
          scheduleVersion: nextVersion,
          amountCents: absDelta,
          liabilityAdjustmentCents: mod.liabilityAdjustmentCents,
          rouAdjustmentCents: mod.rouAdjustmentCents,
          pnlGainLossCents: mod.pnlGainLossCents,
        },
      });

      const modInfo = db
        .prepare(
          `INSERT INTO lease_modifications (
             contract_id, modification_type, effective_date, recorded_at, schedule_version,
             prior_liability_cents, new_liability_cents, liability_adjustment_cents,
             prior_rou_asset_cents, new_rou_asset_cents, rou_adjustment_cents,
             pnl_gain_loss_cents, scope_reduction_pct, revised_ibr_annual,
             revised_monthly_payment_cents, revised_remaining_months, reason, approved_by, outbox_event_id
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          c.id,
          mod.modificationType,
          mod.effectiveDate,
          nowIso,
          nextVersion,
          mod.priorLiabilityCents,
          mod.newLiabilityCents,
          mod.liabilityAdjustmentCents,
          mod.priorRouAssetCents,
          mod.newRouAssetCents,
          mod.rouAdjustmentCents,
          mod.pnlGainLossCents,
          mod.scopeReductionPct,
          mod.appliedDiscountRateAnnual,
          mod.revisedMonthlyPaymentCents,
          mod.revisedRemainingMonths,
          String(input.reason || '').trim(),
          String(userId),
          outboxEvent.id
        );

      rbac.recordApprovalLog({
        aggregateType: 'lease_modification',
        aggregateId: Number(modInfo.lastInsertRowid),
        action: 'CLASSIFICATION_APPROVE',
        actorUserId: userId,
        actorRole: authInfo.roleKey,
        approvalAmountCents: Math.abs(mod.liabilityAdjustmentCents),
        decision: 'APPROVED',
        reason: `${mod.modificationType}: ${String(input.reason || '').trim()}`,
      });

      // §4.1 Automated Assets Router Sync: publish lease.modified or lease.terminated
      db.prepare(
        `INSERT INTO lease_asset_sync_events (
           contract_id, event_type, effective_date, rou_asset_cents, useful_life_months,
           payload_json, book_id, ledger_id, source_version
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        c.id,
        mod.modificationType === 'EARLY_TERMINATION' ? 'lease.terminated' : 'lease.modified',
        mod.effectiveDate,
        mod.newRouAssetCents,
        Math.max(1, mod.revisedRemainingMonths || 1),
        JSON.stringify({
          modificationId: Number(modInfo.lastInsertRowid),
          modificationType: mod.modificationType,
          contractNumber: c.contract_number,
          title: c.title,
          scheduleVersion: nextVersion,
        }),
        c.entity_id || 'default',
        Number(c.ledger_id || 1),
        nextVersion
      );

      return {
        modificationId: Number(modInfo.lastInsertRowid),
        scheduleVersion: nextVersion,
        contractStatus: nextStatus,
        ...mod,
        outboxEvent,
      };
    });
  }

  function applyBatchCpiEscalation(
    { contractIds = [], effectiveDate, cpiPct, reason = 'Batch CPI escalation' } = {},
    ctx = {}
  ) {
    const ids =
      Array.isArray(contractIds) && contractIds.length > 0
        ? contractIds.map(Number)
        : db
            .prepare("SELECT id FROM lease_contracts WHERE role = 'LESSEE' AND status IN ('active', 'accepted', 'modified')")
            .all()
            .map((r) => Number(r.id));
    return withTransaction(db, () => {
      const results = [];
      for (const cid of ids) {
        results.push(
          applyLeaseModification(
            cid,
            { modificationType: 'CPI_INDEX_ESCALATION', effectiveDate, cpiPct, reason },
            ctx
          )
        );
      }
      return { processedCount: results.length, effectiveDate, cpiPct, results };
    });
  }

  // --- §3.4 AASB 16 Statutory Disclosure Pack ---
  function getAasb16DisclosurePack({
    fromDate = `${new Date().getUTCFullYear()}-07-01`,
    toDate = new Date().toISOString().slice(0, 10),
    entityId = 'default',
    ledgerId = 1,
  } = {}) {
    const cleanFrom = String(fromDate).slice(0, 10);
    const cleanTo = String(toDate).slice(0, 10);
    const addM = (iso, m) => {
      const [y, mo, d] = iso.split('-').map(Number);
      return new Date(Date.UTC(y, (mo || 1) - 1 + m, d || 1)).toISOString().slice(0, 10);
    };
    const [fy, fm, fd] = cleanFrom.split('-').map(Number);
    const dayBeforeFrom = new Date(Date.UTC(fy, (fm || 1) - 1, (fd || 1) - 1)).toISOString().slice(0, 10);

    const h1 = addM(cleanTo, 12);
    const h2 = addM(cleanTo, 24);
    const h5 = addM(cleanTo, 60);

    const contracts = db
      .prepare(
        `SELECT id, contract_number AS contractNumber, title, status
         FROM lease_contracts
         WHERE role = 'LESSEE' AND entity_id = ? AND ledger_id = ?`
      )
      .all(String(entityId), Number(ledgerId));

    let lessThan1YearCents = 0;
    let oneToTwoYearsCents = 0;
    let twoToFiveYearsCents = 0;
    let overFiveYearsCents = 0;

    let openingRouAssetCents = 0;
    let openingLeaseLiabilityCents = 0;
    let additionsRouCents = 0;
    let additionsLiabilityCents = 0;
    let rouDepreciationCents = 0;
    let interestExpenseCents = 0;
    let leasePaymentsCents = 0;
    let closingRouAssetCents = 0;
    let closingLeaseLiabilityCents = 0;
    let currentLiabilityCents = 0;
    let nonCurrentLiabilityCents = 0;
    let shortTermLeaseExpenseCents = 0;
    let lowValueLeaseExpenseCents = 0;

    let activeContractCount = 0;
    let weightedTermNumerator = 0;
    let weightedIbrNumerator = 0;

    for (const c of contracts) {
      const latestClass = db
        .prepare(
          `SELECT classification, discount_rate_annual AS discountRateAnnual,
                  pv_mlp_cents AS pvMlpCents, initial_rou_asset_cents AS initialRouAssetCents
           FROM lease_classifications WHERE contract_id = ? ORDER BY id DESC LIMIT 1`
        )
        .get(c.id);

      const activeSched = db
        .prepare(
          `SELECT period_no, period_date, opening_liability_cents, interest_expense_cents,
                  lease_payment_cents, closing_liability_cents, opening_rou_asset_cents,
                  rou_amortization_cents, closing_rou_asset_cents, straight_line_expense_cents
           FROM lease_accounting_schedules
           WHERE contract_id = ? AND is_active = 1
           ORDER BY period_date ASC, period_no ASC`
        )
        .all(c.id);

      if (activeSched.length === 0) continue;

      const isExemptShort = latestClass?.classification === 'EXEMPT_SHORT_TERM';
      const isExemptLow = latestClass?.classification === 'EXEMPT_LOW_VALUE';

      // Period flows in [cleanFrom, cleanTo]
      for (const row of activeSched) {
        const pd = String(row.period_date).slice(0, 10);
        if (pd >= cleanFrom && pd <= cleanTo) {
          if (isExemptShort) {
            shortTermLeaseExpenseCents += Number(row.straight_line_expense_cents || row.lease_payment_cents || 0);
          } else if (isExemptLow) {
            lowValueLeaseExpenseCents += Number(row.straight_line_expense_cents || row.lease_payment_cents || 0);
          } else {
            rouDepreciationCents += Number(row.rou_amortization_cents || 0);
            interestExpenseCents += Number(row.interest_expense_cents || 0);
            leasePaymentsCents += Number(row.lease_payment_cents || 0);
          }
        }
      }

      if (isExemptShort || isExemptLow) continue;

      // Opening balances as at dayBeforeFrom
      const firstDate = String(activeSched[0].period_date).slice(0, 10);
      if (firstDate <= dayBeforeFrom) {
        let lastBefore = null;
        for (const r of activeSched) {
          if (String(r.period_date).slice(0, 10) <= dayBeforeFrom) lastBefore = r;
          else break;
        }
        if (lastBefore) {
          openingLeaseLiabilityCents += Number(lastBefore.closing_liability_cents || 0);
          openingRouAssetCents += Number(lastBefore.closing_rou_asset_cents || 0);
        }
      } else if (firstDate >= cleanFrom && firstDate <= cleanTo) {
        additionsLiabilityCents += Number(activeSched[0].opening_liability_cents || latestClass?.pvMlpCents || 0);
        additionsRouCents += Number(activeSched[0].opening_rou_asset_cents || latestClass?.initialRouAssetCents || 0);
      }

      // Closing balances & maturity buckets as of cleanTo (skip terminated contracts as of cleanTo)
      const isTerminated = c.status === 'terminated_early' || c.status === 'casualty_settled';
      const splitTo = isTerminated
        ? { carryingLiabilityCents: 0, currentLiabilityCents: 0, nonCurrentLiabilityCents: 0 }
        : computeCurrentNonCurrentSplit(activeSched, cleanTo);

      let closingRou = 0;
      if (!isTerminated) {
        let lastTo = null;
        for (const r of activeSched) {
          if (String(r.period_date).slice(0, 10) <= cleanTo) lastTo = r;
          else break;
        }
        if (lastTo) closingRou = Number(lastTo.closing_rou_asset_cents || 0);
        else if (firstDate <= cleanTo) closingRou = Number(activeSched[0].opening_rou_asset_cents || 0);
      }

      closingLeaseLiabilityCents += splitTo.carryingLiabilityCents;
      currentLiabilityCents += splitTo.currentLiabilityCents;
      nonCurrentLiabilityCents += splitTo.nonCurrentLiabilityCents;
      closingRouAssetCents += closingRou;

      if (!isTerminated && splitTo.carryingLiabilityCents > 0) {
        activeContractCount += 1;
        let remMonths = 0;
        for (const r of activeSched) {
          const pd = String(r.period_date).slice(0, 10);
          if (pd <= cleanTo) continue;
          remMonths += 1;
          const pmt = Number(r.lease_payment_cents || 0);
          if (pd <= h1) lessThan1YearCents += pmt;
          else if (pd <= h2) oneToTwoYearsCents += pmt;
          else if (pd <= h5) twoToFiveYearsCents += pmt;
          else overFiveYearsCents += pmt;
        }
        weightedTermNumerator += splitTo.carryingLiabilityCents * remMonths;
        weightedIbrNumerator += splitTo.carryingLiabilityCents * Number(latestClass?.discountRateAnnual || 0.06);
      }
    }

    // Modifications & terminations in [cleanFrom, cleanTo]
    const mods = db
      .prepare(
        `SELECT m.modification_type AS modType, m.liability_adjustment_cents AS liabAdj, m.rou_adjustment_cents AS rouAdj
         FROM lease_modifications m
         JOIN lease_contracts c ON c.id = m.contract_id
         WHERE c.entity_id = ? AND c.ledger_id = ?
           AND m.effective_date >= ? AND m.effective_date <= ?`
      )
      .all(String(entityId), Number(ledgerId), cleanFrom, cleanTo);

    let modificationsRouCents = 0;
    let modificationsLiabilityCents = 0;
    let terminationsRouCents = 0;
    let terminationsLiabilityCents = 0;
    for (const m of mods) {
      if (m.modType === 'EARLY_TERMINATION') {
        terminationsLiabilityCents += Number(m.liabAdj || 0);
        terminationsRouCents += Number(m.rouAdj || 0);
      } else {
        modificationsLiabilityCents += Number(m.liabAdj || 0);
        modificationsRouCents += Number(m.rouAdj || 0);
      }
    }

    const totalUndiscountedCashFlowsCents =
      lessThan1YearCents + oneToTwoYearsCents + twoToFiveYearsCents + overFiveYearsCents;
    const impliedFutureFinanceChargesCents = totalUndiscountedCashFlowsCents - closingLeaseLiabilityCents;

    return {
      standard: 'AASB 16 / IFRS 16',
      fromDate: cleanFrom,
      toDate: cleanTo,
      entityId: String(entityId),
      ledgerId: Number(ledgerId),
      maturityAnalysis: {
        lessThan1YearCents,
        oneToTwoYearsCents,
        twoToFiveYearsCents,
        overFiveYearsCents,
        totalUndiscountedCashFlowsCents,
        impliedFutureFinanceChargesCents,
        totalDiscountedLeaseLiabilityCents: closingLeaseLiabilityCents,
        reconcilesToCarryingLiability:
          totalUndiscountedCashFlowsCents - impliedFutureFinanceChargesCents === closingLeaseLiabilityCents,
      },
      rollForward: {
        rouAsset: {
          openingCents: openingRouAssetCents,
          additionsCents: additionsRouCents,
          modificationsCents: modificationsRouCents,
          terminationsCents: terminationsRouCents,
          depreciationCents: -rouDepreciationCents,
          closingCents: closingRouAssetCents,
        },
        leaseLiability: {
          openingCents: openingLeaseLiabilityCents,
          additionsCents: additionsLiabilityCents,
          modificationsCents: modificationsLiabilityCents,
          terminationsCents: terminationsLiabilityCents,
          interestAccretionCents: interestExpenseCents,
          leasePaymentsCents: -leasePaymentsCents,
          closingCents: closingLeaseLiabilityCents,
          currentCents: currentLiabilityCents,
          nonCurrentCents: nonCurrentLiabilityCents,
        },
      },
      portfolioMetrics: {
        activeContractCount,
        weightedAverageRemainingTermMonths:
          closingLeaseLiabilityCents > 0
            ? Number((weightedTermNumerator / closingLeaseLiabilityCents).toFixed(2))
            : 0,
        weightedAverageIbrAnnual:
          closingLeaseLiabilityCents > 0
            ? Number((weightedIbrNumerator / closingLeaseLiabilityCents).toFixed(6))
            : 0,
      },
      expenseAndCashSummary: {
        rouDepreciationExpenseCents: rouDepreciationCents,
        leaseInterestExpenseCents: interestExpenseCents,
        shortTermLeaseExpenseCents,
        lowValueLeaseExpenseCents,
        totalCashOutflowForLeasesCents:
          leasePaymentsCents + shortTermLeaseExpenseCents + lowValueLeaseExpenseCents,
      },
    };
  }

  // --- §4.1 Automated Assets Router ROU_ASSET Synchronization ---
  function listAssetSyncEvents({ status = null } = {}) {
    if (status) {
      return db.prepare('SELECT * FROM lease_asset_sync_events WHERE status = ? ORDER BY id ASC').all(String(status));
    }
    return db.prepare('SELECT * FROM lease_asset_sync_events ORDER BY id DESC LIMIT 100').all();
  }

  function syncPendingRouAssetsToAssetsService(assetsService) {
    if (!assetsService || typeof assetsService.syncRouAsset !== 'function') {
      throw new HttpError('Valid Entry.Assets service instance with syncRouAsset is required.', 400);
    }
    const pending = db.prepare("SELECT * FROM lease_asset_sync_events WHERE status = 'pending' ORDER BY id ASC").all();
    const synced = [];
    const failed = [];
    for (const ev of pending) {
      let payload = {};
      try { payload = JSON.parse(ev.payload_json || '{}'); } catch { payload = {}; }
      const contract = db
        .prepare('SELECT entity_id, ledger_id, contract_number, title FROM lease_contracts WHERE id = ?')
        .get(ev.contract_id);
      const sourceVersion = Number(ev.source_version || payload.scheduleVersion || ev.id);
      try {
        const result = assetsService.syncRouAsset({
          eventType: ev.event_type,
          sourceSystem: 'entry.lease',
          sourceRecordId: `lease_contract:${ev.contract_id}`,
          sourceEventId: `lease_asset_sync:${ev.id}`,
          sourceVersion,
          bookId: ev.book_id || contract?.entity_id || 'default',
          ledgerId: Number(ev.ledger_id || contract?.ledger_id || 1),
          assetCode: `ROU-${ev.contract_id}`,
          name: `ROU Asset — ${payload.title || contract?.title || payload.contractNumber || contract?.contract_number || `Contract #${ev.contract_id}`}`,
          assetClass: 'ROU_ASSET',
          effectiveDate: ev.effective_date,
          carryingAmountCents: Number(ev.rou_asset_cents || 0),
          usefulLifeMonths: Number(ev.useful_life_months || 36),
        });
        db.prepare(
          `UPDATE lease_asset_sync_events
           SET status = 'synced', synced_asset_id = ?, synced_at = ?, last_error = ''
           WHERE id = ?`
        ).run(result.asset?.id || null, new Date().toISOString(), ev.id);
        synced.push({
          syncEventId: ev.id,
          eventType: ev.event_type,
          contractId: ev.contract_id,
          syncedAssetId: result.asset?.id || null,
          sourceVersion,
          idempotentReplay: Boolean(result.idempotentReplay),
        });
      } catch (err) {
        db.prepare(
          `UPDATE lease_asset_sync_events
           SET attempts = attempts + 1, last_error = ?
           WHERE id = ?`
        ).run(String(err?.message || 'Assets ROU synchronisation failed.').slice(0, 1000), ev.id);
        failed.push({
          syncEventId: ev.id,
          eventType: ev.event_type,
          contractId: ev.contract_id,
          sourceVersion,
          errorCode: err?.code || 'ASSETS_ROU_SYNC_FAILED',
          error: err?.message || 'Assets ROU synchronisation failed.',
        });
      }
    }
    return {
      processedCount: pending.length,
      syncedCount: synced.length,
      failedCount: failed.length,
      synced,
      failed,
    };
  }

  // --- §4.2 Sublease & Lessor Accounting (AASB 16.B58) ---
  function registerSublease(
    {
      headLeaseId,
      subleaseContractId,
      effectiveDate = new Date().toISOString().slice(0, 10),
      proportionPct = 1.0,
      monthlySubleasePaymentCents = 0,
      subleaseTermMonths = 12,
      discountRateAnnual = null,
      classificationOverride = null,
    } = {},
    { userId = 'system', bookId = 'default' } = {}
  ) {
    const head = getContractOrThrow(db, headLeaseId);
    const sub = getContractOrThrow(db, subleaseContractId);
    rbac.assertAuthorized({
      userId,
      bookId,
      allowedRoles: ['LEASE_ACCOUNTANT', 'LEASING_ADMIN', 'LEASE_ADMINISTRATOR'],
      contract: sub,
      action: 'SUBLEASE_REGISTER',
    });

    const cleanEff = String(effectiveDate).slice(0, 10);
    const prop = Math.min(1.0, Math.max(0.01, Number(proportionPct || 1.0)));
    const term = Math.max(1, Math.round(Number(subleaseTermMonths || 12)));
    const pmt = Math.max(0, Math.round(Number(monthlySubleasePaymentCents || 0)));

    const headClass = db
      .prepare('SELECT discount_rate_annual AS discountRateAnnual FROM lease_classifications WHERE contract_id = ? ORDER BY id DESC LIMIT 1')
      .get(head.id);
    const headSched = db
      .prepare('SELECT * FROM lease_accounting_schedules WHERE contract_id = ? AND is_active = 1 ORDER BY period_date ASC, period_no ASC')
      .all(head.id);
    const headHist = headSched.filter((r) => String(r.period_date).slice(0, 10) < cleanEff);
    const headFut = headSched.filter((r) => String(r.period_date).slice(0, 10) >= cleanEff);
    const headRemainingMonths = Math.max(1, headFut.length || 1);
    const headRouCents =
      headHist.length > 0
        ? Number(headHist[headHist.length - 1].closing_rou_asset_cents || 0)
        : headFut.length > 0
          ? Number(headFut[0].opening_rou_asset_cents || 0)
          : 0;

    // AASB 16.B58: evaluate Finance vs Operating against the HEAD LEASE'S remaining RoU term
    const ratioToHeadRouTerm = term / headRemainingMonths;
    const subClass = classificationOverride
      ? String(classificationOverride).toUpperCase()
      : ratioToHeadRouTerm >= 0.75
        ? 'FINANCE'
        : 'OPERATING';
    const rate = discountRateAnnual !== null && discountRateAnnual !== undefined
      ? Number(discountRateAnnual)
      : Number(headClass?.discountRateAnnual || 0.06);

    let derecognizedRouCents = 0;
    let netInvestmentCents = 0;
    let pnlGainLossCents = 0;
    const netInvestmentSchedule = [];

    if (subClass === 'FINANCE') {
      derecognizedRouCents = Math.round(headRouCents * prop);
      netInvestmentCents = presentValueOfAnnuity(pmt, rate / 12, term, false);
      pnlGainLossCents = netInvestmentCents - derecognizedRouCents;
      let bal = netInvestmentCents;
      for (let i = 1; i <= term; i += 1) {
        const interestIncomeCents = Math.round(bal * (rate / 12));
        const nextBal = i === term ? 0 : Math.max(0, bal + interestIncomeCents - pmt);
        netInvestmentSchedule.push({
          periodNo: i,
          openingNetInvestmentCents: bal,
          interestIncomeCents,
          subleaseReceiptCents: pmt,
          closingNetInvestmentCents: nextBal,
        });
        bal = nextBal;
      }
    }

    return withTransaction(db, () => {
      db.prepare("UPDATE lease_contracts SET contract_direction = 'SUBLEASE', parent_lease_id = ? WHERE id = ?").run(
        head.id,
        sub.id
      );
      const info = db
        .prepare(
          `INSERT INTO lease_sublease_links (
             sublease_id, head_lease_id, sublease_classification, effective_date,
             proportion_pct, derecognized_rou_cents, net_investment_cents,
             pnl_gain_loss_cents, monthly_income_cents, term_months, discount_rate_annual, created_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          sub.id,
          head.id,
          subClass,
          cleanEff,
          prop,
          derecognizedRouCents,
          netInvestmentCents,
          pnlGainLossCents,
          pmt,
          term,
          rate,
          String(userId)
        );
      return {
        subleaseLinkId: Number(info.lastInsertRowid),
        headLeaseId: head.id,
        subleaseContractId: sub.id,
        subleaseClassification: subClass,
        ratioToHeadRouTerm: Number(ratioToHeadRouTerm.toFixed(4)),
        proportionPct: prop,
        derecognizedRouCents,
        netInvestmentCents,
        pnlGainLossCents,
        straightLineMonthlyIncomeCents: subClass === 'OPERATING' ? pmt : 0,
        netInvestmentSchedule,
      };
    });
  }

  // --- §4.3 AASB 121 Foreign-Currency Lease Remeasurement ---
  function setContractCurrencyProfile(contractId, { currency = 'AUD', functionalCurrency = 'AUD', initialFxRate = 1.0 } = {}) {
    const c = getContractOrThrow(db, contractId);
    const rate = Number(initialFxRate);
    if (!Number.isFinite(rate) || rate <= 0) throw new HttpError('initialFxRate must be > 0.', 400);
    db.prepare('UPDATE lease_contracts SET currency = ?, functional_currency = ?, initial_fx_rate = ? WHERE id = ?').run(
      String(currency).toUpperCase(),
      String(functionalCurrency).toUpperCase(),
      rate,
      c.id
    );
    return getContractOrThrow(db, c.id);
  }

  function remeasureForeignCurrencyLease(
    contractId,
    { asOfDate = new Date().toISOString().slice(0, 10), closingFxRate, emitOutbox = true } = {},
    { userId = 'system', bookId = 'default' } = {}
  ) {
    const c = getContractOrThrow(db, contractId);
    rbac.assertAuthorized({
      userId,
      bookId,
      allowedRoles: ['LEASE_ACCOUNTANT', 'LEASING_ADMIN'],
      contract: c,
      action: 'FX_REMEASURE',
    });
    const cleanDate = String(asOfDate).slice(0, 10);
    const closeRate = Number(closingFxRate);
    if (!Number.isFinite(closeRate) || closeRate <= 0) {
      throw new HttpError('closingFxRate must be positive.', 400);
    }
    const histRate = Number(c.initial_fx_rate || 1.0);
    const activeSched = db
      .prepare('SELECT * FROM lease_accounting_schedules WHERE contract_id = ? AND is_active = 1 ORDER BY period_date ASC, period_no ASC')
      .all(c.id);
    let lastRow = null;
    for (const r of activeSched) {
      if (String(r.period_date).slice(0, 10) <= cleanDate) lastRow = r;
      else break;
    }
    const foreignLiabCents = lastRow
      ? Number(lastRow.closing_liability_cents || 0)
      : activeSched[0]
        ? Number(activeSched[0].opening_liability_cents || 0)
        : 0;
    const foreignRouCents = lastRow
      ? Number(lastRow.closing_rou_asset_cents || 0)
      : activeSched[0]
        ? Number(activeSched[0].opening_rou_asset_cents || 0)
        : 0;

    // AASB 121 asymmetric translation:
    // - RoU Asset (non-monetary) stays at HISTORICAL spot rate
    // - Lease Liability (monetary) revalues at CLOSING spot rate; delta -> P&L unrealized FX gain/loss
    const rouHistoricalFunctionalCents = Math.round(foreignRouCents * histRate);
    const carryingFunctionalLiabilityCents = Math.round(foreignLiabCents * histRate);
    const remeasuredFunctionalLiabilityCents = Math.round(foreignLiabCents * closeRate);
    // Positive = FX gain (liability shrunk in functional currency); Negative = FX loss (liability grew)
    const unrealizedFxGainLossCents = carryingFunctionalLiabilityCents - remeasuredFunctionalLiabilityCents;

    return withTransaction(db, () => {
      let outboxEvent = null;
      if (emitOutbox && unrealizedFxGainLossCents !== 0) {
        outboxEvent = enqueueOutbox(db, {
          contractId: c.id,
          eventType: 'LEASE_MODIFIED_OR_REMEASURED',
          entityId: c.entity_id,
          ledgerId: c.ledger_id,
          effectiveDate: cleanDate,
          externalRef: `FX-${c.contract_number}-${cleanDate}`,
          description: `AASB 121 FX remeasurement (${c.currency}->${c.functional_currency} @ ${closeRate}) for ${c.contract_number}`,
          idempotencyKey: `leasing:fx:${c.id}:${cleanDate}:${closeRate}`,
          payload: {
            contractId: c.id,
            aasb121FxRemeasurement: true,
            leaseCurrency: c.currency,
            functionalCurrency: c.functional_currency,
            historicalFxRate: histRate,
            closingFxRate: closeRate,
            amountCents: Math.abs(unrealizedFxGainLossCents),
            unrealizedFxGainLossCents,
          },
        });
      }

      const info = db
        .prepare(
          `INSERT INTO lease_fx_remeasurements (
             contract_id, as_of_date, lease_currency, functional_currency,
             historical_fx_rate, closing_fx_rate, foreign_liability_cents,
             carrying_functional_liability_cents, remeasured_functional_liability_cents,
             unrealized_fx_gain_loss_cents, rou_historical_functional_cents,
             outbox_event_id, created_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          c.id,
          cleanDate,
          c.currency || 'AUD',
          c.functional_currency || 'AUD',
          histRate,
          closeRate,
          foreignLiabCents,
          carryingFunctionalLiabilityCents,
          remeasuredFunctionalLiabilityCents,
          unrealizedFxGainLossCents,
          rouHistoricalFunctionalCents,
          outboxEvent?.id || null,
          String(userId)
        );

      return {
        fxRemeasurementId: Number(info.lastInsertRowid),
        contractId: c.id,
        asOfDate: cleanDate,
        leaseCurrency: c.currency || 'AUD',
        functionalCurrency: c.functional_currency || 'AUD',
        historicalFxRate: histRate,
        closingFxRate: closeRate,
        foreignLiabilityCents: foreignLiabCents,
        carryingFunctionalLiabilityCents,
        remeasuredFunctionalLiabilityCents,
        unrealizedFxGainLossCents,
        rouHistoricalFunctionalCents,
        outboxEvent,
      };
    });
  }

  // --- §6.2 Operational Tools: IBR Curve Table, What-If Simulator & Critical-Date Pipeline ---
  function upsertIbrCurveRate({ entityId = 'default', currency = 'AUD', tenorMonths = 36, effectiveFrom, ibrAnnual, notes = '' } = {}) {
    const cleanEff = String(effectiveFrom || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const rate = Number(ibrAnnual);
    if (!Number.isFinite(rate) || rate < 0 || rate > 1) throw new HttpError('ibrAnnual must be between 0 and 1.', 400);
    const info = db
      .prepare(
        'INSERT INTO lease_ibr_curves (entity_id, currency, tenor_months, effective_from, ibr_annual, notes) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(String(entityId), String(currency).toUpperCase(), Math.max(1, Math.round(Number(tenorMonths))), cleanEff, rate, String(notes || ''));
    return db.prepare('SELECT * FROM lease_ibr_curves WHERE id = ?').get(Number(info.lastInsertRowid));
  }

  function lookupIbrRate({ entityId = 'default', currency = 'AUD', tenorMonths = 36, asOfDate = new Date().toISOString().slice(0, 10) } = {}) {
    const cleanDate = String(asOfDate).slice(0, 10);
    const rows = db
      .prepare(
        `SELECT * FROM lease_ibr_curves
         WHERE entity_id = ? AND currency = ? AND effective_from <= ?
         ORDER BY ABS(tenor_months - ?) ASC, effective_from DESC
         LIMIT 1`
      )
      .get(String(entityId), String(currency).toUpperCase(), cleanDate, Math.max(1, Math.round(Number(tenorMonths))));
    return rows || null;
  }

  function simulateLeaseWhatIf(input = {}) {
    const measured = classifyAndMeasureLease(input);
    const yr1Rows = measured.schedule.slice(0, 12);
    const yr1InterestCents = yr1Rows.reduce((s, r) => s + Number(r.interestExpenseCents || 0), 0);
    const yr1DeprCents = yr1Rows.reduce((s, r) => s + Number(r.rouAmortizationCents || 0), 0);
    const yr1CashRentCents = yr1Rows.reduce((s, r) => s + Number(r.leasePaymentCents || 0), 0);
    const rawStart = String(input.startDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const [sy, sm, sd] = rawStart.split('-').map(Number);
    const dayBeforeStart = new Date(Date.UTC(sy, (sm || 1) - 1, (sd || 1) - 1)).toISOString().slice(0, 10);
    const splitDay1 = computeCurrentNonCurrentSplit(measured.schedule, dayBeforeStart);
    return {
      classification: measured.classification,
      day1RouAssetCents: measured.initialRouAssetCents,
      day1LeaseLiabilityCents: measured.initialLiabilityCents,
      day1CurrentLiabilityCents: splitDay1.currentLiabilityCents,
      day1NonCurrentLiabilityCents: splitDay1.nonCurrentLiabilityCents,
      year1Impact: {
        ebitdaUpliftCents: yr1CashRentCents, // Under AASB 16 rent expense moves below EBITDA to Interest + Depr
        interestExpenseCents: yr1InterestCents,
        rouDepreciationCents: yr1DeprCents,
        totalPnlExpenseCents: yr1InterestCents + yr1DeprCents,
        cashOutflowCents: yr1CashRentCents,
      },
    };
  }

  function getCriticalDateAlerts({ asOfDate = new Date().toISOString().slice(0, 10), horizonMonths = 12 } = {}) {
    const cleanDate = String(asOfDate).slice(0, 10);
    const [y, m, d] = cleanDate.split('-').map(Number);
    const horizonDate = new Date(Date.UTC(y, (m || 1) - 1 + Number(horizonMonths || 12), d || 1)).toISOString().slice(0, 10);
    const expiringDocs = db
      .prepare(
        `SELECT d.id, d.contract_id AS contractId, c.contract_number AS contractNumber,
                d.doc_type AS docType, d.expiry_date AS expiryDate
         FROM lease_compliance_docs d
         JOIN lease_contracts c ON c.id = d.contract_id
         WHERE d.expiry_date IS NOT NULL AND d.expiry_date >= ? AND d.expiry_date <= ?
         ORDER BY d.expiry_date ASC`
      )
      .all(cleanDate, horizonDate);
    const expiringContracts = db
      .prepare(
        `SELECT c.id AS contractId, c.contract_number AS contractNumber, c.title,
                MAX(s.period_date) AS maturityDate
         FROM lease_contracts c
         JOIN lease_accounting_schedules s ON s.contract_id = c.id AND s.is_active = 1
         WHERE c.status IN ('active', 'accepted', 'modified')
         GROUP BY c.id
         HAVING MAX(s.period_date) >= ? AND MAX(s.period_date) <= ?
         ORDER BY maturityDate ASC`
      )
      .all(cleanDate, horizonDate);
    return {
      asOfDate: cleanDate,
      horizonDate,
      horizonMonths: Number(horizonMonths || 12),
      expiringContracts,
      expiringComplianceDocs: expiringDocs,
    };
  }

  return {
    rbac,
    updateContractMetadata,
    submitCreditReview,
    approveCreditReview,
    recordAuditReview,
    addInitialCondition,
    listInitialConditions,
    classifyContract,
    reclassifyLeaseLiabilities,
    applyLeaseModification,
    applyBatchCpiEscalation,
    getAasb16DisclosurePack,
    listAssetSyncEvents,
    syncPendingRouAssetsToAssetsService,
    registerSublease,
    setContractCurrencyProfile,
    remeasureForeignCurrencyLease,
    upsertIbrCurveRate,
    lookupIbrRate,
    simulateLeaseWhatIf,
    getCriticalDateAlerts,
    applyContractCpiReset,
    addComplianceDoc,
    listExpiringComplianceDocs,
    addPaymentLine,
    getDelinquencyAging,
    createSecuritizationPool,
    createPackagingProfile,
    listPackagingProfiles,
    getPackagingProfile,
    updatePackagingProfile,
    createNovatedDeed,
    updateNovatedDeed,
    getEmployeeVehicleAgreementForDeed,
    recordEmployeeVehiclePayrollDeductionEvent,
    listEmployeeVehiclePayrollDeductionEvents,
    recordEmployeeVehicleProviderRemittanceEvent,
    listEmployeeVehicleProviderRemittanceEvents,
    recordEmployeeVehicleProviderRemittanceReversalEvent,
    listEmployeeVehicleProviderRemittanceReversals,
    createEmployeeVehicleAccountingAssessment,
    decideEmployeeVehicleAccountingAssessment,
    createEmployeeVehicleAgreementSuccession,
    decideEmployeeVehicleAgreementSuccession,
    reconcileNovatedDeedLifecycle,
    createPackagingSchedule,
    listPackagingSchedules,
    updatePackagingSchedule,
    deletePackagingSchedule,
    addPackagingSchedule,
    createPackagingPoolTransaction,
    listPackagingPoolTransactions,
    reversePackagingPoolTransaction,
    reconcilePackagingPool,
    getTaxSavingsReport,
    postNovatedOpeningBalance: novatedOpening.postNovatedOpeningBalance,
    reverseNovatedOpeningBalance: novatedOpening.reverseNovatedOpeningBalance,
    getNovatedOpeningBalanceState: novatedOpening.getNovatedOpeningBalanceState,
    postPackagingPoolTransaction,
    revertNovatedDeed,
    settleNovatedDeed,
    getControlBalances,
    analytics: {
      calculateLeaseVsBorrowToBuy,
      calculateLessorYieldAndSlv,
      evaluateUsTrueLeaseGuardrails,
    },
  };
}
