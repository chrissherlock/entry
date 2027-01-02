/**
 * Trusted Internal Service URL Validation (`packages/shared-config/trusted-url.js`).
 *
 * Prevents SSRF and credential exfiltration (Issues #72, #73) by rejecting
 * client-supplied arbitrary URLs and deriving authoritative Entry.Books /
 * satellite base URLs strictly from server configuration or the local socket.
 */

import crypto from 'node:crypto';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const PROCESS_DISPATCH_SECRET = crypto.randomBytes(32).toString('hex');
const DETERMINISTIC_IDENTITY_FALLBACK = crypto.createHash('sha256').update('entry-erp-local-identity-secret').digest('hex');
const MIN_PRODUCTION_SECRET_LENGTH = 32;

function isUnsafeProductionSecret(value) {
  const secret = String(value || '').trim();
  if (!secret) return 'missing';
  if (secret.length < MIN_PRODUCTION_SECRET_LENGTH) return 'too-short';
  if (
    secret === DETERMINISTIC_IDENTITY_FALLBACK ||
    secret === 'entry-erp-local-identity-secret'
  ) return 'source-known-fallback';
  return null;
}

function isNodeTestRunner() {
  return Boolean(
    process.env.NODE_TEST_CONTEXT ||
      (Array.isArray(process.execArgv) && process.execArgv.includes('--test'))
  );
}

function getDispatchSecret(
  overrideSecret = null,
  { nodeEnv = process.env.NODE_ENV, allowTestFallback = isNodeTestRunner() } = {}
) {
  const explicit = String(overrideSecret || process.env.ENTRY_INTERNAL_DISPATCH_SECRET || '').trim();
  const isProd = String(nodeEnv || '').trim().toLowerCase() === 'production';
  if (explicit) {
    const identitySecret = String(process.env.ENTRY_IDENTITY_SECRET || '').trim();
    if (isProd && identitySecret && explicit === identitySecret) {
      throw new Error(
        'ENTRY_INTERNAL_DISPATCH_SECRET must be distinct from ENTRY_IDENTITY_SECRET in production (ADR-0028).'
      );
    }
    if (isProd && isUnsafeProductionSecret(explicit)) {
      throw new Error(
        'ENTRY_INTERNAL_DISPATCH_SECRET must use distinct high-entropy provisioned material in production (ADR-0028).'
      );
    }
    return explicit;
  }
  if (isProd && !allowTestFallback) {
    throw new Error(
      'ENTRY_INTERNAL_DISPATCH_SECRET is required in production; fallback to identity or ephemeral secret is forbidden (ADR-0028).'
    );
  }
  // Isolated per-process dispatch secret — never falls back to ENTRY_IDENTITY_SECRET.
  return PROCESS_DISPATCH_SECRET;
}

export function assertCrossModuleKeyDomainSeparation({
  identitySecret = process.env.ENTRY_IDENTITY_SECRET,
  dispatchSecret = process.env.ENTRY_INTERNAL_DISPATCH_SECRET,
  nodeEnv = process.env.NODE_ENV,
} = {}) {
  const idSec = String(identitySecret || '').trim();
  const dispSec = String(dispatchSecret || '').trim();
  const isProd = String(nodeEnv || '').trim().toLowerCase() === 'production';
  if (isProd && !idSec) {
    throw new Error('ENTRY_IDENTITY_SECRET is required in production (ADR-0028).');
  }
  if (isProd && !dispSec) {
    throw new Error('ENTRY_INTERNAL_DISPATCH_SECRET is required in production (ADR-0028).');
  }
  if (isProd && idSec && isUnsafeProductionSecret(idSec)) {
    throw new Error('ENTRY_IDENTITY_SECRET must use high-entropy provisioned material in production; weak or source-known fallback is forbidden (ADR-0028).');
  }
  if (isProd && dispSec && isUnsafeProductionSecret(dispSec)) {
    throw new Error('ENTRY_INTERNAL_DISPATCH_SECRET must use high-entropy provisioned material in production; weak or source-known fallback is forbidden (ADR-0028).');
  }
  if (idSec && dispSec && idSec === dispSec) {
    throw new Error(
      'ENTRY_INTERNAL_DISPATCH_SECRET and ENTRY_IDENTITY_SECRET must use distinct key material (ADR-0028).'
    );
  }
  return { separated: true, mode: isProd ? 'production' : 'non-production' };
}

