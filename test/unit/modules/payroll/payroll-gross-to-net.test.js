import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateEmployeePayLine,
  validatePayRunTransition,
  PayrollEngineError,
} from '../../../../apps/payroll/gross-to-net.js';

test('Layer 3 Slice 2: 7-Step Gross-to-Net calculates ATO whole-dollar PAYG, 12% SG super on OTE, priority garnishments, and balanced GL lines', () => {
  const res = calculateEmployeePayLine({
    workerId: 'emp_01',
    workerName: 'Alice Engineer',
    ordinaryEarningsCents: 400000, // $4,000.00
    overtimeEarningsCents: 50000, // $500.00 (excluded from OTE)
    preTaxDeductionsCents: 52000, // $520.00 novated lease pre-tax
    paygRateBps: 2200, // 22% on $3,980 taxable = $875.60 -> ATO whole-dollar $876.00 (87600 cents)
    postTaxDeductions: [
      { code: 'VOLUNTARY_UNION', priorityRank: 10, amountCents: 5000 },
      { code: 'CHILD_SUPPORT', priorityRank: 1, amountCents: 30000 },
    ],
    protectedNetFloorCents: 280000, // $2,800 floor -> $3,104 disposable - $2,800 = $304 max post-tax
    superRateBps: 1200, // 12% on $4,000 OTE = $480.00 (48000 cents)
    ordinaryHours: 76,
    hourlyRateCents: 5263,
  });

  assert.equal(res.grossEarningsCents, 450000);
  assert.equal(res.oteCents, 400000);
  assert.equal(res.taxableGrossCents, 398000);
  assert.equal(res.paygWithheldCents, 87600); // whole-dollar rounded!
  assert.equal(res.employerSuperCents, 48000);

  // Priority order: CHILD_SUPPORT (rank 1) takes full $300; VOLUNTARY_UNION (rank 10) capped at remaining $4 above floor!
  assert.equal(res.appliedPostTax[0].code, 'CHILD_SUPPORT');
  assert.equal(res.appliedPostTax[0].appliedCents, 30000);
  assert.equal(res.appliedPostTax[1].code, 'VOLUNTARY_UNION');
  assert.equal(res.appliedPostTax[1].appliedCents, 400);
  assert.equal(res.netPayCents, 280000);

  // Leave accrual: round(76 × 7.69% × 1,000) = 5,844 milli-hours;
  // 5,844 × $52.63 / 1,000 = $307.57 (30,757 cents).
  assert.equal(res.accruedLeaveMilliHours, 5844);
  assert.equal(res.leaveLiabilityDeltaCents, 30757);

  // Assert every synthesized posting independently, not only that both totals agree.
  assert.deepEqual(res.journalSynthesis.lines, [
    { role: 'GROSS_WAGES_EXPENSE', side: 'DEBIT', amountCents: 450000 },
    { role: 'EMPLOYER_SUPER_EXPENSE', side: 'DEBIT', amountCents: 48000 },
    { role: 'LEAVE_ACCRUAL_EXPENSE', side: 'DEBIT', amountCents: 30757 },
    { role: 'NET_PAY_CLEARING', side: 'CREDIT', amountCents: 280000 },
    { role: 'PAYG_WITHHOLDING_PAYABLE', side: 'CREDIT', amountCents: 87600 },
    { role: 'PRETAX_PACKAGING_CLEARING', side: 'CREDIT', amountCents: 52000 },
    { role: 'POSTTAX_DEDUCTION_CLEARING', side: 'CREDIT', amountCents: 30400 },
    { role: 'SUPER_PAYABLE', side: 'CREDIT', amountCents: 48000 },
    { role: 'LEAVE_PROVISION_LIABILITY', side: 'CREDIT', amountCents: 30757 },
  ]);
  assert.equal(res.journalSynthesis.balanced, true);
  assert.equal(res.journalSynthesis.totalDebitsCents, 528757);
  assert.equal(res.journalSynthesis.totalCreditsCents, 528757);
});

