/**
 * Trusted Internal Service URL Validation (`packages/shared-config/trusted-url.js`).
 *
 * Prevents SSRF and credential exfiltration (Issues #72, #73) by rejecting
 * client-supplied arbitrary URLs and deriving authoritative Entry.Books /
 * satellite base URLs strictly from server configuration or the local socket.
 */

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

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
