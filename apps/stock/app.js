/**
 * Entry.Stock Express Sub-App (mounted at `/stock`, or runnable standalone).
 *
 * Owns operational inventory items, quantities, FIFO layers, and movements in
 * its isolated SQLite database (`<dataDir>/apps/stock/<slug>.db`), migrates
 * legacy inventory rows losslessly on first open, and delegates all financial
 * postings (purchases, COGS, shrinkage) to Entry's authoritative ledger.
 */

import { createModuleRouteAuthority } from '../../src/middleware/module-route-authority.js';
import { MODULE_ROUTE_RULES } from './route-authority.js';
import path from 'node:path';
import { createModuleMutationAuditMiddleware } from '../../src/models/shared/module-audit-adapter.js';
import { fileURLToPath } from 'node:url';
import { HttpError } from '../../packages/shared-runtime/index.js';
import { createInventory } from './inventory-service.js';
import { openStockDatabase } from './db.js';
import { createConsumablesService } from './consumables.js';
import { createWarehouseEngine, WarehouseError } from './warehouse-engine.js';
import { migrateStockFromEntryDb } from './migrate.js';
import {
  mountStandardModuleEndpoints,
  resolveTrustedErpBooksBaseUrl,
  UntrustedServiceUrlError,
  verifyModuleDispatchHeader,
} from '../../packages/shared-config/index.js';
import { evaluateCrossModuleAuthority } from '../../src/models/shared/cross-module-security.js';
import { dispatchStockProjectMaterialCosts } from './project-material-cost-bridge.js';
import { dispatchStockInventoryOutbox } from './outbox-dispatcher.js';
import { dispatchSharedOutbox } from '../../packages/shared-outbox/index.js';
import { mapOutboxRecoveryRows } from '../../packages/shared-outbox/recovery.js';
import { replayStockInventoryOutbox, StockOutboxRecoveryError } from './outbox-recovery.js';
import {
  enqueueStockGoodsReceiptConfirmation,
  dispatchStockPayablesReceiptOutbox,
} from './payables-receipt-bridge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, 'public');

