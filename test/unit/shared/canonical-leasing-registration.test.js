import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ERP_APPS } from '../../../apps/shell/index.js';

test('#66: ERP shell registers only one canonical Entry.Lease module pointing to /leasing', () => {
  const leaseApps = DEFAULT_ERP_APPS.filter(
    (a) => a.key === 'leases' || a.key === 'leasing' || a.name.toLowerCase().includes('lease')
  );
  assert.equal(leaseApps.length, 1);
  assert.equal(leaseApps[0].key, 'leases');
  assert.equal(leaseApps[0].name, 'Entry.Lease');
  assert.equal(leaseApps[0].path, '/leasing');
  assert.equal(leaseApps[0].legacyCompatibilityPath, '/leases');
});
