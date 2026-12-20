import fs from 'node:fs';
import { performance } from 'node:perf_hooks';

const ENABLED = process.env.ENTRY_SCHEMA_MIGRATION_TIMINGS === '1';

export function createSchemaTiming(event, details = {}) {
  if (!ENABLED) {
    return { measure: (_phase, operation) => operation(), emit: () => {} };
  }
  const startedAt = performance.now();
  const phases = {};
  return {
    measure(phase, operation) {
      const started = performance.now();
      try { return operation(); }
      finally { phases[phase] = Number(((phases[phase] || 0) + performance.now() - started).toFixed(3)); }
    },
    emit(extra = {}) {
      const record = {
        event, ...details, phases,
        totalMs: Number((performance.now() - startedAt).toFixed(3)),
        ...extra,
      };
      const line = `${JSON.stringify(record)}\n`;
      try {
        const target = process.env.ENTRY_SCHEMA_MIGRATION_TIMING_FILE;
        if (target) fs.appendFileSync(target, line);
        else console.info('[schema-migration-timing]', line.trimEnd());
      } catch {
        // Diagnostics must never alter database or migration behaviour.
      }
    },
  };
}
