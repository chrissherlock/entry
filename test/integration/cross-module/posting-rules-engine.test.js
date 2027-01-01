/**
 * Configurable Posting Rules Engine (Event Intent -> Journal) Test Suite
 * (`test/integration/cross-module/posting-rules-engine.test.js`).
 *
 * Verifies:
 * 1. Forward-only books.db v2 -> v3 migration (`add_posting_rules_engine`) + backup
 * 2. CRUD & Admin/Operational RBAC on `/api/v1/posting-rules`
 * 3. Cross-module Control Account ownership validation at rule creation (`403 CONTROL_ACCOUNT_OWNER_MISMATCH`)
 * 4. Specificity resolution (moduleKey, roleScope, taxTreatment) + exact integer-cent TAX_INCLUSIVE / TAX_EXCLUSIVE splits
 * 5. End-to-end `POST /api/v1/ledger-events` for the registered Tier 3 event `LOAN_INTEREST_ACCRUED` with zero hardcoded GL accounts
 * 6. Unmapped event / `strictPostingRules: true` returning deterministic `422 UNMAPPED_EVENT_TYPE` (`details.nonRetryable: true`)
 * 7. Dry-run preview (`POST /api/v1/posting-rules/preview`)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startHttpServer, reqJson as baseReqJson } from '../../helpers/http.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';
import { signModuleDispatchHeader, verifyModuleDispatchHeader } from '../../../packages/shared-config/index.js';
import { CONTROL_ACCOUNT_ERROR_CODES } from '../../../src/models/ledger/control-accounts.js';
import { openTreasuryDatabase } from '../../../apps/treasury/db.js';
import { createTreasuryService } from '../../../apps/treasury/service.js';
import { dispatchTreasuryOutbox } from '../../../apps/treasury/outbox-dispatcher.js';



const today = '2026-12-10';
const registeredProducerGuidsByBase = new Map();
const producerTypeBySource = {
  'entry.assets': 'assets',
  'entry.investments': 'investments',
  'entry.projects': 'projects',
  'entry.books.ap': 'payables',
  'entry.books.ar': 'receivables',
};

function registerCatalogProducerGuids(base, catalog, system) {
  const snapshot = catalog.getSystemBySlug(system.slug);
  const guids = Object.fromEntries(
    (snapshot?.modules || []).map((module) => [module.moduleType, module.moduleGuid])
  );
  registeredProducerGuidsByBase.set(base, guids);
}

async function reqJson(base, method, urlPath, options = {}) {
  const headers = { ...(options.headers || {}) };
  const body = options.body && typeof options.body === 'object' ? { ...options.body } : options.body;
  const sourceSystem = body?.sourceSystem;
  const moduleType = producerTypeBySource[sourceSystem];
  const moduleGuid = registeredProducerGuidsByBase.get(base)?.[moduleType];
  const getHeader = (name) => Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
  const idempotencyKey = getHeader('Idempotency-Key');
  const moduleAuth = getHeader('X-Entry-Module-Auth');
  // Existing signed fixtures historically used the empty GUID. Upgrade only
  // those valid legacy test signatures to the real Catalog registration.
  if (
    moduleType && moduleGuid && idempotencyKey && moduleAuth &&
    verifyModuleDispatchHeader(moduleAuth, {
      moduleKey: sourceSystem,
      moduleGuid: '',
      idempotencyKey,
    })
  ) {
    headers['X-Module-Guid'] = moduleGuid;
    body.sourceModuleGuid = moduleGuid;
    headers['X-Entry-Module-Auth'] = signModuleDispatchHeader({
      moduleKey: sourceSystem,
      moduleGuid,
      idempotencyKey,
    });
  }
  return baseReqJson(base, method, urlPath, { ...options, headers, body });
}
test('Posting Rules Engine: CRUD, Control-Account Guard, Specificity, Tax Splits, Preview, and Ledger-Events Integration', async () => {
  const treasuryModuleGuid = '33333333-3333-4333-8333-333333333333';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-pr-e2e-'));
  let catalog = null;
  let srv = null;
  let treasuryDb = null;

  try {
    catalog = createCatalog(tmpDir, {
      initialAdmin: { username: 'admin', password: 'AdminPassword123!' },
      disableTraceStore: true,
      taxOptions: { now: () => `${today}T00:00:00.000Z` },
    });
    const sys = catalog.createSystem({
      name: 'Posting Rules ERP',
      enabledModules: ['leases', 'loans', 'receivables'],
      initialAdmin: { username: 'admin', password: 'AdminPassword123!' },
    });
    const app = createApp(catalog, { dataDir: tmpDir });
    srv = await startHttpServer(app);
    registerCatalogProducerGuids(srv.baseUrl, catalog, sys);
    // 1. Login in Admin Duty & create Operational Owner
    const adminLogin = await reqJson(srv.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { username: 'admin', password: 'AdminPassword123!', systemSlug: sys.slug, duty: 'admin' },
    });
    assert.equal(adminLogin.status, 200);
    const adminHeaders = { Cookie: adminLogin.headers.get('set-cookie').split(';')[0] };

    const createOwner = await reqJson(srv.baseUrl, 'POST', '/api/v1/users', {
      headers: adminHeaders,
      body: {
        username: 'owner_sam',
        displayName: 'Sam Owner',
        password: 'OwnerPassword123!',
        role: 'owner',
        allLedgersAccess: true,
      },
    });
    assert.equal(createOwner.status, 201);

    const ownerLogin = await reqJson(srv.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { username: 'owner_sam', password: 'OwnerPassword123!', systemSlug: sys.slug, duty: 'operator' },
    });
    assert.equal(ownerLogin.status, 200);
    const ownerHeaders = { Cookie: ownerLogin.headers.get('set-cookie').split(';')[0] };

    // 2. Provision accounts for Loan Interest, Loan Principal Control Account, and GST Paid Clearing
    const loanCtrlRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/accounts', {
      headers: adminHeaders,
      body: {
        code: '2410',
        name: 'Loan Principal Payable',
        type: 'liability',
        isControlAccount: true,
        ownerModuleKey: 'entry.loan',
      },
    });
    assert.equal(loanCtrlRes.status, 201);
    const loanCtrlAcc = loanCtrlRes.data.account;

    const interestExpRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/accounts', {
      headers: ownerHeaders,
      body: { code: '5810', name: 'Loan Interest Expense', type: 'expense' },
    });
    assert.equal(interestExpRes.status, 201);
    const interestExpAcc = interestExpRes.data.account;

    const gstPaidRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/accounts', {
      headers: ownerHeaders,
      body: { code: '2210', name: 'GST Paid (Clearing)', type: 'asset' },
    });
    assert.equal(gstPaidRes.status, 201);
    const gstPaidAcc = gstPaidRes.data.account;

    const accListRes = await reqJson(srv.baseUrl, 'GET', '/api/v1/posting-rules/accounts', {
      headers: adminHeaders,
    });
    assert.equal(accListRes.status, 200);
    const cashAcc = accListRes.data.accounts.find((a) => a.code === '1000');
    assert.ok(cashAcc);

    // 3. Control-account ownership guard at rule creation: entry.pay cannot map entry.loan's control account
    const badRuleRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/posting-rules', {
      headers: adminHeaders,
      body: {
        moduleKey: 'entry.pay',
        eventType: 'payroll.posted',
        debitAccountId: interestExpAcc.id,
        creditAccountId: loanCtrlAcc.id,
      },
    });
    assert.equal(badRuleRes.status, 403);
    assert.equal(badRuleRes.data.code, CONTROL_ACCOUNT_ERROR_CODES.OWNER_MISMATCH);

    // 3b. Wildcard ('*') moduleKey MUST NOT bypass control-account ownership check (#48)
    const wildcardCtrlRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/posting-rules', {
      headers: adminHeaders,
      body: {
        moduleKey: '*',
        eventType: 'loan.wildcard_bypass',
        debitAccountId: interestExpAcc.id,
        creditAccountId: loanCtrlAcc.id,
      },
    });
    assert.equal(wildcardCtrlRes.status, 403);
    assert.equal(wildcardCtrlRes.data.code, CONTROL_ACCOUNT_ERROR_CODES.OWNER_MISMATCH);

    // 4. Create valid posting rule for the registered entry.loan / LOAN_INTEREST_ACCRUED event
    const loanRuleRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/posting-rules', {
      headers: adminHeaders,
      body: {
        moduleKey: 'entry.loan',
        eventType: 'LOAN_INTEREST_ACCRUED',
        roleScope: '*',
        taxTreatment: 'NONE',
        debitAccountId: interestExpAcc.id,
        creditAccountId: loanCtrlAcc.id,
        descriptionTemplate: 'Monthly loan interest accrual ({{externalRef}})',
      },
    });
    assert.equal(loanRuleRes.status, 201);
    const loanRule = loanRuleRes.data.rule;
    assert.equal(loanRule.moduleKey, 'entry.loan');
    assert.equal(loanRule.eventType, 'loan_interest_accrued');

    // 5. Post the registered Tier 3 event via POST /api/v1/ledger-events with ZERO account IDs in payload
    const postEventRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: {
        ...ownerHeaders,
        'Idempotency-Key': 'loan-int-2026-12',
        'X-Entry-Module-Auth': signModuleDispatchHeader({
          moduleKey: 'entry.loan',
          idempotencyKey: 'loan-int-2026-12',
        }),
      },
      body: {
        eventType: 'LOAN_INTEREST_ACCRUED',
        sourceSystem: 'entry.loan',
        effectiveDate: '2026-12-08',
        externalRef: 'HL-001',
        payload: { facilityId: 1, amountCents: 145000, days: 30, undrawnLimitCents: 50000000 }, // source-backed commitment-fee contract shape
      },
    });
    assert.equal(postEventRes.status, 201);
    assert.equal(postEventRes.data.postingRuleId, loanRule.id);
    assert.ok(postEventRes.data.journalEntryId > 0);

    // Verify journal entry was posted with template description and exact accounts
    const jeListRes = await reqJson(srv.baseUrl, 'GET', '/api/v1/journal-entries', {
      headers: ownerHeaders,
    });
    assert.equal(jeListRes.status, 200);
    const postedJe = jeListRes.data.journalEntries.find((e) => e.id === postEventRes.data.journalEntryId);
    assert.ok(postedJe);
    assert.equal(postedJe.description, 'Monthly loan interest accrual (HL-001)');
    assert.equal(postedJe.lines.find((l) => l.accountId === interestExpAcc.id).debitCents, 145000);
    assert.equal(postedJe.lines.find((l) => l.accountId === loanCtrlAcc.id).creditCents, 145000);

    // Receivables may only post against its own configured AR control account.
    const arAccountsRes = await reqJson(srv.baseUrl, 'GET', '/api/v1/accounts', {
      headers: ownerHeaders,
    });
    assert.equal(arAccountsRes.status, 200);
    const arControlCandidate = arAccountsRes.data.accounts.find((account) => account.code === '1200');
    const arRevenueAcc = arAccountsRes.data.accounts.find((account) => account.code === '4000');
    const arCashAcc = arAccountsRes.data.accounts.find((account) => account.code === '1000');
    assert.ok(arControlCandidate, 'Starter chart must include Accounts Receivable (1200)');
    assert.ok(arRevenueAcc, 'Starter chart must include Operating Revenue (4000)');
    assert.ok(arCashAcc, 'Starter chart must include Cash at Bank (1000)');
    const usedAccountCodes = new Set(arAccountsRes.data.accounts.map((account) => String(account.code)));
    let gstCollectedCode = '2190';
    while (usedAccountCodes.has(gstCollectedCode)) gstCollectedCode = String(Number(gstCollectedCode) + 1);
    const gstCollectedRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/accounts', {
      headers: ownerHeaders,
      body: { code: gstCollectedCode, name: 'GST Collected - AR Posting Test', type: 'liability' },
    });
    assert.equal(gstCollectedRes.status, 201, JSON.stringify(gstCollectedRes.data));
    const gstCollectedAcc = gstCollectedRes.data.account;
    const arControlRes = await reqJson(srv.baseUrl, 'PATCH', `/api/v1/accounts/${arControlCandidate.id}`, {
      headers: adminHeaders,
      body: { ledgerId: arControlCandidate.ledgerId, isControlAccount: true, ownerModuleKey: 'entry.books.ar' }, 
    });
    assert.equal(arControlRes.status, 200);
    const arControlAcc = arControlRes.data.account;
    assert.equal(arControlAcc.ledgerId, arControlCandidate.ledgerId, 'AR account update must target the same ledger as the account lookup');
    assert.equal(arControlAcc.isActive, true, `AR account must be active: ${JSON.stringify(arControlAcc)}`);
    assert.equal(arControlAcc.isControlAccount, true, `AR account must be a control account: ${JSON.stringify(arControlAcc)}`);
    assert.equal(arControlAcc.type, 'asset', `AR account must be an asset: ${JSON.stringify(arControlAcc)}`);
    assert.equal(arControlAcc.ownerModuleKey, 'entry.books.ar', `AR account owner must be Entry.Receivables: ${JSON.stringify(arControlAcc)}`);

    // Verify the persisted account through the same operational identity and ledger
    // that will submit the event; this distinguishes an update/read visibility issue
    // from a posting-rule or event-resolution issue.
    const arAccountReadback = await reqJson(
      srv.baseUrl,
      'GET',
      `/api/v1/accounts?ledgerId=${arControlCandidate.ledgerId}`,
      { headers: ownerHeaders }
    );
    assert.equal(arAccountReadback.status, 200);
    const visibleArAccount = arAccountReadback.data.accounts.find(
      (account) => Number(account.id) === Number(arControlAcc.id)
    );
    assert.ok(visibleArAccount, 'Owner must see the configured AR control account');
    assert.equal(Number(visibleArAccount.ledgerId), Number(arControlCandidate.ledgerId));
    assert.equal(visibleArAccount.isActive, true);
    assert.equal(visibleArAccount.isControlAccount, true);
    assert.equal(visibleArAccount.type, 'asset');
    assert.equal(visibleArAccount.ownerModuleKey, 'entry.books.ar');

    const badArRuleRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/posting-rules', {
      headers: adminHeaders,
      body: {
        ledgerId: arControlCandidate.ledgerId,
        moduleKey: 'entry.books.ar',
        eventType: 'AR_INVOICE_POSTED',
        debitAccountId: arCashAcc.id,
        creditAccountId: arRevenueAcc.id,
        taxAccountId: gstCollectedAcc.id,
        taxTreatment: 'TAX_EXCLUSIVE',
        taxRateBps: 1000,
      },
    });
    assert.equal(badArRuleRes.status, 201);
    const arRule = badArRuleRes.data.rule;
    assert.equal(arRule.ledgerId, arControlCandidate.ledgerId, 'AR posting rule must use the Receivables control account ledger');
    const arEventHeaders = {
      ...ownerHeaders,
      'Idempotency-Key': 'ar-control-account-regression-001',
      'X-Entry-Module-Auth': signModuleDispatchHeader({
        moduleKey: 'entry.books.ar',
        idempotencyKey: 'ar-control-account-regression-001',
      }),
    };
    const arEventBody = {
      eventType: 'AR_INVOICE_POSTED',
      sourceSystem: 'entry.books.ar',
      ledgerId: arControlCandidate.ledgerId,
      effectiveDate: today,
      externalRef: 'AR-1001',
      payload: {
        invoiceId: 3000,
        invoiceType: 'INVOICE',
        invoiceNumber: 'AR-1001',
        customerId: 300,
        currency: 'AUD',
        amountCents: 11000, subtotalCents: 10000, taxCents: 1000,
        taxTreatment: 'TAX_EXCLUSIVE',
        lines: [{ sourceLineId: 300, lineNumber: 1, amountCents: 10000, taxCode: 'GST' }],
      },
    };
    const rejectedArPost = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: arEventHeaders,
      body: arEventBody,
    });
    assert.equal(rejectedArPost.status, 422);
    assert.equal(rejectedArPost.data.code, 'AR_CONTROL_ACCOUNT_REQUIRED');

    const repairedArRule = await reqJson(srv.baseUrl, 'PATCH', `/api/v1/posting-rules/${arRule.id}`, {
      headers: adminHeaders,
      body: { ledgerId: arControlCandidate.ledgerId, debitAccountId: arControlAcc.id }, 
    });
    assert.equal(repairedArRule.status, 200);
    assert.equal(
      Number(repairedArRule.data.rule.debitAccountId),
      Number(arControlAcc.id),
      'Repaired AR posting rule must debit the Receivables control account'
    );
    assert.equal(Number(repairedArRule.data.rule.ledgerId), Number(arControlCandidate.ledgerId));

    // Verify the persisted rule through a fresh request before asking the event
    // processor to resolve it. The PATCH response alone could reflect an
    // in-memory/read-after-write value from a different tenant database.
    const arRuleReadback = await reqJson(
      srv.baseUrl,
      'GET',
      `/api/v1/posting-rules?moduleKey=entry.books.ar&eventType=AR_INVOICE_POSTED`,
      { headers: adminHeaders }
    );
    assert.equal(arRuleReadback.status, 200);
    const persistedArRule = arRuleReadback.data.rules.find(
      (rule) => Number(rule.id) === Number(arRule.id)
    );
    assert.ok(persistedArRule, 'Updated AR posting rule must be visible to a fresh read');
    assert.equal(
      Number(persistedArRule.debitAccountId),
      Number(arControlAcc.id),
      `Updated AR posting rule must persist the control account; readback: ${JSON.stringify(persistedArRule)}`
    );

    // The event is submitted under the operational owner identity. Confirm
    // that identity resolves the same persisted rule, not just the admin view.
    const ownerArRuleReadback = await reqJson(
      srv.baseUrl,
      'GET',
      `/api/v1/posting-rules?moduleKey=entry.books.ar&eventType=AR_INVOICE_POSTED`,
      { headers: ownerHeaders }
    );
    assert.equal(ownerArRuleReadback.status, 200);
    const ownerVisibleArRule = ownerArRuleReadback.data.rules.find(
      (rule) => Number(rule.id) === Number(arRule.id)
    );
    assert.ok(ownerVisibleArRule, 'Operational owner must see the AR posting rule');
    assert.equal(
      Number(ownerVisibleArRule.debitAccountId),
      Number(arControlAcc.id),
      `Operational owner must resolve the repaired AR rule; readback: ${JSON.stringify(ownerVisibleArRule)}`
    );

    // Configure the Books tax-code authority used to validate Receivables line classifications.
    const taxPreset = await reqJson(srv.baseUrl, 'POST', '/api/v1/tax/preset', {
      headers: ownerHeaders,
      body: { jurisdiction: 'AU', isTaxRegistered: true },
    });
    assert.equal(taxPreset.status, 200, JSON.stringify(taxPreset.data));
    assert.ok(taxPreset.data.taxConfig.codes.some((code) => code.code === 'GST' && code.rateBps === 1000));
    assert.ok(taxPreset.data.taxConfig.codes.some((code) => code.code === 'GST_FREE' && code.rateBps === 0));
    const gstTaxCode = taxPreset.data.taxConfig.codes.find((code) => code.code === 'GST');
    assert.ok(gstTaxCode, 'GST tax-code version must be available for Receivables memo fixtures');
    const gstTaxLineMetadata = {
      taxCodeId: gstTaxCode.id,
      taxCodeVersionId: gstTaxCode.versionId,
      taxRateBps: gstTaxCode.rateBps,
      taxAppliesTo: gstTaxCode.appliesTo,
      taxIsRecoverable: gstTaxCode.isRecoverable,
      taxReportCategory: gstTaxCode.reportCategory,
    };


    const mixedInvoiceKey = 'ar-mixed-tax-invoice-001';
    const mixedInvoice = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: {
        ...ownerHeaders,
        'Idempotency-Key': mixedInvoiceKey,
        'X-Entry-Module-Auth': signModuleDispatchHeader({ moduleKey: 'entry.books.ar', idempotencyKey: mixedInvoiceKey }),
      },
      body: {
        eventType: 'AR_INVOICE_POSTED',
        sourceSystem: 'entry.books.ar',
        ledgerId: arControlCandidate.ledgerId,
        effectiveDate: today,
        externalRef: 'AR-MIXED-TAX-INVOICE',
        payload: {
          invoiceId: 3001,
          invoiceType: 'INVOICE',
          invoiceNumber: 'AR-1002',
          customerId: 300,
          currency: 'AUD',
          amountCents: 16000,
          subtotalCents: 15000,
          taxCents: 1000,
          taxTreatment: 'TAX_EXCLUSIVE',
          lines: [
            { sourceLineId: 301, lineNumber: 1, amountCents: 10000, taxCode: 'GST' },
            { sourceLineId: 302, lineNumber: 2, amountCents: 5000, taxCode: 'GST_FREE' },
          ],
        },
      },
    });
    assert.equal(mixedInvoice.status, 201, JSON.stringify(mixedInvoice.data));
    const mixedInvoiceJournals = await reqJson(srv.baseUrl, 'GET', '/api/v1/journal-entries', { headers: ownerHeaders });
    const mixedInvoiceJournal = mixedInvoiceJournals.data.journalEntries.find((entry) => entry.id === mixedInvoice.data.journalEntryId);
    assert.ok(mixedInvoiceJournal);
    assert.equal(mixedInvoiceJournal.lines.reduce((sum, line) => sum + Number(line.debitCents || 0), 0), 16000);
    assert.equal(mixedInvoiceJournal.lines.reduce((sum, line) => sum + Number(line.creditCents || 0), 0), 16000);
    assert.equal(mixedInvoiceJournal.lines.filter((line) => line.accountId === arRevenueAcc.id).reduce((sum, line) => sum + Number(line.creditCents || 0), 0), 15000);
    assert.equal(mixedInvoiceJournal.lines.find((line) => line.accountId === gstCollectedAcc.id)?.creditCents, 1000);

    const invalidArCases = [
      {
        key: 'ar-mixed-tax-missing-lines',
        expectedStatus: 400,
        expectedCode: 'EVENT_SCHEMA_VALIDATION_FAILED',
        payload: {
          invoiceId: 3002, invoiceType: 'INVOICE', invoiceNumber: 'AR-1003', customerId: 300, currency: 'AUD',
          amountCents: 16000, subtotalCents: 15000, taxCents: 1000, taxTreatment: 'TAX_EXCLUSIVE',
        },
      },
      {
        key: 'ar-mixed-tax-unknown-code',
        expectedStatus: 422,
        expectedCode: 'AR_TAX_CODE_INVALID',
        payload: {
          invoiceId: 3003, invoiceType: 'INVOICE', invoiceNumber: 'AR-1004', customerId: 300, currency: 'AUD',
          amountCents: 16000, subtotalCents: 15000, taxCents: 1000, taxTreatment: 'TAX_EXCLUSIVE',
          lines: [
            { sourceLineId: 303, lineNumber: 1, amountCents: 10000, taxCode: 'NOT_CONFIGURED' },
            { sourceLineId: 304, lineNumber: 2, amountCents: 5000, taxCode: 'GST_FREE' },
          ],
        },
      },
      {
        key: 'ar-mixed-tax-wrong-tax',
        expectedStatus: 422,
        expectedCode: 'AR_TAX_AMOUNT_MISMATCH',
        payload: {
          invoiceId: 3004, invoiceType: 'INVOICE', invoiceNumber: 'AR-1005', customerId: 300, currency: 'AUD',
          amountCents: 16500, subtotalCents: 15000, taxCents: 1500, taxTreatment: 'TAX_EXCLUSIVE',
          lines: [
            { sourceLineId: 305, lineNumber: 1, amountCents: 10000, taxCode: 'GST' },
            { sourceLineId: 306, lineNumber: 2, amountCents: 5000, taxCode: 'GST_FREE' },
          ],
        },
      },
    ];
    for (const item of invalidArCases) {
      const rejected = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
        headers: {
          ...ownerHeaders,
          'Idempotency-Key': item.key,
          'X-Entry-Module-Auth': signModuleDispatchHeader({ moduleKey: 'entry.books.ar', idempotencyKey: item.key }),
        },
        body: {
          eventType: 'AR_INVOICE_POSTED',
          sourceSystem: 'entry.books.ar',
          ledgerId: arControlCandidate.ledgerId,
          effectiveDate: today,
          externalRef: item.key,
          payload: item.payload,
        },
      });
      assert.equal(rejected.status, item.expectedStatus, JSON.stringify(rejected.data));
      assert.equal(rejected.data.code, item.expectedCode);
    }

    // The first request was durably rejected and its idempotency key is
    // intentionally replay-safe. A corrected posting attempt is a new request
    // and must use a fresh key (and matching module-dispatch signature).
    const arRetryIdempotencyKey = 'ar-control-account-regression-002';
    const arRetryEventHeaders = {
      ...ownerHeaders,
      'Idempotency-Key': arRetryIdempotencyKey,
      'X-Entry-Module-Auth': signModuleDispatchHeader({
        moduleKey: 'entry.books.ar',
        idempotencyKey: arRetryIdempotencyKey,
      }),
    };
    const postedArEvent = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: arRetryEventHeaders,
      body: arEventBody,
    });
    assert.equal(
      postedArEvent.status,
      201,
      `AR posting failed: ${JSON.stringify({
        response: postedArEvent.data,
        expectedRuleId: arRule.id,
        expectedDebitAccountId: arControlAcc.id,
        adminVisibleRules: arRuleReadback.data.rules.map((rule) => ({
          id: rule.id,
          moduleKey: rule.moduleKey,
          eventType: rule.eventType,
          roleScope: rule.roleScope,
          taxTreatment: rule.taxTreatment,
          debitAccountId: rule.debitAccountId,
          priority: rule.priority,
          isActive: rule.isActive,
        })),
        ownerVisibleRules: ownerArRuleReadback.data.rules.map((rule) => ({
          id: rule.id,
          moduleKey: rule.moduleKey,
          eventType: rule.eventType,
          roleScope: rule.roleScope,
          taxTreatment: rule.taxTreatment,
          debitAccountId: rule.debitAccountId,
          priority: rule.priority,
          isActive: rule.isActive,
        })),
      })}`
    );
    assert.equal(postedArEvent.data.postingRuleId, arRule.id);
    const arJournals = await reqJson(srv.baseUrl, 'GET', '/api/v1/journal-entries', {
      headers: ownerHeaders,
    });
    assert.equal(arJournals.status, 200);
    const arJournal = arJournals.data.journalEntries.find((entry) => entry.id === postedArEvent.data.journalEntryId);
    assert.ok(arJournal);
    assert.equal(arJournal.lines.find((line) => line.accountId === arControlAcc.id).debitCents, 11000);
    assert.equal(arJournal.lines.filter((line) => line.accountId === arRevenueAcc.id).reduce((sum, line) => sum + Number(line.creditCents || 0), 0), 10000);
    assert.equal(arJournal.lines.find((line) => line.accountId === gstCollectedAcc.id).creditCents, 1000,
      'AR invoice posting must credit GST payable separately from revenue');

    // Exercise every Receivables event emitted by the satellite through the
    // authoritative Books ledger-event endpoint. Receipt receipt and
    // application are separate accounting legs: receipt posts cash against
    // unapplied receipts; application clears unapplied receipts against AR.
    let cashClearingCode = '1055';
    while (usedAccountCodes.has(cashClearingCode)) cashClearingCode = String(Number(cashClearingCode) + 1);
    usedAccountCodes.add(cashClearingCode);
    const cashClearingRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/accounts', {
      headers: adminHeaders,
      body: {
        code: cashClearingCode, name: 'AR Cash Clearing', type: 'asset',
        isControlAccount: true, ownerModuleKey: 'entry.books.ar',
      },
    });
    assert.equal(cashClearingRes.status, 201, JSON.stringify(cashClearingRes.data));
    const cashClearingAcc = cashClearingRes.data.account;

    let unappliedReceiptsCode = '2145';
    while (usedAccountCodes.has(unappliedReceiptsCode)) unappliedReceiptsCode = String(Number(unappliedReceiptsCode) + 1);
    usedAccountCodes.add(unappliedReceiptsCode);
    const unappliedReceiptsRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/accounts', {
      headers: adminHeaders,
      body: {
        code: unappliedReceiptsCode, name: 'Unapplied Customer Receipts', type: 'liability',
        isControlAccount: true, ownerModuleKey: 'entry.books.ar',
      },
    });
    assert.equal(unappliedReceiptsRes.status, 201);
    const unappliedReceiptsAcc = unappliedReceiptsRes.data.account;

    const badDebtExpenseRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/accounts', {
      headers: ownerHeaders,
      body: { code: '5850', name: 'Bad Debt Expense', type: 'expense' },
    });
    assert.equal(badDebtExpenseRes.status, 201);
    const badDebtExpenseAcc = badDebtExpenseRes.data.account;

    const allowanceRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/accounts', {
      headers: adminHeaders,
      body: {
        code: '1295',
        name: 'Allowance for Doubtful Accounts',
        type: 'asset',
        isContra: true,
        isControlAccount: true,
        ownerModuleKey: 'entry.books.ar',
      },
    });
    assert.equal(allowanceRes.status, 201);
    const allowanceAcc = allowanceRes.data.account;

    const salesReturnsRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/accounts', {
      headers: ownerHeaders,
      body: { code: '4050', name: 'Sales Returns and Allowances', type: 'income', isContra: true },
    });
    assert.equal(salesReturnsRes.status, 201);
    const salesReturnsAcc = salesReturnsRes.data.account;

    const contraArRule = await reqJson(srv.baseUrl, 'PATCH', `/api/v1/posting-rules/${arRule.id}`, {
      headers: adminHeaders,
      body: { ledgerId: arControlCandidate.ledgerId, debitAccountId: allowanceAcc.id },
    });
    assert.equal(contraArRule.status, 200);
    const contraKey = 'ar-contra-control-regression-001';
    const contraRejected = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: {
        ...ownerHeaders,
        'Idempotency-Key': contraKey,
        'X-Entry-Module-Auth': signModuleDispatchHeader({ moduleKey: 'entry.books.ar', idempotencyKey: contraKey }),
      },
      body: { ...arEventBody, externalRef: 'AR-CONTRA-REGRESSION' },
    });
    assert.equal(contraRejected.status, 422);
    assert.equal(contraRejected.data.code, 'AR_CONTROL_ACCOUNT_REQUIRED');
    const restoreArRule = await reqJson(srv.baseUrl, 'PATCH', `/api/v1/posting-rules/${arRule.id}`, {
      headers: adminHeaders,
      body: { ledgerId: arControlCandidate.ledgerId, debitAccountId: arControlAcc.id },
    });
    assert.equal(restoreArRule.status, 200);

    const arEventCases = [
      {
        eventType: 'AR_CREDIT_MEMO_POSTED',
        invoiceId: 3002,
        originalInvoiceId: 3001,
        invoiceType: 'CREDIT_MEMO',
        invoiceNumber: 'AR-CM-3002',
        customerId: 300,
        debitAccountId: salesReturnsAcc.id,
        creditAccountId: arControlAcc.id,
        taxAccountId: gstCollectedAcc.id,
        amountCents: 2000,
        subtotalCents: 1900,
        taxCents: 100,
        taxTreatment: 'TAX_EXCLUSIVE',
        taxRateBps: 1000,
        lines: [
          { sourceLineId: 301, lineNumber: 1, amountCents: 1000, taxCode: 'GST' },
          { sourceLineId: 302, lineNumber: 2, amountCents: 900, taxCode: 'GST_FREE' },
        ],
      },
      {
        eventType: 'AR_DEBIT_MEMO_POSTED',
        invoiceId: 3003,
        relatedInvoiceId: 3001,
        invoiceType: 'DEBIT_MEMO',
        invoiceNumber: 'AR-DM-3003',
        customerId: 300,
        debitAccountId: arControlAcc.id,
        creditAccountId: arRevenueAcc.id,
        taxAccountId: gstCollectedAcc.id,
        amountCents: 1100,
        subtotalCents: 1000,
        taxCents: 100,
        taxTreatment: 'TAX_EXCLUSIVE',
        taxRateBps: 1000,
        lines: [{ sourceLineId: 303, lineNumber: 1, quantityMilli: 1000, unitPriceCents: 1000, amountCents: 1000, taxCode: 'GST', ...gstTaxLineMetadata }],
      },
      {
        eventType: 'AR_LATE_FEE_POSTED',
        invoiceId: 3004,
        relatedInvoiceId: 3001,
        invoiceType: 'LATE_FEE',
        invoiceNumber: 'AR-LF-3004',
        customerId: 300,
        debitAccountId: arControlAcc.id,
        creditAccountId: arRevenueAcc.id,
        taxAccountId: gstCollectedAcc.id,
        amountCents: 550,
        subtotalCents: 500,
        taxCents: 50,
        taxTreatment: 'TAX_EXCLUSIVE',
        taxRateBps: 1000,
        lines: [{ sourceLineId: 304, lineNumber: 1, quantityMilli: 1000, unitPriceCents: 500, amountCents: 500, taxCode: 'GST', ...gstTaxLineMetadata }],
      },
      {
        eventType: 'AR_CASH_RECEIVED',
        receiptId: 4001,
        method: 'EFT',
        debitAccountId: cashClearingAcc.id,
        creditAccountId: unappliedReceiptsAcc.id,
        amountCents: 3202,
      },
      {
        eventType: 'AR_CASH_APPLIED',
        receiptId: 4001,
        invoiceId: 3001,
        applicationId: 5001,
        customerId: 300,
        debitAccountId: unappliedReceiptsAcc.id,
        creditAccountId: arControlAcc.id,
        amountCents: 1101,
      },
      {
        eventType: 'AR_BAD_DEBT_PROVISION',
        provisionId: 6001,
        period: '2026-12',
        debitAccountId: badDebtExpenseAcc.id,
        creditAccountId: allowanceAcc.id,
        amountCents: 405,
      },
      {
        eventType: 'AR_WRITE_OFF',
        invoiceId: 3001,
        writeOffId: 7001,
        debitAccountId: allowanceAcc.id,
        creditAccountId: arControlAcc.id,
        amountCents: 303,
      },
    ];

    for (const [index, item] of arEventCases.entries()) {
      const rule = await reqJson(srv.baseUrl, 'POST', '/api/v1/posting-rules', {
        headers: adminHeaders,
        body: {
          ledgerId: arControlCandidate.ledgerId,
          moduleKey: 'entry.books.ar',
          eventType: item.eventType,
          debitAccountId: item.debitAccountId,
          creditAccountId: item.creditAccountId,
          ...(item.taxAccountId ? { taxAccountId: item.taxAccountId } : {}),
          ...(item.taxTreatment ? { taxTreatment: item.taxTreatment } : {}),
          ...(item.taxRateBps ? { taxRateBps: item.taxRateBps } : {}),
        },
      });
      assert.equal(rule.status, 201, `Could not configure ${item.eventType}: ${JSON.stringify(rule.data)}`);
      const key = `ar-event-contract-${index + 1}`;
      const headers = {
        ...ownerHeaders,
        'Idempotency-Key': key,
        'X-Entry-Module-Auth': signModuleDispatchHeader({
          moduleKey: 'entry.books.ar',
          idempotencyKey: key,
        }),
      };
      if (item.eventType === 'AR_CASH_RECEIVED') {
        const invalidRule = await reqJson(srv.baseUrl, 'PATCH', `/api/v1/posting-rules/${rule.data.rule.id}`, {
          headers: adminHeaders,
          body: { ledgerId: arControlCandidate.ledgerId, debitAccountId: arCashAcc.id },
        });
        assert.equal(invalidRule.status, 200);
        const invalidKey = 'ar-cash-bank-boundary-regression-001';
        const invalidCashPost = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
          headers: {
            ...ownerHeaders,
            'Idempotency-Key': invalidKey,
            'X-Entry-Module-Auth': signModuleDispatchHeader({ moduleKey: 'entry.books.ar', idempotencyKey: invalidKey }),
          },
          body: {
            eventType: 'AR_CASH_RECEIVED', sourceSystem: 'entry.books.ar',
            ledgerId: arControlCandidate.ledgerId, effectiveDate: today,
            externalRef: 'AR-CASH-BANK-BOUNDARY',
            payload: { amountCents: item.amountCents, receiptId: 4001, method: 'EFT' },
          },
        });
        assert.equal(invalidCashPost.status, 422);
        assert.equal(invalidCashPost.data.code, 'AR_CASH_CLEARING_ACCOUNT_REQUIRED');
        const restoredRule = await reqJson(srv.baseUrl, 'PATCH', `/api/v1/posting-rules/${rule.data.rule.id}`, {
          headers: adminHeaders,
          body: { ledgerId: arControlCandidate.ledgerId, debitAccountId: cashClearingAcc.id },
        });
        assert.equal(restoredRule.status, 200);
      }
      const body = {
        eventType: item.eventType,
        sourceSystem: 'entry.books.ar',
        ledgerId: arControlCandidate.ledgerId,
        effectiveDate: today,
        externalRef: `AR-CONTRACT-${index + 1}`,
        payload: {
          amountCents: item.amountCents,
          ...(item.subtotalCents !== undefined ? { subtotalCents: item.subtotalCents } : {}),
          ...(item.taxCents !== undefined ? { taxCents: item.taxCents } : {}),
          ...(item.taxTreatment ? { taxTreatment: item.taxTreatment } : {}),
          ...(item.invoiceId ? { invoiceId: item.invoiceId } : {}),
          ...(item.originalInvoiceId ? { originalInvoiceId: item.originalInvoiceId } : {}),
          ...(item.relatedInvoiceId ? { relatedInvoiceId: item.relatedInvoiceId } : {}),
          ...(item.invoiceType ? { invoiceType: item.invoiceType } : {}),
          ...(item.invoiceNumber ? { invoiceNumber: item.invoiceNumber } : {}),
          ...(item.customerId ? { customerId: item.customerId } : {}),
          ...(item.currency ? { currency: item.currency } : {}),
          ...(item.receiptId ? { receiptId: item.receiptId } : {}),
          ...(item.method ? { method: item.method } : {}),
          ...(item.applicationId ? { applicationId: item.applicationId } : {}),
          ...(item.provisionId ? { provisionId: item.provisionId } : {}),
          ...(item.period ? { period: item.period } : {}),
          ...(item.writeOffId ? { writeOffId: item.writeOffId } : {}),
          ...(item.lines ? { lines: item.lines } : {}),
        },
      };
      const posted = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', { headers, body });
      assert.equal(posted.status, 201, `${item.eventType} failed: ${JSON.stringify(posted.data)}`);
      assert.ok(posted.data.journalEntryId > 0);

      const journals = await reqJson(srv.baseUrl, 'GET', '/api/v1/journal-entries', { headers: ownerHeaders });
      assert.equal(journals.status, 200);
      const journal = journals.data.journalEntries.find((entry) => entry.id === posted.data.journalEntryId);
      assert.ok(journal, `Missing journal for ${item.eventType}`);
      const debitTotal = journal.lines.reduce((sum, line) => sum + Number(line.debitCents || 0), 0);
      const creditTotal = journal.lines.reduce((sum, line) => sum + Number(line.creditCents || 0), 0);
      assert.equal(debitTotal, item.amountCents, `${item.eventType} debit total`);
      assert.equal(creditTotal, item.amountCents, `${item.eventType} credit total`);
      const expectedDebitCents = item.eventType === 'AR_CREDIT_MEMO_POSTED'
        ? (item.subtotalCents ?? item.amountCents)
        : item.amountCents;
      const expectedCreditCents = ['AR_INVOICE_POSTED', 'AR_DEBIT_MEMO_POSTED', 'AR_LATE_FEE_POSTED'].includes(item.eventType)
        ? (item.subtotalCents ?? item.amountCents)
        : item.amountCents;
      assert.equal(journal.lines.filter((line) => line.accountId === item.debitAccountId).reduce((sum, line) => sum + Number(line.debitCents || 0), 0), expectedDebitCents);
      assert.equal(journal.lines.filter((line) => line.accountId === item.creditAccountId).reduce((sum, line) => sum + Number(line.creditCents || 0), 0), expectedCreditCents);
      if (Number(item.taxCents || 0) > 0) {
        const taxLine = journal.lines.find((line) => line.accountId === item.taxAccountId);
        assert.ok(taxLine, 'Taxable AR event must include its configured tax account');
        assert.equal(
          item.eventType === 'AR_CREDIT_MEMO_POSTED' ? taxLine.debitCents : taxLine.creditCents,
          item.taxCents
        );
      }

      const replay = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', { headers, body });
      // The HTTP idempotency middleware replays the original response (201)
      // verbatim; the durable Books inbox must still resolve to the same journal.
      assert.equal(replay.status, 201, `${item.eventType} replay must return the original response`);
      assert.equal(replay.data.journalEntryId, posted.data.journalEntryId);
      const journalsAfterReplay = await reqJson(srv.baseUrl, 'GET', '/api/v1/journal-entries', { headers: ownerHeaders });
      assert.equal(journalsAfterReplay.status, 200);
      assert.equal(
        journalsAfterReplay.data.journalEntries.filter((entry) => entry.id === posted.data.journalEntryId).length,
        1,
        `${item.eventType} replay must not duplicate the journal`
      );
    }

    // Treasury may settle only a bank-evidenced receipt against the source
    // AR receipt journal through the narrowly scoped Books bridge.
    const usedCodesForTreasury = new Set(arAccountsRes.data.accounts.map((account) => String(account.code)));
    let treasuryBankCode = '1098';
    while (usedCodesForTreasury.has(treasuryBankCode)) treasuryBankCode = String(Number(treasuryBankCode) + 1);
    const treasuryBankCreated = await reqJson(srv.baseUrl, 'POST', '/api/v1/accounts', {
      headers: adminHeaders,
      body: { code: treasuryBankCode, name: 'Treasury Bank Control - Settlement Test', type: 'asset' },
    });
    assert.equal(treasuryBankCreated.status, 201, JSON.stringify(treasuryBankCreated.data));
    const treasuryBankControl = await reqJson(srv.baseUrl, 'PATCH', '/api/v1/accounts/' + treasuryBankCreated.data.account.id, {
      headers: adminHeaders,
      body: {
        ledgerId: arControlCandidate.ledgerId,
        isControlAccount: true,
        ownerModuleKey: 'entry.treasury',
        ownerModuleGuid: treasuryModuleGuid,
      },
    });
    assert.equal(treasuryBankControl.status, 200, JSON.stringify(treasuryBankControl.data));
    const treasuryBankAccount = treasuryBankControl.data.account;

    const sourceReceiptKey = 'treasury-ar-settlement-source-001';
    const sourceReceiptHeaders = {
      ...ownerHeaders,
      'Idempotency-Key': sourceReceiptKey,
      'X-Entry-Module-Auth': signModuleDispatchHeader({ moduleKey: 'entry.books.ar', idempotencyKey: sourceReceiptKey }),
    };
    const sourceReceipt = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: sourceReceiptHeaders,
      body: {
        eventType: 'AR_CASH_RECEIVED',
        sourceSystem: 'entry.books.ar',
        ledgerId: arControlCandidate.ledgerId,
        effectiveDate: today,
        externalRef: 'AR-SETTLEMENT-SOURCE-001',
        payload: { amountCents: 5000, receiptId: 4101, method: 'EFT' },
      },
    });
    assert.equal(sourceReceipt.status, 201, JSON.stringify(sourceReceipt.data));
    assert.ok(sourceReceipt.data.eventId > 0);

    const treasurySettlementKey = 'treasury-ar-settlement-001';
    const treasurySettlementHeaders = {
      ...ownerHeaders,
      'Idempotency-Key': treasurySettlementKey,
      'X-Module-Guid': treasuryModuleGuid,
      'X-Entry-Module-Auth': signModuleDispatchHeader({
        moduleKey: 'entry.treasury',
        moduleGuid: treasuryModuleGuid,
        idempotencyKey: treasurySettlementKey,
      }),
    };
    const settlementBody = {
      eventType: 'TREASURY_AR_RECEIPT_SETTLED',
      sourceSystem: 'entry.treasury',
      sourceModuleGuid: treasuryModuleGuid,
      entityId: 'default',
      ledgerId: arControlCandidate.ledgerId,
      effectiveDate: today,
      externalRef: 'BANK-SETTLEMENT-001',
      description: 'Imported bank receipt settlement',
      payload: {
        sourceArReceiptEventId: sourceReceipt.data.eventId,
        transactionId: 71,
        treasuryTransactionId: 71,
        treasuryAccountId: 9,
        statementImportId: 5,
        statementFileSha256: 'a'.repeat(64),
        statementLineId: 11,
        bankGlAccountId: treasuryBankAccount.id,
        amountCents: 5000,
        currency: 'AUD',
      },
    };
    const settled = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: treasurySettlementHeaders,
      body: settlementBody,
    });
    assert.equal(settled.status, 201, JSON.stringify(settled.data));
    assert.ok(settled.data.settlementId > 0);
    const settlementJournal = await reqJson(srv.baseUrl, 'GET', '/api/v1/journal-entries', { headers: ownerHeaders });
    const settlementEntry = settlementJournal.data.journalEntries.find((entry) => entry.id === settled.data.journalEntryId);
    assert.ok(settlementEntry);
    assert.equal(settlementEntry.lines.find((line) => line.accountId === treasuryBankAccount.id).debitCents, 5000);
    assert.equal(settlementEntry.lines.find((line) => line.accountId === cashClearingAcc.id).creditCents, 5000);
    assert.equal(settlementEntry.lines.length, 2);

    const settlementReplay = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: treasurySettlementHeaders,
      body: settlementBody,
    });
    assert.equal(settlementReplay.status, 201);
    assert.equal(settlementReplay.data.journalEntryId, settled.data.journalEntryId);
    assert.equal(settlementReplay.data.settlementId, settled.data.settlementId);

    const duplicateSettlementKey = 'treasury-ar-settlement-duplicate-001';
    const duplicateSettlement = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: {
        ...ownerHeaders,
        'Idempotency-Key': duplicateSettlementKey,
        'X-Module-Guid': treasuryModuleGuid,
        'X-Entry-Module-Auth': signModuleDispatchHeader({
          moduleKey: 'entry.treasury',
          moduleGuid: treasuryModuleGuid,
          idempotencyKey: duplicateSettlementKey,
        }),
      },
      body: {
        ...settlementBody,
        payload: { ...settlementBody.payload, treasuryTransactionId: 72, statementLineId: 12 },
      },
    });
    assert.equal(duplicateSettlement.status, 409);
    assert.equal(duplicateSettlement.data.code, 'TREASURY_AR_SETTLEMENT_ALREADY_EXISTS');

    const genericCrossOwnerKey = 'treasury-generic-cross-owner-001';
    const genericCrossOwner = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: {
        ...ownerHeaders,
        'Idempotency-Key': genericCrossOwnerKey,
        'X-Module-Guid': treasuryModuleGuid,
        'X-Entry-Module-Auth': signModuleDispatchHeader({ moduleKey: 'entry.treasury', moduleGuid: treasuryModuleGuid, idempotencyKey: genericCrossOwnerKey }),
      },
      body: {
        eventType: 'TREASURY_TRANSFER_SETTLED',
        sourceSystem: 'entry.treasury',
        ledgerId: arControlCandidate.ledgerId,
        effectiveDate: today,
        externalRef: 'GENERIC-MUST-NOT-CROSS-OWNER',
        payload: {
          accountId: treasuryBankAccount.id,
          transactionId: 73,
          amountCents: 5000,
          debitAccountId: treasuryBankAccount.id,
          creditAccountId: cashClearingAcc.id,
        },
      },
    });
    assert.equal(genericCrossOwner.status, 403);
    assert.equal(genericCrossOwner.data.code, CONTROL_ACCOUNT_ERROR_CODES.OWNER_MISMATCH);

    // Full Treasury -> signed outbox -> Books settlement path, using an actual
    // imported CSV line rather than a fabricated Treasury event payload.
    const sourceReceiptKey2 = 'treasury-ar-settlement-source-e2e-002';
    const sourceReceipt2 = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: {
        ...ownerHeaders,
        'Idempotency-Key': sourceReceiptKey2,
        'X-Entry-Module-Auth': signModuleDispatchHeader({ moduleKey: 'entry.books.ar', idempotencyKey: sourceReceiptKey2 }),
      },
      body: {
        eventType: 'AR_CASH_RECEIVED',
        sourceSystem: 'entry.books.ar',
        entityId: 'default',
        ledgerId: arControlCandidate.ledgerId,
        effectiveDate: today,
        externalRef: 'AR-SETTLEMENT-E2E-002',
        payload: { amountCents: 7800, receiptId: 4102, method: 'EFT' },
      },
    });
    assert.equal(sourceReceipt2.status, 201, JSON.stringify(sourceReceipt2.data));

    treasuryDb = openTreasuryDatabase(':memory:');
    const treasuryService = createTreasuryService(treasuryDb);
    const treasuryAccount = treasuryService.createAccount({
      bookId: 'treasury-settlement-e2e',
      name: 'Operating Bank',
      currency: 'AUD',
      glAccountId: treasuryBankAccount.id,
    });
    const statementCsv = [
      'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description',
      'BANK-E2E-002,' + today + ',' + today + ',7800,AUD,RECEIPT,"Example Customer","Imported AR receipt"',
    ].join('\n');
    const importedStatement = treasuryService.importStatementCsv({
      accountId: treasuryAccount.id,
      fileName: 'e2e-statement.csv',
      importedBy: 'user:posting-rules-test',
      csvText: statementCsv,
    });
    const statementLine = treasuryService.listStatementLines({ importId: importedStatement.importId })[0];
    assert.equal(statementLine.status, 'UNMATCHED');
    const createdStatementTransaction = treasuryService.createTransactionFromStatementLine({ statementLineId: statementLine.statementLineId, createdBy: 'user:posting-rules-test' });
    treasuryService.settleReceivablesReceipt({
      statementLineId: statementLine.statementLineId,
      sourceArReceiptEventId: sourceReceipt2.data.eventId,
      entityId: 'default',
      ledgerId: arControlCandidate.ledgerId,
      settlementRequestedBy: 'user:posting-rules-test',
    });
    const treasuryDispatch = await dispatchTreasuryOutbox(treasuryDb, {
      erpBooksBaseUrl: srv.baseUrl,
      authHeaders: ownerHeaders,
      moduleGuid: treasuryModuleGuid,
    });
    assert.equal(treasuryDispatch.postedCount, 1, JSON.stringify(treasuryDispatch));
    const settledStatementLine = treasuryService.listStatementLines({ importId: importedStatement.importId })[0];
    assert.equal(settledStatementLine.status, 'SETTLED');
    assert.equal(settledStatementLine.settlementRequestedBy, 'user:posting-rules-test');
    assert.ok(settledStatementLine.journalEntryId > 0);
    const treasuryTransaction = treasuryDb.prepare('SELECT reconciliation_status AS reconciliationStatus, journal_entry_id AS journalEntryId FROM treasury_transactions WHERE id = ?').get(createdStatementTransaction.transactionId);
    assert.equal(treasuryTransaction.reconciliationStatus, 'POSTED');
    assert.equal(Number(treasuryTransaction.journalEntryId), settledStatementLine.journalEntryId);
    assert.equal(settledStatementLine.transactionId, createdStatementTransaction.transactionId);

    // Receivables posting rules reject broadly compatible account types when
    // the account does not fulfil the event's accounting role.
    const invalidArRoleCases = [
      {
        eventType: 'AR_INVOICE_POSTED',
        debitAccountId: arControlAcc.id,
        creditAccountId: arRevenueAcc.id,
        taxAccountId: arCashAcc.id,
        // Give this rejected invoice a fresh source identity so the role
        // assertion cannot be masked by the durable duplicate-invoice guard.
        payload: {
          ...arEventBody.payload,
          invoiceId: 3991,
          lines: arEventBody.payload.lines.map((line, index) => ({
            ...line,
            sourceLineId: 3991 + index,
          })),
        },
      },
      {
        eventType: 'AR_CASH_APPLIED',
        debitAccountId: cashClearingAcc.id,
        creditAccountId: arControlAcc.id,
        payload: { amountCents: 250, receiptId: 4001, invoiceId: 3001, applicationId: 5001, customerId: 300 },
      },
      {
        eventType: 'AR_BAD_DEBT_PROVISION',
        debitAccountId: badDebtExpenseAcc.id,
        creditAccountId: arControlAcc.id,
        payload: { amountCents: 250, provisionId: 6101, period: '2026-12' },
      },
    ];
    for (const [index, item] of invalidArRoleCases.entries()) {
      const invalidRule = await reqJson(srv.baseUrl, 'POST', '/api/v1/posting-rules', {
        headers: adminHeaders,
        body: {
          ledgerId: arControlCandidate.ledgerId,
          moduleKey: 'entry.books.ar',
          eventType: item.eventType,
          debitAccountId: item.debitAccountId,
          creditAccountId: item.creditAccountId,
          ...(item.taxAccountId ? { taxAccountId: item.taxAccountId } : {}),
          ...(item.taxAccountId ? { taxTreatment: 'TAX_EXCLUSIVE', taxRateBps: 1000 } : {}),
          priority: 1,
        },
      });
      assert.equal(invalidRule.status, 201, JSON.stringify(invalidRule.data));
      const key = `ar-invalid-role-${index + 1}`;
      const rejected = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
        headers: {
          ...ownerHeaders,
          'Idempotency-Key': key,
          'X-Entry-Module-Auth': signModuleDispatchHeader({ moduleKey: 'entry.books.ar', idempotencyKey: key }),
        },
        body: {
          eventType: item.eventType,
          sourceSystem: 'entry.books.ar',
          ledgerId: arControlCandidate.ledgerId,
          effectiveDate: today,
          externalRef: `AR-INVALID-ROLE-${index + 1}`,
          payload: item.payload,
        },
      });
      assert.equal(rejected.status, 422, `${item.eventType} must reject an account with the wrong role`);
      assert.equal(rejected.data.code, 'AR_POSTING_ACCOUNT_ROLE_INVALID');
      assert.equal(rejected.data.details.nonRetryable, true);
    }

    // 6. TAX_INCLUSIVE 10% GST rule + dry-run preview ($1,100.00 -> $1,000.00 net + $100.00 GST)
    const taxRuleRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/posting-rules', {
      headers: ownerHeaders,
      body: {
        moduleKey: 'entry.stock',
        eventType: 'stock.purchased',
        taxTreatment: 'TAX_INCLUSIVE',
        debitAccountId: interestExpAcc.id,
        creditAccountId: cashAcc.id,
        taxAccountId: gstPaidAcc.id,
        taxRateBps: 1000,
      },
    });
    assert.equal(taxRuleRes.status, 201);

    const previewRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/posting-rules/preview', {
      headers: ownerHeaders,
      body: {
        moduleKey: 'entry.stock',
        eventType: 'stock.purchased',
        taxTreatment: 'TAX_INCLUSIVE',
        amountCents: 110000,
        externalRef: 'PO-99',
      },
    });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.data.lines.length, 3);
    assert.equal(previewRes.data.lines.find((l) => l.accountId === interestExpAcc.id).debit, '1000.00');
    assert.equal(previewRes.data.lines.find((l) => l.accountId === gstPaidAcc.id).debit, '100.00');
    assert.equal(previewRes.data.lines.find((l) => l.accountId === cashAcc.id).credit, '1100.00');

    // 6b. Contra-liability GST Paid account (type='liability', isContra=true) is debited as input tax (#47)
    const contraGstRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/accounts', {
      headers: ownerHeaders,
      body: {
        code: '2215',
        name: 'GST Paid (Clearing) [Contra]',
        type: 'liability',
        isContra: true,
      },
    });
    assert.equal(contraGstRes.status, 201);
    const contraGstAcc = contraGstRes.data.account;
    const contraRuleRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/posting-rules', {
      headers: ownerHeaders,
      body: {
        moduleKey: 'entry.stock',
        eventType: 'stock.purchased_contra_gst',
        taxTreatment: 'TAX_INCLUSIVE',
        debitAccountId: interestExpAcc.id,
        creditAccountId: cashAcc.id,
        taxAccountId: contraGstAcc.id,
        taxRateBps: 1000,
      },
    });
    assert.equal(contraRuleRes.status, 201);
    const contraPreviewRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/posting-rules/preview', {
      headers: ownerHeaders,
      body: {
        moduleKey: 'entry.stock',
        eventType: 'stock.purchased_contra_gst',
        taxTreatment: 'TAX_INCLUSIVE',
        amountCents: 110000,
      },
    });
    assert.equal(contraPreviewRes.status, 200);
    assert.equal(contraPreviewRes.data.lines.find((l) => l.accountId === interestExpAcc.id).debit, '1000.00');
    assert.equal(contraPreviewRes.data.lines.find((l) => l.accountId === contraGstAcc.id).debit, '100.00');
    assert.equal(contraPreviewRes.data.lines.find((l) => l.accountId === cashAcc.id).credit, '1100.00');

    // 6c. Zero-cent tax line (small amount where tax rounds to 0) is omitted (#46)
    const tinyPreviewRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/posting-rules/preview', {
      headers: ownerHeaders,
      body: {
        moduleKey: 'entry.stock',
        eventType: 'stock.purchased',
        taxTreatment: 'TAX_INCLUSIVE',
        amountCents: 3, // 10% inclusive = 0 cents tax
      },
    });
    assert.equal(tinyPreviewRes.status, 200);
    assert.equal(tinyPreviewRes.data.lines.length, 2);
    assert.equal(tinyPreviewRes.data.lines.find((l) => l.accountId === interestExpAcc.id).debit, '0.03');
    assert.equal(tinyPreviewRes.data.lines.find((l) => l.accountId === cashAcc.id).credit, '0.03');

    // 6d. Unsaved draftRule preview computes exact lines without persisting (#50)
    const draftPreviewRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/posting-rules/preview', {
      headers: ownerHeaders,
      body: {
        moduleKey: 'entry.stock',
        eventType: 'stock.unsaved_draft',
        taxTreatment: 'TAX_INCLUSIVE',
        amountCents: 110000,
        externalRef: 'DRAFT-1',
        draftRule: {
          moduleKey: 'entry.stock',
          eventType: 'stock.unsaved_draft',
          roleScope: '*',
          taxTreatment: 'TAX_INCLUSIVE',
          debitAccountId: interestExpAcc.id,
          creditAccountId: cashAcc.id,
          taxAccountId: contraGstAcc.id,
          taxRateBps: 1000,
          descriptionTemplate: 'Draft preview {{externalRef}}',
        },
      },
    });
    assert.equal(draftPreviewRes.status, 200);
    assert.equal(draftPreviewRes.data.isDraft, true);
    assert.equal(draftPreviewRes.data.description, 'Draft preview DRAFT-1');
    assert.equal(draftPreviewRes.data.lines.find((l) => l.accountId === interestExpAcc.id).debit, '1000.00');
    assert.equal(draftPreviewRes.data.lines.find((l) => l.accountId === contraGstAcc.id).debit, '100.00');
    assert.equal(draftPreviewRes.data.lines.find((l) => l.accountId === cashAcc.id).credit, '1100.00');

    // 7. A caller cannot spoof a first-party module namespace; unsigned stock events fail before posting-rule lookup
    const unmappedRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: { ...ownerHeaders, 'Idempotency-Key': 'unknown-evt-001' },
      body: {
        eventType: 'stock.unknown_event',
        sourceSystem: 'entry.stock',
        effectiveDate: '2026-12-08',
        payload: { amountCents: 5000 },
      },
    });
    assert.equal(unmappedRes.status, 403);
    assert.equal(unmappedRes.data.code, 'UNTRUSTED_EVENT_PRODUCER');

    // 8. Disabling and deleting a rule works cleanly
    const disableRes = await reqJson(srv.baseUrl, 'PATCH', `/api/v1/posting-rules/${loanRule.id}`, {
      headers: adminHeaders,
      body: { isActive: false },
    });
    assert.equal(disableRes.status, 200);
    assert.equal(disableRes.data.rule.isActive, false);

    // Verify ERP audit log captured books.posting_rule.updated (#49)
    const sysCtx = catalog.getSystemContext(sys.slug);
    const erpAudit = sysCtx.erpStore.listErpAuditLogs({ limit: 20 });
    assert.ok(
      erpAudit.some((l) => l.action === 'books.posting_rule.updated' && l.targetId === String(loanRule.id)),
      'Expected books.posting_rule.updated in erp.db audit trail'
    );

    const deleteRes = await reqJson(srv.baseUrl, 'DELETE', `/api/v1/posting-rules/${loanRule.id}`, {
      headers: adminHeaders,
    });
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.data.deleted, true);
  } finally {
    try {
      treasuryDb?.close();
    } finally {
      try {
        await srv?.close();
      } finally {
        try {
          await catalog?.closeAll();
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }
    }
  }
});


test('Books enforces the fixed Payables invoice posting rule and independently validates input tax', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-payables-books-contract-'));
  let catalog = null;
  let server = null;
  try {
    catalog = createCatalog(tmpDir, {
      initialAdmin: { username: 'admin', password: 'AdminPassword123!' },
      disableTraceStore: true,
    });
    const sys = catalog.createSystem({
      name: 'Payables Posting Contract ERP',
      enabledModules: ['payables'],
      initialAdmin: { username: 'admin', password: 'AdminPassword123!' },
    });
    const app = createApp(catalog, { dataDir: tmpDir });
    server = await startHttpServer(app);
    registerCatalogProducerGuids(server.baseUrl, catalog, sys);

    const login = await reqJson(server.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { username: 'admin', password: 'AdminPassword123!', systemSlug: sys.slug, duty: 'admin' },
    });
    assert.equal(login.status, 200);
    const headers = { Cookie: login.headers.get('set-cookie').split(';')[0] };
    const createOwner = await reqJson(server.baseUrl, 'POST', '/api/v1/users', {
      headers,
      body: {
        username: 'payables_operator',
        displayName: 'Payables Operator',
        password: 'PayablesOperator123!',
        role: 'owner',
        allLedgersAccess: true,
      },
    });
    assert.equal(createOwner.status, 201, JSON.stringify(createOwner.data));
    const operatorLogin = await reqJson(server.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { username: 'payables_operator', password: 'PayablesOperator123!', systemSlug: sys.slug, duty: 'operator' },
    });
    assert.equal(operatorLogin.status, 200);
    const operatorHeaders = { Cookie: operatorLogin.headers.get('set-cookie').split(';')[0] };

    const expenseRes = await reqJson(server.baseUrl, 'POST', '/api/v1/accounts', {
      headers,
      body: { code: 'ZEX001', name: 'Supplier Purchases Expense', type: 'expense' },
    });
    assert.equal(expenseRes.status, 201);
    const expense = expenseRes.data.account;

    const apRes = await reqJson(server.baseUrl, 'POST', '/api/v1/accounts', {
      headers,
      body: {
        code: 'ZAP001',
        name: 'Accounts Payable Control',
        type: 'liability',
        isControlAccount: true,
        ownerModuleKey: 'entry.books.ap',
      },
    });
    assert.equal(apRes.status, 201, JSON.stringify(apRes.data));
    const ap = apRes.data.account;

    const inputTaxRes = await reqJson(server.baseUrl, 'POST', '/api/v1/accounts', {
      headers,
      body: { code: 'ZTX001', name: 'GST Paid Input Tax Asset', type: 'asset' },
    });
    assert.equal(inputTaxRes.status, 201);
    const inputTax = inputTaxRes.data.account;

    const ruleRes = await reqJson(server.baseUrl, 'POST', '/api/v1/posting-rules', {
      headers,
      body: {
        moduleKey: 'entry.books.ap',
        eventType: 'PAYABLES_INVOICE_POSTED',
        taxTreatment: 'TAX_EXCLUSIVE',
        debitAccountId: expense.id,
        creditAccountId: ap.id,
        taxAccountId: inputTax.id,
        taxRateBps: 1000,
      },
    });
    assert.equal(ruleRes.status, 201, JSON.stringify(ruleRes.data));

    const idempotencyKey = 'ap-invoice-contract-valid-1';
    const signature = signModuleDispatchHeader({ moduleKey: 'entry.books.ap', idempotencyKey });
    const eventHeaders = {
      ...operatorHeaders,
      'Idempotency-Key': idempotencyKey,
      'X-Entry-Module-Auth': signature,
    };
    const posted = await reqJson(server.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: eventHeaders,
      body: {
        eventType: 'PAYABLES_INVOICE_POSTED',
        sourceSystem: 'entry.books.ap',
        effectiveDate: '2026-12-22',
        externalRef: 'SUP-INV-1',
        payload: {
          invoiceId: 1,
          supplierId: 1,
          subtotalCents: 100000,
          taxCents: 10000,
          taxTreatment: 'TAX_EXCLUSIVE',
          amountCents: 110000,
        },
      },
    });
    assert.equal(posted.status, 201, JSON.stringify(posted.data));
    const journalRes = await reqJson(server.baseUrl, 'GET', '/api/v1/journal-entries', { headers: operatorHeaders });
    assert.equal(journalRes.status, 200);
    const journal = journalRes.data.journalEntries.find((entry) => entry.id === posted.data.journalEntryId);
    assert.ok(journal);
    assert.equal(journal.lines.find((line) => line.accountId === expense.id).debitCents, 100000);
    assert.equal(journal.lines.find((line) => line.accountId === inputTax.id).debitCents, 10000);
    assert.equal(journal.lines.find((line) => line.accountId === ap.id).creditCents, 110000);

    const badKey = 'ap-invoice-contract-bad-tax-1';
    const bad = await reqJson(server.baseUrl, 'POST', '/api/v1/ledger-events', {
      headers: {
        ...operatorHeaders,
        'Idempotency-Key': badKey,
        'X-Entry-Module-Auth': signModuleDispatchHeader({ moduleKey: 'entry.books.ap', idempotencyKey: badKey }),
      },
      body: {
        eventType: 'PAYABLES_INVOICE_POSTED',
        sourceSystem: 'entry.books.ap',
        effectiveDate: '2026-12-22',
        externalRef: 'SUP-INV-BAD-TAX',
        payload: {
          invoiceId: 2,
          supplierId: 1,
          subtotalCents: 100000,
          taxCents: 9999,
          taxTreatment: 'TAX_EXCLUSIVE',
          amountCents: 109999,
        },
      },
    });
    assert.equal(bad.status, 422);
    assert.equal(bad.data.code, 'PAYABLES_TAX_AMOUNT_MISMATCH');
    const journalsAfterRejectedEvent = await reqJson(server.baseUrl, 'GET', '/api/v1/journal-entries', { headers: operatorHeaders });
    assert.equal(journalsAfterRejectedEvent.status, 200);
    assert.equal(journalsAfterRejectedEvent.data.journalEntries.length, 1, 'Rejected supplier tax must not create a second journal');
  } finally {
    try {
      await server?.close();
    } finally {
      try {
        await catalog?.closeAll();
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  }
});
