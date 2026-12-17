import test from 'node:test';
import assert from 'node:assert/strict';
import { openReceivablesDatabase } from '../apps/receivables/db.js';
import {
  createReceivablesService,
  ReceivablesError,
  normalizeCustomerName,
  normalizeArDocumentNumber,
} from '../apps/receivables/service.js';

function fixture() {
  const db = openReceivablesDatabase(':memory:');
  return { db, service: createReceivablesService(db) };
}

test('Entry.Receivables creates customer and invoice drafts with deterministic due dates and integer-cent totals', () => {
  const { db, service } = fixture();
  try {
    const customer = service.createCustomer({
      bookId: '7', customerCode: 'C-100', legalName: '  Acme   Pty Ltd ',
      paymentTermsDays: 30, creditLimitCents: 500000, currency: 'AUD',
    });
    assert.equal(customer.legal_name, 'Acme   Pty Ltd');
    const invoice = service.createInvoice({
      bookId: '7', customerId: customer.id, invoiceNumber: 'INV-00042',
      issueDate: '2026-11-01',
      lines: [{ description: 'Consulting services', quantityMilli: 1500, unitPriceCents: 10000, taxCents: 1500 }],
    }, { username: 'billing.user' });
    assert.equal(invoice.status, 'DRAFT');
    assert.equal(invoice.due_date, '2026-12-01');
    assert.equal(invoice.subtotal_cents, 15000);
    assert.equal(invoice.tax_cents, 1500);
    assert.equal(invoice.total_cents, 16500);
    assert.equal(invoice.balance_cents, 16500);
    assert.equal(invoice.lines.length, 1);
    assert.equal(invoice.created_by, 'billing.user');
  } finally {
    db.close();
  }
});

test('Entry.Receivables issues invoice through transactional outbox and enforces group credit exposure', () => {
  const { db, service } = fixture();
  try {
    const parent = service.createCustomer({ bookId: '1', customerCode: 'PARENT', legalName: 'Parent Group', creditLimitCents: 20000 });
    const child = service.createCustomer({ bookId: '1', customerCode: 'CHILD', legalName: 'Child Entity', parentCustomerId: parent.id });
    const first = service.createInvoice({
      bookId: '1', customerId: child.id, invoiceNumber: '1001', issueDate: '2026-12-01',
      lines: [{ description: 'Work', unitPriceCents: 10000, taxCents: 0 }],
    });
    const issued = service.issueInvoice({ invoiceId: first.id, bookId: '1', ledgerId: 1, entityId: 'entity-1', requestId: 'req-1' });
    assert.equal(issued.invoice.status, 'PENDING_POSTING');
    assert.equal(issued.outbox.status, 'pending');
    const event = db.prepare('SELECT event_type, idempotency_key, payload_json FROM ar_events_outbox').get();
    assert.equal(event.event_type, 'AR_INVOICE_POSTED');
    assert.match(event.idempotency_key, /^ar:1:/);
    assert.equal(JSON.parse(event.payload_json).amountCents, 10000);

    const second = service.createInvoice({
      bookId: '1', customerId: parent.id, invoiceNumber: '1002', issueDate: '2026-12-02',
      lines: [{ description: 'Additional work', unitPriceCents: 12000, taxCents: 0 }],
    });
    assert.throws(
      () => service.issueInvoice({ invoiceId: second.id, bookId: '1' }),
      (err) => err instanceof ReceivablesError && err.code === 'CREDIT_LIMIT_EXCEEDED'
    );
  } finally {
    db.close();
  }
});

