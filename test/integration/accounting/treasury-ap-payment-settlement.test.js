import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { createLedgerEventsService } from '../../../src/models/accounting/ledger-events.js';
import { createPostingRulesService } from '../../../src/models/accounting/posting-rules.js';
import { validateControlAccountLines } from '../../../src/models/ledger/control-accounts.js';

const sha256 = (text) => crypto.createHash('sha256').update(String(text)).digest('hex');

function setupBooksFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ap-settlement-'));
  const dbPath = path.join(dir, 'books.db');
  const db = createDatabase(dbPath);
  const ledger = createLedger(db);
  const events = createLedgerEventsService(db, ledger);
  const postingRules = createPostingRulesService(db, ledger);

  const ledgerRow = ledger.resolveLedger(null);
  const ledgerId = Number(ledgerRow.id);
  const accounts = ledger.listAccounts(ledgerId);
  const apGuid = 'ap-mod-guid-0001';
  const treasuryGuid = 'tr-mod-guid-0001';

  let apAccount = accounts.find((a) => a.type === 'liability' && !a.isContra && /accounts payable/i.test(a.name));
  if (!apAccount) {
    apAccount = ledger.createAccount({
      ledgerId,
      code: '2100',
      name: 'Accounts Payable',
      type: 'liability',
      isControlAccount: true,
      ownerModuleKey: 'entry.books.ap',
      ownerModuleGuid: apGuid,
    });
  } else {
    db.prepare(
      'UPDATE accounts SET is_control_account = 1, is_active = 1, is_contra = 0, owner_module_key = ?, owner_module_guid = ? WHERE id = ?'
    ).run('entry.books.ap', apGuid, Number(apAccount.id));
  }

  let bankAccount = accounts.find((a) => a.type === 'asset' && !a.isContra && /bank|cash/i.test(a.name));
  if (!bankAccount) {
    bankAccount = ledger.createAccount({
      ledgerId,
      code: '1110',
      name: 'Operating Bank Account',
      type: 'asset',
      isControlAccount: true,
      ownerModuleKey: 'entry.treasury',
      ownerModuleGuid: treasuryGuid,
    });
  } else {
    db.prepare(
      'UPDATE accounts SET is_control_account = 1, is_active = 1, is_contra = 0, owner_module_key = ?, owner_module_guid = ? WHERE id = ?'
    ).run('entry.treasury', treasuryGuid, Number(bankAccount.id));
  }

  let expenseAccount = accounts.find((a) => a.type === 'expense' && !a.isContra && !a.isControlAccount);
  if (!expenseAccount) {
    expenseAccount = ledger.createAccount({
      ledgerId,
      code: '5100',
      name: 'Supplier Operating Expense',
      type: 'expense',
    });
  }

  // Register canonical #489 control-account role assignments
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO control_account_role_assignments
     (assignment_ref, ledger_id, role_id, account_id, scope_key, owner_module_key, owner_module_guid, effective_from, status, created_at)
     VALUES (?, ?, ?, ?, '', ?, ?, '2020-01-01', 'ACTIVE', ?)`
  ).run(`ap-role-${ledgerId}-${apAccount.id}`, ledgerId, 'books.ap.accounts_payable_control', Number(apAccount.id), 'entry.books.ap', apGuid, nowIso);
  db.prepare(
    `INSERT INTO control_account_role_assignments
     (assignment_ref, ledger_id, role_id, account_id, scope_key, owner_module_key, owner_module_guid, effective_from, status, created_at)
     VALUES (?, ?, ?, ?, '', ?, ?, '2020-01-01', 'ACTIVE', ?)`
  ).run(`tr-role-${ledgerId}-${bankAccount.id}`, ledgerId, 'treasury.cash_at_bank_control', Number(bankAccount.id), 'entry.treasury', treasuryGuid, nowIso);

  // Configure explicit PAYABLES_INVOICE_POSTED rule
  postingRules.upsertPostingRule({
    moduleKey: 'entry.books.ap',
    eventType: 'PAYABLES_INVOICE_POSTED',
    debitAccountId: Number(expenseAccount.id),
    creditAccountId: Number(apAccount.id),
    descriptionTemplate: 'Supplier invoice posted',
  }, ledgerId, 'test-admin');

  const cleanup = () => {
    try { db.close(); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return {
    db,
    ledger,
    events,
    postingRules,
    ledgerId,
    currency: String(ledgerRow.currency || 'AUD').toUpperCase(),
    apAccountId: Number(apAccount.id),
    bankAccountId: Number(bankAccount.id),
    expenseAccountId: Number(expenseAccount.id),
    apGuid,
    treasuryGuid,
    cleanup,
  };
}

function postSourceInvoice(fx, { invoiceId = 101, supplierId = 55, amountCents = 250000, date = '2026-03-10' } = {}) {
  return fx.events.processLedgerEvent({
    idempotencyKey: `ap-inv-${invoiceId}`,
    eventType: 'PAYABLES_INVOICE_POSTED',
    sourceSystem: 'entry.books.ap',
    entityId: 'default',
    ledgerId: fx.ledgerId,
    entryDate: date,
    description: `Supplier invoice #${invoiceId}`,
    externalRef: `INV-${invoiceId}`,
    actor: null,
    verifiedModuleProducer: true,
    sourceModuleGuid: fx.apGuid,
    payload: {
      invoiceId,
      supplierId,
      subtotalCents: amountCents,
      taxCents: 0,
      taxTreatment: 'NONE',
      amountCents,
    },
  });
}

