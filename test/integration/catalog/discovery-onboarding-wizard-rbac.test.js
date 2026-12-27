import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';

describe('Discovery & Onboarding Wizard — Per-Module RBAC & Calibration HTTP Tests', () => {
  it('filters Discovery items by erp.db module grants, blocks unauthorized module writes & cutover, and supports post-cutover module calibration', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-disc-rbac-'));
    const catalog = createCatalog(tmpDir, {
      initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
      disableTraceStore: true,
      withCoreCurrencyProvisioner: true,
    });

    const sys = catalog.createSystem(
      {
        name: 'Discovery Co',
        currency: 'AUD',
        environment: 'prod',
        initialAdmin: {
          username: 'owner.admin',
          givenName: 'Alex',
          familyName: 'Owner',
          password: 'OwnerAdminPassword123!',
          adminRole: 'admin',
        },
      },
      'sysadmin'
    );

    const ctx = catalog.getSystemContext(sys.slug);
    // Create an Operational-Duty Business Owner who can run Discovery and commit Starter Cutover
    ctx.auth.createUser({
      username: 'owner.op',
      givenName: 'Alex',
      familyName: 'Owner',
      password: 'OwnerOpPassword123!',
      role: 'owner',
      hasAdminDuty: false,
      allSystemsAccess: true,
      allAppsAccess: true,
    });
    // Create a Lease Specialist who ONLY has leases: operator and books: viewer (no treasury, no payroll, no cutover)
    const leaseUser = ctx.auth.createUser({
      username: 'lease.spec',
      givenName: 'Casey',
      familyName: 'Lease',
      password: 'LeasePassword123!',
      role: 'viewer',
      hasAdminDuty: false,
      allSystemsAccess: true,
      allAppsAccess: false,
      allowedAppKeys: ['entry', 'leases'],
    });
    ctx.erpStore.setUserGrants(
      leaseUser.id,
      {
        isErpAdmin: false,
        modules: {
          books: { operationalRole: 'viewer', domainRole: '' },
          leases: { operationalRole: 'operator', domainRole: '' },
          treasury: { operationalRole: 'none', domainRole: '' },
          payroll: { operationalRole: 'none', domainRole: '' },
        },
        enforceSod: false,
      },
      'system'
    );

    const app = createApp(catalog, { erpDataDir: tmpDir });
    const server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      // Login as Business Owner (Operational Duty)
      const ownerLogin = await fetch(`${base}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'owner.op',
          password: 'OwnerOpPassword123!',
          duty: 'operator',
          systemSlug: sys.slug,
        }),
      });
      assert.equal(ownerLogin.status, 200);
      const ownerCookie = ownerLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
      const ownerHdrs = { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: ownerCookie };

      // Login as Lease Specialist
      const leaseLogin = await fetch(`${base}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'lease.spec',
          password: 'LeasePassword123!',
          duty: 'operator',
          systemSlug: sys.slug,
        }),
      });
      assert.equal(leaseLogin.status, 200);
      const leaseCookie = leaseLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
      const leaseHdrs = { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Cookie: leaseCookie };

      // 1. Check onboarding status before session starts
      const statusBefore = await (
        await fetch(`${base}/api/v1/core/onboarding/status?bookId=${sys.slug}`, { headers: { Cookie: ownerCookie } })
      ).json();
      assert.equal(statusBefore.state, 'NOT_STARTED');
      assert.equal(statusBefore.isEmptyBooks, true);
      assert.equal(statusBefore.canCommitCutover, true);

      // 2. Owner starts Discovery session (PERSONAL)
      const startRes = await fetch(`${base}/api/v1/core/onboarding/sessions`, {
        method: 'POST',
        headers: ownerHdrs,
        body: JSON.stringify({ bookId: sys.slug, bookProfile: 'PERSONAL' }),
      });
      assert.equal(startRes.status, 201);

      // 3. Lease Specialist views session: sees ONLY books + leases items (treasury & payroll are hidden!)
      const leaseView = await (
        await fetch(`${base}/api/v1/core/onboarding/sessions/${sys.slug}`, { headers: { Cookie: leaseCookie } })
      ).json();
      assert.equal(leaseView.canCommitCutover, false);
      assert.ok(leaseView.items.every((it) => ['books', 'leases'].includes(it.moduleKey)));
      assert.ok(!leaseView.items.some((it) => it.moduleKey === 'treasury' || it.moduleKey === 'payroll'));

      // 4. Lease Specialist CANNOT upsert a Treasury item (403 MODULE_DISCOVERY_FORBIDDEN)
      const forbiddenItem = await fetch(`${base}/api/v1/core/onboarding/sessions/${sys.slug}/items`, {
        method: 'POST',
        headers: leaseHdrs,
        body: JSON.stringify({
          promptKey: 'primary_bank_balance',
          title: 'Primary Bank',
          category: 'cash_anchors',
          accountClass: 'asset',
          impactTier: 'BLOCKING_ANCHOR',
          confidenceStatus: 'VERIFIED',
          amountCents: 2500000,
          cadence: 'ONE_OFF',
          targetModule: 'entry.treasury',
        }),
      });
      assert.equal(forbiddenItem.status, 403);
      assert.equal((await forbiddenItem.json()).code, 'MODULE_DISCOVERY_FORBIDDEN');

      // 5. Lease Specialist CAN upsert a Lease item
      const allowedLeaseItem = await fetch(`${base}/api/v1/core/onboarding/sessions/${sys.slug}/items`, {
        method: 'POST',
        headers: leaseHdrs,
        body: JSON.stringify({
          promptKey: 'novated_car_lease',
          title: 'Novated Car Lease',
          category: 'vehicles',
          accountClass: 'liability',
          impactTier: 'MINOR_OPTIONAL',
          confidenceStatus: 'VERIFIED',
          amountCents: 1800000,
          cadence: 'ANNUAL',
          targetModule: 'entry.lease',
        }),
      });
      assert.equal(allowedLeaseItem.status, 200);

      // 6. Lease Specialist CANNOT commit Starter Cutover (403 CUTOVER_PERMISSION_REQUIRED)
      const forbiddenCutover = await fetch(`${base}/api/v1/core/onboarding/sessions/${sys.slug}/cutover`, {
        method: 'POST',
        headers: leaseHdrs,
        body: JSON.stringify({ cutoverDate: '2026-07-01', allowKnownGapsOverride: true }),
      });
      assert.equal(forbiddenCutover.status, 403);
      assert.equal((await forbiddenCutover.json()).code, 'CUTOVER_PERMISSION_REQUIRED');

      // 7. Owner fills both blocking anchors (primary bank + home loan) & commits Starter Cutover
      await fetch(`${base}/api/v1/core/onboarding/sessions/${sys.slug}/items`, {
        method: 'POST',
        headers: ownerHdrs,
        body: JSON.stringify({
          promptKey: 'primary_bank_balance',
          title: 'Primary Bank',
          category: 'cash_anchors',
          accountClass: 'asset',
          impactTier: 'BLOCKING_ANCHOR',
          confidenceStatus: 'VERIFIED',
          amountCents: 5000000,
          cadence: 'ONE_OFF',
          targetModule: 'entry.treasury',
        }),
      });
      await fetch(`${base}/api/v1/core/onboarding/sessions/${sys.slug}/items`, {
        method: 'POST',
        headers: ownerHdrs,
        body: JSON.stringify({
          promptKey: 'home_loan_mortgage',
          title: 'Home Loan Mortgage',
          category: 'debt_anchors',
          accountClass: 'liability',
          impactTier: 'BLOCKING_ANCHOR',
          confidenceStatus: 'VERIFIED',
          amountCents: 30000000,
          cadence: 'FORTNIGHTLY',
          targetModule: 'entry.loan',
        }),
      });
      const cutoverRes = await fetch(`${base}/api/v1/core/onboarding/sessions/${sys.slug}/cutover`, {
        method: 'POST',
        headers: ownerHdrs,
        body: JSON.stringify({ cutoverDate: '2026-07-01', allowKnownGapsOverride: true }),
      });
      const cutoverText = await cutoverRes.text();
      assert.equal(cutoverRes.status, 201, cutoverText);

      // 8. Post-cutover module calibration for a newly enabled module (e.g., investments from $0.00)
      const calRes = await fetch(`${base}/api/v1/core/onboarding/sessions/${sys.slug}/module-calibrate`, {
        method: 'POST',
        headers: ownerHdrs,
        body: JSON.stringify({ moduleKey: 'investments', startFromZero: true }),
      });
      assert.equal(calRes.status, 201);
      const calBody = await calRes.json();
      assert.equal(calBody.calibrated, true);
      assert.equal(calBody.moduleKey, 'investments');
    } finally {
      server.close();
      catalog.closeAll?.();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

