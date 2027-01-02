/**
 * Shared pluggable tracing bridge (`packages/shared-runtime/tracing-bridge.js`, #918).
 *
 * Allows shared packages (`packages/shared-outbox`, `packages/shared-runtime`) to emit
 * trace events and spans without importing `src/middleware/request-tracing.js`.
 * When `src/middleware/request-tracing.js` loads, it registers the active implementation.
 */

let activeBridge = {
  getCurrentTraceContext: () => null,
  recordCurrentTraceEvent: () => null,
  runWithCurrentTraceSpan: (_operation, _details, callback) => callback(() => {}),
  runWithTraceContext: (_tracer, _parent, callback) => callback(),
};

/**
 * Registers the application-owned request-tracing implementation.
 *
 * @param {object} bridge
 * @param {Function} [bridge.getCurrentTraceContext]
 * @param {Function} [bridge.recordCurrentTraceEvent]
 * @param {Function} [bridge.runWithCurrentTraceSpan]
 * @param {Function} [bridge.runWithTraceContext]
 */
export function registerTracingBridge(bridge = {}) {
  if (!bridge || typeof bridge !== 'object') return;
  activeBridge = {
    getCurrentTraceContext:
      typeof bridge.getCurrentTraceContext === 'function'
        ? bridge.getCurrentTraceContext
        : activeBridge.getCurrentTraceContext,
    recordCurrentTraceEvent:
      typeof bridge.recordCurrentTraceEvent === 'function'
        ? bridge.recordCurrentTraceEvent
        : activeBridge.recordCurrentTraceEvent,
    runWithCurrentTraceSpan:
      typeof bridge.runWithCurrentTraceSpan === 'function'
        ? bridge.runWithCurrentTraceSpan
        : activeBridge.runWithCurrentTraceSpan,
    runWithTraceContext:
      typeof bridge.runWithTraceContext === 'function'
        ? bridge.runWithTraceContext
        : activeBridge.runWithTraceContext,
  };
}

export function serializeCurrentTraceContext() {
  const current = getCurrentTraceContext();
  if (!current?.traceId) return null;
  return JSON.stringify({
    traceId: current.traceId,
    upstreamTraceId: current.upstreamTraceId || null,
    requestId: current.requestId || null,
    spanId: current.spanId || null,
    parentSpanId: current.parentSpanId || null,
    context: current.context || {},
  });
}

export function getCurrentTraceContext() {
  return activeBridge.getCurrentTraceContext();
}

export function recordCurrentTraceEvent(event, details = {}, level = 'info') {
  return activeBridge.recordCurrentTraceEvent(event, details, level);
}

export function runWithCurrentTraceSpan(operation, details = {}, callback) {
  return activeBridge.runWithCurrentTraceSpan(operation, details, callback);
}

export function runWithTraceContext(tracer, parent, callback) {
  return activeBridge.runWithTraceContext(tracer, parent, callback);
}