function buildSettlementPayload(fx, invoiceAck, overrides = {}) {
  const amountCents = overrides.amountCents ?? 250000;
  const valueDate = overrides.valueDate ?? '2026-03-15';
  const base = {
    contractVersion: 1,
    bankGlAccountId: fx.bankAccountId,
    payables: {
      paymentBatchId: 10,
      paymentItemId: 20,
      invoiceId: 101,
      supplierId: 55,
      paymentItemIdempotencyKey: 'pay-item-20',
      handoffEventId: 'ap-handoff-evt-1',
      handoffPayloadSha256: sha256('handoff-1'),
    },
    booksInvoice: {
      ledgerEventId: invoiceAck.eventId,
      journalEntryId: invoiceAck.journalEntryId,
      amountCents,
      currency: fx.currency,
    },
    treasuryPayment: {
      paymentId: 300,
      treasuryAccountId: 7,
      executionReference: 'ABA-20260315-001',
      executionRecordedAt: '2026-03-14T10:00:00Z',
    },
    treasuryTransaction: {
      transactionId: 400,
      amountCents,
      currency: fx.currency,
      externalReference: 'ABA-20260315-001',
      valueDate,
    },
    statementEvidence: {
      statementImportId: 500,
      statementFileSha256: sha256('stmt-file-500'),
      sourceFormat: 'CSV',
      parserVersion: 'csv-v1',
      statementLineId: 600,
      lineNumber: 3,
      parsedRecordSha256: sha256('stmt-line-600'),
      signedAmountCents: -amountCents,
      currency: fx.currency,
      externalReference: 'ABA-20260315-001',
      valueDate,
    },
  };
  const payloadOverrides = { ...overrides };
  delete payloadOverrides.amountCents;
  delete payloadOverrides.valueDate;
  return {
    ...base,
    ...payloadOverrides,
    payables: { ...base.payables, ...(overrides.payables || {}) },
    booksInvoice: { ...base.booksInvoice, ...(overrides.booksInvoice || {}) },
    treasuryPayment: { ...base.treasuryPayment, ...(overrides.treasuryPayment || {}) },
    treasuryTransaction: { ...base.treasuryTransaction, ...(overrides.treasuryTransaction || {}) },
    statementEvidence: { ...base.statementEvidence, ...(overrides.statementEvidence || {}) },
  };
}

