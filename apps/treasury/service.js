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
    clearingStatus = 'CLEARED',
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
    const cleanStatus = String(clearingStatus || 'CLEARED').toUpperCase();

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

  return {
    getAccount,
    listAccounts,
    createAccount,
    recomputeAccountBalances,
    recordTransaction,
    getDailyClearedBalanceFeed,
    createVirtualBucket,
    initiatePayment,
    approvePayment,
    enqueueOutboxEvent,
    computeCashForecast,
    getControlBalances,
  };
}
