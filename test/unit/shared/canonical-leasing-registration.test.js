import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
import { createApp } from '../../../src/app.js';
import { DEFAULT_ERP_APPS } from '../../../apps/shell/index.js';
import { openLeasingDatabase } from '../../../apps/leasing/db.js';
import { openLeaseDatabase } from '../../../apps/leases/db.js';
import { migrateLegacyNovatedToLeasing } from '../../../apps/leasing/migrate-novated.js';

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
