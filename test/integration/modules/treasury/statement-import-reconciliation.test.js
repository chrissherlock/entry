import test from 'node:test';
import assert from 'node:assert/strict';
import { openTreasuryDatabase } from '../../../../apps/treasury/db.js';
import { createTreasuryService, TreasuryError } from '../../../../apps/treasury/service.js';
import { parseTreasuryStatementCsv, TreasuryStatementCsvError } from '../../../../apps/treasury/statement-csv.js';
import { createTreasuryRemittancePersistenceAdapter } from '../../../../apps/treasury/remittance-outbox-dispatcher.js';
import { dispatchTreasuryOutbox } from '../../../../apps/treasury/outbox-dispatcher.js';

function csv(rows) {
  return [
    'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description',
    ...rows,
  ].join('\n');
}


test('Treasury statement import retains unmatched evidence without changing balances', () => {
  let db = null;
  try {
    db = openTreasuryDatabase(':memory:');
    const service = createTreasuryService(db);
    const account = service.createAccount({ bookId: 'book_csv', name: 'Operating Bank', currency: 'AUD' });
    const csvTextForAssertion = csv([
        'bank-001,2026-12-01,2026-12-01,12500,AUD,RECEIPT,"ACME Pty Ltd","Customer receipt"',
        'bank-002,2026-12-02,2026-12-02,-1500,AUD,FEE,"Bank","Monthly fee"',
      ]);
    const imported = service.importStatementCsv({
      accountId: account.id,
      fileName: 'december.csv',
      importedBy: 'treasury.operator',
      csvText: csvTextForAssertion,
    });
    assert.equal(imported.rowCount, 2);
    assert.equal(imported.matchedTransactionIds.length, 0);
    assert.equal(imported.unmatchedStatementLineIds.length, 2);
    assert.equal(db.prepare('SELECT file_content AS fileContent FROM treasury_statement_imports WHERE id = ?').get(imported.importId).fileContent, csvTextForAssertion);
    assert.equal(service.listStatementImports({ accountId: account.id }).length, 1);
    const lines = service.listStatementLines({ importId: imported.importId, accountId: account.id });
    assert.equal(lines.length, 2);
    assert.equal(lines[0].status, 'UNMATCHED');
    assert.equal(lines[0].transactionId, null);
    assert.equal(service.getAccount(account.id).ledgerBalanceCents, 0);
    service.createTransactionFromStatementLine({ statementLineId: lines[0].statementLineId, createdBy: 'user:operator' });
    service.createTransactionFromStatementLine({ statementLineId: lines[1].statementLineId, createdBy: 'user:operator' });
    const resolvedLines = service.listStatementLines({ importId: imported.importId, accountId: account.id });
    assert.ok(resolvedLines.every((line) => line.status === 'MATCHED' && line.transactionId > 0));
    assert.ok(resolvedLines.every((line) => line.matchedBy === 'user:operator' && line.matchedAt));
    for (const line of resolvedLines) {
      const decisions = db.prepare(
        'SELECT decision, transaction_id AS transactionId, match_method AS matchMethod FROM treasury_statement_matches WHERE statement_line_id = ? ORDER BY id'
      ).all(line.statementLineId);
      assert.equal(decisions.length, 1);
      assert.equal(decisions[0].decision, 'MATCH');
      assert.equal(decisions[0].transactionId, line.transactionId);
      assert.equal(decisions[0].matchMethod, 'CREATE_FROM_LINE');
      assert.equal(line.reconciliationItemStatus, 'MATCHED');
      assert.ok(line.latestMatchDecisionId > 0);
    }
    const updated = service.getAccount(account.id);
    assert.equal(updated.ledgerBalanceCents, 11000);
    assert.equal(updated.clearedBalanceCents, 11000);

    assert.throws(
      () => service.importStatementCsv({ accountId: account.id, fileName: 'copy.csv', importedBy: 'treasury.operator', csvText: csv([
        'bank-001,2026-12-01,2026-12-01,12500,AUD,RECEIPT,"ACME Pty Ltd","Customer receipt"',
        'bank-002,2026-12-02,2026-12-02,-1500,AUD,FEE,"Bank","Monthly fee"',
      ]) }),
      (err) => err instanceof TreasuryError && err.code === 'DUPLICATE_STATEMENT_IMPORT'
    );

    assert.throws(
      () => service.importStatementCsv({ accountId: account.id, fileName: 'overlap.csv', importedBy: 'treasury.operator', csvText: csv([
        'bank-001,2026-12-01,2026-12-01,12500,AUD,RECEIPT,"ACME Pty Ltd","Customer receipt"',
      ]) }),
      (err) => err instanceof TreasuryError && err.code === 'DUPLICATE_STATEMENT_LINE'
    );
    assert.equal(service.listStatementImports({ accountId: account.id }).length, 1);
  } finally {
    db?.close();
  }
});

test('Treasury statement import matches an existing operational transaction and clears it', () => {
  let db = null;
  try {
    db = openTreasuryDatabase(':memory:');
    const service = createTreasuryService(db);
    const account = service.createAccount({ name: 'Operating Bank' });
    const pending = service.recordTransaction({
      accountId: account.id,
      txnType: 'RECEIPT',
      amountCents: 24000,
      postedDate: '2026-12-03',
      valueDate: '2026-12-03',
      clearingStatus: 'PENDING',
      externalRef: 'bank-match-01',
      description: 'Expected customer receipt',
    });
    const imported = service.importStatementCsv({
      accountId: account.id,
      importedBy: 'treasury.operator',
      csvText: csv([
        'bank-match-01,2026-12-03,2026-12-03,24000,AUD,RECEIPT,"Customer","Receipt"',
      ]),
    });
    assert.deepEqual(imported.matchedTransactionIds, [pending.transactionId]);
    assert.deepEqual(imported.unmatchedStatementLineIds, []);
    const line = service.listStatementLines({ importId: imported.importId })[0];
    assert.equal(line.transactionId, pending.transactionId);
    assert.equal(service.getAccount(account.id).clearedBalanceCents, 24000);
    const stored = db.prepare('SELECT clearing_status AS clearingStatus, reconciliation_status AS reconciliationStatus FROM treasury_transactions WHERE id = ?').get(pending.transactionId);
    assert.equal(stored.clearingStatus, 'CLEARED');
    assert.equal(stored.reconciliationStatus, 'MATCHED');
  } finally {
    db?.close();
  }
});

