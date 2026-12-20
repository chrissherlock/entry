import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../src/models/ledger/db.js';
import { createLedger } from '../src/models/ledger/ledger.js';
import {
  calculateAustralianIncomeTax,
  calculateIncomeTaxSavings,
  calculateLeaseTaxAndGstSavings,
  computePoolReconciliation,
  parseConfirmationReportText,
  resolveActiveSchedulesForDate,
  resolvePeriodWindow,
} from '../src/models/finance/novated-lease-engine.js';
import { createNovatedLease } from '../src/models/finance/novated-lease.js';

test('Novated Lease Engine: multi-vehicle overlapping schedules and effective-date step changes', () => {
  const leases = [
    { id: 1, vehicleLabel: 'Car A', status: 'active', leaseStartDate: '2026-01-01', leaseEndDate: '2026-09-30' },
    { id: 2, vehicleLabel: 'Car B', status: 'active', leaseStartDate: '2026-07-01', leaseEndDate: '2029-06-30' },
  ];
  const schedules = [
    { id: 1, novatedLeaseId: 1, effectiveFrom: '2026-01-01', effectiveTo: null, componentType: 'lease_finance', taxType: 'pre_tax', amountPerPay: 300 },
    { id: 2, novatedLeaseId: 1, effectiveFrom: '2026-01-01', effectiveTo: null, componentType: 'lease_finance', taxType: 'post_tax', amountPerPay: 150 },
    { id: 3, novatedLeaseId: 2, effectiveFrom: '2026-07-01', effectiveTo: null, componentType: 'lease_finance', taxType: 'pre_tax', amountPerPay: 400 },
    { id: 4, novatedLeaseId: null, effectiveFrom: '2026-01-01', effectiveTo: null, componentType: 'admin_fee', taxType: 'pre_tax', amountPerPay: 12 },
  ];

  // May 2026: only Car A + admin fee
  const may = resolveActiveSchedulesForDate({ schedules, leases, payFrequency: 'fortnightly', asOfDate: '2026-05-15' });
  assert.equal(may.preTaxPerPay, 312);
  assert.equal(may.postTaxPerPay, 150);
  assert.equal(may.totalPerPay, 462);

  // Aug 2026: overlap of Car A + Car B + admin fee
  const aug = resolveActiveSchedulesForDate({ schedules, leases, payFrequency: 'fortnightly', asOfDate: '2026-08-15' });
  assert.equal(aug.preTaxPerPay, 712);
  assert.equal(aug.postTaxPerPay, 150);
  assert.equal(aug.totalPerPay, 862);

  // Nov 2026: Car A ended, only Car B + admin fee
  const nov = resolveActiveSchedulesForDate({ schedules, leases, payFrequency: 'fortnightly', asOfDate: '2026-11-15' });
  assert.equal(nov.preTaxPerPay, 412);
  assert.equal(nov.postTaxPerPay, 0);
  assert.equal(nov.totalPerPay, 412);
});

test('Novated Lease Engine: write-off termination stops forward projections immediately after terminationDate', () => {
  const leases = [
    {
      id: 1,
      vehicleLabel: 'Written-Off SUV',
      status: 'written_off',
      leaseStartDate: '2025-07-01',
      leaseEndDate: '2028-06-30',
      terminationDate: '2026-08-10',
    },
  ];
  const schedules = [
    { id: 1, novatedLeaseId: 1, effectiveFrom: '2025-07-01', effectiveTo: null, componentType: 'lease_finance', taxType: 'pre_tax', amountPerPay: 350 },
  ];

  const onTermDate = resolveActiveSchedulesForDate({ schedules, leases, asOfDate: '2026-08-10' });
  assert.equal(onTermDate.preTaxPerPay, 350);

  const dayAfter = resolveActiveSchedulesForDate({ schedules, leases, asOfDate: '2026-08-11' });
  assert.equal(dayAfter.preTaxPerPay, 0);
  assert.equal(dayAfter.totalPerPay, 0);
});

test('Novated Lease Engine: progressive Australian tax + 2% Medicare levy savings across marginal brackets', () => {
  // Within 30% + 2% Medicare bracket ($100,000 -> $90,000): exactly $3,200 saved
  const bracket30 = calculateIncomeTaxSavings({ grossAnnualIncome: 100000, preTaxSacrifice: 10000 });
  assert.equal(bracket30.incomeTaxSaved, 3200);

  // Crossing the $135,000 bracket ($145,000 -> $125,000):
  // $10,000 at 37% ($3,700) + $10,000 at 30% ($3,000) + $20,000 * 2% Medicare ($400) = $7,100
  const crossing = calculateIncomeTaxSavings({ grossAnnualIncome: 145000, preTaxSacrifice: 20000 });
  assert.equal(crossing.incomeTaxSaved, 7100);

  // High bracket ($210,000 -> $200,000): 45% + 2% = $4,700
  const high = calculateIncomeTaxSavings({ grossAnnualIncome: 210000, preTaxSacrifice: 10000 });
  assert.equal(high.incomeTaxSaved, 4700);

  // Base tax sanity check at $45,000: (45000 - 18200) * 0.16 = $4,288
  const at45k = calculateAustralianIncomeTax(45000, { includeMedicareLevy: false });
  assert.equal(at45k.baseTax, 4288);
});

