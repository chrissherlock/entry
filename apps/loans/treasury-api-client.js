/**
 * Entry.Loan -> Entry.Treasury daily cleared balance HTTP client (#1033 AC-08.2).
 *
 * Uses only Treasury's published HTTP API with a signed v2 cross-module
 * security envelope and initiating-principal provenance. There is no
 * in-process Treasury service call and no request-body balance fallback.
 */

import {
  CROSS_MODULE_ENVELOPE_HEADER,
  signCrossModuleEnvelope,
  resolveTrustedTreasuryBaseUrl,
  buildProvenanceEnvelopeFromActor,
  UntrustedServiceUrlError,
} from '../../packages/shared-config/index.js';
import { getCurrentTraceContext } from '../../packages/shared-runtime/index.js';

export class LoanTreasuryFeedError extends Error {
  constructor(message, status = 502, code = 'TREASURY_FEED_UNAVAILABLE', details = null) {
    super(message);
    this.name = 'LoanTreasuryFeedError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function copyForwardedAuthHeaders(req) {
  const headers = {};
  const traceId = getCurrentTraceContext()?.traceId
    || (/^[a-f0-9]{32}$/i.test(String(req?.headers?.['x-trace-id'] || '').trim()) ? String(req.headers['x-trace-id']).trim().toLowerCase() : '');
  if (traceId) headers['X-Trace-Id'] = traceId;
  const cookie = req?.headers?.cookie;
  if (cookie) headers.Cookie = String(cookie);
  const authorization = req?.headers?.authorization;
  if (authorization) headers.Authorization = String(authorization);
  const identity = req?.headers?.['x-entry-identity'];
  if (identity) headers['X-Entry-Identity'] = String(identity);
  return headers;
}

export async function fetchTreasuryDailyBalances({
  req = null,
  accountId,
  fromDate,
  toDate,
  glAccountId = null,
  ledgerId = 1,
  entityId = '',
  facilityId = 0,
  moduleGuid = '',
  idempotencyKey = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 5000,
  env = process.env,
} = {}) {
  const resolvedAccountId = Number(accountId);
  if (!Number.isSafeInteger(resolvedAccountId) || resolvedAccountId <= 0) {
    throw new LoanTreasuryFeedError(
      'A positive Treasury account ID is required.',
      400,
      'TREASURY_ACCOUNT_REQUIRED'
    );
  }
  const start = String(fromDate || '').slice(0, 10);
  const end = String(toDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end) {
    throw new LoanTreasuryFeedError(
      'Valid periodStart and periodEnd dates are required for the Treasury feed.',
      400,
      'TREASURY_FEED_PERIOD_INVALID'
    );
  }
  const resolvedLedgerId = Number(ledgerId);
  if (!Number.isSafeInteger(resolvedLedgerId) || resolvedLedgerId <= 0) {
    throw new LoanTreasuryFeedError('A valid ledgerId is required.', 400, 'LEDGER_ID_REQUIRED');
  }

  let baseUrl;
  try {
    baseUrl = resolveTrustedTreasuryBaseUrl(req);
  } catch (err) {
    throw new LoanTreasuryFeedError(
      err instanceof UntrustedServiceUrlError
        ? 'No trusted Entry.Treasury endpoint is available for the daily cleared balance feed.'
        : err?.message || 'Unable to determine trusted Entry.Treasury base URL.',
      503,
      'TREASURY_ENDPOINT_UNAVAILABLE'
    );
  }

  const cleanGuid = String(moduleGuid || '').trim().toLowerCase();
  const cleanEntityId = String(entityId || '').trim();
  const tenantErpGuid = String(
    req?.identityContext?.tenantErpGuid || req?.system?.erpGuid || cleanEntityId || ''
  ).trim().toLowerCase();
  const idem = String(
    idempotencyKey ||
      `loans:treasury-cleared-balance:${resolvedAccountId}:${start}:${end}:${resolvedLedgerId}:${facilityId || 0}`
  ).trim();
  const provenance = buildProvenanceEnvelopeFromActor(req?.user || null, {
    sourceActionRef: `loans:interest_cycle:treasury_feed_read:facility:${Number(facilityId) || 0}`,
    sourceRecordRef: `loan_facility:${Number(facilityId) || 0}:treasury_account:${resolvedAccountId}`,
    fallbackSystemActorId: 'system:loans.internal',
    fallbackSystemLabel: 'Entry.Loan',
  });
  const envelope = signCrossModuleEnvelope({
    producerModule: 'entry.loans',
    producerGuid: cleanGuid,
    recipientModule: 'entry.treasury',
    capability: 'loans:offset_balance:read',
    idempotencyKey: idem,
    tenantErpGuid,
    ledgerId: resolvedLedgerId,
    transport: 'sync',
    provenance,
  });

  const params = new URLSearchParams({ fromDate: start, toDate: end });
  if (glAccountId) params.set('glAccountId', String(Number(glAccountId)));
  const endpoint = `${String(baseUrl).replace(/\/+$/, '')}/treasury/api/v1/accounts/${resolvedAccountId}/daily-balances?${params.toString()}`;
  const headers = {
    Accept: 'application/json',
    'X-Requested-With': 'fetch',
    'Idempotency-Key': idem,
    'X-Entry-Module-Key': 'entry.loans',
    [CROSS_MODULE_ENVELOPE_HEADER]: envelope,
    'X-Ledger-Id': String(resolvedLedgerId),
    ...(cleanEntityId ? { 'X-Entity-Id': cleanEntityId } : {}),
    ...(cleanGuid ? { 'X-Module-Guid': cleanGuid } : {}),
    ...copyForwardedAuthHeaders(req),
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(250, Number(timeoutMs) || 5000));
  let resp;
  try {
    resp = await fetchImpl(endpoint, { method: 'GET', headers, signal: controller.signal });
  } catch (err) {
    throw new LoanTreasuryFeedError(
      `Entry.Treasury daily cleared balance request failed: ${err?.message || 'network error'}`,
      503,
      'TREASURY_FEED_UNAVAILABLE'
    );
  } finally {
    clearTimeout(timer);
  }

  let body = null;
  try {
    body = await resp.json();
  } catch {
    body = null;
  }
  if (!resp.ok) {
    const upstreamCode = body?.code || body?.error?.code || 'TREASURY_FEED_REJECTED';
    const upstreamMessage = body?.error?.message || body?.error || `HTTP ${resp.status}`;
    const status = resp.status >= 400 && resp.status < 500 ? resp.status : 502;
    throw new LoanTreasuryFeedError(
      `Entry.Treasury rejected the daily cleared balance query: ${upstreamMessage}`,
      status,
      upstreamCode
    );
  }
  if (!body || !Array.isArray(body.daily)) {
    throw new LoanTreasuryFeedError(
      'Entry.Treasury returned an invalid daily cleared balance payload.',
      502,
      'TREASURY_FEED_INVALID_RESPONSE'
    );
  }
  if (glAccountId && body.glAccountId != null && Number(body.glAccountId) !== Number(glAccountId)) {
    throw new LoanTreasuryFeedError(
      'Entry.Treasury account ownership does not match the Loan facility offset account.',
      403,
      'TREASURY_ACCOUNT_OWNERSHIP_MISMATCH'
    );
  }
  return body;
}
