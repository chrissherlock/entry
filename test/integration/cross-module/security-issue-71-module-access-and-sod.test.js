import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
import { createApp } from '../../../src/app.js';

describe('Security Issue #71 (P0): Module-Level requireAppAccess & Server-Side SoD / Governance Enforcement', () => {
  it('blocks disabled modules (403 MODULE_DISABLED) and ungranted users (403 APP_ACCESS_DENIED) across all 6 newer routers, blocks actor spoofing, and enforces server-side Treasury governanceMode', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-sec71-'));
    const catalog = createCatalog(tmpDir, {
      initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
      disableTraceStore: true,
    });

    // 1. Create system with ONLY leases & loans enabled (treasury, payables, tax, assets, projects, investments are DISABLED)
    const sys = catalog.createSystem(
      {
        name: 'Sec71 Corp',
        currency: 'AUD',
        environment: 'prod',
        enabledModules: ['leases', 'loans'],
        initialAdmin: {
          username: 'erp.admin',
          givenName: 'Alex',
          familyName: 'Admin',
          password: 'ErpAdminPassword123!',
          adminRole: 'admin',
        },
      },
      'sysadmin'
    );

    const ctx = catalog.getSystemContext(sys.slug);
    const maker = ctx.auth.createUser({
      username: 'alice.maker',
      givenName: 'Alice',
      familyName: 'Maker',
      password: 'MakerPassword123!',
      role: 'owner',
      hasAdminDuty: false,
      allSystemsAccess: true,
      allAppsAccess: true,
    });
    ctx.erpStore.setUserGrants(maker.id, {
      isErpAdmin: false,
      modules: { payables: { operationalRole: 'operator', domainRole: 'ap_clerk' } },
      enforceSod: false,
    }, 'system');
    const checker = ctx.auth.createUser({
      username: 'bob.checker',
      givenName: 'Bob',
      familyName: 'Checker',
      password: 'CheckerPassword123!',
      role: 'owner',
      hasAdminDuty: false,
      allSystemsAccess: true,
      allAppsAccess: true,
    });
    ctx.erpStore.setUserGrants(checker.id, {
      isErpAdmin: false,
      modules: { payables: { operationalRole: 'approver', domainRole: 'ap_payment_releaser' } },
      enforceSod: false,
    }, 'system');
    const limited = ctx.auth.createUser({
      username: 'sam.limited',
      givenName: 'Sam',
      familyName: 'Limited',
      password: 'LimitedPassword123!',
      role: 'viewer',
      hasAdminDuty: false,
      allSystemsAccess: true,
      allAppsAccess: false,
      allowedAppKeys: ['entry'],
    });
    ctx.erpStore.setUserGrants(
      limited.id,
      {
        isErpAdmin: false,
        modules: {
          books: { operationalRole: 'viewer' },
          treasury: { operationalRole: 'none' },
          payables: { operationalRole: 'none' },
          tax: { operationalRole: 'none' },
          assets: { operationalRole: 'none' },
          projects: { operationalRole: 'none' },
          investments: { operationalRole: 'none' },
        },
        enforceSod: false,
      },
      'system'
    );

    const app = createApp(catalog, { erpDataDir: tmpDir });
    const server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;

    async function login(username, password) {
      const r = await fetch(`${base}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, duty: 'operator', systemSlug: sys.slug }),
      });
      assert.equal(r.status, 200);
      return r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    }

    try {
      const makerCookie = await login('alice.maker', 'MakerPassword123!');
      const checkerCookie = await login('bob.checker', 'CheckerPassword123!');
      const limitedCookie = await login('sam.limited', 'LimitedPassword123!');

      const sixModuleProbes = [
        { key: 'treasury', method: 'GET', path: '/treasury/api/v1/accounts' },
        { key: 'payables', method: 'POST', path: '/payables/api/v1/suppliers', body: { name: 'X' } },
        { key: 'tax', method: 'POST', path: '/tax/api/v1/periods', body: { periodCode: 'FY26', startDate: '2025-07-01', endDate: '2026-06-30' } },
        { key: 'assets', method: 'POST', path: '/assets/api/v1/assets', body: { name: 'Van', costCents: 10000 } },
        { key: 'projects', method: 'POST', path: '/projects/api/v1/projects', body: { code: 'P1', name: 'P1' } },
        { key: 'investments', method: 'GET', path: '/investments/api/v1/securities' },
      ];

      // 1. All 6 routers MUST return 403 MODULE_DISABLED when disabled for the system
      for (const p of sixModuleProbes) {
        const r = await fetch(`${base}${p.path}`, {
          method: p.method,
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: makerCookie },
          ...(p.body ? { body: JSON.stringify(p.body) } : {}),
        });
        assert.equal(r.status, 403, `Expected 403 MODULE_DISABLED for disabled module ${p.key}, got ${r.status}`);
        const b = await r.json();
        assert.equal(b.code, 'MODULE_DISABLED');
      }

      // Enable all 6 modules now
      catalog.setSystemModules(
        sys.id,
        ['leases', 'loans', 'treasury', 'payables', 'tax', 'assets', 'projects', 'investments'],
        'sysadmin'
      );

      // 2. Authenticated user WITHOUT per-user module grants MUST get 403 APP_ACCESS_DENIED across all 6 routers
      for (const p of sixModuleProbes) {
        const r = await fetch(`${base}${p.path}`, {
          method: p.method,
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: limitedCookie },
          ...(p.body ? { body: JSON.stringify(p.body) } : {}),
        });
        assert.equal(r.status, 403, `Expected 403 APP_ACCESS_DENIED for ungranted user on ${p.key}, got ${r.status}`);
        const b = await r.json();
        assert.equal(b.code, 'APP_ACCESS_DENIED');
      }

      // 3. Treasury: client-supplied governanceMode='PERSONAL_BOOK' & initiatedBy spoofing MUST be ignored
      const acctRes = await fetch(`${base}/treasury/api/v1/accounts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: makerCookie },
        body: JSON.stringify({
          bookId: sys.slug,
          name: 'Operating Bank',
          profileType: 'BUSINESS',
          accountType: 'OFFSET_MORTGAGE',
          openingBalanceCents: 0,
          openingDate: '2026-07-01',
        }),
      });
      assert.equal(acctRes.status, 201);
      const acct = (await acctRes.json()).account;

      const forgedOpening = await fetch(`${base}/treasury/api/v1/accounts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: makerCookie },
        body: JSON.stringify({
          bookId: sys.slug,
          name: 'Forged Opening Balance',
          profileType: 'BUSINESS',
          accountType: 'OFFSET_MORTGAGE',
          openingBalanceCents: 1000000,
          openingDate: '2026-07-01',
        }),
      });
      assert.equal(forgedOpening.status, 422);
      assert.equal((await forgedOpening.json()).code, 'TREASURY_OPENING_BALANCE_WORKFLOW_REQUIRED');

      const forgedCleared = await fetch(`${base}/treasury/api/v1/transactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: makerCookie },
        body: JSON.stringify({
          accountId: acct.id,
          txnType: 'RECEIPT',
          amountCents: 50000,
          postedDate: '2026-07-02',
          clearingStatus: 'CLEARED',
          allowCleared: true,
          emitOutboxEvent: true,
        }),
      });
      assert.equal(forgedCleared.status, 403);
      assert.equal((await forgedCleared.json()).code, 'BANK_EVIDENCE_REQUIRED');

      const payRes = await fetch(`${base}/treasury/api/v1/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: makerCookie },
        body: JSON.stringify({
          bookId: sys.slug,
          sourceAccountId: acct.id,
          beneficiaryName: 'Supplier Pty Ltd',
          amountCents: 50000,
          initiatedBy: 'spoofed.other.user',
          governanceMode: 'PERSONAL_BOOK', // attempted auto-approval bypass!
        }),
      });
      assert.equal(payRes.status, 201);
      const payment = (await payRes.json()).payment;
      assert.equal(payment.initiatedBy, 'alice.maker', 'initiatedBy must come strictly from req.user');
      assert.equal(payment.status, 'PENDING_APPROVAL', 'Client governanceMode override must NOT auto-approve in DUAL_DUTY_MAKER_CHECKER mode');

      // 4. Treasury: maker attempting self-approval by spoofing approverId in request body MUST be blocked (403)
      const spoofApprove = await fetch(`${base}/treasury/api/v1/payments/${payment.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: makerCookie },
        body: JSON.stringify({ approverId: 'bob.checker' }),
      });
      assert.equal(spoofApprove.status, 403, 'Self-approval with spoofed approverId must be rejected');

      // Legitimate checker session succeeds and records real authenticated approver
      const realApprove = await fetch(`${base}/treasury/api/v1/payments/${payment.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: checkerCookie },
        body: JSON.stringify({ approverId: 'someone.else' }),
      });
      assert.equal(realApprove.status, 200);
      assert.equal((await realApprove.json()).payment.approvedBy, 'bob.checker');

      // 5. Payables: maker attempting self-approval by spoofing preparedBy / approverId MUST be blocked (403)
      const batchRes = await fetch(`${base}/payables/api/v1/payment-batches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: makerCookie },
        body: JSON.stringify({ bookId: sys.slug, preparedBy: 'spoofed.user', totalCents: 25000 }),
      });
      assert.equal(batchRes.status, 422, 'Caller-supplied payment totals are rejected; a batch total must come from invoice-backed items.');
      const zeroBatchRes = await fetch(`${base}/payables/api/v1/payment-batches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: makerCookie },
        body: JSON.stringify({ bookId: sys.slug, preparedBy: 'spoofed.user' }),
      });
      assert.equal(zeroBatchRes.status, 201);
      const batch = (await zeroBatchRes.json()).batch;
      assert.equal(batch.preparedBy, 'alice.maker');

      const spoofBatchApprove = await fetch(`${base}/payables/api/v1/payment-batches/${batch.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: makerCookie },
        body: JSON.stringify({ approverId: 'bob.checker' }),
      });
      assert.equal(spoofBatchApprove.status, 403, 'A maker without batch-release capability cannot approve their own batch, even if the client supplies another approver identity.');
      const checkerEmptyBatchApprove = await fetch(`${base}/payables/api/v1/payment-batches/${batch.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: checkerCookie },
        body: JSON.stringify({ approverId: 'spoofed.other.user' }),
      });
      assert.equal(checkerEmptyBatchApprove.status, 409, 'An authorised releaser reaches the service, which rejects an empty batch.');
      const batchAfterRejectedApprove = await (await fetch(`${base}/payables/api/v1/payment-batches`, {
        headers: { 'X-Requested-With': 'fetch', Cookie: makerCookie },
      })).json();
      assert.equal(batchAfterRejectedApprove.batches.find((row) => row.id === batch.id).status, 'DRAFT');
    } finally {
      server.close();
      catalog.closeAll?.();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

