import { assertTrustedServiceUrl, signModuleDispatchHeader } from '../../packages/shared-config/index.js';
import { employeeVehicleEventSignatureKey } from '../../packages/shared-config/employee-vehicle-event-signature.js';
import {
  createSqliteOutboxPersistenceAdapter,
  dispatchSharedOutbox,
} from '../../packages/shared-outbox/index.js';

const DELIVERY_PATH = '/leasing/api/v1/employee-vehicle/provider-remittance-events';

function parseResponseBody(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return { text: String(raw).slice(0, 8000) }; }
}

function retryDelayMs(attempt) {
  return Math.min(60 * 60 * 1000, 30 * 1000 * (2 ** Math.max(0, Number(attempt) - 1)));
}

/**
 * Treasury operational delivery adapter. This is deliberately not the Books
 * adapter: it sends the signed provider-remittance envelope to Leasing's
 * operational inbox and validates the Leasing inbox event identity.
 */
export function createTreasuryRemittanceDeliveryAdapter({ leasingBaseUrl, moduleGuid = '' } = {}) {
  const origin = assertTrustedServiceUrl(leasingBaseUrl, { allowLoopback: true });
  const endpoint = origin + DELIVERY_PATH;
  return {
    name: 'treasury-to-leasing-provider-remittance',
    requiresAccountingContext: true,
    maxErrorLength: 1000,
    async deliver({ event, rawPayloadJson, fetchImpl, requestId, idempotencyKey, signal, traceContext }) {
      let envelope;
      try { envelope = JSON.parse(rawPayloadJson); }
      catch {
        const error = new Error('Persisted Treasury remittance envelope is malformed.');
        error.nonRetryable = true;
        error.code = 'MALFORMED_TREASURY_REMITTANCE';
        throw error;
      }
      if (!['PROVIDER_REMITTANCE_ACKNOWLEDGED', 'PROVIDER_REMITTANCE_REVERSED'].includes(envelope.eventType) ||
          envelope.producerModule !== 'entry.treasury' ||
          String(envelope.entityId || '') !== String(event.entity_id) ||
          Number(envelope.ledgerId) !== Number(event.ledger_id) ||
          String(envelope.eventId || '') !== String(event.source_event_id || '') ||
          envelope.idempotencyKey !== idempotencyKey ||
          !envelope.eventId || !envelope.payload) {
        const error = new Error('Persisted Treasury remittance envelope identity is invalid.');
        error.nonRetryable = true;
        error.code = 'TREASURY_REMITTANCE_IDENTITY_MISMATCH';
        throw error;
      }
      let signatureKey;
      try {
        signatureKey = employeeVehicleEventSignatureKey(envelope, {
          entityId: event.entity_id,
          ledgerId: Number(event.ledger_id),
        });
      } catch (cause) {
        const error = new Error('Unable to authenticate the persisted Treasury remittance envelope.', { cause });
        error.nonRetryable = true;
        error.code = 'TREASURY_REMITTANCE_SIGNATURE_INVALID';
        throw error;
      }
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': idempotencyKey,
          'x-entity-id': String(event.entity_id),
          'x-ledger-id': String(event.ledger_id),
          'x-module-guid': String(moduleGuid || ''),
          'x-request-id': requestId,
          ...(traceContext?.traceId ? { 'x-trace-id': traceContext.traceId } : {}),
          'x-entry-module-auth': signModuleDispatchHeader({
            moduleKey: 'entry.treasury', moduleGuid: String(moduleGuid || ''), idempotencyKey: signatureKey,
          }),
        },
        body: rawPayloadJson,
        signal,
      });
      const responseBody = parseResponseBody(await response.text());
      return { ok: response.ok, status: Number(response.status), body: responseBody };
    },
    validateAcknowledgement(body, event) {
      const expectedEventId = String(event.source_event_id || '');
      const returnedEventId = String(body?.event?.event_id || body?.event?.eventId || '');
      if (!expectedEventId || returnedEventId !== expectedEventId) {
        const error = new Error('Leasing response did not confirm the expected provider remittance inbox event ID.');
        error.code = 'INVALID_PROVIDER_REMITTANCE_ACKNOWLEDGEMENT';
        throw error;
      }
      return { eventId: returnedEventId, replayed: Boolean(body?.replayed) };
    },
    isPermanentRejection(status) {
      return Number(status) >= 400 && Number(status) < 500 && ![408, 429].includes(Number(status));
    },
  };
}

/**
 * Persist the Leasing inbox event ID and allocation acknowledgement in the
 * same transaction as the token-fenced outbox completion.
 */
