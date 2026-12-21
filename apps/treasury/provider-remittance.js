import { withTransaction, utcNowIso } from '../../src/models/ledger/db.js';

export function ensureTreasuryRemittanceSchema(db) {
  const paymentColumns = new Set(db.prepare('PRAGMA table_info(treasury_payments)').all().map((column) => column.name));
  const outboxColumns = new Set(db.prepare('PRAGMA table_info(treasury_events_outbox)').all().map((column) => column.name));
  if (!outboxColumns.has('ledger_event_id')) db.exec('ALTER TABLE treasury_events_outbox ADD COLUMN ledger_event_id INTEGER;');
  if (!paymentColumns.has('released_by')) db.exec('ALTER TABLE treasury_payments ADD COLUMN released_by TEXT;');
  if (!paymentColumns.has('released_at')) db.exec('ALTER TABLE treasury_payments ADD COLUMN released_at TEXT;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS treasury_payment_release_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_id INTEGER NOT NULL REFERENCES treasury_payments(id) ON DELETE RESTRICT,
      from_status TEXT NOT NULL,
      to_status TEXT NOT NULL CHECK (to_status = 'RELEASED'),
      released_by TEXT NOT NULL,
      initiated_by TEXT NOT NULL,
      approved_by TEXT,
      released_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS treasury_payment_allocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_id INTEGER NOT NULL REFERENCES treasury_payments(id) ON DELETE RESTRICT,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL CHECK (ledger_id > 0),
      agreement_id TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      deed_id TEXT NOT NULL,
      component TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency TEXT NOT NULL,
      provider_reference TEXT NOT NULL DEFAULT '',
      invoice_reference TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (payment_id, agreement_id, deed_id, component, invoice_reference)
    );

    CREATE TABLE IF NOT EXISTS treasury_payment_bank_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_id INTEGER NOT NULL REFERENCES treasury_payments(id) ON DELETE RESTRICT,
      statement_line_id INTEGER NOT NULL UNIQUE REFERENCES treasury_statement_lines(id) ON DELETE RESTRICT,
      transaction_id INTEGER NOT NULL UNIQUE REFERENCES treasury_transactions(id) ON DELETE RESTRICT,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL CHECK (ledger_id > 0),
      linked_by TEXT NOT NULL,
      linked_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS treasury_provider_remittance_settlements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      allocation_id INTEGER NOT NULL REFERENCES treasury_payment_allocations(id) ON DELETE RESTRICT,
      payment_id INTEGER NOT NULL REFERENCES treasury_payments(id) ON DELETE RESTRICT,
      statement_line_id INTEGER NOT NULL REFERENCES treasury_statement_lines(id) ON DELETE RESTRICT,
      transaction_id INTEGER NOT NULL REFERENCES treasury_transactions(id) ON DELETE RESTRICT,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL CHECK (ledger_id > 0),
      settled_by TEXT NOT NULL,
      settled_at TEXT NOT NULL,
      outbox_id INTEGER NOT NULL UNIQUE REFERENCES treasury_provider_remittance_outbox(id) ON DELETE RESTRICT,
      UNIQUE (allocation_id, statement_line_id)
    );

    CREATE TABLE IF NOT EXISTS treasury_provider_remittance_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL UNIQUE,
      event_type TEXT NOT NULL CHECK (event_type = 'PROVIDER_REMITTANCE_ACKNOWLEDGED'),
      aggregate_id INTEGER NOT NULL,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL CHECK (ledger_id > 0),
      effective_date TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'failed', 'delivered', 'dead_letter')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_retry_at TEXT,
      last_error TEXT NOT NULL DEFAULT '',
      request_id TEXT NOT NULL DEFAULT '',
      leasing_inbox_event_id TEXT,
      claim_token TEXT,
      claim_expires_at TEXT,
      created_at TEXT NOT NULL,
      delivered_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_treasury_remittance_outbox_delivery
      ON treasury_provider_remittance_outbox(status, next_retry_at, claim_expires_at, id);
    CREATE INDEX IF NOT EXISTS idx_treasury_remittance_settlement_allocation
      ON treasury_provider_remittance_settlements(allocation_id, settled_at);
  `);

  const allocationColumns = new Set(db.prepare('PRAGMA table_info(treasury_payment_allocations)').all().map((column) => column.name));
  if (!allocationColumns.has('entity_id')) db.exec("ALTER TABLE treasury_payment_allocations ADD COLUMN entity_id TEXT NOT NULL DEFAULT 'default';");
  if (!allocationColumns.has('ledger_id')) db.exec('ALTER TABLE treasury_payment_allocations ADD COLUMN ledger_id INTEGER NOT NULL DEFAULT 1;');

  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_treasury_provider_remittance_outbox_identity_immutable
      BEFORE UPDATE OF idempotency_key, event_type, aggregate_id, entity_id, ledger_id, effective_date, payload_json, created_at
      ON treasury_provider_remittance_outbox
      BEGIN SELECT RAISE(ABORT, 'provider remittance outbox event identity is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payment_release_events_no_update
      BEFORE UPDATE ON treasury_payment_release_events
      BEGIN SELECT RAISE(ABORT, 'payment release audit evidence is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payment_release_events_no_delete
      BEFORE DELETE ON treasury_payment_release_events
      BEGIN SELECT RAISE(ABORT, 'payment release audit evidence is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payment_allocations_no_update
      BEFORE UPDATE ON treasury_payment_allocations
      BEGIN SELECT RAISE(ABORT, 'provider remittance allocation evidence is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payment_allocations_no_delete
      BEFORE DELETE ON treasury_payment_allocations
      BEGIN SELECT RAISE(ABORT, 'provider remittance allocation evidence is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payment_bank_links_no_update
      BEFORE UPDATE ON treasury_payment_bank_links
      BEGIN SELECT RAISE(ABORT, 'payment-to-bank evidence links are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_payment_bank_links_no_delete
      BEFORE DELETE ON treasury_payment_bank_links
      BEGIN SELECT RAISE(ABORT, 'payment-to-bank evidence links are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_provider_settlements_no_update
      BEFORE UPDATE ON treasury_provider_remittance_settlements
      BEGIN SELECT RAISE(ABORT, 'provider remittance settlement evidence is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS trg_treasury_provider_settlements_no_delete
      BEFORE DELETE ON treasury_provider_remittance_settlements
      BEGIN SELECT RAISE(ABORT, 'provider remittance settlement evidence is immutable'); END;
  `);
}

