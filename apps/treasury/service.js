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

  function approvePayment({ paymentId, approverId, actorIdentity = null, entityId = null, ledgerId = null } = {}) {
    return withTransaction(db, () => {
      const p = db.prepare(`
        SELECT p.id, p.status, p.initiated_by AS initiatedBy,
               h.id AS handoffId, h.entity_id AS entityId, h.ledger_id AS ledgerId
        FROM treasury_payments p
        LEFT JOIN treasury_payables_handoffs h ON h.treasury_payment_id = p.id
        WHERE p.id = ?
      `).get(Number(paymentId));
      if (!p) throw new TreasuryError(`Payment #${paymentId} not found.`, 404, 'PAYMENT_NOT_FOUND');
      if (p.status !== 'PENDING_APPROVAL') {
        throw new TreasuryError(`Payment #${paymentId} is not pending approval (status: ${p.status}).`, 409, 'INVALID_PAYMENT_STATE');
      }
      const approver = String(p.handoffId ? (actorIdentity || approverId || '') : (approverId || '')).trim();
      if (!approver) throw new TreasuryError('A stable Treasury payment approver is required.', 400, 'PAYMENT_APPROVER_REQUIRED');
      if (approver.toLowerCase() === String(p.initiatedBy || '').trim().toLowerCase()) {
        throw new TreasuryError(
          'Segregation of Duties violation: payment initiator cannot approve their own payment.',
          403,
          'SOD_SELF_APPROVAL_FORBIDDEN'
        );
      }
      if (p.handoffId && ((entityId !== null && String(entityId) !== String(p.entityId)) ||
          (ledgerId !== null && Number(ledgerId) !== Number(p.ledgerId)))) {
        throw new TreasuryError('Treasury payment is outside the authorized entity or ledger context.', 403, 'PAYMENT_HANDOFF_SCOPE_MISMATCH');
      }
      const changed = db.prepare("UPDATE treasury_payments SET status = 'APPROVED', approved_by = ?, updated_at = ? WHERE id = ? AND status = 'PENDING_APPROVAL'").run(
        approver, utcNowIso(), Number(paymentId)
      );
      if (Number(changed.changes || 0) !== 1) {
        throw new TreasuryError('Treasury payment changed before approval.', 409, 'PAYMENT_STATE_CHANGED');
      }
      if (p.handoffId) {
        db.prepare(`
          INSERT INTO treasury_payables_payment_events (handoff_id, treasury_payment_id, event_type, actor, payload_json)
          VALUES (?, ?, 'PAYMENT_APPROVED', ?, ?)
        `).run(Number(p.handoffId), Number(paymentId), approver, JSON.stringify({ entityId: p.entityId, ledgerId: Number(p.ledgerId) }));
      }
      return db.prepare(`
        SELECT id, book_id AS bookId, source_account_id AS sourceAccountId,
               beneficiary_name AS beneficiaryName, rail, amount_cents AS amountCents,
               status, initiated_by AS initiatedBy, approved_by AS approvedBy
        FROM treasury_payments WHERE id = ?
      `).get(Number(paymentId));
    });
  }

  /**
   * Accepts the immutable operational hand-off from Payables. This creates no
   * bank instruction, Treasury transaction, statement match, or Books journal.
   */
  function acceptPayablesPaymentHandoff({ idempotencyKey, entityId, ledgerId, paymentItemId,
    paymentBatchId, invoiceId, sourceInvoiceEventId, sourceInvoiceJournalEntryId,
    amountCents, currency, preparedBy, approvedBy } = {}) {
    const key = String(idempotencyKey || '').trim();
    const entity = String(entityId || '').trim();
    const ledger = Number(ledgerId);
    const itemId = Number(paymentItemId);
    const batchId = Number(paymentBatchId);
    const invId = Number(invoiceId);
    const sourceEventId = Number(sourceInvoiceEventId);
    const sourceJournalId = Number(sourceInvoiceJournalEntryId);
    const amount = Number(amountCents);
    const curr = String(currency || '').trim().toUpperCase();
    const prepared = String(preparedBy || '').trim();
    const approved = String(approvedBy || '').trim();
    if (!entity || !Number.isSafeInteger(ledger) || ledger <= 0 ||
        ![itemId, batchId, invId, sourceEventId, sourceJournalId].every((value) => Number.isSafeInteger(value) && value > 0) ||
        !Number.isSafeInteger(amount) || amount <= 0 || !/^[A-Z]{3}$/.test(curr) ||
        !prepared || !approved || prepared.toLowerCase() === approved.toLowerCase() ||
        key !== `ap_payment_handoff_${itemId}`) {
      throw new TreasuryError('Payables payment hand-off envelope is incomplete or invalid.', 422, 'PAYMENT_HANDOFF_INVALID');
    }
    const normalized = { idempotencyKey: key, entityId: entity, ledgerId: ledger, paymentItemId: itemId,
      paymentBatchId: batchId, invoiceId: invId, sourceInvoiceEventId: sourceEventId,
      sourceInvoiceJournalEntryId: sourceJournalId, amountCents: amount, currency: curr,
      preparedBy: prepared, approvedBy: approved };
    const payloadSha256 = crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');

    return withTransaction(db, () => {
      const prior = db.prepare(`
        SELECT id, idempotency_key AS idempotencyKey, payload_sha256 AS payloadSha256,
               status, payment_item_id AS paymentItemId
        FROM treasury_payables_handoffs WHERE idempotency_key = ?
      `).get(key);
      if (prior) {
        if (prior.payloadSha256 !== payloadSha256 || Number(prior.paymentItemId) !== itemId) {
          throw new TreasuryError('Payables hand-off idempotency key was reused with different immutable content.', 409, 'PAYMENT_HANDOFF_IDENTITY_CONFLICT');
        }
        return { handoffId: Number(prior.id), idempotencyKey: key, status: prior.status, replayed: true };
      }
      const duplicateItem = db.prepare(`
        SELECT id FROM treasury_payables_handoffs
        WHERE entity_id = ? AND ledger_id = ? AND payment_item_id = ?
      `).get(entity, ledger, itemId);
      const duplicateInvoiceEvent = db.prepare(`
        SELECT id FROM treasury_payables_handoffs
        WHERE entity_id = ? AND ledger_id = ? AND source_invoice_event_id = ?
      `).get(entity, ledger, sourceEventId);
      if (duplicateItem || duplicateInvoiceEvent) {
        throw new TreasuryError('Payables payment item or source invoice event already has a Treasury hand-off.', 409, 'PAYMENT_HANDOFF_IDENTITY_CONFLICT');
      }
      const info = db.prepare(`
        INSERT INTO treasury_payables_handoffs (
          idempotency_key, payload_sha256, entity_id, ledger_id, payment_item_id,
          payment_batch_id, invoice_id, source_invoice_event_id, source_invoice_journal_entry_id,
          amount_cents, currency, prepared_by, approved_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(key, payloadSha256, entity, ledger, itemId, batchId, invId, sourceEventId,
        sourceJournalId, amount, curr, prepared, approved);
      const handoffId = Number(info.lastInsertRowid);
      db.prepare(`
        INSERT INTO treasury_payables_handoff_events (handoff_id, event_type, actor, payload_json)
        VALUES (?, 'HANDOFF_RECEIVED', ?, ?)
      `).run(handoffId, `payables:${approved}`, JSON.stringify({ paymentItemId: itemId, amountCents: amount, currency: curr }));
      return { handoffId, idempotencyKey: key, status: 'RECEIVED', replayed: false };
    });
  }

  function listPayablesPaymentHandoffs({ entityId, ledgerId, status = null, limit = 50 } = {}) {
    const entity = String(entityId || '').trim();
    const ledger = Number(ledgerId);
    if (!entity || !Number.isSafeInteger(ledger) || ledger <= 0) {
      throw new TreasuryError('An authorized entity and ledger context is required.', 403, 'PAYMENT_HANDOFF_SCOPE_MISMATCH');
    }
    const cleanLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    return db.prepare(`
      SELECT h.id AS handoffId, h.payment_item_id AS paymentItemId,
             h.payment_batch_id AS paymentBatchId, h.invoice_id AS invoiceId,
             h.source_invoice_event_id AS sourceInvoiceEventId,
             h.amount_cents AS amountCents, h.currency, h.status,
             h.received_at AS receivedAt, h.treasury_payment_id AS treasuryPaymentId,
             p.status AS treasuryPaymentStatus, p.source_account_id AS sourceAccountId,
             p.beneficiary_name AS beneficiaryName, p.beneficiary_ref AS beneficiaryRef,
             p.approved_by AS approvedBy, e.id AS executionId,
             e.external_reference AS executionReference, e.execution_date AS executionDate,
             e.recorded_by AS executionRecordedBy, m.id AS statementMatchId,
             m.status AS statementMatchStatus, sl.status AS statementLineStatus,
             sl.journal_entry_id AS booksJournalEntryId
      FROM treasury_payables_handoffs h
      LEFT JOIN treasury_payments p ON p.id = h.treasury_payment_id
      LEFT JOIN treasury_payables_executions e ON e.handoff_id = h.id
      LEFT JOIN treasury_payables_statement_matches m ON m.handoff_id = h.id
      LEFT JOIN treasury_statement_lines sl ON sl.id = m.statement_line_id
      WHERE h.entity_id = ? AND h.ledger_id = ? AND (? IS NULL OR h.status = ?)
      ORDER BY h.id DESC LIMIT ?
    `).all(entity, ledger, status ? String(status) : null, status ? String(status) : null, cleanLimit);
  }

  function preparePayablesPaymentFromHandoff({
    handoffId, entityId, ledgerId, sourceAccountId, beneficiaryName, beneficiaryRef = '',
    rail = 'NPP', requestedValueDate = utcNowIso().slice(0, 10), initiatedBy,
  } = {}) {
    const actor = String(initiatedBy || '').trim();
    const entity = String(entityId || '').trim();
    const ledger = Number(ledgerId);
    const handoff = db.prepare(`
      SELECT id, entity_id AS entityId, ledger_id AS ledgerId, amount_cents AS amountCents,
             currency, status, treasury_payment_id AS treasuryPaymentId
      FROM treasury_payables_handoffs WHERE id = ?
    `).get(Number(handoffId));
    if (!handoff) throw new TreasuryError('Payables hand-off not found.', 404, 'PAYMENT_HANDOFF_NOT_FOUND');
    if (handoff.entityId !== entity || Number(handoff.ledgerId) !== ledger) {
      throw new TreasuryError('Payables hand-off is outside the authorized entity or ledger context.', 403, 'PAYMENT_HANDOFF_SCOPE_MISMATCH');
    }
    if (handoff.status === 'ACCEPTED' && handoff.treasuryPaymentId) {
      const existing = db.prepare(`
        SELECT id, book_id AS bookId, source_account_id AS sourceAccountId,
               beneficiary_name AS beneficiaryName, beneficiary_ref AS beneficiaryRef,
               rail, amount_cents AS amountCents, currency, requested_value_date AS requestedValueDate,
               status, initiated_by AS initiatedBy, approved_by AS approvedBy
        FROM treasury_payments WHERE id = ?
      `).get(Number(handoff.treasuryPaymentId));
      if (existing) return { payment: existing, idempotentReplay: true };
    }
    if (handoff.status !== 'RECEIVED' || handoff.treasuryPaymentId) {
      throw new TreasuryError('Payables hand-off is not available for payment preparation.', 409, 'PAYMENT_HANDOFF_INVALID_STATE');
    }
    if (!actor) throw new TreasuryError('A stable Treasury payment initiator is required.', 400, 'PAYMENT_INITIATOR_REQUIRED');
    const beneficiary = String(beneficiaryName || '').trim();
    if (!beneficiary) throw new TreasuryError('Beneficiary name is required to prepare the manual bank payment.', 400, 'BENEFICIARY_NAME_REQUIRED');
    const account = getAccount(sourceAccountId);
    if (!account || String(account.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') {
      throw new TreasuryError('An active source bank account is required.', 409, 'TREASURY_ACCOUNT_INACTIVE');
    }
    if (String(account.bookId) !== entity) {
      throw new TreasuryError('Source bank account is outside the Payables hand-off entity.', 403, 'PAYMENT_HANDOFF_SCOPE_MISMATCH');
    }
    if (String(account.currency).toUpperCase() !== String(handoff.currency).toUpperCase()) {
      throw new TreasuryError('Source bank account currency must match the Payables payment currency.', 409, 'PAYMENT_CURRENCY_MISMATCH');
    }
    const cleanRail = String(rail || 'NPP').toUpperCase();
    if (!['NPP', 'RTGS', 'ACH_BACS', 'SWIFT', 'DIRECT_DEBIT', 'CHEQUE'].includes(cleanRail)) {
      throw new TreasuryError('Unsupported Treasury payment rail.', 422, 'PAYMENT_RAIL_INVALID');
    }
    if (!isDateOnly(String(requestedValueDate))) {
      throw new TreasuryError('A valid requested payment date is required.', 422, 'PAYMENT_DATE_INVALID');
    }
    return withTransaction(db, () => {
      const current = db.prepare('SELECT status, treasury_payment_id AS treasuryPaymentId FROM treasury_payables_handoffs WHERE id = ?').get(Number(handoffId));
      if (!current || current.status !== 'RECEIVED' || current.treasuryPaymentId) {
        throw new TreasuryError('Payables hand-off changed before payment preparation.', 409, 'PAYMENT_HANDOFF_STATE_CHANGED');
      }
      const info = db.prepare(`
        INSERT INTO treasury_payments (
          book_id, source_account_id, beneficiary_name, beneficiary_ref, rail,
          amount_cents, currency, requested_value_date, status, initiated_by, approved_by, self_attested
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, NULL, 0)
      `).run(entity, Number(sourceAccountId), beneficiary, String(beneficiaryRef || '').trim(),
        cleanRail, Number(handoff.amountCents), String(handoff.currency), String(requestedValueDate), actor);
      const paymentId = Number(info.lastInsertRowid);
      const changed = db.prepare(`
        UPDATE treasury_payables_handoffs
        SET status = 'ACCEPTED', treasury_payment_id = ?
        WHERE id = ? AND status = 'RECEIVED' AND treasury_payment_id IS NULL
      `).run(paymentId, Number(handoffId));
      if (Number(changed.changes || 0) !== 1) {
        throw new TreasuryError('Payables hand-off changed before Treasury payment could be linked.', 409, 'PAYMENT_HANDOFF_STATE_CHANGED');
      }
      db.prepare(`
        INSERT INTO treasury_payables_payment_events (handoff_id, treasury_payment_id, event_type, actor, payload_json)
        VALUES (?, ?, 'PAYMENT_PREPARED', ?, ?)
      `).run(Number(handoffId), paymentId, actor, JSON.stringify({ sourceAccountId: Number(sourceAccountId), amountCents: Number(handoff.amountCents), currency: handoff.currency }));
      const payment = db.prepare(`
        SELECT id, book_id AS bookId, source_account_id AS sourceAccountId,
               beneficiary_name AS beneficiaryName, beneficiary_ref AS beneficiaryRef,
               rail, amount_cents AS amountCents, currency, requested_value_date AS requestedValueDate,
               status, initiated_by AS initiatedBy, approved_by AS approvedBy
        FROM treasury_payments WHERE id = ?
      `).get(paymentId);
      return { payment, idempotentReplay: false };
    });
  }

  function recordPayablesManualExecution({ paymentId, recordedBy, externalReference, executionDate, entityId = null, ledgerId = null } = {}) {
    const actor = String(recordedBy || '').trim();
    const reference = String(externalReference || '').trim().slice(0, 160);
    if (!actor) throw new TreasuryError('A stable manual execution actor is required.', 400, 'PAYMENT_EXECUTION_ACTOR_REQUIRED');
    if (!reference) throw new TreasuryError('The external bank transfer reference is required.', 400, 'PAYMENT_EXECUTION_REFERENCE_REQUIRED');
    if (!isDateOnly(String(executionDate || ''))) throw new TreasuryError('A valid manual execution date is required.', 422, 'PAYMENT_EXECUTION_DATE_INVALID');
    return withTransaction(db, () => {
      const row = db.prepare(`
        SELECT p.id, p.status, p.initiated_by AS initiatedBy, p.approved_by AS approvedBy,
               p.source_account_id AS accountId, p.amount_cents AS amountCents, p.currency,
               h.id AS handoffId, h.status AS handoffStatus, h.entity_id AS entityId,
               h.ledger_id AS ledgerId
        FROM treasury_payments p
        JOIN treasury_payables_handoffs h ON h.treasury_payment_id = p.id
        WHERE p.id = ?
      `).get(Number(paymentId));
      if (!row) throw new TreasuryError('Payables-linked Treasury payment not found.', 404, 'PAYMENT_NOT_FOUND');
      if ((entityId !== null && String(entityId) !== String(row.entityId)) ||
          (ledgerId !== null && Number(ledgerId) !== Number(row.ledgerId))) {
        throw new TreasuryError('Treasury payment is outside the authorized entity or ledger context.', 403, 'PAYMENT_HANDOFF_SCOPE_MISMATCH');
      }
      if (row.status !== 'APPROVED' || row.handoffStatus !== 'ACCEPTED') {
        throw new TreasuryError('Treasury payment must be approved before recording the external transfer.', 409, 'PAYMENT_NOT_APPROVED');
      }
      if (actor.toLowerCase() === String(row.approvedBy || '').trim().toLowerCase()) {
        throw new TreasuryError('The Treasury payment approver cannot record the manual external execution.', 403, 'SOD_EXECUTION_APPROVER_FORBIDDEN');
      }
      const existing = db.prepare('SELECT id, external_reference AS externalReference FROM treasury_payables_executions WHERE handoff_id = ?').get(Number(row.handoffId));
      if (existing) {
        if (existing.externalReference !== reference) {
          throw new TreasuryError('A different external execution reference is already recorded for this payment.', 409, 'PAYMENT_EXECUTION_IDENTITY_CONFLICT');
        }
        return { executionId: Number(existing.id), status: 'RECORDED', idempotentReplay: true };
      }
      const info = db.prepare(`
        INSERT INTO treasury_payables_executions (
          handoff_id, treasury_payment_id, account_id, external_reference,
          execution_date, amount_cents, currency, recorded_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(Number(row.handoffId), Number(paymentId), Number(row.accountId), reference,
        String(executionDate), Number(row.amountCents), String(row.currency), actor);
      const executionId = Number(info.lastInsertRowid);
      db.prepare(`
        INSERT INTO treasury_payables_payment_events (handoff_id, treasury_payment_id, event_type, actor, payload_json)
        VALUES (?, ?, 'MANUAL_EXECUTION_RECORDED', ?, ?)
      `).run(Number(row.handoffId), Number(paymentId), actor, JSON.stringify({ executionId, externalReference: reference, executionDate: String(executionDate), amountCents: Number(row.amountCents), currency: String(row.currency), evidenceType: 'OPERATOR_DECLARATION' }));
      return { executionId, status: 'RECORDED', idempotentReplay: false };
    });
  }

  function getPayablesSettlementEvidence(handoffId, statementLineId, entityId, ledgerId) {
    const handoff = db.prepare(`
      SELECT h.id AS handoffId, h.entity_id AS entityId, h.ledger_id AS ledgerId,
             h.payment_item_id AS paymentItemId, h.payment_batch_id AS paymentBatchId,
             h.invoice_id AS invoiceId, h.source_invoice_event_id AS sourceInvoiceEventId,
             h.amount_cents AS amountCents, h.currency, h.status AS handoffStatus,
             h.treasury_payment_id AS treasuryPaymentId,
             p.status AS paymentStatus, p.source_account_id AS accountId,
             p.approved_by AS paymentApprovedBy,
             e.id AS executionId, e.external_reference AS executionReference,
             e.amount_cents AS executionAmountCents, e.currency AS executionCurrency
      FROM treasury_payables_handoffs h
      JOIN treasury_payments p ON p.id = h.treasury_payment_id
      JOIN treasury_payables_executions e ON e.handoff_id = h.id
      WHERE h.id = ?
    `).get(Number(handoffId));
    if (!handoff) throw new TreasuryError('Approved Payables hand-off and manual execution record are required.', 409, 'AP_SETTLEMENT_EXECUTION_REQUIRED');
    if (String(handoff.entityId) !== String(entityId) || Number(handoff.ledgerId) !== Number(ledgerId)) {
      throw new TreasuryError('Payables hand-off is outside the authorized entity or ledger context.', 403, 'PAYMENT_HANDOFF_SCOPE_MISMATCH');
    }
    if (handoff.handoffStatus !== 'ACCEPTED' || handoff.paymentStatus !== 'APPROVED') {
      throw new TreasuryError('Treasury payment must remain approved before statement settlement matching.', 409, 'AP_SETTLEMENT_PAYMENT_NOT_APPROVED');
    }
    const line = db.prepare(`
      SELECT sl.id AS statementLineId, sl.import_id AS statementImportId,
             i.file_sha256 AS statementFileSha256, sl.account_id AS accountId,
             sl.external_ref AS externalRef, sl.txn_type AS txnType,
             sl.amount_cents AS amountCents, sl.posted_date AS postedDate,
             sl.value_date AS valueDate, sl.currency, sl.transaction_id AS transactionId,
             sl.status, t.txn_type AS transactionType,
             t.amount_cents AS transactionAmountCents,
             t.external_ref AS transactionExternalRef,
             t.posted_date AS transactionPostedDate, t.value_date AS transactionValueDate,
             t.clearing_status AS clearingStatus,
             t.reconciliation_status AS reconciliationStatus
      FROM treasury_statement_lines sl
      JOIN treasury_statement_imports i ON i.id = sl.import_id
      LEFT JOIN treasury_transactions t ON t.id = sl.transaction_id
      WHERE sl.id = ?
    `).get(Number(statementLineId));
    if (!line) throw new TreasuryError('Imported bank statement line not found.', 404, 'STATEMENT_LINE_NOT_FOUND');
    const account = getAccount(line.accountId);
    if (!account || String(account.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') {
      throw new TreasuryError('An active Treasury bank account is required for AP settlement.', 409, 'TREASURY_ACCOUNT_INACTIVE');
    }
    if (Number(line.accountId) !== Number(handoff.accountId) || String(account.bookId) !== String(entityId)) {
      throw new TreasuryError('Statement line must belong to the approved Treasury payment bank account and entity.', 409, 'AP_SETTLEMENT_ACCOUNT_MISMATCH');
    }
    const paymentTypes = new Set(['PAYMENT', 'TRANSFER_OUT']);
    if (line.status !== 'MATCHED' || !Number.isSafeInteger(Number(line.transactionId)) || Number(line.transactionId) <= 0 ||
        !paymentTypes.has(String(line.txnType)) || !paymentTypes.has(String(line.transactionType)) ||
        Number(line.amountCents) >= 0 || Math.abs(Number(line.amountCents)) !== Number(handoff.amountCents) ||
        Number(line.transactionAmountCents) !== Number(line.amountCents) ||
        line.currency !== handoff.currency || line.currency !== account.currency ||
        line.externalRef !== handoff.executionReference || line.transactionExternalRef !== line.externalRef ||
        line.transactionPostedDate !== line.postedDate || line.transactionValueDate !== line.valueDate ||
        line.clearingStatus !== 'CLEARED' || line.reconciliationStatus !== 'MATCHED') {
      throw new TreasuryError('Statement line must independently match the approved Payables payment, manual transfer reference, amount, currency, bank account and cleared Treasury transaction.', 409, 'AP_SETTLEMENT_BANK_EVIDENCE_REQUIRED');
    }
    if (!account.glAccountId || !Number.isSafeInteger(Number(account.glAccountId)) || Number(account.glAccountId) <= 0) {
      throw new TreasuryError('Map the Treasury bank account to its Books GL control account before AP settlement.', 422, 'TREASURY_BANK_GL_MAPPING_REQUIRED');
    }
    if (!/^[a-f0-9]{64}$/i.test(String(line.statementFileSha256 || ''))) {
      throw new TreasuryError('Imported statement file SHA-256 provenance is required.', 409, 'AP_SETTLEMENT_STATEMENT_PROVENANCE_REQUIRED');
    }
    return { handoff, line, account };
  }

  function listPayablesSettlementStatementLines({ handoffId, entityId, ledgerId } = {}) {
    const handoff = db.prepare(`
      SELECT h.id, h.entity_id AS entityId, h.ledger_id AS ledgerId,
             h.amount_cents AS amountCents, h.currency,
             p.source_account_id AS accountId, e.external_reference AS externalReference
      FROM treasury_payables_handoffs h
      JOIN treasury_payments p ON p.id = h.treasury_payment_id
      JOIN treasury_payables_executions e ON e.handoff_id = h.id
      WHERE h.id = ?
    `).get(Number(handoffId));
    if (!handoff) throw new TreasuryError('Approved Payables hand-off and manual execution record are required.', 409, 'AP_SETTLEMENT_EXECUTION_REQUIRED');
    if (String(handoff.entityId) !== String(entityId) || Number(handoff.ledgerId) !== Number(ledgerId)) {
      throw new TreasuryError('Payables hand-off is outside the authorized entity or ledger context.', 403, 'PAYMENT_HANDOFF_SCOPE_MISMATCH');
    }
    const candidates = db.prepare(`
      SELECT sl.id AS statementLineId
      FROM treasury_statement_lines sl
      JOIN treasury_transactions t ON t.id = sl.transaction_id
      WHERE sl.account_id = ? AND sl.status = 'MATCHED'
        AND sl.currency = ? AND sl.amount_cents = ?
        AND sl.external_ref = ? AND t.clearing_status = 'CLEARED'
        AND t.reconciliation_status = 'MATCHED'
      ORDER BY sl.posted_date DESC, sl.id DESC
    `).all(Number(handoff.accountId), String(handoff.currency), -Number(handoff.amountCents), String(handoff.externalReference));
    return candidates.map((candidate) => {
      const evidence = getPayablesSettlementEvidence(handoffId, candidate.statementLineId, entityId, ledgerId);
      return {
        statementLineId: Number(evidence.line.statementLineId),
        statementImportId: Number(evidence.line.statementImportId),
        postedDate: evidence.line.postedDate,
        valueDate: evidence.line.valueDate,
        externalReference: evidence.line.externalRef,
        amountCents: Number(evidence.line.amountCents),
        currency: evidence.line.currency,
        accountId: Number(evidence.line.accountId),
        transactionId: Number(evidence.line.transactionId),
      };
    });
  }

  function proposePayablesStatementMatch({ handoffId, statementLineId, entityId, ledgerId, matchedBy } = {}) {
    const actor = String(matchedBy || '').trim();
    if (!actor) throw new TreasuryError('A stable statement-match actor is required.', 400, 'AP_SETTLEMENT_MATCH_ACTOR_REQUIRED');
    const evidence = getPayablesSettlementEvidence(handoffId, statementLineId, entityId, ledgerId);
    return withTransaction(db, () => {
      const prior = db.prepare('SELECT id, statement_line_id AS statementLineId, status FROM treasury_payables_statement_matches WHERE handoff_id = ?').get(Number(handoffId));
      if (prior) {
        if (Number(prior.statementLineId) !== Number(statementLineId)) {
          throw new TreasuryError('This Payables payment already has a different proposed statement match.', 409, 'AP_SETTLEMENT_MATCH_ALREADY_EXISTS');
        }
        return { matchId: Number(prior.id), status: prior.status, idempotentReplay: true };
      }
      const paymentItemId = Number(evidence.handoff.paymentItemId);
      const idempotencyKey = `tr_ap_match_${Number(ledgerId)}_${paymentItemId}_${Number(statementLineId)}_v1`;
      const info = db.prepare(`
        INSERT INTO treasury_payables_statement_matches (
          handoff_id, treasury_payment_id, execution_id, statement_line_id,
          transaction_id, payment_item_id, entity_id, ledger_id, amount_cents,
          currency, matched_by, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(Number(handoffId), Number(evidence.handoff.treasuryPaymentId),
        Number(evidence.handoff.executionId), Number(statementLineId), Number(evidence.line.transactionId),
        paymentItemId, String(entityId), Number(ledgerId), Number(evidence.handoff.amountCents),
        String(evidence.handoff.currency), actor, idempotencyKey);
      const matchId = Number(info.lastInsertRowid);
      db.prepare(`
        INSERT INTO treasury_payables_statement_match_events (match_id, event_type, actor, payload_json)
        VALUES (?, 'MATCH_PROPOSED', ?, ?)
      `).run(matchId, actor, JSON.stringify({ statementLineId: Number(statementLineId), transactionId: Number(evidence.line.transactionId), paymentItemId }));
      return { matchId, status: 'PENDING_APPROVAL', idempotentReplay: false };
    });
  }

  function approvePayablesStatementMatch({ matchId, approvedBy, entityId, ledgerId } = {}) {
    const actor = String(approvedBy || '').trim();
    if (!actor) throw new TreasuryError('A stable independent statement-match approver is required.', 400, 'AP_SETTLEMENT_MATCH_APPROVER_REQUIRED');
    return withTransaction(db, () => {
      const match = db.prepare(`
        SELECT id, handoff_id AS handoffId, statement_line_id AS statementLineId,
               matched_by AS matchedBy, status, entity_id AS entityId, ledger_id AS ledgerId,
               payment_item_id AS paymentItemId
        FROM treasury_payables_statement_matches WHERE id = ?
      `).get(Number(matchId));
      if (!match) throw new TreasuryError('Payables statement match not found.', 404, 'AP_SETTLEMENT_MATCH_NOT_FOUND');
      if (String(match.entityId) !== String(entityId) || Number(match.ledgerId) !== Number(ledgerId)) {
        throw new TreasuryError('Statement match is outside the authorized entity or ledger context.', 403, 'PAYMENT_HANDOFF_SCOPE_MISMATCH');
      }
      if (match.status === 'APPROVED') {
        const prior = db.prepare(`
          SELECT id AS outboxEventId, idempotency_key AS idempotencyKey, status
          FROM treasury_events_outbox WHERE event_type = 'TREASURY_AP_PAYMENT_SETTLED'
            AND aggregate_id = ? ORDER BY id DESC LIMIT 1
        `).get(Number(match.paymentItemId));
        return { matchId: Number(match.id), status: 'APPROVED', outboxEvent: prior || null, idempotentReplay: true };
      }
      if (match.status !== 'PENDING_APPROVAL') {
        throw new TreasuryError('Only a pending Payables statement match can be approved.', 409, 'AP_SETTLEMENT_MATCH_INVALID_STATE');
      }
      if (actor.toLowerCase() === String(match.matchedBy || '').trim().toLowerCase()) {
        throw new TreasuryError('The statement-match maker cannot approve their own match.', 403, 'SOD_SELF_APPROVAL_FORBIDDEN');
      }
      const evidence = getPayablesSettlementEvidence(match.handoffId, match.statementLineId, entityId, ledgerId);
      if (Number(evidence.handoff.paymentItemId) !== Number(match.paymentItemId)) {
        throw new TreasuryError('Payables payment identity changed after statement-match preparation.', 409, 'AP_SETTLEMENT_MATCH_IDENTITY_CONFLICT');
      }
      const changed = db.prepare(`
        UPDATE treasury_payables_statement_matches
        SET status = 'APPROVED', approved_by = ?, approved_at = ?
        WHERE id = ? AND status = 'PENDING_APPROVAL'
      `).run(actor, utcNowIso(), Number(matchId));
      if (Number(changed.changes || 0) !== 1) {
        throw new TreasuryError('Statement match changed before independent approval.', 409, 'AP_SETTLEMENT_MATCH_STATE_CHANGED');
      }
      db.prepare(`
        INSERT INTO treasury_payables_statement_match_events (match_id, event_type, actor, payload_json)
        VALUES (?, 'MATCH_APPROVED', ?, ?)
      `).run(Number(matchId), actor, JSON.stringify({ paymentItemId: Number(match.paymentItemId), statementLineId: Number(match.statementLineId) }));

      const idempotencyKey = `tr_ap_payment_settled_${Number(ledgerId)}_${Number(match.paymentItemId)}_v1`;
      const outboxEvent = enqueueOutboxEvent({
        eventType: 'TREASURY_AP_PAYMENT_SETTLED',
        aggregateId: Number(evidence.line.transactionId),
        entityId: String(entityId),
        ledgerId: Number(ledgerId),
        effectiveDate: evidence.line.valueDate,
        externalRef: evidence.line.externalRef,
        description: `Settle Payables supplier payment item #${Number(match.paymentItemId)} from approved bank statement line #${Number(match.statementLineId)}`,
        idempotencyKey,
        payload: {
          payablesPaymentItemId: Number(match.paymentItemId),
          sourcePayablesInvoiceEventId: Number(evidence.handoff.sourceInvoiceEventId),
          treasuryTransactionId: Number(evidence.line.transactionId),
          treasuryAccountId: Number(evidence.line.accountId),
          statementImportId: Number(evidence.line.statementImportId),
          statementFileSha256: String(evidence.line.statementFileSha256).toLowerCase(),
          statementLineId: Number(evidence.line.statementLineId),
          bankGlAccountId: Number(evidence.account.glAccountId),
          amountCents: Number(evidence.handoff.amountCents),
          currency: String(evidence.handoff.currency),
        },
      });
      const lineChanged = db.prepare(`
        UPDATE treasury_statement_lines
        SET status = 'SETTLEMENT_PENDING', source_payables_payment_item_id = ?,
            settlement_outbox_id = ?, settlement_requested_by = ?, settlement_requested_at = ?
        WHERE id = ? AND status = 'MATCHED' AND source_payables_payment_item_id IS NULL
      `).run(Number(match.paymentItemId), Number(outboxEvent.outboxEventId), actor, utcNowIso(), Number(match.statementLineId));
      if (Number(lineChanged.changes || 0) !== 1) {
        throw new TreasuryError('Statement line changed before settlement could be queued.', 409, 'AP_SETTLEMENT_STATEMENT_LINE_STATE_CHANGED');
      }
      return { matchId: Number(matchId), status: 'APPROVED', outboxEvent, idempotentReplay: false };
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
    acceptPayablesPaymentHandoff,
    approvePayment,
    listPayablesPaymentHandoffs,
    preparePayablesPaymentFromHandoff,
    recordPayablesManualExecution,
    listPayablesSettlementStatementLines,
    proposePayablesStatementMatch,
    approvePayablesStatementMatch,
    enqueueOutboxEvent,
    computeCashForecast,
    getControlBalances,
  };
}
