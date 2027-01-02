import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { createProjectsApp } from '../../../apps/projects/app.js';
import { createReceivablesApp } from '../../../apps/receivables/app.js';
import {
  PROJECT_BILLING_CONTRACT_VERSION,
  validateProjectBillingInvoiceRequestPayload,
  validateProjectBillingCreditNoteRequestPayload,
} from '../../../src/models/shared/cross-module-contracts.js';

const PROJECTS_GUID = '55555555-5555-4555-8555-555555555517';
const RECEIVABLES_GUID = '66666666-6666-4666-8666-666666666617';
const TENANT_GUID = 'tenant-1117';

function taxSnapshot(code, effectiveDate) {
  const normalized = String(code || '').toUpperCase();
  if (normalized === 'GST') {
    return {
      taxCodeId: 10, versionId: 1, code: 'GST', effectiveFrom: '2020-01-01',
      rateBps: 1000, appliesTo: 'sales', isRecoverable: false,
      reportCategory: 'standard', isActive: true, effectiveDate,
    };
  }
  if (normalized === 'GST_FREE') {
    return {
      taxCodeId: 11, versionId: 1, code: 'GST_FREE', effectiveFrom: '2020-01-01',
      rateBps: 0, appliesTo: 'both', isRecoverable: true,
      reportCategory: 'tax_free', isActive: true, effectiveDate,
    };
  }
  return null;
}

