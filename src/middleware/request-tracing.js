import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import { registerTracingBridge } from '../../packages/shared-runtime/tracing-bridge.js';

const activeTraceStorage = new AsyncLocalStorage();

const TRACE_ID_RE = /^[a-f0-9]{32}$/i;
const SAFE_CONTEXT_KEYS = new Set([
  'tenantSlug', 'databaseId', 'ledgerId', 'actorId', 'duty', 'module',
]);
const MAX_TRACES_DEFAULT = 1000;
const MAX_EVENTS_PER_TRACE = 250;

function safeId(value, max = 128) {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return /^[A-Za-z0-9._:@/-]{1,128}$/.test(text) ? text.slice(0, max) : '[invalid]';
}

const MAX_DETAIL_DEPTH = 4;
const MAX_DETAIL_KEYS = 40;
const MAX_DETAIL_ARRAY_ITEMS = 20;
const SENSITIVE_DETAIL_KEY = /(?:password|passphrase|secret|token|cookie|authorization|credential|apikey|privatekey|payload|body|email|phone|mobile|address|firstname|lastname|fullname|taxid|taxamount|taxrate|bank|amount|balance|currency|exchangerate|unitprice|unitcost|price|subtotal|totalamount|gross|netamount|debit|credit|payment|salary|wage|payroll|revenue|expense|iban|swift|routing|accountnumber|cardnumber|cvv|ssn|dateofbirth|birthdate|passport|nationalid|governmentid|postcode|zipcode|customer|supplier|employee|contact)/i;

function sanitizeDetailValue(value, depth, seen) {
  if (depth >= MAX_DETAIL_DEPTH) return '[truncated]';
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.slice(0, 256);
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'object') return undefined;
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  let result;
  if (Array.isArray(value)) {
    result = value.slice(0, MAX_DETAIL_ARRAY_ITEMS)
      .map((item) => sanitizeDetailValue(item, depth + 1, seen))
      .filter((item) => item !== undefined);
  } else {
    result = {};
    for (const [key, item] of Object.entries(value).slice(0, MAX_DETAIL_KEYS)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) continue;
      const normalizedKey = String(key).replace(/[^a-z0-9]/gi, '');
      if (SENSITIVE_DETAIL_KEY.test(normalizedKey)) continue;
      const safeValue = sanitizeDetailValue(item, depth + 1, seen);
      if (safeValue !== undefined) result[String(key).slice(0, 80)] = safeValue;
    }
  }
  seen.delete(value);
  return result;
}

function safeDetails(details = {}) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return {};
  const result = {};
  const seen = new WeakSet();
  for (const [key, value] of Object.entries(details).slice(0, MAX_DETAIL_KEYS)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) continue;
    const normalizedKey = String(key).replace(/[^a-z0-9]/gi, '');
    if (SENSITIVE_DETAIL_KEY.test(normalizedKey)) continue;
    const safeValue = sanitizeDetailValue(value, 0, seen);
    if (safeValue !== undefined) result[String(key).slice(0, 80)] = safeValue;
  }
  return result;
}

