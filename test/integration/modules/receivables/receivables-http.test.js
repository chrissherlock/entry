import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { openReceivablesDatabase } from '../../../../apps/receivables/db.js';
import { createReceivablesService } from '../../../../apps/receivables/service.js';
import { createReceivablesApp } from '../../../../apps/receivables/app.js';

function booksMetadataFetch({ currency = 'AUD', taxVersion = () => null } = {}) {
  return async (url, init) => {
    if (!String(url).includes('/module-metadata/resolve')) return fetch(url, init);
    const body = JSON.parse(init.body);
    const taxVersions = {};
    for (const code of body.taxCodes || []) {
      taxVersions[String(code).toUpperCase()] = taxVersion(code, body.effectiveDate);
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ledgerId: body.ledgerId,
        entityId: body.entityId,
        effectiveDate: body.effectiveDate,
        functionalCurrency: currency,
        taxVersions,
      }),
    };
  };
}

test('Receivables HTTP API enforces role gates and queues invoices for Books posting', async () => {
  let role = 'ar_specialist';
  let erpGrant = null;
  let activeDuty = null;
  let idempotencyNow = new Date();
  const app = express();
  app.use(express.json());
  const receivables = createReceivablesApp({
    express,
    inMemory: true,
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'test.operator', role, ...(activeDuty ? { activeDuty } : {}) };
      if (erpGrant) {
        req.ctx = { erpStore: { getUserGrants: () => ({ modules: { receivables: erpGrant } }) } };
      }
      next();
    },
    requireAppAccess: () => (_req, _res, next) => next(),
    getLedgerId: () => 7,
    idempotencyTtlMs: 5000,
    idempotencyClock: () => new Date(idempotencyNow),
    fetchImpl: booksMetadataFetch({
      taxVersion: (code, effectiveDate) => code === 'GST_FREE' ? ({
        taxCodeId: 7, versionId: 1, code: 'GST_FREE', effectiveFrom: effectiveDate,
        rateBps: 0, appliesTo: 'both', isRecoverable: true,
        reportCategory: 'tax_free', isActive: true, provenance: 'test_fixture',
      }) : null,
    }),
  });

  // The Books reconciliation bridge supplies the authoritative account code.
  // Verify the satellite forwards it rather than dropping it at the app boundary.
  const controlBalances = receivables.getControlBalancesForSlug('default', {
    asOfDate: '2026-12-01',
    ledgerId: 7,
    moduleGuid: 'receivables-module-guid',
    controlAccountCode: 'AR-CTRL',
  });
  assert.deepEqual(controlBalances.controlAccounts, [{
    accountCode: 'AR-CTRL', balanceCents: 0, recordCount: 0,
  }]);
  assert.equal(controlBalances.moduleGuid, 'receivables-module-guid');

  app.use('/receivables', receivables);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/receivables`;

  try {
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).moduleKey, 'entry.books.ar');

    const legacyCapabilities = await fetch(`${base}/api/v1/workbench/capabilities`);
    assert.equal(legacyCapabilities.status, 200);
    assert.deepEqual(await legacyCapabilities.json(), {
      canViewAdjustments: true,
      canPrepareAdjustments: true,
      canAssessLateFees: true,
      canManageLateFeePolicies: false,
      canApproveAdjustments: false,
      canViewCreditLimitPolicies: false,
      canManageCreditLimitPolicies: false,
      canAcknowledgeCreditLimitWarnings: false,
      canPrepareCreditLimitExceptions: false,
      canDecideCreditLimitExceptions: false,
      canReverseReceiptApplications: true,
      canReverseReceipts: false,
      canManageDunning: true,
      canRecordCommunicationDelivery: true,
      canGenerateStatements: true,
      canManagePaymentPlans: true,
      canApprovePaymentPlanAdjustments: false,
      canViewReports: true,
    });

    const reconciliation = await fetch(`${base}/api/v1/reconciliation/control-balances?asOf=2026-12-01&controlAccountCode=AR-CTRL`);
    assert.equal(reconciliation.status, 200);
    const reconciliationBody = await reconciliation.json();
    assert.equal(reconciliationBody.controlAccounts[0].accountCode, 'AR-CTRL');

    // In multi-DB mode the ERP module grant is authoritative; the legacy
    // books.db ar_specialist role must not widen a billing-only grant.
    erpGrant = { operationalRole: 'operator', domainRole: 'ar_billing_clerk' };
    const billingCapabilities = await fetch(`${base}/api/v1/workbench/capabilities`);
    assert.deepEqual(await billingCapabilities.json(), {
      canViewAdjustments: true,
      canPrepareAdjustments: true,
      canAssessLateFees: true,
      canManageLateFeePolicies: false,
      canApproveAdjustments: false,
      canViewCreditLimitPolicies: false,
      canManageCreditLimitPolicies: false,
      canAcknowledgeCreditLimitWarnings: false,
      canPrepareCreditLimitExceptions: false,
      canDecideCreditLimitExceptions: false,
      canReverseReceiptApplications: false,
      canReverseReceipts: false,
      canManageDunning: false,
      canRecordCommunicationDelivery: true,
      canGenerateStatements: true,
      canManagePaymentPlans: false,
      canApprovePaymentPlanAdjustments: false,
      canViewReports: true,
    });
    const restrictedReceipt = await fetch(`${base}/api/v1/receipts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ totalCents: 1000, method: 'EFT' }),
    });
    assert.equal(restrictedReceipt.status, 403);
    assert.equal((await restrictedReceipt.json()).code, 'RECEIVABLES_DOMAIN_ROLE_REQUIRED');

    erpGrant = null;
    activeDuty = 'admin';
    const adminDutyMutation = await fetch(`${base}/api/v1/customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ customerCode: 'ADMIN-DUTY', legalName: 'Admin Duty Must Not Operate' }),
    });
    assert.equal(adminDutyMutation.status, 403);
    activeDuty = null;

    role = 'viewer';
    const forbidden = await fetch(`${base}/api/v1/customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ customerCode: 'NOPE', legalName: 'Read Only' }),
    });
    assert.equal(forbidden.status, 403);

    role = 'ar_specialist';
    const unauthorizedApproval = await fetch(`${base}/api/v1/credit-memos/999/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({}),
    });
    assert.equal(unauthorizedApproval.status, 403);

    const customerResponse = await fetch(`${base}/api/v1/customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ customerCode: 'C-100', legalName: 'API Customer' }),
    });
    assert.equal(customerResponse.status, 201);
    const customer = (await customerResponse.json()).customer;
    assert.equal(customer.ledgerId, 7);

    const invoiceResponse = await fetch(`${base}/api/v1/invoices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'Idempotency-Key': 'api-invoice-create-1' },
      body: JSON.stringify({
        customerId: customer.id,
        // A caller must not be able to override the ledger resolved by authorization.
        ledgerId: 1,
        invoiceNumber: 'API-INV-1',
        issueDate: new Date().toISOString().slice(0, 10),
        lines: [{ description: 'API work', quantityMilli: 1000, unitPriceCents: 12345, taxCode: 'GST_FREE' }],
      }),
    });
    assert.equal(invoiceResponse.status, 202);
    const invoice = (await invoiceResponse.json()).invoice;
    assert.equal(invoice.totalCents, 12345);
    assert.equal(invoice.ledgerId, 7);
    assert.equal(invoice.postingStatus, 'PENDING');

    // A retry with the same actor, route, key and payload replays the exact
    // original response and does not create a second invoice or outbox event.
    const invoiceRetry = await fetch(`${base}/api/v1/invoices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'Idempotency-Key': 'api-invoice-create-1' },
      body: JSON.stringify({
        customerId: customer.id, ledgerId: 1, invoiceNumber: 'API-INV-1',
        issueDate: new Date().toISOString().slice(0, 10),
        lines: [{ description: 'API work', quantityMilli: 1000, unitPriceCents: 12345, taxCode: 'GST_FREE' }],
      }),
    });
    assert.equal(invoiceRetry.status, 202);
    assert.equal(invoiceRetry.headers.get('idempotent-replayed'), 'true');
    assert.deepEqual((await invoiceRetry.json()).invoice, invoice);
    const conflictingRetry = await fetch(`${base}/api/v1/invoices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'Idempotency-Key': 'api-invoice-create-1' },
      body: JSON.stringify({
        customerId: customer.id, invoiceNumber: 'API-INV-DIFFERENT',
        issueDate: new Date().toISOString().slice(0, 10),
        lines: [{ description: 'Different payload', quantityMilli: 1000, unitPriceCents: 100, taxCode: 'GST_FREE' }],
      }),
    });
    assert.equal(conflictingRetry.status, 422);
    assert.match((await conflictingRetry.json()).error, /different request payload/i);

    // The response cache is short-lived in this test, but the financial key
    // tombstone must survive expiry and prevent the invoice being created again.
    idempotencyNow = new Date(idempotencyNow.getTime() + 5001);
    const expiredRetry = await fetch(`${base}/api/v1/invoices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'Idempotency-Key': 'api-invoice-create-1' },
      body: JSON.stringify({
        customerId: customer.id, ledgerId: 1, invoiceNumber: 'API-INV-1',
        issueDate: new Date().toISOString().slice(0, 10),
        lines: [{ description: 'API work', quantityMilli: 1000, unitPriceCents: 12345, taxCode: 'GST_FREE' }],
      }),
    });
    assert.equal(expiredRetry.status, 409);
    assert.equal((await expiredRetry.json()).code, 'IDEMPOTENCY_RESULT_EXPIRED');

    // Entity selection is part of the request fingerprint, not a caller-
    // controlled namespace that can bypass the same key's tombstone.
    const changedEntityRetry = await fetch(`${base}/api/v1/invoices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'Idempotency-Key': 'api-invoice-create-1', 'X-Entity-ID': 'another-entity' },
      body: JSON.stringify({
        customerId: customer.id, ledgerId: 1, invoiceNumber: 'API-INV-1',
        issueDate: new Date().toISOString().slice(0, 10),
        lines: [{ description: 'API work', quantityMilli: 1000, unitPriceCents: 12345, taxCode: 'GST_FREE' }],
      }),
    });
    assert.equal(changedEntityRetry.status, 422);
    const noKeyInvoice = await fetch(`${base}/api/v1/invoices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({
        customerId: customer.id, invoiceNumber: 'API-INV-NO-KEY',
        issueDate: new Date().toISOString().slice(0, 10),
        lines: [{ description: 'No key', quantityMilli: 1000, unitPriceCents: 100, taxCode: 'GST_FREE' }],
      }),
    });
    assert.equal(noKeyInvoice.status, 400);
    assert.equal((await noKeyInvoice.json()).code, 'IDEMPOTENCY_KEY_REQUIRED');

    // Payment plans create financial commitments and use the same strict alpha contract.
    erpGrant = { operationalRole: 'operator', domainRole: 'collections_specialist' };
    const noKeyPaymentPlan = await fetch(`${base}/api/v1/payment-plans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ customerId: customer.id, totalCents: 1000, installments: [] }),
    });
    assert.equal(noKeyPaymentPlan.status, 400);
    assert.equal((await noKeyPaymentPlan.json()).code, 'IDEMPOTENCY_KEY_REQUIRED');
    erpGrant = null;
    role = 'ar_specialist';
    const adjustmentSourceResponse = await fetch(base + '/api/v1/invoices/' + invoice.id + '/adjustment-source');
    assert.equal(adjustmentSourceResponse.status, 200);
    const adjustmentSource = (await adjustmentSourceResponse.json()).source;
    assert.equal(adjustmentSource.invoice.invoiceNumber, 'API-INV-1');
    assert.equal(adjustmentSource.eligible, false);
    assert.match(adjustmentSource.unavailableReason, /not been posted/i);

    erpGrant = { operationalRole: 'approver', domainRole: '' };
    const approverCapabilities = await fetch(`${base}/api/v1/workbench/capabilities`);
    assert.deepEqual(await approverCapabilities.json(), {
      canViewAdjustments: true,
      canPrepareAdjustments: false,
      canAssessLateFees: false,
      canManageLateFeePolicies: true,
      canApproveAdjustments: true,
      canViewCreditLimitPolicies: false,
      canManageCreditLimitPolicies: false,
      canAcknowledgeCreditLimitWarnings: false,
      canPrepareCreditLimitExceptions: false,
      canDecideCreditLimitExceptions: false,
      canReverseReceiptApplications: false,
      canReverseReceipts: true,
      canManageDunning: false,
      canRecordCommunicationDelivery: false,
      canGenerateStatements: false,
      canManagePaymentPlans: false,
      canApprovePaymentPlanAdjustments: true,
      canViewReports: true,
    });
    const approverCannotPrepareDebitMemo = await fetch(base + '/api/v1/invoices/' + invoice.id + '/debit-memos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'Idempotency-Key': 'approver-cannot-prepare-adjustment' },
      body: JSON.stringify({ debitMemoNumber: 'API-APPROVER-DM', memoDate: '2026-12-20', reason: 'Must be denied', lines: [] }),
    });
    assert.equal(approverCannotPrepareDebitMemo.status, 403);
    const approverCannotAssessLateFee = await fetch(base + '/api/v1/invoices/' + invoice.id + '/late-fees/assess', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'Idempotency-Key': 'approver-cannot-assess-fee' },
      body: JSON.stringify({ policyCode: 'STANDARD', assessmentDate: '2026-12-20' }),
    });
    assert.equal(approverCannotAssessLateFee.status, 403);

    erpGrant = { operationalRole: 'operator', domainRole: 'ar_billing_clerk' };
    const billingCannotCreatePolicy = await fetch(base + '/api/v1/late-fee-policies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'Idempotency-Key': 'billing-cannot-create-policy' },
      body: JSON.stringify({ policyCode: 'API-UNAUTHORISED', recurrence: 'ONCE', calculationType: 'FIXED', fixedFeeCents: 100, taxCode: 'GST_FREE' }),
    });
    assert.equal(billingCannotCreatePolicy.status, 403);
    const billingCannotApproveAdjustment = await fetch(base + '/api/v1/adjustments/999/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'Idempotency-Key': 'billing-cannot-approve-adjustment' },
      body: JSON.stringify({}),
    });
    assert.equal(billingCannotApproveAdjustment.status, 403);
    erpGrant = { operationalRole: 'approver', domainRole: '' };
    const approverQueue = await fetch(base + '/api/v1/approvals/pending');
    assert.equal(approverQueue.status, 200);
    erpGrant = null;
    const creditSourceResponse = await fetch(base + '/api/v1/invoices/' + invoice.id + '/credit-memo-source');
    assert.equal(creditSourceResponse.status, 200);
    const creditSource = (await creditSourceResponse.json()).source;
    assert.equal(creditSource.eligible, false);
    assert.match(creditSource.unavailableReason, /not been posted/i);
    assert.equal(creditSource.invoice.invoiceNumber, 'API-INV-1');

    const prematureCredit = await fetch(base + '/api/v1/invoices/' + invoice.id + '/credit-memos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'Idempotency-Key': 'api-credit-memo-premature-1' },
      body: JSON.stringify({
        creditMemoNumber: 'API-CM-TOO-EARLY', memoDate: '2026-12-02',
        reason: 'Must wait for original posting',
        lines: [{ originalLineId: 1, amountCents: 100 }],
      }),
    });
    assert.equal(prematureCredit.status, 409);
    assert.equal((await prematureCredit.json()).code, 'ORIGINAL_INVOICE_NOT_POSTED');


    const outboxResponse = await fetch(`${base}/api/v1/outbox`);
    assert.equal(outboxResponse.status, 200);
    const outbox = await outboxResponse.json();
    assert.equal(outbox.events.length, 1);
    assert.equal(outbox.events[0].eventType, 'AR_INVOICE_POSTED');
    
    const foreignCurrencyInvoice = await fetch(`${base}/api/v1/invoices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'Idempotency-Key': 'api-invoice-usd-blocked-1' },
      body: JSON.stringify({
        customerId: customer.id,
        invoiceNumber: 'API-INV-USD-BLOCKED',
        issueDate: new Date().toISOString().slice(0, 10),
        currency: 'USD',
        lines: [{ description: 'Foreign currency work', quantityMilli: 1000, unitPriceCents: 10000, taxCode: 'GST_FREE' }],
      }),
    });
    assert.equal(foreignCurrencyInvoice.status, 409);
    assert.equal((await foreignCurrencyInvoice.json()).code, 'FOREIGN_CURRENCY_NOT_SUPPORTED');
    const outboxAfterRejectedForeignInvoice = await (await fetch(`${base}/api/v1/outbox`)).json();
    assert.equal(outboxAfterRejectedForeignInvoice.events.length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    receivables.closeAll();
  }
});

