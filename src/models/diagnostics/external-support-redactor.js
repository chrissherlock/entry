import crypto from 'node:crypto';

export const EXTERNAL_SUPPORT_REDACTION_PROFILE = 'external-support';
export const EXTERNAL_SUPPORT_POLICY_VERSION = '1.0.0';
export const MAX_EXTERNAL_RELATED_TRACES = 10;
export const MAX_EXTERNAL_SPANS_PER_TRACE = 200;
export const MAX_EXTERNAL_EVENTS_PER_TRACE = 200;
export const MAX_EXTERNAL_BUNDLE_BYTES = 512 * 1024;

const SAFE_ENUM_RE = /^[a-zA-Z0-9._:-]{1,64}$/;
const SAFE_CODE_RE = /^[A-Z0-9_.-]{1,64}$/;
const SAFE_EVENT_RE = /^[a-zA-Z0-9._:-]{1,96}$/;
const SAFE_MODULE_RE = /^[a-z0-9._-]{1,64}$/i;
const SAFE_METHOD_RE = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;
const SAFE_LEVEL_RE = /^(debug|info|warn|error)$/;
const SAFE_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const HEX_ID_RE = /^[a-f0-9]{8,64}$/i;
const REQ_ID_RE = /^req_[a-zA-Z0-9_-]{4,64}$/;

const SENSITIVE_TEXT_PATTERNS = [
  /bearer\s+[a-z0-9._~+/-]+=*/i,
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /(?:sk|pk|tok|pat|key|sec|secret|token|password|passwd|cookie|session|authorization|apikey|api_key)[=:_\-\s]/i,
  /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/,
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/,
  /https?:\/\/[^\s]+/i,
  /(?:\/Users\/|\/home\/|\/var\/|\/tmp\/|\/etc\/|[A-Za-z]:\\)/,
  /\.db\b/i,
  /\$\s*\d+(?:[.,]\d+)?/,
];

const ALLOWLISTED_EVENT_DETAIL_KEYS = new Set([
  'statusCode',
  'outcome',
  'code',
  'durationMs',
  'method',
  'module',
  'eventType',
  'lineCount',
  'attempt',
  'retryable',
  'nonRetryable',
  'authenticated',
  'tenantResolved',
  'sessionMode',
]);

function containsSensitivePattern(text) {
  const s = String(text || '');
  return SENSITIVE_TEXT_PATTERNS.some((re) => re.test(s));
}

function createBundlePseudonymizer() {
  const salt = crypto.randomBytes(32);
  const cache = new Map();

  return function pseudonymize(category, rawValue) {
    if (rawValue === null || rawValue === undefined || rawValue === '') return null;
    const normalized = String(rawValue).trim();
    if (!normalized) return null;
    const cacheKey = `${category}:${normalized}`;
    if (cache.has(cacheKey)) return cache.get(cacheKey);
    const digest = crypto
      .createHmac('sha256', salt)
      .update(`${category}\0${normalized}`)
      .digest('hex')
      .slice(0, 12);
    const replacement = `${category}_${digest}`;
    cache.set(cacheKey, replacement);
    return replacement;
  };
}

function sanitizeSafePath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  // Strip scheme/host if a full URL was passed, and strip query/fragment
  let cleaned = rawPath.trim();
  if (/^https?:\/\//i.test(cleaned)) {
    try {
      cleaned = new URL(cleaned).pathname;
    } catch {
      return '/[REDACTED_PATH]';
    }
  }
  const withoutQuery = cleaned.split(/[?#]/, 1)[0];
  if (!withoutQuery.startsWith('/')) return '/[REDACTED_PATH]';
  if (containsSensitivePattern(withoutQuery)) return '/[REDACTED_PATH]';

  const segments = withoutQuery.split('/').map((seg, idx) => {
    if (idx === 0) return '';
    if (!seg) return '';
    // Mask numeric IDs, UUIDs, hex hashes, emails, or long opaque tokens in route segments
    if (/^\d+$/.test(seg)) return ':id';
    if (/^[a-f0-9-]{16,}$/i.test(seg)) return ':id';
    if (/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(seg)) return ':uuid';
    if (seg.length > 48 || !/^[a-zA-Z0-9._-]+$/.test(seg)) return ':redacted';
    return seg;
  });
  return segments.join('/') || '/';
}

function sanitizeSafeToken(val, regex) {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed || !regex.test(trimmed) || containsSensitivePattern(trimmed)) return null;
  return trimmed;
}

