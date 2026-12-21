import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openLeasingDatabase } from '../../../../apps/leasing/db.js';
import { createStandaloneLeasingApp } from '../../../../apps/leasing/app.js';

test('Novated packaging profile aggregates two deeds, account-level schedules and one shared pool', async () => {
  const app = createStandaloneLeasingApp({
    inMemory: true,
    resolveSystemSlug: () => 'profile-test-book',
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'profile.admin', role: 'admin', activeDuty: 'admin' };
      next();
    },
  });
  const server = app.listen(0);
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (path, method = 'GET', body = undefined, scopeHeaders = {}) => fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Test-User': 'profile.admin', ...scopeHeaders },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    const profileResponse = await request('/api/v1/novated-packaging-profiles', 'POST', {
      entityId: 'default', ledgerId: 1, employeeName: 'Alex Employee',
      employerName: 'Acme', providerName: 'FleetCo', accountReference: 'ACCT-100',
      payFrequency: 'FORTNIGHTLY', preTaxAdminFeeCents: 1250,
    });
    assert.equal(profileResponse.status, 201);
    const profile = (await profileResponse.json()).profile;

    const makeContract = async (title) => {
      const response = await request('/api/v1/contracts', 'POST', { role: 'LESSEE', leaseType: 'novated', title });
      assert.equal(response.status, 201);
      return (await response.json()).contract;
    };
    const firstContract = await makeContract('Profile vehicle one');
    const secondContract = await makeContract('Profile vehicle two');
    const makeDeed = async (contract, employeeRef) => {
      const response = await request('/api/v1/contracts/' + contract.id + '/novated-deed', 'POST', {
        profileId: profile.id, employeeRef, deedStartDate: '2026-01-01', residualValueIncGstCents: 1800000,
      });
      assert.equal(response.status, 201);
      return (await response.json()).deed;
    };
    const firstDeed = await makeDeed(firstContract, 'EMP-1');
    const secondDeed = await makeDeed(secondContract, 'EMP-1');

    const deedUpdate = await request('/api/v1/novated-deeds/' + firstDeed.id, 'PATCH', {
      vehicleLabel: '2026 Kia EV6 Air',
      financierName: 'Example Finance',
      legacyContractRef: 'FIN-2026-001',
      fbtBaseCostCents: 6845000,
      fbtTreatment: 'ev_exempt',
      residualValueExGstCents: 1600000,
      residualValueIncGstCents: 1760000,
      residualIsEstimated: true,
      atoMinimumResidualBps: 2800,
      latestPayoutQuoteCents: 4125000,
      latestPayoutQuoteDate: '2026-01-15',
      midtermAsOfDate: '2026-01-01',
      openingResidualSavingsCents: 250000,
    });
    assert.equal(deedUpdate.status, 200, await deedUpdate.clone().text());
    const updatedDeed = (await deedUpdate.json()).deed;
    assert.equal(updatedDeed.vehicle_label, '2026 Kia EV6 Air');
    assert.equal(updatedDeed.financier_name, 'Example Finance');
    assert.equal(updatedDeed.fbt_base_cost_cents, 6845000);
    assert.equal(updatedDeed.fbt_treatment, 'ev_exempt');
    assert.equal(updatedDeed.residual_value_inc_gst_cents, 1760000);
    assert.equal(updatedDeed.residual_is_estimated, 1);
    assert.equal(updatedDeed.latest_payout_quote_cents, 4125000);
    assert.equal(updatedDeed.midterm_as_of_date, '2026-01-01');
    assert.equal(updatedDeed.opening_packaging_pool_cents, 0, 'shared pool opening balance must not be stored on an individual deed');

    const profileUpdate = await request('/api/v1/novated-packaging-profiles/' + profile.id, 'PATCH', {
      openingPackagingPoolCents: 125000,
      openingPoolAsOfDate: '2026-01-01',
      poolAssetAccountId: 1310,
      openingBalanceEquityAccountId: 3990,
    });
    assert.equal(profileUpdate.status, 200, await profileUpdate.clone().text());
    const updatedProfile = (await profileUpdate.json()).profile;
    assert.equal(updatedProfile.opening_packaging_pool_cents, 125000);
    assert.equal(updatedProfile.opening_pool_as_of_date, '2026-01-01');
    assert.equal(updatedProfile.pool_asset_account_id, 1310);
    assert.equal(updatedProfile.opening_balance_equity_account_id, 3990);
    assert.equal(updatedProfile.deeds.length, 2);
    assert.ok(updatedProfile.deeds.every((row) => Number(row.opening_packaging_pool_cents || 0) === 0),
      'two vehicle deeds must not duplicate the profile-wide opening pool amount');
    const invalidOpeningPool = await request('/api/v1/novated-packaging-profiles/' + profile.id, 'PATCH', {
      openingPackagingPoolCents: -1,
    });
    assert.equal(invalidOpeningPool.status, 400);
    const invalidOpeningPoolDate = await request('/api/v1/novated-packaging-profiles/' + profile.id, 'PATCH', {
      openingPoolAsOfDate: '2026-13-40',
    });
    assert.equal(invalidOpeningPoolDate.status, 400);

    const invalidDeedUpdate = await request('/api/v1/novated-deeds/' + firstDeed.id, 'PATCH', {
      residualValueIncGstCents: -1,
    });
    assert.equal(invalidDeedUpdate.status, 400);

    const accountSchedule = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/schedules', 'POST', {
      componentType: 'admin_fee', taxType: 'pre_tax', amountPerPayCents: 1250, effectiveFrom: '2026-01-01',
    });
    assert.equal(accountSchedule.status, 201, await accountSchedule.clone().text());
    const accountScheduleRow = (await accountSchedule.json()).schedule;
    assert.equal(accountScheduleRow.deed_id, null);

    const updatedAccountSchedule = await request(
      '/api/v1/novated-packaging-profiles/' + profile.id + '/schedules/' + accountScheduleRow.id,
      'PATCH',
      { amountPerPayCents: 1500 },
    );
    assert.equal(updatedAccountSchedule.status, 200, await updatedAccountSchedule.clone().text());
    const scheduleUpdate = await updatedAccountSchedule.json();
    assert.equal(scheduleUpdate.schedule.amount_per_pay_cents, 1500);
    assert.equal(scheduleUpdate.changes.amountPerPayCents.from, 1250);
    assert.equal(scheduleUpdate.changes.amountPerPayCents.to, 1500);

    for (const [deed, componentType, amount] of [
      [firstDeed, 'lease_finance', 52000],
      [secondDeed, 'insurance', 8000],
    ]) {
      const response = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/schedules', 'POST', {
        deedId: deed.id, componentType, taxType: 'pre_tax', amountPerPayCents: amount, effectiveFrom: '2026-01-01',
      });
      assert.equal(response.status, 201);
      assert.equal((await response.json()).schedule.deed_id, deed.id);
    }

    const sharedInflow = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/pool', 'POST', {
      txDate: '2026-01-14', txType: 'DEDUCTION_INFLOW', grossAmountCents: 60000,
      preTaxAmountCents: 60000, memo: 'Shared payroll deduction',
    });
    assert.equal(sharedInflow.status, 201);
    const sharedInflowBody = await sharedInflow.json();
    assert.equal(sharedInflowBody.runningPoolBalanceCents, 60000);
    assert.equal(sharedInflowBody.outboxEvent, null,
      'operational profile-pool deductions are not Books posting instructions');

    const vehiclePayment = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/pool', 'POST', {
      deedId: firstDeed.id, txDate: '2026-01-15', txType: 'FINANCE_PAYMENT',
      grossAmountCents: 48000, preTaxAmountCents: 48000, memo: 'Vehicle one finance',
    });
    assert.equal(vehiclePayment.status, 201);
    const vehiclePaymentBody = await vehiclePayment.json();
    assert.equal(vehiclePaymentBody.runningPoolBalanceCents, 12000);
    assert.equal(vehiclePaymentBody.outboxEvent, null,
      'operational profile-pool payments are not Books posting instructions');

    const profileDetail = await request('/api/v1/novated-packaging-profiles/' + profile.id);
    const detail = (await profileDetail.json()).profile;
    assert.equal(detail.deeds.length, 2);
    assert.equal(detail.schedules.length, 3);
    assert.equal(detail.transactions.length, 2);
    assert.equal(detail.schedules.filter((row) => row.deed_id === null).length, 1);

    const deletedSchedule = await request(
      '/api/v1/novated-packaging-profiles/' + profile.id + '/schedules/' + accountScheduleRow.id,
      'DELETE',
    );
    assert.equal(deletedSchedule.status, 200);
    assert.equal((await deletedSchedule.json()).deletedId, accountScheduleRow.id);

    const reverse = await request(
      '/api/v1/novated-packaging-profiles/' + profile.id + '/pool/' +
        vehiclePaymentBody.transaction.id + '/reverse',
      'POST',
      { reason: 'Correct incorrectly posted finance payment', correctionDate: '2026-01-16' },
    );
    assert.equal(reverse.status, 201);
    const reversed = await reverse.json();
    assert.equal(reversed.reversal.tx_type, 'REFUND');
    assert.equal(reversed.runningPoolBalanceCents, 60000);
    assert.equal(reversed.outboxEvent, null,
      'pool correction reversals remain operational until a separately defined posting contract exists');
    const duplicateReverse = await request(
      '/api/v1/novated-packaging-profiles/' + profile.id + '/pool/' + reversed.original.id + '/reverse',
      'POST',
      { reason: 'Attempt second reversal' },
    );
    assert.equal(duplicateReverse.status, 409);

    const taxReportResponse = await request(
      '/api/v1/novated-packaging-profiles/' + profile.id +
        '/tax-report?periodType=custom&startDate=2026-01-01&endDate=2026-01-31&grossAnnualIncome=110000',
    );
    assert.equal(taxReportResponse.status, 200);
    const taxReport = await taxReportResponse.json();
    assert.equal(taxReport.report.sourceMode, 'actual_events');
    assert.equal(taxReport.report.pool.payrollPreTaxIn, 600);
    assert.equal(taxReport.report.pool.financierPaymentsOut, 0);

    const reconcile = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/reconcile');
    const reconciliation = await reconcile.json();
    assert.equal(reconciliation.reconciled, true);
    assert.equal(reconciliation.calculatedBalanceCents, 60000);

    const approvals = await request('/api/v1/approvals?limit=100');
    const approvalLogs = (await approvals.json()).logs;
    assert.ok(approvalLogs.some((row) => row.aggregate_type === 'novated_packaging_schedule' && row.action === 'NOVATED_SCHEDULE_UPDATE'));
    assert.ok(approvalLogs.some((row) => row.aggregate_type === 'novated_packaging_schedule' && row.action === 'NOVATED_SCHEDULE_DELETE'));
    assert.ok(approvalLogs.some((row) => row.aggregate_type === 'novated_packaging_pool_transaction' && row.action === 'NOVATED_POOL_REVERSE'));
    assert.ok(approvalLogs.some((row) => row.aggregate_type === 'novated_deed' && row.action === 'NOVATED_DEED_CREATE'));
    assert.ok(approvalLogs.some((row) => row.aggregate_type === 'novated_deed' && row.action === 'NOVATED_DEED_UPDATE'));
    assert.ok(approvalLogs.some((row) => row.aggregate_type === 'novated_packaging_profile' && row.action === 'NOVATED_PROFILE_UPDATE'),
      'profile-level opening pool changes must be audit-recorded');

    const otherProfileResponse = await request('/api/v1/novated-packaging-profiles', 'POST', {
      employeeName: 'Other employee', payFrequency: 'MONTHLY',
    });
    const otherProfile = (await otherProfileResponse.json()).profile;
    const crossProfile = await request('/api/v1/novated-packaging-profiles/' + otherProfile.id + '/schedules', 'POST', {
      deedId: firstDeed.id, componentType: 'insurance', taxType: 'pre_tax',
      amountPerPayCents: 100, effectiveFrom: '2026-01-01',
    });
    assert.equal(crossProfile.status, 409);

    const otherScopeHeaders = { 'X-Entity-Id': 'other-entity', 'X-Ledger-Id': '2' };
    const scopedProfileResponse = await request('/api/v1/novated-packaging-profiles', 'POST', {
      entityId: 'other-entity', ledgerId: 2, employeeName: 'Scoped employee',
    }, otherScopeHeaders);
    assert.equal(scopedProfileResponse.status, 201);
    const scopedProfile = (await scopedProfileResponse.json()).profile;
    const hiddenFromDefaultScope = await request('/api/v1/novated-packaging-profiles/' + scopedProfile.id);
    assert.equal(hiddenFromDefaultScope.status, 404);
    const visibleInOwningScope = await request('/api/v1/novated-packaging-profiles/' + scopedProfile.id, 'GET', undefined, otherScopeHeaders);
    assert.equal(visibleInOwningScope.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});


