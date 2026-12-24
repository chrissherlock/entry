import { expect, test as base } from '@playwright/test';
import {
  getCurrentPrincipal,
  loginPrincipal,
  provisionEntryEnvironment,
} from './fixtures/entry-environment.js';

async function measureUiStage(label, operation) {
  const startedAt = performance.now();
  try {
    return await operation();
  } finally {
    console.log('[e2e-timing] UI stage', JSON.stringify({
      stage: label,
      elapsedMs: Math.round(performance.now() - startedAt),
    }));
  }
}

const test = base.extend({
  context: async ({ context }, use, testInfo) => {
    const acquiredAt = performance.now();
    console.log(`[e2e-timing] browser context acquired: ${testInfo.title}`);
    await use(context);
    console.log('[e2e-timing] browser context released', JSON.stringify({
      title: testInfo.title,
      contextLifetimeMs: Math.round(performance.now() - acquiredAt),
      pageCount: context.pages().length,
    }));
  },
  page: async ({ page }, use, testInfo) => {
    const acquiredAt = performance.now();
    console.log(`[e2e-timing] page fixture acquired: ${testInfo.title}`);
    await use(page);
    console.log('[e2e-timing] page fixture released', JSON.stringify({
      title: testInfo.title,
      fixtureLifetimeMs: Math.round(performance.now() - acquiredAt),
      pageCount: page.context().pages().length,
    }));
  },
  entryEnvironment: [async ({}, use, workerInfo) => {
    const baseURL = workerInfo.project.use.baseURL;
    const dataDir = workerInfo.project.use.entryDataDir;
    const startedAt = performance.now();
    const environment = await provisionEntryEnvironment({ baseURL, dataDir });
    console.log('[e2e-timing] entryEnvironment fixture ready', JSON.stringify({
      elapsedMs: Math.round(performance.now() - startedAt),
      systemSlug: environment.system.slug,
    }));
    await use(environment);
  }, { scope: 'worker' }],
});

// These tests share one worker-scoped, stateful ERP environment. If a test or
// provisioning step fails, skip the remaining journey rather than starting a
// replacement worker against a Catalog whose in-memory credentials were lost.
test.describe.configure({ mode: 'serial' });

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

  await measureUiStage('catalog.navigation-and-inventory-render', async () => {
    await page.goto('/systems');
    await expect(page.locator('#systems-page-view')).toBeVisible();
    await page.getByRole('tab', { name: /Database Inventory & API Access/ }).click();
    await expect(page.locator('#catalog-inventory-tbody')).toContainText(system.name);
  });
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

  await measureUiStage('catalog.read-token-create', async () => {
    await page.locator('#catalog-read-token-name').fill('UI acceptance token');
    await page.locator('#catalog-read-token-expiry').selectOption('30');
    await page.getByRole('button', { name: 'Create read token' }).click();
    await expect(page.locator('#catalog-read-token-secret')).toBeVisible();
  });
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
  await measureUiStage('catalog.read-token-revoke.scroll-into-view', async () => {
    await revokeButton.scrollIntoViewIfNeeded();
  });
  await measureUiStage('catalog.read-token-revoke', async () => {
    await measureUiStage('catalog.read-token-revoke.delete-roundtrip', async () => {
      const deleteUrl = `/api/v1/catalog/read-tokens/${uiTokenId}`;
      const buttonState = await revokeButton.evaluate((button) => {
        const rect = button.getBoundingClientRect();
        const style = getComputedStyle(button);
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const hitTarget = document.elementFromPoint(x, y);
        const panel = button.closest('.panel');
        return {
          rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          disabled: button.disabled,
          pointerEvents: style.pointerEvents,
          visibility: style.visibility,
          opacity: style.opacity,
          transitionDuration: style.transitionDuration,
          animationNames: button.getAnimations().map((animation) => animation.constructor.name),
          panelClass: panel?.className || null,
          panelHidden: panel?.classList.contains('hidden') ?? null,
          hitTarget: hitTarget ? {
            tagName: hitTarget.tagName,
            id: hitTarget.id || null,
            className: typeof hitTarget.className === 'string' ? hitTarget.className : null,
            isButton: hitTarget === button,
          } : null,
        };
      });
      const actionabilityStartedAt = performance.now();
      await revokeButton.click({ trial: true });
      const actionabilityTrialMs = performance.now() - actionabilityStartedAt;
      const timing = { startedAt: performance.now(), actionabilityTrialMs };
      const isRevokeRequest = (request) =>
        request.method() === 'DELETE' && request.url().includes(deleteUrl);
      const deleteResponse = page.waitForResponse((response) =>
        response.request().method() === 'DELETE' &&
        response.url().includes(deleteUrl));
      const onRequest = (request) => {
        if (isRevokeRequest(request)) timing.requestStartedAt = performance.now();
      };
      page.on('request', onRequest);
      page.once('dialog', async (dialog) => {
        timing.dialogOpenedAt = performance.now();
        await dialog.accept();
        timing.dialogAcceptResolvedAt = performance.now();
      });
      const click = revokeButton.click().then(() => {
        timing.clickResolvedAt = performance.now();
      });
      const response = await deleteResponse;
      timing.responseReceivedAt = performance.now();
      await click;
      page.off('request', onRequest);
      expect(response.status()).toBe(200);
      console.log('[e2e-timing] catalog token revoke actionability', JSON.stringify({
        actionabilityTrialMs,
        buttonState,
      }));
      console.log('[e2e-timing] catalog token revoke browser phases', JSON.stringify({
        dialogOpenDelayMs: timing.dialogOpenedAt - timing.startedAt,
        dialogAcceptMs: timing.dialogAcceptResolvedAt - timing.dialogOpenedAt,
        requestAfterDialogAcceptMs: timing.requestStartedAt - timing.dialogAcceptResolvedAt,
        responseRoundTripMs: timing.responseReceivedAt - timing.requestStartedAt,
        clickTotalMs: timing.clickResolvedAt - timing.startedAt,
      }));
    });

    await measureUiStage('catalog.read-token-revoke.inventory-refresh', async () => {
      await expect(uiTokenRow).toContainText('Revoked');
      await expect(uiTokenRow.locator('[data-revoke-catalog-token]')).toHaveCount(0);
    });
  });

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
  expect((await auditExport.text()).split('\n').filter(Boolean).length).toBeGreaterThan(0);
});

