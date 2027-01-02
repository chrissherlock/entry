import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';
import { startHttpServer } from '../../helpers/http.js';

async function reqJson(base, method, urlPath, { cookie = '', body = null, headers: extraHeaders = {} } = {}) {
  const headers = { 'X-Requested-With': 'fetch', ...extraHeaders };
  if (cookie) headers.Cookie = cookie;
  if (body !== null) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers,
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

test('Layer 2 Integration: Entry.Treasury daily offset feed -> Entry.Loan interest audit and commitment-fee accrual -> Entry.Books outbox & control-reconciliation 1.1', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-layer2-'));
  let catalog = null;
  let app = null;
  let server = null;
  try {
    catalog = createCatalog(tmpDir, {
      initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
      disableTraceStore: true,
    });
    const sys = catalog.createSystem(
      {
        name: 'Wave 2 Capital & Liquidity',
        slug: 'wave2-int',
        environment: 'prod',
        enabledModules: ['leases', 'loans', 'treasury'],
        adminUser: {
          username: 'admin.w2',
          givenName: 'Admin',
          familyName: 'W2',
          password: 'AdminPassword123!',
          adminRole: 'admin',
        },
      },
      'sysadmin'
    );
    const ctx = catalog.getSystemContext(sys.slug);
    ctx.auth.createUser({
      username: 'ops.w2',
      givenName: 'Chris',
      familyName: 'W2',
      password: 'OpsPassword123!',
      role: 'owner',
      allSystemsAccess: true,
    });

    app = createApp(catalog, { erpDataDir: tmpDir });
    server = await startHttpServer(app);
    const base = server.baseUrl;

    const loginRes = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'ops.w2',
        password: 'OpsPassword123!',
        duty: 'operator',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    const loanLiabilityRes = await reqJson(base, 'POST', '/api/v1/accounts', {
      cookie,
      body: { code: '2205', name: 'Layer 2 Loan Liability', type: 'liability' },
    });
    assert.equal(loanLiabilityRes.status, 201);
    const loanInterestExpenseRes = await reqJson(base, 'POST', '/api/v1/accounts', {
      cookie,
      body: { code: '5215', name: 'Layer 2 Loan Interest Expense', type: 'expense' },
    });
    assert.equal(loanInterestExpenseRes.status, 201);
    const offsetBookAccountRes = await reqJson(base, 'POST', '/api/v1/accounts', {
      cookie,
      body: { code: '1105', name: 'Layer 2 Offset Account', type: 'asset' },
    });
    assert.equal(offsetBookAccountRes.status, 201);

    // 1. Entry.Treasury: create offset account, import bank evidence, and post bank fee from the statement-backed outbox event
    const acctRes = await reqJson(base, 'POST', '/treasury/api/v1/accounts', {
      cookie,
      body: {
        bookId: sys.slug,
        name: '100% Home Loan Offset',
        profileType: 'PERSONAL',
        accountType: 'OFFSET_MORTGAGE',
        glAccountId: offsetBookAccountRes.data.account.id,
        openingBalanceCents: 0,
        openingDate: '2026-11-01',
      },
    });
    assert.equal(acctRes.status, 201);
    assert.equal(acctRes.data.account.bookId, sys.slug);
    const offsetAcctId = acctRes.data.account.id;

    const statementHeaders = 'external_ref,posted_date,value_date,amount_cents,currency,txn_type,counterparty_name,description';
    const openingImport = await reqJson(base, 'POST', '/treasury/api/v1/statements/import-csv', {
      cookie,
      body: {
        accountId: offsetAcctId,
        fileName: 'offset-opening.csv',
        csvText: [
          statementHeaders,
          'BANK-OPENING-001,2026-11-01,2026-11-01,10000000,AUD,TRANSFER_IN,"Example Bank","Opening bank balance"',
        ].join('\n'),
      },
    });
    assert.equal(openingImport.status, 201);
    const openingLineId = openingImport.data.import.statementLineIds[0];
    const forgedLedgerSelection = await reqJson(base, 'POST', '/treasury/api/v1/statements/lines/' + openingLineId + '/create-transaction', {
      cookie,
      body: { ledgerId: 999999 },
    });
    assert.equal(forgedLedgerSelection.status, 403);
    assert.equal(forgedLedgerSelection.data.code, 'TREASURY_LEDGER_CONTEXT_FORBIDDEN');
    const openingTransaction = await reqJson(base, 'POST', '/treasury/api/v1/statements/lines/' + openingLineId + '/create-transaction', { cookie, body: {} });
    assert.equal(openingTransaction.status, 201);

    const feeImport = await reqJson(base, 'POST', '/treasury/api/v1/statements/import-csv', {
      cookie,
      body: {
        accountId: offsetAcctId,
        fileName: 'bank-fee.csv',
        csvText: [
          statementHeaders,
          'BANK-FEE-001,2026-11-15,2026-11-15,-1500,AUD,FEE,"Example Bank","Monthly package fee"',
        ].join('\n'),
      },
    });
    assert.equal(feeImport.status, 201);
    const feeLineId = feeImport.data.import.statementLineIds[0];
    const feeTransaction = await reqJson(base, 'POST', '/treasury/api/v1/statements/lines/' + feeLineId + '/create-transaction', { cookie, body: {}, headers: { 'X-Entity-Id': sys.erpGuid } });
    assert.equal(feeTransaction.status, 201);
    assert.ok(feeTransaction.data.transaction.outboxEvent?.outboxEventId > 0);
    const treasuryDb = app.erpApps.treasuryApp.getTreasuryContextForSlug(sys.slug).treasuryDb;
    const feeOutboxContext = treasuryDb.prepare(
      'SELECT entity_id AS entityId, ledger_id AS ledgerId FROM treasury_events_outbox WHERE id = ?'
    ).get(feeTransaction.data.transaction.outboxEvent.outboxEventId);
    assert.equal(feeOutboxContext.entityId, sys.erpGuid);
    assert.equal(feeOutboxContext.ledgerId, 1);

    // Dispatch Entry.Treasury outbox -> live Entry.Books POST /api/v1/ledger-events!
    const trDispatch = await reqJson(base, 'POST', '/treasury/api/v1/outbox/dispatch', {
      cookie,
      body: { erpBooksBaseUrl: base },
    });
    assert.equal(trDispatch.status, 200);
    assert.equal(trDispatch.data.postedCount, 1);
    assert.ok(trDispatch.data.results[0].journalEntryId > 0);

    // 2. Entry.Loan consumes Entry.Treasury's live daily cleared offset balance feed over HTTP for interest audit.
    const facilityRes = await reqJson(base, 'POST', '/loans/api/v1/facilities', {
      cookie,
      body: {
        name: 'Layer 2 Offset Home Loan',
        loanAccountId: loanLiabilityRes.data.account.id,
        interestExpenseAccountId: loanInterestExpenseRes.data.account.id,
        dayCountBasis: '365',
        cutoffMode: 'same_day',
        offsetCapMode: 'cap_at_loan',
        initialRatePct: 6.0,
        initialRateEffectiveDate: '2026-11-01',
        initialOffsetAccountId: offsetBookAccountRes.data.account.id,
      },
    });
    assert.equal(facilityRes.status, 201);
    const auditRes = await reqJson(base, 'POST', '/loans/api/v1/audits/interest-cycle', {
      cookie,
      body: {
        facilityId: facilityRes.data.facility.id,
        treasuryAccountId: offsetAcctId,
        openingPrincipalCents: 50000000, // $500,000 loan
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        annualRateBps: 600,
        bankChargedCents: 205000, // bank overcharged vs ~$1,972.64 calculated
        toleranceCents: 2,
      },
    });
    assert.equal(auditRes.status, 201, JSON.stringify(auditRes.data));
    assert.equal(auditRes.data.audit.auditStatus, 'UNEXPLAINED_OVERCHARGE');
    assert.ok(auditRes.data.audit.varianceCents > 7000);

    // Create a source-backed undrawn commitment-fee accrual; its producer owns the full v1 payload.
    const feeFacilityRes = await reqJson(base, 'POST', '/loans/api/v1/master-facilities', {
      cookie,
      body: {
        facilityCode: 'L2-COMMFEE-001',
        name: 'Layer 2 commitment-fee facility',
        facilityType: 'REVOLVING',
        currency: 'AUD',
        totalCommitmentCents: 50000000,
        expiryDate: '2027-11-30',
        undrawnCommitmentFeeBps: 100,
        dayCountBasis: 'ACT_365',
      },
    });
    assert.equal(feeFacilityRes.status, 201);
    const feeFacilityId = feeFacilityRes.data.facility.id;
    const feeAccrualRes = await reqJson(base, 'POST', `/loans/api/v1/master-facilities/${feeFacilityId}/commitment-fee`, {
      cookie,
      body: { fromDate: '2026-11-01', toDate: '2026-11-30', emitOutbox: true },
    });
    assert.equal(feeAccrualRes.status, 201);
    assert.ok(feeAccrualRes.data.outboxEvent?.outboxEventId > 0);

    // Dispatch the producer-generated LOAN_INTEREST_ACCRUED event to live Entry.Books.
    const lnDispatch = await reqJson(base, 'POST', '/loans/api/v1/outbox/dispatch', {
      cookie,
      body: { erpBooksBaseUrl: base },
    });
    assert.equal(lnDispatch.status, 200);
    assert.equal(lnDispatch.data.postedCount, 1);
    assert.ok(lnDispatch.data.results[0].journalEntryId > 0);

    // The two later Loan lifecycle producers have exact v1 schemas but no built-in
    // Books journal mapping or seeded Loan Posting Rule. Prove the default receiver
    // outcome through the real producer -> durable outbox -> dispatcher -> Books API path.
    const lifecycleFacilityRes = await reqJson(base, 'POST', '/loans/api/v1/master-facilities', {
      cookie,
      body: {
        facilityCode: 'L2-LIFECYCLE-001',
        name: 'Layer 2 lifecycle contract facility',
        facilityType: 'TERM',
        currency: 'AUD',
        totalCommitmentCents: 500000000,
        expiryDate: '2030-06-30',
      },
    });
    assert.equal(lifecycleFacilityRes.status, 201);
    const lifecycleFacilityId = lifecycleFacilityRes.data.facility.id;
    const lifecycleTrancheRes = await reqJson(base, 'POST', '/loans/api/v1/master-facilities/' + lifecycleFacilityId + '/tranches', {
      cookie,
      body: {
        trancheCode: 'L2-LIFECYCLE-T1',
        drawdownDate: '2026-07-01',
        principalCents: 360000000,
        annualRateBps: 600,
        termMonths: 36,
        repaymentType: 'AMORTIZING',
      },
    });
    assert.equal(lifecycleTrancheRes.status, 201);
    const lifecycleTrancheId = lifecycleTrancheRes.data.tranche.id;

    // Use a separate facility for modification so the two target events have
    // distinct aggregate identities and can be independently selected by the
    // shared outbox's per-aggregate ordering rule.
    const modificationFacilityRes = await reqJson(base, 'POST', '/loans/api/v1/master-facilities', {
      cookie,
      body: {
        facilityCode: 'L2-MODIFICATION-001',
        name: 'Layer 2 modification contract facility',
        facilityType: 'TERM',
        currency: 'AUD',
        totalCommitmentCents: 500000000,
        expiryDate: '2030-06-30',
      },
    });
    assert.equal(modificationFacilityRes.status, 201);
    const modificationFacilityId = modificationFacilityRes.data.facility.id;
    const modificationTrancheRes = await reqJson(base, 'POST', '/loans/api/v1/master-facilities/' + modificationFacilityId + '/tranches', {
      cookie,
      body: {
        trancheCode: 'L2-MODIFICATION-T1',
        drawdownDate: '2026-07-01',
        principalCents: 360000000,
        annualRateBps: 600,
        termMonths: 36,
        repaymentType: 'AMORTIZING',
      },
    });
    assert.equal(modificationTrancheRes.status, 201);
    const modificationTrancheId = modificationTrancheRes.data.tranche.id;

    // Drawing the tranche also emits LOAN_OPENING_RECORDED; drain that supported
    // event separately so the following dispatch result isolates the two target events.
    const openingDispatch = await reqJson(base, 'POST', '/loans/api/v1/outbox/dispatch', {
      cookie,
      body: { erpBooksBaseUrl: base },
    });
    assert.equal(openingDispatch.status, 200);
    assert.equal(openingDispatch.data.processed, 2);
    assert.equal(openingDispatch.data.postedCount, 2);
    assert.ok(openingDispatch.data.results.every((result) => result.eventType === 'LOAN_OPENING_RECORDED' && result.status === 'posted'));

    const reclassificationRes = await reqJson(base, 'POST', '/loans/api/v1/reclassifications/run', {
      cookie,
      headers: { 'Idempotency-Key': 'layer2-reclass-2026-11-30' },
      body: { asOfDate: '2026-11-30', entityId: 'default', ledgerId: 1, emitOutbox: true },
    });
    assert.equal(reclassificationRes.status, 201);
    assert.ok(reclassificationRes.data.outboxEvent?.outboxEventId > 0);
    assert.equal(reclassificationRes.data.outboxEvent.eventType, 'LOAN_LIABILITY_RECLASSIFIED');

    const modificationRes = await reqJson(base, 'POST', '/loans/api/v1/tranches/' + modificationTrancheId + '/modifications', {
      cookie,
      headers: { 'Idempotency-Key': 'layer2-mod-2026-12-01' },
      body: {
        approvedBy: 'layer2-checker',
        modificationType: 'REFINANCING_MODIFICATION',
        effectiveDate: '2026-12-01',
        revisedAnnualRateBps: 625,
        revisedTermMonths: 36,
        reason: 'Layer 2 receiver contract verification',
        emitOutbox: true,
      },
    });
    assert.equal(modificationRes.status, 201, JSON.stringify(modificationRes.data));
    assert.ok(modificationRes.data.outboxEvent?.outboxEventId > 0);
    assert.equal(modificationRes.data.outboxEvent.eventType, 'LOAN_MODIFIED_OR_EXTINGUISHED');

    const unmappedLoanDispatch = await reqJson(base, 'POST', '/loans/api/v1/outbox/dispatch', {
      cookie,
      body: { erpBooksBaseUrl: base },
    });
    assert.equal(unmappedLoanDispatch.status, 200);
    assert.equal(unmappedLoanDispatch.data.processed, 2);
    assert.equal(unmappedLoanDispatch.data.postedCount, 0);
    assert.equal(unmappedLoanDispatch.data.deadLettered, 2);
    const rejectedByType = new Map(unmappedLoanDispatch.data.results.map((result) => [result.eventType, result]));
    for (const eventType of ['LOAN_LIABILITY_RECLASSIFIED', 'LOAN_MODIFIED_OR_EXTINGUISHED']) {
      const result = rejectedByType.get(eventType);
      assert.ok(result, 'Books dispatch result exists for ' + eventType);
      assert.equal(result.status, 'dead_letter');
      assert.equal(result.httpStatus, 422);
      assert.equal(result.code, 'CONTROL_ACCOUNT_ROLE_UNASSIGNED');
      assert.equal(result.journalEntryId, undefined, 'unassigned Loan role must not claim a Books journal');
    }


    // 3. All 3 Wave 2 subledgers respond with standardized control-reconciliation 1.1 payloads
    const [trRecon, lnRecon, lsRecon] = await Promise.all([
      reqJson(base, 'GET', '/treasury/api/v1/reconciliation/control-balances?asOf=2026-11-30', { cookie }),
      reqJson(base, 'GET', '/loans/api/v1/reconciliation/control-balances?asOf=2026-11-30', { cookie }),
      reqJson(base, 'GET', '/leasing/api/v1/reconciliation/control-balances?asOf=2026-11-30', { cookie }),
    ]);
    assert.equal(trRecon.status, 200);
    assert.equal(trRecon.data.moduleKey, 'entry.treasury');
    assert.equal(lnRecon.status, 200);
    assert.equal(lnRecon.data.moduleKey, 'entry.loan');
    assert.equal(lsRecon.status, 200);
    assert.equal(lsRecon.data.moduleKey, 'entry.lease');
  } finally {
    try {
      await server?.close();
    } finally {
      try {
        await app?.erpApps?.treasuryApp?.closeAll?.();
      } finally {
        try {
          app?.erpApps?.closeIdentityDb?.();
        } finally {
          try {
            await catalog?.closeAll();
          } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          }
        }
      }
    }
  }
});