async function createFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-1117-billing-'));
  const originalBooks = process.env.ENTRY_BOOKS_BASE_URL;
  const originalReceivables = process.env.ENTRY_RECEIVABLES_BASE_URL;
  let dropBillingAckOnce = false;
  let nextLedgerEvent = 7000;
  let postedReceivablesEvents = 0;

  const auth = (req, _res, next) => {
    req.user = { id: 1, username: 'project.billing', role: 'admin' };
    req.identityContext = { tenantErpGuid: TENANT_GUID };
    req.ctx = {
      activeEntityId: TENANT_GUID,
      erpStore: { getUserGrants: () => ({ modules: { receivables: { operationalRole: 'operator', domainRole: 'ar_billing_clerk' } } }) },
    };
    next();
  };

  const receivablesFetch = async (url, init) => {
    const rawUrl = String(url);
    if (rawUrl.includes('/module-metadata/resolve')) {
      const body = JSON.parse(init.body);
      const taxVersions = {};
      for (const code of body.taxCodes || []) taxVersions[String(code).toUpperCase()] = taxSnapshot(code, body.effectiveDate);
      return {
        ok: true, status: 200,
        json: async () => ({
          ledgerId: body.ledgerId, entityId: body.entityId, effectiveDate: body.effectiveDate,
          functionalCurrency: 'AUD', taxVersions,
        }),
      };
    }
    if (rawUrl.includes('/api/v1/ledger-events')) {
      postedReceivablesEvents += 1;
      nextLedgerEvent += 2;
      const eventBody = JSON.parse(init.body);
      const payload = eventBody.payload || {};
      const lineTaxAllocations = Array.isArray(payload.lines)
        ? payload.lines
          .filter((line) => line.taxCodeId && line.taxRateBps !== undefined)
          .map((line) => ({
            sourceLineId: Number(line.sourceLineId),
            taxCodeId: Number(line.taxCodeId),
            taxCodeVersionId: line.taxCodeVersionId === undefined ? null : Number(line.taxCodeVersionId),
            taxRateBps: Number(line.taxRateBps),
            appliesTo: line.taxAppliesTo || 'sales',
            isRecoverable: Boolean(line.taxIsRecoverable),
            reportCategory: line.taxReportCategory || 'standard',
            taxAmountCents: Number((BigInt(Number(line.amountCents)) * BigInt(Number(line.taxRateBps)) + 5000n) / 10000n),
          }))
        : [];
      return {
        ok: true, status: 201,
        json: async () => ({
          eventId: nextLedgerEvent,
          journalEntryId: nextLedgerEvent + 10000,
          ...(lineTaxAllocations.length ? { lineTaxAllocations } : {}),
        }),
      };
    }
    return fetch(url, init);
  };

  const projectsFetch = async (url, init) => {
    const rawUrl = String(url);
    if (rawUrl.includes('/api/v1/internal/project-billing-requests')) {
      const response = await fetch(url, init);
      if (dropBillingAckOnce) {
        dropBillingAckOnce = false;
        throw new Error('Simulated lost acknowledgement after Receivables committed the invoice');
      }
      return response;
    }
    return fetch(url, init);
  };

  const projectsRouter = createProjectsApp({
    express,
    dataDir: dir,
    resolveSystemSlug: () => 'default',
    requireAuth: auth,
    requireAppAccess: () => (_req, _res, next) => next(),
    requireSubrole: () => (_req, _res, next) => next(),
    getLedgerId: () => 1,
    resolveModuleGuid: () => PROJECTS_GUID,
    fetchImpl: projectsFetch,
  });
  const receivablesRouter = createReceivablesApp({
    express,
    dataDir: dir,
    resolveSystemSlug: () => 'default',
    requireAuth: auth,
    requireAppAccess: () => (_req, _res, next) => next(),
    requireSubrole: () => (_req, _res, next) => next(),
    getLedgerId: () => 1,
    resolveModuleGuid: () => RECEIVABLES_GUID,
    fetchImpl: receivablesFetch,
  });
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/projects', projectsRouter);
  app.use('/receivables', receivablesRouter);
  app.use((err, _req, res, _next) => {
    res.status(Number(err?.status || 500)).json({ error: err?.message || 'Request failed', code: err?.code || 'REQUEST_FAILED' });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.ENTRY_BOOKS_BASE_URL = base;
  process.env.ENTRY_RECEIVABLES_BASE_URL = `${base}/receivables`;

  const request = async (method, urlPath, { body = null, headers = {} } = {}) => {
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers: {
        'X-Requested-With': 'fetch',
        ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
    let parsed = null;
    try { parsed = await res.json(); } catch { parsed = null; }
    return { status: res.status, body: parsed };
  };

  const cleanup = async () => {
    await new Promise((resolve) => server.close(resolve));
    projectsRouter.closeAll();
    receivablesRouter.closeAll();
    if (originalBooks === undefined) delete process.env.ENTRY_BOOKS_BASE_URL; else process.env.ENTRY_BOOKS_BASE_URL = originalBooks;
    if (originalReceivables === undefined) delete process.env.ENTRY_RECEIVABLES_BASE_URL; else process.env.ENTRY_RECEIVABLES_BASE_URL = originalReceivables;
    fs.rmSync(dir, { recursive: true, force: true });
  };
  if (t) t.after(cleanup);

  return {
    dir, base, request,
    projectsDbPath: path.join(dir, 'apps', 'projects', 'default.db'),
    receivablesDbPath: path.join(dir, 'apps', 'receivables', 'default.db'),
    cleanup,
    loseAckOnce: () => { dropBillingAckOnce = true; },
    getPostedReceivablesEvents: () => postedReceivablesEvents,
  };
}

async function createCustomer(fx, code = 'CUST-1117', legalName = 'Customer 1117 Pty Ltd') {
  const res = await fx.request('POST', '/receivables/api/v1/customers', {
    body: {
      customerCode: code,
      legalName,
      paymentTermsDays: 30,
      creditLimitCents: 10000000,
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.customer;
}

async function createProject(fx, code = 'PRJ-1117') {
  const res = await fx.request('POST', '/projects/api/v1/projects', {
    body: {
      bookId: 'default',
      projectCode: code,
      name: `Project ${code}`,
      accountingTrack: 'CLIENT_BILLABLE_WIP',
      revenueMethod: 'TIME_AND_MATERIALS',
      contractValueCents: 5000000,
      budgetTotalCents: 2000000,
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.project.id;
}

async function addTime(fx, projectId, { hours = 20, billableRateCents = 20000, costRateCents = 10000, workDate = '2027-01-02' } = {}) {
  const res = await fx.request('POST', `/projects/api/v1/projects/${projectId}/time-entries`, {
    body: { workerName: 'Chris', workDate, hours, costRateCents, billableRateCents, isBillable: true, notes: 'Project delivery' },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.entry;
}

async function addExpense(fx, projectId, { description = 'Cloud architect review', costCents = 150000, billableCents = 180000 } = {}) {
  const res = await fx.request('POST', `/projects/api/v1/projects/${projectId}/billable-expenses`, {
    body: { expenseDate: '2027-01-02', category: 'SUBCONTRACTOR', description, costCents, billableCents },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.expense;
}

async function addMilestone(fx, projectId, { milestoneRef = 'M1', description = 'Design signoff', amountCents = 50000 } = {}) {
  const created = await fx.request('POST', `/projects/api/v1/projects/${projectId}/milestones`, {
    body: { milestoneRef, description, amountCents },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const approved = await fx.request('POST', `/projects/api/v1/milestones/${created.body.milestone.id}/approve`, { body: {} });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  return approved.body.milestone;
}

test('#1117 AC-02.1/AC-03.1: billing contract validators and signed Receivables receiver fail closed', async (t) => {
  const invoicePayload = {
    contractVersion: PROJECT_BILLING_CONTRACT_VERSION,
    eventType: 'PROJECT_BILLING_INVOICE_REQUESTED',
    sourceSystem: 'entry.projects',
    idempotencyKey: 'billing-validator-1117',
    entityId: 'tenant-1117',
    bookId: 'default',
    ledgerId: 1,
    sourceRequestId: 1,
    projectId: 1,
    projectCode: 'PRJ-1',
    customerId: 1,
    invoiceNumber: 'INV-1',
    issueDate: '2027-01-03',
    dueDate: '2027-02-02',
    currency: 'AUD',
    taxTreatment: 'TAX_EXCLUSIVE',
    lines: [{ lineNo: 1, sourceType: 'TIME', sourceId: 1, description: 'Time', amountCents: 1000, taxCode: 'GST' }],
  };
  assert.equal(validateProjectBillingInvoiceRequestPayload(invoicePayload).valid, true);
  assert.equal(validateProjectBillingInvoiceRequestPayload({ ...invoicePayload, journalLines: [] }).valid, false);
  assert.equal(validateProjectBillingInvoiceRequestPayload({ ...invoicePayload, issueDate: 'bad-date' }).valid, false);
  assert.equal(validateProjectBillingInvoiceRequestPayload({
    ...invoicePayload,
    lines: [{ ...invoicePayload.lines[0], sourceType: 'TIME', sourceId: 1 }, { ...invoicePayload.lines[0], lineNo: 2 }],
  }).valid, false);
  const creditPayload = {
    contractVersion: PROJECT_BILLING_CONTRACT_VERSION,
    eventType: 'PROJECT_BILLING_CREDIT_NOTE_REQUESTED',
    sourceSystem: 'entry.projects',
    idempotencyKey: 'billing-credit-validator-1117',
    entityId: 'tenant-1117',
    bookId: 'default',
    ledgerId: 1,
    sourceRequestId: 2,
    originalSourceRequestId: 1,
    originalReceivablesInvoiceId: 10,
    projectId: 1,
    projectCode: 'PRJ-1',
    customerId: 1,
    creditMemoNumber: 'CN-1',
    memoDate: '2027-01-04',
    reason: 'Full billing reversal for correction',
    currency: 'AUD',
    amountCents: 1000,
  };
  assert.equal(validateProjectBillingCreditNoteRequestPayload(creditPayload).valid, true);
  assert.equal(validateProjectBillingCreditNoteRequestPayload({ ...creditPayload, reason: 'short' }).valid, false);
  assert.equal(validateProjectBillingCreditNoteRequestPayload({ ...creditPayload, originalReceivablesInvoiceId: 0 }).valid, false);

  const fx = await createFixture(t);
  const unsigned = await fx.request('POST', '/receivables/api/v1/internal/project-billing-requests', {
    headers: { 'Idempotency-Key': 'billing-validator-1117' },
    body: invoicePayload,
  });
  assert.equal(unsigned.status, 403, JSON.stringify(unsigned.body));
  assert.equal(unsigned.body.code, 'UNTRUSTED_PROJECTS_PRODUCER');
  const tampered = await fx.request('POST', '/receivables/api/v1/internal/project-billing-requests', {
    headers: { 'Idempotency-Key': 'billing-validator-1117', 'X-Entry-Module-Auth': 'tampered', 'X-Module-Guid': PROJECTS_GUID },
    body: invoicePayload,
  });
  assert.equal(tampered.status, 403, JSON.stringify(tampered.body));
  assert.equal(tampered.body.code, 'UNTRUSTED_PROJECTS_PRODUCER');
});

test('#1117 AC-03.1/AC-03.2/AC-04.1: mounted project billing creates authoritative AR invoice only after acknowledgement, supports credit/reissue and reconciles exactly', async (t) => {
  const fx = await createFixture(t);
  const customer = await createCustomer(fx);
  const projectId = await createProject(fx);
  await addTime(fx, projectId);
  await addExpense(fx, projectId);
  await addMilestone(fx, projectId);

  const profitabilityBefore = await fx.request('GET', `/projects/api/v1/projects/${projectId}/profitability`);
  assert.equal(profitabilityBefore.body.profitability.unbilledWipCents, 630000);
  assert.equal(profitabilityBefore.body.profitability.actualInvoicedRevenueCents, 0);

  const billRes = await fx.request('POST', `/projects/api/v1/projects/${projectId}/bill-wip`, {
    headers: { 'Idempotency-Key': 'project-billing-1117-001' },
    body: {
      customerId: customer.id,
      invoiceNumber: 'PRJ-INV-1117-001',
      issueDate: '2027-01-03',
      dueDate: '2027-02-02',
      currency: 'AUD',
      taxCode: 'GST',
      description: 'Milestone and WIP billing for project 1117',
    },
  });
  assert.equal(billRes.status, 202, JSON.stringify(billRes.body));
  assert.equal(billRes.body.request.status, 'PENDING');
  const billingRequestId = billRes.body.request.id;
  const duplicateRequest = await fx.request('POST', `/projects/api/v1/projects/${projectId}/bill-wip`, {
    headers: { 'Idempotency-Key': 'project-billing-1117-001' },
    body: {
      customerId: customer.id,
      invoiceNumber: 'PRJ-INV-1117-001',
      issueDate: '2027-01-03',
      dueDate: '2027-02-02',
      currency: 'AUD',
      taxCode: 'GST',
      description: 'Milestone and WIP billing for project 1117',
    },
  });
  assert.equal(duplicateRequest.status, 200, JSON.stringify(duplicateRequest.body));
  assert.equal(duplicateRequest.body.idempotentReplay, true);
  assert.equal(duplicateRequest.body.request.id, billingRequestId);
  const beforeAck = await fx.request('GET', `/projects/api/v1/projects/${projectId}/profitability`);
  assert.equal(beforeAck.body.profitability.unbilledWipCents, 630000, 'WIP must remain unbilled before Receivables ack');
  assert.equal(beforeAck.body.profitability.actualInvoicedRevenueCents, 0);

  // Lost acknowledgement after Receivables commit must not duplicate invoice; retry replays same AR invoice.
  fx.loseAckOnce();
  const lostAckDispatch = await fx.request('POST', '/projects/api/v1/billing-requests/dispatch', { body: {} });
  assert.equal(lostAckDispatch.status, 200, JSON.stringify(lostAckDispatch.body));
  assert.equal(lostAckDispatch.body.failed, 1);
  assert.equal(lostAckDispatch.body.delivered, 0);
  const arInvoicesAfterLost = await fx.request('GET', '/receivables/api/v1/invoices');
  const invoices1 = arInvoicesAfterLost.body.invoices.filter((inv) => inv.invoiceNumber === 'PRJ-INV-1117-001');
  assert.equal(invoices1.length, 1);
  assert.equal(Number(invoices1[0].subtotalCents), 630000);
  assert.equal(Number(invoices1[0].taxCents), 63000);
  assert.equal(Number(invoices1[0].totalCents), 693000);

  const retryDispatch = await fx.request('POST', '/projects/api/v1/billing-requests/dispatch', { body: {} });
  assert.equal(retryDispatch.status, 200, JSON.stringify(retryDispatch.body));
  assert.equal(retryDispatch.body.delivered, 1);
  assert.equal(retryDispatch.body.results[0].idempotentReplay, true);
  const arInvoiceId = retryDispatch.body.results[0].receivablesDocumentId;
  const invoiceAfterAck = (await fx.request('GET', '/receivables/api/v1/invoices')).body.invoices.filter((inv) => inv.invoiceNumber === 'PRJ-INV-1117-001');
  assert.equal(invoiceAfterAck.length, 1, 'lost-ack retry must not create a second AR invoice');
  const requestAfterAck = (await fx.request('GET', `/projects/api/v1/projects/${projectId}/billing-requests`)).body.requests.find((r) => r.id === billingRequestId);
  assert.equal(requestAfterAck.status, 'DELIVERED');
  assert.equal(requestAfterAck.receivablesDocumentId, Number(invoiceAfterAck[0].id));
  assert.equal(requestAfterAck.lines.length, 3);
  const profitabilityAfter = await fx.request('GET', `/projects/api/v1/projects/${projectId}/profitability`);
  assert.equal(profitabilityAfter.body.profitability.unbilledWipCents, 0);
  assert.equal(profitabilityAfter.body.profitability.actualInvoicedRevenueCents, 630000);

  // Post AR invoice to Books through Receivables outbox, then reverse via credit note and reissue.
  const arDispatch1 = await fx.request('POST', '/receivables/api/v1/outbox/dispatch', { body: {} });
  assert.equal(arDispatch1.status, 200, JSON.stringify(arDispatch1.body));
  assert.equal(arDispatch1.body.posted, 1);
  const invoicePosted = (await fx.request('GET', '/receivables/api/v1/invoices')).body.invoices.find((inv) => inv.id === Number(invoiceAfterAck[0].id));
  assert.equal(invoicePosted.postingStatus, 'POSTED');

  const creditRes = await fx.request('POST', `/projects/api/v1/billing-requests/${billingRequestId}/credit-notes`, {
    headers: { 'Idempotency-Key': 'project-billing-credit-1117-001' },
    body: { creditMemoNumber: 'PRJ-CN-1117-001', memoDate: '2027-01-04', reason: 'Project billing cancelled and will be reissued' },
  });
  assert.equal(creditRes.status, 202, JSON.stringify(creditRes.body));
  assert.equal(creditRes.body.request.requestKind, 'CREDIT_NOTE');
  const duplicateCredit = await fx.request('POST', `/projects/api/v1/billing-requests/${billingRequestId}/credit-notes`, {
    headers: { 'Idempotency-Key': 'project-billing-credit-1117-001' },
    body: { creditMemoNumber: 'PRJ-CN-1117-001', memoDate: '2027-01-04', reason: 'Project billing cancelled and will be reissued' },
  });
  assert.equal(duplicateCredit.status, 200, JSON.stringify(duplicateCredit.body));
  assert.equal(duplicateCredit.body.idempotentReplay, true);

  const creditDispatch = await fx.request('POST', '/projects/api/v1/billing-requests/dispatch', { body: {} });
  assert.equal(creditDispatch.status, 200, JSON.stringify(creditDispatch.body));
  assert.equal(creditDispatch.body.delivered, 1);
  const creditRequestAfter = (await fx.request('GET', `/projects/api/v1/projects/${projectId}/billing-requests`)).body.requests.find((r) => r.id === creditRes.body.request.id);
  assert.equal(creditRequestAfter.status, 'DELIVERED');
  assert.ok(creditRequestAfter.receivablesDocumentId > 0);
  const originalRequestReversed = (await fx.request('GET', `/projects/api/v1/projects/${projectId}/billing-requests`)).body.requests.find((r) => r.id === billingRequestId);
  assert.equal(originalRequestReversed.status, 'REVERSED');
  const profitabilityAfterCredit = await fx.request('GET', `/projects/api/v1/projects/${projectId}/profitability`);
  assert.equal(profitabilityAfterCredit.body.profitability.unbilledWipCents, 630000);
  assert.equal(profitabilityAfterCredit.body.profitability.actualInvoicedRevenueCents, 0);
  const arDispatch2 = await fx.request('POST', '/receivables/api/v1/outbox/dispatch', { body: {} });
  assert.equal(arDispatch2.status, 200, JSON.stringify(arDispatch2.body));
  assert.equal(arDispatch2.body.posted, 1);
  const creditMemos = await fx.request('GET', `/receivables/api/v1/invoices?status=POSTED`);
  assert.equal(creditMemos.status, 200);

  // Reissue restored sources on a new AR invoice.
  const reissue = await fx.request('POST', `/projects/api/v1/projects/${projectId}/bill-wip`, {
    headers: { 'Idempotency-Key': 'project-billing-1117-002' },
    body: {
      customerId: customer.id,
      invoiceNumber: 'PRJ-INV-1117-002',
      issueDate: '2027-01-05',
      dueDate: '2027-02-04',
      taxCode: 'GST',
      description: 'Reissued milestone and WIP billing',
    },
  });
  assert.equal(reissue.status, 202, JSON.stringify(reissue.body));
  const reissueDispatch = await fx.request('POST', '/projects/api/v1/billing-requests/dispatch', { body: {} });
  assert.equal(reissueDispatch.body.delivered, 1, JSON.stringify(reissueDispatch.body));
  const arInvoicesFinal = (await fx.request('GET', '/receivables/api/v1/invoices')).body.invoices;
  const invoicesByNumber = arInvoicesFinal.filter((inv) => inv.invoiceType === 'INVOICE' && inv.invoiceNumber.startsWith('PRJ-INV-1117-'));
  assert.equal(invoicesByNumber.length, 2);
  const reissuedInvoice = invoicesByNumber.find((inv) => inv.invoiceNumber === 'PRJ-INV-1117-002');
  assert.ok(reissuedInvoice);
  assert.notEqual(Number(reissuedInvoice.id), Number(arInvoiceId));
  assert.equal(Number(reissuedInvoice.subtotalCents), 630000);
  assert.equal(Number(reissuedInvoice.taxCents), 63000);
  assert.equal(Number(reissuedInvoice.totalCents), 693000);
  const finalProfitability = await fx.request('GET', `/projects/api/v1/projects/${projectId}/profitability`);
  assert.equal(finalProfitability.body.profitability.unbilledWipCents, 0);
  assert.equal(finalProfitability.body.profitability.actualInvoicedRevenueCents, 630000);

  // Exact source-to-AR reconciliation and no duplicate project revenue event from this hand-off.
  const projectsDb = new DatabaseSync(fx.projectsDbPath);
  const receivablesDb = new DatabaseSync(fx.receivablesDbPath);
  try {
    projectsDb.exec('PRAGMA busy_timeout = 5000;');
    receivablesDb.exec('PRAGMA busy_timeout = 5000;');
    const billedTime = projectsDb.prepare("SELECT COALESCE(SUM(billable_total_cents),0) AS total, COUNT(*) AS n FROM project_time_entries WHERE project_id = ? AND billing_status = 'BILLED'").get(projectId);
    const billedExpense = projectsDb.prepare("SELECT COALESCE(SUM(billable_cents),0) AS total, COUNT(*) AS n FROM project_billable_expenses WHERE project_id = ? AND billing_status = 'BILLED'").get(projectId);
    const billedMilestone = projectsDb.prepare("SELECT COALESCE(SUM(amount_cents),0) AS total, COUNT(*) AS n FROM project_billable_milestones WHERE project_id = ? AND billing_status = 'BILLED'").get(projectId);
    assert.equal(Number(billedTime.total) + Number(billedExpense.total) + Number(billedMilestone.total), Number(reissuedInvoice.subtotalCents));
    assert.equal(Number(billedTime.n) + Number(billedExpense.n) + Number(billedMilestone.n), 3);
    const projectRevenueEvents = projectsDb.prepare("SELECT COUNT(*) AS c FROM project_events_outbox WHERE project_id = ? AND event_type LIKE 'PROJECT_BILLABLE%'").get(projectId);
    assert.equal(Number(projectRevenueEvents.c), 0, 'AR billing hand-off must not emit the separate Books project revenue contract');
    const receiptRows = receivablesDb.prepare("SELECT request_kind, COUNT(*) AS c FROM ar_project_billing_receipts WHERE source_system = 'entry.projects' GROUP BY request_kind ORDER BY request_kind").all();
    assert.deepEqual(receiptRows.map((row) => [row.request_kind, Number(row.c)]), [['CREDIT_NOTE', 1], ['INVOICE', 2]]);
    const arLines = receivablesDb.prepare('SELECT COUNT(*) AS c, COALESCE(SUM(line_total_cents),0) AS total FROM ar_invoice_lines WHERE invoice_id = ?').get(Number(reissuedInvoice.id));
    assert.equal(Number(arLines.c), 3);
    assert.equal(Number(arLines.total), 630000);
    const originalInvoiceFinal = receivablesDb.prepare('SELECT balance_cents AS balanceCents FROM ar_invoices WHERE id = ?').get(Number(arInvoiceId));
    assert.equal(Number(originalInvoiceFinal.balanceCents), 0);
  } finally {
    projectsDb.close();
    receivablesDb.close();
  }
});

test('#1117 AC-03.1/AC-03.2: invalid customer/tax/closed project, partial billing, credit-before-posting and duplicate credit fail closed without duplicate invoices', async (t) => {
  const fx = await createFixture(t);
  const customer = await createCustomer(fx, 'CUST-1117-FAIL', 'Failure Customer Pty Ltd');
  const projectId = await createProject(fx, 'PRJ-1117-FAIL');
  const firstTime = await addTime(fx, projectId, { hours: 10, billableRateCents: 20000, workDate: '2027-01-02' });
  const secondTime = await addTime(fx, projectId, { hours: 15, billableRateCents: 20000, workDate: '2027-01-03' });

  // Invalid customer: request rejected, WIP remains UNBILLED, no AR invoice.
  const invalidCustomer = await fx.request('POST', `/projects/api/v1/projects/${projectId}/bill-wip`, {
    headers: { 'Idempotency-Key': 'billing-invalid-customer-1117' },
    body: { customerId: 999999, invoiceNumber: 'PRJ-INV-BAD-CUSTOMER', issueDate: '2027-01-03', taxCode: 'GST' },
  });
  assert.equal(invalidCustomer.status, 202, JSON.stringify(invalidCustomer.body));
  const invalidCustomerDispatch = await fx.request('POST', '/projects/api/v1/billing-requests/dispatch', { body: {} });
  assert.equal(invalidCustomerDispatch.body.rejected, 1, JSON.stringify(invalidCustomerDispatch.body));
  const invalidCustomerRequest = (await fx.request('GET', `/projects/api/v1/projects/${projectId}/billing-requests`)).body.requests.find((r) => r.id === invalidCustomer.body.request.id);
  assert.equal(invalidCustomerRequest.status, 'REJECTED');
  assert.match(invalidCustomerRequest.lastError, /Customer not found/i);
  let profitability = (await fx.request('GET', `/projects/api/v1/projects/${projectId}/profitability`)).body.profitability;
  assert.equal(profitability.unbilledWipCents, 500000);
  assert.equal(profitability.actualInvoicedRevenueCents, 0);
  assert.equal((await fx.request('GET', '/receivables/api/v1/invoices')).body.invoices.filter((inv) => inv.invoiceNumber === 'PRJ-INV-BAD-CUSTOMER').length, 0);

  // Invalid tax code: rejected by Receivables, reservation released, no invoice.
  const invalidTax = await fx.request('POST', `/projects/api/v1/projects/${projectId}/bill-wip`, {
    headers: { 'Idempotency-Key': 'billing-invalid-tax-1117' },
    body: { customerId: customer.id, invoiceNumber: 'PRJ-INV-BAD-TAX', issueDate: '2027-01-03', taxCode: 'NOT_A_TAX' },
  });
  assert.equal(invalidTax.status, 202, JSON.stringify(invalidTax.body));
  const invalidTaxDispatch = await fx.request('POST', '/projects/api/v1/billing-requests/dispatch', { body: {} });
  assert.equal(invalidTaxDispatch.body.rejected, 1, JSON.stringify(invalidTaxDispatch.body));
  const invalidTaxRequest = (await fx.request('GET', `/projects/api/v1/projects/${projectId}/billing-requests`)).body.requests.find((r) => r.id === invalidTax.body.request.id);
  assert.equal(invalidTaxRequest.status, 'REJECTED');

  // Partial billing: select only the first time entry and prove second remains unbilled.
  const partial = await fx.request('POST', `/projects/api/v1/projects/${projectId}/bill-wip`, {
    headers: { 'Idempotency-Key': 'billing-partial-1117' },
    body: {
      customerId: customer.id, invoiceNumber: 'PRJ-INV-PARTIAL-1117', issueDate: '2027-01-03',
      taxCode: 'GST', timeEntryIds: [firstTime.id],
    },
  });
  assert.equal(partial.status, 202, JSON.stringify(partial.body));
  assert.equal(partial.body.request.lines.length, 1);
  assert.equal(partial.body.request.totalCents, 200000);
  const partialDispatch = await fx.request('POST', '/projects/api/v1/billing-requests/dispatch', { body: {} });
  assert.equal(partialDispatch.body.delivered, 1, JSON.stringify(partialDispatch.body));
  const partialInvoice = (await fx.request('GET', '/receivables/api/v1/invoices')).body.invoices.find((inv) => inv.invoiceNumber === 'PRJ-INV-PARTIAL-1117');
  assert.ok(partialInvoice);
  assert.equal(Number(partialInvoice.subtotalCents), 200000);
  profitability = (await fx.request('GET', `/projects/api/v1/projects/${projectId}/profitability`)).body.profitability;
  assert.equal(profitability.unbilledWipCents, 300000);
  assert.equal(profitability.actualInvoicedRevenueCents, 200000);

  // Credit note before original invoice is Books-posted fails closed and keeps original billed.
  const earlyCredit = await fx.request('POST', `/projects/api/v1/billing-requests/${partial.body.request.id}/credit-notes`, {
    headers: { 'Idempotency-Key': 'billing-early-credit-1117' },
    body: { creditMemoNumber: 'PRJ-CN-EARLY-1117', memoDate: '2027-01-04', reason: 'Attempt credit before Books posting' },
  });
  assert.equal(earlyCredit.status, 202, JSON.stringify(earlyCredit.body));
  const earlyCreditDispatch = await fx.request('POST', '/projects/api/v1/billing-requests/dispatch', { body: {} });
  assert.equal(earlyCreditDispatch.body.rejected, 1, JSON.stringify(earlyCreditDispatch.body));
  const earlyCreditRequest = (await fx.request('GET', `/projects/api/v1/projects/${projectId}/billing-requests`)).body.requests.find((r) => r.id === earlyCredit.body.request.id);
  assert.equal(earlyCreditRequest.status, 'REJECTED');

  // Post AR invoice, then create a pending credit and block a second pending credit for same original.
  await fx.request('POST', '/receivables/api/v1/outbox/dispatch', { body: {} });
  const credit1 = await fx.request('POST', `/projects/api/v1/billing-requests/${partial.body.request.id}/credit-notes`, {
    headers: { 'Idempotency-Key': 'billing-credit-1117-a' },
    body: { creditMemoNumber: 'PRJ-CN-1117-A', memoDate: '2027-01-05', reason: 'Partial invoice reversal for reissue' },
  });
  assert.equal(credit1.status, 202, JSON.stringify(credit1.body));
  const credit2 = await fx.request('POST', `/projects/api/v1/billing-requests/${partial.body.request.id}/credit-notes`, {
    headers: { 'Idempotency-Key': 'billing-credit-1117-b' },
    body: { creditMemoNumber: 'PRJ-CN-1117-B', memoDate: '2027-01-05', reason: 'Duplicate credit request must be blocked' },
  });
  assert.equal(credit2.status, 409, JSON.stringify(credit2.body));
  assert.equal(credit2.body.code, 'BILLING_CREDIT_NOTE_ALREADY_REQUESTED');

  // Closed project rejects new billing request without side effects.
  const projectsDb = new DatabaseSync(fx.projectsDbPath);
  try {
    projectsDb.exec('PRAGMA busy_timeout = 5000;');
    projectsDb.prepare("UPDATE projects SET status = 'CLOSED' WHERE id = ?").run(projectId);
  } finally {
    projectsDb.close();
  }
  const closed = await fx.request('POST', `/projects/api/v1/projects/${projectId}/bill-wip`, {
    headers: { 'Idempotency-Key': 'billing-closed-project-1117' },
    body: { customerId: customer.id, invoiceNumber: 'PRJ-INV-CLOSED', issueDate: '2027-01-06', taxCode: 'GST' },
  });
  assert.equal(closed.status, 409, JSON.stringify(closed.body));
  assert.equal(closed.body.code, 'PROJECT_STATUS_NOT_MUTABLE');
});