test('#592: narrow TREASURY_AP_PAYMENT_SETTLEMENT & RETURN authority enforces canonical roles, GUIDs and direction', () => {
  const fx = setupBooksFixture();
  try {
    // Valid AP settlement (Dr AP, Cr Bank) passes
    const okSettle = validateControlAccountLines(
      fx.db,
      {
        lines: [
          { accountId: fx.apAccountId, debitCents: 10000, creditCents: 0 },
          { accountId: fx.bankAccountId, debitCents: 0, creditCents: 10000 },
        ],
      },
      {
        channel: 'CROSS_MODULE_SETTLEMENT',
        moduleKey: 'entry.treasury',
        moduleGuid: fx.treasuryGuid,
        settlementContract: {
          kind: 'TREASURY_AP_PAYMENT_SETTLEMENT',
          ledgerId: fx.ledgerId,
          apControlAccountId: fx.apAccountId,
          apModuleGuid: fx.apGuid,
          bankAccountId: fx.bankAccountId,
          amountCents: 10000,
        },
      }
    );
    assert.equal(okSettle.sourceChannel, 'CROSS_MODULE_SETTLEMENT');
    assert.equal(okSettle.sourceModuleGuid, fx.treasuryGuid);

    // Reversed direction under SETTLEMENT fails closed
    assert.throws(
      () => validateControlAccountLines(
        fx.db,
        {
          lines: [
            { accountId: fx.bankAccountId, debitCents: 10000, creditCents: 0 },
            { accountId: fx.apAccountId, debitCents: 0, creditCents: 10000 },
          ],
        },
        {
          channel: 'CROSS_MODULE_SETTLEMENT',
          moduleKey: 'entry.treasury',
          moduleGuid: fx.treasuryGuid,
          settlementContract: {
            kind: 'TREASURY_AP_PAYMENT_SETTLEMENT',
            ledgerId: fx.ledgerId,
            apControlAccountId: fx.apAccountId,
            apModuleGuid: fx.apGuid,
            bankAccountId: fx.bankAccountId,
            amountCents: 10000,
          },
        }
      ),
      (err) => err.code === 'CROSS_MODULE_SETTLEMENT_FORBIDDEN'
    );

    // Wrong moduleKey (Payables trying to use cross-module settlement) fails closed
    assert.throws(
      () => validateControlAccountLines(
        fx.db,
        {
          lines: [
            { accountId: fx.apAccountId, debitCents: 10000, creditCents: 0 },
            { accountId: fx.bankAccountId, debitCents: 0, creditCents: 10000 },
          ],
        },
        {
          channel: 'CROSS_MODULE_SETTLEMENT',
          moduleKey: 'entry.books.ap',
          moduleGuid: fx.apGuid,
          settlementContract: {
            kind: 'TREASURY_AP_PAYMENT_SETTLEMENT',
            ledgerId: fx.ledgerId,
            apControlAccountId: fx.apAccountId,
            apModuleGuid: fx.apGuid,
            bankAccountId: fx.bankAccountId,
            amountCents: 10000,
          },
        }
      ),
      (err) => err.code === 'CROSS_MODULE_SETTLEMENT_FORBIDDEN'
    );

    // Wrong Treasury module GUID fails closed
    assert.throws(
      () => validateControlAccountLines(
        fx.db,
        {
          lines: [
            { accountId: fx.apAccountId, debitCents: 10000, creditCents: 0 },
            { accountId: fx.bankAccountId, debitCents: 0, creditCents: 10000 },
          ],
        },
        {
          channel: 'CROSS_MODULE_SETTLEMENT',
          moduleKey: 'entry.treasury',
          moduleGuid: 'wrong-treasury-guid',
          settlementContract: {
            kind: 'TREASURY_AP_PAYMENT_SETTLEMENT',
            ledgerId: fx.ledgerId,
            apControlAccountId: fx.apAccountId,
            apModuleGuid: fx.apGuid,
            bankAccountId: fx.bankAccountId,
            amountCents: 10000,
          },
        }
      ),
      (err) => err.code === 'CROSS_MODULE_SETTLEMENT_FORBIDDEN'
    );

    // Valid AP return (Dr Bank, Cr AP) passes
    const okReturn = validateControlAccountLines(
      fx.db,
      {
        lines: [
          { accountId: fx.bankAccountId, debitCents: 10000, creditCents: 0 },
          { accountId: fx.apAccountId, debitCents: 0, creditCents: 10000 },
        ],
      },
      {
        channel: 'CROSS_MODULE_SETTLEMENT',
        moduleKey: 'entry.treasury',
        moduleGuid: fx.treasuryGuid,
        settlementContract: {
          kind: 'TREASURY_AP_PAYMENT_RETURN',
          ledgerId: fx.ledgerId,
          apControlAccountId: fx.apAccountId,
          apModuleGuid: fx.apGuid,
          bankAccountId: fx.bankAccountId,
          amountCents: 10000,
        },
      }
    );
    assert.equal(okReturn.sourceChannel, 'CROSS_MODULE_SETTLEMENT');
  } finally {
    fx.cleanup();
  }
});