export function createRequestTracing({ maxTraces = MAX_TRACES_DEFAULT, maxEventsPerTrace = MAX_EVENTS_PER_TRACE, onEvent = null, store = null } = {}) {
  for (const [name, value] of Object.entries({ maxTraces, maxEventsPerTrace })) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new RangeError(`${name} must be a positive whole number.`);
    }
  }
  const traces = new Map();
  let storeAvailable = Boolean(store?.recordEvent && store?.search && store?.getTrace);

  function ensureTrace(context) {
    let trace = traces.get(context.traceId);
    if (!trace) {
      trace = {
        traceId: context.traceId,
        requestId: context.requestId,
        startedAt: new Date().toISOString(),
        context: { ...context.context },
        events: [],
        upstreamTraceId: context.upstreamTraceId || null,
        nextSequence: 1,
        completedAt: null,
      };
      traces.set(context.traceId, trace);
      while (traces.size > Math.max(1, maxTraces)) traces.delete(traces.keys().next().value);
    }
    return trace;
  }

  function record(event, details = {}, level = 'info') {
    const context = activeTraceStorage.getStore();
    if (!context || context.tracer !== tracer) return null;
    const trace = ensureTrace(context);
    const item = {
      ...safeDetails(details),
      sequence: trace.nextSequence++,
      traceId: context.traceId,
      requestId: context.requestId,
      spanId: context.spanId || null,
      parentSpanId: context.parentSpanId || null,
      timestamp: new Date().toISOString(),
      event: String(event).slice(0, 120),
      level,
      context: { ...context.context },
    };
    trace.events.push(item);
    if (item.upstreamTraceId) trace.upstreamTraceId = String(item.upstreamTraceId);
    if (trace.events.length > maxEventsPerTrace) trace.events.splice(0, trace.events.length - maxEventsPerTrace);
    if (store?.recordEvent) {
      try {
        const accepted = store.recordEvent(item);
        if (accepted) storeAvailable = true;
        else if (store.stats?.workerAvailable === false) storeAvailable = false;
      } catch {
        storeAvailable = false;
      }
    }
    try { onEvent?.(item); } catch { /* diagnostics must never disrupt application work */ }
    return item;
  }

  function setContext(values = {}) {
    const current = activeTraceStorage.getStore();
    if (!current || current.tracer !== tracer) return null;
    for (const [key, value] of Object.entries(values)) {
      if (SAFE_CONTEXT_KEYS.has(key)) current.context[key] = safeId(value);
    }
    const trace = ensureTrace(current);
    trace.context = { ...current.context };
    record('trace.context.updated', { fields: Object.keys(values).filter((key) => SAFE_CONTEXT_KEYS.has(key)) });
    return { ...current.context };
  }

  function withSpan(name, details = {}, callback) {
    const current = activeTraceStorage.getStore();
    if (!current || current.tracer !== tracer) return callback();
    const parentSpanId = current.spanId || null;
    const spanId = crypto.randomBytes(8).toString('hex');
    const started = process.hrtime.bigint();
    const child = { ...current, spanId, parentSpanId };
    let ended = false;
    let requestedOutcome = 'ok';
    let requestedDetails = {};
    const setOutcome = (outcome = 'ok', extra = {}) => {
      requestedOutcome = outcome === 'error' ? 'error' : 'ok';
      requestedDetails = extra || {};
    };
    const finish = (outcome, extra = {}) => {
      if (ended) return;
      ended = true;
      const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
      record('span.completed', {
        operation: name, outcome,
        durationMs: Number(durationMs.toFixed(2)),
        ...safeDetails(extra),
      }, outcome === 'error' ? 'error' : 'info');
    };
    return activeTraceStorage.run(child, () => {
      record('span.started', { operation: name, ...safeDetails(details) });
      let result;
      try {
        result = callback(setOutcome);
      } catch (error) {
        finish('error', { code: error?.code || 'SPAN_FAILED' });
        throw error;
      }
      if (result && typeof result.then === 'function') {
        return Promise.resolve(result).then(
          (value) => { finish(requestedOutcome, requestedDetails); return value; },
          (error) => { finish('error', { code: error?.code || 'SPAN_FAILED' }); throw error; }
        );
      }
      finish(requestedOutcome, requestedDetails);
      return result;
    });
  }

  function startSpan(name, details = {}, callback) {
    if (typeof callback !== 'function') {
      throw new TypeError('startSpan requires a callback; use withSpan(name, details, callback).');
    }
    return withSpan(name, details, callback);
  }

  function middleware(req, res, next) {
    const supplied = String(req.headers['x-trace-id'] || '').trim();
    const traceparent = String(req.headers.traceparent || '');
    const upstreamTraceId = TRACE_ID_RE.test(supplied) ? supplied.toLowerCase()
      : /^\s*\d{2}-([a-f0-9]{32})-[a-f0-9]{16}-[0-9a-f]{2}\s*$/i.exec(traceparent)?.[1]?.toLowerCase() || null;
    // Trace IDs are server-owned correlation identifiers, not caller-controlled
    // storage keys. Keep any upstream identifier as a link to prevent callers
    // from merging otherwise unrelated (or cross-tenant) local traces.
    const traceId = crypto.randomBytes(16).toString('hex');
    const context = {
      traceId,
      requestId: req.requestId || null,
      spanId: crypto.randomBytes(8).toString('hex'),
      parentSpanId: null,
      upstreamTraceId,
      context: { tenantSlug: null, databaseId: null, ledgerId: null, actorId: null, duty: null, module: 'entry' },
      tracer,
    };
    res.setHeader('X-Trace-Id', traceId);
    activeTraceStorage.run(context, () => {
      ensureTrace(context);
      record('http.request.started', { method: req.method, path: req.path, upstreamTraceId });
      res.once('finish', () => {
        record('http.request.completed', { statusCode: res.statusCode, outcome: res.statusCode >= 500 ? 'error' : 'complete' }, res.statusCode >= 500 ? 'error' : 'info');
        const trace = ensureTrace(context);
        trace.completedAt = new Date().toISOString();
      });
      next();
    });
  }

  function getTrace(traceId) {
    const key = String(traceId || '').trim().toLowerCase();
    if (storeAvailable && store?.getTrace) {
      try {
        const persisted = store.getTrace(key);
        // The worker-backed archive is eventually consistent. Prefer the local
        // snapshot when this process has a newer view of the same trace.
        if (persisted) {
          const local = traces.get(key);
          if (!local) return persisted;
        }
      } catch { storeAvailable = false; }
    }
    const trace = traces.get(key);
    if (trace) {
      const snapshot = structuredClone(trace);
      delete snapshot.nextSequence;
      return snapshot;
    }
    if (storeAvailable && store?.getTrace) {
      try { return store.getTrace(key); }
      catch { storeAvailable = false; }
    }
    return null;
  }

  function search({ requestId = '', traceId = '', tenantSlug = '', ledgerId = '', module = '', limit = 50 } = {}) {
    const normalizedTraceId = String(traceId || '').trim().toLowerCase();
    const max = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const rowsById = new Map();
    if (storeAvailable && store?.search) {
      try {
        for (const row of store.search({ requestId, traceId: normalizedTraceId, tenantSlug, ledgerId, module, limit: max })) {
          rowsById.set(row.traceId, row);
        }
      } catch { storeAvailable = false; }
    }
    // Include locally active/recent traces so diagnostics are immediately
    // searchable while their durable writes are still queued in the worker.
    for (const trace of traces.values()) {
      if (normalizedTraceId && trace.traceId !== normalizedTraceId) continue;
      if (requestId && trace.requestId !== requestId) continue;
      if (tenantSlug && trace.context.tenantSlug !== tenantSlug) continue;
      if (ledgerId && String(trace.context.ledgerId) !== String(ledgerId)) continue;
      if (module && trace.context.module !== module) continue;
      rowsById.set(trace.traceId, {
        traceId: trace.traceId, upstreamTraceId: trace.upstreamTraceId || null, requestId: trace.requestId,
        startedAt: trace.startedAt, completedAt: trace.completedAt, tenantSlug: trace.context.tenantSlug,
        ledgerId: trace.context.ledgerId, module: trace.context.module,
        eventCount: trace.events.length,
      });
    }
    return [...rowsById.values()]
      .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))
      .slice(0, max);
  }

  function runWithContext(parent, callback) {
    const traceId = TRACE_ID_RE.test(String(parent?.traceId || '')) ? String(parent.traceId).toLowerCase() : crypto.randomBytes(16).toString('hex');
    const upstreamTraceId = TRACE_ID_RE.test(String(parent?.upstreamTraceId || '')) ? String(parent.upstreamTraceId).toLowerCase() : null;
    const context = {
      traceId,
      requestId: parent?.requestId || null,
      spanId: crypto.randomBytes(8).toString('hex'),
      parentSpanId: parent?.spanId || null,
      upstreamTraceId,
      context: Object.fromEntries([...SAFE_CONTEXT_KEYS].map((key) => [key, safeId(parent?.context?.[key])])),
      tracer,
    };
    return activeTraceStorage.run(context, () => {
      ensureTrace(context);
      record('background.operation.started', { parentEventId: safeId(parent?.eventId), upstreamTraceId });
      return callback();
    });
  }

  function findRelatedTraces(traceId, { tenantSlug = '', limit = 20 } = {}) {
    const normalizedTraceId = String(traceId || '').trim().toLowerCase();
    const related = new Map();
    if (storeAvailable && store?.findRelatedTraces) {
      try {
        for (const row of store.findRelatedTraces(normalizedTraceId, { tenantSlug, limit })) related.set(row.traceId, row);
      } catch { storeAvailable = false; }
    }
    for (const trace of traces.values()) {
      if (trace.traceId === normalizedTraceId) continue;
      if (tenantSlug && trace.context.tenantSlug !== tenantSlug) continue;
      if (trace.upstreamTraceId !== normalizedTraceId) continue;
      related.set(trace.traceId, {
        traceId: trace.traceId, upstreamTraceId: trace.upstreamTraceId || null, requestId: trace.requestId,
        startedAt: trace.startedAt, completedAt: trace.completedAt, tenantSlug: trace.context.tenantSlug,
        ledgerId: trace.context.ledgerId, module: trace.context.module,
        eventCount: trace.events.length,
      });
    }
    return [...related.values()].sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || ''))).slice(0, Math.min(100, Math.max(1, Number(limit) || 20)));
  }

  function currentContext() {
    const current = activeTraceStorage.getStore();
    return current && current.tracer === tracer ? {
      traceId: current.traceId, requestId: current.requestId, spanId: current.spanId,
      parentSpanId: current.parentSpanId, upstreamTraceId: current.upstreamTraceId || null,
      context: { ...current.context },
    } : null;
  }

  const tracer = { middleware, record, setContext, startSpan, withSpan, getTrace, search, findRelatedTraces, runWithContext, currentContext };
  return tracer;
}


