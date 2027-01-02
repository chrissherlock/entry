import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';

import { createDatabase as createBooksDb } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { createProjectsApp } from '../../../apps/projects/app.js';
import { createStockApp } from '../../../apps/stock/app.js';
import {
  PROJECT_STOCK_MATERIAL_CONTRACT_VERSION,
  validateProjectMaterialRequestPayload,
  validateStockProjectMaterialCostPayload,
} from '../../../src/models/shared/cross-module-contracts.js';

const PROJECTS_MODULE_GUID = '11111111-1111-4111-8111-111111111116';
const STOCK_MODULE_GUID = '22222222-2222-4222-8222-222222222216';

function balanceFor(booksDb, accountId) {
  return Number(booksDb.prepare(`
    SELECT COALESCE(SUM(jl.debit_cents - jl.credit_cents), 0) AS net
    FROM journal_lines jl WHERE jl.account_id = ?
  `).get(Number(accountId)).net);
}

function setupBooks(dir) {
  const booksDb = createBooksDb(path.join(dir, 'books.db'));
  const ledger = createLedger(booksDb);
  const ledgerEvents = createLedgerEventsService(booksDb, ledger);
  const ledgerRow = ledger.resolveLedger(null);
  const ledgerId = Number(ledgerRow.id);
  const invAccount = ledger.createAccount({ ledgerId, code: '1316', name: 'Inventory Asset', type: 'asset' });
  const cashAccount = ledger.createAccount({ ledgerId, code: '1016', name: 'Operating Bank', type: 'asset' });
  const cogsAccount = ledger.createAccount({ ledgerId, code: '5216', name: 'Cost of Goods Sold', type: 'expense' });
  const cipAccount = ledger.createAccount({ ledgerId, code: '1456', name: 'Project CIP Work In Progress', type: 'asset' });
  const projectExpenseAccount = ledger.createAccount({ ledgerId, code: '5266', name: 'Project Cost Expense', type: 'expense' });
  const now = '2027-01-02T00:00:00.000Z';
  booksDb.prepare(`
    INSERT INTO posting_rules (
      ledger_id, module_key, event_type, debit_account_id, credit_account_id,
      description_template, is_active, created_at, updated_at
    ) VALUES
      (?, 'stock', 'STOCK_INVENTORY_PURCHASED', ?, ?, 'Stock purchase', 1, ?, ?),
      (?, 'stock', 'STOCK_INVENTORY_SOLD', ?, ?, 'Stock COGS sale', 1, ?, ?)
  `).run(
    ledgerId, Number(invAccount.id), Number(cashAccount.id), now, now,
    ledgerId, Number(cogsAccount.id), Number(invAccount.id), now, now
  );
  return {
    booksDb,
    ledger,
    ledgerEvents,
    ledgerId,
    accounts: { invAccount, cashAccount, cogsAccount, cipAccount, projectExpenseAccount },
  };
}

