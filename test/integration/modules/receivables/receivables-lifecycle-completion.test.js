import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { once } from 'node:events';
import { openReceivablesDatabase } from '../../../../apps/receivables/db.js';
import { createReceivablesService } from '../../../../apps/receivables/service.js';
import { createReceivablesApp } from '../../../../apps/receivables/app.js';
import { createDatabase as createBooksDb } from '../../../../src/models/ledger/db.js';
import { createLedger } from '../../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../../src/models/accounting/ledger-events.js';

const taxSnapshot = (code, effectiveDate) => {
  if (code === 'GST') {
    return {
      taxCodeId: 1, versionId: 1, code: 'GST', effectiveFrom: '2020-01-01',
      rateBps: 1000, appliesTo: 'sales', isRecoverable: false,
      reportCategory: 'standard', isActive: true,
    };
  }
  if (code === 'GST_FREE') {
    return {
      taxCodeId: 2, versionId: 1, code: 'GST_FREE', effectiveFrom: '2020-01-01',
      rateBps: 0, appliesTo: 'both', isRecoverable: true,
      reportCategory: 'tax_free', isActive: true, effectiveDate,
    };
  }
  return null;
};

function createService() {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db, {
    getLedgerCurrency: () => 'AUD',
    getTaxCodeVersion: (ledgerId, code, effectiveDate) => taxSnapshot(String(code).toUpperCase(), effectiveDate),
  });
  return { db, service };
}

async function dispatchAll(service, eventSink, ledgerId = 1) {
  let next = 100;
  const requests = [];
  const result = await service.dispatchReceivablesOutbox({
    erpBooksBaseUrl: 'http://books.local',
    moduleGuid: 'ar-module-guid-1031',
    ledgerId,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      requests.push({ url, headers: init.headers, body });
      next += 1;
      return {
        ok: true,
        status: 201,
        json: async () => ({
          eventId: next,
          journalEntryId: next + 1000,
          ...(eventSink?.(body) || {}),
        }),
      };
    },
  });
  return { result, requests };
}

function createPostedInvoice(service, {
  customerCode = 'AR-C1031', invoiceNumber = 'INV-C1031', issueDate = '2026-11-01', dueDate = '2026-11-30',
  subtotalCents = 10000, taxCents = 1000, taxCode = 'GST',
} = {}) {
  const customer = service.createCustomer({
    ledgerId: 1, customerCode, legalName: `Customer ${customerCode}`, creditLimitCents: 0,
  });
  const invoice = service.createInvoice({
    ledgerId: 1,
    customerId: customer.id,
    invoiceNumber,
    issueDate,
    dueDate,
    lines: [{ description: 'Completed work', quantityMilli: 1000, unitPriceCents: subtotalCents, taxCode }],
    taxCents,
    actor: { type: 'human', id: 'user:billing', label: 'Billing Clerk' },
  });
  return { customer, invoice };
}