export function runWithTraceContext(tracer, parent, callback) {
  const active = activeTraceStorage.getStore();
  const selected = tracer || active?.tracer || null;
  if (selected?.runWithContext) {
    return selected.runWithContext(parent || selected.currentContext(), callback);
  }
  // Standalone callers still receive a valid local trace context. Production
  // background dispatchers should inject the application's tracer so events
  // are written to its configured durable store.
  const fallback = createRequestTracing();
  return fallback.runWithContext(parent || null, callback);
}

export function recordCurrentTraceEvent(event, details = {}, level = 'info') {
  const context = activeTraceStorage.getStore();
  return context?.tracer?.record?.(event, details, level) || null;
}

export function setCurrentTraceContext(values = {}) {
  const context = activeTraceStorage.getStore();
  return context?.tracer?.setContext?.(values) || null;
}

export function startCurrentTraceSpan(operation, details = {}, callback) {
  return runWithCurrentTraceSpan(operation, details, callback);
}

export function runWithCurrentTraceSpan(operation, details = {}, callback) {
  if (typeof callback !== 'function') throw new TypeError('A span callback is required.');
  const context = activeTraceStorage.getStore();
  if (typeof context?.tracer?.withSpan === 'function') {
    return context.tracer.withSpan(operation, details, callback);
  }
  return callback();
}

export function getCurrentTraceContext() {
  const context = activeTraceStorage.getStore();
  return context?.tracer?.currentContext?.() || null;
}

registerTracingBridge({
  getCurrentTraceContext,
  recordCurrentTraceEvent,
  runWithCurrentTraceSpan,
  runWithTraceContext,
});
