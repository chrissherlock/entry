import { bootstrapTestLocalErpIdentity } from '../../helpers/local-erp-identity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { LedgerError } from '../../../src/models/ledger/ledger.js';
import { createAuth, hashPassword, verifyPassword } from '../../../src/models/auth/auth.js';
import { createApp } from '../../../src/app.js';
import { extractCookieHeader, startHttpServer } from '../../helpers/http.js';

test('auth hashes passwords with scrypt, supports login/logout, and shares books across users', async () => {
  const hashA = hashPassword('correct-horse-battery');
  const hashB = hashPassword('correct-horse-battery');
  assert.notEqual(hashA, hashB); // unique random salt per hash
  assert.equal(verifyPassword('correct-horse-battery', hashA), true);
  assert.equal(verifyPassword('wrong-password', hashA), false);

  let db = null;
  let app = null;
  let server = null;
  try {
    db = createDatabase(':memory:', { seedDefaultAdmin: true });
    bootstrapTestLocalErpIdentity(db);
  const auth = createAuth(db);
  assert.equal(auth.hasUsers(), true); // seeded with default admin account

  // Default admin/admin account works out of the box and is flagged with hasDefaultPassword
  const defaultAdminLogin = auth.login({ username: 'admin', password: 'admin' });
  assert.equal(defaultAdminLogin.user.username, 'admin');
  assert.equal(defaultAdminLogin.user.role, 'admin');
  assert.equal(defaultAdminLogin.user.hasDefaultPassword, true);
  auth.logout(defaultAdminLogin.token);

  const reg = auth.register({
    username: 'chris@example.com',
    displayName: 'Chris',
    password: 'Ledger-Pass-91!',
  });
  assert.equal(auth.hasUsers(), true);
  assert.equal(reg.user.role, 'bookkeeper');
  assert.equal(auth.getSessionUser(reg.token)?.username, 'chris@example.com');

  // Case-insensitive duplicate rejected
  assert.throws(
    () => auth.register({ username: 'CHRIS@example.com', password: 'Ledger-Pass-91!' }),
    (err) => err instanceof LedgerError && err.status === 409
  );

  // Wrong password rejected with 401
  assert.throws(
    () => auth.login({ username: 'chris@example.com', password: 'nope' }),
    (err) => err instanceof LedgerError && err.status === 401
  );

  // Logout invalidates session
  auth.logout(reg.token);
  assert.equal(auth.getSessionUser(reg.token), null);

  // HTTP flow: user1 creates a system, user2 logs in and sees the same shared system
    app = createApp(db);
    server = await startHttpServer(app);

    const base = server.baseUrl;

    const loginRes = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin' }),
    });
    assert.equal(loginRes.status, 200);
    const user1Cookie = extractCookieHeader(loginRes);

    await fetch(`${base}/api/v1/ledgers?include=state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: user1Cookie },
      body: JSON.stringify({ name: 'Shared Family Books' }),
    });

    // Admin creates a second user, who logs in and sees the same shared system
    const createUser2 = await fetch(`${base}/api/v1/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: user1Cookie },
      body: JSON.stringify({ username: 'partner', password: 'password456', role: 'user' }),
    });
    assert.equal(createUser2.status, 201);

    const user2Login = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'partner', password: 'password456' }),
    });
    assert.equal(user2Login.status, 200);
    const user2Cookie = extractCookieHeader(user2Login);

    const user2State = await (
      await fetch(`${base}/api/v1/state`, { headers: { Cookie: user2Cookie } })
    ).json();
    assert.equal(user2State.ledgers.some((l) => l.name === 'Shared Family Books'), true);

    // Logout clears session
    const logoutRes = await fetch(`${base}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Cookie: user2Cookie },
    });
    assert.equal(logoutRes.status, 200);

    const postLogoutState = await fetch(`${base}/api/v1/state`, {
      headers: { Cookie: user2Cookie },
    });
    assert.equal(postLogoutState.status, 401);
  } finally {
    try {
      await server?.close();
    } finally {
      try {
        await app?.closeAll?.();
      } finally {
        db?.close();
      }
    }
  }
});test('admin user management supports creating, modifying, disabling/enabling users, and enforces role guards', async () => {
  let db = null;
  let app = null;
  let server = null;
  try {
    db = createDatabase(':memory:', { seedDefaultAdmin: true });
    bootstrapTestLocalErpIdentity(db);
    app = createApp(db);

    server = await startHttpServer(app);

    const base = server.baseUrl;

    // Default admin/admin account is seeded and has full admin access
    const adminLoginRes = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin' }),
    });
    assert.equal(adminLoginRes.status, 200);
    const { user: adminUser } = await adminLoginRes.json();
    assert.equal(adminUser.username, 'admin');
    assert.equal(adminUser.role, 'admin');
    const adminCookie = extractCookieHeader(adminLoginRes);
    const adminHeaders = { 'Content-Type': 'application/json', Cookie: adminCookie };

    // Admin creates a standard user
    const createRes = await fetch(`${base}/api/v1/users`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        username: 'bookkeeper',
        displayName: 'Alex',
        password: 'initialpassword',
        role: 'user',
      }),
    });
    assert.equal(createRes.status, 201);
    const { user: createdUser, users } = await createRes.json();
    assert.equal(createdUser.role, 'bookkeeper');
    assert.equal(createdUser.isDisabled, false);
    assert.equal(users.length, 2);

    // Standard user logs in and is blocked from admin /api/users endpoints (403)
    const userLoginRes = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'bookkeeper', password: 'initialpassword' }),
    });
    assert.equal(userLoginRes.status, 200);
    const userCookie = extractCookieHeader(userLoginRes);

    const userHeaders = {
      'Content-Type': 'application/json',
      Cookie: userCookie,
      'X-Requested-With': 'XMLHttpRequest',
    };
    const forbiddenRes = await fetch(`${base}/api/v1/users`, {
      headers: { Cookie: userCookie },
    });
    assert.equal(forbiddenRes.status, 403);

    // The same non-admin actor must be denied on mutation routes, not only list/read routes.
    const forbiddenCreateRes = await fetch(`${base}/api/v1/users`, {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({
        username: 'unauthorized',
        password: 'Ledger-Pass-91!',
        role: 'user',
      }),
    });
    assert.equal(forbiddenCreateRes.status, 403);

    const forbiddenUpdateRes = await fetch(`${base}/api/v1/users/${createdUser.id}`, {
      method: 'PATCH',
      headers: userHeaders,
      body: JSON.stringify({ username: 'compromised' }),
    });
    assert.equal(forbiddenUpdateRes.status, 403);

    // Denied requests must not create another user or change the existing target.
    const usersAfterDeniedMutationsRes = await fetch(`${base}/api/v1/users`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(usersAfterDeniedMutationsRes.status, 200);
    const usersAfterDeniedMutations = await usersAfterDeniedMutationsRes.json();
    assert.equal(usersAfterDeniedMutations.users.length, 2);
    assert.equal(
      usersAfterDeniedMutations.users.some((user) => user.username === 'compromised'),
      false
    );

    // Admin modifies user's displayName, username, and password
    const editRes = await fetch(`${base}/api/v1/users/${createdUser.id}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({
        username: 'alex@books.local',
        displayName: 'Alex Smith',
        password: 'updatedpassword',
      }),
    });
    assert.equal(editRes.status, 200);
    const { user: modifiedUser } = await editRes.json();
    assert.equal(modifiedUser.username, 'alex@books.local');
    assert.equal(modifiedUser.displayName, 'Alex Smith');

    // Admin disables user -> immediately revokes their active session and blocks login
    const disableRes = await fetch(`${base}/api/v1/users/${createdUser.id}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ isDisabled: true }),
    });
    assert.equal(disableRes.status, 200);
    const { user: disabledUser } = await disableRes.json();
    assert.equal(disabledUser.isDisabled, true);

    const revokedStateRes = await fetch(`${base}/api/v1/state`, {
      headers: { Cookie: userCookie },
    });
    assert.equal(revokedStateRes.status, 401);

    const blockedLoginRes = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alex@books.local', password: 'updatedpassword' }),
    });
    assert.equal(blockedLoginRes.status, 403);

    // Admin re-enables user -> login succeeds with updated password
    const enableRes = await fetch(`${base}/api/v1/users/${createdUser.id}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ isDisabled: false }),
    });
    assert.equal(enableRes.status, 200);

    const reloginRes = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alex@books.local', password: 'updatedpassword' }),
    });
    assert.equal(reloginRes.status, 200);

    // Admin cannot disable self or demote the last active admin
    const selfDisableRes = await fetch(`${base}/api/v1/users/${adminUser.id}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ isDisabled: true }),
    });
    assert.equal(selfDisableRes.status, 400);

    const lastAdminDemoteRes = await fetch(`${base}/api/v1/users/${adminUser.id}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ role: 'user' }),
    });
    assert.equal(lastAdminDemoteRes.status, 400);

    // Audit trail recorded all admin changes in UTC without leaking passwords
    const auditRes = await fetch(`${base}/api/v1/audit-logs`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(auditRes.status, 200);
    const { logs } = await auditRes.json();
    assert.ok(logs.length >= 4);
    assert.equal(logs.some((l) => l.action === 'user.create'), true);
    assert.equal(logs.some((l) => l.action === 'user.update' && l.details.passwordChanged === true), true);
    assert.equal(logs.some((l) => l.action === 'user.disable'), true);
    assert.equal(logs.some((l) => l.action === 'user.enable'), true);
    assert.equal(JSON.stringify(logs).includes('updatedpassword'), false);
    assert.match(logs[0].createdAt, /Z$/);

    // Non-admin blocked from viewing audit logs
    const userAuditRes = await fetch(`${base}/api/v1/audit-logs`, {
      headers: { Cookie: extractCookieHeader(reloginRes) },
    });
    assert.equal(userAuditRes.status, 403);
  } finally {
    try {
      await server?.close();
    } finally {
      try {
        await app?.closeAll?.();
      } finally {
        db?.close();
      }
    }
  }
});