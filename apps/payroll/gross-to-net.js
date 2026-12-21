/**
 * Entry.Payroll Deterministic 7-Step Gross-to-Net Engine & Pay-Run State Machine
 * (`apps/payroll/gross-to-net.js`).
 *
 * Implements Layer 3 / Wave 4 payroll specification
 * (`devdocs/plans/2026-12-12-entry_payroll_module_specification.md`):
 *   1. Earnings & Leave Resolution (ordinary + overtime + casual loading + allowances)
 *   2. Pre-Tax Deductions & Salary Packaging (novated lease pre-tax, salary-sacrificed super)
 *   3. Statutory Withholding (AU PAYG whole-dollar rounding + HELP/VSL)
 *   4. Post-Tax Deductions & Priority-Ordered Garnishments (protected net-pay floor)
 *   5. Employer On-Costs (AU Superannuation Guarantee on OTE, payroll tax)
 *   6. Leave Entitlement Accrual & Liability Valuation
 *   7. Balanced GL Journal Synthesis (debits === credits in exact integer cents)
 */

export class PayrollEngineError extends Error {
  constructor(message, status = 400, code = 'PAYROLL_ENGINE_ERROR', details = null) {
    super(message);
    this.name = 'PayrollEngineError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const PAY_RUN_STATES = Object.freeze([
  'DRAFT',
  'CALCULATED',
  'PENDING_APPROVAL',
  'LOCKED',
  'POSTED',
  'REVERSED',
]);

const PAY_RUN_TRANSITIONS = Object.freeze({
  DRAFT: Object.freeze(['CALCULATED']),
  CALCULATED: Object.freeze(['DRAFT', 'PENDING_APPROVAL']),
  PENDING_APPROVAL: Object.freeze(['DRAFT', 'LOCKED']),
  LOCKED: Object.freeze(['POSTED']),
  POSTED: Object.freeze(['REVERSED']),
  REVERSED: Object.freeze([]),
});

function roundHalfUpBigInt(num, den) {
  const neg = num < 0n;
  const abs = neg ? -num : num;
  const q = abs / den;
  const r = abs % den;
  const out = r * 2n >= den ? q + 1n : q;
  return neg ? -out : out;
}

/**
 * Pure 7-step gross-to-net calculator in exact integer cents.
 */
