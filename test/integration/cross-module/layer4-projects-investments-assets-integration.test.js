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

test('Layer 4 Integration: Projects WBS/CapEx Gate, Investments Stage 1 MVP FIFO/Tie-Out, and Assets Register -> Entry.Books', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-layer4-'));
  let catalog = null;
  let app = null;
  let server = null;
  try {
    catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
  });
  const sys = catalog.createSystem(
    {
      name: 'Layer 4 Projects & Wealth',
      slug: 'layer4-int',
      environment: 'prod',
      enabledModules: ['leases', 'loans', 'projects', 'investments', 'assets'],
      adminUser: {
        username: 'admin.l4',
        givenName: 'Admin',
        familyName: 'L4',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );
  const ctx = catalog.getSystemContext(sys.slug);
  ctx.auth.createUser({
    username: 'ops.l4',
    givenName: 'Chris',
    familyName: 'L4',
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
        username: 'ops.l4',
        password: 'OpsPassword123!',
        duty: 'operator',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    // 1. Entry.Projects: hybrid CapEx project -> approve AASB 138 gate -> record cost -> dispatch to Entry.Books
    const prj = await reqJson(base, 'POST', '/projects/api/v1/projects', {
      cookie,
      body: { bookId: sys.slug, projectCode: '26-L4', name: 'Solar Fit-Out', accountingTrack: 'INTERNAL_CAPEX', budgetTotalCents: 2000000 },
    });
    assert.equal(prj.status, 201);

    const wbs = await reqJson(base, 'POST', `/projects/api/v1/projects/${prj.data.project.id}/wbs`, {
      cookie,
      body: { wbsCode: '1.1', name: 'Panel Installation', costTreatment: 'EXPENSE_IMMEDIATE', capitalizationGateStatus: 'RESEARCH_EXPENSE', baselineBudgetCents: 2000000 },
    });
    assert.equal(wbs.status, 201);

    await reqJson(base, 'POST', `/projects/api/v1/wbs/${wbs.data.wbs.id}/approve-capex-gate`, {
      cookie,
      body: { notes: 'Approved for CapEx' },
    });

    const cost = await reqJson(base, 'POST', `/projects/api/v1/projects/${prj.data.project.id}/costs`, {
      cookie,
      body: { wbsElementId: wbs.data.wbs.id, costType: 'S', amountCents: 1200000, description: 'Solar panels installed' },
    });
    assert.equal(cost.status, 201);
    assert.equal(cost.data.effectiveTreatment, 'CAPITALIZE_TO_CIP');

    const prjDisp = await reqJson(base, 'POST', '/projects/api/v1/outbox/dispatch', {
      cookie,
      body: { erpBooksBaseUrl: base },
    });
    assert.equal(prjDisp.status, 200);
    assert.equal(prjDisp.data.postedCount, 1);

    // 2. Entry.Assets: commission the $12,000 CIP into Fixed Assets -> run monthly depreciation -> dispatch to Entry.Books
    const fa = await reqJson(base, 'POST', '/assets/api/v1/assets', {
      cookie,
      body: {
        bookId: sys.slug,
        name: 'Rooftop Solar Array',
        costCents: 1200000,
        usefulLifeMonths: 60,
        sourceProjectId: prj.data.project.id,
      },
    });
    assert.equal(fa.status, 201);

    const dep = await reqJson(base, 'POST', `/assets/api/v1/assets/${fa.data.asset.id}/depreciate`, {
      cookie,
      body: { periodDate: '2026-11-30' },
    });
    assert.equal(dep.status, 201);
    assert.equal(dep.data.depreciationCents, 20000);

    const faDisp = await reqJson(base, 'POST', '/assets/api/v1/outbox/dispatch', {
      cookie,
      body: { erpBooksBaseUrl: base },
    });
    assert.equal(faDisp.status, 200);
    assert.equal(faDisp.data.postedCount, 2);

    // 3. Entry.Investments Stage 1 MVP: buy ETF -> FIFO sell -> dispatch to Entry.Books -> control-reconciliation 1.1
    const sec = await reqJson(base, 'POST', '/investments/api/v1/securities', {
      cookie,
      body: { bookId: sys.slug, ticker: 'VGS', name: 'Vanguard Global ETF', assetClass: 'ETF' },
    });
    assert.equal(sec.status, 201);

    const buy = await reqJson(base, 'POST', '/investments/api/v1/trades/buy', {
      cookie,
      body: { bookId: sys.slug, securityId: sec.data.security.id, units: '10', unitPrice: '100', feeCents: 1000, tradeDate: '2026-11-01' },
    });
    assert.equal(buy.status, 201);

    const sell = await reqJson(base, 'POST', '/investments/api/v1/trades/sell', {
      cookie,
      body: { bookId: sys.slug, securityId: sec.data.security.id, units: '4', unitPrice: '125', feeCents: 1000, tradeDate: '2026-11-15' },
    });
    assert.equal(sell.status, 201);
    assert.equal(sell.data.realizedGainCents, 8600); // $490 net proceeds - $404 cost = $86.00

    const invDisp = await reqJson(base, 'POST', '/investments/api/v1/outbox/dispatch', {
      cookie,
      body: { erpBooksBaseUrl: base },
    });
    assert.equal(invDisp.status, 200);
    assert.equal(invDisp.data.postedCount, 2);

    const invRecon = await reqJson(base, 'GET', '/investments/api/v1/reconciliation/control-balances?asOf=2026-11-30', { cookie });
    assert.equal(invRecon.status, 200);
    assert.equal(invRecon.data.moduleKey, 'entry.investments');
    assert.equal(invRecon.data.balances[0].subledgerBalanceCents, 60600);
  } finally {
    try {
              await server?.close();
            } finally {
              try {
                        app?.erpApps?.projectsApp?.closeAll?.();
                      } finally {
                        try {
                                  app?.erpApps?.investmentsApp?.closeAll?.();
                                } finally {
                                  try {
                                            app?.erpApps?.assetsApp?.closeAll?.();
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
                      }
            }
  }
});
