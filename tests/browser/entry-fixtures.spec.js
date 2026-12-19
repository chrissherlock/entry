import { expect, test as base } from '@playwright/test';
import {
  getCurrentPrincipal,
  loginPrincipal,
  provisionEntryEnvironment,
} from './fixtures/entry-environment.js';

const test = base.extend({
  entryEnvironment: [async ({}, use, workerInfo) => {
    const baseURL = workerInfo.project.use.baseURL;
    const dataDir = workerInfo.project.use.entryDataDir;
    const environment = await provisionEntryEnvironment({ baseURL, dataDir });
    await use(environment);
  }, { scope: 'worker' }],
});

// This file provisions and handles ephemeral credentials. Do not retain
// browser traces, screenshots or video that could capture sessions or secrets.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

test('provisions an isolated ERP and authenticates distinct Receivables principals', async ({ entryEnvironment }) => {
  const { baseURL, system, principals } = entryEnvironment;
  expect(system.slug).toBe('playwright-acceptance-erp');

  const sessions = {};
  for (const key of ['preparer', 'approver', 'readOnly']) {
    const principal = principals[key];
    const session = await loginPrincipal(
      baseURL,
      principal
    );
    sessions[key] = session;

    expect(session.user.username).toBe(principal.username);
    expect(session.user.activeDuty).toBe('operator');
    expect(session.system.slug).toBe(system.slug);

    const current = await getCurrentPrincipal(
      baseURL,
      session.cookie
    );
    expect(current.payload).toMatchObject({
      authenticated: true,
      mode: 'system',
      system: { slug: system.slug },
      user: { id: principal.id, username: principal.username, activeDuty: 'operator' },
    });

    const adminOnly = await fetch(
      new URL('/api/v1/users', baseURL),
      { headers: { Cookie: session.cookie } }
    );
    expect(adminOnly.status, `${key} must not access user administration`).toBe(403);
  }

  expect(new Set(Object.values(sessions).map((session) => session.user.id)).size).toBe(3);
  expect(sessions.preparer.user.id).not.toBe(sessions.approver.user.id);
});


