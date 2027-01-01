import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';
import { startHttpServer, reqJson } from '../../helpers/http.js';
import { seedModuleControlAccounts } from '../../../src/models/ledger/control-accounts.js';

test('#1178 mounted Leasing -> Books posting contract: route, outbox, signed delivery, fixed posting, reconciliation and reversal', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-lsg-books-1178-'));
  let catalog = null;
  let srv = null;
  try {
    catalog = createCatalog(tmpDir, {
      initialAdmin: { username: 'admin', password: 'AdminPassword123!' },
      disableTraceStore: true,
    });
    const sys = catalog.createSystem({
      name: 'Lease Books Contract',
      enabledModules: ['leases'],
      initialAdmin: { username: 'admin', password: 'AdminPassword123!' },
    });
    const app = createApp(catalog, { dataDir: tmpDir, disableRateLimit: true, disableAuthLockout: true });
    srv = await startHttpServer(app);

    const adminLogin = await reqJson(srv.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { username: 'admin', password: 'AdminPassword123!', systemSlug: sys.slug, duty: 'admin' },
    });
    assert.equal(adminLogin.status, 200);
    const adminHeaders = { Cookie: adminLogin.headers.get('set-cookie').split(';')[0] };

    const userRes = await reqJson(srv.baseUrl, 'POST', '/api/v1/users', {
      headers: adminHeaders,
      body: {
        username: 'owner_lease',
        displayName: 'Lease Owner',
        password: 'OwnerPassword123!',
        role: 'owner',
        allLedgersAccess: true,
      },
    });
    assert.equal(userRes.status, 201);
    const ownerLogin = await reqJson(srv.baseUrl, 'POST', '/api/v1/auth/login', {
      body: { username: 'owner_lease', password: 'OwnerPassword123!', systemSlug: sys.slug, duty: 'operator' },
    });
    assert.equal(ownerLogin.status, 200);
    const headers = { Cookie: ownerLogin.headers.get('set-cookie').split(';')[0] };

    const sysCtx = catalog.getSystemContext(sys.slug);
    const ledgerRow = sysCtx.db.prepare('SELECT id FROM ledgers ORDER BY id ASC LIMIT 1').get();
    const seeded = seedModuleControlAccounts(sysCtx.db, ledgerRow.id, 'entry.lease', { createMissing: true });
    assert.ok(seeded.created >= 3);

    const accountsRes = await reqJson(srv.baseUrl, 'GET', '/api/v1/accounts', { headers });
    assert.equal(accountsRes.status, 200);
    const accounts = accountsRes.data.accounts;
    const rouAccount = accounts.find((a) => a.code === '1650');
    const liabilityAccount = accounts.find((a) => a.code === '2450');
    const cashAccount = accounts.find((a) => a.code === '1000');
    const expenseAccount = accounts.find((a) => a.type === 'expense');
    assert.ok(rouAccount && liabilityAccount && cashAccount && expenseAccount);

    const createRes = await reqJson(srv.baseUrl, 'POST', '/leasing/api/v1/contracts', {
      headers,
      body: {
        title: 'Docklands Warehouse Lease',
        contractNumber: 'LSG-1178-01',
        counterpartyName: 'Goodman Group',
        role: 'LESSEE',
        leaseType: 'finance',
        primaryStartDate: '2026-07-01',
        maturityDate: '2029-06-30',
        periodicPaymentCents: 100000,
        annualRateBps: 600,
        debitAccountId: rouAccount.id,
        creditAccountId: liabilityAccount.id,
      },
    });
    assert.equal(createRes.status, 201, JSON.stringify(createRes.data));
    const contract = createRes.data.contract;

    const classifyRes = await reqJson(srv.baseUrl, 'POST', `/leasing/api/v1/contracts/${contract.id}/classify`, {
      headers,
      body: {
        accountingStandard: 'AASB16_IFRS16',
        termMonths: 36,
        monthlyPaymentCents: 100000,
        discountRateAnnual: 0.06,
        startDate: '2026-07-01',
      },
    });
    assert.equal(classifyRes.status, 201, JSON.stringify(classifyRes.data));
    const initialLiabilityCents = Number(classifyRes.data.initialLiabilityCents);
    assert.ok(initialLiabilityCents > 0);

    // Legacy lifecycle event posts through the mounted Leasing route and auto-dispatches to the mounted Books receiver.
    const commenceRes = await reqJson(srv.baseUrl, 'POST', `/leasing/api/v1/contracts/${contract.id}/events`, {
      headers,
      body: {
        eventType: 'lease.commenced',
        effectiveDate: '2026-06-30',
        amountCents: initialLiabilityCents,
        description: 'Initial recognition of right-of-use asset and lease liability',
      },
    });
    assert.equal(commenceRes.status, 201, JSON.stringify(commenceRes.data));
    assert.equal(commenceRes.data.dispatchError, null);
    assert.equal(commenceRes.data.dispatch.posted, 1);
    assert.ok(commenceRes.data.dispatch.results[0].journalEntryId > 0);
    const commencementOutboxId = commenceRes.data.outboxEventId;

    const tieBefore = await reqJson(
      srv.baseUrl,
      'GET',
      '/api/v1/reports/control-account-tie-out?asOf=2026-06-30',
      { headers }
    );
    assert.equal(tieBefore.status, 200);
    const rouItemBefore = tieBefore.data.items.find((i) => i.accountCode === '1650');
    const liabItemBefore = tieBefore.data.items.find((i) => i.accountCode === '2450');
    assert.equal(rouItemBefore.status, 'IN_BALANCE');
    assert.equal(liabItemBefore.status, 'IN_BALANCE');
    assert.equal(liabItemBefore.subledgerBalanceCents, initialLiabilityCents);

    // Enterprise termination persists a fixed-contract outbox event in the same Leasing action.
    const termRes = await reqJson(srv.baseUrl, 'POST', `/leasing/api/v1/contracts/${contract.id}/modifications`, {
      headers,
      body: {
        modificationType: 'EARLY_TERMINATION',
        effectiveDate: '2026-06-30',
        reason: 'Terminated before first payment',
      },
    });
    assert.equal(termRes.status, 201, JSON.stringify(termRes.data));
    assert.ok(Number(termRes.data.outboxEvent?.id) > 0);

    const reconPending = await reqJson(
      srv.baseUrl,
      'GET',
      '/leasing/api/v1/reconciliation/control-balances?asOf=2026-06-30',
      { headers }
    );
    assert.equal(reconPending.status, 200);
    const pendingLiability = reconPending.data.balances.find((b) => b.controlAccountRole === 'LEASE_LIABILITY');
    assert.equal(pendingLiability.pendingOutboxCount, 1);
    assert.equal(pendingLiability.pendingOutboxNetCents, -initialLiabilityCents);

    const tieTiming = await reqJson(
      srv.baseUrl,
      'GET',
      '/api/v1/reports/control-account-tie-out?asOf=2026-06-30',
      { headers }
    );
    assert.equal(tieTiming.status, 200);
    const rouItemTiming = tieTiming.data.items.find((i) => i.accountCode === '1650');
    const liabItemTiming = tieTiming.data.items.find((i) => i.accountCode === '2450');
    assert.equal(liabItemTiming.status, 'TIMING_DIFFERENCE');
    assert.equal(liabItemTiming.unexplainedVarianceCents, 0);
    assert.equal(rouItemTiming.status, 'TIMING_DIFFERENCE');
    assert.equal(rouItemTiming.unexplainedVarianceCents, 0);

    const dispatchRes = await reqJson(srv.baseUrl, 'POST', '/leasing/api/v1/outbox/dispatch', {
      headers,
      body: {},
    });
    assert.equal(dispatchRes.status, 200, JSON.stringify(dispatchRes.data));
    assert.equal(dispatchRes.data.posted, 1);
    const postedResult = dispatchRes.data.results.find((r) => r.status === 'posted');
    assert.ok(postedResult && postedResult.journalEntryId > 0);

    const tieAfter = await reqJson(
      srv.baseUrl,
      'GET',
      '/api/v1/reports/control-account-tie-out?asOf=2026-06-30',
      { headers }
    );
    assert.equal(tieAfter.status, 200);
    const rouItemAfter = tieAfter.data.items.find((i) => i.accountCode === '1650');
    const liabItemAfter = tieAfter.data.items.find((i) => i.accountCode === '2450');
    assert.equal(rouItemAfter.status, 'IN_BALANCE');
    assert.equal(liabItemAfter.status, 'IN_BALANCE');
    assert.equal(rouItemAfter.glBalanceCents, 0);
    assert.equal(rouItemAfter.subledgerBalanceCents, 0);
    assert.equal(liabItemAfter.glBalanceCents, 0);
    assert.equal(liabItemAfter.subledgerBalanceCents, 0);
    assert.equal(liabItemAfter.pendingOutboxCount, 0);

    // Linked reversal on the legacy lifecycle route still produces a compensating Books journal.
    const reverseRes = await reqJson(
      srv.baseUrl,
      'POST',
      `/leasing/api/v1/contracts/${contract.id}/events/${commencementOutboxId}/reverse`,
      { headers, body: { reason: 'Reverse inception posting for contract test' } }
    );
    assert.equal(reverseRes.status, 201, JSON.stringify(reverseRes.data));
    assert.ok(reverseRes.data.journalEntryId > 0);
    const doubleReverseRes = await reqJson(
      srv.baseUrl,
      'POST',
      `/leasing/api/v1/contracts/${contract.id}/events/${commencementOutboxId}/reverse`,
      { headers, body: { reason: 'Duplicate reverse attempt' } }
    );
    assert.equal(doubleReverseRes.status, 409);

    const tieOutOfBalance = await reqJson(
      srv.baseUrl,
      'GET',
      '/api/v1/reports/control-account-tie-out?asOf=2099-12-31',
      { headers }
    );
    assert.equal(tieOutOfBalance.status, 200);
    const rouItemReversed = tieOutOfBalance.data.items.find((i) => i.accountCode === '1650');
    const liabItemReversed = tieOutOfBalance.data.items.find((i) => i.accountCode === '2450');
    assert.equal(rouItemReversed.status, 'OUT_OF_BALANCE');
    assert.equal(liabItemReversed.status, 'OUT_OF_BALANCE');
    assert.equal(Math.abs(liabItemReversed.unexplainedVarianceCents), initialLiabilityCents);
    assert.equal(Math.abs(rouItemReversed.unexplainedVarianceCents), initialLiabilityCents);
  } finally {
    if (srv) await srv.close();
    if (catalog) await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
