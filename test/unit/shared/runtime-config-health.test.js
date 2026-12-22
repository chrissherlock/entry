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

test('validateRuntimeConfig warns on unrestricted proxy trust and permits development security overrides', () => {
  const devAllowed = validateRuntimeConfig({
    NODE_ENV: 'development',
    PORT: '0',
    ENTRY_DISABLE_RATE_LIMIT: '1',
    ENTRY_DISABLE_AUTH_LOCKOUT: '1',
    ENTRY_TRUST_PROXY: 'true',
  });
  assert.equal(devAllowed.ok, true);
  assert.equal(devAllowed.config.port, 0);
  assert.equal(devAllowed.config.host, null);
  assert.equal(devAllowed.warnings.length, 1);
  assert.equal(Object.hasOwn(devAllowed.config, 'minPasswordLength'), false);

});

test('runtime listener configuration validates port and host and preserves ephemeral port semantics', () => {
  const defaults = validateRuntimeConfig({});
  assert.equal(defaults.ok, true);
  assert.equal(defaults.config.port, 3000);
  assert.equal(defaults.config.host, null);

  for (const [value, expected] of [['0', 0], ['1', 1], ['65535', 65535]]) {
    const result = validateRuntimeConfig({ PORT: value });
    assert.equal(result.ok, true, `PORT=${value} should be accepted`);
    assert.equal(result.config.port, expected);
  }

  for (const value of ['', ' ', '-1', '+1', '1.5', '3000x', '65536', 'NaN']) {
    const result = validateRuntimeConfig({ PORT: value });
    assert.equal(result.ok, false, `PORT=${JSON.stringify(value)} should be rejected`);
    assert.ok(result.errors.some((error) => error.includes('PORT')));
  }

  for (const host of ['localhost', '127.0.0.1', '::1', '0.0.0.0', 'entry.internal.example']) {
    const result = validateRuntimeConfig({ HOST: host });
    assert.equal(result.ok, true, `HOST=${host} should be accepted: ${result.errors.join('; ')}`);
    assert.equal(result.config.host, host);
  }

  for (const host of ['', 'bad host', 'https://localhost', 'localhost:3000', 'bad_name']) {
    const result = validateRuntimeConfig({ HOST: host });
    assert.equal(result.ok, false, `HOST=${JSON.stringify(host)} should be rejected`);
    assert.ok(result.errors.some((error) => error.includes('HOST')));
  }
});

