import test from 'node:test';
import assert from 'node:assert/strict';
import { openPayablesDatabase } from '../../../../apps/payables/db.js';
import { createPayablesService, PayablesError } from '../../../../apps/payables/service.js';
import { openTreasuryDatabase } from '../../../../apps/treasury/db.js';
import { createTreasuryService, TreasuryError } from '../../../../apps/treasury/service.js';
import { verifyModuleDispatchHeader } from '../../../../packages/shared-config/trusted-url.js';
import { payablesPaymentHandoffSignatureKey } from '../../../../packages/shared-outbox/payables-handoff-contract.js';

test('Payables approved payment is handed to Treasury through a signed operational outbox adapter', async () => {
  const payablesDb = openPayablesDatabase(':memory:');
  const treasuryDb = openTreasuryDatabase(':memory:');
  const payables = createPayablesService(payablesDb);
  const treasury = createTreasuryService(treasuryDb);
  try {
    const supplier = payables.createSupplier({ bookId: 'entity-a', legalName: 'Handoff Test Supplier' });
    const po = payables.createPurchaseOrder({
      bookId: 'entity-a', supplierId: supplier.id, poNumber: 'PO-HANDOFF-1',
      subtotalCents: 10000, taxCents: 1000,
    });
    const invoiceResult = payables.captureAndMatchInvoice({
      bookId: 'entity-a', supplierId: supplier.id, purchaseOrderId: po.id,
      invoiceNumber: 'INV-HANDOFF-1', subtotalCents: 10000, taxCents: 1000,
      taxTreatment: 'TAX_EXCLUSIVE',
    });

    await payables.dispatchPayablesOutbox({
      erpBooksBaseUrl: 'https://books.example.test',
      erpTreasuryBaseUrl: 'https://treasury.example.test',
      fetchImpl: async (_url, options) => ({
        ok: true, status: 200,
        json: async () => ({ eventId: 12001, journalEntryId: 13001 }),
      }),
    });

    const batch = payables.createPaymentBatch({
      bookId: 'entity-a', batchNumber: 'PAY-HANDOFF-1', paymentDate: '2026-12-22',
      preparedBy: 'ap.preparer',
    });
    const item = payables.addPaymentItem({ batchId: batch.id, invoiceId: invoiceResult.invoice.id, createdBy: 'ap.preparer' });
    payables.submitPaymentBatchForApproval({ batchId: batch.id, actorId: 'ap.preparer' });
    const approved = payables.approvePaymentBatch({ batchId: batch.id, approverId: 'ap.approver' });
    assert.equal(approved.status, 'APPROVED');

    const pending = payablesDb.prepare(
      "SELECT id, event_type AS eventType, idempotency_key AS idempotencyKey, entity_id AS entityId, ledger_id AS ledgerId, payload_json AS payloadJson FROM payables_events_outbox WHERE event_type = 'PAYABLES_PAYMENT_HANDOFF_REQUESTED'"
    ).get();
    assert.ok(pending);
    assert.equal(pending.idempotencyKey, `ap_payment_handoff_${item.id}`);

    let treasuryCalls = 0;
    const dispatched = await payables.dispatchPayablesOutbox({
      erpBooksBaseUrl: 'https://books.example.test',
      erpTreasuryBaseUrl: 'https://treasury.example.test',
      fetchImpl: async (url, options) => {
        assert.match(url, /treasury\.example\.test\/api\/v1\/payables\/payment-handoffs$/);
        treasuryCalls += 1;
        const envelope = JSON.parse(options.body);
        const idempotencyKey = options.headers['Idempotency-Key'];
        assert.equal(envelope.idempotencyKey, idempotencyKey);
        assert.equal(options.headers['X-Entity-Id'], 'entity-a');
        assert.equal(options.headers['X-Ledger-Id'], '1');
        assert.equal(verifyModuleDispatchHeader(options.headers['X-Entry-Module-Auth'], {
          moduleKey: 'entry.books.ap', moduleGuid: '',
          idempotencyKey: payablesPaymentHandoffSignatureKey(envelope, { entityId: 'entity-a', ledgerId: 1 }),
        }), true);
        const result = treasury.acceptPayablesPaymentHandoff({
          ...envelope,
          entityId: options.headers['X-Entity-Id'],
          ledgerId: Number(options.headers['X-Ledger-Id']),
        });
        return {
          ok: true,
          status: result.replayed ? 200 : 201,
          json: async () => ({
            treasuryHandoffId: result.handoffId,
            idempotencyKey: result.idempotencyKey,
            status: result.status,
            replayed: result.replayed,
          }),
        };
      },
    });

    assert.equal(treasuryCalls, 1);
    assert.equal(dispatched.posted, 1);
    assert.equal(dispatched.results[0].eventType, 'PAYABLES_PAYMENT_HANDOFF_REQUESTED');
    const payablesBatch = payablesDb.prepare('SELECT status FROM payables_payment_batches WHERE id = ?').get(batch.id);
    const payablesItem = payablesDb.prepare('SELECT status FROM payables_payment_items WHERE id = ?').get(item.id);
    assert.equal(payablesBatch.status, 'HANDED_TO_TREASURY');
    assert.equal(payablesItem.status, 'HANDED_TO_TREASURY');

    const handoff = treasuryDb.prepare(`
      SELECT id, status, entity_id AS entityId, ledger_id AS ledgerId,
             payment_item_id AS paymentItemId, amount_cents AS amountCents,
             currency, source_invoice_event_id AS sourceInvoiceEventId
      FROM treasury_payables_handoffs
    `).get();
    assert.equal(handoff.status, 'RECEIVED');
    assert.equal(handoff.entityId, 'entity-a');
    assert.equal(handoff.ledgerId, 1);
    assert.equal(handoff.paymentItemId, item.id);
    assert.equal(handoff.amountCents, 11000);
    assert.equal(handoff.currency, 'AUD');
    assert.equal(handoff.sourceInvoiceEventId, 12001);
    assert.equal(treasuryDb.prepare('SELECT COUNT(*) AS count FROM treasury_payments').get().count, 0);
    assert.equal(treasuryDb.prepare('SELECT COUNT(*) AS count FROM treasury_payables_handoff_events').get().count, 1);

    const envelope = JSON.parse(pending.payloadJson);
    const replay = treasury.acceptPayablesPaymentHandoff({
      ...envelope,
      idempotencyKey: pending.idempotencyKey,
      entityId: pending.entityId,
      ledgerId: pending.ledgerId,
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.handoffId, handoff.id);
    assert.throws(
      () => treasury.acceptPayablesPaymentHandoff({
        ...envelope,
        idempotencyKey: pending.idempotencyKey,
        entityId: pending.entityId,
        ledgerId: pending.ledgerId,
        amountCents: 11001,
      }),
      (error) => error instanceof TreasuryError && error.code === 'PAYMENT_HANDOFF_IDENTITY_CONFLICT'
    );
    assert.throws(
      () => treasuryDb.prepare('DELETE FROM treasury_payables_handoffs WHERE id = ?').run(handoff.id),
      /TREASURY_PAYABLES_HANDOFF_APPEND_ONLY/
    );
    assert.throws(
      () => payablesDb.prepare('DELETE FROM payables_payment_handoff_receipts WHERE payment_item_id = ?').run(item.id),
      /PAYABLES_PAYMENT_HANDOFF_RECEIPT_APPEND_ONLY/
    );
  } finally {
    payablesDb.close();
    treasuryDb.close();
  }
});
