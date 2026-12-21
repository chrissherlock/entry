import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../../src/models/ledger/db.js';
import { ensureLeasingSchema } from '../../../../apps/leasing/db.js';

test('legacy Novated pool account selections are preserved for review, not promoted as assets', () => {
  const db = createDatabase(':memory:');
  try {
    ensureLeasingSchema(db);
    const info = db.prepare(
      "INSERT INTO novated_packaging_profiles (entity_id, ledger_id, employee_name) VALUES ('default', 1, 'Legacy profile')"
    ).run();
    const profileId = Number(info.lastInsertRowid);
    db.prepare(
      'UPDATE novated_packaging_profiles SET pool_liability_account_id = ? WHERE id = ?'
    ).run(1310, profileId);

    ensureLeasingSchema(db);

    const profile = db.prepare(
      'SELECT pool_liability_account_id, pool_asset_account_id, pool_account_migration_status ' +
      'FROM novated_packaging_profiles WHERE id = ?'
    ).get(profileId);
    assert.equal(profile.pool_liability_account_id, 1310, 'legacy selection remains available as migration evidence');
    assert.equal(profile.pool_asset_account_id, null, 'legacy account is not assumed to be an asset');
    assert.equal(profile.pool_account_migration_status, 'REVIEW_REQUIRED');
  } finally {
    db.close();
  }
});
