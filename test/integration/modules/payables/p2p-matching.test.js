import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensurePayablesSchema, openPayablesDatabase } from '../../../../apps/payables/db.js';
import { createPayablesService, PayablesError } from '../../../../apps/payables/service.js';

test('Layer 3 Slice 1: 3-way PO+Receipt matching, duplicate invoice blocking, and SoD payment batch approvals', async () => {
  const db = openPayablesDatabase(':memory:');
  const svc = createPayablesService(db);
  try {
    const sup = svc.createSupplier({ bookId: 'b1', legalName: 'The Pacific Packaging Pty Ltd', discountBps: 200, discountDays: 10, netDays: 30 });
    // Tax amounts must never be silently classified from their numeric value.
    assert.throws(
      () => svc.captureAndMatchInvoice({
        bookId: 'b1', supplierId: sup.id, invoiceNumber: 'INV-TAX-TREATMENT-MISSING',
        subtotalCents: 10000, taxCents: 1000, emitOutboxOnMatch: false,
      }),
      (err) => err instanceof PayablesError && err.code === 'INVOICE_TAX_TREATMENT_MISMATCH'
    );

    // Duplicate normalized supplier name blocked
    assert.throws(
      () => svc.createSupplier({ bookId: 'b1', legalName: 'Pacific Packaging Limited' }),
      (err) => err instanceof PayablesError && err.code === 'DUPLICATE_SUPPLIER'
    );

    // The database, not only the service pre-check, must reject a duplicate
    // normalized identity so concurrent writers cannot create duplicate vendors.
    assert.throws(
      () => db.prepare(`
        INSERT INTO payables_suppliers (
          book_id, supplier_code, legal_name, normalized_name
        ) VALUES ('b1', 'SUP-DUP-DB', 'Pacific Packaging Limited', 'PACIFIC PACKAGING')
      `).run(),
      /DUPLICATE_SUPPLIER_NORMALIZED_NAME/
    );
    const secondSupplier = svc.createSupplier({ bookId: 'b1', legalName: 'Second Independent Supplier' });
    assert.throws(
      () => db.prepare('UPDATE payables_suppliers SET normalized_name = ? WHERE id = ?')
        .run('PACIFIC PACKAGING', secondSupplier.id),
      /DUPLICATE_SUPPLIER_NORMALIZED_NAME/
    );

    const po = svc.createPurchaseOrder({ bookId: 'b1', supplierId: sup.id, poNumber: 'PO-100', subtotalCents: 100000, taxCents: 10000 });
    svc.recordReceipt({ bookId: 'b1', purchaseOrderId: po.id, supplierId: sup.id, receivedCents: 110000, inspectionStatus: 'PASSED' });

    // Exact 3-way match -> MATCHED + outbox event queued
    const matched = svc.captureAndMatchInvoice({
      bookId: 'b1',
      supplierId: sup.id,
      purchaseOrderId: po.id,
      invoiceNumber: 'INV-00077',
      subtotalCents: 100000,
      taxCents: 10000,
      taxTreatment: 'TAX_EXCLUSIVE',
      requireThreeWayMatch: true,
    });
    assert.equal(matched.invoice.matchStatus, 'MATCHED');
    assert.ok(matched.outboxEvent);

    // Normalized duplicate invoice ('0077' == 'INV-00077') blocked!
    assert.throws(
      () =>
        svc.captureAndMatchInvoice({
          bookId: 'b1',
          supplierId: sup.id,
          invoiceNumber: '0077',
          subtotalCents: 100000,
          taxCents: 10000,
          taxTreatment: 'TAX_EXCLUSIVE',
        }),
      (err) => err instanceof PayablesError && err.code === 'DUPLICATE_INVOICE'
    );

    // Out-of-tolerance invoice -> EXCEPTION_HOLD
    const held = svc.captureAndMatchInvoice({
      bookId: 'b1',
      supplierId: sup.id,
      purchaseOrderId: po.id,
      invoiceNumber: 'INV-00078',
      subtotalCents: 120000,
      taxCents: 12000,
      taxTreatment: 'TAX_EXCLUSIVE',
      toleranceCents: 100,
      requireThreeWayMatch: true,
    });
    assert.equal(held.invoice.matchStatus, 'EXCEPTION_HOLD');

    // A batch cannot be approved from a caller-supplied total; it must contain a posted invoice item.
    assert.throws(
      () => svc.createPaymentBatch({ bookId: 'b1', totalCents: 110000, preparedBy: 'ap.jane' }),
      (err) => err instanceof PayablesError && err.code === 'BATCH_TOTAL_DERIVED'
    );
    const draftWithoutItems = svc.createPaymentBatch({ bookId: 'b1', preparedBy: 'ap.jane' });
    assert.throws(
      () => svc.submitPaymentBatchForApproval({ batchId: draftWithoutItems.id, actorId: 'ap.jane' }),
      (err) => err instanceof PayablesError && err.code === 'BATCH_ITEM_REQUIRED'
    );
    assert.throws(
      () => svc.addPaymentItem({ batchId: draftWithoutItems.id, invoiceId: matched.invoice.id, createdBy: 'ap.jane' }),
      (err) => err instanceof PayablesError && err.code === 'INVOICE_NOT_PAYABLE'
    );

    const dispatched = await svc.dispatchPayablesOutbox({
      erpBooksBaseUrl: 'https://books.example.test',
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ eventId: 80001, journalEntryId: 90001 }) }),
    });
    assert.equal(dispatched.posted, 1);

    const foreignLedgerBatch = svc.createPaymentBatch({ bookId: 'b1', ledgerId: 2, preparedBy: 'ap.foreign' });
    assert.throws(
      () => svc.addPaymentItem({ batchId: foreignLedgerBatch.id, invoiceId: matched.invoice.id, ledgerId: 1, createdBy: 'ap.foreign' }),
      (err) => err instanceof PayablesError && err.code === 'PAYMENT_BATCH_LEDGER_SCOPE_MISMATCH'
    );
    const batch = svc.createPaymentBatch({ bookId: 'b1', preparedBy: 'ap.jane' });
    const item = svc.addPaymentItem({ batchId: batch.id, invoiceId: matched.invoice.id, createdBy: 'ap.jane' });
    assert.equal(item.amountCents, 110000);
    assert.equal(item.currency, 'AUD');
    assert.equal(svc.addPaymentItem({ batchId: batch.id, invoiceId: matched.invoice.id, createdBy: 'ap.jane' }).id, item.id);
    const batchWithItem = db.prepare('SELECT total_cents AS totalCents FROM payables_payment_batches WHERE id = ?').get(batch.id);
    assert.equal(batchWithItem.totalCents, 110000);
    assert.throws(
      () => db.prepare('UPDATE payables_payment_items SET amount_cents = 1 WHERE id = ?').run(item.id),
      /PAYABLES_PAYMENT_ITEM_IMMUTABLE/
    );
    assert.throws(
      () => db.prepare('UPDATE payables_payment_batches SET total_cents = 1 WHERE id = ?').run(batch.id),
      /PAYABLES_PAYMENT_BATCH_TOTAL_DERIVED/
    );
    assert.throws(
      () => db.prepare('DELETE FROM payables_payment_batch_events WHERE batch_id = ?').run(batch.id),
      /PAYABLES_PAYMENT_BATCH_EVENT_APPEND_ONLY/
    );

    const submitted = svc.submitPaymentBatchForApproval({ batchId: batch.id, actorId: 'ap.jane' });
    assert.equal(submitted.status, 'PENDING_APPROVAL');
    assert.throws(
      () => svc.approvePaymentBatch({ batchId: batch.id, approverId: 'ap.jane' }),
      (err) => err instanceof PayablesError && err.code === 'SOD_SELF_APPROVAL_FORBIDDEN'
    );
    const approved = svc.approvePaymentBatch({ batchId: batch.id, approverId: 'controller.sam' });
    assert.equal(approved.status, 'APPROVED');

    const blockedBatch = svc.createPaymentBatch({ bookId: 'b1', preparedBy: 'ap.other' });
    assert.throws(
      () => svc.addPaymentItem({ batchId: blockedBatch.id, invoiceId: matched.invoice.id, createdBy: 'ap.other' }),
      (err) => err instanceof PayablesError && err.code === 'INVOICE_NO_OUTSTANDING_BALANCE'
    );
    const voided = svc.voidPaymentBatch({ batchId: batch.id, actorId: 'controller.sam', reason: 'Payment instruction cancelled before Treasury hand-off.' });
    assert.equal(voided.status, 'VOIDED');
    assert.equal(voided.totalCents, 0);
    assert.equal(svc.listPaymentBatchItems(batch.id)[0].status, 'VOIDED');
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM payables_payment_batch_events WHERE batch_id = ? AND event_type = 'ITEM_VOIDED'").get(batch.id).count, 1);
    const replacement = svc.createPaymentBatch({ bookId: 'b1', preparedBy: 'ap.other' });
    const replacementItem = svc.addPaymentItem({ batchId: replacement.id, invoiceId: matched.invoice.id, createdBy: 'ap.other' });
    assert.equal(replacementItem.amountCents, 110000);
  } finally {
    db.close();
  }
});


