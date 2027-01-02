/**
 * API-Only Books -> Subledger Control-Balance HTTP Client (#1119).
 *
 * Enforces the ADR-0008 / ADR-0036 cross-module API boundary: Books queries
 * every control-account-owning subledger exclusively over its published HTTP
 * `GET /api/v1/reconciliation/control-balances` endpoint, with zero in-process
 * `app.erpApps.*` accessor calls or fallback.
 */

import { assertTrustedServiceUrl } from '../../../packages/shared-config/index.js';
import { getCurrentTraceContext } from '../../../packages/shared-runtime/index.js';
import { resolveCanonicalModuleId } from '../shared/module-registry.js';

export const SUBLEDGER_CONTROL_BALANCE_TARGETS = Object.freeze({
  'entry.lease': Object.freeze({ mountPath: '/leasing', moduleType: 'leases', envVar: 'ENTRY_LEASING_BASE_URL' }),
  'entry.books.ar': Object.freeze({ mountPath: '/receivables', moduleType: 'receivables', envVar: 'ENTRY_RECEIVABLES_BASE_URL' }),
  'entry.loan': Object.freeze({ mountPath: '/loans', moduleType: 'loans', envVar: 'ENTRY_LOANS_BASE_URL' }),
  'entry.treasury': Object.freeze({ mountPath: '/treasury', moduleType: 'treasury', envVar: 'ENTRY_TREASURY_BASE_URL' }),
  'entry.investments': Object.freeze({ mountPath: '/investments', moduleType: 'investments', envVar: 'ENTRY_INVESTMENTS_BASE_URL' }),
  'entry.assets': Object.freeze({ mountPath: '/assets', moduleType: 'assets', envVar: 'ENTRY_ASSETS_BASE_URL' }),
  'entry.books.ap': Object.freeze({ mountPath: '/payables', moduleType: 'payables', envVar: 'ENTRY_PAYABLES_BASE_URL' }),
  'entry.pay': Object.freeze({ mountPath: '/payroll', moduleType: 'payroll', envVar: 'ENTRY_PAYROLL_BASE_URL' }),
  'entry.projects': Object.freeze({ mountPath: '/projects', moduleType: 'projects', envVar: 'ENTRY_PROJECTS_BASE_URL' }),
  'entry.stock': Object.freeze({ mountPath: '/stock', moduleType: 'stock', envVar: 'ENTRY_STOCK_BASE_URL' }),
});

export const EXPLICITLY_EXCLUDED_TIEOUT_MODULES = Object.freeze({
  'entry.tax': 'Entry.Tax does not own a reconcilable subledger control-account balance endpoint.',
});

const BOOK_SCOPED_CONTROL_BALANCE_MODULES = new Set(['entry.investments', 'entry.books.ap', 'entry.assets', 'entry.projects']);

export class SubledgerBalanceFetchError extends Error {
  constructor(message, code = 'SUBLEDGER_UNAVAILABLE', status = 502, details = null) {
    super(message);
    this.name = 'SubledgerBalanceFetchError';
    this.code = code;
    this.status = status;
    if (details) this.details = details;
  }
}

export function resolveTrustedServerModuleGuid(req, moduleType) {
  const modules = req?.ctx?.system?.modules || req?.system?.modules || [];
  if (!Array.isArray(modules)) return null;
  const targetType = String(moduleType || '').trim().toLowerCase();
  const match = modules.find((m) => String(m?.moduleType || '').trim().toLowerCase() === targetType);
  const guid = String(match?.moduleGuid || '').trim();
  return guid ? guid.toLowerCase() : null;
}