test('Receivables debit-memo and late-fee workbench enforces browser workflows and maker/checker controls', async ({
  entryEnvironment,
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const { baseURL, principals } = entryEnvironment;
  const today = new Date().toISOString().slice(0, 10);
  const assessmentDate = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const invoiceNumber = 'PW-AR-187-SOURCE';
  const debitMemoNumber = 'PW-AR-187-DM-APPROVE';
  const selfApprovalMemoNumber = 'PW-AR-187-DM-SELF-APPROVAL';
  const rejectedMemoNumber = 'PW-AR-187-DM-REJECT';
  const lateFeeNumber = 'PW-AR-187-LF-ONCE';

  async function api(method, route, cookie, data, extraHeaders = {}) {
    const response = await request[method](new URL(route, baseURL).toString(), {
      headers: {
        Cookie: cookie,
        'X-Requested-With': 'fetch',
        ...extraHeaders,
      },
      ...(data === undefined ? {} : { data }),
    });
    const body = await response.json().catch(() => ({}));
    return { response, body };
  }

  async function usePrincipal(principal) {
    return measureUiStage('receivables.principal-login-and-workbench-navigation', async () => {
      const session = await measureUiStage('receivables.principal-login', () =>
        loginPrincipal(baseURL, principal));

      await measureUiStage('receivables.session-cookie-install', async () => {
        await page.context().clearCookies();
        await page.context().addCookies([{
          name: 'entry_session',
          value: decodeURIComponent(session.cookie.split('=', 2)[1]),
          url: baseURL,
        }]);
      });

      await measureUiStage('receivables.workbench-navigation-and-ready', async () => {
        await page.goto('/receivables/');
        await expect(page).toHaveTitle(/Entry\.Receivables/);
        await expect(page.locator('#adjustmentsWorkbench')).toBeVisible();
      });
      return session;
    });
  }

  async function createDebitMemoWorkflow(session, number) {
    const launchButton = page.getByRole('button', { name: 'Debit memo', exact: true });
    await measureUiStage('receivables.debit-memo.composer-open', async () => {
      await launchButton.focus();
      await expect(launchButton).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.locator('#adjustmentComposerHeading')).toBeFocused();
      await expect(page.locator('#debitMemoForm')).toBeVisible();
      await expect(page.locator('#reviewDebitMemoButton')).toBeDisabled();
    });

    const form = page.locator('#debitMemoForm');
    const line = page.locator('[data-adjustment-line]').first();
    await measureUiStage('receivables.debit-memo.form-entry-and-validation', async () => {
      await form.locator('[name="debitMemoNumber"]').fill(number);
      await form.locator('[name="memoDate"]').fill(today);
      await form.locator('[name="reason"]').fill('Browser acceptance test adjustment');
      await line.locator('[data-adjustment-description]').fill('Additional approved services');
      await line.locator('[data-adjustment-quantity]').fill('1');
      await line.locator('[data-adjustment-unit-price]').fill('2500');
      await line.locator('[data-adjustment-tax]').selectOption(zeroRateTaxCode);
      await expect(page.locator('#reviewDebitMemoButton')).toBeEnabled();
    });

    await measureUiStage('receivables.debit-memo.review-render-and-edit-cycle', async () => {
      await page.locator('#reviewDebitMemoButton').click();
      await expect(page.locator('#debitMemoReview')).toBeVisible();
      await expect(page.locator('#debitMemoReviewHeading')).toBeFocused();
      await expect(page.locator('#debitMemoReviewBody')).toContainText(number);
      await page.keyboard.press('Tab');
      await expect(page.locator('#editDebitMemoButton')).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.locator('#reviewDebitMemoButton')).toBeFocused();
      await page.locator('#reviewDebitMemoButton').click();
      await expect(page.locator('#debitMemoReviewHeading')).toBeFocused();
    });

    const isDebitMemoSubmit = (request) =>
      request.method() === 'POST' &&
      request.url().includes('/receivables/api/v1/invoices/') &&
      request.url().split('?')[0].endsWith('/debit-memos');
    const refreshStartedAt = performance.now();
    let submitRequestStartedAt = null;
    const refreshRequests = [];
    const requestTimings = new Map();
    const onSubmitRequest = (request) => {
      const url = new URL(request.url());
      if (!url.pathname.includes('/api/v1/')) return;
      const timing = {
        method: request.method(),
        path: url.pathname,
        startedOffsetMs: Math.round(performance.now() - refreshStartedAt),
        status: null,
        elapsedMs: null,
      };
      requestTimings.set(request, timing);
      refreshRequests.push(timing);
      if (isDebitMemoSubmit(request)) submitRequestStartedAt = performance.now();
    };
    const onRefreshResponse = (response) => {
      const timing = requestTimings.get(response.request());
      if (!timing) return;
      timing.status = response.status();
      timing.elapsedMs = Math.round(performance.now() -
        (refreshStartedAt + timing.startedOffsetMs));
    };
    page.on('request', onSubmitRequest);
    page.on('response', onRefreshResponse);
    await page.evaluate(() => {
      const root = document.querySelector('#adjustmentsWorkbench') || document.body;
      const state = { mutationCount: 0, firstMutationAt: null, lastMutationAt: null };
      const observer = new MutationObserver((records) => {
        const now = performance.now();
        state.mutationCount += records.length;
        if (state.firstMutationAt === null) state.firstMutationAt = now;
        state.lastMutationAt = now;
      });
      observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
      window.__debitMemoRefreshObserver = { observer, state, startedAt: performance.now() };
    });
    const submitResponsePromise = page.waitForResponse((response) =>
      isDebitMemoSubmit(response.request()));

    await measureUiStage('receivables.debit-memo.submit-post-roundtrip', async () => {
      const click = page.locator('#confirmDebitMemoButton').click();
      const response = await submitResponsePromise;
      const responseReceivedAt = performance.now();
      await click;
      expect(response.status()).toBe(202);
      console.log('[e2e-timing] debit-memo submit HTTP boundary', JSON.stringify({
        requestToResponseMs: Math.round(responseReceivedAt - submitRequestStartedAt),
      }));
    });

    await measureUiStage('receivables.debit-memo.client-confirmation-and-list-refresh', async () => {
      await expect(page.locator('#workbenchMessage')).toContainText('submitted for approval');
      await expect(page.locator('#adjustmentsTable')).toContainText(number);
    });
    const refreshDom = await page.evaluate(() => {
      const diagnostic = window.__debitMemoRefreshObserver;
      if (!diagnostic) return null;
      diagnostic.observer.disconnect();
      const { state, startedAt } = diagnostic;
      delete window.__debitMemoRefreshObserver;
      return {
        observedWindowMs: Math.round(performance.now() - startedAt),
        mutationCount: state.mutationCount,
        firstMutationOffsetMs: state.firstMutationAt === null ? null : Math.round(state.firstMutationAt - startedAt),
        lastMutationOffsetMs: state.lastMutationAt === null ? null : Math.round(state.lastMutationAt - startedAt),
      };
    });
    page.off('request', onSubmitRequest);
    page.off('response', onRefreshResponse);
    console.log('[e2e-timing] debit-memo workbench refresh breakdown', JSON.stringify({
      requests: refreshRequests,
      dom: refreshDom,
    }));

    return measureUiStage('receivables.debit-memo.independent-persistence-verification', async () => {
      const { body } = await api('get', '/receivables/api/v1/adjustments', session.cookie);
      const adjustment = body.adjustments.find((item) => item.documentNumber === number);
      expect(adjustment, 'submitted debit memo should be persisted and linked to its source').toBeTruthy();
      expect(adjustment.sourceInvoiceNumber).toBe(invoiceNumber);
      expect(adjustment.approvalStatus).toBe('PENDING_APPROVAL');
      return adjustment;
    });
  }

  async function createDebitMemo(session, number) {
    return measureUiStage('receivables.debit-memo-create-review-submit', () =>
      createDebitMemoWorkflow(session, number));
  }

  // Configure the disposable ledger through Books' normal Admin Duty API;
  // a fresh ERP intentionally has no jurisdictional tax setup by default.
  const taxSetup = await api('post', '/api/v1/tax/preset', entryEnvironment.booksSetup.sessionCookie, {
    jurisdiction: 'AU',
    isTaxRegistered: true,
  });
  expect(taxSetup.response.ok(), JSON.stringify(taxSetup.body)).toBe(true);

  // A fresh ERP has no Receivables posting rule. Configure the Books-owned
  // control-account mapping and the invoice rule through the same APIs used
  // by an administrator/operator, rather than relying on starter-chart
  // defaults that are not guaranteed to be AR-configured.
  const accountsResult = await api('get', '/api/v1/accounts', entryEnvironment.booksSetup.sessionCookie);
  expect(accountsResult.response.ok(), JSON.stringify(accountsResult.body)).toBe(true);
  const accounts = accountsResult.body.accounts || [];
  const arControlCandidate = accounts.find((account) => String(account.code) === '1200');
  const revenueAccount = accounts.find((account) => String(account.code) === '4000');
  expect(arControlCandidate, 'Books starter chart must include Accounts Receivable (1200)').toBeTruthy();
  expect(revenueAccount, 'Books starter chart must include Operating Revenue (4000)').toBeTruthy();

  let taxAccount = accounts.find((account) => String(account.code) === '2100' && account.type === 'liability');
  if (!taxAccount) {
    const usedCodes = new Set(accounts.map((account) => String(account.code)));
    let taxAccountCode = 2190;
    while (usedCodes.has(String(taxAccountCode))) taxAccountCode += 1;
    const createdTaxAccount = await api('post', '/api/v1/accounts', entryEnvironment.booksSetup.sessionCookie, {
      code: String(taxAccountCode),
      name: 'GST Collected - Playwright Receivables',
      type: 'liability',
    });
    expect(createdTaxAccount.response.status(), JSON.stringify(createdTaxAccount.body)).toBe(201);
    taxAccount = createdTaxAccount.body.account;
  }

  const configuredArControl = await api('patch', '/api/v1/accounts/' + arControlCandidate.id,
    entryEnvironment.systemAdmin.sessionCookie, {
      ledgerId: arControlCandidate.ledgerId,
      isControlAccount: true,
      ownerModuleKey: 'entry.books.ar',
    });
  expect(configuredArControl.response.ok(), JSON.stringify(configuredArControl.body)).toBe(true);
  expect(configuredArControl.body.account).toMatchObject({
    isActive: true,
    isControlAccount: true,
    type: 'asset',
    ownerModuleKey: 'entry.books.ar',
  });

  const arRule = await api('post', '/api/v1/posting-rules', entryEnvironment.booksSetup.sessionCookie, {
    ledgerId: arControlCandidate.ledgerId,
    moduleKey: 'entry.books.ar',
    eventType: 'AR_INVOICE_POSTED',
    roleScope: '*',
    taxTreatment: 'TAX_EXCLUSIVE',
    taxRateBps: 1000,
    debitAccountId: arControlCandidate.id,
    creditAccountId: revenueAccount.id,
    taxAccountId: taxAccount.id,
    descriptionTemplate: 'Receivables invoice {{externalRef}}',
  });
  expect(arRule.response.status(), JSON.stringify(arRule.body)).toBe(201);
  expect(arRule.body.rule).toMatchObject({
    moduleKey: 'entry.books.ar',
    eventType: 'ar_invoice_posted',
    ledgerId: arControlCandidate.ledgerId,
  });

  // Verify that the operational Books identity can resolve the persisted rule.
  const arRuleReadback = await api('get',
    '/api/v1/posting-rules?moduleKey=entry.books.ar&eventType=AR_INVOICE_POSTED',
    entryEnvironment.booksSetup.sessionCookie);
  expect(arRuleReadback.response.ok(), JSON.stringify(arRuleReadback.body)).toBe(true);
  expect(arRuleReadback.body.rules.some((rule) =>
    Number(rule.id) === Number(arRule.body.rule.id) &&
    Number(rule.debitAccountId) === Number(arControlCandidate.id) &&
    Number(rule.creditAccountId) === Number(revenueAccount.id) &&
    Number(rule.taxAccountId) === Number(taxAccount.id)
  )).toBe(true);

  // Adjustments are separate accounting event types and each requires its own
  // explicit Books posting rule. An HTTP 200 from the dispatcher is not proof
  // that an individual outbox event was accepted and posted.
  for (const eventType of ['AR_DEBIT_MEMO_POSTED', 'AR_LATE_FEE_POSTED']) {
    const adjustmentRule = await api('post', '/api/v1/posting-rules', entryEnvironment.booksSetup.sessionCookie, {
      ledgerId: arControlCandidate.ledgerId,
      moduleKey: 'entry.books.ar',
      eventType,
      roleScope: '*',
      taxTreatment: 'TAX_EXCLUSIVE',
      taxRateBps: 1000,
      debitAccountId: arControlCandidate.id,
      creditAccountId: revenueAccount.id,
      taxAccountId: taxAccount.id,
      descriptionTemplate: 'Receivables adjustment {{externalRef}}',
    });
    expect(adjustmentRule.response.status(), JSON.stringify(adjustmentRule.body)).toBe(201);
    expect(adjustmentRule.body.rule).toMatchObject({
      moduleKey: 'entry.books.ar',
      eventType: eventType.toLowerCase(),
      ledgerId: arControlCandidate.ledgerId,
    });
  }

  // Use Books' effective tax configuration instead of assuming a tax-code ID.
  const preparerSession = await loginPrincipal(baseURL, principals.preparer);
  const taxResult = await api('get', '/api/v1/tax/config?effectiveDate=' + today, preparerSession.cookie);
  const zeroRate = (taxResult.body.taxConfig?.codes || []).find((code) =>
    code.isActive && ['both', 'sales'].includes(String(code.appliesTo || '').toLowerCase()) &&
    Number(code.rateBps) === 0);
  expect(zeroRate, 'Books must expose an active zero-rate sales tax classification').toBeTruthy();
  const zeroRateTaxCode = zeroRate.code;

  const customerResult = await api('post', '/receivables/api/v1/customers', preparerSession.cookie, {
    customerCode: 'PW-AR-187-CUSTOMER',
    legalName: 'Playwright Receivables Acceptance Customer',
    paymentTermsDays: 30,
  });
  expect(customerResult.response.status()).toBe(201);
  const customerId = customerResult.body.customer.id;

  const invoiceResult = await api('post', '/receivables/api/v1/invoices', preparerSession.cookie, {
    customerId,
    invoiceNumber,
    issueDate: today,
    dueDate: today,
    description: 'Source invoice for debit memo and late-fee browser acceptance',
    lines: [{
      description: 'Original services',
      quantityMilli: 1000,
      unitPriceCents: 10000,
      taxCode: zeroRateTaxCode,
    }],
    taxCents: 0,
  }, { 'Idempotency-Key': 'pw-ar-187-source-invoice' });
  expect(invoiceResult.response.status()).toBe(202);
  const sourceInvoiceId = invoiceResult.body.invoice.id;

  const dispatchResult = await api('post', '/receivables/api/v1/outbox/dispatch', preparerSession.cookie, {});
  expect(dispatchResult.response.ok(), JSON.stringify(dispatchResult.body)).toBe(true);
  expect(dispatchResult.body.results, JSON.stringify(dispatchResult.body)).toEqual(expect.arrayContaining([
    expect.objectContaining({ eventType: 'AR_INVOICE_POSTED', status: 'posted' }),
  ]));
  await expect.poll(async () => {
    const result = await api('get', '/receivables/api/v1/invoices?invoiceNumber=' + invoiceNumber, preparerSession.cookie);
    return result.body.invoices?.[0]?.postingStatus;
  }, { timeout: 30_000 }).toBe('POSTED');

  // A billing preparer can prepare adjustments but cannot approve them.
  const preparer = await usePrincipal(principals.preparer);
  await expect(page.locator('#invoicesTable tr').filter({ hasText: invoiceNumber }).getByRole('button', { name: 'Debit memo' })).toBeVisible();
  await expect(page.locator('[data-workbench-tab="approvals"]')).toBeHidden();
  const debitMemo = await createDebitMemo(preparer, debitMemoNumber);

  // A user with both capabilities still cannot approve their own document.
  // Create this adjustment as the combined-role principal: the separate
  // preparer above must remain a distinct maker for the positive approval path.
  const combined = await usePrincipal(principals.selfApproval);
  const selfApprovalMemo = await createDebitMemo(combined, selfApprovalMemoNumber);
  await page.getByRole('tab', { name: /Approval queue/ }).click();
  const selfApprovalRow = page.locator('#adjustmentApprovalsTable tr').filter({ hasText: selfApprovalMemoNumber });
  await expect(selfApprovalRow).toBeVisible();
  await selfApprovalRow.getByRole('button', { name: 'Approve' }).click();
  await expect(page.locator('#workbenchMessage')).toContainText('cannot approve their own adjustment');

  // A distinct approver can approve the debit memo. Books acknowledgement,
  // not approval alone, is what changes the source invoice balance.
  const approver = await usePrincipal(principals.approver);
  await expect(page.locator('#invoicesTable tr').filter({ hasText: invoiceNumber }).getByRole('button', { name: 'Debit memo' })).toHaveCount(0);
  await expect(page.locator('[data-workbench-tab="approvals"]')).toBeVisible();
  await page.getByRole('tab', { name: /Approval queue/ }).click();
  const approvalRow = page.locator('#adjustmentApprovalsTable tr').filter({ hasText: debitMemoNumber });
  await expect(approvalRow).toBeVisible();
  const detailButton = approvalRow.getByRole('button', { name: 'Review' });
  await detailButton.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#adjustmentDetailHeading')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('#closeAdjustmentDetail')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(detailButton).toBeFocused();
  await approvalRow.getByRole('button', { name: 'Approve' }).click();
  await expect(page.locator('#workbenchMessage')).toContainText('approved and queued for Books posting');

  let invoiceRead = await api('get', '/receivables/api/v1/invoices?invoiceNumber=' + invoiceNumber, approver.cookie);
  expect(invoiceRead.body.invoices[0].balanceCents).toBe(10000);
  const debitDispatch = await api('post', '/receivables/api/v1/outbox/dispatch', approver.cookie, {});
  expect(debitDispatch.response.ok(), JSON.stringify(debitDispatch.body)).toBe(true);
  expect(debitDispatch.body.results, JSON.stringify(debitDispatch.body)).toEqual(expect.arrayContaining([
    expect.objectContaining({ eventType: 'AR_DEBIT_MEMO_POSTED', status: 'posted' }),
  ]));
  await expect.poll(async () => {
    const result = await api('get', '/receivables/api/v1/invoices?invoiceNumber=' + invoiceNumber, approver.cookie);
    return result.body.invoices?.[0]?.balanceCents;
  }, { timeout: 30_000 }).toBe(12500);

  // Only an approver can create policy versions.
  await page.getByRole('tab', { name: 'Late-fee policies' }).click();
  const policyForm = page.locator('#lateFeePolicyForm');
  await expect(policyForm).toBeVisible();
  await policyForm.locator('[name="policyCode"]').fill('PW_AR_187_ONCE');
  await policyForm.locator('[name="calculationType"]').selectOption('FIXED');
  await policyForm.locator('[name="recurrence"]').selectOption('ONCE');
  await policyForm.locator('[name="overdueDays"]').fill('1');
  await policyForm.locator('[name="fixedFeeCents"]').fill('300');
  await policyForm.locator('[name="taxCode"]').selectOption(zeroRateTaxCode);
  await policyForm.getByRole('button', { name: 'Create policy version' }).click();
  await expect(page.locator('#lateFeePoliciesTable')).toContainText('PW_AR_187_ONCE');
  await expect(page.locator('#lateFeePoliciesTable')).toContainText('v1');

  // Billing can assess under an active policy, but cannot change the policy.
  const preparerAgain = await usePrincipal(principals.preparer);
  await page.getByRole('tab', { name: 'Late-fee policies' }).click();
  await expect(page.locator('#lateFeePolicyForm')).toBeHidden();
  const assessmentForm = page.locator('#lateFeeAssessmentForm');
  await expect(assessmentForm).toBeVisible();
  await assessmentForm.locator('[name="invoiceId"]').selectOption(String(sourceInvoiceId));
  await assessmentForm.locator('[name="policyCode"]').selectOption('PW_AR_187_ONCE');
  await assessmentForm.locator('[name="assessmentDate"]').fill(assessmentDate);
  await assessmentForm.locator('[name="documentNumber"]').fill(lateFeeNumber);
  await measureUiStage('receivables.late-fee-assessment-submit', async () => {
    await assessmentForm.getByRole('button', { name: 'Assess and submit for approval' }).click();
    await expect(page.locator('#lateFeeAssessmentStatus')).toContainText('assessed and submitted for approval');
  });
  const lateFeeResult = await api('get', '/receivables/api/v1/adjustments', preparerAgain.cookie);
  const lateFee = lateFeeResult.body.adjustments.find((item) => item.documentNumber === lateFeeNumber);
  expect(lateFee).toBeTruthy();
  expect(lateFee.documentType).toBe('LATE_FEE');
  expect(lateFee.totalCents).toBe(300);
  expect(lateFee.sourceInvoiceNumber).toBe(invoiceNumber);
  expect(lateFee.policyCode).toBe('PW_AR_187_ONCE');
  expect(lateFee.assessmentPeriod).toBe('ONCE');
  // Refreshing the workbench after a successful assessment must retain both
  // the source invoice and policy so a duplicate assessment can be submitted.
  await expect(assessmentForm.locator('[name="invoiceId"]')).toHaveValue(String(sourceInvoiceId));
  await expect(assessmentForm.locator('[name="policyCode"]')).toHaveValue('PW_AR_187_ONCE');

  // Re-assessing the same invoice/policy period must not compound the fee.
  await assessmentForm.locator('[name="documentNumber"]').fill('PW-AR-187-LF-DUPLICATE');
  const duplicateButton = assessmentForm.getByRole('button', { name: 'Assess and submit for approval' });
  const duplicateDiagnostics = [];
  const isLateFeeAssessment = (url) => url.includes('/late-fees/assess');
  const onRequest = (request) => {
    if (isLateFeeAssessment(request.url())) {
      duplicateDiagnostics.push({
        event: 'request',
        method: request.method(),
        url: request.url(),
        postData: request.postData(),
      });
    }
  };
  const onRequestFailed = (request) => {
    if (isLateFeeAssessment(request.url())) {
      duplicateDiagnostics.push({
        event: 'requestfailed',
        method: request.method(),
        url: request.url(),
        error: request.failure()?.errorText,
      });
    }
  };
  const onResponse = (response) => {
    if (isLateFeeAssessment(response.url())) {
      duplicateDiagnostics.push({
        event: 'response',
        status: response.status(),
        url: response.url(),
      });
    }
  };
  const onPageError = (error) => duplicateDiagnostics.push({ event: 'pageerror', message: error.message });
  const onConsoleError = (message) => {
    if (message.type() === 'error') duplicateDiagnostics.push({ event: 'console', message: message.text() });
  };
  page.on('request', onRequest);
  page.on('requestfailed', onRequestFailed);
  page.on('response', onResponse);
  page.on('pageerror', onPageError);
  page.on('console', onConsoleError);
  await expect(duplicateButton).toBeEnabled();
  const duplicateRequestPromise = page.waitForRequest((request) =>
    isLateFeeAssessment(request.url()) && request.method() === 'POST', { timeout: 10_000 });
  await duplicateButton.click();
  let duplicateRequest;
  try {
    duplicateRequest = await duplicateRequestPromise;
  } catch (error) {
    throw new Error('Second late-fee submission did not start an HTTP request. ' + JSON.stringify({
      error: error.message,
      buttonDisabled: await duplicateButton.isDisabled(),
      form: await assessmentForm.evaluate((form) => Object.fromEntries(new FormData(form).entries())),
      diagnostics: duplicateDiagnostics,
    }));
  }
  let duplicateResponse;
  try {
    duplicateResponse = await page.waitForResponse((response) => response.request() === duplicateRequest, {
      timeout: 10_000,
    });
  } catch (error) {
    throw new Error('Second late-fee request started but no response arrived. ' + JSON.stringify({
      error: error.message,
      request: {
        url: duplicateRequest.url(),
        method: duplicateRequest.method(),
        postData: duplicateRequest.postData(),
      },
      diagnostics: duplicateDiagnostics,
    }));
  } finally {
    page.off('request', onRequest);
    page.off('requestfailed', onRequestFailed);
    page.off('response', onResponse);
    page.off('pageerror', onPageError);
    page.off('console', onConsoleError);
  }
  const duplicateResponseBody = await duplicateResponse.json();
  const duplicateRequestBody = duplicateResponse.request().postDataJSON();
  const duplicateReplayHeader = duplicateResponse.headers()['idempotent-replayed'] || null;
  expect(duplicateResponseBody, JSON.stringify({
    status: duplicateResponse.status(),
    requestBody: duplicateRequestBody,
    replayed: duplicateReplayHeader,
  })).toMatchObject({ outboxStatus: 'existing_assessment' });
  await expect(page.locator('#lateFeeAssessmentStatus')).toContainText('already exists');
  const afterDuplicate = await api('get', '/receivables/api/v1/adjustments?documentType=LATE_FEE', preparerAgain.cookie);
  expect(afterDuplicate.body.adjustments.filter((item) => item.sourceInvoiceNumber === invoiceNumber)).toHaveLength(1);
  invoiceRead = await api('get', '/receivables/api/v1/invoices?invoiceNumber=' + invoiceNumber, preparerAgain.cookie);
  expect(invoiceRead.body.invoices[0].balanceCents).toBe(12500,
    'Assessment and duplicate prevention must not change the source balance before Books acknowledgement');

  // Complete the late-fee maker/checker path in the browser and dispatch it
  // through the actual Books API. Approval alone is not a posted receivable.
  const lateFeeApprover = await usePrincipal(principals.approver);
  await page.getByRole('tab', { name: /Approval queue/ }).click();
  const lateFeeApprovalRow = page.locator('#adjustmentApprovalsTable tr').filter({ hasText: lateFeeNumber });
  await expect(lateFeeApprovalRow).toBeVisible();
  await lateFeeApprovalRow.getByRole('button', { name: 'Approve' }).click();
  await expect(page.locator('#workbenchMessage')).toContainText('approved and queued for Books posting');
  const lateFeeDispatch = await api('post', '/receivables/api/v1/outbox/dispatch', lateFeeApprover.cookie, {});
  expect(lateFeeDispatch.response.ok(), JSON.stringify(lateFeeDispatch.body)).toBe(true);
  expect(lateFeeDispatch.body.results, JSON.stringify(lateFeeDispatch.body)).toEqual(expect.arrayContaining([
    expect.objectContaining({ eventType: 'AR_LATE_FEE_POSTED', status: 'posted' }),
  ]));
  await expect.poll(async () => {
    const result = await api('get', '/receivables/api/v1/invoices?invoiceNumber=' + invoiceNumber, lateFeeApprover.cookie);
    return result.body.invoices?.[0]?.balanceCents;
  }, { timeout: 30_000 }).toBe(12800);

  // Rejection requires a reason and leaves the posted source balance unchanged.
  const preparerForRejection = await usePrincipal(principals.preparer);
  await page.getByRole('tab', { name: 'Adjustments' }).click();
  await createDebitMemo(preparerForRejection, rejectedMemoNumber);
  const rejectedMemo = (await api('get', '/receivables/api/v1/adjustments', preparerForRejection.cookie))
    .body.adjustments.find((item) => item.documentNumber === rejectedMemoNumber);
  expect(rejectedMemo).toBeTruthy();
  const approverAgain = await usePrincipal(principals.approver);
  await page.getByRole('tab', { name: /Approval queue/ }).click();
  const rejectionRow = page.locator('#adjustmentApprovalsTable tr').filter({ hasText: rejectedMemoNumber });
  await expect(rejectionRow).toBeVisible();
  const rejectButton = rejectionRow.getByRole('button', { name: 'Reject' });
  await rejectButton.click();
  const rejectionForm = page.locator('#adjustmentRejectionForm');
  await expect(page.locator('#adjustmentRejectionPanel')).toBeVisible();
  const rejectionReason = rejectionForm.locator('[name="reason"]');
  await expect(rejectionReason).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.locator('#cancelAdjustmentRejection')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(rejectButton).toBeFocused();
  await rejectButton.click();
  await expect(rejectionReason).toBeFocused();
  await expect(rejectionForm.evaluate((form) => form.checkValidity())).resolves.toBe(false);
  await rejectionReason.fill('Browser acceptance rejection: supporting work was not authorised.');
  await rejectionForm.getByRole('button', { name: 'Confirm rejection' }).click();
  await expect(page.locator('#workbenchMessage')).toContainText('Adjustment rejected');
  const rejectedRead = await api('get', '/receivables/api/v1/adjustments', approverAgain.cookie);
  expect(rejectedRead.body.adjustments.find((item) => item.documentNumber === rejectedMemoNumber).approvalStatus).toBe('REJECTED');
  invoiceRead = await api('get', '/receivables/api/v1/invoices?invoiceNumber=' + invoiceNumber, approverAgain.cookie);
  expect(invoiceRead.body.invoices[0].balanceCents).toBe(12800);

  // A read-only principal sees no preparation, policy-management or approval
  // affordances, and server-side write authorization independently denies it.
  const readOnly = await usePrincipal(principals.readOnly);
  await expect(page.locator('[data-workbench-tab="adjustments"]')).toBeHidden();
  await expect(page.locator('[data-workbench-tab="approvals"]')).toBeHidden();
  await expect(page.locator('[data-workbench-tab="policies"]')).toBeHidden();
  await expect(page.locator('#lateFeePolicyForm')).toBeHidden();
  await expect(page.locator('#lateFeeAssessmentForm')).toBeHidden();
  await expect(page.locator('#invoicesTable tr').filter({ hasText: invoiceNumber }).getByRole('button', { name: 'Debit memo' })).toHaveCount(0);
  const forbiddenWrite = await api('post',
    '/receivables/api/v1/invoices/' + sourceInvoiceId + '/debit-memos',
    readOnly.cookie,
    { debitMemoNumber: 'PW-AR-187-FORBIDDEN', memoDate: today, reason: 'Must be denied', lines: [] },
    { 'Idempotency-Key': 'pw-ar-187-readonly-denial' });
  expect(forbiddenWrite.response.status()).toBe(403);
});