test('Treasury statement import rejects conflicts and rolls back the entire batch', () => {
  let db = null;
  try {
    db = openTreasuryDatabase(':memory:');
    const service = createTreasuryService(db);
    const account = service.createAccount({ name: 'Operating Bank' });
    service.recordTransaction({
      accountId: account.id,
      txnType: 'RECEIPT',
      amountCents: 10000,
      postedDate: '2026-12-04',
      valueDate: '2026-12-04',
      clearingStatus: 'PENDING',
      externalRef: 'conflict-01',
    });
    assert.throws(
      () => service.importStatementCsv({
        accountId: account.id,
        importedBy: 'treasury.operator',
        csvText: csv([
          'new-line,2026-12-04,2026-12-04,5000,AUD,RECEIPT,"Customer","First row"',
          'conflict-01,2026-12-04,2026-12-04,9999,AUD,RECEIPT,"Customer","Conflict"',
        ]),
      }),
      (err) => err instanceof TreasuryError && err.code === 'STATEMENT_TRANSACTION_CONFLICT'
    );
    assert.equal(service.listStatementImports({ accountId: account.id }).length, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_statement_lines').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_transactions').get().n, 1);
  } finally {
    db?.close();
  }
});

test('Treasury statement import rejects invalid dates, currency and malformed CSV', () => {
  let db = null;
  try {
    db = openTreasuryDatabase(':memory:');
    const service = createTreasuryService(db);
    const account = service.createAccount({ name: 'AUD Bank', currency: 'AUD' });
    assert.throws(
      () => service.importStatementCsv({ accountId: account.id, csvText: csv([
        'bad-date,2026-02-30,2026-03-01,1000,AUD,RECEIPT,"A","B"',
      ]) }),
      (err) => err instanceof TreasuryError && err.code === 'STATEMENT_ROW_INVALID'
    );
    assert.throws(
      () => service.importStatementCsv({ accountId: account.id, csvText: csv([
        'wrong-currency,2026-12-01,2026-12-01,1000,USD,RECEIPT,"A","B"',
      ]) }),
      (err) => err instanceof TreasuryError && err.code === 'STATEMENT_CURRENCY_MISMATCH'
    );
    assert.throws(
      () => service.importStatementCsv({ accountId: account.id, csvText: csv([
        'decimal-cents,2026-12-01,2026-12-01,10.50,AUD,RECEIPT,"A","B"',
      ]) }),
      (err) => err instanceof TreasuryError && err.code === 'STATEMENT_ROW_INVALID'
    );
    assert.throws(
      () => parseTreasuryStatementCsv('external_ref,posted_date,value_date,amount_cents,currency,txn_type\\nref,2026-12-01,2026-12-01,1000,AUD,RECEIPT,unquoted"bad'),
      (err) => err instanceof TreasuryStatementCsvError && err.code === 'INVALID_STATEMENT_CSV'
    );
    assert.throws(
      () => parseTreasuryStatementCsv('external_ref,posted_date'),
      (err) => err instanceof TreasuryStatementCsvError && err.code === 'STATEMENT_CSV_EMPTY'
    );
    assert.throws(
      () => service.importStatementCsv({ accountId: account.id, csvText: 'external_ref,posted_date' }),
      (err) => err instanceof TreasuryError && err.code === 'STATEMENT_CSV_EMPTY' && err.status === 422
    );
    assert.equal(service.listStatementImports({ accountId: account.id }).length, 0);
  } finally {
    db?.close();
  }
});


