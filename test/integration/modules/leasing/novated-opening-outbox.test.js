import test from 'node:test';
import assert from 'node:assert/strict';
import { openLeasingDatabase } from '../../../../apps/leasing/db.js';
import { createLeasingService } from '../../../../apps/leasing/service.js';
import { createLeasingEnterpriseService } from '../../../../apps/leasing/enterprise-service.js';
import { dispatchLeasingOutbox } from '../../../../apps/leasing/outbox-dispatcher.js';

test('Novated opening profile producer posts once, reverses by Books event ID, then permits a new version', async () => {
  const db = openLeasingDatabase(':memory:');
  const core = createLeasingService(db);
  const enterprise = createLeasingEnterpriseService(db);
  const context = { userId: 'system', bookId: 'default', entityId: 'default', ledgerId: 1 };
  try {
    const profile = enterprise.createPackagingProfile({
      employeeName: 'Alex Employee',
      employerName: 'Acme Pty Ltd',
      providerName: 'Fleet Provider',
      openingPackagingPoolCents: 300000,
      openingPoolAsOfDate: '2026-01-01',
      poolLiabilityAccountId: 1310,
      openingBalanceEquityAccountId: 3990,
    }, context);

    const contractOne = core.createContract({
      contractNumber: 'NOV-OPEN-001', title: 'Vehicle One', role: 'LESSEE',
      counterpartyName: 'Fleet Finance', startDate: '2024-01-01', endDate: '2028-12-31',
      monthlyPaymentCents: 80000, arrangementType: 'NOVATED',
    });
    const contractTwo = core.createContract({
      contractNumber: 'NOV-OPEN-002', title: 'Vehicle Two', role: 'LESSEE',
      counterpartyName: 'Fleet Finance', startDate: '2024-02-01', endDate: '2029-01-31',
      monthlyPaymentCents: 60000, arrangementType: 'NOVATED',
    });
    const deedOne = enterprise.createNovatedDeed(contractOne.id, {
      profileId: profile.id, vehicleLabel: 'Vehicle One', financierName: 'Fleet Finance',
      deedStartDate: '2024-01-01', deedEndDate: '2028-12-31',
      midtermAsOfDate: '2026-01-01', openingResidualSavingsCents: 250000,
      residualAssetAccountId: 1281,
    }, context);
    const deedTwo = enterprise.createNovatedDeed(contractTwo.id, {
      profileId: profile.id, vehicleLabel: 'Vehicle Two', financierName: 'Fleet Finance',
      deedStartDate: '2024-02-01', deedEndDate: '2029-01-31',
      midtermAsOfDate: '2026-01-01', openingResidualSavingsCents: 100000,
      residualAssetAccountId: 1282,
    }, context);

    const requested = enterprise.recordNovatedOpeningBalances(profile.id, context);
    assert.equal(requested.openingVersion, 1);
    assert.equal(requested.outboxEvent.event_type, 'LEASE_NOVATED_OPENING_RECORDED');
    const payload = JSON.parse(requested.outboxEvent.payload_json);
    assert.equal(payload.profileId, profile.id);
    assert.equal(payload.openingPoolCents, 300000);
    assert.equal(payload.deeds.length, 2);
    assert.deepEqual(payload.deeds.map((deed) => deed.deedId), [deedOne.id, deedTwo.id]);
    assert.equal(payload.deeds.reduce((sum, deed) => sum + deed.residualSavingsCents, 0), 350000);
    assert.equal(enterprise.getPackagingProfile(profile.id).opening_balance_status, 'PENDING');

    assert.throws(() => enterprise.updatePackagingProfile(profile.id, {
      openingPackagingPoolCents: 310000,
    }, context), (err) => err.status === 409 && err.code === 'NOVATED_OPENING_REVERSAL_REQUIRED');
    assert.throws(() => enterprise.updateNovatedDeed(deedOne.id, {
      openingResidualSavingsCents: 260000,
    }, context), (err) => err.status === 409 && err.code === 'NOVATED_OPENING_REVERSAL_REQUIRED');

    let booksEventId = 900;
    let journalEntryId = 1900;
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ eventId: booksEventId++, journalEntryId: journalEntryId++, status: 'posted' }),
    });
    const firstDispatch = await dispatchLeasingOutbox(db, {
      erpBooksBaseUrl: 'http://books.test',
      moduleGuid: 'lease-module-instance-1',
      fetchImpl,
    });
    assert.equal(firstDispatch.posted, 1);
    const postedProfile = enterprise.getPackagingProfile(profile.id);
    assert.equal(postedProfile.opening_balance_status, 'POSTED');
    assert.equal(postedProfile.opening_balance_books_event_id, 900);
    assert.equal(postedProfile.opening_journal_entry_id, 1900);
    assert.equal(db.prepare('SELECT opening_journal_entry_id FROM novated_deeds WHERE id = ?').get(deedOne.id).opening_journal_entry_id, 1900);
    assert.equal(db.prepare('SELECT books_event_id FROM outbox_events WHERE id = ?').get(requested.outboxEvent.id).books_event_id, 900);

    const reversalRequest = enterprise.reverseNovatedOpeningBalances(profile.id, {
      reason: 'Correct opening balance evidence',
    }, context);
    assert.equal(reversalRequest.outboxEvent.event_type, 'LEASE_NOVATED_OPENING_REVERSED');
    const reversalPayload = JSON.parse(reversalRequest.outboxEvent.payload_json);
    assert.equal(reversalPayload.originalEventId, 900);
    assert.equal(enterprise.getPackagingProfile(profile.id).opening_balance_status, 'REVERSAL_PENDING');

    const reversalDispatch = await dispatchLeasingOutbox(db, {
      erpBooksBaseUrl: 'http://books.test',
      moduleGuid: 'lease-module-instance-1',
      fetchImpl,
    });
    assert.equal(reversalDispatch.posted, 1);
    const reversedProfile = enterprise.getPackagingProfile(profile.id);
    assert.equal(reversedProfile.opening_balance_status, 'REVERSED');
    assert.equal(reversedProfile.opening_reversal_books_event_id, 901);
    assert.equal(reversedProfile.opening_reversal_journal_entry_id, 1901);

    enterprise.updatePackagingProfile(profile.id, { openingPackagingPoolCents: 310000 }, context);
    enterprise.updateNovatedDeed(deedOne.id, { openingResidualSavingsCents: 260000 }, context);
    const secondVersion = enterprise.recordNovatedOpeningBalances(profile.id, context);
    assert.equal(secondVersion.openingVersion, 2);
    assert.equal(enterprise.getPackagingProfile(profile.id).opening_balance_status, 'PENDING');
  } finally {
    db.close();
  }
});