test('Novated Lease Engine: GST net credits, pool reconciliation, period windows, and confirmation parser', () => {
  const fy = resolvePeriodWindow({ periodType: 'au_fy', year: 2027 });
  assert.equal(fy.startDate, '2026-07-01');
  assert.equal(fy.endDate, '2027-06-30');

  const fbt = resolvePeriodWindow({ periodType: 'fbt_year', year: 2027 });
  assert.equal(fbt.startDate, '2026-04-01');
  assert.equal(fbt.endDate, '2027-03-31');

  const events = [
    { eventDate: '2026-07-10', eventType: 'payroll_deduction', preTaxAmount: 600, postTaxAmount: 200, gstCreditAmount: -18.18 },
    { eventDate: '2026-07-15', eventType: 'financier_payment', preTaxAmount: 500, postTaxAmount: 0, gstCreditAmount: 50 },
    { eventDate: '2026-07-20', eventType: 'running_cost_disbursement', preTaxAmount: 150, postTaxAmount: 0, gstCreditAmount: 15 },
    { eventDate: '2026-07-25', eventType: 'employee_reimbursement', preTaxAmount: 50, postTaxAmount: 0, gstCreditAmount: 0 },
  ];

  const pool = computePoolReconciliation({ events, startDate: '2026-07-01', endDate: '2026-07-31' });
  assert.equal(pool.totalPayrollInflows, 800);
  assert.equal(pool.totalOutflows, 700);
  assert.equal(pool.estimatedPoolBalance, 100);

  const savings = calculateLeaseTaxAndGstSavings({
    events,
    leases: [],
    schedules: [],
    periodStart: '2026-07-01',
    periodEnd: '2026-07-31',
    grossAnnualIncome: 100000,
  });
  assert.equal(savings.netGstSaved, 46.82); // 50 + 15 - 18.18
  assert.equal(savings.incomeTaxSaved, 192); // 600 * 0.32
  assert.equal(savings.actualNetBenefit, 238.82); // 192 + 46.82

  const parsed = parseConfirmationReportText(`
    Lease Finance Payment  $340.50
    Fuel Budget            95.00
    Post-tax ECM           $185.25
    Admin Fee              12.00
  `);
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].componentType, 'lease_finance');
  assert.equal(parsed[0].taxType, 'pre_tax');
  assert.equal(parsed[2].taxType, 'post_tax');
  assert.equal(parsed[2].amountPerPay, 185.25);
});