test('#1031 AC-03.2/AC-08.2: receipt application reversal, reapplication and receipt reversal use compensating Books events and preserve audit', async () => {
  const { db, service } = createService();
  const { customer, invoice } = createPostedInvoice(service);
  let dispatched = await dispatchAll(service);
  assert.equal(dispatched.result.posted, 1, JSON.stringify(dispatched.result));

  const receipt = service.recordReceipt({
    ledgerId: 1, customerId: customer.id, receiptDate: '2026-11-05', method: 'EFT',
    reference: invoice.invoice.invoiceNumber, totalCents: 11000,
    actor: { type: 'human', id: 'user:cash', label: 'Cash Applier' },
  });
  dispatched = await dispatchAll(service);
  assert.equal(dispatched.result.posted, 1);
  const application = service.applyReceipt({
    ledgerId: 1, receiptId: receipt.receipt.id, applicationDate: '2026-11-05',
    allocations: [{ invoiceId: invoice.invoice.id, appliedCents: 11000 }],
    actor: { type: 'human', id: 'user:cash', label: 'Cash Applier' },
  });
  dispatched = await dispatchAll(service);
  assert.equal(dispatched.result.posted, 1);
  assert.equal(service.listInvoices(1, { invoiceNumber: 'INV-C1031' })[0].status, 'PAID');
  const applicationId = application.applications[0].applicationId;

  const reversal = service.reverseReceiptApplication({
    ledgerId: 1, applicationId, reason: 'Applied to incorrect invoice by mistake',
    reversalDate: '2026-11-06', actor: { type: 'human', id: 'user:cash', label: 'Cash Applier' },
  });
  assert.equal(reversal.outboxStatus, 'pending');
  assert.throws(() => service.reverseReceiptApplication({
    ledgerId: 1, applicationId, reason: 'Duplicate reversal should not create a second event',
    reversalDate: '2026-11-06', actor: { type: 'human', id: 'user:cash' },
  }), (error) => error.code === 'RECEIPT_APPLICATION_ALREADY_REVERSED' || error.code === 'RECEIPT_APPLICATION_REVERSAL_EXISTS');
  dispatched = await dispatchAll(service);
  assert.equal(dispatched.requests[0].body.eventType, 'AR_CASH_APPLICATION_REVERSED');
  assert.equal(dispatched.result.posted, 1);
  assert.equal(service.listInvoices(1, { invoiceNumber: 'INV-C1031' })[0].status, 'OPEN');
  assert.equal(service.listReceipts(1)[0].unappliedCents, 11000);

  // Reapply the restored unapplied cash to the same invoice.
  const reapplication = service.applyReceipt({
    ledgerId: 1, receiptId: receipt.receipt.id, applicationDate: '2026-11-07',
    allocations: [{ invoiceId: invoice.invoice.id, appliedCents: 11000 }],
    actor: { type: 'human', id: 'user:cash', label: 'Cash Applier' },
  });
  dispatched = await dispatchAll(service);
  assert.equal(dispatched.result.posted, 1);
  assert.equal(service.listInvoices(1, { invoiceNumber: 'INV-C1031' })[0].status, 'PAID');
  assert.notEqual(reapplication.applications[0].applicationId, applicationId);

  // Reverse the new application then the now fully unapplied receipt.
  service.reverseReceiptApplication({
    ledgerId: 1, applicationId: reapplication.applications[0].applicationId,
    reason: 'Receipt returned by customer bank', reversalDate: '2026-11-08',
    actor: { type: 'human', id: 'user:cash' },
  });
  dispatched = await dispatchAll(service);
  assert.equal(dispatched.result.posted, 1);
  const receiptReversal = service.reverseReceipt({
    ledgerId: 1, receiptId: receipt.receipt.id, reason: 'Customer payment dishonoured',
    reversalDate: '2026-11-09', actor: { type: 'human', id: 'user:approver', label: 'AR Approver' },
  });
  assert.equal(receiptReversal.outboxStatus, 'pending');
  dispatched = await dispatchAll(service);
  assert.equal(dispatched.requests[0].body.eventType, 'AR_CASH_RECEIPT_REVERSED');
  assert.equal(dispatched.result.posted, 1);
  const finalReceipt = service.listReceipts(1)[0];
  assert.equal(finalReceipt.status, 'REVERSED');
  assert.equal(finalReceipt.unappliedCents, 0);
  assert.equal(service.listInvoices(1, { invoiceNumber: 'INV-C1031' })[0].balanceCents, 11000);
  assert.ok(db.prepare("SELECT COUNT(*) AS c FROM ar_operational_audit WHERE action = 'receipt.application.reversal_requested'").get().c >= 1);
  assert.ok(db.prepare("SELECT COUNT(*) AS c FROM ar_operational_audit WHERE action = 'receipt.reversal_requested'").get().c >= 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM ar_events_outbox WHERE event_type = 'AR_CASH_APPLICATION_REVERSED'").get().c, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM ar_events_outbox WHERE event_type = 'AR_CASH_RECEIPT_REVERSED'").get().c, 1);
  db.close();
});

