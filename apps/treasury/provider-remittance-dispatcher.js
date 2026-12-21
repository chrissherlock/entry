import crypto from 'node:crypto';
import { withTransaction, utcNowIso } from '../../src/models/ledger/db.js';
import { assertTrustedServiceUrl, signModuleDispatchHeader } from '../../packages/shared-config/index.js';
import { employeeVehicleEventSignatureKey } from '../../packages/shared-config/employee-vehicle-event-signature.js';

const DELIVERY_PATH = '/leasing/api/v1/employee-vehicle/provider-remittance-events';

function retryDelayMs(attempt) {
  return Math.min(60 * 60 * 1000, 30 * 1000 * (2 ** Math.max(0, Number(attempt) - 1)));
}

function parseResponseBody(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return { text: String(raw).slice(0, 8000) }; }
}

/** Deliver Treasury's immutable provider remittance outbox to Leasing's signed inbox. */
export async function dispatchTreasuryProviderRemittanceOutbox(
  db,
  {
    leasingBaseUrl,
    entityId,
    ledgerId,
    fetchImpl = globalThis.fetch,
    leaseTtlSeconds = 60,
    limit = 25,
    maxAttempts = 8,
    timeoutMs = 15000,
    now = Date.now(),
  } = {}
) {
  if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required.');
  const origin = assertTrustedServiceUrl(leasingBaseUrl, { allowLoopback: true });
  const cleanEntityId = String(entityId || '').trim();
  const cleanLedgerId = Number(ledgerId);
  if (!cleanEntityId || !Number.isSafeInteger(cleanLedgerId) || cleanLedgerId <= 0) throw new TypeError('Authenticated entity and positive ledger scope are required for Treasury remittance dispatch.');
  const nowIso = new Date(now).toISOString();
  const leaseExpiry = new Date(now + Math.max(5, Number(leaseTtlSeconds) || 60) * 1000).toISOString();
  const batchSize = Math.min(100, Math.max(1, Number(limit) || 25));
  const attemptsLimit = Math.min(20, Math.max(1, Number(maxAttempts) || 8));

  const claimed = withTransaction(db, () => {
    db.prepare(`
      UPDATE treasury_provider_remittance_outbox
      SET status = 'dead_letter', claim_token = NULL, claim_expires_at = NULL,
          last_error = COALESCE(NULLIF(last_error, ''), 'Maximum delivery attempts exhausted.')
      WHERE status IN ('pending', 'failed') AND entity_id = ? AND ledger_id = ? AND attempts >= ?
        AND (claim_token IS NULL OR claim_expires_at IS NULL OR claim_expires_at <= ?)
    `).run(cleanEntityId, cleanLedgerId, attemptsLimit, nowIso);
    const candidates = db.prepare(`
      SELECT id, event_type AS eventType, idempotency_key AS idempotencyKey,
             entity_id AS entityId, ledger_id AS ledgerId, payload_json AS payloadJson,
             attempts
      FROM treasury_provider_remittance_outbox
      WHERE status IN ('pending', 'failed') AND entity_id = ? AND ledger_id = ? AND attempts < ?
        AND (next_retry_at IS NULL OR next_retry_at <= ?)
        AND (claim_token IS NULL OR claim_expires_at IS NULL OR claim_expires_at <= ?)
      ORDER BY id ASC LIMIT ?
    `).all(cleanEntityId, cleanLedgerId, attemptsLimit, nowIso, nowIso, batchSize);
    const claim = db.prepare(`
      UPDATE treasury_provider_remittance_outbox
      SET claim_token = ?, claim_expires_at = ?, attempts = attempts + 1
      WHERE id = ? AND status IN ('pending', 'failed')
        AND (claim_token IS NULL OR claim_expires_at IS NULL OR claim_expires_at <= ?)
    `);
    const rows = [];
    for (const row of candidates) {
      const token = crypto.randomUUID();
      const saved = claim.run(token, leaseExpiry, row.id, nowIso);
      if (Number(saved.changes) === 1) rows.push({ ...row, leaseToken: token, attempts: Number(row.attempts) + 1 });
    }
    return rows;
  });

  const results = [];
  for (const row of claimed) {
    const requestId = 'req_trs_remit_' + crypto.randomBytes(8).toString('hex');
    let responseStatus = null;
    let responseBody = null;
    let deliveryError = null;
    let networkAttempted = false;
    try {
      const envelope = JSON.parse(row.payloadJson);
      if (envelope.eventType !== 'PROVIDER_REMITTANCE_ACKNOWLEDGED' ||
          envelope.eventId === undefined || envelope.idempotencyKey !== row.idempotencyKey) {
        throw new Error('Persisted Treasury remittance outbox identity does not match its immutable event envelope.');
      }
      const signatureKey = employeeVehicleEventSignatureKey(envelope, {
        entityId: row.entityId,
        ledgerId: Number(row.ledgerId),
      });
      networkAttempted = true;
      const response = await fetchImpl(origin + DELIVERY_PATH, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': row.idempotencyKey,
          'x-entity-id': row.entityId,
          'x-ledger-id': String(row.ledgerId),
          'x-request-id': requestId,
          'x-entry-module-auth': signModuleDispatchHeader({
            moduleKey: 'entry.treasury', moduleGuid: '', idempotencyKey: signatureKey,
          }),
        },
        body: row.payloadJson,
        signal: AbortSignal.timeout(Math.max(1000, Number(timeoutMs) || 15000)),
      });
      responseStatus = Number(response.status);
      responseBody = parseResponseBody(await response.text());
      if (!response.ok) {
        const detail = responseBody?.error || responseBody?.message || `Leasing returned HTTP ${responseStatus}.`;
        deliveryError = new Error(String(detail).slice(0, 1000));
      } else if (String(responseBody?.event?.event_id || responseBody?.event?.eventId || '') !== String(envelope.eventId)) {
        deliveryError = new Error('Leasing response did not confirm the expected provider remittance event ID.');
      }
    } catch (error) {
      deliveryError = error instanceof Error ? error : new Error(String(error));
    }

    const completedAt = utcNowIso();
    if (!deliveryError) {
      const saved = withTransaction(db, () => db.prepare(`
        UPDATE treasury_provider_remittance_outbox
        SET status = 'delivered', delivered_at = ?, leasing_inbox_event_id = ?,
            request_id = ?, last_error = '', next_retry_at = NULL,
            claim_token = NULL, claim_expires_at = NULL
        WHERE id = ? AND claim_token = ?
      `).run(completedAt, String(responseBody.event.event_id || responseBody.event.eventId), requestId, row.id, row.leaseToken));
      results.push({ id: row.id, status: Number(saved.changes) === 1 ? 'delivered' : 'lease_lost', httpStatus: responseStatus, attempts: row.attempts });
      continue;
    }

    const permanent = !networkAttempted || (responseStatus !== null && responseStatus >= 400 && responseStatus < 500 &&
      responseStatus !== 408 && responseStatus !== 429);
    const exhausted = row.attempts >= attemptsLimit;
    const nextStatus = permanent || exhausted ? 'dead_letter' : 'failed';
    const nextRetryAt = nextStatus === 'failed' ? new Date(now + retryDelayMs(row.attempts)).toISOString() : null;
    const saved = withTransaction(db, () => db.prepare(`
      UPDATE treasury_provider_remittance_outbox
      SET status = ?, next_retry_at = ?, last_error = ?, request_id = ?,
          claim_token = NULL, claim_expires_at = NULL
      WHERE id = ? AND claim_token = ?
    `).run(nextStatus, nextRetryAt, String(deliveryError.message || deliveryError).slice(0, 1000), requestId, row.id, row.leaseToken));
    results.push({
      id: row.id, status: Number(saved.changes) === 1 ? nextStatus : 'lease_lost',
      httpStatus: responseStatus, attempts: row.attempts, nextRetryAt,
      error: String(deliveryError.message || deliveryError).slice(0, 1000),
    });
  }

  return {
    claimed: claimed.length,
    delivered: results.filter((item) => item.status === 'delivered').length,
    failed: results.filter((item) => item.status === 'failed').length,
    deadLetter: results.filter((item) => item.status === 'dead_letter').length,
    results,
  };
}
