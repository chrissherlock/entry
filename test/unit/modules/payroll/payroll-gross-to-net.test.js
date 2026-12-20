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
