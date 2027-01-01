import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openPayablesDatabase } from '../../../../apps/payables/db.js';
import { createPayablesService, PayablesError } from '../../../../apps/payables/service.js';
import { createPayablesApp } from '../../../../apps/payables/app.js';
import { createDatabase } from '../../../../src/models/ledger/db.js';
import { createLedger } from '../../../../src/models/ledger/ledger.js';
import { computeControlAccountTieOut } from '../../../../src/models/ledger/control-accounts.js';
import { fetchSubledgerControlBalances } from '../../../../src/models/ledger/subledger-balance-client.js';

const PAYABLES_MODULE_GUID = '33333333-3333-4333-8333-333333333333';

function createApprovedInvoice(svc, { bookId, supplierId, invoiceNumber, invoiceDate, subtotalCents, ledgerId = 1 }) {
  const po = svc.createPurchaseOrder({
    bookId,
    supplierId,
    poNumber: `PO-${bookId}-${invoiceNumber}`,
    orderDate: '2025-12-01',
    subtotalCents,
    taxCents: 0,
  });
  const captured = svc.captureAndMatchInvoice({
    bookId,
    supplierId,
    purchaseOrderId: po.id,
    invoiceNumber,
    invoiceDate,
    dueDate: invoiceDate,
    subtotalCents,
    taxCents: 0,
    ledgerId,
  });
  assert.equal(captured.invoice.approvalStatus, 'APPROVED');
  return captured;
}

function markInvoicePosted(db, invoiceId) {
  db.prepare(
    "UPDATE payables_events_outbox SET status = 'posted' WHERE aggregate_id = ? AND event_type = 'PAYABLES_INVOICE_POSTED'"
  ).run(invoiceId);
  db.prepare(
    "UPDATE payables_invoices SET posting_status = 'POSTED', journal_entry_id = ?, books_event_id = ? WHERE id = ?"
  ).run(1000 + invoiceId, 2000 + invoiceId, invoiceId);
}

let paymentBatchSeq = 0;

function seedPaymentItem(db, {
  bookId,
  ledgerId,
  invoiceId,
  supplierId,
  amountCents,
  status,
  itemCreatedAt,
  settledEventAt = null,
  returnPostingDate = null,
  currency = 'AUD',
}) {
  paymentBatchSeq += 1;
  const seq = paymentBatchSeq;
  const batchStatus = status === 'SETTLED' ? 'SETTLED'
    : (status === 'RETURNED' ? 'RETURNED' : 'HANDED_TO_TREASURY');
  const batchId = Number(db.prepare(`
    INSERT INTO payables_payment_batches (
      book_id, batch_number, payment_date, payment_rail, total_cents,
      ledger_id, currency, status, prepared_by, approved_by
    ) VALUES (?, ?, ?, 'ACH_EFT', 0, ?, ?, ?, 'ap.maker', 'ap.checker')
  `).run(
    bookId,
    `PB-${seq}`,
    String(settledEventAt || itemCreatedAt || '2026-02-20').slice(0, 10),
    ledgerId,
    currency,
    batchStatus
  ).lastInsertRowid);
  const itemId = Number(db.prepare(`
    INSERT INTO payables_payment_items (
      batch_id, invoice_id, supplier_id, ledger_id, currency, amount_cents,
      idempotency_key, status, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ap.maker', ?)
  `).run(
    batchId,
    invoiceId,
    supplierId,
    ledgerId,
    currency,
    amountCents,
    `ap_test_item_${seq}_${invoiceId}`,
    status,
    `${itemCreatedAt}T09:00:00Z`
  ).lastInsertRowid);
  if (settledEventAt) {
    db.prepare(`
      INSERT INTO payables_payment_batch_events (batch_id, event_type, actor_id, payload_json, created_at)
      VALUES (?, 'SETTLED', 'treasury-callback', ?, ?)
    `).run(batchId, JSON.stringify({ paymentItemId: itemId, invoiceId, amountCents }), `${settledEventAt}T10:00:00Z`);
  }
  if (status === 'RETURNED' && returnPostingDate) {
    db.prepare(`
      INSERT INTO payables_payment_returns (
        idempotency_key, payment_batch_id, payment_item_id, invoice_id, supplier_id,
        entity_id, ledger_id, amount_cents, currency, treasury_payment_id,
        treasury_return_transaction_id, books_return_event_id, books_return_journal_entry_id,
        books_return_register_id, bank_value_date, posting_date, return_evidence_sha256, recorded_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'treasury-callback')
    `).run(
      `ap_test_return_${seq}_${invoiceId}`,
      batchId,
      itemId,
      invoiceId,
      supplierId,
      bookId,
      ledgerId,
      amountCents,
      currency,
      seq,
      seq + 100,
      seq + 200,
      seq + 300,
      seq + 400,
      returnPostingDate,
      returnPostingDate,
      'a'.repeat(64)
    );
  }
  return { batchId, itemId };
}

