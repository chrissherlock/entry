import test from 'node:test';
import assert from 'node:assert/strict';
import { openReceivablesDatabase } from '../apps/receivables/db.js';
import {
  createReceivablesService,
  ReceivablesError,
  calculateInvoiceLineTotalCents,
  normalizeCustomerName,
} from '../apps/receivables/service.js';

test('Receivables customer master normalizes names, validates credit terms and isolates ledger records', () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  try {
    assert.equal(normalizeCustomerName('The Example Pty Ltd'), 'EXAMPLE');
    const parent = service.createCustomer({
      ledgerId: 1, customerCode: 'GROUP', legalName: 'Example Group Pty Ltd',
      paymentTermsDays: 45, creditLimitCents: 250000, creditReviewDueDate: '2027-06-30',
    });
    const child = service.createCustomer({
      ledgerId: 1, customerCode: 'CHILD', legalName: 'Example Trading Pty Ltd',
      parentCustomerId: parent.id, creditLimitCents: 100000,
    });
    const otherLedger = service.createCustomer({
      ledgerId: 2, customerCode: 'GROUP', legalName: 'Other Ledger Customer',
    });

    assert.equal(service.getCustomer(1, child.id).parentCustomerId, parent.id);
    assert.equal(service.getCustomer(2, parent.id), null);
    assert.equal(otherLedger.ledgerId, 2);
    assert.throws(
      () => service.createCustomer({ ledgerId: 1, customerCode: 'BAD', legalName: 'Bad Terms', paymentTermsDays: -1 }),
      (err) => err instanceof ReceivablesError && err.code === 'INVALID_VALUE'
    );
  } finally {
    service.close();
  }
});

test('Receivables invoices calculate integer-cent totals and queue Books events atomically', () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  try {
    assert.equal(calculateInvoiceLineTotalCents(1250, 2000), 2500);
    assert.equal(calculateInvoiceLineTotalCents(1500, 1), 2);

    const customer = service.createCustomer({
      customerCode: 'C001', legalName: 'Acme Pty Ltd', paymentTermsDays: 30,
      discountDays: 10, discountBps: 200, creditLimitCents: 500000,
    });
    const created = service.createInvoice({
      customerId: customer.id,
      invoiceNumber: 'INV-1001',
      issueDate: '2026-12-01',
      lines: [
        { description: 'Consulting services', quantityMilli: 1000, unitPriceCents: 10000 },
        { description: 'Support services', quantityMilli: 2000, unitPriceCents: 2500 },
      ],
      taxCents: 1500,
      requestId: 'req-test-1',
    });

    assert.equal(created.invoice.status, 'PENDING_POSTING');
    assert.equal(created.invoice.postingStatus, 'PENDING');
    assert.equal(created.invoice.subtotalCents, 15000);
    assert.equal(created.invoice.taxCents, 1500);
    assert.equal(created.invoice.totalCents, 16500);
    assert.equal(created.invoice.dueDate, '2026-12-31');
    assert.equal(created.invoice.discountDueDate, '2026-12-11');

    const outbox = db.prepare('SELECT * FROM ar_events_outbox').all();
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].event_type, 'AR_INVOICE_POSTED');
    assert.equal(outbox[0].idempotency_key, 'ar-invoice:1:INV-1001:posted:v1');
    const payload = JSON.parse(outbox[0].payload_json);
    assert.equal(payload.amountCents, 16500);
    assert.equal(payload.subtotalCents + payload.taxCents, payload.amountCents);

    assert.throws(
      () => service.createInvoice({
        customerId: customer.id, invoiceNumber: 'INV-1001', issueDate: '2026-12-01',
        lines: [{ description: 'Duplicate', quantityMilli: 1000, unitPriceCents: 100 }],
      }),
      (err) => err instanceof ReceivablesError && err.code === 'DUPLICATE_INVOICE'
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ar_events_outbox').get().n, 1);
  } finally {
    service.close();
  }
});

test('Receivables group credit exposure includes child accounts and credit holds are auditable state', () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  try {
    const parent = service.createCustomer({
      customerCode: 'PARENT', legalName: 'Parent Group', creditLimitCents: 100000,
    });
    const child = service.createCustomer({
      customerCode: 'CHILD', legalName: 'Child Trading', parentCustomerId: parent.id,
      creditLimitCents: 50000,
    });
    service.createInvoice({
      customerId: child.id, invoiceNumber: 'CH-001', issueDate: '2026-12-01',
      lines: [{ description: 'Goods delivered', quantityMilli: 1000, unitPriceCents: 75000 }],
    });
    const exposure = service.getCreditExposure(1, parent.id);
    assert.equal(exposure.exposureCents, 75000);
    assert.equal(exposure.availableCreditCents, 25000);
    assert.equal(exposure.openInvoiceCount, 1);

    const held = service.setCreditHold(1, child.id, { held: true, reason: 'Past due review' }, 'credit.analyst');
    assert.equal(held.customer.creditHoldFlag, 1);
    assert.equal(held.customer.holdReason, 'Past due review');
    const released = service.setCreditHold(1, child.id, { held: false }, 'credit.analyst');
    assert.equal(released.customer.creditHoldFlag, 0);
  } finally {
    service.close();
  }
});