test('Novated workbench creates a contract and deed atomically within one packaging profile', async () => {
  const app = createStandaloneLeasingApp({
    inMemory: true,
    resolveSystemSlug: () => 'profile-deed-atomic-test',
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'profile.admin', role: 'admin', activeDuty: 'admin' };
      next();
    },
  });
  const server = app.listen(0);
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (path, method = 'GET', body = undefined) => fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Test-User': 'profile.admin' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    const profileResponse = await request('/api/v1/novated-packaging-profiles', 'POST', {
      employeeName: 'Jamie Employee', employerName: 'Acme', providerName: 'FleetCo',
      payFrequency: 'FORTNIGHTLY',
    });
    assert.equal(profileResponse.status, 201);
    const profile = (await profileResponse.json()).profile;

    const created = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/deeds', 'POST', {
      vehicleLabel: '2026 Example EV', financierName: 'Example Finance',
      contractNumber: 'NOV-ATOMIC-001', deedStartDate: '2026-07-01', deedEndDate: '2029-06-30',
      fbtBaseCostCents: 6500000, monthlyLeaseNetCents: 125000,
      residualValueExGstCents: 1500000, residualValueIncGstCents: 1650000,
    });
    assert.equal(created.status, 201, await created.clone().text());
    const createdBody = await created.json();
    assert.equal(createdBody.deed.profile_id, profile.id);
    assert.equal(createdBody.deed.vehicle_label, '2026 Example EV');
    assert.equal(createdBody.contract.leaseType, 'novated');

    const before = await request('/api/v1/contracts');
    const beforeCount = (await before.json()).contracts.length;
    const rejected = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/deeds', 'POST', {
      vehicleLabel: 'Invalid date vehicle', financierName: 'Example Finance',
      contractNumber: 'NOV-ATOMIC-INVALID', deedStartDate: 'not-a-date', deedEndDate: '2029-06-30',
    });
    assert.equal(rejected.status, 400);
    const after = await request('/api/v1/contracts');
    assert.equal((await after.json()).contracts.length, beforeCount, 'failed deed creation must roll back its lease contract');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('canonical ATO residual estimate route returns exact integer-cent results', async () => {
  const app = createStandaloneLeasingApp({
    inMemory: true,
    resolveSystemSlug: () => 'ato-residual-route-test',
    requireAuth: (req, _res, next) => { req.user = { id: 1, username: 'profile.admin', role: 'admin', activeDuty: 'admin' }; next(); },
  });
  const server = app.listen(0);
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const response = await fetch(base + '/api/v1/ato-residual-estimate?leaseStartDate=2026-07-01&leaseEndDate=2029-06-30&fbtBaseCostCents=6500000');
    assert.equal(response.status, 200);
    const estimate = await response.json();
    assert.equal(estimate.termYears, 3);
    assert.equal(estimate.atoMinimumResidualBps, 4688);
    assert.equal(estimate.residualExGstCents, 3047200);
    assert.equal(estimate.residualIncGstCents, 3351920);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Novated deed update preserves mid-term, payout and settlement data before audited reversion', async () => {
  const app = createStandaloneLeasingApp({
    inMemory: true,
    resolveSystemSlug: () => 'deed-lifecycle-test',
    requireAuth: (req, _res, next) => { req.user = { id: 1, username: 'profile.admin', role: 'admin', activeDuty: 'admin' }; next(); },
  });
  const server = app.listen(0);
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (path, method = 'GET', body = undefined) => fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json', 'X-Test-User': 'profile.admin' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    const profileRes = await request('/api/v1/novated-packaging-profiles', 'POST', {
      employeeName: 'Alex Employee', employerName: 'Example Ltd', providerName: 'Fleet Provider',
    });
    const profile = (await profileRes.json()).profile;
    const deedRes = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/deeds', 'POST', {
      vehicleLabel: 'Lifecycle EV', financierName: 'Example Finance', contractNumber: 'NOV-LIFECYCLE-01',
      deedStartDate: '2026-07-01', deedEndDate: '2029-06-30', fbtBaseCostCents: 6500000,
      residualValueExGstCents: 3047200, residualValueIncGstCents: 3351920,
      monthlyLeaseNetCents: 185000,
    });
    assert.equal(deedRes.status, 201, await deedRes.clone().text());
    const deed = (await deedRes.json()).deed;
    const update = await request('/api/v1/novated-deeds/' + deed.id, 'PATCH', {
      latestPayoutQuoteCents: 2450000, latestPayoutQuoteDate: '2027-02-01',
      monthlyLeaseNetCents: 192500,
      midtermAsOfDate: '2027-01-31', openingResidualSavingsCents: 175000,
      atoMinimumResidualBps: 4688,
      residualIsEstimated: false, atoMinimumResidualExGstCents: 3047200,
      atoMinimumResidualIncGstCents: 3351920, settlementNotes: 'Quote and onboarding evidence recorded',
      settlementContractPayoutCents: 2400000, settlementInsurerPayoutCents: 0, settlementPoolRefundCents: 25000,
    });
    assert.equal(update.status, 200, await update.clone().text());
    const updated = (await update.json()).deed;
    assert.equal(updated.latest_payout_quote_cents, 2450000);
    assert.equal(updated.monthly_lease_net_cents, 192500);
    const contractAfterUpdate = (await (await request('/api/v1/contracts/' + deed.contract_id)).json()).contract;
    assert.equal(contractAfterUpdate.periodicPaymentCents, 192500,
      'Novated deed monthly lease amount and canonical lease contract payment must stay in sync');
    assert.equal(contractAfterUpdate.title, 'Lifecycle EV');
    assert.equal(contractAfterUpdate.counterpartyName, 'Example Finance');
    assert.equal(contractAfterUpdate.maturityDate, '2029-06-30');
    assert.equal(updated.midterm_as_of_date, '2027-01-31');
    assert.equal(updated.opening_packaging_pool_cents, 0, 'opening packaging pool is no longer deed-owned');
    const poolUpdate = await request('/api/v1/novated-packaging-profiles/' + profile.id, 'PATCH', {
      openingPackagingPoolCents: 225000, openingPoolAsOfDate: '2027-01-31',
      poolAssetAccountId: 1310, openingBalanceEquityAccountId: 3990,
    });
    assert.equal(poolUpdate.status, 200, await poolUpdate.clone().text());
    const updatedProfile = (await poolUpdate.json()).profile;
    assert.equal(updatedProfile.opening_packaging_pool_cents, 225000);
    assert.equal(updatedProfile.opening_pool_as_of_date, '2027-01-31');
    assert.equal(updated.ato_minimum_residual_bps, 4688);
    assert.equal(updated.ato_minimum_residual_ex_gst_cents, 3047200);
    assert.equal(updated.ato_minimum_residual_inc_gst_cents, 3351920);
    assert.equal(updated.residual_value_ex_gst_cents, 3047200, 'ATO estimate must not overwrite the contractual residual');
    assert.equal(updated.residual_is_estimated, 0);
    const reversionScheduleRes = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/schedules', 'POST', {
      deedId: deed.id, componentType: 'lease_finance', taxType: 'pre_tax',
      amountPerPayCents: 52000, effectiveFrom: '2026-07-01',
    });
    assert.equal(reversionScheduleRes.status, 201);
    const reversionSchedule = (await reversionScheduleRes.json()).schedule;
    const reversionAccountScheduleRes = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/schedules', 'POST', {
      deedId: null, componentType: 'admin_fee', taxType: 'pre_tax',
      amountPerPayCents: 1500, effectiveFrom: '2026-07-01',
    });
    assert.equal(reversionAccountScheduleRes.status, 201);
    const reversionAccountSchedule = (await reversionAccountScheduleRes.json()).schedule;
    const futureReversionScheduleRes = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/schedules', 'POST', {
      deedId: deed.id, componentType: 'insurance', taxType: 'pre_tax',
      amountPerPayCents: 900, effectiveFrom: '2028-01-01',
    });
    assert.equal(futureReversionScheduleRes.status, 201);
    const futureReversionSchedule = (await futureReversionScheduleRes.json()).schedule;
    const contractBeforeReversion = (await (await request('/api/v1/contracts/' + deed.contract_id)).json()).contract;
    const reverted = await request('/api/v1/novated-deeds/' + deed.id + '/revert', 'POST', {
      reversionDate: '2027-03-01', reason: 'Employee employment ended',
    });
    assert.equal(reverted.status, 200, await reverted.clone().text());
    const result = await reverted.json();
    assert.equal(result.deed.status, 'REVERTED');
    assert.equal(result.deed.reversion_date, '2027-03-01');
    assert.equal(result.contract.role, contractBeforeReversion.role,
      'reversion must not infer or assign a successor accounting lessee role');
    assert.equal(result.outboxEvent, null,
      'reversion must not emit an uncontracted financial Books event');
    assert.equal(result.booksPostingDeferred, true);
    const reversionSchedules = (await (await request('/api/v1/novated-packaging-profiles/' + profile.id + '/schedules')).json()).schedules;
    assert.equal(reversionSchedules.find((row) => row.id === reversionSchedule.id).effective_to, '2027-03-01');
    assert.equal(reversionSchedules.find((row) => row.id === reversionAccountSchedule.id).effective_to, null,
      'profile-level schedules must survive deed reversion');
    assert.equal(reversionSchedules.some((row) => row.id === futureReversionSchedule.id), false,
      'future deed schedules must be cancelled on reversion');
    const reversionApprovals = (await (await request('/api/v1/approvals?limit=100')).json()).logs;
    assert.ok(reversionApprovals.some((row) =>
      row.aggregate_type === 'novated_deed' && row.aggregate_id === String(deed.id) &&
      row.action === 'DEED_REVERT' && JSON.parse(row.reason).booksPosting === 'DEFERRED_PENDING_EVENT_CONTRACT'
    ), 'reversion audit must state that Books posting is deferred pending a defined event contract');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Novated packaging profile updates persist all account fields and record an auditable before/after diff', async () => {
  const app = createStandaloneLeasingApp({
    inMemory: true,
    resolveSystemSlug: () => 'profile-update-audit-test',
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'profile.admin', role: 'admin', activeDuty: 'admin' };
      next();
    },
  });
  const server = app.listen(0);
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (path, method = 'GET', body = undefined) => fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json', 'X-Test-User': 'profile.admin' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    const created = await request('/api/v1/novated-packaging-profiles', 'POST', {
      employeeName: 'Taylor Employee', employerName: 'Example Employer',
      providerName: 'Example Provider', accountReference: 'PKG-100',
      payFrequency: 'FORTNIGHTLY', preTaxAdminFeeCents: 1500, notes: 'Initial profile',
    });
    assert.equal(created.status, 201);
    const profile = (await created.json()).profile;
    const updatedResponse = await request('/api/v1/novated-packaging-profiles/' + profile.id, 'PATCH', {
      employeeName: 'Taylor Employee Updated', employerName: 'Example Employer Pty Ltd',
      providerName: 'Provider Two', accountReference: 'PKG-200',
      payFrequency: 'MONTHLY', preTaxAdminFeeCents: 2250, notes: 'Updated account terms',
    });
    assert.equal(updatedResponse.status, 200, await updatedResponse.clone().text());
    const updated = (await updatedResponse.json()).profile;
    assert.equal(updated.employee_name, 'Taylor Employee Updated');
    assert.equal(updated.employer_name, 'Example Employer Pty Ltd');
    assert.equal(updated.provider_name, 'Provider Two');
    assert.equal(updated.account_reference, 'PKG-200');
    assert.equal(updated.pay_frequency, 'MONTHLY');
    assert.equal(updated.pre_tax_admin_fee_cents, 2250);
    assert.equal(updated.notes, 'Updated account terms');

    const approvals = await request('/api/v1/approvals?limit=100');
    const logs = (await approvals.json()).logs;
    const entry = logs.find((row) =>
      row.aggregate_type === 'novated_packaging_profile' &&
      row.aggregate_id === String(profile.id) &&
      row.action === 'NOVATED_PROFILE_UPDATE'
    );
    assert.ok(entry, 'profile update must be audit-recorded');
    const details = JSON.parse(entry.reason);
    assert.deepEqual(details.changes.employeeName, {
      from: 'Taylor Employee', to: 'Taylor Employee Updated',
    });
    assert.deepEqual(details.changes.preTaxAdminFeeCents, { from: 1500, to: 2250 });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});


