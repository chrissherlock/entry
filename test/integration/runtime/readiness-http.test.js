import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createApp } from '../../../src/app.js';
import { openOrMigrateCatalog } from '../../../src/models/catalog/migrate-to-catalog.js';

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
  const catalog = await openOrMigrateCatalog(catDir);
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
