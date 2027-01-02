/**
 * Treasury adapter for the shared transactional outbox delivery engine.
 * Treasury owns only the post-acknowledgement projection updates below.
 */
import { dispatchSharedOutbox } from '../../packages/shared-outbox/index.js';

const NON_RETRYABLE_CODES = [
  'CONTROL_ACCOUNT_OWNER_MISMATCH',
  'PERIOD_LOCKED',
  'UNTRUSTED_EVENT_PRODUCER',
  'UNMAPPED_EVENT_TYPE',
  'ARBITRARY_POSTING_LINES_FORBIDDEN',
];

export async function dispatchTreasuryOutbox(
  db,
  {
    erpBooksBaseUrl,
    authHeaders = {},
    moduleGuid = null,
    fetchImpl = globalThis.fetch,
    limit = 25,
    ledgerId = null,
    entityId = null,
    claimLeaseMs = 5 * 60 * 1000,
    maxAttempts = 5,
    requestTracing = null,
    traceContext = null,
  } = {}
) {
  if (!erpBooksBaseUrl) {
    throw new Error('erpBooksBaseUrl is required to dispatch Entry.Treasury outbox events.');
  }

  const result = await dispatchSharedOutbox(db, {
    tableName: 'treasury_events_outbox',
    sourceSystem: 'entry.treasury',
    requestPrefix: 'req_trs',
    erpBooksBaseUrl,
    authHeaders,
    moduleGuid,
    fetchImpl,
    limit,
    ledgerId,
    entityId,
    maxAttempts,
    leaseTtlSeconds: Math.min(15 * 60, Math.max(5, Number(claimLeaseMs || 300000) / 1000)),
    requestTracing,
    traceContext,
    leaseTokenColumn: 'claim_token',
    leaseExpiresAtColumn: 'claim_expires_at',
    permanentRejectionCodes: NON_RETRYABLE_CODES,
    onPosted(evt, payload, body) {
      if (payload?.transactionId) {
        db.prepare(`
          UPDATE treasury_transactions
          SET reconciliation_status = 'POSTED', journal_entry_id = ?, books_ledger_event_id = ?
          WHERE id = ?
        `).run(Number(body.journalEntryId || 0), Number(body.eventId || 0), Number(payload.transactionId));
      }

      if (evt.event_type === 'TREASURY_AR_RECEIPT_SETTLED' && payload?.statementLineId) {
        const settledLine = db.prepare(
          "UPDATE treasury_statement_lines SET status = 'SETTLED', journal_entry_id = ? WHERE id = ? AND source_ar_receipt_event_id = ? AND status = 'SETTLEMENT_PENDING'"
        ).run(
          Number(body.journalEntryId || 0),
          Number(payload.statementLineId),
          Number(payload.sourceArReceiptEventId)
        );
        if (Number(settledLine.changes || 0) !== 1) {
          throw new Error('Books acknowledged AR settlement but Treasury could not atomically mark the matching statement line settled.');
        }
      }
    },
  });
  return {
    ...result,
    failedCount: result.failedCount ?? result.failed ?? 0,
    deadLetterCount: result.deadLetterCount ?? result.deadLettered ?? 0,
  };
}
