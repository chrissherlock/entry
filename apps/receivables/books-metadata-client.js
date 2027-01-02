import {
  CROSS_MODULE_ENVELOPE_HEADER,
  assertTrustedServiceUrl,
  signCrossModuleEnvelope,
  signModuleDispatchHeader,
} from '../../packages/shared-config/index.js';
import { ReceivablesError } from './service.js';

/**
 * Published Books metadata client for Receivables (#1031 AC-08.1).
 * Obtains ledger functional currency and effective-dated tax-code versions
 * through the authenticated Books module API rather than model injection.
 */
export async function fetchReceivablesBooksMetadata({
  booksBaseUrl,
  ledgerId,
  entityId,
  effectiveDate,
  taxCodes = [],
  moduleGuid,
  tenantErpGuid,
  authHeaders = {},
  fetchImpl = globalThis.fetch,
  idempotencyKey,
} = {}) {
  const cleanOrigin = assertTrustedServiceUrl(booksBaseUrl, { allowLoopback: true });
  const parsedPath = new URL(String(booksBaseUrl).trim()).pathname.replace(/\/+$/, '');
  const endpoint = `${cleanOrigin}${parsedPath}/api/v1/module-metadata/resolve`;
  const cleanGuid = String(moduleGuid || '').trim().toLowerCase();
  const cleanKey = String(idempotencyKey || `receivables-metadata:${ledgerId}:${effectiveDate}:${[...taxCodes].sort().join(',')}`).trim();
  const hmac = signModuleDispatchHeader({
    moduleKey: 'entry.books.ar',
    moduleGuid: cleanGuid,
    idempotencyKey: cleanKey,
  });
  const envelope = signCrossModuleEnvelope({
    producerModule: 'entry.books.ar',
    producerGuid: cleanGuid,
    recipientModule: 'entry.books',
    capability: 'books:metadata:read',
    idempotencyKey: cleanKey,
    tenantErpGuid: String(tenantErpGuid || 'default').trim().toLowerCase(),
    ledgerId: Number(ledgerId),
    transport: 'async',
  });
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'Idempotency-Key': cleanKey,
        'X-Entry-Module-Auth': hmac,
        [CROSS_MODULE_ENVELOPE_HEADER]: envelope,
        ...(cleanGuid ? { 'X-Module-Guid': cleanGuid } : {}),
      },
      body: JSON.stringify({
        ledgerId: Number(ledgerId),
        entityId: String(entityId || 'default'),
        effectiveDate: String(effectiveDate),
        taxCodes: [...new Set(taxCodes.map((code) => String(code || '').trim()).filter(Boolean))],
      }),
    });
  } catch (error) {
    throw new ReceivablesError(
      `Entry.Books metadata service is unavailable: ${error?.message || error}`,
      503,
      'BOOKS_METADATA_UNAVAILABLE'
    );
  }
  let body;
  try {
    body = await response.json();
  } catch {
    throw new ReceivablesError('Entry.Books returned malformed metadata JSON.', 503, 'BOOKS_METADATA_INVALID');
  }
  if (!response.ok) {
    if (response.status >= 400 && response.status < 500) {
      throw new ReceivablesError(
        String(body?.error || body?.error?.message || 'Entry.Books rejected the metadata request.'),
        response.status,
        String(body?.code || 'BOOKS_METADATA_REJECTED')
      );
    }
    throw new ReceivablesError(
      String(body?.error || body?.error?.message || `Entry.Books metadata HTTP ${response.status}`),
      503,
      'BOOKS_METADATA_UNAVAILABLE'
    );
  }
  if (!body || typeof body !== 'object' || !/^[A-Z]{3}$/.test(String(body.functionalCurrency || ''))) {
    throw new ReceivablesError('Entry.Books returned invalid functional-currency metadata.', 503, 'BOOKS_METADATA_INVALID');
  }
  if (!body.taxVersions || typeof body.taxVersions !== 'object' || Array.isArray(body.taxVersions)) {
    throw new ReceivablesError('Entry.Books returned invalid tax-code metadata.', 503, 'BOOKS_METADATA_INVALID');
  }
  for (const code of taxCodes) {
    const key = String(code || '').trim();
    if (!key) continue;
    const snapshot = body.taxVersions[key] ?? body.taxVersions[key.toUpperCase()];
    if (snapshot !== null && snapshot !== undefined) {
      if (typeof snapshot !== 'object'
        || !Number.isSafeInteger(Number(snapshot.taxCodeId))
        || !Number.isSafeInteger(Number(snapshot.versionId))
        || !Number.isSafeInteger(Number(snapshot.rateBps))) {
        throw new ReceivablesError('Entry.Books returned a malformed tax-code version snapshot.', 503, 'BOOKS_METADATA_INVALID');
      }
    }
  }
  return {
    ledgerId: Number(body.ledgerId || ledgerId),
    entityId: String(body.entityId || entityId || 'default'),
    effectiveDate: String(body.effectiveDate || effectiveDate),
    functionalCurrency: String(body.functionalCurrency),
    taxVersions: body.taxVersions,
  };
}
