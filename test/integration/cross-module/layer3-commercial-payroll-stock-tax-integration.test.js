import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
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
      disableTraceStore: true,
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
    ctx.auth.createUser({
      username: 'books.admin',
      givenName: 'Books',
      familyName: 'Admin',
      password: 'BooksAdminPassword123!',
      role: 'admin',
      allSystemsAccess: true,
    });
    const payablesChecker = ctx.auth.createUser({
      username: 'payables.checker',
      givenName: 'Payables',
      familyName: 'Checker',
      password: 'PayablesCheckerPassword123!',
      role: 'owner',
      allSystemsAccess: true,
      allAppsAccess: true,
    });
    ctx.erpStore.setUserGrants(payablesChecker.id, {
      isErpAdmin: false,
      modules: { payables: { operationalRole: 'owner' } },
      enforceSod: false,
    }, 'system');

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

    // Configure Books-owned Payables invoice posting rule before the supplier event is dispatched.
    const booksAdminLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'books.admin', password: 'BooksAdminPassword123!', duty: 'admin', systemSlug: sys.slug }),
    });
    assert.equal(booksAdminLogin.status, 200);
    const booksAdminCookie = booksAdminLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const payablesCheckerLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'payables.checker', password: 'PayablesCheckerPassword123!', duty: 'operator', systemSlug: sys.slug }),
    });
    assert.equal(payablesCheckerLogin.status, 200);
    const payablesCheckerCookie = payablesCheckerLogin.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const apExpense = await reqJson(base, 'POST', '/api/v1/accounts', {
      cookie: booksAdminCookie,
      body: { code: 'ZL3EXP', name: 'Layer 3 Supplier Expense', type: 'expense' },
    });
    assert.equal(apExpense.status, 201, JSON.stringify(apExpense.data));
    const apControl = await reqJson(base, 'POST', '/api/v1/accounts', {
      cookie: booksAdminCookie,
      body: { code: 'ZL3AP', name: 'Layer 3 Accounts Payable Control', type: 'liability', isControlAccount: true, ownerModuleKey: 'entry.books.ap' },
    });
    assert.equal(apControl.status, 201, JSON.stringify(apControl.data));
    const inputTax = await reqJson(base, 'POST', '/api/v1/accounts', {
      cookie: booksAdminCookie,
      body: { code: 'ZL3GST', name: 'Layer 3 GST Paid Input Tax', type: 'asset' },
    });
    assert.equal(inputTax.status, 201, JSON.stringify(inputTax.data));
    const apRule = await reqJson(base, 'POST', '/api/v1/posting-rules', {
      cookie: booksAdminCookie,
      body: {
        moduleKey: 'entry.books.ap', eventType: 'PAYABLES_INVOICE_POSTED',
        taxTreatment: 'TAX_EXCLUSIVE', debitAccountId: apExpense.data.account.id,
        creditAccountId: apControl.data.account.id, taxAccountId: inputTax.data.account.id, taxRateBps: 1000,
      },
    });
    assert.equal(apRule.status, 201, JSON.stringify(apRule.data));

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
        taxTreatment: 'TAX_EXCLUSIVE',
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
    const payableInvoices = await reqJson(base, 'GET', '/payables/api/v1/invoices', { cookie });
    assert.equal(payableInvoices.status, 200);
    const postedPayable = payableInvoices.data.invoices.find((row) => row.id === inv.data.invoice.id);
    assert.equal(postedPayable.ledgerId, 1);
    assert.equal(postedPayable.eligibleForPayment, 1);

    // Payment preparation now requires a Books-posted invoice and derives its batch total from the item.
    const paymentBatch = await reqJson(base, 'POST', '/payables/api/v1/payment-batches', {
      cookie,
      body: { bookId: sys.slug, batchNumber: 'PAY-L3-1', paymentRail: 'ACH_EFT' },
    });
    assert.equal(paymentBatch.status, 201, JSON.stringify(paymentBatch.data));
    assert.equal(paymentBatch.data.batch.status, 'DRAFT');
    assert.equal(paymentBatch.data.batch.totalCents, 0);
    assert.equal(paymentBatch.data.batch.ledgerId, 1, 'Ledger identity must be resolved from the authenticated ledger context.');
    const paymentItem = await reqJson(base, 'POST', `/payables/api/v1/payment-batches/${paymentBatch.data.batch.id}/items`, {
      cookie,
      body: { invoiceId: inv.data.invoice.id },
    });
    assert.equal(paymentItem.status, 201, JSON.stringify(paymentItem.data));
    assert.equal(paymentItem.data.item.amountCents, 55000);
    const submittedBatch = await reqJson(base, 'POST', `/payables/api/v1/payment-batches/${paymentBatch.data.batch.id}/submit`, { cookie, body: {} });
    assert.equal(submittedBatch.status, 200);
    assert.equal(submittedBatch.data.batch.status, 'PENDING_APPROVAL');
    const approvedBatch = await reqJson(base, 'POST', `/payables/api/v1/payment-batches/${paymentBatch.data.batch.id}/approve`, {
      cookie: payablesCheckerCookie,
      body: {},
    });
    assert.equal(approvedBatch.status, 200, JSON.stringify(approvedBatch.data));
    assert.equal(approvedBatch.data.batch.status, 'APPROVED');
    assert.equal(approvedBatch.data.batch.totalCents, 55000);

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

    // 2b. Persist an evidence-backed payroll calculation snapshot; this is not yet a posted payroll run.
    const journalCountBeforeCalculation = Number(ctx.db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count);
    const calculationInput = {
      payPeriodStart: '2026-11-01',
      payPeriodEnd: '2026-11-14',
      payDate: '2026-11-15',
      description: 'Novated salary sacrifice calculation',
      calculationVersion: 'ENTRY_PAY_GROSS_TO_NET_V1',
      workers: [{
        workerId: 'emp_l3_novated',
        workerName: 'Employee L3',
        ordinaryEarningsCents: 350000,
        overtimeEarningsCents: 0,
        allowancesCents: 0,
        casualLoadingBps: 0,
        preTaxComponents: [{
          code: 'NOVATED_PRETAX',
          componentType: 'NOVATED_PRE_TAX',
          agreementId: 'EV-AGREEMENT-L3-001',
          amountCents: 50000,
          effectiveDate: '2026-11-01',
          sourceReference: 'SALARY-SACRIFICE-AUTH-001',
          evidence: { authorityDocument: 'SS-AUTH-001' },
        }],
        paygWithheldCents: 50000,
        helpWithholdingCents: 0,
        postTaxDeductions: [{
          code: 'NOVATED_ECM',
          componentType: 'NOVATED_ECM',
          agreementId: 'EV-AGREEMENT-L3-001',
          amountCents: 200000,
          priorityRank: 1,
          effectiveDate: '2026-11-14',
          sourceReference: 'ECM-AUTH-001',
          evidence: { recipientContributionAuthority: 'ECM-AUTH-001' },
        }],
        protectedNetFloorCents: 100000,
        superRateBps: 1200,
        employerPayrollTaxCents: 5000,
        ordinaryHours: 76,
        annualLeaveAccrualRateBps: 769,
        hourlyRateCents: 0,
        oteRuleCode: 'AU_OTE_ORDINARY_PLUS_ALLOWANCES_EXCL_OVERTIME',
        oteRuleVersion: '1',
        superRuleCode: 'AU_SG_ON_OTE',
        superRuleVersion: '1',
        paygRuleCode: 'ATO_WITHHOLDING_TABLE',
        paygRuleVersion: '2026-07',
        payrollTaxRuleCode: 'NOT_APPLICABLE',
        payrollTaxRuleVersion: '1',
        ruleEffectiveFrom: '2026-07-01',
        ruleEvidence: {
          otePolicy: 'OTE-POLICY-2026',
          superInstrument: 'SG-RULE-2026-07',
          paygWithholdingTable: 'ATO-WITHHOLDING-2026-07',
          payrollTaxTreatment: 'NOT-APPLICABLE',
        },
      }],
    };
    const calcBatch = await reqJson(base, 'POST', '/payroll/api/v1/calculations', {
      cookie,
      headers: { 'Idempotency-Key': 'payroll-calc-l3-001' },
      body: calculationInput,
    });
    assert.equal(calcBatch.status, 201, JSON.stringify(calcBatch.data));
    assert.equal(calcBatch.data.calculation.lines.length, 1);
    const calcLine = calcBatch.data.calculation.lines[0];
    assert.equal(calcLine.gross_earnings_cents, 350000);
    assert.equal(calcLine.ote_cents, 350000);
    assert.equal(calcLine.pre_tax_deductions_cents, 50000);
    assert.equal(calcLine.taxable_gross_cents, 300000);
    assert.equal(calcLine.payg_withheld_cents, 50000);
    assert.equal(calcLine.post_tax_deductions_cents, 150000);
    assert.equal(calcLine.net_pay_cents, 100000);
    assert.equal(calcLine.employer_super_cents, 42000);
    assert.equal(calcLine.employer_payroll_tax_cents, 5000);
    assert.equal(calcLine.journalSynthesis.balanced, true);
    assert.deepEqual(calcLine.deductions.map((d) => d.component_type).sort(), ['NOVATED_ECM', 'NOVATED_PRE_TAX']);
    const ecmDeduction = calcLine.deductions.find((d) => d.component_type === 'NOVATED_ECM');
    assert.equal(ecmDeduction.requested_cents, 200000);
    assert.equal(ecmDeduction.applied_cents, 150000);
    assert.equal(ecmDeduction.shortfall_cents, 50000);
    assert.equal(calcBatch.data.calculation.idempotentReplay, false);

    const calcRead = await reqJson(base, 'GET', '/payroll/api/v1/calculations/' + calcBatch.data.calculation.id, { cookie });
    assert.equal(calcRead.status, 200);
    assert.equal(calcRead.data.calculation.lines[0].worker_id, 'emp_l3_novated');
    assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count), journalCountBeforeCalculation,
      'calculation snapshot must not create a Books journal');

    const calcReplay = await reqJson(base, 'POST', '/payroll/api/v1/calculations', {
      cookie,
      headers: { 'Idempotency-Key': 'payroll-calc-l3-001' },
      body: calculationInput,
    });
    assert.equal(calcReplay.status, 200);
    assert.equal(calcReplay.data.calculation.id, calcBatch.data.calculation.id);
    assert.equal(calcReplay.data.calculation.idempotentReplay, true);

    const calcConflict = await reqJson(base, 'POST', '/payroll/api/v1/calculations', {
      cookie,
      headers: { 'Idempotency-Key': 'payroll-calc-l3-001' },
      body: { ...calculationInput, description: 'Changed payload with same key' },
    });
    assert.equal(calcConflict.status, 409);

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

    const reviewPeriod = await reqJson(base, 'PATCH', '/tax/api/v1/periods/FY27_Q2_L3/status', { cookie, body: { status: 'REVIEW' } });
    assert.equal(reviewPeriod.status, 200);
    assert.equal(reviewPeriod.data.period.status, 'REVIEW');

    const lodgedPeriod = await reqJson(base, 'PATCH', '/tax/api/v1/periods/FY27_Q2_L3/status', { cookie, body: { status: 'LODGED' } });
    assert.equal(lodgedPeriod.status, 200);
    assert.equal(lodgedPeriod.data.period.status, 'LODGED');

    const lockedPeriod = await reqJson(base, 'PATCH', '/tax/api/v1/periods/FY27_Q2_L3/status', { cookie, body: { status: 'LOCKED' } });
    assert.equal(lockedPeriod.status, 200);
    assert.equal(lockedPeriod.data.period.status, 'LOCKED');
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
        await app?.erpApps?.payablesApp?.closeAll?.();
      } finally {
        try {
          await app?.erpApps?.taxApp?.closeAll?.();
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
