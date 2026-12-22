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
    claimLeaseMs = 5 * 60 * 1000,
    maxAttempts = 5,
    requestTracing = null,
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
    maxAttempts,
    leaseTtlSeconds: Math.min(15 * 60, Math.max(5, Number(claimLeaseMs || 300000) / 1000)),
    requestTracing,
    leaseTokenColumn: 'claim_token',
    leaseExpiresAtColumn: 'claim_expires_at',
    permanentRejectionCodes: NON_RETRYABLE_CODES,
    onPosted(evt, payload, body) {
      if (payload?.transactionId) {
        db.prepare(`
          UPDATE treasury_transactions
          SET reconciliation_status = 'POSTED', journal_entry_id = ?
          WHERE id = ?
        `).run(Number(body.journalEntryId || 0), Number(payload.transactionId));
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

      if (evt.event_type === 'TREASURY_AP_PAYMENT_SETTLED') {
        const journalEntryId = Number(body.journalEntryId || 0);
        const statementLineId = Number(payload?.statementLineId || 0);
        const paymentItemId = Number(payload?.payablesPaymentItemId || 0);
        const transactionId = Number(payload?.treasuryTransactionId || 0);
        if (!Number.isSafeInteger(journalEntryId) || journalEntryId <= 0 ||
            !Number.isSafeInteger(statementLineId) || statementLineId <= 0 ||
            !Number.isSafeInteger(paymentItemId) || paymentItemId <= 0 ||
            !Number.isSafeInteger(transactionId) || transactionId <= 0) {
          throw new Error('Books acknowledged AP settlement without valid journal, statement-line, payment-item and Treasury-transaction identities.');
        }

        const identity = db.prepare(`
          SELECT sl.id, sl.status, sl.journal_entry_id AS journalEntryId,
                 sl.source_payables_payment_item_id AS paymentItemId,
                 sl.settlement_outbox_id AS settlementOutboxId,
                 sl.transaction_id AS transactionId,
                 m.status AS matchStatus, m.payment_item_id AS matchedPaymentItemId,
                 m.transaction_id AS matchedTransactionId
          FROM treasury_statement_lines sl
          JOIN treasury_payables_statement_matches m ON m.statement_line_id = sl.id
          WHERE sl.id = ?
        `).get(statementLineId);

        if (!identity ||
            Number(identity.paymentItemId) !== paymentItemId ||
            Number(identity.matchedPaymentItemId) !== paymentItemId ||
            Number(identity.transactionId) !== transactionId ||
            Number(identity.matchedTransactionId) !== transactionId ||
            Number(identity.settlementOutboxId) !== Number(evt.id) ||
            identity.matchStatus !== 'APPROVED') {
          throw new Error('Books acknowledged AP settlement but the Treasury statement line, approved match, payment item, transaction and outbox identities do not agree.');
        }

        if (identity.status === 'SETTLED') {
          if (Number(identity.journalEntryId) !== journalEntryId) {
            throw new Error('AP settlement replay returned a different Books journal entry for an already-settled statement line.');
          }
        } else {
          if (identity.status !== 'SETTLEMENT_PENDING') {
            throw new Error('Books acknowledged AP settlement but the matching Treasury statement line is not pending settlement.');
          }
          const settledLine = db.prepare(`
            UPDATE treasury_statement_lines
            SET status = 'SETTLED', journal_entry_id = ?
            WHERE id = ? AND status = 'SETTLEMENT_PENDING'
              AND source_payables_payment_item_id = ?
              AND settlement_outbox_id = ?
              AND transaction_id = ?
          `).run(journalEntryId, statementLineId, paymentItemId, Number(evt.id), transactionId);
          if (Number(settledLine.changes || 0) !== 1) {
            throw new Error('Books acknowledged AP settlement but Treasury could not confirm the exact pending statement line.');
          }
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