test('Treasury AR settlement requires imported bank evidence and enqueues a provenance-linked event', () => {
  let db = null;
  try {
    db = openTreasuryDatabase(':memory:');
    const service = createTreasuryService(db);
    const account = service.createAccount({ name: 'Mapped Operating Bank', currency: 'AUD', glAccountId: 1200 });
    const imported = service.importStatementCsv({
      accountId: account.id,
      importedBy: 'treasury.operator',
      csvText: csv([
        'ar-deposit-001,2026-12-05,2026-12-05,7800,AUD,RECEIPT,"Customer","AR receipt"',
      ]),
    });
    const line = service.listStatementLines({ importId: imported.importId })[0];
    assert.equal(line.status, 'UNMATCHED');
    assert.throws(
      () => service.settleReceivablesReceipt({ statementLineId: line.statementLineId, sourceArReceiptEventId: 45, entityId: 'default', ledgerId: 1 }),
      (err) => err instanceof TreasuryError && err.code === 'AR_SETTLEMENT_BANK_EVIDENCE_REQUIRED'
    );
    const created = service.createTransactionFromStatementLine({ statementLineId: line.statementLineId, createdBy: 'user:treasury.operator' });
    const first = service.settleReceivablesReceipt({
      statementLineId: line.statementLineId,
      sourceArReceiptEventId: 45,
      entityId: 'default',
      ledgerId: 1,
      settlementRequestedBy: 'treasury.operator',
    });
    assert.equal(first.idempotentReplay, false);
    assert.ok(first.outboxEvent.outboxEventId > 0);
    const event = db.prepare('SELECT event_type AS eventType, payload_json AS payloadJson FROM treasury_events_outbox WHERE id = ?').get(first.outboxEvent.outboxEventId);
    assert.equal(event.eventType, 'TREASURY_AR_RECEIPT_SETTLED');
    const payload = JSON.parse(event.payloadJson);
    assert.equal(payload.sourceArReceiptEventId, 45);
    assert.equal(payload.statementImportId, imported.importId);
    assert.equal(payload.statementLineId, line.statementLineId);
    assert.equal(payload.bankGlAccountId, 1200);
    assert.equal(payload.amountCents, 7800);

    assert.match(payload.statementFileSha256, /^[a-f0-9]{64}$/);
    const pendingLine = service.listStatementLines({ importId: imported.importId })[0];
    assert.equal(pendingLine.status, 'SETTLEMENT_PENDING');
    assert.equal(pendingLine.transactionId, created.transactionId);
    assert.equal(pendingLine.settlementRequestedBy, 'treasury.operator');
    assert.ok(pendingLine.settlementRequestedAt);

    const replay = service.settleReceivablesReceipt({
      statementLineId: line.statementLineId,
      sourceArReceiptEventId: 45,
      entityId: 'default',
      ledgerId: 1,
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.outboxEvent.outboxEventId, first.outboxEvent.outboxEventId);
  } finally {
    db?.close();
  }
});

test('Treasury cannot emit an AR settlement without a mapped bank GL control account', () => {
  let db = null;
  try {
    db = openTreasuryDatabase(':memory:');
    const service = createTreasuryService(db);
    const account = service.createAccount({ name: 'Unmapped Bank', currency: 'AUD' });
    const imported = service.importStatementCsv({
      accountId: account.id,
      importedBy: 'treasury.operator',
      csvText: csv([
        'ar-deposit-002,2026-12-06,2026-12-06,2200,AUD,RECEIPT,"Customer","AR receipt"',
      ]),
    });
    const line = service.listStatementLines({ importId: imported.importId })[0];
    service.createTransactionFromStatementLine({ statementLineId: line.statementLineId, createdBy: 'user:treasury.operator' });
    assert.throws(
      () => service.settleReceivablesReceipt({
        statementLineId: line.statementLineId,
        sourceArReceiptEventId: 46,
        entityId: 'default',
        ledgerId: 1,
      }),
      (err) => err instanceof TreasuryError && err.code === 'TREASURY_BANK_GL_MAPPING_REQUIRED'
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_events_outbox').get().n, 0);
    assert.equal(service.listStatementLines({ importId: imported.importId })[0].status, 'MATCHED');
  } finally {
    db?.close();
  }
});


test('Treasury explicitly matches an unmatched statement line to an existing transaction', () => {
  let db = null;
  try {
    db = openTreasuryDatabase(':memory:');
    const service = createTreasuryService(db);
    const account = service.createAccount({ name: 'Operating Bank', currency: 'AUD' });
    const pending = service.recordTransaction({
      accountId: account.id,
      txnType: 'RECEIPT',
      amountCents: 3300,
      postedDate: '2026-12-07',
      valueDate: '2026-12-07',
      clearingStatus: 'PENDING',
      description: 'Manually entered expected receipt',
    });
    const otherAccount = service.createAccount({ name: 'Other Bank', currency: 'AUD' });
    const otherTransaction = service.recordTransaction({
      accountId: otherAccount.id,
      txnType: 'RECEIPT',
      amountCents: 3300,
      postedDate: '2026-12-07',
      valueDate: '2026-12-07',
      clearingStatus: 'PENDING',
    });
    const imported = service.importStatementCsv({
      accountId: account.id,
      importedBy: 'user:operator',
      csvText: csv([
        'bank-match-manual-01,2026-12-07,2026-12-07,3300,AUD,RECEIPT,"Customer","Statement receipt"',
      ]),
    });
    const line = service.listStatementLines({ importId: imported.importId })[0];
    assert.equal(line.status, 'UNMATCHED');
    assert.equal(service.getAccount(account.id).clearedBalanceCents, 0);
    assert.throws(
      () => service.matchStatementLine({ statementLineId: line.statementLineId, transactionId: otherTransaction.transactionId, matchedBy: 'user:operator' }),
      (err) => err instanceof TreasuryError && err.code === 'STATEMENT_TRANSACTION_CONFLICT'
    );
    const matched = service.matchStatementLine({
      statementLineId: line.statementLineId,
      transactionId: pending.transactionId,
      matchedBy: 'user:operator',
    });
    assert.equal(matched.status, 'MATCHED');
    assert.equal(matched.transactionId, pending.transactionId);
    const resolved = service.listStatementLines({ importId: imported.importId })[0];
    assert.equal(resolved.status, 'MATCHED');
    assert.equal(resolved.matchedBy, 'user:operator');
    assert.ok(resolved.matchedAt);
    assert.equal(service.getAccount(account.id).clearedBalanceCents, 3300);
    const transaction = db.prepare('SELECT external_ref AS externalRef, clearing_status AS clearingStatus FROM treasury_transactions WHERE id = ?').get(pending.transactionId);
    assert.equal(transaction.externalRef, 'bank-match-manual-01');
    assert.equal(transaction.clearingStatus, 'CLEARED');
    const decisions = db.prepare(
      'SELECT decision, transaction_id AS transactionId, match_method AS matchMethod FROM treasury_statement_matches WHERE statement_line_id = ? ORDER BY id'
    ).all(line.statementLineId);
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0].decision, 'MATCH');
    assert.equal(decisions[0].transactionId, pending.transactionId);
    assert.equal(decisions[0].matchMethod, 'MANUAL');
    assert.equal(resolved.reconciliationItemStatus, 'MATCHED');
    assert.ok(resolved.latestMatchDecisionId > 0);
  } finally {
    db?.close();
  }
});


