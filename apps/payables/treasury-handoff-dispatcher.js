/**
 * Payables operational hand-off adapter.
 *
 * PAYABLES_INVOICE_POSTED remains a Books ledger event. The payment hand-off
 * is an operational message to Treasury and must never use the Books endpoint.
 */
import { createBooksOutboxAdapter } from '../../packages/shared-outbox/index.js';
import { signModuleDispatchHeader } from '../../packages/shared-config/index.js';
import { payablesPaymentHandoffSignatureKey } from '../../packages/shared-outbox/payables-handoff-contract.js';

export function createPayablesOutboxAdapter({
  erpBooksBaseUrl,
  erpTreasuryBaseUrl,
  permanentRejectionCodes = [],
} = {}) {
  const books = createBooksOutboxAdapter({ erpBooksBaseUrl, permanentRejectionCodes });
  const treasuryEndpoint = erpTreasuryBaseUrl
    ? `${String(erpTreasuryBaseUrl).replace(/\/+$/, '')}/api/v1/payables/payment-handoffs`
    : null;

  return {
    name: 'payables-books-and-treasury',
    requiresAccountingContext: true,
    addsBooksColumns: true,
    async deliver(context) {
      if (context.event.event_type !== 'PAYABLES_PAYMENT_HANDOFF_REQUESTED') {
        return books.deliver(context);
      }
      if (!treasuryEndpoint) {
        const error = new Error('Entry.Treasury base URL is not configured for Payables hand-off delivery.');
        error.code = 'PAYABLES_TREASURY_URL_REQUIRED';
        throw error;
      }
      const { fetchImpl, authHeaders, idempotencyKey, requestId, traceContext, sourceSystem, moduleGuid, entityId, ledgerId, payload, signal } = context;
      const envelope = { ...payload, idempotencyKey };
      const response = await fetchImpl(treasuryEndpoint, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          'Idempotency-Key': idempotencyKey,
          'X-Request-Id': requestId,
          ...(traceContext?.traceId ? { 'X-Trace-Id': traceContext.traceId } : {}),
          'X-Entity-Id': entityId,
          'X-Ledger-Id': String(ledgerId),
          'X-Entry-Module-Auth': signModuleDispatchHeader({ moduleKey: sourceSystem, moduleGuid: moduleGuid || '', idempotencyKey: payablesPaymentHandoffSignatureKey(envelope, { entityId, ledgerId }) }),
          ...(moduleGuid ? { 'X-Module-Guid': String(moduleGuid) } : {}),
        },
        signal,
        body: JSON.stringify(envelope),
      });
      let body;
      try { body = await response.json(); } catch { body = null; }
      return { ok: response.ok, status: response.status, body };
    },
    validateAcknowledgement(body, event) {
      if (event.event_type === 'PAYABLES_PAYMENT_HANDOFF_REQUESTED') {
        if (!body || typeof body !== 'object' || !Number.isSafeInteger(Number(body.treasuryHandoffId)) || Number(body.treasuryHandoffId) <= 0
          || String(body.idempotencyKey || '') !== String(event.idempotency_key || '')) {
          const error = new Error('Treasury returned a successful response without a matching hand-off acknowledgement.');
          error.code = 'INVALID_TREASURY_HANDOFF_ACKNOWLEDGEMENT';
          throw error;
        }
        return { receiptId: Number(body.treasuryHandoffId), treasuryHandoffId: Number(body.treasuryHandoffId) };
      }
      return books.validateAcknowledgement(body, event);
    },
    isPermanentRejection(status, code, details) {
      return books.isPermanentRejection(status, code, details)
        || ['PAYMENT_HANDOFF_INVALID', 'PAYMENT_HANDOFF_SCOPE_MISMATCH', 'PAYMENT_HANDOFF_IDENTITY_CONFLICT'].includes(String(code || ''))
        || ([400, 403, 404, 409, 422].includes(Number(status)) && String(code || '').startsWith('PAYMENT_HANDOFF_'));
    },
  };
}
