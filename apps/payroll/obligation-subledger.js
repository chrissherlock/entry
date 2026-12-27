import crypto from 'node:crypto';
import { LedgerError } from '../../src/models/ledger/ledger.js';
import { assertPayrollSettlementCurrencyMatch, normalizePayrollCurrency } from './payroll-currency.js';

const PROHIBITED_SETTLEMENT_AUTHORITIES = new Set([
  'PAYROLL_DEDUCTION_ACKNOWLEDGED',
  'OUTBOX_DELIVERY',
  'NOTIFICATION',
  'PAYMENT_INSTRUCTION',
  'PAYMENT_APPROVAL',
  'PAYMENT_DISPATCH',
  'PAY_DATE',
  'CALCULATION_SNAPSHOT',
  'EXTERNAL_SETTLEMENT_FACT_RECORDED',
]);

const DEFAULT_CANONICAL_LIABILITY_ROLES = new Map([
  ['NET_PAY_CLEARING', 'NET_PAY_LIABILITY'],
  ['PAYG_WITHHOLDING_PAYABLE', 'PAYG_WITHHOLDING_LIABILITY'],
  ['SUPER_PAYABLE', 'SUPERANNUATION_LIABILITY'],
  ['PAYROLL_TAX_PAYABLE', 'PAYROLL_TAX_LIABILITY'],
  ['PRETAX_PACKAGING_CLEARING', 'NOVATED_PRETAX_DEDUCTION_LIABILITY'],
  ['POSTTAX_PACKAGING_CLEARING', 'NOVATED_POSTTAX_DEDUCTION_LIABILITY'],
]);

const EXPENSE_MAPPING_KEYS = new Set([
  'GROSS_WAGES_EXPENSE',
  'EMPLOYER_SUPER_EXPENSE',
  'PAYROLL_TAX_EXPENSE',
]);

function utcNowIso() {
  return new Date().toISOString();
}

function parseDecimalToCents(raw) {
  if (typeof raw === 'number' && Number.isSafeInteger(raw)) return raw;
  const text = String(raw ?? '0').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text)) {
    throw new LedgerError(`Invalid decimal amount "${text}" in Payroll posting line.`, 422);
  }
  const [whole, frac = ''] = text.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

export function buildPostingLineCorrelationRef(batchId, lineIndex, mappingKey) {
  return `ppl:b${Number(batchId)}:${Number(lineIndex)}:${String(mappingKey || 'LINE').trim()}`;
}

function classifyObligationLine(mappingKey, accountType, acceptedRoles = DEFAULT_CANONICAL_LIABILITY_ROLES) {
  const normalizedType = String(accountType || '').trim().toLowerCase();
  if (EXPENSE_MAPPING_KEYS.has(mappingKey) || normalizedType === 'expense' || normalizedType === 'income') {
    return { obligationRoleRef: null, eligibilityState: 'PROVENANCE_ONLY' };
  }
  const canonicalRole = acceptedRoles instanceof Map ? acceptedRoles.get(mappingKey) : acceptedRoles?.[mappingKey];
  if (canonicalRole && normalizedType === 'liability') {
    return { obligationRoleRef: String(canonicalRole), eligibilityState: 'ELIGIBLE_LIABILITY' };
  }
  return { obligationRoleRef: null, eligibilityState: 'UNCLASSIFIED_INELIGIBLE' };
}