/**
 * Treasury-owned provider remittance evidence. This outbox is deliberately
 * separate from treasury_events_outbox, whose dispatcher posts to Books.
 */
export function createTreasuryRemittanceService(db, { TreasuryError }) {
  function allocatePayment({
    paymentId, agreementId, profileId, deedId, component, amountCents,
    currency, providerReference = '', invoiceReference, entityId, ledgerId, createdBy,
  } = {}) {
    const cleanAmount = Number(amountCents);
    const actor = String(createdBy || '').trim();
    const agreement = String(agreementId || '').trim();
    const profile = String(profileId || '').trim();
    const deed = String(deedId || '').trim();
    const cleanComponent = String(component || '').trim().toUpperCase();
    const invoice = String(invoiceReference || '').trim();
    if (!Number.isSafeInteger(Number(profileId)) || Number(profileId) <= 0 || !Number.isSafeInteger(Number(deedId)) || Number(deedId) <= 0) throw new TreasuryError('Profile and deed identifiers must be positive integer IDs.', 422, 'REMITTANCE_PROFILE_DEED_ID_INVALID');
    if (!Number.isSafeInteger(cleanAmount) || cleanAmount <= 0) throw new TreasuryError('Allocation amount must be a positive integer number of cents.', 400, 'REMITTANCE_ALLOCATION_AMOUNT_INVALID');
    const entity = String(entityId || '').trim();
    const ledger = Number(ledgerId);
    if (!actor || !agreement || !profile || !deed || !cleanComponent || !invoice) throw new TreasuryError('Agreement, profile, deed, component, invoice reference and actor are required.', 422, 'REMITTANCE_ALLOCATION_IDENTITY_REQUIRED');
    if (!entity || !Number.isSafeInteger(ledger) || ledger <= 0) throw new TreasuryError('Allocation requires an authenticated entity and positive ledger scope.', 403, 'REMITTANCE_ALLOCATION_CONTEXT_REQUIRED');
    return withTransaction(db, () => {
      const payment = db.prepare('SELECT id, status, amount_cents AS amountCents, currency, beneficiary_ref AS beneficiaryRef FROM treasury_payments WHERE id = ?').get(Number(paymentId));
      if (!payment) throw new TreasuryError('Treasury payment not found.', 404, 'PAYMENT_NOT_FOUND');
      if (!['APPROVED', 'RELEASED'].includes(payment.status)) throw new TreasuryError('Only an approved or released payment can be allocated.', 409, 'PAYMENT_NOT_APPROVED');
      const sourceAccount = db.prepare('SELECT currency FROM treasury_accounts WHERE id = (SELECT source_account_id FROM treasury_payments WHERE id = ?)').get(Number(paymentId));
      if (!sourceAccount || String(sourceAccount.currency).toUpperCase() !== String(payment.currency).toUpperCase()) throw new TreasuryError('Payment currency must match its Treasury source account currency.', 422, 'PAYMENT_SOURCE_CURRENCY_MISMATCH');
      const cleanCurrency = String(currency || payment.currency).trim().toUpperCase();
      if (cleanCurrency !== String(payment.currency).toUpperCase()) throw new TreasuryError('Allocation currency must match the payment currency.', 422, 'REMITTANCE_CURRENCY_MISMATCH');
      const cleanProvider = String(providerReference || '').trim();
      if (!cleanProvider) throw new TreasuryError('A stable provider reference is required for a remittance allocation.', 422, 'REMITTANCE_PROVIDER_REFERENCE_REQUIRED');
      const alreadyAllocated = Number(db.prepare('SELECT COALESCE(SUM(amount_cents),0) AS total FROM treasury_payment_allocations WHERE payment_id = ?').get(Number(paymentId)).total);
      if (alreadyAllocated + cleanAmount > Number(payment.amountCents)) throw new TreasuryError('Allocations cannot exceed the Treasury payment amount.', 409, 'PAYMENT_OVER_ALLOCATED');
      const info = db.prepare(`
        INSERT INTO treasury_payment_allocations
          (payment_id, entity_id, ledger_id, agreement_id, profile_id, deed_id, component, amount_cents, currency, provider_reference, invoice_reference, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(Number(paymentId), entity, ledger, agreement, profile, deed, cleanComponent, cleanAmount, cleanCurrency, cleanProvider, invoice, actor);
      return db.prepare('SELECT id, payment_id AS paymentId, entity_id AS entityId, ledger_id AS ledgerId, agreement_id AS agreementId, profile_id AS profileId, deed_id AS deedId, component, amount_cents AS amountCents, currency, provider_reference AS providerReference, invoice_reference AS invoiceReference, created_by AS createdBy, created_at AS createdAt FROM treasury_payment_allocations WHERE id = ?').get(Number(info.lastInsertRowid));
    });
  }

  function releasePayment({ paymentId, releasedBy } = {}) {
    const actor = String(releasedBy || '').trim();
    if (!actor) throw new TreasuryError('Payment releaser identity is required.', 400, 'PAYMENT_RELEASER_REQUIRED');
    return withTransaction(db, () => {
      const payment = db.prepare('SELECT id, status, initiated_by AS initiatedBy, approved_by AS approvedBy, self_attested AS selfAttested FROM treasury_payments WHERE id = ?').get(Number(paymentId));
      if (!payment) throw new TreasuryError('Treasury payment not found.', 404, 'PAYMENT_NOT_FOUND');
      if (payment.status !== 'APPROVED') throw new TreasuryError('Only an approved payment can be released.', 409, 'INVALID_PAYMENT_STATE');
      if (!Number(payment.selfAttested) && [payment.initiatedBy, payment.approvedBy].some((identity) => String(identity || '').toLowerCase() === actor.toLowerCase())) {
        throw new TreasuryError('Payment release must be performed by an actor distinct from the initiator and approver.', 403, 'SOD_PAYMENT_RELEASE_FORBIDDEN');
      }
      const now = utcNowIso();
      db.prepare("UPDATE treasury_payments SET status = 'RELEASED', released_by = ?, released_at = ?, updated_at = ? WHERE id = ? AND status = 'APPROVED'").run(actor, now, now, Number(paymentId));
      db.prepare("INSERT INTO treasury_payment_release_events (payment_id, from_status, to_status, released_by, initiated_by, approved_by, released_at) VALUES (?, 'APPROVED', 'RELEASED', ?, ?, ?, ?)").run(Number(paymentId), actor, payment.initiatedBy, payment.approvedBy, now);
      return db.prepare('SELECT id, status, released_by AS releasedBy, released_at AS releasedAt FROM treasury_payments WHERE id = ?').get(Number(paymentId));
    });
  }

  function settleProviderRemittance({
    allocationId, statementLineId, amountCents, entityId, ledgerId, settledBy,
  } = {}) {
    const amount = Number(amountCents);
    const entity = String(entityId || '').trim();
    const ledger = Number(ledgerId);
    const actor = String(settledBy || '').trim();
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new TreasuryError('Settlement amount must be positive integer cents.', 400, 'REMITTANCE_SETTLEMENT_AMOUNT_INVALID');
    if (!entity || !Number.isSafeInteger(ledger) || ledger <= 0 || !actor) throw new TreasuryError('Entity, positive ledger and settlement actor are required.', 403, 'REMITTANCE_SETTLEMENT_CONTEXT_REQUIRED');

    return withTransaction(db, () => {
      const allocation = db.prepare(`
        SELECT a.id, a.payment_id AS paymentId, a.agreement_id AS agreementId, a.profile_id AS profileId,
          a.deed_id AS deedId, a.component, a.amount_cents AS allocatedCents, a.currency,
          a.provider_reference AS providerReference, a.invoice_reference AS invoiceReference,
          a.entity_id AS allocationEntityId, a.ledger_id AS allocationLedgerId,
          p.status AS paymentStatus, p.beneficiary_ref AS beneficiaryRef, p.beneficiary_name AS beneficiaryName,
          p.amount_cents AS paymentAmountCents, p.book_id AS bookId,
          p.currency AS paymentCurrency, p.source_account_id AS sourceAccountId
        FROM treasury_payment_allocations a JOIN treasury_payments p ON p.id = a.payment_id
        WHERE a.id = ?
      `).get(Number(allocationId));
      if (!allocation) throw new TreasuryError('Payment allocation not found.', 404, 'REMITTANCE_ALLOCATION_NOT_FOUND');
      if (String(allocation.allocationEntityId) !== entity || Number(allocation.allocationLedgerId) !== ledger) throw new TreasuryError('Settlement entity and ledger must match the allocation scope.', 403, 'REMITTANCE_ALLOCATION_SCOPE_MISMATCH');
      const priorSettlement = db.prepare(`
        SELECT s.id AS settlementId, s.amount_cents AS amountCents, s.ledger_id AS ledgerId,
          s.entity_id AS entityId, s.outbox_id AS outboxId, o.idempotency_key AS idempotencyKey, o.status AS status
        FROM treasury_provider_remittance_settlements s
        JOIN treasury_provider_remittance_outbox o ON o.id = s.outbox_id
        WHERE s.allocation_id = ? AND s.statement_line_id = ?
      `).get(Number(allocationId), Number(statementLineId));
      if (priorSettlement) {
        if (Number(priorSettlement.amountCents) !== amount || Number(priorSettlement.ledgerId) !== ledger || String(priorSettlement.entityId) !== entity) {
          throw new TreasuryError('A repeated settlement must preserve the original amount and ledger identity.', 409, 'REMITTANCE_REPLAY_MISMATCH');
        }
        const settledTotal = Number(db.prepare('SELECT COALESCE(SUM(amount_cents),0) AS total FROM treasury_provider_remittance_settlements WHERE allocation_id = ?').get(Number(allocationId)).total);
        return {
          settlementId: Number(priorSettlement.settlementId), outboxId: Number(priorSettlement.outboxId),
          idempotencyKey: priorSettlement.idempotencyKey,
          eventType: 'PROVIDER_REMITTANCE_ACKNOWLEDGED',
          allocationId: Number(allocationId), paymentId: Number(allocation.paymentId),
          remittedAmountCents: amount,
          outstandingAllocationCents: Number(allocation.allocatedCents) - settledTotal,
          status: priorSettlement.status, idempotentReplay: true,
        };
      }
      if (allocation.paymentStatus !== 'RELEASED') throw new TreasuryError('Only a released payment can be acknowledged as remitted.', 409, 'PAYMENT_NOT_RELEASED');
      const line = db.prepare(`
        SELECT sl.id, sl.account_id AS accountId, sl.external_ref AS externalRef, sl.counterparty_name AS counterpartyName, sl.amount_cents AS amountCents,
          sl.posted_date AS postedDate, sl.value_date AS valueDate, sl.currency, sl.transaction_id AS transactionId,
          sl.status, t.txn_type AS txnType, t.amount_cents AS transactionAmountCents,
          t.external_ref AS transactionExternalRef, t.posted_date AS transactionPostedDate,
          t.value_date AS transactionValueDate, t.clearing_status AS clearingStatus,
          t.reconciliation_status AS reconciliationStatus, t.journal_entry_id AS journalEntryId,
          (SELECT o.ledger_event_id FROM treasury_events_outbox o WHERE o.aggregate_id = t.id AND o.event_type = 'TREASURY_TRANSFER_SETTLED' AND o.status = 'posted' AND o.ledger_event_id IS NOT NULL ORDER BY o.id DESC LIMIT 1) AS booksLedgerEventId,
          (SELECT o.journal_entry_id FROM treasury_events_outbox o WHERE o.aggregate_id = t.id AND o.event_type = 'TREASURY_TRANSFER_SETTLED' AND o.status = 'posted' AND o.journal_entry_id IS NOT NULL ORDER BY o.id DESC LIMIT 1) AS outboxJournalEntryId,
          sl.import_id AS statementImportId,
          si.file_sha256 AS statementFileSha256
        FROM treasury_statement_lines sl LEFT JOIN treasury_transactions t ON t.id = sl.transaction_id
        JOIN treasury_statement_imports si ON si.id = sl.import_id
        WHERE sl.id = ?
      `).get(Number(statementLineId));
      if (!line) throw new TreasuryError('Imported bank statement line not found.', 404, 'STATEMENT_LINE_NOT_FOUND');
      if (Number(line.accountId) !== Number(allocation.sourceAccountId)) throw new TreasuryError('Bank statement line belongs to a different source account.', 409, 'REMITTANCE_SOURCE_ACCOUNT_MISMATCH');
      if (line.status !== 'MATCHED' || line.txnType !== 'PAYMENT' || Number(line.amountCents) >= 0 ||
          Number(line.transactionAmountCents) !== Number(line.amountCents) ||
          line.transactionExternalRef !== line.externalRef || line.transactionPostedDate !== line.postedDate ||
          line.transactionValueDate !== line.valueDate || line.clearingStatus !== 'CLEARED' ||
          line.reconciliationStatus !== 'POSTED' || !Number.isSafeInteger(Number(line.journalEntryId)) || Number(line.journalEntryId) <= 0 ||
          !Number.isSafeInteger(Number(line.booksLedgerEventId)) || Number(line.booksLedgerEventId) <= 0 ||
          Number(line.outboxJournalEntryId) !== Number(line.journalEntryId)) {
        throw new TreasuryError('Only a matched, cleared negative payment transaction supported by imported bank evidence can acknowledge a provider remittance.', 409, 'REMITTANCE_BANK_EVIDENCE_REQUIRED');
      }
      if (String(line.currency).toUpperCase() !== String(allocation.currency).toUpperCase() ||
          String(allocation.paymentCurrency).toUpperCase() !== String(line.currency).toUpperCase()) {
        throw new TreasuryError('Bank statement, payment and allocation currencies must match.', 422, 'REMITTANCE_CURRENCY_MISMATCH');
      }
      const linePayment = db.prepare('SELECT payment_id AS paymentId FROM treasury_provider_remittance_settlements WHERE statement_line_id = ? LIMIT 1').get(Number(statementLineId));
      if (linePayment && Number(linePayment.paymentId) !== Number(allocation.paymentId)) throw new TreasuryError('One bank statement payment cannot settle allocations belonging to different Treasury payments.', 409, 'REMITTANCE_BANK_LINE_PAYMENT_MISMATCH');
      const bankAmount = Math.abs(Number(line.amountCents));
      const existingBankLink = db.prepare('SELECT id AS bankLinkId, payment_id AS paymentId, transaction_id AS transactionId, amount_cents AS amountCents, currency, entity_id AS entityId, ledger_id AS ledgerId FROM treasury_payment_bank_links WHERE statement_line_id = ?').get(Number(statementLineId));
      let bankLinkId = existingBankLink ? Number(existingBankLink.bankLinkId) : null;
      if (existingBankLink) {
        if (Number(existingBankLink.paymentId) !== Number(allocation.paymentId) ||
            Number(existingBankLink.transactionId) !== Number(line.transactionId) ||
            Number(existingBankLink.amountCents) !== bankAmount ||
            String(existingBankLink.currency).toUpperCase() !== String(line.currency).toUpperCase() ||
            String(existingBankLink.entityId) !== entity || Number(existingBankLink.ledgerId) !== ledger) {
          throw new TreasuryError('Bank statement line is already linked to a different payment or scope.', 409, 'REMITTANCE_BANK_LINE_PAYMENT_MISMATCH');
        }
      } else {
        const priorTransactionLink = db.prepare('SELECT payment_id AS paymentId FROM treasury_payment_bank_links WHERE transaction_id = ?').get(Number(line.transactionId));
        if (priorTransactionLink) throw new TreasuryError('Treasury transaction is already linked to a different payment.', 409, 'REMITTANCE_TRANSACTION_ALREADY_LINKED');
        const linkedTotal = Number(db.prepare('SELECT COALESCE(SUM(amount_cents),0) AS total FROM treasury_payment_bank_links WHERE payment_id = ?').get(Number(allocation.paymentId)).total);
        if (linkedTotal + bankAmount > Number(allocation.paymentAmountCents)) throw new TreasuryError('Bank-evidenced payment links exceed the approved Treasury payment amount.', 409, 'PAYMENT_BANK_LINK_OVER_ALLOCATED');
        const bankLink = db.prepare(`
          INSERT INTO treasury_payment_bank_links
            (payment_id, statement_line_id, transaction_id, amount_cents, currency, entity_id, ledger_id, linked_by, linked_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(Number(allocation.paymentId), Number(statementLineId), Number(line.transactionId), bankAmount, line.currency, entity, ledger, actor, utcNowIso());
        bankLinkId = Number(bankLink.lastInsertRowid);
      }
      const allocationSettled = Number(db.prepare('SELECT COALESCE(SUM(amount_cents),0) AS total FROM treasury_provider_remittance_settlements WHERE allocation_id = ?').get(Number(allocationId)).total);
      const lineSettled = Number(db.prepare('SELECT COALESCE(SUM(amount_cents),0) AS total FROM treasury_provider_remittance_settlements WHERE statement_line_id = ?').get(Number(statementLineId)).total);
      if (allocationSettled + amount > Number(allocation.allocatedCents)) throw new TreasuryError('Settlement exceeds the outstanding allocation amount.', 409, 'REMITTANCE_ALLOCATION_OVER_SETTLED');
      if (lineSettled + amount > bankAmount) throw new TreasuryError('Settlement allocations exceed the evidenced bank payment amount.', 409, 'REMITTANCE_BANK_LINE_OVER_ALLOCATED');
      const now = utcNowIso();
      const idempotencyKey = 'treasury-provider-remittance:v1:' + entity + ':' + ledger + ':' + Number(allocationId) + ':' + Number(statementLineId) + ':' + amount;
      const eventId = 'treasury-provider-remittance:' + Number(allocationId) + ':' + Number(statementLineId) + ':' + amount;
      const payload = {
        paymentId: Number(allocation.paymentId), allocationId: Number(allocationId),
        booksLedgerEventId: Number(line.booksLedgerEventId),
        journalEntryId: Number(line.journalEntryId),
        agreementId: allocation.agreementId, profileId: Number(allocation.profileId), deedId: Number(allocation.deedId),
        component: allocation.component, amountCents: amount, currency: allocation.currency,
        effectiveDate: line.valueDate, sourceReference: line.externalRef,
        providerReference: allocation.providerReference,
        invoiceReference: allocation.invoiceReference,
        evidence: {
          statementImportId: Number(line.statementImportId), statementFileSha256: line.statementFileSha256,
          paymentBankLinkId: bankLinkId, statementLineId: Number(statementLineId), treasuryTransactionId: Number(line.transactionId),
          bankAccountId: Number(line.accountId), bankCounterpartyName: line.counterpartyName, valueDate: line.valueDate,
        },
      };
      const envelope = {
        eventType: 'PROVIDER_REMITTANCE_ACKNOWLEDGED', schemaVersion: 1,
        producerModule: 'entry.treasury', eventId, idempotencyKey, payload,
      };
      const event = db.prepare(`
        INSERT INTO treasury_provider_remittance_outbox
          (idempotency_key, event_type, aggregate_id, entity_id, ledger_id, effective_date, payload_json, status, created_at)
        VALUES (?, 'PROVIDER_REMITTANCE_ACKNOWLEDGED', ?, ?, ?, ?, ?, 'pending', ?)
      `).run(idempotencyKey, Number(allocation.paymentId), entity, ledger, line.valueDate, JSON.stringify(envelope), now);
      const outboxId = Number(event.lastInsertRowid);
      const settlement = db.prepare(`
        INSERT INTO treasury_provider_remittance_settlements
          (allocation_id, payment_id, statement_line_id, transaction_id, amount_cents, currency, entity_id, ledger_id, settled_by, settled_at, outbox_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(Number(allocationId), Number(allocation.paymentId), Number(statementLineId), Number(line.transactionId), amount, allocation.currency, entity, ledger, actor, now, outboxId);
      const allocationOutstanding = Number(allocation.allocatedCents) - allocationSettled - amount;
      const bankLineOutstanding = bankAmount - lineSettled - amount;
      if (bankLineOutstanding === 0) {
        db.prepare("UPDATE treasury_statement_lines SET status = 'SETTLED' WHERE id = ? AND status = 'MATCHED'").run(Number(statementLineId));
      }
      const paymentTotals = db.prepare(`
        SELECT p.amount_cents AS paymentAmountCents,
          COALESCE((SELECT SUM(a.amount_cents) FROM treasury_payment_allocations a WHERE a.payment_id = p.id), 0) AS allocatedCents,
          COALESCE((SELECT SUM(s.amount_cents) FROM treasury_provider_remittance_settlements s WHERE s.payment_id = p.id), 0) AS settledCents
        FROM treasury_payments p WHERE p.id = ?
      `).get(Number(allocation.paymentId));
      if (Number(paymentTotals.allocatedCents) === Number(paymentTotals.paymentAmountCents) && Number(paymentTotals.settledCents) === Number(paymentTotals.paymentAmountCents)) {
        db.prepare("UPDATE treasury_payments SET status = 'SETTLED', updated_at = ? WHERE id = ? AND status = 'RELEASED'").run(now, Number(allocation.paymentId));
      }
      return {
        settlementId: Number(settlement.lastInsertRowid), outboxId,
        idempotencyKey, eventId, eventType: 'PROVIDER_REMITTANCE_ACKNOWLEDGED',
        allocationId: Number(allocationId), paymentId: Number(allocation.paymentId),
        remittedAmountCents: amount, outstandingAllocationCents: allocationOutstanding,
        bankLineOutstandingCents: bankLineOutstanding,
        status: 'pending',
      };
    });
  }

  function listProviderRemittances({ agreementId = null, paymentId = null, entityId = null, ledgerId = null } = {}) {
    const clauses = ['1 = 1']; const params = [];
    if (agreementId) { clauses.push('a.agreement_id = ?'); params.push(String(agreementId)); }
    if (ledgerId) { clauses.push('s.ledger_id = ?'); params.push(Number(ledgerId)); }
    if (paymentId) { clauses.push('s.payment_id = ?'); params.push(Number(paymentId)); }
    return db.prepare(`
      SELECT s.id AS settlementId, s.payment_id AS paymentId, s.allocation_id AS allocationId,
        a.entity_id AS allocationEntityId, a.ledger_id AS allocationLedgerId,
        a.agreement_id AS agreementId, a.profile_id AS profileId, a.deed_id AS deedId,
        a.component, s.amount_cents AS remittedAmountCents, s.currency,
        a.invoice_reference AS invoiceReference, s.statement_line_id AS statementLineId,
        s.transaction_id AS transactionId, s.entity_id AS entityId, s.ledger_id AS ledgerId,
        s.settled_by AS settledBy, s.settled_at AS settledAt,
        o.id AS outboxId, o.status AS deliveryStatus
      FROM treasury_provider_remittance_settlements s
      JOIN treasury_payment_allocations a ON a.id = s.allocation_id
      JOIN treasury_provider_remittance_outbox o ON o.id = s.outbox_id
      WHERE ${clauses.join(' AND ')} ORDER BY s.id
    `).all(...params);
  }

  return { allocatePayment, releasePayment, settleProviderRemittance, listProviderRemittances };
}
