/**
 * Regression test for GitHub Issue #53:
 * Novated Lease Deduction Schedules — $0.00 validation, human-readable component labels,
 * locale date formatting, row edit with before/after audit diffs, and pay-cycle totals.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

import { createCatalog } from '../src/models/catalog/catalog.js';
import { createApp } from '../src/app.js';

function startServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function reqJson(baseUrl, method, urlPath, { headers = {}, body = null } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', ...headers },
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, data };
}

test('Issue #53: Novated Lease Deduction Schedules validate > $0, support audited create/edit/delete diffs, and render human-readable UI', async () => {
  // 1. UI checks
  const html = fs.readFileSync(path.resolve('apps/leases/public/index.html'), 'utf8');
  const js = fs.readFileSync(path.resolve('apps/leases/public/leases-app.js'), 'utf8');
  assert.ok(html.includes('placeholder="0.00"'), 'Amount input must have 0.00 placeholder');
  assert.ok(html.includes('id="lsc-to"'), 'Effective To input must exist');
  assert.ok(js.includes("lease_finance: 'Lease Finance'"), 'COMPONENT_LABELS must map lease_finance');
  assert.ok(js.includes('formatDate('), 'Table dates must be formatted with formatDate');
  assert.ok(js.includes('Active Pre-Tax'), 'Pay-cycle summary totals must be rendered');

  // 2. End-to-end API & Audit checks
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-nl-53-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'admin', password: 'AdminPassword123!' },
  });
  const sys = catalog.createSystem({
    name: 'Novated Schedule Test',
    enabledModules: ['leases'],
    initialAdmin: { username: 'admin', password: 'AdminPassword123!' },
  });
  const app = createApp(catalog, { dataDir: tmpDir, disableRateLimit: true, disableAuthLockout: true });
  const srv = await startServer(app);

  try {
    const adminLogin = await reqJson(srv.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { username: 'admin', password: 'AdminPassword123!', systemSlug: sys.slug, duty: 'admin' },
    });
    const adminHeaders = { Cookie: adminLogin.headers.get('set-cookie').split(';')[0] };

    await reqJson(srv.baseUrl, 'POST', '/api/v1/users', {
      headers: adminHeaders,
      body: {
        username: 'owner_lee',
        displayName: 'Lee Owner',
        password: 'OwnerPassword123!',
        role: 'owner',
        allLedgersAccess: true,
      },
    });
    const ownerLogin = await reqJson(srv.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { username: 'owner_lee', password: 'OwnerPassword123!', systemSlug: sys.slug, duty: 'operator' },
    });
    const ownerHeaders = { Cookie: ownerLogin.headers.get('set-cookie').split(';')[0] };

    // Create packaging account
    const pkgRes = await reqJson(srv.baseUrl, 'POST', '/leases/api/v1/accounts', {
      headers: ownerHeaders,
      body: { employeeName: 'Lee', employerName: 'Acme', providerName: 'SmartSalary', payFrequency: 'fortnightly' },
    });
    assert.equal(pkgRes.status, 201);
    const accId = pkgRes.data.account.id;

    // Reject $0.00 and blank amountPerPay
    const zeroRes = await reqJson(srv.baseUrl, 'POST', `/leases/api/v1/accounts/${accId}/schedules`, {
      headers: ownerHeaders,
      body: { componentType: 'lease_finance', taxType: 'pre_tax', amountPerPay: 0, effectiveFrom: '2026-12-09' },
    });
    assert.equal(zeroRes.status, 400);

    const blankRes = await reqJson(srv.baseUrl, 'POST', `/leases/api/v1/accounts/${accId}/schedules`, {
      headers: ownerHeaders,
      body: { componentType: 'lease_finance', taxType: 'pre_tax', amountPerPay: '', effectiveFrom: '2026-12-09' },
    });
    assert.equal(blankRes.status, 400);

    // Create valid schedule
    const createRes = await reqJson(srv.baseUrl, 'POST', `/leases/api/v1/accounts/${accId}/schedules`, {
      headers: ownerHeaders,
      body: { componentType: 'lease_finance', taxType: 'pre_tax', amountPerPay: 425.5, effectiveFrom: '2026-12-09' },
    });
    assert.equal(createRes.status, 201);
    const schedId = createRes.data.schedule.id;
    assert.ok(schedId > 0);

    // Edit schedule via PATCH and verify before/after diff
    const patchRes = await reqJson(srv.baseUrl, 'PATCH', `/leases/api/v1/accounts/${accId}/schedules/${schedId}`, {
      headers: ownerHeaders,
      body: { amountPerPay: 450.0, effectiveTo: '2027-06-30', componentType: 'maintenance' },
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.changes.amountCents.from, 42550);
    assert.equal(patchRes.data.changes.amountCents.to, 45000);
    assert.equal(patchRes.data.changes.component.from, 'lease_finance');
    assert.equal(patchRes.data.changes.component.to, 'maintenance');
    assert.equal(patchRes.data.changes.effectiveTo.to, '2027-06-30');

    // Delete schedule
    const delRes = await reqJson(srv.baseUrl, 'DELETE', `/leases/api/v1/accounts/${accId}/schedules/${schedId}`, {
      headers: ownerHeaders,
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.deletedId, schedId);

    // Verify all 3 mutations are logged in erp.db audit trail
    const sysCtx = catalog.getSystemContext(sys.slug);
    const erpLogs = sysCtx.erpStore.listErpAuditLogs({ limit: 30 });
    assert.ok(erpLogs.some((l) => l.action === 'leases.schedule.created'));
    assert.ok(erpLogs.some((l) => l.action === 'leases.schedule.updated'));
    assert.ok(erpLogs.some((l) => l.action === 'leases.schedule.deleted'));
  } finally {
    await srv.close();
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