test('Entry.Receivables ages invoices from due date and reports the same open control balance', () => {
  const { db, service } = fixture();
  try {
    const customer = service.createCustomer({ bookId: '1', customerCode: 'AGE-1', legalName: 'Aging Customer', paymentTermsDays: 0 });
    const invoice = service.createInvoice({
      bookId: '1', customerId: customer.id, invoiceNumber: 'AGE-100',
      issueDate: '2026-12-01',
      lines: [{ description: 'Past-due service', unitPriceCents: 25000, taxCents: 0 }],
    });
    db.prepare("UPDATE ar_invoices SET status = 'ISSUED' WHERE id = ?").run(invoice.id);
    const aging = service.getAging({ bookId: '1', asOfDate: '2026-12-17' });
    assert.equal(aging.totalsCents['1_30'], 25000);
    assert.equal(aging.totalCents, 25000);
    const control = service.getControlBalancesForSlug('acme', { asOfDate: '2026-12-17', ledgerId: 1 });
    assert.equal(control.moduleKey, 'entry.receivables');
    assert.equal(control.balances[0].subledgerBalanceCents, 25000);
  } finally {
    db.close();
  }
});

test('Entry.Receivables keeps unidentified cash unapplied and applies only explicit remittance instructions', async () => {
  const { db, service } = fixture();
  try {
    const customer = service.createCustomer({ bookId: 'cash', customerCode: 'CASH-1', legalName: 'Cash Customer' });
    const invoice = service.createInvoice({
      bookId: 'cash', customerId: customer.id, invoiceNumber: 'CASH-100',
      issueDate: '2026-12-01',
      lines: [{ description: 'Services', unitPriceCents: 10000, taxCents: 0 }],
    });
    db.prepare("UPDATE ar_invoices SET status = 'ISSUED' WHERE id = ?").run(invoice.id);

    const receipt = service.recordReceipt({
      bookId: 'cash', customerId: customer.id, receiptNumber: 'RCPT-1',
      receiptDate: '2026-12-10', method: 'EFT', totalCents: 8000,
    });
    assert.equal(receipt.autoApplied, false);
    assert.equal(service.listUnappliedReceipts({ bookId: 'cash' }).length, 1);

    const auto = service.recordReceipt({
      bookId: 'cash', customerId: customer.id, receiptNumber: 'RCPT-2',
      receiptDate: '2026-12-11', method: 'EFT', totalCents: 8000,
      remittance: [{ invoiceNumber: 'CASH-100', appliedCents: 8000, reasonCode: 'PRICE_VAR' }],
    });
    assert.equal(auto.autoApplied, true);
    assert.equal(auto.applications[0].deductionCents, 2000);

    let seq = 100;
    const result = await service.dispatchReceivablesOutbox({
      erpBooksBaseUrl: 'https://books.example.test',
      fetchImpl: async (_url, options) => ({
        ok: true,
        json: async () => ({ journalEntryId: seq++, eventType: JSON.parse(options.body).eventType }),
      }),
    });
    assert.equal(result.posted, 3);
    const after = db.prepare('SELECT * FROM ar_receipts WHERE receipt_number = ?').get('RCPT-2');
    const afterInvoice = service.getInvoice(invoice.id, 'cash');
    const deduction = db.prepare("SELECT * FROM ar_disputes WHERE receipt_id = ?").get(after.id);
    assert.equal(after.status, 'APPLIED');
    assert.equal(after.unapplied_cents, 0);
    assert.equal(afterInvoice.balance_cents, 2000);
    assert.equal(afterInvoice.is_disputed, 1);
    assert.equal(deduction.reason_code, 'PRICE_VAR');
    assert.equal(deduction.amount_cents, 2000);
  } finally {
    db.close();
  }
});

