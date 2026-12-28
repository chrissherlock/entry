import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createDatabase as createBooksDb } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { createPostingRulesService } from '../../../src/models/accounting/posting-rules.js';
import { openPayablesDatabase } from '../../../apps/payables/db.js';
import { createPayablesService } from '../../../apps/payables/service.js';
import { openTreasuryDatabase } from '../../../apps/treasury/db.js';
import { createTreasuryService } from '../../../apps/treasury/service.js';

function createCrossModuleFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ap-tr-books-'));
  const booksDb = createBooksDb(path.join(dir, 'books.db'));
  const ledger = createLedger(booksDb);
  const ledgerEvents = createLedgerEventsService(booksDb, ledger);
  const postingRules = createPostingRulesService(booksDb, ledger);

  const payablesDb = openPayablesDatabase(path.join(dir, 'payables.db'));
  const payables = createPayablesService(payablesDb);

  const treasuryDb = openTreasuryDatabase(path.join(dir, 'treasury.db'));
  const treasury = createTreasuryService(treasuryDb);

  const ledgerRow = ledger.resolveLedger(null);
  const ledgerId = Number(ledgerRow.id);
  const currency = String(ledgerRow.currency || 'AUD').toUpperCase();
  const apGuid = 'ap-guid-e2e-001';
  const treasuryGuid = 'tr-guid-e2e-001';

  const accounts = ledger.listAccounts(ledgerId);
  let apAcc = accounts.find((a) => a.type === 'liability' && !a.isContra && /accounts payable/i.test(a.name));
  if (!apAcc) {
    apAcc = ledger.createAccount({
      ledgerId,
      code: '2100',
      name: 'Accounts Payable',
      type: 'liability',
      isControlAccount: true,
      ownerModuleKey: 'entry.books.ap',
      ownerModuleGuid: apGuid,
    });
  } else {
    booksDb.prepare(
      'UPDATE accounts SET is_control_account = 1, is_active = 1, is_contra = 0, owner_module_key = ?, owner_module_guid = ? WHERE id = ?'
    ).run('entry.books.ap', apGuid, Number(apAcc.id));
  }

  let bankAcc = accounts.find((a) => a.type === 'asset' && !a.isContra && /bank|cash/i.test(a.name));
  if (!bankAcc) {
    bankAcc = ledger.createAccount({
      ledgerId,
      code: '1110',
      name: 'Operating Bank Account',
      type: 'asset',
      isControlAccount: true,
      ownerModuleKey: 'entry.treasury',
      ownerModuleGuid: treasuryGuid,
    });
  } else {
    booksDb.prepare(
      'UPDATE accounts SET is_control_account = 1, is_active = 1, is_contra = 0, owner_module_key = ?, owner_module_guid = ? WHERE id = ?'
    ).run('entry.treasury', treasuryGuid, Number(bankAcc.id));
  }

  let expenseAcc = accounts.find((a) => a.type === 'expense' && !a.isContra && !a.isControlAccount);
  if (!expenseAcc) {
    expenseAcc = ledger.createAccount({ ledgerId, code: '5100', name: 'Vendor Services', type: 'expense' });
  }

  const nowIso = new Date().toISOString();
  booksDb.prepare(
    `INSERT INTO control_account_role_assignments
     (assignment_ref, ledger_id, role_id, account_id, scope_key, owner_module_key, owner_module_guid, effective_from, status, created_at)
     VALUES (?, ?, 'books.ap.accounts_payable_control', ?, '', 'entry.books.ap', ?, '2020-01-01', 'ACTIVE', ?)`
  ).run(`ap-role-${ledgerId}`, ledgerId, Number(apAcc.id), apGuid, nowIso);
  booksDb.prepare(
    `INSERT INTO control_account_role_assignments
     (assignment_ref, ledger_id, role_id, account_id, scope_key, owner_module_key, owner_module_guid, effective_from, status, created_at)
     VALUES (?, ?, 'treasury.cash_at_bank_control', ?, '', 'entry.treasury', ?, '2020-01-01', 'ACTIVE', ?)`
  ).run(`tr-role-${ledgerId}`, ledgerId, Number(bankAcc.id), treasuryGuid, nowIso);

  postingRules.upsertPostingRule({
    moduleKey: 'entry.books.ap',
    eventType: 'PAYABLES_INVOICE_POSTED',
    debitAccountId: Number(expenseAcc.id),
    creditAccountId: Number(apAcc.id),
    descriptionTemplate: 'Supplier invoice posted',
  }, ledgerId, 'test-admin');

  const treasuryAccount = treasury.createAccount({
    name: 'Operating Bank',
    accountType: 'OPERATING_TRANSACTION',
    currency,
    glAccountId: Number(bankAcc.id),
    bsb: '062-000',
    accountNumberMasked: '****1234',
  });

  const cleanup = () => {
    try { booksDb.close(); } catch { /* ignore */ }
    try { payablesDb.close(); } catch { /* ignore */ }
    try { treasuryDb.close(); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return {
    booksDb,
    ledger,
    ledgerEvents,
    payablesDb,
    payables,
    treasuryDb,
    treasury,
    treasuryAccount,
    ledgerId,
    currency,
    apAccountId: Number(apAcc.id),
    bankAccountId: Number(bankAcc.id),
    apGuid,
    treasuryGuid,
    cleanup,
  };
}

test('#587/#588/#590/#597: full Payables -> Treasury -> Books settlement and post-settlement return lifecycle', async () => {
  const fx = createCrossModuleFixture();
  try {
    // 1. Payables supplier -> PO -> Receipt -> Matched Invoice -> Books PAYABLES_INVOICE_POSTED
    const supplier = fx.payables.createSupplier({
      supplierCode: 'ACME-001',
      legalName: 'Acme Fleet Services Pty Ltd',
      defaultCurrency: fx.currency,
    });
    const po = fx.payables.createPurchaseOrder({
      supplierId: supplier.id,
      poNumber: 'PO-2026-001',
      subtotalCents: 150000,
      taxCents: 0,
    });
    fx.payables.recordReceipt({
      purchaseOrderId: po.id,
      supplierId: supplier.id,
      receiptNumber: 'GRN-2026-001',
      receivedCents: 150000,
      receivedBy: 'warehouse-1',
    });
    const captured = fx.payables.captureAndMatchInvoice({
      supplierId: supplier.id,
      purchaseOrderId: po.id,
      invoiceNumber: 'INV-2026-001',
      invoiceDate: '2026-03-10',
      dueDate: '2026-04-09',
      subtotalCents: 150000,
      taxCents: 0,
      totalCents: 150000,
      taxTreatment: 'NONE',
      currency: fx.currency,
      ledgerId: fx.ledgerId,
    });
    const invoice = captured.invoice || captured;
    assert.equal(invoice.matchStatus, 'MATCHED');

    // Deliver PAYABLES_INVOICE_POSTED to Books
    const outboxRow = fx.payablesDb.prepare('SELECT * FROM payables_events_outbox ORDER BY id DESC LIMIT 1').get();
    const booksInvAck = fx.ledgerEvents.processLedgerEvent({
      idempotencyKey: outboxRow.idempotency_key,
      eventType: outboxRow.event_type,
      sourceSystem: 'entry.books.ap',
      entityId: outboxRow.entity_id,
      ledgerId: fx.ledgerId,
      entryDate: outboxRow.effective_date,
      externalRef: outboxRow.external_ref,
      description: outboxRow.description,
      actor: null,
      verifiedModuleProducer: true,
      sourceModuleGuid: fx.apGuid,
      payload: JSON.parse(outboxRow.payload_json),
    });
    fx.payablesDb.prepare("UPDATE payables_invoices SET posting_status = 'POSTED', journal_entry_id = ?, books_event_id = ? WHERE id = ?")
      .run(booksInvAck.journalEntryId, booksInvAck.eventId, invoice.id);

    // 2. Payables batch preparation & independent approval
    const batch = fx.payables.createPaymentBatch({
      batchNumber: 'PAY-2026-001',
      paymentDate: '2026-03-15',
      paymentRail: 'NPP_OSKO',
      preparedBy: 'maker-1',
      ledgerId: fx.ledgerId,
    });
    const item = fx.payables.addPaymentItem({
      batchId: batch.id,
      invoiceId: invoice.id,
      createdBy: 'maker-1',
      ledgerId: fx.ledgerId,
    });

    // Unapproved batch cannot be handed off
    assert.throws(
      () => fx.payables.handoffPaymentBatchToTreasury({ batchId: batch.id, releaserId: 'releaser-1', ledgerId: fx.ledgerId }),
      (err) => err.code === 'BATCH_NOT_APPROVED'
    );

    fx.payables.submitPaymentBatchForApproval({ batchId: batch.id, actorId: 'maker-1', ledgerId: fx.ledgerId });
    fx.payables.approvePaymentBatch({ batchId: batch.id, approverId: 'approver-1', ledgerId: fx.ledgerId });

    // Maker cannot self-release (#588 SoD)
    assert.throws(
      () => fx.payables.handoffPaymentBatchToTreasury({ batchId: batch.id, releaserId: 'maker-1', ledgerId: fx.ledgerId }),
      (err) => err.code === 'SOD_SELF_RELEASE_FORBIDDEN'
    );

    // 3. #588 Authoritative Payables-to-Treasury hand-off + timeout/retry recovery
    const handoff = fx.payables.handoffPaymentBatchToTreasury({
      batchId: batch.id,
      releaserId: 'releaser-1',
      entityId: 'default',
      ledgerId: fx.ledgerId,
    });
    assert.equal(handoff.status, 'pending');

    // Simulate timeout after Treasury commits on attempt 1, then retry on attempt 2
    let treasuryPaymentIdFirstAttempt = null;
    const firstDispatch = await fx.payables.dispatchPayablesTreasuryHandoffs({
      deliverFn: async (h) => {
        const accepted = fx.treasury.acceptPayablesHandoff({
          entityId: 'default',
          ledgerId: fx.ledgerId,
          payablesModuleGuid: fx.apGuid,
          sourceAccountId: fx.treasuryAccount.id,
          handoff: h,
        });
        treasuryPaymentIdFirstAttempt = accepted.treasuryPaymentId;
        throw new Error('Simulated network timeout after Treasury commit');
      },
    });
    assert.equal(firstDispatch.results[0].status, 'failed');

    const secondDispatch = await fx.payables.dispatchPayablesTreasuryHandoffs({
      deliverFn: async (h) => fx.treasury.acceptPayablesHandoff({
        entityId: 'default',
        ledgerId: fx.ledgerId,
        payablesModuleGuid: fx.apGuid,
        sourceAccountId: fx.treasuryAccount.id,
        handoff: h,
      }),
    });
    assert.equal(secondDispatch.results[0].status, 'handed_off');
    assert.equal(secondDispatch.results[0].treasuryPaymentId, treasuryPaymentIdFirstAttempt);

    // Verify Payables is HANDED_TO_TREASURY (not SETTLED)
    const batchAfterHandoff = fx.payablesDb.prepare('SELECT status FROM payables_payment_batches WHERE id = ?').get(batch.id);
    assert.equal(batchAfterHandoff.status, 'HANDED_TO_TREASURY');

    // 4. #590 External execution declaration + bank-evidenced settlement
    const execRes = fx.treasury.recordPayablesPaymentExecution({
      treasuryPaymentId: treasuryPaymentIdFirstAttempt,
      executionReference: 'NPP-20260315-777',
      executedBy: 'treasury-ops-1',
      executionRecordedAt: '2026-03-15T09:00:00Z',
    });
    assert.equal(execRes.status, 'EXECUTED');

    // Import outgoing bank statement line (-1500.00) and record outgoing PAYMENT tx
    const outStmt = fx.treasury.importStatementCsv({
      accountId: fx.treasuryAccount.id,
      fileName: 'bank-out-2026-03-15.csv',
      csvText: `external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description\nNPP-20260315-777,2026-03-15,2026-03-15,-150000,${fx.currency},PAYMENT,Acme Fleet Services Pty Ltd,Supplier payment\n`,
      importedBy: 'treasury-ops-1',
    });
    const outLines = fx.treasury.listStatementLines({ accountId: fx.treasuryAccount.id, importId: outStmt.importId });
    const outTx = fx.treasury.recordTransaction({
      accountId: fx.treasuryAccount.id,
      txnType: 'PAYMENT',
      amountCents: -150000,
      postedDate: '2026-03-15',
      valueDate: '2026-03-15',
      externalRef: 'NPP-20260315-777',
      counterpartyName: 'Acme Fleet Services Pty Ltd',
      description: 'Supplier payment',
    });

    // Self-approved match fails closed
    await assert.rejects(
      () => fx.treasury.settlePayablesPaymentWithBankEvidence({
        treasuryPaymentId: treasuryPaymentIdFirstAttempt,
        outgoingTransactionId: outTx.transactionId,
        statementImportId: outStmt.importId,
        statementLineId: outLines[0].statementLineId,
        matchDecisionId: 'md-1',
        matchPreparedBy: 'recon-1',
        matchApprovedBy: 'recon-1',
        booksEventPoster: async () => ({}),
      }),
      (err) => err.code === 'SOD_SELF_APPROVAL_FORBIDDEN'
    );

    const booksPoster = async (evt) => fx.ledgerEvents.processLedgerEvent({
      ...evt,
      actor: null,
      verifiedModuleProducer: true,
      sourceModuleGuid: fx.treasuryGuid,
    });

    const settled = await fx.treasury.settlePayablesPaymentWithBankEvidence({
      treasuryPaymentId: treasuryPaymentIdFirstAttempt,
      outgoingTransactionId: outTx.transactionId,
      statementImportId: outStmt.importId,
      statementLineId: outLines[0].statementLineId,
      matchDecisionId: 'md-1',
      matchPreparedBy: 'recon-1',
      matchApprovedBy: 'recon-approver-2',
      booksEventPoster: booksPoster,
    });
    assert.equal(settled.status, 'SETTLED');
    assert.ok(settled.booksLedgerEventId > 0);
    assert.ok(settled.booksJournalEntryId > 0);
    assert.ok(settled.booksSettlementRegisterId > 0);

    const apSettled = fx.payables.recordPaymentSettled({
      paymentBatchId: batch.id,
      paymentItemId: item.id,
      treasuryPaymentId: treasuryPaymentIdFirstAttempt,
      booksLedgerEventId: settled.booksLedgerEventId,
      booksJournalEntryId: settled.booksJournalEntryId,
      booksSettlementRegisterId: settled.booksSettlementRegisterId,
      entityId: 'default',
      ledgerId: fx.ledgerId,
    });
    assert.equal(apSettled.status, 'SETTLED');

    // 5. #597 Payables rejects return before Books acknowledgement
    assert.throws(
      () => fx.payables.recordSupplierPaymentReturn({
        idempotencyKey: 'premature-return',
        paymentBatchId: batch.id,
        paymentItemId: item.id,
        invoiceId: invoice.id,
        supplierId: supplier.id,
        amountCents: 150000,
        currency: fx.currency,
        treasuryPaymentId: treasuryPaymentIdFirstAttempt,
        treasuryReturnTransactionId: 999,
        booksReturnEventId: null,
        booksReturnJournalEntryId: null,
        booksReturnRegisterId: null,
        bankValueDate: '2026-03-18',
        postingDate: '',
        returnEvidenceSha256: 'a'.repeat(64),
      }),
      (err) => err.code === 'BOOKS_RETURN_ACKNOWLEDGEMENT_REQUIRED'
    );

    // 6. Bank-evidenced full return -> Books TREASURY_AP_PAYMENT_RETURNED -> Payables RETURNED & allocation released
    const retStmt = fx.treasury.importStatementCsv({
      accountId: fx.treasuryAccount.id,
      fileName: 'bank-ret-2026-03-18.csv',
      csvText: `external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description\nRET-20260318-777,2026-03-18,2026-03-18,150000,${fx.currency},RECEIPT,Acme Fleet Services Pty Ltd,Return supplier payment\n`,
      importedBy: 'treasury-ops-1',
    });
    const retLines = fx.treasury.listStatementLines({ accountId: fx.treasuryAccount.id, importId: retStmt.importId });
    const retTx = fx.treasury.recordTransaction({
      accountId: fx.treasuryAccount.id,
      txnType: 'RECEIPT',
      amountCents: 150000,
      postedDate: '2026-03-18',
      valueDate: '2026-03-18',
      externalRef: 'RET-20260318-777',
      counterpartyName: 'Acme Fleet Services Pty Ltd',
      description: 'Returned supplier payment',
    });

    const returnEnvelope = await fx.treasury.returnSettledPayablesPaymentWithBankEvidence({
      treasuryPaymentId: treasuryPaymentIdFirstAttempt,
      returnTransactionId: retTx.transactionId,
      statementImportId: retStmt.importId,
      statementLineId: retLines[0].statementLineId,
      matchDecisionId: 'md-ret-1',
      matchPreparedBy: 'recon-1',
      matchApprovedBy: 'recon-approver-2',
      booksEventPoster: booksPoster,
    });
    assert.ok(returnEnvelope.booksReturnEventId > 0);
    assert.ok(returnEnvelope.booksReturnJournalEntryId > 0);
    assert.ok(returnEnvelope.booksReturnRegisterId > 0);

    const apReturn = fx.payables.recordSupplierPaymentReturn(returnEnvelope);
    assert.equal(apReturn.status, 'RETURNED');
    assert.equal(apReturn.allocationReleased, true);
    assert.equal(apReturn.idempotentReplay, false);

    // Replay returns same outcome without double release
    const apReturnReplay = fx.payables.recordSupplierPaymentReturn(returnEnvelope);
    assert.equal(apReturnReplay.idempotentReplay, true);
    assert.equal(apReturnReplay.returnId, apReturn.returnId);

    // Original item remains terminal RETURNED (immutable history)
    const origItemRow = fx.payablesDb.prepare('SELECT status FROM payables_payment_items WHERE id = ?').get(item.id);
    assert.equal(origItemRow.status, 'RETURNED');

    // Replacement payment requires a NEW batch, NEW item ID, and fresh maker-checker approval
    const replacementBatch = fx.payables.createPaymentBatch({
      batchNumber: 'PAY-2026-002',
      paymentDate: '2026-03-20',
      paymentRail: 'NPP_OSKO',
      preparedBy: 'maker-2',
      ledgerId: fx.ledgerId,
    });
    const replacementItem = fx.payables.addPaymentItem({
      batchId: replacementBatch.id,
      invoiceId: invoice.id,
      createdBy: 'maker-2',
      ledgerId: fx.ledgerId,
    });
    assert.notEqual(replacementItem.id, item.id);
    assert.notEqual(replacementItem.idempotencyKey, item.idempotencyKey);
    fx.payables.submitPaymentBatchForApproval({ batchId: replacementBatch.id, actorId: 'maker-2', ledgerId: fx.ledgerId });
    const approvedReplacement = fx.payables.approvePaymentBatch({
      batchId: replacementBatch.id,
      approverId: 'approver-2',
      ledgerId: fx.ledgerId,
    });
    assert.equal(approvedReplacement.status, 'APPROVED');
  } finally {
    fx.cleanup();
  }
});