test('Layer 3 Slice 2: Pay-Run State Machine enforces SoD and Pre-Lock statutory identifier compliance gate', () => {
  // Self-approval blocked in MULTI_USER_SOD
  assert.throws(
    () =>
      validatePayRunTransition({
        currentState: 'PENDING_APPROVAL',
        targetState: 'LOCKED',
        preparedBy: 'payroll.officer',
        approvedBy: 'payroll.officer',
        governanceMode: 'MULTI_USER_SOD',
        workers: [{ workerId: 'e1', superFundUsi: 'STA0100AU', bankBsb: '062-000', bankAccountNumber: '12345678' }],
      }),
    (err) => err instanceof PayrollEngineError && err.code === 'SOD_SELF_APPROVAL_FORBIDDEN'
  );

  // Missing Super USI blocks LOCKED
  assert.throws(
    () =>
      validatePayRunTransition({
        currentState: 'PENDING_APPROVAL',
        targetState: 'LOCKED',
        preparedBy: 'payroll.officer',
        approvedBy: 'cfo.approver',
        governanceMode: 'MULTI_USER_SOD',
        workers: [{ workerId: 'e2', superFundUsi: '', bankBsb: '062-000', bankAccountNumber: '12345678' }],
      }),
    (err) => err instanceof PayrollEngineError && err.code === 'PRE_LOCK_COMPLIANCE_FAILED'
  );

  // Valid independent approval + compliant workers succeeds
  const ok = validatePayRunTransition({
    currentState: 'PENDING_APPROVAL',
    targetState: 'LOCKED',
    preparedBy: 'payroll.officer',
    approvedBy: 'cfo.approver',
    governanceMode: 'MULTI_USER_SOD',
    workers: [{ workerId: 'e1', superFundUsi: 'STA0100AU', bankBsb: '062-000', bankAccountNumber: '12345678' }],
  });
  assert.equal(ok.approved, true);
});

test('Issue #112: payroll gross-to-net omits $0.00 GROSS_WAGES_EXPENSE line when grossEarningsCents is 0', () => {
  const res = calculateEmployeePayLine({
    workerId: 'W-ZERO',
    workerName: 'Zero Hours',
    ordinaryEarningsCents: 0,
    overtimeEarningsCents: 0,
    allowancesCents: 0,
  });
  assert.equal(res.grossEarningsCents, 0);
  assert.equal(res.journalSynthesis.lines.some((l) => l.role === 'GROSS_WAGES_EXPENSE'), false);
  assert.equal(res.journalSynthesis.totalDebitsCents, res.journalSynthesis.totalCreditsCents);
});


