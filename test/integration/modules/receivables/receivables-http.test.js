import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createReceivablesApp } from '../../../../apps/receivables/app.js';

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
    resolveEntryLedger: () => ({ resolveLedger: () => ({ currency: 'AUD' }) }),
    idempotencyTtlMs: 5000,
    idempotencyClock: () => new Date(idempotencyNow),
    resolveEntryTax: () => ({
      getTaxCodeVersion: (_ledgerId, code, effectiveDate) => code === 'GST_FREE' ? ({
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