test('Novated deed settlement preserves external facts without synthesizing a pool movement and replays idempotently', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-novated-settlement-replay-'));
  const dbPath = path.join(tempDir, 'leasing.db');
  const app = createStandaloneLeasingApp({
    dbPath,
    resolveSystemSlug: () => 'deed-settlement-test',
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'profile.admin', role: 'admin', activeDuty: 'admin' };
      next();
    },
  });
  const server = app.listen(0);
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (url, method = 'GET', body = undefined) => fetch(base + url, {
    method, headers: { 'Content-Type': 'application/json', 'X-Test-User': 'profile.admin' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    const profileRes = await request('/api/v1/novated-packaging-profiles', 'POST', {
      employeeName: 'Settlement employee', employerName: 'Acme', providerName: 'FleetCo',
    });
    assert.equal(profileRes.status, 201);
    const profile = (await profileRes.json()).profile;
    const deedRes = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/deeds', 'POST', {
      vehicleLabel: 'Settlement vehicle', financierName: 'Fleet Finance',
      contractNumber: 'NOV-SETTLE-001', deedStartDate: '2026-01-01',
      deedEndDate: '2030-12-31', fbtBaseCostCents: 5000000,
      residualValueIncGstCents: 1800000,
    });
    assert.equal(deedRes.status, 201, await deedRes.clone().text());
    const deed = (await deedRes.json()).deed;
    const assetRes = await request('/api/v1/contracts/' + deed.contract_id + '/assets', 'POST', {
      description: 'Settlement vehicle', unitCostCents: 5000000, quantity: 1,
    });
    assert.equal(assetRes.status, 201, await assetRes.clone().text());
    const scheduleRes = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/schedules', 'POST', {
      deedId: deed.id, componentType: 'lease_finance', taxType: 'pre_tax',
      amountPerPayCents: 52000, effectiveFrom: '2026-01-01',
    });
    assert.equal(scheduleRes.status, 201, await scheduleRes.clone().text());
    const activeSchedule = (await scheduleRes.json()).schedule;
    const accountScheduleRes = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/schedules', 'POST', {
      deedId: null, componentType: 'admin_fee', taxType: 'pre_tax',
      amountPerPayCents: 1500, effectiveFrom: '2026-01-01',
    });
    assert.equal(accountScheduleRes.status, 201, await accountScheduleRes.clone().text());
    const accountSchedule = (await accountScheduleRes.json()).schedule;
    const futureScheduleRes = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/schedules', 'POST', {
      deedId: deed.id, componentType: 'insurance', taxType: 'pre_tax',
      amountPerPayCents: 900, effectiveFrom: '2028-01-01',
    });
    assert.equal(futureScheduleRes.status, 201, await futureScheduleRes.clone().text());
    const futureSchedule = (await futureScheduleRes.json()).schedule;

    const priorPoolMovementRes = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/pool', 'POST', {
      txType: 'DEDUCTION_INFLOW', txDate: '2027-06-01',
      grossAmountCents: 100000, gstAmountCents: 0, netAmountCents: 100000,
      preTaxAmountCents: 100000, postTaxAmountCents: 0,
      memo: 'Separately evidenced payroll deduction',
      externalRef: 'PAYROLL-SETTLEMENT-TEST-001',
    });
    assert.equal(priorPoolMovementRes.status, 201, await priorPoolMovementRes.clone().text());
    const priorPoolMovement = (await priorPoolMovementRes.json()).transaction;

    const settlement = {
      status: 'closed',
      terminationDate: '2027-06-30',
      insurerPayoutCents: 0,
      contractPayoutCents: 2400000,
      poolRefundCents: 250000,
      notes: 'Contract payout less pool refund',
      idempotencyKey: 'settlement-NOV-SETTLE-001-v1',
    };
    const settledRes = await request('/api/v1/novated-deeds/' + deed.id + '/settle', 'POST', settlement);
    assert.equal(settledRes.status, 201, await settledRes.clone().text());
    const settled = await settledRes.json();
    assert.equal(settled.deed.status, 'TERMINATED');
    assert.equal(settled.deed.termination_date, '2027-06-30');
    assert.equal(settled.deed.settlement_status, 'closed');
    assert.equal(settled.deed.settlement_contract_payout_cents, 2400000);
    assert.equal(settled.deed.settlement_pool_refund_cents, 250000);
    assert.equal(settled.transaction, null,
      'external settlement arithmetic must not be represented as a profile-pool cash movement');
    assert.equal(settled.outboxEvent, null,
      'no Books event may be emitted for a reconciliation-only settlement net');
    assert.equal(settled.deed.settlement_pool_transaction_id, null);
    assert.equal(settled.deed.settlement_outbox_event_id, null);
    assert.equal(settled.settlementReconciliationDifferenceCents, -2150000,
      'the calculated difference remains available as a reconciliation figure');
    assert.equal(settled.runningPoolBalanceCents, 100000);
    assert.equal(settled.currentPoolBalanceCents, 100000,
      'settlement facts must not alter the profile pool balance');
    assert.equal(settled.contract.status, 'expired', 'normal closure must expire the canonical lease contract');
    assert.equal(settled.assets.length, 1);
    assert.equal(settled.assets[0].status, 'disposed', 'normal closure must dispose the linked vehicle asset');
    const schedules = await (await request('/api/v1/novated-packaging-profiles/' + profile.id + '/schedules')).json();
    const closedSchedule = schedules.schedules.find((row) => row.id === activeSchedule.id);
    const preservedAccountSchedule = schedules.schedules.find((row) => row.id === accountSchedule.id);
    assert.equal(closedSchedule.effective_to, '2027-06-30');
    assert.equal(preservedAccountSchedule.effective_to, null, 'account-level schedules must remain unchanged');
    assert.equal(schedules.schedules.some((row) => row.id === futureSchedule.id), false,
      'future-effective deed schedules must be cancelled, not assigned an inverted effective interval');
    const approvalsAfterSettlement = await (await request('/api/v1/approvals?limit=100')).json();
    assert.ok(approvalsAfterSettlement.logs.some((row) =>
      row.aggregate_type === 'novated_packaging_schedule' &&
      row.aggregate_id === String(futureSchedule.id) &&
      row.action === 'NOVATED_SCHEDULE_DELETE'
    ), 'future schedule cancellation must have durable audit evidence');

    const replayRes = await request('/api/v1/novated-deeds/' + deed.id + '/settle', 'POST', settlement);
    assert.equal(replayRes.status, 201, await replayRes.clone().text());
    const replay = await replayRes.json();
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.transaction, null,
      'replay must return no synthetic pool transaction');
    assert.equal(replay.outboxEvent, null,
      'replay must not invent a Books event for a reconciliation-only settlement');
    assert.equal(replay.deed.settlement_outbox_event_id, null);
    assert.equal(replay.contract.id, settled.contract.id);
    assert.equal(replay.contract.status, settled.contract.status);
    assert.deepEqual(replay.assets, settled.assets);
    assert.equal(replay.runningPoolBalanceCents, settled.runningPoolBalanceCents);
    assert.equal(replay.currentPoolBalanceCents, settled.currentPoolBalanceCents);
    assert.equal(replay.settlementReconciliationDifferenceCents, settled.settlementReconciliationDifferenceCents);
    const profileAfterReplay = await (await request('/api/v1/novated-packaging-profiles/' + profile.id)).json();
    assert.equal(profileAfterReplay.profile.transactions.length, 1,
      'replaying settlement must not create a second profile-pool transaction');
    assert.equal(profileAfterReplay.profile.transactions[0].id, priorPoolMovement.id,
      'the existing independently recorded pool movement must remain unchanged');
    const projectedDeed = profileAfterReplay.profile.deeds.find((row) => Number(row.id) === Number(deed.id));
    assert.equal(projectedDeed.settlement_outbox_status, null);
    assert.equal(projectedDeed.settlement_ledger_event_id, null);
    assert.equal(projectedDeed.settlement_journal_entry_id, null);
    assert.equal(projectedDeed.settlement_outbox_event_id, null);

    const conflictingReplay = await request('/api/v1/novated-deeds/' + deed.id + '/settle', 'POST', {
      ...settlement, contractPayoutCents: 2300000,
    });
    assert.equal(conflictingReplay.status, 409);
    const revertAfterSettlement = await request('/api/v1/novated-deeds/' + deed.id + '/revert', 'POST', {
      reversionDate: '2027-07-01', reason: 'Already settled',
    });
    assert.equal(revertAfterSettlement.status, 409);

    const writeOffDeedRes = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/deeds', 'POST', {
      vehicleLabel: 'Written-off vehicle', financierName: 'Fleet Finance',
      contractNumber: 'NOV-WRITEOFF-001', deedStartDate: '2026-01-01',
      deedEndDate: '2030-12-31', fbtBaseCostCents: 4200000,
    });
    assert.equal(writeOffDeedRes.status, 201, await writeOffDeedRes.clone().text());
    const writeOffDeed = (await writeOffDeedRes.json()).deed;
    const writeOffAssetRes = await request('/api/v1/contracts/' + writeOffDeed.contract_id + '/assets', 'POST', {
      description: 'Written-off vehicle', unitCostCents: 4200000, quantity: 1,
    });
    assert.equal(writeOffAssetRes.status, 201, await writeOffAssetRes.clone().text());
    const writeOffRes = await request('/api/v1/novated-deeds/' + writeOffDeed.id + '/settle', 'POST', {
      status: 'written_off', terminationDate: '2027-02-15',
      insurerPayoutCents: 0, contractPayoutCents: 0, poolRefundCents: 0,
      idempotencyKey: 'settlement-NOV-WRITEOFF-001-v1',
    });
    assert.equal(writeOffRes.status, 201, await writeOffRes.clone().text());
    const writtenOff = await writeOffRes.json();
    assert.equal(writtenOff.deed.status, 'TERMINATED');
    assert.equal(writtenOff.deed.settlement_status, 'written_off');
    assert.equal(writtenOff.contract.status, 'casualty_settled',
      'write-off must mark the canonical lease contract casualty-settled');
    assert.equal(writtenOff.assets.length, 1);
    assert.equal(writtenOff.assets[0].status, 'casualty',
      'write-off must mark the linked vehicle asset as casualty');
    assert.equal(writtenOff.transaction, null, 'zero net settlement must not create a pool transaction');
    assert.equal(writtenOff.outboxEvent, null, 'zero net settlement must not emit a Books event');

    const refreshedProfile = await (await request('/api/v1/novated-packaging-profiles/' + profile.id)).json();
    const projectedClosedDeed = refreshedProfile.profile.deeds.find((row) => Number(row.id) === Number(deed.id));
    assert.equal(projectedClosedDeed.settlement_outbox_event_id, null);
    assert.equal(projectedClosedDeed.settlement_outbox_status, null);
    assert.equal(projectedClosedDeed.settlement_ledger_event_id, null);
    assert.equal(projectedClosedDeed.settlement_journal_entry_id, null);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    app.closeAll?.();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});