test('#1031 AC-04/AC-05/AC-07: dunning delivery, disputes, statements, payment plans and management metrics work end to end', async () => {
  const { db, service } = createService();
  const { customer, invoice } = createPostedInvoice(service, {
    customerCode: 'AR-C1031-OPS', invoiceNumber: 'INV-C1031-OPS',
    issueDate: '2026-11-01', dueDate: '2026-11-30', subtotalCents: 10000, taxCents: 1000,
  });
  await dispatchAll(service);

  // Dunning schedule and delivery escalation.
  const s1 = service.createDunningSchedule({
    ledgerId: 1, scheduleCode: 'D-5', escalationLevel: 1, daysOverdue: 5, channel: 'EMAIL',
    templateRef: 'reminder-1', actor: 'user:collections',
  });
  const s2 = service.createDunningSchedule({
    ledgerId: 1, scheduleCode: 'D-15', escalationLevel: 2, daysOverdue: 15, channel: 'LETTER',
    templateRef: 'dunning-2', actor: 'user:collections',
  });
  assert.equal(s1.daysOverdue, 5);
  assert.equal(s2.escalationLevel, 2);
  const run1 = service.runDunningSchedules({ ledgerId: 1, asOfDate: '2026-12-20', actor: 'user:collections' });
  assert.equal(run1.generated.length, 1);
  assert.equal(run1.generated[0].escalationLevel, 2);
  assert.equal(run1.generated[0].invoiceId, invoice.invoice.id);
  const run2 = service.runDunningSchedules({ ledgerId: 1, asOfDate: '2026-12-20', actor: 'user:collections' });
  assert.equal(run2.generated.length, 0);
  assert.equal(run2.skipped, 1);
  const delivered = service.recordCommunicationDelivery({
    ledgerId: 1, communicationId: run1.generated[0].id, status: 'DELIVERED',
    providerReference: 'MAIL-001', deliveredAt: '2026-12-20', actor: 'user:collections',
  });
  assert.equal(delivered.communication.status, 'DELIVERED');
  assert.equal(delivered.communication.providerReference, 'MAIL-001');

  // Dispute/deduction communication delivery evidence.
  const dispute = service.createDispute({
    ledgerId: 1, customerId: customer.id, invoiceId: invoice.invoice.id,
    disputeType: 'DEDUCTION', reasonCode: 'SHORT_PAY', amountCents: 500,
    assignedDept: 'Collections', slaDueDate: '2026-12-15',
  });
  const disputeComm = service.createDisputeCommunication({
    ledgerId: 1, disputeId: dispute.id, channel: 'EMAIL', subject: 'Deduction review',
    bodySummary: 'Please provide backup for the short-pay deduction.',
    idempotencyKey: 'dispute-comm-1031', actor: 'user:collections',
  });
  assert.equal(disputeComm.communication.communicationType, 'DISPUTE');
  const disputeDelivered = service.recordCommunicationDelivery({
    ledgerId: 1, communicationId: disputeComm.communication.id, status: 'FAILED',
    failureReason: 'Mailbox unavailable', actor: 'user:collections',
  });
  assert.equal(disputeDelivered.communication.status, 'FAILED');

  // Customer statement content and delivery status.
  const statementResult = service.generateCustomerStatement({
    ledgerId: 1, customerId: customer.id, periodStart: '2026-11-01', periodEnd: '2026-12-20',
    generatedBy: 'user:billing', channel: 'EMAIL', actor: 'user:billing',
  });
  assert.equal(statementResult.statement.openingBalanceCents, 0);
  assert.equal(statementResult.statement.invoicedCents, 11000);
  assert.equal(statementResult.statement.closingBalanceCents, 11000);
  assert.equal(statementResult.statement.lineItems.length, 1);
  const replayStatement = service.generateCustomerStatement({
    ledgerId: 1, customerId: customer.id, periodStart: '2026-11-01', periodEnd: '2026-12-20',
    generatedBy: 'user:billing', channel: 'EMAIL', actor: 'user:billing',
  });
  assert.equal(replayStatement.idempotentReplay, true);
  const statementDelivery = service.recordCommunicationDelivery({
    ledgerId: 1, communicationId: statementResult.communication.id, status: 'DELIVERED',
    providerReference: 'EMAIL-STATEMENT-001', deliveredAt: '2026-12-20', actor: 'user:billing',
  });
  assert.equal(statementDelivery.statement.status, 'DELIVERED');
  assert.equal(statementDelivery.statement.deliveryReference, 'EMAIL-STATEMENT-001');

  // Payment plan schedule, missed payment/default, independent adjustment and completion.
  const plan = service.createPaymentPlan({
    ledgerId: 1, customerId: customer.id, totalCents: 10000,
    installments: [
      { dueDate: '2026-12-01', amountCents: 5000 },
      { dueDate: '2027-01-01', amountCents: 5000 },
    ],
    preparedBy: 'user:collections',
  });
  const approved = service.approvePaymentPlan(1, plan.id, 'user:approver');
  assert.equal(approved.status, 'ACTIVE');
  const planWithInstallments = service.listPaymentPlans(1, { customerId: customer.id, status: 'ACTIVE' })[0];
  const firstInstallment = planWithInstallments.installments[0];
  const missed = service.recordPaymentPlanInstallment({
    ledgerId: 1, planId: plan.id, installmentId: firstInstallment.id,
    status: 'MISSED', paymentDate: '2026-12-05', note: 'Customer did not pay first installment',
    actor: 'user:collections',
  });
  assert.equal(missed.plan.status, 'DEFAULTED');
  assert.equal(missed.plan.installments[0].status, 'MISSED');
  assert.throws(() => service.adjustPaymentPlan({
    ledgerId: 1, planId: plan.id,
    installments: [
      { dueDate: '2026-12-15', amountCents: 5000 },
      { dueDate: '2027-01-15', amountCents: 5000 },
    ],
    reason: 'Renegotiate missed schedule', preparedBy: 'user:collections', approvedBy: 'user:collections',
  }), (error) => error.code === 'SOD_SELF_APPROVAL_FORBIDDEN');
  const adjusted = service.adjustPaymentPlan({
    ledgerId: 1, planId: plan.id,
    installments: [
      { dueDate: '2026-12-15', amountCents: 5000 },
      { dueDate: '2027-01-15', amountCents: 5000 },
    ],
    reason: 'Renegotiate missed schedule', preparedBy: 'user:collections', approvedBy: 'user:approver',
  });
  assert.equal(adjusted.plan.status, 'ACTIVE');
  for (const installment of adjusted.plan.installments) {
    const paid = service.recordPaymentPlanInstallment({
      ledgerId: 1, planId: plan.id, installmentId: installment.id,
      status: 'PAID', paymentDate: installment.dueDate, note: 'Installment paid',
      actor: 'user:collections',
    });
    assert.equal(paid.plan.installments.find((item) => item.id === installment.id).status, 'PAID');
  }
  const completed = service.getPaymentPlan(1, plan.id);
  assert.equal(completed.status, 'COMPLETED');

  // Management metrics from persisted invoices, receipts, plans and activities.
  const metrics = service.getReceivablesMetrics({ ledgerId: 1, asOfDate: new Date().toISOString().slice(0, 10), periodDays: 180 });
  assert.equal(metrics.ledgerId, 1);
  assert.equal(metrics.endingArCents, 11000);
  assert.equal(metrics.creditSalesCents, 11000);
  assert.ok(metrics.dsoDays >= 0);
  assert.ok(metrics.bestPossibleDsoDays >= 0);
  assert.ok(metrics.bqiBps >= 0 && metrics.bqiBps <= 10000);
  assert.ok(metrics.ceiBps >= 0 && metrics.ceiBps <= 10000);
  assert.ok(metrics.collectionPerformance.dunningCommunications >= 1);
  assert.ok(metrics.collectionPerformance.collectionActivities >= 2);
  assert.equal(metrics.collectionPerformance.activePaymentPlans, 0);
  assert.equal(metrics.collectionPerformance.defaultedPaymentPlans, 0);
  db.close();
});