test('#593: TREASURY_AP_PAYMENT_SETTLED posts Dr AP / Cr Bank, enforces uniqueness, and supports idempotent replay', () => {
  const fx = setupBooksFixture();
  try {
    const invAck = postSourceInvoice(fx, { invoiceId: 101, supplierId: 55, amountCents: 250000 });
    const payload = buildSettlementPayload(fx, invAck);

    // Unsigned or wrong-producer attempt fails closed
    assert.throws(
      () => fx.events.processLedgerEvent({
        idempotencyKey: 'tr-ap-settle-untrusted',
        eventType: 'TREASURY_AP_PAYMENT_SETTLED',
        sourceSystem: 'entry.treasury',
        entityId: 'default',
        ledgerId: fx.ledgerId,
        entryDate: '2026-03-15',
        description: 'Untrusted settlement',
        verifiedModuleProducer: false,
        sourceModuleGuid: fx.treasuryGuid,
        payload,
      }),
      (err) => err.code === 'UNTRUSTED_EVENT_PRODUCER'
    );

    // Valid bank-evidenced settlement posts Dr AP / Cr Bank
    const settled = fx.events.processLedgerEvent({
      idempotencyKey: 'tr-ap-settle-1',
      eventType: 'TREASURY_AP_PAYMENT_SETTLED',
      sourceSystem: 'entry.treasury',
      entityId: 'default',
      ledgerId: fx.ledgerId,
      entryDate: '2026-03-15',
      description: 'Bank-evidenced supplier settlement',
      externalRef: 'ABA-20260315-001',
      actor: null,
      verifiedModuleProducer: true,
      sourceModuleGuid: fx.treasuryGuid,
      payload,
    });

    assert.equal(settled.status, 'posted');
    assert.equal(settled.idempotentReplay, false);
    assert.ok(settled.eventId > 0);
    assert.ok(settled.journalEntryId > 0);
    assert.ok(settled.settlementRegisterId > 0);

    const lines = fx.db.prepare('SELECT account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents FROM journal_lines WHERE entry_id = ? ORDER BY id').all(settled.journalEntryId).map((r) => ({ ...r }));
    assert.equal(lines.length, 2);
    assert.deepEqual(lines[0], { accountId: fx.apAccountId, debitCents: 250000, creditCents: 0 });
    assert.deepEqual(lines[1], { accountId: fx.bankAccountId, debitCents: 0, creditCents: 250000 });

    // Idempotent replay with same key & payload returns original IDs without creating a second journal
    const replay = fx.events.processLedgerEvent({
      idempotencyKey: 'tr-ap-settle-1',
      eventType: 'TREASURY_AP_PAYMENT_SETTLED',
      sourceSystem: 'entry.treasury',
      entityId: 'default',
      ledgerId: fx.ledgerId,
      entryDate: '2026-03-15',
      description: 'Bank-evidenced supplier settlement',
      externalRef: 'ABA-20260315-001',
      actor: null,
      verifiedModuleProducer: true,
      sourceModuleGuid: fx.treasuryGuid,
      payload,
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.eventId, settled.eventId);
    assert.equal(replay.journalEntryId, settled.journalEntryId);
    assert.equal(replay.settlementRegisterId, settled.settlementRegisterId);

    // Duplicate settlement with different idempotency key fails closed
    assert.throws(
      () => fx.events.processLedgerEvent({
        idempotencyKey: 'tr-ap-settle-dup',
        eventType: 'TREASURY_AP_PAYMENT_SETTLED',
        sourceSystem: 'entry.treasury',
        entityId: 'default',
        ledgerId: fx.ledgerId,
        entryDate: '2026-03-15',
        description: 'Duplicate settlement',
        verifiedModuleProducer: true,
        sourceModuleGuid: fx.treasuryGuid,
        payload,
      }),
      (err) => err.code === 'TREASURY_AP_SETTLEMENT_ALREADY_EXISTS'
    );
  } finally {
    fx.cleanup();
  }
});

test('#593/#594: TREASURY_AP_PAYMENT_RETURNED posts linked compensating Dr Bank / Cr AP and respects closed-period policy', () => {
  const fx = setupBooksFixture();
  try {
    const invAck = postSourceInvoice(fx, { invoiceId: 202, supplierId: 77, amountCents: 180000, date: '2026-01-10' });
    const settlePayload = buildSettlementPayload(fx, invAck, {
      amountCents: 180000,
      valueDate: '2026-01-15',
      payables: { paymentBatchId: 11, paymentItemId: 21, invoiceId: 202, supplierId: 77, paymentItemIdempotencyKey: 'pay-item-21' },
      treasuryPayment: { paymentId: 301 },
      treasuryTransaction: { transactionId: 401, valueDate: '2026-01-15' },
      statementEvidence: { statementImportId: 501, statementLineId: 601, valueDate: '2026-01-15', signedAmountCents: -180000 },
    });

    const settled = fx.events.processLedgerEvent({
      idempotencyKey: 'tr-ap-settle-202',
      eventType: 'TREASURY_AP_PAYMENT_SETTLED',
      sourceSystem: 'entry.treasury',
      entityId: 'default',
      ledgerId: fx.ledgerId,
      entryDate: '2026-01-15',
      description: 'Settlement for invoice 202',
      verifiedModuleProducer: true,
      sourceModuleGuid: fx.treasuryGuid,
      payload: settlePayload,
    });

    // Lock January 2026 and open February 2026
    fx.db.prepare(
      "INSERT INTO fiscal_periods (ledger_id, fiscal_year, period_number, label, start_date, end_date, status) VALUES (?, 2026, 7, '2026-01', '2026-01-01', '2026-01-31', 'closed')"
    ).run(fx.ledgerId);
    fx.db.prepare(
      "INSERT INTO fiscal_periods (ledger_id, fiscal_year, period_number, label, start_date, end_date, status) VALUES (?, 2026, 8, '2026-02', '2026-02-01', '2026-02-28', 'open')"
    ).run(fx.ledgerId);

    const returnPayload = {
      contractVersion: 1,
      originalSettlement: {
        treasuryEventId: 'tr-ap-settle-202',
        booksSettlementRegisterId: settled.settlementRegisterId,
        booksLedgerEventId: settled.eventId,
        booksJournalEntryId: settled.journalEntryId,
        payablesPaymentBatchId: 11,
        payablesPaymentItemId: 21,
        invoiceId: 202,
        supplierId: 77,
        treasuryPaymentId: 301,
        outgoingTreasuryTransactionId: 401,
        outgoingStatementImportId: 501,
        outgoingStatementLineId: 601,
      },
      returnEvidence: {
        treasuryReturnTransactionId: 901,
        statementImportId: 502,
        statementFileSha256: sha256('stmt-return-502'),
        sourceFormat: 'CSV',
        parserVersion: 'csv-v1',
        statementLineId: 602,
        lineNumber: 1,
        parsedRecordSha256: sha256('stmt-line-602'),
        signedAmountCents: 180000,
        currency: fx.currency,
        externalReference: 'RET-20260120-001',
        valueDate: '2026-01-20', // falls in CLOSED 2026-01 period!
        matchDecisionId: 'match-dec-901',
        matchApprovedBy: 'approver-2',
      },
    };

    // Partial return fails closed
    assert.throws(
      () => fx.events.processLedgerEvent({
        idempotencyKey: 'tr-ap-return-partial',
        eventType: 'TREASURY_AP_PAYMENT_RETURNED',
        sourceSystem: 'entry.treasury',
        entityId: 'default',
        ledgerId: fx.ledgerId,
        entryDate: '2026-01-20',
        description: 'Partial return should fail',
        verifiedModuleProducer: true,
        sourceModuleGuid: fx.treasuryGuid,
        payload: {
          ...returnPayload,
          returnEvidence: { ...returnPayload.returnEvidence, signedAmountCents: 100000 },
        },
      }),
      (err) => err.code === 'TREASURY_AP_RETURN_AMOUNT_MISMATCH'
    );

    // Full return posts in open 2026-02 period while preserving bankValueDate 2026-01-20
    const returned = fx.events.processLedgerEvent({
      idempotencyKey: 'tr-ap-return-202',
      eventType: 'TREASURY_AP_PAYMENT_RETURNED',
      sourceSystem: 'entry.treasury',
      entityId: 'default',
      ledgerId: fx.ledgerId,
      entryDate: '2026-01-20',
      description: 'Full bank return for invoice 202',
      verifiedModuleProducer: true,
      sourceModuleGuid: fx.treasuryGuid,
      payload: returnPayload,
    });

    assert.equal(returned.status, 'posted');
    assert.ok(returned.returnRegisterId > 0);
    assert.equal(returned.bankValueDate, '2026-01-20');
    assert.equal(returned.postingDate, '2026-02-01');

    const retLines = fx.db.prepare('SELECT account_id AS accountId, debit_cents AS debitCents, credit_cents AS creditCents FROM journal_lines WHERE entry_id = ? ORDER BY id').all(returned.journalEntryId).map((r) => ({ ...r }));
    assert.deepEqual(retLines, [
      { accountId: fx.bankAccountId, debitCents: 180000, creditCents: 0 },
      { accountId: fx.apAccountId, debitCents: 0, creditCents: 180000 },
    ]);

    // Original settlement journal remains immutable and unvoided
    const origJournal = fx.db.prepare('SELECT voided_by_entry_id FROM journal_entries WHERE id = ?').get(settled.journalEntryId);
    assert.equal(origJournal.voided_by_entry_id, null);

    // Second return for same settlement fails closed
    assert.throws(
      () => fx.events.processLedgerEvent({
        idempotencyKey: 'tr-ap-return-202-second',
        eventType: 'TREASURY_AP_PAYMENT_RETURNED',
        sourceSystem: 'entry.treasury',
        entityId: 'default',
        ledgerId: fx.ledgerId,
        entryDate: '2026-02-02',
        description: 'Duplicate return',
        verifiedModuleProducer: true,
        sourceModuleGuid: fx.treasuryGuid,
        payload: {
          ...returnPayload,
          returnEvidence: {
            ...returnPayload.returnEvidence,
            treasuryReturnTransactionId: 902,
            statementLineId: 603,
          },
        },
      }),
      (err) => err.code === 'TREASURY_AP_RETURN_ALREADY_EXISTS'
    );
  } finally {
    fx.cleanup();
  }
});
