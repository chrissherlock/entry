import test from 'node:test';
import assert from 'node:assert/strict';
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

    const accountSchedule = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/schedules', 'POST', {
      componentType: 'admin_fee', taxType: 'pre_tax', amountPerPayCents: 1250, effectiveFrom: '2026-01-01',
    });
    assert.equal(accountSchedule.status, 201);
    assert.equal((await accountSchedule.json()).schedule.deed_id, null);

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
    assert.equal((await sharedInflow.json()).runningPoolBalanceCents, 60000);

    const vehiclePayment = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/pool', 'POST', {
      deedId: firstDeed.id, txDate: '2026-01-15', txType: 'FINANCE_PAYMENT',
      grossAmountCents: 48000, preTaxAmountCents: 48000, memo: 'Vehicle one finance',
    });
    assert.equal(vehiclePayment.status, 201);
    assert.equal((await vehiclePayment.json()).runningPoolBalanceCents, 12000);

    const profileDetail = await request('/api/v1/novated-packaging-profiles/' + profile.id);
    const detail = (await profileDetail.json()).profile;
    assert.equal(detail.deeds.length, 2);
    assert.equal(detail.schedules.length, 3);
    assert.equal(detail.transactions.length, 2);
    assert.equal(detail.schedules.filter((row) => row.deed_id === null).length, 1);

    const reconcile = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/reconcile');
    const reconciliation = await reconcile.json();
    assert.equal(reconciliation.reconciled, true);
    assert.equal(reconciliation.calculatedBalanceCents, 12000);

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