test('#1031 AC-06.3: sensitive Receivables routes enforce explicit role authority with no state change on denial', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ar-1031-auth-'));
  const app = express();
  app.use(express.json());
  let domainRole = 'ar_billing_clerk';
  const receivables = createReceivablesApp({
    express,
    dataDir: dir,
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: `user.${domainRole}`, role: 'operator' };
      req.ctx = { erpStore: { getUserGrants: () => ({ modules: { receivables: { operationalRole: 'operator', domainRole } } }) } };
      next();
    },
    requireAppAccess: () => (_req, _res, next) => next(),
    getLedgerId: () => 1,
    fetchImpl: async (url, init) => {
      if (String(url).includes('/module-metadata/resolve')) {
        const body = JSON.parse(init.body);
        const versions = {};
        for (const code of body.taxCodes || []) versions[String(code).toUpperCase()] = taxSnapshot(String(code).toUpperCase(), body.effectiveDate);
        return { ok: true, status: 200, json: async () => ({ ledgerId: 1, entityId: body.entityId, effectiveDate: body.effectiveDate, functionalCurrency: 'AUD', taxVersions: versions }) };
      }
      throw new Error('unexpected fetch');
    },
  });
  app.use('/receivables', receivables);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/receivables/api/v1`;
  const post = (url, role, body = {}) => {
    domainRole = role;
    return fetch(base + url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'Idempotency-Key': `auth-${role}-${url.replace(/[^a-z0-9]/gi, '-')}` },
      body: JSON.stringify(body),
    });
  };
  try {
    let res = await post('/dunning-schedules', 'ar_billing_clerk', { scheduleCode: 'DENIED', escalationLevel: 1, daysOverdue: 5, channel: 'EMAIL' });
    assert.equal(res.status, 403);
    res = await post('/dunning-schedules', 'collections_specialist', { scheduleCode: 'ALLOWED', escalationLevel: 1, daysOverdue: 5, channel: 'EMAIL' });
    assert.equal(res.status, 201);

    res = await post('/receipts/999/reverse', 'ar_cash_applier', { reason: 'Denied role' });
    assert.equal(res.status, 403);
    res = await post('/receipts/999/reverse', 'ar_approver', { reason: 'Allowed role reaches service' });
    assert.equal(res.status, 404);

    res = await post('/receipt-applications/999/reverse', 'ar_approver', { reason: 'Denied role' });
    assert.equal(res.status, 403);
    res = await post('/receipt-applications/999/reverse', 'ar_cash_applier', { reason: 'Allowed role reaches service' });
    assert.equal(res.status, 404);

    res = await post('/customers/999/statements', 'ar_cash_applier', { periodStart: '2026-11-01', periodEnd: '2026-11-30' });
    assert.equal(res.status, 403);
    res = await post('/customers/999/statements', 'ar_billing_clerk', { periodStart: '2026-11-01', periodEnd: '2026-11-30' });
    assert.equal(res.status, 404);

    res = await post('/communications/999/delivery', 'ar_approver', { status: 'DELIVERED' });
    assert.equal(res.status, 403);
    res = await post('/communications/999/delivery', 'collections_specialist', { status: 'DELIVERED' });
    assert.equal(res.status, 404);

    res = await post('/payment-plans/999/adjust', 'credit_analyst', { reason: 'Denied', approvedBy: 'other', installments: [{ dueDate: '2027-01-01', amountCents: 100 }] });
    assert.equal(res.status, 403);
    res = await post('/payment-plans/999/adjust', 'collections_specialist', { reason: 'Allowed role reaches service', approvedBy: 'other', installments: [{ dueDate: '2027-01-01', amountCents: 100 }] });
    assert.equal(res.status, 404);

    res = await post('/write-offs/999/approve', 'collections_specialist');
    assert.equal(res.status, 403);
    res = await post('/write-offs/999/approve', 'ar_approver');
    assert.equal(res.status, 404);

    res = await post('/bad-debt-provisions', 'collections_specialist', { period: '2026-12', reserveCents: 100 });
    assert.equal(res.status, 403);
    res = await post('/bad-debt-provisions', 'ar_approver', { period: '2026-12', reserveCents: 100 });
    assert.notEqual(res.status, 403);

    // Verify the role denials did not create a denied schedule or financial state.
    domainRole = 'ar_approver';
    const schedules = await (await fetch(base + '/dunning-schedules')).json();
    assert.equal(schedules.schedules.some((schedule) => schedule.scheduleCode === 'DENIED'), false);
    assert.equal(schedules.schedules.some((schedule) => schedule.scheduleCode === 'ALLOWED'), true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    receivables.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1031 AC-07.2: Receivables capabilities and v2 workbench expose collections, statements and new workflow actions', () => {
  const appSource = fs.readFileSync('apps/receivables/app.js', 'utf8');
  const workbenchSource = fs.readFileSync('apps/shell/public/v2/workbenches/satellite-workbench.js', 'utf8');
  for (const capability of [
    'canReverseReceiptApplications', 'canReverseReceipts', 'canManageDunning',
    'canRecordCommunicationDelivery', 'canGenerateStatements', 'canManagePaymentPlans',
    'canApprovePaymentPlanAdjustments', 'canViewReports',
  ]) {
    assert.match(appSource, new RegExp(capability));
  }
  assert.match(workbenchSource, /\/receivables\/api\/v1\/communications/);
  assert.match(workbenchSource, /Collections & Communications/);
  assert.match(workbenchSource, /tertiaryKeys: \['communications', 'statements', 'items'\]/);
  for (const route of [
    '/api/v1/receipt-applications/:id/reverse', '/api/v1/receipts/:id/reverse', '/api/v1/reports/metrics',
    '/api/v1/dunning-schedules', '/api/v1/dunning/run', '/api/v1/communications/:id/delivery',
    '/api/v1/statements', '/api/v1/customers/:id/statements', '/api/v1/payment-plans/:id/installments/:installmentId/record',
    '/api/v1/payment-plans/:id/adjust',
  ]) {
    assert.match(appSource, new RegExp(route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('#1031 AC-03.2: Books posts compensating journals for receipt and application reversals', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ar-1031-books-'));
  const booksDb = createBooksDb(path.join(dir, 'books.db'));
  try {
    const ledger = createLedger(booksDb);
    const ledgerEvents = createLedgerEventsService(booksDb, ledger);
    const active = ledger.resolveLedger(null);
    const ledgerId = Number(active.id);
    const arAccount = ledger.createAccount({
      ledgerId, code: '1319', name: 'Accounts Receivable Control', type: 'asset',
      isControlAccount: true, ownerModuleKey: 'entry.books.ar', ownerModuleGuid: 'ar-module-guid-1031',
    });
    const cashClearing = ledger.createAccount({
      ledgerId, code: '1320', name: 'AR Cash Clearing', type: 'asset',
      isControlAccount: true, ownerModuleKey: 'entry.books.ar', ownerModuleGuid: 'ar-module-guid-1031',
    });
    const unappliedCash = ledger.createAccount({
      ledgerId, code: '2319', name: 'Unapplied Customer Cash', type: 'liability',
      isControlAccount: true, ownerModuleKey: 'entry.books.ar', ownerModuleGuid: 'ar-module-guid-1031',
    });
    const now = '2026-11-10T00:00:00.000Z';
    booksDb.prepare(`
      INSERT INTO posting_rules (
        ledger_id, module_key, event_type, debit_account_id, credit_account_id,
        description_template, is_active, created_at, updated_at
      ) VALUES
        (?, 'entry.books.ar', 'ar_cash_received', ?, ?, 'AR cash received', 1, ?, ?),
        (?, 'entry.books.ar', 'ar_cash_applied', ?, ?, 'AR cash applied', 1, ?, ?),
        (?, 'entry.books.ar', 'ar_cash_application_reversed', ?, ?, 'AR cash application reversed', 1, ?, ?),
        (?, 'entry.books.ar', 'ar_cash_receipt_reversed', ?, ?, 'AR cash receipt reversed', 1, ?, ?)
    `).run(
      ledgerId, Number(cashClearing.id), Number(unappliedCash.id), now, now,
      ledgerId, Number(unappliedCash.id), Number(arAccount.id), now, now,
      ledgerId, Number(arAccount.id), Number(unappliedCash.id), now, now,
      ledgerId, Number(unappliedCash.id), Number(cashClearing.id), now, now
    );
    const process = (eventType, payload, key) => ledgerEvents.processLedgerEvent({
      idempotencyKey: key,
      eventType,
      sourceSystem: 'entry.books.ar',
      sourceModuleGuid: 'ar-module-guid-1031',
      verifiedModuleProducer: true,
      ledgerId,
      entityId: 'default',
      effectiveDate: '2026-11-10',
      payload,
    });
    process('AR_CASH_RECEIVED', { amountCents: 5000, receiptId: 41, customerId: 31, receiptReference: 'R-41', method: 'EFT' }, 'ar-books-receipt-41');
    process('AR_CASH_APPLIED', { amountCents: 2500, receiptId: 41, invoiceId: 21, applicationId: 51, customerId: 31 }, 'ar-books-applied-51');
    process('AR_CASH_APPLICATION_REVERSED', { amountCents: 2500, receiptId: 41, invoiceId: 21, applicationId: 51, reversalId: 81, customerId: 31 }, 'ar-books-app-reversed-81');
    process('AR_CASH_RECEIPT_REVERSED', { amountCents: 5000, receiptId: 41, reversalId: 82, customerId: null }, 'ar-books-receipt-reversed-82');
    const balance = (accountId) => Number(booksDb.prepare(
      'SELECT COALESCE(SUM(debit_cents - credit_cents), 0) AS net FROM journal_lines WHERE account_id = ?'
    ).get(Number(accountId)).net);
    assert.equal(balance(arAccount.id), 0);
    assert.equal(balance(cashClearing.id), 0);
    assert.equal(balance(unappliedCash.id), 0);
    assert.equal(booksDb.prepare("SELECT COUNT(*) AS c FROM ledger_events_inbox WHERE event_type IN ('AR_CASH_APPLIED','AR_CASH_RECEIVED','AR_CASH_APPLICATION_REVERSED','AR_CASH_RECEIPT_REVERSED')").get().c, 4);
  } finally {
    try { booksDb.close(); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
