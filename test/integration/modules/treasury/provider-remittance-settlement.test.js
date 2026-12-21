import test from 'node:test';
import assert from 'node:assert/strict';
import { openTreasuryDatabase } from '../../../../apps/treasury/db.js';
import { createTreasuryService, TreasuryError } from '../../../../apps/treasury/service.js';

function statementCsv(ref, amountCents, valueDate = '2026-12-22') {
  return [
    'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description',
    `${ref},${valueDate},${valueDate},${amountCents},AUD,PAYMENT,"Fleet Financier","Provider remittance"`,
  ].join('\n');
}

function setupPayment(service, amountCents = 12000) {
  const account = service.createAccount({ bookId: 'novated-alpha', name: 'Treasury Operating', currency: 'AUD' });
  const payment = service.initiatePayment({
    bookId: 'novated-alpha',
    sourceAccountId: account.id,
    beneficiaryName: 'Fleet Financier',
    beneficiaryRef: 'financier-01',
    amountCents,
    currency: 'AUD',
    requestedValueDate: '2026-12-22',
    initiatedBy: 'maker',
  });
  service.approvePayment({ paymentId: payment.id, approverId: 'checker' });
  const allocation = service.allocatePayment({
    paymentId: payment.id,
    agreementId: 'agreement-01',
    profileId: 17,
    deedId: 27,
    component: 'FINANCIER_REPAYMENT',
    amountCents,
    currency: 'AUD',
    providerReference: 'financier-01',
    invoiceReference: 'INV-2026-1222',
    entityId: 'entity-a',
    ledgerId: 7,
    createdBy: 'maker',
  });
  return { account, payment, allocation };
}

function importPayment(service, db, accountId, ref, amountCents) {
  const tx = service.recordTransaction({
    accountId,
    txnType: 'PAYMENT',
    amountCents,
    postedDate: '2026-12-22',
    valueDate: '2026-12-22',
    clearingStatus: 'PENDING',
    externalRef: ref,
    counterpartyName: 'Fleet Financier',
    description: 'Provider payment',
  });
  db.prepare(`INSERT INTO treasury_events_outbox
    (idempotency_key, event_type, aggregate_id, entity_id, ledger_id, effective_date, external_ref, description, payload_json, status, ledger_event_id, journal_entry_id, posted_at)
    VALUES (?, 'TREASURY_TRANSFER_SETTLED', ?, 'entity-a', 7, '2026-12-22', ?, 'Posted provider payment', '{}', 'posted', ?, ?, '2026-12-22T00:00:00.000Z')
  `).run('treasury-transfer-settled:' + tx.transactionId, tx.transactionId, ref, 9000 + tx.transactionId, 9100 + tx.transactionId);
  db.prepare("UPDATE treasury_transactions SET reconciliation_status = 'POSTED', journal_entry_id = ? WHERE id = ?").run(9100 + tx.transactionId, tx.transactionId);
  const imported = service.importStatementCsv({
    accountId,
    fileName: `${ref}.csv`,
    importedBy: 'treasury.operator',
    csvText: statementCsv(ref, amountCents),
  });
  const line = service.listStatementLines({ importId: imported.importId })[0];
  assert.equal(line.transactionId, tx.transactionId);
  assert.equal(line.status, 'MATCHED');
  return line;
}

