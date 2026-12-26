import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openReceivablesDatabase } from '../../../apps/receivables/db.js';
import { createReceivablesService } from '../../../apps/receivables/service.js';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';

async function login(base, owner, duty = 'operator') {
  const res = await fetch(base + '/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: owner.username, password: duty === 'admin' ? owner.adminPassword : owner.password, duty, systemSlug: owner.slug }) });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

async function postJson(url, cookie, body, idempotencyKey = null) {
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Requested-With': 'fetch', ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) }, body: JSON.stringify(body) });
}

function adjustmentsLateFeePeriods(db, firstId, secondId) {
  return [firstId, secondId].map((id) => db.prepare(
    'SELECT assessment_period AS period FROM ar_invoices WHERE id = ? AND invoice_type = \'LATE_FEE\''
  ).get(Number(id))?.period || null);
}

test('Books AR tie-out resolves each tenant Receivables database and module GUID', async () => {
  const issueDate = '2026-12-01';
  const dateAfter = (days) => {
    const date = new Date(`${issueDate}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ar-recon-tenants-'));
  const catalog = createCatalog(dir, {
    initialAdmin: { username: 'catalog.admin', password: 'CatalogPassword123!' },
    disableTraceStore: true,
    taxOptions: { now: () => `${issueDate}T00:00:00.000Z` },
  });
  const modules = ['leases', 'loans', 'stock', 'payroll', 'receivables'];
  const tenants = [];
  for (const [suffix, amountCents] of [['A', 12500], ['B', 38750]]) {
    const system = catalog.createSystem({ name: 'AR Reconciliation Tenant ' + suffix }, 'catalog.admin');
    catalog.setSystemModules(system.id, modules);
    const owner = { username: 'ar.owner.' + suffix.toLowerCase(), password: 'Tenant' + suffix + '-Password123!', adminPassword: 'Tenant' + suffix + '-AdminPassword123!', slug: system.slug };
    catalog.getSystemContext(system.slug).auth.createUser({ username: owner.username, givenName: 'AR', familyName: 'Owner ' + suffix, password: owner.password, role: 'owner', allSystemsAccess: true, hasAdminDuty: true, adminRole: 'admin', adminPassword: owner.adminPassword });
    const current = catalog.getSystemBySlug(system.slug);
    const module = current.modules.find((m) => m.moduleType === 'receivables');
    assert.ok(module && module.moduleGuid);
    const ledger = catalog.getSystemContext(system.slug).ledger;
    const flatten = (accounts) => accounts.flatMap((account) => [account, ...flatten(account.children || [])]);
    const existingCodes = new Set(flatten(ledger.listAccounts(1)).map((account) => account.code));
    let controlCode = '9900';
    while (existingCodes.has(controlCode)) controlCode = String(Number(controlCode) + 1);
    ledger.createAccount({ code: controlCode, name: 'Accounts Receivable Control', type: 'asset', isControlAccount: true, ownerModuleKey: 'entry.books.ar', ownerModuleGuid: module.moduleGuid }, 1);
    let allowanceCode = String(Number(controlCode) + 1);
    while (existingCodes.has(allowanceCode) || allowanceCode === controlCode) {
      allowanceCode = String(Number(allowanceCode) + 1);
    }
    ledger.createAccount({
      code: allowanceCode, name: 'Allowance for Doubtful Accounts', type: 'asset',
      isContra: true, isControlAccount: true, ownerModuleKey: 'entry.books.ar',
      ownerModuleGuid: module.moduleGuid,
    }, 1);
    let returnsCode = String(Number(allowanceCode) + 1);
    while (existingCodes.has(returnsCode) || returnsCode === controlCode || returnsCode === allowanceCode) {
      returnsCode = String(Number(returnsCode) + 1);
    }
    ledger.createAccount({ code: returnsCode, name: 'Sales Returns and Allowances', type: 'income', isContra: true }, 1);
    const allocatedCodes = new Set([...existingCodes, controlCode, allowanceCode, returnsCode]);
    const nextAccountCode = (start) => {
      let code = String(start);
      while (allocatedCodes.has(code)) code = String(Number(code) + 1);
      allocatedCodes.add(code);
      return code;
    };
    const cashClearingCode = nextAccountCode(9930);
    const unappliedCashCode = nextAccountCode(9940);
    const badDebtExpenseCode = nextAccountCode(5950);
    // Cash clearing is an AR-owned control asset, but reconciliation must
    // distinguish it from the trade-receivables control balance.
    const cashClearingAccount = ledger.createAccount({
      code: cashClearingCode, name: 'AR Cash Clearing', type: 'asset',
      isControlAccount: true, ownerModuleKey: 'entry.books.ar', ownerModuleGuid: module.moduleGuid,
    }, 1);
    const unappliedCashAccount = ledger.createAccount({
      code: unappliedCashCode, name: 'Unapplied Customer Cash', type: 'liability',
      isControlAccount: true, ownerModuleKey: 'entry.books.ar', ownerModuleGuid: module.moduleGuid,
    }, 1);
    const badDebtExpenseAccount = ledger.createAccount({
      code: badDebtExpenseCode, name: 'Bad Debt Expense - AR', type: 'expense',
    }, 1);
    tenants.push({
      suffix, amountCents, system, owner, moduleGuid: module.moduleGuid,
      controlCode, allowanceCode, returnsCode,
      cashClearingCode, unappliedCashCode, badDebtExpenseCode,
      cashClearingAccountId: cashClearingAccount.id,
      unappliedCashAccountId: unappliedCashAccount.id,
      badDebtExpenseAccountId: badDebtExpenseAccount.id,
    });
  }
  assert.notEqual(tenants[0].moduleGuid, tenants[1].moduleGuid);
  const app = createApp(catalog, { erpDataDir: dir });
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const tenant of tenants) {
      const cookie = await login(base, tenant.owner);
      const cr = await postJson(base + '/receivables/api/v1/customers', cookie, { customerCode: 'AR-CUST-' + tenant.suffix, legalName: 'AR Customer ' + tenant.suffix });
      const customer = await cr.json();
      assert.equal(cr.status, 201, JSON.stringify(customer));
      const taxPresetResponse = await postJson(base + '/api/v1/tax/preset', cookie, {
        jurisdiction: 'AU', isTaxRegistered: true,
      });
      const taxPreset = await taxPresetResponse.json();
      assert.equal(taxPresetResponse.status, 200, JSON.stringify(taxPreset));
      assert.ok(taxPreset.taxConfig.codes.some((code) => code.code === 'GST_FREE'));

      const taxableSubtotalCents = Math.floor(tenant.amountCents * 0.4);
      const invoiceTaxCents = Math.round(taxableSubtotalCents / 10);
      const gstFreeSubtotalCents = tenant.amountCents - taxableSubtotalCents - invoiceTaxCents;
      const invoiceNumber = 'AR-RECON-' + tenant.suffix + '-001';
      const ir = await postJson(base + '/receivables/api/v1/invoices', cookie, {
        customerId: customer.customer.id, invoiceNumber, issueDate, dueDate: dateAfter(1),
        taxCents: invoiceTaxCents,
        lines: [
          { description: 'Taxable goods ' + tenant.suffix, quantityMilli: 1000, unitPriceCents: taxableSubtotalCents, taxCode: 'GST' },
          { description: 'GST-free goods ' + tenant.suffix, quantityMilli: 1000, unitPriceCents: gstFreeSubtotalCents, taxCode: 'GST_FREE' },
        ],
      }, 'reconciliation-invoice-' + tenant.suffix);
      const invoice = await ir.json();
      assert.equal(ir.status, 202, JSON.stringify(invoice));
      const gstCode = taxPreset.taxConfig.codes.find((code) => code.code === 'GST');
      assert.ok(gstCode?.id, 'Books must expose the GST tax-code identity');
      const taxChangeResponse = await fetch(base + '/api/v1/tax/codes/' + gstCode.id, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Requested-With': 'fetch' },
        body: JSON.stringify({ ratePercent: 9, effectiveFrom: dateAfter(1) }),
      });
      const taxChange = await taxChangeResponse.json();
      assert.equal(taxChangeResponse.status, 200, JSON.stringify(taxChange));
      // The invoice was prepared before the new 9% version takes effect. Its
      // outbox event must retain the original 10% Books version even when
      // dispatch and later credit memos occur after the effective date.
      // Dispatch the real transactional Receivables outbox into Books. Simulate
      // the classic lost-ack window: Books commits the journal, but the first
      // response is lost before the satellite can mark its outbox row posted.
      const db = openReceivablesDatabase(path.join(dir, 'apps', 'receivables', tenant.system.slug + '.db'));
      const taxVersions = new Map(taxPreset.taxConfig.codes.map((code) => [code.code, code]));
      const receivables = createReceivablesService(db, {
        getTaxCodeVersion: (_ledgerId, code) => {
          const taxCode = taxVersions.get(code);
          if (!taxCode) return null;
          return {
            taxCodeId: taxCode.id,
            versionId: taxCode.versionId,
            rateBps: taxCode.rateBps,
            appliesTo: taxCode.appliesTo,
            isActive: taxCode.isActive,
            isRecoverable: taxCode.isRecoverable,
            reportCategory: taxCode.reportCategory,
          };
        },
      });
      try {
        const accountsResponse = await fetch(base + '/api/v1/accounts', { headers: { Cookie: cookie } });
        const accounts = await accountsResponse.json();
        assert.equal(accountsResponse.status, 200, JSON.stringify(accounts));
        const revenueAccount = accounts.accounts.find((account) => account.code === '4000');
        const controlAccount = accounts.accounts.find((account) => account.code === tenant.controlCode);
        const gstCollectedAccount = accounts.accounts.find((account) => account.code === '2200');
        const salesReturnsAccount = accounts.accounts.find((account) => account.code === tenant.returnsCode);
        assert.ok(revenueAccount, 'Books chart must include Operating Revenue (4000)');
        assert.ok(controlAccount, 'Books chart must expose the configured AR control account');
        assert.ok(gstCollectedAccount, 'Books chart must include GST Collected (2200)');
        assert.ok(salesReturnsAccount, 'Books chart must expose the sales-returns contra-income account');

        const adminCookie = await login(base, tenant.owner, 'admin');
        const ruleResponse = await postJson(base + '/api/v1/posting-rules', adminCookie, {
          ledgerId: 1,
          moduleKey: 'entry.books.ar',
          eventType: 'AR_INVOICE_POSTED',
          debitAccountId: controlAccount.id,
          creditAccountId: revenueAccount.id,
          taxAccountId: gstCollectedAccount.id,
          taxTreatment: 'TAX_EXCLUSIVE',
          taxRateBps: 1000,
        });
        const rule = await ruleResponse.json();
        assert.equal(ruleResponse.status, 201, JSON.stringify(rule));
        const creditRuleResponse = await postJson(base + '/api/v1/posting-rules', adminCookie, {
          ledgerId: 1,
          moduleKey: 'entry.books.ar',
          eventType: 'AR_CREDIT_MEMO_POSTED',
          debitAccountId: salesReturnsAccount.id,
          creditAccountId: controlAccount.id,
          taxAccountId: gstCollectedAccount.id,
          taxTreatment: 'TAX_EXCLUSIVE',
          taxRateBps: 1000,
        });
        const creditRule = await creditRuleResponse.json();
        assert.equal(creditRuleResponse.status, 201, JSON.stringify(creditRule));

        // Debit memos and late fees must use the authoritative Books posting
        // path, with an explicit rule for each event type.
        for (const eventType of ['AR_DEBIT_MEMO_POSTED', 'AR_LATE_FEE_POSTED']) {
          const adjustmentRuleResponse = await postJson(base + '/api/v1/posting-rules', adminCookie, {
            ledgerId: 1,
            moduleKey: 'entry.books.ar',
            eventType,
            debitAccountId: controlAccount.id,
            creditAccountId: revenueAccount.id,
            taxAccountId: gstCollectedAccount.id,
            taxTreatment: 'TAX_EXCLUSIVE',
            taxRateBps: 1000,
          });
          const adjustmentRule = await adjustmentRuleResponse.json();
          assert.equal(adjustmentRuleResponse.status, 201, JSON.stringify(adjustmentRule));
        }

        // Cash settlement and bad-debt events must also use Books-owned rules.
        // Cash clearing, unapplied cash and the allowance are AR-owned
        // control accounts; only trade receivables belongs in the AR tie-out.
        // The bank account itself remains outside Receivables.
        const cashClearingAccount = accounts.accounts.find((account) => account.code === tenant.cashClearingCode);
        const unappliedCashAccount = accounts.accounts.find((account) => account.code === tenant.unappliedCashCode);
        const allowanceAccount = accounts.accounts.find((account) => account.code === tenant.allowanceCode);
        const badDebtExpenseAccount = accounts.accounts.find((account) => account.code === tenant.badDebtExpenseCode);
        assert.ok(cashClearingAccount && unappliedCashAccount && allowanceAccount && badDebtExpenseAccount);
        const arSettlementRules = [
          { eventType: 'AR_CASH_RECEIVED', debitAccountId: cashClearingAccount.id, creditAccountId: unappliedCashAccount.id },
          { eventType: 'AR_CASH_APPLIED', debitAccountId: unappliedCashAccount.id, creditAccountId: controlAccount.id },
          { eventType: 'AR_BAD_DEBT_PROVISION', debitAccountId: badDebtExpenseAccount.id, creditAccountId: allowanceAccount.id },
          { eventType: 'AR_WRITE_OFF', debitAccountId: allowanceAccount.id, creditAccountId: controlAccount.id },
        ];
        for (const item of arSettlementRules) {
          const response = await postJson(base + '/api/v1/posting-rules', adminCookie, {
            ledgerId: 1, moduleKey: 'entry.books.ar', ...item,
          });
          const body = await response.json();
          assert.equal(response.status, 201, JSON.stringify(body));
        }

        let firstDelivery = true;
        let acceptedJournalEntryId = null;
        let deliveredIdempotencyKey = null;
        const fetchImpl = async (url, options) => {
          deliveredIdempotencyKey ??= options.headers['Idempotency-Key'];
          assert.equal(options.headers['Idempotency-Key'], deliveredIdempotencyKey);
          const response = await fetch(url, {
            ...options,
            headers: { ...options.headers, Cookie: cookie },
          });
          if (firstDelivery) {
            firstDelivery = false;
            const accepted = await response.json();
            assert.equal(response.status, 201, JSON.stringify(accepted));
            acceptedJournalEntryId = accepted.journalEntryId;
            assert.ok(acceptedJournalEntryId > 0);
            throw new Error('Simulated lost Books acknowledgement after commit');
          }
          return response;
        };

        const lostAck = await receivables.dispatchReceivablesOutbox({
          erpBooksBaseUrl: base,
          moduleGuid: tenant.moduleGuid,
          ledgerId: 1,
          authHeaders: { Cookie: cookie },
          fetchImpl,
        });
        assert.equal(lostAck.processed, 1);
        assert.equal(lostAck.failed, 1);
        assert.equal(lostAck.posted, 0);
        const pendingAck = db.prepare(
          'SELECT status, attempts, journal_entry_id FROM ar_events_outbox WHERE idempotency_key = ?'
        ).get(deliveredIdempotencyKey);
        assert.equal(pendingAck.status, 'failed');
        assert.equal(pendingAck.attempts, 1);
        assert.equal(pendingAck.journal_entry_id, null);

        // Make the retry immediately eligible; production backoff remains intact.
        db.prepare('UPDATE ar_events_outbox SET next_retry_at = ? WHERE idempotency_key = ?')
          .run('2020-01-01T00:00:00.000Z', deliveredIdempotencyKey);
        const recovered = await receivables.dispatchReceivablesOutbox({
          erpBooksBaseUrl: base,
          moduleGuid: tenant.moduleGuid,
          ledgerId: 1,
          authHeaders: { Cookie: cookie },
          fetchImpl,
        });
        assert.equal(recovered.processed, 1);
        assert.equal(recovered.posted, 1);
        assert.equal(recovered.failed, 0);
        assert.equal(recovered.results[0].journalEntryId, acceptedJournalEntryId);

        const acknowledged = db.prepare(
          'SELECT status, attempts, journal_entry_id, posted_at FROM ar_events_outbox WHERE idempotency_key = ?'
        ).get(deliveredIdempotencyKey);
        assert.equal(acknowledged.status, 'posted');
        assert.equal(acknowledged.attempts, 2);
        assert.equal(acknowledged.journal_entry_id, acceptedJournalEntryId);
        assert.ok(acknowledged.posted_at);
        const postedInvoice = receivables.listInvoices(1, { customerId: customer.customer.id })
          .find((row) => row.invoiceNumber === invoiceNumber);
        assert.equal(postedInvoice.postingStatus, 'POSTED');

        const originalLines = db.prepare(
          'SELECT id, line_total_cents AS lineTotalCents, tax_amount_cents AS taxAmountCents, ' +
          'tax_rate_bps AS taxRateBps, tax_code_version_id AS taxCodeVersionId ' +
          'FROM ar_invoice_lines WHERE invoice_id = ? ORDER BY line_number'
        ).all(invoice.invoice.id);
        assert.equal(Number(originalLines[0].taxRateBps), 1000, 'Delayed posting must preserve the invoice-date 10% rate');
        assert.ok(Number(originalLines[0].taxCodeVersionId) > 0, 'Receivables must retain the authoritative Books tax-code version ID');

        // Exercise multiple debit memos and monthly late fees through the real
        // Books API. Preparation and approval do not change the invoice balance;
        // only Books acknowledgement may apply each adjustment.
        const debitMemoOne = receivables.createDebitMemo({
          invoiceId: invoice.invoice.id,
          debitMemoNumber: 'AR-RECON-' + tenant.suffix + '-DM-001',
          memoDate: issueDate,
          reason: 'Additional taxable and GST-free work',
          lines: [
            { description: 'Additional taxable work', quantityMilli: 1000, unitPriceCents: 1000, taxCode: 'GST' },
            { description: 'Additional GST-free work', quantityMilli: 1000, unitPriceCents: 1000, taxCode: 'GST_FREE' },
          ],
          taxCents: 100,
          actor: 'ar.preparer',
        });
        const debitMemoTwo = receivables.createDebitMemo({
          invoiceId: invoice.invoice.id,
          debitMemoNumber: 'AR-RECON-' + tenant.suffix + '-DM-002',
          memoDate: issueDate,
          reason: 'Additional fractional-quantity work',
          lines: [{ description: 'Fractional additional work', quantityMilli: 333, unitPriceCents: 101, taxCode: 'GST_FREE' }],
          taxCents: 0,
          actor: 'ar.preparer',
        });
        assert.equal(debitMemoTwo.adjustment.subtotalCents, 34,
          'Adjustment lines must use integer-cent half-up quantity rounding');

        const lateFeePolicy = receivables.createLateFeePolicy(1, {
          policyCode: 'AR-RECON-MONTHLY',
          recurrence: 'MONTHLY',
          overdueDays: 10,
          calculationType: 'FIXED',
          fixedFeeCents: 500,
          taxCode: 'GST_FREE',
        }, 'ar.approver');
        assert.equal(lateFeePolicy.version, 1);
        const lateFeeOne = receivables.createLateFee({
          invoiceId: invoice.invoice.id,
          policyCode: 'AR-RECON-MONTHLY',
          assessmentDate: dateAfter(12),
          documentNumber: 'AR-RECON-' + tenant.suffix + '-LF-001',
          actor: 'ar.preparer',
        });
        const lateFeeTwo = receivables.createLateFee({
          invoiceId: invoice.invoice.id,
          policyCode: 'AR-RECON-MONTHLY',
          assessmentDate: dateAfter(45),
          documentNumber: 'AR-RECON-' + tenant.suffix + '-LF-002',
          actor: 'ar.preparer',
        });
        const lateFeePeriods = adjustmentsLateFeePeriods(db, lateFeeOne.adjustment.id, lateFeeTwo.adjustment.id);
        assert.notEqual(lateFeePeriods[0], lateFeePeriods[1],
          'Monthly recurrence must persist separate assessment periods for distinct months');
        assert.equal(lateFeeOne.adjustment.totalCents, 500);
        assert.equal(lateFeeTwo.adjustment.totalCents, 500);

        const adjustments = [debitMemoOne, debitMemoTwo, lateFeeOne, lateFeeTwo];
        for (const adjustment of adjustments) {
          assert.equal(adjustment.adjustment.balanceCents, 0,
            'Adjustment documents must never own a collectible balance');
          receivables.approveAdjustment(1, adjustment.adjustment.id, 'ar.approver');
        }
        const adjustmentTotalCents = adjustments.reduce(
          (sum, item) => sum + Number(item.adjustment.totalCents), 0
        );
        assert.equal(receivables.listInvoices(1, { invoiceNumber })[0].balanceCents, tenant.amountCents,
          'Approval alone must not change the source invoice balance');
        assert.equal(receivables.getCreditExposure(1, customer.customer.id).exposureCents,
          tenant.amountCents + adjustmentTotalCents,
          'Approved pending adjustments are commitments in credit exposure');

        const adjustmentDispatch = await receivables.dispatchReceivablesOutbox({
          erpBooksBaseUrl: base,
          moduleGuid: tenant.moduleGuid,
          ledgerId: 1,
          authHeaders: { Cookie: cookie },
          fetchImpl: async (url, options) => fetch(url, {
            ...options,
            headers: { ...options.headers, Cookie: cookie },
          }),
        });
        assert.equal(adjustmentDispatch.processed, 4);
        assert.equal(adjustmentDispatch.posted, 4);
        assert.equal(adjustmentDispatch.failed, 0);
        const sourceAfterAdjustments = receivables.listInvoices(1, { invoiceNumber })[0];
        assert.equal(sourceAfterAdjustments.balanceCents, tenant.amountCents + adjustmentTotalCents,
          'Books acknowledgement must apply each adjustment to the source invoice exactly once');
        for (const item of adjustments) {
          const posted = receivables.listInvoices(1, { invoiceNumber: item.adjustment.invoiceNumber })[0];
          assert.equal(posted.postingStatus, 'POSTED');
          assert.equal(posted.balanceCents, 0);
          assert.ok(posted.journalEntryId > 0, 'Each adjustment must retain its Books journal reference');
        }

        const creditTaxableCents = Math.floor(taxableSubtotalCents / 2);
        const creditGstFreeCents = Math.floor(gstFreeSubtotalCents / 2);
        const creditTaxCents = Math.round(Number(originalLines[0].taxAmountCents) * creditTaxableCents / Number(originalLines[0].lineTotalCents));
        const creditSubtotalCents = creditTaxableCents + creditGstFreeCents;
        const creditGrossCents = creditSubtotalCents + creditTaxCents;
        const memo = receivables.createCreditMemo({
          invoiceId: invoice.invoice.id,
          creditMemoNumber: 'AR-RECON-' + tenant.suffix + '-CM-001',
          memoDate: dateAfter(2),
          reason: 'Partial return of taxable and GST-free goods',
          subtotalCents: creditSubtotalCents,
          taxCents: creditTaxCents,
          lines: [
            { originalLineId: Number(originalLines[0].id), amountCents: creditTaxableCents },
            { originalLineId: Number(originalLines[1].id), amountCents: creditGstFreeCents },
          ],
          actor: 'ar.preparer',
        });
        receivables.approveCreditMemo(1, memo.creditMemo.id, 'ar.approver');
        const creditDispatch = await receivables.dispatchReceivablesOutbox({
          erpBooksBaseUrl: base,
          moduleGuid: tenant.moduleGuid,
          ledgerId: 1,
          authHeaders: { Cookie: cookie },
          fetchImpl: async (url, options) => fetch(url, {
            ...options,
            headers: { ...options.headers, Cookie: cookie },
          }),
        });
        assert.equal(creditDispatch.processed, 1);
        assert.equal(creditDispatch.posted, 1);
        const postedMemo = receivables.listInvoices(1, { customerId: customer.customer.id })
          .find((row) => row.invoiceNumber === memo.creditMemo.invoiceNumber);
        assert.equal(postedMemo.postingStatus, 'POSTED');

        // The second partial credit must reverse the remaining source-line tax,
        // not independently round the remaining net amount at the current rate.
        const remainingTaxableCents = Number(originalLines[0].lineTotalCents) - creditTaxableCents;
        const remainingGstFreeCents = Number(originalLines[1].lineTotalCents) - creditGstFreeCents;
        const remainingTaxCents = Number(originalLines[0].taxAmountCents) - creditTaxCents;
        const secondMemo = receivables.createCreditMemo({
          invoiceId: invoice.invoice.id,
          creditMemoNumber: 'AR-RECON-' + tenant.suffix + '-CM-002',
          memoDate: dateAfter(3),
          reason: 'Complete the remaining source-line credit',
          lines: [
            { originalLineId: Number(originalLines[0].id), amountCents: remainingTaxableCents },
            { originalLineId: Number(originalLines[1].id), amountCents: remainingGstFreeCents },
          ],
          actor: 'ar.preparer',
        });
        assert.equal(secondMemo.creditMemo.taxCents, remainingTaxCents);
        receivables.approveCreditMemo(1, secondMemo.creditMemo.id, 'ar.approver');
        const secondCreditDispatch = await receivables.dispatchReceivablesOutbox({
          erpBooksBaseUrl: base, moduleGuid: tenant.moduleGuid, ledgerId: 1,
          authHeaders: { Cookie: cookie },
          fetchImpl: async (url, options) => fetch(url, { ...options, headers: { ...options.headers, Cookie: cookie } }),
        });
        assert.equal(secondCreditDispatch.posted, 1);
        const postedSecondMemo = receivables.listInvoices(1, { customerId: customer.customer.id })
          .find((row) => row.invoiceNumber === secondMemo.creditMemo.invoiceNumber);
        assert.equal(postedSecondMemo.postingStatus, 'POSTED');
        assert.equal(creditTaxCents + postedSecondMemo.taxCents, invoiceTaxCents);

        // Continue the same multi-document source invoice through actual Books
        // cash settlement and bad-debt posting. The first receipt is allocated
        // in two stages (partial, then fully consumed); a provision funds two
        // write-offs (partial, then the final remaining balance).
        const sourceAfterCredits = receivables.listInvoices(1, { invoiceNumber })[0];
        assert.equal(sourceAfterCredits.balanceCents, adjustmentTotalCents);
        const cashReceipt = receivables.recordReceipt({
          customerId: customer.customer.id, receiptDate: dateAfter(4),
          method: 'EFT', reference: 'AR-RECON-' + tenant.suffix + '-RECEIPT-001',
          totalCents: 1000, actor: { type: 'human', id: 'cash.operator' },
        });
        const receiptDispatch = await receivables.dispatchReceivablesOutbox({
          erpBooksBaseUrl: base, moduleGuid: tenant.moduleGuid, ledgerId: 1,
          authHeaders: { Cookie: cookie },
          fetchImpl: async (url, options) => fetch(url, { ...options, headers: { ...options.headers, Cookie: cookie } }),
        });
        assert.equal(receiptDispatch.posted, 1);
        assert.equal(db.prepare('SELECT posting_status FROM ar_receipts WHERE id = ?').get(cashReceipt.receipt.id).posting_status, 'POSTED');

        const firstApplication = receivables.applyReceipt({
          receiptId: cashReceipt.receipt.id, applicationDate: dateAfter(4),
          allocations: [{ invoiceId: invoice.invoice.id, appliedCents: 400 }],
          actor: { type: 'human', id: 'cash.operator' },
        });
        assert.equal(firstApplication.applications.length, 1);
        assert.equal(firstApplication.applications[0].appliedCents, 400);
        const partialApplicationDispatch = await receivables.dispatchReceivablesOutbox({
          erpBooksBaseUrl: base, moduleGuid: tenant.moduleGuid, ledgerId: 1,
          authHeaders: { Cookie: cookie },
          fetchImpl: async (url, options) => fetch(url, { ...options, headers: { ...options.headers, Cookie: cookie } }),
        });
        assert.equal(partialApplicationDispatch.posted, 1);
        assert.equal(receivables.listInvoices(1, { invoiceNumber })[0].balanceCents, adjustmentTotalCents - 400);

        const finalApplication = receivables.applyReceipt({
          receiptId: cashReceipt.receipt.id, applicationDate: dateAfter(5),
          allocations: [{ invoiceId: invoice.invoice.id, appliedCents: 600 }],
          actor: { type: 'human', id: 'cash.operator' },
        });
        assert.equal(finalApplication.applications.length, 1);
        const fullReceiptApplicationDispatch = await receivables.dispatchReceivablesOutbox({
          erpBooksBaseUrl: base, moduleGuid: tenant.moduleGuid, ledgerId: 1,
          authHeaders: { Cookie: cookie },
          fetchImpl: async (url, options) => fetch(url, { ...options, headers: { ...options.headers, Cookie: cookie } }),
        });
        assert.equal(fullReceiptApplicationDispatch.posted, 1);
        const receiptAfterApplications = db.prepare(
          'SELECT unapplied_cents AS unappliedCents, status FROM ar_receipts WHERE id = ?'
        ).get(cashReceipt.receipt.id);
        assert.equal(receiptAfterApplications.unappliedCents, 0);
        assert.equal(receiptAfterApplications.status, 'APPLIED');

        const remainingAfterCash = adjustmentTotalCents - 1000;
        const provisionPeriod = issueDate.slice(0, 7);
        const provision = receivables.createBadDebtProvision({
          ledgerId: 1, period: provisionPeriod, riskClass: 'STANDARD',
          customerId: customer.customer.id, reserveCents: remainingAfterCash,
        });
        assert.equal(provision.reserve_cents, remainingAfterCash);
        const provisionDispatch = await receivables.dispatchReceivablesOutbox({
          erpBooksBaseUrl: base, moduleGuid: tenant.moduleGuid, ledgerId: 1,
          authHeaders: { Cookie: cookie },
          fetchImpl: async (url, options) => fetch(url, { ...options, headers: { ...options.headers, Cookie: cookie } }),
        });
        assert.equal(provisionDispatch.posted, 1);

        const partialWriteOffAmount = 500;
        const partialWriteOff = receivables.createWriteOff({
          ledgerId: 1, invoiceId: invoice.invoice.id, amountCents: partialWriteOffAmount,
          reason: 'Partial bad-debt charge-off', actor: 'ar.preparer',
        });
        receivables.approveWriteOff(1, partialWriteOff.id, 'ar.approver');
        const partialWriteOffDispatch = await receivables.dispatchReceivablesOutbox({
          erpBooksBaseUrl: base, moduleGuid: tenant.moduleGuid, ledgerId: 1,
          authHeaders: { Cookie: cookie },
          fetchImpl: async (url, options) => fetch(url, { ...options, headers: { ...options.headers, Cookie: cookie } }),
        });
        assert.equal(partialWriteOffDispatch.posted, 1);
        assert.equal(receivables.listInvoices(1, { invoiceNumber })[0].balanceCents,
          remainingAfterCash - partialWriteOffAmount);

        const finalWriteOffAmount = remainingAfterCash - partialWriteOffAmount;
        const finalWriteOff = receivables.createWriteOff({
          ledgerId: 1, invoiceId: invoice.invoice.id, amountCents: finalWriteOffAmount,
          reason: 'Write off remaining source-invoice balance', actor: 'ar.preparer',
        });
        receivables.approveWriteOff(1, finalWriteOff.id, 'ar.approver');
        const finalWriteOffDispatch = await receivables.dispatchReceivablesOutbox({
          erpBooksBaseUrl: base, moduleGuid: tenant.moduleGuid, ledgerId: 1,
          authHeaders: { Cookie: cookie },
          fetchImpl: async (url, options) => fetch(url, { ...options, headers: { ...options.headers, Cookie: cookie } }),
        });
        assert.equal(finalWriteOffDispatch.posted, 1);
        assert.equal(receivables.listInvoices(1, { invoiceNumber })[0].balanceCents, 0,
          'The final acknowledged write-off must settle the same source invoice');

        // A separate invoice demonstrates a full cash application (the receipt
        // and invoice settle together), not merely exhaustion of an unapplied
        // receipt against a still-open source invoice.
        const cashSettledInvoice = receivables.createInvoice({
          customerId: customer.customer.id,
          invoiceNumber: 'AR-RECON-' + tenant.suffix + '-CASH-FULL',
          issueDate: dateAfter(6),
          lines: [{ description: 'Fully cash-settled service', quantityMilli: 1000, unitPriceCents: 7777, taxCode: 'GST_FREE' }],
        });
        const cashSettledInvoiceDispatch = await receivables.dispatchReceivablesOutbox({
          erpBooksBaseUrl: base, moduleGuid: tenant.moduleGuid, ledgerId: 1,
          authHeaders: { Cookie: cookie },
          fetchImpl: async (url, options) => fetch(url, { ...options, headers: { ...options.headers, Cookie: cookie } }),
        });
        assert.equal(cashSettledInvoiceDispatch.posted, 1);
        const fullCashReceipt = receivables.recordReceipt({
          customerId: customer.customer.id, receiptDate: dateAfter(7),
          method: 'EFT', reference: 'AR-RECON-' + tenant.suffix + '-CASH-FULL',
          totalCents: 7777,
        });
        const fullCashReceiptDispatch = await receivables.dispatchReceivablesOutbox({
          erpBooksBaseUrl: base, moduleGuid: tenant.moduleGuid, ledgerId: 1,
          authHeaders: { Cookie: cookie },
          fetchImpl: async (url, options) => fetch(url, { ...options, headers: { ...options.headers, Cookie: cookie } }),
        });
        assert.equal(fullCashReceiptDispatch.posted, 1);
        const fullCashApplication = receivables.applyReceipt({
          receiptId: fullCashReceipt.receipt.id, applicationDate: dateAfter(7),
          allocations: [{ invoiceId: cashSettledInvoice.invoice.id, appliedCents: 7777 }],
        });
        assert.equal(fullCashApplication.applications[0].appliedCents, 7777);
        const fullCashApplicationDispatch = await receivables.dispatchReceivablesOutbox({
          erpBooksBaseUrl: base, moduleGuid: tenant.moduleGuid, ledgerId: 1,
          authHeaders: { Cookie: cookie },
          fetchImpl: async (url, options) => fetch(url, { ...options, headers: { ...options.headers, Cookie: cookie } }),
        });
        assert.equal(fullCashApplicationDispatch.posted, 1);
        assert.equal(receivables.listInvoices(1, { invoiceNumber: cashSettledInvoice.invoice.invoiceNumber })[0].balanceCents, 0);

        const cashReceiptRow = db.prepare('SELECT journal_entry_id AS journalEntryId FROM ar_receipts WHERE id = ?').get(cashReceipt.receipt.id);
        const firstApplicationRow = db.prepare('SELECT journal_entry_id AS journalEntryId FROM ar_receipt_applications WHERE id = ?').get(firstApplication.applications[0].applicationId);
        const finalApplicationRow = db.prepare('SELECT journal_entry_id AS journalEntryId FROM ar_receipt_applications WHERE id = ?').get(finalApplication.applications[0].applicationId);
        const partialWriteOffRow = db.prepare('SELECT journal_entry_id AS journalEntryId FROM ar_write_offs WHERE id = ?').get(partialWriteOff.id);
        const finalWriteOffRow = db.prepare('SELECT journal_entry_id AS journalEntryId FROM ar_write_offs WHERE id = ?').get(finalWriteOff.id);
        const provisionRow = db.prepare('SELECT journal_entry_id AS journalEntryId FROM ar_bad_debt_provisions WHERE id = ?').get(provision.id);
        const fullCashReceiptRow = db.prepare('SELECT journal_entry_id AS journalEntryId FROM ar_receipts WHERE id = ?').get(fullCashReceipt.receipt.id);
        const fullCashApplicationRow = db.prepare('SELECT journal_entry_id AS journalEntryId FROM ar_receipt_applications WHERE id = ?').get(fullCashApplication.applications[0].applicationId);
        for (const row of [cashReceiptRow, firstApplicationRow, finalApplicationRow, partialWriteOffRow, finalWriteOffRow, provisionRow, fullCashReceiptRow, fullCashApplicationRow]) {
          assert.ok(Number(row?.journalEntryId) > 0, 'Every cash/provision/write-off event must retain its Books journal reference');
        }

        // Penny-level regression: 5 cents at 10% produces 1 cent of original tax.
        // A 2-cent partial credit rounds to 0; the remaining 3-cent credit must
        // reverse the final cent. Independent per-credit rounding loses it.
        const pennyInvoice = receivables.createInvoice({
          customerId: customer.customer.id,
          invoiceNumber: 'AR-PENNY-' + tenant.suffix,
          issueDate,
          taxCents: 1,
          lines: [{ description: 'Five-cent taxable item', quantityMilli: 1000, unitPriceCents: 5, taxCode: 'GST' }],
        });
        const pennyInvoiceDispatch = await receivables.dispatchReceivablesOutbox({
          erpBooksBaseUrl: base, moduleGuid: tenant.moduleGuid, ledgerId: 1,
          authHeaders: { Cookie: cookie },
          fetchImpl: async (url, options) => fetch(url, { ...options, headers: { ...options.headers, Cookie: cookie } }),
        });
        assert.equal(pennyInvoiceDispatch.posted, 1);
        const pennySourceLine = db.prepare('SELECT id, tax_amount_cents AS taxAmountCents FROM ar_invoice_lines WHERE invoice_id = ?').get(pennyInvoice.invoice.id);
        assert.equal(pennySourceLine.taxAmountCents, 1);
        const firstPennyCredit = receivables.createCreditMemo({
          invoiceId: pennyInvoice.invoice.id, creditMemoNumber: 'AR-PENNY-' + tenant.suffix + '-CM-1',
          memoDate: dateAfter(4), reason: 'First partial penny credit',
          lines: [{ originalLineId: Number(pennySourceLine.id), amountCents: 2 }], actor: 'ar.preparer',
        });
        assert.equal(firstPennyCredit.creditMemo.taxCents, 0);
        receivables.approveCreditMemo(1, firstPennyCredit.creditMemo.id, 'ar.approver');
        const firstPennyDispatch = await receivables.dispatchReceivablesOutbox({
          erpBooksBaseUrl: base, moduleGuid: tenant.moduleGuid, ledgerId: 1,
          authHeaders: { Cookie: cookie },
          fetchImpl: async (url, options) => fetch(url, { ...options, headers: { ...options.headers, Cookie: cookie } }),
        });
        assert.equal(firstPennyDispatch.posted, 1);
        const secondPennyCredit = receivables.createCreditMemo({
          invoiceId: pennyInvoice.invoice.id, creditMemoNumber: 'AR-PENNY-' + tenant.suffix + '-CM-2',
          memoDate: dateAfter(5), reason: 'Final partial penny credit',
          lines: [{ originalLineId: Number(pennySourceLine.id), amountCents: 3 }], actor: 'ar.preparer',
        });
        assert.equal(secondPennyCredit.creditMemo.taxCents, 1);
        receivables.approveCreditMemo(1, secondPennyCredit.creditMemo.id, 'ar.approver');
        const secondPennyDispatch = await receivables.dispatchReceivablesOutbox({
          erpBooksBaseUrl: base, moduleGuid: tenant.moduleGuid, ledgerId: 1,
          authHeaders: { Cookie: cookie },
          fetchImpl: async (url, options) => fetch(url, { ...options, headers: { ...options.headers, Cookie: cookie } }),
        });
        assert.equal(secondPennyDispatch.posted, 1);
        assert.equal(firstPennyCredit.creditMemo.taxCents + secondPennyCredit.creditMemo.taxCents, 1);

        const journalsResponse = await fetch(base + '/api/v1/journal-entries', { headers: { Cookie: cookie } });
        const journals = await journalsResponse.json();
        assert.equal(journalsResponse.status, 200, JSON.stringify(journals));
        const assertJournalMovement = (journalEntryId, debitAccountId, creditAccountId, amountCents, label) => {
          const journal = journals.journalEntries.find((entry) => Number(entry.id) === Number(journalEntryId));
          assert.ok(journal, 'Books must retain the ' + label + ' journal');
          const debits = journal.lines.filter((line) => Number(line.accountId) === Number(debitAccountId))
            .reduce((sum, line) => sum + Number(line.debitCents || 0), 0);
          const credits = journal.lines.filter((line) => Number(line.accountId) === Number(creditAccountId))
            .reduce((sum, line) => sum + Number(line.creditCents || 0), 0);
          const totalDebits = journal.lines.reduce((sum, line) => sum + Number(line.debitCents || 0), 0);
          const totalCredits = journal.lines.reduce((sum, line) => sum + Number(line.creditCents || 0), 0);
          assert.equal(debits, amountCents, label + ' debit account movement');
          assert.equal(credits, amountCents, label + ' credit account movement');
          assert.equal(totalDebits, amountCents, label + ' total debits');
          assert.equal(totalCredits, amountCents, label + ' total credits');
        };
        assertJournalMovement(cashReceiptRow.journalEntryId, cashClearingAccount.id, unappliedCashAccount.id, 1000, 'AR cash receipt');
        assertJournalMovement(firstApplicationRow.journalEntryId, unappliedCashAccount.id, controlAccount.id, 400, 'partial cash application');
        assertJournalMovement(finalApplicationRow.journalEntryId, unappliedCashAccount.id, controlAccount.id, 600, 'final cash application');
        assertJournalMovement(provisionRow.journalEntryId, badDebtExpenseAccount.id, allowanceAccount.id, remainingAfterCash, 'bad-debt provision');
        assertJournalMovement(partialWriteOffRow.journalEntryId, allowanceAccount.id, controlAccount.id, partialWriteOffAmount, 'partial write-off');
        assertJournalMovement(finalWriteOffRow.journalEntryId, allowanceAccount.id, controlAccount.id, finalWriteOffAmount, 'final write-off');
        assertJournalMovement(fullCashReceiptRow.journalEntryId, cashClearingAccount.id, unappliedCashAccount.id, 7777, 'fully allocated cash receipt');
        assertJournalMovement(fullCashApplicationRow.journalEntryId, unappliedCashAccount.id, controlAccount.id, 7777, 'full invoice cash application');

        const invoiceJournal = journals.journalEntries.find((entry) => entry.id === acceptedJournalEntryId);
        assert.ok(invoiceJournal, 'Books must retain the invoice journal after outbox acknowledgement retry');
        assert.equal(invoiceJournal.lines.find((line) => line.accountId === controlAccount.id)?.debitCents, tenant.amountCents);
        assert.equal(invoiceJournal.lines.filter((line) => line.accountId === revenueAccount.id).reduce((sum, line) => sum + Number(line.creditCents || 0), 0), taxableSubtotalCents + gstFreeSubtotalCents);
        assert.equal(invoiceJournal.lines.find((line) => line.accountId === gstCollectedAccount.id)?.creditCents, invoiceTaxCents);

        const adjustmentJournalCases = [
          { adjustment: debitMemoOne.adjustment, subtotalCents: 2000, taxCents: 100, totalCents: 2100 },
          { adjustment: debitMemoTwo.adjustment, subtotalCents: 34, taxCents: 0, totalCents: 34 },
          { adjustment: lateFeeOne.adjustment, subtotalCents: 500, taxCents: 0, totalCents: 500 },
          { adjustment: lateFeeTwo.adjustment, subtotalCents: 500, taxCents: 0, totalCents: 500 },
        ];
        for (const item of adjustmentJournalCases) {
          const postedAdjustment = receivables.listInvoices(1, { invoiceNumber: item.adjustment.invoiceNumber })[0];
          const journal = journals.journalEntries.find((entry) => entry.id === postedAdjustment.journalEntryId);
          assert.ok(journal, 'Books must retain the journal for ' + item.adjustment.invoiceNumber);
          const debitTotal = journal.lines.reduce((sum, line) => sum + Number(line.debitCents || 0), 0);
          const creditTotal = journal.lines.reduce((sum, line) => sum + Number(line.creditCents || 0), 0);
          assert.equal(debitTotal, item.totalCents);
          assert.equal(creditTotal, item.totalCents);
          assert.equal(
            journal.lines.filter((line) => line.accountId === controlAccount.id)
              .reduce((sum, line) => sum + Number(line.debitCents || 0), 0),
            item.totalCents
          );
          assert.equal(
            journal.lines.filter((line) => line.accountId === revenueAccount.id)
              .reduce((sum, line) => sum + Number(line.creditCents || 0), 0),
            item.subtotalCents
          );
          if (item.taxCents > 0) {
            assert.equal(
              journal.lines.filter((line) => line.accountId === gstCollectedAccount.id)
                .reduce((sum, line) => sum + Number(line.creditCents || 0), 0),
              item.taxCents
            );
          }
        }

        const creditJournal = journals.journalEntries.find((entry) => entry.id === postedMemo.journalEntryId);
        assert.ok(creditJournal, 'Books must consume the Receivables credit-memo outbox event');
        const creditDebitTotal = creditJournal.lines.reduce((sum, line) => sum + Number(line.debitCents || 0), 0);
        const creditCreditTotal = creditJournal.lines.reduce((sum, line) => sum + Number(line.creditCents || 0), 0);
        assert.equal(creditDebitTotal, creditGrossCents);
        assert.equal(creditCreditTotal, creditGrossCents);
        assert.equal(creditJournal.lines.filter((line) => line.accountId === salesReturnsAccount.id).reduce((sum, line) => sum + Number(line.debitCents || 0), 0), creditSubtotalCents);
        assert.equal(creditJournal.lines.find((line) => line.accountId === gstCollectedAccount.id)?.debitCents, creditTaxCents);
        assert.equal(creditJournal.lines.find((line) => line.accountId === controlAccount.id)?.creditCents, creditGrossCents);

        const taxReportResponse = await fetch(
          base + '/api/v1/reports/tax-return?startDate=' + encodeURIComponent(issueDate) + '&endDate=' + encodeURIComponent(dateAfter(5)),
          { headers: { Cookie: cookie } }
        );
        const taxReportPayload = await taxReportResponse.json();
        assert.equal(taxReportResponse.status, 200, JSON.stringify(taxReportPayload));
        const gstBucket = taxReportPayload.report.byCode.find((bucket) => bucket.code === 'GST');
        const gstFreeBucket = taxReportPayload.report.byCode.find((bucket) => bucket.code === 'GST_FREE');
        assert.ok(gstBucket, 'BAS report must preserve the GST tax-code identity');
        assert.ok(gstFreeBucket, 'BAS report must preserve the GST-free tax-code identity');
        // The BAS report includes both the first partial credit and the
        // subsequent credit for every remaining source-line amount.
        assert.equal(
          gstBucket.netSalesCents,
          taxableSubtotalCents + 1000 - creditTaxableCents - remainingTaxableCents,
          'BAS must include the taxable debit-memo movement as well as the invoice and credits'
        );
        assert.equal(
          gstBucket.taxCollectedCents,
          invoiceTaxCents + 100 - creditTaxCents - remainingTaxCents,
          'BAS must include the debit-memo tax amount'
        );
        assert.equal(
          gstFreeBucket.netSalesCents,
          gstFreeSubtotalCents + 1000 + 34 - creditGstFreeCents - remainingGstFreeCents,
          'BAS must include both GST-free debit-memo lines'
        );
        assert.equal(gstFreeBucket.taxCollectedCents, 0);

        // Both approved credit memos reversed the original invoice in full.
        // The later cash applications and write-offs have also settled the
        // remaining source-linked debit-memo and late-fee balance.
        assert.equal(creditGrossCents + Number(secondMemo.creditMemo.totalCents), tenant.amountCents);
        tenant.expectedNetBalanceCents = 0;
        assert.equal(
          receivables.listInvoices(1, { invoiceNumber })[0].balanceCents,
          0,
          'Posted cash applications and write-offs must settle the source invoice after its full credits'
        );
        assert.equal(
          journals.journalEntries.filter((entry) => entry.id === acceptedJournalEntryId).length,
          1,
          'Lost-ack retry must not duplicate the Books journal'
        );
      } finally {
        receivables.close();
      }
    }
    for (const tenant of tenants) {
      const cookie = await login(base, tenant.owner);
      const response = await fetch(base + '/api/v1/reports/control-account-tie-out?asOf=' + encodeURIComponent(dateAfter(50)), { headers: { Cookie: cookie } });
      const report = await response.json();
      assert.equal(response.status, 200, JSON.stringify(report));
      const ar = report.items.find((item) => item.accountCode === tenant.controlCode);
      assert.ok(ar);
      assert.equal(ar.ownerModuleKey, 'entry.books.ar');
      assert.equal(ar.subledgerModuleKey, 'entry.books.ar');
      assert.equal(ar.subledgerModuleGuid, tenant.moduleGuid);
      assert.equal(ar.subledgerBalanceCents, tenant.expectedNetBalanceCents);
      assert.equal(ar.glBalanceCents, tenant.expectedNetBalanceCents);
      assert.equal(ar.varianceCents, 0);
      assert.equal(ar.status, 'IN_BALANCE');
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await app.closeAll();
    await catalog.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
