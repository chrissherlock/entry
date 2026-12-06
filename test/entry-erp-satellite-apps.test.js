import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCatalog } from '../src/models/catalog/catalog.js';
import { createApp } from '../src/app.js';

test('Entry.ERP Satellite Apps (Entry.Loan, Entry.Stock, Entry.Pay): isolated SQLite DBs, lossless migration, and Entry financial authority', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-erp-satellites-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
  });

  const sys = catalog.createSystem(
    {
      name: 'ERP Satellite Books',
      slug: 'satellites-prod',
      environment: 'prod',
      adminUser: {
        username: 'admin.erp',
        givenName: 'ERP',
        familyName: 'Admin',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );

  const ctx = catalog.getSystemContext(sys.slug);
  ctx.auth.createUser({
    username: 'ops.user',
    givenName: 'ERP',
    familyName: 'Operator',
    password: 'OperatorPassword123!',
    role: 'owner',
    allSystemsAccess: true,
  });
  const ownerUser = ctx.auth.listUsers().find((u) => u.username === 'ops.user');

  const ledger = ctx.ledger.resolveLedger();
  const accounts = ctx.ledger.listAccounts(ledger.id);
  const cashAcc = accounts.find((a) => a.type === 'asset');
  const expAcc = accounts.find((a) => a.type === 'expense');
  const liabAcc = accounts.find((a) => a.type === 'liability') ||
    ctx.ledger.createAccount({ code: '2900', name: 'Test Loan Liability', type: 'liability' }, ledger.id);
  const invAssetAcc = ctx.ledger.createAccount({ code: '1250', name: 'Merchandise Inventory', type: 'asset' }, ledger.id);
  const taxPayableAcc = ctx.ledger.createAccount({ code: '2210', name: 'PAYG Tax Payable', type: 'liability' }, ledger.id);

  // 1. Seed legacy operational rows inside Entry's SQLite DB BEFORE first open of satellite apps
  const legacyFacility = ctx.loanAudit.createFacility(ledger.id, {
    name: 'Legacy Home Loan',
    loanAccountId: liabAcc.id,
    interestExpenseAccountId: expAcc.id,
  });
  ctx.loanAudit.addRatePeriod(ledger.id, legacyFacility.id, {
    effectiveDate: '2026-01-01',
    annualRatePct: 6.15,
    rateType: 'variable',
  });

  const legacyItem = ctx.inventory.createInventoryItem({
    sku: 'SKU-LEGACY-01',
    name: 'Legacy Widget',
    costingMethod: 'fifo',
    inventoryAccountId: invAssetAcc.id,
    cogsAccountId: expAcc.id,
  }, ledger.id, ownerUser);

  const legacyPayroll = ctx.payroll.createPayrollRun({
    payPeriodStart: '2026-01-01',
    payPeriodEnd: '2026-01-14',
    payDate: '2026-01-15',
    description: 'Legacy Jan Fortnight',
    cashAccountId: cashAcc.id,
    wagesExpenseAccountId: expAcc.id,
    taxPayableAccountId: taxPayableAcc.id,
    lines: [{ employeeName: 'Alice Legacy', grossCents: 200000, employerTaxCents: 0, taxWithheldCents: 40000, superBenefitCents: 0 }],
  }, ledger.id, ownerUser);
  assert.ok(legacyPayroll.journalEntry.id > 0);

  const app = createApp(catalog, { erpDataDir: tmpDir });
  const server = app.listen(0);
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // Verify Entry.ERP registry lists all 5 active apps
    const regRes = await fetch(`${base}/api/v1/erp/apps`);
    assert.equal(regRes.status, 200);
    const regBody = await regRes.json();
    for (const key of ['entry', 'leases', 'loans', 'stock', 'payroll']) {
      const found = regBody.apps.find((a) => a.key === key);
      assert.ok(found, `Expected ${key} in Entry.ERP registry`);
      assert.equal(found.status, 'active');
    }

    // Authenticate as Operator
    const loginRes = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'ops.user',
        password: 'OperatorPassword123!',
        duty: 'operator',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    // --- Entry.Loan (/loans) ---
    const loanHtml = await fetch(`${base}/loans/`);
    assert.equal(loanHtml.status, 200);
    assert.match(await loanHtml.text(), /Entry\.Loan/);

    const loanStatus = await (await fetch(`${base}/loans/api/v1/status`, { headers: { Cookie: cookie } })).json();
    assert.equal(loanStatus.isolatedDatabase, true);
    assert.equal(loanStatus.migration.migratedRows, 2); // 1 facility + 1 rate period
    assert.ok(fs.existsSync(path.join(tmpDir, 'apps', 'loans', `${sys.slug}.db`)));

    const loanList = await (await fetch(`${base}/loans/api/v1/facilities`, { headers: { Cookie: cookie } })).json();
    assert.equal(loanList.facilities.length, 1);
    assert.equal(loanList.facilities[0].name, 'Legacy Home Loan');

    const recomputeRes = await fetch(`${base}/loans/api/v1/facilities/${legacyFacility.id}/recompute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ startDate: '2026-01-01', endDate: '2026-01-05' }),
    });
    assert.equal(recomputeRes.status, 200);
    const recomputeBody = await recomputeRes.json();
    assert.equal(recomputeBody.rows.length, 5);

    // --- Entry.Stock (/stock) ---
    const stockHtml = await fetch(`${base}/stock/`);
    assert.equal(stockHtml.status, 200);
    assert.match(await stockHtml.text(), /Entry\.Stock/);

    const stockStatus = await (await fetch(`${base}/stock/api/v1/status`, { headers: { Cookie: cookie } })).json();
    assert.equal(stockStatus.isolatedDatabase, true);
    assert.equal(stockStatus.migration.migratedRows, 1); // 1 inventory item
    assert.ok(fs.existsSync(path.join(tmpDir, 'apps', 'stock', `${sys.slug}.db`)));

    const purchaseRes = await fetch(`${base}/stock/api/v1/items/${legacyItem.id}/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        movementDate: '2026-01-20',
        quantity: 10,
        unitCost: '25.00',
        offsetAccountId: cashAcc.id,
        notes: 'Stocked via Entry.Stock',
      }),
    });
    assert.equal(purchaseRes.status, 201);
    const purchaseBody = await purchaseRes.json();
    assert.equal(purchaseBody.item.quantityOnHand, 10);
    assert.ok(purchaseBody.journalEntry.id > 0);
    // Entry's legacy inventory_items row was NOT mutated (operational state lives in stock.db)
    const legacyQtyInEntry = ctx.db
      .prepare('SELECT quantity_on_hand AS qty FROM inventory_items WHERE id = ?')
      .get(legacyItem.id).qty;
    assert.equal(legacyQtyInEntry, 0);
    // Entry's authoritative ledger DID record the balanced financial journal entry
    const postedInvJe = ctx.db
      .prepare('SELECT id FROM journal_entries WHERE id = ?')
      .get(purchaseBody.journalEntry.id);
    assert.ok(postedInvJe);

    // --- Entry.Pay (/payroll) ---
    const payHtml = await fetch(`${base}/payroll/`);
    assert.equal(payHtml.status, 200);
    assert.match(await payHtml.text(), /Entry\.Pay/);

    const payStatus = await (await fetch(`${base}/payroll/api/v1/status`, { headers: { Cookie: cookie } })).json();
    assert.equal(payStatus.isolatedDatabase, true);
    assert.equal(payStatus.migration.migratedRows, 2); // 1 payroll run + 1 payroll line
    assert.ok(fs.existsSync(path.join(tmpDir, 'apps', 'payroll', `${sys.slug}.db`)));

    const runRes = await fetch(`${base}/payroll/api/v1/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        payPeriodStart: '2026-01-15',
        payPeriodEnd: '2026-01-28',
        payDate: '2026-01-29',
        description: 'Entry.Pay Second Fortnight',
        cashAccountId: cashAcc.id,
        wagesExpenseAccountId: expAcc.id,
        taxPayableAccountId: taxPayableAcc.id,
        lines: [{ employeeName: 'Bob Satellite', grossCents: 300000, employerTaxCents: 0, taxWithheldCents: 60000, superBenefitCents: 0 }],
      }),
    });
    assert.equal(runRes.status, 201);
    const runBody = await runRes.json();
    assert.ok(runBody.journalEntry.id > 0);
    // Entry's legacy payroll_runs still has only the 1 original run, while Entry.Pay has 2
    const legacyRunsInEntry = ctx.db.prepare('SELECT COUNT(*) AS c FROM payroll_runs').get().c;
    assert.equal(legacyRunsInEntry, 1);
    const runsFromApp = await (await fetch(`${base}/payroll/api/v1/runs`, { headers: { Cookie: cookie } })).json();
    assert.equal(runsFromApp.runs.length, 2);
    // Entry's authoritative ledger DID record the balanced payroll journal entry
    const postedPayJe = ctx.db
      .prepare('SELECT id FROM journal_entries WHERE id = ?')
      .get(runBody.journalEntry.id);
    assert.ok(postedPayJe);
  } finally {
    server.close();
    app.erpApps?.leaseApp?.closeAll?.();
    app.erpApps?.loanApp?.closeAll?.();
    app.erpApps?.stockApp?.closeAll?.();
    app.erpApps?.payrollApp?.closeAll?.();
    catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Entry.ERP Per-App User Entitlements: restricted app access, 403 enforcement, filtered /api/v1/erp/apps, and audited grants', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-erp-app-access-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
  });

  const sys = catalog.createSystem(
    {
      name: 'App Access Books',
      slug: 'app-access-prod',
      environment: 'prod',
      adminUser: {
        username: 'admin.erp',
        givenName: 'ERP',
        familyName: 'Admin',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );

  const ctx = catalog.getSystemContext(sys.slug);
  ctx.auth.createUser({
    username: 'admin.erp',
    givenName: 'ERP',
    familyName: 'Admin',
    password: 'AdminPassword123!',
    role: 'admin',
    adminRole: 'admin',
    adminPassword: 'AdminDutyPassword123!',
  });
  const stockOnlyUser = ctx.auth.createUser({
    username: 'stock.clerk',
    givenName: 'Sam',
    familyName: 'Stock',
    password: 'StockPassword123!',
    role: 'owner',
    allSystemsAccess: true,
    allAppsAccess: false,
    allowedAppKeys: ['entry', 'stock'],
  });
  assert.equal(stockOnlyUser.allAppsAccess, false);
  assert.deepEqual(stockOnlyUser.allowedAppKeys, ['entry', 'stock']);

  const app = createApp(catalog, { erpDataDir: tmpDir });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // Sign in as stock-only operator
    const opLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'stock.clerk',
        password: 'StockPassword123!',
        duty: 'operator',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(opLogin.status, 200);
    const opCookie = opLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    // /api/v1/erp/apps reflects per-user allowed flags
    const appsRes = await fetch(`${base}/api/v1/erp/apps`, { headers: { Cookie: opCookie } });
    const appsBody = await appsRes.json();
    const byKey = new Map(appsBody.apps.map((a) => [a.key, a]));
    assert.equal(byKey.get('entry').allowed, true);
    assert.equal(byKey.get('stock').allowed, true);
    assert.equal(byKey.get('leases').allowed, false);
    assert.equal(byKey.get('loans').allowed, false);
    assert.equal(byKey.get('payroll').allowed, false);

    // Allowed app succeeds, denied apps return 403 APP_ACCESS_DENIED
    assert.equal((await fetch(`${base}/stock/api/v1/status`, { headers: { Cookie: opCookie } })).status, 200);
    for (const deniedPath of ['/leases/api/v1/status', '/loans/api/v1/status', '/payroll/api/v1/status']) {
      const res = await fetch(`${base}${deniedPath}`, { headers: { Cookie: opCookie } });
      assert.equal(res.status, 403, `Expected 403 on ${deniedPath}`);
      const body = await res.json();
      assert.equal(body.code, 'APP_ACCESS_DENIED');
    }

    // Admin signs in under Admin Duty and grants Entry.Lease access
    const adminLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'admin.erp',
        password: 'AdminDutyPassword123!',
        duty: 'admin',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    const patchRes = await fetch(`${base}/api/v1/users/${stockOnlyUser.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        allAppsAccess: false,
        allowedAppKeys: ['entry', 'stock', 'leases'],
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchBody = await patchRes.json();
    assert.deepEqual(patchBody.user.allowedAppKeys, ['entry', 'leases', 'stock']);

    // Verify Entry.Lease now succeeds for stock.clerk while Entry.Loan remains 403
    assert.equal((await fetch(`${base}/leases/api/v1/status`, { headers: { Cookie: opCookie } })).status, 200);
    assert.equal((await fetch(`${base}/loans/api/v1/status`, { headers: { Cookie: opCookie } })).status, 403);

    // Verify audit trail recorded the appAccess diff
    const auditLogs = ctx.audit.list({ limit: 10 });
    const updateEntry = auditLogs.find((a) => a.action === 'user.update' && Number(a.targetId) === stockOnlyUser.id);
    assert.ok(updateEntry, 'Expected user.update audit entry');
    assert.ok(updateEntry.details?.appAccess, 'Expected appAccess diff in audit details');
    assert.match(updateEntry.details.appAccess.to, /Entry\.Lease/);
  } finally {
    server.close();
    app.erpApps?.leaseApp?.closeAll?.();
    app.erpApps?.loanApp?.closeAll?.();
    app.erpApps?.stockApp?.closeAll?.();
    app.erpApps?.payrollApp?.closeAll?.();
    catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
