import test from 'node:test';
import assert from 'node:assert/strict';
import { extractCookieHeader } from '../../helpers/http.js';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createApp } from '../../../src/app.js';

test('admin user management supports creating, modifying, disabling/enabling users, and enforces role guards', async () => {
  const db = createDatabase(':memory:', { seedDefaultAdmin: true });
  const app = createApp(db);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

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

    const forbiddenRes = await fetch(`${base}/api/v1/users`, {
      headers: { Cookie: userCookie },
    });
    assert.equal(forbiddenRes.status, 403);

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
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
