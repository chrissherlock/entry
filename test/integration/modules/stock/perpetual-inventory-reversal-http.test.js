import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createStockApp } from '../../../../apps/stock/app.js';
import { createDatabase } from '../../../../src/models/ledger/db.js';
import { createLedger } from '../../../../src/models/ledger/ledger.js';
import { createLedgerEventsRouter } from '../../../../src/controllers/ledger-events.js';
import { createRequireSubroleMiddleware } from '../../../../src/middleware/require-subrole.js';
import { resolveActorCapabilities } from '../../../../src/models/auth/permission-graph.js';

test('#1202: Stock HTTP reversal creates one compensating movement and Books reversing journal over the signed HTTP boundary', async (t) => {
  const originalBooksUrl = process.env.ENTRY_BOOKS_BASE_URL;
  const originalFetch = globalThis.fetch;
  const booksDb = createDatabase(':memory:', {
    initialAdmin: { username: 'books.dispatcher', password: 'BooksPassword123!' },
  });
  booksDb.prepare("INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'clerk')")
    .run('stock.initiator', 'test-hash');
  const ledger = createLedger(booksDb);
  const inventoryAccount = ledger.createAccount({ code: 'STK-E2E-INV', name: 'Stock Inventory', type: 'asset' }, 1);
  const cogsAccount = ledger.createAccount({ code: 'STK-E2E-COGS', name: 'Stock COGS', type: 'expense' }, 1);
  const offsetAccount = ledger.createAccount({ code: 'STK-E2E-OFF', name: 'Stock Purchase Offset', type: 'liability' }, 1);

  const booksApp = express();
  booksApp.use(express.json());
  booksApp.use('/api/v1', createLedgerEventsRouter({
    resolveDb: () => booksDb,
    ledger,
    audit: { record() {} },
    requireAuth: (req, _res, next) => {
      req.user = { id: 1, username: 'books.dispatcher', permissions: [] };
      req.ctx = { db: booksDb, ledger };
      next();
    },
    requirePermission: () => (_req, _res, next) => next(),
    getLedgerId: () => 1,
    resolveAuthorizedLedgerId: (_user, ledgerId) => ledgerId,
  }));
  booksApp.use((error, _req, res, _next) => res.status(error.status || 500).json({
    error: error.message, code: error.code || 'INTERNAL_ERROR', details: error.details || null,
  }));
  const booksServer = booksApp.listen(0);
  await new Promise((resolve) => booksServer.once('listening', resolve));
  const booksUrl = `http://127.0.0.1:${booksServer.address().port}`;
  process.env.ENTRY_BOOKS_BASE_URL = booksUrl;

  const stockActor = {
    id: 2,
    username: 'stock.initiator',
    permissions: ['journal.create'],
    capabilities: ['stock:item:manage', 'stock:item:read', 'stock:movement:create'],
  };
  const stockApp = express();
  stockApp.use(express.json());
  stockApp.use(createStockApp({
    express,
    dataDir: '/tmp/entry-stock-reversal-http-test',
    resolveSystemSlug: () => 'default',
    resolveSourceEntryDb: () => null,
    resolveAudit: () => ({ record() {} }),
    requireAuth: (req, _res, next) => {
      req.user = stockActor;
      req.identityContext = { tenantErpGuid: 'default' };
      next();
    },
    requirePermission: () => (_req, _res, next) => next(),
    requireSubrole: createRequireSubroleMiddleware((req) => resolveActorCapabilities({ customCapabilities: req.user?.capabilities || [], activeDuty: 'operational' })),
    requireAppAccess: () => (_req, _res, next) => next(),
    getLedgerId: () => 1,
    resolveModuleGuid: () => '7f8a2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d',
    inMemory: true,
    outboxRetryPolicy: { nextRetryAt: () => new Date(0).toISOString() },
  }));
  stockApp.use((error, _req, res, _next) => res.status(error.status || 500).json({
    error: error.message, code: error.code || 'INTERNAL_ERROR', details: error.details || null,
  }));
  const stockServer = stockApp.listen(0);
  await new Promise((resolve) => stockServer.once('listening', resolve));
  t.after(async () => {
    await new Promise((resolve) => stockServer.close(resolve));
    await new Promise((resolve) => booksServer.close(resolve));
    booksDb.close();
    globalThis.fetch = originalFetch;
    if (originalBooksUrl === undefined) delete process.env.ENTRY_BOOKS_BASE_URL;
    else process.env.ENTRY_BOOKS_BASE_URL = originalBooksUrl;
  });

  const baseUrl = `http://127.0.0.1:${stockServer.address().port}/api/v1`;
  const headers = {
    'Content-Type': 'application/json',
    'X-Module-Guid': '7f8a2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d',
  };
  const itemResponse = await fetch(`${baseUrl}/items`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': 'stock-e2e-create-item-1202' },
    body: JSON.stringify({
      sku: 'STK-E2E-1202',
      name: 'Stock Reversal HTTP Item',
      costingMethod: 'fifo',
      inventoryAccountId: inventoryAccount.id,
      cogsAccountId: cogsAccount.id,
    }),
  });
  assert.equal(itemResponse.status, 201);
  const item = (await itemResponse.json()).item;

  const purchaseResponse = await fetch(`${baseUrl}/items/${item.id}/purchase`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': 'stock-e2e-purchase-1202' },
    body: JSON.stringify({
      movementDate: '2026-12-30',
      quantity: 2,
      unitCostCents: 1750,
      offsetAccountId: offsetAccount.id,
    }),
  });
  assert.equal(purchaseResponse.status, 201, JSON.stringify(await purchaseResponse.clone().json()));
  const purchase = await purchaseResponse.json();
  assert.equal(purchase.posting.status, 'posted');
  assert.ok(purchase.posting.ledgerEventId);
  // The Stock Movement Reverser includes Stock item/movement read prerequisites and needs no Books ledger.view.
  stockActor.capabilities = ['stock:movement:void'];
  stockActor.permissions = [];
  const itemListResponse = await fetch(`${baseUrl}/items`);
  assert.equal(itemListResponse.status, 200);
  const movementHistoryResponse = await fetch(`${baseUrl}/items/${item.id}/movements`);
  assert.equal(movementHistoryResponse.status, 200);
  const movementHistory = await movementHistoryResponse.json();
  assert.equal(movementHistory.movements.length, 1);
  assert.equal(movementHistory.movements[0].postingStatus, 'posted');
  assert.equal(Number(movementHistory.movements[0].journalEntryId), Number(purchase.posting.journalEntryId));
  assert.ok(purchase.posting.journalEntryId);

  const originalEvent = booksDb.prepare(`
    SELECT id, external_ref AS externalRef, journal_entry_id AS journalEntryId
    FROM ledger_events_inbox WHERE id = ?
  `).get(purchase.posting.ledgerEventId);
  const originalMovementId = Number(String(originalEvent.externalRef).split(':').at(-1));
  assert.ok(originalMovementId > 0);
  assert.equal(Number(originalEvent.journalEntryId), Number(purchase.posting.journalEntryId));

  // Legacy Books journal permission alone must not authorise a Stock correction.
  stockActor.permissions = ['journal.create'];
  stockActor.capabilities = [];
  const deniedResponse = await fetch(`${baseUrl}/inventory-movements/${originalMovementId}/reverse`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': 'stock-e2e-reversal-denied-1202' },
    body: JSON.stringify({ reversalDate: '2026-12-31', reason: 'Books journal access is not Stock reversal authority.' }),
  });
  assert.equal(deniedResponse.status, 403);
  assert.equal((await deniedResponse.json()).code, 'MISSING_SUBROLE');
  stockActor.permissions = [];
  stockActor.capabilities = ['stock:movement:void', 'stock:movement:read', 'stock:movement:lookup', 'stock:item:read'];

  let failBeforeBooksCommit = true;
  let loseBooksAcknowledgement = true;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith(booksUrl) && JSON.parse(init?.body || '{}').eventType === 'STOCK_INVENTORY_MOVEMENT_REVERSED') {
      if (failBeforeBooksCommit) {
        failBeforeBooksCommit = false;
        throw new Error('Injected Stock reversal delivery failure before Books commit.');
      }
      const response = await originalFetch(input, init);
      if (loseBooksAcknowledgement) {
        loseBooksAcknowledgement = false;
        throw new Error('Injected Stock reversal response loss after Books commit.');
      }
      return response;
    }
    return originalFetch(input, init);
  };

  const reversalResponse = await fetch(`${baseUrl}/inventory-movements/${originalMovementId}/reverse`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': 'stock-e2e-reversal-1202' },
    body: JSON.stringify({
      reversalDate: '2026-12-31',
      reason: 'The original stock receipt was assigned to the wrong item.',
    }),
  });
  assert.equal(reversalResponse.status, 202, JSON.stringify(await reversalResponse.clone().json()));
  const reversal = await reversalResponse.json();
  assert.equal(reversal.posting.status, 'failed');
  assert.equal(reversal.item.quantityOnHand, 0);
  assert.equal(reversal.item.totalValueCents, 0);
  assert.ok(reversal.compensatingMovementId);

  // Grant Stock movement recorder capability so the request reaches and proves the unresolved-correction guard.
  stockActor.permissions = [];
  stockActor.capabilities = ['stock:movement:void', 'stock:movement:create', 'stock:movement:read', 'stock:movement:lookup', 'stock:item:read'];
  const blockedReplacement = await fetch(`${baseUrl}/items/${item.id}/purchase`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': 'stock-e2e-replacement-before-ack-1202' },
    body: JSON.stringify({ movementDate: '2026-12-31', quantity: 2, unitCostCents: 1800, offsetAccountId: offsetAccount.id }),
  });
  assert.equal(blockedReplacement.status, 409);
  assert.equal((await blockedReplacement.json()).code, 'STOCK_MOVEMENT_CORRECTION_PENDING');

  const deniedOutboxRead = await fetch(`${baseUrl}/outbox`, { headers });
  assert.equal(deniedOutboxRead.status, 403);
  stockActor.capabilities = ['stock:movement:void', 'stock:movement:create', 'stock:outbox:read'];
  const permittedOutboxRead = await fetch(`${baseUrl}/outbox`, { headers });
  assert.equal(permittedOutboxRead.status, 200);
  const deniedRecovery = await fetch(`${baseUrl}/inventory-outbox/dispatch`, {
    method: 'POST', headers,
  });
  assert.equal(deniedRecovery.status, 403);
  assert.equal((await deniedRecovery.json()).code, 'MISSING_SUBROLE');
  stockActor.capabilities = ['stock:movement:void', 'stock:movement:create', 'stock:outbox:release'];

  const beforeCommitRetry = await fetch(`${baseUrl}/inventory-outbox/dispatch`, {
    method: 'POST', headers,
  });
  assert.equal(beforeCommitRetry.status, 200);
  const beforeCommitResult = await beforeCommitRetry.json();
  assert.equal(beforeCommitResult.failed, 1);

  const lostAckRetry = await fetch(`${baseUrl}/inventory-outbox/dispatch`, {
    method: 'POST', headers,
  });
  assert.equal(lostAckRetry.status, 200);
  const lostAckResult = await lostAckRetry.json();
  assert.equal(lostAckResult.posted, 1);
  globalThis.fetch = originalFetch;

  const allowedReplacement = await fetch(`${baseUrl}/items/${item.id}/purchase`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': 'stock-e2e-replacement-after-ack-1202' },
    body: JSON.stringify({ movementDate: '2026-12-31', quantity: 2, unitCostCents: 1800, offsetAccountId: offsetAccount.id }),
  });
  assert.equal(allowedReplacement.status, 201, JSON.stringify(await allowedReplacement.clone().json()));

  const reversalEvent = booksDb.prepare(`
    SELECT id, journal_entry_id AS journalEntryId
    FROM ledger_events_inbox WHERE event_type = 'STOCK_INVENTORY_MOVEMENT_REVERSED'
  `).get();
  assert.ok(reversalEvent);
  const reversalJournalEntryId = Number(reversalEvent.journalEntryId);

  const originalJournal = booksDb.prepare('SELECT voided_by_entry_id AS voidedByEntryId FROM journal_entries WHERE id = ?')
    .get(purchase.posting.journalEntryId);
  assert.equal(originalJournal.voidedByEntryId, reversalJournalEntryId);
  const reversalJournal = booksDb.prepare('SELECT created_by_user_id AS actorId, source_module_key AS moduleKey FROM journal_entries WHERE id = ?')
    .get(reversalJournalEntryId);
  assert.equal(reversalJournal.actorId, 2);
  assert.equal(reversalJournal.moduleKey, 'entry.stock');
  const reversalInbox = booksDb.prepare(`
    SELECT initiating_actor_id AS initiatingActorId, dispatcher_actor_id AS dispatcherActorId,
           provenance_verified AS provenanceVerified, source_action_ref AS sourceActionRef
    FROM ledger_events_inbox WHERE id = ?
  `).get(reversalEvent.id);
  assert.equal(reversalInbox.initiatingActorId, '2');
  assert.equal(reversalInbox.dispatcherActorId, '1');
  assert.equal(reversalInbox.provenanceVerified, 1);
  assert.equal(reversalInbox.sourceActionRef, 'stock.inventory.movement_reverse');

  const duplicateResponse = await fetch(`${baseUrl}/inventory-movements/${originalMovementId}/reverse`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': 'stock-e2e-reversal-second-1202' },
    body: JSON.stringify({
      reversalDate: '2026-12-31',
      reason: 'A second reversal must be rejected permanently.',
    }),
  });
  assert.equal(duplicateResponse.status, 409);
  assert.equal((await duplicateResponse.json()).code, 'STOCK_MOVEMENT_ALREADY_REVERSED');
});
