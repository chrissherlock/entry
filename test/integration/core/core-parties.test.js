import test from 'node:test';
import assert from 'node:assert/strict';
import { openCoreDatabase } from '../../../src/models/core/db.js';
import { createCoreGovernanceService } from '../../../src/models/core/governance.js';
import { createCorePartiesService } from '../../../src/models/core/parties.js';

test('entry.core Domain C (Spec Test 2): single canonical party_id supports SUPPLIER + CUSTOMER roles and verified payment rail without duplication', () => {
  let db = null;
  try {
    db = openCoreDatabase(':memory:');
    const gov = createCoreGovernanceService(db);
    const parties = createCorePartiesService(db);
    gov.createBook({ bookId: 'book_01', name: 'Mazo Resells', baseCurrency: 'AUD', profileMode: 'MULTI_USER_SOD' });

    const created = parties.upsertParty({
      bookId: 'book_01',
      partyType: 'ORGANIZATION',
      legalName: 'Pacific Streetwear Wholesale Pty Ltd',
      displayName: 'Pacific Wholesale',
      taxIdentifierType: 'ABN',
      taxIdentifierValue: '12345678901',
      countryCode: 'AU',
      roles: ['SUPPLIER', 'CUSTOMER'],
    });
    assert.equal(created.roles.length, 2);

    const withRail = parties.addPartyPaymentRail({
      bookId: 'book_01',
      partyId: created.partyId,
      railType: 'AU_BSB_ACCT',
      accountHolderName: 'Pacific Streetwear Wholesale Pty Ltd',
      routingOrBsbCode: '062-000',
      accountNumberMasked: '****4321',
      currencyCode: 'AUD',
      isDefault: true,
    });
    assert.equal(withRail.paymentRails.length, 1);
    assert.equal(withRail.paymentRails[0].isVerified, false);

    const verified = parties.verifyPartyPaymentRail({
      bookId: 'book_01',
      paymentRailId: withRail.paymentRails[0].paymentRailId,
      verifiedByActorId: 'treasurer_jane',
    });
    assert.equal(verified.isVerified, true);

    // Both SUPPLIER and CUSTOMER queries return the exact same canonical party_id
    const suppliers = parties.listParties('book_01', { roleType: 'SUPPLIER' });
    const customers = parties.listParties('book_01', { roleType: 'CUSTOMER' });
    assert.equal(suppliers.length, 1);
    assert.equal(customers.length, 1);
    assert.equal(suppliers[0].partyId, customers[0].partyId);
    assert.equal(suppliers[0].paymentRails[0].isVerified, true);
  } finally {
    db?.close();
  }
});