test('Treasury requires matching rather than creating a duplicate when a reference appears after import', () => {
  let db = null;
  try {
    db = openTreasuryDatabase(':memory:');
    const service = createTreasuryService(db);
    const account = service.createAccount({ name: 'Operating Bank', currency: 'AUD' });
    const imported = service.importStatementCsv({
      accountId: account.id,
      importedBy: 'user:operator',
      csvText: csv([
        'late-reference-01,2026-12-08,2026-12-08,4400,AUD,RECEIPT,"Customer","Receipt"',
      ]),
    });
    const line = service.listStatementLines({ importId: imported.importId })[0];
    const transaction = service.recordTransaction({
      accountId: account.id,
      txnType: 'RECEIPT',
      amountCents: 4400,
      postedDate: '2026-12-08',
      valueDate: '2026-12-08',
      clearingStatus: 'PENDING',
      externalRef: 'late-reference-01',
    });
    assert.throws(
      () => service.createTransactionFromStatementLine({ statementLineId: line.statementLineId, createdBy: 'user:operator' }),
      (err) => err instanceof TreasuryError && err.code === 'STATEMENT_TRANSACTION_MATCH_AVAILABLE'
    );
    const matched = service.matchStatementLine({
      statementLineId: line.statementLineId,
      transactionId: transaction.transactionId,
      matchedBy: 'user:operator',
    });
    assert.equal(matched.status, 'MATCHED');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_transactions WHERE account_id = ? AND external_ref = ?').get(account.id, 'late-reference-01').n, 1);
  } finally {
    db?.close();
  }
});


test('Treasury operational transaction API service cannot assert clearance or emit bank events without evidence', () => {
  let db = null;
  try {
    db = openTreasuryDatabase(':memory:');
    const service = createTreasuryService(db);
    const account = service.createAccount({ name: 'Operating Bank', currency: 'AUD' });
    assert.throws(
      () => service.recordTransaction({
        accountId: account.id,
        txnType: 'RECEIPT',
        amountCents: 1000,
        postedDate: '2026-12-09',
        clearingStatus: 'CLEARED',
      }),
      (err) => err instanceof TreasuryError && err.code === 'BANK_EVIDENCE_REQUIRED'
    );
    assert.throws(
      () => service.recordTransaction({
        accountId: account.id,
        txnType: 'FEE',
        amountCents: -100,
        postedDate: '2026-12-09',
        emitOutboxEvent: true,
      }),
      (err) => err instanceof TreasuryError && err.code === 'BANK_EVIDENCE_REQUIRED'
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_transactions').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_events_outbox').get().n, 0);
  } finally {
    db?.close();
  }
});