test('unresolved legacy Novated lifecycle blocks edit, settlement and reversion until audited active reconciliation', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-novated-lifecycle-review-'));
  const dbPath = path.join(tempDir, 'leasing.db');
  const app = createStandaloneLeasingApp({
    dbPath,
    resolveSystemSlug: () => 'lifecycle-review-test',
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'profile.admin', role: 'admin', activeDuty: 'admin' };
      next();
    },
  });
  const server = app.listen(0);
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (url, method = 'GET', body = undefined) => fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Test-User': 'profile.admin' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    const profileResponse = await request('/api/v1/novated-packaging-profiles', 'POST', {
      employeeName: 'Legacy employee', employerName: 'Acme', providerName: 'FleetCo',
    });
    const profile = (await profileResponse.json()).profile;
    const deedResponse = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/deeds', 'POST', {
      vehicleLabel: 'Legacy quoted vehicle', financierName: 'Fleet Finance',
      contractNumber: 'NOV-LEGACY-QUOTE', deedStartDate: '2026-01-01', deedEndDate: '2030-12-31',
      fbtBaseCostCents: 5000000,
    });
    assert.equal(deedResponse.status, 201, await deedResponse.clone().text());
    const deed = (await deedResponse.json()).deed;

    const db = openLeasingDatabase(dbPath);
    try {
      db.prepare(
        "UPDATE novated_deeds SET legacy_lifecycle_status = 'quoted', lifecycle_reconciliation_status = 'REVIEW_REQUIRED' WHERE id = ?"
      ).run(deed.id);
      db.prepare("UPDATE lease_contracts SET status = 'draft' WHERE id = ?").run(deed.contract_id);
      db.prepare(
        "INSERT INTO lease_assets (contract_id, description, unit_cost_cents, quantity, status) VALUES (?, 'Legacy quoted vehicle', 5000000, 1, 'disposed')"
      ).run(deed.contract_id);
    } finally {
      db.close();
    }

    const edit = await request('/api/v1/novated-deeds/' + deed.id, 'PATCH', { vehicleLabel: 'Premature edit' });
    assert.equal(edit.status, 409);
    const settle = await request('/api/v1/novated-deeds/' + deed.id + '/settle', 'POST', {
      status: 'closed', terminationDate: '2027-01-01', idempotencyKey: 'must-not-settle',
    });
    assert.equal(settle.status, 409);
    const revert = await request('/api/v1/novated-deeds/' + deed.id + '/revert', 'POST', {
      reversionDate: '2027-01-01', reason: 'must not revert',
    });
    assert.equal(revert.status, 409);

    const unresolved = await request('/api/v1/novated-deeds/' + deed.id + '/reconcile-lifecycle', 'POST', {
      resolution: 'confirm_active', reason: 'Reviewed the legacy quote and confirmed the deed was accepted and active.',
    });
    assert.equal(unresolved.status, 200, await unresolved.clone().text());
    const reconciled = await unresolved.json();
    assert.equal(reconciled.deed.lifecycle_reconciliation_status, 'RECONCILED');
    assert.equal(reconciled.deed.legacy_lifecycle_status, 'quoted');
    assert.equal(reconciled.contract.status, 'active');
    assert.ok(reconciled.deed.lifecycle_reconciled_at);
    const reconciledDb = openLeasingDatabase(dbPath);
    try {
      const asset = reconciledDb.prepare('SELECT status FROM lease_assets WHERE contract_id = ?').get(deed.contract_id);
      assert.equal(asset.status, 'active', 'confirming the deed active must also reactivate its vehicle asset');
    } finally {
      reconciledDb.close();
    }

    const terminalResponse = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/deeds', 'POST', {
      vehicleLabel: 'Legacy closed vehicle', financierName: 'Fleet Finance',
      contractNumber: 'NOV-LEGACY-CLOSED', deedStartDate: '2026-01-01', deedEndDate: '2030-12-31',
      fbtBaseCostCents: 5000000,
    });
    assert.equal(terminalResponse.status, 201);
    const terminalDeed = (await terminalResponse.json()).deed;
    const terminalDb = openLeasingDatabase(dbPath);
    try {
      terminalDb.prepare(
        "UPDATE novated_deeds SET legacy_lifecycle_status = 'closed', lifecycle_reconciliation_status = 'REVIEW_REQUIRED' WHERE id = ?"
      ).run(terminalDeed.id);
      terminalDb.prepare("UPDATE lease_contracts SET status = 'expired' WHERE id = ?").run(terminalDeed.contract_id);
    } finally {
      terminalDb.close();
    }
    const unsafeTerminalResolution = await request('/api/v1/novated-deeds/' + terminalDeed.id + '/reconcile-lifecycle', 'POST', {
      resolution: 'confirm_active', reason: 'This closed deed must not be revived without settlement evidence.',
    });
    assert.equal(unsafeTerminalResolution.status, 409,
      'closed legacy deeds must not be reconciled as active without settlement-evidence review');

    const approvals = await (await request('/api/v1/approvals?limit=100')).json();
    assert.ok(approvals.logs.some((row) =>
      row.aggregate_type === 'novated_deed' &&
      row.aggregate_id === String(deed.id) &&
      row.action === 'NOVATED_DEED_LIFECYCLE_RECONCILE'
    ), 'lifecycle reconciliation must have durable approval evidence');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    app.closeAll?.();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});


