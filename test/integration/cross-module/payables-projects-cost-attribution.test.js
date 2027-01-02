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
import { createPostingRulesService } from '../../../src/models/accounting/posting-rules.js';
import { createPayablesApp } from '../../../apps/payables/app.js';
import { createProjectsApp } from '../../../apps/projects/app.js';

function withDb(dbPath, fn) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    return fn(db);
  } finally {
    db.close();
  }
}

function balanceFor(booksDb, accountId) {
  return Number(booksDb.prepare(`
    SELECT COALESCE(SUM(jl.debit_cents - jl.credit_cents), 0) AS net
    FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
    WHERE jl.account_id = ?
  `).get(Number(accountId)).net);
}

async function createMountedFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-1115-ap-projects-'));
  const booksDb = createBooksDb(path.join(dir, 'books.db'));
  const ledger = createLedger(booksDb);
  const ledgerEvents = createLedgerEventsService(booksDb, ledger);
  const postingRules = createPostingRulesService(booksDb, ledger);
  const ledgerRow = ledger.resolveLedger(null);
  const ledgerId = Number(ledgerRow.id);
  const apGuid = 'ap-guid-1115-test';
  const projectsGuid = 'projects-guid-1115-test';

  let apAccount = ledger.listAccounts(ledgerId).find((a) => a.type === 'liability' && !a.isContra && /accounts payable/i.test(a.name));
  if (!apAccount) {
    apAccount = ledger.createAccount({
      ledgerId,
      code: '2100',
      name: 'Accounts Payable',
      type: 'liability',
      isControlAccount: true,
      ownerModuleKey: 'entry.books.ap',
      ownerModuleGuid: apGuid,
    });
  } else {
    booksDb.prepare(
      'UPDATE accounts SET is_control_account = 1, is_active = 1, is_contra = 0, owner_module_key = ?, owner_module_guid = ? WHERE id = ?'
    ).run('entry.books.ap', apGuid, Number(apAccount.id));
  }
  const nowIso = new Date().toISOString();
  booksDb.prepare(`
    INSERT OR REPLACE INTO control_account_role_assignments
    (assignment_ref, ledger_id, role_id, account_id, scope_key, owner_module_key, owner_module_guid, effective_from, status, created_at)
    VALUES (?, ?, 'books.ap.accounts_payable_control', ?, '', 'entry.books.ap', ?, '2020-01-01', 'ACTIVE', ?)
  `).run(`ap-role-${ledgerId}-1115`, ledgerId, Number(apAccount.id), apGuid, nowIso);

  const expenseAccount = ledger.createAccount({ ledgerId, code: '5115', name: 'Supplier Project Expense', type: 'expense' });
  const taxAccount = ledger.createAccount({ ledgerId, code: '1195', name: 'GST Paid Input Tax', type: 'asset' });
  const cipAccount = ledger.createAccount({ ledgerId, code: '1455', name: 'Project CIP Work In Progress', type: 'asset' });
  const projectExpenseAccount = ledger.createAccount({ ledgerId, code: '5215', name: 'Project Cost Expense', type: 'expense' });

  postingRules.upsertPostingRule({
    moduleKey: 'entry.books.ap',
    eventType: 'PAYABLES_INVOICE_POSTED',
    taxTreatment: 'TAX_EXCLUSIVE',
    debitAccountId: Number(expenseAccount.id),
    creditAccountId: Number(apAccount.id),
    taxAccountId: Number(taxAccount.id),
    taxRateBps: 1000,
    descriptionTemplate: 'Supplier invoice posted',
  }, ledgerId, 'test-admin');
  postingRules.upsertPostingRule({
    moduleKey: 'entry.books.ap',
    eventType: 'PAYABLES_INVOICE_POSTED',
    taxTreatment: 'NONE',
    debitAccountId: Number(expenseAccount.id),
    creditAccountId: Number(apAccount.id),
    descriptionTemplate: 'Supplier invoice posted',
  }, ledgerId, 'test-admin');

  const auth = (req, _res, next) => {
    const username = String(req.headers['x-test-user'] || 'maker.ap');
    req.user = { id: 1, username, role: 'owner' };
    next();
  };
  let projectsRouter;
  const payablesRouter = createPayablesApp({
    express,
    dataDir: dir,
    resolveSystemSlug: () => 'default',
    requireAuth: auth,
    getLedgerId: () => ledgerId,
    resolveProjectsService: (req) => projectsRouter.getServiceForRequest(req),
  });
  projectsRouter = createProjectsApp({
    express,
    dataDir: dir,
    resolveSystemSlug: () => 'default',
    requireAuth: auth,
    getLedgerId: () => ledgerId,
  });
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/payables', payablesRouter);
  app.use('/projects', projectsRouter);
  app.use((err, _req, res, _next) => {
    res.status(Number(err?.status || 500)).json({ error: err?.message || 'Request failed', code: err?.code || 'REQUEST_FAILED' });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  const request = async (method, urlPath, { body = null, user = 'maker.ap' } = {}) => {
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers: {
        'X-Requested-With': 'fetch',
        'X-Test-User': user,
        ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };

  const booksFetch = async (_url, init) => {
    const requestBody = JSON.parse(init.body);
    try {
      const result = ledgerEvents.processLedgerEvent({
        idempotencyKey: init.headers['Idempotency-Key'],
        eventType: requestBody.eventType,
        eventVersion: requestBody.eventVersion,
        sourceSystem: requestBody.sourceSystem,
        sourceModuleGuid: requestBody.sourceModuleGuid || (requestBody.sourceSystem === 'entry.projects' ? projectsGuid : apGuid),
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
      return { ok: true, status: 200, json: async () => result };
    } catch (error) {
      return {
        ok: false,
        status: Number(error?.status || 400),
        json: async () => ({ code: error?.code, error: error?.message, details: error?.details }),
      };
    }
  };

  const cleanup = async () => {
    await new Promise((resolve) => server.close(resolve));
    payablesRouter.closeAll();
    projectsRouter.closeAll();
    try { booksDb.close(); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  };
  if (t) t.after(cleanup);

  return {
    dir,
    ledgerId,
    apGuid,
    projectsGuid,
    booksDb,
    ledger,
    ledgerEvents,
    accounts: { apAccount, expenseAccount, taxAccount, cipAccount, projectExpenseAccount },
    payablesRouter,
    projectsRouter,
    payables: payablesRouter.getServiceForRequest({}),
    projects: projectsRouter.getServiceForRequest({}),
    request,
    booksFetch,
    payablesDbPath: path.join(dir, 'apps', 'payables', 'default.db'),
    projectsDbPath: path.join(dir, 'apps', 'projects', 'default.db'),
    cleanup,
  };
}

async function createProjectAndWbs(fx, { code, wbs, approveGate = false }) {
  const project = await fx.request('POST', '/projects/api/v1/projects', {
    body: {
      bookId: 'default',
      projectCode: code,
      name: `Project ${code}`,
      accountingTrack: approveGate ? 'INTERNAL_CAPEX' : 'INTERNAL_OPEX',
      budgetTotalCents: 500000,
    },
  });
  assert.equal(project.status, 201, JSON.stringify(project.body));
  const projectId = project.body.project.id;
  const created = await fx.request('POST', `/projects/api/v1/projects/${projectId}/wbs`, {
    body: {
      wbsCode: '1.1',
      name: wbs.name,
      costTreatment: approveGate ? 'EXPENSE_IMMEDIATE' : wbs.costTreatment || 'EXPENSE_IMMEDIATE',
      capitalizationGateStatus: approveGate ? 'RESEARCH_EXPENSE' : 'NOT_APPLICABLE',
      baselineBudgetCents: 250000,
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const wbsId = created.body.wbs.id;
  if (approveGate) {
    const gate = await fx.request('POST', `/projects/api/v1/wbs/${wbsId}/approve-capex-gate`, {
      user: 'cfo.projects',
      body: { notes: 'Capitalisation approved' },
    });
    assert.equal(gate.status, 200, JSON.stringify(gate.body));
  }
  return { projectId, wbsId };
}

async function seedMatchedInvoice(fx, { invoiceNumber, allocations }) {
  const supplier = fx.payables.createSupplier({
    bookId: 'default',
    supplierCode: `SUP-${invoiceNumber}`,
    legalName: `Supplier ${invoiceNumber} Pty Ltd`,
    defaultCurrency: 'AUD',
  });
  const po = fx.payables.createPurchaseOrder({
    bookId: 'default',
    supplierId: supplier.id,
    poNumber: `PO-${invoiceNumber}`,
    subtotalCents: 100000,
    taxCents: 10000,
  });
  fx.payables.recordReceipt({
    bookId: 'default',
    purchaseOrderId: po.id,
    supplierId: supplier.id,
    receivedCents: 110000,
    inspectionStatus: 'PASSED',
  });
  const captured = await fx.request('POST', '/payables/api/v1/invoices', {
    body: {
      bookId: 'default',
      supplierId: supplier.id,
      purchaseOrderId: po.id,
      invoiceNumber,
      invoiceDate: '2026-12-15',
      dueDate: '2027-01-14',
      subtotalCents: 100000,
      taxCents: 10000,
      taxTreatment: 'TAX_EXCLUSIVE',
      requireThreeWayMatch: true,
      lines: [{
        lineNo: 1,
        description: `Supplier line ${invoiceNumber}`,
        amountCents: 100000,
        taxCents: 10000,
        isAbnormalRework: false,
        allocations,
      }],
    },
  });
  assert.equal(captured.status, 201, JSON.stringify(captured.body));
  assert.equal(captured.body.invoice.matchStatus, 'MATCHED');
  assert.equal(captured.body.invoice.approvalStatus, 'APPROVED');
  assert.equal(captured.body.lines.length, 1);
  assert.equal(captured.body.projectAllocations.length, allocations.length);

  const booksDispatch = await fx.payables.dispatchPayablesOutbox({
    erpBooksBaseUrl: 'http://books.local',
    moduleGuid: fx.apGuid,
    fetchImpl: fx.booksFetch,
    ledgerId: fx.ledgerId,
  });
  assert.equal(booksDispatch.posted, 1, JSON.stringify(booksDispatch));
  const invoiceRow = withDb(fx.payablesDbPath, (db) =>
    db.prepare('SELECT id, posting_status AS postingStatus, books_event_id AS booksEventId FROM payables_invoices WHERE id = ?').get(captured.body.invoice.id)
  );
  assert.equal(invoiceRow.postingStatus, 'POSTED');
  assert.ok(Number(invoiceRow.booksEventId) > 0);
  return { supplier, po, captured, invoiceId: captured.body.invoice.id, booksEventId: Number(invoiceRow.booksEventId) };
}

test('#1115 AC-03.1/AC-04.1: mounted Payables invoice lines split into Projects costs, replay without duplication, reverse through Books and reconcile cent-exactly', async (t) => {
  const fx = await createMountedFixture(t);
  const wbsCip = await createProjectAndWbs(fx, { code: 'PRJ-1115-CIP', wbs: { name: 'Capitalised Work Package' }, approveGate: true });
  const wbsExpense = await createProjectAndWbs(fx, { code: 'PRJ-1115-EXP', wbs: { name: 'Expensed Work Package' } });
  const invoice = await seedMatchedInvoice(fx, {
    invoiceNumber: 'INV-1115',
    allocations: [
      { projectId: wbsCip.projectId, wbsElementId: wbsCip.wbsId, amountCents: 60000 },
      { projectId: wbsExpense.projectId, wbsElementId: wbsExpense.wbsId, amountCents: 50000 },
    ],
  });

  const linesResponse = await fx.request('GET', `/payables/api/v1/invoices/${invoice.invoiceId}/lines`);
  assert.equal(linesResponse.status, 200, JSON.stringify(linesResponse.body));
  assert.equal(linesResponse.body.lines[0].grossCents, 110000);
  assert.equal(linesResponse.body.lines[0].allocations.length, 2);
  assert.equal(linesResponse.body.lines[0].allocations.every((a) => a.status === 'pending'), true);

  // Dispatch approved, matched and Books-posted invoice allocations through mounted Payables and Projects.
  const preDispatch = await fx.request('POST', '/payables/api/v1/project-cost-allocations/dispatch', { body: {} });
  assert.equal(preDispatch.status, 200, JSON.stringify(preDispatch.body));
  assert.equal(preDispatch.body.deliveredCount, 2);
  assert.equal(preDispatch.body.failedCount, 0);
  const pendingAfterDispatch = await fx.request('GET', `/payables/api/v1/project-cost-allocations?invoiceId=${invoice.invoiceId}`);
  assert.equal(pendingAfterDispatch.status, 200, JSON.stringify(pendingAfterDispatch.body));
  assert.equal(pendingAfterDispatch.body.allocations.length, 2);
  assert.equal(pendingAfterDispatch.body.allocations.every((a) => a.status === 'delivered' && a.projectCostEntryId > 0 && a.projectCostOutboxEventId > 0), true);

  const duplicateDispatch = await fx.request('POST', '/payables/api/v1/project-cost-allocations/dispatch', { body: {} });
  assert.equal(duplicateDispatch.status, 200, JSON.stringify(duplicateDispatch.body));
  assert.equal(duplicateDispatch.body.processedCount, 0);

  const projectLinks = withDb(fx.projectsDbPath, (db) => db.prepare('SELECT * FROM project_supplier_cost_links ORDER BY id').all());
  assert.equal(projectLinks.length, 2);
  const costEntries = withDb(fx.projectsDbPath, (db) => db.prepare('SELECT * FROM project_cost_entries ORDER BY id').all());
  assert.equal(costEntries.length, 2);
  assert.equal(costEntries.map((entry) => Number(entry.amount_cents)).join(','), '60000,50000');
  assert.equal(costEntries[0].effective_treatment, 'CAPITALIZE_TO_CIP');
  assert.equal(costEntries[1].effective_treatment, 'EXPENSE_IMMEDIATE');
  const outboxRows = withDb(fx.projectsDbPath, (db) => db.prepare('SELECT * FROM project_events_outbox ORDER BY id').all());
  assert.equal(outboxRows.length, 2);
  assert.equal(outboxRows.every((row) => row.event_type === 'PROJECT_COST_ALLOCATED' && Number(row.event_version) === 2), true);

  // Equal replay returns the same cost entry and outbox event.
  const firstLink = projectLinks[0];
  const replay = fx.projects.receiveSupplierInvoiceCost({
    sourceSystem: 'entry.books.ap',
    sourceAllocationId: firstLink.source_allocation_id,
    sourceVersion: 1,
    sourceInvoiceId: Number(firstLink.source_invoice_id),
    sourceLineId: Number(firstLink.source_line_id),
    sourceBooksEventId: firstLink.source_books_event_id,
    projectId: Number(firstLink.project_id),
    wbsElementId: Number(firstLink.wbs_element_id),
    amountCents: Number(firstLink.amount_cents),
    currency: firstLink.currency,
    taxTreatment: firstLink.tax_treatment,
    effectiveDate: firstLink.effective_date,
    description: firstLink.description,
    isAbnormalRework: Boolean(firstLink.is_abnormal_rework),
    bookId: firstLink.book_id,
    ledgerId: Number(firstLink.ledger_id),
  });
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.costEntryId, Number(firstLink.cost_entry_id));
  assert.equal(replay.outboxEvent.outboxEventId, Number(firstLink.outbox_event_id));

  // Dispatch project cost reclassification facts to Books.
  const costOutboxDispatch = await fx.projects.dispatchProjectsOutbox({
    erpBooksBaseUrl: 'http://books.local',
    moduleGuid: fx.projectsGuid,
    fetchImpl: fx.booksFetch,
    ledgerId: fx.ledgerId,
  });
  assert.equal(costOutboxDispatch.postedCount, 2, JSON.stringify(costOutboxDispatch));
  assert.equal(costOutboxDispatch.results.every((r) => r.status === 'posted'), true, JSON.stringify(costOutboxDispatch));

  // Payables reversal creates one pending reversal per delivered allocation; duplicate reverse is idempotent.
  const reversed = await fx.request('POST', `/payables/api/v1/invoices/${invoice.invoiceId}/project-cost-allocations/reverse`, {
    body: { reason: 'Supplier credit note credited the full invoice', effectiveDate: '2026-12-20' },
  });
  assert.equal(reversed.status, 201, JSON.stringify(reversed.body));
  assert.equal(reversed.body.createdCount, 2);
  assert.equal(reversed.body.reversals.every((r) => r.allocationKind === 'REVERSAL' && r.status === 'pending'), true);
  const duplicateReverse = await fx.request('POST', `/payables/api/v1/invoices/${invoice.invoiceId}/project-cost-allocations/reverse`, {
    body: { reason: 'Supplier credit note credited the full invoice', effectiveDate: '2026-12-20' },
  });
  assert.equal(duplicateReverse.status, 200, JSON.stringify(duplicateReverse.body));
  assert.equal(duplicateReverse.body.idempotentReplay, true);
  assert.equal(duplicateReverse.body.createdCount, 0);

  const reversalDispatch = await fx.request('POST', '/payables/api/v1/project-cost-allocations/dispatch', { body: {} });
  assert.equal(reversalDispatch.status, 200, JSON.stringify(reversalDispatch.body));
  assert.equal(reversalDispatch.body.deliveredCount, 2);
  assert.equal(reversalDispatch.body.failedCount, 0);
  const afterReversalAllocations = await fx.request('GET', `/payables/api/v1/project-cost-allocations?invoiceId=${invoice.invoiceId}`);
  assert.equal(afterReversalAllocations.body.allocations.filter((a) => a.status === 'delivered').length, 4);
  assert.equal(afterReversalAllocations.body.allocations.filter((a) => a.allocationKind === 'COST').every((a) => a.reversalProjectCostEntryId > 0), true);

  const reversedLinks = withDb(fx.projectsDbPath, (db) => db.prepare('SELECT * FROM project_supplier_cost_links ORDER BY id').all());
  assert.equal(reversedLinks.length, 2);
  assert.equal(reversedLinks.every((link) => link.status === 'REVERSED' && Number(link.reversal_cost_entry_id) > 0), true);
  const reversedEntries = withDb(fx.projectsDbPath, (db) => db.prepare('SELECT * FROM project_cost_entries ORDER BY id').all());
  assert.equal(reversedEntries.length, 4);
  assert.equal(reversedEntries.filter((entry) => Number(entry.is_reversal) === 1).length, 2);
  assert.equal(reversedEntries.filter((entry) => Number(entry.is_reversal) === 0).every((entry) => Number(entry.reversed_by_cost_entry_id) > 0), true);

  const reversalOutboxDispatch = await fx.projects.dispatchProjectsOutbox({
    erpBooksBaseUrl: 'http://books.local',
    moduleGuid: fx.projectsGuid,
    fetchImpl: fx.booksFetch,
    ledgerId: fx.ledgerId,
  });
  assert.equal(reversalOutboxDispatch.postedCount, 2, JSON.stringify(reversalOutboxDispatch));

  // AC-04.1: cent-exact Books reconciliation and no duplicate AP liability.
  assert.equal(fx.booksDb.prepare("SELECT COUNT(*) AS c FROM ledger_events_inbox WHERE event_type = 'PAYABLES_INVOICE_POSTED'").get().c, 1);
  assert.equal(fx.booksDb.prepare("SELECT COUNT(*) AS c FROM ledger_events_inbox WHERE event_type = 'PROJECT_COST_ALLOCATED'").get().c, 4);
  const links = fx.booksDb.prepare('SELECT * FROM project_cost_allocation_links ORDER BY id').all();
  assert.equal(links.length, 4);
  const originalLinks = links.filter((link) => Number(link.is_reversal) === 0);
  assert.equal(originalLinks.length, 2);
  assert.equal(originalLinks.every((link) => link.status === 'REVERSED'), true);
  assert.equal(links.filter((link) => Number(link.is_reversal) === 1).length, 2);
  const journalTotals = fx.booksDb.prepare('SELECT COALESCE(SUM(debit_cents),0) AS d, COALESCE(SUM(credit_cents),0) AS c FROM journal_lines').get();
  assert.equal(Number(journalTotals.d), Number(journalTotals.c));
  assert.equal(Number(journalTotals.d), 330000);
  // Reversal restores source expense and input tax and removes project CIP/expense; AP credit remains solely from the invoice posting.
  assert.equal(balanceFor(fx.booksDb, fx.accounts.apAccount.id), -110000);
  assert.equal(balanceFor(fx.booksDb, fx.accounts.expenseAccount.id), 100000);
  assert.equal(balanceFor(fx.booksDb, fx.accounts.taxAccount.id), 10000);
  assert.equal(balanceFor(fx.booksDb, fx.accounts.cipAccount.id), 0);
  assert.equal(balanceFor(fx.booksDb, fx.accounts.projectExpenseAccount.id), 0);
  const apEntry = fx.booksDb.prepare(`
    SELECT jl.account_id AS accountId, jl.debit_cents AS debitCents, jl.credit_cents AS creditCents
    FROM ledger_events_inbox le JOIN journal_lines jl ON jl.entry_id = le.journal_entry_id
    WHERE le.event_type = 'PAYABLES_INVOICE_POSTED'
  `).all();
  assert.equal(apEntry.filter((line) => Number(line.accountId) === Number(fx.accounts.apAccount.id)).length, 1);
  assert.equal(Number(apEntry.find((line) => Number(line.accountId) === Number(fx.accounts.apAccount.id)).creditCents), 110000);
});

test('#1115 AC-03.1: receiver failures and lost-acknowledgement replay remain durable and fail closed', async (t) => {
  const fx = await createMountedFixture(t);
  const wbs = await createProjectAndWbs(fx, { code: 'PRJ-1115-FAIL', wbs: { name: 'Failure WBS' } });

  // Closed/commissioned WBS, failed CapEx gate, book mismatch and ledger mismatch fail closed.
  withDb(fx.projectsDbPath, (db) => db.prepare("UPDATE wbs_elements SET capitalization_gate_status = 'COMMISSIONED' WHERE id = ?").run(wbs.wbsId));
  const baseCostPayload = {
    sourceSystem: 'entry.books.ap',
    sourceAllocationId: 'ap_cost_9001',
    sourceVersion: 1,
    sourceInvoiceId: 1001,
    sourceLineId: 1,
    sourceBooksEventId: '1',
    projectId: wbs.projectId,
    wbsElementId: wbs.wbsId,
    amountCents: 1000,
    currency: 'AUD',
    taxTreatment: 'NONE',
    effectiveDate: '2026-12-20',
    description: 'Failure path cost',
    isAbnormalRework: false,
    bookId: 'default',
    ledgerId: fx.ledgerId,
  };
  assert.throws(
    () => fx.projects.receiveSupplierInvoiceCost(baseCostPayload),
    (err) => err.code === 'WBS_COMMISSIONED_NOT_MUTABLE'
  );
  withDb(fx.projectsDbPath, (db) => db.prepare("UPDATE wbs_elements SET capitalization_gate_status = 'NOT_APPLICABLE' WHERE id = ?").run(wbs.wbsId));
  assert.throws(
    () => fx.projects.receiveSupplierInvoiceCost({ ...baseCostPayload, sourceAllocationId: 'ap_cost_9002', bookId: 'other-book' }),
    (err) => err.code === 'PROJECT_BOOK_MISMATCH'
  );
  assert.throws(
    () => fx.projects.receiveSupplierInvoiceCost({ ...baseCostPayload, sourceAllocationId: 'ap_cost_9003', ledgerId: fx.ledgerId + 9 }),
    (err) => err.code === 'PROJECT_LEDGER_MISMATCH'
  );

  const gateProject = await fx.request('POST', '/projects/api/v1/projects', {
    body: { bookId: 'default', projectCode: 'PRJ-1115-GATE', name: 'Gate Failure Project', accountingTrack: 'INTERNAL_CAPEX', budgetTotalCents: 100000 },
  });
  assert.equal(gateProject.status, 201, JSON.stringify(gateProject.body));
  const unapprovedWbs = await fx.request('POST', `/projects/api/v1/projects/${gateProject.body.project.id}/wbs`, {
    body: { wbsCode: '1.1', name: 'Unapproved CAPEX WBS', costTreatment: 'CAPITALIZE_TO_CIP', capitalizationGateStatus: 'NOT_APPLICABLE' },
  });
  assert.equal(unapprovedWbs.status, 201, JSON.stringify(unapprovedWbs.body));
  assert.throws(
    () => fx.projects.receiveSupplierInvoiceCost({
      ...baseCostPayload,
      sourceAllocationId: 'ap_cost_9004',
      projectId: gateProject.body.project.id,
      wbsElementId: unapprovedWbs.body.wbs.id,
    }),
    (err) => err.code === 'WBS_CAPEX_GATE_NOT_APPROVED'
  );

  const closedProject = await fx.request('POST', '/projects/api/v1/projects', {
    body: { bookId: 'default', projectCode: 'PRJ-1115-CLOSED', name: 'Closed Project', accountingTrack: 'INTERNAL_OPEX', budgetTotalCents: 100000 },
  });
  assert.equal(closedProject.status, 201, JSON.stringify(closedProject.body));
  const closedWbs = await fx.request('POST', `/projects/api/v1/projects/${closedProject.body.project.id}/wbs`, {
    body: { wbsCode: '1.1', name: 'Closed WBS' },
  });
  assert.equal(closedWbs.status, 201, JSON.stringify(closedWbs.body));
  withDb(fx.projectsDbPath, (db) => db.prepare("UPDATE projects SET status = 'CLOSED' WHERE id = ?").run(closedProject.body.project.id));
  assert.throws(
    () => fx.projects.receiveSupplierInvoiceCost({
      ...baseCostPayload,
      sourceAllocationId: 'ap_cost_9005',
      projectId: closedProject.body.project.id,
      wbsElementId: closedWbs.body.wbs.id,
    }),
    (err) => err.code === 'PROJECT_STATUS_NOT_MUTABLE'
  );

  const reworkProject = await createProjectAndWbs(fx, { code: 'PRJ-1115-REWORK', wbs: { name: 'Abnormal Rework WBS' }, approveGate: true });
  const reworkResult = fx.projects.receiveSupplierInvoiceCost({
    ...baseCostPayload,
    sourceAllocationId: 'ap_cost_9006',
    projectId: reworkProject.projectId,
    wbsElementId: reworkProject.wbsId,
    amountCents: 5000,
    isAbnormalRework: true,
    description: 'Abnormal rework must be expensed',
  });
  assert.equal(reworkResult.effectiveTreatment, 'EXPENSE_IMMEDIATE');
  const reworkEntry = withDb(fx.projectsDbPath, (db) => db.prepare('SELECT * FROM project_cost_entries WHERE id = ?').get(reworkResult.costEntryId));
  assert.equal(Number(reworkEntry.is_abnormal_rework), 1);
  assert.equal(reworkEntry.effective_treatment, 'EXPENSE_IMMEDIATE');

  // Lost acknowledgement after Projects commit: Payables remains pending, then retry acknowledges the same cost entry.
  const wbs2 = await createProjectAndWbs(fx, { code: 'PRJ-1115-LOST', wbs: { name: 'Lost Ack WBS' } });
  const invoice = await seedMatchedInvoice(fx, {
    invoiceNumber: 'INV-1115-LOST',
    allocations: [{ projectId: wbs2.projectId, wbsElementId: wbs2.wbsId, amountCents: 110000 }],
  });
  const allocation = (await fx.request('GET', `/payables/api/v1/project-cost-allocations?invoiceId=${invoice.invoiceId}`)).body.allocations[0];
  const originalSourceAllocationId = allocation.sourceAllocationId;
  const simulatedResult = fx.projects.receiveSupplierInvoiceCost({
    sourceSystem: 'entry.books.ap',
    sourceAllocationId: originalSourceAllocationId,
    sourceVersion: 1,
    sourceInvoiceId: invoice.invoiceId,
    sourceLineId: allocation.invoiceLineId,
    sourceBooksEventId: String(invoice.booksEventId),
    projectId: wbs2.projectId,
    wbsElementId: wbs2.wbsId,
    amountCents: allocation.amountCents,
    currency: allocation.currency,
    taxTreatment: allocation.taxTreatment,
    effectiveDate: allocation.effectiveDate,
    description: allocation.description,
    isAbnormalRework: allocation.isAbnormalRework,
    bookId: 'default',
    ledgerId: fx.ledgerId,
  });
  assert.equal(simulatedResult.idempotentReplay, false);

  const retried = await fx.request('POST', '/payables/api/v1/project-cost-allocations/dispatch', { body: {} });
  assert.equal(retried.status, 200, JSON.stringify(retried.body));
  assert.equal(retried.body.deliveredCount, 1);
  assert.equal(retried.body.delivered[0].idempotentReplay, true);
  assert.equal(retried.body.delivered[0].projectCostEntryId, simulatedResult.costEntryId);
  assert.equal(retried.body.delivered[0].projectCostOutboxEventId, simulatedResult.outboxEvent.outboxEventId);
  const lostLinks = withDb(fx.projectsDbPath, (db) => db.prepare("SELECT * FROM project_supplier_cost_links WHERE project_id = ?").all(wbs2.projectId));
  assert.equal(lostLinks.length, 1);
  const lostEntries = withDb(fx.projectsDbPath, (db) => db.prepare('SELECT * FROM project_cost_entries WHERE project_id = ?').all(wbs2.projectId));
  assert.equal(lostEntries.length, 1);

  // Unapproved/unposted invoice allocations remain pending with durable last_error and are not delivered.
  const preSupplier = fx.payables.createSupplier({ bookId: 'default', supplierCode: 'SUP-UNPOSTED-1115', legalName: 'Unposted Supplier', defaultCurrency: 'AUD' });
  const preInvoice = fx.payables.captureAndMatchInvoice({
    bookId: 'default',
    supplierId: preSupplier.id,
    invoiceNumber: 'INV-1115-UNPOSTED',
    invoiceDate: '2026-12-21',
    dueDate: '2027-01-20',
    subtotalCents: 10000,
    taxCents: 0,
    taxTreatment: 'NONE',
    emitOutboxOnMatch: false,
    ledgerId: fx.ledgerId,
    lines: [{
      lineNo: 1,
      description: 'Unposted allocation line',
      amountCents: 10000,
      taxCents: 0,
      allocations: [{ projectId: wbs.projectId, wbsElementId: wbs.wbsId, amountCents: 10000 }],
    }],
  });
  const preDispatch = await fx.request('POST', '/payables/api/v1/project-cost-allocations/dispatch', { body: { invoiceId: preInvoice.invoice.id } });
  assert.equal(preDispatch.status, 200, JSON.stringify(preDispatch.body));
  assert.equal(preDispatch.body.deliveredCount, 0);
  assert.equal(preDispatch.body.failedCount, 1);
  assert.equal(preDispatch.body.failed[0].errorCode, 'INVOICE_NOT_APPROVED_FOR_PROJECT_COST');
  const preAllocation = withDb(fx.payablesDbPath, (db) => db.prepare('SELECT * FROM payables_project_cost_allocations WHERE invoice_id = ?').get(preInvoice.invoice.id));
  assert.equal(preAllocation.status, 'pending');
  assert.equal(Number(preAllocation.attempts), 1);
  assert.match(preAllocation.last_error, /approved|waived/i);
});

test('#1115 AC-04.1: Books rejects cumulative allocation beyond recognised supplier cost and preserves source identity', async (t) => {
  const fx = await createMountedFixture(t);
  const wbs = await createProjectAndWbs(fx, { code: 'PRJ-1115-CAP', wbs: { name: 'Cap Check WBS' } });
  const invoice = await seedMatchedInvoice(fx, {
    invoiceNumber: 'INV-1115-CAP',
    allocations: [{ projectId: wbs.projectId, wbsElementId: wbs.wbsId, amountCents: 110000 }],
  });
  const projectCostDispatch = await fx.request('POST', '/payables/api/v1/project-cost-allocations/dispatch', { body: {} });
  assert.equal(projectCostDispatch.status, 200, JSON.stringify(projectCostDispatch.body));
  assert.equal(projectCostDispatch.body.deliveredCount, 1);
  const costOutboxDispatch = await fx.projects.dispatchProjectsOutbox({
    erpBooksBaseUrl: 'http://books.local',
    moduleGuid: fx.projectsGuid,
    fetchImpl: fx.booksFetch,
    ledgerId: fx.ledgerId,
  });
  assert.equal(costOutboxDispatch.postedCount, 1, JSON.stringify(costOutboxDispatch));

  assert.throws(() => fx.ledgerEvents.processLedgerEvent({
    idempotencyKey: 'ap-cost-over-1115',
    eventType: 'PROJECT_COST_ALLOCATED',
    eventVersion: 2,
    sourceSystem: 'entry.projects',
    sourceModuleGuid: fx.projectsGuid,
    verifiedModuleProducer: true,
    ledgerId: fx.ledgerId,
    entityId: 'default',
    effectiveDate: '2026-12-16',
    payload: {
      projectId: wbs.projectId,
      wbsElementId: wbs.wbsId,
      costEntryId: 999999,
      costType: 'M',
      effectiveTreatment: 'EXPENSE_IMMEDIATE',
      amountCents: 1,
      currency: 'AUD',
      effectiveDate: '2026-12-16',
      sourceModuleKey: 'entry.books.ap',
      sourceRecordRef: 'payables_project_cost_allocations:ap_cost_999999',
      sourceBooksEventId: String(invoice.booksEventId),
      allocationIdentity: 'ap-cost-over-1115',
      allocationRevision: 1,
    },
  }), (err) => err.code === 'PROJECT_COST_ALLOCATION_EXCEEDS_SOURCE');
  assert.equal(fx.booksDb.prepare("SELECT COUNT(*) AS c FROM ledger_events_inbox WHERE event_type = 'PROJECT_COST_ALLOCATED'").get().c, 1);
  assert.equal(balanceFor(fx.booksDb, fx.accounts.cipAccount.id), 0);
  assert.equal(balanceFor(fx.booksDb, fx.accounts.projectExpenseAccount.id), 110000);
});
