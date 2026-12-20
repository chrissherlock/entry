import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createNovatedLease } from '../../../src/models/finance/novated-lease.js';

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