test('Wave 0.5 payroll: casual loading, OTE, PAYG/HELP, payroll tax, leave and protected-floor deductions have independent exact-cent vectors', () => {
  const res = calculateEmployeePayLine({
    workerId: 'W05-PAYROLL',
    ordinaryEarningsCents: 10001,
    overtimeEarningsCents: 1000,
    allowancesCents: 333,
    casualLoadingBps: 2500,
    preTaxDeductionsCents: 1000,
    paygRateBps: 1500,
    helpWithholdingCents: 100,
    postTaxDeductions: [
      { code: 'UNION', priorityRank: 20, amountCents: 7000 },
      { code: 'CHILD_SUPPORT', priorityRank: 1, amountCents: 5000 },
    ],
    protectedNetFloorCents: 3000,
    superRateBps: 1200,
    payrollTaxRateBps: 500,
    ordinaryHours: 38,
    annualLeaveAccrualRateBps: 769,
    hourlyRateCents: 3333,
  });

  // Casual loading: round(10001 × 25%) = 2500 cents.
  // Gross = 10001 + 2500 + 1000 overtime + 333 allowance = 13834.
  // OTE excludes overtime: 10001 + 2500 + 333 = 12834.
  assert.equal(res.grossEarningsCents, 13834);
  assert.equal(res.oteCents, 12834);
  assert.equal(res.taxableGrossCents, 12834);

  // PAYG raw = round(12834 × 15%) = 1925 cents, then nearest whole dollar = 1900 cents.
  // HELP is separately withheld at 100 cents.
  assert.equal(res.paygWithheldCents, 1900);
  assert.equal(res.helpWithholdingCents, 100);
  assert.equal(res.totalStatutoryWithholdingCents, 2000);

  // Disposable = 12834 - 2000 = 10834. Child support takes 5000 first;
  // union is capped at 2834 to preserve the $30.00 net floor.
  assert.deepEqual(res.appliedPostTax, [
    { code: 'CHILD_SUPPORT', priorityRank: 1, requestedCents: 5000, appliedCents: 5000, shortfallCents: 0 },
    { code: 'UNION', priorityRank: 20, requestedCents: 7000, appliedCents: 2834, shortfallCents: 4166 },
  ]);
  assert.equal(res.totalPostTaxCents, 7834);
  assert.equal(res.netPayCents, 3000);

  // Super = round(12834 × 12%) = 1540. Payroll tax = round((13834 + 1540) × 5%) = 769.
  assert.equal(res.employerSuperCents, 1540);
  assert.equal(res.employerPayrollTaxCents, 769);

  // Leave = round(38 × 7.69% × 1000) = 2922 milli-hours;
  // liability = round(2922 × 3333 / 1000) = 9739 cents.
  assert.equal(res.accruedLeaveMilliHours, 2922);
  assert.equal(res.leaveLiabilityDeltaCents, 9739);

  assert.deepEqual(res.journalSynthesis.lines, [
    { role: 'GROSS_WAGES_EXPENSE', side: 'DEBIT', amountCents: 13834 },
    { role: 'EMPLOYER_SUPER_EXPENSE', side: 'DEBIT', amountCents: 1540 },
    { role: 'PAYROLL_TAX_EXPENSE', side: 'DEBIT', amountCents: 769 },
    { role: 'LEAVE_ACCRUAL_EXPENSE', side: 'DEBIT', amountCents: 9739 },
    { role: 'NET_PAY_CLEARING', side: 'CREDIT', amountCents: 3000 },
    { role: 'PAYG_WITHHOLDING_PAYABLE', side: 'CREDIT', amountCents: 2000 },
    { role: 'PRETAX_PACKAGING_CLEARING', side: 'CREDIT', amountCents: 1000 },
    { role: 'POSTTAX_DEDUCTION_CLEARING', side: 'CREDIT', amountCents: 7834 },
    { role: 'SUPER_PAYABLE', side: 'CREDIT', amountCents: 1540 },
    { role: 'PAYROLL_TAX_PAYABLE', side: 'CREDIT', amountCents: 769 },
    { role: 'LEAVE_PROVISION_LIABILITY', side: 'CREDIT', amountCents: 9739 },
  ]);
  assert.equal(res.journalSynthesis.totalDebitsCents, 25882);
  assert.equal(res.journalSynthesis.totalCreditsCents, 25882);
  assert.equal(res.journalSynthesis.balanced, true);
});


test('Explicit OTE basis is preserved independently from gross and pre-tax salary sacrifice', () => {
  const result = calculateEmployeePayLine({
    workerId: 'emp_ote_override',
    ordinaryEarningsCents: 350000,
    overtimeEarningsCents: 50000,
    allowancesCents: 10000,
    oteEarningsCents: 300000,
    preTaxDeductionsCents: 50000,
    paygWithheldCents: 40000,
    superRateBps: 1200,
    payrollTaxRateBps: 0,
    ordinaryHours: 76,
    annualLeaveAccrualRateBps: 0,
    hourlyRateCents: 0,
  });
  assert.equal(result.grossEarningsCents, 410000);
  assert.equal(result.oteCents, 300000);
  assert.equal(result.taxableGrossCents, 360000);
  assert.equal(result.employerSuperCents, 36000);
  assert.equal(result.journalSynthesis.balanced, true);
});
