/**
 * Entry.Treasury Core Domain Service (`apps/treasury/service.js`).
 *
 * Manages bank/cash accounts, value-dated transactions, three-tier balances
 * (Ledger, Cleared, Float), authoritative daily cleared balance feeds for
 * `Entry.Loan` 100% offset accounts, virtual sinking-fund buckets, dual-control
 * payment approvals, short-term cash forecasting, and outbox events.
 */

import crypto from 'node:crypto';
import { withTransaction, utcNowIso, serializeCurrentTraceContext } from '../../packages/shared-runtime/index.js';
import { attachOutboxProvenance } from '../../packages/shared-outbox/index.js';
import { parseTreasuryStatementCsv, TreasuryStatementCsvError } from './statement-csv.js';

export class TreasuryError extends Error {
  constructor(message, status = 400, code = 'TREASURY_ERROR', details = null) {
    super(message);
    this.name = 'TreasuryError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function createTreasuryService(db) {
  function getAccount(accountId) {
    return (
      db
        .prepare(`
          SELECT id, book_id AS bookId, institution_id AS institutionId,
                 account_number_masked AS accountNumberMasked, name,
                 profile_type AS profileType, account_type AS accountType,
                 currency, gl_account_id AS glAccountId,
                 ledger_balance_cents AS ledgerBalanceCents,
                 cleared_balance_cents AS clearedBalanceCents,
                 float_cents AS floatCents,
                 overdraft_limit_cents AS overdraftLimitCents,
                 status, created_at AS createdAt, updated_at AS updatedAt
          FROM treasury_accounts WHERE id = ?
        `)
        .get(Number(accountId)) || null
    );
  }

  function listAccounts({ bookId = null, accountType = null } = {}) {
    const clauses = ['1 = 1'];
    const params = [];
    if (bookId) {
      clauses.push('book_id = ?');
      params.push(String(bookId));
    }
    if (accountType) {
      clauses.push('account_type = ?');
      params.push(String(accountType).toUpperCase());
    }
    return db
      .prepare(`
        SELECT id, book_id AS bookId, institution_id AS institutionId,
               account_number_masked AS accountNumberMasked, name,
               profile_type AS profileType, account_type AS accountType,
               currency, gl_account_id AS glAccountId,
               ledger_balance_cents AS ledgerBalanceCents,
               cleared_balance_cents AS clearedBalanceCents,
               float_cents AS floatCents,
               overdraft_limit_cents AS overdraftLimitCents,
               status
        FROM treasury_accounts
        WHERE ${clauses.join(' AND ')}
        ORDER BY id ASC
      `)
      .all(...params);
  }

  function createAccount({
    bookId = 'default',
    name,
    accountNumberMasked = '',
    profileType = 'BUSINESS',
    accountType = 'OPERATING_TRANSACTION',
    currency = 'AUD',
    glAccountId = null,
    overdraftLimitCents = 0,
    openingBalanceCents = 0,
    openingDate = utcNowIso().slice(0, 10),
  } = {}) {
    if (!String(name || '').trim()) {
      throw new TreasuryError('Account name is required.', 400, 'ACCOUNT_NAME_REQUIRED');
    }
    const now = utcNowIso();
    const info = db
      .prepare(`
        INSERT INTO treasury_accounts (
          book_id, account_number_masked, name, profile_type, account_type,
          currency, gl_account_id, overdraft_limit_cents, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        String(bookId),
        String(accountNumberMasked || ''),
        String(name).trim(),
        String(profileType || 'BUSINESS').toUpperCase(),
        String(accountType || 'OPERATING_TRANSACTION').toUpperCase(),
        String(currency || 'AUD').toUpperCase(),
        glAccountId ? Number(glAccountId) : null,
        Math.max(0, Math.round(Number(overdraftLimitCents || 0))),
        now,
        now
      );
    const id = Number(info.lastInsertRowid);
    if (Number(openingBalanceCents || 0) !== 0) {
      recordTransaction({
        accountId: id,
        txnType: 'OPENING',
        amountCents: Math.round(Number(openingBalanceCents)),
        postedDate: openingDate,
        valueDate: openingDate,
        clearingStatus: 'CLEARED',
        allowCleared: true,
        description: 'Opening balance',
      });
    }
    return getAccount(id);
  }

  /**
   * Recompute three-tier balances (Ledger, Cleared, Float = Ledger - Cleared)
   * and materialize `treasury_daily_balances` up through `asOfDate`.
   */
  function recomputeAccountBalances(accountId, asOfDate = null) {
    const acct = getAccount(accountId);
    if (!acct) throw new TreasuryError(`Treasury account #${accountId} not found.`, 404, 'ACCOUNT_NOT_FOUND');

    const txs = db
      .prepare(`
        SELECT id, amount_cents AS amountCents, posted_date AS postedDate,
               value_date AS valueDate, clearing_status AS clearingStatus
        FROM treasury_transactions
        WHERE account_id = ? AND clearing_status != 'RETURNED'
        ORDER BY value_date ASC, posted_date ASC, id ASC
      `)
      .all(Number(accountId));

    let ledgerTotal = 0;
    let clearedTotal = 0;
    const datesSet = new Set();

    for (const tx of txs) {
      ledgerTotal += Number(tx.amountCents);
      if (tx.clearingStatus === 'CLEARED') {
        clearedTotal += Number(tx.amountCents);
      }
      datesSet.add(tx.postedDate);
      datesSet.add(tx.valueDate);
    }
    if (asOfDate) datesSet.add(String(asOfDate).slice(0, 10));

    const floatCents = ledgerTotal - clearedTotal;
    db.prepare(`
      UPDATE treasury_accounts
      SET ledger_balance_cents = ?, cleared_balance_cents = ?, float_cents = ?, updated_at = ?
      WHERE id = ?
    `).run(ledgerTotal, clearedTotal, floatCents, utcNowIso(), Number(accountId));

    // Materialize value-dated daily balances (authoritative feed for Entry.Loan offset engine)
    const sortedDates = [...datesSet].sort();
    const upsertDaily = db.prepare(`
      INSERT INTO treasury_daily_balances (
        account_id, balance_date, opening_cleared_cents,
        closing_ledger_cents, closing_cleared_cents, closing_float_cents
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(account_id, balance_date) DO UPDATE SET
        opening_cleared_cents = excluded.opening_cleared_cents,
        closing_ledger_cents = excluded.closing_ledger_cents,
        closing_cleared_cents = excluded.closing_cleared_cents,
        closing_float_cents = excluded.closing_float_cents
    `);

    let prevCleared = 0;
    for (const d of sortedDates) {
      let dayLedger = 0;
      let dayCleared = 0;
      for (const tx of txs) {
        if (tx.postedDate <= d) dayLedger += Number(tx.amountCents);
        if (tx.clearingStatus === 'CLEARED' && tx.valueDate <= d) dayCleared += Number(tx.amountCents);
      }
      upsertDaily.run(Number(accountId), d, prevCleared, dayLedger, dayCleared, dayLedger - dayCleared);
      prevCleared = dayCleared;
    }

    return getAccount(accountId);
  }

  function recordTransaction({
    accountId,
    txnType = 'RECEIPT',
    amountCents,
    postedDate,
    valueDate = null,
    clearingStatus = 'PENDING',
    allowCleared = false,
    externalRef = '',
    counterpartyName = '',
    description = '',
    emitOutboxEvent = false,
    entityId = 'default',
    ledgerId = 1,
    debitAccountId = null,
    creditAccountId = null,
  } = {}) {
    const acct = getAccount(accountId);
    if (!acct) throw new TreasuryError(`Treasury account #${accountId} not found.`, 404, 'ACCOUNT_NOT_FOUND');
    const cleanAmt = Math.round(Number(amountCents || 0));
    if (cleanAmt === 0) throw new TreasuryError('Transaction amountCents must be non-zero.', 400, 'INVALID_AMOUNT');
    const cleanPosted = String(postedDate || utcNowIso().slice(0, 10)).slice(0, 10);
    const cleanValue = String(valueDate || cleanPosted).slice(0, 10);
    const cleanType = String(txnType || 'RECEIPT').toUpperCase();
    const cleanStatus = String(clearingStatus || 'PENDING').toUpperCase();
    if (cleanStatus !== 'PENDING' && !allowCleared) {
      throw new TreasuryError('A caller cannot assert a bank clearing state; only imported statement evidence can move a transaction out of PENDING.', 403, 'BANK_EVIDENCE_REQUIRED');
    }
    if (emitOutboxEvent && !allowCleared) {
      throw new TreasuryError('Treasury bank events can only be emitted from trusted, bank-evidenced workflows.', 403, 'BANK_EVIDENCE_REQUIRED');
    }

    return withTransaction(db, () => {
      const info = db
        .prepare(`
          INSERT INTO treasury_transactions (
            account_id, external_ref, txn_type, amount_cents, posted_date, value_date,
            clearing_status, counterparty_name, description
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          Number(accountId),
          String(externalRef || ''),
          cleanType,
          cleanAmt,
          cleanPosted,
          cleanValue,
          cleanStatus,
          String(counterpartyName || ''),
          String(description || '')
        );
      const txId = Number(info.lastInsertRowid);
      const updatedAcct = recomputeAccountBalances(accountId, cleanValue);

      let outboxEvent = null;
      if (emitOutboxEvent) {
        const eventTypeMap = {
          OPENING: 'TREASURY_OPENING_RECORDED',
          FEE: 'TREASURY_BANK_FEE_POSTED',
          INTEREST_CREDIT: 'TREASURY_INTEREST_EARNED',
          TRANSFER_OUT: 'TREASURY_TRANSFER_SETTLED',
          TRANSFER_IN: 'TREASURY_TRANSFER_SETTLED',
          SWEEP: 'TREASURY_TRANSFER_SETTLED',
        };
        const evType = eventTypeMap[cleanType] || 'TREASURY_TRANSFER_SETTLED';
        outboxEvent = enqueueOutboxEvent({
          eventType: evType,
          aggregateId: txId,
          entityId,
          ledgerId,
          effectiveDate: cleanValue,
          externalRef: externalRef || `TRTX-${txId}`,
          description: description || `${cleanType} on ${acct.name}`,
          payload: {
            accountId: acct.id,
            transactionId: txId,
            amountCents: Math.abs(cleanAmt),
            ...(debitAccountId ? { debitAccountId: Number(debitAccountId) } : {}),
            ...(creditAccountId ? { creditAccountId: Number(creditAccountId) } : {}),
          },
        });
      }

      return {
        transactionId: txId,
        account: updatedAcct,
        outboxEvent,
      };
    });
  }


  function isDateOnly(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
    const date = new Date(String(value) + 'T00:00:00.000Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }

  function importStatementCsv({ accountId, fileName = 'statement.csv', csvText, importedBy = 'system', entityId = 'default', ledgerId = 1 } = {}) {
    const acct = getAccount(accountId);
    if (!acct) throw new TreasuryError('Treasury account #' + accountId + ' not found.', 404, 'ACCOUNT_NOT_FOUND');
    if (String(acct.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') throw new TreasuryError('Inactive Treasury accounts cannot import bank statements.', 409, 'TREASURY_ACCOUNT_INACTIVE');
    let rows;
    try {
      rows = parseTreasuryStatementCsv(csvText);
    } catch (err) {
      if (err instanceof TreasuryStatementCsvError) {
        const status = err.code === 'STATEMENT_CSV_TOO_LARGE' ? 413 : err.code === 'STATEMENT_CSV_REQUIRED' ? 400 : 422;
        throw new TreasuryError(err.message, status, err.code, err.details || null);
      }
      throw err;
    }
    const fileSha256 = crypto.createHash('sha256').update(csvText, 'utf8').digest('hex');
    const cleanFileName = String(fileName || 'statement.csv').split(/[\\\\/]/).pop().slice(0, 180) || 'statement.csv';
    const cleanImportedBy = String(importedBy || '').trim().slice(0, 120);
    if (!cleanImportedBy) throw new TreasuryError('Statement import actor is required.', 400, 'STATEMENT_IMPORT_ACTOR_REQUIRED');

    const allowedTypes = new Set(['RECEIPT', 'PAYMENT', 'TRANSFER_IN', 'TRANSFER_OUT', 'SWEEP', 'FEE', 'INTEREST_CREDIT', 'INTEREST_DEBIT', 'FX_SETTLEMENT']);
    const positiveTypes = new Set(['RECEIPT', 'TRANSFER_IN', 'INTEREST_CREDIT']);
    const negativeTypes = new Set(['PAYMENT', 'TRANSFER_OUT', 'FEE', 'INTEREST_DEBIT']);
    const seenRefs = new Set();
    for (const row of rows) {
      const amount = Number(row.amountCents);
      if (!row.externalRef || row.externalRef.length > 160) {
        throw new TreasuryError('CSV row ' + row.lineNumber + ': external_ref is required (maximum 160 characters).', 422, 'STATEMENT_ROW_INVALID', { rowNumber: row.lineNumber });
      }
      if (seenRefs.has(row.externalRef)) {
        throw new TreasuryError('CSV row ' + row.lineNumber + ': duplicate external_ref "' + row.externalRef + '" in this statement.', 422, 'STATEMENT_DUPLICATE_LINE', { rowNumber: row.lineNumber, externalRef: row.externalRef });
      }
      seenRefs.add(row.externalRef);
      if (!isDateOnly(row.postedDate) || !isDateOnly(row.valueDate)) {
        throw new TreasuryError('CSV row ' + row.lineNumber + ': posted_date and value_date must be valid YYYY-MM-DD dates.', 422, 'STATEMENT_ROW_INVALID', { rowNumber: row.lineNumber });
      }
      if (!/^-?\d+$/.test(row.amountCents) || !Number.isSafeInteger(amount) || amount === 0 || !allowedTypes.has(row.txnType)) {
        throw new TreasuryError('CSV row ' + row.lineNumber + ': amount_cents or txn_type is invalid.', 422, 'STATEMENT_ROW_INVALID', { rowNumber: row.lineNumber, txnType: row.txnType });
      }
      if ((positiveTypes.has(row.txnType) && amount < 0) || (negativeTypes.has(row.txnType) && amount > 0)) {
        throw new TreasuryError('CSV row ' + row.lineNumber + ': amount sign is inconsistent with txn_type "' + row.txnType + '".', 422, 'STATEMENT_ROW_INVALID', { rowNumber: row.lineNumber, txnType: row.txnType });
      }
      if (!/^[A-Z]{3}$/.test(row.currency) || row.currency !== acct.currency) {
        throw new TreasuryError('CSV row ' + row.lineNumber + ': currency must match Treasury account currency ' + acct.currency + '.', 422, 'STATEMENT_CURRENCY_MISMATCH', { rowNumber: row.lineNumber, expectedCurrency: acct.currency, actualCurrency: row.currency });
      }
    }

    return withTransaction(db, () => {
      const duplicate = db.prepare('SELECT id FROM treasury_statement_imports WHERE account_id = ? AND file_sha256 = ?').get(Number(accountId), fileSha256);
      if (duplicate) throw new TreasuryError('This statement file was already imported as batch #' + duplicate.id + '.', 409, 'DUPLICATE_STATEMENT_IMPORT', { importId: Number(duplicate.id) });

      const importInfo = db.prepare("INSERT INTO treasury_statement_imports (account_id, file_name, file_sha256, file_content, source_format, parser_version, imported_by, row_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(Number(accountId), cleanFileName, fileSha256, csvText, 'CSV', '1', cleanImportedBy, rows.length);
      const importId = Number(importInfo.lastInsertRowid);
      const periodDates = rows.map((row) => row.valueDate).sort();
      const reconciliationInfo = db.prepare(
        "INSERT INTO treasury_reconciliations (account_id, import_id, period_start, period_end, created_by) VALUES (?, ?, ?, ?, ?)"
      ).run(Number(accountId), importId, periodDates[0], periodDates[periodDates.length - 1], cleanImportedBy);
      const reconciliationId = Number(reconciliationInfo.lastInsertRowid);
      const insertLine = db.prepare('INSERT INTO treasury_statement_lines (import_id, account_id, line_number, external_ref, txn_type, amount_cents, posted_date, value_date, currency, counterparty_name, description, parsed_record_sha256, raw_record_json, transaction_id, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      const matchedTransactionIds = [];
      const unmatchedStatementLineIds = [];
      const statementLineIds = [];

      for (const row of rows) {
        const amount = Number(row.amountCents);
        const priorLine = db.prepare('SELECT id, import_id AS importId FROM treasury_statement_lines WHERE account_id = ? AND external_ref = ?').get(Number(accountId), row.externalRef);
        if (priorLine) throw new TreasuryError('CSV row ' + row.lineNumber + ': bank reference was already imported in statement batch #' + priorLine.importId + '.', 409, 'DUPLICATE_STATEMENT_LINE', { rowNumber: row.lineNumber, statementLineId: Number(priorLine.id), importId: Number(priorLine.importId) });
        const existing = db.prepare('SELECT id, txn_type AS txnType, amount_cents AS amountCents, posted_date AS postedDate, value_date AS valueDate, clearing_status AS clearingStatus, reconciliation_status AS reconciliationStatus FROM treasury_transactions WHERE account_id = ? AND external_ref = ? ORDER BY id ASC').all(Number(accountId), row.externalRef);
        if (existing.length > 1) throw new TreasuryError('CSV row ' + row.lineNumber + ': external_ref matches multiple Treasury transactions.', 409, 'STATEMENT_TRANSACTION_AMBIGUOUS', { rowNumber: row.lineNumber });
        let transactionId = null;
        let matchedTx = null;
        let lineStatus = 'UNMATCHED';
        if (existing.length === 1) {
          const tx = existing[0];
          if (tx.txnType !== row.txnType || Number(tx.amountCents) !== amount || tx.postedDate !== row.postedDate || tx.valueDate !== row.valueDate || tx.clearingStatus === 'RETURNED' || tx.reconciliationStatus === 'REVERSED') {
            throw new TreasuryError('CSV row ' + row.lineNumber + ': bank statement line conflicts with Treasury transaction #' + tx.id + '.', 409, 'STATEMENT_TRANSACTION_CONFLICT', { rowNumber: row.lineNumber, transactionId: Number(tx.id) });
          }
          transactionId = Number(tx.id);
          matchedTx = tx;
          lineStatus = 'MATCHED';
          matchedTransactionIds.push(transactionId);
          db.prepare("UPDATE treasury_transactions SET clearing_status = 'CLEARED', reconciliation_status = CASE WHEN reconciliation_status = 'POSTED' THEN 'POSTED' ELSE 'MATCHED' END WHERE id = ?").run(transactionId);
        }
        const parsedRecordHash = crypto.createHash('sha256').update(JSON.stringify([row.externalRef, row.postedDate, row.valueDate, amount, row.currency, row.txnType, row.counterpartyName, row.description])).digest('hex');
        const lineInfo = insertLine.run(importId, Number(accountId), row.lineNumber, row.externalRef, row.txnType, amount, row.postedDate, row.valueDate, row.currency, row.counterpartyName, row.description, parsedRecordHash, JSON.stringify(row.rawRecord || {}), transactionId, lineStatus);
        const statementLineId = Number(lineInfo.lastInsertRowid);
        if (transactionId) db.prepare('UPDATE treasury_statement_lines SET matched_by = ?, matched_at = ? WHERE id = ?').run(cleanImportedBy, utcNowIso(), statementLineId);
        let matchDecisionId = null;
        if (transactionId) {
          const decision = db.prepare(
            "INSERT INTO treasury_statement_matches (statement_line_id, decision, transaction_id, match_method, actor) VALUES (?, 'MATCH', ?, 'AUTO_REFERENCE', ?)"
          ).run(statementLineId, transactionId, cleanImportedBy);
          matchDecisionId = Number(decision.lastInsertRowid);
          if (matchedTx && matchedTx.txnType === 'PAYMENT' && matchedTx.reconciliationStatus !== 'POSTED') {
            enqueueStatementBackedEvent({
              account: acct,
              transactionId,
              txnType: row.txnType,
              amountCents: amount,
              valueDate: row.valueDate,
              externalRef: row.externalRef,
              description: row.description,
              entityId,
              ledgerId,
              statementEvidence: {
                statementImportId: importId,
                statementLineId,
                lineNumber: row.lineNumber,
                statementFileSha256: fileSha256,
                sourceFormat: 'CSV',
                parserVersion: '1',
                parsedRecordSha256: parsedRecordHash,
                externalReference: row.externalRef,
                valueDate: row.valueDate,
                postedDate: row.postedDate,
                counterpartyName: row.counterpartyName,
              },
            });
          }
        }
        db.prepare(
          "INSERT INTO treasury_reconciliation_items (reconciliation_id, statement_line_id, transaction_id, latest_match_id, status) VALUES (?, ?, ?, ?, ?)"
        ).run(reconciliationId, statementLineId, transactionId, matchDecisionId, lineStatus === 'MATCHED' ? 'MATCHED' : 'UNMATCHED');
        statementLineIds.push(statementLineId);
        if (lineStatus === 'UNMATCHED') unmatchedStatementLineIds.push(statementLineId);
      }

      if (matchedTransactionIds.length) recomputeAccountBalances(accountId);
      return { importId, reconciliationId, accountId: Number(accountId), accountName: acct.name, fileName: cleanFileName, fileSha256, rowCount: rows.length, matchedTransactionIds, unmatchedStatementLineIds, statementLineIds };
    });
  }

  function listStatementImports({ accountId = null, limit = 50 } = {}) {
    const clauses = ['1 = 1'];
    const params = [];
    if (accountId) { clauses.push('account_id = ?'); params.push(Number(accountId)); }
    params.push(Math.min(200, Math.max(1, Number(limit || 50))));
    return db.prepare('SELECT i.id AS importId, i.account_id AS accountId, i.file_name AS fileName, i.file_sha256 AS fileSha256, i.source_format AS sourceFormat, i.parser_version AS parserVersion, i.imported_by AS importedBy, i.row_count AS rowCount, i.imported_at AS importedAt, r.id AS reconciliationId, r.status AS reconciliationStatus FROM treasury_statement_imports i LEFT JOIN treasury_reconciliations r ON r.import_id = i.id WHERE ' + clauses.map((c) => c.replaceAll('account_id', 'i.account_id')).join(' AND ') + ' ORDER BY i.imported_at DESC, i.id DESC LIMIT ?').all(...params);
  }

  function listStatementLines({ importId, accountId = null } = {}) {
    if (!Number.isInteger(Number(importId)) || Number(importId) <= 0) throw new TreasuryError('A valid statement import ID is required.', 400, 'STATEMENT_IMPORT_ID_REQUIRED');
    const clauses = ['import_id = ?'];
    const params = [Number(importId)];
    if (accountId) { clauses.push('account_id = ?'); params.push(Number(accountId)); }
    return db.prepare('SELECT l.id AS statementLineId, l.import_id AS importId, l.account_id AS accountId, l.line_number AS lineNumber, l.external_ref AS externalRef, l.txn_type AS txnType, l.amount_cents AS amountCents, l.posted_date AS postedDate, l.value_date AS valueDate, l.currency, l.counterparty_name AS counterpartyName, l.description, l.transaction_id AS transactionId, l.status, l.matched_by AS matchedBy, l.matched_at AS matchedAt, l.settlement_requested_by AS settlementRequestedBy, l.settlement_requested_at AS settlementRequestedAt, l.journal_entry_id AS journalEntryId, ri.reconciliation_id AS reconciliationId, ri.id AS reconciliationItemId, ri.status AS reconciliationItemStatus, ri.latest_match_id AS latestMatchDecisionId FROM treasury_statement_lines l LEFT JOIN treasury_reconciliation_items ri ON ri.statement_line_id = l.id WHERE ' + clauses.map((c) => c.replaceAll('import_id', 'l.import_id').replaceAll('account_id', 'l.account_id')).join(' AND ') + ' ORDER BY l.line_number ASC').all(...params);
  }


  function resolveProviderPaymentForTransaction({ account, transaction, entityId, ledgerId, counterpartyName }) {
    if (!transaction || transaction.txnType !== 'PAYMENT' || Number(transaction.amountCents) >= 0) return null;
    const absAmount = Math.abs(Number(transaction.amountCents));
    const reference = String(transaction.externalRef || '').trim();
    const party = String(counterpartyName || transaction.counterpartyName || '').trim();
    if (!reference || !party) return null;
    const candidates = db.prepare(`
      SELECT p.id AS paymentId, p.entity_id AS entityId, p.ledger_id AS ledgerId, p.amount_cents AS amountCents
      FROM treasury_payments p
      WHERE p.source_account_id = ? AND p.amount_cents = ? AND UPPER(p.currency) = ?
        AND p.status = 'RELEASED' AND p.release_reference = ?
        AND lower(p.beneficiary_name) = lower(?) AND p.entity_id = ? AND p.ledger_id = ?
    `).all(
      Number(account.id), absAmount, String(account.currency || '').toUpperCase(),
      reference, party, String(entityId), Number(ledgerId)
    );
    const matched = candidates.filter((payment) => {
      const sums = db.prepare(
        "SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents), 0) AS total FROM treasury_payment_allocations WHERE payment_id = ? AND status = 'ALLOCATED'"
      ).get(Number(payment.paymentId));
      return Number(sums.count) > 0 && Number(sums.total) === absAmount;
    });
    if (matched.length > 1) {
      throw new TreasuryError('Multiple released provider payments match this Treasury transaction.', 409, 'TREASURY_PROVIDER_PAYMENT_AMBIGUOUS');
    }
    return matched[0] || null;
  }

  function enqueueStatementBackedEvent({
    account,
    transactionId,
    txnType,
    amountCents,
    valueDate,
    externalRef,
    description,
    entityId = 'default',
    ledgerId = 1,
    counterpartyName = '',
    statementEvidence = null,
  } = {}) {
    const eventTypeMap = {
      FEE: 'TREASURY_BANK_FEE_POSTED',
      INTEREST_CREDIT: 'TREASURY_INTEREST_EARNED',
      PAYMENT: 'TREASURY_PROVIDER_PAYMENT_POSTED',
    };
    const upperType = String(txnType || '').toUpperCase();
    const eventType = eventTypeMap[upperType];
    if (!eventType) return null;
    const existing = db.prepare('SELECT id FROM treasury_events_outbox WHERE aggregate_id = ? AND event_type = ? ORDER BY id DESC LIMIT 1').get(Number(transactionId), eventType);
    if (existing) return { outboxEventId: Number(existing.id), idempotentReplay: true };

    if (eventType === 'TREASURY_PROVIDER_PAYMENT_POSTED') {
      const tx = db.prepare(`
        SELECT id, account_id AS accountId, external_ref AS externalRef, txn_type AS txnType,
               amount_cents AS amountCents, posted_date AS postedDate, value_date AS valueDate,
               counterparty_name AS counterpartyName, description
        FROM treasury_transactions WHERE id = ?
      `).get(Number(transactionId));
      const payment = resolveProviderPaymentForTransaction({
        account,
        transaction: tx,
        entityId,
        ledgerId,
        counterpartyName: statementEvidence?.counterpartyName || counterpartyName || tx?.counterpartyName,
      });
      if (!payment) return null;
      if (!account.glAccountId) {
        throw new TreasuryError('Map this Treasury bank account to its Books GL control account before posting provider payments.', 422, 'TREASURY_BANK_GL_MAPPING_REQUIRED');
      }
      if (
        !statementEvidence ||
        !Number.isSafeInteger(Number(statementEvidence.statementImportId)) ||
        !Number.isSafeInteger(Number(statementEvidence.statementLineId)) ||
        !Number.isSafeInteger(Number(statementEvidence.lineNumber)) ||
        !String(statementEvidence.statementFileSha256 || '').trim() ||
        !String(statementEvidence.parsedRecordSha256 || '').trim() ||
        !String(statementEvidence.externalReference || '').trim() ||
        !String(statementEvidence.valueDate || '').trim() ||
        !String(statementEvidence.counterpartyName || tx?.counterpartyName || '').trim()
      ) {
        throw new TreasuryError('Provider payment Books posting requires complete matched statement evidence.', 422, 'TREASURY_PROVIDER_PAYMENT_EVIDENCE_REQUIRED');
      }
      const idempotencyKey = `tr_provider_payment_posted:${Number(ledgerId)}:${Number(transactionId)}:v1`;
      const signedAmountCents = Number(tx.amountCents);
      return enqueueOutboxEvent({
        eventType,
        aggregateId: Number(transactionId),
        entityId: String(entityId),
        ledgerId: Number(ledgerId),
        effectiveDate: statementEvidence.valueDate,
        externalRef: statementEvidence.externalReference,
        description: description || tx.description || `Provider payment on ${account.name}`,
        idempotencyKey,
        payload: {
          contractVersion: 1,
          paymentId: Number(payment.paymentId),
          sourceAccountId: Number(account.id),
          bankGlAccountId: Number(account.glAccountId),
          transactionId: Number(transactionId),
          statementImportId: Number(statementEvidence.statementImportId),
          statementFileSha256: String(statementEvidence.statementFileSha256).toLowerCase(),
          sourceFormat: String(statementEvidence.sourceFormat || 'CSV').toUpperCase(),
          parserVersion: String(statementEvidence.parserVersion || '1'),
          statementLineId: Number(statementEvidence.statementLineId),
          lineNumber: Number(statementEvidence.lineNumber),
          parsedRecordSha256: String(statementEvidence.parsedRecordSha256).toLowerCase(),
          externalReference: String(statementEvidence.externalReference).trim(),
          signedAmountCents,
          amountCents: Math.abs(signedAmountCents),
          currency: String(account.currency || '').toUpperCase(),
          valueDate: statementEvidence.valueDate,
          postedDate: statementEvidence.postedDate || tx.postedDate || statementEvidence.valueDate,
          counterpartyName: String(statementEvidence.counterpartyName || tx.counterpartyName || '').trim(),
          description: String(description || tx.description || '').trim(),
        },
      });
    }

    return enqueueOutboxEvent({
      eventType,
      aggregateId: Number(transactionId),
      entityId,
      ledgerId,
      effectiveDate: valueDate,
      externalRef: externalRef || `TRTX-${transactionId}`,
      description: description || `${txnType} on ${account.name}`,
      payload: {
        accountId: Number(account.id),
        transactionId: Number(transactionId),
        amountCents: Math.abs(Number(amountCents)),
      },
    });
  }

  function matchStatementLine({ statementLineId, transactionId, matchedBy, entityId = 'default', ledgerId = 1 } = {}) {
    const lineId = Number(statementLineId);
    const txId = Number(transactionId);
    const actor = String(matchedBy || '').trim().slice(0, 120);
    if (!Number.isSafeInteger(lineId) || lineId <= 0 || !Number.isSafeInteger(txId) || txId <= 0) {
      throw new TreasuryError('A valid statementLineId and transactionId are required.', 400, 'STATEMENT_MATCH_REFERENCE_REQUIRED');
    }
    if (!actor) throw new TreasuryError('Statement match actor is required.', 400, 'STATEMENT_MATCH_ACTOR_REQUIRED');

    return withTransaction(db, () => {
      const line = db.prepare('SELECT l.id, l.import_id AS statementImportId, l.line_number AS lineNumber, l.account_id AS accountId, l.external_ref AS externalRef, l.txn_type AS txnType, l.amount_cents AS amountCents, l.posted_date AS postedDate, l.value_date AS valueDate, l.currency, l.counterparty_name AS counterpartyName, l.description, l.parsed_record_sha256 AS parsedRecordSha256, l.status, l.transaction_id AS transactionId, i.file_sha256 AS statementFileSha256, i.source_format AS sourceFormat, i.parser_version AS parserVersion FROM treasury_statement_lines l JOIN treasury_statement_imports i ON i.id = l.import_id WHERE l.id = ?').get(lineId);
      if (!line) throw new TreasuryError('Imported statement line not found.', 404, 'STATEMENT_LINE_NOT_FOUND');
      if (line.status !== 'UNMATCHED' || line.transactionId) throw new TreasuryError('Only an unmatched statement line can be matched.', 409, 'STATEMENT_LINE_NOT_UNMATCHED');
      const acct = getAccount(line.accountId);
      if (!acct || String(acct.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') throw new TreasuryError('An active Treasury account is required to match statement lines.', 409, 'TREASURY_ACCOUNT_INACTIVE');
      if (line.currency !== acct.currency) throw new TreasuryError('Statement currency does not match the Treasury account.', 422, 'STATEMENT_CURRENCY_MISMATCH');
      const tx = db.prepare('SELECT id, account_id AS accountId, external_ref AS externalRef, txn_type AS txnType, amount_cents AS amountCents, posted_date AS postedDate, value_date AS valueDate, clearing_status AS clearingStatus, reconciliation_status AS reconciliationStatus FROM treasury_transactions WHERE id = ?').get(txId);
      if (!tx) throw new TreasuryError('Treasury transaction not found.', 404, 'TREASURY_TRANSACTION_NOT_FOUND');
      if (Number(tx.accountId) !== Number(line.accountId) || (tx.externalRef && tx.externalRef !== line.externalRef) ||
          tx.txnType !== line.txnType || Number(tx.amountCents) !== Number(line.amountCents) ||
          tx.postedDate !== line.postedDate || tx.valueDate !== line.valueDate ||
          tx.clearingStatus === 'RETURNED' || tx.reconciliationStatus === 'REVERSED') {
        throw new TreasuryError('Statement line does not match the selected Treasury transaction.', 409, 'STATEMENT_TRANSACTION_CONFLICT', { statementLineId: lineId, transactionId: txId });
      }
      const alreadyMatched = db.prepare('SELECT id FROM treasury_statement_lines WHERE transaction_id = ?').get(txId);
      if (alreadyMatched) throw new TreasuryError('Treasury transaction is already linked to another statement line.', 409, 'TREASURY_TRANSACTION_ALREADY_MATCHED', { statementLineId: Number(alreadyMatched.id) });
      db.prepare("UPDATE treasury_transactions SET external_ref = CASE WHEN external_ref IS NULL OR external_ref = '' THEN ? ELSE external_ref END, clearing_status = 'CLEARED', reconciliation_status = CASE WHEN reconciliation_status = 'POSTED' THEN 'POSTED' ELSE 'MATCHED' END WHERE id = ?").run(line.externalRef, txId);
      const decision = db.prepare("INSERT INTO treasury_statement_matches (statement_line_id, decision, transaction_id, match_method, actor) VALUES (?, 'MATCH', ?, 'MANUAL', ?)").run(lineId, txId, actor);
      const decisionId = Number(decision.lastInsertRowid);
      const updated = db.prepare("UPDATE treasury_statement_lines SET transaction_id = ?, status = 'MATCHED', matched_by = ?, matched_at = ? WHERE id = ? AND status = 'UNMATCHED' AND transaction_id IS NULL").run(txId, actor, utcNowIso(), lineId);
      db.prepare("UPDATE treasury_reconciliation_items SET transaction_id = ?, latest_match_id = ?, status = 'MATCHED', updated_at = ? WHERE statement_line_id = ?").run(txId, decisionId, utcNowIso(), lineId);
      if (Number(updated.changes || 0) !== 1) throw new TreasuryError('Statement line changed while it was being matched; retry after refreshing it.', 409, 'STATEMENT_LINE_MATCH_CONFLICT');
      recomputeAccountBalances(line.accountId);
      const outboxEvent = tx.reconciliationStatus === 'POSTED' ? null : enqueueStatementBackedEvent({
        account: acct,
        transactionId: txId,
        txnType: line.txnType,
        amountCents: line.amountCents,
        valueDate: line.valueDate,
        externalRef: line.externalRef,
        description: line.description,
        entityId,
        ledgerId,
        statementEvidence: {
          statementImportId: line.statementImportId,
          statementLineId: line.id,
          lineNumber: line.lineNumber,
          statementFileSha256: line.statementFileSha256,
          sourceFormat: line.sourceFormat,
          parserVersion: line.parserVersion,
          parsedRecordSha256: line.parsedRecordSha256,
          externalReference: line.externalRef,
          valueDate: line.valueDate,
          postedDate: line.postedDate,
          counterpartyName: line.counterpartyName,
        },
      });
      return { statementLineId: lineId, transactionId: txId, status: 'MATCHED', matchedBy: actor, outboxEvent };
    });
  }

  function createTransactionFromStatementLine({ statementLineId, createdBy, entityId = 'default', ledgerId = 1 } = {}) {
    const lineId = Number(statementLineId);
    const actor = String(createdBy || '').trim().slice(0, 120);
    if (!Number.isSafeInteger(lineId) || lineId <= 0) throw new TreasuryError('A valid statementLineId is required.', 400, 'STATEMENT_LINE_ID_REQUIRED');
    if (!actor) throw new TreasuryError('Statement transaction creation actor is required.', 400, 'STATEMENT_CREATE_ACTOR_REQUIRED');

    return withTransaction(db, () => {
      const line = db.prepare('SELECT l.id, l.import_id AS statementImportId, l.line_number AS lineNumber, l.account_id AS accountId, l.external_ref AS externalRef, l.txn_type AS txnType, l.amount_cents AS amountCents, l.posted_date AS postedDate, l.value_date AS valueDate, l.currency, l.counterparty_name AS counterpartyName, l.description, l.parsed_record_sha256 AS parsedRecordSha256, l.status, l.transaction_id AS transactionId, i.file_sha256 AS statementFileSha256, i.source_format AS sourceFormat, i.parser_version AS parserVersion FROM treasury_statement_lines l JOIN treasury_statement_imports i ON i.id = l.import_id WHERE l.id = ?').get(lineId);
      if (!line) throw new TreasuryError('Imported statement line not found.', 404, 'STATEMENT_LINE_NOT_FOUND');
      if (line.status !== 'UNMATCHED' || line.transactionId) throw new TreasuryError('Only an unmatched statement line can create a Treasury transaction.', 409, 'STATEMENT_LINE_NOT_UNMATCHED');
      const acct = getAccount(line.accountId);
      if (!acct || String(acct.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') throw new TreasuryError('An active Treasury account is required to create a transaction.', 409, 'TREASURY_ACCOUNT_INACTIVE');
      if (line.currency !== acct.currency) throw new TreasuryError('Statement currency does not match the Treasury account.', 422, 'STATEMENT_CURRENCY_MISMATCH');
      const existingByReference = db.prepare('SELECT id FROM treasury_transactions WHERE account_id = ? AND external_ref = ? ORDER BY id ASC').all(Number(line.accountId), line.externalRef);
      if (existingByReference.length) throw new TreasuryError('A Treasury transaction with this bank reference already exists; match the statement line to that transaction instead of creating a duplicate.', 409, 'STATEMENT_TRANSACTION_MATCH_AVAILABLE', { transactionId: Number(existingByReference[0].id) });
      const txInfo = db.prepare("INSERT INTO treasury_transactions (account_id, external_ref, txn_type, amount_cents, posted_date, value_date, clearing_status, counterparty_name, description, reconciliation_status) VALUES (?, ?, ?, ?, ?, ?, 'CLEARED', ?, ?, 'MATCHED')").run(
        Number(line.accountId), line.externalRef, line.txnType, Number(line.amountCents),
        line.postedDate, line.valueDate, line.counterpartyName, line.description
      );
      const txId = Number(txInfo.lastInsertRowid);
      const updated = db.prepare("UPDATE treasury_statement_lines SET transaction_id = ?, status = 'MATCHED', matched_by = ?, matched_at = ? WHERE id = ? AND status = 'UNMATCHED' AND transaction_id IS NULL").run(txId, actor, utcNowIso(), lineId);
      if (Number(updated.changes || 0) !== 1) throw new TreasuryError('Statement line changed while its Treasury transaction was being created.', 409, 'STATEMENT_LINE_MATCH_CONFLICT');
      const decision = db.prepare("INSERT INTO treasury_statement_matches (statement_line_id, decision, transaction_id, match_method, actor) VALUES (?, 'MATCH', ?, 'CREATE_FROM_LINE', ?)").run(lineId, txId, actor);
      const decisionId = Number(decision.lastInsertRowid);
      db.prepare("UPDATE treasury_reconciliation_items SET transaction_id = ?, latest_match_id = ?, status = 'MATCHED', updated_at = ? WHERE statement_line_id = ?").run(txId, decisionId, utcNowIso(), lineId);
      recomputeAccountBalances(line.accountId);
      const outboxEvent = enqueueStatementBackedEvent({
        account: acct,
        transactionId: txId,
        txnType: line.txnType,
        amountCents: line.amountCents,
        valueDate: line.valueDate,
        externalRef: line.externalRef,
        description: line.description,
        entityId,
        ledgerId,
        statementEvidence: {
          statementImportId: line.statementImportId,
          statementLineId: line.id,
          lineNumber: line.lineNumber,
          statementFileSha256: line.statementFileSha256,
          sourceFormat: line.sourceFormat,
          parserVersion: line.parserVersion,
          parsedRecordSha256: line.parsedRecordSha256,
          externalReference: line.externalRef,
          valueDate: line.valueDate,
          postedDate: line.postedDate,
          counterpartyName: line.counterpartyName,
        },
      });
      return { statementLineId: lineId, transactionId: txId, status: 'MATCHED', createdBy: actor, outboxEvent };
    });
  }

  function listReconciliations({ accountId = null, status = null, limit = 50 } = {}) {
    const clauses = ['1 = 1'];
    const params = [];
    if (accountId) { clauses.push('r.account_id = ?'); params.push(Number(accountId)); }
    if (status) { clauses.push('r.status = ?'); params.push(String(status).toUpperCase()); }
    params.push(Math.min(200, Math.max(1, Number(limit || 50))));
    return db.prepare(
      "SELECT r.id AS reconciliationId, r.account_id AS accountId, r.import_id AS importId, r.period_start AS periodStart, r.period_end AS periodEnd, r.status, r.created_by AS createdBy, r.created_at AS createdAt, r.completed_by AS completedBy, r.completed_at AS completedAt, COUNT(ri.id) AS lineCount, SUM(CASE WHEN ri.status = 'MATCHED' THEN 1 ELSE 0 END) AS matchedCount, SUM(CASE WHEN ri.status = 'EXCLUDED' THEN 1 ELSE 0 END) AS excludedCount, SUM(CASE WHEN ri.status = 'UNMATCHED' THEN 1 ELSE 0 END) AS unmatchedCount FROM treasury_reconciliations r LEFT JOIN treasury_reconciliation_items ri ON ri.reconciliation_id = r.id WHERE " +
      clauses.join(' AND ') + " GROUP BY r.id ORDER BY r.period_end DESC, r.id DESC LIMIT ?"
    ).all(...params);
  }

  function getReconciliation({ reconciliationId } = {}) {
    const id = Number(reconciliationId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new TreasuryError('A valid reconciliation ID is required.', 400, 'RECONCILIATION_ID_REQUIRED');
    const reconciliation = db.prepare(
      "SELECT id AS reconciliationId, account_id AS accountId, import_id AS importId, period_start AS periodStart, period_end AS periodEnd, status, created_by AS createdBy, created_at AS createdAt, completed_by AS completedBy, completed_at AS completedAt FROM treasury_reconciliations WHERE id = ?"
    ).get(id);
    if (!reconciliation) throw new TreasuryError('Treasury reconciliation not found.', 404, 'RECONCILIATION_NOT_FOUND');
    const items = db.prepare(
      "SELECT ri.id AS reconciliationItemId, ri.statement_line_id AS statementLineId, ri.transaction_id AS transactionId, ri.latest_match_id AS latestMatchDecisionId, ri.status, l.external_ref AS externalRef, l.txn_type AS txnType, l.amount_cents AS amountCents, l.currency, l.posted_date AS postedDate, l.value_date AS valueDate, l.description FROM treasury_reconciliation_items ri JOIN treasury_statement_lines l ON l.id = ri.statement_line_id WHERE ri.reconciliation_id = ? ORDER BY l.line_number"
    ).all(id);
    return { ...reconciliation, items };
  }

  function unmatchStatementLine({ statementLineId, unmatchedBy, reason } = {}) {
    const lineId = Number(statementLineId);
    const actor = String(unmatchedBy || '').trim().slice(0, 120);
    const cleanReason = String(reason || '').trim().slice(0, 500);
    if (!Number.isSafeInteger(lineId) || lineId <= 0) throw new TreasuryError('A valid statement line ID is required.', 400, 'STATEMENT_LINE_ID_REQUIRED');
    if (!actor || !cleanReason) throw new TreasuryError('An unmatch actor and reason are required.', 400, 'STATEMENT_UNMATCH_REASON_REQUIRED');
    return withTransaction(db, () => {
      const line = db.prepare(
        "SELECT l.id, l.account_id AS accountId, l.status, l.transaction_id AS transactionId, r.status AS reconciliationStatus FROM treasury_statement_lines l JOIN treasury_reconciliation_items ri ON ri.statement_line_id = l.id JOIN treasury_reconciliations r ON r.id = ri.reconciliation_id WHERE l.id = ?"
      ).get(lineId);
      if (!line) throw new TreasuryError('Imported statement line not found.', 404, 'STATEMENT_LINE_NOT_FOUND');
      if (line.reconciliationStatus !== 'OPEN') throw new TreasuryError('A completed reconciliation cannot be changed; create a correcting reconciliation instead.', 409, 'RECONCILIATION_ALREADY_COMPLETED');
      if (line.status !== 'MATCHED' || !line.transactionId) throw new TreasuryError('Only a matched statement line can be unmatched.', 409, 'STATEMENT_LINE_NOT_MATCHED');
      const tx = db.prepare("SELECT clearing_status AS clearingStatus, reconciliation_status AS reconciliationStatus, journal_entry_id AS journalEntryId FROM treasury_transactions WHERE id = ?").get(Number(line.transactionId));
      const emitted = db.prepare("SELECT id FROM treasury_events_outbox WHERE aggregate_id = ? LIMIT 1").get(Number(line.transactionId));
      if (!tx || tx.reconciliationStatus === 'POSTED' || tx.journalEntryId || emitted) {
        throw new TreasuryError('A matched transaction with a posted journal or emitted accounting event cannot be unmatched.', 409, 'STATEMENT_MATCH_HAS_ACCOUNTING_EFFECT');
      }
      const decision = db.prepare(
        "INSERT INTO treasury_statement_matches (statement_line_id, decision, transaction_id, match_method, reason, actor) VALUES (?, 'UNMATCH', NULL, 'MANUAL', ?, ?)"
      ).run(lineId, cleanReason, actor);
      const decisionId = Number(decision.lastInsertRowid);
      db.prepare("UPDATE treasury_statement_lines SET transaction_id = NULL, status = 'UNMATCHED', matched_by = ?, matched_at = ? WHERE id = ?").run(actor, utcNowIso(), lineId);
      db.prepare("UPDATE treasury_reconciliation_items SET transaction_id = NULL, latest_match_id = ?, status = 'UNMATCHED', updated_at = ? WHERE statement_line_id = ?").run(decisionId, utcNowIso(), lineId);
      db.prepare("UPDATE treasury_transactions SET clearing_status = 'PENDING', reconciliation_status = 'UNMATCHED' WHERE id = ?").run(Number(line.transactionId));
      recomputeAccountBalances(line.accountId);
      return { statementLineId: lineId, transactionId: Number(line.transactionId), decisionId, status: 'UNMATCHED', reason: cleanReason, actor };
    });
  }

  function excludeStatementLine({ statementLineId, excludedBy, reason } = {}) {
    const lineId = Number(statementLineId);
    const actor = String(excludedBy || '').trim().slice(0, 120);
    const cleanReason = String(reason || '').trim().slice(0, 500);
    if (!Number.isSafeInteger(lineId) || lineId <= 0) throw new TreasuryError('A valid statement line ID is required.', 400, 'STATEMENT_LINE_ID_REQUIRED');
    if (!actor || !cleanReason) throw new TreasuryError('An exclusion actor and reason are required.', 400, 'STATEMENT_EXCLUSION_REASON_REQUIRED');
    return withTransaction(db, () => {
      const line = db.prepare("SELECT id, status, transaction_id AS transactionId FROM treasury_statement_lines WHERE id = ?").get(lineId);
      if (!line) throw new TreasuryError('Imported statement line not found.', 404, 'STATEMENT_LINE_NOT_FOUND');
      if (line.status !== 'UNMATCHED' || line.transactionId) throw new TreasuryError('Only an unmatched statement line can be excluded.', 409, 'STATEMENT_LINE_NOT_UNMATCHED');
      const decision = db.prepare("INSERT INTO treasury_statement_matches (statement_line_id, decision, transaction_id, match_method, reason, actor) VALUES (?, 'EXCLUDE', NULL, 'OPERATOR_EXCLUSION', ?, ?)").run(lineId, cleanReason, actor);
      const decisionId = Number(decision.lastInsertRowid);
      db.prepare("UPDATE treasury_statement_lines SET status = 'REVERSED', matched_by = ?, matched_at = ? WHERE id = ? AND status = 'UNMATCHED'").run(actor, utcNowIso(), lineId);
      db.prepare("UPDATE treasury_reconciliation_items SET latest_match_id = ?, status = 'EXCLUDED', updated_at = ? WHERE statement_line_id = ?").run(decisionId, utcNowIso(), lineId);
      return { statementLineId: lineId, decisionId, status: 'EXCLUDED', reason: cleanReason, actor };
    });
  }

  function completeReconciliation({ reconciliationId, completedBy } = {}) {
    const id = Number(reconciliationId);
    const actor = String(completedBy || '').trim().slice(0, 120);
    if (!Number.isSafeInteger(id) || id <= 0) throw new TreasuryError('A valid reconciliation ID is required.', 400, 'RECONCILIATION_ID_REQUIRED');
    if (!actor) throw new TreasuryError('A reconciliation completion actor is required.', 400, 'RECONCILIATION_ACTOR_REQUIRED');
    return withTransaction(db, () => {
      const row = db.prepare("SELECT id, status FROM treasury_reconciliations WHERE id = ?").get(id);
      if (!row) throw new TreasuryError('Treasury reconciliation not found.', 404, 'RECONCILIATION_NOT_FOUND');
      if (row.status === 'COMPLETED') return getReconciliation({ reconciliationId: id });
      const pending = Number(db.prepare("SELECT COUNT(*) AS n FROM treasury_reconciliation_items WHERE reconciliation_id = ? AND status = 'UNMATCHED'").get(id).n);
      if (pending) throw new TreasuryError('Every statement line must be matched or explicitly excluded before completing this reconciliation.', 409, 'RECONCILIATION_ITEMS_UNRESOLVED', { unmatchedCount: pending });
      db.prepare("UPDATE treasury_reconciliations SET status = 'COMPLETED', completed_by = ?, completed_at = ? WHERE id = ? AND status = 'OPEN'").run(actor, utcNowIso(), id);
      return getReconciliation({ reconciliationId: id });
    });
  }

  function settleReceivablesReceipt({ statementLineId, sourceArReceiptEventId, entityId = 'default', ledgerId = 1, settlementRequestedBy = 'system' } = {}) {
    const lineId = Number(statementLineId);
    const sourceEventId = Number(sourceArReceiptEventId);
    const cleanLedgerId = Number(ledgerId);
    if (!Number.isSafeInteger(lineId) || lineId <= 0 || !Number.isSafeInteger(sourceEventId) || sourceEventId <= 0) {
      throw new TreasuryError('A valid statementLineId and sourceArReceiptEventId are required.', 400, 'AR_SETTLEMENT_REFERENCE_REQUIRED');
    }
    const requestedBy = String(settlementRequestedBy || '').trim().slice(0, 120);
    if (!requestedBy) throw new TreasuryError('Settlement request actor is required.', 400, 'AR_SETTLEMENT_ACTOR_REQUIRED');
    if (!Number.isSafeInteger(cleanLedgerId) || cleanLedgerId <= 0 || !String(entityId || '').trim()) {
      throw new TreasuryError('A valid entity and ledger context are required for AR settlement.', 400, 'AR_SETTLEMENT_CONTEXT_REQUIRED');
    }

    return withTransaction(db, () => {
      const line = db.prepare('SELECT sl.id, sl.import_id AS statementImportId, i.file_sha256 AS statementFileSha256, sl.account_id AS accountId, sl.external_ref AS externalRef, sl.amount_cents AS amountCents, sl.posted_date AS statementPostedDate, sl.value_date AS statementValueDate, sl.currency, sl.transaction_id AS transactionId, sl.status, sl.source_ar_receipt_event_id AS sourceArReceiptEventId, sl.settlement_outbox_id AS settlementOutboxId, t.txn_type AS txnType, t.clearing_status AS clearingStatus, t.reconciliation_status AS reconciliationStatus, t.amount_cents AS transactionAmountCents, t.external_ref AS transactionExternalRef, t.posted_date AS transactionPostedDate, t.value_date AS valueDate FROM treasury_statement_lines sl LEFT JOIN treasury_transactions t ON t.id = sl.transaction_id JOIN treasury_statement_imports i ON i.id = sl.import_id WHERE sl.id = ?').get(lineId);
      if (!line) throw new TreasuryError('Imported statement line not found.', 404, 'STATEMENT_LINE_NOT_FOUND');
      const acct = getAccount(line.accountId);
      if (!acct) throw new TreasuryError('Treasury account for statement line no longer exists.', 409, 'ACCOUNT_NOT_FOUND');
      if (String(acct.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') throw new TreasuryError('Inactive Treasury accounts cannot settle AR receipts.', 409, 'TREASURY_ACCOUNT_INACTIVE');
      if (!acct.glAccountId) throw new TreasuryError('Map this Treasury bank account to its Books GL control account before settling AR receipts.', 422, 'TREASURY_BANK_GL_MAPPING_REQUIRED');
      if (line.sourceArReceiptEventId) {
        if (Number(line.sourceArReceiptEventId) === sourceEventId) {
          const existing = db.prepare('SELECT id AS outboxEventId, idempotency_key AS idempotencyKey, status FROM treasury_events_outbox WHERE id = ?').get(Number(line.settlementOutboxId));
          return { statementLineId: lineId, sourceArReceiptEventId: sourceEventId, outboxEvent: existing || null, idempotentReplay: true };
        }
        throw new TreasuryError('This statement line is already linked to another AR receipt.', 409, 'STATEMENT_LINE_ALREADY_SETTLED');
      }
      if (line.status !== 'MATCHED' || line.txnType !== 'RECEIPT' || Number(line.amountCents) <= 0 ||
          Number(line.transactionAmountCents) !== Number(line.amountCents) ||
          line.transactionExternalRef !== line.externalRef ||
          line.transactionPostedDate !== line.statementPostedDate ||
          line.valueDate !== line.statementValueDate ||
          line.clearingStatus !== 'CLEARED' || line.reconciliationStatus !== 'MATCHED') {
        throw new TreasuryError('Only a positive receipt transaction matched to imported bank statement evidence can settle an AR receipt.', 409, 'AR_SETTLEMENT_BANK_EVIDENCE_REQUIRED');
      }
      if (line.currency !== acct.currency) {
        throw new TreasuryError('Statement currency does not match the Treasury account currency.', 422, 'STATEMENT_CURRENCY_MISMATCH');
      }
      const prior = db.prepare('SELECT id FROM treasury_statement_lines WHERE source_ar_receipt_event_id = ?').get(sourceEventId);
      if (prior) throw new TreasuryError('This AR receipt has already been linked to another bank statement line.', 409, 'AR_RECEIPT_ALREADY_SETTLED', { statementLineId: Number(prior.id) });

      const idempotencyKey = 'tr_ar_receipt_settled:' + cleanLedgerId + ':' + Number(line.transactionId) + ':' + sourceEventId + ':v1';
      const outboxEvent = enqueueOutboxEvent({
        eventType: 'TREASURY_AR_RECEIPT_SETTLED',
        aggregateId: Number(line.transactionId),
        entityId: String(entityId),
        ledgerId: cleanLedgerId,
        effectiveDate: line.valueDate,
        externalRef: line.externalRef,
        description: 'Settle Receivables customer receipt from imported bank statement line #' + lineId,
        idempotencyKey,
        payload: {
          transactionId: Number(line.transactionId),
          treasuryTransactionId: Number(line.transactionId),
          treasuryAccountId: Number(line.accountId),
          bankGlAccountId: Number(acct.glAccountId),
          statementLineId: lineId,
          statementImportId: Number(line.statementImportId),
          statementFileSha256: line.statementFileSha256,
          sourceArReceiptEventId: sourceEventId,
          amountCents: Number(line.amountCents),
          currency: line.currency,
        },
      });
      db.prepare("UPDATE treasury_statement_lines SET status = 'SETTLEMENT_PENDING', source_ar_receipt_event_id = ?, settlement_outbox_id = ?, settlement_requested_by = ?, settlement_requested_at = ? WHERE id = ? AND status = 'MATCHED' AND source_ar_receipt_event_id IS NULL").run(sourceEventId, Number(outboxEvent.outboxEventId), requestedBy, utcNowIso(), lineId);
      return { statementLineId: lineId, sourceArReceiptEventId: sourceEventId, outboxEvent, idempotentReplay: false };
    });
  }

  /**
   * Authoritative daily cleared balance feed consumed by Entry.Loan for 100% offset accounts.
   */
  function getDailyClearedBalanceFeed(accountId, { fromDate, toDate } = {}) {
    const acct = getAccount(accountId);
    if (!acct) throw new TreasuryError(`Treasury account #${accountId} not found.`, 404, 'ACCOUNT_NOT_FOUND');

    const start = String(fromDate || '2000-01-01').slice(0, 10);
    const end = String(toDate || utcNowIso().slice(0, 10)).slice(0, 10);

    const rows = db
      .prepare(`
        SELECT balance_date AS balanceDate, opening_cleared_cents AS openingClearedCents,
               closing_ledger_cents AS closingLedgerCents,
               closing_cleared_cents AS closingClearedCents,
               closing_float_cents AS closingFloatCents
        FROM treasury_daily_balances
        WHERE account_id = ? AND balance_date <= ?
        ORDER BY balance_date ASC
      `)
      .all(Number(accountId), end);

    // Carry forward closing_cleared_cents across every calendar day in [start, end]
    const daily = [];
    let cursor = new Date(`${start}T00:00:00Z`);
    const endMs = new Date(`${end}T00:00:00Z`).getTime();
    let lastCleared = 0;
    let idx = 0;
    while (idx < rows.length && rows[idx].balanceDate < start) {
      lastCleared = Number(rows[idx].closingClearedCents);
      idx += 1;
    }
    while (cursor.getTime() <= endMs) {
      const iso = cursor.toISOString().slice(0, 10);
      while (idx < rows.length && rows[idx].balanceDate <= iso) {
        lastCleared = Number(rows[idx].closingClearedCents);
        idx += 1;
      }
      daily.push({ balanceDate: iso, closingClearedCents: lastCleared });
      cursor = new Date(cursor.getTime() + 86400000);
    }

    return {
      accountId: acct.id,
      bookId: acct.bookId,
      glAccountId: acct.glAccountId ?? null,
      accountName: acct.name,
      accountType: acct.accountType,
      currency: acct.currency,
      fromDate: start,
      toDate: end,
      daily,
    };
  }

  // Virtual Sinking-Fund / Emergency-Buffer Buckets
  function createVirtualBucket({ accountId, name, targetCents = 0, allocatedCents = 0, targetDate = null } = {}) {
    const acct = getAccount(accountId);
    if (!acct) throw new TreasuryError(`Treasury account #${accountId} not found.`, 404, 'ACCOUNT_NOT_FOUND');
    const cleanAlloc = Math.max(0, Math.round(Number(allocatedCents || 0)));
    const existingSum = Number(
      db
        .prepare("SELECT COALESCE(SUM(allocated_cents), 0) AS s FROM treasury_virtual_buckets WHERE account_id = ? AND status = 'ACTIVE'")
        .get(Number(accountId)).s
    );
    if (existingSum + cleanAlloc > acct.clearedBalanceCents) {
      throw new TreasuryError(
        'Total virtual bucket allocations cannot exceed account cleared balance.',
        422,
        'BUCKET_OVER_ALLOCATED'
      );
    }
    const info = db
      .prepare(`
        INSERT INTO treasury_virtual_buckets (account_id, name, target_cents, allocated_cents, target_date)
        VALUES (?, ?, ?, ?, ?)
      `)
      .run(
        Number(accountId),
        String(name || '').trim(),
        Math.max(0, Math.round(Number(targetCents || 0))),
        cleanAlloc,
        targetDate ? String(targetDate).slice(0, 10) : null
      );
    return db
      .prepare(`
        SELECT id, account_id AS accountId, name, target_cents AS targetCents,
               allocated_cents AS allocatedCents, target_date AS targetDate, status
        FROM treasury_virtual_buckets WHERE id = ?
      `)
      .get(Number(info.lastInsertRowid));
  }

  // Dual-Control Payment Queue (Front/Middle Office SoD)
  function initiatePayment({
    bookId = 'default',
    sourceAccountId,
    beneficiaryName,
    beneficiaryRef = '',
    rail = 'NPP',
    amountCents,
    currency = 'AUD',
    requestedValueDate = utcNowIso().slice(0, 10),
    initiatedBy,
    governanceMode = 'MULTI_USER_SOD',
    entityId = 'default',
    ledgerId = 1,
  } = {}) {
    const acct = getAccount(sourceAccountId);
    if (!acct) throw new TreasuryError(`Source account #${sourceAccountId} not found.`, 404, 'ACCOUNT_NOT_FOUND');
    if (String(acct.bookId) !== String(bookId)) throw new TreasuryError('Source Treasury account is outside the requested book.', 403, 'PAYMENT_ACCOUNT_SCOPE_MISMATCH');
    const amt = Number(amountCents);
    if (!Number.isSafeInteger(amt) || amt <= 0) throw new TreasuryError('Payment amountCents must be a positive integer number of cents.', 400, 'INVALID_AMOUNT');
    if (!String(beneficiaryName || '').trim()) throw new TreasuryError('Payment beneficiary name is required.', 400, 'PAYMENT_BENEFICIARY_REQUIRED');
    const cleanCurrency = String(currency || 'AUD').trim().toUpperCase();
    const cleanRail = String(rail || 'NPP').trim().toUpperCase();
    const cleanValueDate = String(requestedValueDate || '').slice(0, 10);
    const valueDate = new Date(cleanValueDate + 'T00:00:00Z');
    if (!['NPP', 'RTGS', 'ACH_BACS', 'SWIFT', 'DIRECT_DEBIT', 'CHEQUE'].includes(cleanRail)) throw new TreasuryError('Unsupported payment rail.', 400, 'INVALID_PAYMENT_RAIL');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanValueDate) || Number.isNaN(valueDate.getTime()) || valueDate.toISOString().slice(0, 10) !== cleanValueDate) {
      throw new TreasuryError('requestedValueDate must be a valid YYYY-MM-DD date.', 400, 'INVALID_VALUE_DATE');
    }
    if (!/^[A-Z]{3}$/.test(cleanCurrency) || cleanCurrency !== String(acct.currency || '').toUpperCase()) throw new TreasuryError('Payment currency must match the source Treasury account currency.', 422, 'PAYMENT_CURRENCY_MISMATCH');
    const cleanEntityId = String(entityId || '').trim();
    const cleanLedgerId = Number(ledgerId);
    if (!cleanEntityId || !Number.isSafeInteger(cleanLedgerId) || cleanLedgerId <= 0) throw new TreasuryError('A valid entity and ledger scope are required for a payment.', 400, 'PAYMENT_SCOPE_REQUIRED');
    const selfAttested = governanceMode === 'SOLE_TRADER' || governanceMode === 'PERSONAL_BOOK' ? 1 : 0;
    const status = selfAttested ? 'APPROVED' : 'PENDING_APPROVAL';
    const info = db
      .prepare(`
        INSERT INTO treasury_payments (
          book_id, source_account_id, beneficiary_name, beneficiary_ref, rail,
          amount_cents, currency, requested_value_date, status, initiated_by,
          approved_by, self_attested, entity_id, ledger_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        String(bookId),
        Number(sourceAccountId),
        String(beneficiaryName || '').trim(),
        String(beneficiaryRef || ''),
        cleanRail,
        amt,
        cleanCurrency,
        cleanValueDate,
        status,
        String(initiatedBy || 'operator'),
        selfAttested ? String(initiatedBy || 'operator') : null,
        selfAttested,
        cleanEntityId,
        cleanLedgerId
      );
    return db
      .prepare(`
        SELECT id, book_id AS bookId, source_account_id AS sourceAccountId,
               beneficiary_name AS beneficiaryName, beneficiary_ref AS beneficiaryRef,
               rail, amount_cents AS amountCents, currency,
               requested_value_date AS requestedValueDate, status,
               initiated_by AS initiatedBy, approved_by AS approvedBy,
               self_attested AS selfAttested, entity_id AS entityId, ledger_id AS ledgerId
        FROM treasury_payments WHERE id = ?
      `)
      .get(Number(info.lastInsertRowid));
  }

  function allocatePayment({
    paymentId, allocationId, entityId, ledgerId, agreementId, profileId, deedId,
    componentType, amountCents, currency, providerName, providerReference,
    invoiceReference, effectiveDate, sourceReference, evidence, createdBy,
  } = {}) {
    const cleanAllocationId = String(allocationId || '').trim();
    const cleanAgreementId = String(agreementId || '').trim();
    const cleanProviderName = String(providerName || '').trim();
    const cleanProviderReference = String(providerReference || '').trim();
    const cleanInvoiceReference = String(invoiceReference || '').trim();
    const cleanSourceReference = String(sourceReference || '').trim();
    const cleanActor = String(createdBy || '').trim();
    const amount = Number(amountCents);
    const cleanCurrency = String(currency || '').trim().toUpperCase();
    const cleanComponent = String(componentType || '').trim().toUpperCase();
    const cleanDate = String(effectiveDate || '').trim();
    const cleanEntity = String(entityId || '').trim();
    const cleanLedger = Number(ledgerId);
    if (!cleanAllocationId || cleanAllocationId.length > 200 || !cleanAgreementId || !cleanProviderName ||
        !cleanProviderReference || !cleanInvoiceReference || !cleanSourceReference || !cleanActor) {
      throw new TreasuryError('Allocation identity, agreement, provider, invoice, source reference and actor are required.', 400, 'PAYMENT_ALLOCATION_FIELDS_REQUIRED');
    }
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new TreasuryError('Allocation amount must be positive integer cents.', 400, 'INVALID_AMOUNT');
    if (!Number.isSafeInteger(Number(paymentId)) || Number(paymentId) <= 0 || !Number.isSafeInteger(Number(profileId)) || Number(profileId) <= 0 || !Number.isSafeInteger(Number(deedId)) || Number(deedId) <= 0) throw new TreasuryError('Payment, profile and deed identifiers must be positive integers.', 400, 'PAYMENT_ALLOCATION_ID_INVALID');
    if (!/^[A-Z]{3}$/.test(cleanCurrency)) throw new TreasuryError('Allocation currency must be a three-letter ISO code.', 400, 'INVALID_CURRENCY');
    if (!['LEASE_PAYMENT', 'RUNNING_COST', 'ADMIN_FEE', 'RESIDUAL_PAYOUT', 'INSURANCE', 'OTHER'].includes(cleanComponent)) {
      throw new TreasuryError('Unsupported provider remittance component type.', 400, 'INVALID_REMITTANCE_COMPONENT');
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate) || Number.isNaN(Date.parse(cleanDate + 'T00:00:00Z'))) {
      throw new TreasuryError('Allocation effectiveDate must be a valid YYYY-MM-DD date.', 400, 'INVALID_EFFECTIVE_DATE');
    }
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) || Object.keys(evidence).length === 0) {
      throw new TreasuryError('Allocation evidence must be a non-empty structured object.', 400, 'PAYMENT_ALLOCATION_EVIDENCE_REQUIRED');
    }
    if (!cleanEntity || !Number.isSafeInteger(cleanLedger) || cleanLedger <= 0) throw new TreasuryError('A valid entity and ledger scope are required.', 400, 'PAYMENT_SCOPE_REQUIRED');

    return withTransaction(db, () => {
      const payment = db.prepare('SELECT * FROM treasury_payments WHERE id = ?').get(Number(paymentId));
      if (!payment) throw new TreasuryError('Treasury payment not found.', 404, 'PAYMENT_NOT_FOUND');
      if (!['DRAFT', 'PENDING_APPROVAL'].includes(payment.status) && !(payment.status === 'APPROVED' && Number(payment.self_attested || 0) === 1)) throw new TreasuryError('Allocations can only be added before independent payment approval or for an explicitly self-attested payment.', 409, 'PAYMENT_ALLOCATION_LOCKED');
      if (String(payment.entity_id) !== cleanEntity || Number(payment.ledger_id) !== cleanLedger) {
        throw new TreasuryError('Payment allocation is outside the active entity or ledger.', 403, 'PAYMENT_SCOPE_MISMATCH');
      }
      if (cleanCurrency !== String(payment.currency).toUpperCase()) throw new TreasuryError('Allocation currency must match payment currency.', 422, 'PAYMENT_CURRENCY_MISMATCH');
      if (cleanProviderName.toLocaleLowerCase() !== String(payment.beneficiary_name).trim().toLocaleLowerCase()) {
        throw new TreasuryError('Allocation provider must match the payment beneficiary.', 409, 'PAYMENT_PROVIDER_MISMATCH');
      }
      if (!String(payment.beneficiary_ref || '').trim() ||
          cleanProviderReference.toLocaleLowerCase() !== String(payment.beneficiary_ref).trim().toLocaleLowerCase()) {
        throw new TreasuryError('A payment beneficiary reference is required and must match the allocation provider reference.', 409, 'PAYMENT_PROVIDER_REFERENCE_MISMATCH');
      }
      const duplicate = db.prepare('SELECT * FROM treasury_payment_allocations WHERE allocation_id = ?').get(cleanAllocationId);
      if (duplicate) {
        const same = Number(duplicate.payment_id) === Number(paymentId) &&
          String(duplicate.agreement_id) === cleanAgreementId &&
          Number(duplicate.amount_cents) === amount &&
          String(duplicate.invoice_reference) === cleanInvoiceReference;
        if (!same) throw new TreasuryError('Allocation ID was reused with different payment data.', 409, 'PAYMENT_ALLOCATION_IDEMPOTENCY_CONFLICT');
        return { ...duplicate, idempotentReplay: true };
      }
      const current = Number(db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS total FROM treasury_payment_allocations WHERE payment_id = ? AND status <> 'REVERSED'").get(Number(paymentId)).total);
      if (current + amount > Number(payment.amount_cents)) {
        throw new TreasuryError('Payment allocations cannot exceed the approved payment amount.', 422, 'PAYMENT_OVER_ALLOCATED', {
          paymentAmountCents: Number(payment.amount_cents), allocatedAmountCents: current, requestedAmountCents: amount,
        });
      }
      const info = db.prepare(`
        INSERT INTO treasury_payment_allocations (
          allocation_id, payment_id, entity_id, ledger_id, agreement_id, profile_id, deed_id,
          component_type, amount_cents, currency, provider_name, provider_reference,
          invoice_reference, effective_date, source_reference, evidence_json, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        cleanAllocationId, Number(paymentId), cleanEntity, cleanLedger, cleanAgreementId,
        Number(profileId), Number(deedId), cleanComponent, amount, cleanCurrency,
        cleanProviderName, cleanProviderReference, cleanInvoiceReference, cleanDate,
        cleanSourceReference, JSON.stringify(evidence), cleanActor
      );
      return db.prepare('SELECT * FROM treasury_payment_allocations WHERE id = ?').get(Number(info.lastInsertRowid));
    });
  }

  function approvePayment({ paymentId, approverId, entityId = null, ledgerId = null } = {}) {
    return withTransaction(db, () => {
      const p = db
        .prepare('SELECT id, status, initiated_by AS initiatedBy, entity_id AS entityId, ledger_id AS ledgerId FROM treasury_payments WHERE id = ?')
        .get(Number(paymentId));
      if (!p) throw new TreasuryError(`Payment #${paymentId} not found.`, 404, 'PAYMENT_NOT_FOUND');
      if (entityId !== null && String(p.entityId) !== String(entityId) || ledgerId !== null && Number(p.ledgerId) !== Number(ledgerId)) throw new TreasuryError('Payment is outside the active entity or ledger.', 403, 'PAYMENT_SCOPE_MISMATCH');
      if (p.status !== 'PENDING_APPROVAL') {
        throw new TreasuryError(`Payment #${paymentId} is not pending approval (status: ${p.status}).`, 409, 'INVALID_PAYMENT_STATE');
      }
      if (String(approverId || '').trim().toLowerCase() === String(p.initiatedBy || '').trim().toLowerCase()) {
        throw new TreasuryError(
          'Segregation of Duties violation: payment initiator cannot approve their own payment.',
          403,
          'SOD_SELF_APPROVAL_FORBIDDEN'
        );
      }
      db.prepare("UPDATE treasury_payments SET status = 'APPROVED', approved_by = ?, updated_at = ? WHERE id = ?").run(
        String(approverId),
        utcNowIso(),
        Number(paymentId)
      );
      return db
        .prepare(`
          SELECT id, book_id AS bookId, source_account_id AS sourceAccountId,
                 beneficiary_name AS beneficiaryName, rail, amount_cents AS amountCents,
                 status, initiated_by AS initiatedBy, approved_by AS approvedBy
          FROM treasury_payments WHERE id = ?
        `)
        .get(Number(paymentId));
    });
  }

  function releasePayment({ paymentId, releasedBy, releaseReference, entityId, ledgerId } = {}) {
    const actor = String(releasedBy || '').trim();
    const reference = String(releaseReference || '').trim();
    const entity = String(entityId || '').trim();
    const ledger = Number(ledgerId);
    if (!actor || !reference || reference.length > 160) throw new TreasuryError('Authenticated release actor and external payment reference are required.', 400, 'PAYMENT_RELEASE_EVIDENCE_REQUIRED');
    if (!entity || !Number.isSafeInteger(ledger) || ledger <= 0) throw new TreasuryError('A valid entity and ledger scope are required.', 400, 'PAYMENT_SCOPE_REQUIRED');
    return withTransaction(db, () => {
      const payment = db.prepare('SELECT * FROM treasury_payments WHERE id = ?').get(Number(paymentId));
      if (!payment) throw new TreasuryError('Treasury payment not found.', 404, 'PAYMENT_NOT_FOUND');
      if (payment.status !== 'APPROVED') throw new TreasuryError('Only an approved payment can be released.', 409, 'INVALID_PAYMENT_STATE');
      if (String(payment.entity_id) !== entity || Number(payment.ledger_id) !== ledger) throw new TreasuryError('Payment is outside the active entity or ledger.', 403, 'PAYMENT_SCOPE_MISMATCH');
      if (Number(payment.self_attested || 0) !== 1 && [payment.initiated_by, payment.approved_by].some((name) => String(name || '').trim().toLocaleLowerCase() === actor.toLocaleLowerCase())) {
        throw new TreasuryError('Segregation of Duties violation: a maker or approver cannot release the payment.', 403, 'SOD_PAYMENT_RELEASE_FORBIDDEN');
      }
      const allocations = db.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents),0) AS total FROM treasury_payment_allocations WHERE payment_id = ? AND status = 'ALLOCATED'").get(Number(paymentId));
      if (Number(allocations.count) < 1 || Number(allocations.total) !== Number(payment.amount_cents)) {
        throw new TreasuryError('Payment cannot be released until its component allocations exactly equal the payment amount.', 409, 'PAYMENT_ALLOCATION_TOTAL_MISMATCH', {
          paymentAmountCents: Number(payment.amount_cents), allocatedAmountCents: Number(allocations.total),
        });
      }
      db.prepare("UPDATE treasury_payments SET status = 'RELEASED', release_reference = ?, released_by = ?, released_at = ?, updated_at = ? WHERE id = ? AND status = 'APPROVED'")
        .run(reference, actor, utcNowIso(), utcNowIso(), Number(paymentId));
      return db.prepare('SELECT * FROM treasury_payments WHERE id = ?').get(Number(paymentId));
    });
  }