test('Treasury statement evidence is immutable and reconciliation decisions are append-only', () => {
  let db = null;
  try {
    db = openTreasuryDatabase(':memory:');
    const service = createTreasuryService(db);
    const account = service.createAccount({ name: 'Provenance Bank', currency: 'AUD' });
    const imported = service.importStatementCsv({
      accountId: account.id,
      importedBy: 'user:importer',
      csvText: csv([
        'prov-001,2026-12-10,2026-12-10,5000,AUD,RECEIPT," Customer Ltd ","  original bank narration  "',
      ]),
    });
    assert.ok(imported.reconciliationId > 0);
    const line = service.listStatementLines({ importId: imported.importId })[0];
    assert.equal(line.reconciliationId, imported.reconciliationId);
    assert.equal(line.reconciliationItemStatus, 'UNMATCHED');
    const raw = JSON.parse(db.prepare('SELECT raw_record_json AS raw FROM treasury_statement_lines WHERE id = ?').get(line.statementLineId).raw);
    assert.equal(raw.external_ref, 'prov-001');
    assert.equal(raw.counterparty_name, ' Customer Ltd ');
    assert.equal(raw.description, '  original bank narration  ');

    assert.throws(
      () => db.prepare('UPDATE treasury_statement_lines SET description = ? WHERE id = ?').run('rewritten evidence', line.statementLineId),
      /statement line evidence is immutable/
    );
    assert.throws(
      () => db.prepare('UPDATE treasury_statement_imports SET file_name = ? WHERE id = ?').run('replacement.csv', imported.importId),
      /statement import evidence is immutable/
    );

    assert.throws(
      () => service.completeReconciliation({ reconciliationId: imported.reconciliationId, completedBy: 'user:reviewer' }),
      (err) => err instanceof TreasuryError && err.code === 'RECONCILIATION_ITEMS_UNRESOLVED'
    );
    const excluded = service.excludeStatementLine({
      statementLineId: line.statementLineId,
      excludedBy: 'user:reviewer',
      reason: 'Confirmed duplicate bank notification; retained as evidence.',
    });
    assert.equal(excluded.status, 'EXCLUDED');
    assert.equal(service.getReconciliation({ reconciliationId: imported.reconciliationId }).items[0].status, 'EXCLUDED');
    const completed = service.completeReconciliation({ reconciliationId: imported.reconciliationId, completedBy: 'user:reviewer' });
    assert.equal(completed.status, 'COMPLETED');
    assert.equal(service.listReconciliations({ accountId: account.id })[0].excludedCount, 1);
    assert.throws(
      () => service.unmatchStatementLine({ statementLineId: line.statementLineId, unmatchedBy: 'user:reviewer', reason: 'Correction' }),
      (err) => err instanceof TreasuryError && err.code === 'RECONCILIATION_ALREADY_COMPLETED'
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_statement_matches WHERE statement_line_id = ?').get(line.statementLineId).n, 1);
    assert.throws(
      () => db.prepare('DELETE FROM treasury_statement_matches WHERE statement_line_id = ?').run(line.statementLineId),
      /statement match decisions are append-only/
    );
  } finally {
    db?.close();
  }
});

test('Treasury manual match and unmatch append decisions without rewriting statement evidence', () => {
  let db = null;
  try {
    db = openTreasuryDatabase(':memory:');
    const service = createTreasuryService(db);
    const account = service.createAccount({ name: 'Decision History Bank', currency: 'AUD' });
    const pending = service.recordTransaction({
      accountId: account.id, txnType: 'RECEIPT', amountCents: 7600,
      postedDate: '2026-12-11', valueDate: '2026-12-11', clearingStatus: 'PENDING',
    });
    const imported = service.importStatementCsv({
      accountId: account.id,
      importedBy: 'user:importer',
      csvText: csv(['decision-001,2026-12-11,2026-12-11,7600,AUD,RECEIPT,"Customer","Receipt"']),
    });
    const line = service.listStatementLines({ importId: imported.importId })[0];
    service.matchStatementLine({ statementLineId: line.statementLineId, transactionId: pending.transactionId, matchedBy: 'user:reviewer' });
    assert.equal(service.getAccount(account.id).clearedBalanceCents, 7600);
    const unmatched = service.unmatchStatementLine({
      statementLineId: line.statementLineId,
      unmatchedBy: 'user:reviewer',
      reason: 'The operational transaction was entered against the wrong receipt.',
    });
    assert.equal(unmatched.status, 'UNMATCHED');
    assert.equal(service.getAccount(account.id).clearedBalanceCents, 0);
    const history = db.prepare('SELECT decision, transaction_id AS transactionId, actor, reason FROM treasury_statement_matches WHERE statement_line_id = ? ORDER BY id').all(line.statementLineId);
    assert.deepEqual(history.map((entry) => entry.decision), ['MATCH', 'UNMATCH']);
    assert.equal(history[0].transactionId, pending.transactionId);
    assert.equal(history[1].transactionId, null);
    assert.equal(history[1].reason, 'The operational transaction was entered against the wrong receipt.');
    assert.equal(db.prepare('SELECT external_ref AS ref, description FROM treasury_statement_lines WHERE id = ?').get(line.statementLineId).ref, 'decision-001');
    assert.equal(service.listStatementLines({ importId: imported.importId })[0].status, 'UNMATCHED');
  } finally {
    db?.close();
  }
});


test('Treasury releases a payment only after exact component allocation and emits bank-evidenced remittance outbox rows after Books posting', async () => {
  let db = null;
  try {
    db = openTreasuryDatabase(':memory:');
    const service = createTreasuryService(db);
    const account = service.createAccount({ name: 'Provider Payments', currency: 'AUD', glAccountId: 55 });
    const payment = service.initiatePayment({
      sourceAccountId: account.id,
      beneficiaryName: 'Example Financier',
      beneficiaryRef: 'FIN-ACCOUNT-01',
      amountCents: 12500,
      currency: 'AUD',
      requestedValueDate: '2026-12-18',
      initiatedBy: 'maker',
      entityId: 'entity-a',
      ledgerId: 7,
    });
    assert.equal(payment.status, 'PENDING_APPROVAL');
    assert.throws(
      () => service.releasePayment({
        paymentId: payment.id, releasedBy: 'releaser',
        releaseReference: 'BANK-PAY-001', entityId: 'entity-a', ledgerId: 7,
      }),
      (err) => err instanceof TreasuryError && err.code === 'INVALID_PAYMENT_STATE'
    );
    const allocation = service.allocatePayment({
      paymentId: payment.id,
      allocationId: 'allocation-556-001',
      entityId: 'entity-a',
      ledgerId: 7,
      agreementId: 'agreement-001',
      profileId: 11,
      deedId: 21,
      componentType: 'LEASE_PAYMENT',
      amountCents: 12500,
      currency: 'AUD',
      providerName: 'Example Financier',
      providerReference: 'FIN-ACCOUNT-01',
      invoiceReference: 'INV-2026-12-001',
      effectiveDate: '2026-12-15',
      sourceReference: 'SUPPLIER-REF-001',
      evidence: { invoiceHash: 'a'.repeat(64), invoiceDate: '2026-12-15' },
      createdBy: 'maker',
    });
    assert.ok(allocation.id > 0);
    assert.equal(service.approvePayment({ paymentId: payment.id, approverId: 'checker', entityId: 'entity-a', ledgerId: 7 }).status, 'APPROVED');
    assert.throws(
      () => service.releasePayment({
        paymentId: payment.id, releasedBy: 'checker',
        releaseReference: 'BANK-PAY-001', entityId: 'entity-a', ledgerId: 7,
      }),
      (err) => err instanceof TreasuryError && err.code === 'SOD_PAYMENT_RELEASE_FORBIDDEN'
    );
    assert.equal(service.releasePayment({
      paymentId: payment.id,
      releasedBy: 'releaser',
      releaseReference: 'BANK-PAY-001',
      entityId: 'entity-a',
      ledgerId: 7,
    }).status, 'RELEASED');

    const pending = service.recordTransaction({
      accountId: account.id,
      txnType: 'PAYMENT',
      amountCents: -12500,
      postedDate: '2026-12-18',
      valueDate: '2026-12-18',
      clearingStatus: 'PENDING',
      externalRef: 'BANK-PAY-001',
      counterpartyName: 'Example Financier',
      description: 'Provider remittance',
    });
    const imported = service.importStatementCsv({
      accountId: account.id,
      importedBy: 'bank-reconciler',
      entityId: 'entity-a',
      ledgerId: 7,
      csvText: csv([
        'BANK-PAY-001,2026-12-18,2026-12-18,-12500,AUD,PAYMENT,"Example Financier","Provider remittance"',
      ]),
    });
    const line = service.listStatementLines({ importId: imported.importId })[0];
    assert.equal(line.status, 'MATCHED');
    assert.equal(line.transactionId, pending.transactionId);
    const providerOutbox = db.prepare(
      "SELECT id, event_type, entity_id, ledger_id, status FROM treasury_events_outbox WHERE event_type = 'TREASURY_PROVIDER_PAYMENT_POSTED'"
    ).get();
    assert.ok(providerOutbox);
    assert.equal(providerOutbox.entity_id, 'entity-a');
    assert.equal(providerOutbox.ledger_id, 7);
    assert.throws(
      () => service.settleProviderRemittance({
        paymentId: payment.id, statementLineId: line.statementLineId,
        settledBy: 'reconciler', entityId: 'entity-a', ledgerId: 7,
      }),
      (err) => err instanceof TreasuryError && err.code === 'PAYMENT_BOOKS_EVIDENCE_PENDING'
    );
    assert.equal(db.prepare('SELECT status FROM treasury_payments WHERE id = ?').get(payment.id).status, 'RELEASED');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_remittance_outbox').get().n, 0);

    const dispatchResult = await dispatchTreasuryOutbox(db, {
      erpBooksBaseUrl: 'http://books.test',
      moduleGuid: '11111111-1111-4111-8111-111111111111',
      entityId: 'entity-a',
      ledgerId: 7,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ eventId: 701, journalEntryId: 801 }) }),
    });
    assert.equal(dispatchResult.postedCount ?? dispatchResult.posted, 1);
    const postedTx = db.prepare('SELECT reconciliation_status AS status, books_ledger_event_id AS booksLedgerEventId, journal_entry_id AS journalEntryId FROM treasury_transactions WHERE id = ?').get(pending.transactionId);
    assert.equal(postedTx.status, 'POSTED');
    assert.equal(postedTx.booksLedgerEventId, 701);
    assert.equal(postedTx.journalEntryId, 801);
    const settled = service.settleProviderRemittance({
      paymentId: payment.id,
      statementLineId: line.statementLineId,
      settledBy: 'reconciler',
      entityId: 'entity-a',
      ledgerId: 7,
    });
    assert.equal(settled.idempotentReplay, false);
    assert.equal(settled.allocations.length, 1);
    assert.ok(settled.bankEvidenceDigest);
    const settlementEvidence = db.prepare('SELECT books_ledger_event_id AS booksLedgerEventId, journal_entry_id AS journalEntryId FROM treasury_payment_settlements WHERE payment_id = ?').get(payment.id);
    assert.equal(settlementEvidence.booksLedgerEventId, 701);
    assert.equal(settlementEvidence.journalEntryId, 801);
    const persisted = db.prepare('SELECT status, leasing_event_id FROM treasury_payment_allocations WHERE id = ?').get(allocation.id);
    assert.equal(persisted.status, 'SETTLED');
    assert.equal(persisted.leasing_event_id, null);
    const outbox = db.prepare('SELECT event_type, entity_id, ledger_id, payload_json FROM treasury_remittance_outbox WHERE id = ?').get(settled.allocations[0].outboxEventId);
    assert.equal(outbox.event_type, 'PROVIDER_REMITTANCE_ACKNOWLEDGED');
    assert.equal(outbox.entity_id, 'entity-a');
    assert.equal(outbox.ledger_id, 7);
    const envelope = JSON.parse(outbox.payload_json);
    assert.equal(envelope.payload.booksLedgerEventId, 701);
    assert.equal(envelope.payload.journalEntryId, 801);
    assert.equal(envelope.payload.amountCents, 12500);
    assert.equal(envelope.payload.bankStatementLineId, line.statementLineId);
    assert.equal(envelope.payload.allocationId, 'allocation-556-001');
    assert.ok(envelope.payload.evidence.parsedRecordSha256);
    assert.equal(envelope.payload.evidence.rawRecord, undefined, 'raw bank statement rows remain in Treasury evidence storage');
    assert.equal(db.prepare('SELECT status FROM treasury_payments WHERE id = ?').get(payment.id).status, 'SETTLED');
    assert.equal(db.prepare('SELECT status FROM treasury_statement_lines WHERE id = ?').get(line.statementLineId).status, 'SETTLED');
    const replay = service.settleProviderRemittance({
      paymentId: payment.id,
      statementLineId: line.statementLineId,
      settledBy: 'reconciler',
      entityId: 'entity-a',
      ledgerId: 7,
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_remittance_outbox').get().n, 1);
  } finally {
    db?.close();
  }
});


