import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../../../src/models/catalog/catalog.js';
import { createApp } from '../../../src/app.js';
import { startHttpServer } from '../../helpers/http.js';

async function reqJson(base, method, urlPath, { cookie = '', body = null, headers: extra = {} } = {}) {
  const headers = { 'X-Requested-With': 'fetch', ...extra };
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

test('Layer 3 Integration: Payables P2P -> Entry.Books, Payroll 7-Step, Stock Consumables, and Tax Redraw Review Pack', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-layer3-'));
  let catalog = null;
  let app = null;
  let server = null;
  try {
    catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
  });
  const sys = catalog.createSystem(
    {
      name: 'Layer 3 Commercial Ops',
      slug: 'layer3-int',
      environment: 'prod',
      enabledModules: ['leases', 'loans', 'stock', 'payroll', 'payables', 'tax'],
      adminUser: {
        username: 'admin.l3',
        givenName: 'Admin',
        familyName: 'L3',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );
  const ctx = catalog.getSystemContext(sys.slug);
  ctx.auth.createUser({
    username: 'ops.l3',
    givenName: 'Chris',
    familyName: 'L3',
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
        username: 'ops.l3',
        password: 'OpsPassword123!',
        duty: 'operator',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    // 1. Entry.Payables: supplier -> PO -> receipt -> 3-way matched invoice -> outbox dispatch into Entry.Books
    const sup = await reqJson(base, 'POST', '/payables/api/v1/suppliers', {
      cookie,
      body: { bookId: sys.slug, legalName: 'The Aqua Filter Co Pty Ltd' },
    });
    assert.equal(sup.status, 201);

    const po = await reqJson(base, 'POST', '/payables/api/v1/purchase-orders', {
      cookie,
      body: { bookId: sys.slug, supplierId: sup.data.supplier.id, poNumber: 'PO-L3-1', subtotalCents: 50000, taxCents: 5000 },
    });
    assert.equal(po.status, 201);

    await reqJson(base, 'POST', '/payables/api/v1/receipts', {
      cookie,
      body: { bookId: sys.slug, purchaseOrderId: po.data.purchaseOrder.id, supplierId: sup.data.supplier.id, receivedCents: 55000 },
    });

    const inv = await reqJson(base, 'POST', '/payables/api/v1/invoices', {
      cookie,
      body: {
        bookId: sys.slug,
        supplierId: sup.data.supplier.id,
        purchaseOrderId: po.data.purchaseOrder.id,
        invoiceNumber: 'INV-00991',
        subtotalCents: 50000,
        taxCents: 5000,
        requireThreeWayMatch: true,
      },
    });
    assert.equal(inv.status, 201);
    assert.equal(inv.data.invoice.matchStatus, 'MATCHED');

    const apDisp = await reqJson(base, 'POST', '/payables/api/v1/outbox/dispatch', {
      cookie,
      body: { erpBooksBaseUrl: base },
    });
    assert.equal(apDisp.status, 200);
    assert.equal(apDisp.data.postedCount, 1);
    assert.ok(apDisp.data.results[0].journalEntryId > 0);

    // 2. Entry.Payroll: 7-step gross-to-net calculation & balanced GL lines
    const payCalc = await reqJson(base, 'POST', '/payroll/api/v1/gross-to-net/calculate', {
      cookie,
      body: {
        workerId: 'emp_l3',
        ordinaryEarningsCents: 350000,
        preTaxDeductionsCents: 50000,
        paygRateBps: 2000,
        superRateBps: 1200,
      },
    });
    assert.equal(payCalc.status, 200);
    assert.equal(payCalc.data.journalSynthesis.balanced, true);
    assert.equal(payCalc.data.employerSuperCents, 42000);

    // 3. Entry.Stock: consumable pack purchase, consumption, Running Low & Expiring Soon alerts
    const con = await reqJson(base, 'POST', '/stock/api/v1/consumables', {
      cookie,
      body: {
        bookId: sys.slug,
        name: 'Water Conditioner 500mL',
        packSizeUnits: 10,
        reorderPointUnits: 4,
      },
    });
    assert.equal(con.status, 201);
    await reqJson(base, 'POST', `/stock/api/v1/consumables/${con.data.item.id}/purchase`, {
      cookie,
      body: { packs: 1, totalCostCents: 8000, receivedDate: '2026-11-01', expiryDate: '2026-11-18' },
    });
    await reqJson(base, 'POST', `/stock/api/v1/consumables/${con.data.item.id}/consume`, {
      cookie,
      body: { units: 7, movementDate: '2026-11-10' },
    });
    const alerts = await reqJson(base, 'GET', `/stock/api/v1/consumables/alerts?bookId=${sys.slug}&asOfDate=2026-11-10&horizonDays=14`, { cookie });
    assert.equal(alerts.status, 200);
    assert.equal(alerts.data.runningLow.length, 1);
    assert.equal(alerts.data.expiringSoon.length, 1);

    // 4. Entry.Tax: loan redraw summary ingest, workpaper, SHA-256 review pack, and 423 LOCKED guard
    const tp = await reqJson(base, 'POST', '/tax/api/v1/periods', {
      cookie,
      body: { taxPeriodId: 'FY27_Q2_L3', bookId: sys.slug, periodType: 'QUARTERLY', startDate: '2026-10-01', endDate: '2026-12-31' },
    });
    assert.equal(tp.status, 201);

    const ing = await reqJson(base, 'POST', '/tax/api/v1/loan-interest-summaries/ingest', {
      cookie,
      headers: { 'Idempotency-Key': 'l3-tax-ing-1' },
      body: {
        bookId: sys.slug,
        facilityId: 'MORT-1',
        taxPeriodId: 'FY27_Q2_L3',
        totalAccruedInterestCents: 900000,
        purposeLots: [
          { amountCents: 40000000, purposeTag: 'DEDUCTIBLE_INCOME', isRedraw: false },
          { amountCents: 5000000, purposeTag: 'NON_DEDUCTIBLE_PRIVATE', isRedraw: true },
        ],
      },
    });
    assert.equal(ing.status, 201);
    assert.equal(ing.data.summary.deductibleInterestCents, 800000);

    const pack = await reqJson(base, 'POST', '/tax/api/v1/periods/FY27_Q2_L3/review-pack', {
      cookie,
      body: { evidenceDocIds: ['ev_l3_01'] },
    });
    assert.equal(pack.status, 201);
    assert.match(pack.data.reviewPack.packSha256, /^[0-9a-f]{64}$/);

    await reqJson(base, 'PATCH', '/tax/api/v1/periods/FY27_Q2_L3/status', { cookie, body: { status: 'LOCKED' } });
    const blocked = await reqJson(base, 'POST', '/tax/api/v1/loan-interest-summaries/ingest', {
      cookie,
      headers: { 'Idempotency-Key': 'l3-tax-ing-2' },
      body: { bookId: sys.slug, facilityId: 'MORT-2', taxPeriodId: 'FY27_Q2_L3', totalAccruedInterestCents: 10000, purposeLots: [] },
    });
    assert.equal(blocked.status, 423);
    assert.equal(blocked.data.code, 'TAX_PERIOD_LOCKED');
  } finally {
    try {
              await server?.close();
            } finally {
              try {
                        app?.erpApps?.payablesApp?.closeAll?.();
                      } finally {
                        try {
                                  app?.erpApps?.taxApp?.closeAll?.();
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
});