export function resolveSubledgerControlBalanceUrl({
  moduleKey,
  req = null,
  asOfDate,
  ledgerId = 1,
  moduleGuid = null,
  controlAccountCode = null,
  bookId = null,
  env = process.env,
} = {}) {
  const canonicalKey = resolveCanonicalModuleId(moduleKey, { allowExternal: false });
  const target = canonicalKey ? SUBLEDGER_CONTROL_BALANCE_TARGETS[canonicalKey] : null;
  if (!target) return null;

  const cleanDate = String(asOfDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const params = new URLSearchParams({
    asOf: cleanDate,
    ledgerId: String(Number(ledgerId) || 1),
  });
  const effectiveGuid = moduleGuid ? String(moduleGuid).trim() : null;
  if (effectiveGuid) params.set('moduleGuid', effectiveGuid);
  const effectiveCode = controlAccountCode ? String(controlAccountCode).trim() : null;
  if (effectiveCode) params.set('controlAccountCode', effectiveCode);
  const effectiveBookId = bookId ? String(bookId).trim() : null;
  if (BOOK_SCOPED_CONTROL_BALANCE_MODULES.has(canonicalKey) && effectiveBookId) params.set('bookId', effectiveBookId);

  const remoteUrl = String(env?.[target.envVar] || '').trim();
  if (remoteUrl) {
    const cleanBase = assertTrustedServiceUrl(remoteUrl, { allowLoopback: true });
    return `${cleanBase}/api/v1/reconciliation/control-balances?${params.toString()}`;
  }

  const selfBase = String(env?.ENTRY_INTERNAL_SELF_BASE_URL || '').trim();
  if (selfBase) {
    const cleanSelf = assertTrustedServiceUrl(selfBase, { allowLoopback: true });
    return `${cleanSelf}${target.mountPath}/api/v1/reconciliation/control-balances?${params.toString()}`;
  }

  const localPort = Number(req?.socket?.localPort || 0);
  if (Number.isSafeInteger(localPort) && localPort > 0) {
    return `http://127.0.0.1:${localPort}${target.mountPath}/api/v1/reconciliation/control-balances?${params.toString()}`;
  }

  return null;
}

export async function fetchSubledgerControlBalances({
  req = null,
  moduleKey,
  asOfDate,
  ledgerId = 1,
  moduleGuid = null,
  controlAccountCode = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 5000,
  env = process.env,
} = {}) {
  const canonicalKey = resolveCanonicalModuleId(moduleKey, { allowExternal: false });
  if (canonicalKey && EXPLICITLY_EXCLUDED_TIEOUT_MODULES[canonicalKey]) {
    return {
      unsupported: true,
      moduleKey: canonicalKey,
      reason: EXPLICITLY_EXCLUDED_TIEOUT_MODULES[canonicalKey],
      balances: [],
    };
  }

  const target = canonicalKey ? SUBLEDGER_CONTROL_BALANCE_TARGETS[canonicalKey] : null;
  if (!target) {
    return {
      unsupported: true,
      moduleKey: canonicalKey || String(moduleKey || ''),
      reason: `Module "${String(moduleKey || '')}" has no registered Books control-balance HTTP bridge.`,
      balances: [],
    };
  }

  const resolvedGuid = moduleGuid
    ? String(moduleGuid).trim().toLowerCase()
    : resolveTrustedServerModuleGuid(req, target.moduleType);
  const effectiveBookId = BOOK_SCOPED_CONTROL_BALANCE_MODULES.has(canonicalKey)
    ? String(
        req?.headers?.['x-entity-id']
        || req?.headers?.['x-book-id']
        || req?.system?.slug
        || req?.ctx?.system?.slug
        || 'default'
      ).trim()
    : null;

  const url = resolveSubledgerControlBalanceUrl({
    moduleKey: canonicalKey,
    req,
    asOfDate,
    ledgerId,
    moduleGuid: resolvedGuid,
    controlAccountCode,
    bookId: effectiveBookId,
    env,
  });

  if (!url) {
    throw new SubledgerBalanceFetchError(
      `No trusted HTTP control-balance endpoint is configured or listening for ${canonicalKey}.`,
      'SUBLEDGER_ENDPOINT_UNAVAILABLE',
      503,
      { moduleKey: canonicalKey }
    );
  }

  if (typeof fetchImpl !== 'function') {
    throw new SubledgerBalanceFetchError(
      `HTTP fetch implementation is unavailable for ${canonicalKey} control-balance reconciliation.`,
      'SUBLEDGER_FETCH_UNAVAILABLE',
      503,
      { moduleKey: canonicalKey }
    );
  }

  const explicitEntityId = req?.headers?.['x-entity-id']
    ? String(req.headers['x-entity-id']).trim()
    : effectiveBookId;
  const headers = {
    Accept: 'application/json',
    'X-Ledger-Id': String(Number(ledgerId) || 1),
    ...(explicitEntityId ? { 'X-Entity-Id': explicitEntityId } : {}),
    ...(resolvedGuid ? { 'X-Module-Guid': resolvedGuid } : {}),
    ...(req?.requestId ? { 'X-Request-Id': String(req.requestId) } : {}),
    ...(getCurrentTraceContext()?.traceId
      ? { 'X-Trace-Id': getCurrentTraceContext().traceId }
      : (req?.headers?.['x-trace-id'] ? { 'X-Trace-Id': String(req.headers['x-trace-id']) } : {})),
    ...(req?.headers?.['x-system-slug'] ? { 'X-System-Slug': String(req.headers['x-system-slug']) } : {}),
    ...(req?.headers?.authorization ? { Authorization: req.headers.authorization } : {}),
    ...(req?.headers?.cookie ? { Cookie: req.headers.cookie } : {}),
  };

  let resp;
  try {
    resp = await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined,
    });
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    throw new SubledgerBalanceFetchError(
      isTimeout
        ? `${canonicalKey} control-balance request timed out after ${timeoutMs}ms.`
        : `${canonicalKey} control-balance request failed: ${String(err?.message || err)}`,
      isTimeout ? 'SUBLEDGER_TIMEOUT' : 'SUBLEDGER_UNAVAILABLE',
      504,
      { moduleKey: canonicalKey }
    );
  }

  if (!resp?.ok) {
    throw new SubledgerBalanceFetchError(
      `${canonicalKey} control-balance endpoint returned HTTP ${resp?.status || 502}.`,
      'SUBLEDGER_HTTP_ERROR',
      Number(resp?.status) || 502,
      { moduleKey: canonicalKey, httpStatus: Number(resp?.status) || 502 }
    );
  }

  let body;
  try {
    body = await resp.json();
  } catch {
    throw new SubledgerBalanceFetchError(
      `${canonicalKey} control-balance endpoint returned invalid JSON.`,
      'SUBLEDGER_INVALID_RESPONSE',
      502,
      { moduleKey: canonicalKey }
    );
  }

  return {
    ...(body && typeof body === 'object' ? body : {}),
    _transport: 'http',
    _endpointUrl: url,
  };
}
