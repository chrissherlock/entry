import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createDatabase } from '../../../src/models/ledger/db.js';
import { createLedger } from '../../../src/models/ledger/ledger.js';
import { ensureLedgerEventsSchema } from '../../../src/models/accounting/ledger-events.js';
import { createPostingRulesService } from '../../../src/models/accounting/posting-rules.js';
import { createLedgerEventsRouter } from '../../../src/controllers/ledger-events.js';
import { openReceivablesDatabase } from '../../../apps/receivables/db.js';
import { createReceivablesService } from '../../../apps/receivables/service.js';
import { openPayablesDatabase } from '../../../apps/payables/db.js';
import { createPayablesService } from '../../../apps/payables/service.js';
import { openAssetsDatabase } from '../../../apps/assets/db.js';
import { createAssetsService } from '../../../apps/assets/service.js';
import { openProjectsDatabase } from '../../../apps/projects/db.js';
import { createProjectsService } from '../../../apps/projects/service.js';
import { openInvestmentsDatabase } from '../../../apps/investments/db.js';
import { createInvestmentsService } from '../../../apps/investments/service.js';
import { openLoanDatabase } from '../../../apps/loans/db.js';
import { enqueueLoanOutboxEvent } from '../../../apps/loans/outbox-dispatcher.js';
import { openTreasuryDatabase } from '../../../apps/treasury/db.js';
import { createTreasuryService } from '../../../apps/treasury/service.js';
import { openStockDatabase } from '../../../apps/stock/db.js';
import { createConsumablesService } from '../../../apps/stock/consumables.js';
import { openLeasingDatabase } from '../../../apps/leasing/db.js';
import { createLeasingService } from '../../../apps/leasing/service.js';
import { createCorrectedOutboxEvent } from '../../../apps/leasing/outbox-dispatcher.js';
import { attachOutboxProvenance } from '../../../packages/shared-outbox/index.js';
import { applyConfigPackage } from '../../../src/models/catalog/change-packages.js';

function startBooksTestServer(booksDb, { currentRequestActor }) {
  const ledger = createLedger(booksDb);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = currentRequestActor();
    req.ctx = { db: booksDb, ledger };
    next();
  });
  app.use(
    '/api/v1',
    createLedgerEventsRouter({
      resolveDb: () => booksDb,
      ledger,
      audit: null,
      requireAuth: (_req, _res, next) => next(),
      requirePermission: () => (_req, _res, next) => next(),
      getLedgerId: () => 1,
      resolveAuthorizedLedgerId: (_user, lid) => Number(lid || 1),
    })
  );
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

