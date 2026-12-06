import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../src/models/ledger/db.js';
import { createApp } from '../src/app.js';
import { validatePasswordPolicy } from '../src/models/auth/password-policy.js';

function createTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-p9-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const db = createDatabase(dbPath, { seedDefaultAdmin: true });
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

test('Phase 9: Password policy enforces bounds, rejects username reuse, and blocks common passwords', () => {
  assert.equal(validatePasswordPolicy('').valid, false);
  assert.equal(validatePasswordPolicy('short').valid, false);
  assert.equal(validatePasswordPolicy('a'.repeat(129)).valid, false);
  assert.equal(validatePasswordPolicy('password123').valid, false);
  assert.equal(validatePasswordPolicy('alice_smith', { username: 'alice_smith' }).valid, false);
  assert.equal(validatePasswordPolicy('Correct-Horse-99!', { username: 'alice' }).valid, true);
});

test('Phase 9: Auth endpoints emit Cache-Control: no-store and enforce login lockout', async () => {
  const { db, cleanup } = createTempDb();
  const app = createApp(db, {
    disableRateLimit: true,
    authLockout: { maxAttempts: 3, lockoutMs: 60_000 },
  });
  const { server, baseUrl } = await startServer(app);

  try {
    const loginHeaders = { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' };

    for (let i = 0; i < 3; i += 1) {
      const failRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: loginHeaders,
        body: JSON.stringify({ username: 'admin', password: 'wrong-password' }),
      });
      assert.equal(failRes.status, 401);
      assert.equal(failRes.headers.get('cache-control'), 'no-store');
      assert.equal(failRes.headers.get('pragma'), 'no-cache');
    }

    // 4th attempt for same username/IP is locked out with 429 + Retry-After
    const lockedRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: loginHeaders,
      body: JSON.stringify({ username: 'admin', password: 'admin' }),
    });
    assert.equal(lockedRes.status, 429);
    assert.ok(lockedRes.headers.get('retry-after'));

    // A different username is not locked out by admin's failed attempts
    const otherUserRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: loginHeaders,
      body: JSON.stringify({ username: 'other_user', password: 'wrong-password' }),
    });
    assert.equal(otherUserRes.status, 401);
  } finally {
    await closeServer(server);
    cleanup();
  }
});

test('Phase 9: System hardening settings persist with bounds and enforce live password policy', async () => {
  const { db, cleanup } = createTempDb();
  const app = createApp(db, { disableRateLimit: true, disableAuthLockout: true });
  const { server, baseUrl } = await startServer(app);

  try {
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ username: 'admin', password: 'admin' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
    const headers = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
      Cookie: cookie,
    };

    // Out-of-bounds hardening rule is rejected
    const badRes = await fetch(`${baseUrl}/api/v1/system-settings`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ minPasswordLength: 4 }),
    });
    assert.equal(badRes.status, 400);

    // Raise minimum password length to 12
    const updateRes = await fetch(`${baseUrl}/api/v1/system-settings`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        minPasswordLength: 12,
        rejectCommonPasswords: true,
        loginMaxAttempts: 4,
        loginLockoutMinutes: 20,
      }),
    });
    assert.equal(updateRes.status, 200);
    const updated = await updateRes.json();
    assert.equal(updated.systemSettings.minPasswordLength, 12);
    assert.equal(updated.systemSettings.loginMaxAttempts, 4);
    assert.equal(updated.systemSettings.loginLockoutMinutes, 20);

    // Creating a user with a 10-char password fails against the 12-char policy
    const shortPwRes = await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        username: 'policy_tester',
        givenName: 'Policy',
        familyName: 'Tester',
        password: 'TenChar!99',
        role: 'bookkeeper',
      }),
    });
    assert.equal(shortPwRes.status, 400);

    // Common password is also rejected
    const weakPwRes = await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        username: 'policy_tester',
        givenName: 'Policy',
        familyName: 'Tester',
        password: 'password123',
        role: 'bookkeeper',
      }),
    });
    assert.equal(weakPwRes.status, 400);

    // Compliant 12+ char password succeeds
    const okRes = await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        username: 'policy_tester',
        givenName: 'Policy',
        familyName: 'Tester',
        password: 'Strong-Ledger-2026!',
        role: 'bookkeeper',
      }),
    });
    assert.equal(okRes.status, 201);
  } finally {
    await closeServer(server);
    cleanup();
  }
});