test('#1125 AC-02.1–AC-02.3: Payables requires book/ledger scope and computes exact scoped outstanding liability and pending outbox', () => {
  const db = openPayablesDatabase(':memory:');
  try {
    const svc = createPayablesService(db);
    const supplierA = svc.createSupplier({ bookId: 'book-a', legalName: 'Book A Supplier', supplierCode: 'SUPA' });
    const supplierB = svc.createSupplier({ bookId: 'book-b', legalName: 'Book B Supplier', supplierCode: 'SUPB' });
    const supplierC = svc.createSupplier({ bookId: 'book-c', legalName: 'Book C Supplier', supplierCode: 'SUPC' });

    assert.throws(
      () => svc.getControlBalances({ asOfDate: '2026-12-31' }),
      (err) => err instanceof PayablesError && err.code === 'PAYABLES_SCOPE_REQUIRED'
    );
    assert.throws(
      () => svc.getControlBalances({ asOfDate: '2026-12-31', bookId: 'book-a' }),
      (err) => err.code === 'PAYABLES_SCOPE_REQUIRED'
    );
    assert.throws(
      () => svc.getControlBalances({ asOfDate: '2026-12-31', bookId: 'book-a', ledgerId: 0 }),
      (err) => err.code === 'PAYABLES_SCOPE_REQUIRED'
    );
    assert.throws(
      () => svc.getControlBalances({ asOfDate: '2026-12-31', bookId: 'book-a', ledgerId: 1, entityId: 'book-b' }),
      (err) => err.code === 'PAYABLES_SCOPE_MISMATCH'
    );
    assert.throws(
      () => svc.getControlBalances({ asOfDate: '2026-02-31', bookId: 'book-a', ledgerId: 1 }),
      (err) => err.code === 'PAYABLES_INVALID_AS_OF_DATE'
    );

    const inv1 = createApprovedInvoice(svc, {
      bookId: 'book-a', supplierId: supplierA.id, invoiceNumber: 'A-INV-1',
      invoiceDate: '2026-01-10', subtotalCents: 110000, ledgerId: 1,
    });
    const inv2 = createApprovedInvoice(svc, {
      bookId: 'book-a', supplierId: supplierA.id, invoiceNumber: 'A-INV-2',
      invoiceDate: '2026-02-10', subtotalCents: 40000, ledgerId: 1,
    });
    markInvoicePosted(db, inv2.invoice.id);
    seedPaymentItem(db, {
      bookId: 'book-a', ledgerId: 1, invoiceId: inv2.invoice.id, supplierId: supplierA.id,
      amountCents: 40000, status: 'SETTLED',
      itemCreatedAt: '2026-02-20', settledEventAt: '2026-03-01',
    });

    const inv3 = createApprovedInvoice(svc, {
      bookId: 'book-a', supplierId: supplierA.id, invoiceNumber: 'A-INV-3',
      invoiceDate: '2026-04-10', subtotalCents: 25000, ledgerId: 1,
    });
    markInvoicePosted(db, inv3.invoice.id);
    seedPaymentItem(db, {
      bookId: 'book-a', ledgerId: 1, invoiceId: inv3.invoice.id, supplierId: supplierA.id,
      amountCents: 25000, status: 'RETURNED',
      itemCreatedAt: '2026-04-12', settledEventAt: '2026-04-15', returnPostingDate: '2026-04-20',
    });

    const inv4 = createApprovedInvoice(svc, {
      bookId: 'book-a', supplierId: supplierA.id, invoiceNumber: 'A-INV-4',
      invoiceDate: '2026-05-10', subtotalCents: 18000, ledgerId: 1,
    });
    markInvoicePosted(db, inv4.invoice.id);
    seedPaymentItem(db, {
      bookId: 'book-a', ledgerId: 1, invoiceId: inv4.invoice.id, supplierId: supplierA.id,
      amountCents: 18000, status: 'HANDED_TO_TREASURY', itemCreatedAt: '2026-05-12',
    });

    const unapprovedPo = svc.createPurchaseOrder({
      bookId: 'book-a', supplierId: supplierA.id, poNumber: 'PO-A-UNAPPROVED',
      orderDate: '2025-12-01', subtotalCents: 10000, taxCents: 0,
    });
    const unapproved = svc.captureAndMatchInvoice({
      bookId: 'book-a', supplierId: supplierA.id, purchaseOrderId: unapprovedPo.id,
      invoiceNumber: 'A-INV-HOLD', invoiceDate: '2026-02-15', dueDate: '2026-02-15',
      subtotalCents: 20000, taxCents: 0, ledgerId: 1,
    });
    assert.equal(unapproved.invoice.approvalStatus, 'PENDING_APPROVAL');

    const reversed = createApprovedInvoice(svc, {
      bookId: 'book-a', supplierId: supplierA.id, invoiceNumber: 'A-INV-REV',
      invoiceDate: '2026-02-16', subtotalCents: 12000, ledgerId: 1,
    });
    markInvoicePosted(db, reversed.invoice.id);
    db.prepare("UPDATE payables_invoices SET posting_status = 'REVERSED' WHERE id = ?").run(reversed.invoice.id);

    createApprovedInvoice(svc, {
      bookId: 'book-a', supplierId: supplierA.id, invoiceNumber: 'A-L2-INV',
      invoiceDate: '2026-02-01', subtotalCents: 60000, ledgerId: 2,
    });
    createApprovedInvoice(svc, {
      bookId: 'book-b', supplierId: supplierB.id, invoiceNumber: 'B-INV-1',
      invoiceDate: '2026-01-05', subtotalCents: 30000, ledgerId: 1,
    });
    createApprovedInvoice(svc, {
      bookId: 'book-c', supplierId: supplierC.id, invoiceNumber: 'C-INV-1',
      invoiceDate: '2026-01-05', subtotalCents: 15000, ledgerId: 1,
    });
    const mixed = createApprovedInvoice(svc, {
      bookId: 'book-c', supplierId: supplierC.id, invoiceNumber: 'C-INV-2',
      invoiceDate: '2026-01-06', subtotalCents: 15000, ledgerId: 1,
    });
    db.prepare("UPDATE payables_invoices SET currency = 'USD' WHERE id = ?").run(mixed.invoice.id);
    assert.throws(
      () => svc.getControlBalances({ asOfDate: '2026-02-01', bookId: 'book-c', ledgerId: 1 }),
      (err) => err.code === 'PAYABLES_CONTROL_BALANCE_CURRENCY_UNSUPPORTED'
    );

    const beforeSettlement = svc.getControlBalances({
      asOfDate: '2026-02-28', bookId: 'book-a', ledgerId: 1, moduleGuid: PAYABLES_MODULE_GUID,
    });
    assert.equal(beforeSettlement.bookId, 'book-a');
    assert.equal(beforeSettlement.entityId, 'book-a');
    assert.equal(beforeSettlement.ledgerId, 1);
    assert.equal(beforeSettlement.moduleKey, 'entry.books.ap');
    assert.equal(beforeSettlement.moduleGuid, PAYABLES_MODULE_GUID);
    assert.equal(beforeSettlement.status, 'AVAILABLE');
    assert.equal(beforeSettlement.completeness.status, 'COMPLETE');
    assert.equal(beforeSettlement.completeness.creditNotes, 'UNSUPPORTED');
    assert.equal(beforeSettlement.balances[0].controlAccountRole, 'ACCOUNTS_PAYABLE');
    assert.equal(beforeSettlement.balances[0].subledgerBalanceCents, 150000);
    assert.equal(beforeSettlement.balances[0].activeContractCount, 2);
    assert.equal(beforeSettlement.balances[0].pendingOutboxCount, 1);
    assert.equal(beforeSettlement.balances[0].pendingOutboxNetCents, 110000);

    const afterSettlement = svc.getControlBalances({ asOfDate: '2026-03-02', bookId: 'book-a', ledgerId: 1 });
    assert.equal(afterSettlement.balances[0].subledgerBalanceCents, 110000);
    assert.equal(afterSettlement.balances[0].activeContractCount, 1);

    const beforeReturn = svc.getControlBalances({ asOfDate: '2026-04-18', bookId: 'book-a', ledgerId: 1 });
    assert.equal(beforeReturn.balances[0].subledgerBalanceCents, 110000);
    const afterReturn = svc.getControlBalances({ asOfDate: '2026-04-21', bookId: 'book-a', ledgerId: 1 });
    assert.equal(afterReturn.balances[0].subledgerBalanceCents, 135000);
    assert.equal(afterReturn.balances[0].activeContractCount, 2);

    const afterHandoff = svc.getControlBalances({ asOfDate: '2026-05-31', bookId: 'book-a', ledgerId: 1 });
    assert.equal(afterHandoff.balances[0].subledgerBalanceCents, 153000);
    assert.equal(afterHandoff.balances[0].activeContractCount, 3);

    const beforeInvoice = svc.getControlBalances({ asOfDate: '2026-01-01', bookId: 'book-a', ledgerId: 1 });
    assert.equal(beforeInvoice.balances[0].subledgerBalanceCents, 0);
    assert.equal(beforeInvoice.balances[0].pendingOutboxCount, 0);

    const otherLedger = svc.getControlBalances({ asOfDate: '2026-03-02', bookId: 'book-a', ledgerId: 2 });
    assert.equal(otherLedger.balances[0].subledgerBalanceCents, 60000);
    assert.equal(otherLedger.balances[0].pendingOutboxCount, 1);
    assert.equal(otherLedger.balances[0].pendingOutboxNetCents, 60000);

    const otherBook = svc.getControlBalances({ asOfDate: '2026-03-02', bookId: 'book-b', ledgerId: 1 });
    assert.equal(otherBook.balances[0].subledgerBalanceCents, 30000);
    assert.equal(otherBook.balances[0].pendingOutboxCount, 1);
    assert.equal(otherBook.balances[0].pendingOutboxNetCents, 30000);

    const outboxId = inv1.outboxEvent.outboxEventId;
    db.prepare("UPDATE payables_events_outbox SET status = 'failed' WHERE id = ?").run(outboxId);
    const failedOutbox = svc.getControlBalances({ asOfDate: '2026-03-02', bookId: 'book-a', ledgerId: 1 });
    assert.equal(failedOutbox.balances[0].pendingOutboxCount, 1);
    assert.equal(failedOutbox.balances[0].pendingOutboxNetCents, 110000);

    db.prepare("UPDATE payables_events_outbox SET status = 'dead_letter' WHERE id = ?").run(outboxId);
    const deadLetter = svc.getControlBalances({ asOfDate: '2026-03-02', bookId: 'book-a', ledgerId: 1 });
    assert.equal(deadLetter.balances[0].subledgerBalanceCents, 110000);
    assert.equal(deadLetter.balances[0].pendingOutboxCount, 0);
    assert.equal(deadLetter.balances[0].pendingOutboxNetCents, 0);
    assert.equal(deadLetter.completeness.status, 'INCOMPLETE');
    assert.equal(deadLetter.completeness.deadLetterOutboxCount, 1);
    assert.deepEqual(deadLetter.completeness.reasons, ['PAYABLES_OUTBOX_DEAD_LETTER']);
    db.prepare("UPDATE payables_events_outbox SET status = 'pending' WHERE id = ?").run(outboxId);

    const tamperInvoice = createApprovedInvoice(svc, {
      bookId: 'book-a', supplierId: supplierA.id, invoiceNumber: 'A-INV-TAMPER',
      invoiceDate: '2026-06-01', subtotalCents: 5000, ledgerId: 1,
    });
    const wrongBatchId = Number(db.prepare(`
      INSERT INTO payables_payment_batches (
        book_id, batch_number, payment_date, payment_rail, total_cents,
        ledger_id, currency, status, prepared_by, approved_by
      ) VALUES ('book-b', 'PB-TAMPER', '2026-06-02', 'ACH_EFT', 0, 1, 'AUD', 'HANDED_TO_TREASURY', 'ap.maker', 'ap.checker')
    `).run().lastInsertRowid);
    db.prepare(`
      INSERT INTO payables_payment_items (
        batch_id, invoice_id, supplier_id, ledger_id, currency, amount_cents,
        idempotency_key, status, created_by, created_at
      ) VALUES (?, ?, ?, 1, 'AUD', 5000, 'ap_test_tamper_item', 'HANDED_TO_TREASURY', 'ap.maker', '2026-06-02T09:00:00Z')
    `).run(wrongBatchId, tamperInvoice.invoice.id, supplierA.id);
    assert.throws(
      () => svc.getControlBalances({ asOfDate: '2026-06-02', bookId: 'book-a', ledgerId: 1 }),
      (err) => err.code === 'PAYABLES_CONTROL_BALANCE_SCOPE_INTEGRITY'
    );
  } finally {
    db.close();
  }
});