test('AC-06.1 & AC-04.2: AR clerk receipt -> outbox -> different dispatcher -> Books bidirectional provenance trace', async () => {
  const booksDb = createDatabase(':memory:', { seedDefaultAdmin: true });
  ensureLedgerEventsSchema(booksDb);
  const ledger = createLedger(booksDb);
  const arClearingAcc = ledger.createAccount({
    ledgerId: 1,
    code: '1195',
    name: 'AR Cash Clearing',
    type: 'asset',
    isControlAccount: true,
    ownerModuleKey: 'entry.books.ar',
    controlRole: 'ar_cash_clearing',
  });
  const arUnappliedAcc = ledger.createAccount({
    ledgerId: 1,
    code: '2195',
    name: 'AR Unapplied Customer Cash',
    type: 'liability',
    isControlAccount: true,
    ownerModuleKey: 'entry.books.ar',
    controlRole: 'ar_unapplied_cash',
  });
  const rulesSvc = createPostingRulesService(booksDb, ledger);
  rulesSvc.upsertPostingRule({
    ledgerId: 1,
    moduleKey: 'entry.books.ar',
    eventType: 'ar_cash_received',
    description: 'AR cash receipt test rule',
    debitAccountId: Number(arClearingAcc.id),
    creditAccountId: Number(arUnappliedAcc.id),
  });
  const arDb = openReceivablesDatabase(':memory:');
  const arSvc = createReceivablesService(arDb);

  // Dispatcher B is an existing Books user completely distinct from the AR clerk ('ar-clerk-42') who recorded the receipt.
  const seededUser = booksDb.prepare('SELECT id, username FROM users ORDER BY id ASC LIMIT 1').get();
  let activeDispatcher = { id: Number(seededUser.id), username: seededUser.username, role: 'operator', permissions: ['ledger.view'] };
  const { server, baseUrl } = await startBooksTestServer(booksDb, {
    currentRequestActor: () => activeDispatcher,
  });

  try {
    const customer = arSvc.createCustomer({
      ledgerId: 1,
      customerCode: 'CUST-01',
      legalName: 'Acme Pty Ltd',
      paymentTermsDays: 30,
    });

    const arClerk = { id: 'ar-clerk-42', type: 'human', label: 'Alice AR Clerk', role: 'ar_clerk' };
    const { receipt } = arSvc.recordReceipt({
      ledgerId: 1,
      customerId: customer.id,
      receiptDate: '2026-12-20',
      method: 'EFT',
      reference: 'EFT-9001',
      totalCents: 25000,
      entityId: 'default',
      requestId: 'req-ar-receipt-1',
      actor: arClerk,
    });

    const outboxRow = arDb.prepare('SELECT * FROM ar_events_outbox ORDER BY id DESC LIMIT 1').get();
    assert.ok(outboxRow?.initiating_provenance_json, 'ar_events_outbox must atomically store initiating_provenance_json');
    const storedProv = JSON.parse(outboxRow.initiating_provenance_json);
    assert.equal(storedProv.initiatingActorId, 'ar-clerk-42');
    assert.equal(storedProv.initiatingActorType, 'human');
    assert.equal(storedProv.sourceActionRef, 'receivables.receipt.create');
    assert.equal(storedProv.sourceRecordRef, `ar_receipts:${receipt.id}`);
    assert.ok(storedProv.sourceAuditRef.startsWith('ar_operational_audit:'));

    // Write-once check: attempting to overwrite provenance must not change original actor
    attachOutboxProvenance(arDb, 'ar_events_outbox', outboxRow.id, { id: 'forged-user', type: 'human' }, {
      sourceActionRef: 'forged.action',
    });
    const afterOverwriteAttempt = JSON.parse(
      arDb.prepare('SELECT initiating_provenance_json FROM ar_events_outbox WHERE id = ?').get(outboxRow.id)
        .initiating_provenance_json
    );
    assert.equal(afterOverwriteAttempt.initiatingActorId, 'ar-clerk-42');

    // Dispatch under Dispatcher B
    const dispatchRes = await arSvc.dispatchReceivablesOutbox({
      erpBooksBaseUrl: baseUrl,
      ledgerId: 1,
      authHeaders: {},
    });
    assert.equal(dispatchRes.posted, 1, `Expected 1 posted event, got ${JSON.stringify(dispatchRes)}`);

    const updatedOutbox = arDb.prepare('SELECT * FROM ar_events_outbox WHERE id = ?').get(outboxRow.id);
    assert.ok(Number(updatedOutbox.journal_entry_id) > 0);
    assert.ok(Number(updatedOutbox.ledger_event_id) > 0);

    // Bidirectional lookup 1: Journal -> Source
    const byJournalRes = await fetch(
      `${baseUrl}/api/v1/ledger-events/provenance?journalEntryId=${updatedOutbox.journal_entry_id}`
    );
    assert.equal(byJournalRes.status, 200);
    const byJournal = await byJournalRes.json();
    assert.equal(byJournal.identities.initiatingPrincipal.id, 'ar-clerk-42');
    assert.equal(byJournal.identities.initiatingPrincipal.type, 'human');
    assert.equal(byJournal.identities.technicalProducer, 'entry.books.ar');
    assert.equal(byJournal.identities.dispatcherActorId, String(seededUser.id));
    assert.equal(byJournal.identities.postingAuthority, 'entry.books.trusted_ledger_event');
    assert.equal(byJournal.links.sourceRecordRef, `ar_receipts:${receipt.id}`);
    assert.equal(byJournal.links.sourceEventRef, `ar_events_outbox:${outboxRow.id}`);
    assert.equal(byJournal.journalEntry.id, Number(updatedOutbox.journal_entry_id));

    // Bidirectional lookup 2: Source Event Ref -> Journal
    const bySourceRes = await fetch(
      `${baseUrl}/api/v1/ledger-events/provenance?sourceEventRef=${encodeURIComponent(`ar_events_outbox:${outboxRow.id}`)}`
    );
    assert.equal(bySourceRes.status, 200);
    const bySource = await bySourceRes.json();
    assert.equal(bySource.links.booksJournalEntryId, Number(updatedOutbox.journal_entry_id));
    assert.equal(bySource.identities.initiatingPrincipal.id, 'ar-clerk-42');
  } finally {
    server.close();
  }
});

