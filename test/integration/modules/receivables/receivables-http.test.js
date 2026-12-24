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
      canViewCreditLimitPolicies: false,
      canManageCreditLimitPolicies: false,
      canAcknowledgeCreditLimitWarnings: false,
      canPrepareCreditLimitExceptions: false,
      canDecideCreditLimitExceptions: false,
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

    ledgerId = 8;
    const approvalModeAvailable = await fetch(`${base}/credit-limit-policies`, {
      method: 'POST', headers: jsonHeaders('credit-policy-approval-enabled'),
      body: JSON.stringify({ mode: 'APPROVAL_REQUIRED', effectiveFrom: today, reason: 'Enable the independent checker workflow' }),
    });
    assert.equal(approvalModeAvailable.status, 201);
    assert.equal((await approvalModeAvailable.json()).policy.mode, 'APPROVAL_REQUIRED');
    ledgerId = 7;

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
    resolveEntryLedger: () => ({ resolveLedger: () => ({ currency: 'AUD' }) }),
    resolveEntryTax: () => ({
      getTaxCodeVersion: (_ledgerId, code) => ({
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

test('Receivables approval-required API separates maker and checker and commits only after independent approval', async () => {
  let user = { id: 10, username: 'ar.operator', displayName: 'AR Operator', role: 'ar_specialist' };
  let erpGrant = null;
  let ledgerId = 7;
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
    getLedgerId: () => ledgerId,
    resolveEntryLedger: () => ({ resolveLedger: () => ({ currency: 'AUD' }) }),
    resolveEntryTax: () => ({
      getTaxCodeVersion: (_ledgerId, code, effectiveDate) => code === 'GST_FREE' ? ({
        taxCodeId: 7, versionId: 1, code: 'GST_FREE', effectiveFrom: effectiveDate,
        rateBps: 0, appliesTo: 'both', isRecoverable: false,
        reportCategory: 'tax_free', isActive: true, provenance: 'test_fixture',
      }) : null,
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
  const setIdentity = (id, domainRole, operationalRole = 'operator') => {
    user = { id, username: `user-${id}`, displayName: `User ${id}`, role: 'ar_specialist' };
    erpGrant = domainRole ? { operationalRole, domainRole } : null;
  };
  const invoiceBody = (customerId, invoiceNumber) => ({
    customerId, invoiceNumber, issueDate: today,
    lines: [{ description: 'Approved contract supply', quantityMilli: 1000, unitPriceCents: 1500, taxCode: 'GST_FREE' }],
    reason: 'Signed purchase contract and verified customer payment history support the request.',
  });
  try {
    const customerResponse = await fetch(`${base}/customers`, {
      method: 'POST', headers: headers('exception-http-customer'),
      body: JSON.stringify({ customerCode: 'HTTP-EXCEPTION', legalName: 'HTTP Exception Customer', creditLimitCents: 1000 }),
    });
    assert.equal(customerResponse.status, 201);
    const customer = (await customerResponse.json()).customer;

    setIdentity(20, 'credit_analyst');
    const policyResponse = await fetch(`${base}/credit-limit-policies`, {
      method: 'POST', headers: headers('exception-http-policy'),
      body: JSON.stringify({
        mode: 'APPROVAL_REQUIRED', effectiveFrom: today,
        reason: 'Independent checker approval required for customer credit breaches',
      }),
    });
    assert.equal(policyResponse.status, 201);
    assert.equal((await policyResponse.json()).policy.mode, 'APPROVAL_REQUIRED');

    const managerPrepare = await fetch(`${base}/credit-limit-exception-requests`, {
      method: 'POST', headers: headers('exception-manager-cannot-prepare'),
      body: JSON.stringify({ ...invoiceBody(customer.id, 'HTTP-EX-MANAGER'), reason: 'Manager cannot act as the request maker.' }),
    });
    assert.equal(managerPrepare.status, 403);
    assert.equal((await managerPrepare.json()).code, 'RECEIVABLES_CAPABILITY_REQUIRED');

    setIdentity(30, 'ar_billing_clerk');
    const directInvoiceBypass = await fetch(`${base}/invoices`, {
      method: 'POST', headers: headers('exception-direct-invoice-bypass'),
      body: JSON.stringify({
        ...invoiceBody(customer.id, 'HTTP-EX-DIRECT-BYPASS'),
        creditExceptionApproval: { requestId: 1, reason: 'Caller spoofed approval.' },
        canDecideCreditLimitException: true,
        creditExceptionRequest: { reason: 'Caller spoofed maker request.' },
        canPrepareCreditLimitException: true,
      }),
    });
    assert.equal(directInvoiceBypass.status, 409);
    assert.equal((await directInvoiceBypass.json()).code, 'CREDIT_LIMIT_APPROVAL_REQUIRED');
    assert.equal((await (await fetch(`${base}/outbox`)).json()).events.length, 0);

    setIdentity(40, 'credit_exception_preparer');
    const preparerCapabilities = await (await fetch(`${base}/workbench/capabilities`)).json();
    assert.equal(preparerCapabilities.canPrepareCreditLimitExceptions, true);
    assert.equal(preparerCapabilities.canDecideCreditLimitExceptions, false);

    const missingReason = await fetch(`${base}/credit-limit-exception-requests`, {
      method: 'POST', headers: headers('exception-missing-reason'),
      body: JSON.stringify({ ...invoiceBody(customer.id, 'HTTP-EX-MISSING-REASON'), reason: '' }),
    });
    assert.equal(missingReason.status, 400);
    assert.equal((await missingReason.json()).code, 'CREDIT_EXCEPTION_REQUEST_REASON_REQUIRED');

    const objectReason = await fetch(`${base}/credit-limit-exception-requests`, {
      method: 'POST', headers: headers('exception-object-reason'),
      body: JSON.stringify({ ...invoiceBody(customer.id, 'HTTP-EX-OBJECT-REASON'), reason: { text: 'Must not be coerced into an approval reason.' } }),
    });
    assert.equal(objectReason.status, 400);
    assert.equal((await objectReason.json()).code, 'CREDIT_EXCEPTION_REQUEST_REASON_REQUIRED');

    const created = await fetch(`${base}/credit-limit-exception-requests`, {
      method: 'POST', headers: headers('exception-http-request'),
      body: JSON.stringify(invoiceBody(customer.id, 'HTTP-EX-APPROVE-001')),
    });
    assert.equal(created.status, 201);
    const createdBody = await created.json();
    assert.equal(createdBody.request.status, 'PENDING_APPROVAL');
    assert.equal(createdBody.invoice, null);
    assert.equal(createdBody.outboxStatus, 'none');

    const replayRequest = await fetch(`${base}/credit-limit-exception-requests`, {
      method: 'POST', headers: headers('exception-http-request'),
      body: JSON.stringify(invoiceBody(customer.id, 'HTTP-EX-APPROVE-001')),
    });
    assert.equal(replayRequest.status, 201);
    assert.equal(replayRequest.headers.get('idempotent-replayed'), 'true');
    assert.equal((await replayRequest.json()).request.id, createdBody.request.id);

    const conflictingRequestReplay = await fetch(`${base}/credit-limit-exception-requests`, {
      method: 'POST', headers: headers('exception-http-request'),
      body: JSON.stringify({ ...invoiceBody(customer.id, 'HTTP-EX-APPROVE-001'), description: 'Changed intent' }),
    });
    assert.equal(conflictingRequestReplay.status, 422);

    const makerList = await fetch(`${base}/credit-limit-exception-requests`);
    assert.equal(makerList.status, 403);

    const selfApproval = await fetch(`${base}/credit-limit-exception-requests/${createdBody.request.id}/approve`, {
      method: 'POST', headers: headers('exception-self-approval'),
      body: JSON.stringify({ reason: 'Maker tries to approve their own request.' }),
    });
    assert.equal(selfApproval.status, 403);

    setIdentity(50, 'credit_exception_approver', 'approver');
    const checkerCapabilities = await (await fetch(`${base}/workbench/capabilities`)).json();
    assert.equal(checkerCapabilities.canPrepareCreditLimitExceptions, false);
    assert.equal(checkerCapabilities.canDecideCreditLimitExceptions, true);
    const pendingList = await fetch(`${base}/credit-limit-exception-requests`);
    assert.equal(pendingList.status, 200);
    assert.equal((await pendingList.json()).requests.length, 1);
    const detail = await fetch(`${base}/credit-limit-exception-requests/${createdBody.request.id}`);
    assert.equal(detail.status, 200);
    assert.equal((await detail.json()).request.invoiceNumber, 'HTTP-EX-APPROVE-001');

    const approvalReason = 'Independent checker reviewed the contract and current exposure before approval.';
    const approved = await fetch(`${base}/credit-limit-exception-requests/${createdBody.request.id}/approve`, {
      method: 'POST', headers: headers('exception-http-approve'),
      body: JSON.stringify({ reason: approvalReason }),
    });
    assert.equal(approved.status, 202);
    const approvedBody = await approved.json();
    assert.equal(approvedBody.request.status, 'APPROVED');
    assert.equal(approvedBody.invoice.invoiceNumber, 'HTTP-EX-APPROVE-001');

    const replayApproval = await fetch(`${base}/credit-limit-exception-requests/${createdBody.request.id}/approve`, {
      method: 'POST', headers: headers('exception-http-approve'),
      body: JSON.stringify({ reason: approvalReason }),
    });
    assert.equal(replayApproval.status, 202);
    assert.equal(replayApproval.headers.get('idempotent-replayed'), 'true');
    assert.equal((await replayApproval.json()).invoice.id, approvedBody.invoice.id);

    const changedApprovalReplay = await fetch(`${base}/credit-limit-exception-requests/${createdBody.request.id}/approve`, {
      method: 'POST', headers: headers('exception-http-approve'),
      body: JSON.stringify({ reason: 'A different approval reason must not replace the original.' }),
    });
    assert.equal(changedApprovalReplay.status, 422);

    setIdentity(30, 'ar_billing_clerk');
    const invoicesAfterApproval = await fetch(`${base}/invoices`);
    assert.equal((await invoicesAfterApproval.json()).invoices.length, 1);

    setIdentity(40, 'credit_exception_preparer');
    const rejectedRequest = await fetch(`${base}/credit-limit-exception-requests`, {
      method: 'POST', headers: headers('exception-http-reject-request'),
      body: JSON.stringify(invoiceBody(customer.id, 'HTTP-EX-REJECT-002')),
    });
    assert.equal(rejectedRequest.status, 201);
    const rejectedRequestBody = await rejectedRequest.json();

    setIdentity(50, 'credit_exception_approver', 'approver');
    const rejected = await fetch(`${base}/credit-limit-exception-requests/${rejectedRequestBody.request.id}/reject`, {
      method: 'POST', headers: headers('exception-http-reject'),
      body: JSON.stringify({ reason: 'Supporting documents do not establish a reliable payment source.' }),
    });
    assert.equal(rejected.status, 200);
    assert.equal((await rejected.json()).request.status, 'REJECTED');
    setIdentity(30, 'ar_billing_clerk');
    assert.equal((await (await fetch(`${base}/invoices`)).json()).invoices.length, 1);

    setIdentity(40, 'credit_exception_preparer');
    const concurrentRequest = await fetch(`${base}/credit-limit-exception-requests`, {
      method: 'POST', headers: headers('exception-http-concurrent-request'),
      body: JSON.stringify(invoiceBody(customer.id, 'HTTP-EX-CONCURRENT-003')),
    });
    assert.equal(concurrentRequest.status, 201);
    const concurrentRequestBody = await concurrentRequest.json();

    setIdentity(50, 'credit_exception_approver', 'approver');
    const concurrentDecisions = await Promise.all([1, 2].map((index) => fetch(
      `${base}/credit-limit-exception-requests/${concurrentRequestBody.request.id}/approve`,
      {
        method: 'POST', headers: headers(`exception-http-concurrent-approve-${index}`),
        body: JSON.stringify({ reason: 'Independent checker revalidated the exact request snapshot.' }),
      }
    )));
    assert.deepEqual(concurrentDecisions.map((response) => response.status).sort(), [202, 409]);
    setIdentity(30, 'ar_billing_clerk');
    assert.equal((await (await fetch(`${base}/invoices`)).json()).invoices.length, 2);

    setIdentity(50, 'credit_exception_approver', 'approver');
    ledgerId = 8;
    const crossLedgerDetail = await fetch(`${base}/credit-limit-exception-requests/${createdBody.request.id}`);
    assert.equal(crossLedgerDetail.status, 404);
    ledgerId = 7;

    setIdentity(20, 'credit_analyst');
    const audit = await fetch(`${base}/audit?subjectType=credit_exception_request&subjectId=${createdBody.request.id}`);
    assert.equal(audit.status, 200);
    const auditRows = (await audit.json()).audit;
    assert.ok(auditRows.some((row) => row.action === 'credit_limit.exception.requested' && row.actorId === 'user:40'));
    assert.ok(auditRows.some((row) => row.action === 'credit_limit.exception.approved' && row.actorId === 'user:50'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    receivables.closeAll();
  }
});


test('Receivables credit exception API enforces maker/checker capabilities, ledger scope and idempotency', async () => {
  let userId = 5;
  let ledgerId = 7;
  let erpGrant = null;
  const app = express();
  app.use(express.json());
  const receivables = createReceivablesApp({
    express,
    inMemory: true,
    requireAuth: (req, _res, next) => {
      req.user = { id: userId, username: `credit.user.${userId}`, role: 'ar_specialist' };
      if (erpGrant) {
        req.ctx = { erpStore: { getUserGrants: () => ({ modules: { receivables: erpGrant } }) } };
      }
      next();
    },
    requireAppAccess: () => (_req, _res, next) => next(),
    getLedgerId: () => ledgerId,
    resolveEntryLedger: () => ({ resolveLedger: () => ({ currency: 'AUD' }) }),
    idempotencyTtlMs: 5000,
    resolveEntryTax: () => ({
      getTaxCodeVersion: (_ledgerId, code, effectiveDate) => code === 'GST_FREE' ? ({
        taxCodeId: 7, versionId: 1, code: 'GST_FREE', effectiveFrom: effectiveDate,
        rateBps: 0, appliesTo: 'both', isRecoverable: true,
        reportCategory: 'tax_free', isActive: true, provenance: 'test_fixture',
      }) : null,
    }),
  });
  app.use('/receivables', receivables);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/receivables/api/v1`;
  const headers = (key) => ({
    'Content-Type': 'application/json', 'X-Requested-With': 'fetch',
    'Idempotency-Key': key,
  });
  const today = '2026-12-24';
  const customerBody = (code) => ({
    customerCode: code, legalName: `Customer ${code}`, creditLimitCents: 1000,
  });
  const requestBody = (customerId, invoiceNumber, reason = 'Customer contract and exposure require an independent credit decision.') => ({
    customerId, invoiceNumber, issueDate: today,
    lines: [{
      description: 'Invoice awaiting independent credit approval',
      quantityMilli: 1000, unitPriceCents: 1500, taxCode: 'GST_FREE',
    }],
    reason,
  });
  try {
    erpGrant = { operationalRole: 'operator', domainRole: 'credit_analyst' };
    const policy = await fetch(`${base}/credit-limit-policies`, {
      method: 'POST', headers: headers('exception-policy'),
      body: JSON.stringify({
        mode: 'APPROVAL_REQUIRED', effectiveFrom: today,
        reason: 'Enable independent checker workflow in HTTP acceptance',
      }),
    });
    assert.equal(policy.status, 201);

    erpGrant = { operationalRole: 'operator', domainRole: 'ar_billing_clerk' };
    const customerResponse = await fetch(`${base}/customers`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify(customerBody('HTTP-EXCEPTION-ONE')),
    });
    assert.equal(customerResponse.status, 201);
    const customer = (await customerResponse.json()).customer;

    const spoofed = await fetch(`${base}/invoices`, {
      method: 'POST', headers: headers('exception-spoofed-invoice'),
      body: JSON.stringify({
        ...requestBody(customer.id, 'HTTP-EXCEPTION-SPOOFED'),
        creditExceptionRequest: { reason: 'Caller cannot prepare through invoice create.' },
        canPrepareCreditLimitException: true,
        creditExceptionApproval: { requestId: 1, reason: 'Caller cannot approve through invoice create.' },
        canDecideCreditLimitException: true,
      }),
    });
    assert.equal(spoofed.status, 409);
    assert.equal((await spoofed.json()).code, 'CREDIT_LIMIT_APPROVAL_REQUIRED');
    const billingClerkListDenied = await fetch(`${base}/credit-limit-exception-requests`);
    assert.equal(billingClerkListDenied.status, 403,
      'checker listing is not available to a billing clerk');

    userId = 10;
    erpGrant = { operationalRole: 'operator', domainRole: 'credit_exception_preparer' };
    const body = requestBody(customer.id, 'HTTP-EXCEPTION-001');
    const prepared = await fetch(`${base}/credit-limit-exception-requests`, {
      method: 'POST', headers: headers('exception-prepare-001'),
      body: JSON.stringify(body),
    });
    assert.equal(prepared.status, 201);
    const preparedBody = await prepared.json();
    assert.equal(preparedBody.request.status, 'PENDING_APPROVAL');
    assert.equal(preparedBody.invoice, null);
    assert.equal(preparedBody.outboxStatus, 'none');

    const replay = await fetch(`${base}/credit-limit-exception-requests`, {
      method: 'POST', headers: headers('exception-prepare-001'),
      body: JSON.stringify(body),
    });
    assert.equal(replay.status, 201);
    const replayBody = await replay.json();
    assert.equal(replayBody.request.id, preparedBody.request.id);

    const changedReplay = await fetch(`${base}/credit-limit-exception-requests`, {
      method: 'POST', headers: headers('exception-prepare-001'),
      body: JSON.stringify({ ...body, reason: 'A changed reason must not replace the original request.' }),
    });
    assert.equal(changedReplay.status, 422);

    const makerListDenied = await fetch(`${base}/credit-limit-exception-requests`);
    assert.equal(makerListDenied.status, 403);
    const outboxBeforeApproval = await fetch(`${base}/outbox`);
    assert.equal((await outboxBeforeApproval.json()).events.length, 0);

    erpGrant = { operationalRole: 'operator', domainRole: 'credit_exception_approver' };
    const selfApproval = await fetch(`${base}/credit-limit-exception-requests/${preparedBody.request.id}/approve`, {
      method: 'POST', headers: headers('exception-self-approve'),
      body: JSON.stringify({ reason: 'The maker cannot approve their own exception.' }),
    });
    assert.equal(selfApproval.status, 403);
    assert.equal((await selfApproval.json()).code, 'CREDIT_EXCEPTION_MAKER_CHECKER_CONFLICT');

    ledgerId = 8;
    const crossLedger = await fetch(`${base}/credit-limit-exception-requests/${preparedBody.request.id}`);
    assert.equal(crossLedger.status, 404);
    const otherLedgerList = await fetch(`${base}/credit-limit-exception-requests?status=ALL`);
    assert.equal((await otherLedgerList.json()).requests.length, 0);
    ledgerId = 7;

    userId = 20;
    const checkerList = await fetch(`${base}/credit-limit-exception-requests?status=PENDING_APPROVAL&limit=1&offset=0`);
    assert.equal(checkerList.status, 200);
    assert.equal((await checkerList.json()).requests[0].id, preparedBody.request.id);
    const detail = await fetch(`${base}/credit-limit-exception-requests/${preparedBody.request.id}`);
    assert.equal(detail.status, 200);
    assert.equal((await detail.json()).request.preparedBy, 'user:10');

    const approved = await fetch(`${base}/credit-limit-exception-requests/${preparedBody.request.id}/approve`, {
      method: 'POST', headers: headers('exception-approve-001'),
      body: JSON.stringify({ reason: 'Independent checker approved the exact invoice and exposure snapshot.' }),
    });
    assert.equal(approved.status, 202);
    const approvedBody = await approved.json();
    assert.equal(approvedBody.request.status, 'APPROVED');
    assert.equal(approvedBody.invoice.invoiceNumber, 'HTTP-EXCEPTION-001');
    assert.equal(approvedBody.request.invoiceId, approvedBody.invoice.id);

    const approvedReplay = await fetch(`${base}/credit-limit-exception-requests/${preparedBody.request.id}/approve`, {
      method: 'POST', headers: headers('exception-approve-001'),
      body: JSON.stringify({ reason: 'Independent checker approved the exact invoice and exposure snapshot.' }),
    });
    assert.equal(approvedReplay.status, 202);
    assert.equal((await approvedReplay.json()).invoice.id, approvedBody.invoice.id);

    const changedDecisionReplay = await fetch(`${base}/credit-limit-exception-requests/${preparedBody.request.id}/approve`, {
      method: 'POST', headers: headers('exception-approve-001'),
      body: JSON.stringify({ reason: 'A different checker reason cannot replace the original decision.' }),
    });
    assert.equal(changedDecisionReplay.status, 422);

    const outboxAfterApproval = await fetch(`${base}/outbox`);
    const events = (await outboxAfterApproval.json()).events;
    assert.equal(events.filter((event) => event.eventType === 'AR_INVOICE_POSTED').length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    receivables.closeAll();
  }
});