function sanitizeSafeNumber(val, { min = 0, max = 1e9, integer = false } = {}) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  if (val < min || val > max) return null;
  if (integer && !Number.isInteger(val)) return null;
  return val;
}

function sanitizeEventDetails(rawDetails, counters) {
  if (!rawDetails || typeof rawDetails !== 'object' || Array.isArray(rawDetails)) {
    if (rawDetails !== undefined && rawDetails !== null) counters.omittedFieldCount += 1;
    return {};
  }
  const safe = {};
  for (const [key, val] of Object.entries(rawDetails)) {
    if (!ALLOWLISTED_EVENT_DETAIL_KEYS.has(key)) {
      counters.omittedFieldCount += 1;
      continue;
    }
    if (key === 'statusCode') {
      const n = sanitizeSafeNumber(val, { min: 100, max: 599, integer: true });
      if (n !== null) safe[key] = n;
    } else if (key === 'durationMs') {
      const n = sanitizeSafeNumber(val, { min: 0, max: 3600000 });
      if (n !== null) safe[key] = n;
    } else if (key === 'lineCount' || key === 'attempt') {
      const n = sanitizeSafeNumber(val, { min: 0, max: 100000, integer: true });
      if (n !== null) safe[key] = n;
    } else if (key === 'retryable' || key === 'nonRetryable' || key === 'authenticated' || key === 'tenantResolved') {
      if (typeof val === 'boolean') safe[key] = val;
    } else if (key === 'code') {
      const s = sanitizeSafeToken(val, SAFE_CODE_RE);
      if (s !== null) safe[key] = s;
    } else if (key === 'method') {
      const s = sanitizeSafeToken(typeof val === 'string' ? val.toUpperCase() : '', SAFE_METHOD_RE);
      if (s !== null) safe[key] = s;
    } else if (key === 'module') {
      const s = sanitizeSafeToken(val, SAFE_MODULE_RE);
      if (s !== null) safe[key] = s;
    } else if (key === 'outcome' || key === 'eventType' || key === 'sessionMode') {
      const s = sanitizeSafeToken(val, SAFE_ENUM_RE);
      if (s !== null) safe[key] = s;
    }
  }
  return safe;
}

function redactContext(rawContext, pseudonymize, counters) {
  const allowedKeys = new Set(['tenantSlug', 'databaseId', 'ledgerId', 'actorId', 'duty', 'module']);
  if (!rawContext || typeof rawContext !== 'object' || Array.isArray(rawContext)) {
    return {
      tenantSlug: null,
      databaseId: null,
      ledgerId: null,
      actorId: null,
      duty: null,
      module: null,
    };
  }
  for (const key of Object.keys(rawContext)) {
    if (!allowedKeys.has(key)) counters.omittedFieldCount += 1;
  }
  return {
    tenantSlug: pseudonymize('tenant', rawContext.tenantSlug),
    databaseId: pseudonymize('db', rawContext.databaseId),
    ledgerId: pseudonymize('ledger', rawContext.ledgerId),
    actorId: pseudonymize('actor', rawContext.actorId),
    duty: sanitizeSafeToken(rawContext.duty, SAFE_ENUM_RE),
    module: sanitizeSafeToken(rawContext.module, SAFE_MODULE_RE),
  };
}

