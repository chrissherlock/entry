import test from 'node:test';
import assert from 'node:assert/strict';
import { openTreasuryDatabase } from '../../../../apps/treasury/db.js';
import { createTreasuryService, TreasuryError } from '../../../../apps/treasury/service.js';

test('Treasury prepares a Payables hand-off, applies maker-checker approval, and records manual execution without claiming settlement', () => {
  const db = openTreasuryDatabase(':memory:');
  const service = createTreasuryService(db);
  try {
    const account = service.createAccount({
      bookId: 'entity-a',
      name: 'Operating Bank',
      currency: 'AUD',
    });
    const handoff = service.acceptPayablesPaymentHandoff({
      idempotencyKey: 'ap_payment_handoff_44',
      entityId: 'entity-a',
      ledgerId: 7,
      paymentItemId: 44,
      paymentBatchId: 22,
      invoiceId: 19,
      sourceInvoiceEventId: 101,
      sourceInvoiceJournalEntryId: 202,
      amountCents: 125500,
      currency: 'AUD',
      preparedBy: 'ap.maker',
      approvedBy: 'ap.checker',
    });

    const prepared = service.preparePayablesPaymentFromHandoff({
      handoffId: handoff.handoffId,
      entityId: 'entity-a',
      ledgerId: 7,
      sourceAccountId: account.id,
      beneficiaryName: 'Example Supplier Pty Ltd',
      beneficiaryRef: 'SUPPLIER-BANK-REF',
      rail: 'NPP',
      requestedValueDate: '2026-12-22',
      initiatedBy: 'treasury.maker',
    });
    assert.equal(prepared.payment.status, 'PENDING_APPROVAL');
    assert.equal(prepared.payment.amountCents, 125500);
    assert.equal(prepared.payment.currency, 'AUD');
    assert.equal(prepared.payment.sourceAccountId, account.id);
    assert.equal(prepared.idempotentReplay, false);

    const replay = service.preparePayablesPaymentFromHandoff({
      handoffId: handoff.handoffId,
      entityId: 'entity-a',
      ledgerId: 7,
      sourceAccountId: account.id,
      beneficiaryName: 'Ignored on replay',
      initiatedBy: 'treasury.maker',
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.payment.id, prepared.payment.id);

    assert.throws(
      () => service.approvePayment({ paymentId: prepared.payment.id, approverId: 'treasury.maker', entityId: 'entity-a', ledgerId: 7 }),
      (error) => error instanceof TreasuryError && error.code === 'SOD_SELF_APPROVAL_FORBIDDEN'
    );
    const approved = service.approvePayment({
      paymentId: prepared.payment.id,
      approverId: 'treasury.checker',
      entityId: 'entity-a',
      ledgerId: 7,
    });
    assert.equal(approved.status, 'APPROVED');

    assert.throws(
      () => service.recordPayablesManualExecution({
        paymentId: prepared.payment.id,
        recordedBy: 'treasury.checker',
        externalReference: 'BANK-REF-1',
        executionDate: '2026-12-22',
        entityId: 'entity-a',
        ledgerId: 7,
      }),
      (error) => error instanceof TreasuryError && error.code === 'SOD_EXECUTION_APPROVER_FORBIDDEN'
    );
    const execution = service.recordPayablesManualExecution({
      paymentId: prepared.payment.id,
      recordedBy: 'treasury.maker',
      externalReference: 'BANK-REF-1',
      executionDate: '2026-12-22',
      entityId: 'entity-a',
      ledgerId: 7,
    });
    assert.equal(execution.status, 'RECORDED');
    assert.equal(execution.idempotentReplay, false);
    const executionReplay = service.recordPayablesManualExecution({
      paymentId: prepared.payment.id,
      recordedBy: 'treasury.maker',
      externalReference: 'BANK-REF-1',
      executionDate: '2026-12-22',
      entityId: 'entity-a',
      ledgerId: 7,
    });
    assert.equal(executionReplay.idempotentReplay, true);
    assert.equal(executionReplay.executionId, execution.executionId);

    const handoffList = service.listPayablesPaymentHandoffs({ entityId: 'entity-a', ledgerId: 7 });
    assert.equal(handoffList.length, 1);
    assert.equal(handoffList[0].status, 'ACCEPTED');
    assert.equal(handoffList[0].treasuryPaymentStatus, 'APPROVED');

    const persisted = db.prepare('SELECT status, evidence_type AS evidenceType, amount_cents AS amountCents FROM treasury_payables_executions').get();
    assert.equal(persisted.status, 'RECORDED');
    assert.equal(persisted.evidenceType, 'OPERATOR_DECLARATION');
    assert.equal(persisted.amountCents, 125500);
    assert.equal(db.prepare('SELECT status FROM treasury_payments WHERE id = ?').get(prepared.payment.id).status, 'APPROVED');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM treasury_transactions').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM treasury_events_outbox').get().count, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM treasury_payables_payment_events WHERE event_type = 'MANUAL_EXECUTION_RECORDED'").get().count, 1);

    assert.throws(
      () => db.prepare('DELETE FROM treasury_payables_executions WHERE handoff_id = ?').run(handoff.handoffId),
      /TREASURY_PAYABLES_EXECUTION_APPEND_ONLY/
    );
    assert.throws(
      () => service.recordPayablesManualExecution({
        paymentId: prepared.payment.id,
        recordedBy: 'treasury.maker',
        externalReference: 'DIFFERENT-REFERENCE',
        executionDate: '2026-12-22',
        entityId: 'entity-a',
        ledgerId: 7,
      }),
      (error) => error instanceof TreasuryError && error.code === 'PAYMENT_EXECUTION_IDENTITY_CONFLICT'
    );
  } finally {
    db.close();
  }
});
