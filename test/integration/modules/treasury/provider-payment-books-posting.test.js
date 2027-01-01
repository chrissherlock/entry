import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../../src/models/ledger/db.js';
import { createLedger } from '../../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../../src/models/accounting/ledger-events.js';
import { createPostingRulesService } from '../../../../src/models/accounting/posting-rules.js';
import { openTreasuryDatabase } from '../../../../apps/treasury/db.js';
import { createTreasuryService } from '../../../../apps/treasury/service.js';
import { dispatchTreasuryOutbox } from '../../../../apps/treasury/outbox-dispatcher.js';
import express from 'express';
import { createTreasuryApp } from '../../../../apps/treasury/app.js';
import { verifyModuleProvenanceHeader } from '../../../../packages/shared-config/index.js';

const TREASURY_GUID = '11111111-1111-4111-8111-111111111111';

function setupBooksFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-provider-payment-1133-'));
  const db = createDatabase(path.join(dir, 'books.db'));
  const ledger = createLedger(db);
  const events = createLedgerEventsService(db, ledger);
  const postingRules = createPostingRulesService(db, ledger);
  const ledgerRow = ledger.resolveLedger(null);
  const ledgerId = Number(ledgerRow.id);
  const currency = String(ledgerRow.currency || 'AUD').toUpperCase();
  const nowIso = new Date().toISOString();

  const bank = ledger.createAccount({
    ledgerId,
    code: '1110',
    name: 'Operating Bank Account',
    type: 'asset',
    isControlAccount: true,
    ownerModuleKey: 'entry.treasury',
    ownerModuleGuid: TREASURY_GUID,
  });
  db.prepare(
    `INSERT INTO control_account_role_assignments
     (assignment_ref, ledger_id, role_id, account_id, scope_key, owner_module_key, owner_module_guid, effective_from, status, created_at)
     VALUES (?, ?, 'treasury.cash_at_bank_control', ?, '', 'entry.treasury', ?, '2020-01-01', 'ACTIVE', ?)`
  ).run(`tr-role-${ledgerId}-${bank.id}`, ledgerId, Number(bank.id), TREASURY_GUID, nowIso);

  const debit = ledger.createAccount({
    ledgerId,
    code: '5100',
    name: 'Employee Vehicle Provider Clearing Expense',
    type: 'expense',
  });
  const payrollClearing = ledger.createAccount({
    ledgerId,
    code: '2210',
    name: 'Novated Pre-Tax Clearing Liability',
    type: 'liability',
    isControlAccount: true,
    ownerModuleKey: 'entry.pay',
  });
  const rogueControl = ledger.createAccount({
    ledgerId,
    code: '2299',
    name: 'Rogue Control Liability',
    type: 'liability',
    isControlAccount: true,
    ownerModuleKey: 'entry.stock',
  });
  postingRules.upsertPostingRule({
    moduleKey: 'entry.treasury',
    eventType: 'TREASURY_PROVIDER_PAYMENT_POSTED',
    debitAccountId: Number(debit.id),
    creditAccountId: Number(bank.id),
    descriptionTemplate: 'Provider payment posted',
  }, ledgerId, 'test-admin');

  t.after(() => {
    try { db.close(); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { db, ledger, events, postingRules, ledgerId, currency, bank, debit, payrollClearing, rogueControl };
}

function providerPayload(fx, overrides = {}) {
  const paymentId = overrides.paymentId ?? 101;
  const transactionId = overrides.transactionId ?? 501;
  const amountCents = overrides.amountCents ?? 12500;
  return {
    contractVersion: 1,
    paymentId,
    sourceAccountId: 7,
    bankGlAccountId: Number(fx.bank.id),
    transactionId,
    statementImportId: 21,
    statementFileSha256: 'a'.repeat(64),
    sourceFormat: 'CSV',
    parserVersion: '1',
    statementLineId: transactionId + 1000,
    lineNumber: 1,
    parsedRecordSha256: 'b'.repeat(64),
    externalReference: `BANK-PAY-${paymentId}`,
    signedAmountCents: -amountCents,
    amountCents,
    currency: overrides.currency ?? fx.currency,
    valueDate: '2027-01-02',
    postedDate: '2027-01-02',
    counterpartyName: 'Vehicle Financier',
    description: 'Provider payment',
    ...overrides,
  };
}

function bookEvent(fx, payload, overrides = {}) {
  return fx.events.processLedgerEvent({
    idempotencyKey: overrides.idempotencyKey || `provider-pay-${payload.paymentId}-v1`,
    eventType: 'TREASURY_PROVIDER_PAYMENT_POSTED',
    sourceSystem: overrides.sourceSystem || 'entry.treasury',
    sourceModuleGuid: TREASURY_GUID,
    entityId: 'default',
    ledgerId: fx.ledgerId,
    entryDate: '2027-01-02',
    description: 'Provider payment posted',
    externalRef: payload.externalReference,
    verifiedModuleProducer: overrides.verifiedModuleProducer ?? true,
    actor: null,
    payload,
  });
}

function journalLines(db, journalEntryId) {
  return db.prepare('SELECT account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents FROM journal_lines WHERE entry_id = ? ORDER BY id').all(journalEntryId).map((row) => ({
    accountId: Number(row.accountId),
    debitCents: Number(row.debitCents),
    creditCents: Number(row.creditCents),
  }));
}

test('#1133 AC-03.2: fixed Books receiver posts provider PAYMENT, enforces ownership and rejects duplicates', (t) => {
  const fx = setupBooksFixture(t);
  const payload = providerPayload(fx);
  const posted = bookEvent(fx, payload);
  assert.equal(posted.status, 'posted');
  assert.ok(posted.providerPaymentPostingId > 0);
  assert.deepEqual(journalLines(fx.db, posted.journalEntryId), [
    { accountId: Number(fx.debit.id), debitCents: 12500, creditCents: 0 },
    { accountId: Number(fx.bank.id), debitCents: 0, creditCents: 12500 },
  ]);
  const replay = bookEvent(fx, payload);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.journalEntryId, posted.journalEntryId);
  assert.equal(Number(fx.db.prepare('SELECT COUNT(*) AS count FROM treasury_provider_payment_postings').get().count), 1);

  assert.throws(
    () => bookEvent(fx, payload, { idempotencyKey: 'provider-pay-duplicate-different-key' }),
    (err) => err.code === 'TREASURY_PROVIDER_PAYMENT_ALREADY_POSTED' && err.status === 409
  );

  // Approved Payroll clearing control-account debit is allowed through the settlement contract.
  fx.postingRules.upsertPostingRule({
    moduleKey: 'entry.treasury',
    eventType: 'TREASURY_PROVIDER_PAYMENT_POSTED',
    debitAccountId: Number(fx.payrollClearing.id),
    creditAccountId: Number(fx.bank.id),
    descriptionTemplate: 'Provider payment posted',
  }, fx.ledgerId, 'test-admin');
  const payrollPosted = bookEvent(fx, providerPayload(fx, { paymentId: 102, transactionId: 502 }));
  assert.equal(payrollPosted.status, 'posted');
  assert.deepEqual(journalLines(fx.db, payrollPosted.journalEntryId), [
    { accountId: Number(fx.payrollClearing.id), debitCents: 12500, creditCents: 0 },
    { accountId: Number(fx.bank.id), debitCents: 0, creditCents: 12500 },
  ]);

  // Unapproved control-account debit cannot be configured or posted.
  assert.throws(
    () => fx.postingRules.upsertPostingRule({
      moduleKey: 'entry.treasury',
      eventType: 'TREASURY_PROVIDER_PAYMENT_POSTED',
      debitAccountId: Number(fx.rogueControl.id),
      creditAccountId: Number(fx.bank.id),
      descriptionTemplate: 'Provider payment posted',
    }, fx.ledgerId, 'test-admin'),
    (err) => err.code === 'CONTROL_ACCOUNT_OWNER_MISMATCH' && err.status === 403
  );
  fx.postingRules.upsertPostingRule({
    moduleKey: 'entry.treasury',
    eventType: 'TREASURY_PROVIDER_PAYMENT_POSTED',
    debitAccountId: Number(fx.debit.id),
    creditAccountId: Number(fx.bank.id),
    descriptionTemplate: 'Provider payment posted',
  }, fx.ledgerId, 'test-admin');
  assert.throws(
    () => bookEvent(fx, providerPayload(fx, { paymentId: 104, transactionId: 504, currency: 'USD' })),
    (err) => err.code === 'TREASURY_PROVIDER_PAYMENT_CURRENCY_MISMATCH' && err.status === 422
  );
  assert.throws(
    () => bookEvent(fx, providerPayload(fx, { paymentId: 105, transactionId: 505 }), { verifiedModuleProducer: false }),
    (err) => err.status === 403
  );
  assert.throws(
    () => bookEvent(fx, providerPayload(fx, { paymentId: 106, transactionId: 506, bankGlAccountId: 999999 })),
    (err) => err.code === 'TREASURY_PROVIDER_PAYMENT_BANK_ACCOUNT_INVALID' && err.status === 403
  );
  assert.throws(
    () => bookEvent(fx, { ...providerPayload(fx, { paymentId: 107, transactionId: 507 }), signedAmountCents: 12500 }),
    (err) => err.code === 'TREASURY_PROVIDER_PAYMENT_PAYLOAD_INVALID' && err.status === 422
  );
  fx.db.prepare("UPDATE posting_rules SET is_active = 0 WHERE event_type = 'treasury_provider_payment_posted'").run();
  assert.throws(
    () => bookEvent(fx, providerPayload(fx, { paymentId: 108, transactionId: 508 })),
    (err) => err.code === 'TREASURY_PROVIDER_PAYMENT_POSTING_RULE_REQUIRED' && err.status === 422
  );
});

function createReleasedPayment(service, account, { paymentSuffix, amountCents = 12500, reference }) {
  const payment = service.initiatePayment({
    sourceAccountId: account.id,
    beneficiaryName: 'Vehicle Financier',
    beneficiaryRef: 'FIN-REF-01',
    amountCents,
    currency: 'AUD',
    requestedValueDate: '2027-01-02',
    initiatedBy: 'treasury.maker',
    entityId: 'entity-1',
    ledgerId: 1,
  });
  service.allocatePayment({
    paymentId: payment.id,
    allocationId: `allocation-${paymentSuffix}`,
    entityId: 'entity-1',
    ledgerId: 1,
    agreementId: 'agreement-1133',
    profileId: 11,
    deedId: 21,
    componentType: 'LEASE_PAYMENT',
    amountCents,
    currency: 'AUD',
    providerName: 'Vehicle Financier',
    providerReference: 'FIN-REF-01',
    invoiceReference: `INV-${paymentSuffix}`,
    effectiveDate: '2027-01-02',
    sourceReference: `SRC-${paymentSuffix}`,
    evidence: { invoiceDocument: `DOC-${paymentSuffix}`, invoiceDigest: 'c'.repeat(64) },
    createdBy: 'treasury.maker',
  });
  service.approvePayment({ paymentId: payment.id, approverId: 'treasury.checker', entityId: 'entity-1', ledgerId: 1 });
  service.releasePayment({
    paymentId: payment.id,
    releasedBy: 'treasury.releaser',
    releaseReference: reference,
    entityId: 'entity-1',
    ledgerId: 1,
  });
  return payment;
}

test('#1133 AC-03.1 & AC-03.3: mounted-style producer paths emit provider PAYMENT event and persist real Books acknowledgements', async () => {
  const fx = setupBooksFixture({ after() {} });
  const treasuryDb = openTreasuryDatabase(':memory:');
  try {
    const treasury = createTreasuryService(treasuryDb);
    const account = treasury.createAccount({ name: 'Provider Payments', currency: 'AUD', glAccountId: Number(fx.bank.id) });
    const payment = createReleasedPayment(treasury, account, { paymentSuffix: 'auto', reference: 'BANK-PAY-AUTO' });
    const pending = treasury.recordTransaction({
      accountId: account.id,
      txnType: 'PAYMENT',
      amountCents: -12500,
      postedDate: '2027-01-02',
      valueDate: '2027-01-02',
      clearingStatus: 'PENDING',
      externalRef: 'BANK-PAY-AUTO',
      counterpartyName: 'Vehicle Financier',
      description: 'Provider remittance',
    });
    const imported = treasury.importStatementCsv({
      accountId: account.id,
      importedBy: 'bank-reconciler',
      entityId: 'entity-1',
      ledgerId: 1,
      csvText: [
        'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description',
        'BANK-PAY-AUTO,2027-01-02,2027-01-02,-12500,AUD,PAYMENT,"Vehicle Financier","Provider remittance"',
      ].join('\n'),
    });
    const line = treasury.listStatementLines({ importId: imported.importId })[0];
    const outbox = treasuryDb.prepare(
      "SELECT id, status, payload_json FROM treasury_events_outbox WHERE event_type = 'TREASURY_PROVIDER_PAYMENT_POSTED'"
    ).get();
    assert.ok(outbox);
    assert.equal(outbox.status, 'pending');
    const envelopePayload = JSON.parse(outbox.payload_json);
    assert.equal(envelopePayload.paymentId, payment.id);
    assert.equal(envelopePayload.transactionId, pending.transactionId);
    assert.equal(envelopePayload.signedAmountCents, -12500);
    assert.equal(envelopePayload.statementLineId, line.statementLineId);

    // Duplicate file import is rejected.
    assert.throws(() => treasury.importStatementCsv({
      accountId: account.id,
      importedBy: 'bank-reconciler',
      entityId: 'entity-1',
      ledgerId: 1,
      csvText: [
        'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description',
        'BANK-PAY-AUTO,2027-01-02,2027-01-02,-12500,AUD,PAYMENT,"Vehicle Financier","Provider remittance"',
      ].join('\n'),
    }), (err) => err.code === 'DUPLICATE_STATEMENT_IMPORT');

    // Simulate timeout after Books commit, then retry with same idempotency key.
    const forwardToBooks = async (url, options) => {
      const requestBody = JSON.parse(options.body);
      try {
        const provenanceHeader = options.headers['X-Entry-Provenance-Auth'];
        const verifiedProvenance = Boolean(requestBody.provenance) && verifyModuleProvenanceHeader(provenanceHeader, {
          moduleKey: requestBody.sourceSystem,
          moduleGuid: requestBody.sourceModuleGuid || '',
          idempotencyKey: options.headers['Idempotency-Key'],
          provenance: requestBody.provenance,
        });
        const result = fx.events.processLedgerEvent({
          ...requestBody,
          idempotencyKey: options.headers['Idempotency-Key'],
          verifiedModuleProducer: true,
          verifiedProvenance,
        });
        return { ok: true, status: 200, json: async () => ({ eventId: result.eventId, journalEntryId: result.journalEntryId }) };
      } catch (err) {
        return { ok: false, status: err.status || 500, json: async () => ({ error: err.message, code: err.code }) };
      }
    };
    let timeoutOnce = true;
    const timeoutThenCommit = async (url, options) => {
      const response = await forwardToBooks(url, options);
      if (timeoutOnce) {
        timeoutOnce = false;
        throw new Error('Simulated connection timeout after Books commit');
      }
      return response;
    };
    const firstDispatch = await dispatchTreasuryOutbox(treasuryDb, {
      erpBooksBaseUrl: 'http://books.test',
      moduleGuid: TREASURY_GUID,
      entityId: 'entity-1',
      ledgerId: 1,
      fetchImpl: timeoutThenCommit,
    });
    assert.equal(firstDispatch.failedCount ?? firstDispatch.failed, 1);
    const journalCountAfterTimeout = Number(fx.db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count);
    assert.equal(journalCountAfterTimeout, 1);
    treasuryDb.prepare(
      "UPDATE treasury_events_outbox SET next_retry_at = NULL, claim_token = NULL, claim_expires_at = NULL WHERE event_type = 'TREASURY_PROVIDER_PAYMENT_POSTED'"
    ).run();
    const retryDispatch = await dispatchTreasuryOutbox(treasuryDb, {
      erpBooksBaseUrl: 'http://books.test',
      moduleGuid: TREASURY_GUID,
      entityId: 'entity-1',
      ledgerId: 1,
      fetchImpl: timeoutThenCommit,
    });
    assert.equal(retryDispatch.postedCount ?? retryDispatch.posted, 1);
    assert.equal(Number(fx.db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count), 1);
    const postedTx = treasuryDb.prepare(
      'SELECT reconciliation_status AS status, books_ledger_event_id AS booksLedgerEventId, journal_entry_id AS journalEntryId FROM treasury_transactions WHERE id = ?'
    ).get(pending.transactionId);
    assert.equal(postedTx.status, 'POSTED');
    assert.ok(postedTx.booksLedgerEventId > 0);
    assert.ok(postedTx.journalEntryId > 0);
    const postingRow = fx.db.prepare('SELECT books_ledger_event_id AS booksLedgerEventId, journal_entry_id AS journalEntryId, amount_cents AS amountCents FROM treasury_provider_payment_postings').get();
    assert.equal(Number(postingRow.booksLedgerEventId), Number(postedTx.booksLedgerEventId));
    assert.equal(Number(postingRow.journalEntryId), Number(postedTx.journalEntryId));
    assert.equal(Number(postingRow.amountCents), 12500);

    // Dispatch is idempotent after acknowledgement.
    const duplicateDispatch = await dispatchTreasuryOutbox(treasuryDb, {
      erpBooksBaseUrl: 'http://books.test',
      moduleGuid: TREASURY_GUID,
      entityId: 'entity-1',
      ledgerId: 1,
      fetchImpl: forwardToBooks,
    });
    assert.equal(duplicateDispatch.dispatchedCount ?? duplicateDispatch.claimed ?? 0, 0);

    // Settlement consumes real acknowledgement identifiers and emits remittance evidence.
    const settlement = treasury.settleProviderRemittance({
      paymentId: payment.id,
      statementLineId: line.statementLineId,
      settledBy: 'treasury.reconciler',
      entityId: 'entity-1',
      ledgerId: 1,
    });
    assert.equal(settlement.allocations.length, 1);
    const settlementRow = treasuryDb.prepare(
      'SELECT books_ledger_event_id AS booksLedgerEventId, journal_entry_id AS journalEntryId FROM treasury_payment_settlements WHERE payment_id = ?'
    ).get(payment.id);
    assert.equal(Number(settlementRow.booksLedgerEventId), Number(postedTx.booksLedgerEventId));
    assert.equal(Number(settlementRow.journalEntryId), Number(postedTx.journalEntryId));
    const remittanceOutbox = treasuryDb.prepare(
      "SELECT payload_json FROM treasury_remittance_outbox WHERE event_type = 'PROVIDER_REMITTANCE_ACKNOWLEDGED'"
    ).get();
    const remittanceEnvelope = JSON.parse(remittanceOutbox.payload_json);
    assert.equal(remittanceEnvelope.payload.booksLedgerEventId, Number(postedTx.booksLedgerEventId));
    assert.equal(remittanceEnvelope.payload.journalEntryId, Number(postedTx.journalEntryId));

    // Manual match and create-from-line paths emit the same provider event type.
    const autoPayload = { ...providerPayload(fx), paymentId: payment.id, transactionId: pending.transactionId, statementImportId: imported.importId, statementLineId: line.statementLineId, externalReference: 'BANK-PAY-AUTO', amountCents: 12500 };
    assert.equal(JSON.parse(outbox.payload_json).paymentId, autoPayload.paymentId);

    // Manual match.
    const manualReference = 'BANK-PAY-MANUAL';
    const manualPayment = createReleasedPayment(treasury, account, { paymentSuffix: 'manual', reference: manualReference });
    const manualImport = treasury.importStatementCsv({
      accountId: account.id,
      importedBy: 'bank-reconciler',
      entityId: 'entity-1',
      ledgerId: 1,
      csvText: [
        'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description',
        `${manualReference},2027-01-04,2027-01-04,-12500,AUD,PAYMENT,"Vehicle Financier","Provider remittance manual"`,
      ].join('\n'),
    });
    const manualLine = treasury.listStatementLines({ importId: manualImport.importId })[0];
    const manualTx = treasury.recordTransaction({
      accountId: account.id,
      txnType: 'PAYMENT',
      amountCents: -12500,
      postedDate: '2027-01-04',
      valueDate: '2027-01-04',
      clearingStatus: 'PENDING',
      externalRef: manualReference,
      counterpartyName: 'Vehicle Financier',
      description: 'Provider remittance manual',
    });
    const manualMatch = treasury.matchStatementLine({
      statementLineId: manualLine.statementLineId,
      transactionId: manualTx.transactionId,
      matchedBy: 'bank-reconciler',
      entityId: 'entity-1',
      ledgerId: 1,
    });
    assert.ok(manualMatch.outboxEvent?.outboxEventId > 0);
    const manualOutbox = treasuryDb.prepare("SELECT payload_json FROM treasury_events_outbox WHERE event_type = 'TREASURY_PROVIDER_PAYMENT_POSTED' AND aggregate_id = ?").get(manualTx.transactionId);
    assert.equal(JSON.parse(manualOutbox.payload_json).paymentId, manualPayment.id);

    // Create-from-line.
    const createReference = 'BANK-PAY-CREATE';
    const createPayment = createReleasedPayment(treasury, account, { paymentSuffix: 'create', reference: createReference });
    const createImport = treasury.importStatementCsv({
      accountId: account.id,
      importedBy: 'bank-reconciler',
      entityId: 'entity-1',
      ledgerId: 1,
      csvText: [
        'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description',
        `${createReference},2027-01-05,2027-01-05,-12500,AUD,PAYMENT,"Vehicle Financier","Provider remittance create"`,
      ].join('\n'),
    });
    const createLine = treasury.listStatementLines({ importId: createImport.importId })[0];
    const created = treasury.createTransactionFromStatementLine({
      statementLineId: createLine.statementLineId,
      createdBy: 'bank-reconciler',
      entityId: 'entity-1',
      ledgerId: 1,
    });
    assert.ok(created.outboxEvent?.outboxEventId > 0);
    const createOutbox = treasuryDb.prepare("SELECT payload_json FROM treasury_events_outbox WHERE event_type = 'TREASURY_PROVIDER_PAYMENT_POSTED' AND aggregate_id = ?").get(created.transactionId);
    assert.equal(JSON.parse(createOutbox.payload_json).paymentId, createPayment.id);
  } finally {
    treasuryDb.close();
    fx.db.close();
  }
});

test('#1133 AC-03.3: mounted Treasury statement import route emits scoped provider PAYMENT event', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-provider-mounted-1133-'));
  const dbPath = path.join(dir, 'apps', 'treasury', 'default.db');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const seedDb = openTreasuryDatabase(dbPath);
  try {
    const treasury = createTreasuryService(seedDb);
    const account = treasury.createAccount({ name: 'Provider Payments', currency: 'AUD', glAccountId: 77 });
    const payment = createReleasedPayment(treasury, account, { paymentSuffix: 'mounted', reference: 'BANK-PAY-MOUNTED' });
    treasury.recordTransaction({
      accountId: account.id,
      txnType: 'PAYMENT',
      amountCents: -12500,
      postedDate: '2027-01-06',
      valueDate: '2027-01-06',
      clearingStatus: 'PENDING',
      externalRef: 'BANK-PAY-MOUNTED',
      counterpartyName: 'Vehicle Financier',
      description: 'Mounted provider remittance',
    });
    const router = createTreasuryApp({
      express,
      dataDir: dir,
      resolveSystemSlug: () => 'default',
      getLedgerId: () => 1,
      requireAuth: (req, _res, next) => {
        req.user = { id: 9, username: 'treasury.operator', role: 'treasury_operator' };
        next();
      },
      requireAppAccess: () => (_req, _res, next) => next(),
      requireSubrole: () => (_req, _res, next) => next(),
      resolveModuleGuid: () => TREASURY_GUID,
    });
    const app = express();
    app.use(express.json());
    app.use('/treasury', router);
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const response = await fetch(`${base}/treasury/api/v1/statements/import-csv`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          'X-Entity-Id': 'entity-1',
          'X-Ledger-Id': '1',
        },
        body: JSON.stringify({
          accountId: account.id,
          fileName: 'provider-mounted.csv',
          csvText: [
            'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description',
            'BANK-PAY-MOUNTED,2027-01-06,2027-01-06,-12500,AUD,PAYMENT,"Vehicle Financier","Mounted provider remittance"',
          ].join('\n'),
        }),
      });
      assert.equal(response.status, 201, await response.clone().text());
      const outbox = seedDb.prepare(
        "SELECT id, entity_id AS entityId, ledger_id AS ledgerId, payload_json FROM treasury_events_outbox WHERE event_type = 'TREASURY_PROVIDER_PAYMENT_POSTED'"
      ).get();
      assert.ok(outbox);
      assert.equal(outbox.entityId, 'entity-1');
      assert.equal(outbox.ledgerId, 1);
      const payload = JSON.parse(outbox.payload_json);
      assert.equal(payload.paymentId, payment.id);
      assert.equal(payload.bankGlAccountId, 77);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      router.closeAll();
    }
  } finally {
    seedDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