export function correlateAndPersistObligations(
  db,
  {
    activeLedger,
    runId,
    batchId,
    operationId,
    postingPayload,
    journalEntry,
    nowIso = utcNowIso(),
    acceptedRoles = DEFAULT_CANONICAL_LIABILITY_ROLES,
  }
) {
  const intendedLines = Array.isArray(postingPayload?.journalLines) ? postingPayload.journalLines : [];
  const committedLines = Array.isArray(journalEntry?.lines) ? journalEntry.lines : [];
  if (!intendedLines.length || !committedLines.length) {
    throw new LedgerError('Committed Books journal lines are required to persist Payroll obligations.', 502);
  }
  const currency = normalizePayrollCurrency(postingPayload.currency);
  const entityRef = String(postingPayload.entityId || '').trim();
  if (!entityRef) {
    throw new LedgerError('Authoritative entity identity is required for Payroll obligations.', 422);
  }

  const byCorrelation = new Map();
  for (const line of committedLines) {
    const ref = String(line.sourceCorrelationRef || '').trim();
    if (!ref) {
      throw new LedgerError('Books did not echo sourceCorrelationRef on a committed journal line; refusing positional matching.', 502);
    }
    if (!byCorrelation.has(ref)) byCorrelation.set(ref, []);
    byCorrelation.get(ref).push(line);
  }

  const seenRefs = new Set();
  const seenBooksLineIds = new Set();
  const created = [];
  const insertStmt = db.prepare(`
    INSERT INTO payroll_obligations (
      obligation_ref, ledger_id, entity_ref, ownership_assignment_ref, ownership_version,
      currency, currency_verified, payroll_run_id, calculation_batch_id, posting_operation_id,
      payroll_posting_line_ref, mapping_snapshot_ref, mapping_version, obligation_role_ref,
      eligibility_state, books_journal_entry_id, books_journal_line_id, account_id,
      posting_side, amount_cents, effective_date, committed_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const intent of intendedLines) {
    const ref = String(intent.sourceCorrelationRef || '').trim();
    if (!ref) {
      throw new LedgerError('Payroll posting intent line is missing sourceCorrelationRef.', 500);
    }
    if (seenRefs.has(ref)) {
      throw new LedgerError(`Duplicate payrollPostingLineRef "${ref}" in posting intent.`, 409);
    }
    seenRefs.add(ref);

    const matched = byCorrelation.get(ref);
    if (!matched || matched.length === 0) {
      throw new LedgerError(`Missing committed Books journal line for correlation ref "${ref}".`, 502);
    }

    const intentDebit = parseDecimalToCents(intent.debit);
    const intentCredit = parseDecimalToCents(intent.credit);
    const expectedSide = intentDebit > 0 ? 'DEBIT' : 'CREDIT';
    const expectedAmount = intentDebit > 0 ? intentDebit : intentCredit;
    const expectedAccountId = Number(intent.accountId);
    const mappingKey = String(intent.mappingKey || intent.memo?.replace(/^Payroll\s+/i, '') || 'UNSPECIFIED').trim();

    let sumMatched = 0;
    for (const committed of matched) {
      const committedLineId = Number(committed.id);
      if (!Number.isSafeInteger(committedLineId) || committedLineId <= 0) {
        throw new LedgerError(`Invalid committed Books journal line ID for "${ref}".`, 502);
      }
      if (seenBooksLineIds.has(committedLineId)) {
        throw new LedgerError(`Books journal line ${committedLineId} was claimed by multiple Payroll posting lines.`, 409);
      }
      seenBooksLineIds.add(committedLineId);

      const committedSide = Number(committed.debitCents) > 0 ? 'DEBIT' : 'CREDIT';
      const committedAmount = committedSide === 'DEBIT' ? Number(committed.debitCents) : Number(committed.creditCents);
      if (Number(committed.accountId) !== expectedAccountId || committedSide !== expectedSide || committedAmount <= 0) {
        throw new LedgerError(`Committed Books line ${committedLineId} does not match Payroll intent "${ref}".`, 502);
      }
      sumMatched += committedAmount;

      const { obligationRoleRef, eligibilityState } = classifyObligationLine(mappingKey, committed.accountType, acceptedRoles);
      const obligationRef = `obl_${crypto.randomBytes(12).toString('hex')}`;
      const info = insertStmt.run(
        obligationRef,
        Number(activeLedger.id),
        entityRef,
        postingPayload.ownershipAssignmentRef ?? null,
        postingPayload.ownershipVersion ?? null,
        currency,
        Number(runId),
        Number(batchId),
        Number(operationId),
        ref,
        mappingKey,
        Number(postingPayload.mappingVersion || 1),
        obligationRoleRef,
        eligibilityState,
        Number(journalEntry.id),
        committedLineId,
        expectedAccountId,
        committedSide,
        committedAmount,
        String(postingPayload.effectiveDate),
        String(journalEntry.createdAt || nowIso),
        nowIso
      );
      created.push({
        id: Number(info.lastInsertRowid),
        obligationRef,
        payrollPostingLineRef: ref,
        mappingSnapshotRef: mappingKey,
        obligationRoleRef,
        eligibilityState,
        booksJournalEntryId: Number(journalEntry.id),
        booksJournalLineId: committedLineId,
        accountId: expectedAccountId,
        postingSide: committedSide,
        amountCents: committedAmount,
        currency,
      });
    }

    if (sumMatched !== expectedAmount) {
      throw new LedgerError(
        `Committed Books lines for "${ref}" sum to ${sumMatched} cents, expected ${expectedAmount} cents.`,
        502
      );
    }
  }

  return created;
}

export function listPayrollObligations(db, ledgerId, { eligibilityState = null } = {}) {
  const where = ['ledger_id = ?'];
  const params = [Number(ledgerId)];
  if (eligibilityState) {
    where.push('eligibility_state = ?');
    params.push(String(eligibilityState));
  }
  const rows = db.prepare(`
    SELECT
      id, obligation_ref AS obligationRef, ledger_id AS ledgerId, entity_ref AS entityRef,
      ownership_assignment_ref AS ownershipAssignmentRef, ownership_version AS ownershipVersion,
      currency, currency_verified AS currencyVerified, payroll_run_id AS payrollRunId,
      calculation_batch_id AS calculationBatchId, posting_operation_id AS postingOperationId,
      payroll_posting_line_ref AS payrollPostingLineRef, mapping_snapshot_ref AS mappingSnapshotRef,
      mapping_version AS mappingVersion, obligation_role_ref AS obligationRoleRef,
      eligibility_state AS eligibilityState, books_journal_entry_id AS booksJournalEntryId,
      books_journal_line_id AS booksJournalLineId, account_id AS accountId,
      posting_side AS postingSide, amount_cents AS amountCents,
      effective_date AS effectiveDate, committed_at AS committedAt, created_at AS createdAt
    FROM payroll_obligations
    WHERE ${where.join(' AND ')}
    ORDER BY id ASC
  `).all(...params);
  return rows.map((row) => ({
    ...row,
    id: Number(row.id),
    ledgerId: Number(row.ledgerId),
    currencyVerified: Boolean(row.currencyVerified),
    payrollRunId: Number(row.payrollRunId),
    calculationBatchId: Number(row.calculationBatchId),
    postingOperationId: Number(row.postingOperationId),
    booksJournalEntryId: Number(row.booksJournalEntryId),
    booksJournalLineId: Number(row.booksJournalLineId),
    accountId: Number(row.accountId),
    amountCents: Number(row.amountCents),
  }));
}

function getPostedNetReducedCents(db, obligationId) {
  const row = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN a.allocation_direction = 'REDUCE' THEN a.amount_cents ELSE 0 END), 0) AS reducedCents,
      COALESCE(SUM(CASE WHEN a.allocation_direction = 'RESTORE' THEN a.amount_cents ELSE 0 END), 0) AS restoredCents
    FROM payroll_settlement_allocations a
    JOIN payroll_settlement_events e ON e.id = a.settlement_event_id
    WHERE a.obligation_id = ?
      AND e.status IN ('POSTED', 'RETURNED', 'REVERSED')
      AND a.books_settlement_line_id IS NOT NULL
  `).get(Number(obligationId));
  return Number(row?.reducedCents || 0) - Number(row?.restoredCents || 0);
}

