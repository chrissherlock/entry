import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStandaloneLeasingApp } from '../../../../apps/leasing/app.js';
import { openLeasingDatabase } from '../../../../apps/leasing/db.js';

test('legacy Novated opening pool review is not cleared by ordinary profile edits', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-novated-opening-review-'));
  const dbPath = path.join(tempDir, 'leasing.sqlite');
  const app = createStandaloneLeasingApp({
    dbPath,
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'review.admin', role: 'admin', activeDuty: 'admin' };
      next();
    },
  });
  const server = app.listen(0);
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (url, method = 'GET', body = undefined) => fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    const created = await request('/api/v1/novated-packaging-profiles', 'POST', {
      employeeName: 'Legacy review', employerName: 'Example Employer', providerName: 'Example Provider',
    });
    assert.equal(created.status, 201, await created.clone().text());
    const profileId = (await created.json()).profile.id;

    let db = openLeasingDatabase(dbPath);
    db.prepare(
      "UPDATE novated_packaging_profiles SET opening_pool_migration_status = 'REVIEW_REQUIRED', " +
      "pool_liability_account_id = 1310, pool_account_migration_status = 'REVIEW_REQUIRED' WHERE id = ?"
    ).run(profileId);
    db.close();

    const ordinaryEdit = await request('/api/v1/novated-packaging-profiles/' + profileId, 'PATCH', {
      employeeName: 'Legacy review updated',
      openingPackagingPoolCents: 125000,
      openingPoolAsOfDate: '2026-01-01',
      poolAssetAccountId: null,
      confirmOpeningPoolMigrationReview: false,
    });
    assert.equal(ordinaryEdit.status, 200, await ordinaryEdit.clone().text());

    db = openLeasingDatabase(dbPath);
    let profile = db.prepare(
      'SELECT opening_pool_migration_status, pool_account_migration_status, pool_asset_account_id ' +
      'FROM novated_packaging_profiles WHERE id = ?'
    ).get(profileId);
    assert.equal(profile.opening_pool_migration_status, 'REVIEW_REQUIRED');
    assert.equal(profile.pool_account_migration_status, 'REVIEW_REQUIRED');
    assert.equal(profile.pool_asset_account_id, null);
    db.close();

    const reviewedEdit = await request('/api/v1/novated-packaging-profiles/' + profileId, 'PATCH', {
      employeeName: 'Legacy review updated',
      openingPackagingPoolCents: 125000,
      openingPoolAsOfDate: '2026-01-01',
      poolAssetAccountId: 1260,
      confirmOpeningPoolMigrationReview: true,
    });
    assert.equal(reviewedEdit.status, 200, await reviewedEdit.clone().text());

    db = openLeasingDatabase(dbPath);
    profile = db.prepare(
      'SELECT opening_pool_migration_status, pool_account_migration_status, pool_asset_account_id ' +
      'FROM novated_packaging_profiles WHERE id = ?'
    ).get(profileId);
    assert.equal(profile.opening_pool_migration_status, 'REVIEWED');
    assert.equal(profile.pool_account_migration_status, 'REVIEWED');
    assert.equal(profile.pool_asset_account_id, 1260);
    db.close();
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