test('#1125 AC-02.1: mounted Payables endpoint validates authorized book/ledger scope and fails closed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-payables-1125-route-'));
  let server = null;
  let router = null;
  try {
    const app = express();
    app.use(express.json());
    router = createPayablesApp({
      express,
      dataDir: dir,
      resolveSystemSlug: (req) => String(req.headers['x-entity-id'] || 'default'),
      requireAuth: (req, _res, next) => {
        req.user = { id: 1, username: 'payables.user', role: 'accountant' };
        next();
      },
      requireAppAccess: () => (_req, _res, next) => next(),
      requireSubrole: () => (_req, _res, next) => next(),
      getLedgerId: (req) => {
        const raw = Number(req.query.ledgerId || req.headers['x-ledger-id'] || 1);
        if (raw === 999) {
          const err = new Error('Ledger access denied');
          err.status = 403;
          err.code = 'LEDGER_ACCESS_DENIED';
          throw err;
        }
        return raw;
      },
      resolveModuleGuid: () => PAYABLES_MODULE_GUID,
    });
    app.use('/payables', router);
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;

    const seedDb = openPayablesDatabase(path.join(dir, 'apps', 'payables', 'book-a.db'));
    const svc = createPayablesService(seedDb);
    const supplier = svc.createSupplier({ bookId: 'book-a', legalName: 'Route Supplier', supplierCode: 'SUPRT' });
    createApprovedInvoice(svc, {
      bookId: 'book-a', supplierId: supplier.id, invoiceNumber: 'RT-INV-1',
      invoiceDate: '2026-01-10', subtotalCents: 100000, ledgerId: 1,
    });

    const get = async (urlPath, headers = {}) => {
      const res = await fetch(`${base}${urlPath}`, { headers: { 'X-Requested-With': 'fetch', ...headers } });
      return { status: res.status, data: await res.json() };
    };

    const valid = await get(
      `/payables/api/v1/reconciliation/control-balances?asOf=2026-02-01&ledgerId=1&bookId=book-a&moduleGuid=${PAYABLES_MODULE_GUID}`,
      { 'X-Entity-Id': 'book-a' }
    );
    assert.equal(valid.status, 200, JSON.stringify(valid.data));
    assert.equal(valid.data.bookId, 'book-a');
    assert.equal(valid.data.entityId, 'book-a');
    assert.equal(valid.data.ledgerId, 1);
    assert.equal(valid.data.moduleKey, 'entry.books.ap');
    assert.equal(valid.data.moduleGuid, PAYABLES_MODULE_GUID);
    assert.equal(valid.data.status, 'AVAILABLE');
    assert.equal(valid.data.completeness.status, 'COMPLETE');
    assert.equal(valid.data.completeness.creditNotes, 'UNSUPPORTED');
    assert.equal(valid.data.balances[0].subledgerBalanceCents, 100000);
    assert.equal(valid.data.balances[0].pendingOutboxCount, 1);
    assert.equal(valid.data.balances[0].pendingOutboxNetCents, 100000);

    const missingLedger = await get(
      '/payables/api/v1/reconciliation/control-balances?asOf=2026-02-01&bookId=book-a',
      { 'X-Entity-Id': 'book-a' }
    );
    assert.equal(missingLedger.status, 400);
    assert.equal(missingLedger.data.code, 'PAYABLES_SCOPE_REQUIRED');

    const missingBook = await get('/payables/api/v1/reconciliation/control-balances?asOf=2026-02-01&ledgerId=1');
    assert.equal(missingBook.status, 400);
    assert.equal(missingBook.data.code, 'PAYABLES_SCOPE_REQUIRED');

    const wrongBook = await get(
      '/payables/api/v1/reconciliation/control-balances?asOf=2026-02-01&ledgerId=1&bookId=other-book'
    );
    assert.equal(wrongBook.status, 403);
    assert.equal(wrongBook.data.code, 'PAYABLES_BOOK_SCOPE_FORBIDDEN');

    const mismatchedScope = await get(
      '/payables/api/v1/reconciliation/control-balances?asOf=2026-02-01&ledgerId=1&bookId=book-a&entityId=other-book',
      { 'X-Entity-Id': 'book-a' }
    );
    assert.equal(mismatchedScope.status, 422);
    assert.equal(mismatchedScope.data.code, 'PAYABLES_SCOPE_MISMATCH');

    const deniedLedger = await get(
      '/payables/api/v1/reconciliation/control-balances?asOf=2026-02-01&ledgerId=999&bookId=book-a',
      { 'X-Entity-Id': 'book-a' }
    );
    assert.equal(deniedLedger.status, 403);

    const invalidDate = await get(
      '/payables/api/v1/reconciliation/control-balances?asOf=2026-02-31&ledgerId=1&bookId=book-a',
      { 'X-Entity-Id': 'book-a' }
    );
    assert.equal(invalidDate.status, 400);
    assert.equal(invalidDate.data.code, 'PAYABLES_INVALID_AS_OF_DATE');

    const invalidGuid = await get(
      '/payables/api/v1/reconciliation/control-balances?asOf=2026-02-01&ledgerId=1&bookId=book-a&moduleGuid=not-a-uuid',
      { 'X-Entity-Id': 'book-a' }
    );
    assert.equal(invalidGuid.status, 400);
    assert.equal(invalidGuid.data.code, 'PAYABLES_INVALID_MODULE_GUID');

    seedDb.close();
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    router?.closeAll?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function setupPayablesAndBooks() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-payables-1125-books-'));
  const booksDb = createDatabase(':memory:');
  const ledger = createLedger(booksDb);
  const ledgerId = ledger.listLedgers()[0].id;
  const apAccount = ledger.createAccount({ code: '2010', name: 'Accounts Payable', type: 'liability' }, ledgerId);
  const expenseAccount = ledger.createAccount({ code: '5100', name: 'Supplier Expense', type: 'expense' }, ledgerId);
  const cashAccount = ledger.listAccounts(ledgerId).find((a) => a.type === 'asset' && /cash|bank/i.test(a.name))
    || ledger.createAccount({ code: '1010', name: 'Operating Bank Account', type: 'asset' }, ledgerId);
  booksDb.prepare(
    "UPDATE accounts SET is_control_account = 1, owner_module_key = 'entry.books.ap', owner_module_guid = ? WHERE id = ?"
  ).run(PAYABLES_MODULE_GUID, apAccount.id);

  const expressApp = express();
  expressApp.use(express.json());
  const router = createPayablesApp({
    express,
    dataDir: dir,
    resolveSystemSlug: (req) => String(req.headers['x-entity-id'] || 'default'),
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'payables.receiver', role: 'accountant' };
      next();
    },
    requireAppAccess: () => (_req, _res, next) => next(),
    requireSubrole: () => (_req, _res, next) => next(),
    getLedgerId: (req) => Number(req.query.ledgerId || req.headers['x-ledger-id'] || 1),
    resolveModuleGuid: () => PAYABLES_MODULE_GUID,
  });
  expressApp.use('/payables', router);
  const server = expressApp.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const payablesBase = `http://127.0.0.1:${server.address().port}/payables`;

  const payablesDb = openPayablesDatabase(path.join(dir, 'apps', 'payables', 'book-a.db'));
  const svc = createPayablesService(payablesDb);
  const supplier = svc.createSupplier({ bookId: 'book-a', legalName: 'Bridge Supplier', supplierCode: 'SUPBR' });
  const captured = createApprovedInvoice(svc, {
    bookId: 'book-a', supplierId: supplier.id, invoiceNumber: 'BR-INV-1',
    invoiceDate: '2026-01-10', subtotalCents: 100000, ledgerId,
  });

  const asOfDate = '2026-02-01';
  const fetchPayables = (overrides = {}) => fetchSubledgerControlBalances({
    moduleKey: 'entry.books.ap',
    asOfDate,
    ledgerId,
    moduleGuid: PAYABLES_MODULE_GUID,
    req: { headers: { cookie: 'test-session', 'x-entity-id': 'book-a' } },
    env: { ENTRY_INTERNAL_SELF_BASE_URL: new URL(payablesBase).origin },
    ...overrides,
  });

  const bookInvoice = () => {
    markInvoicePosted(payablesDb, captured.invoice.id);
    ledger.createJournalEntry({
      entryDate: asOfDate,
      description: 'Supplier invoice posting',
      lines: [
        { accountId: expenseAccount.id, debitCents: 100000, creditCents: 0 },
        { accountId: apAccount.id, debitCents: 0, creditCents: 100000 },
      ],
    }, ledgerId, null, { channel: 'SUBLEDGER_API', moduleKey: 'entry.books.ap', moduleGuid: PAYABLES_MODULE_GUID });
  };

  const cleanup = async () => {
    await new Promise((resolve) => server.close(resolve));
    router.closeAll();
    payablesDb.close();
    booksDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return {
    booksDb, ledgerId, payablesDb, asOfDate, fetchPayables, bookInvoice, cleanup,
  };
}

