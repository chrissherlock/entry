import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLivenessMiddleware, buildReadinessMiddleware, evaluateReadiness, validateRuntimeConfig } from '../../../src/runtime.js';

test('Phase 12: validateRuntimeConfig accepts safe defaults and rejects unsafe production flags', () => {
  const ok = validateRuntimeConfig({ NODE_ENV: 'production', PORT: '3000', ENTRY_TRUST_PROXY: '1' });
  assert.equal(ok.ok, true);
  assert.equal(ok.errors.length, 0);
  assert.equal(ok.warnings.length, 0);

  const badProd = validateRuntimeConfig({
    NODE_ENV: 'production',
    PORT: '99999',
    ENTRY_DISABLE_RATE_LIMIT: '1',
    ENTRY_DISABLE_AUTH_LOCKOUT: '1',
    ENTRY_TRUST_PROXY: 'true',
  });
  assert.equal(badProd.ok, false);
  assert.ok(badProd.errors.some((e) => /PORT/i.test(e)));
  assert.ok(badProd.errors.some((e) => /ENTRY_DISABLE_RATE_LIMIT/i.test(e)));
  assert.ok(badProd.errors.some((e) => /ENTRY_DISABLE_AUTH_LOCKOUT/i.test(e)));
  assert.ok(badProd.warnings.some((w) => /ENTRY_TRUST_PROXY/i.test(w)));
});

test('validateRuntimeConfig enforces password length bounds, wildcard proxy warning, and dev overrides', () => {
  const devAllowed = validateRuntimeConfig({
    NODE_ENV: 'development',
    PORT: '0',
    ENTRY_MIN_PASSWORD_LENGTH: '12',
    ENTRY_DISABLE_RATE_LIMIT: '1',
    ENTRY_DISABLE_AUTH_LOCKOUT: '1',
    ENTRY_TRUST_PROXY: '*',
  });
  assert.equal(devAllowed.ok, true);
  assert.equal(devAllowed.config.port, 0);
  assert.equal(devAllowed.config.minPasswordLength, 12);
  assert.equal(devAllowed.warnings.length, 1);

  for (const invalidLen of ['7', '65', '12.5', 'abc']) {
    const res = validateRuntimeConfig({ ENTRY_MIN_PASSWORD_LENGTH: invalidLen });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => /ENTRY_MIN_PASSWORD_LENGTH/i.test(e)));
  }
});

test('runtime configuration validates trace limits and returns one shared typed configuration', () => {
  const defaults = validateRuntimeConfig({});
  assert.equal(defaults.ok, true);
  assert.deepEqual(defaults.config.tracing, {
    maxTraces: 1000,
    maxEventsPerTrace: 250,
    storeMaxTraces: 10000,
    retentionDays: 30,
    maxQueuedEvents: 5000,
  });

  const configured = validateRuntimeConfig({
    ENTRY_TRACE_MAX_TRACES: '2500',
    ENTRY_TRACE_MAX_EVENTS: '400',
    ENTRY_TRACE_STORE_MAX_TRACES: '25000',
    ENTRY_TRACE_RETENTION_DAYS: '90',
    ENTRY_TRACE_MAX_QUEUED_EVENTS: '8000',
  });
  assert.equal(configured.ok, true);
  assert.deepEqual(configured.config.tracing, {
    maxTraces: 2500,
    maxEventsPerTrace: 400,
    storeMaxTraces: 25000,
    retentionDays: 90,
    maxQueuedEvents: 8000,
  });

  const upperBounds = validateRuntimeConfig({
    ENTRY_TRACE_MAX_TRACES: '100000',
    ENTRY_TRACE_MAX_EVENTS: '10000',
    ENTRY_TRACE_STORE_MAX_TRACES: '1000000',
    ENTRY_TRACE_RETENTION_DAYS: '3650',
    ENTRY_TRACE_MAX_QUEUED_EVENTS: '100000',
  });
  assert.equal(upperBounds.ok, true);
  assert.deepEqual(upperBounds.config.tracing, {
    maxTraces: 100000,
    maxEventsPerTrace: 10000,
    storeMaxTraces: 1000000,
    retentionDays: 3650,
    maxQueuedEvents: 100000,
  });

  const invalidCases = [
    ['ENTRY_TRACE_MAX_TRACES', '0'],
    ['ENTRY_TRACE_MAX_TRACES', '-1'],
    ['ENTRY_TRACE_MAX_TRACES', '1.5'],
    ['ENTRY_TRACE_MAX_TRACES', 'many'],
    ['ENTRY_TRACE_MAX_TRACES', '100001'],
    ['ENTRY_TRACE_MAX_EVENTS', '0'],
    ['ENTRY_TRACE_MAX_EVENTS', '-1'],
    ['ENTRY_TRACE_MAX_EVENTS', '2.5'],
    ['ENTRY_TRACE_MAX_EVENTS', 'x'],
    ['ENTRY_TRACE_MAX_EVENTS', '10001'],
    ['ENTRY_TRACE_STORE_MAX_TRACES', '0'],
    ['ENTRY_TRACE_STORE_MAX_TRACES', '-2'],
    ['ENTRY_TRACE_STORE_MAX_TRACES', '3.1'],
    ['ENTRY_TRACE_STORE_MAX_TRACES', 'nope'],
    ['ENTRY_TRACE_STORE_MAX_TRACES', '1000001'],
    ['ENTRY_TRACE_RETENTION_DAYS', '0'],
    ['ENTRY_TRACE_RETENTION_DAYS', '-1'],
    ['ENTRY_TRACE_RETENTION_DAYS', '1.2'],
    ['ENTRY_TRACE_RETENTION_DAYS', 'NaN'],
    ['ENTRY_TRACE_RETENTION_DAYS', '3651'],
    ['ENTRY_TRACE_MAX_QUEUED_EVENTS', '0'],
    ['ENTRY_TRACE_MAX_QUEUED_EVENTS', '-1'],
    ['ENTRY_TRACE_MAX_QUEUED_EVENTS', '1.25'],
    ['ENTRY_TRACE_MAX_QUEUED_EVENTS', 'invalid'],
    ['ENTRY_TRACE_MAX_QUEUED_EVENTS', '100001'],
  ];
  for (const [name, value] of invalidCases) {
    const result = validateRuntimeConfig({ [name]: value });
    assert.equal(result.ok, false, `${name}=${value} should fail validation`);
    assert.ok(result.errors.some((error) => error.includes(name)), `${name} should be named in its diagnostic`);
  }
});