export function createStockApp({
  express,
  dataDir,
  resolveSystemSlug,
  resolveSourceEntryDb,
  resolveAudit,
  requireAuth,
  requirePermission,
  requireSubrole,
  requireAppAccess,
  requireCapabilityNode = null,
  getLedgerId,
  resolveModuleGuid = null,
  fetchImpl = null,
  inMemory = false,
  outboxRetryPolicy = null,
} = {}) {
  const router = express.Router();
  const dbCache = new Map();
  const requireStockItemViewer = typeof requireSubrole === 'function'
    ? requireSubrole('stock:item:viewer')
    : (_req, res) => res.status(503).json({ error: 'Stock subrole authorisation is unavailable.', code: 'STOCK_SUBROLE_GUARD_UNAVAILABLE' });
  const requireStockItemAdmin = typeof requireSubrole === 'function'
    ? requireSubrole('stock:item:administrator')
    : (_req, res) => res.status(503).json({ error: 'Stock subrole authorisation is unavailable.', code: 'STOCK_SUBROLE_GUARD_UNAVAILABLE' });
  const requireStockMovementRecorder = typeof requireSubrole === 'function'
    ? requireSubrole('stock:movement:recorder')
    : (_req, res) => res.status(503).json({ error: 'Stock subrole authorisation is unavailable.', code: 'STOCK_SUBROLE_GUARD_UNAVAILABLE' });
  const requireStockMovementApprover = typeof requireSubrole === 'function'
    ? requireSubrole('stock:movement:approver')
    : (_req, res) => res.status(503).json({ error: 'Stock subrole authorisation is unavailable.', code: 'STOCK_SUBROLE_GUARD_UNAVAILABLE' });
  const requireStockMovementViewer = typeof requireSubrole === 'function'
    ? requireSubrole('stock:movement:viewer')
    : (_req, res) => res.status(503).json({ error: 'Stock subrole authorisation is unavailable.', code: 'STOCK_SUBROLE_GUARD_UNAVAILABLE' });
  const requireStockReverser = typeof requireSubrole === 'function'
    ? requireSubrole('stock:movement:reverser')
    : (_req, res) => res.status(503).json({ error: 'Stock subrole authorisation is unavailable.', code: 'STOCK_SUBROLE_GUARD_UNAVAILABLE' });
  const requireStockOutboxViewer = typeof requireSubrole === 'function'
    ? requireSubrole('stock:outbox:viewer')
    : (_req, res) => res.status(503).json({ error: 'Stock subrole authorisation is unavailable.', code: 'STOCK_SUBROLE_GUARD_UNAVAILABLE' });
  const requireStockOutboxReleaser = typeof requireSubrole === 'function'
    ? requireSubrole('stock:outbox:releaser')
    : (_req, res) => res.status(503).json({ error: 'Stock subrole authorisation is unavailable.', code: 'STOCK_SUBROLE_GUARD_UNAVAILABLE' });
  const checkAppAccess = requireAppAccess
    ? requireAppAccess('stock', 'Entry.Stock')
    : (_req, _res, next) => next();

  function getStockContext(req) {
    const slug = String(resolveSystemSlug?.(req) || 'default').trim().toLowerCase();
    let entry = dbCache.get(slug);
    if (!entry) {
      // The only cross-database access retained here is the one-time legacy
      // migration. Normal Stock requests never receive a Books DB/service handle.
      const sourceEntryDb = resolveSourceEntryDb?.(req) || null;
      const dbPath = inMemory
        ? ':memory:'
        : path.join(path.resolve(dataDir), 'apps', 'stock', `${slug}.db`);
      const stockDb = openStockDatabase(dbPath);
      const migration = migrateStockFromEntryDb(sourceEntryDb, stockDb);
      entry = { slug, stockDb, migration };
      dbCache.set(slug, entry);
    }

    const entityId = req.identityContext?.tenantErpGuid || req.system?.erpGuid || slug || 'default';
    const service = createInventory(entry.stockDb, { entityId });
    return { ...entry, service };
  }

  function requireAuthorizedLedgerId(req) {
    const ledgerId = typeof getLedgerId === 'function' ? Number(getLedgerId(req)) : NaN;
    if (!Number.isSafeInteger(ledgerId) || ledgerId <= 0) {
      throw new HttpError(
        'An authorized ledger context is required for Stock accounting operations.',
        403,
        'STOCK_LEDGER_CONTEXT_REQUIRED'
      );
    }
    return ledgerId;
  }

  function normalizeModuleGuid(value) {
    if (value === null || value === undefined) return null;
    const trimmed = String(value).trim();
    return trimmed ? trimmed.toLowerCase() : null;
  }

  function resolveTrustedStockModuleGuid(req) {
    if (typeof resolveModuleGuid === 'function') {
      const resolved = normalizeModuleGuid(resolveModuleGuid(req));
      if (resolved) return resolved;
    }
    const modules = req.ctx?.system?.modules || req.system?.modules || [];
    if (Array.isArray(modules)) {
      const stockMod = modules.find((m) => {
        const type = String(m?.moduleType || m?.moduleKey || '').trim().toLowerCase();
        return type === 'stock' || type === 'entry.stock';
      });
      if (stockMod?.moduleGuid) {
        return normalizeModuleGuid(stockMod.moduleGuid);
      }
    }
    return normalizeModuleGuid(req.identityContext?.tenantErpGuid || req.system?.erpGuid || null);
  }

  function assertTrustedStockModuleGuid(req) {
    const trustedGuid = resolveTrustedStockModuleGuid(req);
    const headerGuid = normalizeModuleGuid(req.headers?.['x-module-guid']);
    const bodyGuid = normalizeModuleGuid(req.body?.moduleGuid);
    if (headerGuid && (!trustedGuid || headerGuid !== trustedGuid)) {
      throw new HttpError(
        'Caller-supplied X-Module-Guid does not match the authoritative server-configured Stock module GUID.',
        403,
        'STOCK_MODULE_GUID_SPOOFING_REJECTED'
      );
    }
    if (bodyGuid && (!trustedGuid || bodyGuid !== trustedGuid)) {
      throw new HttpError(
        'Caller-supplied moduleGuid does not match the authoritative server-configured Stock module GUID.',
        403,
        'STOCK_MODULE_GUID_SPOOFING_REJECTED'
      );
    }
    return trustedGuid;
  }

  async function dispatchInventoryOutbox(req, stockDb, ledgerId, limit = 25) {
    const moduleGuid = assertTrustedStockModuleGuid(req);
    const baseUrl = resolveTrustedErpBooksBaseUrl(req);
    const authHeaders = {};
    if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
    if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
    return dispatchStockInventoryOutbox(stockDb, {
      requestPrefix: 'req_stk_inv',
      erpBooksBaseUrl: baseUrl,
      authHeaders,
      moduleGuid,
      ...(typeof fetchImpl === 'function' ? { fetchImpl } : {}),
      limit,
      ledgerId,
      retryPolicy: outboxRetryPolicy,
      onPosted: (event, _payload, _body, acknowledgement) => {
        stockDb.prepare("UPDATE inventory_movements SET journal_entry_id = ?, posting_status = 'posted' WHERE id = ? AND ledger_id = ?")
          .run(Number(acknowledgement.journalEntryId), Number(event.aggregate_id), Number(ledgerId));
        stockDb.prepare(`
          UPDATE stock_inventory_movement_corrections
          SET status = 'posted', compensating_ledger_event_id = ?, compensating_journal_entry_id = ?
          WHERE ledger_id = ? AND compensating_movement_id = ?
        `).run(Number(acknowledgement.eventId), Number(acknowledgement.journalEntryId), Number(ledgerId), Number(event.aggregate_id));
      },
      onDeadLetter: (event) => {
        stockDb.prepare("UPDATE inventory_movements SET posting_status = 'dead_letter' WHERE id = ? AND ledger_id = ?")
          .run(Number(event.aggregate_id), Number(ledgerId));
        stockDb.prepare(`
          UPDATE stock_inventory_movement_corrections SET status = 'dead_letter'
          WHERE ledger_id = ? AND compensating_movement_id = ?
        `).run(Number(ledgerId), Number(event.aggregate_id));
      },
    });
  }

  async function finishInventoryOperation(req, ctx, ledgerId, result, res) {
    let delivery = null;
    try {
      delivery = await dispatchInventoryOutbox(req, ctx.stockDb, ledgerId, 10);
    } catch (error) {
      // The local movement and its outbox intent are already committed. Never
      // report the operation as absent after an uncertain remote outcome.
      delivery = { processed: 0, posted: 0, failed: 0, error: String(error?.message || error) };
    }
    const row = ctx.stockDb.prepare('SELECT status, journal_entry_id AS journalEntryId, ledger_event_id AS ledgerEventId, last_error AS lastError FROM stock_inventory_outbox WHERE id = ?')
      .get(Number(result.posting?.outboxEventId));
    const posting = {
      ...result.posting,
      status: row?.status || 'pending',
      journalEntryId: row?.journalEntryId ? Number(row.journalEntryId) : null,
      ledgerEventId: row?.ledgerEventId ? Number(row.ledgerEventId) : null,
      lastError: row?.lastError || delivery?.error || null,
      delivery,
    };
    return res.status(posting.status === 'posted' ? 201 : 202).json({ ...result, posting });
  }

  router.use(express.static(PUBLIC_DIR));

  router.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  router.use('/api/v1', requireAuth, checkAppAccess, createModuleMutationAuditMiddleware({
    moduleKey: 'entry.stock',
    getDb: (req) => getStockContext(req).stockDb,
    resolveAudit,
    getLedgerId,
  }));
  if (typeof requireCapabilityNode === 'function') {
    router.use(createModuleRouteAuthority({ moduleKey: 'entry.stock', rules: MODULE_ROUTE_RULES, requireCapabilityNode }));
  }

  mountStandardModuleEndpoints(router, {
    appKey: 'stock',
    appName: 'Entry.Stock',
    getContext: getStockContext,
    getDb: (ctx) => ctx.stockDb,
    defaults: { defaultCostingMethod: 'weighted_average', defaultCurrency: 'AUD', allowNegativeStock: false },
    allowedKeys: ['defaultCostingMethod', 'defaultCurrency', 'allowNegativeStock', 'erpBooksBaseUrl'],
    requireAuth,
    requirePermission,
  });

  router.get('/api/v1/status', (req, res) => {
    const ctx = getStockContext(req);
    res.json({
      app: 'Entry.Stock',
      systemSlug: ctx.slug,
      isolatedDatabase: true,
      migration: ctx.migration,
    });
  });

  router.get('/api/v1/items', requireAuth, requireStockItemViewer, (req, res) => {
    const ctx = getStockContext(req);
    const ledgerId = requireAuthorizedLedgerId(req);
    res.json({
      app: 'Entry.Stock',
      items: ctx.service.listInventoryItems(ledgerId),
    });
  });

  router.post('/api/v1/items', requireAuth, requireStockItemAdmin, (req, res) => {
    const ctx = getStockContext(req);
    const ledgerId = requireAuthorizedLedgerId(req);
    const item = ctx.service.createInventoryItem(req.body ?? {}, ledgerId, req.user);
    const audit = resolveAudit?.(req);
    audit?.record?.({
      actor: req.user,
      action: 'inventory.item_create',
      targetType: 'system',
      targetId: ledgerId,
      targetLabel: `${item.sku} · ${item.name}`,
      details: { app: 'Entry.Stock', itemId: item.id, costingMethod: item.costingMethod },
    });
    res.status(201).json({ item });
  });

  router.post('/api/v1/items/:id/purchase', requireAuth, requireStockMovementRecorder, async (req, res) => {
    const ctx = getStockContext(req);
    try {
      const ledgerId = requireAuthorizedLedgerId(req);
      const result = ctx.service.recordInventoryPurchase(req.params.id, req.body ?? {}, ledgerId, req.user, req.headers['idempotency-key']);
      return await finishInventoryOperation(req, ctx, ledgerId, result, res);
    } catch (err) {
      return res.status(Number(err?.status) || 500).json({ error: err.message, code: err.code || 'STOCK_PURCHASE_FAILED' });
    }
  });

  router.post('/api/v1/items/:id/sale', requireAuth, requireStockMovementRecorder, async (req, res) => {
    const ctx = getStockContext(req);
    try {
      const ledgerId = requireAuthorizedLedgerId(req);
      const result = ctx.service.recordInventorySale(req.params.id, req.body ?? {}, ledgerId, req.user, req.headers['idempotency-key']);
      return await finishInventoryOperation(req, ctx, ledgerId, result, res);
    } catch (err) {
      return res.status(Number(err?.status) || 500).json({ error: err.message, code: err.code || 'STOCK_SALE_FAILED' });
    }
  });

  router.post('/api/v1/items/:id/count', requireAuth, requireStockMovementRecorder, async (req, res) => {
    const ctx = getStockContext(req);
    try {
      const ledgerId = requireAuthorizedLedgerId(req);
      const result = ctx.service.recordPhysicalCount(req.params.id, req.body ?? {}, ledgerId, req.user, req.headers['idempotency-key']);
      if (!result.posting) return res.status(200).json(result);
      return await finishInventoryOperation(req, ctx, ledgerId, result, res);
    } catch (err) {
      return res.status(Number(err?.status) || 500).json({ error: err.message, code: err.code || 'STOCK_COUNT_FAILED' });
    }
  });

  router.post('/api/v1/inventory-movements/:id/reverse', requireAuth, requireStockReverser, async (req, res) => {
    const ctx = getStockContext(req);
    try {
      const ledgerId = requireAuthorizedLedgerId(req);
      const result = ctx.service.reverseInventoryMovement(
        req.params.id,
        { reversalDate: req.body?.reversalDate, reason: req.body?.reason },
        ledgerId,
        req.user,
        req.headers['idempotency-key']
      );
      const audit = resolveAudit?.(req);
      audit?.record?.({
        actor: req.user,
        action: 'stock.inventory.movement_reverse',
        targetType: 'system',
        targetId: ledgerId,
        targetLabel: `Stock movement #${Number(req.params.id)}`,
        details: {
          originalMovementId: Number(req.params.id),
          compensatingMovementId: result.compensatingMovementId,
          outboxEventId: result.posting?.outboxEventId,
          reason: String(req.body?.reason || '').trim(),
        },
      });
      return await finishInventoryOperation(req, ctx, ledgerId, result, res);
    } catch (err) {
      return res.status(Number(err?.status) || 500).json({ error: err.message, code: err.code || 'STOCK_MOVEMENT_REVERSAL_FAILED', details: err.details || undefined });
    }
  });

  router.get('/api/v1/items/:id/movements', requireAuth, requireStockMovementViewer, (req, res) => {
    const ctx = getStockContext(req);
    const ledgerId = requireAuthorizedLedgerId(req);
    res.json({ movements: ctx.service.listInventoryMovements(req.params.id, ledgerId) });
  });

  // Stocktake session state machine: OPEN_COUNT -> PENDING_APPROVAL -> POSTED / recount.
  router.post('/api/v1/stocktakes', requireAuth, requireStockMovementRecorder, (req, res) => {
    try {
      const ledgerId = requireAuthorizedLedgerId(req);
      const ctx = getStockContext(req);
      const stocktake = ctx.service.createStocktakeSession(req.body?.itemId, {
        movementDate: req.body?.movementDate,
        notes: req.body?.notes,
      }, ledgerId, req.user);
      res.status(201).json({ stocktake });
    } catch (err) {
      res.status(Number(err?.status) || 500).json({ error: err.message, code: err.code || 'STOCK_STOCKTAKE_FAILED' });
    }
  });

  router.get('/api/v1/stocktakes', requireAuth, requireStockMovementViewer, (req, res) => {
    const ledgerId = requireAuthorizedLedgerId(req);
    const ctx = getStockContext(req);
    res.json({ stocktakes: ctx.service.listStocktakeSessions({ itemId: req.query.itemId, status: req.query.status }, ledgerId) });
  });

  router.get('/api/v1/stocktakes/:id', requireAuth, requireStockMovementViewer, (req, res) => {
    try {
      const ledgerId = requireAuthorizedLedgerId(req);
      const ctx = getStockContext(req);
      res.json({ stocktake: ctx.service.getStocktakeSession(req.params.id, ledgerId) });
    } catch (err) {
      res.status(Number(err?.status) || 500).json({ error: err.message, code: err.code || 'STOCK_STOCKTAKE_FAILED' });
    }
  });

  router.post('/api/v1/stocktakes/:id/count', requireAuth, requireStockMovementRecorder, (req, res) => {
    try {
      const ledgerId = requireAuthorizedLedgerId(req);
      const ctx = getStockContext(req);
      const stocktake = ctx.service.submitStocktakeCount(req.params.id, req.body ?? {}, ledgerId, req.user);
      res.json({ stocktake });
    } catch (err) {
      res.status(Number(err?.status) || 500).json({ error: err.message, code: err.code || 'STOCK_STOCKTAKE_FAILED' });
    }
  });

  router.post('/api/v1/stocktakes/:id/reject', requireAuth, requireStockMovementApprover, (req, res) => {
    try {
      const ledgerId = requireAuthorizedLedgerId(req);
      const ctx = getStockContext(req);
      const stocktake = ctx.service.rejectStocktakeCount(req.params.id, { reason: req.body?.reason }, ledgerId, req.user);
      res.json({ stocktake });
    } catch (err) {
      res.status(Number(err?.status) || 500).json({ error: err.message, code: err.code || 'STOCK_STOCKTAKE_FAILED' });
    }
  });

  router.post('/api/v1/stocktakes/:id/cancel', requireAuth, requireStockMovementRecorder, (req, res) => {
    try {
      const ledgerId = requireAuthorizedLedgerId(req);
      const ctx = getStockContext(req);
      const stocktake = ctx.service.cancelStocktakeSession(req.params.id, { reason: req.body?.reason }, ledgerId, req.user);
      res.json({ stocktake });
    } catch (err) {
      res.status(Number(err?.status) || 500).json({ error: err.message, code: err.code || 'STOCK_STOCKTAKE_FAILED' });
    }
  });

  router.post('/api/v1/stocktakes/:id/approve', requireAuth, requireStockMovementApprover, async (req, res) => {
    try {
      const ledgerId = requireAuthorizedLedgerId(req);
      const ctx = getStockContext(req);
      const result = ctx.service.approveStocktakeVariance(
        req.params.id,
        { idempotencyKey: req.headers['idempotency-key'] },
        ledgerId,
        req.user
      );
      if (!result.posting) return res.status(200).json(result);
      return await finishInventoryOperation(req, ctx, ledgerId, result, res);
    } catch (err) {
      return res.status(Number(err?.status) || 500).json({ error: err.message, code: err.code || 'STOCK_STOCKTAKE_FAILED' });
    }
  });

  // Layer 3: Consumables & Supplies (BUSINESS & PERSONAL)
  router.post('/api/v1/consumables', requireAuth, requireStockItemAdmin, (req, res) => {
    const ctx = getStockContext(req);
    const svc = createConsumablesService(ctx.stockDb);
    const item = svc.createConsumableItem(req.body ?? {});
    res.status(201).json({ item });
  });

  router.post('/api/v1/consumables/:id/purchase', requireAuth, requireStockMovementRecorder, (req, res) => {
    const ctx = getStockContext(req);
    const svc = createConsumablesService(ctx.stockDb);
    const result = svc.recordPackPurchase({ ...(req.body ?? {}), itemId: req.params.id, actor: req.user });
    res.status(201).json(result);
  });

  router.post('/api/v1/consumables/:id/consume', requireAuth, requireStockMovementRecorder, (req, res) => {
    const ctx = getStockContext(req);
    const svc = createConsumablesService(ctx.stockDb);
    const result = svc.recordConsumptionOrWaste({ ...(req.body ?? {}), itemId: req.params.id, actor: req.user });
    res.status(201).json(result);
  });

  router.get('/api/v1/consumables/alerts', requireAuth, requireStockItemViewer, (req, res) => {
    const ctx = getStockContext(req);
    const svc = createConsumablesService(ctx.stockDb);
    res.json({
      runningLow: svc.getRunningLowAlerts({ bookId: req.query.bookId || null }),
      expiringSoon: svc.getExpiringSoonAlerts({
        bookId: req.query.bookId || null,
        asOfDate: req.query.asOfDate,
        horizonDays: Number(req.query.horizonDays || 14),
      }),
    });
  });

  // Issue #28: Multi-Location Warehouses, UoM Conversions, Transfers, Adjustments & Landed Costs
  const handleWhErr = (res, err) =>
    res.status(err instanceof WarehouseError || err instanceof HttpError ? err.status : 500)
      .json({ error: err.message, code: err.code || 'WAREHOUSE_ERROR' });

  router.post('/api/v1/locations', requireAuth, requireStockItemAdmin, (req, res) => {
    try {
      const location = createWarehouseEngine(getStockContext(req).stockDb).createLocation(req.body ?? {});
      res.status(201).json({ location });
    } catch (err) { handleWhErr(res, err); }
  });

  router.post('/api/v1/uoms', requireAuth, requireStockItemAdmin, (req, res) => {
    try {
      const uom = createWarehouseEngine(getStockContext(req).stockDb).registerUom(req.body ?? {});
      res.status(201).json({ uom });
    } catch (err) { handleWhErr(res, err); }
  });

  router.post('/api/v1/locations/receive', requireAuth, requireStockMovementRecorder, (req, res) => {
    try {
      const balance = createWarehouseEngine(getStockContext(req).stockDb).receiveAtLocation(req.body ?? {});
      res.status(201).json({ balance });
    } catch (err) { handleWhErr(res, err); }
  });

  router.post('/api/v1/transfers', requireAuth, requireStockMovementRecorder, (req, res) => {
    try {
      const transfer = createWarehouseEngine(getStockContext(req).stockDb).dispatchTransfer(req.body ?? {});
      res.status(201).json({ transfer });
    } catch (err) { handleWhErr(res, err); }
  });

  router.post('/api/v1/transfers/:id/receive', requireAuth, requireStockMovementRecorder, (req, res) => {
    try {
      const transfer = createWarehouseEngine(getStockContext(req).stockDb).receiveTransfer(req.params.id);
      res.json({ transfer });
    } catch (err) { handleWhErr(res, err); }
  });

  router.post('/api/v1/adjustments', requireAuth, requireStockMovementRecorder, (req, res) => {
    try {
      const adjustment = createWarehouseEngine(getStockContext(req).stockDb).recordReasonAdjustment(req.body ?? {});
      res.status(201).json({ adjustment });
    } catch (err) { handleWhErr(res, err); }
  });

  router.post('/api/v1/landed-costs', requireAuth, requireStockMovementRecorder, (req, res) => {
    try {
      const allocation = createWarehouseEngine(getStockContext(req).stockDb).allocateLandedCost(req.body ?? {});
      res.status(201).json({ allocation });
    } catch (err) { handleWhErr(res, err); }
  });

  router.get('/api/v1/reorder-alerts', requireAuth, requireStockItemViewer, (req, res) => {
    try {
      const eng = createWarehouseEngine(getStockContext(req).stockDb);
      res.json({ alerts: eng.getReorderAlerts(), valuation: eng.getTotalValuationSummary() });
    } catch (err) { handleWhErr(res, err); }
  });

  router.get('/api/v1/warehouse-movements', requireAuth, requireStockMovementViewer, (req, res) => {
    try {
      const eng = createWarehouseEngine(getStockContext(req).stockDb);
      res.json({
        movements: eng.listWarehouseMovements({
          sku: req.query.sku || null,
          locationId: req.query.locationId || null,
        }),
      });
    } catch (err) { handleWhErr(res, err); }
  });

  router.get('/api/v1/outbox', requireAuth, requireStockOutboxViewer, (req, res) => {
    const { stockDb } = getStockContext(req);
    const consumables = stockDb.prepare('SELECT * FROM stock_outbox ORDER BY id DESC LIMIT 100').all();
    const perpetualInventory = stockDb.prepare('SELECT * FROM stock_inventory_outbox ORDER BY id DESC LIMIT 100').all();
    res.json({
      events: mapOutboxRecoveryRows(consumables),
      perpetualInventoryEvents: mapOutboxRecoveryRows(perpetualInventory).map((event, index) => ({
        ...event,
        replayCount: Number(perpetualInventory[index].replay_count || 0),
        lastReplayedAt: perpetualInventory[index].last_replayed_at || null,
        lastReplayedBy: perpetualInventory[index].last_replayed_by || null,
      })),
    });
  });

  router.get('/api/v1/inventory-outbox/:id/replays', requireAuth, requireStockOutboxViewer, (req, res) => {
    try {
      const { stockDb } = getStockContext(req);
      const ledgerId = requireAuthorizedLedgerId(req);
      const eventId = Number(req.params.id);
      const event = stockDb.prepare('SELECT id FROM stock_inventory_outbox WHERE id = ? AND ledger_id = ?').get(eventId, ledgerId);
      if (!event) return res.status(404).json({ error: 'Stock inventory outbox event not found.', code: 'STOCK_OUTBOX_EVENT_NOT_FOUND' });
      const replays = stockDb.prepare(`
        SELECT id, outbox_event_id AS outboxEventId, ledger_id AS ledgerId,
               principal_type AS principalType, principal_id AS principalId,
               actor_username AS actorUsername, reason, previous_status AS previousStatus,
               previous_error AS previousError, confirmed_period_reopened AS confirmedPeriodReopened,
               created_at AS createdAt
        FROM stock_inventory_outbox_replays
        WHERE outbox_event_id = ? AND ledger_id = ?
        ORDER BY id ASC
      `).all(eventId, ledgerId).map((row) => ({
        ...row,
        confirmedPeriodReopened: Boolean(row.confirmedPeriodReopened),
      }));
      return res.json({ outboxEventId: eventId, replays });
    } catch (err) {
      return res.status(Number(err?.status) || 500).json({ error: err.message, code: err.code || 'STOCK_OUTBOX_REPLAY_HISTORY_FAILED' });
    }
  });

  router.post('/api/v1/inventory-outbox/:id/replay', requireAuth, requireStockOutboxReleaser, async (req, res) => {
    try {
      const { stockDb } = getStockContext(req);
      const ledgerId = requireAuthorizedLedgerId(req);
      const replay = replayStockInventoryOutbox(stockDb, req.params.id, {
        ledgerId,
        identityContext: req.identityContext,
        actorUsername: req.user?.username,
        reason: req.body?.reason,
        confirmPeriodReopened: req.body?.confirmPeriodReopened === true,
      });
      let delivery = null;
      try {
        delivery = await dispatchInventoryOutbox(req, stockDb, ledgerId, 1);
      } catch (dispatchError) {
        delivery = { processed: 0, posted: 0, failed: 0, error: String(dispatchError?.message || dispatchError) };
      }
      const row = stockDb.prepare(`
        SELECT status, journal_entry_id AS journalEntryId, ledger_event_id AS ledgerEventId,
               last_error AS lastError
        FROM stock_inventory_outbox WHERE id = ? AND ledger_id = ?
      `).get(Number(req.params.id), ledgerId);
      return res.status(row?.status === 'posted' ? 200 : 202).json({
        ...replay,
        status: row?.status || 'pending',
        journalEntryId: row?.journalEntryId ? Number(row.journalEntryId) : null,
        ledgerEventId: row?.ledgerEventId ? Number(row.ledgerEventId) : null,
        lastError: row?.lastError || delivery?.error || null,
        delivery,
      });
    } catch (err) {
      if (err instanceof StockOutboxRecoveryError) {
        return res.status(err.status).json({ error: err.message, code: err.code, details: err.details });
      }
      return res.status(Number(err?.status) || 500).json({ error: err.message, code: err.code || 'STOCK_OUTBOX_REPLAY_FAILED' });
    }
  });

  router.post('/api/v1/inventory-outbox/dispatch', requireAuth, requireStockOutboxReleaser, async (req, res) => {
    try {
      const ctx = getStockContext(req);
      const ledgerId = requireAuthorizedLedgerId(req);
      const out = await dispatchInventoryOutbox(req, ctx.stockDb, ledgerId, req.body?.limit || 25);
      return res.json(out);
    } catch (err) {
      return res.status(Number(err?.status) || 500).json({
        error: err.message,
        code: err.code || 'STOCK_INVENTORY_OUTBOX_DISPATCH_FAILED',
        details: err.details || undefined,
      });
    }
  });

  router.post('/api/v1/outbox/dispatch', requireAuth, requireStockOutboxReleaser, async (req, res) => {
    try {
      const { stockDb } = getStockContext(req);
      const ledgerId = requireAuthorizedLedgerId(req);
      const moduleGuid = assertTrustedStockModuleGuid(req);
      const baseUrl = resolveTrustedErpBooksBaseUrl(req);
      const authHeaders = {};
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      const out = await dispatchSharedOutbox(stockDb, {
        tableName: 'stock_outbox',
        sourceSystem: 'entry.stock',
        requestPrefix: 'req_stk',
        erpBooksBaseUrl: baseUrl,
        authHeaders,
        moduleGuid,
        ...(typeof fetchImpl === 'function' ? { fetchImpl } : {}),
        limit: req.body?.limit || 25,
        ledgerId,
      });
      const inventoryOutbox = await dispatchInventoryOutbox(req, stockDb, ledgerId, req.body?.limit || 25);
      res.json({
        ...out,
        processed: Number(out.processed || 0) + Number(inventoryOutbox.processed || 0),
        posted: Number(out.posted || 0) + Number(inventoryOutbox.posted || 0),
        failed: Number(out.failed || 0) + Number(inventoryOutbox.failed || 0),
        deadLettered: Number(out.deadLettered || 0) + Number(inventoryOutbox.deadLettered || 0),
        consumables: out,
        perpetualInventory: inventoryOutbox,
      });
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      handleWhErr(res, err);
    }
  });

  router.post('/api/v1/payables-receipts/confirm', requireAuth, requireStockMovementRecorder, (req, res) => {
    try {
      const { stockDb } = getStockContext(req);
      const ledgerId = requireAuthorizedLedgerId(req);
      const idempotencyKey = req.headers['idempotency-key'] || req.body?.idempotencyKey;
      const entityId = req.identityContext?.tenantErpGuid || req.system?.erpGuid || 'default';
      const out = enqueueStockGoodsReceiptConfirmation(stockDb, {
        ...(req.body ?? {}),
        idempotencyKey,
        entityId,
        ledgerId,
      });
      return res.status(out.idempotentReplay ? 200 : 201).json(out);
    } catch (err) {
      return handleWhErr(res, err);
    }
  });

  router.get('/api/v1/project-material-requests', requireAuth, requireStockMovementViewer, (req, res) => {
    try {
      const ledgerId = requireAuthorizedLedgerId(req);
      const ctx = getStockContext(req);
      res.json({ requests: ctx.service.listProjectMaterialRequests({ ledgerId }) });
    } catch (err) {
      return res.status(Number(err?.status) || 500).json({ error: err.message, code: err.code || 'STOCK_PROJECT_MATERIAL_REQUEST_LIST_FAILED' });
    }
  });

  router.post('/api/v1/internal/project-material-requests', (req, res) => {
    try {
      const idempotencyKey = String(req.headers['idempotency-key'] || req.body?.idempotencyKey || '').trim();
      const moduleGuid = String(req.headers['x-module-guid'] || '').trim().toLowerCase();
      const validHmac = verifyModuleDispatchHeader(req.headers['x-entry-module-auth'], {
        moduleKey: 'entry.projects',
        moduleGuid,
        idempotencyKey,
      });
      if (!validHmac) {
        return res.status(403).json({
          error: 'Valid Entry.Projects X-Entry-Module-Auth HMAC proof is required.',
          code: 'UNTRUSTED_PROJECTS_PRODUCER',
        });
      }
      const decision = evaluateCrossModuleAuthority({
        envelopeHeader: req.headers['x-entry-security-envelope'] || '',
        legacyModuleAuthHeader: '',
        expectedRecipientModule: 'entry.stock',
        expectedCapability: 'stock:material_request:consume',
        producerModule: 'entry.projects',
        producerGuid: moduleGuid,
        idempotencyKey,
        tenantErpGuid: req.identityContext?.tenantErpGuid || req.system?.erpGuid || '',
        ledgerId: req.body?.ledgerId === undefined || req.body?.ledgerId === null ? null : Number(req.body.ledgerId),
        transport: 'async',
        allowLegacyV1: false,
      });
      if (!decision.allowed) {
        return res.status(403).json({
          error: decision.reason,
          code: 'UNTRUSTED_PROJECTS_PRODUCER',
        });
      }
      req.crossModuleAuth = decision;
      const ctx = getStockContext(req);
      const result = ctx.service.ingestProjectMaterialRequest({ ...(req.body ?? {}), idempotencyKey });
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return res.status(Number(err?.status) || 500).json({ error: err.message, code: err.code || 'STOCK_PROJECT_MATERIAL_REQUEST_FAILED' });
    }
  });

  router.get('/api/v1/project-material-costs', requireAuth, requireStockMovementViewer, (req, res) => {
    try {
      const ledgerId = requireAuthorizedLedgerId(req);
      const ctx = getStockContext(req);
      res.json({
        attributions: ctx.service.listProjectMaterialAttributions({
          ledgerId,
          status: req.query.status || '',
        }),
      });
    } catch (err) {
      return res.status(Number(err?.status) || 500).json({ error: err.message, code: err.code || 'STOCK_PROJECT_MATERIAL_COST_LIST_FAILED' });
    }
  });

  router.post('/api/v1/project-material-costs/dispatch', requireAuth, requireStockOutboxReleaser, async (req, res) => {
    try {
      const { stockDb } = getStockContext(req);
      const ledgerId = requireAuthorizedLedgerId(req);
      const moduleGuid = assertTrustedStockModuleGuid(req);
      const baseUrl = String(process.env.ENTRY_PROJECTS_BASE_URL || '').trim()
        || `${resolveTrustedErpBooksBaseUrl(req)}/projects`;
      const authHeaders = {};
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      const out = await dispatchStockProjectMaterialCosts(stockDb, {
        projectsBaseUrl: baseUrl,
        moduleGuid,
        tenantErpGuid: req.identityContext?.tenantErpGuid || req.system?.erpGuid || null,
        authHeaders,
        ...(typeof fetchImpl === 'function' ? { fetchImpl } : {}),
        ledgerId,
        limit: req.body?.limit || 25,
        maxAttempts: req.body?.maxAttempts || 5,
      });
      return res.json(out);
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      return res.status(Number(err?.status) || 500).json({ error: err.message, code: err.code || 'STOCK_PROJECT_MATERIAL_COST_DISPATCH_FAILED' });
    }
  });

  router.post('/api/v1/payables-receipts/dispatch', requireAuth, requireStockOutboxReleaser, async (req, res) => {
    try {
      const { stockDb } = getStockContext(req);
      requireAuthorizedLedgerId(req);
      const moduleGuid = assertTrustedStockModuleGuid(req);
      const baseUrl = String(process.env.ENTRY_PAYABLES_BASE_URL || '').trim()
        || `${resolveTrustedErpBooksBaseUrl(req)}/payables`;
      const authHeaders = {};
      if (req.headers.cookie) authHeaders.Cookie = req.headers.cookie;
      if (req.headers.authorization) authHeaders.Authorization = req.headers.authorization;
      const out = await dispatchStockPayablesReceiptOutbox(stockDb, {
        payablesBaseUrl: baseUrl,
        moduleGuid,
        tenantErpGuid: req.identityContext?.tenantErpGuid || req.system?.erpGuid || null,
        authHeaders,
        ...(typeof fetchImpl === 'function' ? { fetchImpl } : {}),
        limit: req.body?.limit || 25,
      });
      return res.json(out);
    } catch (err) {
      if (err instanceof UntrustedServiceUrlError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
      }
      return handleWhErr(res, err);
    }
  });

  router.get('/api/v1/reconciliation/control-balances', requireAuth, requireStockItemViewer, (req, res) => {
    try {
      const asOfDate = String(req.query.asOf || new Date().toISOString().slice(0, 10)).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(asOfDate) ||
          Number.isNaN(Date.parse(`${asOfDate}T00:00:00.000Z`)) ||
          new Date(`${asOfDate}T00:00:00.000Z`).toISOString().slice(0, 10) !== asOfDate) {
        throw new HttpError('A valid YYYY-MM-DD Stock control-balance as-of date is required.', 400, 'STOCK_CONTROL_BALANCE_AS_OF_INVALID');
      }

      const ledgerId = requireAuthorizedLedgerId(req);
      const { stockDb, service } = getStockContext(req);
      const warehouseSummary = createWarehouseEngine(stockDb).getTotalValuationSummary();
      const warehouseValueCents = Number(warehouseSummary?.totalInventoryCents);
      if (!Number.isSafeInteger(warehouseValueCents) || warehouseValueCents !== 0) {
        throw new HttpError(
          'Stock warehouse valuation contains balances that are not attributed to the authenticated ledger; a ledger-scoped Books control balance is unavailable.',
          503,
          'STOCK_CONTROL_BALANCE_SCOPE_UNAVAILABLE',
          { ledgerId, warehouseValueCents: Number.isSafeInteger(warehouseValueCents) ? warehouseValueCents : null }
        );
      }
      const items = service.listInventoryItems(ledgerId);
      let valCents = 0;

      for (const item of items) {
        const latestMovement = stockDb.prepare(`
          SELECT MAX(movement_date) AS latestMovementDate
          FROM inventory_movements
          WHERE item_id = ? AND ledger_id = ?
        `).get(item.id, ledgerId);
        if (latestMovement?.latestMovementDate && String(latestMovement.latestMovementDate).slice(0, 10) > asOfDate) {
          throw new HttpError(
            'Stock cannot provide a historical control balance before its latest applied movement with the available immutable replay contract.',
            503,
            'STOCK_CONTROL_BALANCE_AS_OF_UNAVAILABLE',
            { itemId: item.id, ledgerId, asOfDate, latestMovementDate: latestMovement.latestMovementDate }
          );
        }

        // This replay validates complete immutable movement evidence against
        // the current ledger-scoped item projection before its value is used.
        const replay = service.replayInventoryMovementCosts(item.id, ledgerId);
        if (replay.ledgerId !== ledgerId || replay.itemId !== item.id ||
            replay.reconcilesCurrentProjection !== true ||
            !Number.isSafeInteger(replay.totalValueCents) || replay.totalValueCents < 0) {
          throw new HttpError(
            'Stock perpetual inventory replay did not prove an exact, ledger-scoped current valuation.',
            503,
            'STOCK_CONTROL_BALANCE_VALUATION_UNAVAILABLE',
            { itemId: item.id, ledgerId }
          );
        }
        valCents += replay.totalValueCents;
        if (!Number.isSafeInteger(valCents)) {
          throw new HttpError('Stock inventory value exceeds the safe integer-cent range.', 503, 'STOCK_CONTROL_BALANCE_VALUATION_UNAVAILABLE');
        }
      }

      // The legacy consumables outbox has no ledger ownership column and must
      // not leak counts across ledgers. Only the perpetual inventory outbox
      // can contribute to this ledger-scoped reconciliation response.
      const perpetualPending = stockDb
        .prepare("SELECT COUNT(*) AS cnt FROM stock_inventory_outbox WHERE ledger_id = ? AND status IN ('pending', 'failed', 'dead_letter') AND effective_date <= ?")
        .get(ledgerId, asOfDate);
      const pendingOutboxCount = Number(perpetualPending?.cnt || 0);
      return res.json({
        asOfDate,
        moduleKey: 'entry.stock',
        moduleGuid: resolveTrustedStockModuleGuid(req),
        ledgerId,
        balances: [
          {
            controlAccountRole: 'INVENTORY_ASSET',
            subledgerBalanceCents: valCents,
            subledgerBalance: Number((valCents / 100).toFixed(2)),
            activeContractCount: items.length,
            pendingOutboxCount,
            pendingOutboxNetCents: 0,
            pendingOutboxNetAmount: 0,
          },
        ],
      });
    } catch (err) {
      handleWhErr(res, err);
    }
  });

  router.closeAll = () => {
    for (const { stockDb } of dbCache.values()) {
      try {
        stockDb.close();
      } catch {
        // ignore
      }
    }
    dbCache.clear();
  };

  return router;
}