test('#1125 AC-03.1: Books bridge sends scoped Payables query and reconciles matched scope with timing-difference support', async () => {
  const ctx = await setupPayablesAndBooks();
  try {
    const response = await ctx.fetchPayables();
    assert.equal(response.moduleKey, 'entry.books.ap');
    assert.equal(response.bookId, 'book-a');
    assert.equal(response.entityId, 'book-a');
    assert.equal(response.ledgerId, ctx.ledgerId);
    assert.equal(response.balances[0].subledgerBalanceCents, 100000);
    assert.equal(response.balances[0].pendingOutboxCount, 1);
    assert.equal(response.balances[0].pendingOutboxNetCents, 100000);
    assert.match(response._endpointUrl, /bookId=book-a/);
    assert.match(response._endpointUrl, /ledgerId=1/);

    const timing = await computeControlAccountTieOut(ctx.booksDb, {
      ledgerId: ctx.ledgerId,
      asOfDate: ctx.asOfDate,
      requestedEntityId: 'book-a',
      fetchSubledgerBalances: async () => ctx.fetchPayables(),
    });
    assert.equal(timing.items[0].status, 'TIMING_DIFFERENCE');
    assert.equal(timing.items[0].unexplainedVarianceCents, 0);

    ctx.bookInvoice();
    const balanced = await computeControlAccountTieOut(ctx.booksDb, {
      ledgerId: ctx.ledgerId,
      asOfDate: ctx.asOfDate,
      requestedEntityId: 'book-a',
      fetchSubledgerBalances: async () => ctx.fetchPayables(),
    });
    assert.equal(balanced.items[0].status, 'IN_BALANCE');
    assert.equal(balanced.items[0].unexplainedVarianceCents, 0);
  } finally {
    await ctx.cleanup();
  }
});