export function createTreasuryRemittancePersistenceAdapter(db) {
  const base = createSqliteOutboxPersistenceAdapter({
    db,
    tableName: 'treasury_remittance_outbox',
    leaseTokenColumn: 'lease_token',
    leaseExpiresAtColumn: 'lease_expires_at',
  });
  return {
    ...base,
    name: 'treasury-remittance-sqlite',
    updateClaimed(args) {
      const assignments = [...args.assignments];
      const values = [...(args.values || [])];
      if (args.metadata?.kind === 'posted') {
        const leasingEventId = String(args.metadata.acknowledgement?.eventId || '');
        if (!leasingEventId) throw new Error('Leasing acknowledgement event ID is required.');
        assignments.push('leasing_event_id = ?');
        values.push(leasingEventId);
      }
      return base.updateClaimed({
        ...args,
        assignments,
        values,
        onCommitted: () => {
          if (typeof args.onCommitted === 'function') args.onCommitted();
          if (args.metadata?.kind === 'posted') {
            const leasingEventId = String(args.metadata.acknowledgement.eventId);
            const row = db.prepare('SELECT aggregate_id, event_type FROM treasury_remittance_outbox WHERE id = ?').get(Number(args.id));
            if (!row) throw new Error('Treasury remittance outbox row disappeared during acknowledgement.');
            if (row.event_type === 'PROVIDER_REMITTANCE_ACKNOWLEDGED') {
              const updated = db.prepare(`
                UPDATE treasury_payment_allocations
                SET status = 'ACKNOWLEDGED', leasing_event_id = ?, acknowledged_at = ?
                WHERE id = ? AND status = 'SETTLED' AND outbox_event_id = ?
              `).run(leasingEventId, new Date().toISOString(), Number(row.aggregate_id), Number(args.id));
              if (Number(updated.changes || 0) !== 1) {
                throw new Error('Treasury allocation could not be acknowledged against the fenced outbox event.');
              }
            } else if (row.event_type === 'PROVIDER_REMITTANCE_REVERSED') {
              const reversal = db.prepare('SELECT id, allocation_id FROM treasury_payment_reversals WHERE outbox_event_id = ?').get(Number(args.id));
              if (!reversal) throw new Error('Treasury remittance reversal evidence is missing for the acknowledged outbox event.');
              const reversedTotal = Number(db.prepare(`
                SELECT COALESCE(SUM(r.amount_cents),0) AS total
                FROM treasury_payment_reversals r
                JOIN treasury_remittance_outbox o ON o.id = r.outbox_event_id
                WHERE r.allocation_id = ? AND o.status = 'posted'
              `).get(Number(reversal.allocation_id)).total);
              const allocation = db.prepare('SELECT amount_cents, status FROM treasury_payment_allocations WHERE id = ?')
                .get(Number(reversal.allocation_id));
              if (!allocation) throw new Error('Original Treasury remittance allocation is missing for the reversal.');
              if (reversedTotal >= Number(allocation.amount_cents) && allocation.status === 'ACKNOWLEDGED') {
                db.prepare("UPDATE treasury_payment_allocations SET status = 'REVERSED' WHERE id = ? AND status = 'ACKNOWLEDGED'")
                  .run(Number(reversal.allocation_id));
              }
            } else {
              throw new Error('Unsupported Treasury remittance outbox event type.');
            }
          }
        },
      });
    },
  };
}

export async function dispatchTreasuryRemittanceOutbox(db, {
  leasingBaseUrl,
  moduleGuid = '',
  entityId = null,
  ledgerId = null,
  fetchImpl = globalThis.fetch,
  limit = 25,
  maxAttempts = 8,
  leaseTtlSeconds = 60,
  requestTimeoutMs = 15000,
  nowProvider = () => new Date(),
  requestTracing = null,
  traceContext = null,
} = {}) {
  const result = await dispatchSharedOutbox(db, {
    tableName: 'treasury_remittance_outbox',
    sourceSystem: 'entry.treasury',
    requestPrefix: 'req_trm',
    fetchImpl,
    limit,
    entityId,
    ledgerId,
    maxAttempts,
    leaseTtlSeconds,
    requestTimeoutMs,
    nowProvider,
    requestTracing,
    traceContext,
    deliveryAdapter: createTreasuryRemittanceDeliveryAdapter({ leasingBaseUrl, moduleGuid }),
    persistenceAdapter: createTreasuryRemittancePersistenceAdapter(db),
    retryPolicy: {
      maxAttempts,
      nextRetryAt: ({ attempt, now }) => new Date(now.getTime() + retryDelayMs(attempt)).toISOString(),
      isPermanentFailure: ({ error }) => Boolean(error?.nonRetryable),
    },
  });
  return {
    ...result,
    failedCount: result.failedCount ?? result.failed ?? 0,
    deadLetterCount: result.deadLetterCount ?? result.deadLettered ?? 0,
  };
}
