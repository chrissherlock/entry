import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';

test('Entry.ERP Shell & Entry.Lease Extraction: portal, isolated SQLite DB, automatic lossless migration, and Entry DB write isolation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-erp-leases-'));
  const cat = createCatalog(tmpDir, { seedDefaultAdmin: true });
  const sys = cat.createSystem(
    {
      name: 'Personal Household',
      currency: 'AUD',
      initialAdmin: {
        username: 'chris',
        givenName: 'Chris',
        familyName: 'Sherlock',
        password: 'StrongPassword#2026!',
        adminRole: 'admin',
      },
    },
    'admin'
  );

  // Seed operational user + legacy novated lease data inside Entry's system DB
  const sysCtx = cat.getSystemContext(sys.slug);
  sysCtx.auth.createUser({
    username: 'chris.ops',
    givenName: 'Chris',
    familyName: 'Sherlock',
    password: 'OpsPassword#2026!',
    role: 'owner',
    allSystemsAccess: true,
  });
  const legacyAcc = sysCtx.novatedLease.createPackagingAccount(1, {
    employeeName: 'Chris Sherlock',
    employerName: 'Acme Corp',
    providerName: 'SmartSalary',
    payFrequency: 'fortnightly',
  });
  const legacyVeh = sysCtx.novatedLease.createLease(1, legacyAcc.id, {
    vehicleLabel: '2024 Polestar 2',
    financierName: 'Macquarie',
    leaseStartDate: '2024-07-01',
    leaseEndDate: '2027-06-30',
    fbtBaseCost: 69900,
    fbtTreatment: 'ev_exempt',
  });
  sysCtx.novatedLease.addScheduleItem(1, legacyAcc.id, {
    novatedLeaseId: legacyVeh.leaseId,
    effectiveFrom: '2024-07-01',
    componentType: 'lease_finance',
    taxType: 'pre_tax',
    amountPerPay: 450,
  });

  const app = createApp(cat, { disableRateLimit: true, disableAuthLockout: true });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Entry.ERP portal & app registry
    const portalRes = await fetch(`${baseUrl}/erp`);
    assert.equal(portalRes.status, 200);
    const portalHtml = await portalRes.text();
    assert.ok(portalHtml.includes('Entry.ERP'));

    const appsRes = await fetch(`${baseUrl}/api/v1/erp/apps`);
    assert.equal(appsRes.status, 200);
    const { suite, apps } = await appsRes.json();
    assert.equal(suite, 'Entry.ERP');
    assert.ok(apps.some((a) => a.key === 'leases' && a.storageMode === 'isolated-sqlite-db'));

    // 2. Sign in to Personal Household (operator duty) and access Entry.Lease at /leases
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemSlug: sys.slug,
        username: 'chris.ops',
        password: 'OpsPassword#2026!',
        duty: 'operator',
      }),
    });
    assert.equal(loginRes.status, 200);
    const opsCookie = loginRes.headers.get('set-cookie').split(';')[0];

    const leaseHtmlRes = await fetch(`${baseUrl}/leases`);
    assert.equal(leaseHtmlRes.status, 200);

    // 3. First call triggers automatic lossless migration into <tmpDir>/apps/leases/<slug>.db
    const statusRes = await fetch(`${baseUrl}/leases/api/v1/status`, {
      headers: { Cookie: opsCookie },
    });
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.app, 'Entry.Lease');
    assert.equal(statusBody.isolatedDatabase, true);
    assert.equal(statusBody.migration.migratedRows, 3); // 1 account + 1 vehicle + 1 schedule

    const isolatedDbFile = path.join(tmpDir, 'apps', 'leases', `${sys.slug}.db`);
    assert.equal(fs.existsSync(isolatedDbFile), true);

    const accRes = await fetch(`${baseUrl}/leases/api/v1/accounts`, {
      headers: { Cookie: opsCookie },
    });
    const { accounts } = await accRes.json();
    assert.equal(accounts.length, 1);
    assert.equal(accounts[0].leases[0].vehicleLabel, '2024 Polestar 2');
    assert.equal(accounts[0].schedules.length, 1);

    // 4. Editing a vehicle in Entry.Lease updates ONLY Entry.Lease's isolated DB (never mutates Entry's legacy table!)
    const patchRes = await fetch(
      `${baseUrl}/leases/api/v1/accounts/${legacyAcc.id}/vehicles/${legacyVeh.leaseId}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: opsCookie },
        body: JSON.stringify({ vehicleLabel: '2024 Polestar 2 Long Range' }),
      }
    );
    assert.equal(patchRes.status, 200);
    const patched = await patchRes.json();
    assert.deepEqual(patched.changes.vehicleLabel, {
      from: '2024 Polestar 2',
      to: '2024 Polestar 2 Long Range',
    });

    // Entry's legacy table was NOT mutated by Entry.Lease!
    const legacyRowAfter = sysCtx.db
      .prepare('SELECT vehicle_label AS label FROM novated_leases WHERE id = ?')
      .get(legacyVeh.leaseId);
    assert.equal(legacyRowAfter.label, '2024 Polestar 2');
  } finally {
    app.erpApps?.leaseApp?.closeAll?.();
    await new Promise((resolve) => server.close(resolve));
    cat.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
