/**
 * Transactional Outbox Dispatcher for Entry.Treasury (`apps/treasury/outbox-dispatcher.js`).
 *
 * Dispatches pending/failed `treasury_events_outbox` rows to Entry.Books
 * `POST /api/v1/ledger-events` with mandatory `Idempotency-Key`, `X-Request-Id`,
 * `X-Entity-Id`, `X-Ledger-Id`, and optional `X-Module-Guid`.
 * Non-retryable rejections (`CONTROL_ACCOUNT_OWNER_MISMATCH`, `PERIOD_LOCKED`,
 * `UNTRUSTED_EVENT_PRODUCER`, `UNMAPPED_EVENT_TYPE`) transition cleanly to `dead_letter`.
 */

import crypto from 'node:crypto';
import { signModuleDispatchHeader } from '../../packages/shared-config/index.js';
import { withTransaction, utcNowIso } from '../../src/models/ledger/db.js';

const NON_RETRYABLE_CODES = new Set([
  'CONTROL_ACCOUNT_OWNER_MISMATCH',
  'PERIOD_LOCKED',
  'UNTRUSTED_EVENT_PRODUCER',
  'UNMAPPED_EVENT_TYPE',
  'ARBITRARY_POSTING_LINES_FORBIDDEN',
]);

export async function dispatchTreasuryOutbox(
  db,
  {
    erpBooksBaseUrl,
    authHeaders = {},
    moduleGuid = null,
    fetchImpl = globalThis.fetch,
    limit = 25,
    claimLeaseMs = 5 * 60 * 1000,
  } = {}
) {
  if (!erpBooksBaseUrl) {
    throw new Error('erpBooksBaseUrl is required to dispatch Entry.Treasury outbox events.');
  }
  const requestedLeaseMs = Number(claimLeaseMs);
  const leaseMs = Number.isFinite(requestedLeaseMs)
    ? Math.max(1000, Math.min(15 * 60 * 1000, requestedLeaseMs))
    : 5 * 60 * 1000;
  const nowIso = utcNowIso();
  const candidates = db.prepare(`
    SELECT id
    FROM treasury_events_outbox
    WHERE status IN ('pending', 'failed')
      AND (next_retry_at IS NULL OR next_retry_at <= ?)
      AND (claim_token IS NULL OR claim_expires_at IS NULL OR claim_expires_at <= ?)
    ORDER BY id ASC
    LIMIT ?
  `).all(nowIso, nowIso, Math.min(100, Math.max(1, Number(limit || 25))));
  const claim = db.prepare(`
    UPDATE treasury_events_outbox
    SET claim_token = ?, claim_expires_at = ?
    WHERE id = ?
      AND status IN ('pending', 'failed')
      AND (next_retry_at IS NULL OR next_retry_at <= ?)
      AND (claim_token IS NULL OR claim_expires_at IS NULL OR claim_expires_at <= ?)
  `);
  const selectClaimed = db.prepare(`
    SELECT id, idempotency_key AS idempotencyKey, event_type AS eventType,
           aggregate_id AS aggregateId, entity_id AS entityId, ledger_id AS ledgerId,
           effective_date AS effectiveDate, external_ref AS externalRef,
           description, payload_json AS payloadJson, attempts
    FROM treasury_events_outbox
    WHERE id = ? AND claim_token = ?
  `);

  const endpoint = `${String(erpBooksBaseUrl).replace(/\/+$/, '')}/api/v1/ledger-events`;
  const results = [];

  for (const candidate of candidates) {
    const claimNow = utcNowIso();
    const claimToken = crypto.randomBytes(16).toString('hex');
    const claimExpiresAt = new Date(Date.parse(claimNow) + leaseMs).toISOString();
    const evt = withTransaction(db, () => {
      const result = claim.run(claimToken, claimExpiresAt, Number(candidate.id), claimNow, claimNow);
      if (Number(result.changes || 0) !== 1) return null;
      const row = selectClaimed.get(Number(candidate.id), claimToken);
      return row ? { ...row, claimToken } : null;
    });
    if (!evt) continue;

    const requestId = `req_trs_${crypto.randomBytes(6).toString('hex')}`;
    let payload = {};
    try {
      payload = JSON.parse(evt.payloadJson || '{}');
    } catch {
      payload = {};
    }

    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': evt.idempotencyKey,
          'X-Request-Id': requestId,
          'X-Entity-Id': String(evt.entityId || 'default'),
          'X-Ledger-Id': String(evt.ledgerId || 1),
          'X-Entry-Module-Auth': signModuleDispatchHeader({
            moduleKey: 'entry.treasury',
            moduleGuid: moduleGuid || '',
            idempotencyKey: evt.idempotencyKey,
          }),
          ...(moduleGuid ? { 'X-Module-Guid': String(moduleGuid) } : {}),
          ...authHeaders,
        },
        body: JSON.stringify({
          eventType: evt.eventType,
          sourceSystem: 'entry.treasury',
          ...(moduleGuid ? { sourceModuleGuid: moduleGuid } : {}),
          entityId: evt.entityId,
          ledgerId: Number(evt.ledgerId),
          effectiveDate: evt.effectiveDate,
          externalRef: evt.externalRef,
          description: evt.description,
          payload,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMsg =
          (typeof body.error === 'string' ? body.error : body.error?.message) ||
          `HTTP ${res.status}`;
        const err = new Error(errMsg);
        err.code = body.code || body.errorDetails?.code || null;
        err.nonRetryable = NON_RETRYABLE_CODES.has(err.code) || Boolean(body.details?.nonRetryable);
        throw err;
      }

      const postedAt = utcNowIso();
      const acknowledged = withTransaction(db, () => {
        const claimed = db.prepare(`
          UPDATE treasury_events_outbox
          SET status = 'posted', attempts = attempts + 1, next_retry_at = NULL,
              last_error = '', request_id = ?, journal_entry_id = ?, posted_at = ?,
              claim_token = NULL, claim_expires_at = NULL
          WHERE id = ? AND claim_token = ?
        `).run(requestId, Number(body.journalEntryId || 0), postedAt, evt.id, evt.claimToken);
        if (Number(claimed.changes || 0) !== 1) return false;

        if (payload.transactionId) {
          db.prepare(`
            UPDATE treasury_transactions
            SET reconciliation_status = 'POSTED', journal_entry_id = ?
            WHERE id = ?
          `).run(Number(body.journalEntryId || 0), Number(payload.transactionId));
        }

        if (evt.eventType === 'TREASURY_AR_RECEIPT_SETTLED' && payload.statementLineId) {
          const settledLine = db.prepare("UPDATE treasury_statement_lines SET status = 'SETTLED', journal_entry_id = ? WHERE id = ? AND source_ar_receipt_event_id = ? AND status = 'SETTLEMENT_PENDING'").run(
            Number(body.journalEntryId || 0),
            Number(payload.statementLineId),
            Number(payload.sourceArReceiptEventId)
          );
          if (Number(settledLine.changes || 0) !== 1) {
            throw new Error('Books acknowledged AR settlement but Treasury could not atomically mark the matching statement line settled.');
          }
        }
        return true;
      });

      if (!acknowledged) {
        results.push({
          outboxEventId: Number(evt.id),
          eventType: evt.eventType,
          status: 'claim_lost',
          requestId,
        });
        continue;
      }

      results.push({
        outboxEventId: Number(evt.id),
        eventType: evt.eventType,
        status: 'posted',
        journalEntryId: Number(body.journalEntryId || 0),
        requestId,
      });
    } catch (err) {
      const nextAttempts = Number(evt.attempts || 0) + 1;
      const isDeadLetter = Boolean(err?.nonRetryable);
      const nextStatus = isDeadLetter ? 'dead_letter' : 'failed';
      const backoffSec = Math.min(300, Math.pow(2, nextAttempts) * 5);
      const nextRetryAt = isDeadLetter ? null : new Date(Date.now() + backoffSec * 1000).toISOString();

      const recordedFailure = withTransaction(db, () => {
        const update = db.prepare(`
          UPDATE treasury_events_outbox
          SET status = ?, attempts = ?, next_retry_at = ?, last_error = ?, request_id = ?,
              claim_token = NULL, claim_expires_at = NULL
          WHERE id = ? AND claim_token = ?
        `).run(nextStatus, isDeadLetter ? 99 : nextAttempts, nextRetryAt, String(err?.message || err).slice(0, 500), requestId, evt.id, evt.claimToken);
        return Number(update.changes || 0) === 1;
      });

      results.push({
        outboxEventId: Number(evt.id),
        eventType: evt.eventType,
        status: recordedFailure ? nextStatus : 'claim_lost',
        code: err?.code || null,
        ...(recordedFailure ? { error: String(err?.message || err) } : {}),
        requestId,
      });
    }
  }

  return {
    processed: results.length,
    postedCount: results.filter((r) => r.status === 'posted').length,
    failedCount: results.filter((r) => r.status === 'failed').length,
    deadLetterCount: results.filter((r) => r.status === 'dead_letter').length,
    results,
  };
}
