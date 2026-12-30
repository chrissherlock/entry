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

function getDispatchSecret(overrideSecret = null) {
  return String(
    overrideSecret ||
      process.env.ENTRY_INTERNAL_DISPATCH_SECRET ||
      process.env.ENTRY_IDENTITY_SECRET ||
      PROCESS_DISPATCH_SECRET
  );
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
  const localPort = req?.socket?.localPort || req?.connection?.localPort || null;
  const selfOrigin = localPort ? `http://127.0.0.1:${localPort}` : null;

  const envBase = String(process.env.ENTRY_BOOKS_BASE_URL || '').trim();
  const configured = serverErpBooksBaseUrl || envBase || null;

  const allowedOrigins = [];
  if (selfOrigin) {
    allowedOrigins.push(selfOrigin);
    allowedOrigins.push(`http://localhost:${localPort}`);
  }
  if (configured) {
    const validatedConfigured = assertTrustedServiceUrl(configured, { allowLoopback: true });
    allowedOrigins.push(validatedConfigured);
  }

  const clientSupplied = String(req?.body?.erpBooksBaseUrl || '').trim();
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

  throw new UntrustedServiceUrlError('Unable to determine trusted Entry.Books base URL.');
}
