import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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
  return {
    status: res.status,
    data,
    headers: {
      businessActionId: res.headers.get('x-business-action-id'),
    },
  };
}

async function loginAs(base, systemSlug, username, password, duty = 'operator') {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, duty, systemSlug }),
  });
  assert.equal(res.status, 200, `login failed for ${username}`);
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

function createUserWithGrants(ctx, { username, password, modules, allAppsAccess = true }) {
  const user = ctx.auth.createUser({
    username,
    givenName: username,
    familyName: 'Test',
    password,
    role: 'owner',
    allSystemsAccess: true,
    allAppsAccess,
  });
  ctx.erpStore.setUserGrants(
    user.id,
    { isErpAdmin: false, enforceSod: false, modules },
    { id: 'sys', username: 'sysadmin', role: 'admin', activeDuty: 'admin' }
  );
  return user;
}

const OWNER_ALL = { operationalRole: 'owner' };

async function createMountedPayablesFixture(t) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ba-1127-'));
  let catalog = null;
  let srv = null;
  catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });
  const sys = catalog.createSystem(
    {
      name: 'Business Action Lineage 1127',
      slug: 'ba-1127',
      environment: 'prod',
      enabledModules: ['payables'],
      adminUser: {
        username: 'admin.1127',
        givenName: 'Admin',
        familyName: '1127',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );
  const ctx = catalog.getSystemContext(sys.slug);
  ctx.auth.createUser({
    username: 'books.admin',
    givenName: 'Books',
    familyName: 'Admin',
    password: 'BooksAdminPassword123!',
    role: 'admin',
    allSystemsAccess: true,
  });
  createUserWithGrants(ctx, {
    username: 'payables.maker',
    password: 'MakerPassword123!',
    modules: { books: OWNER_ALL, payables: OWNER_ALL },
  });

  const app = createApp(catalog, { erpDataDir: tmpDir });
  srv = await startHttpServer(app);
  const base = srv.baseUrl;
  t.after(async () => {
    if (srv) await srv.close();
    if (catalog) await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const booksAdminCookie = await loginAs(base, sys.slug, 'books.admin', 'BooksAdminPassword123!', 'admin');
  const makerCookie = await loginAs(base, sys.slug, 'payables.maker', 'MakerPassword123!');

  const expense = await reqJson(base, 'POST', '/api/v1/accounts', {
    cookie: booksAdminCookie,
    body: { code: 'Z1127EXP', name: '1127 Payables Supplier Expense', type: 'expense' },
  });
  assert.equal(expense.status, 201, JSON.stringify(expense.data));
  const control = await reqJson(base, 'POST', '/api/v1/accounts', {
    cookie: booksAdminCookie,
    body: {
      code: 'Z1127AP',
      name: '1127 Payables Control',
      type: 'liability',
      isControlAccount: true,
      ownerModuleKey: 'entry.books.ap',
    },
  });
  assert.equal(control.status, 201, JSON.stringify(control.data));
  const postingRule = await reqJson(base, 'POST', '/api/v1/posting-rules', {
    cookie: booksAdminCookie,
    body: {
      moduleKey: 'entry.books.ap',
      eventType: 'PAYABLES_INVOICE_POSTED',
      taxTreatment: 'NONE',
      debitAccountId: expense.data.account.id,
      creditAccountId: control.data.account.id,
    },
  });
  assert.equal(postingRule.status, 201, JSON.stringify(postingRule.data));

  return {
    tmpDir,
    sys,
    ctx,
    base,
    catalog,
    booksAdminCookie,
    makerCookie,
    accounts: { expenseId: expense.data.account.id, controlId: control.data.account.id },
    payablesDbPath: path.join(tmpDir, 'apps', 'payables', `${sys.slug}.db`),
  };
}

test('#1127 AC-05.1: mounted Payables invoice action links persisted outbox, Books inbox and journal in one report reachable from audit records', async (t) => {
  const fx = await createMountedPayablesFixture(t);
  const { base, makerCookie, booksAdminCookie } = fx;

  const supplierResponse = await reqJson(base, 'POST', '/payables/api/v1/suppliers', {
    cookie: makerCookie,
    body: { bookId: fx.sys.slug, legalName: 'Lineage 1127 Supplier Pty Ltd' },
  });
  assert.equal(supplierResponse.status, 201, JSON.stringify(supplierResponse.data));
  const businessActionId = supplierResponse.headers.businessActionId;
  assert.match(businessActionId, /^ba_[0-9a-f-]{36}$/);
  const actionHeader = { 'X-Business-Action-Id': businessActionId };
  const supplierId = supplierResponse.data.supplier.id;

  const poResponse = await reqJson(base, 'POST', '/payables/api/v1/purchase-orders', {
    cookie: makerCookie,
    headers: actionHeader,
    body: {
      bookId: fx.sys.slug,
      supplierId,
      poNumber: 'PO-1127-1',
      subtotalCents: 125000,
      taxCents: 0,
    },
  });
  assert.equal(poResponse.status, 201, JSON.stringify(poResponse.data));
  assert.equal(poResponse.headers.businessActionId, businessActionId);

  const receiptResponse = await reqJson(base, 'POST', '/payables/api/v1/receipts', {
    cookie: makerCookie,
    headers: actionHeader,
    body: {
      bookId: fx.sys.slug,
      purchaseOrderId: poResponse.data.purchaseOrder.id,
      supplierId,
      receivedCents: 125000,
    },
  });
  assert.equal(receiptResponse.status, 201, JSON.stringify(receiptResponse.data));
  assert.equal(receiptResponse.headers.businessActionId, businessActionId);

  const invoiceResponse = await reqJson(base, 'POST', '/payables/api/v1/invoices', {
    cookie: makerCookie,
    headers: actionHeader,
    body: {
      bookId: fx.sys.slug,
      supplierId,
      purchaseOrderId: poResponse.data.purchaseOrder.id,
      invoiceNumber: 'INV-1127-1',
      invoiceDate: '2027-01-02',
      dueDate: '2027-02-02',
      subtotalCents: 125000,
      taxCents: 0,
      taxTreatment: 'NONE',
      requireThreeWayMatch: true,
    },
  });
  assert.equal(invoiceResponse.status, 201, JSON.stringify(invoiceResponse.data));
  assert.equal(invoiceResponse.data.invoice.matchStatus, 'MATCHED');
  assert.equal(invoiceResponse.headers.businessActionId, businessActionId);
  const invoiceId = invoiceResponse.data.invoice.id;

  const dispatchResponse = await reqJson(base, 'POST', '/payables/api/v1/outbox/dispatch', {
    cookie: makerCookie,
    headers: actionHeader,
    body: {},
  });
  assert.equal(dispatchResponse.status, 200, JSON.stringify(dispatchResponse.data));
  assert.ok(dispatchResponse.data.postedCount >= 1, JSON.stringify(dispatchResponse.data));
  assert.equal(dispatchResponse.headers.businessActionId, businessActionId);

  const payablesDb = new DatabaseSync(fx.payablesDbPath);
  let persistedInvoice;
  let outboxRow;
  try {
    payablesDb.exec('PRAGMA busy_timeout = 5000');
    persistedInvoice = payablesDb.prepare(`
      SELECT id, posting_status AS postingStatus, approval_status AS approvalStatus,
             match_status AS matchStatus, total_cents AS totalCents,
             books_event_id AS booksEventId, journal_entry_id AS journalEntryId
      FROM payables_invoices WHERE id = ?
    `).get(Number(invoiceId));
    outboxRow = payablesDb.prepare(`
      SELECT id, idempotency_key AS idempotencyKey, event_type AS eventType,
             aggregate_id AS aggregateId, status, attempts, last_error AS lastError,
             ledger_event_id AS ledgerEventId, journal_entry_id AS journalEntryId,
             posted_at AS postedAt
      FROM payables_events_outbox WHERE aggregate_id = ? ORDER BY id DESC LIMIT 1
    `).get(Number(invoiceId));
  } finally {
    payablesDb.close();
  }
  assert.ok(persistedInvoice, 'invoice row exists');
  assert.equal(persistedInvoice.postingStatus, 'POSTED');
  assert.equal(persistedInvoice.approvalStatus, 'APPROVED');
  assert.equal(persistedInvoice.matchStatus, 'MATCHED');
  assert.equal(Number(persistedInvoice.totalCents), 125000);
  assert.ok(Number(persistedInvoice.booksEventId) > 0);
  assert.ok(Number(persistedInvoice.journalEntryId) > 0);
  assert.ok(outboxRow, 'payables outbox row exists');
  assert.equal(outboxRow.eventType, 'PAYABLES_INVOICE_POSTED');
  assert.equal(outboxRow.status, 'posted');
  assert.equal(Number(outboxRow.ledgerEventId), Number(persistedInvoice.booksEventId));
  assert.equal(Number(outboxRow.journalEntryId), Number(persistedInvoice.journalEntryId));
  assert.ok(outboxRow.postedAt);

  const booksDb = fx.ctx.db;
  const inboxRow = booksDb.prepare(`
    SELECT id, idempotency_key AS idempotencyKey, event_type AS eventType,
           source_system AS sourceSystem, entity_id AS entityId, ledger_id AS ledgerId,
           journal_entry_id AS journalEntryId
    FROM ledger_events_inbox WHERE id = ?
  `).get(Number(persistedInvoice.booksEventId));
  assert.ok(inboxRow, 'Books ledger inbox row exists for acknowledged event');
  assert.equal(inboxRow.idempotencyKey, outboxRow.idempotencyKey);
  assert.equal(inboxRow.eventType, 'PAYABLES_INVOICE_POSTED');
  assert.equal(inboxRow.sourceSystem, 'entry.books.ap');
  assert.equal(Number(inboxRow.journalEntryId), Number(persistedInvoice.journalEntryId));
  const journalEntry = booksDb.prepare(`
    SELECT id, ledger_id AS ledgerId, entry_date AS entryDate, entry_type AS entryType,
           source_module_key AS sourceModuleKey
    FROM journal_entries WHERE id = ?
  `).get(Number(persistedInvoice.journalEntryId));
  assert.ok(journalEntry, 'Books journal entry exists');
  assert.equal(journalEntry.entryType, 'standard');
  assert.equal(journalEntry.sourceModuleKey, 'entry.books.ap');
  const journalLines = booksDb.prepare(`
    SELECT account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents
    FROM journal_lines WHERE entry_id = ? ORDER BY id ASC
  `).all(Number(persistedInvoice.journalEntryId));
  assert.equal(journalLines.length, 2);
  assert.equal(journalLines.reduce((sum, line) => sum + Number(line.debitCents), 0), 125000);
  assert.equal(journalLines.reduce((sum, line) => sum + Number(line.creditCents), 0), 125000);
  assert.deepEqual(
    new Set(journalLines.map((line) => Number(line.accountId))),
    new Set([Number(fx.accounts.expenseId), Number(fx.accounts.controlId)])
  );

  // Replaying outbox dispatch and the Books receiver request must not duplicate effects.
  const replayDispatch = await reqJson(base, 'POST', '/payables/api/v1/outbox/dispatch', {
    cookie: makerCookie,
    headers: actionHeader,
    body: {},
  });
  assert.equal(replayDispatch.status, 200, JSON.stringify(replayDispatch.data));
  assert.equal(replayDispatch.data.postedCount, 0);
  const countAfterReplay = booksDb.prepare(`
    SELECT COUNT(*) AS count FROM ledger_events_inbox WHERE idempotency_key = ?
  `).get(outboxRow.idempotencyKey);
  assert.equal(Number(countAfterReplay.count), 1);

  const reportResponse = await reqJson(base, 'GET', `/api/v1/business-actions/${businessActionId}/report`, {
    cookie: booksAdminCookie,
  });
  assert.equal(reportResponse.status, 200, JSON.stringify(reportResponse.data));
  const report = reportResponse.data.report;
  assert.equal(report.reportVersion, '1.0');
  assert.equal(report.businessActionId, businessActionId);
  assert.equal(report.rootBusinessActionId, businessActionId);
  assert.equal(report.heading.originatingModule, 'entry.books.ap');
  assert.equal(report.heading.outcome, 'COMPLETED');
  assert.equal(report.completeness.status, 'COMPLETE');
  assert.ok(report.timeline.some((step) => step.moduleKey === 'entry.books.ap'));
  const booksEvidence = report.timeline.find((step) => step.moduleKey === 'entry.books'
    && Number(step.identifiers.booksEventId) === Number(persistedInvoice.booksEventId));
  assert.ok(booksEvidence, 'report timeline contains the Books receiver evidence');
  assert.equal(Number(booksEvidence.identifiers.booksJournalEntryId), Number(persistedInvoice.journalEntryId));
  assert.equal(booksEvidence.identifiers.sourceAuditRef, `ledger_events_inbox:${persistedInvoice.booksEventId}`);
  assert.equal(report.financialImpact.journals.some((journal) =>
    Number(journal.journalEntryId) === Number(persistedInvoice.journalEntryId)
    && Number(journal.booksEventId) === Number(persistedInvoice.booksEventId)
  ), true);
  assert.ok(report.moduleImpacts.some((impact) => impact.moduleKey === 'entry.books.ap'));
  assert.ok(report.moduleImpacts.some((impact) => impact.moduleKey === 'entry.books'));

  const moduleAuditRef = report.timeline.find((step) => step.identifiers.sourceAuditRef?.startsWith('module_audit_events:'))?.identifiers.sourceAuditRef;
  assert.ok(moduleAuditRef, 'a module audit record is linked to the action');
  for (const auditRef of [moduleAuditRef, `ledger_events_inbox:${persistedInvoice.booksEventId}`]) {
    const fromAudit = await reqJson(base, 'GET', `/api/v1/audit-records/action-report?auditRecordId=${encodeURIComponent(auditRef)}`, {
      cookie: booksAdminCookie,
    });
    assert.equal(fromAudit.status, 200, JSON.stringify(fromAudit.data));
    assert.equal(fromAudit.data.report.rootBusinessActionId, businessActionId);
    assert.equal(fromAudit.data.report.heading.outcome, 'COMPLETED');
    assert.equal(fromAudit.data.report.timeline.length, report.timeline.length);
  }
});

test('#1127 AC-05.1: mounted rejection under the same action is reported truthfully as partial completion', async (t) => {
  const fx = await createMountedPayablesFixture(t);
  const { base, makerCookie, booksAdminCookie } = fx;
  const supplierResponse = await reqJson(base, 'POST', '/payables/api/v1/suppliers', {
    cookie: makerCookie,
    body: { bookId: fx.sys.slug, legalName: 'Lineage 1127 Rejection Supplier Pty Ltd' },
  });
  assert.equal(supplierResponse.status, 201, JSON.stringify(supplierResponse.data));
  const businessActionId = supplierResponse.headers.businessActionId;
  const actionHeader = { 'X-Business-Action-Id': businessActionId };

  const rejected = await reqJson(base, 'POST', '/payables/api/v1/suppliers', {
    cookie: makerCookie,
    headers: actionHeader,
    body: { bookId: fx.sys.slug },
  });
  assert.ok(rejected.status >= 400 && rejected.status < 500, JSON.stringify(rejected.data));
  assert.equal(rejected.headers.businessActionId, businessActionId);

  const reportResponse = await reqJson(base, 'GET', `/api/v1/business-actions/${businessActionId}/report`, {
    cookie: booksAdminCookie,
  });
  assert.equal(reportResponse.status, 200, JSON.stringify(reportResponse.data));
  const report = reportResponse.data.report;
  assert.equal(report.heading.outcome, 'PARTIALLY_COMPLETED');
  assert.equal(report.completeness.status, 'PARTIAL');
  assert.ok(report.exceptionsAndOutstanding.some((item) => item.outcome === 'rejected'));
});

test('#1127 AC-05.1: mounted Payables outbox delivery to Books after a receiver timeout is replayed without duplicate journals', async (t) => {
  const fx = await createMountedPayablesFixture(t);
  const { base, makerCookie, booksAdminCookie } = fx;
  const supplierResponse = await reqJson(base, 'POST', '/payables/api/v1/suppliers', {
    cookie: makerCookie,
    body: { bookId: fx.sys.slug, legalName: 'Lineage 1127 Timeout Supplier Pty Ltd' },
  });
  assert.equal(supplierResponse.status, 201, JSON.stringify(supplierResponse.data));
  const businessActionId = supplierResponse.headers.businessActionId;
  const actionHeader = { 'X-Business-Action-Id': businessActionId };
  const supplierId = supplierResponse.data.supplier.id;
  const po = await reqJson(base, 'POST', '/payables/api/v1/purchase-orders', {
    cookie: makerCookie,
    headers: actionHeader,
    body: { bookId: fx.sys.slug, supplierId, poNumber: 'PO-1127-TIMEOUT', subtotalCents: 50000, taxCents: 0 },
  });
  assert.equal(po.status, 201, JSON.stringify(po.data));
  const receipt = await reqJson(base, 'POST', '/payables/api/v1/receipts', {
    cookie: makerCookie,
    headers: actionHeader,
    body: { bookId: fx.sys.slug, purchaseOrderId: po.data.purchaseOrder.id, supplierId, receivedCents: 50000 },
  });
  assert.equal(receipt.status, 201, JSON.stringify(receipt.data));
  const invoice = await reqJson(base, 'POST', '/payables/api/v1/invoices', {
    cookie: makerCookie,
    headers: actionHeader,
    body: {
      bookId: fx.sys.slug,
      supplierId,
      purchaseOrderId: po.data.purchaseOrder.id,
      invoiceNumber: 'INV-1127-TIMEOUT',
      invoiceDate: '2027-01-02',
      dueDate: '2027-02-02',
      subtotalCents: 50000,
      taxCents: 0,
      taxTreatment: 'NONE',
      requireThreeWayMatch: true,
    },
  });
  assert.equal(invoice.status, 201, JSON.stringify(invoice.data));
  const invoiceId = invoice.data.invoice.id;

  const originalFetch = globalThis.fetch;
  let injectResponseLoss = true;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/api/v1/ledger-events') && String(init?.method || 'GET').toUpperCase() === 'POST') {
      if (injectResponseLoss) {
        injectResponseLoss = false;
        const committed = await originalFetch(input, init);
        assert.equal(committed.status, 201, await committed.clone().text());
        throw new Error('Injected timeout after Books committed the ledger event.');
      }
    }
    return originalFetch(input, init);
  };
  try {
    const firstDispatch = await reqJson(base, 'POST', '/payables/api/v1/outbox/dispatch', {
      cookie: makerCookie,
      headers: actionHeader,
      body: {},
    });
    assert.equal(firstDispatch.status, 200, JSON.stringify(firstDispatch.data));
    assert.ok(firstDispatch.data.failedCount >= 1 || firstDispatch.data.failed >= 1, JSON.stringify(firstDispatch.data));

    const payablesDbForRetry = new DatabaseSync(fx.payablesDbPath);
    try {
      payablesDbForRetry.exec('PRAGMA busy_timeout = 5000');
      const row = payablesDbForRetry.prepare(`
        SELECT status, attempts, next_retry_at AS nextRetryAt
        FROM payables_events_outbox WHERE aggregate_id = ? ORDER BY id DESC LIMIT 1
      `).get(Number(invoiceId));
      assert.equal(row.status, 'failed');
      assert.ok(Number(row.attempts) >= 1);
      assert.ok(row.nextRetryAt, 'failed delivery schedules a retry');
      payablesDbForRetry.prepare(`
        UPDATE payables_events_outbox
        SET next_retry_at = '2000-01-01T00:00:00.000Z'
        WHERE aggregate_id = ?
      `).run(Number(invoiceId));
    } finally {
      payablesDbForRetry.close();
    }

    const retryDispatch = await reqJson(base, 'POST', '/payables/api/v1/outbox/dispatch', {
      cookie: makerCookie,
      headers: actionHeader,
      body: {},
    });
    assert.equal(retryDispatch.status, 200, JSON.stringify(retryDispatch.data));
    assert.ok(retryDispatch.data.postedCount >= 1, JSON.stringify(retryDispatch.data));
  } finally {
    globalThis.fetch = originalFetch;
  }

  const payablesDb = new DatabaseSync(fx.payablesDbPath);
  let persistedInvoice;
  let outboxRow;
  try {
    payablesDb.exec('PRAGMA busy_timeout = 5000');
    persistedInvoice = payablesDb.prepare(`
      SELECT posting_status AS postingStatus, books_event_id AS booksEventId,
             journal_entry_id AS journalEntryId
      FROM payables_invoices WHERE id = ?
    `).get(Number(invoiceId));
    outboxRow = payablesDb.prepare(`
      SELECT idempotency_key AS idempotencyKey, status, ledger_event_id AS ledgerEventId,
             journal_entry_id AS journalEntryId
      FROM payables_events_outbox WHERE aggregate_id = ? ORDER BY id DESC LIMIT 1
    `).get(Number(invoiceId));
  } finally {
    payablesDb.close();
  }
  assert.equal(persistedInvoice.postingStatus, 'POSTED');
  assert.equal(outboxRow.status, 'posted');
  assert.equal(Number(outboxRow.ledgerEventId), Number(persistedInvoice.booksEventId));
  assert.equal(Number(outboxRow.journalEntryId), Number(persistedInvoice.journalEntryId));

  const booksDb = fx.ctx.db;
  const eventCount = booksDb.prepare(`
    SELECT COUNT(*) AS count FROM ledger_events_inbox WHERE idempotency_key = ?
  `).get(outboxRow.idempotencyKey);
  assert.equal(Number(eventCount.count), 1);
  const journalCount = booksDb.prepare('SELECT COUNT(*) AS count FROM journal_entries WHERE id = ?')
    .get(Number(persistedInvoice.journalEntryId));
  assert.equal(Number(journalCount.count), 1);

  const reportResponse = await reqJson(base, 'GET', `/api/v1/business-actions/${businessActionId}/report`, {
    cookie: booksAdminCookie,
  });
  assert.equal(reportResponse.status, 200, JSON.stringify(reportResponse.data));
  const report = reportResponse.data.report;
  assert.equal(report.heading.outcome, 'COMPLETED');
  const booksEvidence = report.timeline.filter((step) => step.moduleKey === 'entry.books'
    && Number(step.identifiers.booksEventId) === Number(persistedInvoice.booksEventId));
  assert.ok(booksEvidence.length >= 1);
  assert.equal(Number(report.financialImpact.journals[0].journalEntryId), Number(persistedInvoice.journalEntryId));
});

async function createMountedStockFixture(t) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ba-1127-stock-'));
  let catalog = null;
  let srv = null;
  catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });
  const sys = catalog.createSystem(
    {
      name: 'Business Action Stock 1127',
      slug: 'ba-1127-stock',
      environment: 'prod',
      enabledModules: ['stock'],
      adminUser: {
        username: 'admin.1127s',
        givenName: 'Admin',
        familyName: '1127S',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );
  const ctx = catalog.getSystemContext(sys.slug);
  ctx.auth.createUser({
    username: 'books.admin',
    givenName: 'Books',
    familyName: 'Admin',
    password: 'BooksAdminPassword123!',
    role: 'admin',
    allSystemsAccess: true,
  });
  createUserWithGrants(ctx, {
    username: 'stock.operator',
    password: 'StockPassword123!',
    modules: { books: OWNER_ALL, stock: OWNER_ALL },
  });
  const app = createApp(catalog, { erpDataDir: tmpDir });
  srv = await startHttpServer(app);
  const base = srv.baseUrl;
  t.after(async () => {
    if (srv) await srv.close();
    if (catalog) await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  const booksAdminCookie = await loginAs(base, sys.slug, 'books.admin', 'BooksAdminPassword123!', 'admin');
  const stockCookie = await loginAs(base, sys.slug, 'stock.operator', 'StockPassword123!');
  const createAccount = async (body) => {
    const response = await reqJson(base, 'POST', '/api/v1/accounts', { cookie: booksAdminCookie, body });
    assert.equal(response.status, 201, JSON.stringify(response.data));
    return response.data.account.id;
  };
  const inventoryAccountId = await createAccount({ code: 'Z1127INV', name: '1127 Stock Inventory', type: 'asset' });
  const cogsAccountId = await createAccount({ code: 'Z1127COGS', name: '1127 Stock COGS', type: 'expense' });
  const offsetAccountId = await createAccount({ code: 'Z1127OFF', name: '1127 Stock Purchase Offset', type: 'liability' });
  return { base, sys, ctx, catalog, booksAdminCookie, stockCookie, inventoryAccountId, cogsAccountId, offsetAccountId };
}

test('#1127 AC-05.1: mounted Stock purchase and reversal append Books journals to one business action', async (t) => {
  const fx = await createMountedStockFixture(t);
  const itemResponse = await reqJson(fx.base, 'POST', '/stock/api/v1/items', {
    cookie: fx.stockCookie,
    body: {
      sku: 'SKU-1127',
      name: 'Lineage 1127 Stock Item',
      costingMethod: 'fifo',
      inventoryAccountId: fx.inventoryAccountId,
      cogsAccountId: fx.cogsAccountId,
    },
  });
  assert.equal(itemResponse.status, 201, JSON.stringify(itemResponse.data));
  const businessActionId = itemResponse.headers.businessActionId;
  assert.match(businessActionId, /^ba_[0-9a-f-]{36}$/, 'Stock item creation opens the business action');
  const actionHeader = { 'X-Business-Action-Id': businessActionId };
  const itemId = itemResponse.data.item.id;

  const purchaseResponse = await reqJson(fx.base, 'POST', `/stock/api/v1/items/${itemId}/purchase`, {
    cookie: fx.stockCookie,
    headers: { ...actionHeader, 'Idempotency-Key': 'ba-1127-stock-purchase' },
    body: {
      movementDate: '2027-01-02',
      quantity: 2,
      unitCostCents: 1750,
      offsetAccountId: fx.offsetAccountId,
    },
  });
  assert.equal(purchaseResponse.status, 201, JSON.stringify(purchaseResponse.data));
  assert.equal(purchaseResponse.headers.businessActionId, businessActionId);
  assert.equal(purchaseResponse.data.posting.status, 'posted');
  const purchaseJournalId = Number(purchaseResponse.data.posting.journalEntryId);
  const purchaseEventId = Number(purchaseResponse.data.posting.ledgerEventId);
  assert.ok(purchaseJournalId > 0);
  assert.ok(purchaseEventId > 0);

  const booksDb = fx.ctx.db;
  const purchaseEvent = booksDb.prepare(`
    SELECT id, event_type AS eventType, journal_entry_id AS journalEntryId
    FROM ledger_events_inbox WHERE id = ?
  `).get(purchaseEventId);
  assert.ok(purchaseEvent);
  assert.equal(purchaseEvent.eventType, 'STOCK_INVENTORY_PURCHASED');
  assert.equal(Number(purchaseEvent.journalEntryId), purchaseJournalId);
  const purchaseJournal = booksDb.prepare(`
    SELECT id, entry_type AS entryType FROM journal_entries WHERE id = ?
  `).get(purchaseJournalId);
  assert.equal(purchaseJournal.entryType, 'standard');
  const originalMovementId = Number(String(booksDb.prepare(
    'SELECT external_ref AS externalRef FROM ledger_events_inbox WHERE id = ?'
  ).get(purchaseEventId).externalRef).split(':').at(-1));
  assert.ok(originalMovementId > 0);

  const reversalResponse = await reqJson(fx.base, 'POST', `/stock/api/v1/inventory-movements/${originalMovementId}/reverse`, {
    cookie: fx.stockCookie,
    headers: { ...actionHeader, 'Idempotency-Key': 'ba-1127-stock-reverse' },
    body: {
      reversalDate: '2027-01-03',
      reason: 'Correcting a misposted stock receipt within the same business action.',
    },
  });
  assert.equal(reversalResponse.status, 201, JSON.stringify(reversalResponse.data));
  assert.equal(reversalResponse.headers.businessActionId, businessActionId);
  assert.equal(reversalResponse.data.posting.status, 'posted');
  const reversalJournalId = Number(reversalResponse.data.posting.journalEntryId);
  const reversalEventId = Number(reversalResponse.data.posting.ledgerEventId);
  assert.ok(reversalJournalId > 0);
  assert.ok(reversalEventId > 0);

  const reversalEvent = booksDb.prepare(`
    SELECT id, event_type AS eventType, journal_entry_id AS journalEntryId
    FROM ledger_events_inbox WHERE id = ?
  `).get(reversalEventId);
  assert.equal(reversalEvent.eventType, 'STOCK_INVENTORY_MOVEMENT_REVERSED');
  const reversalJournal = booksDb.prepare(`
    SELECT id, entry_type AS entryType, reverses_entry_id AS reversesEntryId,
           voided_by_entry_id AS voidedByEntryId
    FROM journal_entries WHERE id = ?
  `).get(reversalJournalId);
  assert.equal(reversalJournal.entryType, 'reversal');
  assert.equal(Number(reversalJournal.reversesEntryId), purchaseJournalId);
  const originalAfterReversal = booksDb.prepare(`
    SELECT voided_by_entry_id AS voidedByEntryId FROM journal_entries WHERE id = ?
  `).get(purchaseJournalId);
  assert.equal(Number(originalAfterReversal.voidedByEntryId), reversalJournalId);

  const reportResponse = await reqJson(fx.base, 'GET', `/api/v1/business-actions/${businessActionId}/report`, {
    cookie: fx.booksAdminCookie,
  });
  assert.equal(reportResponse.status, 200, JSON.stringify(reportResponse.data));
  const report = reportResponse.data.report;
  assert.equal(report.heading.originatingModule, 'entry.stock');
  assert.equal(report.heading.outcome, 'COMPLETED');
  assert.ok(report.timeline.some((step) => step.moduleKey === 'entry.stock'));
  assert.ok(report.timeline.some((step) => Number(step.identifiers.booksEventId) === purchaseEventId));
  assert.ok(report.timeline.some((step) => Number(step.identifiers.booksEventId) === reversalEventId));
  assert.ok(report.financialImpact.journals.some((journal) => Number(journal.journalEntryId) === purchaseJournalId));
  assert.ok(report.financialImpact.journals.some((journal) => Number(journal.journalEntryId) === reversalJournalId));

  const fromEventAudit = await reqJson(fx.base, 'GET', `/api/v1/audit-records/action-report?auditRecordId=${encodeURIComponent(`ledger_events_inbox:${purchaseEventId}`)}`, {
    cookie: fx.booksAdminCookie,
  });
  assert.equal(fromEventAudit.status, 200, JSON.stringify(fromEventAudit.data));
  assert.equal(fromEventAudit.data.report.rootBusinessActionId, businessActionId);
  assert.equal(fromEventAudit.data.report.heading.outcome, 'COMPLETED');
  assert.equal(fromEventAudit.data.report.financialImpact.journals.length, report.financialImpact.journals.length);
});