test('Entry.Receivables supports audited reversal and reapplication of a posted cash application', async () => {
  const { db, service } = fixture();
  try {
    const customer = service.createCustomer({ bookId: 'cash', customerCode: 'REV-1', legalName: 'Reversal Customer' });
    const invoice = service.createInvoice({
      bookId: 'cash', customerId: customer.id, invoiceNumber: 'REV-100',
      issueDate: '2026-12-01',
      lines: [{ description: 'Services', unitPriceCents: 5000, taxCents: 0 }],
    });
    db.prepare("UPDATE ar_invoices SET status = 'ISSUED' WHERE id = ?").run(invoice.id);
    const receipt = service.recordReceipt({
      bookId: 'cash', customerId: customer.id, receiptNumber: 'REV-RCPT',
      receiptDate: '2026-12-10', method: 'EFT', totalCents: 5000,
      remittance: [{ invoiceNumber: 'REV-100', appliedCents: 5000 }],
    });
    let seq = 200;
    const fetchImpl = async (_url, options) => ({
      ok: true, json: async () => ({ journalEntryId: seq++, eventType: JSON.parse(options.body).eventType }),
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'https://books.example.test', fetchImpl });
    const applicationId = receipt.applications[0].applicationId;
    assert.equal(service.getInvoice(invoice.id, 'cash').balance_cents, 0);

    service.reverseReceiptApplication({ applicationId, bookId: 'cash', reason: 'Customer remittance was matched to the wrong invoice.' });
    const reversal = await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'https://books.example.test', fetchImpl });
    assert.equal(reversal.posted, 1);
    assert.equal(service.getInvoice(invoice.id, 'cash').balance_cents, 5000);
    const app = db.prepare('SELECT posting_status, reversed_at FROM ar_receipt_applications WHERE id = ?').get(applicationId);
    assert.equal(app.posting_status, 'REVERSED');
    assert.ok(app.reversed_at);
  } finally {
    db.close();
  }
});

test('Entry.Receivables routes disputes, runs segment dunning and manages payment plans', () => {
  const { db, service } = fixture();
  try {
    const customer = service.createCustomer({
      bookId: '2', customerCode: 'COLL-1', legalName: 'Collections Customer',
      creditReviewDueDate: '2026-12-25', segment: 'B', riskClass: 'HIGH',
    });
    const invoice = service.createInvoice({
      bookId: '2', customerId: customer.id, invoiceNumber: 'COLL-100',
      issueDate: '2026-11-01', dueDate: '2026-11-15',
      lines: [{ description: 'Past due services', unitPriceCents: 25000 }],
    });
    service.issueInvoice({ invoiceId: invoice.id, bookId: '2' });
    db.prepare("UPDATE ar_invoices SET status = 'ISSUED' WHERE id = ?").run(invoice.id);
    const dispute = service.createDispute({
      bookId: '2', customerId: customer.id, invoiceId: invoice.id,
      disputeType: 'DISPUTE', reasonCode: 'PRICE_VAR', amountCents: 5000,
    });
    assert.equal(dispute.assigned_dept, 'PRICING');
    assert.ok(dispute.sla_due_date);

    const queue = service.getCollectionsQueue({ bookId: '2', asOfDate: '2026-12-17' });
    assert.equal(queue.length, 0); // disputed invoices are excluded from the collections call queue
    const activity = service.recordCollectionActivity({
      bookId: '2', customerId: customer.id, invoiceId: invoice.id,
      activityType: 'PROMISE', notes: 'Customer promises payment next week.',
      promiseAmountCents: 20000, promiseDate: '2026-12-24', nextActionDate: '2026-12-25',
    }, { username: 'collector' });
    assert.equal(activity.activity_type, 'PROMISE');
    const plan = service.createPaymentPlan({
      bookId: '2', customerId: customer.id, totalCents: 10000,
      installments: [
        { dueDate: '2026-12-20', amountCents: 5000 },
        { dueDate: '2027-01-20', amountCents: 5000 },
      ],
    }, { username: 'collector' });
    assert.equal(plan.status, 'PROPOSED');
    const approved = service.approvePaymentPlan({ planId: plan.id, approvalReason: 'Customer cash-flow plan approved by AR management.', actor: { username: 'approver' } });
    assert.equal(approved.status, 'ACTIVE');
    assert.equal(service.getCreditReviewQueue({ bookId: '2', asOfDate: '2026-12-17', days: 60 }).length, 1);
    assert.equal(service.listDisputes({ bookId: '2' }).length, 1);
    assert.equal(service.resolveDispute({ disputeId: dispute.id, bookId: '2', resolutionType: 'NO_ADJUSTMENT' }).status, 'RESOLVED');
    assert.equal(service.getPortfolioAnalysis({ bookId: '2', asOfDate: '2026-12-17' }).customers[0].segment, 'A');
  } finally {
    db.close();
  }
});