test('runtime proxy trust accepts only explicit Express-safe forms and returns normalized values', () => {
  const validCases = [
    ['false', false],
    ['true', true],
    ['0', 0],
    ['1', 1],
    ['255', 255],
    ['127.0.0.1', '127.0.0.1'],
    ['192.168.1.0/24', '192.168.1.0/24'],
    ['::1', '::1'],
    ['fd00::/8', 'fd00::/8'],
    ['loopback', 'loopback'],
    ['loopback, 10.0.0.0/8', 'loopback,10.0.0.0/8'],
    ['linklocal,uniquelocal', 'linklocal,uniquelocal'],
  ];

  for (const [value, expected] of validCases) {
    const result = validateRuntimeConfig({ NODE_ENV: 'production', ENTRY_TRUST_PROXY: value });
    assert.equal(result.ok, true, `ENTRY_TRUST_PROXY=${JSON.stringify(value)} should be accepted: ${result.errors.join('; ')}`);
    assert.equal(result.config.trustProxy, expected);
  }

  const defaultConfig = validateRuntimeConfig({});
  assert.equal(defaultConfig.ok, true);
  assert.equal(defaultConfig.config.trustProxy, false);

  const broadTrust = validateRuntimeConfig({ ENTRY_TRUST_PROXY: 'true' });
  assert.equal(broadTrust.ok, true);
  assert.equal(broadTrust.config.trustProxy, true);
  assert.ok(broadTrust.warnings.some((warning) => /any source/i.test(warning)));

  const broadSubnet = validateRuntimeConfig({ ENTRY_TRUST_PROXY: '10.0.0.0/8' });
  assert.equal(broadSubnet.ok, true);
  assert.ok(broadSubnet.warnings.some((warning) => /broad trusted network/i.test(warning)));

  const invalidValues = [
    '',
    '*',
    'maybe',
    'localhost',
    '256.1.1.1',
    '10.0.0.0/33',
    '2001:db8::/129',
    '10.0.0.0/not-a-prefix',
    '256',
    '1.5',
    'loopback,',
    ',loopback',
    'loopback,,10.0.0.0/8',
  ];
  for (const value of invalidValues) {
    const result = validateRuntimeConfig({ ENTRY_TRUST_PROXY: value });
    assert.equal(result.ok, false, `ENTRY_TRUST_PROXY=${JSON.stringify(value)} should be rejected`);
    assert.ok(result.errors.some((error) => /ENTRY_TRUST_PROXY/.test(error)));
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

test('runtime mode is explicit and production security opt-outs are parsed fail-closed', () => {
  assert.equal(validateRuntimeConfig({}).config.nodeEnv, 'development');
  for (const mode of ['development', 'test', 'production', ' PRODUCTION ']) {
    const result = validateRuntimeConfig({ NODE_ENV: mode });
    assert.equal(result.ok, true, `NODE_ENV=${mode} should be supported`);
  }
  for (const mode of ['', 'prod', 'staging', 'production-like']) {
    const result = validateRuntimeConfig({ NODE_ENV: mode });
    assert.equal(result.ok, false, `NODE_ENV=${JSON.stringify(mode)} should be rejected`);
    assert.ok(result.errors.some((error) => error.includes('NODE_ENV')));
  }

  const enabledValues = ['1', 'true', 'TRUE', ' yes ', 'on'];
  for (const value of enabledValues) {
    const rate = validateRuntimeConfig({ NODE_ENV: 'production', ENTRY_DISABLE_RATE_LIMIT: value });
    assert.equal(rate.ok, false, `rate-limit bypass ${JSON.stringify(value)} must be rejected in production`);
    assert.equal(rate.config.disableRateLimit, true);

    const lockout = validateRuntimeConfig({ NODE_ENV: 'production', ENTRY_DISABLE_AUTH_LOCKOUT: value });
    assert.equal(lockout.ok, false, `auth-lockout bypass ${JSON.stringify(value)} must be rejected in production`);
    assert.equal(lockout.config.disableAuthLockout, true);
  }

  const disabledValues = ['0', 'false', 'FALSE', ' no ', 'off'];
  for (const value of disabledValues) {
    const result = validateRuntimeConfig({
      NODE_ENV: 'production',
      ENTRY_DISABLE_RATE_LIMIT: value,
      ENTRY_DISABLE_AUTH_LOCKOUT: value,
    });
    assert.equal(result.ok, true, `disabled value ${JSON.stringify(value)} should be safe in production`);
    assert.equal(result.config.disableRateLimit, false);
    assert.equal(result.config.disableAuthLockout, false);
  }

  for (const value of ['', 'maybe', '2', 'enabled']) {
    const result = validateRuntimeConfig({
      NODE_ENV: 'development',
      ENTRY_DISABLE_RATE_LIMIT: value,
    });
    assert.equal(result.ok, false, `ambiguous opt-out ${JSON.stringify(value)} should be rejected`);
    assert.ok(result.errors.some((error) => error.includes('ENTRY_DISABLE_RATE_LIMIT')));
  }

  const developmentOverride = validateRuntimeConfig({
    NODE_ENV: 'development',
    ENTRY_DISABLE_RATE_LIMIT: 'yes',
    ENTRY_DISABLE_AUTH_LOCKOUT: 'on',
  });
  assert.equal(developmentOverride.ok, true);
  assert.equal(developmentOverride.config.disableRateLimit, true);
  assert.equal(developmentOverride.config.disableAuthLockout, true);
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