export function assertProductionSecretProvisioning({
  nodeEnv = process.env.NODE_ENV,
  identitySecret = process.env.ENTRY_IDENTITY_SECRET,
  dispatchSecret = process.env.ENTRY_INTERNAL_DISPATCH_SECRET,
} = {}) {
  const isProd = String(nodeEnv || '').trim().toLowerCase() === 'production';
  const separation = assertCrossModuleKeyDomainSeparation({ identitySecret, dispatchSecret, nodeEnv });
  if (!isProd) return { ok: true, mode: 'non-production', separated: false };
  return { ok: true, mode: 'production', separated: separation.separated };
}

export const CROSS_MODULE_ENVELOPE_HEADER = 'x-entry-security-envelope';

function b64UrlEncode(value) {
  return Buffer.from(value)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function b64UrlDecode(str) {
  const padded = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
}

/**
 * Signs a unified v2 cross-module security envelope (ADR-0031, #1104) binding
 * acting producer, recipient module, delegated capability, tenant/ledger scope,
 * idempotency key, transport, timestamp/expiry, nonce, and initiating-principal provenance.
 */
export function signCrossModuleEnvelope({
  producerModule = '',
  producerGuid = '',
  recipientModule = '',
  capability = '',
  idempotencyKey = '',
  tenantErpGuid = '',
  ledgerId = null,
  transport = 'sync',
  provenance = null,
  issuedAt = null,
  ttlSeconds = 300,
  nonce = null,
  secret = null,
  nodeEnv = process.env.NODE_ENV,
} = {}) {
  const prod = String(producerModule || '').trim().toLowerCase();
  const recip = String(recipientModule || '').trim().toLowerCase();
  const cap = String(capability || '').trim();
  const idem = String(idempotencyKey || '').trim();
  if (!prod || !recip || !cap || !idem) {
    throw new TypeError('producerModule, recipientModule, capability, and idempotencyKey are required to sign a v2 cross-module envelope.');
  }
  const normalizedProv = provenance ? normalizeProvenanceEnvelope(provenance) : null;
  if (provenance && !normalizedProv) {
    throw new TypeError('Invalid initiating-principal provenance envelope supplied to signCrossModuleEnvelope.');
  }
  const iatMs = issuedAt ? Date.parse(String(issuedAt)) : Date.now();
  if (!Number.isFinite(iatMs)) {
    throw new TypeError('Invalid issuedAt timestamp.');
  }
  const ttlMs = Math.max(30, Number(ttlSeconds || 300)) * 1000;
  const payload = {
    v: 2,
    nonce: String(nonce || crypto.randomUUID()),
    producerModule: prod,
    producerGuid: String(producerGuid || '').trim(),
    recipientModule: recip,
    capability: cap,
    idempotencyKey: idem,
    tenantErpGuid: String(tenantErpGuid || '').trim().toLowerCase(),
    ledgerId: ledgerId == null || ledgerId === '' ? null : Number(ledgerId),
    transport: transport === 'async' ? 'async' : 'sync',
    issuedAt: new Date(iatMs).toISOString(),
    expiresAt: new Date(iatMs + ttlMs).toISOString(),
    ...(normalizedProv ? { provenance: normalizedProv } : {}),
  };
  const encoded = b64UrlEncode(JSON.stringify(payload));
  const sig = b64UrlEncode(
    crypto.createHmac('sha256', getDispatchSecret(secret, { nodeEnv })).update(`v2.${encoded}`).digest()
  );
  return `v2.${encoded}.${sig}`;
}

export function verifyCrossModuleEnvelope(
  envelopeValue,
  {
    expectedRecipientModule = '',
    expectedCapability = '',
    expectedProducerModule = '',
    expectedTenantErpGuid = '',
    expectedLedgerId = null,
    expectedIdempotencyKey = '',
    maxClockSkewSeconds = 60,
    isRevoked = null,
    nowMs = Date.now(),
    secret = null,
    nodeEnv = process.env.NODE_ENV,
  } = {}
) {
  const raw = String(envelopeValue || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== 'v2') {
    return { valid: false, code: 'INVALID_ENVELOPE_FORMAT', reason: 'Envelope must use v2.<payload>.<sig> format.' };
  }
  const [, encoded, sig] = parts;
  if (!/^[A-Za-z0-9_-]+$/.test(encoded) || !/^[A-Za-z0-9_-]+$/.test(sig)) {
    return { valid: false, code: 'INVALID_ENVELOPE_ENCODING', reason: 'Envelope contains invalid base64url characters.' };
  }
  let expectedSig;
  try {
    expectedSig = b64UrlEncode(
      crypto.createHmac('sha256', getDispatchSecret(secret, { nodeEnv })).update(`v2.${encoded}`).digest()
    );
  } catch (err) {
    return { valid: false, code: 'ENVELOPE_SECRET_UNAVAILABLE', reason: err.message };
  }
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, code: 'INVALID_ENVELOPE_SIGNATURE', reason: 'Envelope HMAC signature verification failed.' };
  }
  let payload;
  try {
    payload = JSON.parse(b64UrlDecode(encoded));
  } catch {
    return { valid: false, code: 'INVALID_ENVELOPE_PAYLOAD', reason: 'Envelope payload is not valid JSON.' };
  }
  if (!payload || typeof payload !== 'object' || payload.v !== 2) {
    return { valid: false, code: 'UNSUPPORTED_ENVELOPE_VERSION', reason: 'Envelope version must be 2.' };
  }
  const iatMs = Date.parse(String(payload.issuedAt || ''));
  const expMs = Date.parse(String(payload.expiresAt || ''));
  const skewMs = Math.max(0, Number(maxClockSkewSeconds || 60)) * 1000;
  if (!Number.isFinite(iatMs) || !Number.isFinite(expMs) || expMs <= iatMs) {
    return { valid: false, code: 'INVALID_ENVELOPE_TIMESTAMPS', reason: 'Envelope timestamps are missing or malformed.' };
  }
  if (iatMs > nowMs + skewMs) {
    return { valid: false, code: 'ENVELOPE_NOT_YET_VALID', reason: 'Envelope issuedAt exceeds allowed clock skew.' };
  }
  if (expMs <= nowMs) {
    return { valid: false, code: 'ENVELOPE_EXPIRED', reason: 'Cross-module security envelope has expired.' };
  }
  if (payload.nonce && typeof isRevoked === 'function' && isRevoked(payload.nonce)) {
    return { valid: false, code: 'ENVELOPE_REVOKED', reason: 'Cross-module security envelope nonce has been revoked.' };
  }
  if (expectedRecipientModule && payload.recipientModule !== String(expectedRecipientModule).trim().toLowerCase()) {
    return { valid: false, code: 'ENVELOPE_AUDIENCE_MISMATCH', reason: 'Envelope recipientModule does not match this receiver.' };
  }
  if (expectedCapability && payload.capability !== String(expectedCapability).trim()) {
    return { valid: false, code: 'ENVELOPE_CAPABILITY_MISMATCH', reason: 'Envelope capability does not match the requested operation.' };
  }
  if (expectedProducerModule && payload.producerModule !== String(expectedProducerModule).trim().toLowerCase()) {
    return { valid: false, code: 'ENVELOPE_PRODUCER_MISMATCH', reason: 'Envelope producerModule does not match the declared sender.' };
  }
  if (expectedTenantErpGuid && payload.tenantErpGuid !== String(expectedTenantErpGuid).trim().toLowerCase()) {
    return { valid: false, code: 'ENVELOPE_TENANT_MISMATCH', reason: 'Envelope tenantErpGuid does not match the active tenant.' };
  }
  if (expectedLedgerId != null && expectedLedgerId !== '' && Number(payload.ledgerId) !== Number(expectedLedgerId)) {
    return { valid: false, code: 'ENVELOPE_LEDGER_MISMATCH', reason: 'Envelope ledgerId does not match the target ledger.' };
  }
  if (expectedIdempotencyKey && payload.idempotencyKey !== String(expectedIdempotencyKey).trim()) {
    return { valid: false, code: 'ENVELOPE_IDEMPOTENCY_MISMATCH', reason: 'Envelope idempotencyKey does not match the request.' };
  }
  if (payload.provenance && !normalizeProvenanceEnvelope(payload.provenance)) {
    return { valid: false, code: 'INVALID_ENVELOPE_PROVENANCE', reason: 'Envelope initiating-principal provenance is malformed.' };
  }
  return { valid: true, envelope: Object.freeze(payload) };
}

