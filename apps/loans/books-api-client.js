/**
 * Entry.Loan read-only Books HTTP client (#1033 AC-08.3).
 *
 * Hydrates ledger metadata, chart accounts and journal entries through
 * published Entry.Books API endpoints. Token credentials and forwarded
 * session headers are supplied by the calling authenticated request.
 */

import {
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
} from '../../packages/shared-config/index.js';
import { getCurrentTraceContext } from '../../packages/shared-runtime/index.js';

export class LoanBooksApiError extends Error {
  constructor(message, status = 502, code = 'BOOKS_API_UNAVAILABLE', details = null) {
    super(message);
    this.name = 'LoanBooksApiError';
    this.status = status;
    this.code = code;
    if (details) this.details = details;
  }
}

function forwardedHeaders(req) {
  const headers = { Accept: 'application/json', 'X-Requested-With': 'fetch' };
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

async function getJsonJson(fetchImpl, url, headers, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(250, Number(timeoutMs) || 5000));
  try {
    const resp = await fetchImpl(url, { method: 'GET', headers, signal: controller.signal });
    let body = null;
    try {
      body = await resp.json();
    } catch {
      body = null;
    }
    if (!resp.ok) {
      const code = body?.code || body?.error?.code || 'BOOKS_API_REJECTED';
      const message = body?.error?.message || body?.error || `HTTP ${resp.status}`;
      throw new LoanBooksApiError(
        `Entry.Books rejected the Loan read request: ${message}`,
        resp.status >= 400 && resp.status < 500 ? resp.status : 502,
        code
      );
    }
    return body;
  } catch (err) {
    if (err instanceof LoanBooksApiError) throw err;
    throw new LoanBooksApiError(
      `Entry.Books read request failed: ${err?.message || 'network error'}`,
      503,
      'BOOKS_API_UNAVAILABLE'
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchLoanBooksData({
  req = null,
  ledgerId = 1,
  fetchImpl = globalThis.fetch,
  timeoutMs = 5000,
} = {}) {
  const resolvedLedgerId = Number(ledgerId);
  if (!Number.isSafeInteger(resolvedLedgerId) || resolvedLedgerId <= 0) {
    throw new LoanBooksApiError('A valid ledgerId is required for Books API hydration.', 400, 'LEDGER_ID_REQUIRED');
  }
  let baseUrl;
  try {
    baseUrl = resolveTrustedErpBooksBaseUrl(req);
  } catch (err) {
    throw new LoanBooksApiError(
      err instanceof UntrustedServiceUrlError
        ? 'No trusted Entry.Books endpoint is available for Loan API hydration.'
        : err?.message || 'Unable to determine trusted Entry.Books base URL.',
      503,
      'BOOKS_API_UNAVAILABLE'
    );
  }
  const cleanBase = String(baseUrl).replace(/\/+$/, '');
  const headers = forwardedHeaders(req);
  const query = `ledgerId=${resolvedLedgerId}`;
  const [ledgerPayload, accountPayload, journalPayload] = await Promise.all([
    getJsonJson(fetchImpl, `${cleanBase}/api/v1/ledgers?${query}`, headers, timeoutMs),
    getJsonJson(fetchImpl, `${cleanBase}/api/v1/accounts?${query}`, headers, timeoutMs),
    getJsonJson(fetchImpl, `${cleanBase}/api/v1/journal-entries?${query}`, headers, timeoutMs),
  ]);
  const ledgers = Array.isArray(ledgerPayload?.ledgers)
    ? ledgerPayload.ledgers
    : Array.isArray(ledgerPayload)
      ? ledgerPayload
      : [];
  const accounts = Array.isArray(accountPayload?.accounts) ? accountPayload.accounts : [];
  const journalEntries = Array.isArray(journalPayload?.journalEntries) ? journalPayload.journalEntries : [];
  if (!Array.isArray(accounts) || !Array.isArray(journalEntries)) {
    throw new LoanBooksApiError('Entry.Books returned malformed Loan hydration data.', 502, 'BOOKS_API_INVALID_RESPONSE');
  }
  return { ledgers, accounts, journalEntries };
}