test('buildLivenessMiddleware returns 200 live status with Cache-Control: no-store', () => {
  const middleware = buildLivenessMiddleware();
  const headers = {};
  let statusCode = null;
  let body = null;
  const mockRes = {
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
    },
  };

  middleware({}, mockRes);
  assert.equal(statusCode, 200);
  assert.equal(headers['cache-control'], 'no-store');
  assert.equal(body.ok, true);
  assert.equal(body.status, 'live');
  assert.equal(typeof body.uptimeSeconds, 'number');
  assert.ok(typeof body.timestamp === 'string' && body.timestamp.length > 0);
});

test('evaluateReadiness covers single-system targeting, archived/missing slugs, and degraded multi-DB status', () => {
  const okDb = { prepare: () => ({ get: () => ({ ok: 1 }) }) };
  const brokenDb = {
    prepare: () => ({
      get: () => {
        throw new Error('disk I/O error');
      },
    }),
  };

  const systems = [
    { slug: 'alpha', isArchived: false },
    { slug: 'beta', isArchived: false },
    { slug: 'gamma', isArchived: false },
    { slug: 'old-co', isArchived: true },
  ];

  const mockCatalog = {
    catalogDb: okDb,
    listSystems: ({ includeArchived } = {}) =>
      includeArchived ? systems : systems.filter((s) => !s.isArchived),
    getSystemBySlug: (slug) => systems.find((s) => s.slug === slug) || null,
    getSystemContext: (slug) => ({ db: slug === 'beta' ? brokenDb : okDb }),
  };

  // 1. Targeted healthy system
  const singleOk = evaluateReadiness({ catalog: mockCatalog, systemSlug: 'alpha' });
  assert.equal(singleOk.ok, true);
  assert.equal(singleOk.status, 'ready');
  assert.deepEqual(singleOk.checks.system, { slug: 'alpha', status: 'ok' });

  // 2. Targeted unhealthy system -> unready
  const singleBroken = evaluateReadiness({ catalog: mockCatalog, systemSlug: 'beta' });
  assert.equal(singleBroken.ok, false);
  assert.equal(singleBroken.status, 'unready');
  assert.deepEqual(singleBroken.checks.system, { slug: 'beta', status: 'unavailable' });

  // 3. Targeted archived or missing system -> not_found + 503 via middleware
  for (const missingSlug of ['old-co', 'does-not-exist']) {
    let statusCode = null;
    let payload = null;
    const middleware = buildReadinessMiddleware({ catalog: mockCatalog });
    middleware(
      { query: { system: missingSlug } },
      {
        setHeader() {},
        status(code) {
          statusCode = code;
          return this;
        },
        json(data) {
          payload = data;
        },
      }
    );
    assert.equal(statusCode, 503);
    assert.equal(payload.ok, false);
    assert.equal(payload.status, 'unready');
    assert.deepEqual(payload.checks.system, { slug: missingSlug, status: 'not_found' });
  }

  // 4. Multi-system probe with one broken tenant -> degraded (still ok: true) + bounded probe count
  const degraded = evaluateReadiness({ catalog: mockCatalog, maxSystemsToProbe: 2 });
  assert.equal(degraded.ok, true);
  assert.equal(degraded.status, 'degraded');
  assert.deepEqual(degraded.checks.systems, {
    total: 3,
    checked: 2,
    healthy: 1,
    degraded: 1,
    degradedSlugs: ['beta'],
  });
});
