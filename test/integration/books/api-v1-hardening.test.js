import { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';\nimport { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';\nimport test from 'node:test';
import express from 'express';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createApp } from '../../../src/app.js';
import { createIdempotencyMiddleware } from '../../../src/middleware/idempotency.js';

const ADMIN_CREDENTIALS = { username: 'admin', password: 'admin' };
const OPERATOR_CREDENTIALS = { username: 'admin', password: 'admin', duty: 'operator' };
const TOKEN_ENDPOINT = '/api/v1/tokens';

function createTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-p7-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const db = createDatabase(dbPath, { seedDefaultAdmin: true });\nbootstrapTestLocalErpIdentity(db);\nbootstrapTestLocalErpIdentity(db);
  return {
    db,
    cleanup() {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function startServer(app) {
  return await new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function closeServer(server) {
  await new Promise((resolve) => server.close(resolve));
}

function extractCookie(res) {
  const raw = res.headers.get('set-cookie') || '';
  return raw.split(';')[0];
}

async function loginAs(baseUrl, credentials) {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify(credentials),
  });
  assert.equal(res.status, 200, `Login failed with status ${res.status}`);
  const body = await res.json();
  return { cookie: extractCookie(res), user: body.user || body };
}

test('Phase 7: Scoped service tokens authenticate, enforce scopes, and support revocation', async () => {
  const { db, cleanup } = createTempDb();
  const app = createApp(db, { disableRateLimit: true });
  const { server, baseUrl } = await startServer(app);

  try {
    async function mintReadOnlyToken(credentials) {
      const { cookie, user } = await loginAs(baseUrl, credentials);
      const authHeaders = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: cookie,
      };

      let heldPerms = Array.isArray(user?.permissions) ? user.permissions : [];
      if (heldPerms.length === 0) {
        const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: cookie } });
        if (meRes.status === 200) {
          const meBody = await meRes.json();
          heldPerms = Array.isArray(meBody.user?.permissions)
            ? meBody.user.permissions
            : Array.isArray(meBody.permissions)
              ? meBody.permissions
              : [];
        }
      }

      const readPerm =
        heldPerms.find((p) => p.endsWith('.view') || p.endsWith('.read')) ||
        heldPerms[0];
      assert.ok(readPerm, 'Expected logged-in user to hold at least one permission');

      const createRes = await fetch(`${baseUrl}${TOKEN_ENDPOINT}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          name: 'read-only-ci',
          reason: 'CI service token is required to verify scoped read-only authentication.',
          permissions: [readPerm],
        }),
      });
      return { createRes, authHeaders };
    }

    let { createRes: createTokenRes, authHeaders } = await mintReadOnlyToken(OPERATOR_CREDENTIALS);
    if (createTokenRes.status === 403) {
      ({ createRes: createTokenRes, authHeaders } = await mintReadOnlyToken(ADMIN_CREDENTIALS));
    }

    assert.equal(createTokenRes.status, 201, `Token creation failed: ${await createTokenRes.clone().text()}`);
    const createdPayload = await createTokenRes.json();
    const rawToken =
      createdPayload.token ||
      createdPayload.secret ||
      createdPayload.plainToken ||
      createdPayload.apiToken;
    const tokenId = createdPayload.id || createdPayload.tokenRecord?.id || createdPayload.record?.id;
    assert.ok(rawToken, 'Expected newly created service token secret in response');

    const bearerHeaders = { Authorization: `Bearer ${rawToken}` };
    const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, { headers: bearerHeaders });
    assert.equal(meRes.status, 200);

    // Scope check: read-only token must not be allowed to create an account
    const forbiddenWriteRes = await fetch(`${baseUrl}/api/v1/accounts`, {
      method: 'POST',
      headers: { ...bearerHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '1999', name: 'Blocked Account', type: 'Asset' }),
    });
    assert.ok(
      forbiddenWriteRes.status === 401 || forbiddenWriteRes.status === 403,
      `Expected 401/403 for insufficient token scope, got ${forbiddenWriteRes.status}`
    );

    if (tokenId) {
      const revokeRes = await fetch(`${baseUrl}${TOKEN_ENDPOINT}/${tokenId}`, {
        method: 'DELETE',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Revoke the test service token after scope assertions.' }),
      });
      assert.ok(revokeRes.status === 200 || revokeRes.status === 204);

      const afterRevokeRes = await fetch(`${baseUrl}/api/v1/auth/me`, { headers: bearerHeaders });
      assert.equal(afterRevokeRes.status, 401);
    }
  } finally {
    await closeServer(server);
    cleanup();
  }
});

test('Phase 7: Idempotency-Key replays matching payloads and rejects payload mismatches', async () => {
  const { db, cleanup } = createTempDb();
  const app = createApp(db, { disableRateLimit: true });
  const { server, baseUrl } = await startServer(app);

  try {
    const { cookie } = await loginAs(baseUrl, OPERATOR_CREDENTIALS);
    const key = 'idem-phase7-dept-001';
    const headers = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
      Cookie: cookie,
      'Idempotency-Key': key,
    };

    const firstRes = await fetch(`${baseUrl}/api/v1/departments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Operations' }),
    });
    assert.equal(firstRes.status, 201, `Create department failed: ${await firstRes.clone().text()}`);
    const firstBody = await firstRes.json();
    assert.equal(firstRes.headers.get('idempotent-replayed'), null);

    // Identical replay returns same response with Idempotent-Replayed: true
    const replayRes = await fetch(`${baseUrl}/api/v1/departments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Operations' }),
    });
    assert.equal(replayRes.status, 201);
    assert.equal(replayRes.headers.get('idempotent-replayed'), 'true');
    const replayBody = await replayRes.json();
    assert.deepEqual(replayBody, firstBody);

    // Same key with different payload is rejected with 422
    const conflictRes = await fetch(`${baseUrl}/api/v1/departments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Different Department' }),
    });
    assert.equal(conflictRes.status, 422);

    // Overlong key (> 255 chars) is rejected with 400
    const badKeyRes = await fetch(`${baseUrl}/api/v1/departments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: cookie,
        'Idempotency-Key': 'a'.repeat(256),
      },
      body: JSON.stringify({ name: 'Bad Key Dept' }),
    });
    assert.equal(badKeyRes.status, 400);
  } finally {
    await closeServer(server);
    cleanup();
  }
});

test('Phase 7: concurrent identical idempotent requests execute the mutation once', async () => {
  const { db, cleanup } = createTempDb();
  db.exec('CREATE TABLE idempotency_race_effects (id INTEGER PRIMARY KEY, value TEXT NOT NULL);');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 77 };
    next();
  });
  app.use(createIdempotencyMiddleware({
    resolveDb: () => db,
    resolveActor: (req) => req.user,
  }));
  app.post('/api/v1/test-idempotency-race', async (req, res) => {
    // Keep the first transaction open while the duplicate request arrives.
    await new Promise((resolve) => setTimeout(resolve, 40));
    db.prepare('INSERT INTO idempotency_race_effects (value) VALUES (?)').run(req.body.value);
    res.status(201).json({ accepted: true, value: req.body.value });
  });
  const { server, baseUrl } = await startServer(app);

  try {
    const headers = {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'concurrent-operation-001',
    };
    const [first, second] = await Promise.all([
      fetch(`${baseUrl}/api/v1/test-idempotency-race`, {
        method: 'POST', headers, body: JSON.stringify({ value: 'same-operation' }),
      }),
      fetch(`${baseUrl}/api/v1/test-idempotency-race`, {
        method: 'POST', headers, body: JSON.stringify({ value: 'same-operation' }),
      }),
    ]);
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    const replayCount = [first, second].filter((response) => response.headers.get('idempotent-replayed') === 'true').length;
    assert.equal(replayCount, 1, 'exactly one concurrent request must replay the committed result');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM idempotency_race_effects').get().count, 1);
  } finally {
    await closeServer(server);
    cleanup();
  }
});

test('Phase 7: Compact mutation responses by default and nested state on opt-in', async () => {
  const { db, cleanup } = createTempDb();
  const app = createApp(db, { disableRateLimit: true });
  const { server, baseUrl } = await startServer(app);

  try {
    const { cookie } = await loginAs(baseUrl, OPERATOR_CREDENTIALS);
    const headers = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
      Cookie: cookie,
    };

    // Default mutation omits full ledger state
    const compactRes = await fetch(`${baseUrl}/api/v1/departments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Compact Dept' }),
    });
    assert.equal(compactRes.status, 201, `Create department failed: ${await compactRes.clone().text()}`);
    const compactBody = await compactRes.json();
    assert.equal(compactBody.state, undefined);
    assert.equal(compactBody.accounts, undefined);
    assert.equal(compactBody.totals, undefined);

    // Query opt-in nests full state under `state`
    const queryOptInRes = await fetch(`${baseUrl}/api/v1/departments?include=state`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Query State Dept' }),
    });
    assert.equal(queryOptInRes.status, 201);
    const queryOptInBody = await queryOptInRes.json();
    assert.ok(queryOptInBody.state && typeof queryOptInBody.state === 'object');
    assert.ok(Array.isArray(queryOptInBody.state.accounts));

    // Header opt-in nests full state under `state`
    const headerOptInRes = await fetch(`${baseUrl}/api/v1/departments`, {
      method: 'POST',
      headers: { ...headers, 'X-Entry-Include': 'state' },
      body: JSON.stringify({ name: 'Header State Dept' }),
    });
    assert.equal(headerOptInRes.status, 201);
    const headerOptInBody = await headerOptInRes.json();
    assert.ok(headerOptInBody.state && typeof headerOptInBody.state === 'object');
  } finally {
    await closeServer(server);
    cleanup();
  }
});

test('Phase 7: Security headers, proxy hygiene, and rate limiters behave as configured', async () => {
  const { db, cleanup } = createTempDb();
  const app = createApp(db, {
    trustProxy: false,
    rateLimit: {
      readWindowMs: 60_000,
      readMax: 2,
      writeWindowMs: 60_000,
      writeMax: 20,
      authWindowMs: 60_000,
      authMax: 20,
    },
  });
  const { server, baseUrl } = await startServer(app);

  try {
    const first = await fetch(`${baseUrl}/api/v1/state`);
    assert.equal(first.headers.get('x-powered-by'), null);
    assert.equal(first.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(first.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.equal(first.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(first.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.ok(first.headers.get('content-security-policy'));
    assert.equal(first.headers.get('strict-transport-security'), null);

    await fetch(`${baseUrl}/api/v1/state`, {
      headers: { 'X-Forwarded-For': '198.51.100.10' },
    });
    const limited = await fetch(`${baseUrl}/api/v1/state`, {
      headers: { 'X-Forwarded-For': '203.0.113.20' },
    });
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get('retry-after'));
  } finally {
    await closeServer(server);
    cleanup();
  }
});
