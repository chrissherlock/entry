import crypto from 'node:crypto';
import { runInTransaction, utcNowIso } from '../../src/models/ledger/db.js';
import { assertTrustedServiceUrl, signModuleDispatchHeader } from '../../packages/shared-config/index.js';
import { employeeVehicleEventSignatureKey } from '../../packages/shared-config/employee-vehicle-event-signature.js';

const DELIVERY_PATH = '/leasing/api/v1/employee-vehicle/payroll-deduction-events';

function retryDelayMs(attempt) {
  return Math.min(60 * 60 * 1000, 30 * 1000 * (2 ** Math.max(0, Number(attempt) - 1)));
}

function parseResponseBody(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return { text: raw.slice(0, 8000) }; }
}

/**
 * Deliver Payroll's immutable acknowledgement outbox to Leasing's signed inbox.
 * Claims are persisted before network I/O. An expired lease is recoverable after
 * process death; the receiver's durable idempotency key makes timeout-after-commit
 * retries safe.
 */
export async function dispatchPayrollAcknowledgementOutbox(
  db,
  {
    leasingBaseUrl,
    fetchImpl = globalThis.fetch,
    workerId = `payroll-outbox-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
    leaseTtlSeconds = 60,
    limit = 25,
    maxAttempts = 8,
    timeoutMs = 15000,
    now = Date.now(),
  } = {}
) {
  if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required.');
  const origin = assertTrustedServiceUrl(leasingBaseUrl, { allowLoopback: true });
  const nowIso = new Date(now).toISOString();
  const leaseExpiry = new Date(now + Math.max(5, Number(leaseTtlSeconds) || 60) * 1000).toISOString();
  const batchSize = Math.min(100, Math.max(1, Number(limit) || 25));
  const attemptsLimit = Math.min(20, Math.max(1, Number(maxAttempts) || 8));

  const claimed = runInTransaction(db, () => {
    db.prepare(`
      UPDATE payroll_acknowledgement_outbox
      SET status = 'dead_letter', lease_token = NULL, lease_expires_at = NULL,
          last_error = COALESCE(last_error, 'Maximum delivery attempts exhausted.')
      WHERE status IN ('pending', 'failed') AND attempts >= ?
        AND (lease_token IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)
    `).run(attemptsLimit, nowIso);

    const candidates = db.prepare(`
      SELECT id, event_id AS eventId, idempotency_key AS idempotencyKey,
             entity_id AS entityId, ledger_id AS ledgerId, payload_json AS payloadJson,
             attempts
      FROM payroll_acknowledgement_outbox
      WHERE status IN ('pending', 'failed')
        AND attempts < ?
        AND (next_retry_at IS NULL OR next_retry_at <= ?)
        AND (lease_token IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)
      ORDER BY id ASC LIMIT ?
    `).all(attemptsLimit, nowIso, nowIso, batchSize);

    const claim = db.prepare(`
      UPDATE payroll_acknowledgement_outbox
      SET lease_token = ?, lease_expires_at = ?, attempts = attempts + 1
      WHERE id = ? AND status IN ('pending', 'failed')
        AND (lease_token IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)
    `);
    const rows = [];
    for (const row of candidates) {
      const leaseToken = crypto.randomUUID();
      const result = claim.run(leaseToken, leaseExpiry, row.id, nowIso);
      if (Number(result.changes) === 1) rows.push({ ...row, leaseToken, attempts: Number(row.attempts) + 1 });
    }
    return rows;
  });

  const results = [];
  for (const row of claimed) {
    const endpoint = `${origin}${DELIVERY_PATH}`;
    const requestId = `req_pay_${crypto.randomBytes(8).toString('hex')}`;
    let responseStatus = null;
    let responseBody = null;
    let deliveryError = null;
    let networkAttempted = false;
    try {
      const envelope = JSON.parse(row.payloadJson);
      if (envelope.eventId !== row.eventId || envelope.idempotencyKey !== row.idempotencyKey) {
        throw new Error('Persisted Payroll outbox identity does not match its immutable envelope.');
      }
      const signatureKey = employeeVehicleEventSignatureKey(envelope, {
        entityId: row.entityId,
        ledgerId: Number(row.ledgerId),
      });
      networkAttempted = true;
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': row.idempotencyKey,
          'x-entity-id': row.entityId,
          'x-ledger-id': String(row.ledgerId),
          'x-request-id': requestId,
          'x-entry-module-auth': signModuleDispatchHeader({
            moduleKey: 'entry.pay',
            moduleGuid: '',
            idempotencyKey: signatureKey,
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
      } else if (String(responseBody?.event?.event_id || responseBody?.event?.eventId || '') !== row.eventId) {
        deliveryError = new Error('Leasing response did not confirm the expected Payroll acknowledgement event ID.');
      }
    } catch (error) {
      deliveryError = error instanceof Error ? error : new Error(String(error));
    }

    const completedAt = utcNowIso();
    if (!deliveryError) {
      const saved = runInTransaction(db, () => db.prepare(`
        UPDATE payroll_acknowledgement_outbox
        SET status = 'posted', posted_at = ?, response_json = ?, request_id = ?,
            last_error = NULL, next_retry_at = NULL, lease_token = NULL, lease_expires_at = NULL
        WHERE id = ? AND lease_token = ?
      `).run(completedAt, JSON.stringify(responseBody), requestId, row.id, row.leaseToken));
      results.push({ id: row.id, eventId: row.eventId, status: Number(saved.changes) === 1 ? 'posted' : 'lease_lost', httpStatus: responseStatus, attempts: row.attempts });
      continue;
    }

    const permanent = !networkAttempted || (responseStatus !== null && responseStatus >= 400 && responseStatus < 500 &&
      responseStatus !== 408 && responseStatus !== 429);
    const exhausted = row.attempts >= attemptsLimit;
    const nextStatus = permanent || exhausted ? 'dead_letter' : 'failed';
    const nextRetryAt = nextStatus === 'failed'
      ? new Date(now + retryDelayMs(row.attempts)).toISOString()
      : null;
    const saved = runInTransaction(db, () => db.prepare(`
      UPDATE payroll_acknowledgement_outbox
      SET status = ?, next_retry_at = ?, last_error = ?, response_json = ?, request_id = ?,
          lease_token = NULL, lease_expires_at = NULL
      WHERE id = ? AND lease_token = ?
    `).run(
      nextStatus, nextRetryAt, String(deliveryError.message || deliveryError).slice(0, 1000),
      responseBody === null ? null : JSON.stringify(responseBody), requestId, row.id, row.leaseToken
    ));
    results.push({
      id: row.id, eventId: row.eventId,
      status: Number(saved.changes) === 1 ? nextStatus : 'lease_lost',
      httpStatus: responseStatus, attempts: row.attempts, nextRetryAt,
      error: String(deliveryError.message || deliveryError).slice(0, 1000),
    });
  }

  return {
    claimed: claimed.length,
    posted: results.filter((item) => item.status === 'posted').length,
    failed: results.filter((item) => item.status === 'failed').length,
    deadLetter: results.filter((item) => item.status === 'dead_letter').length,
    results,
  };
}
