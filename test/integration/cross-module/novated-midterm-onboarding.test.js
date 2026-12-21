import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { openLeaseDatabase } from '../../../apps/leases/db.js';
import { createNovatedLease } from '../../../src/models/finance/novated-lease.js';
import {
  estimateAtoMinimumResidual,
  exGstToIncGstCents,
  incGstToExGstCents,
} from '../../../apps/leasing/ato-residual.js';

test('ATO minimum residual estimator computes exact 1-5 year percentages and linked 10% GST cents', () => {
  const expectedBps = [
    [1, 6563],
    [2, 5625],
    [3, 4688],
    [4, 3750],
    [5, 2813],
  ];
  for (const [yrs, bps] of expectedBps) {
    const endYear = 2026 + yrs;
    const est = estimateAtoMinimumResidual({
      leaseStartDate: '2026-07-01',
      leaseEndDate: `${endYear}-06-30`,
      fbtBaseCost: 50000,
    });
    assert.equal(est.termYears, yrs);
    assert.equal(est.atoMinimumResidualBps, bps);
    assert.equal(est.residualExGstCents, Math.round((5000000 * bps) / 10000));
    assert.equal(est.residualIncGstCents, exGstToIncGstCents(est.residualExGstCents));
  }
  assert.equal(exGstToIncGstCents(10000), 11000);
  assert.equal(incGstToExGstCents(11000), 10000);
});

test('Mid-term novated lease onboarding posts opening balances to Entry.Books and reverses prior journal on edit', () => {
  const booksDb = createDatabase(':memory:');
  const ledger = createLedger(booksDb);
  const leaseDb = openLeaseDatabase(':memory:');
  const svc = createNovatedLease(leaseDb, ledger);
  try {
    const resAcc = ledger.createAccount({ code: '1260', name: 'Car Residue Account', type: 'asset' }, 1);
    const poolAcc = ledger.createAccount({ code: '1310', name: 'SmartSalary Packaging Pool', type: 'asset' }, 1);

    const pkg = svc.createPackagingAccount(1, {
      employeeName: 'Chris Sherlock',
      employerName: 'Acme Pty Ltd',
      providerName: 'SmartSalary',
      payFrequency: 'fortnightly',
    });

    const est = estimateAtoMinimumResidual({
      leaseStartDate: '2024-07-01',
      leaseEndDate: '2029-06-30',
      fbtBaseCost: 60000,
    });

    const created = svc.createLease(1, pkg.id, {
      vehicleLabel: '2024 Kia EV6 Air',
      financierName: 'Macquarie Leasing',
      leaseStartDate: '2024-07-01',
      leaseEndDate: '2029-06-30',
      fbtBaseCost: 60000,
      fbtTreatment: 'ev_exempt',
      residualValueExGst: est.residualExGst,
      residualValueIncGst: est.residualIncGst,
      residualIsEstimated: true,
      atoMinimumResidualBps: est.atoMinimumResidualBps,
      residualAssetAccountId: resAcc.id,
      poolLiabilityAccountId: poolAcc.id,
      midtermAsOfDate: '2026-12-01',
      openingResidualSavings: 8500,
      openingPackagingPool: 1200,
      postOpeningBalancesToBooks: true,
      latestPayoutQuote: 42500,
      latestPayoutQuoteDate: '2026-12-01',
    });

    assert.ok(created.openingJournalEntryId, 'Opening balance journal entry should be posted to Entry.Books');
    const lease1 = created.account.leases[0];
    assert.equal(lease1.residualIsEstimated, true);
    assert.equal(lease1.atoMinimumResidualBps, 2813);
    assert.equal(lease1.latestPayoutQuote, 42500);
    assert.equal(lease1.residualAccount.balance, 8500);
    assert.equal(lease1.poolAccount.balance, 1200);

    // Editing opening balances voids the prior opening journal and posts a fresh one
    const updated = svc.updateLease(1, pkg.id, lease1.id, {
      openingResidualSavings: 9000,
      openingPackagingPool: 1500,
      postOpeningBalancesToBooks: true,
    });
    const lease2 = updated.lease;
    assert.notEqual(lease2.openingJournalEntryId, lease1.openingJournalEntryId);
    assert.equal(lease2.residualAccount.balance, 9000);
    assert.equal(lease2.poolAccount.balance, 1500);
  } finally {
    booksDb.close();
    leaseDb.close();
  }
});
