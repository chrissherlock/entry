import { isIP } from 'node:net';
import { parseTraceConfig } from './models/diagnostics/trace-config.js';
import { normalizeHostname } from './models/auth/platform-admin-endpoint.js';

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

  const portText = env.PORT === undefined ? '3000' : String(env.PORT).trim();
  const rawPort = /^\d+$/.test(portText) ? Number(portText) : Number.NaN;
  if (!Number.isInteger(rawPort) || rawPort < 0 || rawPort > 65535) {
    errors.push(`PORT must be an integer between 0 and 65535 (got "${env.PORT}").`);
  }

  const host = env.HOST === undefined ? null : String(env.HOST).trim();
  if (host !== null && (
    !host ||
    host.length > 253 ||
    /[\s/\\?#]/.test(host) ||
    (!isIP(host) && !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*$/i.test(host))
  )) {
    errors.push(`HOST must be a valid IP address or DNS hostname without a scheme or port (got "${env.HOST}").`);
  }

  const parseOptionalHostname = (name) => {
    if (env[name] === undefined) return '';
    const raw = String(env[name]).trim();
    if (!raw) return '';
    const normalized = normalizeHostname(raw);
    if (!normalized) errors.push(`${name} must be a valid hostname without scheme, port or path (got "${env[name]}").`);
    return normalized;
  };
  const catalogAdminHost = parseOptionalHostname('ENTRY_CATALOG_ADMIN_HOST');
  const tenantHost = parseOptionalHostname('ENTRY_TENANT_HOST');
  if (catalogAdminHost && tenantHost && catalogAdminHost === tenantHost) {
    errors.push('ENTRY_CATALOG_ADMIN_HOST and ENTRY_TENANT_HOST must be different hostnames.');
  }
  if (tenantHost && !catalogAdminHost) {
    errors.push('ENTRY_TENANT_HOST requires ENTRY_CATALOG_ADMIN_HOST to separate the platform-admin and tenant endpoints.');
  }

  const trustProxyRaw = String(env.ENTRY_TRUST_PROXY ?? 'false').trim().toLowerCase();
  let trustProxy = false;
  if (trustProxyRaw === 'true') {
    trustProxy = true;
    warnings.push(
      'ENTRY_TRUST_PROXY=true trusts forwarded headers from any source; configure a specific hop count or trusted proxy IP/subnet whenever possible.'
    );
  } else if (trustProxyRaw === 'false') {
    trustProxy = false;
  } else if (/^\d+$/.test(trustProxyRaw)) {
    const hops = Number(trustProxyRaw);
    if (!Number.isSafeInteger(hops) || hops < 0 || hops > 255) {
      errors.push('ENTRY_TRUST_PROXY hop count must be an integer between 0 and 255.');
    } else {
      trustProxy = hops;
    }
  } else if (trustProxyRaw) {
    const entries = trustProxyRaw.split(',').map((entry) => entry.trim());
    const validAliases = new Set(['loopback', 'linklocal', 'uniquelocal']);
    const invalidEntries = entries.filter((entry) => {
      if (!entry) return true;
      if (validAliases.has(entry)) return false;
      const slash = entry.lastIndexOf('/');
      const address = slash === -1 ? entry : entry.slice(0, slash);
      const prefixText = slash === -1 ? null : entry.slice(slash + 1);
      const family = isIP(address);
      if (!family) return true;
      if (prefixText === null) return false;
      if (!/^\d+$/.test(prefixText)) return true;
      const prefix = Number(prefixText);
      return prefix < 0 || prefix > (family === 4 ? 32 : 128);
    });
    if (invalidEntries.length > 0 || entries.length === 0) {
      errors.push(
        `ENTRY_TRUST_PROXY must be false/true, a hop count from 0 to 255, or a comma-separated list of IP addresses, CIDRs, loopback, linklocal, or uniquelocal (invalid: "${invalidEntries.join(', ') || trustProxyRaw}").`
      );
    } else {
      trustProxy = entries.join(',');
      const includesBroadNetwork = entries.some((entry) => {
        if (entry === 'uniquelocal' || entry === 'linklocal') return true;
        const slash = entry.lastIndexOf('/');
        if (slash === -1) return false;
        const family = isIP(entry.slice(0, slash));
        const prefix = Number(entry.slice(slash + 1));
        return (family === 4 && prefix <= 16) || (family === 6 && prefix <= 32);
      });
      if (includesBroadNetwork) {
        warnings.push('ENTRY_TRUST_PROXY includes a broad trusted network; ensure only controlled reverse proxies can reach the application.');
      }
    }
  } else {
    errors.push('ENTRY_TRUST_PROXY must not be empty; use false to disable proxy trust.');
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
      host,
      catalogAdminHost,
      tenantHost,
      trustProxy,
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