function redactSpan(rawSpan, counters) {
  if (!rawSpan || typeof rawSpan !== 'object' || Array.isArray(rawSpan)) return null;
  const allowedKeys = new Set(['spanId', 'parentSpanId', 'name', 'module', 'status', 'outcome', 'startedAt', 'endedAt', 'durationMs']);
  for (const key of Object.keys(rawSpan)) {
    if (!allowedKeys.has(key)) counters.omittedFieldCount += 1;
  }
  return {
    spanId: sanitizeSafeToken(rawSpan.spanId, HEX_ID_RE),
    parentSpanId: sanitizeSafeToken(rawSpan.parentSpanId, HEX_ID_RE),
    name: sanitizeSafeToken(rawSpan.name, SAFE_EVENT_RE) || '[REDACTED]',
    module: sanitizeSafeToken(rawSpan.module, SAFE_MODULE_RE),
    status: sanitizeSafeToken(rawSpan.status, SAFE_ENUM_RE),
    outcome: sanitizeSafeToken(rawSpan.outcome, SAFE_ENUM_RE),
    startedAt: sanitizeSafeToken(rawSpan.startedAt, SAFE_ISO_RE),
    endedAt: sanitizeSafeToken(rawSpan.endedAt, SAFE_ISO_RE),
    durationMs: sanitizeSafeNumber(rawSpan.durationMs, { min: 0, max: 3600000 }),
  };
}

function redactEvent(rawEvent, counters) {
  if (!rawEvent || typeof rawEvent !== 'object' || Array.isArray(rawEvent)) return null;
  const allowedKeys = new Set([
    'sequence', 'timestamp', 'level', 'event', 'spanId', 'parentSpanId',
    'method', 'path', 'statusCode', 'outcome', 'code', 'durationMs', 'details',
  ]);
  for (const key of Object.keys(rawEvent)) {
    if (!allowedKeys.has(key)) counters.omittedFieldCount += 1;
  }
  return {
    sequence: sanitizeSafeNumber(rawEvent.sequence, { min: 0, max: 1e7, integer: true }),
    timestamp: sanitizeSafeToken(rawEvent.timestamp, SAFE_ISO_RE),
    level: sanitizeSafeToken(rawEvent.level, SAFE_LEVEL_RE) || 'info',
    event: sanitizeSafeToken(rawEvent.event, SAFE_EVENT_RE) || '[REDACTED]',
    spanId: sanitizeSafeToken(rawEvent.spanId, HEX_ID_RE),
    parentSpanId: sanitizeSafeToken(rawEvent.parentSpanId, HEX_ID_RE),
    method: sanitizeSafeToken(typeof rawEvent.method === 'string' ? rawEvent.method.toUpperCase() : '', SAFE_METHOD_RE),
    path: rawEvent.path !== undefined ? sanitizeSafePath(rawEvent.path) : null,
    statusCode: sanitizeSafeNumber(rawEvent.statusCode, { min: 100, max: 599, integer: true }),
    outcome: sanitizeSafeToken(rawEvent.outcome, SAFE_ENUM_RE),
    code: sanitizeSafeToken(rawEvent.code, SAFE_CODE_RE),
    durationMs: sanitizeSafeNumber(rawEvent.durationMs, { min: 0, max: 3600000 }),
    details: sanitizeEventDetails(rawEvent.details, counters),
  };
}

function redactTraceRecord(rawTrace, pseudonymize, counters) {
  if (!rawTrace || typeof rawTrace !== 'object' || Array.isArray(rawTrace)) return null;
  const allowedKeys = new Set([
    'traceId', 'requestId', 'upstreamTraceId', 'service', 'method', 'path',
    'statusCode', 'outcome', 'startedAt', 'endedAt', 'durationMs',
    'context', 'spans', 'events',
  ]);
  for (const key of Object.keys(rawTrace)) {
    if (!allowedKeys.has(key)) counters.omittedFieldCount += 1;
  }
  const rawSpans = Array.isArray(rawTrace.spans) ? rawTrace.spans : [];
  const rawEvents = Array.isArray(rawTrace.events) ? rawTrace.events : [];
  if (rawSpans.length > MAX_EXTERNAL_SPANS_PER_TRACE) counters.truncatedSpans += rawSpans.length - MAX_EXTERNAL_SPANS_PER_TRACE;
  if (rawEvents.length > MAX_EXTERNAL_EVENTS_PER_TRACE) counters.truncatedEvents += rawEvents.length - MAX_EXTERNAL_EVENTS_PER_TRACE;

  return {
    traceId: sanitizeSafeToken(rawTrace.traceId, HEX_ID_RE),
    requestId: sanitizeSafeToken(rawTrace.requestId, REQ_ID_RE) || pseudonymize('req', rawTrace.requestId),
    upstreamTraceId: sanitizeSafeToken(rawTrace.upstreamTraceId, HEX_ID_RE),
    service: sanitizeSafeToken(rawTrace.service, SAFE_MODULE_RE) || 'entry',
    method: sanitizeSafeToken(typeof rawTrace.method === 'string' ? rawTrace.method.toUpperCase() : '', SAFE_METHOD_RE),
    path: rawTrace.path !== undefined ? sanitizeSafePath(rawTrace.path) : null,
    statusCode: sanitizeSafeNumber(rawTrace.statusCode, { min: 100, max: 599, integer: true }),
    outcome: sanitizeSafeToken(rawTrace.outcome, SAFE_ENUM_RE),
    startedAt: sanitizeSafeToken(rawTrace.startedAt, SAFE_ISO_RE),
    endedAt: sanitizeSafeToken(rawTrace.endedAt, SAFE_ISO_RE),
    durationMs: sanitizeSafeNumber(rawTrace.durationMs, { min: 0, max: 3600000 }),
    context: redactContext(rawTrace.context, pseudonymize, counters),
    spans: rawSpans.slice(0, MAX_EXTERNAL_SPANS_PER_TRACE).map((s) => redactSpan(s, counters)).filter(Boolean),
    events: rawEvents.slice(0, MAX_EXTERNAL_EVENTS_PER_TRACE).map((e) => redactEvent(e, counters)).filter(Boolean),
  };
}

