import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../src/models/ledger/db.js';
import { createApp } from '../src/app.js';
import { openOrMigrateCatalog } from '../src/models/catalog/migrate-to-catalog.js';
import {
  buildLivenessMiddleware,
  buildReadinessMiddleware,
  createGracefulShutdown,
  evaluateReadiness,
  validateRuntimeConfig,
} from '../src/runtime.js';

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

test('Phase 12: evaluateReadiness and createGracefulShutdown coordinate DB and HTTP lifecycle', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-p12-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const db = createDatabase(dbPath);

  const server = http.createServer((req, res) => {
    const middleware = buildReadinessMiddleware({ db });
    const mockRes = {
      statusCode: 200,
      setHeader: (k, v) => res.setHeader(k, v),
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        res.writeHead(this.statusCode, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      },
    };
    middleware(req, mockRes);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const liveRes = await fetch(`http://127.0.0.1:${port}/readyz`);
    assert.equal(liveRes.status, 200);
    assert.equal(liveRes.headers.get('cache-control'), 'no-store');
    const body = await liveRes.json();
    assert.equal(body.ok, true);
    assert.equal(body.checks.database, 'ok');

    const shutdown = createGracefulShutdown({ server, db, timeoutMs: 2000 });
    const [first, second] = await Promise.all([shutdown('SIGTERM'), shutdown('SIGINT')]);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);

    const afterClose = evaluateReadiness({ db });
    assert.equal(afterClose.ok, false);
    assert.equal(afterClose.checks.database, 'unavailable');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 12: GET /readyz through createApp supports raw DB and catalog with security headers', async () => {
  const startServer = (app) =>
    new Promise((resolve) => {
      const server = app.listen(0, '127.0.0.1', () => resolve(server));
    });
  const closeServer = (server) =>
    new Promise((resolve) => server.close(() => resolve()));

  // 1. Raw SQLite DB mode
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-readyz-db-'));
  const db = createDatabase(path.join(dbDir, 'test.sqlite'));
  const dbServer = await startServer(createApp(db));
  try {
    const { port } = dbServer.address();
    const res = await fetch(`http://127.0.0.1:${port}/readyz`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.status, 'ready');
    assert.equal(body.checks.database, 'ok');
    assert.equal(body.checks.catalog, undefined);
  } finally {
    await closeServer(dbServer);
    db.close();
    fs.rmSync(dbDir, { recursive: true, force: true });
  }

  // 2. Multi-system catalog mode
  const catDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-readyz-cat-'));
  const catalog = openOrMigrateCatalog(catDir);
  const catServer = await startServer(createApp(catalog));
  try {
    const { port } = catServer.address();
    const res = await fetch(`http://127.0.0.1:${port}/readyz`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.status, 'ready');
    assert.equal(body.checks.catalog, 'ok');
    assert.equal(body.checks.database, undefined);
  } finally {
    await closeServer(catServer);
    await catalog.closeAll();
    fs.rmSync(catDir, { recursive: true, force: true });
  }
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

test('createGracefulShutdown awaits asynchronous catalog storage cleanup', async () => {
  let released = false;
  const shutdown = createGracefulShutdown({
    catalog: {
      async closeAll() {
        await new Promise((resolve) => setImmediate(resolve));
        released = true;
      },
    },
    timeoutMs: 1000,
  });
  const result = await shutdown('SIGTERM');
  assert.equal(result.ok, true);
  assert.equal(released, true);
});

test('createGracefulShutdown invokes app/catalog close hooks and enforces timeout fallback', async () => {
  // 1. Closes app + catalog cleanly without an HTTP server, surviving a failing close hook
  let appClosed = false;
  let catalogClosed = false;
  let exitCall = null;

  const cleanShutdown = createGracefulShutdown({
    app: {
      closeAll() {
        appClosed = true;
        throw new Error('non-fatal close error');
      },
    },
    catalog: {
      closeAll() {
        catalogClosed = true;
      },
    },
    timeoutMs: 1000,
    onExit(code, signal) {
      exitCall = { code, signal };
    },
  });

  const cleanResult = await cleanShutdown('SIGTERM');
  assert.deepEqual(cleanResult, { ok: true, timedOut: false, signal: 'SIGTERM' });
  assert.equal(appClosed, true);
  assert.equal(catalogClosed, true);
  assert.deepEqual(exitCall, { code: 0, signal: 'SIGTERM' });

  // 2. Timeout path when server.close never invokes its callback
  let timedOutExit = null;
  const hangingServer = {
    close() {
      // Intentionally never calls callback
    },
  };
  const timeoutShutdown = createGracefulShutdown({
    server: hangingServer,
    timeoutMs: 30,
    onExit(code, signal) {
      timedOutExit = { code, signal };
    },
  });

  const timeoutResult = await timeoutShutdown('SIGINT');
  assert.deepEqual(timeoutResult, { ok: false, timedOut: true, signal: 'SIGINT' });
  assert.deepEqual(timedOutExit, { code: 1, signal: 'SIGINT' });
});