test('AC-06.2, AC-05.1 & AC-05.2: All satellite producers bind human, system, and correction provenance atomically', () => {
  const humanActor = { id: 'user-77', username: 'sam_ops', role: 'accountant' };

  // 1. Payables
  const apDb = openPayablesDatabase(':memory:');
  const apSvc = createPayablesService(apDb);
  const sup = apSvc.createSupplier({ bookId: 'default', legalName: 'Office Depot Pty Ltd', abn: '12345678901' });
  const po = apSvc.createPurchaseOrder({ bookId: 'default', supplierId: sup.id, poNumber: 'PO-1', subtotalCents: 10000 });
  const invRes = apSvc.captureAndMatchInvoice({
    bookId: 'default',
    supplierId: sup.id,
    purchaseOrderId: po.id,
    invoiceNumber: 'INV-AP-1',
    subtotalCents: 10000,
    taxCents: 0,
    taxTreatment: 'NONE',
    actor: humanActor,
  });
  const apProv = JSON.parse(
    apDb.prepare('SELECT initiating_provenance_json FROM payables_events_outbox WHERE id = ?')
      .get(invRes.outboxEvent.outboxEventId).initiating_provenance_json
  );
  assert.equal(apProv.initiatingActorId, 'user-77');
  assert.equal(apProv.initiatingActorType, 'human');

  // 2. Assets (human capitalization + system-initiated scheduled depreciation per AC-05.1)
  const faDb = openAssetsDatabase(':memory:');
  const faSvc = createAssetsService(faDb);
  const cap = faSvc.capitalizeAsset({
    bookId: 'default',
    assetCode: 'FA-100',
    name: 'Server Rack',
    costCents: 120000,
    usefulLifeMonths: 60,
    actor: humanActor,
  });
  const capProv = JSON.parse(
    faDb.prepare('SELECT initiating_provenance_json FROM asset_events_outbox WHERE id = ?')
      .get(cap.outboxEvent.outboxEventId).initiating_provenance_json
  );
  assert.equal(capProv.initiatingActorId, 'user-77');
  assert.equal(capProv.initiatingActorType, 'human');

  const dep = faSvc.runMonthlyDepreciation({
    assetId: cap.asset.id,
    periodDate: '2026-12-31',
    actor: null, // genuinely system-initiated scheduled job
  });
  const depProv = JSON.parse(
    faDb.prepare('SELECT initiating_provenance_json FROM asset_events_outbox WHERE id = ?')
      .get(dep.outboxEvent.outboxEventId).initiating_provenance_json
  );
  assert.equal(depProv.initiatingActorId, 'system:assets.depreciation');
  assert.equal(depProv.initiatingActorType, 'system');
  assert.match(depProv.reason, /depreciation/i);

  // 3. Projects
  const prjDb = openProjectsDatabase(':memory:');
  const prjSvc = createProjectsService(prjDb);
  const prj = prjSvc.createProject({ bookId: 'default', projectCode: 'PRJ-1', name: 'ERP Rollout', accountingTrack: 'INTERNAL_OPEX' });
  const wbs = prjSvc.createWbsElement({ projectId: prj.id, wbsCode: 'WBS-1', name: 'Phase 1', costTreatment: 'EXPENSE_IMMEDIATE' });
  const cost = prjSvc.recordCostEntry({ projectId: prj.id, wbsElementId: wbs.id, amountCents: 5000, actor: humanActor });
  const prjProv = JSON.parse(
    prjDb.prepare('SELECT initiating_provenance_json FROM project_events_outbox WHERE id = ?')
      .get(cost.outboxEvent.outboxEventId).initiating_provenance_json
  );
  assert.equal(prjProv.initiatingActorId, 'user-77');

  // 4. Investments
  const invDb = openInvestmentsDatabase(':memory:');
  const invSvc = createInvestmentsService(invDb);
  const sec = invSvc.createSecurity({ bookId: 'default', ticker: 'VAS', name: 'Vanguard Aus Shares' });
  const buy = invSvc.recordBuyTrade({ bookId: 'default', securityId: sec.id, units: '10', unitPrice: '95.00', actor: humanActor });
  const invProv = JSON.parse(
    invDb.prepare('SELECT initiating_provenance_json FROM investment_events_outbox WHERE id = ?')
      .get(buy.outboxEvent.outboxEventId).initiating_provenance_json
  );
  assert.equal(invProv.initiatingActorId, 'user-77');

  // 5. Loans
  const loanDb = openLoanDatabase(':memory:');
  const loanEv = enqueueLoanOutboxEvent(loanDb, {
    eventType: 'LOAN_INTEREST_ACCRUED',
    facilityId: 1,
    amountCents: 1500,
    payload: { amountCents: 1500 },
    actor: humanActor,
  });
  const loanProv = JSON.parse(
    loanDb.prepare('SELECT initiating_provenance_json FROM loan_events_outbox WHERE id = ?')
      .get(loanEv.outboxEventId).initiating_provenance_json
  );
  assert.equal(loanProv.initiatingActorId, 'user-77');

  // 6. Treasury
  const trDb = openTreasuryDatabase(':memory:');
  const trSvc = createTreasuryService(trDb);
  const trEv = trSvc.enqueueOutboxEvent({
    eventType: 'TREASURY_TRANSFER_SETTLED',
    aggregateId: 1,
    payload: { amountCents: 3000 },
    actor: humanActor,
  });
  const trProv = JSON.parse(
    trDb.prepare('SELECT initiating_provenance_json FROM treasury_events_outbox WHERE id = ?')
      .get(trEv.outboxEventId).initiating_provenance_json
  );
  assert.equal(trProv.initiatingActorId, 'user-77');

  // 7. Stock consumables
  const stkDb = openStockDatabase(':memory:');
  const stkSvc = createConsumablesService(stkDb);
  const item = stkSvc.createConsumableItem({ bookId: 'default', skuOrCode: 'BAG-1', name: 'Packaging Bags', packSizeUnits: 10 });
  stkSvc.recordPackPurchase({ itemId: item.id, packs: 2, totalCostCents: 2000, actor: humanActor });
  const stkProv = JSON.parse(
    stkDb.prepare('SELECT initiating_provenance_json FROM stock_outbox ORDER BY id DESC LIMIT 1').get()
      .initiating_provenance_json
  );
  assert.equal(stkProv.initiatingActorId, 'user-77');

  // 8. Leasing + correction lineage (AC-05.2)
  const lsDb = openLeasingDatabase(':memory:');
  const lsSvc = createLeasingService(lsDb);
  const contract = lsSvc.createContract({
    contractNumber: 'LS-100',
    title: 'Warehouse Lease',
    role: 'LESSEE',
    leaseType: 'OPERATING',
    entityId: 'default',
    ledgerId: 1,
    commencementDate: '2026-01-01',
    endDate: '2027-01-01',
  });
  const { outboxEventId: origId } = lsSvc.transitionAndEmitEvent(contract.id, {
    eventType: 'lease.schedule_posted',
    effectiveDate: '2026-01-15',
    amountCents: 50000,
    actor: humanActor,
  });
  const origRow = lsDb.prepare('SELECT * FROM outbox_events WHERE id = ?').get(origId);
  assert.equal(JSON.parse(origRow.initiating_provenance_json).initiatingActorId, 'user-77');

  // Mark original dead_letter to trigger a correction by a different user (controller-88)
  lsDb.prepare("UPDATE outbox_events SET status = 'dead_letter', rejection_code = 'PERIOD_LOCKED' WHERE id = ?").run(origId);
  createCorrectedOutboxEvent(lsDb, origId, {
    correctedEffectiveDate: '2026-02-01',
    reason: 'Re-dated to open period',
    authorizeLockedPeriodAdjustment: true,
    actorId: 'controller-88',
  });
  const corrRow = lsDb.prepare('SELECT * FROM outbox_events WHERE corrects_event_id = ?').get(origId);
  const corrProv = JSON.parse(corrRow.initiating_provenance_json);
  assert.equal(corrProv.initiatingActorId, 'controller-88');
  assert.equal(corrProv.parentEventRef, origRow.idempotency_key);
  assert.equal(corrProv.reason, 'Re-dated to open period');
  // Original event provenance remains intact and unmutated
  const origAfter = lsDb.prepare('SELECT initiating_provenance_json FROM outbox_events WHERE id = ?').get(origId);
  assert.equal(JSON.parse(origAfter.initiating_provenance_json).initiatingActorId, 'user-77');
});

