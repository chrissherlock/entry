import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestCatalog as createCatalog } from '../../helpers/catalog-identity.js';
import { createApp } from '../../../src/app.js';
import { createPayroll } from '../../../apps/payroll/payroll-service.js';
import { createLoanAudit } from '../../../apps/loans/loan-audit-service.js';
import { createInventory } from '../../../apps/stock/inventory-service.js';
import { openStockDatabase } from '../../../apps/stock/db.js';

test('Entry.ERP Satellite Apps (Entry.Loan, Entry.Stock, Entry.Pay): isolated SQLite DBs, lossless migration, and Entry financial authority', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-erp-satellites-'));
  const catalog = createCatalog(tmpDir, {
    initialAdmin: { username: 'sysadmin', password: 'CatalogPassword123!' },
  });

  const sys = catalog.createSystem(
    {
      name: 'ERP Satellite Books',
      slug: 'satellites-prod',
      environment: 'prod',
      adminUser: {
        username: 'admin.erp',
        givenName: 'ERP',
        familyName: 'Admin',
        password: 'AdminPassword123!',
        adminRole: 'admin',
      },
    },
    'sysadmin'
  );

  const ctx = catalog.getSystemContext(sys.slug);
  ctx.auth.createUser({
    username: 'ops.user',
    givenName: 'ERP',
    familyName: 'Operator',
    password: 'OperatorPassword123!',
    role: 'owner',
    allSystemsAccess: true,
  });
  const ownerUser = ctx.auth.listUsers().find((u) => u.username === 'ops.user');

  const ledger = ctx.ledger.resolveLedger();
  const accounts = ctx.ledger.listAccounts(ledger.id);
  const cashAcc = accounts.find((a) => a.type === 'asset');
  const expAcc = accounts.find((a) => a.type === 'expense');
  const liabAcc = accounts.find((a) => a.type === 'liability') ||
    ctx.ledger.createAccount({ code: '2900', name: 'Test Loan Liability', type: 'liability' }, ledger.id);
  const invAssetAcc = ctx.ledger.createAccount({ code: '1250', name: 'Merchandise Inventory', type: 'asset' }, ledger.id);
  const taxPayableAcc = ctx.ledger.createAccount({ code: '2210', name: 'PAYG Tax Payable', type: 'liability' }, ledger.id);

  // 1. Seed legacy operational rows inside Entry's SQLite DB BEFORE first open of satellite apps
  const legacyLoanAuditService = createLoanAudit(ctx.db, ctx.ledger, {
    accounts: ctx.ledger.listAccounts(ledger.id),
    journalEntries: ctx.ledger.listJournalEntries(ledger.id),
  });
  const legacyFacility = legacyLoanAuditService.createFacility(ledger.id, {
    name: 'Legacy Home Loan',
    loanAccountId: liabAcc.id,
    interestExpenseAccountId: expAcc.id,
  });
  legacyLoanAuditService.addRatePeriod(ledger.id, legacyFacility.id, {
    effectiveDate: '2026-01-01',
    annualRatePct: 6.15,
    rateType: 'variable',
  });

  const legacyInventoryService = createInventory(ctx.db, ctx.ledger);
  const legacyItem = legacyInventoryService.createInventoryItem({
    sku: 'SKU-LEGACY-01',
    name: 'Legacy Widget',
    costingMethod: 'fifo',
    inventoryAccountId: invAssetAcc.id,
    cogsAccountId: expAcc.id,
  }, ledger.id, ownerUser);

  const legacyPayrollService = createPayroll(ctx.db, ctx.ledger);
  const legacyPayroll = legacyPayrollService.createPayrollRun({
    payPeriodStart: '2026-01-01',
    payPeriodEnd: '2026-01-14',
    payDate: '2026-01-15',
    description: 'Legacy Jan Fortnight',
    cashAccountId: cashAcc.id,
    wagesExpenseAccountId: expAcc.id,
    taxPayableAccountId: taxPayableAcc.id,
    lines: [{ employeeName: 'Alice Legacy', grossCents: 200000, employerTaxCents: 0, taxWithheldCents: 40000, superBenefitCents: 0 }],
  }, ledger.id, ownerUser);
  assert.ok(legacyPayroll.journalEntry.id > 0);

  const app = createApp(catalog, { erpDataDir: tmpDir });
  const server = app.listen(0);
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // Verify Entry.ERP registry lists all 5 active apps
    const regRes = await fetch(`${base}/api/v1/erp/apps`);
    assert.equal(regRes.status, 200);
    const regBody = await regRes.json();
    for (const key of ['entry', 'leases', 'loans', 'stock', 'payroll']) {
      const found = regBody.apps.find((a) => a.key === key);
      assert.ok(found, `Expected ${key} in Entry.ERP registry`);
      assert.equal(found.status, 'active');
    }

    // Authenticate as Operator
    const loginRes = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'ops.user',
        password: 'OperatorPassword123!',
        duty: 'operator',
        systemSlug: sys.slug,
      }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    // The former Books payroll endpoint is retired; payroll operations are owned by Entry.Pay.
    const legacyBooksPayroll = await fetch(`${base}/api/v1/payroll/runs`, { headers: { Cookie: cookie } });
    assert.equal(legacyBooksPayroll.status, 404);

    // The former Books Loan Audit endpoint is retired; Loan operations live in Entry.Loan.
    const legacyBooksLoanAudit = await fetch(`${base}/api/v1/loan-audit/facilities`, { headers: { Cookie: cookie } });
    assert.equal(legacyBooksLoanAudit.status, 404);

    // The former Books Inventory endpoint is retired; stock operations live in Entry.Stock.
    const legacyBooksInventory = await fetch(`${base}/api/v1/inventory/items`, { headers: { Cookie: cookie } });
    assert.equal(legacyBooksInventory.status, 404);

    // --- Entry.Loan (/loans) ---
    const loanHtml = await fetch(`${base}/loans/`);
    assert.equal(loanHtml.status, 200);
    assert.match(await loanHtml.text(), /Entry\.Loan/);

    const loanStatus = await (await fetch(`${base}/loans/api/v1/status`, { headers: { Cookie: cookie } })).json();
    assert.equal(loanStatus.isolatedDatabase, true);
    assert.equal(loanStatus.migration.migratedRows, 2); // 1 facility + 1 rate period
    assert.ok(fs.existsSync(path.join(tmpDir, 'apps', 'loans', `${sys.slug}.db`)));

    const loanList = await (await fetch(`${base}/loans/api/v1/facilities`, { headers: { Cookie: cookie } })).json();
    assert.equal(loanList.facilities.length, 1);
    assert.equal(loanList.facilities[0].name, 'Legacy Home Loan');

    const recomputeRes = await fetch(`${base}/loans/api/v1/facilities/${legacyFacility.id}/recompute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, 'Idempotency-Key': 'satellite-stock-purchase-001' },
      body: JSON.stringify({ startDate: '2026-01-01', endDate: '2026-01-05' }),
    });
    assert.equal(recomputeRes.status, 200);
    const recomputeBody = await recomputeRes.json();
    assert.equal(recomputeBody.rows.length, 5);

    // --- Entry.Stock (/stock) ---
    const stockHtml = await fetch(`${base}/stock/`);
    assert.equal(stockHtml.status, 200);
    assert.match(await stockHtml.text(), /Entry\.Stock/);

    const stockStatus = await (await fetch(`${base}/stock/api/v1/status`, { headers: { Cookie: cookie } })).json();
    assert.equal(stockStatus.isolatedDatabase, true);
    assert.equal(stockStatus.migration.migratedRows, 1); // 1 inventory item
    assert.ok(fs.existsSync(path.join(tmpDir, 'apps', 'stock', `${sys.slug}.db`)));

    const purchaseRes = await fetch(`${base}/stock/api/v1/items/${legacyItem.id}/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, 'Idempotency-Key': 'satellite-stock-purchase-001' },
      body: JSON.stringify({
        movementDate: '2026-01-20',
        quantity: 10,
        unitCost: '25.00',
        offsetAccountId: cashAcc.id,
        notes: 'Stocked via Entry.Stock',
      }),
    });
    assert.ok([201, 202].includes(purchaseRes.status));
    const purchaseBody = await purchaseRes.json();
    assert.equal(purchaseBody.item.quantityOnHand, 10);
    if (purchaseRes.status === 201) {
      assert.equal(purchaseBody.posting.status, 'posted');
      assert.ok(purchaseBody.posting.journalEntryId > 0);
    } else {
      assert.ok(['pending', 'failed', 'dead_letter'].includes(purchaseBody.posting.status));
      assert.ok(purchaseBody.posting.outboxEventId > 0);
    }
    // Entry's legacy inventory_items row was NOT mutated (operational state lives in stock.db)
    const legacyQtyInEntry = ctx.db
      .prepare('SELECT quantity_on_hand AS qty FROM inventory_items WHERE id = ?')
      .get(legacyItem.id).qty;
    assert.equal(legacyQtyInEntry, 0);
    // Entry's authoritative ledger DID record the balanced financial journal entry
    assert.equal(purchaseRes.status, 201, 'the isolated Books API should acknowledge the immediate Stock outbox delivery in this integration test');
    const postedInvJe = ctx.db
      .prepare('SELECT id FROM journal_entries WHERE id = ?')
      .get(purchaseBody.posting.journalEntryId);
    assert.ok(postedInvJe);

    // The real Stock HTTP -> shared outbox -> Books HTTP path must preserve the
    // initiating human operator in Books, independently of the dispatcher audit.
    const stockLedgerEvent = ctx.db.prepare(`
      SELECT initiating_actor_id, initiating_actor_type, initiating_actor_label,
             dispatcher_actor_id, provenance_verified, source_action_ref, source_record_ref
      FROM ledger_events_inbox
      WHERE id = ?
    `).get(Number(purchaseBody.posting.ledgerEventId));
    assert.ok(stockLedgerEvent, 'Books must persist the Stock ledger-event inbox record');
    assert.equal(String(stockLedgerEvent.initiating_actor_id), String(ownerUser.id));
    assert.equal(stockLedgerEvent.initiating_actor_type, 'human');
    assert.equal(stockLedgerEvent.initiating_actor_label, 'ERP Operator');
    assert.ok(stockLedgerEvent.dispatcher_actor_id, 'Books must separately persist the authenticated dispatcher actor');
    assert.equal(Number(stockLedgerEvent.provenance_verified), 1);
    assert.equal(stockLedgerEvent.source_action_ref, 'stock.inventory.purchase');
    assert.match(stockLedgerEvent.source_record_ref, /^inventory_movements:\d+$/);

    // Dead-letter replay must reuse the original Books event identity and must not duplicate the journal.
    const journalCountBeforeReplay = ctx.db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count;
    const stockDb = openStockDatabase(path.join(tmpDir, 'apps', 'stock', `${sys.slug}.db`));
    try {
      const stockValuation = stockDb.prepare(`
        SELECT quantity_on_hand AS quantityOnHand, total_value_cents AS totalValueCents
        FROM inventory_items WHERE id = ? AND ledger_id = ?
      `).get(legacyItem.id, ledger.id);
      assert.equal(Number(stockValuation.quantityOnHand), purchaseBody.item.quantityOnHand);
      assert.equal(Number(stockValuation.totalValueCents), purchaseBody.item.totalValueCents);
      const booksInventoryBalance = ctx.ledger.listAccounts(ledger.id)
        .find((account) => Number(account.id) === Number(invAssetAcc.id)).balanceCents;
      assert.equal(booksInventoryBalance, Number(stockValuation.totalValueCents), 'Stock valuation must reconcile to the authoritative Books inventory control account');

      stockDb.prepare("UPDATE stock_inventory_outbox SET status = 'dead_letter', last_error = 'Simulated permanent rejection after Books commit' WHERE id = ?")
        .run(purchaseBody.posting.outboxEventId);
    } finally {
      stockDb.close();
    }
    const replayRes = await fetch(`${base}/stock/api/v1/inventory-outbox/${purchaseBody.posting.outboxEventId}/replay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ reason: 'Reconcile the simulated dead-letter after confirming the original Books commit.' }),
    });
    assert.equal(replayRes.status, 200);
    const replayBody = await replayRes.json();
    assert.equal(replayBody.status, 'posted');
    assert.equal(replayBody.journalEntryId, purchaseBody.posting.journalEntryId);
    assert.equal(replayBody.ledgerEventId, purchaseBody.posting.ledgerEventId);
    assert.equal(replayBody.replayCount, 1);
    assert.equal(replayBody.delivery.posted, 1);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count, journalCountBeforeReplay);

    const replayHistoryRes = await fetch(`${base}/stock/api/v1/inventory-outbox/${purchaseBody.posting.outboxEventId}/replays`, {
      headers: { Cookie: cookie },
    });
    assert.equal(replayHistoryRes.status, 200);
    const replayHistory = await replayHistoryRes.json();
    assert.equal(replayHistory.replays.length, 1);
    assert.equal(replayHistory.replays[0].principalType, 'human');
    assert.equal(replayHistory.replays[0].actorUsername, 'ops.user');

    // --- Entry.Pay (/payroll) ---
    const payHtml = await fetch(`${base}/payroll/`);
    assert.equal(payHtml.status, 200);
    assert.match(await payHtml.text(), /Entry\.Pay/);

    const payStatus = await (await fetch(`${base}/payroll/api/v1/status`, { headers: { Cookie: cookie } })).json();
    assert.equal(payStatus.isolatedDatabase, true);
    assert.equal(payStatus.migration.migratedRows, 2); // 1 payroll run + 1 payroll line
    assert.ok(fs.existsSync(path.join(tmpDir, 'apps', 'payroll', `${sys.slug}.db`)));

    const runRes = await fetch(`${base}/payroll/api/v1/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, 'Idempotency-Key': 'legacy-payroll-run-001' },
      body: JSON.stringify({
        payPeriodStart: '2026-01-15',
        payPeriodEnd: '2026-01-28',
        payDate: '2026-01-29',
        description: 'Entry.Pay Second Fortnight',
        cashAccountId: cashAcc.id,
        wagesExpenseAccountId: expAcc.id,
        taxPayableAccountId: taxPayableAcc.id,
        lines: [{ employeeName: 'Bob Satellite', grossCents: 300000, employerTaxCents: 0, taxWithheldCents: 60000, superBenefitCents: 0 }],
      }),
    });
    assert.equal(runRes.status, 201);
    const runBody = await runRes.json();
    assert.ok(runBody.journalEntry.id > 0);
    // Entry's legacy payroll_runs still has only the 1 original run, while Entry.Pay has 2
    const legacyRunsInEntry = ctx.db.prepare('SELECT COUNT(*) AS c FROM payroll_runs').get().c;
    assert.equal(legacyRunsInEntry, 1);
    const runsFromApp = await (await fetch(`${base}/payroll/api/v1/runs`, { headers: { Cookie: cookie } })).json();
    assert.equal(runsFromApp.runs.length, 2);
    const migratedLegacyRun = runsFromApp.runs.find((run) => run.id === legacyPayroll.run.id);
    assert.ok(migratedLegacyRun, 'the original Books Payroll run is present in Entry.Pay after migration');
    assert.equal(migratedLegacyRun.currency, 'AUD');
    assert.equal(migratedLegacyRun.currencyVerified, 1);
    assert.equal(migratedLegacyRun.currencyStatus, 'VERIFIED', 'migration preserves currency only when the source run carries its verified marker');
    // Entry's authoritative ledger DID record the balanced payroll journal entry
    const postedPayJe = ctx.db
      .prepare('SELECT id FROM journal_entries WHERE id = ?')
      .get(runBody.journalEntry.id);
    assert.ok(postedPayJe);
    const journalCountAfterPayroll = Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get().c);
    const runReplayRes = await fetch(`${base}/payroll/api/v1/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, 'Idempotency-Key': 'legacy-payroll-run-001' },
      body: JSON.stringify({
        payPeriodStart: '2026-01-15', payPeriodEnd: '2026-01-28', payDate: '2026-01-29',
        description: 'Entry.Pay Second Fortnight', cashAccountId: cashAcc.id, wagesExpenseAccountId: expAcc.id,
        taxPayableAccountId: taxPayableAcc.id,
        lines: [{ employeeName: 'Bob Satellite', grossCents: 300000, employerTaxCents: 0, taxWithheldCents: 60000, superBenefitCents: 0 }],
      }),
    });
    assert.equal(runReplayRes.status, 200);
    const runReplay = await runReplayRes.json();
    assert.equal(runReplay.run.id, runBody.run.id);
    assert.equal(runReplay.journalEntry.id, runBody.journalEntry.id);
    assert.equal(Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get().c), journalCountAfterPayroll, 'an exact Payroll retry must not create another Books journal');
  } finally {
    server.close();
    app.erpApps?.leaseApp?.closeAll?.();
    app.erpApps?.loanApp?.closeAll?.();
    app.erpApps?.stockApp?.closeAll?.();
    app.erpApps?.payrollApp?.closeAll?.();
    await catalog.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