test('Novated Lease Service: end-to-end SQLite packaging account, linked residual/pool balances, settlement, and tax report', (t) => {
  const db = createDatabase(':memory:');
  t.after(() => db.close());
  const ledger = createLedger(db);
  const nl = createNovatedLease(db, ledger);

  const residueAcc = ledger.createAccount({ code: '1260', name: 'Car Residue Account', type: 'asset' }, 1);
  const poolAcc = ledger.createAccount({ code: '1310', name: 'SmartSalary Packaging Pool', type: 'asset' }, 1);

  ledger.saveOpeningBalances(
    {
      entryDate: '2026-07-01',
      description: 'Opening',
      balances: [
        { accountId: residueAcc.id, balanceCents: 494370 }, // $4,943.70
        { accountId: poolAcc.id, balanceCents: 309073 }, // $3,090.73
      ],
    },
    1,
    null
  );

  const pkg = nl.createPackagingAccount(1, {
    employeeName: 'Joumana',
    providerName: 'SmartSalary',
    payFrequency: 'fortnightly',
  });

  const { leaseId } = nl.createLease(1, pkg.id, {
    vehicleLabel: '2025 Family SUV',
    financierName: 'Angle Auto',
    status: 'active',
    leaseStartDate: '2026-07-01',
    leaseEndDate: '2029-06-30',
    fbtBaseCost: 48000,
    fbtTreatment: 'statutory_fraction',
    monthlyLeaseNet: 720,
    monthlyLeaseGst: 72,
    residualValueIncGst: 19774.8,
    residualAssetAccountId: residueAcc.id,
    poolLiabilityAccountId: poolAcc.id,
  });

  nl.addScheduleItem(1, pkg.id, {
    novatedLeaseId: leaseId,
    effectiveFrom: '2026-07-01',
    items: [
      { componentType: 'lease_finance', taxType: 'pre_tax', amountPerPay: 350 },
      { componentType: 'fuel', taxType: 'pre_tax', amountPerPay: 90 },
      { componentType: 'lease_finance', taxType: 'post_tax', amountPerPay: 369.23 },
    ],
  });

  const hydrated = nl.getPackagingAccount(1, pkg.id, '2026-08-01');
  assert.equal(hydrated.leases[0].residualAccount.balance, 4943.7);
  assert.equal(hydrated.leases[0].residualProgressPct, 25); // 4943.70 / 19774.80 = 25%
  assert.equal(hydrated.leases[0].poolAccount.balance, 3090.73);
  assert.equal(hydrated.activeDeductions.preTaxPerPay, 440);
  assert.equal(hydrated.activeDeductions.postTaxPerPay, 369.23);

  const taxReport = nl.getTaxSavingsReport(1, pkg.id, {
    periodType: 'au_fy',
    year: 2027,
    grossAnnualIncome: 115000,
  });
  assert.equal(taxReport.report.sourceMode, 'projected_schedules');
  assert.ok(taxReport.report.incomeTaxSaved > 3000);

  // Record write-off settlement and verify forward deductions drop to $0
  const settled = nl.recordTerminationSettlement(1, pkg.id, leaseId, {
    status: 'written_off',
    terminationDate: '2026-10-15',
    insurerPayout: 44000,
    contractPayout: 43200,
    poolRefund: 1100,
    notes: 'Total loss payout',
  });
  assert.equal(settled.settlement.netShortfallOrSurplus, 1900);

  const afterWriteOff = nl.getPackagingAccount(1, pkg.id, '2026-11-01');
  assert.equal(afterWriteOff.leases[0].status, 'written_off');
  assert.equal(afterWriteOff.activeDeductions.totalPerPay, 0);

});


test('Novated Lease Vehicle Editing (#5): updateLease returns before/after diffs and PATCH records diff-based audit log', async () => {
  const { createApp } = await import('../src/app.js');
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  const app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin', duty: 'operator' }),
    });
    const opsCookie = loginRes.headers.get('set-cookie').split(';')[0];

    const accRes = await fetch(`${baseUrl}/api/v1/novated-leases/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: opsCookie },
      body: JSON.stringify({
        employeeName: 'Alex Smith',
        employerName: 'Acme Pty Ltd',
        providerName: 'Maxxia',
        payFrequency: 'fortnightly',
      }),
    });
    assert.equal(accRes.status, 201);
    const { account } = await accRes.json();

    const vehRes = await fetch(`${baseUrl}/api/v1/novated-leases/accounts/${account.id}/vehicles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: opsCookie },
      body: JSON.stringify({
        vehicleLabel: '2025 Kia EV6',
        financierName: 'Macquarie',
        leaseStartDate: '2025-07-01',
        leaseEndDate: '2028-06-30',
        fbtBaseCost: 65000,
        fbtTreatment: 'ev_exempt',
      }),
    });
    assert.equal(vehRes.status, 201);
    const { leaseId } = await vehRes.json();

    const patchRes = await fetch(`${baseUrl}/api/v1/novated-leases/accounts/${account.id}/vehicles/${leaseId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: opsCookie },
      body: JSON.stringify({
        vehicleLabel: '2025 Kia EV6 GT-Line',
        fbtBaseCost: 68500,
        leaseEndDate: '2029-06-30',
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchBody = await patchRes.json();
    assert.deepEqual(patchBody.changes.vehicleLabel, { from: '2025 Kia EV6', to: '2025 Kia EV6 GT-Line' });
    assert.deepEqual(patchBody.changes.fbtBaseCost, { from: 65000, to: 68500 });
    assert.deepEqual(patchBody.changes.leaseEndDate, { from: '2028-06-30', to: '2029-06-30' });

    // Verify Audit Trail recorded both vehicle_create and diff-based vehicle_update
    const adminLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin', duty: 'admin' }),
    });
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];
    const auditRes = await fetch(`${baseUrl}/api/v1/audit-logs?limit=20`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(auditRes.status, 200);
    const { logs } = await auditRes.json();
    const updateEntry = logs.find((l) => l.action === 'novated_lease.vehicle_update');
    assert.ok(updateEntry, 'Audit Trail must contain novated_lease.vehicle_update');
    assert.deepEqual(updateEntry.details.changes.vehicleLabel, {
      from: '2025 Kia EV6',
      to: '2025 Kia EV6 GT-Line',
    });
    assert.deepEqual(updateEntry.details.changes.fbtBaseCost, { from: 65000, to: 68500 });
    assert.ok(logs.some((l) => l.action === 'novated_lease.vehicle_create'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
