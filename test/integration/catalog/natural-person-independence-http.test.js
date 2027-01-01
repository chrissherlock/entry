import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';

test('#1069 AC-01.1/AC-01.2: ERP API binds natural persons, collapses identities and enforces external reviewer boundaries', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-natural-person-1069-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });
  const sys = catalog.createSystem(
    {
      name: 'Natural Person Controls',
      slug: 'natural-person-controls',
      environment: 'prod',
      adminUser: {
        username: 'admin.np',
        givenName: 'Ada',
        familyName: 'Admin',
        password: 'AdminPassword123!',
        adminPassword: 'AdminDutyPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );
  const ctx = catalog.getSystemContext(sys.slug);
  ctx.auth.createUser({
    username: 'ada.admin',
    givenName: 'Ada',
    familyName: 'Admin',
    password: 'AdaOpsPassword123!',
    role: 'viewer',
    allAppsAccess: true,
    hasAdminDuty: true,
    adminRole: 'admin',
    adminPassword: 'AdminDutyPassword123!',
  });
  const app = createApp(catalog, { erpDataDir: tmpDir, disableRateLimit: true, disableAuthLockout: true });
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await catalog.closeAll?.();
  });

  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'ada.admin',
      password: 'AdminDutyPassword123!',
      duty: 'admin',
      systemSlug: sys.slug,
    }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const headers = { 'Content-Type': 'application/json', Cookie: cookie };

  for (const binding of [
    { naturalPersonId: 'person-alice', identityType: 'login', identityRef: 'alice.login' },
    { naturalPersonId: 'person-alice', identityType: 'service_principal', identityRef: 'alice-bot' },
    { naturalPersonId: 'person-bob', identityType: 'login', identityRef: 'bob.login' },
  ]) {
    const res = await fetch(`${base}/api/v1/erp/natural-person-bindings`, {
      method: 'POST', headers, body: JSON.stringify(binding),
    });
    assert.equal(res.status, 201, await res.text());
  }

  const shared = await fetch(`${base}/api/v1/erp/shared-credentials`, {
    method: 'POST', headers, body: JSON.stringify({ credentialRef: 'shared-root-login', reason: 'shared office login' }),
  });
  assert.equal(shared.status, 201);

  const samePerson = await fetch(`${base}/api/v1/erp/natural-person-independence/evaluate`, {
    method: 'POST', headers,
    body: JSON.stringify({ actors: ['login:alice.login', 'service_principal:alice-bot'] }),
  });
  assert.equal(samePerson.status, 200);
  const sameBody = await samePerson.json();
  assert.equal(sameBody.result.independent, false);
  assert.equal(sameBody.result.code, 'SAME_NATURAL_PERSON');

  const sharedCheck = await fetch(`${base}/api/v1/erp/natural-person-independence/evaluate`, {
    method: 'POST', headers,
    body: JSON.stringify({ actors: ['login:alice.login', 'login:bob.login'], sharedCredentialRefs: ['login:bob.login'] }),
  });
  const sharedBody = await sharedCheck.json();
  assert.equal(sharedBody.result.independent, false);
  assert.equal(sharedBody.result.code, 'SHARED_CREDENTIAL_REJECTED');

  const contract = {
    externalPartyId: 'external-accountant-01',
    partyKind: 'external_accountant',
    accountableOrganisation: 'Northwind Accounting Pty Ltd',
    namedContact: 'Jane Accountant',
    engagementScope: ['payroll-change:review', 'payroll-clearing:reconcile'],
    independentReviewScope: ['payroll-change:review', 'payroll-clearing:reconcile'],
    minimumAccessBoundary: ['payroll-change:review', 'payroll-clearing:reconcile'],
    conflictDisclosures: [],
    reviewFrequencyOrTrigger: 'Monthly',
    evidenceReturned: ['signed reconciliation pack'],
    escalationRoute: 'Owner via secure email',
    processedActivities: ['payroll-change:review'],
  };
  const created = await fetch(`${base}/api/v1/erp/external-party-contracts`, {
    method: 'POST', headers, body: JSON.stringify(contract),
  });
  assert.equal(created.status, 201, await created.text());

  // Outsourced processor self-review fails independence at the API boundary.
  const selfReview = await fetch(`${base}/api/v1/erp/external-party-contracts/external-accountant-01/independence`, {
    method: 'POST', headers, body: JSON.stringify({ reviewActivity: 'payroll-change:review' }),
  });
  assert.equal(selfReview.status, 403);
  assert.equal((await selfReview.json()).result.code, 'OUTSOURCED_PROCESSING_SELF_REVIEW');

  // Independent month-end review succeeds for non-processed scoped activity.
  const otherReview = await fetch(`${base}/api/v1/erp/external-party-contracts/external-accountant-01/independence`, {
    method: 'POST', headers,
    body: JSON.stringify({ reviewScope: ['payroll-clearing:reconcile'] }),
  });
  assert.equal(otherReview.status, 200); // payroll-clearing:reconcile not in processedActivities

  // Payroll approval/release authority is denied at the API boundary.
  const approve = await fetch(`${base}/api/v1/erp/external-party-contracts/external-accountant-01/authorize`, {
    method: 'POST', headers, body: JSON.stringify({ action: 'payroll:approve' }),
  });
  assert.equal(approve.status, 403);
  assert.equal((await approve.json()).result.code, 'EXTERNAL_REVIEWER_AUTHORITY_FORBIDDEN');
  const release = await fetch(`${base}/api/v1/erp/external-party-contracts/external-accountant-01/authorize`, {
    method: 'POST', headers, body: JSON.stringify({ action: 'payroll:release' }),
  });
  assert.equal(release.status, 403);

  // Allowed scoped review action succeeds; out-of-scope action is denied.
  const allowed = await fetch(`${base}/api/v1/erp/external-party-contracts/external-accountant-01/authorize`, {
    method: 'POST', headers, body: JSON.stringify({ action: 'payroll-change:review' }),
  });
  assert.equal(allowed.status, 200);
  const outOfScope = await fetch(`${base}/api/v1/erp/external-party-contracts/external-accountant-01/authorize`, {
    method: 'POST', headers, body: JSON.stringify({ action: 'supplier:edit' }),
  });
  assert.equal(outOfScope.status, 403);
  assert.equal((await outOfScope.json()).result.code, 'ACCESS_OUTSIDE_MINIMUM_BOUNDARY');

  // Engagement alone is insufficient for review completion.
  const notCompleted = await fetch(`${base}/api/v1/erp/external-party-contracts/external-accountant-01/review-completion`, {
    method: 'POST', headers, body: JSON.stringify({ evidence: null }),
  });
  assert.equal(notCompleted.status, 409);
  assert.equal((await notCompleted.json()).result.code, 'REVIEW_NOT_COMPLETED');

  const completed = await fetch(`${base}/api/v1/erp/external-party-contracts/external-accountant-01/review-completion`, {
    method: 'POST', headers,
    body: JSON.stringify({
      evidence: {
        completed: true,
        completedAt: '2027-01-01T00:00:00Z',
        reviewerContact: 'Jane Accountant',
        evidenceReference: 'review-pack-2026-12',
        scope: ['payroll-clearing:reconcile'],
      },
    }),
  });
  assert.equal(completed.status, 200);
  assert.equal((await completed.json()).result.code, 'EXTERNAL_REVIEW_COMPLETED');
});
