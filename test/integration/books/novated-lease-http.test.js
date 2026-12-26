import { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';\nimport test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';

test('Novated Lease Vehicle Editing (#5): updateLease returns before/after diffs and PATCH records diff-based audit log', async () => {
  const { createApp } = await import('../../../src/app.js');
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });\nbootstrapTestLocalErpIdentity(db);
  const app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin', duty: 'operator' }),
    });
    const opsCookie = loginRes.headers.get('set-cookie').split(';')[0];

    const accRes = await fetch(`${baseUrl}/api/v1/novated-leases/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: opsCookie },
      body: JSON.stringify({
        employeeName: 'Alex Smith',
        employerName: 'Acme Pty Ltd',
        providerName: 'Maxxia',
        payFrequency: 'fortnightly',
      }),
    });
    assert.equal(accRes.status, 201);
    const { account } = await accRes.json();

    const vehRes = await fetch(`${baseUrl}/api/v1/novated-leases/accounts/${account.id}/vehicles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: opsCookie },
      body: JSON.stringify({
        vehicleLabel: '2025 Kia EV6',
        financierName: 'Macquarie',
        leaseStartDate: '2025-07-01',
        leaseEndDate: '2028-06-30',
        fbtBaseCost: 65000,
        fbtTreatment: 'ev_exempt',
      }),
    });
    assert.equal(vehRes.status, 201);
    const { leaseId } = await vehRes.json();

    const patchRes = await fetch(`${baseUrl}/api/v1/novated-leases/accounts/${account.id}/vehicles/${leaseId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: opsCookie },
      body: JSON.stringify({
        vehicleLabel: '2025 Kia EV6 GT-Line',
        fbtBaseCost: 68500,
        leaseEndDate: '2029-06-30',
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchBody = await patchRes.json();
    assert.deepEqual(patchBody.changes.vehicleLabel, { from: '2025 Kia EV6', to: '2025 Kia EV6 GT-Line' });
    assert.deepEqual(patchBody.changes.fbtBaseCost, { from: 65000, to: 68500 });
    assert.deepEqual(patchBody.changes.leaseEndDate, { from: '2028-06-30', to: '2029-06-30' });

    // Verify Audit Trail recorded both vehicle_create and diff-based vehicle_update
    const adminLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin', duty: 'admin' }),
    });
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];
    const auditRes = await fetch(`${baseUrl}/api/v1/audit-logs?limit=20`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(auditRes.status, 200);
    const { logs } = await auditRes.json();
    const updateEntry = logs.find((l) => l.action === 'novated_lease.vehicle_update');
    assert.ok(updateEntry, 'Audit Trail must contain novated_lease.vehicle_update');
    assert.deepEqual(updateEntry.details.changes.vehicleLabel, {
      from: '2025 Kia EV6',
      to: '2025 Kia EV6 GT-Line',
    });
    assert.deepEqual(updateEntry.details.changes.fbtBaseCost, { from: 65000, to: 68500 });
    assert.ok(logs.some((l) => l.action === 'novated_lease.vehicle_create'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
