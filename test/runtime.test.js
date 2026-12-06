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
  buildReadinessMiddleware,
  createGracefulShutdown,
  evaluateReadiness,
  redactSensitiveFields,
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

test('Phase 12: redactSensitiveFields strips secrets recursively and guards circular references', () => {
  const payload = {
    username: 'admin',
    password: 'super-secret-password',
    headers: {
      Authorization: 'Bearer ent_local_secret',
      Cookie: 'entry_session=abc123',
      'Content-Type': 'application/json',
    },
    nested: [{ apiKey: 'key-123', safe: true }],
  };
  payload.self = payload;

  const redacted = redactSensitiveFields(payload);
  assert.equal(redacted.username, 'admin');
  assert.equal(redacted.password, '[REDACTED]');
  assert.equal(redacted.headers.Authorization, '[REDACTED]');
  assert.equal(redacted.headers.Cookie, '[REDACTED]');
  assert.equal(redacted.headers['Content-Type'], 'application/json');
  assert.equal(redacted.nested[0].apiKey, '[REDACTED]');
  assert.equal(redacted.nested[0].safe, true);
  assert.equal(redacted.self, '[Circular]');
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
    catalog.closeAll();
    fs.rmSync(catDir, { recursive: true, force: true });
  }
});
