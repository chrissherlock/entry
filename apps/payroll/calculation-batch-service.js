/**
 * Payroll calculation-batch lifecycle service (#923).
 *
 * Owns payroll_calculation_batches, payroll_calculation_lines,
 * payroll_calculation_deductions, gross-to-net orchestration, and
 * calculation-batch idempotency.
 */

import crypto from 'node:crypto';
import { utcNowIso, runInTransaction } from '../../packages/shared-runtime/index.js';
import { LedgerError, validateDate } from '../../src/models/ledger/ledger.js';
import { actorHasPermission } from '../../src/models/auth/permissions.js';
import { classifyLegacyPayrollCurrency, normalizePayrollCurrency } from './payroll-currency.js';
import { calculateEmployeePayLine } from './gross-to-net.js';

export function createPayrollCalculationBatchService({
  db,
  resolveActiveLedger,
  requireLedgerCurrency,
  assertCurrencyMatch,
}) {
  function createPayrollCalculationBatch(
    {
      idempotencyKey,
      payPeriodStart,
      payPeriodEnd,
      payDate,
      description = '',
      calculationVersion = 'ENTRY_PAY_GROSS_TO_NET_V1',
      currency = null,
      workers = [],
    } = {},
    ledgerId = null,
    actor = null
  ) {
    if (actor && !actorHasPermission(actor, 'payroll.manage')) {
      throw new LedgerError('Permission "payroll.manage" is required to calculate payroll.', 403);
    }
    const activeLedger = resolveActiveLedger(ledgerId);
    const idem = String(idempotencyKey || '').trim();
    if (!idem || idem.length > 200) throw new LedgerError('A stable Idempotency-Key is required for a payroll calculation batch.', 400);
    const validStart = validateDate(payPeriodStart).slice(0, 10);
    const validEnd = validateDate(payPeriodEnd).slice(0, 10);
    const validPayDate = validateDate(payDate).slice(0, 10);
    if (validStart > validEnd || validPayDate < validEnd) {
      throw new LedgerError('Payroll period dates and pay date are inconsistent.', 400);
    }
    if (String(calculationVersion) !== 'ENTRY_PAY_GROSS_TO_NET_V1') {
      throw new LedgerError('Unsupported payroll calculation version.', 400);
    }
    if (!Array.isArray(workers) || workers.length === 0) {
      throw new LedgerError('At least one worker calculation is required.', 400);
    }
    const ledgerCurrency = requireLedgerCurrency(activeLedger);
    let normalizedCurrency = ledgerCurrency;
    if (currency !== null && currency !== undefined) {
      if (typeof currency !== 'string' || !currency.trim()) {
        throw new LedgerError('Payroll calculation currency must be omitted or a supported three-letter ISO currency code.', 400, 'PAYROLL_CURRENCY_INVALID');
      }
      normalizedCurrency = normalizePayrollCurrency(currency);
      if (!normalizedCurrency) throw new LedgerError('Payroll calculation currency must be a supported three-letter ISO currency code.', 400, 'PAYROLL_CURRENCY_INVALID');
      assertCurrencyMatch(ledgerCurrency, normalizedCurrency);
    }
    const payloadHash = crypto.createHash('sha256').update(JSON.stringify({
      ledgerId: activeLedger.id, validStart, validEnd, validPayDate, description, calculationVersion, currency: normalizedCurrency, workers,
    })).digest('hex');
    const prior = db.prepare(
      'SELECT id, payload_hash, currency, currency_verified FROM payroll_calculation_batches WHERE ledger_id = ? AND idempotency_key = ?'
    ).get(activeLedger.id, idem);
    if (prior) {
      if (classifyLegacyPayrollCurrency({ currency: prior.currency, currencyVerified: prior.currency_verified }) === 'UNKNOWN') {
        throw new LedgerError('Existing Payroll calculation batch has unverified legacy currency and cannot be replayed or promoted automatically; use a new idempotency key.', 409, 'PAYROLL_CURRENCY_UNKNOWN');
      }
      if (prior.payload_hash !== payloadHash) {
        throw new LedgerError('Idempotency-Key was already used for a different payroll calculation payload.', 409);
      }
      return { ...getPayrollCalculationBatch(Number(prior.id), activeLedger.id, actor), idempotentReplay: true };
    }

    const allowedPreTaxTypes = new Set(['NOVATED_PRE_TAX', 'SALARY_SACRIFICED_SUPER', 'OTHER_PRE_TAX']);
    const allowedPostTaxTypes = new Set(['NOVATED_ECM', 'OTHER_POST_TAX']);
    const cents = (value, label) => {
      const n = Number(value);
      if (!Number.isSafeInteger(n) || n < 0) throw new LedgerError(label + ' must be a non-negative integer-cent amount.', 400);
      return n;
    };
    const evidenceJson = (value, label) => {
      if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length === 0) {
        throw new LedgerError(label + ' requires non-empty evidence.', 400);
      }
      return JSON.stringify(value);
    };
    const seenWorkers = new Set();
    const calculated = workers.map((worker, index) => {
      const workerId = String(worker?.workerId || '').trim();
      if (!workerId || workerId.length > 120) throw new LedgerError('Worker ' + (index + 1) + ' requires a stable workerId.', 400);
      const employeeRef = String(worker?.employeeRef || '').trim();
      if (employeeRef.length > 120) throw new LedgerError('employeeRef must not exceed 120 characters.', 400);
      if (seenWorkers.has(workerId)) throw new LedgerError('Duplicate workerId in payroll calculation batch: ' + workerId, 409);
      seenWorkers.add(workerId);
      const ruleFields = ['oteRuleCode', 'oteRuleVersion', 'superRuleCode', 'superRuleVersion',
        'paygRuleCode', 'paygRuleVersion', 'payrollTaxRuleCode', 'payrollTaxRuleVersion', 'ruleEffectiveFrom'];
      for (const field of ruleFields) {
        if (!String(worker[field] || '').trim()) throw new LedgerError('Worker ' + workerId + ' requires ' + field + '.', 400);
      }
      const ruleEvidence = evidenceJson(worker.ruleEvidence, 'Payroll calculation rules');
      const ruleEffectiveFrom = validateDate(worker.ruleEffectiveFrom).slice(0, 10);
      const ruleEffectiveTo = worker.ruleEffectiveTo ? validateDate(worker.ruleEffectiveTo).slice(0, 10) : null;
      if (ruleEffectiveFrom > validStart || (ruleEffectiveTo && ruleEffectiveTo < validEnd)) {
        throw new LedgerError('Worker ' + workerId + ' payroll rules do not cover the entire pay period.', 409);
      }
      if (worker.paygWithheldCents === undefined || worker.superRateBps === undefined ||
          worker.employerPayrollTaxCents === undefined) {
        throw new LedgerError('Worker ' + workerId + ' requires explicit PAYG withholding, SG rate and employer payroll-tax amount; defaults are not inferred.', 400);
      }
      const explicitWorkerInputs = [
        'ordinaryEarningsCents', 'overtimeEarningsCents', 'allowancesCents', 'casualLoadingBps',
        'paygWithheldCents', 'helpWithholdingCents', 'superRateBps', 'employerPayrollTaxCents',
        'protectedNetFloorCents', 'ordinaryHours', 'annualLeaveAccrualRateBps', 'hourlyRateCents',
      ];
      for (const field of explicitWorkerInputs) {
        if (worker[field] === undefined || worker[field] === null) {
          throw new LedgerError('Worker ' + workerId + ' must explicitly supply ' + field + '; zero must be stated when not applicable.', 400);
        }
      }
      if (!Array.isArray(worker.preTaxComponents) || !Array.isArray(worker.postTaxDeductions)) {
        throw new LedgerError('Worker ' + workerId + ' must explicitly supply preTaxComponents and postTaxDeductions arrays, even when empty.', 400);
      }
      const preTaxComponents = worker.preTaxComponents;
      const postTaxComponents = worker.postTaxDeductions;
      const sourceReferences = new Set();
      let preTaxDeductionsCents = 0;
      const normalizedPreTax = preTaxComponents.map((component, componentIndex) => {
        const componentType = String(component?.componentType || '').toUpperCase();
        if (!allowedPreTaxTypes.has(componentType)) throw new LedgerError('Unsupported pre-tax component type for worker ' + workerId + '.', 400);
        const amountCents = cents(component?.amountCents, 'Pre-tax component ' + (componentIndex + 1));
        const effectiveDate = validateDate(component?.effectiveDate).slice(0, 10);
        if (effectiveDate < validStart || effectiveDate > validEnd) {
          throw new LedgerError('Pre-tax component effective date must fall within the pay period.', 409);
        }
        const sourceReference = String(component?.sourceReference || '').trim();
        if (!sourceReference || sourceReference.length > 200) throw new LedgerError('Pre-tax component sourceReference must contain 1 to 200 characters.', 400);
        const agreementId = component?.agreementId ? String(component.agreementId).trim() : null;
        if (agreementId && agreementId.length > 200) throw new LedgerError('Pre-tax component agreementId must not exceed 200 characters.', 400);
        if (sourceReferences.has(sourceReference)) throw new LedgerError('Deduction source references must be unique within a worker pay line.', 409);
        sourceReferences.add(sourceReference);
        if (['NOVATED_PRE_TAX', 'SALARY_SACRIFICED_SUPER'].includes(componentType) && !String(component?.agreementId || '').trim() && componentType === 'NOVATED_PRE_TAX') {
          throw new LedgerError('NOVATED_PRE_TAX requires a stable employee-vehicle agreementId.', 400);
        }
        const evidence = evidenceJson(component?.evidence, 'Pre-tax component');
        const profileId = component?.profileId === undefined || component?.profileId === null || component?.profileId === '' ? null : Number(component.profileId);
        const deedId = component?.deedId === undefined || component?.deedId === null || component?.deedId === '' ? null : Number(component.deedId);
        if ((profileId === null) !== (deedId === null) || (profileId !== null && (!Number.isSafeInteger(profileId) || profileId <= 0 || !Number.isSafeInteger(deedId) || deedId <= 0))) {
          throw new LedgerError('Pre-tax component profileId and deedId must be supplied together as positive integer IDs.', 400);
        }
        preTaxDeductionsCents += amountCents;
        return {
          componentCode: String(component?.code || componentType).trim(),
          componentType,
          amountCents,
          agreementId,
          profileId,
          deedId,
          effectiveDate,
          sourceReference,
          evidenceJson: evidence,
        };
      });
      const normalizedPostTax = postTaxComponents.map((component, componentIndex) => {
        const componentType = String(component?.componentType || 'OTHER_POST_TAX').toUpperCase();
        if (!allowedPostTaxTypes.has(componentType)) throw new LedgerError('Unsupported post-tax component type for worker ' + workerId + '.', 400);
        const amountCents = cents(component?.amountCents, 'Post-tax component ' + (componentIndex + 1));
        const effectiveDate = validateDate(component?.effectiveDate).slice(0, 10);
        if (effectiveDate < validStart || effectiveDate > validEnd) {
          throw new LedgerError('Post-tax component effective date must fall within the pay period.', 409);
        }
        const sourceReference = String(component?.sourceReference || '').trim();
        if (!sourceReference || sourceReference.length > 200) throw new LedgerError('Post-tax component sourceReference must contain 1 to 200 characters.', 400);
        const agreementId = component?.agreementId ? String(component.agreementId).trim() : null;
        if (agreementId && agreementId.length > 200) throw new LedgerError('Post-tax component agreementId must not exceed 200 characters.', 400);
        if (sourceReferences.has(sourceReference)) throw new LedgerError('Deduction source references must be unique within a worker pay line.', 409);
        sourceReferences.add(sourceReference);
        if (componentType === 'NOVATED_ECM' && !String(component?.agreementId || '').trim()) {
          throw new LedgerError('NOVATED_ECM requires a stable employee-vehicle agreementId.', 400);
        }
        const evidence = evidenceJson(component?.evidence, 'Post-tax component');
        const profileId = component?.profileId === undefined || component?.profileId === null || component?.profileId === '' ? null : Number(component.profileId);
        const deedId = component?.deedId === undefined || component?.deedId === null || component?.deedId === '' ? null : Number(component.deedId);
        if ((profileId === null) !== (deedId === null) || (profileId !== null && (!Number.isSafeInteger(profileId) || profileId <= 0 || !Number.isSafeInteger(deedId) || deedId <= 0))) {
          throw new LedgerError('Post-tax component profileId and deedId must be supplied together as positive integer IDs.', 400);
        }
        return {
          code: String(component?.code || componentType).trim(),
          componentType,
          agreementId,
          profileId,
          deedId,
          amountCents,
          priorityRank: Number(component?.priorityRank || 99),
          effectiveDate,
          sourceReference,
          evidence: JSON.parse(evidence),
        };
      });
      const superRateBps = cents(worker.superRateBps, 'SG rate in basis points');
      const employerPayrollTaxCents = cents(worker.employerPayrollTaxCents, 'Employer payroll tax');
      const casualLoadingBps = cents(worker.casualLoadingBps, 'Casual loading rate');
      const annualLeaveAccrualRateBps = cents(worker.annualLeaveAccrualRateBps, 'Annual leave accrual rate');
      const ordinaryHours = Number(worker.ordinaryHours);
      if (!Number.isFinite(ordinaryHours) || ordinaryHours < 0) throw new LedgerError('Ordinary hours must be a non-negative number.', 400);
      if ([superRateBps, casualLoadingBps, annualLeaveAccrualRateBps].some((rate) => rate > 10000)) {
        throw new LedgerError('Payroll percentage rates must not exceed 10000 basis points.', 400);
      }
      const paygWithheldCents = cents(worker.paygWithheldCents, 'PAYG withholding');
      const helpWithholdingCents = cents(worker.helpWithholdingCents, 'HELP withholding');
      const calculation = calculateEmployeePayLine({
        workerId,
        workerName: String(worker.workerName || '').trim().slice(0, 120),
        ordinaryEarningsCents: cents(worker.ordinaryEarningsCents, 'Ordinary earnings'),
        overtimeEarningsCents: cents(worker.overtimeEarningsCents, 'Overtime earnings'),
        allowancesCents: cents(worker.allowancesCents, 'Allowances'),
        casualLoadingBps,
        oteEarningsCents: worker.oteEarningsCents === undefined || worker.oteEarningsCents === null
          ? null : cents(worker.oteEarningsCents, 'OTE basis'),
        preTaxDeductionsCents,
        paygWithheldCents,
        helpWithholdingCents,
        postTaxDeductions: normalizedPostTax,
        protectedNetFloorCents: cents(worker.protectedNetFloorCents, 'Protected net-pay floor'),
        superRateBps,
        employerPayrollTaxCents,
        ordinaryHours,
        annualLeaveAccrualRateBps,
        hourlyRateCents: cents(worker.hourlyRateCents, 'Hourly rate'),
      });
      if (!calculation.journalSynthesis.balanced) {
        throw new LedgerError('Worker ' + workerId + ' gross-to-net journal synthesis is not balanced.', 422);
      }
      return {
        workerId,
        employeeRef,
        workerName: calculation.workerName,
        calculation,
        preTaxComponents: normalizedPreTax,
        postTaxComponents: normalizedPostTax,
        ruleEvidence: {
          oteRuleCode: String(worker.oteRuleCode), oteRuleVersion: String(worker.oteRuleVersion),
          superRuleCode: String(worker.superRuleCode), superRuleVersion: String(worker.superRuleVersion),
          paygRuleCode: String(worker.paygRuleCode), paygRuleVersion: String(worker.paygRuleVersion),
          payrollTaxRuleCode: String(worker.payrollTaxRuleCode), payrollTaxRuleVersion: String(worker.payrollTaxRuleVersion),
          ruleEffectiveFrom, ruleEffectiveTo, ruleEvidence: JSON.parse(ruleEvidence),
        },
      };
    });

    const totals = {
      gross: 0, ote: 0, preTax: 0, taxable: 0, payg: 0, help: 0,
      postTax: 0, net: 0, super: 0, payrollTax: 0, leave: 0,
    };
    for (const row of calculated) {
      const c = row.calculation;
      totals.gross += c.grossEarningsCents;
      totals.ote += c.oteCents;
      totals.preTax += c.preTaxDeductionsCents;
      totals.taxable += c.taxableGrossCents;
      totals.payg += c.paygWithheldCents;
      totals.help += c.helpWithholdingCents;
      totals.postTax += c.totalPostTaxCents;
      totals.net += c.netPayCents;
      totals.super += c.employerSuperCents;
      totals.payrollTax += c.employerPayrollTaxCents;
      totals.leave += c.leaveLiabilityDeltaCents;
    }
    if (!Object.values(totals).every(Number.isSafeInteger)) {
      throw new LedgerError('Payroll calculation batch exceeds the safe integer-cent range.', 422);
    }

    return runInTransaction(db, () => {
      const priorInTransaction = db.prepare(
        'SELECT id, payload_hash, currency, currency_verified FROM payroll_calculation_batches WHERE ledger_id = ? AND idempotency_key = ?'
      ).get(activeLedger.id, idem);
      if (priorInTransaction) {
        if (classifyLegacyPayrollCurrency({ currency: priorInTransaction.currency, currencyVerified: priorInTransaction.currency_verified }) === 'UNKNOWN') {
          throw new LedgerError('Existing Payroll calculation batch has unverified legacy currency and cannot be replayed or promoted automatically; use a new idempotency key.', 409, 'PAYROLL_CURRENCY_UNKNOWN');
        }
        if (priorInTransaction.payload_hash !== payloadHash) {
          throw new LedgerError('Idempotency-Key was already used for a different payroll calculation payload.', 409);
        }
        return { ...getPayrollCalculationBatch(Number(priorInTransaction.id), activeLedger.id, actor), idempotentReplay: true };
      }
      const info = db.prepare(
        'INSERT INTO payroll_calculation_batches (ledger_id, pay_period_start, pay_period_end, pay_date, description, ' +
        'calculation_version, currency, currency_verified, idempotency_key, payload_hash, total_gross_cents, total_ote_cents, total_pre_tax_deductions_cents, ' +
        'total_taxable_gross_cents, total_payg_withheld_cents, total_help_withholding_cents, total_post_tax_deductions_cents, ' +
        'total_net_pay_cents, total_employer_super_cents, total_employer_payroll_tax_cents, total_leave_liability_delta_cents, ' +
        'created_by_username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        activeLedger.id, validStart, validEnd, validPayDate, String(description || '').slice(0, 200),
        String(calculationVersion), normalizedCurrency, 1, idem, payloadHash, totals.gross, totals.ote, totals.preTax, totals.taxable,
        totals.payg, totals.help, totals.postTax, totals.net, totals.super, totals.payrollTax, totals.leave,
        actor?.username || 'system', utcNowIso()
      );
      const batchId = Number(info.lastInsertRowid);
      const insertLine = db.prepare(
        'INSERT INTO payroll_calculation_lines (batch_id, worker_id, employee_ref, worker_name, gross_earnings_cents, ote_cents, ' +
        'pre_tax_deductions_cents, taxable_gross_cents, payg_withheld_cents, help_withholding_cents, post_tax_deductions_cents, ' +
        'net_pay_cents, employer_super_cents, employer_payroll_tax_cents, leave_liability_delta_cents, journal_synthesis_json, calculation_json) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      const insertDeduction = db.prepare(
        'INSERT INTO payroll_calculation_deductions (payroll_line_id, component_code, component_type, requested_cents, applied_cents, ' +
        'shortfall_cents, agreement_id, profile_id, deed_id, effective_date, source_reference, evidence_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      for (const row of calculated) {
        const c = row.calculation;
        const lineInfo = insertLine.run(
          batchId, row.workerId, row.employeeRef, row.workerName, c.grossEarningsCents, c.oteCents,
          c.preTaxDeductionsCents, c.taxableGrossCents, c.paygWithheldCents, c.helpWithholdingCents,
          c.totalPostTaxCents, c.netPayCents, c.employerSuperCents, c.employerPayrollTaxCents,
          c.leaveLiabilityDeltaCents, JSON.stringify(c.journalSynthesis),
          JSON.stringify({ ...c, employeeRef: row.employeeRef, ruleEvidence: row.ruleEvidence })
        );
        const lineId = Number(lineInfo.lastInsertRowid);
        for (const component of row.preTaxComponents) {
          insertDeduction.run(
            lineId, component.componentCode, component.componentType, component.amountCents, component.amountCents,
            0, component.agreementId, component.profileId, component.deedId, component.effectiveDate, component.sourceReference, component.evidenceJson
          );
        }
        for (const component of row.postTaxComponents) {
          const applied = c.appliedPostTax.find((x) => x.code === component.code &&
            x.componentType === component.componentType && x.agreementId === component.agreementId &&
            x.sourceReference === component.sourceReference);
          if (!applied) throw new LedgerError('Calculated post-tax component could not be matched to its source evidence.', 500);
          insertDeduction.run(
            lineId, component.code, component.componentType, applied.requestedCents, applied.appliedCents,
            applied.shortfallCents, component.agreementId, component.profileId, component.deedId, component.effectiveDate, component.sourceReference,
            JSON.stringify(component.evidence)
          );
        }
      }
      return { ...getPayrollCalculationBatch(batchId, activeLedger.id, actor), idempotentReplay: false };
    });
  }

  function getPayrollCalculationBatch(batchId, ledgerId = null, actor = null) {
    if (actor && !actorHasPermission(actor, 'payroll.manage')) {
      throw new LedgerError('Permission "payroll.manage" is required to view payroll calculations.', 403);
    }
    const activeLedger = resolveActiveLedger(ledgerId);
    const batch = db.prepare('SELECT * FROM payroll_calculation_batches WHERE id = ? AND ledger_id = ?')
      .get(Number(batchId), activeLedger.id);
    if (!batch) throw new LedgerError('Payroll calculation batch not found.', 404);
    const lines = db.prepare('SELECT * FROM payroll_calculation_lines WHERE batch_id = ? ORDER BY id').all(batch.id);
    const deductions = db.prepare('SELECT * FROM payroll_calculation_deductions WHERE payroll_line_id = ? ORDER BY id');
    const hasRunCalculationLinks = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'payroll_run_calculation_links'").get());
    const postedLink = hasRunCalculationLinks
      ? db.prepare('SELECT payroll_run_id AS payrollRunId FROM payroll_run_calculation_links WHERE calculation_batch_id = ?').get(batch.id)
      : null;
    return {
      ...batch,
      currencyStatus: classifyLegacyPayrollCurrency({ currency: batch.currency, currencyVerified: batch.currency_verified }) === 'UNKNOWN' ? 'UNKNOWN' : 'VERIFIED',
      postedPayrollRunId: postedLink ? Number(postedLink.payrollRunId) : null,
      lines: lines.map((line) => ({
        ...line,
        employeeRef: line.employee_ref || '',
        calculation: JSON.parse(line.calculation_json),
        journalSynthesis: JSON.parse(line.journal_synthesis_json),
        deductions: deductions.all(line.id),
      })),
    };
  }

  return {
    createPayrollCalculationBatch,
    getPayrollCalculationBatch,
  };
}