test('#1125 AC-03.2: Books rejects a Payables response with mismatched book, ledger, entity or module scope', async () => {
  const ctx = await setupPayablesAndBooks();
  try {
    const wrongBook = await computeControlAccountTieOut(ctx.booksDb, {
      ledgerId: ctx.ledgerId,
      asOfDate: ctx.asOfDate,
      requestedEntityId: 'book-a',
      fetchSubledgerBalances: async () => ctx.fetchPayables({
        req: { headers: { cookie: 'test-session', 'x-entity-id': 'book-b' } },
      }),
    });
    assert.equal(wrongBook.items[0].status, 'SCOPE_MISMATCH');
    assert.notEqual(wrongBook.summary.overallStatus, 'IN_BALANCE');

    const wrongModule = await computeControlAccountTieOut(ctx.booksDb, {
      ledgerId: ctx.ledgerId,
      asOfDate: ctx.asOfDate,
      requestedEntityId: 'book-a',
      fetchSubledgerBalances: async () => ctx.fetchPayables({
        moduleGuid: '99999999-9999-4999-8999-999999999999',
      }),
    });
    assert.equal(wrongModule.items[0].status, 'SCOPE_MISMATCH');

    const wrongLedger = await computeControlAccountTieOut(ctx.booksDb, {
      ledgerId: ctx.ledgerId,
      asOfDate: ctx.asOfDate,
      requestedEntityId: 'book-a',
      fetchSubledgerBalances: async () => {
        const response = await ctx.fetchPayables();
        return { ...response, ledgerId: Number(response.ledgerId) + 1 };
      },
    });
    assert.equal(wrongLedger.items[0].status, 'SCOPE_MISMATCH');
    assert.notEqual(wrongLedger.summary.overallStatus, 'IN_BALANCE');
  } finally {
    await ctx.cleanup();
  }
});

