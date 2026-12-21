import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import test from 'node:test';

const appSource = readFileSync(new URL('../../../../apps/receivables/public/app.js', import.meta.url), 'utf8');
const pageSource = readFileSync(new URL('../../../../apps/receivables/public/index.html', import.meta.url), 'utf8');
const apiSource = readFileSync(new URL('../../../../apps/receivables/app.js', import.meta.url), 'utf8');
const shellSource = readFileSync(new URL('../../../../public/index.html', import.meta.url), 'utf8');

test('adjustment workbench provides source-linked debit memo composition and policy-based late-fee assessment', () => {
  assert.doesNotThrow(() => new Script(appSource), 'Receivables browser script must parse');
  for (const id of [
    'adjustmentsWorkbench', 'adjustmentSourceInvoice', 'adjustmentComposer',
    'debitMemoForm', 'debitMemoReview', 'reviewDebitMemoButton', 'confirmDebitMemoButton', 'adjustmentLines', 'adjustmentsTable',
    'lateFeePolicyForm', 'lateFeePoliciesTable', 'lateFeeAssessmentForm',
    'lateFeeSourceInvoice', 'lateFeePolicySelect', 'adjustmentApprovalsTable',
    'adjustmentDetailDrawer', 'adjustmentRejectionPanel', 'adjustmentRejectionForm',
  ]) assert.match(pageSource, new RegExp('id="' + id + '"'), id + ' should be present');
  assert.match(appSource, /\/invoices\/['"] \+ encodeURIComponent\(invoiceId\) \+ ['"]\/adjustment-source/);
  assert.match(appSource, /data-adjustment-quantity/);
  assert.match(appSource, /data-adjustment-unit-price/);
  assert.match(appSource, /reviewDebitMemo/);
  assert.match(appSource, /confirmDebitMemoButton/);
  assert.match(appSource, /quantityMilli/);
  assert.match(appSource, /unitPriceCents/);
  assert.match(appSource, /submitAdjustmentRejection/);
  assert.match(appSource, /adjustmentApprovalsTable'\)\.addEventListener\('click'[\s\S]*?openAdjustmentDetail/);
  assert.match(appSource, /assessmentBalanceCents/);
  assert.match(appSource, /assessmentOverdueDays/);
  assert.match(appSource, /policyVersion/);
  assert.match(appSource, /taxAmountCents/);
  assert.match(appSource, /setCustomValidity\('Enter a rejection reason\.'\)/);
  assert.match(appSource, /\/debit-memos/);
  assert.match(appSource, /\/late-fee-policies/);
  assert.match(appSource, /\/late-fees\/assess/);
  assert.match(appSource, /\/approvals\/pending/);
  assert.match(appSource, /workbenchCapabilities\.canViewAdjustments/);
  assert.match(appSource, /workbenchCapabilities\.canManageLateFeePolicies/);
  assert.match(appSource, /workbenchCapabilities\.canAssessLateFees/);
  assert.match(appSource, /workbenchCapabilities\.canApproveAdjustments/);
  const assessmentPayload = appSource.match(/const payload = \{ policyCode:[\s\S]*?\};/);
  assert.ok(assessmentPayload, 'late-fee assessment payload should exist');
  assert.doesNotMatch(assessmentPayload[0], /amountCents|feeAmount/, 'the browser must not submit an arbitrary fee amount');
  assert.match(appSource, /The browser never submits a fee amount|Server-calculated amount/);
});

test('adjustment workbench API exposes source details and server-derived action capabilities with role-gated writes', () => {
  assert.match(apiSource, /getAdjustmentSource\(ledgerIdFor\(req\), req\.params\.id\)/);
  assert.match(apiSource, /router\.get\('\/api\/v1\/workbench\/capabilities'/);
  assert.match(apiSource, /canManageLateFeePolicies: hasDomainRole\(req, \['ar_approver'\]\)/);
  assert.match(apiSource, /router\.post\('\/api\/v1\/late-fee-policies', requireDomainRole\(\['ar_approver'\]\)/);
  assert.match(apiSource, /router\.post\('\/api\/v1\/adjustments\/:id\/approve', requireDomainRole\(\['ar_approver'\]\)/);
  assert.match(apiSource, /router\.post\('\/api\/v1\/adjustments\/:id\/reject', requireDomainRole\(\['ar_approver'\]\)/);
  assert.match(apiSource, /router\.post\('\/api\/v1\/invoices\/:id\/debit-memos', requireDomainRole\(\['ar_billing_clerk'\]/);
  assert.match(apiSource, /router\.post\('\/api\/v1\/invoices\/:id\/late-fees\/assess', requireDomainRole\(\['ar_billing_clerk'\]/);
});

test('main Receivables module links into the adjustment workbench', () => {
  assert.match(shellSource, /href="\/receivables\/"[^>]*>Open Receivables Workbench/);
});