test('employee vehicle agreement keeps legal wrapper separate from independently approved accounting assessment', async () => {
  const app = createStandaloneLeasingApp({
    inMemory: true,
    resolveSystemSlug: () => 'employee-vehicle-assessment-test',
    requireAuth: (req, _res, next) => {
      const approver = req.headers['x-test-user'] === 'independent-approver';
      req.user = {
        id: approver ? 2 : 1,
        username: approver ? 'independent.approver' : 'agreement.assessor',
        role: 'admin',
        activeDuty: 'admin',
      };
      next();
    },
  });
  const server = app.listen(0);
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (url, method = 'GET', body, actor = 'assessor') => fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Test-User': actor },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    const profileResponse = await request('/api/v1/novated-packaging-profiles', 'POST', {
      entityId: 'default', ledgerId: 1, employeeName: 'Assessment Employee',
      employerName: 'Example Employer', providerName: 'Example Packager',
    });
    assert.equal(profileResponse.status, 201);
    const profile = (await profileResponse.json()).profile;
    const contractResponse = await request('/api/v1/contracts', 'POST', {
      role: 'LESSEE', leaseType: 'novated', title: 'Employee vehicle agreement',
    });
    assert.equal(contractResponse.status, 201);
    const contract = (await contractResponse.json()).contract;
    const deedResponse = await request('/api/v1/contracts/' + contract.id + '/novated-deed', 'POST', {
      profileId: profile.id, deedStartDate: '2026-01-01', legalWrapperType: 'NOVATED_DEED',
    });
    assert.equal(deedResponse.status, 201, await deedResponse.clone().text());
    const deed = (await deedResponse.json()).deed;

    const unassessedClassification = await request('/api/v1/contracts/' + contract.id + '/classify', 'POST', {
      termMonths: 48,
      periodicPaymentCents: 75000,
      startDate: '2026-01-01',
    });
    assert.equal(unassessedClassification.status, 409);

    const agreementResponse = await request('/api/v1/novated-deeds/' + deed.id + '/employee-vehicle-agreement');
    assert.equal(agreementResponse.status, 200);
    const agreement = (await agreementResponse.json()).agreement;
    assert.equal(agreement.legal_wrapper_type, 'NOVATED_DEED');
    assert.equal(agreement.assessments.length, 0, 'new agreements begin unassessed');

    const assessmentResponse = await request('/api/v1/employee-vehicle-agreements/' + agreement.agreement_id + '/accounting-assessments', 'POST', {
      classification: 'CONDUIT_PAYROLL_ONLY',
      framework: 'AASB 16',
      jurisdiction: 'AU',
      directsUseParty: 'employee',
      economicBenefitsParty: 'employee',
      residualRiskBearer: 'employee',
      terminationRiskBearer: 'employee',
      exitObligations: 'Employer has no continuing vehicle obligation after payroll cessation.',
      rationale: 'The documented facts support a payroll conduit assessment, subject to independent approval.',
      evidence: { deed: 'DEED-1', controlAssessment: 'ASSESSMENT-1', terminationClause: 'CLAUSE-9' },
      effectiveFrom: '2026-01-01',
    });
    assert.equal(assessmentResponse.status, 201, await assessmentResponse.clone().text());
    const assessment = (await assessmentResponse.json()).assessment;
    assert.equal(assessment.classification, 'CONDUIT_PAYROLL_ONLY');
    assert.equal(assessment.version, 1);

    const selfApproval = await request('/api/v1/employee-vehicle-accounting-assessments/' + assessment.id + '/decision', 'POST', {
      decision: 'APPROVED', rationale: 'Self approval must fail.',
    });
    assert.equal(selfApproval.status, 403);

    const approved = await request('/api/v1/employee-vehicle-accounting-assessments/' + assessment.id + '/decision', 'POST', {
      decision: 'APPROVED', rationale: 'Independent review of the agreement and supporting evidence.',
    }, 'independent-approver');
    assert.equal(approved.status, 201, await approved.clone().text());
    const approvedAssessment = (await approved.json()).assessment;
    assert.equal(approvedAssessment.decision, 'APPROVED');
    assert.equal(approvedAssessment.approver_user_id, 'independent.approver');

    const conduitLeaseClassification = await request('/api/v1/contracts/' + contract.id + '/classify', 'POST', {
      termMonths: 48,
      periodicPaymentCents: 75000,
      startDate: '2026-01-01',
    });
    assert.equal(conduitLeaseClassification.status, 409);
    assert.match((await conduitLeaseClassification.json()).error.message, /CONDUIT_PAYROLL_ONLY/);

    const duplicateDecision = await request('/api/v1/employee-vehicle-accounting-assessments/' + assessment.id + '/decision', 'POST', {
      decision: 'REJECTED', rationale: 'A second decision cannot overwrite the first.',
    }, 'independent-approver');
    assert.equal(duplicateDecision.status, 409);

    const reassessment = await request('/api/v1/employee-vehicle-agreements/' + agreement.agreement_id + '/accounting-assessments', 'POST', {
      classification: 'EMPLOYER_LESSEE',
      framework: 'AASB 16',
      jurisdiction: 'AU',
      directsUseParty: 'employer',
      economicBenefitsParty: 'employer',
      residualRiskBearer: 'employer',
      terminationRiskBearer: 'employer',
      exitObligations: 'Employer retains the vehicle and contractual obligations.',
      rationale: 'A changed classification requires a successor agreement, not an in-place assessment mutation.',
      evidence: { variation: 'VARIATION-1' },
      assessorUserId: 'agreement.assessor',
      effectiveFrom: '2026-07-01',
    });
    assert.equal(reassessment.status, 409);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});