/**
 * Signs an internal HMAC-SHA256 producer authentication header (`X-Entry-Module-Auth`)
 * proving that a `POST /api/v1/ledger-events` call originated from an authorized
 * first-party satellite outbox dispatcher rather than an arbitrary human/API caller (#76).
 */
export function signModuleDispatchHeader({
  moduleKey = '',
  moduleGuid = '',
  idempotencyKey = '',
  secret = null,
} = {}) {
  const key = String(moduleKey || '').trim().toLowerCase();
  const guid = String(moduleGuid || '').trim();
  const idem = String(idempotencyKey || '').trim();
  const mac = crypto
    .createHmac('sha256', getDispatchSecret(secret))
    .update(`v1|${key}|${guid}|${idem}`)
    .digest('hex');
  return `v1.${mac}`;
}

export function verifyModuleDispatchHeader(
  headerValue,
  { moduleKey = '', moduleGuid = '', idempotencyKey = '', secret = null } = {}
) {
  const raw = String(headerValue || '').trim();
  if (!raw.startsWith('v1.')) return false;
  const expected = signModuleDispatchHeader({ moduleKey, moduleGuid, idempotencyKey, secret });
  const a = Buffer.from(raw, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export const SUPPORTED_PROVENANCE_ACTOR_TYPES = Object.freeze([
  'human',
  'integration',
  'service_account',
  'catalog_admin',
  'platform_service',
  'system',
]);

/**
 * Normalizes and validates an immutable initiating-principal provenance envelope (#1102).
 * Returns null if required fields (initiatingActorId, initiatingActorType, initiatedAt,
 * sourceActionRef) are missing or invalid.
 */
export function normalizeProvenanceEnvelope(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const contractVersion = Number(input.contractVersion ?? 1);
  if (contractVersion !== 1) return null;
  const initiatingActorId = String(input.initiatingActorId || '').trim();
  const initiatingActorType = String(input.initiatingActorType || '').trim().toLowerCase();
  const initiatingActorLabel = String(input.initiatingActorLabel || initiatingActorId).trim();
  const initiatedAt = String(input.initiatedAt || '').trim();
  const sourceActionRef = String(input.sourceActionRef || '').trim();
  if (
    !initiatingActorId ||
    !SUPPORTED_PROVENANCE_ACTOR_TYPES.includes(initiatingActorType) ||
    !initiatedAt ||
    !Number.isFinite(Date.parse(initiatedAt)) ||
    !sourceActionRef
  ) {
    return null;
  }
  return Object.freeze({
    contractVersion: 1,
    initiatingActorId,
    initiatingActorType,
    initiatingActorLabel,
    initiatedAt: new Date(Date.parse(initiatedAt)).toISOString(),
    sourceActionRef,
    sourceRecordRef: String(input.sourceRecordRef || '').trim(),
    sourceAuditRef: String(input.sourceAuditRef || '').trim(),
    sourceEventRef: String(input.sourceEventRef || '').trim(),
    reason: String(input.reason || '').trim(),
    parentEventRef: String(input.parentEventRef || '').trim(),
  });
}

/**
 * Derives an immutable initiating-principal provenance envelope strictly from a
 * server-side authenticated actor (or an explicit system principal when no human
 * initiated the action). Never trusts caller-supplied body fields.
 */
export function buildProvenanceEnvelopeFromActor(
  actor = null,
  {
    sourceActionRef = '',
    sourceRecordRef = '',
    sourceAuditRef = '',
    sourceEventRef = '',
    initiatedAt = null,
    reason = '',
    parentEventRef = '',
    fallbackSystemActorId = 'system:entry.internal',
    fallbackSystemLabel = 'Entry System',
  } = {}
) {
  const actionRef = String(sourceActionRef || '').trim();
  if (!actionRef) {
    throw new Error('sourceActionRef is required to build a provenance envelope.');
  }
  let actorId = '';
  let actorType = 'system';
  let actorLabel = '';

  if (actor && typeof actor === 'object') {
    const rawType = String(actor.type || actor.actorType || actor.kind || '').trim().toLowerCase();
    const rawRole = String(actor.role || '').trim().toLowerCase();
    if (SUPPORTED_PROVENANCE_ACTOR_TYPES.includes(rawType)) {
      actorType = rawType;
    } else if (rawRole === 'catalog_admin') {
      actorType = 'catalog_admin';
    } else if (actor.isSystem === true || rawType === 'system') {
      actorType = 'system';
    } else if (actor.id !== undefined && actor.id !== null && String(actor.id).trim() !== '') {
      actorType = 'human';
    }
    const candidateId = actor.id ?? actor.userId ?? actor.actorId ?? actor.username ?? '';
    actorId = String(candidateId).trim();
    actorLabel = String(
      actor.label || actor.actorLabel || actor.displayName || actor.username || actorId
    ).trim();
  }

  if (!actorId) {
    actorId = String(fallbackSystemActorId || 'system:entry.internal').trim();
    actorType = 'system';
    actorLabel = String(fallbackSystemLabel || actorId).trim();
  }

  const ts = initiatedAt && Number.isFinite(Date.parse(String(initiatedAt)))
    ? new Date(Date.parse(String(initiatedAt))).toISOString()
    : new Date().toISOString();

  return normalizeProvenanceEnvelope({
    contractVersion: 1,
    initiatingActorId: actorId,
    initiatingActorType: actorType,
    initiatingActorLabel: actorLabel || actorId,
    initiatedAt: ts,
    sourceActionRef: actionRef,
    sourceRecordRef,
    sourceAuditRef,
    sourceEventRef,
    reason,
    parentEventRef,
  });
}

export function serializeProvenanceEnvelope(actor = null, options = {}) {
  return JSON.stringify(buildProvenanceEnvelopeFromActor(actor, options));
}

export function computeProvenanceDigest(provenance) {
  const norm = normalizeProvenanceEnvelope(provenance);
  if (!norm) return null;
  const canonical = JSON.stringify([
    norm.contractVersion,
    norm.initiatingActorId,
    norm.initiatingActorType,
    norm.initiatingActorLabel,
    norm.initiatedAt,
    norm.sourceActionRef,
    norm.sourceRecordRef,
    norm.sourceAuditRef,
    norm.sourceEventRef,
    norm.reason,
    norm.parentEventRef,
  ]);
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/**
 * Signs an HMAC-SHA256 provenance header (`X-Entry-Provenance-Auth`, `v2.<hex>`)
 * cryptographically binding the module key, module GUID, idempotency key, and
 * immutable initiating-principal provenance digest (#1102).
 */
export function signModuleProvenanceHeader({
  moduleKey = '',
  moduleGuid = '',
  idempotencyKey = '',
  provenance = null,
  secret = null,
} = {}) {
  const digest = computeProvenanceDigest(provenance);
  if (!digest) {
    throw new Error('Valid initiating-principal provenance envelope is required to sign X-Entry-Provenance-Auth.');
  }
  const key = String(moduleKey || '').trim().toLowerCase();
  const guid = String(moduleGuid || '').trim();
  const idem = String(idempotencyKey || '').trim();
  const mac = crypto
    .createHmac('sha256', getDispatchSecret(secret))
    .update(`v2|${key}|${guid}|${idem}|${digest}`)
    .digest('hex');
  return `v2.${mac}`;
}

export function verifyModuleProvenanceHeader(
  headerValue,
  { moduleKey = '', moduleGuid = '', idempotencyKey = '', provenance = null, secret = null } = {}
) {
  const raw = String(headerValue || '').trim();
  if (!raw.startsWith('v2.')) return false;
  const digest = computeProvenanceDigest(provenance);
  if (!digest) return false;
  const expected = signModuleProvenanceHeader({ moduleKey, moduleGuid, idempotencyKey, provenance, secret });
  const a = Buffer.from(raw, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function parseEnvOrigins() {
  const raw = String(process.env.ENTRY_TRUSTED_SERVICE_ORIGINS || '').trim();
  const origins = new Set();
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      const u = new URL(trimmed);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        origins.add(u.origin);
      }
    } catch {
      // ignore malformed env entries
    }
  }
  return origins;
}

export class UntrustedServiceUrlError extends Error {
  constructor(message = 'Untrusted or disallowed service URL.') {
    super(message);
    this.name = 'UntrustedServiceUrlError';
    this.status = 400;
    this.code = 'UNTRUSTED_SERVICE_URL';
  }
}

/**
 * Validates that `rawUrl` is an HTTP(S) URL without embedded credentials and
 * belongs either to an explicit origin allowlist or (when permitted) loopback.
 */
export function assertTrustedServiceUrl(rawUrl, { allowedOrigins = [], allowLoopback = false } = {}) {
  const input = String(rawUrl || '').trim();
  if (!input) {
    throw new UntrustedServiceUrlError('Service URL is required.');
  }
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new UntrustedServiceUrlError('Malformed service URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UntrustedServiceUrlError(`Unsupported URL scheme "${parsed.protocol}".`);
  }
  if (parsed.username || parsed.password) {
    throw new UntrustedServiceUrlError('Embedded URL credentials are not allowed.');
  }

  const normalizedAllowed = new Set(parseEnvOrigins());
  for (const o of allowedOrigins) {
    if (!o) continue;
    try {
      normalizedAllowed.add(new URL(String(o)).origin);
    } catch {
      // ignore invalid
    }
  }

  if (normalizedAllowed.has(parsed.origin)) {
    return parsed.origin;
  }
  if (allowLoopback && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return parsed.origin;
  }

  throw new UntrustedServiceUrlError(
    `Service URL origin "${parsed.origin}" is not in the trusted server allowlist.`
  );
}

/**
 * Resolves the authoritative Entry.Books base URL for satellite outbox dispatch
 * without trusting client-supplied `req.body.erpBooksBaseUrl` or `Host` headers.
 *
 * - Derives the local self-origin from `req.socket?.localPort` (immune to Host spoofing).
 * - Accepts server-side `serverErpBooksBaseUrl` or `process.env.ENTRY_BOOKS_BASE_URL`
 *   when validated against the trusted allowlist / loopback.
 * - If a client supplies `req.body?.erpBooksBaseUrl`, it MUST match an already-trusted
 *   origin (the local self-origin or configured server target); any other value is
 *   rejected with HTTP 400 `UNTRUSTED_SERVICE_URL`.
 */
export function resolveTrustedErpBooksBaseUrl(req, { serverErpBooksBaseUrl = null } = {}) {
  return resolveTrustedModuleBaseUrl(req, {
    serverBaseUrl: serverErpBooksBaseUrl,
    envVar: 'ENTRY_BOOKS_BASE_URL',
    clientBodyField: 'erpBooksBaseUrl',
    label: 'Entry.Books',
  });
}

/**
 * Resolves the authoritative Entry.Treasury base URL for signed Payables hand-off
 * dispatch without trusting client-supplied URLs or the Host header (#1111).
 */
export function resolveTrustedTreasuryBaseUrl(req, { serverTreasuryBaseUrl = null } = {}) {
  return resolveTrustedModuleBaseUrl(req, {
    serverBaseUrl: serverTreasuryBaseUrl,
    envVar: 'ENTRY_TREASURY_BASE_URL',
    clientBodyField: 'treasuryBaseUrl',
    label: 'Entry.Treasury',
  });
}

function resolveTrustedModuleBaseUrl(req, {
  serverBaseUrl = null,
  envVar = '',
  clientBodyField = '',
  label = 'service',
} = {}) {
  const localPort = req?.socket?.localPort || req?.connection?.localPort || null;
  const selfOrigin = localPort ? `http://127.0.0.1:${localPort}` : null;

  const envBase = envVar ? String(process.env[envVar] || '').trim() : '';
  const configured = serverBaseUrl || envBase || null;

  const allowedOrigins = [];
  if (selfOrigin) {
    allowedOrigins.push(selfOrigin);
    allowedOrigins.push(`http://localhost:${localPort}`);
  }
  if (configured) {
    const validatedConfigured = assertTrustedServiceUrl(configured, { allowLoopback: true });
    allowedOrigins.push(validatedConfigured);
  }

  const clientSupplied = clientBodyField ? String(req?.body?.[clientBodyField] || '').trim() : '';
  if (clientSupplied) {
    // Only allow if it strictly matches the server's own trusted origin(s)
    return assertTrustedServiceUrl(clientSupplied, {
      allowedOrigins,
      allowLoopback: false,
    });
  }

  if (configured) {
    return assertTrustedServiceUrl(configured, { allowedOrigins, allowLoopback: true });
  }
  if (selfOrigin) {
    return selfOrigin;
  }

  throw new UntrustedServiceUrlError(`Unable to determine trusted ${label} base URL.`);
}
