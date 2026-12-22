/**
 * Canonical request-tracing resource limits.
 *
 * All limits are positive integers. Zero is rejected rather than overloaded
 * as "use the default" or "disable", so every consumer has identical bounds.
 */
export const DEFAULT_TRACE_CONFIG = Object.freeze({
  maxTraces: 1_000,
  maxEventsPerTrace: 250,
  storeMaxTraces: 10_000,
  retentionDays: 30,
  maxQueuedEvents: 5_000,
});

const TRACE_SETTINGS = Object.freeze([
  { env: 'ENTRY_TRACE_MAX_TRACES', key: 'maxTraces', max: 100_000 },
  { env: 'ENTRY_TRACE_MAX_EVENTS', key: 'maxEventsPerTrace', max: 10_000 },
  { env: 'ENTRY_TRACE_STORE_MAX_TRACES', key: 'storeMaxTraces', max: 1_000_000 },
  { env: 'ENTRY_TRACE_RETENTION_DAYS', key: 'retentionDays', max: 3_650 },
  { env: 'ENTRY_TRACE_MAX_QUEUED_EVENTS', key: 'maxQueuedEvents', max: 100_000 },
]);

export function parseTraceConfig(env = process.env, errors = []) {
  const config = {};
  for (const setting of TRACE_SETTINGS) {
    const raw = env[setting.env];
    if (raw === undefined) {
      config[setting.key] = DEFAULT_TRACE_CONFIG[setting.key];
      continue;
    }
    const text = String(raw).trim();
    const value = /^\\d+$/.test(text) ? Number(text) : Number.NaN;
    if (!Number.isSafeInteger(value) || value < 1 || value > setting.max) {
      errors.push(
        `${setting.env} must be a whole number between 1 and ${setting.max}; zero is not valid (got "${raw}").`
      );
      config[setting.key] = DEFAULT_TRACE_CONFIG[setting.key];
      continue;
    }
    config[setting.key] = value;
  }
  return config;
}

export function resolveTraceConfig(config = {}) {
  const resolved = { ...DEFAULT_TRACE_CONFIG, ...config };
  for (const setting of TRACE_SETTINGS) {
    const value = resolved[setting.key];
    if (!Number.isSafeInteger(value) || value < 1 || value > setting.max) {
      throw new RangeError(
        `Tracing setting ${setting.key} must be a whole number between 1 and ${setting.max}.`
      );
    }
  }
  return resolved;
}