test('Receivables audit API exposes authorised human and service-principal attribution', async () => {
  let user = { id: 42, username: 'credit.operator', displayName: 'Credit Operator', role: 'ar_specialist', activeDuty: 'operator' };
  let erpGrant = { operationalRole: 'operator', domainRole: 'ar_billing_clerk' };
  const app = express();
  app.use(express.json());
  const receivables = createReceivablesApp({
    express,
    inMemory: true,
    requireAuth: (req, _res, next) => {
      req.user = user;
      req.ctx = { erpStore: { getUserGrants: () => ({ modules: { receivables: erpGrant } }) } };
      next();
    },
    requireAppAccess: () => (_req, _res, next) => next(),
    getLedgerId: () => 9,
    idempotencyTtlMs: 5000,
  });
  app.use('/receivables', receivables);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/receivables`;
  const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' };
  try {
    const customerResponse = await fetch(`${base}/api/v1/customers`, {
      method: 'POST', headers,
      body: JSON.stringify({ customerCode: 'AUDIT-HTTP', legalName: 'Audit HTTP Customer' }),
    });
    assert.equal(customerResponse.status, 201);
    const customer = (await customerResponse.json()).customer;

    erpGrant = { operationalRole: 'operator', domainRole: 'credit_analyst' };
    const holdResponse = await fetch(`${base}/api/v1/customers/${customer.id}/credit-hold`, {
      method: 'POST',
      headers: { ...headers, 'Idempotency-Key': 'audit-http-hold-1' },
      body: JSON.stringify({ held: true, reason: 'Manual review' }),
    });
    assert.equal(holdResponse.status, 200);

    const humanAuditResponse = await fetch(`${base}/api/v1/audit?customerId=${customer.id}`);
    assert.equal(humanAuditResponse.status, 200);
    const humanAudit = (await humanAuditResponse.json()).audit;
    assert.equal(humanAudit.length, 1);
    assert.equal(humanAudit[0].actorType, 'human');
    assert.equal(humanAudit[0].actorId, 'user:42');
    assert.equal(humanAudit[0].action, 'customer.credit_hold.placed');

    user = {
      id: null, username: 'svc:ar-integration', displayName: 'Receivables Integration',
      role: 'service_token', principalType: 'service_token', isServiceToken: true,
      tokenId: 77, activeDuty: 'operator', permissions: ['cash.receive', 'audit.view'],
    };
    const receiptResponse = await fetch(`${base}/api/v1/receipts`, {
      method: 'POST',
      headers: { ...headers, 'Idempotency-Key': 'audit-http-receipt-1' },
      body: JSON.stringify({ customerId: customer.id, receiptDate: '2026-12-19', method: 'EFT', totalCents: 1000 }),
    });
    assert.equal(receiptResponse.status, 202);
    const receiptRetry = await fetch(`${base}/api/v1/receipts`, {
      method: 'POST',
      headers: { ...headers, 'Idempotency-Key': 'audit-http-receipt-1' },
      body: JSON.stringify({ customerId: customer.id, receiptDate: '2026-12-19', method: 'EFT', totalCents: 1000 }),
    });
    assert.equal(receiptRetry.status, 202);
    assert.equal(receiptRetry.headers.get('idempotent-replayed'), 'true');
    const allAudit = (await (await fetch(`${base}/api/v1/audit?customerId=${customer.id}`)).json()).audit;
    assert.equal(allAudit.length, 2);
    assert.equal(allAudit[0].actorType, 'service_token');
    assert.equal(allAudit[0].actorId, 'token:77');
    assert.equal(allAudit[0].actorDuty, 'operator');
    assert.equal(allAudit[0].action, 'receipt.created');

    erpGrant = { operationalRole: 'viewer', domainRole: 'receivables_viewer' };
    user = { id: 42, username: 'credit.operator', role: 'ar_specialist', activeDuty: 'operator' };
    const forbiddenAudit = await fetch(`${base}/api/v1/audit?customerId=${customer.id}`);
    assert.equal(forbiddenAudit.status, 403);
    assert.equal((await forbiddenAudit.json()).code, 'RECEIVABLES_DOMAIN_ROLE_REQUIRED');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    receivables.closeAll();
  }
});



test('Receivables credit policy API requires dedicated capabilities and records trusted policy changes', async () => {
  let user = { id: 42, username: 'credit.manager', displayName: 'Credit Manager', role: 'ar_specialist' };
  let erpGrant = { operationalRole: 'owner', domainRole: '' };
  let activeDuty = null;
  let ledgerId = 7;
  const app = express();
  app.use(express.json());
  const receivables = createReceivablesApp({
    express,
    inMemory: true,
    requireAuth: (req, _res, next) => {
      req.user = { ...user, ...(activeDuty ? { activeDuty } : {}) };
      if (erpGrant) req.ctx = { erpStore: { getUserGrants: () => ({ modules: { receivables: erpGrant } }) } };
      next();
    },
    requireAppAccess: () => (_req, _res, next) => next(),
    getLedgerId: () => ledgerId,
    idempotencyTtlMs: 5000,
  });
  app.use('/receivables', receivables);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/receivables/api/v1`;
  const today = new Date().toISOString().slice(0, 10);
  const tomorrow = new Date(Date.parse(`${today}T00:00:00.000Z`) + 86400000).toISOString().slice(0, 10);
  const dayAfter = new Date(Date.parse(`${today}T00:00:00.000Z`) + 2 * 86400000).toISOString().slice(0, 10);
  const jsonHeaders = (key) => ({
    'Content-Type': 'application/json',
    'X-Requested-With': 'fetch',
    ...(key ? { 'Idempotency-Key': key } : {}),
  });
  try {
    const ownerCapabilities = await (await fetch(`${base}/workbench/capabilities`)).json();
    assert.equal(ownerCapabilities.canManageCreditLimitPolicies, false,
      'generic owner tier must not inherit policy administration');
    const ownerDenied = await fetch(`${base}/credit-limit-policies`, {
      method: 'POST', headers: jsonHeaders('owner-cannot-manage-policy'),
      body: JSON.stringify({ mode: 'WARN_AND_ACKNOWLEDGE', effectiveFrom: today, reason: 'Owner tier must not manage policy' }),
    });
    assert.equal(ownerDenied.status, 403);
    assert.equal((await ownerDenied.json()).code, 'RECEIVABLES_CAPABILITY_REQUIRED');

    erpGrant = { operationalRole: 'approver', domainRole: 'ar_approver' };
    const genericApprover = await (await fetch(`${base}/workbench/capabilities`)).json();
    assert.equal(genericApprover.canDecideCreditLimitExceptions, false,
      'generic AR approver must not inherit credit-exception checker authority');

    user = {
      id: 77, username: 'policy.service-token', role: 'service',
      isServiceToken: true, principalType: 'service_token', tokenId: 77,
      permissions: ['ar.post', 'journal.approve', 'audit.view'],
    };
    erpGrant = null;
    const serviceTokenCapabilities = await (await fetch(`${base}/workbench/capabilities`)).json();
    assert.equal(serviceTokenCapabilities.canViewCreditLimitPolicies, false);
    assert.equal(serviceTokenCapabilities.canManageCreditLimitPolicies, false);
    const serviceTokenRead = await fetch(`${base}/credit-limit-policies`);
    assert.equal(serviceTokenRead.status, 403);
    const serviceTokenWrite = await fetch(`${base}/credit-limit-policies`, {
      method: 'POST', headers: jsonHeaders('service-token-cannot-manage-policy'),
      body: JSON.stringify({ mode: 'HARD_STOP', effectiveFrom: today, reason: 'Service token must not manage credit policy' }),
    });
    assert.equal(serviceTokenWrite.status, 403);

    user = { id: 42, username: 'credit.manager', displayName: 'Credit Manager', role: 'ar_specialist' };
    erpGrant = { operationalRole: 'operator', domainRole: 'credit_warning_acknowledger' };
    const warningActor = await (await fetch(`${base}/workbench/capabilities`)).json();
    assert.equal(warningActor.canAcknowledgeCreditLimitWarnings, true);
    assert.equal(warningActor.canManageCreditLimitPolicies, false);
    const warningCannotManage = await fetch(`${base}/credit-limit-policies`, {
      method: 'POST', headers: jsonHeaders('warning-actor-cannot-manage'),
      body: JSON.stringify({ mode: 'HARD_STOP', effectiveFrom: today, reason: 'Warning actor cannot administer policy' }),
    });
    assert.equal(warningCannotManage.status, 403);

    erpGrant = { operationalRole: 'operator', domainRole: 'credit_analyst' };
    const managerCapabilities = await (await fetch(`${base}/workbench/capabilities`)).json();
    assert.equal(managerCapabilities.canViewCreditLimitPolicies, true);
    assert.equal(managerCapabilities.canManageCreditLimitPolicies, true);
    assert.equal(managerCapabilities.canDecideCreditLimitExceptions, false);

    const initialPolicies = await fetch(`${base}/credit-limit-policies`);
    assert.equal(initialPolicies.status, 200);
    const initialBody = await initialPolicies.json();
    assert.deepEqual(initialBody.policies, []);
    assert.equal(initialBody.effectivePolicy.mode, 'HARD_STOP');
    assert.equal(initialBody.effectivePolicy.isFallback, true);

    const noKey = await fetch(`${base}/credit-limit-policies`, {
      method: 'POST', headers: jsonHeaders(),
      body: JSON.stringify({ mode: 'WARN_AND_ACKNOWLEDGE', effectiveFrom: today, reason: 'Enable warnings with proper policy' }),
    });
    assert.equal(noKey.status, 400);
    assert.equal((await noKey.json()).code, 'IDEMPOTENCY_KEY_REQUIRED');

    const createBody = {
      mode: 'HARD_STOP', effectiveFrom: today,
      reason: 'Keep hard stop active pending exception workflow release',
      ledgerId: 999, changedBy: 'caller-spoof', actor: 'caller-spoof',
    };
    const createdResponse = await fetch(`${base}/credit-limit-policies`, {
      method: 'POST', headers: jsonHeaders('credit-policy-create-1'), body: JSON.stringify(createBody),
    });
    assert.equal(createdResponse.status, 201);
    const created = await createdResponse.json();
    assert.equal(created.policy.ledgerId, 7);
    assert.equal(created.policy.version, 1);
    assert.equal(created.policy.changedBy, 'user:42');
    assert.equal(created.policy.mode, 'HARD_STOP');

    const replay = await fetch(`${base}/credit-limit-policies`, {
      method: 'POST', headers: jsonHeaders('credit-policy-create-1'), body: JSON.stringify(createBody),
    });
    assert.equal(replay.status, 201);
    assert.equal(replay.headers.get('idempotent-replayed'), 'true');
    assert.deepEqual((await replay.json()).policy, created.policy);

    const conflictingReplay = await fetch(`${base}/credit-limit-policies`, {
      method: 'POST', headers: jsonHeaders('credit-policy-create-1'),
      body: JSON.stringify({ ...createBody, mode: 'APPROVAL_REQUIRED' }),
    });
    assert.equal(conflictingReplay.status, 422);

    const invalidPolicy = await fetch(`${base}/credit-limit-policies`, {
      method: 'POST', headers: jsonHeaders('credit-policy-invalid'),
      body: JSON.stringify({ mode: 'INVALID', effectiveFrom: today, reason: 'This policy mode is invalid' }),
    });
    assert.equal(invalidPolicy.status, 400);
    assert.equal((await invalidPolicy.json()).code, 'INVALID_CREDIT_LIMIT_POLICY_MODE');

    const approvalModeUnavailable = await fetch(`${base}/credit-limit-policies`, {
      method: 'POST', headers: jsonHeaders('credit-policy-approval-not-yet-enabled'),
      body: JSON.stringify({ mode: 'APPROVAL_REQUIRED', effectiveFrom: today, reason: 'Approval workflow is not released yet' }),
    });
    assert.equal(approvalModeUnavailable.status, 409);
    assert.equal((await approvalModeUnavailable.json()).code, 'CREDIT_LIMIT_POLICY_MODE_NOT_AVAILABLE');

    const shortReason = await fetch(`${base}/credit-limit-policies`, {
      method: 'POST', headers: jsonHeaders('credit-policy-short-reason'),
      body: JSON.stringify({ mode: 'HARD_STOP', effectiveFrom: today, reason: 'short' }),
    });
    assert.equal(shortReason.status, 400);
    assert.equal((await shortReason.json()).code, 'CREDIT_LIMIT_POLICY_REASON_REQUIRED');

    const retroactive = await fetch(`${base}/credit-limit-policies`, {
      method: 'POST', headers: jsonHeaders('credit-policy-retroactive'),
      body: JSON.stringify({ mode: 'HARD_STOP', effectiveFrom: '2020-01-01', reason: 'Attempt retroactive policy change' }),
    });
    assert.equal(retroactive.status, 409);
    assert.equal((await retroactive.json()).code, 'CREDIT_LIMIT_POLICY_RETROACTIVE');

    const nextVersion = await fetch(`${base}/credit-limit-policies`, {
      method: 'POST', headers: jsonHeaders('credit-policy-create-2'),
      body: JSON.stringify({
        mode: 'HARD_STOP', effectiveFrom: tomorrow,
        reason: 'Keep hard-stop policy active until approval workflow is released',
      }),
    });
    assert.equal(nextVersion.status, 201);
    const nextPolicy = (await nextVersion.json()).policy;
    assert.equal(nextPolicy.version, 2);
    const staleVersion = await fetch(`${base}/credit-limit-policies`, {
      method: 'POST', headers: jsonHeaders('credit-policy-stale-version'),
      body: JSON.stringify({
        mode: 'HARD_STOP', effectiveFrom: tomorrow,
        reason: 'Duplicate effective date must not create a new policy version',
      }),
    });
    assert.equal(staleVersion.status, 409);
    assert.equal((await staleVersion.json()).code, 'CREDIT_LIMIT_POLICY_EFFECTIVE_ORDER');

    const listed = await (await fetch(`${base}/credit-limit-policies`)).json();
    assert.equal(listed.policies.length, 2);
    assert.equal(listed.policies.find((p) => p.version === 1).effectiveTo, tomorrow);
    assert.equal(listed.effectivePolicy.mode, 'HARD_STOP');

    const auditResponse = await fetch(`${base}/audit?subjectType=credit_limit_policy`);
    assert.equal(auditResponse.status, 200);
    const audit = (await auditResponse.json()).audit;
    assert.equal(audit.length, 3);
    assert.ok(audit.every((row) => row.actorId === 'user:42'));
    assert.ok(audit.some((row) => row.action === 'credit_limit_policy.created'));
    assert.ok(audit.some((row) => row.action === 'credit_limit_policy.closed'));

    const retroactiveClose = await fetch(`${base}/credit-limit-policies/${nextPolicy.id}/close`, {
      method: 'POST', headers: jsonHeaders('credit-policy-retroactive-close'),
      body: JSON.stringify({ effectiveTo: today, reason: 'Retroactive closure must be rejected' }),
    });
    assert.equal(retroactiveClose.status, 409);
    assert.equal((await retroactiveClose.json()).code, 'CREDIT_LIMIT_POLICY_RETROACTIVE');

    const close = await fetch(`${base}/credit-limit-policies/${nextPolicy.id}/close`, {
      method: 'POST', headers: jsonHeaders('credit-policy-close-2'),
      body: JSON.stringify({ effectiveTo: dayAfter, reason: 'Credit committee withdraws approval authority' }),
    });
    assert.equal(close.status, 200);
    assert.equal((await close.json()).policy.closedBy, 'user:42');
    const closeAgain = await fetch(`${base}/credit-limit-policies/${nextPolicy.id}/close`, {
      method: 'POST', headers: jsonHeaders('credit-policy-close-2-again'),
      body: JSON.stringify({ effectiveTo: dayAfter, reason: 'A closed policy version cannot be closed twice' }),
    });
    assert.equal(closeAgain.status, 409);
    assert.equal((await closeAgain.json()).code, 'CREDIT_LIMIT_POLICY_ALREADY_CLOSED');

    ledgerId = 8;
    const otherLedger = await (await fetch(`${base}/credit-limit-policies`)).json();
    assert.deepEqual(otherLedger.policies, []);
    assert.equal(otherLedger.effectivePolicy.mode, 'HARD_STOP');

    erpGrant = { operationalRole: 'operator', domainRole: 'credit_exception_preparer' };
    const preparer = await (await fetch(`${base}/workbench/capabilities`)).json();
    assert.equal(preparer.canPrepareCreditLimitExceptions, true);
    assert.equal(preparer.canManageCreditLimitPolicies, false);
    assert.equal(preparer.canDecideCreditLimitExceptions, false);

    erpGrant = { operationalRole: 'approver', domainRole: 'credit_exception_approver' };
    const checker = await (await fetch(`${base}/workbench/capabilities`)).json();
    assert.equal(checker.canDecideCreditLimitExceptions, true);
    assert.equal(checker.canPrepareCreditLimitExceptions, false);
    assert.equal(checker.canManageCreditLimitPolicies, false);

    activeDuty = 'admin';
    const adminDuty = await (await fetch(`${base}/workbench/capabilities`)).json();
    assert.equal(adminDuty.canManageCreditLimitPolicies, false);
    const adminDenied = await fetch(`${base}/credit-limit-policies`);
    assert.equal(adminDenied.status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    receivables.closeAll();
  }
});

test('Receivables warning invoice path requires dedicated capability and records trusted acknowledgement', async () => {
  let user = { id: 42, username: 'ar.warning', displayName: 'AR Warning Actor', role: 'ar_specialist' };
  let erpGrant = null;
  const app = express();
  app.use(express.json());
  const receivables = createReceivablesApp({
    express,
    inMemory: true,
    requireAuth: (req, _res, next) => {
      req.user = user;
      if (erpGrant) req.ctx = { erpStore: { getUserGrants: () => ({ modules: { receivables: erpGrant } }) } };
      next();
    },
    requireAppAccess: () => (_req, _res, next) => next(),
    getLedgerId: () => 7,
    fetchImpl: booksMetadataFetch({
      taxVersion: (code) => ({
        taxCodeId: 1, versionId: 1, code, isActive: true,
        appliesTo: 'sales', rateBps: 0, isRecoverable: false, reportCategory: 'standard',
      }),
    }),
    idempotencyTtlMs: 5000,
  });
  app.use('/receivables', receivables);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/receivables/api/v1`;
  const today = new Date().toISOString().slice(0, 10);
  const headers = (key) => ({
    'Content-Type': 'application/json', 'X-Requested-With': 'fetch',
    'Idempotency-Key': key,
  });
  try {
    const customerResponse = await fetch(`${base}/customers`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ customerCode: 'HTTP-WARN', legalName: 'HTTP Warning Customer', creditLimitCents: 1000 }),
    });
    assert.equal(customerResponse.status, 201);
    const customer = (await customerResponse.json()).customer;

    erpGrant = { operationalRole: 'operator', domainRole: 'credit_analyst' };
    const policyResponse = await fetch(`${base}/credit-limit-policies`, {
      method: 'POST', headers: headers('http-warning-policy'),
      body: JSON.stringify({
        mode: 'WARN_AND_ACKNOWLEDGE', effectiveFrom: today,
        reason: 'Enable warning acknowledgement for this HTTP acceptance fixture',
      }),
    });
    assert.equal(policyResponse.status, 201);
    assert.equal((await policyResponse.json()).policy.mode, 'WARN_AND_ACKNOWLEDGE');
    const effectivePolicy = await (await fetch(`${base}/credit-limit-policies`)).json();
    assert.equal(effectivePolicy.effectivePolicy.mode, 'WARN_AND_ACKNOWLEDGE');

    erpGrant = { operationalRole: 'operator', domainRole: 'ar_billing_clerk' };
    const spoofedAuthority = await fetch(`${base}/invoices`, {
      method: 'POST', headers: headers('http-warning-spoofed-authority'),
      body: JSON.stringify({
        customerId: customer.id, invoiceNumber: 'HTTP-WARN-SPOOF', issueDate: today,
        lines: [{ description: 'Spoofed warning permission', quantityMilli: 1000, unitPriceCents: 1500, taxCode: 'GST_FREE' }],
        creditLimitWarningReason: 'Caller must not be able to self-assert warning authority.',
        canAcknowledgeCreditLimitWarning: true,
      }),
    });
    const spoofedBody = await spoofedAuthority.json();
    assert.equal(spoofedAuthority.status, 403, JSON.stringify(spoofedBody));
    assert.equal(spoofedBody.code, 'CREDIT_LIMIT_WARNING_CAPABILITY_REQUIRED');

    erpGrant = { operationalRole: 'operator', domainRole: 'credit_warning_acknowledger' };
    const noReason = await fetch(`${base}/invoices`, {
      method: 'POST', headers: headers('http-warning-no-reason'),
      body: JSON.stringify({
        customerId: customer.id, invoiceNumber: 'HTTP-WARN-NO-REASON', issueDate: today,
        lines: [{ description: 'Missing acknowledgement reason', quantityMilli: 1000, unitPriceCents: 1500, taxCode: 'GST_FREE' }],
      }),
    });
    assert.equal(noReason.status, 400);
    assert.equal((await noReason.json()).code, 'CREDIT_LIMIT_WARNING_REASON_REQUIRED');

    const objectReason = await fetch(`${base}/invoices`, {
      method: 'POST', headers: headers('http-warning-object-reason'),
      body: JSON.stringify({
        customerId: customer.id, invoiceNumber: 'HTTP-WARN-OBJECT-REASON', issueDate: today,
        lines: [{ description: 'Object reason must not be coerced', quantityMilli: 1000, unitPriceCents: 1500, taxCode: 'GST_FREE' }],
        creditLimitWarningReason: { text: 'This object must not become an audit reason through String coercion.' },
      }),
    });
    assert.equal(objectReason.status, 400);
    assert.equal((await objectReason.json()).code, 'CREDIT_LIMIT_WARNING_REASON_REQUIRED');
    assert.equal((await (await fetch(`${base}/outbox`)).json()).events.length, 0,
      'invalid warning reason must not create a Books outbox event');

    const accepted = await fetch(`${base}/invoices`, {
      method: 'POST', headers: headers('http-warning-accepted'),
      body: JSON.stringify({
        customerId: customer.id, invoiceNumber: 'HTTP-WARN-ACCEPTED', issueDate: today,
        lines: [{ description: 'Warning acknowledged sale', quantityMilli: 1000, unitPriceCents: 1500, taxCode: 'GST_FREE' }],
        creditLimitWarningReason: 'Credit committee reviewed current group exposure and accepted this invoice risk.',
        actor: 'caller-spoofed-actor',
      }),
    });
    assert.equal(accepted.status, 202);
    const acceptedBody = await accepted.json();

    const replay = await fetch(`${base}/invoices`, {
      method: 'POST', headers: headers('http-warning-accepted'),
      body: JSON.stringify({
        customerId: customer.id, invoiceNumber: 'HTTP-WARN-ACCEPTED', issueDate: today,
        lines: [{ description: 'Warning acknowledged sale', quantityMilli: 1000, unitPriceCents: 1500, taxCode: 'GST_FREE' }],
        creditLimitWarningReason: 'Credit committee reviewed current group exposure and accepted this invoice risk.',
        actor: 'caller-spoofed-actor',
      }),
    });
    assert.equal(replay.status, 202);
    assert.equal(replay.headers.get('idempotent-replayed'), 'true');
    assert.equal((await replay.json()).invoice.id, acceptedBody.invoice.id);

    const conflictingReplay = await fetch(`${base}/invoices`, {
      method: 'POST', headers: headers('http-warning-accepted'),
      body: JSON.stringify({
        customerId: customer.id, invoiceNumber: 'HTTP-WARN-ACCEPTED', issueDate: today,
        lines: [{ description: 'Changed invoice intent', quantityMilli: 1000, unitPriceCents: 1500, taxCode: 'GST_FREE' }],
        creditLimitWarningReason: 'A different acknowledgement cannot replace the original reason.',
      }),
    });
    assert.equal(conflictingReplay.status, 422);

    const concurrentResponses = await Promise.all([1, 2].map((index) => fetch(`${base}/invoices`, {
      method: 'POST', headers: headers(`http-warning-concurrent-${index}`),
      body: JSON.stringify({
        customerId: customer.id, invoiceNumber: `HTTP-WARN-CONCURRENT-${index}`, issueDate: today,
        lines: [{ description: `Concurrent acknowledged sale ${index}`, quantityMilli: 1000, unitPriceCents: 1500, taxCode: 'GST_FREE' }],
        creditLimitWarningReason: 'Credit committee reviewed current group exposure and accepted this invoice risk.',
      }),
    })));
    assert.deepEqual(concurrentResponses.map((response) => response.status), [202, 202]);
    const concurrentBodies = await Promise.all(concurrentResponses.map((response) => response.json()));

    erpGrant = { operationalRole: 'operator', domainRole: 'credit_analyst' };
    const concurrentAudit = [];
    for (const body of concurrentBodies) {
      const response = await fetch(`${base}/audit?subjectType=invoice&subjectId=${body.invoice.id}`);
      assert.equal(response.status, 200);
      const rows = (await response.json()).audit;
      assert.equal(rows.length, 1);
      concurrentAudit.push(rows[0]);
    }
    assert.deepEqual(
      concurrentAudit.map((row) => row.after.creditLimitBreaches[0].projectedExposureCents).sort((a, b) => a - b),
      [3000, 4500]
    );

    const auditResponse = await fetch(`${base}/audit?subjectType=invoice&subjectId=${acceptedBody.invoice.id}`);
    assert.equal(auditResponse.status, 200);
    const audit = (await auditResponse.json()).audit;
    assert.equal(audit.length, 1);
    assert.equal(audit[0].action, 'credit_limit.warning_acknowledged');
    assert.equal(audit[0].actorId, 'user:42');
    assert.equal(audit[0].reason, 'Credit committee reviewed current group exposure and accepted this invoice risk.');
    assert.equal(audit[0].after.policy.mode, 'WARN_AND_ACKNOWLEDGE');
    assert.equal(audit[0].after.creditLimitBreaches[0].projectedExposureCents, 1500);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    receivables.closeAll();
  }
});


test('Receivables exception review routes require the dedicated checker capability and derive ledger scope', async () => {
  let user = { id: 91, username: 'review.operator', role: 'ar_specialist' };
  let erpGrant = { operationalRole: 'approver', domainRole: 'ar_approver' };
  const app = express();
  app.use(express.json());
  const receivables = createReceivablesApp({
    express,
    inMemory: true,
    requireAuth: (req, _res, next) => {
      req.user = user;
      if (erpGrant) {
        req.ctx = { erpStore: { getUserGrants: () => ({ modules: { receivables: erpGrant } }) } };
      }
      next();
    },
    requireAppAccess: () => (_req, _res, next) => next(),
    getLedgerId: () => 7,
  });
  app.use('/receivables', receivables);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/receivables/api/v1/credit-limit-exception-requests`;
  try {
    const genericApprover = await fetch(base);
    assert.equal(genericApprover.status, 403);
    assert.equal((await genericApprover.json()).code, 'RECEIVABLES_CAPABILITY_REQUIRED');

    erpGrant = { operationalRole: 'operator', domainRole: 'credit_analyst' };
    const policyManager = await fetch(base);
    assert.equal(policyManager.status, 403);

    erpGrant = { operationalRole: 'operator', domainRole: 'credit_warning_acknowledger' };
    const warningActor = await fetch(base);
    assert.equal(warningActor.status, 403);

    erpGrant = { operationalRole: 'operator', domainRole: 'credit_exception_preparer' };
    const maker = await fetch(base);
    assert.equal(maker.status, 403);

    erpGrant = { operationalRole: 'approver', domainRole: 'credit_exception_approver' };
    const checkerList = await fetch(base);
    assert.equal(checkerList.status, 200);
    assert.deepEqual(await checkerList.json(), {
      requests: [], nextCursor: null, hasMore: false,
    });
    const guessedId = await fetch(`${base}/999999`);
    assert.equal(guessedId.status, 404);
    assert.equal((await guessedId.json()).code, 'CREDIT_EXCEPTION_REQUEST_NOT_FOUND');

    const invalidStatus = await fetch(`${base}?status=UNRECOGNISED`);
    assert.equal(invalidStatus.status, 400);
    assert.equal((await invalidStatus.json()).code, 'INVALID_CREDIT_EXCEPTION_STATUS');

    user = {
      id: 92, username: 'review.service-token', role: 'service',
      isServiceToken: true, principalType: 'service_token', tokenId: 92,
      permissions: ['ar.post', 'journal.approve', 'audit.view'],
    };
    erpGrant = null;
    const serviceToken = await fetch(base);
    assert.equal(serviceToken.status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    receivables.closeAll();
  }
});


test('Receivables ordinary invoice route ignores forged internal credit-exception preparation fields', async () => {
  let user = { id: 71, username: 'billing.operator', displayName: 'Billing Operator', role: 'ar_specialist' };
  let erpGrant = { operationalRole: 'operator', domainRole: 'ar_billing_clerk' };
  const app = express();
  app.use(express.json());
  const receivables = createReceivablesApp({
    express, inMemory: true,
    requireAuth: (req, _res, next) => {
      req.user = user;
      req.ctx = { erpStore: { getUserGrants: () => ({ modules: { receivables: erpGrant } }) } };
      next();
    },
    requireAppAccess: () => (_req, _res, next) => next(),
    getLedgerId: () => 7,
    fetchImpl: booksMetadataFetch({
      taxVersion: (code, effectiveDate) => code === 'GST_FREE' ? ({
        taxCodeId: 7, versionId: 1, code, effectiveFrom: effectiveDate,
        rateBps: 0, appliesTo: 'sales', isRecoverable: false,
        reportCategory: 'tax_free', isActive: true,
      }) : null,
    }),
  });
  app.use('/receivables', receivables);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/receivables/api/v1`;
  const headers = (key) => ({
    'Content-Type': 'application/json',
    'X-Requested-With': 'fetch',
    ...(key ? { 'Idempotency-Key': key } : {}),
  });
  try {
    const customerResponse = await fetch(`${base}/customers`, {
      method: 'POST', headers: headers(),
      body: JSON.stringify({
        customerCode: 'HTTP-FORGED-PREPARE', legalName: 'Forged Preparation Customer',
        creditLimitCents: 1000,
      }),
    });
    assert.equal(customerResponse.status, 201);
    const customer = (await customerResponse.json()).customer;

    const invoiceResponse = await fetch(`${base}/invoices`, {
      method: 'POST', headers: headers('http-forged-exception-preparation'),
      body: JSON.stringify({
        customerId: customer.id,
        invoiceNumber: 'HTTP-FORGED-PREPARE-001',
        issueDate: new Date().toISOString().slice(0, 10),
        lines: [{
          description: 'Ordinary invoice below credit limit',
          quantityMilli: 1000, unitPriceCents: 500, taxCode: 'GST_FREE',
        }],
        creditLimitExceptionPreparation: {
          reason: 'Caller attempts to forge the internal preparation context.',
          canPrepare: true,
          token: 'not-a-service-token',
        },
        canPrepareCreditLimitException: true,
      }),
    });
    assert.equal(invoiceResponse.status, 202);
    assert.equal((await invoiceResponse.json()).invoice.invoiceNumber, 'HTTP-FORGED-PREPARE-001');

    user = { id: 72, username: 'credit.audit', displayName: 'Credit Auditor', role: 'ar_specialist' };
    erpGrant = { operationalRole: 'approver', domainRole: 'credit_analyst' };
    const audit = await (await fetch(`${base}/audit?subjectType=credit_limit_exception_request`)).json();
    assert.deepEqual(audit.audit, [],
      'ordinary invoice JSON must not create a pending credit-exception request or maker audit');
    assert.equal((await (await fetch(`${base}/invoices?customerId=${customer.id}`)).json()).invoices.length, 1);
    assert.equal((await (await fetch(`${base}/outbox`)).json()).events.length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    receivables.closeAll();
  }
});


test('Receivables checker decision API is attributable, idempotent and non-posting', async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'entry-receivables-decisions-'));
  const databasePath = path.join(dataDir, 'apps', 'receivables', 'default.db');
  mkdirSync(path.dirname(databasePath), { recursive: true });
  const seedDb = openReceivablesDatabase(databasePath);
  const seedService = createReceivablesService(seedDb);
  const today = new Date().toISOString().slice(0, 10);
  const maker = { type: 'human', id: 'user:101', label: 'Request Maker' };
  let user = { id: 102, username: 'credit.checker', displayName: 'Credit Checker', role: 'ar_specialist' };
  let erpGrant = { operationalRole: 'approver', domainRole: 'credit_exception_approver' };
  let ledgerId = 7;
  const app = express();
  app.use(express.json());
  const receivables = createReceivablesApp({
    express, dataDir,
    requireAuth: (req, _res, next) => {
      req.user = user;
      req.ctx = { erpStore: { getUserGrants: () => ({ modules: { receivables: erpGrant } }) } };
      next();
    },
    requireAppAccess: () => (_req, _res, next) => next(),
    getLedgerId: () => ledgerId,
  });
  app.use('/receivables', receivables);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/receivables/api/v1`;
  const headers = (key) => ({
    'Content-Type': 'application/json',
    'X-Requested-With': 'fetch',
    ...(key ? { 'Idempotency-Key': key } : {}),
  });
  const prepare = (customerId, invoiceNumber) => seedService.prepareCreditLimitException({
    ledgerId: 7, customerId, invoiceNumber, issueDate: today,
    lines: [{
      description: 'HTTP credit exception decision test',
      quantityMilli: 1000, unitPriceCents: 1500, taxCode: 'GST_FREE',
    }],
    reason: 'Customer order requires an independently reviewed exception to the current credit ceiling.',
    actor: maker,
    canPrepareCreditLimitException: true,
  });
  try {
    seedDb.prepare(`
      INSERT INTO ar_credit_limit_policies (
        ledger_id, version, mode, effective_from, changed_by, change_reason
      ) VALUES (7, 1, 'APPROVAL_REQUIRED', ?, ?, ?)
    `).run(today, 'user:policy.manager', 'Seed the isolated HTTP checker decision fixture');
    const approveCustomer = seedService.createCustomer({
      ledgerId: 7, customerCode: 'HTTP-DECISION-APPROVE',
      legalName: 'HTTP Decision Approval Customer', creditLimitCents: 1000,
    });
    const rejectCustomer = seedService.createCustomer({
      ledgerId: 7, customerCode: 'HTTP-DECISION-REJECT',
      legalName: 'HTTP Decision Rejection Customer', creditLimitCents: 1000,
    });
    const approveRequest = prepare(approveCustomer.id, 'HTTP-DECISION-APPROVE-001').request;
    const rejectRequest = prepare(rejectCustomer.id, 'HTTP-DECISION-REJECT-001').request;
    seedService.close();

    const genericApprover = async () => {
      erpGrant = { operationalRole: 'approver', domainRole: 'ar_approver' };
      const response = await fetch(`${base}/credit-limit-exception-requests/${approveRequest.id}/approve`, {
        method: 'POST', headers: headers('http-decision-generic-approver'),
        body: JSON.stringify({ reason: 'Generic AR approver is not a credit exception checker.' }),
      });
      assert.equal(response.status, 403);
    };
    await genericApprover();

    erpGrant = { operationalRole: 'approver', domainRole: 'credit_exception_approver' };
    user = { id: 101, username: 'credit.maker', displayName: 'Request Maker', role: 'ar_specialist' };
    const selfApproval = await fetch(`${base}/credit-limit-exception-requests/${approveRequest.id}/approve`, {
      method: 'POST', headers: headers('http-decision-self-approval'),
      body: JSON.stringify({ reason: 'The request maker cannot approve their own request.' }),
    });
    assert.equal(selfApproval.status, 403);
    assert.equal((await selfApproval.json()).code, 'SOD_SELF_APPROVAL_FORBIDDEN');

    user = { id: 102, username: 'credit.checker', displayName: 'Credit Checker', role: 'ar_specialist' };
    const missingKey = await fetch(`${base}/credit-limit-exception-requests/${approveRequest.id}/approve`, {
      method: 'POST', headers: headers(),
      body: JSON.stringify({ reason: 'Independent checker reviewed the invoice and current exposure.' }),
    });
    assert.equal(missingKey.status, 400);
    assert.equal((await missingKey.json()).code, 'IDEMPOTENCY_KEY_REQUIRED');

    const invalidReason = await fetch(`${base}/credit-limit-exception-requests/${approveRequest.id}/approve`, {
      method: 'POST', headers: headers('http-decision-invalid-reason'),
      body: JSON.stringify({ reason: { text: 'A JSON object is not a reason string.' }, actor: { id: maker.id } }),
    });
    assert.equal(invalidReason.status, 400);
    assert.equal((await invalidReason.json()).code, 'CREDIT_EXCEPTION_DECISION_REASON_REQUIRED');

    const approvalBody = {
      reason: 'Independent checker reviewed the exact invoice and current customer exposure.',
      actor: { id: maker.id, type: 'human' },
      decidedBy: maker.id,
    };
    const approvalResponse = await fetch(`${base}/credit-limit-exception-requests/${approveRequest.id}/approve`, {
      method: 'POST', headers: headers('http-decision-approve-001'),
      body: JSON.stringify(approvalBody),
    });
    assert.equal(approvalResponse.status, 202);
    const approval = await approvalResponse.json();
    assert.equal(approval.request.status, 'PENDING_APPROVAL');
    assert.equal(approval.request.decisionStatus, 'APPROVED_PENDING_EXECUTION');
    assert.equal(approval.decision.actor.id, 'user:102',
      'decision actor must be derived from the authenticated principal, not request JSON');
    assert.equal(approval.request.invoiceId, null);
    assert.equal(approval.invoice, undefined);

    const approvalReplay = await fetch(`${base}/credit-limit-exception-requests/${approveRequest.id}/approve`, {
      method: 'POST', headers: headers('http-decision-approve-001'),
      body: JSON.stringify(approvalBody),
    });
    assert.equal(approvalReplay.status, 202);
    assert.equal(approvalReplay.headers.get('idempotent-replayed'), 'true');
    assert.equal((await approvalReplay.json()).decision.id, approval.decision.id);

    const changedReplay = await fetch(`${base}/credit-limit-exception-requests/${approveRequest.id}/approve`, {
      method: 'POST', headers: headers('http-decision-approve-001'),
      body: JSON.stringify({ ...approvalBody, reason: 'Changed checker reason cannot reuse the original key.' }),
    });
    assert.equal(changedReplay.status, 422);

    const exactNewKeyReplay = await fetch(`${base}/credit-limit-exception-requests/${approveRequest.id}/approve`, {
      method: 'POST', headers: headers('http-decision-approve-replay'),
      body: JSON.stringify(approvalBody),
    });
    assert.equal(exactNewKeyReplay.status, 202);
    assert.equal((await exactNewKeyReplay.json()).replayed, true);

    const conflictingDecision = await fetch(`${base}/credit-limit-exception-requests/${approveRequest.id}/reject`, {
      method: 'POST', headers: headers('http-decision-conflicting-reject'),
      body: JSON.stringify({ reason: 'A conflicting rejection cannot replace an immutable approval decision.' }),
    });
    assert.equal(conflictingDecision.status, 409);
    assert.equal((await conflictingDecision.json()).code, 'CREDIT_EXCEPTION_DECISION_CONFLICT');

    const pending = await (await fetch(`${base}/credit-limit-exception-requests`)).json();
    assert.deepEqual(pending.requests.map((request) => request.id), [rejectRequest.id]);
    const approvedQueue = await (await fetch(`${base}/credit-limit-exception-requests?status=APPROVED_PENDING_EXECUTION`)).json();
    assert.deepEqual(approvedQueue.requests.map((request) => request.id), [approveRequest.id]);
    const details = await (await fetch(`${base}/credit-limit-exception-requests/${approveRequest.id}`)).json();
    assert.equal(details.request.decisionStatus, 'APPROVED_PENDING_EXECUTION');

    const rejectReason = 'Credit committee declines the proposed order based on current customer risk.';
    const rejectResponse = await fetch(`${base}/credit-limit-exception-requests/${rejectRequest.id}/reject`, {
      method: 'POST', headers: headers('http-decision-reject-001'),
      body: JSON.stringify({ reason: rejectReason }),
    });
    assert.equal(rejectResponse.status, 200);
    const rejected = await rejectResponse.json();
    assert.equal(rejected.request.status, 'REJECTED');
    assert.equal(rejected.decisionStatus, 'REJECTED');
    assert.equal(rejected.decision.actor.id, 'user:102');

    const rejectReplay = await fetch(`${base}/credit-limit-exception-requests/${rejectRequest.id}/reject`, {
      method: 'POST', headers: headers('http-decision-reject-001'),
      body: JSON.stringify({ reason: rejectReason }),
    });
    assert.equal(rejectReplay.status, 200);
    assert.equal(rejectReplay.headers.get('idempotent-replayed'), 'true');

    ledgerId = 8;
    const crossLedger = await fetch(`${base}/credit-limit-exception-requests/${approveRequest.id}`);
    assert.equal(crossLedger.status, 404);
    ledgerId = 7;

    assert.equal((await (await fetch(`${base}/invoices`)).json()).invoices.length, 0);
    assert.equal((await (await fetch(`${base}/outbox`)).json()).events.length, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    receivables.closeAll();
    rmSync(dataDir, { recursive: true, force: true });
  }
});



test('Receivables approved credit exception execution API is capability-gated, idempotent and attributable', async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'entry-receivables-execution-'));
  const databasePath = path.join(dataDir, 'apps', 'receivables', 'default.db');
  mkdirSync(path.dirname(databasePath), { recursive: true });
  const seedDb = openReceivablesDatabase(databasePath);
  const resolveTax = () => ({
    getTaxCodeVersion: (_ledgerId, code, effectiveDate) => code === 'GST_FREE' ? ({
      taxCodeId: 7, versionId: 1, code: 'GST_FREE', effectiveFrom: effectiveDate,
      rateBps: 0, appliesTo: 'sales', isRecoverable: false,
      reportCategory: 'tax_free', isActive: true, provenance: 'execution_http_fixture',
    }) : null,
  });
  const seedService = createReceivablesService(seedDb, {
    getTaxCodeVersion: resolveTax().getTaxCodeVersion,
  });
  const today = new Date().toISOString().slice(0, 10);
  const maker = { type: 'human', id: 'user:201', label: 'Request Maker' };
  const checker = { type: 'human', id: 'user:202', label: 'Independent Checker' };
  let user = { id: 202, username: 'credit.executor', displayName: 'Credit Executor', role: 'ar_specialist' };
  let erpGrant = { operationalRole: 'approver', domainRole: 'credit_exception_approver' };
  let ledgerId = 7;
  const app = express();
  app.use(express.json());
  const receivables = createReceivablesApp({
    express, dataDir,
    requireAuth: (req, _res, next) => {
      req.user = user;
      req.ctx = { erpStore: { getUserGrants: () => ({ modules: { receivables: erpGrant } }) } };
      next();
    },
    requireAppAccess: () => (_req, _res, next) => next(),
    getLedgerId: () => ledgerId,
    fetchImpl: booksMetadataFetch({ taxVersion: (code, date) => resolveTax().getTaxCodeVersion(ledgerId, code, date) }),
  });
  app.use('/receivables', receivables);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/receivables/api/v1`;
  const headers = (key) => ({
    'Content-Type': 'application/json',
    'X-Requested-With': 'fetch',
    ...(key ? { 'Idempotency-Key': key } : {}),
  });
  try {
    seedDb.prepare(`
      INSERT INTO ar_credit_limit_policies (
        ledger_id, version, mode, effective_from, changed_by, change_reason
      ) VALUES (7, 1, 'APPROVAL_REQUIRED', ?, ?, ?)
    `).run(today, 'user:policy.manager', 'Seed the isolated HTTP execution fixture');
    const customer = seedService.createCustomer({
      ledgerId: 7, customerCode: 'HTTP-EXECUTION-CUSTOMER',
      legalName: 'HTTP Execution Customer', creditLimitCents: 1000,
    });
    const prepared = seedService.prepareCreditLimitException({
      ledgerId: 7, customerId: customer.id, invoiceNumber: 'HTTP-EXECUTION-001',
      issueDate: today,
      lines: [{ description: 'Approved HTTP execution line', quantityMilli: 1000, unitPriceCents: 1500, taxCode: 'GST_FREE' }],
      reason: 'Maker documented the customer order and current credit exposure.',
      actor: maker, canPrepareCreditLimitException: true,
    }).request;
    seedService.decideCreditLimitException(7, prepared.id, 'APPROVE',
      'Independent checker reviewed the exact invoice intent and current exposure.', checker);
    seedService.close();

    erpGrant = { operationalRole: 'approver', domainRole: 'ar_approver' };
    const genericApprover = await fetch(`${base}/credit-limit-exception-requests/${prepared.id}/execute`, {
      method: 'POST', headers: headers('http-execution-generic-approver'),
    });
    assert.equal(genericApprover.status, 403);

    erpGrant = { operationalRole: 'approver', domainRole: 'credit_exception_approver' };
    const missingKey = await fetch(`${base}/credit-limit-exception-requests/${prepared.id}/execute`, {
      method: 'POST', headers: headers(),
    });
    assert.equal(missingKey.status, 400);
    assert.equal((await missingKey.json()).code, 'IDEMPOTENCY_KEY_REQUIRED');

    const executeBody = { actor: { type: 'human', id: maker.id }, decidedBy: maker.id };
    const response = await fetch(`${base}/credit-limit-exception-requests/${prepared.id}/execute`, {
      method: 'POST', headers: headers('http-execution-001'),
      body: JSON.stringify(executeBody),
    });
    const executed = await response.json();
    assert.equal(response.status, 200, JSON.stringify(executed));
    assert.equal(executed.request.status, 'APPROVED');
    assert.equal(executed.request.decidedBy, checker.id);
    assert.equal(executed.request.invoiceId, executed.invoice.id);
    const verifyDb = openReceivablesDatabase(databasePath);
    try {
      assert.equal(verifyDb.prepare('SELECT created_by AS createdBy FROM ar_invoices WHERE id = ?').get(executed.invoice.id).createdBy, checker.id,
        'execution attribution must come from the authenticated principal, not body actor claims');
    } finally {
      verifyDb.close();
    }

    const replay = await fetch(`${base}/credit-limit-exception-requests/${prepared.id}/execute`, {
      method: 'POST', headers: headers('http-execution-001'),
      body: JSON.stringify(executeBody),
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.headers.get('idempotent-replayed'), 'true');
    assert.equal((await replay.json()).invoice.id, executed.invoice.id);

    const newKeyReplay = await fetch(`${base}/credit-limit-exception-requests/${prepared.id}/execute`, {
      method: 'POST', headers: headers('http-execution-replay'),
    });
    assert.equal(newKeyReplay.status, 200);
    assert.equal((await newKeyReplay.json()).replayed, true);

    const invoices = await (await fetch(`${base}/invoices`)).json();
    const outbox = await (await fetch(`${base}/outbox`)).json();
    assert.equal(invoices.invoices.length, 1);
    assert.equal(outbox.events.length, 1);

    ledgerId = 8;
    const crossLedger = await fetch(`${base}/credit-limit-exception-requests/${prepared.id}/execute`, {
      method: 'POST', headers: headers('http-execution-cross-ledger'),
    });
    assert.equal(crossLedger.status, 404);
    ledgerId = 7;
  } finally {
    await new Promise((resolve) => server.close(resolve));
    receivables.closeAll();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