test('Catalog Admin inventory UI and read-only bearer authorization are enforced in the browser', async ({
  entryEnvironment,
  page,
  request,
}) => {
  const {
    baseURL,
    system,
    catalogAdmin,
    systemAdmin,
    catalogReadToken,
    tenantServiceToken,
  } = entryEnvironment;

  const catalogCookieValue = decodeURIComponent(catalogAdmin.sessionCookie.split('=', 2)[1]);
  await page.context().addCookies([{
    name: 'entry_session',
    value: catalogCookieValue,
    url: baseURL,
  }]);

  await page.goto('/systems');
  await expect(page.locator('#systems-page-view')).toBeVisible();
  await page.getByRole('tab', { name: /Database Inventory & API Access/ }).click();
  await expect(page.locator('#catalog-inventory-tbody')).toContainText(system.name);
  await expect(page.locator('#catalog-inventory-tbody')).toContainText('Entry.Books');
  await expect(page.locator('#catalog-inventory-tbody')).toContainText('ERP Governance');

  const adminInventory = await request.get(new URL('/api/v1/catalog/database-inventory', baseURL).toString(), {
    headers: { Cookie: catalogAdmin.sessionCookie },
  });
  expect(adminInventory.status()).toBe(200);

  const bearerInventory = await request.get(new URL('/api/v1/catalog/database-inventory', baseURL).toString(), {
    headers: { Authorization: `Bearer ${catalogReadToken.token}` },
  });
  expect(bearerInventory.status()).toBe(200);
  const inventory = await bearerInventory.json();
  expect(inventory.systems.some((item) => item.slug === system.slug)).toBe(true);
  expect(JSON.stringify(inventory)).not.toMatch(/dbFilename|attachmentsDirname|erpDbFilename|systemsDir|dataDir/);

  const anonymousInventory = await request.get(new URL('/api/v1/catalog/database-inventory', baseURL).toString());
  expect(anonymousInventory.status()).toBe(403);

  const tenantInventory = await request.get(new URL('/api/v1/catalog/database-inventory', baseURL).toString(), {
    headers: { Cookie: systemAdmin.sessionCookie },
  });
  expect(tenantInventory.status()).toBe(403);

  const tenantBearerInventory = await request.get(new URL('/api/v1/catalog/database-inventory', baseURL).toString(), {
    headers: { Authorization: `Bearer ${tenantServiceToken}` },
  });
  expect(tenantBearerInventory.status()).toBe(403);

  const tokenCredentialList = await request.get(new URL('/api/v1/catalog/read-tokens', baseURL).toString(), {
    headers: { Authorization: `Bearer ${catalogReadToken.token}` },
  });
  expect(tokenCredentialList.status()).toBe(401);

  const tokenMutationAttempt = await request.post(new URL('/api/v1/catalog/systems', baseURL).toString(), {
    headers: {
      Authorization: `Bearer ${catalogReadToken.token}`,
      'Content-Type': 'application/json',
    },
    data: { name: 'Must Not Be Created' },
  });
  expect(tokenMutationAttempt.status()).toBe(401);

  const tokenList = await request.get(new URL('/api/v1/catalog/read-tokens', baseURL).toString(), {
    headers: { Cookie: catalogAdmin.sessionCookie },
  });
  expect(tokenList.status()).toBe(200);
  const tokenListBody = JSON.stringify(await tokenList.json());
  expect(tokenListBody.includes(catalogReadToken.token)).toBe(false);

  await page.locator('#catalog-read-token-name').fill('UI acceptance token');
  await page.locator('#catalog-read-token-expiry').selectOption('30');
  await page.getByRole('button', { name: 'Create read token' }).click();
  await expect(page.locator('#catalog-read-token-secret')).toBeVisible();
  const uiToken = (await page.locator('#catalog-read-token-value').textContent()).trim();
  expect(uiToken.startsWith('catinv_')).toBe(true);
  expect(uiToken.length).toBeGreaterThan(50);

  const uiTokenInventory = await request.get(new URL('/api/v1/catalog/database-inventory', baseURL).toString(), {
    headers: { Authorization: `Bearer ${uiToken}` },
  });
  expect(uiTokenInventory.status()).toBe(200);

  const uiTokenRow = page.locator('#catalog-read-token-tbody tr').filter({ hasText: 'UI acceptance token' });
  await expect(uiTokenRow).toContainText('catalog.systems.read');
  const revokeButton = uiTokenRow.locator('[data-revoke-catalog-token]');
  const uiTokenId = await revokeButton.getAttribute('data-revoke-catalog-token');
  page.once('dialog', (dialog) => dialog.accept());
  await revokeButton.click();
  await expect(uiTokenRow).toContainText('Revoked');
  await expect(uiTokenRow.locator('[data-revoke-catalog-token]')).toHaveCount(0);

  const revokedTokenInventory = await request.get(new URL('/api/v1/catalog/database-inventory', baseURL).toString(), {
    headers: { Authorization: `Bearer ${uiToken}` },
  });
  expect(revokedTokenInventory.status()).toBe(401);
  expect(uiTokenId).toMatch(/^\d+$/);

  await page.getByRole('tab', { name: /Security Audit/ }).click();
  await expect(page.locator('#catalog-audit-tbody')).toContainText('catalog.inventory_read');
  await expect(page.locator('#catalog-audit-tbody')).toContainText('catalog.read_token_create');
  await page.locator('#catalog-audit-verify').click();
  await expect(page.locator('#catalog-audit-status')).toContainText('Integrity verified');

  const auditEvents = await request.get(new URL('/api/v1/catalog/audit-events', baseURL).toString(), {
    headers: { Cookie: catalogAdmin.sessionCookie },
  });
  expect(auditEvents.status()).toBe(200);
  const auditBody = JSON.stringify(await auditEvents.json());
  expect(auditBody).toContain('catalog.inventory_read');
  expect(auditBody).toContain('catalog.authorization_denied');
  expect(auditBody).not.toContain(catalogReadToken.token);
  expect(auditBody).not.toContain(uiToken);

  const readTokenAuditAttempt = await request.get(new URL('/api/v1/catalog/audit-events', baseURL).toString(), {
    headers: { Authorization: `Bearer ${catalogReadToken.token}` },
  });
  expect(readTokenAuditAttempt.status()).toBe(401);

  const auditExport = await request.get(new URL('/api/v1/catalog/audit-events/export', baseURL).toString(), {
    headers: { Cookie: catalogAdmin.sessionCookie },
  });
  expect(auditExport.status()).toBe(200);
  expect(auditExport.headers()['content-type']).toContain('application/x-ndjson');
  expect((await auditExport.text()).split('\\n').filter(Boolean).length).toBeGreaterThan(0);
});
