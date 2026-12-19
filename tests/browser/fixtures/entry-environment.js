import path from 'node:path';
import crypto from 'node:crypto';

function randomPassword() {
  // Per-run credentials are never committed, logged or written to artifacts.
  return `E2E-${crypto.randomBytes(24).toString('base64url')}!`;
}

function sessionCookie(response) {
  const values = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') || ''];
  const entryCookie = values.find((value) => /^entry_session=/i.test(value));
  if (!entryCookie) {
    throw new Error('Entry authentication response did not set the expected session cookie.');
  }
  return entryCookie.split(';', 1)[0];
}

async function jsonRequest(baseURL, route, {
  method = 'GET',
  body,
  cookie,
} = {}) {
  const response = await fetch(new URL(route, baseURL), {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(method !== 'GET' ? { 'X-Requested-With': 'fetch' } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.text();
  let payload = null;
  try {
    payload = raw ? JSON.parse(raw) : null;
  } catch {
    payload = { nonJsonResponse: true };
  }
  if (!response.ok) {
    throw new Error(`Entry fixture request ${method} ${route} failed with HTTP ${response.status}: ${payload?.error || payload?.message || 'unexpected response'}`);
  }
  return { response, payload };
}

export async function loginPrincipal(baseURL, principal) {
  const { response, payload } = await jsonRequest(baseURL, '/api/v1/auth/login', {
    method: 'POST',
    body: {
      username: principal.username,
      password: principal.password,
      duty: 'operator',
      systemSlug: principal.systemSlug,
    },
  });
  return {
    cookie: sessionCookie(response),
    user: payload.user,
    system: payload.system,
  };
}

export async function getCurrentPrincipal(baseURL, cookie) {
  return jsonRequest(baseURL, '/api/v1/auth/me', { cookie });
}

export async function provisionEntryEnvironment({ baseURL, dataDir }) {
  if (!baseURL || !dataDir) {
    throw new Error('Playwright fixture provisioning requires baseURL and ENTRY_E2E_DATA_DIR.');
  }

  const resolvedDataDir = path.resolve(dataDir);
  const expectedParent = path.resolve(process.cwd(), '.tmp');
  const relative = path.relative(expectedParent, resolvedDataDir);
  if (
    !relative ||
    relative.startsWith('..') ||
    path.isAbsolute(relative) ||
    !path.basename(resolvedDataDir).startsWith('playwright-data-')
  ) {
    throw new Error(`Refusing to provision Entry fixtures in an unexpected data directory: ${resolvedDataDir}`);
  }

  const setupStatus = await jsonRequest(baseURL, '/api/v1/auth/setup-status');
  if (setupStatus.payload.setupRequired !== true) {
    throw new Error('Fresh Playwright catalog did not require first-run setup; refusing to reuse existing identity data.');
  }

  // The same cryptographically random token was passed to the isolated server
  // through Entry's supported ENTRY_SETUP_TOKEN configuration. It is never logged
  // or written to test artifacts.
  const setupToken = process.env.ENTRY_SETUP_TOKEN;
  if (typeof setupToken !== 'string' || setupToken.length < 32) {
    throw new Error('Playwright did not provide a valid per-run Entry setup token.');
  }

  const catalogAdmin = {
    username: 'playwright.catalog.admin',
    password: randomPassword(),
  };
  const setup = await jsonRequest(baseURL, '/api/v1/auth/setup', {
    method: 'POST',
    body: {
      setupToken,
      username: catalogAdmin.username,
      displayName: 'Playwright Catalog Administrator',
      password: catalogAdmin.password,
    },
  });
  const catalogCookie = sessionCookie(setup.response);

  const systemAdmin = {
    username: 'playwright.system.admin',
    password: randomPassword(),
  };
  const createdSystem = await jsonRequest(baseURL, '/api/v1/catalog/systems', {
    method: 'POST',
    cookie: catalogCookie,
    body: {
      name: 'Playwright Acceptance ERP',
      currency: 'AUD',
      accountingMethod: 'accrual',
      enabledModules: ['receivables'],
      initialAdmin: {
        username: systemAdmin.username,
        password: systemAdmin.password,
        adminRole: 'admin',
        givenName: 'Playwright',
        familyName: 'System Administrator',
        displayName: 'Playwright System Administrator',
      },
    },
  });
  const system = createdSystem.payload.system;
  if (!system?.slug) {
    throw new Error('Catalog did not return the newly provisioned ERP system slug.');
  }

  const adminLogin = await jsonRequest(baseURL, '/api/v1/auth/login', {
    method: 'POST',
    body: {
      username: systemAdmin.username,
      password: systemAdmin.password,
      duty: 'admin',
      systemSlug: system.slug,
    },
  });
  const systemAdminCookie = sessionCookie(adminLogin.response);

  const principalSpecs = [
    {
      key: 'preparer',
      username: 'playwright.preparer',
      domainRole: 'ar_billing_clerk',
      operationalRole: 'operator',
    },
    {
      key: 'approver',
      username: 'playwright.approver',
      domainRole: 'ar_approver',
      operationalRole: 'approver',
    },
    {
      key: 'readOnly',
      username: 'playwright.readonly',
      domainRole: '',
      operationalRole: 'viewer',
    },
  ];

  const principals = {};
  for (const spec of principalSpecs) {
    const principal = {
      username: spec.username,
      password: randomPassword(),
      systemSlug: system.slug,
      role: 'viewer',
      domainRole: spec.domainRole,
      operationalRole: spec.operationalRole,
    };
    const created = await jsonRequest(baseURL, '/api/v1/users', {
      method: 'POST',
      cookie: systemAdminCookie,
      body: {
        username: principal.username,
        givenName: 'Playwright',
        familyName: spec.key,
        password: principal.password,
        role: 'viewer',
        allSystemsAccess: true,
        allAppsAccess: false,
        allowedAppKeys: ['receivables'],
        erpGrants: {
          modules: {
            receivables: {
              operationalRole: spec.operationalRole,
              domainRole: spec.domainRole,
            },
          },
        },
      },
    });
    if (!created.payload.user?.id) {
      throw new Error(`Entry did not return the created ${spec.key} principal.`);
    }
    principals[spec.key] = {
      ...principal,
      id: created.payload.user.id,
    };
  }

  const adminUsers = await jsonRequest(baseURL, '/api/v1/users', {
    cookie: systemAdminCookie,
  });
  for (const [key, principal] of Object.entries(principals)) {
    const listed = (adminUsers.payload.users || []).find((user) => Number(user.id) === Number(principal.id));
    const grant = listed?.erpGrants?.modules?.receivables;
    if (!listed || grant?.operationalRole !== principal.operationalRole || grant?.domainRole !== principal.domainRole) {
      throw new Error(`System administrator could not verify the expected Receivables grant for the ${key} principal.`);
    }
  }

  return {
    baseURL,
    system: { id: system.id, slug: system.slug, name: system.name },
    catalogAdmin: { username: catalogAdmin.username },
    systemAdmin: { username: systemAdmin.username },
    principals,
  };
}