  function settleProviderRemittance({ paymentId, statementLineId, settledBy, entityId, ledgerId } = {}) {
    const actor = String(settledBy || '').trim();
    const entity = String(entityId || '').trim();
    const ledger = Number(ledgerId);
    if (!actor) throw new TreasuryError('Settlement actor is required.', 400, 'PAYMENT_SETTLEMENT_ACTOR_REQUIRED');
    if (!entity || !Number.isSafeInteger(ledger) || ledger <= 0) throw new TreasuryError('A valid entity and ledger scope are required.', 400, 'PAYMENT_SCOPE_REQUIRED');
    return withTransaction(db, () => {
      const payment = db.prepare('SELECT * FROM treasury_payments WHERE id = ?').get(Number(paymentId));
      if (!payment) throw new TreasuryError('Treasury payment not found.', 404, 'PAYMENT_NOT_FOUND');
      if (payment.status === 'SETTLED') {
        const existing = db.prepare('SELECT * FROM treasury_payment_settlements WHERE payment_id = ?').get(Number(paymentId));
        if (existing && Number(existing.statement_line_id) === Number(statementLineId)) return { payment, settlement: existing, idempotentReplay: true };
        throw new TreasuryError('Payment is already settled against different bank evidence.', 409, 'PAYMENT_ALREADY_SETTLED');
      }
      if (payment.status !== 'RELEASED') throw new TreasuryError('Only a released payment can be settled from bank evidence.', 409, 'PAYMENT_NOT_RELEASED');
      if (String(payment.entity_id) !== entity || Number(payment.ledger_id) !== ledger) throw new TreasuryError('Payment is outside the active entity or ledger.', 403, 'PAYMENT_SCOPE_MISMATCH');

      const row = db.prepare(`
        SELECT l.id AS statementLineId, l.import_id AS importId, l.account_id AS accountId,
               l.external_ref AS externalRef, l.txn_type AS txnType, l.amount_cents AS amountCents,
               l.value_date AS valueDate, l.currency, l.counterparty_name AS counterpartyName,
               l.parsed_record_sha256 AS parsedRecordSha256, l.raw_record_json AS rawRecordJson,
               l.transaction_id AS transactionId, l.status AS lineStatus,
               i.file_sha256 AS importFileSha256,
               t.external_ref AS transactionExternalRef, t.txn_type AS transactionType,
               t.amount_cents AS transactionAmountCents, t.clearing_status AS clearingStatus,
               t.reconciliation_status AS reconciliationStatus, t.journal_entry_id AS journalEntryId,
               t.books_ledger_event_id AS booksLedgerEventId, t.account_id AS transactionAccountId
        FROM treasury_statement_lines l
        JOIN treasury_statement_imports i ON i.id = l.import_id
        JOIN treasury_transactions t ON t.id = l.transaction_id
        WHERE l.id = ?
      `).get(Number(statementLineId));
      if (!row) throw new TreasuryError('A matched bank statement line and Treasury transaction are required.', 409, 'PAYMENT_BANK_EVIDENCE_NOT_MATCHED');
      if (row.lineStatus !== 'MATCHED' || Number(row.transactionId) <= 0) throw new TreasuryError('Statement line must be matched and not previously settled.', 409, 'PAYMENT_BANK_EVIDENCE_NOT_MATCHED');
      if (Number(row.accountId) !== Number(payment.source_account_id) || Number(row.transactionAccountId) !== Number(payment.source_account_id)) {
        throw new TreasuryError('Bank statement evidence belongs to a different source account.', 409, 'PAYMENT_BANK_ACCOUNT_MISMATCH');
      }
      if (String(row.txnType).toUpperCase() !== 'PAYMENT' || String(row.transactionType).toUpperCase() !== 'PAYMENT' ||
          Number(row.amountCents) !== -Number(payment.amount_cents) ||
          Number(row.transactionAmountCents) !== -Number(payment.amount_cents) ||
          String(row.currency).toUpperCase() !== String(payment.currency).toUpperCase()) {
        throw new TreasuryError('Bank statement amount, sign, type or currency does not exactly match the released payment.', 409, 'PAYMENT_BANK_AMOUNT_MISMATCH');
      }
      if (!payment.release_reference || String(row.externalRef) !== String(payment.release_reference) ||
          String(row.transactionExternalRef) !== String(payment.release_reference)) {
        throw new TreasuryError('Bank statement reference does not match the released payment reference.', 409, 'PAYMENT_BANK_REFERENCE_MISMATCH');
      }
      if (String(row.clearingStatus).toUpperCase() !== 'CLEARED' || String(row.reconciliationStatus).toUpperCase() !== 'POSTED' ||
          !Number.isSafeInteger(Number(row.booksLedgerEventId)) || Number(row.booksLedgerEventId) <= 0 ||
          !Number.isSafeInteger(Number(row.journalEntryId)) || Number(row.journalEntryId) <= 0) {
        throw new TreasuryError('The matched bank transaction must be cleared and its separate Books event and journal acknowledgements must be persisted before remittance acknowledgement.', 409, 'PAYMENT_BOOKS_EVIDENCE_PENDING');
      }
      if (!String(row.counterpartyName || '').trim() ||
          String(row.counterpartyName).trim().toLocaleLowerCase() !== String(payment.beneficiary_name).trim().toLocaleLowerCase()) {
        throw new TreasuryError('Bank statement counterparty is missing or does not match the payment beneficiary.', 409, 'PAYMENT_BENEFICIARY_MISMATCH');
      }
      const allocations = db.prepare("SELECT * FROM treasury_payment_allocations WHERE payment_id = ? AND status = 'ALLOCATED' ORDER BY id").all(Number(paymentId));
      const allocationTotal = allocations.reduce((sum, allocation) => sum + Number(allocation.amount_cents), 0);
      if (!allocations.length || allocationTotal !== Number(payment.amount_cents)) {
        throw new TreasuryError('Released payment allocations no longer reconcile to the exact payment amount.', 409, 'PAYMENT_ALLOCATION_TOTAL_MISMATCH');
      }
      for (const allocation of allocations) {
        if (String(allocation.entity_id) !== entity || Number(allocation.ledger_id) !== ledger ||
            String(allocation.currency).toUpperCase() !== String(payment.currency).toUpperCase() ||
            String(allocation.provider_name).trim().toLocaleLowerCase() !== String(payment.beneficiary_name).trim().toLocaleLowerCase()) {
          throw new TreasuryError('A payment allocation has an inconsistent entity, ledger, currency or provider.', 409, 'PAYMENT_ALLOCATION_SCOPE_MISMATCH');
        }
      }

      const evidence = {
        statementImportId: Number(row.importId),
        statementLineId: Number(row.statementLineId),
        transactionId: Number(row.transactionId),
        importFileSha256: String(row.importFileSha256),
        parsedRecordSha256: String(row.parsedRecordSha256),
        rawRecord: JSON.parse(row.rawRecordJson || '{}'),
        externalReference: String(row.externalRef),
        amountCents: Number(row.amountCents),
        currency: String(row.currency),
        valueDate: String(row.valueDate),
        booksLedgerEventId: Number(row.booksLedgerEventId),
        journalEntryId: Number(row.journalEntryId),
      };
      const evidenceDigest = crypto.createHash('sha256').update(JSON.stringify({
        paymentId: Number(payment.id),
        paymentReference: String(payment.release_reference),
        evidence,
        allocations: allocations.map((allocation) => ({
          allocationId: allocation.allocation_id,
          agreementId: allocation.agreement_id,
          profileId: Number(allocation.profile_id),
          deedId: Number(allocation.deed_id),
          componentType: allocation.component_type,
          amountCents: Number(allocation.amount_cents),
          currency: allocation.currency,
          providerName: allocation.provider_name,
          providerReference: allocation.provider_reference,
          invoiceReference: allocation.invoice_reference,
          effectiveDate: allocation.effective_date,
          sourceReference: allocation.source_reference,
          allocationEvidence: JSON.parse(allocation.evidence_json || '{}'),
        })),
      })).digest('hex');
      const settledAt = utcNowIso();
      const settlementInfo = db.prepare(`
        INSERT INTO treasury_payment_settlements (
          payment_id, statement_line_id, transaction_id, books_ledger_event_id,
          journal_entry_id, bank_evidence_digest, settled_by, settled_at, evidence_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        Number(paymentId), Number(statementLineId), Number(row.transactionId),
        Number(row.booksLedgerEventId), Number(row.journalEntryId), evidenceDigest,
        actor, settledAt, JSON.stringify(evidence)
      );
      db.prepare("UPDATE treasury_payments SET status = 'SETTLED', settled_at = ?, updated_at = ? WHERE id = ? AND status = 'RELEASED'")
        .run(settledAt, settledAt, Number(paymentId));
      const lineUpdate = db.prepare("UPDATE treasury_statement_lines SET status = 'SETTLED' WHERE id = ? AND status = 'MATCHED' AND transaction_id = ?")
        .run(Number(statementLineId), Number(row.transactionId));
      if (Number(lineUpdate.changes || 0) !== 1) throw new TreasuryError('Statement line changed during payment settlement.', 409, 'PAYMENT_BANK_EVIDENCE_CONFLICT');

      const emitted = [];
      for (const allocation of allocations) {
        const eventId = 'treasury-remittance-' + crypto.randomUUID();
        const idempotencyKey = 'entry.treasury:provider-remittance:' + allocation.allocation_id;
        const payload = {
          paymentId: Number(payment.id),
          allocationId: allocation.allocation_id,
          booksLedgerEventId: Number(row.booksLedgerEventId),
          journalEntryId: Number(row.journalEntryId),
          agreementId: allocation.agreement_id,
          profileId: Number(allocation.profile_id),
          deedId: Number(allocation.deed_id),
          componentType: allocation.component_type,
          amountCents: Number(allocation.amount_cents),
          currency: String(allocation.currency),
          effectiveDate: String(row.valueDate),
          invoiceEffectiveDate: String(allocation.effective_date),
          providerName: allocation.provider_name,
          providerReference: allocation.provider_reference,
          invoiceReference: allocation.invoice_reference,
          sourceReference: allocation.source_reference,
          bankStatementImportId: Number(row.importId),
          bankStatementLineId: Number(row.statementLineId),
          treasuryTransactionId: Number(row.transactionId),
          bankEvidenceDigest: evidenceDigest,
          evidence: {
            statementImportId: evidence.statementImportId,
            statementLineId: evidence.statementLineId,
            transactionId: evidence.transactionId,
            importFileSha256: evidence.importFileSha256,
            parsedRecordSha256: evidence.parsedRecordSha256,
            externalReference: evidence.externalReference,
            amountCents: evidence.amountCents,
            currency: evidence.currency,
            valueDate: evidence.valueDate,
            booksLedgerEventId: evidence.booksLedgerEventId,
            journalEntryId: evidence.journalEntryId,
            allocationEvidence: JSON.parse(allocation.evidence_json || '{}'),
            releaseReference: String(payment.release_reference),
          },
        };
        const outbox = db.prepare(`
          INSERT INTO treasury_remittance_outbox (
            idempotency_key, source_event_id, event_type, aggregate_id, entity_id, ledger_id,
            effective_date, external_ref, description, payload_json, trace_context_json, status
          ) VALUES (?, ?, 'PROVIDER_REMITTANCE_ACKNOWLEDGED', ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
        `).run(
          idempotencyKey, eventId, Number(allocation.id), entity, ledger,
          String(row.valueDate), String(allocation.source_reference),
          'Provider remittance for ' + allocation.agreement_id + ' / ' + allocation.component_type,
          JSON.stringify({ eventType: 'PROVIDER_REMITTANCE_ACKNOWLEDGED', schemaVersion: 1,
            producerModule: 'entry.treasury', entityId: entity, ledgerId: ledger, eventId, idempotencyKey, payload }),
          serializeCurrentTraceContext()
        );
        const outboxId = Number(outbox.lastInsertRowid);
        db.prepare("UPDATE treasury_payment_allocations SET status = 'SETTLED', outbox_event_id = ? WHERE id = ? AND status = 'ALLOCATED'")
          .run(outboxId, Number(allocation.id));
        emitted.push({ allocationId: allocation.allocation_id, outboxEventId: outboxId, eventId, idempotencyKey });
      }
      return {
        paymentId: Number(payment.id),
        settlementId: Number(settlementInfo.lastInsertRowid),
        statementLineId: Number(row.statementLineId),
        transactionId: Number(row.transactionId),
        bankEvidenceDigest: evidenceDigest,
        allocations: emitted,
        idempotentReplay: false,
      };
    });
  }

  function reverseProviderRemittance({
    allocationId, statementLineId, amountCents, reason, reversedBy, entityId, ledgerId,
  } = {}) {
    const actor = String(reversedBy || '').trim();
    const cleanReason = String(reason || '').trim();
    const amount = Number(amountCents);
    const entity = String(entityId || '').trim();
    const ledger = Number(ledgerId);
    if (!actor || cleanReason.length < 5) throw new TreasuryError('A reversal actor and reason of at least five characters are required.', 400, 'REMITTANCE_REVERSAL_REASON_REQUIRED');
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new TreasuryError('Reversal amount must be positive integer cents.', 400, 'INVALID_AMOUNT');
    if (!entity || !Number.isSafeInteger(ledger) || ledger <= 0) throw new TreasuryError('A valid entity and ledger scope are required.', 400, 'PAYMENT_SCOPE_REQUIRED');
    return withTransaction(db, () => {
      const allocation = db.prepare('SELECT * FROM treasury_payment_allocations WHERE allocation_id = ?').get(String(allocationId || ''));
      if (!allocation) throw new TreasuryError('Provider remittance allocation not found.', 404, 'REMITTANCE_ALLOCATION_NOT_FOUND');
      if (String(allocation.entity_id) !== entity || Number(allocation.ledger_id) !== ledger) {
        throw new TreasuryError('Provider remittance allocation is outside the active entity or ledger.', 403, 'PAYMENT_SCOPE_MISMATCH');
      }
      const priorReversal = db.prepare('SELECT * FROM treasury_payment_reversals WHERE statement_line_id = ?').get(Number(statementLineId));
      if (priorReversal) {
        if (Number(priorReversal.allocation_id) !== Number(allocation.id) ||
            Number(priorReversal.amount_cents) !== amount || String(priorReversal.reason) !== cleanReason) {
          throw new TreasuryError('Bank reversal evidence was already applied to a different allocation or amount.', 409, 'REMITTANCE_REVERSAL_EVIDENCE_CONFLICT');
        }
        return {
          reversalId: priorReversal.reversal_id,
          originalAllocationId: allocation.allocation_id,
          originalEventId: allocation.leasing_event_id,
          amountCents: Number(priorReversal.amount_cents),
          bankEvidenceDigest: priorReversal.bank_evidence_digest,
          outboxEventId: Number(priorReversal.outbox_event_id),
          idempotentReplay: true,
        };
      }
      if (allocation.status !== 'ACKNOWLEDGED' || !allocation.leasing_event_id) {
        throw new TreasuryError('Only a provider remittance acknowledged by Leasing and not fully reversed can be reversed.', 409, 'REMITTANCE_NOT_ACKNOWLEDGED');
      }
      const payment = db.prepare('SELECT * FROM treasury_payments WHERE id = ?').get(Number(allocation.payment_id));
      if (!payment || String(payment.entity_id) !== entity || Number(payment.ledger_id) !== ledger) {
        throw new TreasuryError('Original Treasury payment is outside the active entity or ledger.', 403, 'PAYMENT_SCOPE_MISMATCH');
      }
      if (payment.status !== 'SETTLED') throw new TreasuryError('Only a settled Treasury payment can have a provider remittance reversed.', 409, 'PAYMENT_NOT_SETTLED');
      const alreadyReversed = Number(db.prepare(
        'SELECT COALESCE(SUM(amount_cents),0) AS total FROM treasury_payment_reversals WHERE allocation_id = ?'
      ).get(Number(allocation.id)).total);
      const remaining = Number(allocation.amount_cents) - alreadyReversed;
      if (amount > remaining) {
        throw new TreasuryError('Reversal exceeds the un-reversed acknowledged allocation amount.', 409, 'REMITTANCE_REVERSAL_OVER_ALLOCATED', {
          allocationAmountCents: Number(allocation.amount_cents), alreadyReversedCents: alreadyReversed, requestedReversalCents: amount,
        });
      }
      const row = db.prepare(`
        SELECT l.id AS statementLineId, l.import_id AS importId, l.account_id AS accountId,
               l.external_ref AS externalRef, l.txn_type AS txnType, l.amount_cents AS amountCents,
               l.value_date AS valueDate, l.currency, l.counterparty_name AS counterpartyName,
               l.parsed_record_sha256 AS parsedRecordSha256, l.raw_record_json AS rawRecordJson,
               l.transaction_id AS transactionId, l.status AS lineStatus,
               i.file_sha256 AS importFileSha256,
               t.external_ref AS transactionExternalRef, t.txn_type AS transactionType,
               t.amount_cents AS transactionAmountCents, t.clearing_status AS clearingStatus,
               t.reconciliation_status AS reconciliationStatus, t.journal_entry_id AS journalEntryId,
               t.books_ledger_event_id AS booksLedgerEventId, t.account_id AS transactionAccountId
        FROM treasury_statement_lines l
        JOIN treasury_statement_imports i ON i.id = l.import_id
        JOIN treasury_transactions t ON t.id = l.transaction_id
        WHERE l.id = ?
      `).get(Number(statementLineId));
      if (!row || row.lineStatus !== 'MATCHED' || Number(row.transactionId) <= 0) {
        throw new TreasuryError('A matched bank reversal statement line and Treasury transaction are required.', 409, 'REMITTANCE_REVERSAL_BANK_EVIDENCE_NOT_MATCHED');
      }
      if (Number(row.accountId) !== Number(payment.source_account_id) ||
          Number(row.transactionAccountId) !== Number(payment.source_account_id)) {
        throw new TreasuryError('Bank reversal evidence belongs to a different source account.', 409, 'PAYMENT_BANK_ACCOUNT_MISMATCH');
      }
      if (String(row.txnType).toUpperCase() !== 'RECEIPT' || String(row.transactionType).toUpperCase() !== 'RECEIPT' ||
          Number(row.amountCents) !== amount || Number(row.transactionAmountCents) !== amount ||
          String(row.currency).toUpperCase() !== String(allocation.currency).toUpperCase()) {
        throw new TreasuryError('Bank reversal amount, sign, type or currency does not match the reversal request.', 409, 'REMITTANCE_REVERSAL_BANK_AMOUNT_MISMATCH');
      }
      if (String(row.clearingStatus).toUpperCase() !== 'CLEARED' || String(row.reconciliationStatus).toUpperCase() !== 'POSTED' ||
          !Number.isSafeInteger(Number(row.booksLedgerEventId)) || Number(row.booksLedgerEventId) <= 0 ||
          !Number.isSafeInteger(Number(row.journalEntryId)) || Number(row.journalEntryId) <= 0) {
        throw new TreasuryError('The bank reversal transaction must be cleared and its Books event and journal acknowledgement persisted.', 409, 'REMITTANCE_REVERSAL_BOOKS_EVIDENCE_PENDING');
      }
      if (String(row.counterpartyName || '').trim().toLocaleLowerCase() !== String(allocation.provider_name).trim().toLocaleLowerCase()) {
        throw new TreasuryError('Bank reversal counterparty does not match the original provider.', 409, 'PAYMENT_BENEFICIARY_MISMATCH');
      }
      const evidence = {
        statementImportId: Number(row.importId),
        statementLineId: Number(row.statementLineId),
        transactionId: Number(row.transactionId),
        importFileSha256: String(row.importFileSha256),
        parsedRecordSha256: String(row.parsedRecordSha256),
        rawRecord: JSON.parse(row.rawRecordJson || '{}'),
        externalReference: String(row.externalRef),
        amountCents: Number(row.amountCents),
        currency: String(row.currency),
        valueDate: String(row.valueDate),
        booksLedgerEventId: Number(row.booksLedgerEventId),
        journalEntryId: Number(row.journalEntryId),
      };
      const reversalId = 'treasury-reversal-' + crypto.randomUUID();
      const originalSettlement = db.prepare('SELECT bank_evidence_digest FROM treasury_payment_settlements WHERE payment_id = ?').get(Number(payment.id));
      const originalBankEvidenceDigest = String(originalSettlement?.bank_evidence_digest || '');
      const evidenceDigest = crypto.createHash('sha256').update(JSON.stringify({
        originalBankEvidenceDigest,
        originalAllocationId: allocation.allocation_id,
        originalEventId: allocation.leasing_event_id,
        paymentId: Number(payment.id),
        agreementId: allocation.agreement_id,
        componentType: allocation.component_type,
        providerName: allocation.provider_name,
        providerReference: allocation.provider_reference,
        invoiceReference: allocation.invoice_reference,
        reversalId,
        amountCents: amount,
        currency: allocation.currency,
        reason: cleanReason,
        evidence,
      })).digest('hex');
      const eventId = 'treasury-remittance-reversal-' + crypto.randomUUID();
      const idempotencyKey = 'entry.treasury:provider-remittance-reversal:' + reversalId;
      const payload = {
        reversalId,
        originalEventId: allocation.leasing_event_id,
        originalAllocationId: allocation.allocation_id,
        paymentId: Number(payment.id),
        booksLedgerEventId: Number(row.booksLedgerEventId),
        journalEntryId: Number(row.journalEntryId),
        agreementId: allocation.agreement_id,
        profileId: Number(allocation.profile_id),
        deedId: Number(allocation.deed_id),
        componentType: allocation.component_type,
        amountCents: amount,
        currency: allocation.currency,
        effectiveDate: String(row.valueDate),
        providerName: allocation.provider_name,
        providerReference: allocation.provider_reference,
        invoiceReference: allocation.invoice_reference,
        sourceReference: String(row.externalRef),
        bankStatementImportId: Number(row.importId),
        bankStatementLineId: Number(row.statementLineId),
        treasuryTransactionId: Number(row.transactionId),
        bankEvidenceDigest: evidenceDigest,
        reason: cleanReason,
        evidence: {
          statementImportId: evidence.statementImportId,
          statementLineId: evidence.statementLineId,
          transactionId: evidence.transactionId,
          importFileSha256: evidence.importFileSha256,
          parsedRecordSha256: evidence.parsedRecordSha256,
          externalReference: evidence.externalReference,
          amountCents: evidence.amountCents,
          currency: evidence.currency,
          valueDate: evidence.valueDate,
          booksLedgerEventId: evidence.booksLedgerEventId,
          journalEntryId: evidence.journalEntryId,
          originalBankEvidenceDigest,
        },
      };
      const envelope = {
        eventType: 'PROVIDER_REMITTANCE_REVERSED',
        schemaVersion: 1,
        producerModule: 'entry.treasury',
        entityId: entity,
        ledgerId: ledger,
        eventId,
        idempotencyKey,
        payload,
      };
      const outbox = db.prepare(`
        INSERT INTO treasury_remittance_outbox (
          idempotency_key, source_event_id, event_type, aggregate_id, entity_id, ledger_id,
          effective_date, external_ref, description, payload_json, trace_context_json, status
        ) VALUES (?, ?, 'PROVIDER_REMITTANCE_REVERSED', ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
      `).run(
        idempotencyKey, eventId, Number(allocation.id), entity, ledger, String(row.valueDate),
        String(row.externalRef), 'Provider remittance reversal: ' + cleanReason, JSON.stringify(envelope),
        serializeCurrentTraceContext()
      );
      const outboxId = Number(outbox.lastInsertRowid);
      db.prepare(`
        INSERT INTO treasury_payment_reversals (
          reversal_id, allocation_id, payment_id, statement_line_id, transaction_id,
          books_ledger_event_id, journal_entry_id, amount_cents, reason, reversed_by,
          bank_evidence_digest, evidence_json, outbox_event_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        reversalId, Number(allocation.id), Number(payment.id), Number(row.statementLineId),
        Number(row.transactionId), Number(row.booksLedgerEventId), Number(row.journalEntryId),
        amount, cleanReason, actor, evidenceDigest, JSON.stringify(evidence), outboxId
      );
      db.prepare("UPDATE treasury_statement_lines SET status = 'SETTLED' WHERE id = ? AND status = 'MATCHED' AND transaction_id = ?")
        .run(Number(statementLineId), Number(row.transactionId));
      return {
        reversalId,
        originalAllocationId: allocation.allocation_id,
        originalEventId: allocation.leasing_event_id,
        amountCents: amount,
        bankEvidenceDigest: evidenceDigest,
        outboxEventId: outboxId,
        eventId,
        idempotencyKey,
        remainingUnreversedCents: remaining - amount,
        idempotentReplay: false,
      };
    });
  }

  function replayTreasuryRemittanceOutboxEvent({
    outboxEventId, replayedBy, reason, entityId, ledgerId,
  } = {}) {
    const actor = String(replayedBy || '').trim();
    const cleanReason = String(reason || '').trim();
    const entity = String(entityId || '').trim();
    const ledger = Number(ledgerId);
    if (!actor || cleanReason.length < 5) throw new TreasuryError('Replay actor and reason of at least five characters are required.', 400, 'REMITTANCE_REPLAY_REASON_REQUIRED');
    if (!entity || !Number.isSafeInteger(ledger) || ledger <= 0) throw new TreasuryError('A valid entity and ledger scope are required.', 400, 'PAYMENT_SCOPE_REQUIRED');
    return withTransaction(db, () => {
      const row = db.prepare('SELECT * FROM treasury_remittance_outbox WHERE id = ?').get(Number(outboxEventId));
      if (!row || String(row.entity_id) !== entity || Number(row.ledger_id) !== ledger) {
        throw new TreasuryError('Treasury remittance outbox event not found in the active entity/ledger.', 404, 'REMITTANCE_OUTBOX_EVENT_NOT_FOUND');
      }
      if (row.status !== 'dead_letter') {
        throw new TreasuryError('Only a dead-lettered remittance event can be manually replayed.', 409, 'REMITTANCE_OUTBOX_NOT_DEAD_LETTERED');
      }
      let envelope;
      try { envelope = JSON.parse(row.payload_json || '{}'); }
      catch { throw new TreasuryError('Dead-lettered remittance envelope is malformed and cannot be replayed.', 409, 'REMITTANCE_OUTBOX_ENVELOPE_INVALID'); }
      if (!row.source_event_id || envelope.eventId !== row.source_event_id ||
          envelope.idempotencyKey !== row.idempotency_key ||
          String(envelope.entityId || '') !== entity || Number(envelope.ledgerId) !== ledger) {
        throw new TreasuryError('Dead-lettered remittance identity or scope evidence is inconsistent.', 409, 'REMITTANCE_OUTBOX_IDENTITY_INVALID');
      }
      const replayedAt = utcNowIso();
      db.prepare(`
        INSERT INTO treasury_remittance_outbox_replays (
          outbox_event_id, source_event_id, idempotency_key, previous_attempts,
          replayed_by, reason, replayed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        Number(row.id), row.source_event_id, row.idempotency_key, Number(row.attempts || 0),
        actor, cleanReason, replayedAt
      );
      db.prepare(`
        UPDATE treasury_remittance_outbox
        SET status = 'pending', attempts = 0, next_retry_at = NULL, last_error = '',
            request_id = '', response_json = NULL, leasing_event_id = NULL,
            posted_at = NULL, lease_token = NULL, lease_expires_at = NULL,
            replay_count = replay_count + 1
        WHERE id = ? AND status = 'dead_letter'
      `).run(Number(row.id));
      return {
        outboxEventId: Number(row.id),
        sourceEventId: row.source_event_id,
        idempotencyKey: row.idempotency_key,
        replayCount: Number(row.replay_count || 0) + 1,
        previousAttempts: Number(row.attempts || 0),
        status: 'pending',
      };
    });
  }

  function enqueueOutboxEvent({
    eventType,
    aggregateId,
    entityId = 'default',
    ledgerId = 1,
    effectiveDate = utcNowIso().slice(0, 10),
    externalRef = '',
    description = '',
    payload = {},
    idempotencyKey = null,
    actor = null,
    sourceActionRef = '',
    sourceRecordRef = '',
  } = {}) {
    const cleanEffDate = String(effectiveDate).slice(0, 10);
    const deterministicDigest = crypto
      .createHash('sha256')
      .update(`${eventType}|${aggregateId}|${cleanEffDate}|${externalRef}|${JSON.stringify(payload || {})}`)
      .digest('hex')
      .slice(0, 16);
    const idem = String(idempotencyKey || '').trim() || `tr_${eventType.toLowerCase()}_${aggregateId}_${deterministicDigest}`;
    const info = db
      .prepare(`
        INSERT INTO treasury_events_outbox (
          idempotency_key, event_type, aggregate_id, entity_id, ledger_id,
          effective_date, external_ref, description, payload_json, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
      `)
      .run(
        idem,
        String(eventType),
        Number(aggregateId),
        String(entityId),
        Number(ledgerId),
        String(effectiveDate).slice(0, 10),
        String(externalRef),
        String(description),
        JSON.stringify(payload ?? {})
      );
    const outboxEventId = Number(info.lastInsertRowid);
    attachOutboxProvenance(db, 'treasury_events_outbox', outboxEventId, actor, {
      sourceActionRef: sourceActionRef || `treasury.${String(eventType || 'event').toLowerCase()}`,
      sourceRecordRef: sourceRecordRef || `treasury_aggregate:${Number(aggregateId)}`,
      sourceEventRef: `treasury_events_outbox:${outboxEventId}`,
      fallbackSystemActorId: 'system:treasury.internal',
    });
    return {
      outboxEventId,
      idempotencyKey: idem,
      eventType: String(eventType),
      status: 'pending',
    };
  }

  /**
   * Short-Term Receipts & Payments Cash Forecast on a cleared-funds basis.
   */
  function computeCashForecast({
    bookId = 'default',
    asOfDate = utcNowIso().slice(0, 10),
    scheduledInflowsCents = 0,
    scheduledOutflowsCents = 0,
    actualClosingCents = null,
  } = {}) {
    const accts = listAccounts({ bookId });
    const openingClearedCents = accts
      .filter((a) => a.accountType !== 'ESCROW_TRUST')
      .reduce((s, a) => s + Number(a.clearedBalanceCents || 0), 0);
    const inflows = Math.round(Number(scheduledInflowsCents || 0));
    const outflows = Math.round(Number(scheduledOutflowsCents || 0));
    const forecastClosingCents = openingClearedCents + inflows - outflows;
    const varianceCents =
      actualClosingCents !== null && actualClosingCents !== undefined
        ? Math.round(Number(actualClosingCents)) - forecastClosingCents
        : null;
    return {
      bookId: String(bookId),
      asOfDate: String(asOfDate).slice(0, 10),
      openingClearedCents,
      scheduledInflowsCents: inflows,
      scheduledOutflowsCents: outflows,
      forecastClosingCents,
      actualClosingCents: actualClosingCents !== null && actualClosingCents !== undefined ? Math.round(Number(actualClosingCents)) : null,
      varianceCents,
    };
  }

  /**
   * Standardized Tier 3 Subledger Reconciliation (`control-reconciliation 1.1`, ADR-0006).
   */
  function getControlBalances({ asOfDate = utcNowIso().slice(0, 10), moduleGuid = null } = {}) {
    const cleanDate = String(asOfDate).slice(0, 10);
    const accts = listAccounts();
    let totalClearedCents = 0;
    let totalLedgerCents = 0;
    for (const a of accts) {
      const latest = db
        .prepare(`
          SELECT closing_ledger_cents AS closingLedgerCents,
                 closing_cleared_cents AS closingClearedCents
          FROM treasury_daily_balances
          WHERE account_id = ? AND balance_date <= ?
          ORDER BY balance_date DESC
          LIMIT 1
        `)
        .get(a.id, cleanDate);
      if (latest) {
        totalLedgerCents += Number(latest.closingLedgerCents || 0);
        totalClearedCents += Number(latest.closingClearedCents || 0);
      }
    }
    const pendingRows = db
      .prepare("SELECT payload_json AS payloadJson FROM treasury_events_outbox WHERE status IN ('pending', 'failed') AND effective_date <= ?")
      .all(cleanDate);
    let pendingNetCents = 0;
    for (const r of pendingRows) {
      try {
        pendingNetCents += Number(JSON.parse(r.payloadJson || '{}').amountCents || 0);
      } catch {
        // ignore
      }
    }
    return {
      asOfDate: cleanDate,
      moduleKey: 'entry.treasury',
      moduleGuid: moduleGuid || null,
      balances: [
        {
          controlAccountRole: 'CASH_AT_BANK_CLEARED',
          subledgerBalanceCents: totalClearedCents,
          subledgerBalance: Number((totalClearedCents / 100).toFixed(2)),
          activeAccountCount: accts.length,
          pendingOutboxCount: pendingRows.length,
          pendingOutboxNetCents: pendingNetCents,
        },
        {
          controlAccountRole: 'CASH_AT_BANK_LEDGER',
          subledgerBalanceCents: totalLedgerCents,
          subledgerBalance: Number((totalLedgerCents / 100).toFixed(2)),
          activeAccountCount: accts.length,
          pendingOutboxCount: pendingRows.length,
          pendingOutboxNetCents: pendingNetCents,
        },
      ],
    };
  }

  function mapPayablesRailToTreasuryRail(rail) {
    const clean = String(rail || '').trim().toUpperCase();
    if (clean === 'NPP_OSKO' || clean === 'NPP') return 'NPP';
    if (clean === 'WIRE' || clean === 'SWIFT') return 'SWIFT';
    if (clean === 'RTGS') return 'RTGS';
    if (clean === 'CHEQUE' || clean === 'CHECK') return 'CHEQUE';
    return 'ACH_BACS';
  }

  function getPayablesPaymentLink({ treasuryPaymentId = null, payablesPaymentItemId = null, entityId = 'default', ledgerId = 1 } = {}) {
    if (treasuryPaymentId) {
      return db.prepare('SELECT * FROM treasury_payables_handoffs WHERE treasury_payment_id = ?').get(Number(treasuryPaymentId)) || null;
    }
    if (payablesPaymentItemId) {
      return db.prepare(
        'SELECT * FROM treasury_payables_handoffs WHERE entity_id = ? AND ledger_id = ? AND payables_payment_item_id = ?'
      ).get(String(entityId), Number(ledgerId), Number(payablesPaymentItemId)) || null;
    }
    return null;
  }

  function resolvePayablesHandoffSourceAccount({ entityId = 'default', currency = '' } = {}) {
    const cleanEntity = String(entityId || 'default').trim() || 'default';
    const cleanCurrency = String(currency || '').trim().toUpperCase();
    if (!cleanCurrency) {
      throw new TreasuryError('Payables hand-off currency is required to resolve a Treasury source account.', 400, 'PAYABLES_HANDOFF_PAYLOAD_INVALID');
    }
    const matches = listAccounts({ bookId: cleanEntity }).filter(
      (account) =>
        String(account.status || '').toUpperCase() === 'ACTIVE' &&
        String(account.accountType || '').toUpperCase() === 'OPERATING_TRANSACTION' &&
        String(account.currency || '').toUpperCase() === cleanCurrency
    );
    if (matches.length === 0) {
      throw new TreasuryError(
        `No active OPERATING_TRANSACTION Treasury account matches entity ${cleanEntity} and currency ${cleanCurrency}.`,
        422,
        'PAYABLES_SOURCE_ACCOUNT_NOT_FOUND'
      );
    }
    if (matches.length > 1) {
      throw new TreasuryError(
        `Multiple active OPERATING_TRANSACTION Treasury accounts match entity ${cleanEntity} and currency ${cleanCurrency}.`,
        409,
        'PAYABLES_SOURCE_ACCOUNT_AMBIGUOUS'
      );
    }
    return matches[0];
  }

  function acceptPayablesHandoff({
    entityId = 'default',
    ledgerId = 1,
    payablesModuleGuid,
    payablesProducerVerified = false,
    sourceAccountId,
    handoff,
  } = {}) {
    return withTransaction(db, () => {
      const cleanGuid = String(payablesModuleGuid || '').trim();
      if (!cleanGuid && payablesProducerVerified !== true) {
        throw new TreasuryError('Authenticated Payables module GUID is required to accept a payment hand-off.', 403, 'UNTRUSTED_PAYABLES_PRODUCER');
      }
      const payload = handoff?.payload || handoff || {};
      const handoffEventId = String(handoff?.handoffEventId || payload.handoffEventId || '').trim();
      const payloadJson = JSON.stringify(payload);
      const computedSha = crypto.createHash('sha256').update(payloadJson).digest('hex');
      const suppliedSha = String(handoff?.payloadSha256 || '').trim().toLowerCase();
      if (!suppliedSha || suppliedSha !== computedSha) {
        throw new TreasuryError('Payables hand-off payload digest mismatch.', 400, 'PAYABLES_HANDOFF_DIGEST_MISMATCH');
      }
      if (
        Number(payload.contractVersion) !== 1 ||
        String(payload.eventType || '').trim() !== 'PAYABLES_PAYMENT_BATCH_HANDED_OFF'
      ) {
        throw new TreasuryError('Payables hand-off contract version or event type is invalid.', 400, 'PAYABLES_HANDOFF_PAYLOAD_INVALID');
      }
      if (payload.handoffEventId && String(payload.handoffEventId).trim() !== handoffEventId) {
        throw new TreasuryError('Payables hand-off event identity is inconsistent.', 400, 'PAYABLES_HANDOFF_PAYLOAD_INVALID');
      }

      const batchId = Number(payload.paymentBatchId);
      const itemId = Number(payload.paymentItemId);
      const invoiceId = Number(payload.invoiceId);
      const supplierId = Number(payload.supplierId);
      const amountCents = Number(payload.amountCents);
      const booksInvoiceEventId = Number(payload.booksInvoiceEventId);
      const booksInvoiceJournalEntryId = Number(payload.booksInvoiceJournalEntryId);
      const currency = String(payload.currency || '').trim().toUpperCase();
      const cleanEntity = String(entityId || payload.entityId || 'default');
      const cleanLedger = Number(ledgerId || payload.ledgerId);

      if (
        !handoffEventId ||
        !String(payload.entityId || '').trim() ||
        String(payload.entityId).trim() !== cleanEntity ||
        !Number.isSafeInteger(Number(payload.ledgerId)) ||
        Number(payload.ledgerId) !== cleanLedger ||
        [batchId, itemId, invoiceId, supplierId, amountCents, booksInvoiceEventId, booksInvoiceJournalEntryId].some((v) => !Number.isSafeInteger(v) || v <= 0) ||
        !String(payload.paymentItemIdempotencyKey || '').trim() ||
        !String(payload.supplierName || '').trim() ||
        !currency
      ) {
        throw new TreasuryError('Payables hand-off payload is incomplete or violates entity/ledger scope.', 400, 'PAYABLES_HANDOFF_PAYLOAD_INVALID');
      }

      const acct = getAccount(sourceAccountId);
      if (!acct) throw new TreasuryError(`Source Treasury account #${sourceAccountId} not found.`, 404, 'ACCOUNT_NOT_FOUND');
      if (String(acct.status || '').toUpperCase() !== 'ACTIVE') {
        throw new TreasuryError('Treasury source account must be ACTIVE.', 422, 'PAYABLES_SOURCE_ACCOUNT_INACTIVE');
      }
      if (String(acct.bookId || 'default') !== cleanEntity) {
        throw new TreasuryError('Treasury source account does not belong to the hand-off entity.', 422, 'PAYABLES_SOURCE_ACCOUNT_SCOPE_MISMATCH');
      }
      if (String(acct.currency || '').toUpperCase() !== currency) {
        throw new TreasuryError('Treasury source account currency must match Payables payment currency.', 422, 'CURRENCY_MISMATCH');
      }

      const existing = db.prepare(
        'SELECT * FROM treasury_payables_handoffs WHERE entity_id = ? AND ledger_id = ? AND payables_payment_item_id = ?'
      ).get(cleanEntity, cleanLedger, itemId);
      if (existing) {
        if (existing.handoff_event_id !== handoffEventId || existing.handoff_payload_sha256 !== computedSha) {
          throw new TreasuryError('Payables payment item was already handed off with conflicting payload.', 409, 'PAYABLES_HANDOFF_CONFLICT');
        }
        return {
          handoffId: Number(existing.id),
          treasuryPaymentId: Number(existing.treasury_payment_id),
          payablesPaymentItemId: Number(existing.payables_payment_item_id),
          status: existing.status,
          idempotentReplay: true,
        };
      }

      const payInfo = db.prepare(`
        INSERT INTO treasury_payments (
          book_id, source_account_id, beneficiary_name, beneficiary_ref, rail,
          amount_cents, currency, requested_value_date, status, initiated_by,
          approved_by, self_attested
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'APPROVED', ?, ?, 0)
      `).run(
        cleanEntity,
        Number(sourceAccountId),
        String(payload.supplierName).trim(),
        String(payload.beneficiaryRef || ''),
        mapPayablesRailToTreasuryRail(payload.paymentRail),
        amountCents,
        currency,
        String(payload.paymentDate || utcNowIso().slice(0, 10)).slice(0, 10),
        String(payload.preparedBy || 'payables-maker'),
        String(payload.approvedBy || 'payables-approver')
      );
      const treasuryPaymentId = Number(payInfo.lastInsertRowid);

      const linkInfo = db.prepare(`
        INSERT INTO treasury_payables_handoffs (
          entity_id, ledger_id, payables_module_guid, handoff_event_id, handoff_payload_sha256,
          payables_payment_batch_id, payables_payment_item_id, payment_item_idempotency_key,
          invoice_id, supplier_id, supplier_name, books_invoice_event_id, books_invoice_journal_entry_id,
          amount_cents, currency, treasury_payment_id, treasury_account_id, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACCEPTED')
      `).run(
        cleanEntity, cleanLedger, cleanGuid, handoffEventId, computedSha,
        batchId, itemId, String(payload.paymentItemIdempotencyKey).trim(),
        invoiceId, supplierId, String(payload.supplierName).trim(),
        booksInvoiceEventId, booksInvoiceJournalEntryId,
        amountCents, currency, treasuryPaymentId, Number(sourceAccountId)
      );

      return {
        handoffId: Number(linkInfo.lastInsertRowid),
        treasuryPaymentId,
        payablesPaymentItemId: itemId,
        status: 'ACCEPTED',
        idempotentReplay: false,
      };
    });
  }

  function recordPayablesPaymentExecution({
    treasuryPaymentId,
    executionReference,
    executedBy,
    executionRecordedAt = utcNowIso(),
  } = {}) {
    return withTransaction(db, () => {
      const ref = String(executionReference || '').trim();
      const actor = String(executedBy || '').trim();
      if (!ref || !actor) {
        throw new TreasuryError('executionReference and executedBy are required to record external payment execution.', 400, 'EXECUTION_METADATA_REQUIRED');
      }
      const link = db.prepare('SELECT * FROM treasury_payables_handoffs WHERE treasury_payment_id = ?').get(Number(treasuryPaymentId));
      if (!link) throw new TreasuryError(`Treasury payment #${treasuryPaymentId} has no canonical Payables linkage.`, 404, 'PAYABLES_LINK_NOT_FOUND');
      if (link.status === 'EXECUTED' && link.execution_reference === ref) {
        return { treasuryPaymentId: Number(treasuryPaymentId), status: 'EXECUTED', executionReference: ref, idempotentReplay: true };
      }
      if (link.status !== 'ACCEPTED') {
        throw new TreasuryError(`Cannot record execution from status ${link.status}.`, 409, 'INVALID_PAYMENT_STATE');
      }
      const now = utcNowIso();
      db.prepare(`
        UPDATE treasury_payables_handoffs
        SET execution_reference = ?, execution_recorded_at = ?, executed_by = ?, status = 'EXECUTED', updated_at = ?
        WHERE id = ?
      `).run(ref, String(executionRecordedAt), actor, now, Number(link.id));
      db.prepare("UPDATE treasury_payments SET status = 'RELEASED', updated_at = ? WHERE id = ?")
        .run(now, Number(treasuryPaymentId));
      return { treasuryPaymentId: Number(treasuryPaymentId), status: 'EXECUTED', executionReference: ref, idempotentReplay: false };
    });
  }

  async function settlePayablesPaymentWithBankEvidence({
    treasuryPaymentId,
    outgoingTransactionId,
    statementImportId,
    statementLineId,
    matchDecisionId,
    matchPreparedBy,
    matchApprovedBy,
    booksEventPoster,
  } = {}) {
    if (typeof booksEventPoster !== 'function') {
      throw new TreasuryError('booksEventPoster callback is required to post TREASURY_AP_PAYMENT_SETTLED to Books.', 400, 'BOOKS_POSTER_REQUIRED');
    }
    const prep = String(matchPreparedBy || '').trim();
    const appr = String(matchApprovedBy || '').trim();
    const decId = String(matchDecisionId || '').trim();
    if (!prep || !appr || !decId) {
      throw new TreasuryError('matchDecisionId, matchPreparedBy and matchApprovedBy are required for settlement.', 400, 'MATCH_APPROVAL_REQUIRED');
    }
    if (prep.toLowerCase() === appr.toLowerCase()) {
      throw new TreasuryError('Segregation of Duties violation: statement match preparer cannot approve their own match.', 403, 'SOD_SELF_APPROVAL_FORBIDDEN');
    }

    const link = db.prepare('SELECT * FROM treasury_payables_handoffs WHERE treasury_payment_id = ?').get(Number(treasuryPaymentId));
    if (!link) throw new TreasuryError(`Treasury payment #${treasuryPaymentId} has no canonical Payables linkage.`, 404, 'PAYABLES_LINK_NOT_FOUND');
    if (link.status === 'SETTLED') {
      if (
        Number(link.outgoing_transaction_id) === Number(outgoingTransactionId) &&
        Number(link.outgoing_statement_import_id) === Number(statementImportId) &&
        Number(link.outgoing_statement_line_id) === Number(statementLineId)
      ) {
        return {
          treasuryPaymentId: Number(treasuryPaymentId),
          status: 'SETTLED',
          booksLedgerEventId: Number(link.books_settlement_event_id),
          booksJournalEntryId: Number(link.books_settlement_journal_entry_id),
          booksSettlementRegisterId: Number(link.books_settlement_register_id),
          idempotentReplay: true,
        };
      }
      throw new TreasuryError('Payment is already settled with different bank evidence.', 409, 'PAYMENT_ALREADY_SETTLED');
    }
    if (link.status !== 'EXECUTED') {
      throw new TreasuryError('Payment must have recorded external execution before bank-evidenced settlement.', 409, 'PAYMENT_NOT_EXECUTED');
    }

    const acct = getAccount(Number(link.treasury_account_id));
    if (!acct || !Number.isSafeInteger(Number(acct.glAccountId)) || Number(acct.glAccountId) <= 0) {
      throw new TreasuryError('Treasury source account must be mapped to a Books GL bank control account.', 422, 'TREASURY_GL_ACCOUNT_REQUIRED');
    }

    const tx = db.prepare('SELECT * FROM treasury_transactions WHERE id = ? AND account_id = ?').get(Number(outgoingTransactionId), Number(link.treasury_account_id));
    if (!tx || tx.txn_type !== 'PAYMENT' || Math.abs(Number(tx.amount_cents)) !== Number(link.amount_cents)) {
      throw new TreasuryError('Outgoing Treasury transaction must be a PAYMENT matching the exact Payables amount on the source account.', 422, 'OUTGOING_TX_MISMATCH');
    }

    const stmtImport = db.prepare('SELECT * FROM treasury_statement_imports WHERE id = ? AND account_id = ?').get(Number(statementImportId), Number(link.treasury_account_id));
    const stmtLine = db.prepare('SELECT * FROM treasury_statement_lines WHERE id = ? AND import_id = ? AND account_id = ?').get(Number(statementLineId), Number(statementImportId), Number(link.treasury_account_id));
    if (!stmtImport || !stmtLine) {
      throw new TreasuryError('Statement import and line must belong to the Treasury source account.', 404, 'STATEMENT_EVIDENCE_NOT_FOUND');
    }
    if (Number(stmtLine.amount_cents) !== -Number(link.amount_cents)) {
      throw new TreasuryError('Statement line must be an outgoing bank debit matching the exact full Payables amount.', 422, 'STATEMENT_AMOUNT_MISMATCH');
    }
    if (String(stmtLine.value_date) !== String(tx.value_date)) {
      throw new TreasuryError('Statement line value_date must match outgoing Treasury transaction value_date.', 422, 'VALUE_DATE_MISMATCH');
    }

    const idempotencyKey = `tr_ap_settle_item_${link.payables_payment_item_id}_pay_${treasuryPaymentId}`;
    const parsedRecordSha256 = crypto.createHash('sha256').update(JSON.stringify({
      id: Number(stmtLine.id),
      lineNumber: Number(stmtLine.line_number),
      amountCents: Number(stmtLine.amount_cents),
      valueDate: stmtLine.value_date,
      externalRef: stmtLine.external_ref || '',
    })).digest('hex');

    const eventPayload = {
      contractVersion: 1,
      bankGlAccountId: Number(acct.glAccountId),
      payables: {
        paymentBatchId: Number(link.payables_payment_batch_id),
        paymentItemId: Number(link.payables_payment_item_id),
        invoiceId: Number(link.invoice_id),
        supplierId: Number(link.supplier_id),
        paymentItemIdempotencyKey: link.payment_item_idempotency_key,
        handoffEventId: link.handoff_event_id,
        handoffPayloadSha256: link.handoff_payload_sha256,
      },
      booksInvoice: {
        ledgerEventId: Number(link.books_invoice_event_id),
        journalEntryId: Number(link.books_invoice_journal_entry_id),
        amountCents: Number(link.amount_cents),
        currency: link.currency,
      },
      treasuryPayment: {
        paymentId: Number(treasuryPaymentId),
        treasuryAccountId: Number(link.treasury_account_id),
        executionReference: link.execution_reference,
        executionRecordedAt: link.execution_recorded_at,
      },
      treasuryTransaction: {
        transactionId: Number(tx.id),
        amountCents: Number(link.amount_cents),
        currency: link.currency,
        externalReference: tx.external_ref || link.execution_reference,
        valueDate: String(tx.value_date),
      },
      statementEvidence: {
        statementImportId: Number(stmtImport.id),
        statementFileSha256: String(stmtImport.file_sha256),
        sourceFormat: String(stmtImport.source_format || 'CSV'),
        parserVersion: String(stmtImport.parser_version || '1'),
        statementLineId: Number(stmtLine.id),
        lineNumber: Number(stmtLine.line_number),
        parsedRecordSha256,
        signedAmountCents: Number(stmtLine.amount_cents),
        currency: link.currency,
        externalReference: stmtLine.external_ref || tx.external_ref || link.execution_reference,
        valueDate: String(stmtLine.value_date),
      },
    };

    const booksAck = await booksEventPoster({
      idempotencyKey,
      eventType: 'TREASURY_AP_PAYMENT_SETTLED',
      sourceSystem: 'entry.treasury',
      entityId: link.entity_id,
      ledgerId: Number(link.ledger_id),
      entryDate: String(stmtLine.value_date),
      externalRef: link.execution_reference,
      description: `Bank-evidenced supplier payment settlement for Payables item #${link.payables_payment_item_id}`,
      payload: eventPayload,
    });

    const booksEventId = Number(booksAck?.eventId);
    const booksJournalId = Number(booksAck?.journalEntryId);
    const booksRegId = Number(booksAck?.settlementRegisterId);
    if (!Number.isSafeInteger(booksEventId) || booksEventId <= 0 ||
        !Number.isSafeInteger(booksJournalId) || booksJournalId <= 0 ||
        !Number.isSafeInteger(booksRegId) || booksRegId <= 0) {
      throw new TreasuryError('Books settlement acknowledgement is missing distinct eventId, journalEntryId or settlementRegisterId.', 502, 'INVALID_BOOKS_SETTLEMENT_ACK');
    }

    withTransaction(db, () => {
      const now = utcNowIso();
      db.prepare(`
        UPDATE treasury_payables_handoffs
        SET outgoing_transaction_id = ?, outgoing_statement_import_id = ?, outgoing_statement_line_id = ?,
            match_decision_id = ?, match_prepared_by = ?, match_approved_by = ?,
            books_settlement_event_id = ?, books_settlement_journal_entry_id = ?, books_settlement_register_id = ?,
            settlement_treasury_event_id = ?, status = 'SETTLED', updated_at = ?
        WHERE id = ?
      `).run(
        Number(tx.id), Number(stmtImport.id), Number(stmtLine.id),
        decId, prep, appr,
        booksEventId, booksJournalId, booksRegId,
        idempotencyKey, now, Number(link.id)
      );
      db.prepare("UPDATE treasury_payments SET status = 'SETTLED', updated_at = ? WHERE id = ?")
        .run(now, Number(treasuryPaymentId));
      db.prepare("UPDATE treasury_transactions SET reconciliation_status = 'POSTED', journal_entry_id = ? WHERE id = ?")
        .run(booksJournalId, Number(tx.id));
    });

    return {
      treasuryPaymentId: Number(treasuryPaymentId),
      payablesPaymentBatchId: Number(link.payables_payment_batch_id),
      payablesPaymentItemId: Number(link.payables_payment_item_id),
      status: 'SETTLED',
      booksLedgerEventId: booksEventId,
      booksJournalEntryId: booksJournalId,
      booksSettlementRegisterId: booksRegId,
      idempotentReplay: false,
    };
  }

  async function returnSettledPayablesPaymentWithBankEvidence({
    treasuryPaymentId,
    returnTransactionId,
    statementImportId,
    statementLineId,
    matchDecisionId,
    matchPreparedBy,
    matchApprovedBy,
    booksEventPoster,
  } = {}) {
    if (typeof booksEventPoster !== 'function') {
      throw new TreasuryError('booksEventPoster callback is required to post TREASURY_AP_PAYMENT_RETURNED to Books.', 400, 'BOOKS_POSTER_REQUIRED');
    }
    const prep = String(matchPreparedBy || '').trim();
    const appr = String(matchApprovedBy || '').trim();
    const decId = String(matchDecisionId || '').trim();
    if (!prep || !appr || !decId) {
      throw new TreasuryError('matchDecisionId, matchPreparedBy and matchApprovedBy are required for return settlement.', 400, 'MATCH_APPROVAL_REQUIRED');
    }
    if (prep.toLowerCase() === appr.toLowerCase()) {
      throw new TreasuryError('Segregation of Duties violation: return match preparer cannot approve their own match.', 403, 'SOD_SELF_APPROVAL_FORBIDDEN');
    }

    const link = db.prepare('SELECT * FROM treasury_payables_handoffs WHERE treasury_payment_id = ?').get(Number(treasuryPaymentId));
    if (!link) throw new TreasuryError(`Treasury payment #${treasuryPaymentId} has no canonical Payables linkage.`, 404, 'PAYABLES_LINK_NOT_FOUND');
    if (link.status !== 'SETTLED') {
      throw new TreasuryError(`Only SETTLED payments can record a post-settlement return (current: ${link.status}).`, 409, 'PAYMENT_NOT_SETTLED');
    }

    const retTx = db.prepare('SELECT * FROM treasury_transactions WHERE id = ? AND account_id = ?').get(Number(returnTransactionId), Number(link.treasury_account_id));
    if (!retTx || Math.abs(Number(retTx.amount_cents)) !== Number(link.amount_cents)) {
      throw new TreasuryError('Return Treasury transaction must match the exact original settled amount on the source account.', 422, 'RETURN_TX_MISMATCH');
    }

    const stmtImport = db.prepare('SELECT * FROM treasury_statement_imports WHERE id = ? AND account_id = ?').get(Number(statementImportId), Number(link.treasury_account_id));
    const stmtLine = db.prepare('SELECT * FROM treasury_statement_lines WHERE id = ? AND import_id = ? AND account_id = ?').get(Number(statementLineId), Number(statementImportId), Number(link.treasury_account_id));
    if (!stmtImport || !stmtLine) {
      throw new TreasuryError('Return statement import and line must belong to the Treasury source account.', 404, 'STATEMENT_EVIDENCE_NOT_FOUND');
    }
    if (Number(stmtLine.amount_cents) !== Number(link.amount_cents)) {
      throw new TreasuryError('Return statement line must be a positive bank credit matching the exact full settled amount.', 422, 'RETURN_STATEMENT_AMOUNT_MISMATCH');
    }

    const idempotencyKey = `tr_ap_return_item_${link.payables_payment_item_id}_pay_${treasuryPaymentId}`;
    const parsedRecordSha256 = crypto.createHash('sha256').update(JSON.stringify({
      id: Number(stmtLine.id),
      lineNumber: Number(stmtLine.line_number),
      amountCents: Number(stmtLine.amount_cents),
      valueDate: stmtLine.value_date,
      externalRef: stmtLine.external_ref || '',
    })).digest('hex');

    const eventPayload = {
      contractVersion: 1,
      originalSettlement: {
        treasuryEventId: link.settlement_treasury_event_id,
        booksSettlementRegisterId: Number(link.books_settlement_register_id),
        booksLedgerEventId: Number(link.books_settlement_event_id),
        booksJournalEntryId: Number(link.books_settlement_journal_entry_id),
        payablesPaymentBatchId: Number(link.payables_payment_batch_id),
        payablesPaymentItemId: Number(link.payables_payment_item_id),
        invoiceId: Number(link.invoice_id),
        supplierId: Number(link.supplier_id),
        treasuryPaymentId: Number(treasuryPaymentId),
        outgoingTreasuryTransactionId: Number(link.outgoing_transaction_id),
        outgoingStatementImportId: Number(link.outgoing_statement_import_id),
        outgoingStatementLineId: Number(link.outgoing_statement_line_id),
      },
      returnEvidence: {
        treasuryReturnTransactionId: Number(retTx.id),
        statementImportId: Number(stmtImport.id),
        statementFileSha256: String(stmtImport.file_sha256),
        sourceFormat: String(stmtImport.source_format || 'CSV'),
        parserVersion: String(stmtImport.parser_version || '1'),
        statementLineId: Number(stmtLine.id),
        lineNumber: Number(stmtLine.line_number),
        parsedRecordSha256,
        signedAmountCents: Number(stmtLine.amount_cents),
        currency: link.currency,
        externalReference: stmtLine.external_ref || retTx.external_ref || 'RETURN',
        valueDate: String(stmtLine.value_date),
        matchDecisionId: decId,
        matchApprovedBy: appr,
      },
    };

    const booksAck = await booksEventPoster({
      idempotencyKey,
      eventType: 'TREASURY_AP_PAYMENT_RETURNED',
      sourceSystem: 'entry.treasury',
      entityId: link.entity_id,
      ledgerId: Number(link.ledger_id),
      entryDate: String(stmtLine.value_date),
      externalRef: stmtLine.external_ref || retTx.external_ref || 'RETURN',
      description: `Bank-evidenced supplier payment return for Payables item #${link.payables_payment_item_id}`,
      payload: eventPayload,
    });

    const booksReturnEventId = Number(booksAck?.eventId);
    const booksReturnJournalEntryId = Number(booksAck?.journalEntryId);
    const booksReturnRegisterId = Number(booksAck?.returnRegisterId);
    const postingDate = String(booksAck?.postingDate || stmtLine.value_date);
    const bankValueDate = String(booksAck?.bankValueDate || stmtLine.value_date);

    if (!Number.isSafeInteger(booksReturnEventId) || booksReturnEventId <= 0 ||
        !Number.isSafeInteger(booksReturnJournalEntryId) || booksReturnJournalEntryId <= 0 ||
        !Number.isSafeInteger(booksReturnRegisterId) || booksReturnRegisterId <= 0) {
      throw new TreasuryError('Books return acknowledgement is missing distinct eventId, journalEntryId or returnRegisterId.', 502, 'INVALID_BOOKS_RETURN_ACK');
    }

    withTransaction(db, () => {
      const now = utcNowIso();
      db.prepare(`
        UPDATE treasury_payables_handoffs
        SET return_transaction_id = ?, return_statement_import_id = ?, return_statement_line_id = ?,
            return_match_decision_id = ?, return_match_prepared_by = ?, return_match_approved_by = ?,
            books_return_event_id = ?, books_return_journal_entry_id = ?, books_return_register_id = ?,
            return_posting_date = ?, return_bank_value_date = ?, status = 'RETURNED', updated_at = ?
        WHERE id = ?
      `).run(
        Number(retTx.id), Number(stmtImport.id), Number(stmtLine.id),
        decId, prep, appr,
        booksReturnEventId, booksReturnJournalEntryId, booksReturnRegisterId,
        postingDate, bankValueDate, now, Number(link.id)
      );
      db.prepare("UPDATE treasury_payments SET status = 'RETURNED', updated_at = ? WHERE id = ?")
        .run(now, Number(treasuryPaymentId));
      db.prepare("UPDATE treasury_transactions SET clearing_status = 'RETURNED', reconciliation_status = 'REVERSED', reversal_journal_entry_id = ? WHERE id = ?")
        .run(booksReturnJournalEntryId, Number(retTx.id));
    });

    return {
      idempotencyKey: `ap_return_item_${link.payables_payment_item_id}_reg_${booksReturnRegisterId}`,
      entityId: link.entity_id,
      ledgerId: Number(link.ledger_id),
      paymentBatchId: Number(link.payables_payment_batch_id),
      paymentItemId: Number(link.payables_payment_item_id),
      invoiceId: Number(link.invoice_id),
      supplierId: Number(link.supplier_id),
      amountCents: Number(link.amount_cents),
      currency: link.currency,
      treasuryPaymentId: Number(treasuryPaymentId),
      treasuryReturnTransactionId: Number(retTx.id),
      booksReturnEventId,
      booksReturnJournalEntryId,
      booksReturnRegisterId,
      bankValueDate,
      postingDate,
      returnEvidenceSha256: parsedRecordSha256,
    };
  }

  return {
    getAccount,
    listAccounts,
    createAccount,
    recomputeAccountBalances,
    recordTransaction,
    importStatementCsv,
    listStatementImports,
    listStatementLines,
    listReconciliations,
    getReconciliation,
    unmatchStatementLine,
    excludeStatementLine,
    completeReconciliation,
    matchStatementLine,
    createTransactionFromStatementLine,
    settleReceivablesReceipt,
    getDailyClearedBalanceFeed,
    createVirtualBucket,
    initiatePayment,
    allocatePayment,
    approvePayment,
    getPayablesPaymentLink,
    resolvePayablesHandoffSourceAccount,
    acceptPayablesHandoff,
    recordPayablesPaymentExecution,
    settlePayablesPaymentWithBankEvidence,
    returnSettledPayablesPaymentWithBankEvidence,
    releasePayment,
    settleProviderRemittance,
    reverseProviderRemittance,
    replayTreasuryRemittanceOutboxEvent,
    enqueueOutboxEvent,
    computeCashForecast,
    getControlBalances,
  };
}
