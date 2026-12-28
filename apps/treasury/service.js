/**
 * Entry.Treasury Core Domain Service (`apps/treasury/service.js`).
 *
 * Manages bank/cash accounts, value-dated transactions, three-tier balances
 * (Ledger, Cleared, Float), authoritative daily cleared balance feeds for
 * `Entry.Loan` 100% offset accounts, virtual sinking-fund buckets, dual-control
 * payment approvals, short-term cash forecasting, and outbox events.
 */

import crypto from 'node:crypto';
import { withTransaction, utcNowIso } from '../../src/models/ledger/db.js';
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

  function importStatementCsv({ accountId, fileName = 'statement.csv', csvText, importedBy = 'system' } = {}) {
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
        let lineStatus = 'UNMATCHED';
        if (existing.length === 1) {
          const tx = existing[0];
          if (tx.txnType !== row.txnType || Number(tx.amountCents) !== amount || tx.postedDate !== row.postedDate || tx.valueDate !== row.valueDate || tx.clearingStatus === 'RETURNED' || tx.reconciliationStatus === 'REVERSED') {
            throw new TreasuryError('CSV row ' + row.lineNumber + ': bank statement line conflicts with Treasury transaction #' + tx.id + '.', 409, 'STATEMENT_TRANSACTION_CONFLICT', { rowNumber: row.lineNumber, transactionId: Number(tx.id) });
          }
          transactionId = Number(tx.id);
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


  function enqueueStatementBackedEvent({ account, transactionId, txnType, amountCents, valueDate, externalRef, description, entityId = 'default', ledgerId = 1 } = {}) {
    const eventTypeMap = {
      FEE: 'TREASURY_BANK_FEE_POSTED',
      INTEREST_CREDIT: 'TREASURY_INTEREST_EARNED',
    };
    const eventType = eventTypeMap[String(txnType || '').toUpperCase()];
    if (!eventType) return null;
    const existing = db.prepare('SELECT id FROM treasury_events_outbox WHERE aggregate_id = ? AND event_type = ? ORDER BY id DESC LIMIT 1').get(Number(transactionId), eventType);
    if (existing) return { outboxEventId: Number(existing.id), idempotentReplay: true };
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
      const line = db.prepare('SELECT id, account_id AS accountId, external_ref AS externalRef, txn_type AS txnType, amount_cents AS amountCents, posted_date AS postedDate, value_date AS valueDate, currency, status, transaction_id AS transactionId FROM treasury_statement_lines WHERE id = ?').get(lineId);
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
      const outboxEvent = tx.reconciliationStatus === 'POSTED' ? null : enqueueStatementBackedEvent({ account: acct, transactionId: txId, txnType: line.txnType, amountCents: line.amountCents, valueDate: line.valueDate, externalRef: line.externalRef, description: line.description, entityId, ledgerId });
      return { statementLineId: lineId, transactionId: txId, status: 'MATCHED', matchedBy: actor, outboxEvent };
    });
  }

  function createTransactionFromStatementLine({ statementLineId, createdBy, entityId = 'default', ledgerId = 1 } = {}) {
    const lineId = Number(statementLineId);
    const actor = String(createdBy || '').trim().slice(0, 120);
    if (!Number.isSafeInteger(lineId) || lineId <= 0) throw new TreasuryError('A valid statementLineId is required.', 400, 'STATEMENT_LINE_ID_REQUIRED');
    if (!actor) throw new TreasuryError('Statement transaction creation actor is required.', 400, 'STATEMENT_CREATE_ACTOR_REQUIRED');

    return withTransaction(db, () => {
      const line = db.prepare('SELECT id, account_id AS accountId, external_ref AS externalRef, txn_type AS txnType, amount_cents AS amountCents, posted_date AS postedDate, value_date AS valueDate, currency, counterparty_name AS counterpartyName, description, status, transaction_id AS transactionId FROM treasury_statement_lines WHERE id = ?').get(lineId);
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
      const outboxEvent = enqueueStatementBackedEvent({ account: acct, transactionId: txId, txnType: line.txnType, amountCents: line.amountCents, valueDate: line.valueDate, externalRef: line.externalRef, description: line.description, entityId, ledgerId });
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
  } = {}) {
    const acct = getAccount(sourceAccountId);
    if (!acct) throw new TreasuryError(`Source account #${sourceAccountId} not found.`, 404, 'ACCOUNT_NOT_FOUND');
    const amt = Math.round(Number(amountCents || 0));
    if (amt <= 0) throw new TreasuryError('Payment amountCents must be positive.', 400, 'INVALID_AMOUNT');
    const selfAttested = governanceMode === 'SOLE_TRADER' || governanceMode === 'PERSONAL_BOOK' ? 1 : 0;
    const status = selfAttested ? 'APPROVED' : 'PENDING_APPROVAL';
    const info = db
      .prepare(`
        INSERT INTO treasury_payments (
          book_id, source_account_id, beneficiary_name, beneficiary_ref, rail,
          amount_cents, currency, requested_value_date, status, initiated_by,
          approved_by, self_attested
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        String(bookId),
        Number(sourceAccountId),
        String(beneficiaryName || '').trim(),
        String(beneficiaryRef || ''),
        String(rail || 'NPP').toUpperCase(),
        amt,
        String(currency || 'AUD').toUpperCase(),
        String(requestedValueDate).slice(0, 10),
        status,
        String(initiatedBy || 'operator'),
        selfAttested ? String(initiatedBy || 'operator') : null,
        selfAttested
      );
    return db
      .prepare(`
        SELECT id, book_id AS bookId, source_account_id AS sourceAccountId,
               beneficiary_name AS beneficiaryName, rail, amount_cents AS amountCents,
               currency, requested_value_date AS requestedValueDate, status,
               initiated_by AS initiatedBy, approved_by AS approvedBy,
               self_attested AS selfAttested
        FROM treasury_payments WHERE id = ?
      `)
      .get(Number(info.lastInsertRowid));
  }

  function approvePayment({ paymentId, approverId } = {}) {
    return withTransaction(db, () => {
      const p = db
        .prepare('SELECT id, status, initiated_by AS initiatedBy FROM treasury_payments WHERE id = ?')
        .get(Number(paymentId));
      if (!p) throw new TreasuryError(`Payment #${paymentId} not found.`, 404, 'PAYMENT_NOT_FOUND');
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
    return {
      outboxEventId: Number(info.lastInsertRowid),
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

  function acceptPayablesHandoff({
    entityId = 'default',
    ledgerId = 1,
    payablesModuleGuid,
    sourceAccountId,
    handoff,
  } = {}) {
    return withTransaction(db, () => {
      const cleanGuid = String(payablesModuleGuid || '').trim();
      if (!cleanGuid) {
        throw new TreasuryError('Authenticated Payables module GUID is required to accept a payment hand-off.', 403, 'UNTRUSTED_PAYABLES_PRODUCER');
      }
      const payload = handoff?.payload || handoff || {};
      const handoffEventId = String(handoff?.handoffEventId || payload.handoffEventId || '').trim();
      const payloadJson = JSON.stringify(payload);
      const computedSha = crypto.createHash('sha256').update(payloadJson).digest('hex');
      const suppliedSha = String(handoff?.payloadSha256 || '').trim().toLowerCase();
      if (suppliedSha && suppliedSha !== computedSha) {
        throw new TreasuryError('Payables hand-off payload digest mismatch.', 400, 'PAYABLES_HANDOFF_DIGEST_MISMATCH');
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
        String(payload.entityId || cleanEntity) !== cleanEntity ||
        Number(payload.ledgerId || cleanLedger) !== cleanLedger ||
        [batchId, itemId, invoiceId, supplierId, amountCents, booksInvoiceEventId, booksInvoiceJournalEntryId].some((v) => !Number.isSafeInteger(v) || v <= 0) ||
        !String(payload.paymentItemIdempotencyKey || '').trim() ||
        !String(payload.supplierName || '').trim() ||
        !currency
      ) {
        throw new TreasuryError('Payables hand-off payload is incomplete or violates entity/ledger scope.', 400, 'PAYABLES_HANDOFF_PAYLOAD_INVALID');
      }

      const acct = getAccount(sourceAccountId);
      if (!acct) throw new TreasuryError(`Source Treasury account #${sourceAccountId} not found.`, 404, 'ACCOUNT_NOT_FOUND');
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
    approvePayment,
    getPayablesPaymentLink,
    acceptPayablesHandoff,
    recordPayablesPaymentExecution,
    settlePayablesPaymentWithBankEvidence,
    returnSettledPayablesPaymentWithBankEvidence,
    enqueueOutboxEvent,
    computeCashForecast,
    getControlBalances,
  };
}
