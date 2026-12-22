import { parseTraceConfig } from './models/diagnostics/trace-config.js';

/**
 * Process lifecycle and operational resilience utilities shared by `index.js`
 * and `app.js`.
 *
 * Provides startup environment validation, `/readyz` SQLite/catalog readiness
 * probes, and idempotent HTTP and database graceful shutdown.
 */

export function validateRuntimeConfig(env = process.env) {
  const errors = [];
  const warnings = [];

  const nodeEnvProvided = env.NODE_ENV !== undefined;
  const nodeEnv = String(nodeEnvProvided ? env.NODE_ENV : 'development').trim().toLowerCase();
  const supportedNodeEnvs = new Set(['development', 'test', 'production']);
  if (!nodeEnv) {
    errors.push('NODE_ENV must be one of development, test, or production when explicitly set; omit it to use development.');
  } else if (!supportedNodeEnvs.has(nodeEnv)) {
    errors.push(`NODE_ENV must be one of development, test, or production (got "${env.NODE_ENV}").`);
  }
  const isProd = nodeEnv === 'production';

  const parseBooleanSetting = (name, defaultValue = false) => {
    if (env[name] === undefined) return defaultValue;
    const value = String(env[name]).trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(value)) return true;
    if (['0', 'false', 'no', 'off'].includes(value)) return false;
    errors.push(`${name} must be one of 1/0, true/false, yes/no, or on/off (got "${env[name]}").`);
    return defaultValue;
  };
  const disableRateLimit = parseBooleanSetting('ENTRY_DISABLE_RATE_LIMIT');
  const disableAuthLockout = parseBooleanSetting('ENTRY_DISABLE_AUTH_LOCKOUT');

  const rawPort = env.PORT !== undefined && env.PORT !== '' ? Number(env.PORT) : 3000;
  if (!Number.isInteger(rawPort) || rawPort < 0 || rawPort > 65535) {
    errors.push(`PORT must be an integer between 0 and 65535 (got "${env.PORT}").`);
  }

  const trustProxyRaw = String(env.ENTRY_TRUST_PROXY ?? 'false').trim().toLowerCase();
  if (trustProxyRaw === 'true' || trustProxyRaw === '*') {
    warnings.push(
      'ENTRY_TRUST_PROXY is set to a wildcard/boolean true; prefer an explicit hop count (e.g. "1") or loopback subnet.'
    );
  }

  if (isProd && disableRateLimit) {
    errors.push('ENTRY_DISABLE_RATE_LIMIT cannot enable a rate-limit bypass when NODE_ENV=production.');
  }
  if (isProd && disableAuthLockout) {
    errors.push('ENTRY_DISABLE_AUTH_LOCKOUT cannot enable an authentication-lockout bypass when NODE_ENV=production.');
  }

  const tracing = parseTraceConfig(env, errors);

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    config: {
      nodeEnv,
      disableRateLimit,
      disableAuthLockout,
      port: Number.isInteger(rawPort) ? rawPort : 3000,
      trustProxy: trustProxyRaw,
      tracing,
    },
  };
}

export function evaluateReadiness({
  db = null,
  catalog = null,
  systemSlug = '',
  maxSystemsToProbe = 25,
} = {}) {
  const checks = {};
  let ok = true;
  let status = 'ready';

  if (db) {
    try {
      const row = db.prepare('SELECT 1 AS ok').get();
      checks.database = row?.ok === 1 ? 'ok' : 'unavailable';
      if (checks.database !== 'ok') {
        ok = false;
        status = 'unready';
      }
    } catch {
      checks.database = 'unavailable';
      ok = false;
      status = 'unready';
    }
  }

  if (catalog?.catalogDb) {
    try {
      const row = catalog.catalogDb.prepare('SELECT 1 AS ok').get();
      checks.catalog = row?.ok === 1 ? 'ok' : 'unavailable';
      if (checks.catalog !== 'ok') {
        ok = false;
        status = 'unready';
      }
    } catch {
      checks.catalog = 'unavailable';
      ok = false;
      status = 'unready';
    }

    if (checks.catalog === 'ok' && typeof catalog.listSystems === 'function') {
      const targetSlug = String(systemSlug || '').trim();
      const probeSystem = (slug) => {
        try {
          const ctx = catalog.getSystemContext(slug);
          const row = ctx?.db?.prepare('SELECT 1 AS ok').get();
          return row?.ok === 1 ? 'ok' : 'unavailable';
        } catch {
          return 'unavailable';
        }
      };

      if (targetSlug) {
        const sys = catalog.getSystemBySlug?.(targetSlug);
        if (!sys || sys.isArchived) {
          checks.system = { slug: targetSlug, status: 'not_found' };
          ok = false;
          status = 'unready';
        } else {
          const sysStatus = probeSystem(sys.slug);
          checks.system = { slug: sys.slug, status: sysStatus };
          if (sysStatus !== 'ok') {
            ok = false;
            status = 'unready';
          }
        }
      } else {
        const activeSystems = catalog.listSystems({ includeArchived: false });
        const bounded = activeSystems.slice(0, Math.max(1, Number(maxSystemsToProbe) || 25));
        const degradedSlugs = [];
        let healthy = 0;
        for (const sys of bounded) {
          if (probeSystem(sys.slug) === 'ok') {
            healthy += 1;
          } else {
            degradedSlugs.push(sys.slug);
          }
        }
        checks.systems = {
          total: activeSystems.length,
          checked: bounded.length,
          healthy,
          degraded: degradedSlugs.length,
          degradedSlugs,
        };
        if (degradedSlugs.length > 0) {
          status = 'degraded';
        }
      }
    }
  }

  return {
    ok,
    status,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    checks,
  };
}

export function buildLivenessMiddleware() {
  return function serveLiveness(_req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      ok: true,
      status: 'live',
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  };
}

export function buildReadinessMiddleware({ db = null, catalog = null, maxSystemsToProbe = 25 } = {}) {
  return function serveReadiness(req, res) {
    const systemSlug = typeof req?.query?.system === 'string' ? req.query.system.trim() : '';
    const report = evaluateReadiness({ db, catalog, systemSlug, maxSystemsToProbe });
    res.setHeader('Cache-Control', 'no-store');
    res.status(report.ok ? 200 : 503).json(report);
  };
}

export function createGracefulShutdown({
  server = null,
  db = null,
  catalog = null,
  app = null,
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

      const closeStorage = async () => {
        if (app && typeof app.closeAll === 'function') {
          try {
            await app.closeAll();
          } catch {
            // Ignore close errors during shutdown
          }
        }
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
            await catalog.closeAll();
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
