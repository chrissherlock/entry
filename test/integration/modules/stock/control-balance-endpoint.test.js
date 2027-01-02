import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { openStockDatabase } from '../../../../apps/stock/db.js';
import { createWarehouseEngine } from '../../../../apps/stock/warehouse-engine.js';
import { createStockApp } from '../../../../apps/stock/app.js';
import { createDatabase } from '../../../../src/models/ledger/db.js';
import { createLedger } from '../../../../src/models/ledger/ledger.js';
import { computeControlAccountTieOut } from '../../../../src/models/ledger/control-accounts.js';
import { fetchSubledgerControlBalances } from '../../../../src/models/ledger/subledger-balance-client.js';
import { createLedgerEventsRouter } from '../../../../src/controllers/ledger-events.js';
import { createRequireSubroleMiddleware } from '../../../../src/middleware/require-subrole.js';
import { resolveActorCapabilities } from '../../../../src/models/auth/permission-graph.js';

test('#1036 AC-07.1 / #1205 AC-04.7: Stock control balance is ledger-scoped, replay-verified, Books-tied-out, and fails closed for unsupported historical dates', async (t) => {
  const originalBooksUrl = process.env.ENTRY_BOOKS_BASE_URL;
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'entry-stock-control-balance-'));
  let activeSystemSlug = 'default';
  let activeEntityId = 'default';
  const booksDb = createDatabase(':memory:', {
    initialAdmin: { username: 'books.dispatcher', password: 'BooksPassword123!' },
  });
  booksDb.prepare("INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'clerk')")
    .run('stock.initiator', 'test-hash');
  const ledger = createLedger(booksDb);
  const inventoryAccount = ledger.createAccount({ code: '1300', name: 'Stock Inventory Asset', type: 'asset' }, 1);
  const cogsAccount = ledger.createAccount({ code: 'STK-CB-COGS', name: 'Stock COGS', type: 'expense' }, 1);
  const offsetAccount = ledger.createAccount({ code: 'STK-CB-OFF', name: 'Stock Purchase Offset', type: 'liability' }, 1);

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
  process.env.ENTRY_BOOKS_BASE_URL = `http://127.0.0.1:${booksServer.address().port}`;

  const stockModuleGuid = '7f8a2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d';
  let activeLedgerId = 1;
  let failBooksDelivery = false;
  const actor = { id: 2, username: 'stock.initiator', permissions: ['journal.create'], capabilities: ['stock:item:manage', 'stock:item:read', 'stock:movement:create'] };
  const stockApp = express();
  stockApp.use(express.json());
  const stockRouter = createStockApp({
    express,
    dataDir,
    resolveSystemSlug: () => activeSystemSlug,
    resolveSourceEntryDb: () => null,
    resolveAudit: () => ({ record() {} }),
    requireAuth: (req, _res, next) => {
      req.user = actor;
      req.identityContext = { tenantErpGuid: activeEntityId };
      next();
    },
    requirePermission: () => (_req, _res, next) => next(),
    requireSubrole: createRequireSubroleMiddleware((req) => resolveActorCapabilities({
      customCapabilities: req.user?.capabilities || [], activeDuty: 'operational',
    })),
    requireAppAccess: () => (_req, _res, next) => next(),
    getLedgerId: () => activeLedgerId,
    resolveModuleGuid: () => stockModuleGuid,
    inMemory: false,
    outboxRetryPolicy: { nextRetryAt: () => new Date(0).toISOString() },
    fetchImpl: (...args) => failBooksDelivery
      ? Promise.reject(new Error('Injected Books acknowledgement failure for pending-outbox coverage.'))
      : globalThis.fetch(...args),
  });
  stockApp.use(stockRouter);
  stockApp.use((error, _req, res, _next) => res.status(error.status || 500).json({
    error: error.message, code: error.code || 'INTERNAL_ERROR', details: error.details || null,
  }));
  const stockServer = stockApp.listen(0);
  await new Promise((resolve) => stockServer.once('listening', resolve));

  t.after(async () => {
    stockRouter.closeAll();
    await new Promise((resolve) => stockServer.close(resolve));
    await new Promise((resolve) => booksServer.close(resolve));
    booksDb.close();
    await rm(dataDir, { recursive: true, force: true });
    if (originalBooksUrl === undefined) delete process.env.ENTRY_BOOKS_BASE_URL;
    else process.env.ENTRY_BOOKS_BASE_URL = originalBooksUrl;
  });

  const baseUrl = `http://127.0.0.1:${stockServer.address().port}/api/v1`;
  const headers = { 'Content-Type': 'application/json', 'X-Module-Guid': stockModuleGuid };
  const itemResponse = await fetch(`${baseUrl}/items`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': 'stock-control-balance-item' },
    body: JSON.stringify({
      sku: 'STK-CB-001', name: 'Control Balance Item', costingMethod: 'fifo',
      inventoryAccountId: inventoryAccount.id, cogsAccountId: cogsAccount.id,
    }),
  });
  assert.equal(itemResponse.status, 201, JSON.stringify(await itemResponse.clone().json()));
  const item = (await itemResponse.json()).item;

  const purchaseResponse = await fetch(`${baseUrl}/items/${item.id}/purchase`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': 'stock-control-balance-purchase' },
    body: JSON.stringify({
      movementDate: '2026-12-30', quantity: 2, unitCostCents: 1750,
      offsetAccountId: offsetAccount.id,
    }),
  });
  assert.equal(purchaseResponse.status, 201, JSON.stringify(await purchaseResponse.clone().json()));
  assert.equal((await purchaseResponse.json()).posting.status, 'posted');

  const balanceResponse = await fetch(`${baseUrl}/reconciliation/control-balances?asOf=2026-12-30`, { headers });
  assert.equal(balanceResponse.status, 200, JSON.stringify(await balanceResponse.clone().json()));
  const balance = await balanceResponse.json();
  assert.equal(balance.moduleKey, 'entry.stock');
  assert.equal(balance.ledgerId, 1);
  assert.equal(balance.balances[0].controlAccountRole, 'INVENTORY_ASSET');
  assert.equal(balance.balances[0].subledgerBalanceCents, 3500);
  assert.equal(balance.balances[0].activeContractCount, 1);
  assert.equal(balance.balances[0].pendingOutboxCount, 0);
  assert.equal(balance.balances[0].pendingOutboxNetCents, 0);

  // Exercise the actual Books -> Stock HTTP bridge and tie-out calculation against
  // the mounted Stock endpoint response, not a fabricated in-process service result.
  booksDb.prepare(
    'UPDATE accounts SET is_control_account = 1, owner_module_key = ?, owner_module_guid = ? WHERE id = ?'
  ).run('entry.stock', stockModuleGuid, inventoryAccount.id);
  const fetchStockBalance = (moduleKey, asOfDate) => fetchSubledgerControlBalances({
    moduleKey,
    asOfDate,
    ledgerId: 1,
    req: {
      headers: { 'x-entity-id': 'default' },
      ctx: { system: { modules: [{ moduleType: 'stock', moduleGuid: stockModuleGuid }] } },
    },
    env: { ENTRY_STOCK_BASE_URL: `http://127.0.0.1:${stockServer.address().port}` },
  });
  const initialTieOut = await computeControlAccountTieOut(booksDb, {
    ledgerId: 1,
    asOfDate: '2026-12-30',
    fetchSubledgerBalances: fetchStockBalance,
  });
  const initialStockLine = initialTieOut.items.find((row) => row.ownerModuleKey === 'entry.stock');
  assert.equal(initialStockLine.glBalanceCents, 3500);
  assert.equal(initialStockLine.subledgerBalanceCents, 3500);
  assert.equal(initialStockLine.varianceCents, 0);
  assert.equal(initialStockLine.status, 'IN_BALANCE');
  assert.equal(initialTieOut.summary.overallStatus, 'IN_BALANCE');

  failBooksDelivery = true;
  const pendingPurchaseResponse = await fetch(`${baseUrl}/items/${item.id}/purchase`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': 'stock-control-balance-pending-purchase' },
    body: JSON.stringify({
      movementDate: '2026-12-31', quantity: 1, unitCostCents: 2000,
      offsetAccountId: offsetAccount.id,
    }),
  });
  assert.equal(pendingPurchaseResponse.status, 202, JSON.stringify(await pendingPurchaseResponse.clone().json()));
  failBooksDelivery = false;

  const pendingBalanceResponse = await fetch(`${baseUrl}/reconciliation/control-balances?asOf=2026-12-31`, { headers });
  assert.equal(pendingBalanceResponse.status, 200, JSON.stringify(await pendingBalanceResponse.clone().json()));
  const pendingBalance = await pendingBalanceResponse.json();
  assert.equal(pendingBalance.balances[0].subledgerBalanceCents, 5500);
  assert.equal(pendingBalance.balances[0].pendingOutboxCount, 1);

  const pendingTieOut = await computeControlAccountTieOut(booksDb, {
    ledgerId: 1,
    asOfDate: '2026-12-31',
    fetchSubledgerBalances: fetchStockBalance,
  });
  const pendingStockLine = pendingTieOut.items.find((row) => row.ownerModuleKey === 'entry.stock');
  assert.equal(pendingStockLine.glBalanceCents, 3500);
  assert.equal(pendingStockLine.subledgerBalanceCents, 5500);
  assert.equal(pendingStockLine.pendingOutboxCount, 1);
  assert.equal(pendingStockLine.status, 'OUT_OF_BALANCE');
  assert.notEqual(pendingTieOut.summary.overallStatus, 'IN_BALANCE');

  activeSystemSlug = 'other-entity';
  activeEntityId = 'other-entity';
  const otherEntityResponse = await fetch(`${baseUrl}/reconciliation/control-balances?asOf=2026-12-30`, { headers });
  assert.equal(otherEntityResponse.status, 200);
  const otherEntity = await otherEntityResponse.json();
  assert.equal(otherEntity.balances[0].subledgerBalanceCents, 0);
  assert.equal(otherEntity.balances[0].activeContractCount, 0);

  activeSystemSlug = 'default';
  activeEntityId = 'default';
  activeLedgerId = 2;
  const otherLedgerResponse = await fetch(`${baseUrl}/reconciliation/control-balances?asOf=2026-12-30`, { headers });
  assert.equal(otherLedgerResponse.status, 200);
  const otherLedger = await otherLedgerResponse.json();
  assert.equal(otherLedger.ledgerId, 2);
  assert.equal(otherLedger.balances[0].subledgerBalanceCents, 0);
  assert.equal(otherLedger.balances[0].activeContractCount, 0);

  activeLedgerId = 1;

  const unsupportedHistoricalResponse = await fetch(`${baseUrl}/reconciliation/control-balances?asOf=2026-12-29`, { headers });
  assert.equal(unsupportedHistoricalResponse.status, 503);
  assert.equal((await unsupportedHistoricalResponse.json()).code, 'STOCK_CONTROL_BALANCE_AS_OF_UNAVAILABLE');

  const warehouseDbPath = path.join(dataDir, 'apps', 'stock', 'default.db');
  const warehouseDb = openStockDatabase(warehouseDbPath);
  try {
    const warehouse = createWarehouseEngine(warehouseDb);
    const source = warehouse.createLocation({ code: 'CB-SYD', name: 'Control Balance Sydney' });
    const destination = warehouse.createLocation({ code: 'CB-MEL', name: 'Control Balance Melbourne' });
    warehouse.receiveAtLocation({
      sku: 'WAREHOUSE-ONLY-CB', locationId: source.id, qty: 2, totalCostCents: 4000,
    });
    const transfer = warehouse.dispatchTransfer({
      sku: 'WAREHOUSE-ONLY-CB', fromLocationId: source.id, toLocationId: destination.id, qty: 1,
    });
    assert.equal(transfer.status, 'IN_TRANSIT');
    assert.equal(warehouse.getTotalValuationSummary().inTransitCents, transfer.transfer_value_cents);
  } finally {
    warehouseDb.close();
  }

  const unscopedWarehouseResponse = await fetch(`${baseUrl}/reconciliation/control-balances?asOf=2026-12-31`, { headers });
  assert.equal(unscopedWarehouseResponse.status, 503);
  assert.equal((await unscopedWarehouseResponse.json()).code, 'STOCK_CONTROL_BALANCE_SCOPE_UNAVAILABLE');

  const invalidDateResponse = await fetch(`${baseUrl}/reconciliation/control-balances?asOf=2026-02-30`, { headers });
  assert.equal(invalidDateResponse.status, 400);
  assert.equal((await invalidDateResponse.json()).code, 'STOCK_CONTROL_BALANCE_AS_OF_INVALID');
});