export function recordPayrollSettlementEvent(
  db,
  {
    activeLedger,
    idempotencyKey,
    entityRef,
    currency,
    eventKind = 'SETTLEMENT',
    status = null,
    sourceAuthorityType,
    sourceTransactionRef,
    acquisitionMethod = 'AUTHENTICATED_API',
    verifierRef,
    valueDate,
    evidenceDocRef = null,
    predecessorEventRef = null,
    booksSettlementEntryId = null,
    booksSettlementLineId = null,
    amountCents,
    feeCents = 0,
    allocations = [],
  }
) {
  const cleanKey = String(idempotencyKey || '').trim();
  if (!cleanKey) throw new LedgerError('Settlement event idempotencyKey is required.', 400);
  const authority = String(sourceAuthorityType || '').trim().toUpperCase();
  if (!authority || PROHIBITED_SETTLEMENT_AUTHORITIES.has(authority)) {
    throw new LedgerError(
      `Source "${authority || 'UNKNOWN'}" is an operational notification or workflow step, not authoritative settlement evidence.`,
      422
    );
  }
  const cleanSourceTx = String(sourceTransactionRef || '').trim();
  if (!cleanSourceTx) throw new LedgerError('sourceTransactionRef is required.', 400);
  const cleanVerifier = String(verifierRef || '').trim();
  if (!cleanVerifier) throw new LedgerError('verifierRef is required.', 400);
  const cleanEntity = String(entityRef || '').trim();
  if (!cleanEntity) throw new LedgerError('entityRef is required.', 422);
  const normalizedCurrency = normalizePayrollCurrency(currency);
  const totalAmount = Number(amountCents);
  const totalFee = Number(feeCents || 0);
  if (!Number.isSafeInteger(totalAmount) || totalAmount <= 0) {
    throw new LedgerError('Settlement amountCents must be a positive integer.', 422);
  }
  if (!Number.isSafeInteger(totalFee) || totalFee < 0) {
    throw new LedgerError('Settlement feeCents must be a non-negative integer.', 422);
  }

  const normalizedKind = String(eventKind || 'SETTLEMENT').trim().toUpperCase();
  if ((normalizedKind === 'RETURN' || normalizedKind === 'REVERSAL') && !predecessorEventRef) {
    throw new LedgerError(`${normalizedKind} events must reference predecessorEventRef.`, 422);
  }
  const hasBooksLine = Number.isSafeInteger(Number(booksSettlementEntryId)) && Number(booksSettlementEntryId) > 0 &&
    Number.isSafeInteger(Number(booksSettlementLineId)) && Number(booksSettlementLineId) > 0;
  let effectiveStatus = status ? String(status).trim().toUpperCase() : null;
  if (!effectiveStatus) {
    if (normalizedKind === 'CANCELLATION') effectiveStatus = 'CANCELLED';
    else if (normalizedKind === 'DISPUTE') effectiveStatus = 'DISPUTED';
    else if (normalizedKind === 'RETURN') effectiveStatus = hasBooksLine ? 'RETURNED' : 'VERIFIED';
    else if (normalizedKind === 'REVERSAL') effectiveStatus = hasBooksLine ? 'REVERSED' : 'VERIFIED';
    else effectiveStatus = hasBooksLine ? 'POSTED' : 'VERIFIED';
  }
  if (['POSTED', 'RETURNED', 'REVERSED'].includes(effectiveStatus) && !hasBooksLine) {
    throw new LedgerError(`Status "${effectiveStatus}" requires committed booksSettlementEntryId and booksSettlementLineId.`, 422);
  }

  const canonicalPayload = JSON.stringify({
    ledgerId: Number(activeLedger.id),
    entityRef: cleanEntity,
    currency: normalizedCurrency,
    eventKind: normalizedKind,
    sourceAuthorityType: authority,
    sourceTransactionRef: cleanSourceTx,
    acquisitionMethod,
    verifierRef: cleanVerifier,
    valueDate,
    evidenceDocRef,
    predecessorEventRef,
    amountCents: totalAmount,
    feeCents: totalFee,
    allocations: allocations.map((a) => ({
      obligationRef: String(a.obligationRef || '').trim(),
      amountCents: Number(a.amountCents),
      direction: String(a.direction || (normalizedKind === 'RETURN' || normalizedKind === 'REVERSAL' ? 'RESTORE' : 'REDUCE')).toUpperCase(),
    })),
  });
  const payloadHash = crypto.createHash('sha256').update(canonicalPayload).digest('hex');

  const prior = db.prepare(`
    SELECT id, settlement_event_ref AS settlementEventRef, payload_hash AS payloadHash, status,
           books_settlement_entry_id AS booksSettlementEntryId, books_settlement_line_id AS booksSettlementLineId
    FROM payroll_settlement_events
    WHERE ledger_id = ? AND idempotency_key = ?
  `).get(Number(activeLedger.id), cleanKey);
  if (prior) {
    if (prior.payloadHash !== payloadHash) {
      throw new LedgerError('Settlement idempotencyKey was reused with a different payload.', 409);
    }
    const existingAllocations = db.prepare(`
      SELECT id, settlement_allocation_ref AS settlementAllocationRef, obligation_ref AS obligationRef,
             books_liability_line_id AS booksLiabilityLineId, books_settlement_line_id AS booksSettlementLineId,
             allocation_direction AS allocationDirection, amount_cents AS amountCents, currency
      FROM payroll_settlement_allocations
      WHERE settlement_event_id = ?
      ORDER BY id ASC
    `).all(Number(prior.id));
    return {
      id: Number(prior.id),
      settlementEventRef: prior.settlementEventRef,
      status: prior.status,
      booksSettlementEntryId: prior.booksSettlementEntryId ? Number(prior.booksSettlementEntryId) : null,
      booksSettlementLineId: prior.booksSettlementLineId ? Number(prior.booksSettlementLineId) : null,
      allocations: existingAllocations,
      idempotentReplay: true,
    };
  }

  if (normalizedKind !== 'CANCELLATION' && normalizedKind !== 'DISPUTE') {
    if (!Array.isArray(allocations) || allocations.length === 0) {
      throw new LedgerError('At least one explicit obligation allocation is required.', 422);
    }
    const priorSourceUse = db.prepare(`
      SELECT COALESCE(SUM(amount_cents), 0) AS usedCents
      FROM payroll_settlement_events
      WHERE ledger_id = ? AND source_authority_type = ? AND source_transaction_ref = ?
        AND event_kind = ? AND status NOT IN ('CANCELLED', 'DISPUTED')
    `).get(Number(activeLedger.id), authority, cleanSourceTx, normalizedKind);
    if (Number(priorSourceUse?.usedCents || 0) > 0) {
      throw new LedgerError(`Source transaction "${cleanSourceTx}" for "${authority}" was already consumed.`, 422);
    }

    const allocSum = allocations.reduce((sum, item) => sum + Number(item.amountCents || 0), 0);
    if (allocSum !== totalAmount) {
      throw new LedgerError(`Settlement allocations sum to ${allocSum} cents, expected ${totalAmount} cents.`, 422);
    }
  }

  const nowIso = utcNowIso();
  const settlementEventRef = `sev_${crypto.randomBytes(12).toString('hex')}`;
  const eventInfo = db.prepare(`
    INSERT INTO payroll_settlement_events (
      settlement_event_ref, idempotency_key, payload_hash, ledger_id, entity_ref,
      currency, currency_verified, event_kind, status, source_authority_type,
      source_transaction_ref, acquisition_method, verifier_ref, value_date,
      evidence_doc_ref, predecessor_event_ref, books_settlement_entry_id,
      books_settlement_line_id, amount_cents, fee_cents, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    settlementEventRef, cleanKey, payloadHash, Number(activeLedger.id), cleanEntity,
    normalizedCurrency, normalizedKind, effectiveStatus, authority,
    cleanSourceTx, String(acquisitionMethod || 'AUTHENTICATED_API'), cleanVerifier, String(valueDate),
    evidenceDocRef ? String(evidenceDocRef) : null,
    predecessorEventRef ? String(predecessorEventRef) : null,
    hasBooksLine ? Number(booksSettlementEntryId) : null,
    hasBooksLine ? Number(booksSettlementLineId) : null,
    totalAmount, totalFee, nowIso, nowIso
  );
  const settlementEventId = Number(eventInfo.lastInsertRowid);

  const createdAllocations = [];
  const insertAlloc = db.prepare(`
    INSERT INTO payroll_settlement_allocations (
      settlement_allocation_ref, settlement_event_id, obligation_id, obligation_ref,
      books_liability_line_id, books_settlement_line_id, allocation_direction,
      amount_cents, currency, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const item of allocations) {
    const obRef = String(item.obligationRef || '').trim();
    const ob = db.prepare(`
      SELECT id, ledger_id AS ledgerId, entity_ref AS entityRef, currency, eligibility_state AS eligibilityState,
             books_journal_line_id AS booksJournalLineId, amount_cents AS amountCents
      FROM payroll_obligations
      WHERE obligation_ref = ?
    `).get(obRef);
    if (!ob) {
      throw new LedgerError(`Unknown Payroll obligationRef "${obRef}".`, 404);
    }
    if (Number(ob.ledgerId) !== Number(activeLedger.id) || ob.entityRef !== cleanEntity) {
      throw new LedgerError(`Settlement scope does not match obligation "${obRef}" ledger/entity.`, 422);
    }
    if (ob.eligibilityState !== 'ELIGIBLE_LIABILITY') {
      throw new LedgerError(`Obligation "${obRef}" is "${ob.eligibilityState}" and cannot be settled as a liability.`, 422);
    }
    assertPayrollSettlementCurrencyMatch({ sourceCurrency: ob.currency, targetCurrency: normalizedCurrency });

    const allocAmount = Number(item.amountCents);
    if (!Number.isSafeInteger(allocAmount) || allocAmount <= 0) {
      throw new LedgerError('Allocation amountCents must be a positive integer.', 422);
    }
    const direction = String(
      item.direction || (normalizedKind === 'RETURN' || normalizedKind === 'REVERSAL' ? 'RESTORE' : 'REDUCE')
    ).toUpperCase();
    const currentlyReduced = getPostedNetReducedCents(db, ob.id);
    if (direction === 'REDUCE' && currentlyReduced + allocAmount > Number(ob.amountCents)) {
      throw new LedgerError(
        `Settlement allocation of ${allocAmount} cents exceeds outstanding balance (${Number(ob.amountCents) - currentlyReduced} cents) on "${obRef}".`,
        422
      );
    }
    if (direction === 'RESTORE' && allocAmount > currentlyReduced) {
      throw new LedgerError(
        `Return/reversal allocation of ${allocAmount} cents exceeds posted settled amount (${currentlyReduced} cents) on "${obRef}".`,
        422
      );
    }

    const allocRef = `sal_${crypto.randomBytes(12).toString('hex')}`;
    insertAlloc.run(
      allocRef,
      settlementEventId,
      Number(ob.id),
      obRef,
      Number(ob.booksJournalLineId),
      hasBooksLine ? Number(booksSettlementLineId) : null,
      direction,
      allocAmount,
      normalizedCurrency,
      nowIso
    );
    createdAllocations.push({
      settlementAllocationRef: allocRef,
      obligationRef: obRef,
      booksLiabilityLineId: Number(ob.booksJournalLineId),
      booksSettlementLineId: hasBooksLine ? Number(booksSettlementLineId) : null,
      allocationDirection: direction,
      amountCents: allocAmount,
      currency: normalizedCurrency,
    });
  }

  return {
    id: settlementEventId,
    settlementEventRef,
    status: effectiveStatus,
    booksSettlementEntryId: hasBooksLine ? Number(booksSettlementEntryId) : null,
    booksSettlementLineId: hasBooksLine ? Number(booksSettlementLineId) : null,
    allocations: createdAllocations,
    idempotentReplay: false,
  };
}

export function confirmPayrollSettlementBooksCommit(
  db,
  { ledgerId, settlementEventRef, booksSettlementEntryId, booksSettlementLineId }
) {
  const entryId = Number(booksSettlementEntryId);
  const lineId = Number(booksSettlementLineId);
  if (!Number.isSafeInteger(entryId) || entryId <= 0 || !Number.isSafeInteger(lineId) || lineId <= 0) {
    throw new LedgerError('Valid committed booksSettlementEntryId and booksSettlementLineId are required.', 422);
  }
  const existing = db.prepare(`
    SELECT id, event_kind AS eventKind, status,
           books_settlement_entry_id AS booksSettlementEntryId,
           books_settlement_line_id AS booksSettlementLineId
    FROM payroll_settlement_events
    WHERE ledger_id = ? AND settlement_event_ref = ?
  `).get(Number(ledgerId), String(settlementEventRef || '').trim());
  if (!existing) {
    throw new LedgerError(`Unknown settlement event "${settlementEventRef}".`, 404);
  }
  const targetStatus = existing.eventKind === 'RETURN'
    ? 'RETURNED'
    : (existing.eventKind === 'REVERSAL' ? 'REVERSED' : 'POSTED');
  if (existing.status === targetStatus && Number(existing.booksSettlementLineId) === lineId) {
    return {
      settlementEventRef,
      status: existing.status,
      booksSettlementEntryId: Number(existing.booksSettlementEntryId),
      booksSettlementLineId: Number(existing.booksSettlementLineId),
      idempotentReplay: true,
    };
  }
  if (existing.status !== 'VERIFIED') {
    throw new LedgerError(`Settlement event "${settlementEventRef}" in status "${existing.status}" cannot be transitioned to "${targetStatus}".`, 409);
  }
  const nowIso = utcNowIso();
  db.prepare(`
    UPDATE payroll_settlement_events
    SET status = ?, books_settlement_entry_id = ?, books_settlement_line_id = ?, updated_at = ?
    WHERE id = ? AND status = 'VERIFIED'
  `).run(targetStatus, entryId, lineId, nowIso, Number(existing.id));
  db.prepare(`
    UPDATE payroll_settlement_allocations
    SET books_settlement_line_id = ?
    WHERE settlement_event_id = ? AND books_settlement_line_id IS NULL
  `).run(lineId, Number(existing.id));
  return {
    settlementEventRef,
    status: targetStatus,
    booksSettlementEntryId: entryId,
    booksSettlementLineId: lineId,
    idempotentReplay: false,
  };
}

export function reconcilePayrollObligations(db, entryDb, ledger, { ledgerId = null, asOfDate = null } = {}) {
  const activeLedger = ledger.resolveLedger(ledgerId);
  const resolvedLedgerId = Number(activeLedger.id);
  const expectedCurrency = normalizePayrollCurrency(activeLedger.currency);

  const runWhere = ['ledger_id = ?'];
  const runParams = [resolvedLedgerId];
  if (asOfDate) {
    runWhere.push('pay_date <= ?');
    runParams.push(String(asOfDate));
  }
  const allRuns = db.prepare(`
    SELECT id, currency, currency_verified AS currencyVerified, posting_operation_id AS postingOperationId
    FROM payroll_runs
    WHERE ${runWhere.join(' AND ')}
    ORDER BY id ASC
  `).all(...runParams);

  const obWhere = ['ledger_id = ?'];
  const obParams = [resolvedLedgerId];
  if (asOfDate) {
    obWhere.push('effective_date <= ?');
    obParams.push(String(asOfDate));
  }
  const obligations = db.prepare(`
    SELECT
      id, obligation_ref AS obligationRef, entity_ref AS entityRef, currency, currency_verified AS currencyVerified,
      payroll_run_id AS payrollRunId, payroll_posting_line_ref AS payrollPostingLineRef,
      mapping_snapshot_ref AS mappingSnapshotRef, obligation_role_ref AS obligationRoleRef,
      eligibility_state AS eligibilityState, books_journal_entry_id AS booksJournalEntryId,
      books_journal_line_id AS booksJournalLineId, account_id AS accountId,
      posting_side AS postingSide, amount_cents AS amountCents, effective_date AS effectiveDate
    FROM payroll_obligations
    WHERE ${obWhere.join(' AND ')}
    ORDER BY id ASC
  `).all(...obParams);

  const runIdsWithObligations = new Set(obligations.map((o) => Number(o.payrollRunId)));
  const legacyUnreconciledRunIds = [];
  for (const run of allRuns) {
    const isUnverifiedCurrency = Number(run.currencyVerified) !== 1 || !run.currency || run.currency !== expectedCurrency;
    const missingObligations = !runIdsWithObligations.has(Number(run.id));
    if (isUnverifiedCurrency || missingObligations) {
      legacyUnreconciledRunIds.push(Number(run.id));
    }
  }

  const pendingPostingOps = db.prepare(`
    SELECT COUNT(*) AS count
    FROM payroll_posting_operations
    WHERE ledger_id = ? AND status != 'COMPLETED'
  `).get(resolvedLedgerId);

  const eligible = obligations.filter((o) => o.eligibilityState === 'ELIGIBLE_LIABILITY');
  const unclassified = obligations.filter((o) => o.eligibilityState === 'UNCLASSIFIED_INELIGIBLE');

  const pendingSettlementEvents = db.prepare(`
    SELECT settlement_event_ref AS settlementEventRef, amount_cents AS amountCents, status
    FROM payroll_settlement_events
    WHERE ledger_id = ? AND status = 'VERIFIED'
  `).all(resolvedLedgerId);

  const disputedSettlementEvents = db.prepare(`
    SELECT settlement_event_ref AS settlementEventRef, amount_cents AS amountCents, status
    FROM payroll_settlement_events
    WHERE ledger_id = ? AND status = 'DISPUTED'
  `).all(resolvedLedgerId);

  const byRoleAccount = new Map();
  for (const ob of eligible) {
    const allocs = db.prepare(`
      SELECT a.settlement_allocation_ref AS settlementAllocationRef,
             a.books_settlement_line_id AS booksSettlementLineId,
             a.allocation_direction AS allocationDirection,
             a.amount_cents AS amountCents,
             e.settlement_event_ref AS settlementEventRef,
             e.status AS eventStatus
      FROM payroll_settlement_allocations a
      JOIN payroll_settlement_events e ON e.id = a.settlement_event_id
      WHERE a.obligation_id = ?
      ORDER BY a.id ASC
    `).all(Number(ob.id));

    let postedReduced = 0;
    let postedRestored = 0;
    let hasPendingSettlement = false;
    let hasDisputedSettlement = false;
    const evidenceRefs = [];

    for (const a of allocs) {
      if (['POSTED', 'RETURNED', 'REVERSED'].includes(a.eventStatus) && a.booksSettlementLineId) {
        if (a.allocationDirection === 'REDUCE') postedReduced += Number(a.amountCents);
        else postedRestored += Number(a.amountCents);
        evidenceRefs.push({
          settlementEventRef: a.settlementEventRef,
          settlementAllocationRef: a.settlementAllocationRef,
          booksSettlementLineId: Number(a.booksSettlementLineId),
          direction: a.allocationDirection,
          amountCents: Number(a.amountCents),
        });
      } else if (a.eventStatus === 'VERIFIED') {
        hasPendingSettlement = true;
      } else if (a.eventStatus === 'DISPUTED') {
        hasDisputedSettlement = true;
      }
    }

    const expectedOutstandingCents = Number(ob.amountCents) - postedReduced + postedRestored;
    const key = `${ob.obligationRoleRef}:${Number(ob.accountId)}`;
    if (!byRoleAccount.has(key)) {
      byRoleAccount.set(key, {
        obligationRoleRef: ob.obligationRoleRef,
        accountId: Number(ob.accountId),
        currency: expectedCurrency,
        postedObligationCents: 0,
        postedSettledNetCents: 0,
        expectedOutstandingCents: 0,
        hasPendingSettlement: false,
        hasDisputedSettlement: false,
        obligations: [],
      });
    }
    const bucket = byRoleAccount.get(key);
    bucket.postedObligationCents += Number(ob.amountCents);
    bucket.postedSettledNetCents += (postedReduced - postedRestored);
    bucket.expectedOutstandingCents += expectedOutstandingCents;
    bucket.hasPendingSettlement = bucket.hasPendingSettlement || hasPendingSettlement;
    bucket.hasDisputedSettlement = bucket.hasDisputedSettlement || hasDisputedSettlement;
    bucket.obligations.push({
      obligationRef: ob.obligationRef,
      payrollPostingLineRef: ob.payrollPostingLineRef,
      booksJournalEntryId: Number(ob.booksJournalEntryId),
      booksJournalLineId: Number(ob.booksJournalLineId),
      amountCents: Number(ob.amountCents),
      expectedOutstandingCents,
      settlementEvidence: evidenceRefs,
    });
  }

  const rows = [];
  let hasOutOfBalance = false;
  let hasPending = Number(pendingPostingOps?.count || 0) > 0 || pendingSettlementEvents.length > 0;
  let hasUnavailable = legacyUnreconciledRunIds.length > 0 || unclassified.length > 0 || disputedSettlementEvents.length > 0;

  if (eligible.length === 0 && allRuns.length === 0) {
    hasUnavailable = true;
  }

  for (const bucket of byRoleAccount.values()) {
    const booksWhere = ['je.ledger_id = ?', 'jl.account_id = ?'];
    const booksParams = [resolvedLedgerId, bucket.accountId];
    if (asOfDate) {
      booksWhere.push('je.entry_date <= ?');
      booksParams.push(String(asOfDate));
    }
    const booksTotals = entryDb
      ? entryDb.prepare(`
          SELECT
            COALESCE(SUM(jl.debit_cents), 0) AS debitCents,
            COALESCE(SUM(jl.credit_cents), 0) AS creditCents
          FROM journal_lines jl
          JOIN journal_entries je ON je.id = jl.entry_id
          WHERE ${booksWhere.join(' AND ')}
        `).get(...booksParams)
      : null;
    const booksControlBalanceCents = booksTotals
      ? Number(booksTotals.creditCents || 0) - Number(booksTotals.debitCents || 0)
      : null;
    const varianceCents = booksControlBalanceCents === null
      ? null
      : booksControlBalanceCents - bucket.expectedOutstandingCents;

    let rowStatus = 'IN_BALANCE';
    if (booksControlBalanceCents === null || bucket.hasDisputedSettlement) {
      rowStatus = 'UNAVAILABLE';
      hasUnavailable = true;
    } else if (varianceCents !== 0) {
      rowStatus = 'OUT_OF_BALANCE';
      hasOutOfBalance = true;
    } else if (bucket.hasPendingSettlement) {
      rowStatus = 'PENDING';
      hasPending = true;
    }

    rows.push({
      ...bucket,
      booksControlBalanceCents,
      varianceCents,
      status: rowStatus,
    });
  }

  let status = 'IN_BALANCE';
  if (hasUnavailable) status = 'UNAVAILABLE';
  else if (hasOutOfBalance) status = 'OUT_OF_BALANCE';
  else if (hasPending) status = 'PENDING';

  return {
    ledgerId: resolvedLedgerId,
    currency: expectedCurrency,
    asOfDate: asOfDate || null,
    status,
    legacyUnreconciledRunIds,
    unclassifiedObligationCount: unclassified.length,
    pendingPostingOperationCount: Number(pendingPostingOps?.count || 0),
    pendingSettlementEventRefs: pendingSettlementEvents.map((e) => e.settlementEventRef),
    disputedSettlementEventRefs: disputedSettlementEvents.map((e) => e.settlementEventRef),
    rows,
  };
}