test('Receivables credit memos require a posted invoice and reduce the open subledger only after Books acknowledgement', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ eventId: 17, journalEntryId: 901 }),
  });
  try {
    const customer = service.createCustomer({ customerCode: 'CM-1', legalName: 'Credit Memo Customer' });
    const created = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'INV-CM-1', issueDate: '2026-12-01',
      lines: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 10000 }],
    });
    assert.throws(
      () => service.createCreditMemo({
        invoiceId: created.invoice.id, creditMemoNumber: 'CM-1',
        reason: 'Price adjustment', subtotalCents: 1000,
      }),
      (err) => err instanceof ReceivablesError && err.code === 'ORIGINAL_INVOICE_NOT_POSTED'
    );

    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const postedInvoice = service.listInvoices(1, { customerId: customer.id })[0];
    assert.equal(postedInvoice.postingStatus, 'POSTED');
    assert.equal(postedInvoice.status, 'OPEN');

    const memo = service.createCreditMemo({
      invoiceId: created.invoice.id, creditMemoNumber: 'CM-1',
      memoDate: '2026-12-10', reason: 'Price adjustment',
      subtotalCents: 1000, taxCents: 0,
    });
    assert.equal(memo.creditMemo.invoiceType, 'CREDIT_MEMO');
    assert.equal(memo.creditMemo.postingStatus, 'PENDING');

    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const invoices = service.listInvoices(1, { customerId: customer.id });
    const original = invoices.find((row) => row.id === created.invoice.id);
    const creditMemo = invoices.find((row) => row.id === memo.creditMemo.id);
    assert.equal(original.balanceCents, 9000);
    assert.equal(original.status, 'PARTIAL');
    assert.equal(creditMemo.status, 'PAID');
    assert.equal(creditMemo.balanceCents, 0);
  } finally {
    service.close();
  }
});

test('Receivables ages by due date and applies only exact-remittance receipts after Books acknowledgement', async () => {
  const db = openReceivablesDatabase(':memory:');
  const service = createReceivablesService(db);
  let eventId = 100;
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ eventId: eventId++, journalEntryId: eventId + 1000 }),
  });
  try {
    const customer = service.createCustomer({ customerCode: 'CASH-1', legalName: 'Cash Application Customer' });
    const created = service.createInvoice({
      customerId: customer.id, invoiceNumber: 'INV-CASH-1',
      issueDate: '2026-10-01', dueDate: '2026-11-01',
      lines: [{ description: 'Services', quantityMilli: 1000, unitPriceCents: 20000 }],
    });
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const aging = service.getAging(1, { asOfDate: '2026-12-17' });
    assert.equal(aging.totals.days31to60Cents, 20000);
    assert.equal(aging.invoices[0].daysPastDue, 46);

    const receipt = service.recordReceipt({
      customerId: customer.id, receiptDate: '2026-12-17',
      method: 'EFT', reference: 'INV-CASH-1', totalCents: 20000,
    });
    assert.equal(receipt.receipt.unappliedCents, 20000);
    assert.throws(
      () => service.applyReceipt({ receiptId: receipt.receipt.id }),
      (err) => err instanceof ReceivablesError && err.code === 'RECEIPT_NOT_POSTED'
    );

    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });
    const applied = service.applyReceipt({ receiptId: receipt.receipt.id });
    assert.equal(applied.applications.length, 1);
    await service.dispatchReceivablesOutbox({ erpBooksBaseUrl: 'http://books.local', fetchImpl });

    const invoice = service.listInvoices(1, { customerId: customer.id }).find((row) => row.id === created.invoice.id);
    const finalReceipt = service.listReceipts(1).find((row) => row.id === receipt.receipt.id);
    assert.equal(invoice.balanceCents, 0);
    assert.equal(invoice.status, 'PAID');
    assert.equal(finalReceipt.unappliedCents, 0);
    assert.equal(finalReceipt.status, 'APPLIED');
  } finally {
    service.close();
  }
});