export function calculateEmployeePayLine({
  workerId,
  workerName = '',
  ordinaryEarningsCents = 0,
  overtimeEarningsCents = 0,
  oteEarningsCents = null,
  allowancesCents = 0,
  casualLoadingBps = 0,
  preTaxDeductionsCents = 0, // e.g., novated lease pre-tax + salary-sacrificed super
  paygRateBps = 2200, // simplified statutory rate bps (or explicit paygWithheldCents)
  paygWithheldCents = null,
  helpWithholdingCents = 0,
  postTaxDeductions = [], // [{ code, priorityRank, amountCents }]
  protectedNetFloorCents = 0,
  superRateBps = 1200, // AU SG 12.00%
  payrollTaxRateBps = 0,
  employerPayrollTaxCents = null,
  ordinaryHours = 76, // e.g., fortnightly full-time
  annualLeaveAccrualRateBps = 769, // ~4 weeks/yr = 7.69% of ordinary hours
  hourlyRateCents = 0,
} = {}) {
  // Step 1: Earnings & Leave Resolution
  const ord = Math.max(0, Math.round(Number(ordinaryEarningsCents || 0)));
  const ot = Math.max(0, Math.round(Number(overtimeEarningsCents || 0)));
  const allow = Math.max(0, Math.round(Number(allowancesCents || 0)));
  const casualLoadingCents =
    casualLoadingBps > 0
      ? Number(roundHalfUpBigInt(BigInt(ord) * BigInt(Math.round(casualLoadingBps)), 10000n))
      : 0;
  const grossEarningsCents = ord + casualLoadingCents + ot + allow;
  // Ordinary Time Earnings (OTE) excludes overtime
  const calculatedOteCents = ord + casualLoadingCents + allow;
  const oteCents = oteEarningsCents === null || oteEarningsCents === undefined
    ? calculatedOteCents
    : Math.max(0, Math.round(Number(oteEarningsCents)));
  if (!Number.isSafeInteger(oteCents) || oteCents > grossEarningsCents) {
    throw new PayrollEngineError('OTE basis must be a non-negative integer-cent amount no greater than gross earnings.', 422, 'INVALID_OTE_BASIS');
  }

  // Step 2: Pre-Tax Deductions & Salary Packaging
  const preTax = Math.max(0, Math.round(Number(preTaxDeductionsCents || 0)));
  if (preTax > grossEarningsCents) {
    throw new PayrollEngineError(
      `Pre-tax deductions (${preTax}) exceed gross earnings (${grossEarningsCents}) for worker "${workerId}".`,
      422,
      'PRETAX_EXCEEDS_GROSS'
    );
  }
  const taxableGrossCents = grossEarningsCents - preTax;

  // Step 3: Statutory Withholding (ATO whole-dollar rounding on PAYG)
  let paygCents;
  if (paygWithheldCents !== null && paygWithheldCents !== undefined) {
    paygCents = Math.max(0, Math.round(Number(paygWithheldCents)));
  } else {
    const rawPaygCents = roundHalfUpBigInt(
      BigInt(taxableGrossCents) * BigInt(Math.max(0, Math.round(Number(paygRateBps || 0)))),
      10000n
    );
    // ATO whole-dollar rounding: nearest 100 cents
    paygCents = Number(roundHalfUpBigInt(rawPaygCents, 100n) * 100n);
  }
  const helpCents = Math.max(0, Math.round(Number(helpWithholdingCents || 0)));
  const totalStatutoryWithholdingCents = paygCents + helpCents;

  // Step 4: Post-Tax Deductions & Priority-Ordered Garnishments
  const disposableAfterTaxCents = taxableGrossCents - totalStatutoryWithholdingCents;
  const floor = Math.max(0, Math.round(Number(protectedNetFloorCents || 0)));
  const sortedPostTax = [...(postTaxDeductions || [])].sort(
    (a, b) => Number(a.priorityRank || 99) - Number(b.priorityRank || 99)
  );

  let remainingForPostTax = disposableAfterTaxCents;
  const appliedPostTax = [];
  let totalPostTaxCents = 0;

  for (const d of sortedPostTax) {
    const reqAmt = Math.max(0, Math.round(Number(d.amountCents || 0)));
    const maxAllowed = Math.max(0, remainingForPostTax - floor);
    const applied = Math.min(reqAmt, maxAllowed);
    appliedPostTax.push({
      code: d.code || 'POST_TAX',
      ...(d.componentType ? { componentType: d.componentType } : {}),
      ...(d.agreementId ? { agreementId: d.agreementId } : {}),
      ...(d.effectiveDate ? { effectiveDate: d.effectiveDate } : {}),
      ...(d.sourceReference ? { sourceReference: d.sourceReference } : {}),
      ...(d.evidence ? { evidence: d.evidence } : {}),
      priorityRank: Number(d.priorityRank || 99),
      requestedCents: reqAmt,
      appliedCents: applied,
      shortfallCents: reqAmt - applied,
    });
    totalPostTaxCents += applied;
    remainingForPostTax -= applied;
  }

  const netPayCents = disposableAfterTaxCents - totalPostTaxCents;
  if (netPayCents < 0) {
    throw new PayrollEngineError(
      `Calculated negative net pay (${netPayCents} cents) for worker "${workerId}".`,
      422,
      'NEGATIVE_NET_PAY'
    );
  }

  // Step 5: Employer On-Costs (SG Super on OTE + Payroll Tax)
  const employerSuperCents = Number(
    roundHalfUpBigInt(BigInt(oteCents) * BigInt(Math.max(0, Math.round(Number(superRateBps || 0)))), 10000n)
  );
  const calculatedEmployerPayrollTaxCents = employerPayrollTaxCents === null || employerPayrollTaxCents === undefined
    ? Number(
      roundHalfUpBigInt(
        BigInt(grossEarningsCents + employerSuperCents) * BigInt(Math.max(0, Math.round(Number(payrollTaxRateBps || 0)))),
        10000n
      )
    )
    : Math.round(Number(employerPayrollTaxCents));
  if (!Number.isSafeInteger(calculatedEmployerPayrollTaxCents) || calculatedEmployerPayrollTaxCents < 0) {
    throw new PayrollEngineError('Employer payroll tax must be a non-negative integer-cent amount.', 422, 'INVALID_EMPLOYER_PAYROLL_TAX');
  }

  // Step 6: Leave Entitlement Accrual
  const accruedLeaveMilliHours = Math.round(
    (Math.max(0, Number(ordinaryHours || 0)) * Math.max(0, Number(annualLeaveAccrualRateBps || 0))) / 10
  );
  const leaveLiabilityDeltaCents =
    hourlyRateCents > 0
      ? Number(roundHalfUpBigInt(BigInt(accruedLeaveMilliHours) * BigInt(Math.round(hourlyRateCents)), 1000n))
      : 0;

  // Step 7: Balanced GL Journal Synthesis
  const journalLines = [
    ...(grossEarningsCents > 0 ? [{ role: 'GROSS_WAGES_EXPENSE', side: 'DEBIT', amountCents: grossEarningsCents }] : []),
    ...(employerSuperCents > 0 ? [{ role: 'EMPLOYER_SUPER_EXPENSE', side: 'DEBIT', amountCents: employerSuperCents }] : []),
    ...(calculatedEmployerPayrollTaxCents > 0 ? [{ role: 'PAYROLL_TAX_EXPENSE', side: 'DEBIT', amountCents: calculatedEmployerPayrollTaxCents }] : []),
    ...(leaveLiabilityDeltaCents > 0 ? [{ role: 'LEAVE_ACCRUAL_EXPENSE', side: 'DEBIT', amountCents: leaveLiabilityDeltaCents }] : []),
    ...(netPayCents > 0 ? [{ role: 'NET_PAY_CLEARING', side: 'CREDIT', amountCents: netPayCents }] : []),
    ...(totalStatutoryWithholdingCents > 0 ? [{ role: 'PAYG_WITHHOLDING_PAYABLE', side: 'CREDIT', amountCents: totalStatutoryWithholdingCents }] : []),
    ...(preTax > 0 ? [{ role: 'PRETAX_PACKAGING_CLEARING', side: 'CREDIT', amountCents: preTax }] : []),
    ...(totalPostTaxCents > 0 ? [{ role: 'POSTTAX_DEDUCTION_CLEARING', side: 'CREDIT', amountCents: totalPostTaxCents }] : []),
    ...(employerSuperCents > 0 ? [{ role: 'SUPER_PAYABLE', side: 'CREDIT', amountCents: employerSuperCents }] : []),
    ...(calculatedEmployerPayrollTaxCents > 0 ? [{ role: 'PAYROLL_TAX_PAYABLE', side: 'CREDIT', amountCents: calculatedEmployerPayrollTaxCents }] : []),
    ...(leaveLiabilityDeltaCents > 0 ? [{ role: 'LEAVE_PROVISION_LIABILITY', side: 'CREDIT', amountCents: leaveLiabilityDeltaCents }] : []),
  ];

  const totalDebitsCents = journalLines.filter((l) => l.side === 'DEBIT').reduce((s, l) => s + l.amountCents, 0);
  const totalCreditsCents = journalLines.filter((l) => l.side === 'CREDIT').reduce((s, l) => s + l.amountCents, 0);

  return {
    workerId,
    workerName,
    grossEarningsCents,
    oteCents,
    preTaxDeductionsCents: preTax,
    taxableGrossCents,
    paygWithheldCents: paygCents,
    helpWithholdingCents: helpCents,
    totalStatutoryWithholdingCents,
    appliedPostTax,
    totalPostTaxCents,
    netPayCents,
    employerSuperCents,
    employerPayrollTaxCents: calculatedEmployerPayrollTaxCents,
    accruedLeaveMilliHours,
    leaveLiabilityDeltaCents,
    journalSynthesis: {
      balanced: totalDebitsCents === totalCreditsCents,
      totalDebitsCents,
      totalCreditsCents,
      lines: journalLines,
    },
  };
}