test('Entry.Receivables posts risk-based reserves and approved write-offs through Books outbox', async () => {
  const { db, service } = fixture();
  try {
    const customer = service.createCustomer({ bookId: '3', customerCode: 'RES-1', legalName: 'Reserve Customer', riskClass: 'HIGH' });
    const invoice = service.createInvoice({
      bookId: '3', customerId: customer.id, invoiceNumber: 'RES-100',
      issueDate: '2026-12-01',
      lines: [{ description: 'Credit sale', unitPriceCents: 5000 }],
    });
    service.issueInvoice({ invoiceId: invoice.id, bookId: '3' });
    let seq = 300;
    const fetchImpl = async (_url, options) => ({
      ok: true, json: async () => ({ journalEntryId: seq++, eventType: JSON.parse(options.body).eventType }),
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'https://books.example.test', fetchImpl });
    const reserve = service.calculateBadDebtProvisions({
      bookId: '3', period: '2026-12', riskRatesBps: { HIGH: 5000 },
    }, { username: 'credit.analyst' });
    assert.equal(reserve.totalReserveCents, 2500);
    const provisionId = db.prepare("SELECT id FROM ar_bad_debt_provisions WHERE book_id = '3'").get().id;
    service.postBadDebtProvision({ provisionId, bookId: '3', ledgerId: 1 });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'https://books.example.test', fetchImpl });
    const postedProvision = db.prepare('SELECT status FROM ar_bad_debt_provisions WHERE id = ?').get(provisionId);
    assert.equal(postedProvision.status, 'POSTED');

    const writeOff = service.requestWriteOff({
      bookId: '3', invoiceId: invoice.id, amountCents: 1000,
      reason: 'Customer insolvency recovery below threshold.',
    }, { username: 'collector' });
    const approved = service.approveWriteOff({
      requestId: writeOff.id, approvalReason: 'Approved under documented bad debt policy.',
      actor: { username: 'ar.approver' }, ledgerId: 1,
    });
    assert.equal(approved.status, 'PENDING_POSTING');
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'https://books.example.test', fetchImpl });
    assert.equal(service.getInvoice(invoice.id, '3').balance_cents, 4000);
    const control = service.getControlBalancesForSlug('system-three', { ledgerId: 3 });
    assert.equal(control.balances[0].subledgerBalanceCents, 4000);
    assert.equal(control.balances[3].subledgerBalanceCents, 1500);
    const metrics = service.getMetrics({ bookId: '3', startDate: '2026-12-01', endDate: '2026-12-31' });
    assert.equal(metrics.creditSalesCents, 5000);
    assert.equal(metrics.badDebtWriteOffsCents, 1000);
    assert.equal(metrics.badDebtPercent, 20);
  } finally {
    db.close();
  }
});

test('Entry.Receivables applies documented credit holds and validates document identifiers', () => {
  const { db, service } = fixture();
  try {
    const customer = service.createCustomer({ bookId: '1', customerCode: 'HOLD-1', legalName: 'Hold Customer' });
    assert.throws(
      () => service.setCreditHold({ customerId: customer.id, bookId: '1', held: true, reason: 'no' }),
      (err) => err.code === 'HOLD_REASON_REQUIRED'
    );
    const held = service.setCreditHold({ customerId: customer.id, bookId: '1', held: true, reason: 'Overdue account under review', actorId: 'credit.user' });
    assert.equal(held.credit_hold_flag, 1);
    assert.throws(
      () => service.createInvoice({ bookId: '1', customerId: customer.id, invoiceNumber: 'H-1', lines: [{ description: 'Blocked', unitPriceCents: 1000 }] }),
      (err) => err.code === 'CUSTOMER_CREDIT_HOLD'
    );
    assert.equal(normalizeCustomerName('  Acme  Pty Ltd '), 'ACME PTY LTD');
    assert.equal(normalizeArDocumentNumber('INV-00042'), 'INV00042');
  } finally {
    db.close();
  }
});
