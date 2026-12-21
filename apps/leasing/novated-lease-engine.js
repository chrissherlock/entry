/**
 * Pure, deterministic calculation engine for Salary-Packaged Novated Leases:
 * effective-dated multi-vehicle deduction resolution, write-off/termination
 * cutoffs, progressive Australian resident income tax + Medicare levy savings,
 * GST input tax credit aggregation, pool reconciliation, and counterfactual
 * after-tax ownership comparison.
 */

export const VALID_PAY_FREQUENCIES = new Set(['weekly', 'fortnightly', 'monthly']);
export const PAY_PERIODS_PER_YEAR = Object.freeze({
  weekly: 52,
  fortnightly: 26,
  monthly: 12,
});
export const VALID_LEASE_STATUSES = new Set(['quoted', 'active', 'terminating', 'written_off', 'closed']);
export const VALID_FBT_TREATMENTS = new Set(['statutory_fraction', 'operating_cost', 'ev_exempt']);
export const VALID_COMPONENT_TYPES = new Set([
  'lease_finance',
  'fuel',
  'maintenance',
  'rego_ctp',
  'tyres',
  'insurance',
  'roadside',
  'vmp_fee',
  'contribution_gst',
  'admin_fee',
  'other',
]);
export const VALID_TAX_TYPES = new Set(['pre_tax', 'post_tax']);
export const VALID_EVENT_TYPES = new Set([
  'payroll_deduction',
  'financier_payment',
  'running_cost_disbursement',
  'employee_reimbursement',
  'write_off_settlement',
  'pool_adjustment',
]);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeIsoDate(raw) {
  if (typeof raw !== 'string') return '';
  const clean = raw.trim().slice(0, 10);
  if (!ISO_DATE_RE.test(clean)) return '';
  const [y, m, d] = clean.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) {
    return '';
  }
  return clean;
}

