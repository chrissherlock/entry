import { expect, test as base } from '@playwright/test';
import { loginPrincipal, provisionEntryEnvironment } from './fixtures/entry-environment.js';

const test = base.extend({
  entryEnvironment: [async ({}, use, workerInfo) => {
    const environment = await provisionEntryEnvironment({
      baseURL: workerInfo.project.use.baseURL,
      dataDir: workerInfo.project.use.entryDataDir,
    });
    await use(environment);
  }, { scope: 'worker' }],
});

test('Receivables debit-memo and late-fee workbench enforces browser workflows and maker/checker controls', async ({
  entryEnvironment,
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const { baseURL, principals } = entryEnvironment;
  const today = '2026-12-20';
  const invoiceNumber = 'PW-AR-187-SOURCE';
  const debitMemoNumber = 'PW-AR-187-DM-APPROVE';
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
    const session = await loginPrincipal(baseURL, principal);
    await page.context().clearCookies();
    await page.context().addCookies([{
      name: 'entry_session',
      value: decodeURIComponent(session.cookie.split('=', 2)[1]),
      url: baseURL,
    }]);
    await page.goto('/receivables/');
    await expect(page).toHaveTitle(/Entry\.Receivables/);
    await expect(page.locator('#adjustmentsWorkbench')).toBeVisible();
    return session;
  }

  async function createDebitMemo(session, number) {
    const invoiceRow = page.locator('#invoicesTable tr').filter({ hasText: invoiceNumber });
    await expect(invoiceRow).toBeVisible();
    await invoiceRow.getByRole('button', { name: 'Debit memo' }).click();
    await expect(page.locator('#adjustmentComposer')).toBeVisible();
    await expect(page.locator('#debitMemoForm')).toBeVisible();
    await expect(page.locator('#reviewDebitMemoButton')).toBeDisabled();

    const form = page.locator('#debitMemoForm');
    await form.locator('[name="debitMemoNumber"]').fill(number);
    await form.locator('[name="memoDate"]').fill(today);
    await form.locator('[name="reason"]').fill('Browser acceptance test adjustment');
    const line = page.locator('[data-adjustment-line]').first();
    await line.locator('[data-adjustment-description]').fill('Additional approved services');
    await line.locator('[data-adjustment-quantity]').fill('1');
    await line.locator('[data-adjustment-unit-price]').fill('2500');
    await line.locator('[data-adjustment-tax]').selectOption(zeroRateTaxCode);
    await expect(page.locator('#reviewDebitMemoButton')).toBeEnabled();
    await page.locator('#reviewDebitMemoButton').click();
    await expect(page.locator('#debitMemoReview')).toBeVisible();
    await expect(page.locator('#debitMemoReviewBody')).toContainText(number);
    await page.locator('#confirmDebitMemoButton').click();
    await expect(page.locator('#workbenchMessage')).toContainText('submitted for approval');
    const { body } = await api('get', '/receivables/api/v1/adjustments', session.cookie);
    const adjustment = body.adjustments.find((item) => item.documentNumber === number);
    expect(adjustment, 'submitted debit memo should be persisted and linked to its source').toBeTruthy();
    expect(adjustment.sourceInvoiceNumber).toBe(invoiceNumber);
    expect(adjustment.approvalStatus).toBe('PENDING_APPROVAL');
    return adjustment;
  }

  // Use Books' effective tax configuration instead of assuming a tax-code ID.
  const preparerSession = await loginPrincipal(baseURL, principals.preparer);
  const taxResult = await api('get', '/api/v1/tax/config?effectiveDate=2026-11-01', preparerSession.cookie);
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
    issueDate: '2026-11-01',
    dueDate: '2026-12-01',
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
  const combined = await usePrincipal(principals.selfApproval);
  await page.getByRole('tab', { name: /Approval queue/ }).click();
  const selfApprovalRow = page.locator('#adjustmentApprovalsTable tr').filter({ hasText: debitMemoNumber });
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
  await approvalRow.getByRole('button', { name: 'Approve' }).click();
  await expect(page.locator('#workbenchMessage')).toContainText('approved and queued for Books posting');

  let invoiceRead = await api('get', '/receivables/api/v1/invoices?invoiceNumber=' + invoiceNumber, approver.cookie);
  expect(invoiceRead.body.invoices[0].balanceCents).toBe(10000);
  const debitDispatch = await api('post', '/receivables/api/v1/outbox/dispatch', approver.cookie, {});
  expect(debitDispatch.response.ok(), JSON.stringify(debitDispatch.body)).toBe(true);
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
  await assessmentForm.locator('[name="assessmentDate"]').fill(today);
  await assessmentForm.locator('[name="documentNumber"]').fill(lateFeeNumber);
  await assessmentForm.getByRole('button', { name: 'Assess and submit for approval' }).click();
  await expect(page.locator('#lateFeeAssessmentStatus')).toContainText('assessed and submitted for approval');
  const lateFeeResult = await api('get', '/receivables/api/v1/adjustments', preparerAgain.cookie);
  const lateFee = lateFeeResult.body.adjustments.find((item) => item.documentNumber === lateFeeNumber);
  expect(lateFee).toBeTruthy();
  expect(lateFee.documentType).toBe('LATE_FEE');
  expect(lateFee.totalCents).toBe(300);
  expect(lateFee.sourceInvoiceNumber).toBe(invoiceNumber);

  // Re-assessing the same invoice/policy period must not compound the fee.
  await assessmentForm.locator('[name="documentNumber"]').fill('PW-AR-187-LF-DUPLICATE');
  await assessmentForm.getByRole('button', { name: 'Assess and submit for approval' }).click();
  await expect(page.locator('#lateFeeAssessmentStatus')).toContainText('already exists');
  const afterDuplicate = await api('get', '/receivables/api/v1/adjustments?documentType=LATE_FEE', preparerAgain.cookie);
  expect(afterDuplicate.body.adjustments.filter((item) => item.sourceInvoiceNumber === invoiceNumber)).toHaveLength(1);

  // Rejection requires a reason and leaves the source invoice unchanged.
  await page.getByRole('tab', { name: 'Adjustments' }).click();
  await createDebitMemo(preparerAgain, rejectedMemoNumber);
  const rejectedMemo = (await api('get', '/receivables/api/v1/adjustments', preparerAgain.cookie))
    .body.adjustments.find((item) => item.documentNumber === rejectedMemoNumber);
  expect(rejectedMemo).toBeTruthy();
  const approverAgain = await usePrincipal(principals.approver);
  await page.getByRole('tab', { name: /Approval queue/ }).click();
  const rejectionRow = page.locator('#adjustmentApprovalsTable tr').filter({ hasText: rejectedMemoNumber });
  await expect(rejectionRow).toBeVisible();
  await rejectionRow.getByRole('button', { name: 'Reject' }).click();
  const rejectionForm = page.locator('#adjustmentRejectionForm');
  await expect(page.locator('#adjustmentRejectionPanel')).toBeVisible();
  await expect(rejectionForm.evaluate((form) => form.checkValidity())).resolves.toBe(false);
  await rejectionForm.locator('[name="reason"]').fill('Browser acceptance rejection: supporting work was not authorised.');
  await rejectionForm.getByRole('button', { name: 'Confirm rejection' }).click();
  await expect(page.locator('#workbenchMessage')).toContainText('Adjustment rejected');
  const rejectedRead = await api('get', '/receivables/api/v1/adjustments', approverAgain.cookie);
  expect(rejectedRead.body.adjustments.find((item) => item.documentNumber === rejectedMemoNumber).approvalStatus).toBe('REJECTED');
  invoiceRead = await api('get', '/receivables/api/v1/invoices?invoiceNumber=' + invoiceNumber, approverAgain.cookie);
  expect(invoiceRead.body.invoices[0].balanceCents).toBe(12500);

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