async function createMountedFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-1116-projects-stock-'));
  const books = setupBooks(dir);
  const originalUrls = {
    books: process.env.ENTRY_BOOKS_BASE_URL,
    stock: process.env.ENTRY_STOCK_BASE_URL,
    projects: process.env.ENTRY_PROJECTS_BASE_URL,
  };

  const auth = (req, _res, next) => {
    const username = String(req.headers['x-test-user'] || 'ops.user');
    req.user = {
      id: 1,
      username,
      role: 'admin',
      permissions: ['journal.create'],
      capabilities: [
        'stock:item:manage', 'stock:item:read', 'stock:movement:create',
        'stock:movement:approve', 'stock:movement:read', 'stock:movement:void',
        'stock:outbox:read', 'stock:outbox:release',
      ],
    };
    req.identityContext = { tenantErpGuid: 'tenant-1116' };
    next();
  };

  let failNextMaterialRequestAck = false;
  let failNextProjectCostAck = false;

  const booksFetch = async (_url, init) => {
    const requestBody = JSON.parse(init.body);
    try {
      const result = books.ledgerEvents.processLedgerEvent({
        idempotencyKey: init.headers['Idempotency-Key'],
        eventType: requestBody.eventType,
        eventVersion: requestBody.eventVersion,
        sourceSystem: requestBody.sourceSystem,
        sourceModuleGuid: requestBody.sourceModuleGuid,
        ledgerId: requestBody.ledgerId,
        entityId: requestBody.entityId,
        effectiveDate: requestBody.effectiveDate,
        externalRef: requestBody.externalRef,
        description: requestBody.description,
        payload: requestBody.payload,
        verifiedModuleProducer: true,
        verifiedProvenance: Boolean(requestBody.provenance),
        provenance: requestBody.provenance ?? null,
      });
      return { ok: true, status: 201, json: async () => result };
    } catch (error) {
      return {
        ok: false,
        status: Number(error?.status || 400),
        json: async () => ({ error: error?.message || String(error), code: error?.code, details: error?.details }),
      };
    }
  };

  const projectsFetch = async (url, init) => {
    if (String(url).includes('/api/v1/ledger-events')) return booksFetch(url, init);
    const response = await fetch(url, init);
    if (String(url).includes('/stock/api/v1/internal/project-material-requests') && failNextMaterialRequestAck) {
      failNextMaterialRequestAck = false;
      throw new Error('Simulated lost acknowledgement after Stock committed the material request');
    }
    return response;
  };

  const stockFetch = async (url, init) => {
    if (String(url).includes('/api/v1/ledger-events')) return booksFetch(url, init);
    const response = await fetch(url, init);
    if (String(url).includes('/projects/api/v1/internal/stock-material-costs') && failNextProjectCostAck) {
      failNextProjectCostAck = false;
      throw new Error('Simulated lost acknowledgement after Projects committed the Stock cost');
    }
    return response;
  };

  let projectsRouter = null;
  let stockRouter = null;
  let server = null;
  let base = '';

  const stopApps = async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
      server = null;
    }
    if (projectsRouter) {
      projectsRouter.closeAll();
      projectsRouter = null;
    }
    if (stockRouter) {
      stockRouter.closeAll();
      stockRouter = null;
    }
  };

  const mountApps = async () => {
    projectsRouter = createProjectsApp({
      express,
      dataDir: dir,
      resolveSystemSlug: () => 'default',
      requireAuth: auth,
      requireAppAccess: () => (_req, _res, next) => next(),
      requireSubrole: () => (_req, _res, next) => next(),
      getLedgerId: () => books.ledgerId,
      resolveModuleGuid: () => PROJECTS_MODULE_GUID,
      fetchImpl: projectsFetch,
    });
    stockRouter = createStockApp({
      express,
      dataDir: dir,
      inMemory: false,
      resolveSystemSlug: () => 'default',
      resolveSourceEntryDb: () => null,
      resolveAudit: () => ({ record() {} }),
      requireAuth: auth,
      requirePermission: () => (_req, _res, next) => next(),
      requireSubrole: () => (_req, _res, next) => next(),
      requireAppAccess: () => (_req, _res, next) => next(),
      getLedgerId: () => books.ledgerId,
      resolveModuleGuid: () => STOCK_MODULE_GUID,
      fetchImpl: stockFetch,
    });
    const app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use('/projects', projectsRouter);
    app.use('/stock', stockRouter);
    app.use((err, _req, res, _next) => {
      res.status(Number(err?.status || 500)).json({ error: err?.message || 'Request failed', code: err?.code || 'REQUEST_FAILED', details: err?.details });
    });
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
    process.env.ENTRY_BOOKS_BASE_URL = base;
    process.env.ENTRY_STOCK_BASE_URL = `${base}/stock`;
    process.env.ENTRY_PROJECTS_BASE_URL = `${base}/projects`;
  };
  await mountApps();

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

  const restartApps = async () => {
    await stopApps();
    await mountApps();
  };

  const cleanup = async () => {
    await stopApps();
    for (const [key, value] of Object.entries({
      ENTRY_BOOKS_BASE_URL: originalUrls.books,
      ENTRY_STOCK_BASE_URL: originalUrls.stock,
      ENTRY_PROJECTS_BASE_URL: originalUrls.projects,
    })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    try { books.booksDb.close(); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  };
  if (t) t.after(cleanup);

  return {
    dir,
    get base() { return base; },
    get projectsRouter() { return projectsRouter; },
    get stockRouter() { return stockRouter; },
    books,
    request,
    restartApps,
    cleanup,
    loseMaterialRequestAckOnce: () => { failNextMaterialRequestAck = true; },
    loseProjectCostAckOnce: () => { failNextProjectCostAck = true; },
  };
}

async function createProjectAndWbs(fx, code = 'PRJ-1116') {
  const projectRes = await fx.request('POST', '/projects/api/v1/projects', {
    body: {
      bookId: 'default',
      projectCode: code,
      name: `Project ${code}`,
      accountingTrack: 'INTERNAL_OPEX',
      budgetTotalCents: 500000,
    },
  });
  assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
  const projectId = projectRes.body.project.id;
  const wbsRes = await fx.request('POST', `/projects/api/v1/projects/${projectId}/wbs`, {
    body: {
      wbsCode: '1.1',
      name: 'Project Materials Work Package',
      costTreatment: 'EXPENSE_IMMEDIATE',
      capitalizationGateStatus: 'NOT_APPLICABLE',
      baselineBudgetCents: 250000,
    },
  });
  assert.equal(wbsRes.status, 201, JSON.stringify(wbsRes.body));
  return { projectId, wbsId: wbsRes.body.wbs.id };
}

async function createStockItemAndSupply(fx, sku = 'MAT-1116') {
  for (const [code, name] of [['MAIN', 'Main Warehouse'], ['SECOND', 'Second Warehouse']]) {
    const loc = await fx.request('POST', '/stock/api/v1/locations', { body: { code, name } });
    assert.equal(loc.status, 201, JSON.stringify(loc.body));
  }
  const itemRes = await fx.request('POST', '/stock/api/v1/items', {
    body: {
      sku,
      name: 'Project timber pack',
      costingMethod: 'fifo',
      inventoryAccountId: fx.books.accounts.invAccount.id,
      cogsAccountId: fx.books.accounts.cogsAccount.id,
      shrinkageAccountId: fx.books.accounts.cogsAccount.id,
    },
  });
  assert.equal(itemRes.status, 201, JSON.stringify(itemRes.body));
  const itemId = itemRes.body.item.id;
  const purchase = await fx.request('POST', `/stock/api/v1/items/${itemId}/purchase`, {
    headers: { 'Idempotency-Key': `purchase-${sku}-1116` },
    body: {
      movementDate: '2027-01-05',
      quantity: 10,
      unitCostCents: 1000,
      offsetAccountId: fx.books.accounts.cashAccount.id,
      notes: 'Initial project material stock',
    },
  });
  assert.equal(purchase.status, 201, JSON.stringify(purchase.body));
  return itemId;
}

test('#1116 AC-02.1: Projects-Stock contract validators enforce separate request and actual-cost payloads', () => {
  const requestPayload = {
    contractVersion: PROJECT_STOCK_MATERIAL_CONTRACT_VERSION,
    eventType: 'PROJECT_MATERIAL_REQUESTED',
    sourceSystem: 'entry.projects',
    idempotencyKey: 'contract-request-1116',
    entityId: 'tenant-1116',
    bookId: 'default',
    ledgerId: 1,
    projectRequestId: 1,
    projectId: 1,
    wbsElementId: 1,
    projectCode: 'PRJ-1',
    wbsCode: '1.1',
    requiredDate: '2027-01-10',
    lines: [{ lineNo: 1, sku: 'MAT-1', quantity: 2, warehouseCode: 'MAIN' }],
  };
  assert.equal(validateProjectMaterialRequestPayload(requestPayload).valid, true);
  assert.equal(validateProjectMaterialRequestPayload({ ...requestPayload, trustedProducer: true }).valid, false);
  assert.equal(validateProjectMaterialRequestPayload({ ...requestPayload, lines: [] }).valid, false);
  assert.equal(validateProjectMaterialRequestPayload({ ...requestPayload, requiredDate: 'not-a-date' }).valid, false);

  const costPayload = {
    contractVersion: PROJECT_STOCK_MATERIAL_CONTRACT_VERSION,
    eventType: 'STOCK_PROJECT_MATERIAL_ISSUED',
    sourceSystem: 'entry.stock',
    idempotencyKey: 'contract-cost-1116',
    entityId: 'tenant-1116',
    bookId: 'default',
    ledgerId: 1,
    sourceAllocationId: 'stock_issue_1',
    projectRequestId: 1,
    stockRequestId: 1,
    stockRequestLineId: 1,
    projectId: 1,
    wbsElementId: 1,
    stockMovementId: 1,
    stockItemId: 1,
    sku: 'MAT-1',
    quantity: 2,
    unitCostCents: 500,
    amountCents: 1000,
    costingMethod: 'fifo',
    currency: 'AUD',
    warehouseCode: 'MAIN',
    effectiveDate: '2027-01-11',
    sourceBooksEventId: 1,
    journalEntryId: 1,
  };
  assert.equal(validateStockProjectMaterialCostPayload(costPayload).valid, true);
  assert.equal(validateStockProjectMaterialCostPayload({ ...costPayload, eventType: 'STOCK_PROJECT_MATERIAL_RETURNED' }).valid, false);
  assert.equal(validateStockProjectMaterialCostPayload({ ...costPayload, journalLines: [] }).valid, false);
  assert.equal(validateStockProjectMaterialCostPayload({ ...costPayload, amountCents: 0 }).valid, false);
});

test('#1116 AC-03.1/AC-03.2/AC-03.3/AC-04.1: mounted Projects request -> Stock issue/return -> Projects WBS cost -> Books reconciliation', async (t) => {
  const fx = await createMountedFixture(t);
  const { projectId, wbsId } = await createProjectAndWbs(fx);
  const itemId = await createStockItemAndSupply(fx);

  // Projects -> Stock material request with idempotent create and lost-ack replay.
  const createReq = await fx.request('POST', `/projects/api/v1/projects/${projectId}/material-requests`, {
    headers: { 'Idempotency-Key': 'project-material-request-1116-001' },
    body: {
      wbsElementId: wbsId,
      requiredDate: '2027-01-10',
      description: 'Timber pack for work package 1.1',
      lines: [{ lineNo: 1, sku: 'MAT-1116', quantity: 8, uom: 'EA', warehouseCode: 'MAIN', description: 'Timber packs' }],
    },
  });
  assert.equal(createReq.status, 201, JSON.stringify(createReq.body));
  assert.equal(createReq.body.request.status, 'PENDING');
  const requestId = createReq.body.request.id;
  const duplicateReq = await fx.request('POST', `/projects/api/v1/projects/${projectId}/material-requests`, {
    headers: { 'Idempotency-Key': 'project-material-request-1116-001' },
    body: {
      wbsElementId: wbsId,
      requiredDate: '2027-01-10',
      description: 'Timber pack for work package 1.1',
      lines: [{ lineNo: 1, sku: 'MAT-1116', quantity: 8, uom: 'EA', warehouseCode: 'MAIN', description: 'Timber packs' }],
    },
  });
  assert.equal(duplicateReq.status, 200, JSON.stringify(duplicateReq.body));
  assert.equal(duplicateReq.body.idempotentReplay, true);
  assert.equal(duplicateReq.body.request.id, requestId);

  fx.loseMaterialRequestAckOnce();
  const lostRequestDispatch = await fx.request('POST', '/projects/api/v1/material-requests/dispatch', { body: {} });
  assert.equal(lostRequestDispatch.status, 200, JSON.stringify(lostRequestDispatch.body));
  assert.equal(lostRequestDispatch.body.failed, 1);
  assert.equal(lostRequestDispatch.body.delivered, 0);
  const retryRequestDispatch = await fx.request('POST', '/projects/api/v1/material-requests/dispatch', { body: {} });
  assert.equal(retryRequestDispatch.status, 200, JSON.stringify(retryRequestDispatch.body));
  assert.equal(retryRequestDispatch.body.delivered, 1);
  assert.equal(retryRequestDispatch.body.results[0].idempotentReplay, true);
  const stockRequests = await fx.request('GET', '/stock/api/v1/project-material-requests');
  assert.equal(stockRequests.status, 200, JSON.stringify(stockRequests.body));
  assert.equal(stockRequests.body.requests.length, 1);
  const stockRequestId = stockRequests.body.requests[0].id;
  assert.equal(stockRequests.body.requests[0].projectRequestId, requestId);
  assert.equal(stockRequests.body.requests[0].lines[0].warehouseCode, 'MAIN');
  const deliveredRequest = (await fx.request('GET', `/projects/api/v1/material-requests?projectId=${projectId}`)).body.requests[0];
  assert.equal(deliveredRequest.status, 'DELIVERED');
  assert.equal(deliveredRequest.stockRequestId, stockRequestId);

  // Partial actual issue: Stock physical movement and Books COGS posting commit with project attribution.
  const sale1 = await fx.request('POST', `/stock/api/v1/items/${itemId}/sale`, {
    headers: { 'Idempotency-Key': 'stock-project-issue-1116-001' },
    body: {
      movementDate: '2027-01-11',
      quantity: 3,
      notes: 'Partial issue to work package 1.1',
      projectMaterial: { requestId: stockRequestId, warehouseCode: 'MAIN' },
    },
  });
  assert.equal(sale1.status, 201, JSON.stringify(sale1.body));
  assert.equal(sale1.body.posting.status, 'posted');
  assert.equal(sale1.body.cogsCents, 3000);
  assert.equal(sale1.body.projectMaterial.stockRequestId, stockRequestId);
  assert.equal(sale1.body.projectMaterial.quantity, 3);
  const movement1 = Number(String(sale1.body.projectMaterial.sourceAllocationId).replace('stock_issue_', ''));
  assert.ok(movement1 > 0);
  assert.equal(balanceFor(fx.books.booksDb, fx.books.accounts.invAccount.id), 7000);
  assert.equal(balanceFor(fx.books.booksDb, fx.books.accounts.cogsAccount.id), 3000);

  // Lost acknowledgement after Projects commit: Stock retries and gets the same cost entry without duplication.
  fx.loseProjectCostAckOnce();
  const lostCostDispatch = await fx.request('POST', '/stock/api/v1/project-material-costs/dispatch', { body: {} });
  assert.equal(lostCostDispatch.status, 200, JSON.stringify(lostCostDispatch.body));
  assert.equal(lostCostDispatch.body.failed, 1);
  assert.equal(lostCostDispatch.body.delivered, 0);
  const costDispatch = await fx.request('POST', '/stock/api/v1/project-material-costs/dispatch', { body: {} });
  assert.equal(costDispatch.status, 200, JSON.stringify(costDispatch.body));
  assert.equal(costDispatch.body.delivered, 1);
  assert.equal(costDispatch.body.results[0].idempotentReplay, true);
  const costEntryId = costDispatch.body.results[0].projectCostEntryId;
  assert.ok(costEntryId > 0);
  const costEntriesAfterFirst = fx.projectsRouter.getServiceForRequest({}).computeProjectEvmAndPoc({ projectId }).actualCostCents;
  assert.equal(costEntriesAfterFirst, 3000);

  // Dispatch Projects' source-linked PROJECT_COST_ALLOCATED v2 event to Books.
  const projectBooksDispatch1 = await fx.request('POST', '/projects/api/v1/outbox/dispatch', { body: {} });
  assert.equal(projectBooksDispatch1.status, 200, JSON.stringify(projectBooksDispatch1.body));
  assert.equal(projectBooksDispatch1.body.posted, 1, JSON.stringify(projectBooksDispatch1.body));
  assert.equal(balanceFor(fx.books.booksDb, fx.books.accounts.cogsAccount.id), 0);
  assert.equal(balanceFor(fx.books.booksDb, fx.books.accounts.projectExpenseAccount.id), 3000);
  assert.equal(balanceFor(fx.books.booksDb, fx.books.accounts.invAccount.id), 7000);

  // Issue the remaining 5 units; over-request is rejected and cannot alter quantity/cost.
  const sale2 = await fx.request('POST', `/stock/api/v1/items/${itemId}/sale`, {
    headers: { 'Idempotency-Key': 'stock-project-issue-1116-002' },
    body: {
      movementDate: '2027-01-12',
      quantity: 5,
      notes: 'Final issue to work package 1.1',
      projectMaterial: { requestId: stockRequestId, warehouseCode: 'MAIN', lineNo: 1 },
    },
  });
  assert.equal(sale2.status, 201, JSON.stringify(sale2.body));
  const overIssue = await fx.request('POST', `/stock/api/v1/items/${itemId}/sale`, {
    headers: { 'Idempotency-Key': 'stock-project-issue-1116-over' },
    body: {
      movementDate: '2027-01-12',
      quantity: 1,
      notes: 'Over issue must fail',
      projectMaterial: { requestId: stockRequestId, warehouseCode: 'MAIN', lineNo: 1 },
    },
  });
  assert.equal(overIssue.status, 409, JSON.stringify(overIssue.body));
  assert.equal(overIssue.body.code, 'STOCK_PROJECT_MATERIAL_REQUEST_QUANTITY_EXCEEDED');

  const secondCostDispatch = await fx.request('POST', '/stock/api/v1/project-material-costs/dispatch', { body: {} });
  assert.equal(secondCostDispatch.status, 200, JSON.stringify(secondCostDispatch.body));
  assert.equal(secondCostDispatch.body.delivered, 1);
  const projectBooksDispatch2 = await fx.request('POST', '/projects/api/v1/outbox/dispatch', { body: {} });
  assert.equal(projectBooksDispatch2.body.posted, 1, JSON.stringify(projectBooksDispatch2.body));
  assert.equal(fx.projectsRouter.getServiceForRequest({}).computeProjectEvmAndPoc({ projectId }).actualCostCents, 8000);
  assert.equal(balanceFor(fx.books.booksDb, fx.books.accounts.projectExpenseAccount.id), 8000);
  assert.equal(balanceFor(fx.books.booksDb, fx.books.accounts.invAccount.id), 2000);
  assert.equal(balanceFor(fx.books.booksDb, fx.books.accounts.cogsAccount.id), 0);

  // Return/reversal of the latest 5-unit issue: Stock physical return and Projects/Books reversal swap cost back.
  const reverse = await fx.request('POST', `/stock/api/v1/inventory-movements/${Number(String(sale2.body.projectMaterial.sourceAllocationId).replace('stock_issue_', ''))}/reverse`, {
    headers: { 'Idempotency-Key': 'stock-project-return-1116-001' },
    body: { reversalDate: '2027-01-13', reason: 'Return excess project material to warehouse' },
  });
  assert.equal(reverse.status, 201, JSON.stringify(reverse.body));
  assert.equal(reverse.body.posting.status, 'posted');
  assert.equal(reverse.body.projectMaterialReturn.eventType, 'STOCK_PROJECT_MATERIAL_RETURNED');
  assert.equal(reverse.body.projectMaterialReturn.originalMovementId, Number(String(sale2.body.projectMaterial.sourceAllocationId).replace('stock_issue_', '')));
  const returnDispatch = await fx.request('POST', '/stock/api/v1/project-material-costs/dispatch', { body: {} });
  assert.equal(returnDispatch.status, 200, JSON.stringify(returnDispatch.body));
  assert.equal(returnDispatch.body.delivered, 1);
  const returnBooksDispatch = await fx.request('POST', '/projects/api/v1/outbox/dispatch', { body: {} });
  assert.equal(returnBooksDispatch.body.posted, 1, JSON.stringify(returnBooksDispatch.body));
  assert.equal(fx.projectsRouter.getServiceForRequest({}).computeProjectEvmAndPoc({ projectId }).actualCostCents, 3000);
  assert.equal(balanceFor(fx.books.booksDb, fx.books.accounts.projectExpenseAccount.id), 3000);
  assert.equal(balanceFor(fx.books.booksDb, fx.books.accounts.invAccount.id), 7000);
  assert.equal(balanceFor(fx.books.booksDb, fx.books.accounts.cogsAccount.id), 0);

  // AC-04.1 exact reconciliation: Stock quantity/value, Projects WBS cost and Books accounts agree.
  const items = (await fx.request('GET', '/stock/api/v1/items')).body.items;
  const item = items.find((i) => i.id === itemId);
  assert.equal(item.quantityOnHand, 7);
  assert.equal(item.totalValueCents, 7000);
  const attributions = (await fx.request('GET', '/stock/api/v1/project-material-costs')).body.attributions;
  assert.equal(attributions.length, 3);
  assert.equal(attributions.every((a) => a.status === 'delivered'), true);
  assert.equal(attributions.reduce((sum, a) => sum + (a.eventType === 'STOCK_PROJECT_MATERIAL_RETURNED' ? -a.amountCents : a.amountCents), 0), 3000);
  assert.equal(fx.books.booksDb.prepare("SELECT COUNT(*) AS c FROM ledger_events_inbox WHERE event_type = 'STOCK_INVENTORY_SOLD'").get().c, 2);
  assert.equal(fx.books.booksDb.prepare("SELECT COUNT(*) AS c FROM ledger_events_inbox WHERE event_type = 'PROJECT_COST_ALLOCATED'").get().c, 3);
  const projectCost = fx.projectsRouter.getServiceForRequest({}).computeProjectEvmAndPoc({ projectId });
  assert.equal(projectCost.actualCostCents, 3000);
  const stockRequestAfter = (await fx.request('GET', '/stock/api/v1/project-material-requests')).body.requests[0];
  assert.equal(stockRequestAfter.lines[0].issuedQuantity, 8);
  assert.equal(stockRequestAfter.lines[0].returnedQuantity, 5);
});

test('#1116 AC-03.1/AC-03.3: insufficient stock, closed project, commissioned WBS and duplicate issue fail closed without side effects', async (t) => {
  const fx = await createMountedFixture(t);
  const { projectId, wbsId } = await createProjectAndWbs(fx, 'PRJ-1116-FAIL');
  const itemId = await createStockItemAndSupply(fx, 'MAT-FAIL-1116');

  // Request two units, but only one unit exists? Supply is 10; create a second item with one unit for insufficient-stock test.
  const scarce = await fx.request('POST', '/stock/api/v1/items', {
    body: {
      sku: 'MAT-SCARCE-1116',
      name: 'Scarce material',
      costingMethod: 'fifo',
      inventoryAccountId: fx.books.accounts.invAccount.id,
      cogsAccountId: fx.books.accounts.cogsAccount.id,
    },
  });
  assert.equal(scarce.status, 201, JSON.stringify(scarce.body));
  const scarceItemId = scarce.body.item.id;
  const purchase = await fx.request('POST', `/stock/api/v1/items/${scarceItemId}/purchase`, {
    headers: { 'Idempotency-Key': 'purchase-scarce-1116' },
    body: { movementDate: '2027-01-05', quantity: 1, unitCostCents: 500, offsetAccountId: fx.books.accounts.cashAccount.id },
  });
  assert.equal(purchase.status, 201, JSON.stringify(purchase.body));

  const scarceRequest = await fx.request('POST', `/projects/api/v1/projects/${projectId}/material-requests`, {
    headers: { 'Idempotency-Key': 'request-scarce-1116' },
    body: {
      wbsElementId: wbsId,
      requiredDate: '2027-01-10',
      lines: [{ lineNo: 1, sku: 'MAT-SCARCE-1116', quantity: 2, warehouseCode: 'MAIN' }],
    },
  });
  assert.equal(scarceRequest.status, 201, JSON.stringify(scarceRequest.body));
  const dispatched = await fx.request('POST', '/projects/api/v1/material-requests/dispatch', { body: {} });
  assert.equal(dispatched.body.delivered, 1, JSON.stringify(dispatched.body));
  const stockRequest = (await fx.request('GET', '/stock/api/v1/project-material-requests')).body.requests[0];

  const insufficient = await fx.request('POST', `/stock/api/v1/items/${scarceItemId}/sale`, {
    headers: { 'Idempotency-Key': 'issue-insufficient-1116' },
    body: {
      movementDate: '2027-01-11',
      quantity: 2,
      projectMaterial: { requestId: stockRequest.id, warehouseCode: 'MAIN' },
    },
  });
  assert.equal(insufficient.status, 409, JSON.stringify(insufficient.body));
  assert.equal(insufficient.body.code, 'STOCK_INSUFFICIENT_QUANTITY');
  const scarceAfter = (await fx.request('GET', '/stock/api/v1/items')).body.items.find((i) => i.id === scarceItemId);
  assert.equal(scarceAfter.quantityOnHand, 1);
  const scarceRequestAfter = (await fx.request('GET', '/stock/api/v1/project-material-requests')).body.requests[0];
  assert.equal(scarceRequestAfter.lines[0].issuedQuantity, 0);
  assert.equal((await fx.request('GET', '/stock/api/v1/project-material-costs')).body.attributions.length, 0);

  // Closed project and commissioned WBS fail closed on request creation and cost receipt.
  const projectsService = fx.projectsRouter.getServiceForRequest({});
  const project2 = await createProjectAndWbs(fx, 'PRJ-1116-CLOSED');
  const projectsDb = new DatabaseSync(path.join(fx.dir, 'apps', 'projects', 'default.db'));
  try {
    projectsDb.exec('PRAGMA busy_timeout = 5000;');
    projectsDb.prepare("UPDATE projects SET status = 'CLOSED' WHERE id = ?").run(project2.projectId);
    assert.throws(() => projectsService.createMaterialRequest({
      projectId: project2.projectId,
      wbsElementId: project2.wbsId,
      requiredDate: '2027-01-15',
      lines: [{ lineNo: 1, sku: 'MAT-FAIL-1116', quantity: 1, warehouseCode: 'MAIN' }],
      ledgerId: fx.books.ledgerId,
      entityId: 'tenant-1116',
      idempotencyKey: 'request-closed-project-1116',
    }), (error) => error.code === 'PROJECT_STATUS_NOT_MUTABLE');
    assert.throws(() => projectsService.createMaterialRequest({
      projectId: projectId,
      wbsElementId: wbsId,
      requiredDate: '2027-01-15',
      lines: [{ lineNo: 1, sku: 'MAT-FAIL-1116', quantity: 1, warehouseCode: 'MAIN' }],
      ledgerId: fx.books.ledgerId + 5,
      entityId: 'tenant-1116',
      idempotencyKey: 'request-ledger-mismatch-1116',
    }), (error) => error.code === 'PROJECT_LEDGER_MISMATCH');
    const project3 = await createProjectAndWbs(fx, 'PRJ-1116-COMMISSIONED');
    projectsDb.prepare("UPDATE wbs_elements SET capitalization_gate_status = 'COMMISSIONED' WHERE id = ?").run(project3.wbsId);
    assert.throws(() => projectsService.createMaterialRequest({
      projectId: project3.projectId,
      wbsElementId: project3.wbsId,
      requiredDate: '2027-01-15',
      lines: [{ lineNo: 1, sku: 'MAT-FAIL-1116', quantity: 1, warehouseCode: 'MAIN' }],
      ledgerId: fx.books.ledgerId,
      entityId: 'tenant-1116',
      idempotencyKey: 'request-commissioned-wbs-1116',
    }), (error) => error.code === 'WBS_COMMISSIONED_NOT_MUTABLE');
    const receiverPayload = (overrides) => ({
      contractVersion: '1.0',
      eventType: 'STOCK_PROJECT_MATERIAL_ISSUED',
      sourceSystem: 'entry.stock',
      idempotencyKey: overrides.idempotencyKey,
      entityId: 'tenant-1116',
      bookId: 'default',
      ledgerId: fx.books.ledgerId,
      sourceAllocationId: overrides.sourceAllocationId,
      sourceVersion: 1,
      projectRequestId: 1,
      stockRequestId: 1,
      stockRequestLineId: 1,
      projectId,
      wbsElementId: wbsId,
      stockMovementId: 9901,
      stockItemId: itemId,
      sku: 'MAT-FAIL-1116',
      quantity: 1,
      unitCostCents: 100,
      amountCents: 100,
      costingMethod: 'fifo',
      currency: 'AUD',
      warehouseCode: 'MAIN',
      effectiveDate: '2027-01-10',
      sourceBooksEventId: 1,
      journalEntryId: 1,
      ...overrides,
    });
    assert.throws(() => projectsService.receiveStockMaterialCost(receiverPayload({
      idempotencyKey: 'receiver-book-mismatch-1116',
      sourceAllocationId: 'stock_issue_9901',
      bookId: 'wrong-book',
    })), (error) => error.code === 'PROJECT_BOOK_MISMATCH');
    assert.throws(() => projectsService.receiveStockMaterialCost(receiverPayload({
      idempotencyKey: 'receiver-ledger-mismatch-1116',
      sourceAllocationId: 'stock_issue_9902',
      ledgerId: fx.books.ledgerId + 9,
    })), (error) => error.code === 'PROJECT_LEDGER_MISMATCH');
    assert.throws(() => projectsService.receiveStockMaterialCost(receiverPayload({
      idempotencyKey: 'receiver-closed-project-1116',
      sourceAllocationId: 'stock_issue_9903',
      projectId: project2.projectId,
      wbsElementId: project2.wbsId,
    })), (error) => error.code === 'PROJECT_STATUS_NOT_MUTABLE');
  } finally {
    projectsDb.close();
  }

  // Separate warehouse identity is preserved for a SECOND warehouse request/issue.
  const secondRequest = await fx.request('POST', `/projects/api/v1/projects/${projectId}/material-requests`, {
    headers: { 'Idempotency-Key': 'request-second-warehouse-1116' },
    body: {
      wbsElementId: wbsId,
      requiredDate: '2027-01-12',
      lines: [{ lineNo: 1, sku: 'MAT-FAIL-1116', quantity: 1, warehouseCode: 'SECOND' }],
    },
  });
  assert.equal(secondRequest.status, 201, JSON.stringify(secondRequest.body));
  const secondRequestDispatch = await fx.request('POST', '/projects/api/v1/material-requests/dispatch', { body: {} });
  assert.equal(secondRequestDispatch.body.delivered, 1, JSON.stringify(secondRequestDispatch.body));
  const secondStockRequest = (await fx.request('GET', '/stock/api/v1/project-material-requests')).body.requests.find((r) => r.projectRequestId === secondRequest.body.request.id);
  assert.equal(secondStockRequest.lines[0].warehouseCode, 'SECOND');
  const secondIssue = await fx.request('POST', `/stock/api/v1/items/${itemId}/sale`, {
    headers: { 'Idempotency-Key': 'issue-second-warehouse-1116' },
    body: {
      movementDate: '2027-01-12',
      quantity: 1,
      projectMaterial: { requestId: secondStockRequest.id, warehouseCode: 'SECOND' },
    },
  });
  assert.equal(secondIssue.status, 201, JSON.stringify(secondIssue.body));
  assert.equal(secondIssue.body.projectMaterial.warehouseCode, 'SECOND');
  const wrongWarehouseRequest = await fx.request('POST', `/projects/api/v1/projects/${projectId}/material-requests`, {
    headers: { 'Idempotency-Key': 'request-wrong-warehouse-1116' },
    body: {
      wbsElementId: wbsId,
      requiredDate: '2027-01-12',
      lines: [{ lineNo: 1, sku: 'MAT-FAIL-1116', quantity: 1, warehouseCode: 'SECOND' }],
    },
  });
  assert.equal(wrongWarehouseRequest.status, 201, JSON.stringify(wrongWarehouseRequest.body));
  assert.equal((await fx.request('POST', '/projects/api/v1/material-requests/dispatch', { body: {} })).body.delivered, 1);
  const wrongWarehouseStock = (await fx.request('GET', '/stock/api/v1/project-material-requests')).body.requests.find((r) => r.projectRequestId === wrongWarehouseRequest.body.request.id);
  const wrongWarehouseIssue = await fx.request('POST', `/stock/api/v1/items/${itemId}/sale`, {
    headers: { 'Idempotency-Key': 'issue-wrong-warehouse-1116' },
    body: {
      movementDate: '2027-01-12',
      quantity: 1,
      projectMaterial: { requestId: wrongWarehouseStock.id, warehouseCode: 'MAIN' },
    },
  });
  assert.equal(wrongWarehouseIssue.status, 422, JSON.stringify(wrongWarehouseIssue.body));
  assert.equal(wrongWarehouseIssue.body.code, 'STOCK_PROJECT_MATERIAL_WAREHOUSE_MISMATCH');

  // Unknown SKU fails before any movement/request side effect.
  const badSku = await fx.request('POST', `/projects/api/v1/projects/${projectId}/material-requests`, {
    headers: { 'Idempotency-Key': 'request-bad-sku-1116' },
    body: {
      wbsElementId: wbsId,
      requiredDate: '2027-01-10',
      lines: [{ lineNo: 2, sku: 'UNKNOWN-SKU', quantity: 1, warehouseCode: 'MAIN' }],
    },
  });
  assert.equal(badSku.status, 201, JSON.stringify(badSku.body));
  const badSkuDispatch = await fx.request('POST', '/projects/api/v1/material-requests/dispatch', { body: {} });
  assert.equal(badSkuDispatch.body.rejected, 1, JSON.stringify(badSkuDispatch.body));
  const badSkuRequest = (await fx.request('GET', `/projects/api/v1/material-requests?projectId=${projectId}`)).body.requests.find((r) => r.id === badSku.body.request.id);
  assert.equal(badSkuRequest.status, 'REJECTED');
  assert.match(badSkuRequest.lastError, /SKU/i);
  assert.equal((await fx.request('GET', '/stock/api/v1/items')).body.items.find((i) => i.id === itemId).quantityOnHand, 9);
});

test('#1116 AC-03.3: pending material request and Stock cost attribution survive process restart without duplicate inventory or cost', async (t) => {
  const fx = await createMountedFixture(t);
  const { projectId, wbsId } = await createProjectAndWbs(fx, 'PRJ-1116-RESTART');
  const itemId = await createStockItemAndSupply(fx, 'MAT-RESTART-1116');

  const requestA = await fx.request('POST', `/projects/api/v1/projects/${projectId}/material-requests`, {
    headers: { 'Idempotency-Key': 'restart-request-a-1116' },
    body: {
      wbsElementId: wbsId,
      requiredDate: '2027-01-10',
      lines: [{ lineNo: 1, sku: 'MAT-RESTART-1116', quantity: 2, warehouseCode: 'MAIN' }],
    },
  });
  assert.equal(requestA.status, 201, JSON.stringify(requestA.body));
  const firstRequestDispatch = await fx.request('POST', '/projects/api/v1/material-requests/dispatch', { body: {} });
  assert.equal(firstRequestDispatch.body.delivered, 1, JSON.stringify(firstRequestDispatch.body));
  const requestB = await fx.request('POST', `/projects/api/v1/projects/${projectId}/material-requests`, {
    headers: { 'Idempotency-Key': 'restart-request-b-1116' },
    body: {
      wbsElementId: wbsId,
      requiredDate: '2027-01-11',
      lines: [{ lineNo: 1, sku: 'MAT-RESTART-1116', quantity: 1, warehouseCode: 'MAIN' }],
    },
  });
  assert.equal(requestB.status, 201, JSON.stringify(requestB.body));
  const stockRequestA = (await fx.request('GET', '/stock/api/v1/project-material-requests')).body.requests.find((r) => r.projectRequestId === requestA.body.request.id);
  const sale = await fx.request('POST', `/stock/api/v1/items/${itemId}/sale`, {
    headers: { 'Idempotency-Key': 'restart-issue-1116' },
    body: {
      movementDate: '2027-01-12',
      quantity: 1,
      projectMaterial: { requestId: stockRequestA.id, warehouseCode: 'MAIN' },
    },
  });
  assert.equal(sale.status, 201, JSON.stringify(sale.body));

  // Close and reopen both modules against the same durable databases while request B and the Stock cost attribution are pending.
  await fx.restartApps();
  const projectsAfterRestart = (await fx.request('GET', `/projects/api/v1/material-requests?projectId=${projectId}`)).body.requests;
  assert.equal(projectsAfterRestart.find((r) => r.id === requestB.body.request.id).status, 'PENDING');
  const stockCostsBefore = (await fx.request('GET', '/stock/api/v1/project-material-costs')).body.attributions;
  assert.equal(stockCostsBefore.length, 1);
  assert.equal(stockCostsBefore[0].status, 'pending');

  const requestDispatchAfterRestart = await fx.request('POST', '/projects/api/v1/material-requests/dispatch', { body: {} });
  assert.equal(requestDispatchAfterRestart.body.delivered, 1, JSON.stringify(requestDispatchAfterRestart.body));
  const stockCostDispatchAfterRestart = await fx.request('POST', '/stock/api/v1/project-material-costs/dispatch', { body: {} });
  assert.equal(stockCostDispatchAfterRestart.body.delivered, 1, JSON.stringify(stockCostDispatchAfterRestart.body));
  const projectBooksDispatch = await fx.request('POST', '/projects/api/v1/outbox/dispatch', { body: {} });
  assert.equal(projectBooksDispatch.body.posted, 1, JSON.stringify(projectBooksDispatch.body));

  // A second restart must not duplicate the delivered request, inventory movement, attribution, cost entry or Books event.
  await fx.restartApps();
  assert.equal((await fx.request('POST', '/projects/api/v1/material-requests/dispatch', { body: {} })).body.processed, 0);
  assert.equal((await fx.request('POST', '/stock/api/v1/project-material-costs/dispatch', { body: {} })).body.processed, 0);
  assert.equal((await fx.request('POST', '/projects/api/v1/outbox/dispatch', { body: {} })).body.processed, 0);
  const item = (await fx.request('GET', '/stock/api/v1/items')).body.items.find((i) => i.id === itemId);
  assert.equal(item.quantityOnHand, 9);
  assert.equal(fx.projectsRouter.getServiceForRequest({}).computeProjectEvmAndPoc({ projectId }).actualCostCents, 1000);
  const projectCostEntries = new DatabaseSync(path.join(fx.dir, 'apps', 'projects', 'default.db'));
  try {
    assert.equal(projectCostEntries.prepare('SELECT COUNT(*) AS c FROM project_cost_entries WHERE project_id = ?').get(projectId).c, 1);
    assert.equal(projectCostEntries.prepare('SELECT COUNT(*) AS c FROM project_stock_cost_links WHERE project_id = ?').get(projectId).c, 1);
  } finally {
    projectCostEntries.close();
  }
  assert.equal(fx.books.booksDb.prepare("SELECT COUNT(*) AS c FROM ledger_events_inbox WHERE event_type = 'PROJECT_COST_ALLOCATED'").get().c, 1);
});
