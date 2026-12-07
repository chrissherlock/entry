/**
 * Transactional Outbox Dispatcher for Standalone `erp.leasing`
 * (`apps/leasing/outbox-dispatcher.js`).
 *
 * Reads pending/retryable rows from `outbox_events` and posts them exclusively
 * over HTTP to `erp.books` (`POST /api/v1/ledger-events`) with:
 *   - `Idempotency-Key`
 *   - `X-Request-Id`
 *   - `X-Entity-Id`
 *   - `X-Ledger-Id`
 * Records `journal_entry_id` locally on success, or applies exponential backoff
 * on transient failures.
 */

import crypto from 'node:crypto';
import { withTransaction, utcNowIso } from '../../src/models/ledger/db.js';

export async function dispatchLeasingOutbox(
  db,
  {
    erpBooksBaseUrl,
    authHeaders = {},
    fetchImpl = globalThis.fetch,
    limit = 25,
  } = {}
) {
  if (!erpBooksBaseUrl) {
    throw new Error('erpBooksBaseUrl is required to dispatch leasing outbox events.');
  }
  const nowIso = utcNowIso();
  const pending = db
    .prepare(`
      SELECT id, idempotency_key AS idempotencyKey, contract_id AS contractId,
             event_type AS eventType, entity_id AS entityId, ledger_id AS ledgerId,
             effective_date AS effectiveDate, external_ref AS externalRef,
             description, payload_json AS payloadJson, attempts, request_id AS requestId
      FROM outbox_events
      WHERE status = 'pending'
         OR (status = 'failed' AND attempts < 5 AND (next_retry_at IS NULL OR next_retry_at <= ?))
      ORDER BY id ASC
      LIMIT ?
    `)
    .all(nowIso, Math.min(100, Math.max(1, Number(limit || 25))));

  const results = [];
  const baseUrl = String(erpBooksBaseUrl).replace(/\/+$/, '');

  for (const evt of pending) {
    const requestId = evt.requestId || `req_lease_${crypto.randomBytes(6).toString('hex')}`;
    let payload = {};
    try { payload = JSON.parse(evt.payloadJson || '{}'); } catch { /* ignore */ }

    try {
      const res = await fetchImpl(`${baseUrl}/api/v1/ledger-events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          'Idempotency-Key': evt.idempotencyKey,
          'X-Request-Id': requestId,
          'X-Entity-Id': String(evt.entityId || 'default'),
          'X-Ledger-Id': String(evt.ledgerId || 1),
          ...authHeaders,
        },
        body: JSON.stringify({
          eventType: evt.eventType,
          sourceSystem: 'erp.leasing',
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
        throw new Error(errMsg);
      }

      const postedAt = utcNowIso();
      withTransaction(db, () => {
        db.prepare(`
          UPDATE outbox_events
          SET status = 'posted', journal_entry_id = ?, request_id = ?,
              posted_at = ?, last_error = '', attempts = attempts + 1
          WHERE id = ?
        `).run(Number(body.journalEntryId || 0), requestId, postedAt, evt.id);
      });

      results.push({
        outboxEventId: Number(evt.id),
        eventType: evt.eventType,
        status: 'posted',
        journalEntryId: Number(body.journalEntryId || 0),
        idempotentReplay: Boolean(body.idempotentReplay),
        requestId,
      });
    } catch (err) {
      const nextAttempts = Number(evt.attempts || 0) + 1;
      const backoffSec = Math.min(300, Math.pow(2, nextAttempts) * 5);
      const nextRetryAt = new Date(Date.now() + backoffSec * 1000).toISOString();
      withTransaction(db, () => {
        db.prepare(`
          UPDATE outbox_events
          SET status = 'failed', attempts = ?, next_retry_at = ?,
              last_error = ?, request_id = ?
          WHERE id = ?
        `).run(nextAttempts, nextRetryAt, String(err?.message || err).slice(0, 500), requestId, evt.id);
      });
      results.push({
        outboxEventId: Number(evt.id),
        eventType: evt.eventType,
        status: 'failed',
        error: String(err?.message || err),
        requestId,
      });
    }
  }

  return {
    processed: results.length,
    posted: results.filter((r) => r.status === 'posted').length,
    failed: results.filter((r) => r.status === 'failed').length,
    results,
  };
}