test('canonical Novated workbench loads Books account selectors and opening lifecycle controls', async ({
  entryEnvironment,
  page,
}) => {
  const { baseURL, systemAdmin } = entryEnvironment;
  const cookieValue = decodeURIComponent(systemAdmin.sessionCookie.slice(systemAdmin.sessionCookie.indexOf('=') + 1));
  await page.context().addCookies([{
    name: 'entry_session',
    value: cookieValue,
    url: baseURL,
  }]);

  const response = await page.goto(new URL('/leasing', baseURL).toString());
  expect(response, 'Entry.Lease navigation should return an HTTP response').not.toBeNull();
  expect(response.status()).toBe(200);
  await expect(page).toHaveTitle(/Entry\.Lease/);

  await page.getByRole('tab', { name: 'Novated Packaging' }).click();
  await expect(page.locator('#nvp-opening-balance-panel')).toBeVisible();
  await expect(page.locator('#nvp-pool-asset-account')).toBeVisible();
  await expect(page.locator('#nvp-opening-equity-account')).toBeVisible();
  await expect(page.locator('#nvp-edit-residual-asset-account')).toBeVisible();
  await expect(page.locator('#nvp-post-opening')).toBeDisabled();
  await expect(page.locator('#nvp-reverse-opening')).toBeDisabled();
  await expect(page.locator('#nvp-opening-equity-account')).toContainText('Opening Balance Equity');
  await expect(page.locator('#nvp-settlement-posting-status')).toBeVisible();
});