test('Payables persists both Books acknowledgement identities on invoice posting', async () => {
  const db = openPayablesDatabase(':memory:');
  const svc = createPayablesService(db);
  try {
    const supplier = svc.createSupplier({ bookId: 'b1', legalName: 'Acknowledgement Test Supplier' });
    const po = svc.createPurchaseOrder({
      bookId: 'b1',
      supplierId: supplier.id,
      poNumber: 'PO-ACK-1',
      subtotalCents: 25000,
      taxCents: 2500,
    });
    const captured = svc.captureAndMatchInvoice({
      bookId: 'b1',
      supplierId: supplier.id,
      purchaseOrderId: po.id,
      invoiceNumber: 'INV-ACK-1',
      subtotalCents: 25000,
      taxCents: 2500,
      taxTreatment: 'TAX_EXCLUSIVE',
    });

    let dispatchedPayload = null;
    const results = await svc.dispatchPayablesOutbox({
      erpBooksBaseUrl: 'https://books.example.test',
      moduleGuid: 'payables-test-module',
      fetchImpl: async (_url, options) => {
        dispatchedPayload = JSON.parse(options.body).payload;
        return {
        ok: true,
        status: 200,
        json: async () => ({ eventId: 81001, journalEntryId: 91001 }),
        };
      },
    });

    assert.equal(results.posted, 1);
    assert.equal(results.results[0].status, 'posted');
    assert.deepEqual(dispatchedPayload, { invoiceId: captured.invoice.id, supplierId: supplier.id, subtotalCents: 25000, taxCents: 2500, taxTreatment: 'TAX_EXCLUSIVE', amountCents: 27500 });
    const invoice = db.prepare(
      'SELECT posting_status, books_event_id, journal_entry_id FROM payables_invoices WHERE id = ?'
    ).get(captured.invoice.id);
    assert.equal(invoice.posting_status, 'POSTED');
    assert.equal(invoice.books_event_id, 81001);
    assert.equal(invoice.journal_entry_id, 91001);

    const outbox = db.prepare(
      'SELECT status, ledger_event_id, journal_entry_id FROM payables_events_outbox WHERE id = ?'
    ).get(captured.outboxEvent.outboxEventId);
    assert.equal(outbox.status, 'posted');
    assert.equal(outbox.ledger_event_id, 81001);
    assert.equal(outbox.journal_entry_id, 91001);
  } finally {
    db.close();
  }
});