export function round2(val) {
  const num = Number(val || 0);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

/**
 * Resolves an Australian Financial Year (1 Jul – 30 Jun), FBT Year (1 Apr – 31 Mar),
 * or custom date window.
 * Example: periodType='au_fy', year=2027 => FY2026–27 ('2026-07-01' .. '2027-06-30')
 */
export function resolvePeriodWindow({ periodType = 'au_fy', year = null, startDate = '', endDate = '' } = {}) {
  if (periodType === 'custom' && normalizeIsoDate(startDate) && normalizeIsoDate(endDate)) {
    return {
      periodType: 'custom',
      label: `${normalizeIsoDate(startDate)} – ${normalizeIsoDate(endDate)}`,
      startDate: normalizeIsoDate(startDate),
      endDate: normalizeIsoDate(endDate),
    };
  }
  const now = new Date();
  const defaultFyEndYear = now.getUTCMonth() >= 6 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
  const y = Number.isInteger(Number(year)) && Number(year) >= 2000 ? Number(year) : defaultFyEndYear;

  if (periodType === 'fbt_year') {
    return {
      periodType: 'fbt_year',
      label: `FBT ${y - 1}–${String(y).slice(-2)}`,
      startDate: `${y - 1}-04-01`,
      endDate: `${y}-03-31`,
    };
  }
  return {
    periodType: 'au_fy',
    label: `FY${y - 1}–${String(y).slice(-2)}`,
    startDate: `${y - 1}-07-01`,
    endDate: `${y}-06-30`,
  };
}

/**
 * Determines whether a novated lease vehicle is active for payroll deduction
 * projections on `dateIso`. Written-off and closed leases stop immediately
 * after their `terminationDate` (or immediately if no terminationDate is set).
 */
export function isLeaseActiveOnDate(lease, dateIso) {
  if (!lease) return false;
  const status = String(lease.status || 'active').toLowerCase();
  if (status === 'quoted') return false;

  const start = normalizeIsoDate(lease.leaseStartDate || lease.lease_start_date);
  const end = normalizeIsoDate(lease.leaseEndDate || lease.lease_end_date);
  const term = normalizeIsoDate(lease.terminationDate || lease.termination_date || '');

  if (start && dateIso < start) return false;

  if (status === 'written_off' || status === 'closed') {
    if (!term) return false;
    return dateIso <= term;
  }

  const effectiveEnd = term || end;
  if (effectiveEnd && dateIso > effectiveEnd) return false;
  return true;
}

/**
 * Resolves all active effective-dated deduction schedule lines on `asOfDate`,
 * respecting vehicle lifecycle cutoffs (written_off / closed / quoted).
 */
export function resolveActiveSchedulesForDate({
  schedules = [],
  leases = [],
  payFrequency = 'fortnightly',
  asOfDate,
}) {
  const dateIso = normalizeIsoDate(asOfDate) || new Date().toISOString().slice(0, 10);
  const periodsPerYear = PAY_PERIODS_PER_YEAR[payFrequency] || 26;
  const leaseById = new Map((leases || []).map((l) => [Number(l.id), l]));

  const activeItems = [];
  let preTaxPerPay = 0;
  let postTaxPerPay = 0;
  const byLease = new Map();

  for (const s of schedules || []) {
    const effFrom = normalizeIsoDate(s.effectiveFrom || s.effective_from);
    const effTo = normalizeIsoDate(s.effectiveTo || s.effective_to || '');
    if (!effFrom || dateIso < effFrom) continue;
    if (effTo && dateIso > effTo) continue;

    const leaseId = s.novatedLeaseId ?? s.novated_lease_id ?? null;
    if (leaseId !== null && leaseId !== undefined) {
      const lease = leaseById.get(Number(leaseId));
      if (lease && !isLeaseActiveOnDate(lease, dateIso)) {
        continue;
      }
    }

    const amount = Number(s.amountPerPay ?? s.amount_per_pay ?? 0);
    const taxType = s.taxType || s.tax_type || 'pre_tax';
    if (taxType === 'post_tax') {
      postTaxPerPay += amount;
    } else {
      preTaxPerPay += amount;
    }

    const key = leaseId !== null && leaseId !== undefined ? Number(leaseId) : 0;
    if (!byLease.has(key)) {
      const leaseObj = key > 0 ? leaseById.get(key) : null;
      byLease.set(key, {
        novatedLeaseId: key > 0 ? key : null,
        vehicleLabel: leaseObj ? leaseObj.vehicleLabel || leaseObj.vehicle_label : 'Account-Level Fees',
        preTaxPerPay: 0,
        postTaxPerPay: 0,
        totalPerPay: 0,
      });
    }
    const bucket = byLease.get(key);
    if (taxType === 'post_tax') bucket.postTaxPerPay = round2(bucket.postTaxPerPay + amount);
    else bucket.preTaxPerPay = round2(bucket.preTaxPerPay + amount);
    bucket.totalPerPay = round2(bucket.preTaxPerPay + bucket.postTaxPerPay);

    activeItems.push({
      id: s.id ?? null,
      novatedLeaseId: key > 0 ? key : null,
      componentType: s.componentType || s.component_type,
      taxType,
      amountPerPay: round2(amount),
      effectiveFrom: effFrom,
      effectiveTo: effTo || null,
    });
  }

  preTaxPerPay = round2(preTaxPerPay);
  postTaxPerPay = round2(postTaxPerPay);
  const totalPerPay = round2(preTaxPerPay + postTaxPerPay);

  return {
    asOfDate: dateIso,
    payFrequency,
    periodsPerYear,
    preTaxPerPay,
    postTaxPerPay,
    totalPerPay,
    annualizedPreTax: round2(preTaxPerPay * periodsPerYear),
    annualizedPostTax: round2(postTaxPerPay * periodsPerYear),
    annualizedTotal: round2(totalPerPay * periodsPerYear),
    byLease: [...byLease.values()],
    items: activeItems,
  };
}

/**
 * Progressive Australian resident individual income tax + 2% Medicare levy
 * (Stage 3 rates effective from FY2024-25 onwards).
 */
export function calculateAustralianIncomeTax(taxableIncome, { includeMedicareLevy = true } = {}) {
  const income = Math.max(0, Number(taxableIncome || 0));
  let baseTax = 0;

  if (income <= 18200) {
    baseTax = 0;
  } else if (income <= 45000) {
    baseTax = (income - 18200) * 0.16;
  } else if (income <= 135000) {
    baseTax = 4288 + (income - 45000) * 0.3;
  } else if (income <= 190000) {
    baseTax = 31288 + (income - 135000) * 0.37;
  } else {
    baseTax = 51638 + (income - 190000) * 0.45;
  }

  // Standard 2% Medicare levy above low-income threshold ($26,000)
  const medicareLevy = includeMedicareLevy && income > 26000 ? income * 0.02 : 0;

  return {
    taxableIncome: round2(income),
    baseTax: round2(baseTax),
    medicareLevy: round2(medicareLevy),
    totalTax: round2(baseTax + medicareLevy),
  };
}

/**
 * Computes Income Tax + Medicare Levy saved from pre-tax salary sacrifice:
 *   Income Tax Saved = Tax(Y_gross) - Tax(Y_gross - D_pretax)
 */
export function calculateIncomeTaxSavings({
  grossAnnualIncome = 110000,
  preTaxSacrifice = 0,
  includeMedicareLevy = true,
  marginalRateOverride = null,
}) {
  const preTax = Math.max(0, Number(preTaxSacrifice || 0));
  if (
    marginalRateOverride !== null &&
    marginalRateOverride !== undefined &&
    marginalRateOverride !== '' &&
    Number.isFinite(Number(marginalRateOverride))
  ) {
    const rate = Math.max(0, Math.min(0.6, Number(marginalRateOverride)));
    return {
      mode: 'marginal_override',
      effectiveMarginalRate: rate,
      taxWithoutPackage: null,
      taxWithPackage: null,
      incomeTaxSaved: round2(preTax * rate),
    };
  }

  const gross = Math.max(0, Number(grossAnnualIncome || 0));
  const before = calculateAustralianIncomeTax(gross, { includeMedicareLevy });
  const after = calculateAustralianIncomeTax(Math.max(0, gross - preTax), { includeMedicareLevy });
  const saved = round2(before.totalTax - after.totalTax);
  const effRate = preTax > 0 ? round2((saved / preTax) * 100) / 100 : 0;

  return {
    mode: 'progressive_au',
    effectiveMarginalRate: effRate,
    taxWithoutPackage: before,
    taxWithPackage: after,
    incomeTaxSaved: saved,
  };
}

/**
 * Reconciles cumulative payroll deductions collected into the packaging pool
 * against actual financier payments, running-cost disbursements, employee
 * reimbursements, write-off settlements, and pool adjustments.
 */
export function computePoolReconciliation({ events = [], startDate = '', endDate = '' } = {}) {
  const s = normalizeIsoDate(startDate);
  const e = normalizeIsoDate(endDate);

  let payrollPreTaxIn = 0;
  let payrollPostTaxIn = 0;
  let financierPaymentsOut = 0;
  let runningCostDisbursementsOut = 0;
  let employeeReimbursementsOut = 0;
  let writeOffSettlementNet = 0;
  let poolAdjustments = 0;
  let totalGstCredits = 0;
  let eventCount = 0;

  for (const ev of events || []) {
    const d = normalizeIsoDate(ev.eventDate || ev.event_date);
    if (s && d && d < s) continue;
    if (e && d && d > e) continue;

    eventCount++;
    const type = ev.eventType || ev.event_type;
    const pre = Number(ev.preTaxAmount ?? ev.pre_tax_amount ?? 0);
    const post = Number(ev.postTaxAmount ?? ev.post_tax_amount ?? 0);
    const gst = Number(ev.gstCreditAmount ?? ev.gst_credit_amount ?? 0);
    const combined = pre + post;
    totalGstCredits += gst;

    if (type === 'payroll_deduction') {
      payrollPreTaxIn += pre;
      payrollPostTaxIn += post;
    } else if (type === 'financier_payment') {
      financierPaymentsOut += combined;
    } else if (type === 'running_cost_disbursement') {
      runningCostDisbursementsOut += combined;
    } else if (type === 'employee_reimbursement') {
      employeeReimbursementsOut += combined;
    } else if (type === 'write_off_settlement') {
      writeOffSettlementNet += combined;
    } else if (type === 'pool_adjustment') {
      poolAdjustments += combined;
    }
  }

  const totalPayrollInflows = round2(payrollPreTaxIn + payrollPostTaxIn);
  const totalOutflows = round2(
    financierPaymentsOut + runningCostDisbursementsOut + employeeReimbursementsOut
  );
  const estimatedPoolBalance = round2(
    totalPayrollInflows + poolAdjustments + writeOffSettlementNet - totalOutflows
  );

  return {
    eventCount,
    payrollPreTaxIn: round2(payrollPreTaxIn),
    payrollPostTaxIn: round2(payrollPostTaxIn),
    totalPayrollInflows,
    financierPaymentsOut: round2(financierPaymentsOut),
    runningCostDisbursementsOut: round2(runningCostDisbursementsOut),
    employeeReimbursementsOut: round2(employeeReimbursementsOut),
    writeOffSettlementNet: round2(writeOffSettlementNet),
    poolAdjustments: round2(poolAdjustments),
    totalOutflows,
    totalGstCredits: round2(totalGstCredits),
    estimatedPoolBalance,
  };
}

/**
 * Computes full counterfactual Tax & GST Savings for a selected period:
 *   Income Tax Saved = Tax(Y_gross) - Tax(Y_gross - D_pretax)
 *   GST Saved = GST_finance + GST_running_costs - GST_contribution
 *   Net Package Cash Outflow = (D_pretax - Income Tax Saved) + D_posttax + Net Residual/Settlement - Reimbursements
 *   Actual Net Benefit = Counterfactual After-Tax Vehicle Cost - Net Package Cash Outflow
 */
export function calculateLeaseTaxAndGstSavings({
  events = [],
  leases = [],
  schedules = [],
  payFrequency = 'fortnightly',
  periodStart,
  periodEnd,
  grossAnnualIncome = 110000,
  includeMedicareLevy = true,
  marginalRateOverride = null,
}) {
  const pool = computePoolReconciliation({ events, startDate: periodStart, endDate: periodEnd });
  const s = normalizeIsoDate(periodStart);
  const e = normalizeIsoDate(periodEnd);

  // If no payroll_deduction events have been logged yet in this period, estimate from active schedules
  let preTaxSacrifice = pool.payrollPreTaxIn;
  let postTaxEcm = pool.payrollPostTaxIn;
  let sourceMode = 'actual_events';

  if (pool.totalPayrollInflows === 0 && schedules.length > 0) {
    const midDate = e || new Date().toISOString().slice(0, 10);
    const activeSched = resolveActiveSchedulesForDate({
      schedules,
      leases,
      payFrequency,
      asOfDate: midDate,
    });
    preTaxSacrifice = activeSched.annualizedPreTax;
    postTaxEcm = activeSched.annualizedPostTax;
    sourceMode = 'projected_schedules';
  }

  const taxResult = calculateIncomeTaxSavings({
    grossAnnualIncome,
    preTaxSacrifice,
    includeMedicareLevy,
    marginalRateOverride,
  });

  // GST Input Tax Credit Savings:
  // Use actual logged GST credits from events; if none logged yet, estimate 1/11th of active monthly GST finance + 10% on ex-GST running costs
  let gstFinanceCredits = 0;
  let gstRunningCostCredits = 0;
  let gstContributionOffset = 0;

  for (const ev of events || []) {
    const d = normalizeIsoDate(ev.eventDate || ev.event_date);
    if (s && d && d < s) continue;
    if (e && d && d > e) continue;
    const gst = Number(ev.gstCreditAmount ?? ev.gst_credit_amount ?? 0);
    const type = ev.eventType || ev.event_type;
    if (type === 'financier_payment') gstFinanceCredits += gst;
    else if (type === 'running_cost_disbursement') gstRunningCostCredits += gst;
    else if (type === 'payroll_deduction' && gst < 0) gstContributionOffset += Math.abs(gst);
  }

  if (gstFinanceCredits === 0 && gstRunningCostCredits === 0 && sourceMode === 'projected_schedules') {
    for (const l of leases || []) {
      if (isLeaseActiveOnDate(l, e || new Date().toISOString().slice(0, 10))) {
        gstFinanceCredits += Number(l.monthlyLeaseGst ?? l.monthly_lease_gst ?? 0) * 12;
      }
    }
    // 10% GST credit on pre-tax non-finance running cost schedules, less post-tax contribution GST (1/11th of ECM)
    gstContributionOffset = postTaxEcm / 11;
  }

  const netGstSaved = round2(gstFinanceCredits + gstRunningCostCredits - gstContributionOffset);

  // Settlement shortfall (positive = extra cost paid by employee, negative = surplus refunded)
  let netSettlementCost = 0;
  for (const l of leases || []) {
    const term = normalizeIsoDate(l.terminationDate || l.termination_date || '');
    if (!term) continue;
    if (s && term < s) continue;
    if (e && term > e) continue;
    const contractPayout = Number(l.settlementContractPayout ?? l.settlement_contract_payout ?? 0);
    const insurerPayout = Number(l.settlementInsurerPayout ?? l.settlement_insurer_payout ?? 0);
    const poolRefund = Number(l.settlementPoolRefund ?? l.settlement_pool_refund ?? 0);
    if (contractPayout || insurerPayout || poolRefund) {
      netSettlementCost += contractPayout - insurerPayout - poolRefund;
    }
  }
  netSettlementCost = round2(netSettlementCost);

  const afterTaxCostOfPreTax = round2(preTaxSacrifice - taxResult.incomeTaxSaved);
  const netPackageCashOutflow = round2(
    afterTaxCostOfPreTax + postTaxEcm + netSettlementCost - pool.employeeReimbursementsOut
  );

  // Counterfactual after-tax ownership cost: paying the same gross package value + GST out of post-tax dollars
  const counterfactualAfterTaxCost = round2(
    preTaxSacrifice + postTaxEcm + Math.max(0, netGstSaved) + netSettlementCost - pool.employeeReimbursementsOut
  );
  const actualNetBenefit = round2(counterfactualAfterTaxCost - netPackageCashOutflow);
  const effectiveSavingsPct =
    counterfactualAfterTaxCost > 0
      ? round2((actualNetBenefit / counterfactualAfterTaxCost) * 100)
      : 0;

  // Reportable Fringe Benefits Amount (RFBA) advisory for EV-exempt vehicles
  const hasEvExempt = (leases || []).some(
    (l) => String(l.fbtTreatment || l.fbt_treatment) === 'ev_exempt'
  );

  return {
    periodStart: s,
    periodEnd: e,
    sourceMode,
    grossAnnualIncome: round2(grossAnnualIncome),
    preTaxSacrifice: round2(preTaxSacrifice),
    postTaxEcm: round2(postTaxEcm),
    totalPackageDeductions: round2(preTaxSacrifice + postTaxEcm),
    incomeTaxSaved: taxResult.incomeTaxSaved,
    effectiveMarginalRate: taxResult.effectiveMarginalRate,
    taxDetail: taxResult,
    gstFinanceCredits: round2(gstFinanceCredits),
    gstRunningCostCredits: round2(gstRunningCostCredits),
    gstContributionOffset: round2(gstContributionOffset),
    netGstSaved,
    netSettlementCost,
    employeeReimbursements: pool.employeeReimbursementsOut,
    netPackageCashOutflow,
    counterfactualAfterTaxCost,
    actualNetBenefit,
    effectiveSavingsPct,
    rfbaAdvisory: hasEvExempt
      ? 'Includes FBT-exempt EV: although FBT liability is $0, an EV still generates a Reportable Fringe Benefits Amount (RFBA) which affects Adjusted Taxable Income (HELP/HECS, Medicare Levy Surcharge, childcare subsidy).'
      : 'Non-EV vehicles using Employee Contribution Method (ECM) reduce FBT taxable value to $0, avoiding RFBA impact when annual ECM target is met.',
    pool,
  };
}

/**
 * Parses pasted confirmation text from salary packaging providers (SmartSalary,
 * Maxxia, RemServ, etc.) into normalized deduction schedule line items.
 */
export function parseConfirmationReportText(rawText = '') {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const parsed = [];
  const rules = [
    { re: /\b(ecm|post[- ]?tax|employee contribution)\b/i, componentType: 'lease_finance', taxType: 'post_tax' },
    { re: /\b(lease|finance|rental|novated)\b/i, componentType: 'lease_finance', taxType: 'pre_tax' },
    { re: /\b(fuel|petrol|charging|electricity)\b/i, componentType: 'fuel', taxType: 'pre_tax' },
    { re: /\b(maint|servic)\b/i, componentType: 'maintenance', taxType: 'pre_tax' },
    { re: /\b(rego|registration|ctp)\b/i, componentType: 'rego_ctp', taxType: 'pre_tax' },
    { re: /\b(tyre|tire)\b/i, componentType: 'tyres', taxType: 'pre_tax' },
    { re: /\b(insur)\b/i, componentType: 'insurance', taxType: 'pre_tax' },
    { re: /\b(roadside)\b/i, componentType: 'roadside', taxType: 'pre_tax' },
    { re: /\b(vmp|vehicle management)\b/i, componentType: 'vmp_fee', taxType: 'pre_tax' },
    { re: /\b(gst)\b/i, componentType: 'contribution_gst', taxType: 'post_tax' },
    { re: /\b(admin|management fee)\b/i, componentType: 'admin_fee', taxType: 'pre_tax' },
  ];

  for (const line of lines) {
    const amtMatch = /\$?\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})|[0-9]+(?:\.[0-9]{1,2})?)\s*$/.exec(line);
    if (!amtMatch) continue;
    const amountPerPay = round2(Number(amtMatch[1].replace(/,/g, '')));
    if (!Number.isFinite(amountPerPay) || amountPerPay <= 0) continue;

    let componentType = 'other';
    let taxType = /\bpost[- ]?tax\b/i.test(line) ? 'post_tax' : 'pre_tax';
    for (const r of rules) {
      if (r.re.test(line)) {
        componentType = r.componentType;
        taxType = /\bpost[- ]?tax\b/i.test(line) ? 'post_tax' : r.taxType;
        break;
      }
    }
    parsed.push({ componentType, taxType, amountPerPay, sourceLine: line });
  }

  return parsed;
}
