import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TRACE_CONFIG, parseTraceConfig, resolveTraceConfig } from '../../../src/models/diagnostics/trace-config.js';
import { createTraceStore } from '../../../src/models/diagnostics/trace-store.js';
import { createRequestTracing } from '../../../src/middleware/request-tracing.js';

test('trace config resolves partial overrides against documented defaults', () => {
  assert.deepEqual(resolveTraceConfig({ maxTraces: 12 }), {
    ...DEFAULT_TRACE_CONFIG,
    maxTraces: 12,
  });
});

test('trace config rejects invalid direct overrides rather than silently coercing them', () => {
  for (const value of [0, -1, 1.5, '12', Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => resolveTraceConfig({ maxQueuedEvents: value }), /maxQueuedEvents/);
  }
});

test('trace store rejects non-positive or non-integer resource limits', () => {
  for (const name of ['maxTraces', 'retentionDays', 'maxEventsPerTrace', 'maxQueuedEvents']) {
    for (const value of [0, -1, 1.5, Number.NaN]) {
      assert.throws(() => createTraceStore({ [name]: value }), new RegExp(name));
    }
  }
});

test('in-memory request tracing rejects invalid retention limits', () => {
  for (const name of ['maxTraces', 'maxEventsPerTrace']) {
    for (const value of [0, -1, 1.5, Number.NaN]) {
      assert.throws(() => createRequestTracing({ [name]: value }), new RegExp(name));
    }
  }
});

test('trace config parser uses defaults only for absent variables and rejects empty values', () => {
  const errors = [];
  const config = parseTraceConfig({ ENTRY_TRACE_MAX_TRACES: '' }, errors);
  assert.equal(config.maxTraces, DEFAULT_TRACE_CONFIG.maxTraces);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /ENTRY_TRACE_MAX_TRACES/);
});