test('Payables schema upgrade adds Books provenance columns without rewriting existing rows', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE payables_invoices (
        id INTEGER PRIMARY KEY,
        journal_entry_id INTEGER
      );
      CREATE TABLE payables_events_outbox (
        id INTEGER PRIMARY KEY,
        journal_entry_id INTEGER
      );
      CREATE TABLE payables_payment_batches (
        id INTEGER PRIMARY KEY,
        book_id TEXT NOT NULL DEFAULT 'default',
        batch_number TEXT NOT NULL,
        payment_date TEXT NOT NULL,
        payment_rail TEXT NOT NULL DEFAULT 'ACH_EFT',
        is_off_cycle_rush INTEGER NOT NULL DEFAULT 0,
        rush_reason TEXT NOT NULL DEFAULT '',
        total_cents INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
        prepared_by TEXT NOT NULL,
        approved_by TEXT,
        created_at TEXT NOT NULL DEFAULT ''
      );
      INSERT INTO payables_payment_batches (id, book_id, batch_number, payment_date, total_cents, status, prepared_by)
      VALUES (1, 'b1', 'LEGACY-BATCH', '2026-12-20', 500, 'PENDING_APPROVAL', 'legacy.ap');
      INSERT INTO payables_invoices (id, journal_entry_id) VALUES (1, 77);
      INSERT INTO payables_events_outbox (id, journal_entry_id) VALUES (1, 77);
    `);

    ensurePayablesSchema(db);

    const invoiceColumns = new Set(db.prepare('PRAGMA table_info(payables_invoices)').all().map((column) => column.name));
    const outboxColumns = new Set(db.prepare('PRAGMA table_info(payables_events_outbox)').all().map((column) => column.name));
    assert.ok(invoiceColumns.has('books_event_id'));
    assert.ok(invoiceColumns.has('tax_treatment'));
    assert.ok(invoiceColumns.has('ledger_id'));
    assert.ok(outboxColumns.has('ledger_event_id'));
    const batchColumns = new Set(db.prepare('PRAGMA table_info(payables_payment_batches)').all().map((column) => column.name));
    assert.ok(batchColumns.has('ledger_id'));
    assert.ok(batchColumns.has('currency'));
    const legacyBatch = db.prepare('SELECT id, total_cents AS totalCents, ledger_id AS ledgerId, currency FROM payables_payment_batches WHERE id = 1').get();
    assert.equal(legacyBatch.totalCents, 500);
    assert.equal(legacyBatch.ledgerId, 1);
    assert.equal(legacyBatch.currency, null);
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'payables_payment_items'").get());
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'payables_payment_batch_events'").get());
    const invoice = db.prepare('SELECT id, journal_entry_id, books_event_id FROM payables_invoices').get();
    assert.equal(invoice.id, 1);
    assert.equal(invoice.journal_entry_id, 77);
    assert.equal(invoice.books_event_id, null);

    const outbox = db.prepare('SELECT id, journal_entry_id, ledger_event_id FROM payables_events_outbox').get();
    assert.equal(outbox.id, 1);
    assert.equal(outbox.journal_entry_id, 77);
    assert.equal(outbox.ledger_event_id, null);
    const legacyService = createPayablesService(db);
    const legacyVoided = legacyService.voidPaymentBatch({
      batchId: 1,
      actorId: 'ap.operator',
      reason: 'Legacy header-only batch cannot be safely reconstructed.',
    });
    assert.equal(legacyVoided.status, 'VOIDED');
    assert.equal(legacyVoided.totalCents, 0);
  } finally {
    db.close();
  }
});
