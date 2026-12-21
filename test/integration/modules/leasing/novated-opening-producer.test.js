import test from 'node:test';
import assert from 'node:assert/strict';
import { createStandaloneLeasingApp } from '../../../../apps/leasing/app.js';

test('Novated opening producer emits one profile-scoped Books event and locks posted source values', async () => {
  const app = createStandaloneLeasingApp({
    inMemory: true,
    resolveSystemSlug: () => 'novated-opening-producer-test',
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'opening.admin', role: 'admin', activeDuty: 'admin' };
      next();
    },
  });
  const server = app.listen(0);
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (path, method = 'GET', body = undefined) => fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Test-User': 'opening.admin' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    const profileResponse = await request('/api/v1/novated-packaging-profiles', 'POST', {
      employeeName: 'Opening Test', employerName: 'Example Employer', providerName: 'Example Provider',
      openingPackagingPoolCents: 300000, openingPoolAsOfDate: '2026-01-01',
      poolAssetAccountId: 1260, openingBalanceEquityAccountId: 3990,
    });
    assert.equal(profileResponse.status, 201, await profileResponse.clone().text());
    const profile = (await profileResponse.json()).profile;

    const contractResponse = await request('/api/v1/contracts', 'POST', {
      role: 'LESSEE', leaseType: 'novated', title: 'Opening test vehicle',
    });
    assert.equal(contractResponse.status, 201);
    const contract = (await contractResponse.json()).contract;
    const deedResponse = await request('/api/v1/contracts/' + contract.id + '/novated-deed', 'POST', {
      profileId: profile.id, employeeRef: 'OPEN-1', deedStartDate: '2025-01-01',
      residualValueIncGstCents: 1800000,
    });
    assert.equal(deedResponse.status, 201);
    const deed = (await deedResponse.json()).deed;

    const deedUpdate = await request('/api/v1/novated-deeds/' + deed.id, 'PATCH', {
      midtermAsOfDate: '2026-01-01',
      openingResidualSavingsCents: 250000,
      residualAssetAccountId: 1260,
    });
    assert.equal(deedUpdate.status, 200, await deedUpdate.clone().text());

    const posted = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/opening-balance', 'POST');
    assert.equal(posted.status, 201, await posted.clone().text());
    const posting = await posted.json();
    assert.equal(posting.status, 'pending');
    assert.equal(posting.openingVersion, 1);
    assert.equal(posting.payload.profileId, profile.id);
    assert.equal(posting.payload.openingPoolCents, 300000);
    assert.equal(posting.payload.poolAssetAccountId, 1260);
    assert.deepEqual(posting.payload.deeds, [{
      deedId: deed.id, residualSavingsCents: 250000, residualAssetAccountId: 1260,
    }]);
    assert.equal(posting.outboxEvent.event_type, 'LEASE_NOVATED_OPENING_RECORDED');
    assert.equal(posting.outboxEvent.idempotency_key, 'leasing:novated-profile:' + profile.id + ':opening:v1');

    const stateResponse = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/opening-balance');
    assert.equal(stateResponse.status, 200);
    const state = (await stateResponse.json()).openingBalance;
    assert.equal(state.status, 'pending');
    assert.equal(state.openingVersion, 1);
    assert.equal(state.openingOutboxEventId, posting.outboxEvent.id);

    const duplicate = await request('/api/v1/novated-packaging-profiles/' + profile.id + '/opening-balance', 'POST');
    assert.equal(duplicate.status, 409);

    const profileEdit = await request('/api/v1/novated-packaging-profiles/' + profile.id, 'PATCH', {
      openingPackagingPoolCents: 310000,
    });
    assert.equal(profileEdit.status, 409);

    const deedEdit = await request('/api/v1/novated-deeds/' + deed.id, 'PATCH', {
      openingResidualSavingsCents: 260000,
    });
    assert.equal(deedEdit.status, 409);

    const prematureReversal = await request(
      '/api/v1/novated-packaging-profiles/' + profile.id + '/opening-balance/reverse',
      'POST',
      { reason: 'Correct opening evidence', reversalDate: '2026-02-01' },
    );
    assert.equal(prematureReversal.status, 409);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
