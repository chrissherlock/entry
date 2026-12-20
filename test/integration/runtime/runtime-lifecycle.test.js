import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { buildReadinessMiddleware, createGracefulShutdown, evaluateReadiness } from '../../../src/runtime.js';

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
