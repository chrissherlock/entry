/**
 * Process lifecycle and operational resilience utilities shared by `index.js`
 * and `app.js`.
 *
 * Provides startup environment validation, recursive sensitive-field redaction
 * for logging, `/readyz` SQLite/catalog readiness probes, and idempotent HTTP
 * and database graceful shutdown.
 */

const SENSITIVE_KEY_RE =
  /(pass(word|phrase)?|secret|token|cookie|authorization|api[_-]?key|hmac|private[_-]?key)/i;

export function redactSensitiveFields(value, seen = new WeakSet()) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveFields(item, seen));
  }

  const out = {};
  for (const [key, val] of Object.entries(value)) {
    out[key] = SENSITIVE_KEY_RE.test(key) ? '[REDACTED]' : redactSensitiveFields(val, seen);
  }
  return out;
}

export function validateRuntimeConfig(env = process.env) {
  const errors = [];
  const warnings = [];

  const nodeEnv = String(env.NODE_ENV || 'development').trim().toLowerCase();
  const isProd = nodeEnv === 'production';

  const rawPort = env.PORT !== undefined && env.PORT !== '' ? Number(env.PORT) : 3000;
  if (!Number.isInteger(rawPort) || rawPort < 0 || rawPort > 65535) {
    errors.push(`PORT must be an integer between 0 and 65535 (got "${env.PORT}").`);
  }

  const rawMinPw =
    env.ENTRY_MIN_PASSWORD_LENGTH !== undefined && env.ENTRY_MIN_PASSWORD_LENGTH !== ''
      ? Number(env.ENTRY_MIN_PASSWORD_LENGTH)
      : 8;
  if (!Number.isInteger(rawMinPw) || rawMinPw < 8 || rawMinPw > 64) {
    errors.push(
      `ENTRY_MIN_PASSWORD_LENGTH must be an integer between 8 and 64 (got "${env.ENTRY_MIN_PASSWORD_LENGTH}").`
    );
  }

  const trustProxyRaw = String(env.ENTRY_TRUST_PROXY ?? 'false').trim().toLowerCase();
  if (trustProxyRaw === 'true' || trustProxyRaw === '*') {
    warnings.push(
      'ENTRY_TRUST_PROXY is set to a wildcard/boolean true; prefer an explicit hop count (e.g. "1") or loopback subnet.'
    );
  }

  if (isProd && env.ENTRY_DISABLE_RATE_LIMIT === '1') {
    errors.push('ENTRY_DISABLE_RATE_LIMIT=1 is not permitted when NODE_ENV=production.');
  }
  if (isProd && env.ENTRY_DISABLE_AUTH_LOCKOUT === '1') {
    errors.push('ENTRY_DISABLE_AUTH_LOCKOUT=1 is not permitted when NODE_ENV=production.');
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    config: {
      nodeEnv,
      port: Number.isInteger(rawPort) ? rawPort : 3000,
      minPasswordLength: Number.isInteger(rawMinPw) ? rawMinPw : 8,
      trustProxy: trustProxyRaw,
    },
  };
}

export function evaluateReadiness({ db = null, catalog = null } = {}) {
  const checks = {};
  let ok = true;

  if (db) {
    try {
      const row = db.prepare('SELECT 1 AS ok').get();
      checks.database = row?.ok === 1 ? 'ok' : 'degraded';
      if (checks.database !== 'ok') ok = false;
    } catch {
      checks.database = 'unavailable';
      ok = false;
    }
  }

  if (catalog?.catalogDb) {
    try {
      const row = catalog.catalogDb.prepare('SELECT 1 AS ok').get();
      checks.catalog = row?.ok === 1 ? 'ok' : 'degraded';
      if (checks.catalog !== 'ok') ok = false;
    } catch {
      checks.catalog = 'unavailable';
      ok = false;
    }
  }

  return {
    ok,
    status: ok ? 'ready' : 'degraded',
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    checks,
  };
}

export function buildReadinessMiddleware({ db = null, catalog = null } = {}) {
  return function serveReadiness(_req, res) {
    const report = evaluateReadiness({ db, catalog });
    res.setHeader('Cache-Control', 'no-store');
    res.status(report.ok ? 200 : 503).json(report);
  };
}

export function createGracefulShutdown({
  server = null,
  db = null,
  catalog = null,
  timeoutMs = 10_000,
  onExit = null,
} = {}) {
  let shuttingDown = false;
  let shutdownPromise = null;

  return function initiateShutdown(signal = 'SIGTERM') {
    if (shuttingDown && shutdownPromise) {
      return shutdownPromise;
    }
    shuttingDown = true;

    shutdownPromise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (typeof onExit === 'function') onExit(1, signal);
        resolve({ ok: false, timedOut: true, signal });
      }, timeoutMs);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }

      const closeStorage = () => {
        if (db) {
          try {
            db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
          } catch {
            // In-memory or non-WAL databases may ignore checkpoint
          }
          try {
            db.close();
          } catch {
            // Already closed
          }
        }
        if (catalog && typeof catalog.closeAll === 'function') {
          try {
            catalog.closeAll();
          } catch {
            // Ignore close errors during shutdown
          }
        }
        clearTimeout(timer);
        if (typeof onExit === 'function') onExit(0, signal);
        resolve({ ok: true, timedOut: false, signal });
      };

      if (server && typeof server.close === 'function') {
        server.close(() => {
          closeStorage();
        });
      } else {
        closeStorage();
      }
    });

    return shutdownPromise;
  };
}
