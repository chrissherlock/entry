import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
import { createApp } from '../../../src/app.js';
import { startHttpServer } from '../../helpers/http.js';

async function reqJson(base, method, urlPath, { cookie = '', body = null } = {}) {
  const headers = { 'X-Requested-With': 'fetch' };
  if (cookie) headers.Cookie = cookie;
  if (body !== null) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers,
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

test('Layer 1 Integration: Dual-UI Shell Preferences + End-to-End Onboarding Cutover & Linked True-Up into Entry.Books', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-layer1-'));
  let catalog = null;
  let app = null;
  let server = null;
  try {
    catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
  });
  const sys = catalog.createSystem(
    {
      name: 'Layer 1 Household & Biz',
      slug: 'layer1-int',
      environment: 'prod',
      enabledModules: ['leases', 'loans'],
      adminUser: {
        username: 'admin.l1',
        givenName: 'Admin',
        familyName: 'L1',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );
  const ctx = catalog.getSystemContext(sys.slug);
  ctx.auth.createUser({
    username: 'ops.l1',
    givenName: 'Chris',
    familyName: 'Sherlock',
    password: 'OpsPassword123!',
    role: 'owner',
    allSystemsAccess: true,
  });

    app = createApp(catalog, { erpDataDir: tmpDir });
    server = await startHttpServer(app);
    const base = server.baseUrl;
    const loginRes = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'ops.l1',
        password: 'OpsPassword123!',
        duty: 'operator',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    // 1. Dual-UI Preferences: switch to SIMPLIFIED_PERSONAL (showAccountingDetails = false)
    const prefPut = await reqJson(base, 'PUT', '/api/v1/erp/ui-preferences', {
      cookie,
      body: { uiProfile: 'SIMPLIFIED_PERSONAL', showAccountingDetails: false },
    });
    assert.equal(prefPut.status, 200);
    assert.equal(prefPut.data.shellMode, 'PersonalShell');
    assert.equal(prefPut.data.terminology.equity, 'Net Worth');
    assert.equal(prefPut.data.terminology.chart_of_accounts, 'Accounts & Categories');
    assert.ok(Array.isArray(prefPut.data.starterCatalog) && prefPut.data.starterCatalog.length >= 4);

    const appsRes = await reqJson(base, 'GET', '/api/v1/erp/apps', { cookie });
    assert.equal(appsRes.status, 200);
    assert.equal(appsRes.data.uiPreferences.shellMode, 'PersonalShell');
    assert.equal(appsRes.data.apps.find((a) => a.key === 'leases').displayName, 'My Car & Novated Leases');

    // Escape hatch: toggle showAccountingDetails = true -> restores canonical accounting labels immediately
    const escapePut = await reqJson(base, 'PUT', '/api/v1/erp/ui-preferences', {
      cookie,
      body: { uiProfile: 'SIMPLIFIED_PERSONAL', showAccountingDetails: true },
    });
    assert.equal(escapePut.status, 200);
    assert.equal(escapePut.data.terminology.equity, 'Equity');

    // 2. Onboarding Discovery -> Staging -> Cutover -> Entry.Books Opening Journal -> Linked True-Up
    const bookRes = await reqJson(base, 'POST', '/api/v1/core/books', {
      cookie,
      body: { bookId: 'book_l1_home', name: 'Sherlock Household', profileMode: 'PERSONAL_BOOK' },
    });
    assert.equal(bookRes.status, 201);

    const startRes = await reqJson(base, 'POST', '/api/v1/core/onboarding/sessions', {
      cookie,
      body: { bookId: 'book_l1_home', bookProfile: 'PERSONAL' },
    });
    assert.equal(startRes.status, 201);
    assert.equal(startRes.data.session.onboardingState, 'DISCOVERY');
    assert.equal(startRes.data.scorecard.recommendation, 'RESEARCH_REQUIRED');

    // Confirm Pillar 1 anchors: $25,000 bank (VERIFIED) + $180,000 mortgage (ESTIMATED)
    await reqJson(base, 'POST', '/api/v1/core/onboarding/sessions/book_l1_home/items', {
      cookie,
      body: {
        promptKey: 'primary_bank_balance',
        confidenceStatus: 'VERIFIED',
        amountCents: 2500000,
        cadence: 'ONE_OFF',
      },
    });
    await reqJson(base, 'POST', '/api/v1/core/onboarding/sessions/book_l1_home/items', {
      cookie,
      body: {
        promptKey: 'home_loan_mortgage',
        confidenceStatus: 'ESTIMATED',
        amountCents: 18000000,
        cadence: 'FORTNIGHTLY',
      },
    });

    // Ingest 30 days of statements -> detects Netflix monthly pattern
    const stageRes = await reqJson(base, 'POST', '/api/v1/core/onboarding/sessions/book_l1_home/staging', {
      cookie,
      body: {
        transactions: [
          { txDate: '2026-10-01', merchant: 'Netflix AU', amountCents: -2299, category: 'streaming' },
          { txDate: '2026-11-01', merchant: 'Netflix AU', amountCents: -2299, category: 'streaming' },
        ],
      },
    });
    assert.equal(stageRes.status, 201);
    assert.equal(stageRes.data.session.onboardingState, 'CALIBRATING');
    assert.ok(stageRes.data.detectedPatterns.some((p) => p.merchant === 'NETFLIX AU'));

    // Commit Starter Cutover with Known-Gaps override -> posts balanced opening journal to Entry.Books!
    const cutRes = await reqJson(base, 'POST', '/api/v1/core/onboarding/sessions/book_l1_home/cutover', {
      cookie,
      body: { cutoverDate: '2026-12-01', allowKnownGapsOverride: true },
    });
    assert.equal(cutRes.status, 201);
    assert.equal(cutRes.data.session.onboardingState, 'LIVE');
    assert.ok(Number(cutRes.data.openingBaseline.openingJournalId) > 0, 'Expected real Entry.Books opening journal ID');

    // Verify Post-Cutover Refinement Queue has the estimated mortgage item
    const refList = await reqJson(base, 'GET', '/api/v1/core/onboarding/sessions/book_l1_home/refinements', { cookie });
    assert.equal(refList.status, 200);
    const mortgageRef = refList.data.refinements.find((r) => r.targetEntityRef === 'home_loan_mortgage');
    assert.ok(mortgageRef);

    // Resolve mortgage estimate ($180,000 -> $181,200) -> posts linked Opening Balance Adjustment journal to Entry.Books!
    const resolveRes = await reqJson(
      base,
      'POST',
      `/api/v1/core/onboarding/sessions/book_l1_home/refinements/${mortgageRef.baselineItemId}/resolve`,
      {
        cookie,
        body: {
          confirmedAmountCents: 18120000,
          effectiveDate: '2026-12-10',
          notes: 'Matched lender statement',
        },
      }
    );
    assert.equal(resolveRes.status, 200);
    assert.equal(resolveRes.data.deltaCents, 120000);
    assert.ok(Number(resolveRes.data.trueUpJournalId) > 0, 'Expected real Entry.Books true-up journal ID');
    assert.equal(resolveRes.data.item.confidenceStatus, 'VERIFIED');

    // Verify Entry.Core audit hash chain is intact
    const auditVerify = await reqJson(base, 'GET', '/api/v1/core/audit-log/verify?book_id=book_l1_home', { cookie });
    assert.equal(auditVerify.status, 200);
    assert.equal(auditVerify.data.valid, true);
  } finally {
    try {
              await server?.close();
            } finally {
              try {
                        app?.erpApps?.closeIdentityDb?.();
                      } finally {
                        try {
                                  await catalog?.closeAll();
                                } finally {
                                  fs.rmSync(tmpDir, { recursive: true, force: true });
                                }
                      }
            }
  }
});
