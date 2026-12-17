/**
 * Integration test for GitHub Issue #54:
 * erp.leasing Commercial contracts — financial/GL terms, Edit Contract,
 * schedule-driven payment posting synced to Entry.Books, and linked reversal.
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

test('Issue #54: Commercial lease contracts persist financial/GL terms, support editing, post real journals to Entry.Books, and reverse cleanly', async () => {
  // 1. UI contract: no hardcoded "$1,000" stub, NOV-MIG-* routes to /leases/
  const js = fs.readFileSync(path.resolve('apps/leasing/public/leasing-app.js'), 'utf8');
  assert.ok(!js.includes('Post Rent ($1,000)'), 'Hardcoded $1,000 stub must be removed');
  assert.ok(js.includes('NOV-MIG-'), 'NOV-MIG-* contracts must be detected and routed to Novated');
  assert.ok(js.includes('data-reverse-event'), 'Linked reversal UI must be present');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-lsg-54-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'admin', password: 'AdminPassword123!' },
  });
  const sys = catalog.createSystem({
    name: 'Commercial Leasing ERP',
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
        username: 'owner_kay',
        displayName: 'Kay Owner',
        password: 'OwnerPassword123!',
        role: 'owner',
        allLedgersAccess: true,
      },
    });
    const ownerLogin = await reqJson(srv.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { username: 'owner_kay', password: 'OwnerPassword123!', systemSlug: sys.slug, duty: 'operator' },
    });
    const ownerHeaders = { Cookie: ownerLogin.headers.get('set-cookie').split(';')[0] };

    const accRes = await reqJson(srv.baseUrl, 'GET', '/api/v1/accounts', { headers: ownerHeaders });
    const cashAcc = accRes.data.accounts.find((a) => a.code === '1000');
    const expAcc = accRes.data.accounts.find((a) => a.type === 'expense');
    assert.ok(cashAcc && expAcc);

    // 2. Create contract with full financial & GL terms
    const createRes = await reqJson(srv.baseUrl, 'POST', '/leasing/api/v1/contracts', {
      headers: ownerHeaders,
      body: {
        title: 'Warehouse Forklift Lease',
        contractNumber: 'FL-2026-01',
        counterpartyName: 'Toyota Material Handling',
        role: 'LESSEE',
        leaseType: 'operating',
        primaryStartDate: '2026-12-01',
        maturityDate: '2029-12-01',
        periodicPaymentCents: 245000,
        paymentFrequency: 'monthly',
        annualRateBps: 650,
        principalCents: 7500000,
        taxTreatment: 'NONE',
        debitAccountId: expAcc.id,
        creditAccountId: cashAcc.id,
      },
    });
    assert.equal(createRes.status, 201);
    const contract = createRes.data.contract;
    assert.equal(contract.periodicPaymentCents, 245000);
    assert.equal(contract.paymentFrequency, 'monthly');
    assert.equal(contract.annualRateBps, 650);
    assert.equal(contract.principalCents, 7500000);
    assert.equal(contract.debitAccountId, expAcc.id);
    assert.equal(contract.creditAccountId, cashAcc.id);
    assert.equal(contract.schedules.length, 1);

    // 3. Edit contract via PATCH
    const editRes = await reqJson(srv.baseUrl, 'PATCH', `/leasing/api/v1/contracts/${contract.id}`, {
      headers: ownerHeaders,
      body: { periodicPaymentCents: 250000, annualRateBps: 675 },
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.data.contract.periodicPaymentCents, 250000);
    assert.equal(editRes.data.contract.annualRateBps, 675);

    // 4. Record scheduled payment -> auto-syncs to Entry.Books with real journalEntryId
    const payRes = await reqJson(srv.baseUrl, 'POST', `/leasing/api/v1/contracts/${contract.id}/events`, {
      headers: ownerHeaders,
      body: {
        eventType: 'lease.schedule_posted',
        effectiveDate: '2026-12-08',
        amountCents: 250000,
        description: 'Dec 2026 Forklift Rental',
      },
    });
    assert.equal(payRes.status, 201);
    assert.equal(payRes.data.dispatchError, null);
    assert.equal(payRes.data.dispatch.posted, 1);
    const postedJeId = payRes.data.dispatch.results[0].journalEntryId;
    assert.ok(postedJeId > 0);

    // Verify journal exists in Entry.Books
    const jeRes = await reqJson(srv.baseUrl, 'GET', '/api/v1/journal-entries', { headers: ownerHeaders });
    const je = jeRes.data.journalEntries.find((e) => e.id === postedJeId);
    assert.ok(je, 'Posted lease payment must appear in Entry.Books journal ledger');
    assert.equal(je.lines.find((l) => l.accountId === expAcc.id).debitCents, 250000);
    assert.equal(je.lines.find((l) => l.accountId === cashAcc.id).creditCents, 250000);

    // 5. Contract ledger history lists the posted event, and linked reversal posts a compensating JE
    const histRes = await reqJson(srv.baseUrl, 'GET', `/leasing/api/v1/contracts/${contract.id}/events`, {
      headers: ownerHeaders,
    });
    assert.equal(histRes.status, 200);
    assert.equal(histRes.data.events.length, 1);
    const outboxId = histRes.data.events[0].id;
    assert.equal(histRes.data.events[0].journalEntryId, postedJeId);

    const revRes = await reqJson(
      srv.baseUrl,
      'POST',
      `/leasing/api/v1/contracts/${contract.id}/events/${outboxId}/reverse`,
      { headers: ownerHeaders, body: { reason: 'Duplicate payment posted in error' } }
    );
    assert.equal(revRes.status, 201);
    assert.ok(revRes.data.journalEntryId > 0);
    assert.notEqual(revRes.data.journalEntryId, postedJeId);

    // Double-reversal is rejected with 409
    const doubleRevRes = await reqJson(
      srv.baseUrl,
      'POST',
      `/leasing/api/v1/contracts/${contract.id}/events/${outboxId}/reverse`,
      { headers: ownerHeaders, body: { reason: 'Retry' } }
    );
    assert.equal(doubleRevRes.status, 409);
  } finally {
    await srv.close();
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