test('employee vehicle successor transition preserves both agreements and requires independent approved successor assessment', async () => {
  const app = createStandaloneLeasingApp({
    inMemory: true,
    resolveSystemSlug: () => 'employee-vehicle-succession-test',
    requireAuth: (req, _res, next) => {
      const approver = req.headers['x-test-user'] === 'independent-approver';
      req.user = {
        id: approver ? 2 : 1,
        username: approver ? 'independent.approver' : 'agreement.assessor',
        role: 'admin',
        activeDuty: 'admin',
      };
      next();
    },
  });
  const server = app.listen(0);
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (url, method = 'GET', body, actor = 'assessor') => fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Test-User': actor },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const assess = async (agreementId, classification) => {
    const response = await request('/api/v1/employee-vehicle-agreements/' + agreementId + '/accounting-assessments', 'POST', {
      classification,
      framework: 'AASB 16',
      jurisdiction: 'AU',
      directsUseParty: classification === 'CONDUIT_PAYROLL_ONLY' ? 'employee' : 'employer',
      economicBenefitsParty: classification === 'CONDUIT_PAYROLL_ONLY' ? 'employee' : 'employer',
      residualRiskBearer: classification === 'CONDUIT_PAYROLL_ONLY' ? 'employee' : 'employer',
      terminationRiskBearer: classification === 'CONDUIT_PAYROLL_ONLY' ? 'employee' : 'employer',
      exitObligations: 'The documented successor agreement allocates all exit obligations to the assessed party.',
      rationale: 'The assessment is based on the signed agreement and documented control and risk evidence.',
      evidence: { signedAgreement: 'AGREEMENT-EVIDENCE', controlAnalysis: 'CONTROL-EVIDENCE' },
      effectiveFrom: '2026-01-01',
    });
    assert.equal(response.status, 201, await response.clone().text());
    return (await response.json()).assessment;
  };
  const approveAssessment = async (assessment) => {
    const response = await request('/api/v1/employee-vehicle-accounting-assessments/' + assessment.id + '/decision', 'POST', {
      decision: 'APPROVED',
      rationale: 'Independent review of the source agreement and assessment evidence.',
    }, 'independent-approver');
    assert.equal(response.status, 201, await response.clone().text());
    return (await response.json()).assessment;
  };
  try {
    const profileResponse = await request('/api/v1/novated-packaging-profiles', 'POST', {
      entityId: 'default', ledgerId: 1, employeeName: 'Successor Employee',
      employerName: 'Example Employer', providerName: 'Example Packager',
    });
    assert.equal(profileResponse.status, 201);
    const profile = (await profileResponse.json()).profile;
    const createDeed = async (title, reference, startDate = '2026-01-01') => {
      const contractResponse = await request('/api/v1/contracts', 'POST', {
        role: 'LESSEE', leaseType: 'novated', title,
      });
      assert.equal(contractResponse.status, 201);
      const contract = (await contractResponse.json()).contract;
      const deedResponse = await request('/api/v1/contracts/' + contract.id + '/novated-deed', 'POST', {
        profileId: profile.id, deedStartDate: startDate, employeeRef: reference,
      });
      assert.equal(deedResponse.status, 201, await deedResponse.clone().text());
      return (await deedResponse.json()).deed;
    };
    const predecessorDeed = await createDeed('Predecessor vehicle agreement', 'EMP-SUCCESSOR');
    const successorDeed = await createDeed('Successor vehicle agreement', 'EMP-SUCCESSOR', '2026-07-01');
    const predecessorAgreement = (await (await request(
      '/api/v1/novated-deeds/' + predecessorDeed.id + '/employee-vehicle-agreement'
    )).json()).agreement;
    const successorAgreement = (await (await request(
      '/api/v1/novated-deeds/' + successorDeed.id + '/employee-vehicle-agreement'
    )).json()).agreement;

    const predecessorAssessment = await assess(predecessorAgreement.agreement_id, 'CONDUIT_PAYROLL_ONLY');
    await approveAssessment(predecessorAssessment);

    const transitionResponse = await request(
      '/api/v1/employee-vehicle-agreements/' + predecessorAgreement.agreement_id + '/successions',
      'POST',
      {
        successorDeedId: successorDeed.id,
        transitionType: 'ACCOUNTING_RECLASSIFICATION',
        accountingConsequence: 'MODIFICATION',
        effectiveDate: '2026-07-01',
        rationale: 'The signed successor agreement changes the employer control and risk obligations.',
        evidence: { successorDeed: 'SUCCESSOR-DEED', variation: 'SIGNED-VARIATION' },
      }
    );
    assert.equal(transitionResponse.status, 201, await transitionResponse.clone().text());
    const succession = (await transitionResponse.json()).succession;
    assert.equal(succession.decision, null);
    assert.equal(succession.predecessor_agreement_id, predecessorAgreement.agreement_id);
    assert.equal(succession.successor_agreement_id, successorAgreement.agreement_id);

    const selfApproval = await request('/api/v1/employee-vehicle-agreement-successions/' + succession.id + '/decision', 'POST', {
      decision: 'APPROVED',
      rationale: 'The proposer cannot approve this transition.',
    });
    assert.equal(selfApproval.status, 403);

    const missingSuccessorAssessment = await request('/api/v1/employee-vehicle-agreement-successions/' + succession.id + '/decision', 'POST', {
      decision: 'APPROVED',
      rationale: 'Cannot approve before successor assessment.',
    }, 'independent-approver');
    assert.equal(missingSuccessorAssessment.status, 409);

    const successorAssessment = await assess(successorAgreement.agreement_id, 'EMPLOYER_LESSEE');
    await approveAssessment(successorAssessment);
    const approvedTransition = await request('/api/v1/employee-vehicle-agreement-successions/' + succession.id + '/decision', 'POST', {
      decision: 'APPROVED',
      rationale: 'Independent approval after review of the successor agreement and accounting assessment.',
    }, 'independent-approver');
    assert.equal(approvedTransition.status, 201, await approvedTransition.clone().text());
    assert.equal((await approvedTransition.json()).succession.decision, 'APPROVED');

    const duplicateDecision = await request('/api/v1/employee-vehicle-agreement-successions/' + succession.id + '/decision', 'POST', {
      decision: 'REJECTED',
      rationale: 'A second decision cannot replace the approved transition.',
    }, 'independent-approver');
    assert.equal(duplicateDecision.status, 409);

    const predecessorAfter = (await (await request(
      '/api/v1/novated-deeds/' + predecessorDeed.id + '/employee-vehicle-agreement'
    )).json()).agreement;
    const successorAfter = (await (await request(
      '/api/v1/novated-deeds/' + successorDeed.id + '/employee-vehicle-agreement'
    )).json()).agreement;
    assert.equal(predecessorAfter.assessments[0].classification, 'CONDUIT_PAYROLL_ONLY');
    assert.equal(successorAfter.assessments[0].classification, 'EMPLOYER_LESSEE');
    assert.equal(predecessorAfter.successions[0].decision, 'APPROVED');
    assert.equal(successorAfter.successions[0].decision, 'APPROVED');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