test('Treasury supports multiple partial provider remittances against the same agreement component and invoice', () => {
  let db = null;
  try {
    db = openTreasuryDatabase(':memory:');
    const service = createTreasuryService(db);
    const account = service.createAccount({ name: 'Partial Provider Payments', currency: 'AUD' });
    const partials = [6000, 6500];
    for (let index = 0; index < partials.length; index += 1) {
      const amountCents = partials[index];
      const suffix = String(index + 1).padStart(3, '0');
      const payment = service.initiatePayment({
        sourceAccountId: account.id,
        beneficiaryName: 'Vehicle Financier',
        beneficiaryRef: 'FIN-REF-001',
        amountCents,
        currency: 'AUD',
        requestedValueDate: '2026-12-18',
        initiatedBy: 'maker-' + suffix,
        entityId: 'entity-a',
        ledgerId: 7,
      });
      service.allocatePayment({
        paymentId: payment.id,
        allocationId: 'partial-allocation-' + suffix,
        entityId: 'entity-a',
        ledgerId: 7,
        agreementId: 'agreement-partial-001',
        profileId: 11,
        deedId: 21,
        componentType: 'LEASE_PAYMENT',
        amountCents,
        currency: 'AUD',
        providerName: 'Vehicle Financier',
        providerReference: 'FIN-REF-001',
        invoiceReference: 'FIN-INV-001',
        effectiveDate: '2026-12-15',
        sourceReference: 'FIN-INV-001-' + suffix,
        evidence: { invoice: 'FIN-INV-001', allocation: suffix },
        createdBy: 'maker-' + suffix,
      });
      service.approvePayment({ paymentId: payment.id, approverId: 'checker-' + suffix, entityId: 'entity-a', ledgerId: 7 });
      service.releasePayment({
        paymentId: payment.id, releasedBy: 'releaser-' + suffix,
        releaseReference: 'PARTIAL-BANK-' + suffix, entityId: 'entity-a', ledgerId: 7,
      });
      const pending = service.recordTransaction({
        accountId: account.id, txnType: 'PAYMENT', amountCents: -amountCents,
        postedDate: '2026-12-18', valueDate: '2026-12-18',
        clearingStatus: 'PENDING', externalRef: 'PARTIAL-BANK-' + suffix,
        counterpartyName: 'Vehicle Financier',
      });
      const imported = service.importStatementCsv({
        accountId: account.id,
        importedBy: 'bank-reconciler',
        csvText: csv([
          'PARTIAL-BANK-' + suffix + ',2026-12-18,2026-12-18,-' + amountCents + ',AUD,PAYMENT,"Vehicle Financier","Partial remittance ' + suffix + '"',
        ]),
      });
      const line = service.listStatementLines({ importId: imported.importId })[0];
      db.prepare(`
        UPDATE treasury_transactions
        SET reconciliation_status = 'POSTED', books_ledger_event_id = ?, journal_entry_id = ?
        WHERE id = ?
      `).run(700 + index, 800 + index, pending.transactionId);
      const settlement = service.settleProviderRemittance({
        paymentId: payment.id, statementLineId: line.statementLineId,
        settledBy: 'bank-reconciler', entityId: 'entity-a', ledgerId: 7,
      });
      assert.equal(settlement.allocations.length, 1);
      assert.equal(settlement.allocations[0].allocationId, 'partial-allocation-' + suffix);
    }
    const allocations = db.prepare(`
      SELECT allocation_id AS allocationId, amount_cents AS amountCents, invoice_reference AS invoiceReference, status
      FROM treasury_payment_allocations ORDER BY id
    `).all();
    assert.equal(allocations.length, 2);
    assert.deepEqual(allocations.map((row) => Number(row.amountCents)), [6000, 6500]);
    assert.ok(allocations.every((row) => row.invoiceReference === 'FIN-INV-001' && row.status === 'SETTLED'));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_payment_settlements').get().n, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM treasury_remittance_outbox').get().n, 2);
  } finally {
    db?.close();
  }
});