test('#1125 AC-03.3: Books rejects a stale Payables response', async () => {
  const ctx = await setupPayablesAndBooks();
  try {
    const stale = await computeControlAccountTieOut(ctx.booksDb, {
      ledgerId: ctx.ledgerId,
      asOfDate: ctx.asOfDate,
      requestedEntityId: 'book-a',
      fetchSubledgerBalances: async () => ctx.fetchPayables({ asOfDate: '2026-01-31' }),
    });
    assert.equal(stale.items[0].status, 'STALE_DATA');
    assert.notEqual(stale.summary.overallStatus, 'IN_BALANCE');
  } finally {
    await ctx.cleanup();
  }
});

test('#1125 AC-03.4: Books rejects an unavailable Payables module endpoint', async () => {
  const ctx = await setupPayablesAndBooks();
  try {
    const unavailable = await computeControlAccountTieOut(ctx.booksDb, {
      ledgerId: ctx.ledgerId,
      asOfDate: ctx.asOfDate,
      requestedEntityId: 'book-a',
      fetchSubledgerBalances: async () => {
        throw new Error('Payables endpoint unavailable');
      },
    });
    assert.equal(unavailable.items[0].status, 'SUBLEDGER_UNAVAILABLE');
    assert.notEqual(unavailable.summary.overallStatus, 'IN_BALANCE');
  } finally {
    await ctx.cleanup();
  }
});

test('#1125 AC-03.5: Books rejects a malformed Payables response payload', async () => {
  const ctx = await setupPayablesAndBooks();
  try {
    const malformed = await computeControlAccountTieOut(ctx.booksDb, {
      ledgerId: ctx.ledgerId,
      asOfDate: ctx.asOfDate,
      requestedEntityId: 'book-a',
      fetchSubledgerBalances: async () => ({
        moduleKey: 'entry.books.ap',
        ledgerId: ctx.ledgerId,
        asOfDate: ctx.asOfDate,
        entityId: 'book-a',
        balances: 'invalid',
      }),
    });
    assert.notEqual(malformed.items[0].status, 'IN_BALANCE');
    assert.notEqual(malformed.summary.overallStatus, 'IN_BALANCE');
  } finally {
    await ctx.cleanup();
  }
});