test('AC-04.1 & AC-04.2: Catalog Admin -> Books promotion persists distinct catalog_admin provenance & unique correlation ID', () => {
  const booksDb = createDatabase(':memory:', { seedDefaultAdmin: true });
  const emptyPkg = {
    schemaVersion: 1,
    systemSettings: null,
    accounts: [],
    taxSettings: null,
    taxCodes: [],
    roles: [],
    departments: [],
    recurringTemplates: [],
    openingBalances: null,
  };

  applyConfigPackage(emptyPkg, booksDb, {
    actorUsername: 'cat_admin_1',
    packageVersion: 'v1.0.0',
    migrationMeta: {
      packageId: 10,
      version: 'v1.0.0',
      stageTransition: 'TEST -> PROD',
      catalogActorId: 'catalog-user-5',
      catalogRequestId: 'req-cat-1',
      promotionCorrelationId: 'promo-corr-001',
    },
  });
  applyConfigPackage(emptyPkg, booksDb, {
    actorUsername: 'cat_admin_1',
    packageVersion: 'v1.0.0',
    migrationMeta: {
      packageId: 10,
      version: 'v1.0.0',
      stageTransition: 'TEST -> PROD',
      catalogActorId: 'catalog-user-5',
      catalogRequestId: 'req-cat-2',
      promotionCorrelationId: 'promo-corr-002',
    },
  });

  const rows = booksDb
    .prepare("SELECT actor_user_id, actor_role, details_json FROM audit_logs WHERE action = 'migration.promote' ORDER BY id ASC")
    .all();
  assert.equal(rows.length, 2);
  const d1 = JSON.parse(rows[0].details_json);
  const d2 = JSON.parse(rows[1].details_json);
  assert.equal(rows[0].actor_user_id, null);
  assert.equal(rows[0].actor_role, 'catalog_admin');
  assert.equal(d1.provenance.initiatingActorId, 'catalog-user-5');
  assert.equal(d1.provenance.initiatingActorType, 'catalog_admin');
  assert.equal(d1.provenance.promotionCorrelationId, 'promo-corr-001');
  assert.equal(d2.provenance.promotionCorrelationId, 'promo-corr-002');
  assert.notEqual(d1.provenance.promotionCorrelationId, d2.provenance.promotionCorrelationId);
});