/**
 * Pay-Run State Machine Transition Guard enforcing SoD (`approvedBy != preparedBy`)
 * and Pre-Lock statutory identifier compliance (Super USI + bank BSB/account).
 */
export function validatePayRunTransition({
  currentState,
  targetState,
  preparedBy,
  approvedBy = null,
  governanceMode = 'MULTI_USER_SOD',
  workers = [],
} = {}) {
  const from = String(currentState || 'DRAFT').toUpperCase();
  const to = String(targetState || '').toUpperCase();
  if (!PAY_RUN_STATES.includes(to)) {
    throw new PayrollEngineError(`Invalid pay-run state "${targetState}".`, 400, 'INVALID_PAY_RUN_STATE');
  }
  const allowed = PAY_RUN_TRANSITIONS[from] || [];
  if (!allowed.includes(to)) {
    throw new PayrollEngineError(`Invalid pay-run transition ${from} -> ${to}.`, 409, 'INVALID_PAY_RUN_TRANSITION');
  }

  if (to === 'LOCKED') {
    if (
      governanceMode === 'MULTI_USER_SOD' &&
      String(approvedBy || '').trim().toLowerCase() === String(preparedBy || '').trim().toLowerCase()
    ) {
      throw new PayrollEngineError(
        'Segregation of Duties violation: pay-run preparer cannot approve/lock their own pay run.',
        403,
        'SOD_SELF_APPROVAL_FORBIDDEN'
      );
    }
    const missingCompliance = [];
    for (const w of workers || []) {
      if (!w.superFundUsi || !w.bankBsb || !w.bankAccountNumber) {
        missingCompliance.push(w.workerId || w.name || 'unknown');
      }
    }
    if (missingCompliance.length > 0) {
      throw new PayrollEngineError(
        `Pre-lock compliance gate failed: missing Super USI or bank BSB/account for workers: ${missingCompliance.join(', ')}.`,
        422,
        'PRE_LOCK_COMPLIANCE_FAILED',
        { missingCompliance }
      );
    }
  }

  return { from, to, approved: true };
}