test('Treasury dead-letter replay preserves exact operational event identity and records an immutable replay audit', () => {
  let db = null;
  try {
    db = openTreasuryDatabase(':memory:');
    const service = createTreasuryService(db);
    const envelope = {
      eventType: 'PROVIDER_REMITTANCE_ACKNOWLEDGED',
      schemaVersion: 1,
      producerModule: 'entry.treasury',
      entityId: 'entity-a',
      ledgerId: 7,
      eventId: 'treasury-remittance-replay-001',
      idempotencyKey: 'entry.treasury:provider-remittance:allocation-replay-001',
      payload: { allocationId: 'allocation-replay-001' },
    };
    const inserted = db.prepare(`
      INSERT INTO treasury_remittance_outbox (
        idempotency_key, source_event_id, event_type, aggregate_id, entity_id, ledger_id,
        effective_date, external_ref, description, payload_json, status, attempts, last_error
      ) VALUES (?, ?, 'PROVIDER_REMITTANCE_ACKNOWLEDGED', 1, 'entity-a', 7,
        '2026-12-18', 'INV-REPLAY-001', 'Replay test', ?, 'dead_letter', 8, 'permanent rejection')
    `).run(envelope.idempotencyKey, envelope.eventId, JSON.stringify(envelope));
    const outboxEventId = Number(inserted.lastInsertRowid);
    assert.throws(
      () => service.replayTreasuryRemittanceOutboxEvent({
        outboxEventId, replayedBy: 'operator', reason: 'Retry rejected event',
        entityId: 'other-entity', ledgerId: 7,
      }),
      (err) => err instanceof TreasuryError && err.code === 'REMITTANCE_OUTBOX_EVENT_NOT_FOUND'
    );
    const replay = service.replayTreasuryRemittanceOutboxEvent({
      outboxEventId,
      replayedBy: 'operator',
      reason: 'Provider reference has been corrected.',
      entityId: 'entity-a',
      ledgerId: 7,
    });
    assert.equal(replay.status, 'pending');
    assert.equal(replay.replayCount, 1);
    const row = db.prepare('SELECT status, attempts, replay_count, source_event_id, idempotency_key, payload_json FROM treasury_remittance_outbox WHERE id = ?').get(outboxEventId);
    assert.equal(row.status, 'pending');
    assert.equal(row.attempts, 0);
    assert.equal(row.replay_count, 1);
    assert.equal(row.source_event_id, envelope.eventId);
    assert.equal(row.idempotency_key, envelope.idempotencyKey);
    assert.equal(JSON.parse(row.payload_json).eventId, envelope.eventId);
    const audit = db.prepare('SELECT * FROM treasury_remittance_outbox_replays WHERE outbox_event_id = ?').get(outboxEventId);
    assert.equal(audit.source_event_id, envelope.eventId);
    assert.equal(audit.previous_attempts, 8);
    assert.equal(audit.reason, 'Provider reference has been corrected.');
    assert.throws(
      () => db.prepare('UPDATE treasury_remittance_outbox_replays SET reason = ? WHERE id = ?').run('rewrite', audit.id),
      /immutable/
    );
  } finally {
    db?.close();
  }
});


