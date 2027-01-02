/**
 * Entry.Loan -> Entry.Investments instrument detail client (#1124).
 */
import {
  CROSS_MODULE_ENVELOPE_HEADER,
  signCrossModuleEnvelope,
  buildProvenanceEnvelopeFromActor,
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
} from '../../packages/shared-config/index.js';
import { getCurrentTraceContext } from '../../packages/shared-runtime/index.js';

export class LoanInvestmentsApiError extends Error {
  constructor(message, status = 502, code = 'INVESTMENTS_API_UNAVAILABLE', details = null) {
    super(message);
    this.name = 'LoanInvestmentsApiError';
    this.status = status;
    this.code = code;
    if (details) this.details = details;
  }
}

function authHeaders(req) {
  const headers = {};
  if (req?.headers?.cookie) headers.Cookie = String(req.headers.cookie);
  if (req?.headers?.authorization) headers.Authorization = String(req.headers.authorization);
  if (req?.headers?.['x-entry-identity']) headers['X-Entry-Identity'] = String(req.headers['x-entry-identity']);
  const traceId = getCurrentTraceContext()?.traceId
    || (/^[a-f0-9]{32}$/i.test(String(req?.headers?.['x-trace-id'] || '').trim()) ? String(req.headers['x-trace-id']).trim().toLowerCase() : '');
  if (traceId) headers['X-Trace-Id'] = traceId;
  return headers;
}

export async function fetchInvestmentsInstrument({
  req = null,
  instrumentId,
  bookId = 'default',
  entityId = null,
  ledgerId = 1,
  moduleGuid = '',
  fetchImpl = globalThis.fetch,
  timeoutMs = 5000,
} = {}) {
  const id = Number(instrumentId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new LoanInvestmentsApiError('A positive Investments instrument ID is required.', 400, 'INVESTMENTS_INSTRUMENT_ID_REQUIRED');
  }
  let origin;
  try {
    origin = String(resolveTrustedErpBooksBaseUrl(req)).replace(/\/+$/, '');
  } catch (err) {
    throw new LoanInvestmentsApiError(
      err instanceof UntrustedServiceUrlError
        ? 'No trusted Investments endpoint is available.'
        : err?.message || 'Unable to determine trusted Investments base URL.',
      503,
      'INVESTMENTS_ENDPOINT_UNAVAILABLE'
    );
  }
  const cleanGuid = String(moduleGuid || '').trim().toLowerCase();
  const cleanBookId = String(bookId || 'default').trim() || 'default';
  const tenant = String(req?.identityContext?.tenantErpGuid || req?.system?.erpGuid || cleanBookId).trim().toLowerCase();
  const idem = `loans:hedge_instrument:read:${id}:${cleanBookId}:${Date.now()}`;
  const provenance = buildProvenanceEnvelopeFromActor(req?.user || null, {
    sourceActionRef: `loans:hedge_link:instrument_read:${id}`,
    sourceRecordRef: `investments_instrument:${id}`,
    fallbackSystemActorId: 'system:loans.internal',
    fallbackSystemLabel: 'Entry.Loan',
  });
  const envelope = signCrossModuleEnvelope({
    producerModule: 'entry.loans',
    producerGuid: cleanGuid,
    recipientModule: 'entry.investments',
    capability: 'loans:hedge_instrument:read',
    idempotencyKey: idem,
    tenantErpGuid: tenant,
    ledgerId: Number(ledgerId) || 1,
    transport: 'sync',
    provenance,
  });
  const params = new URLSearchParams({ bookId: cleanBookId, entityId: cleanBookId });
  const url = `${origin}/investments/api/v1/securities/${id}?${params.toString()}`;
  const headers = {
    Accept: 'application/json',
    'X-Requested-With': 'fetch',
    'Idempotency-Key': idem,
    'X-Entry-Module-Key': 'entry.loans',
    [CROSS_MODULE_ENVELOPE_HEADER]: envelope,
    'X-Ledger-Id': String(Number(ledgerId) || 1),
    'X-Entity-Id': cleanBookId,
    ...(cleanGuid ? { 'X-Module-Guid': cleanGuid } : {}),
    ...authHeaders(req),
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(250, Number(timeoutMs) || 5000));
  let resp;
  try {
    resp = await fetchImpl(url, { method: 'GET', headers, signal: controller.signal });
  } catch (err) {
    throw new LoanInvestmentsApiError(`Investments instrument request failed: ${err?.message || 'network error'}`, 503, 'INVESTMENTS_API_UNAVAILABLE');
  } finally {
    clearTimeout(timer);
  }
  let body = null;
  try { body = await resp.json(); } catch { body = null; }
  if (!resp.ok) {
    const code = body?.code || 'INVESTMENTS_API_REJECTED';
    const message = body?.error || `HTTP ${resp.status}`;
    throw new LoanInvestmentsApiError(`Investments rejected instrument read: ${message}`, resp.status >= 400 && resp.status < 500 ? resp.status : 502, code);
  }
  const instrument = body?.instrument;
  if (!instrument || Number(instrument.id) !== id) {
    throw new LoanInvestmentsApiError('Investments returned an invalid instrument response.', 502, 'INVESTMENTS_INSTRUMENT_INVALID');
  }
  return instrument;
}