/**
 * Builds a fail-closed, schema-allowlisted external-support diagnostic trace bundle
 * from an export copy without mutating the source trace records.
 */
export function buildExternalSupportTraceBundle({
  trace,
  relatedTraces = [],
  exportedAt = new Date().toISOString(),
  limitations = [],
} = {}) {
  const pseudonymize = createBundlePseudonymizer();
  const counters = {
    omittedFieldCount: 0,
    truncatedRelatedTraces: 0,
    truncatedSpans: 0,
    truncatedEvents: 0,
  };

  const safeRelatedList = Array.isArray(relatedTraces) ? relatedTraces : [];
  if (safeRelatedList.length > MAX_EXTERNAL_RELATED_TRACES) {
    counters.truncatedRelatedTraces = safeRelatedList.length - MAX_EXTERNAL_RELATED_TRACES;
  }

  const redactedTrace = redactTraceRecord(trace, pseudonymize, counters);
  const redactedRelated = safeRelatedList
    .slice(0, MAX_EXTERNAL_RELATED_TRACES)
    .map((item) => redactTraceRecord(item, pseudonymize, counters))
    .filter(Boolean);

  const safeLimitations = [
    ...limitations.filter((l) => typeof l === 'string' && !containsSensitivePattern(l)),
    'External-support redaction reduces disclosure risk using a fail-closed allowlist and per-bundle pseudonyms, but does not guarantee anonymity; operators must review the bundle before sharing externally.',
  ];

  const bundle = {
    format: 'entry.request-trace-bundle',
    formatVersion: 1,
    exportedAt: sanitizeSafeToken(exportedAt, SAFE_ISO_RE) || new Date().toISOString(),
    redaction: {
      profile: EXTERNAL_SUPPORT_REDACTION_PROFILE,
      policyVersion: EXTERNAL_SUPPORT_POLICY_VERSION,
      mode: 'fail-closed-allowlist',
      externalSharingIntended: true,
      omittedFieldCount: counters.omittedFieldCount,
      truncatedRelatedTraces: counters.truncatedRelatedTraces,
      truncatedSpans: counters.truncatedSpans,
      truncatedEvents: counters.truncatedEvents,
    },
    trace: redactedTrace,
    relatedTraces: redactedRelated,
    limitations: safeLimitations,
  };

  // Enforce hard byte budget on serialized bundle by trimming relatedTraces if needed
  let serialized = JSON.stringify(bundle, null, 2);
  while (Buffer.byteLength(serialized, 'utf8') > MAX_EXTERNAL_BUNDLE_BYTES && bundle.relatedTraces.length > 0) {
    bundle.relatedTraces.pop();
    bundle.redaction.truncatedRelatedTraces += 1;
    serialized = JSON.stringify(bundle, null, 2);
  }

  return bundle;
}