test('Treasury allocation becomes REVERSED only after every partial reversal is acknowledged by Leasing', () => {
  let db = null;
  try {
    db = openTreasuryDatabase(':memory:');
    const service = createTreasuryService(db);
    const account = service.createAccount({ bookId: 'book-reversal', name: 'Operating Bank', currency: 'AUD' });
    const paymentId = Number(db.prepare(`
      INSERT INTO treasury_payments (
        book_id, source_account_id, beneficiary_name, amount_cents, currency,
        requested_value_date, status, initiated_by, entity_id, ledger_id
      ) VALUES ('book-reversal', ?, 'Vehicle Financier', 10000, 'AUD',
        '2026-12-18', 'SETTLED', 'maker', 'entity-a', 7)
    `).run(account.id).lastInsertRowid);
    const allocationId = Number(db.prepare(`
      INSERT INTO treasury_payment_allocations (
        allocation_id, payment_id, entity_id, ledger_id, agreement_id, profile_id, deed_id,
        component_type, amount_cents, currency, provider_name, provider_reference,
        invoice_reference, effective_date, source_reference, evidence_json, status,
        leasing_event_id, created_by
      ) VALUES ('allocation-reversal-partial', ?, 'entity-a', 7, 'agreement-a', 1, 1,
        'LEASE_PAYMENT', 10000, 'AUD', 'Vehicle Financier', 'FIN-001',
        'INV-001', '2026-12-18', 'bank-payment-001', '{}', 'ACKNOWLEDGED',
        'leasing-original-event', 'operator')
    `).run(paymentId).lastInsertRowid);

    const importId = Number(db.prepare(`
      INSERT INTO treasury_statement_imports (
        account_id, file_name, file_sha256, file_content, imported_by, row_count
      ) VALUES (?, 'reversals.csv', ?, '', 'operator', 2)
    `).run(account.id, 'a'.repeat(64)).lastInsertRowid);

    const adapter = createTreasuryRemittancePersistenceAdapter(db);
    const outboxIds = [];
    for (let i = 0; i < 2; i++) {
      const transactionId = Number(db.prepare(`
        INSERT INTO treasury_transactions (
          account_id, external_ref, txn_type, amount_cents, posted_date, value_date,
          clearing_status, counterparty_name, reconciliation_status, journal_entry_id,
          books_ledger_event_id
        ) VALUES (?, ?, 'RECEIPT', 5000, '2026-12-19', '2026-12-19',
          'CLEARED', 'Vehicle Financier', 'POSTED', ?, ?)
      `).run(account.id, 'REV-TXN-' + i, 900 + i, 800 + i).lastInsertRowid);
      const statementLineId = Number(db.prepare(`
        INSERT INTO treasury_statement_lines (
          import_id, account_id, line_number, external_ref, txn_type, amount_cents,
          posted_date, value_date, currency, counterparty_name, parsed_record_sha256,
          transaction_id, status
        ) VALUES (?, ?, ?, ?, 'RECEIPT', 5000, '2026-12-19', '2026-12-19',
          'AUD', 'Vehicle Financier', ?, ?, 'MATCHED')
      `).run(importId, account.id, i + 1, 'REV-LINE-' + i, String(i + 1).repeat(64), transactionId).lastInsertRowid);
      const outboxId = Number(db.prepare(`
        INSERT INTO treasury_remittance_outbox (
          idempotency_key, source_event_id, event_type, aggregate_id, entity_id, ledger_id,
          effective_date, external_ref, description, payload_json, status, lease_token,
          lease_expires_at
        ) VALUES (?, ?, 'PROVIDER_REMITTANCE_REVERSED', ?, 'entity-a', 7,
          '2026-12-19', ?, 'Partial reversal', '{}', 'pending', ?, '2026-12-20T00:00:00Z')
      `).run('reversal-idem-' + i, 'reversal-event-' + i, allocationId,
        'REV-' + i, 'lease-token-' + i).lastInsertRowid);
      db.prepare(`
        INSERT INTO treasury_payment_reversals (
          reversal_id, allocation_id, payment_id, statement_line_id, transaction_id,
          books_ledger_event_id, journal_entry_id, amount_cents, reason, reversed_by,
          bank_evidence_digest, evidence_json, outbox_event_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 5000, 'Provider refund', 'operator', ?, '{}', ?)
      `).run('reversal-' + i, allocationId, paymentId, statementLineId, transactionId,
        800 + i, 900 + i, String(i + 2).repeat(64), outboxId);
      outboxIds.push(outboxId);
    }

    const postedAssignments = ["status = 'posted'", 'lease_token = NULL', 'lease_expires_at = NULL'];
    const first = adapter.updateClaimed({
      id: outboxIds[0], leaseToken: 'lease-token-0', assignments: postedAssignments,
      metadata: { kind: 'posted', acknowledgement: { eventId: 'leasing-reversal-0' } },
    });
    assert.equal(first, 1);
    assert.equal(db.prepare('SELECT status FROM treasury_payment_allocations WHERE id = ?').get(allocationId).status, 'ACKNOWLEDGED');

    const second = adapter.updateClaimed({
      id: outboxIds[1], leaseToken: 'lease-token-1', assignments: postedAssignments,
      metadata: { kind: 'posted', acknowledgement: { eventId: 'leasing-reversal-1' } },
    });
    assert.equal(second, 1);
    assert.equal(db.prepare('SELECT status FROM treasury_payment_allocations WHERE id = ?').get(allocationId).status, 'REVERSED');
  } finally {
    db?.close();
  }
});
