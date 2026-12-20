import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../../../../src/models/catalog/catalog.js';
import { createApp } from '../../../../src/app.js';
import { DEFAULT_ERP_APPS } from '../../../../apps/shell/index.js';
import { openLeasingDatabase } from '../../../../apps/leasing/db.js';
import { openLeaseDatabase } from '../../../../apps/leases/db.js';
import { migrateLegacyNovatedToLeasing } from '../../../../apps/leasing/migrate-novated.js';

test('#66: Lossless idempotent migration from legacy novated DB to canonical leasing DB', (t) => {
  const legacyDb = openLeaseDatabase(':memory:');
  const canonicalDb = openLeasingDatabase(':memory:');
  t.after(() => legacyDb.close());
  t.after(() => canonicalDb.close());

  const accInfo = legacyDb
    .prepare(
      `INSERT INTO packaging_accounts (ledger_id, employee_name, employer_name, provider_name, pay_frequency)
       VALUES (1, 'Chris Sherlock', 'Acme Corp', 'Smartleasing', 'fortnightly')`
    )
    .run();
  const accId = Number(accInfo.lastInsertRowid);

  legacyDb
    .prepare(
      `INSERT INTO novated_leases (
         packaging_account_id, vehicle_label, financier_name, status,
         lease_start_date, lease_end_date, fbt_base_cost, fbt_treatment, residual_value_inc_gst
       ) VALUES (?, '2026 Polestar 2', 'Smartleasing Finance', 'active', '2026-07-01', '2030-06-30', 62000, 'ev_exempt', 23250)`
    )
    .run(accId);

  const first = migrateLegacyNovatedToLeasing(legacyDb, canonicalDb);
  assert.equal(first.migratedContracts, 1);

  // Second run is strictly idempotent (zero duplicates)
  const second = migrateLegacyNovatedToLeasing(legacyDb, canonicalDb);
  assert.equal(second.migratedContracts, 0);

  const contracts = canonicalDb.prepare('SELECT * FROM lease_contracts').all();
  assert.equal(contracts.length, 1);
  assert.equal(contracts[0].role, 'LESSEE');
  assert.match(contracts[0].contract_number, /^NOV-MIG-/);

});
