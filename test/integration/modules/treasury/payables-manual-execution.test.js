import test from 'node:test';
import assert from 'node:assert/strict';
import { openTreasuryDatabase } from '../../../../apps/treasury/db.js';
import { createTreasuryService, TreasuryError } from '../../../../apps/treasury/service.js';
import { dispatchTreasuryOutbox } from '../../../../apps/treasury/outbox-dispatcher.js';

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


test('Treasury marks an AP statement line settled only after Books acknowledges the settlement event', async () => {
  const db = openTreasuryDatabase(':memory:');
  const service = createTreasuryService(db);
  try {
    const account = service.createAccount({
      bookId: 'entity-a',
      name: 'Operating Bank',
      currency: 'AUD',
      glAccountId: 1200,
    });
    const handoff = service.acceptPayablesPaymentHandoff({
      idempotencyKey: 'ap_payment_handoff_settlement_44',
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
    service.approvePayment({
      paymentId: prepared.payment.id,
      approverId: 'treasury.checker',
      entityId: 'entity-a',
      ledgerId: 7,
    });
    const execution = service.recordPayablesManualExecution({
      paymentId: prepared.payment.id,
      recordedBy: 'treasury.maker',
      externalReference: 'BANK-REF-1',
      executionDate: '2026-12-22',
      entityId: 'entity-a',
      ledgerId: 7,
    });
    assert.equal(execution.status, 'RECORDED');

    const transaction = service.recordTransaction({
      accountId: account.id,
      txnType: 'TRANSFER_OUT',
      amountCents: -125500,
      postedDate: '2026-12-22',
      valueDate: '2026-12-22',
      clearingStatus: 'PENDING',
      externalRef: 'BANK-REF-1',
      counterpartyName: 'Example Supplier Pty Ltd',
      description: 'Supplier payment recorded from bank statement',
    });
    const csvText = [
      'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description',
      'BANK-REF-1,2026-12-22,2026-12-22,-125500,AUD,TRANSFER_OUT,"Example Supplier Pty Ltd","Supplier payment"',
    ].join('\\n');
    const imported = service.importStatementCsv({
      accountId: account.id,
      fileName: 'ap-settlement.csv',
      csvText,
      importedBy: 'treasury.importer',
    });
    const statementLine = service.listStatementLines({ importId: imported.importId })[0];
    assert.equal(statementLine.transactionId, transaction.transactionId);
    assert.equal(statementLine.status, 'MATCHED');

    const candidates = service.listPayablesSettlementStatementLines({
      handoffId: handoff.handoffId,
      entityId: 'entity-a',
      ledgerId: 7,
    });
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].statementLineId, statementLine.statementLineId);

    const proposed = service.proposePayablesStatementMatch({
      handoffId: handoff.handoffId,
      statementLineId: statementLine.statementLineId,
      entityId: 'entity-a',
      ledgerId: 7,
      matchedBy: 'treasury.matcher',
    });
    assert.equal(proposed.status, 'PENDING_APPROVAL');
    assert.throws(
      () => service.approvePayablesStatementMatch({
        matchId: proposed.matchId,
        approvedBy: 'treasury.matcher',
        entityId: 'entity-a',
        ledgerId: 7,
      }),
      (error) => error instanceof TreasuryError && error.code === 'SOD_SELF_APPROVAL_FORBIDDEN'
    );
    const approved = service.approvePayablesStatementMatch({
      matchId: proposed.matchId,
      approvedBy: 'treasury.approver',
      entityId: 'entity-a',
      ledgerId: 7,
    });
    assert.equal(approved.status, 'APPROVED');
    const pendingLine = service.listStatementLines({ importId: imported.importId })[0];
    assert.equal(pendingLine.status, 'SETTLEMENT_PENDING');
    assert.ok(approved.outboxEvent.outboxEventId > 0);

    const beforeDispatch = db.prepare(
      'SELECT status, journal_entry_id AS journalEntryId FROM treasury_statement_lines WHERE id = ?'
    ).get(statementLine.statementLineId);
    assert.equal(beforeDispatch.status, 'SETTLEMENT_PENDING');
    assert.equal(beforeDispatch.journalEntryId, null);

    const dispatched = await dispatchTreasuryOutbox(db, {
      erpBooksBaseUrl: 'http://books.local',
      fetchImpl: async (_url, options) => {
        const envelope = JSON.parse(options.body);
        assert.equal(envelope.eventType, 'TREASURY_AP_PAYMENT_SETTLED');
        assert.equal(envelope.payload.payablesPaymentItemId, 44);
        assert.equal(envelope.payload.treasuryTransactionId, transaction.transactionId);
        return {
          ok: true,
          status: 201,
          json: async () => ({ eventId: 9901, journalEntryId: 9902 }),
        };
      },
    });
    assert.equal(dispatched.postedCount, 1);
    const settledLine = db.prepare(
      'SELECT status, journal_entry_id AS journalEntryId FROM treasury_statement_lines WHERE id = ?'
    ).get(statementLine.statementLineId);
    assert.equal(settledLine.status, 'SETTLED');
    assert.equal(settledLine.journalEntryId, 9902);
    const outbox = db.prepare(
      'SELECT status, journal_entry_id AS journalEntryId FROM treasury_events_outbox WHERE id = ?'
    ).get(approved.outboxEvent.outboxEventId);
    assert.equal(outbox.status, 'posted');
    assert.equal(outbox.journalEntryId, 9902);
  } finally {
    db.close();
  }
});
