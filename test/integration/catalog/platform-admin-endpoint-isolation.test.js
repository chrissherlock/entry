import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';
import { validateRuntimeConfig } from '../../../src/runtime.js';

function request(port, hostHeader, method, requestPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: requestPath,
      headers: {
        Host: hostHeader,
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* HTML or empty response */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('#1080 platform-admin endpoint host, surface and session isolation', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-platform-admin-1080-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });
  const app = createApp(catalog, {
    erpDataDir: tmpDir,
    catalogAdminHost: 'admin.entry.test',
    tenantHost: 'app.entry.test',
    nodeEnv: 'production',
    disableRateLimit: true,
    disableAuthLockout: true,
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const port = server.address().port;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await catalog.closeAll?.();
  });

  // Tenant entrypoint renders no Catalog Administrator sign-in surface.
  const tenantIndex = await request(port, 'app.entry.test', 'GET', '/');
  assert.equal(tenantIndex.status, 200);
  assert.doesNotMatch(tenantIndex.text, /Catalog Admin|data-auth-mode="catalog"|Sign In to Catalog Admin/);

  // Explicit tenant surface probes cannot reach platform-admin routes.
  for (const [method, requestPath, body] of [
    ['GET', '/platform-admin', null],
    ['GET', '/platform-admin.html', null],
    ['GET', '/platform-admin.js', null],
    ['GET', '/systems', null],
    ['GET', '/systems.js', null],
    ['GET', '/api/v1/catalog/systems', null],
    ['GET', '/api/v1/platform-admin/auth/setup-status', null],
    ['POST', '/api/v1/auth/login', { mode: 'catalog', username: 'sysadmin', password: 'CatalogPassword123!' }],
    ['POST', '/api/v1/auth/setup', { username: 'x', password: 'StrongPassword123!' }],
  ]) {
    const res = await request(port, 'app.entry.test', method, requestPath, { body });
    assert.ok([403, 404].includes(res.status), `${method} ${requestPath} should fail closed (got ${res.status})`);
    assert.notEqual(res.status, 200);
  }

  // Platform-admin host serves the dedicated page but not tenant application surfaces.
  const platformPage = await request(port, 'admin.entry.test', 'GET', '/platform-admin');
  assert.equal(platformPage.status, 200);
  assert.match(platformPage.text, /Catalog Administrator/);
  const platformRoot = await request(port, 'admin.entry.test', 'GET', '/');
  assert.equal(platformRoot.status, 302);
  assert.equal(platformRoot.headers.location, '/platform-admin');

  for (const requestPath of ['/erp', '/app.js', '/api/v1/auth/systems', '/settings']) {
    const res = await request(port, 'admin.entry.test', 'GET', requestPath);
    assert.equal(res.status, 404, `${requestPath} must not be exposed on platform-admin host`);
    assert.equal(res.json?.code, 'PLATFORM_ADMIN_SURFACE_ONLY');
  }

  // Legacy public auth endpoints are closed on the configured platform endpoint.
  const legacyPlatformLogin = await request(port, 'admin.entry.test', 'POST', '/api/v1/auth/login', {
    body: { mode: 'catalog', username: 'sysadmin', password: 'CatalogPassword123!' },
  });
  assert.equal(legacyPlatformLogin.status, 403);
  assert.equal(legacyPlatformLogin.json.code, 'PLATFORM_ADMIN_ENDPOINT_REQUIRED');

  // Dedicated login requires Catalog Administrator credentials and issues a host-only Strict cookie.
  const tenantLoginOnPlatform = await request(port, 'admin.entry.test', 'POST', '/api/v1/platform-admin/auth/login', {
    body: { systemSlug: 'x', username: 'sysadmin', password: 'CatalogPassword123!' },
  });
  assert.equal(tenantLoginOnPlatform.status, 403);
  assert.equal(tenantLoginOnPlatform.json.code, 'CATALOG_ADMIN_LOGIN_REQUIRED');

  const login = await request(port, 'admin.entry.test', 'POST', '/api/v1/platform-admin/auth/login', {
    body: { mode: 'catalog', username: 'sysadmin', password: 'CatalogPassword123!' },
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  const setCookie = String(login.headers['set-cookie'] || '');
  assert.match(setCookie, /^entry_catalog_admin_session=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.match(setCookie, /Path=\//);
  assert.doesNotMatch(setCookie, /Domain=/i);
  const platformCookie = setCookie.split(';')[0];

  const me = await request(port, 'admin.entry.test', 'GET', '/api/v1/platform-admin/auth/me', {
    headers: { Cookie: platformCookie },
  });
  assert.equal(me.status, 200);
  assert.equal(me.json.authenticated, true);
  assert.equal(me.json.mode, 'catalog');

  const catalogSystems = await request(port, 'admin.entry.test', 'GET', '/api/v1/catalog/systems', {
    headers: { Cookie: platformCookie },
  });
  assert.equal(catalogSystems.status, 200);

  // Platform credentials are not accepted as tenant authentication on the tenant host.
  const tenantMe = await request(port, 'app.entry.test', 'GET', '/api/v1/auth/me', {
    headers: { Cookie: platformCookie },
  });
  assert.equal(tenantMe.status, 200);
  assert.equal(tenantMe.json.authenticated, false);

  // Tenant cookie cannot authenticate platform-admin endpoints.
  const platformMeAnonymous = await request(port, 'admin.entry.test', 'GET', '/api/v1/platform-admin/auth/me');
  assert.equal(platformMeAnonymous.status, 200);
  assert.equal(platformMeAnonymous.json.authenticated, false);

  // Unexpected Host fails closed.
  const wrongHost = await request(port, 'evil.entry.test', 'GET', '/');
  assert.equal(wrongHost.status, 421);
  assert.equal(wrongHost.json.code, 'MISDIRECTED_REQUEST');

  // Origin validation blocks forged cross-origin platform mutations.
  const csrf = await request(port, 'admin.entry.test', 'POST', '/api/v1/platform-admin/auth/logout', {
    headers: { Cookie: platformCookie, Origin: 'http://evil.entry.test' },
  });
  assert.equal(csrf.status, 403);
  assert.equal(csrf.json.code, 'CSRF_ORIGIN_MISMATCH');

  const logout = await request(port, 'admin.entry.test', 'POST', '/api/v1/platform-admin/auth/logout', {
    headers: {
      Cookie: platformCookie,
      Origin: 'http://admin.entry.test',
      'X-Requested-With': 'fetch',
    },
  });
  assert.equal(logout.status, 200);
  const cleared = Array.isArray(logout.headers['set-cookie'])
    ? logout.headers['set-cookie'].join('\n')
    : String(logout.headers['set-cookie'] || '');
  assert.match(cleared, /entry_catalog_admin_session=;/);
  assert.match(cleared, /Max-Age=0/);
});

test('#1080 production multi-db fails closed when platform-admin host is not configured', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-platform-admin-unconfigured-1080-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
  });
  const app = createApp(catalog, {
    erpDataDir: tmpDir,
    nodeEnv: 'production',
    disableRateLimit: true,
    disableAuthLockout: true,
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const port = server.address().port;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await catalog.closeAll?.();
  });
  const res = await request(port, '127.0.0.1', 'GET', '/platform-admin');
  assert.equal(res.status, 503);
  assert.equal(res.json.code, 'CATALOG_ADMIN_ENDPOINT_NOT_CONFIGURED');
});

test('#1080 runtime config validates platform-admin and tenant host settings', () => {
  const ok = validateRuntimeConfig({
    NODE_ENV: 'production',
    PORT: '3000',
    ENTRY_TRUST_PROXY: 'false',
    ENTRY_CATALOG_ADMIN_HOST: 'admin.entry.example',
    ENTRY_TENANT_HOST: 'app.entry.example',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.config.catalogAdminHost, 'admin.entry.example');
  assert.equal(ok.config.tenantHost, 'app.entry.example');

  const invalid = validateRuntimeConfig({
    ENTRY_CATALOG_ADMIN_HOST: 'https://admin.entry.example/path',
    ENTRY_TENANT_HOST: 'admin.entry.example',
  });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.some((error) => error.includes('ENTRY_CATALOG_ADMIN_HOST')));
});
