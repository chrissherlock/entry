import { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createApp } from '../../../src/app.js';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('#7 + #11: Express API enforces first-run setup, returns X-Request-Id, and serves admin diagnostics + idempotent mutations', async () => {
  const dir = makeTempDir('entry-http-phase0-');
  const dbPath = path.join(dir, 'ledger.db');
  const db = createDatabase(dbPath, { skipEnvInitialAdmin: true });
  bootstrapTestLocalErpIdentity(db);
  const app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Setup status reports setupRequired = true
    const statusRes = await fetch(`${baseUrl}/api/v1/auth/setup-status`);
    assert.equal(statusRes.status, 200);
    assert.ok(statusRes.headers.get('x-request-id'));
    const statusBody = await statusRes.json();
    assert.equal(statusBody.setupRequired, true);

    // 2. Login with admin/admin is blocked with 403 and includes requestId
    const blockedLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin' }),
    });
    assert.equal(blockedLogin.status, 403);
    const blockedBody = await blockedLogin.json();
    assert.ok(blockedBody.requestId);
    assert.equal(blockedBody.requestId, blockedLogin.headers.get('x-request-id'));

    // 3. Complete first-run setup via POST /api/v1/auth/setup
    const rawToken = fs.readFileSync(path.join(dir, '.first-run-setup-token'), 'utf8').trim();
    const setupRes = await fetch(`${baseUrl}/api/v1/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        setupToken: rawToken,
        username: 'chris.sherlock',
        givenName: 'Chris',
        familyName: 'Sherlock',
        password: 'StrongPassword#2026!',
      }),
    });
    assert.equal(setupRes.status, 201);
    const adminCookie = setupRes.headers.get('set-cookie').split(';')[0];

    // 4. Admin diagnostics endpoint returns the active logging destination and recent errors filtered by requestId
    const diagRes = await fetch(
      `${baseUrl}/api/v1/diagnostics?requestId=${encodeURIComponent(blockedBody.requestId)}`,
      { headers: { Cookie: adminCookie } }
    );
    assert.equal(diagRes.status, 200);
    const diagBody = await diagRes.json();
    assert.ok(diagBody.logging);
    assert.ok(['journald', 'files', 'console'].includes(diagBody.logging.destination));
    assert.ok(diagBody.recentErrors.some((e) => e.requestId === blockedBody.requestId));

    // 5. Sign in with operational duty to exercise idempotent fiscal-period task creation + replay + payload conflict
    const opsLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'chris.sherlock',
        password: 'StrongPassword#2026!',
        duty: 'operator',
      }),
    });
    assert.equal(opsLogin.status, 200);
    const opsCookie = opsLogin.headers.get('set-cookie').split(';')[0];

    const fpListRes = await fetch(`${baseUrl}/api/v1/fiscal-periods`, {
      headers: { Cookie: opsCookie },
    });
    assert.equal(fpListRes.status, 200);
    const fpList = await fpListRes.json();
    const firstPeriodId = fpList.periods[0].id;

    const idemKey = 'idem-period-task-001';
    const p1 = await fetch(`${baseUrl}/api/v1/fiscal-periods/${firstPeriodId}/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'Idempotency-Key': idemKey,
        Cookie: opsCookie,
      },
      body: JSON.stringify({ title: 'Verify Bank Statements', category: 'reconciliation' }),
    });
    assert.equal(p1.status, 201);
    const p1Body = await p1.json();

    const p2 = await fetch(`${baseUrl}/api/v1/fiscal-periods/${firstPeriodId}/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'Idempotency-Key': idemKey,
        Cookie: opsCookie,
      },
      body: JSON.stringify({ title: 'Verify Bank Statements', category: 'reconciliation' }),
    });
    assert.equal(p2.status, 201);
    assert.equal(p2.headers.get('idempotent-replayed'), 'true');
    const p2Body = await p2.json();
    assert.deepEqual(p2Body, p1Body);

    const pConflict = await fetch(`${baseUrl}/api/v1/fiscal-periods/${firstPeriodId}/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'Idempotency-Key': idemKey,
        Cookie: opsCookie,
      },
      body: JSON.stringify({ title: 'Different Payload Title', category: 'reconciliation' }),
    });
    assert.equal(pConflict.status, 422);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