test('Treasury provider remittance requires release and matched cleared bank evidence', () => {
  const db = openTreasuryDatabase(':memory:');
  try {
    const service = createTreasuryService(db);
    const { account, payment, allocation } = setupPayment(service);
    assert.equal(payment.status, 'PENDING_APPROVAL');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_provider_remittance_outbox').get().n, 0);
    assert.throws(
      () => service.settleProviderRemittance({
        allocationId: allocation.id, statementLineId: 1, amountCents: 12000,
        entityId: 'entity-a', ledgerId: 7, settledBy: 'treasury.operator',
      }),
      (err) => err instanceof TreasuryError && err.code === 'PAYMENT_NOT_RELEASED'
    );

    assert.throws(
      () => service.releasePayment({ paymentId: payment.id, releasedBy: 'maker' }),
      (err) => err instanceof TreasuryError && err.code === 'SOD_PAYMENT_RELEASE_FORBIDDEN'
    );
    service.releasePayment({ paymentId: payment.id, releasedBy: 'releaser' });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_payment_release_events WHERE payment_id = ?').get(payment.id).n, 1);
    const line = importPayment(service, db, account.id, 'bank-payment-01', -12000);
    const settled = service.settleProviderRemittance({
      allocationId: allocation.id, statementLineId: line.statementLineId, amountCents: 12000,
      entityId: 'entity-a', ledgerId: 7, settledBy: 'treasury.operator',
    });
    assert.equal(settled.status, 'pending');
    assert.equal(settled.eventType, 'PROVIDER_REMITTANCE_ACKNOWLEDGED');
    assert.equal(settled.remittedAmountCents, 12000);
    assert.equal(settled.outstandingAllocationCents, 0);
    assert.equal(settled.bankLineOutstandingCents, 0);
    assert.equal(db.prepare('SELECT status FROM treasury_statement_lines WHERE id = ?').get(line.statementLineId).status, 'SETTLED');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_provider_remittance_outbox').get().n, 1);
    assert.equal(db.prepare('SELECT status FROM treasury_provider_remittance_outbox').get().status, 'pending');
    assert.throws(() => db.prepare('UPDATE treasury_provider_remittance_outbox SET payload_json = ? WHERE id = ?').run('{}', settled.outboxId), /provider remittance outbox event identity is immutable/);
    const eventEnvelope = JSON.parse(db.prepare('SELECT payload_json AS payloadJson FROM treasury_provider_remittance_outbox').get().payloadJson);
    assert.equal(eventEnvelope.eventType, 'PROVIDER_REMITTANCE_ACKNOWLEDGED');
    assert.equal(eventEnvelope.producerModule, 'entry.treasury');
    assert.equal(eventEnvelope.payload.allocationId, allocation.id);
    assert.equal(eventEnvelope.payload.evidence.paymentBankLinkId, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_payment_bank_links').get().n, 1);
    assert.equal(eventEnvelope.payload.booksLedgerEventId, 9001);
    assert.equal(eventEnvelope.payload.journalEntryId, 9101);
    assert.equal(eventEnvelope.payload.profileId, 17);
    assert.equal(eventEnvelope.payload.deedId, 27);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_events_outbox').get().n, 1);
    assert.equal(service.listProviderRemittances({ agreementId: 'agreement-01', ledgerId: 7 }).length, 1);
    assert.equal(db.prepare('SELECT status FROM treasury_payments WHERE id = ?').get(payment.id).status, 'SETTLED');
    const replay = service.settleProviderRemittance({
      allocationId: allocation.id, statementLineId: line.statementLineId, amountCents: 12000,
      entityId: 'entity-a', ledgerId: 7, settledBy: 'treasury.operator',
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.outboxId, settled.outboxId);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_provider_remittance_outbox').get().n, 1);
  } finally {
    db.close();
  }
});

test('Treasury provider remittance preserves partial settlements and exact residual', () => {
  const db = openTreasuryDatabase(':memory:');
  try {
    const service = createTreasuryService(db);
    const { account, payment, allocation } = setupPayment(service);
    service.releasePayment({ paymentId: payment.id, releasedBy: 'releaser' });
    const firstLine = importPayment(service, db, account.id, 'bank-part-01', -7000);
    const first = service.settleProviderRemittance({
      allocationId: allocation.id, statementLineId: firstLine.statementLineId, amountCents: 7000,
      entityId: 'entity-a', ledgerId: 7, settledBy: 'treasury.operator',
    });
    assert.equal(first.outstandingAllocationCents, 5000);
    assert.equal(first.bankLineOutstandingCents, 0);
    assert.equal(db.prepare('SELECT status FROM treasury_statement_lines WHERE id = ?').get(firstLine.statementLineId).status, 'SETTLED');
    const secondLine = importPayment(service, db, account.id, 'bank-part-02', -5000);
    const second = service.settleProviderRemittance({
      allocationId: allocation.id, statementLineId: secondLine.statementLineId, amountCents: 5000,
      entityId: 'entity-a', ledgerId: 7, settledBy: 'treasury.operator',
    });
    assert.equal(second.outstandingAllocationCents, 0);
    assert.equal(db.prepare('SELECT status FROM treasury_payments WHERE id = ?').get(payment.id).status, 'SETTLED');
    const history = service.listProviderRemittances({ agreementId: 'agreement-01', ledgerId: 7 });
    assert.equal(history.length, 2);
    assert.equal(history.reduce((sum, row) => sum + row.remittedAmountCents, 0), 12000);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_provider_remittance_outbox').get().n, 2);
  } finally {
    db.close();
  }
});

test('Treasury rejects bank evidence with currency or amount mismatch and prevents over-allocation', () => {
  const db = openTreasuryDatabase(':memory:');
  try {
    const service = createTreasuryService(db);
    const { account, payment, allocation } = setupPayment(service);
    assert.throws(
      () => service.allocatePayment({
        paymentId: payment.id, agreementId: 'agreement-02', profileId: 17, deedId: 28,
        component: 'FINANCIER_REPAYMENT', amountCents: 1, currency: 'AUD',
        providerReference: 'financier-01', invoiceReference: 'INV-EXTRA', entityId: 'entity-a', ledgerId: 7, createdBy: 'maker',
      }),
      (err) => err instanceof TreasuryError && err.code === 'PAYMENT_OVER_ALLOCATED'
    );
    service.releasePayment({ paymentId: payment.id, releasedBy: 'releaser' });
    const line = importPayment(service, db, account.id, 'bank-payment-short', -11000);
    assert.throws(
      () => service.settleProviderRemittance({
        allocationId: allocation.id, statementLineId: line.statementLineId, amountCents: 12000,
        entityId: 'entity-a', ledgerId: 7, settledBy: 'treasury.operator',
      }),
      (err) => err instanceof TreasuryError && err.code === 'REMITTANCE_BANK_LINE_OVER_ALLOCATED'
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_provider_remittance_settlements').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_payment_bank_links').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_provider_remittance_outbox').get().n, 0);
  } finally {
    db.close();
  }
});
